-- Automatic Post-Closing Stock Rollback, Inline Zero-WAC Editor, Editable Count Date & Housekeeping P&L Fix
-- Strictly additive, idempotent, pg-safeupdate-compliant.
-- Zero fake stock_movements or purchase_lines.

-- 1. Persist Admin rollback overrides on draft counts
ALTER TABLE public.inventory_counts
  ADD COLUMN IF NOT EXISTS post_closing_overrides jsonb NOT NULL DEFAULT '{}'::jsonb;

-- 2. Period-end WAC helper (strictly <= p_cutoff_date, matching recalculate_item_wac moving average)
--    Falls back to fallback_wac when no eligible purchase/opening movements exist <= p_cutoff_date.
--    Never leaks post-closing (> p_cutoff_date) purchase rates into closing valuation.
CREATE OR REPLACE FUNCTION public.fn_item_period_end_wac(p_item_id uuid, p_cutoff_date date)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  m RECORD;
  v_running_stock numeric := 0;
  v_running_wac numeric := 0;
  v_is_costed boolean := false;
  v_has_active_purchases boolean := false;
  v_has_opening_valuation boolean := false;
  v_fallback_wac numeric := NULL;
  v_curr_wac numeric := 0;
  v_has_post_closing boolean := false;
BEGIN
  SELECT COALESCE(current_weighted_average_cost, 0), fallback_wac
    INTO v_curr_wac, v_fallback_wac
  FROM public.inventory_items
  WHERE id = p_item_id;

  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  IF p_cutoff_date IS NULL THEN
    RETURN COALESCE(NULLIF(v_curr_wac, 0), NULLIF(v_fallback_wac, 0), 0);
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.stock_movements sm
    LEFT JOIN public.purchase_headers ph
      ON (sm.reference_type = 'purchase_header' AND sm.reference_id = ph.id)
    WHERE sm.item_id = p_item_id
      AND COALESCE(ph.purchase_date, sm.business_date) > p_cutoff_date
      AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
      AND COALESCE(sm.reference_type, '') <> 'purchase_cancellation'
      AND (sm.movement_type IN ('purchase', 'opening') OR (sm.movement_type = 'adjustment_inc' AND sm.unit_cost > 0))
      AND sm.quantity > 0
  ) INTO v_has_post_closing;

  IF NOT v_has_post_closing THEN
    RETURN COALESCE(NULLIF(v_curr_wac, 0), NULLIF(v_fallback_wac, 0), 0);
  END IF;

  FOR m IN
    SELECT sm.*, COALESCE(ph.purchase_date, sm.business_date) AS effective_day
    FROM public.stock_movements sm
    LEFT JOIN public.purchase_headers ph
      ON (sm.reference_type = 'purchase_header' AND sm.reference_id = ph.id)
    WHERE sm.item_id = p_item_id
      AND COALESCE(ph.purchase_date, sm.business_date) <= p_cutoff_date
      AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
      AND COALESCE(sm.reference_type, '') <> 'purchase_cancellation'
    ORDER BY COALESCE(ph.purchase_date, sm.business_date) ASC,
             CASE WHEN sm.movement_type IN ('count_adjustment', 'physical_count_adjustment') THEN 1 ELSE 0 END ASC,
             sm.created_at ASC,
             sm.id ASC
  LOOP
    IF m.movement_type IN ('purchase', 'opening') OR (m.movement_type = 'adjustment_inc' AND m.unit_cost > 0) THEN
      IF m.quantity > 0 THEN
        IF v_running_stock > 0 AND v_is_costed THEN
          v_running_wac := ROUND(((v_running_stock * v_running_wac) + (m.quantity * m.unit_cost)) / (v_running_stock + m.quantity), 6);
        ELSE
          v_running_wac := ROUND(m.unit_cost, 6);
        END IF;
        v_running_stock := v_running_stock + m.quantity;
        v_is_costed := true;
        IF m.movement_type = 'purchase' THEN v_has_active_purchases := true; END IF;
        IF m.movement_type = 'opening' THEN v_has_opening_valuation := true; END IF;
      END IF;
    ELSIF m.movement_type IN ('issue', 'consumption_issue', 'consumption', 'sale', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss', 'return', 'adjustment_dec') THEN
      v_running_stock := GREATEST(0, v_running_stock - ABS(m.quantity));
    ELSIF m.movement_type IN ('count_adjustment', 'physical_count_adjustment') THEN
      v_running_stock := GREATEST(0, v_running_stock + m.quantity);
    END IF;
  END LOOP;

  IF NOT (v_has_active_purchases OR v_has_opening_valuation) THEN
    RETURN COALESCE(NULLIF(v_fallback_wac, 0), 0);
  END IF;

  RETURN COALESCE(NULLIF(v_running_wac, 0), NULLIF(v_fallback_wac, 0), 0);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_item_period_end_wac(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_item_period_end_wac(uuid, date) TO authenticated, service_role;

-- 3. Update public.month_end_count (SECURITY INVOKER)
CREATE OR REPLACE FUNCTION public.month_end_count(p_action text, p_args jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  h inventory_counts%rowtype;
  loc uuid := (p_args->>'location')::uuid;
  cls text := p_args->>'class';
  day date := (p_args->>'date')::date;
  period date := date_trunc('month',day)::date;
  item text := p_args->>'item';
  req uuid := (p_args->>'request')::uuid;
  qty numeric;
  scope jsonb;
  review jsonb;
  line record;
  stamp text;
  variance_count integer;
  variance_value numeric;
  closing_value numeric;
  zero_cost_counted jsonb;
  missing jsonb;
  rollback_items jsonb := '[]'::jsonb;
  rollback_adjusted_count integer := 0;
  rollback_clamped_count integer := 0;
  rollback_delta_value numeric := 0;
  has_gap boolean := false;
  positive_count integer;
  counted_count integer;
  total_count integer;
  uncounted_zero_count integer;
  chosen_factor numeric;
  unit_conflicts jsonb := '[]'::jsonb;
  reconciled boolean := false;
  rec record;
  conv_factor numeric;
  item_unit_id uuid;
  v_measured date;
  v_mode text;
  v_overrides jsonb;
begin
  if not coalesce(public.has_permission('inventory.count'), false) then
    raise exception 'count_forbidden';
  end if;

  if p_action = 'start' then
    if day is null or cls is null or cls not in ('CONSUMABLES','All','Food Raw Material','Non-Food Consumable','Physical Asset','Uniform') then
      raise exception 'count_scope';
    end if;
    if loc is not null and not exists(select 1 from inventory_locations where id=loc and is_active) then
      raise exception 'count_location';
    end if;
    select jsonb_object_agg(item_id::text, unit_id) into scope
    from inventory_current_position where is_active and
      (cls='All' or inventory_class=cls or
       (cls='CONSUMABLES' and inventory_class in ('Food Raw Material','Non-Food Consumable')));
    if scope is null then raise exception 'count_empty'; end if;
    day := (period + interval '1 month - 1 day')::date;
    insert into inventory_counts(closing_measured_on,business_date,count_type,status,created_by,closing_period,closing_location,
      closing_class,closing_scope,closing_totals,closing_requests,post_closing_overrides,closing_saved_at)
    values(coalesce((p_args->>'measured')::date,(now() at time zone 'Asia/Kolkata')::date),day,'Month-End Physical Verification','draft',auth.uid(),period,loc,cls,scope,'{}','{}','{}'::jsonb,now())
    on conflict do nothing;
    select * into strict h from inventory_counts where closing_period=period
      and closing_location is not distinct from loc and closing_class=cls;
  else
    select * into h from inventory_counts where id=(p_args->>'id')::uuid and closing_period is not null for update;
    if not found then
      if p_action='discard' then return 'null'::jsonb; end if;
      raise exception 'count_missing';
    end if;

    if p_action='history' and h.status='approved' then
      return (select jsonb_agg(to_jsonb(r) order by r.name,r.sku)
        from month_end_consumption r where r.count_id=h.id);
    end if;

    if p_action='set_measured_on' then
      if not coalesce(public.is_admin(), false) then
        raise exception 'count_forbidden';
      end if;
      if h.status='approved' then
        raise exception 'count_closed';
      end if;
      v_measured := nullif(btrim(coalesce(p_args->>'measured', '')), '')::date;
      if v_measured is null or v_measured < h.business_date then
        raise exception 'count_measured_date';
      end if;
      update inventory_counts
      set closing_measured_on = v_measured,
          closing_saved_at = clock_timestamp()
      where id = h.id
      returning * into h;
      insert into audit_logs(user_id,action,entity_type,entity_id,new_values)
      values(auth.uid(),'UPDATE','Count Measured Date',h.id::text,
        jsonb_build_object('business_date',h.business_date,'closing_measured_on',v_measured));
      return jsonb_build_object('id',h.id,'date',h.business_date,'location',h.closing_location,'class',h.closing_class,
        'status',h.status,'scope',h.closing_scope,'totals',h.closing_totals,'saved',h.closing_saved_at,
        'measured',h.closing_measured_on,'version',cardinality(h.closing_requests),
        'post_closing_overrides',coalesce(h.post_closing_overrides,'{}'::jsonb),
        'unit_conflicts', unit_conflicts);
    end if;

    if p_action='set_rollback_mode' then
      if not coalesce(public.is_admin(), false) then
        raise exception 'count_forbidden';
      end if;
      if h.status='approved' then
        raise exception 'count_closed';
      end if;
      if item is null or not (h.closing_scope ? item) then
        raise exception 'count_scope';
      end if;
      v_mode := p_args->>'mode';
      if v_mode not in ('rollback', 'keep_measured') then
        raise exception 'count_action';
      end if;
      v_overrides := coalesce(h.post_closing_overrides, '{}'::jsonb);
      if v_mode = 'keep_measured' then
        v_overrides := jsonb_set(v_overrides, array[item], to_jsonb('keep_measured'::text));
      else
        v_overrides := v_overrides - item;
      end if;
      update inventory_counts
      set post_closing_overrides = v_overrides,
          closing_saved_at = clock_timestamp()
      where id = h.id
      returning * into h;
      return jsonb_build_object('id', h.id, 'post_closing_overrides', coalesce(h.post_closing_overrides, '{}'::jsonb));
    end if;

    if h.status='approved' then
      if p_action <> 'submit' then raise exception 'count_closed'; end if;
    elsif p_action in ('add','replace','remove','discard','submit') and req is null then
      raise exception 'count_request';
    elsif req = any(h.closing_requests) then
      null;
    elsif p_action in ('replace','remove','discard','submit') and
        (p_args->>'version')::integer is distinct from cardinality(h.closing_requests) then
      raise exception 'count_changed';
    elsif p_action='discard' then
      delete from inventory_counts where id=h.id and status='draft';
      return 'null'::jsonb;
    elsif p_action in ('add','replace','remove') then
      if item is null or not (h.closing_scope ? item) then raise exception 'count_scope'; end if;
      if p_action='remove' then
        h.closing_totals := h.closing_totals - item;
      else
        if coalesce(p_args->>'quantity','') !~ '^[0-9]+([.][0-9]+)?$' or
           coalesce(p_args->>'factor','') !~ '^[0-9]+([.][0-9]+)?([eE][+-]?[0-9]+)?$' then
          raise exception 'count_quantity';
        end if;
        if p_args->>'unit' is not null then
          chosen_factor := month_end_unit_factor(item::uuid,(p_args->>'unit')::uuid);
        else
          select f into chosen_factor from (
            select month_end_unit_factor(item::uuid,u.id) as f from units u
            union all select pack_size_in_base_units from item_packaging_units where inventory_item_id=item::uuid and is_active
          ) options where abs(f-(p_args->>'factor')::numeric)<=abs(f)*0.000000000001 limit 1;
        end if;
        if chosen_factor is null or chosen_factor<=0 or abs(chosen_factor-(p_args->>'factor')::numeric)>chosen_factor*0.000000000001 then
          raise exception 'count_quantity';
        end if;
        qty := (p_args->>'quantity')::numeric * chosen_factor;
        if (p_args->>'factor')::numeric <= 0 then raise exception 'count_quantity'; end if;
        if p_action='add' then qty := qty + coalesce((h.closing_totals->>item)::numeric,0); end if;
        if qty >= 1000000000 then raise exception 'count_quantity'; end if;
        h.closing_totals := jsonb_set(h.closing_totals,array[item],to_jsonb(trim_scale(qty)::text));
        select unit_id into item_unit_id from inventory_items where id=item::uuid;
        if item_unit_id is not null and item_unit_id::text is distinct from (h.closing_scope->>item) then
          h.closing_scope := jsonb_set(h.closing_scope, array[item], to_jsonb(item_unit_id::text));
        end if;
      end if;
      update inventory_counts set closing_scope=h.closing_scope, closing_totals=h.closing_totals,
        closing_saved_at=clock_timestamp(), closing_requests=array_append(closing_requests,req)
        where id=h.id returning * into h;
    elsif p_action in ('get','review','submit') then
      for rec in
        select s.k as item_id, s.v as old_unit_id, i.unit_id as new_unit_id,
          i.name, i.name_hi, i.item_code as sku,
          u_old.symbol as old_symbol, u_new.symbol as new_symbol,
          (h.closing_totals ? s.k) as is_counted,
          (h.closing_totals->>s.k) as counted_qty
        from jsonb_each_text(h.closing_scope) as s(k, v)
        join inventory_items i on i.id::text = s.k and i.is_active
        left join units u_old on u_old.id::text = s.v
        left join units u_new on u_new.id = i.unit_id
        where i.unit_id::text is distinct from s.v
        order by i.name
      loop
        if not rec.is_counted then
          h.closing_scope := jsonb_set(h.closing_scope, array[rec.item_id], to_jsonb(rec.new_unit_id::text));
          reconciled := true;
        else
          conv_factor := month_end_standard_factor(rec.old_symbol, rec.new_symbol);
          if conv_factor is not null and conv_factor > 0 then
            h.closing_totals := jsonb_set(h.closing_totals, array[rec.item_id],
              to_jsonb(trim_scale(rec.counted_qty::numeric * conv_factor)::text));
            h.closing_scope := jsonb_set(h.closing_scope, array[rec.item_id], to_jsonb(rec.new_unit_id::text));
            reconciled := true;
          else
            unit_conflicts := unit_conflicts || jsonb_build_array(jsonb_build_object(
              'id', rec.item_id,
              'name', rec.name,
              'name_hi', rec.name_hi,
              'sku', rec.sku,
              'old_unit_id', rec.old_unit_id,
              'old_symbol', coalesce(rec.old_symbol, ''),
              'new_unit_id', rec.new_unit_id,
              'new_symbol', coalesce(rec.new_symbol, ''),
              'qty', rec.counted_qty
            ));
          end if;
        end if;
      end loop;

      if reconciled then
        update inventory_counts set closing_scope=h.closing_scope, closing_totals=h.closing_totals
          where id=h.id returning * into h;
      end if;

      if p_action in ('review','submit') then
        if jsonb_array_length(unit_conflicts) > 0 then
          if p_action = 'review' then
            return jsonb_build_object('status','unit_conflicts','unit_conflicts',unit_conflicts);
          end if;
          raise exception 'count_scope_changed';
        end if;

        if h.closing_location is not null and not exists(select 1 from inventory_locations where id=h.closing_location and is_active) then
          raise exception 'count_location';
        end if;
        if p_action='submit' then
          lock table stock_movements, item_location_stocks in share row exclusive mode;
          perform i.id from inventory_items i where h.closing_scope ? i.id::text and i.is_active order by i.id for update;
          delete from stock_movements where reference_type = 'inventory_counts' and reference_id = h.id;
        end if;

        has_gap := (h.closing_measured_on is not null and h.closing_measured_on > (h.business_date + 1));

        select coalesce(jsonb_agg(to_jsonb(r) order by r.item_id),'[]'::jsonb) into review from (
          with prior as (
            select distinct on (ci.item_id) ci.item_id, c.business_date, ci.physical_quantity
            from inventory_counts c join inventory_count_items ci on ci.count_id = c.id
            where c.closing_location is not distinct from h.closing_location and c.status = 'approved'
              and c.business_date < h.closing_period and c.id <> h.id
            order by ci.item_id, c.business_date desc, c.approved_at desc nulls last
          ),
          dated as (
            select m.*, coalesce(ph.purchase_date, m.business_date) as effective_day
            from stock_movements m
            left join purchase_headers ph on m.reference_type = 'purchase_header' and m.reference_id = ph.id
            where m.reference_type is distinct from 'purchase_cancellation'
              and coalesce(ph.status, 'approved') not in ('cancelled', 'draft')
              and (m.reference_type is distinct from 'inventory_counts' or m.reference_id is distinct from h.id)
          ),
          mov_signed as (
            select m.item_id, m.effective_day, m.movement_type,
              case when m.movement_type in ('count_adjustment', 'physical_count_adjustment') then
                case when h.closing_location is null or h.closing_location = coalesce(m.destination_location_id, m.source_location_id) then m.quantity else 0 end
              else
                case when (h.closing_location is null or h.closing_location = m.destination_location_id)
                      and m.movement_type in ('purchase', 'opening', 'adjustment_inc', 'transfer', 'return')
                      and (m.destination_location_id is not null or m.movement_type in ('purchase', 'opening', 'adjustment_inc'))
                     then abs(m.quantity) else 0 end
                - case when (h.closing_location is null or h.closing_location = m.source_location_id)
                        and m.movement_type in ('transfer', 'issue', 'consumption_issue', 'sale', 'consumption', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss', 'adjustment_dec', 'return')
                        and (m.source_location_id is not null or m.movement_type not in ('transfer', 'return'))
                       then abs(m.quantity) else 0 end
              end as delta
            from dated m
            where m.effective_day <= h.business_date
          ),
          gap_movs as (
            select
              m.item_id,
              coalesce(sum(
                case when (h.closing_location is null or h.closing_location = m.destination_location_id)
                      and m.movement_type in ('purchase', 'opening', 'adjustment_inc', 'transfer', 'return')
                      and (m.destination_location_id is not null or m.movement_type in ('purchase', 'opening', 'adjustment_inc'))
                     then abs(m.quantity) else 0 end
              ), 0) as post_closing_purchases,
              coalesce(sum(
                case when (h.closing_location is null or h.closing_location = m.source_location_id)
                      and m.movement_type in ('transfer', 'issue', 'consumption_issue', 'sale', 'consumption', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss', 'adjustment_dec', 'return')
                      and (m.source_location_id is not null or m.movement_type not in ('transfer', 'return'))
                     then abs(m.quantity) else 0 end
              ), 0) as post_closing_issues
            from dated m
            where has_gap
              and m.movement_type not in ('count_adjustment', 'physical_count_adjustment')
              and m.effective_day > h.business_date
              and m.effective_day < h.closing_measured_on
            group by m.item_id
          ),
          site_anchor as (
            select distinct on (ci.item_id, c.closing_location) ci.item_id, c.closing_location, c.business_date, ci.physical_quantity
            from inventory_counts c join inventory_count_items ci on ci.count_id = c.id
            where h.closing_location is null and c.closing_location is not null and c.status = 'approved'
              and c.business_date < h.closing_period and c.id <> h.id
            order by ci.item_id, c.closing_location, c.business_date desc, c.approved_at desc nulls last
          ),
          site_dates as (
            select distinct closing_location, business_date from site_anchor
          ),
          site_ledger as (
            select d.closing_location, d.business_date, m.item_id, m.change
            from site_dates d
            cross join lateral month_end_movements(d.closing_location, '-infinity'::date, d.business_date) m
          ),
          site_correction as (
            select a.item_id, sum(a.physical_quantity - coalesce(sl.change, 0)) as correction
            from site_anchor a
            left join site_ledger sl using (closing_location, business_date, item_id)
            group by a.item_id
          ),
          item_movs as (
            select
              i.id as item_id,
              coalesce(sum(ms.delta) filter (where ms.effective_day < h.closing_period), 0) as ledger_open,
              coalesce(sum(ms.delta) filter (where ms.effective_day >= h.closing_period and ms.effective_day <= h.business_date), 0) as curr_delta,
              coalesce(sum(ms.delta) filter (where ms.movement_type = 'opening' and ms.effective_day = h.closing_period), 0) as first_open,
              coalesce(sum(ms.delta) filter (where p.item_id is not null and ms.effective_day > p.business_date and ms.effective_day < h.closing_period), 0) as since_prior_before_period
            from inventory_items i
            left join prior p on p.item_id = i.id
            left join mov_signed ms on ms.item_id = i.id
            where h.closing_scope ? i.id::text and i.is_active
            group by i.id
          ),
          balances as (
            select
              im.item_id,
              coalesce(p.physical_quantity + im.since_prior_before_period, im.ledger_open + coalesce(sc.correction, 0)) as carried,
              im.ledger_open,
              im.curr_delta,
              im.first_open
            from item_movs im
            left join prior p on p.item_id = im.item_id
            left join site_correction sc on sc.item_id = im.item_id
          ),
          calc as (
            select
              i.id as item_id,
              i.item_code as sku,
              i.name,
              i.name_hi,
              i.unit_id,
              u.symbol,
              coalesce(ic.name,'') as category,
              coalesce(ic.name_hi,'') as category_hi,
              i.closing_unit_scale as scale,
              public.fn_item_period_end_wac(i.id, h.business_date) as wac_cost,
              (b.carried + b.first_open) as opening,
              (b.carried + b.curr_delta) as expected,
              (b.ledger_open + b.curr_delta) as ledger_expected,
              (h.closing_totals ? i.id::text) as entered,
              coalesce((h.closing_totals->>i.id::text)::numeric, 0) as measured_physical,
              case when has_gap then coalesce(gm.post_closing_purchases, 0) else 0 end as post_closing_purchases,
              case when has_gap then coalesce(gm.post_closing_issues, 0) else 0 end as post_closing_issues,
              case when has_gap then (coalesce(gm.post_closing_purchases, 0) - coalesce(gm.post_closing_issues, 0)) else 0 end as post_closing_delta,
              coalesce(h.post_closing_overrides->>i.id::text, 'rollback') as override_mode
            from balances b
            join inventory_items i on i.id = b.item_id
            join units u on u.id = i.unit_id
            left join inventory_categories ic on ic.id = i.category_id
            left join gap_movs gm on gm.item_id = i.id
            where h.closing_scope ? i.id::text and i.is_active
          )
          select
            c.item_id,
            c.sku,
            c.name,
            c.name_hi,
            c.unit_id,
            c.symbol,
            c.category,
            c.category_hi,
            c.scale,
            c.wac_cost,
            c.opening,
            c.expected,
            c.ledger_expected,
            c.entered,
            c.measured_physical,
            c.post_closing_purchases,
            c.post_closing_issues,
            c.post_closing_delta,
            case
              when not c.entered or not has_gap or c.post_closing_delta = 0 then 'none'
              when c.override_mode = 'keep_measured' then 'keep_measured'
              else 'rollback'
            end as rollback_mode,
            case
              when c.entered and has_gap and c.post_closing_delta <> 0 and c.override_mode <> 'keep_measured' then true
              else false
            end as rollback_applied,
            case
              when c.entered and has_gap and c.post_closing_delta <> 0 and round(c.measured_physical - c.post_closing_delta, 3) < 0 then true
              else false
            end as rollback_clamped,
            case
              when not c.entered or not has_gap or c.post_closing_delta = 0 or c.override_mode = 'keep_measured'
                then c.measured_physical
              else greatest(0::numeric, round(c.measured_physical - c.post_closing_delta, 3))
            end as physical
          from calc c
        ) r;

        stamp := md5(jsonb_build_object(
          'review', review,
          'measured_on', h.closing_measured_on,
          'overrides', coalesce(h.post_closing_overrides, '{}'::jsonb)
        )::text);

        select
          count(*) filter(where delta<>0),
          coalesce(sum(round(delta*cost,2)),0),
          coalesce(sum(round(physical*cost,2)),0)
        into variance_count, variance_value, closing_value
        from (
          select
            round((x->>'physical')::numeric-coalesce((x->>'expected')::numeric,0),3) delta,
            coalesce((x->>'physical')::numeric,0) physical,
            coalesce((x->>'wac_cost')::numeric,0) cost
          from jsonb_array_elements(review) x
        ) v;

        select coalesce(jsonb_agg(jsonb_build_object(
          'id', x->>'item_id',
          'name', x->>'name',
          'name_hi', x->>'name_hi',
          'sku', x->>'sku',
          'category', x->>'category',
          'category_hi', x->>'category_hi',
          'unit_symbol', x->>'symbol',
          'expected', (x->>'expected')::numeric,
          'wac_cost', coalesce((x->>'wac_cost')::numeric,0),
          'value', round((x->>'expected')::numeric * coalesce((x->>'wac_cost')::numeric,0), 2)
        ) order by x->>'name'), '[]'::jsonb)
        into missing
        from jsonb_array_elements(review) x
        where not (x->>'entered')::boolean and (x->>'expected')::numeric > 0;

        select coalesce(jsonb_agg(jsonb_build_object(
          'id', x->>'item_id',
          'name', x->>'name',
          'name_hi', x->>'name_hi',
          'sku', x->>'sku',
          'unit_symbol', x->>'symbol',
          'physical', (x->>'physical')::numeric
        ) order by x->>'name'), '[]'::jsonb)
        into zero_cost_counted
        from jsonb_array_elements(review) x
        where (x->>'entered')::boolean
          and coalesce((x->>'physical')::numeric, 0) > 0
          and coalesce((x->>'wac_cost')::numeric, 0) <= 0;

        select
          count(*) filter (where (x->>'rollback_applied')::boolean),
          count(*) filter (where (x->>'rollback_clamped')::boolean),
          coalesce(sum(round((coalesce((x->>'measured_physical')::numeric, 0) - coalesce((x->>'physical')::numeric, 0)) * coalesce((x->>'wac_cost')::numeric, 0), 2)), 0),
          coalesce(jsonb_agg(jsonb_build_object(
            'id', x->>'item_id',
            'name', x->>'name',
            'name_hi', x->>'name_hi',
            'sku', x->>'sku',
            'unit_symbol', x->>'symbol',
            'measured_physical', coalesce((x->>'measured_physical')::numeric, 0),
            'post_closing_purchases', coalesce((x->>'post_closing_purchases')::numeric, 0),
            'post_closing_issues', coalesce((x->>'post_closing_issues')::numeric, 0),
            'post_closing_delta', coalesce((x->>'post_closing_delta')::numeric, 0),
            'effective_physical', coalesce((x->>'physical')::numeric, 0),
            'wac_cost', coalesce((x->>'wac_cost')::numeric, 0),
            'rollback_applied', coalesce((x->>'rollback_applied')::boolean, false),
            'rollback_clamped', coalesce((x->>'rollback_clamped')::boolean, false),
            'rollback_mode', coalesce(x->>'rollback_mode', 'none')
          ) order by coalesce((x->>'rollback_clamped')::boolean, false) desc, x->>'name' asc), '[]'::jsonb)
        into rollback_adjusted_count, rollback_clamped_count, rollback_delta_value, rollback_items
        from jsonb_array_elements(review) x
        where (x->>'entered')::boolean
          and coalesce((x->>'post_closing_delta')::numeric, 0) <> 0;

        select count(*) filter (where (x->>'entered')::boolean),
               count(*),
               count(*) filter (where not (x->>'entered')::boolean and coalesce((x->>'expected')::numeric,0) <= 0)
        into counted_count, total_count, uncounted_zero_count
        from jsonb_array_elements(review) x;

        positive_count := jsonb_array_length(missing);
        if p_action='review' then
          return jsonb_build_object(
            'stamp', stamp,
            'variances', variance_count,
            'value', variance_value,
            'closing_value', closing_value,
            'zero_cost_counted', zero_cost_counted,
            'missing', missing,
            'counted_count', counted_count,
            'total_count', total_count,
            'uncounted_zero_count', uncounted_zero_count,
            'rollback_summary', jsonb_build_object(
              'has_gap', has_gap,
              'closing_date', h.business_date,
              'measured_on', h.closing_measured_on,
              'adjusted_count', rollback_adjusted_count,
              'clamped_count', rollback_clamped_count,
              'total_delta_value', rollback_delta_value,
              'items', rollback_items
            )
          );
        end if;
        if stamp is distinct from p_args->>'stamp' then raise exception 'count_changed'; end if;
        if positive_count>0 and (p_args->'acknowledge_zero') is distinct from 'true'::jsonb then raise exception 'count_acknowledge'; end if;

        delete from inventory_count_items where count_id = h.id;

        for line in select *,round(physical-coalesce(expected,0),3) delta from jsonb_to_recordset(review)
          as r(item_id uuid,expected numeric,ledger_expected numeric,physical numeric,wac_cost numeric) order by item_id loop
          insert into inventory_count_items(count_id,item_id,expected_quantity,physical_quantity,variance_quantity,variance_value)
            values(h.id,line.item_id,coalesce(line.expected,0),line.physical,line.delta,round(line.delta*coalesce(line.wac_cost,0),2));
          if h.closing_location is not null and round(line.physical-line.ledger_expected,3)<>0 then
            if coalesce((select quantity from item_location_stocks where item_id=line.item_id and location_id=h.closing_location),0)
               + round(line.physical-line.ledger_expected,3)<0 then raise exception 'count_later_movements'; end if;
            perform execute_inventory_transaction(p_item_id=>line.item_id,p_business_date=>h.business_date,
              p_movement_type=>'count_adjustment',p_quantity=>round(line.physical-line.ledger_expected,3),p_unit_cost=>coalesce(line.wac_cost,0),
              p_destination_location_id=>h.closing_location,p_purpose=>'Monthly Physical Verification',
              p_reference_id=>h.id,p_reference_type=>'inventory_counts',p_created_by=>auth.uid());
          end if;
        end loop;

        if to_regprocedure('public.recalculate_item_wac(uuid)') is not null then
          for line in select distinct item_id from jsonb_to_recordset(review) as r(item_id uuid) order by item_id loop
            perform public.recalculate_item_wac(line.item_id);
          end loop;
        end if;

        perform record_inventory_count_verification(
          array(select i.id from inventory_items i where h.closing_totals ? i.id::text
            and (i.last_counted_at is null or (i.last_counted_at at time zone 'Asia/Kolkata')::date
                < coalesce(h.closing_measured_on,h.business_date))),
          case when coalesce(h.closing_measured_on,h.business_date)=(now() at time zone 'Asia/Kolkata')::date then now()
               else coalesce(h.closing_measured_on,h.business_date)::timestamp at time zone 'Asia/Kolkata' end);

        update inventory_counts set status='approved',approved_at=now(),approved_by=auth.uid(),
          closing_saved_at=now(),closing_snapshot=review where id=h.id returning * into h;
        insert into audit_logs(user_id,action,entity_type,entity_id,new_values)
          values(auth.uid(),'CREATE','Physical Count Verification',h.id::text,
          jsonb_build_object('business_date',h.business_date,'closing_measured_on',h.closing_measured_on,
            'location',h.closing_location,'adjustments_count',variance_count,
            'total_variance_value',variance_value,'rollback_adjusted_count',rollback_adjusted_count));
      end if;
    else
      raise exception 'count_action';
    end if;
  end if;

  return jsonb_build_object('id',h.id,'date',h.business_date,'location',h.closing_location,'class',h.closing_class,
    'status',h.status,'scope',h.closing_scope,'totals',h.closing_totals,'saved',h.closing_saved_at,
    'measured',h.closing_measured_on,'version',cardinality(h.closing_requests),
    'post_closing_overrides',coalesce(h.post_closing_overrides,'{}'::jsonb),
    'unit_conflicts', unit_conflicts);
end $function$;

-- 4. Update public.fn_admin_get_count_active_balances (SECURITY DEFINER, locked service_role-only)
CREATE OR REPLACE FUNCTION public.fn_admin_get_count_active_balances(p_count_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  h public.inventory_counts%rowtype;
  v_has_gap boolean := false;
  v_result jsonb := '{}'::jsonb;
BEGIN
  SELECT * INTO h
  FROM public.inventory_counts
  WHERE id = p_count_id
    AND closing_period IS NOT NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'count_missing';
  END IF;

  v_has_gap := (h.closing_measured_on IS NOT NULL AND h.closing_measured_on > (h.business_date + 1));

  WITH prior AS (
    SELECT DISTINCT ON (ci.item_id) ci.item_id, c.business_date, ci.physical_quantity
    FROM public.inventory_counts c
    JOIN public.inventory_count_items ci ON ci.count_id = c.id
    WHERE c.closing_location IS NOT DISTINCT FROM h.closing_location
      AND c.status = 'approved'
      AND c.business_date < h.closing_period
      AND c.id <> h.id
    ORDER BY ci.item_id, c.business_date DESC, c.approved_at DESC NULLS LAST
  ),
  dated AS (
    SELECT m.*, COALESCE(ph.purchase_date, m.business_date) AS effective_day
    FROM public.stock_movements m
    LEFT JOIN public.purchase_headers ph
      ON m.reference_type = 'purchase_header' AND m.reference_id = ph.id
    WHERE m.reference_type IS DISTINCT FROM 'purchase_cancellation'
      AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
      AND (m.reference_type IS DISTINCT FROM 'inventory_counts' OR m.reference_id IS DISTINCT FROM h.id)
  ),
  mov_signed AS (
    SELECT
      m.item_id,
      m.effective_day,
      m.movement_type,
      CASE WHEN m.movement_type IN ('count_adjustment', 'physical_count_adjustment') THEN
        CASE WHEN h.closing_location IS NULL OR h.closing_location = COALESCE(m.destination_location_id, m.source_location_id)
          THEN m.quantity ELSE 0 END
      ELSE
        CASE WHEN (h.closing_location IS NULL OR h.closing_location = m.destination_location_id)
              AND m.movement_type IN ('purchase', 'opening', 'adjustment_inc', 'transfer', 'return')
              AND (m.destination_location_id IS NOT NULL OR m.movement_type IN ('purchase', 'opening', 'adjustment_inc'))
             THEN abs(m.quantity) ELSE 0 END
        - CASE WHEN (h.closing_location IS NULL OR h.closing_location = m.source_location_id)
                AND m.movement_type IN ('transfer', 'issue', 'consumption_issue', 'sale', 'consumption', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss', 'adjustment_dec', 'return')
                AND (m.source_location_id IS NOT NULL OR m.movement_type NOT IN ('transfer', 'return'))
               THEN abs(m.quantity) ELSE 0 END
      END AS delta,
      CASE WHEN (h.closing_location IS NULL OR h.closing_location = m.destination_location_id)
            AND m.movement_type = 'purchase'
            AND m.effective_day >= h.closing_period
            AND m.effective_day <= h.business_date
           THEN abs(m.quantity) ELSE 0 END AS inbound_purchase
    FROM dated m
    WHERE m.effective_day <= h.business_date
  ),
  gap_movs AS (
    SELECT
      m.item_id,
      COALESCE(sum(
        CASE WHEN (h.closing_location IS NULL OR h.closing_location = m.destination_location_id)
              AND m.movement_type IN ('purchase', 'opening', 'adjustment_inc', 'transfer', 'return')
              AND (m.destination_location_id IS NOT NULL OR m.movement_type IN ('purchase', 'opening', 'adjustment_inc'))
             THEN abs(m.quantity) ELSE 0 END
      ), 0) AS post_closing_purchases,
      COALESCE(sum(
        CASE WHEN (h.closing_location IS NULL OR h.closing_location = m.source_location_id)
              AND m.movement_type IN ('transfer', 'issue', 'consumption_issue', 'sale', 'consumption', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss', 'adjustment_dec', 'return')
              AND (m.source_location_id IS NOT NULL OR m.movement_type NOT IN ('transfer', 'return'))
             THEN abs(m.quantity) ELSE 0 END
      ), 0) AS post_closing_issues
    FROM dated m
    WHERE v_has_gap
      AND m.movement_type NOT IN ('count_adjustment', 'physical_count_adjustment')
      AND m.effective_day > h.business_date
      AND m.effective_day < h.closing_measured_on
    GROUP BY m.item_id
  ),
  site_anchor AS (
    SELECT DISTINCT ON (ci.item_id, c.closing_location) ci.item_id, c.closing_location, c.business_date, ci.physical_quantity
    FROM public.inventory_counts c
    JOIN public.inventory_count_items ci ON ci.count_id = c.id
    WHERE h.closing_location IS NULL
      AND c.closing_location IS NOT NULL
      AND c.status = 'approved'
      AND c.business_date < h.closing_period
      AND c.id <> h.id
    ORDER BY ci.item_id, c.closing_location, c.business_date DESC, c.approved_at DESC NULLS LAST
  ),
  site_dates AS (
    SELECT DISTINCT closing_location, business_date FROM site_anchor
  ),
  site_ledger AS (
    SELECT d.closing_location, d.business_date, m.item_id, m.change
    FROM site_dates d
    CROSS JOIN LATERAL public.month_end_movements(d.closing_location, '-infinity'::date, d.business_date) m
  ),
  site_correction AS (
    SELECT a.item_id, sum(a.physical_quantity - COALESCE(sl.change, 0)) AS correction
    FROM site_anchor a
    LEFT JOIN site_ledger sl USING (closing_location, business_date, item_id)
    GROUP BY a.item_id
  ),
  item_movs AS (
    SELECT
      i.id AS item_id,
      COALESCE(sum(ms.delta) FILTER (WHERE ms.effective_day < h.closing_period), 0) AS ledger_open,
      COALESCE(sum(ms.delta) FILTER (WHERE ms.effective_day >= h.closing_period AND ms.effective_day <= h.business_date), 0) AS curr_delta,
      COALESCE(sum(ms.inbound_purchase), 0) AS purchased_qty,
      COALESCE(sum(ms.delta) FILTER (WHERE ms.movement_type = 'opening' AND ms.effective_day = h.closing_period), 0) AS first_open,
      COALESCE(sum(ms.delta) FILTER (WHERE p.item_id IS NOT NULL AND ms.effective_day > p.business_date AND ms.effective_day < h.closing_period), 0) AS since_prior_before_period
    FROM public.inventory_items i
    LEFT JOIN prior p ON p.item_id = i.id
    LEFT JOIN mov_signed ms ON ms.item_id = i.id
    WHERE h.closing_scope ? i.id::text
    GROUP BY i.id
  ),
  history_flags AS (
    SELECT
      i.id AS item_id,
      (
        EXISTS (SELECT 1 FROM public.purchase_lines pl WHERE pl.item_id = i.id)
        OR EXISTS (SELECT 1 FROM public.stock_movements sm WHERE sm.item_id = i.id)
        OR EXISTS (
          SELECT 1 FROM public.inventory_count_items ci
          JOIN public.inventory_counts c ON c.id = ci.count_id
          WHERE ci.item_id = i.id AND c.status = 'approved'
        )
      ) AS has_history
    FROM public.inventory_items i
    WHERE h.closing_scope ? i.id::text
  ),
  final_rows AS (
    SELECT
      im.item_id,
      COALESCE(p.physical_quantity + im.since_prior_before_period, im.ledger_open + COALESCE(sc.correction, 0)) + im.first_open AS opening_qty,
      im.purchased_qty,
      COALESCE(p.physical_quantity + im.since_prior_before_period, im.ledger_open + COALESCE(sc.correction, 0)) + im.curr_delta AS expected_qty,
      CASE WHEN v_has_gap THEN COALESCE(gm.post_closing_purchases, 0) ELSE 0 END AS post_closing_purchases,
      CASE WHEN v_has_gap THEN COALESCE(gm.post_closing_issues, 0) ELSE 0 END AS post_closing_issues,
      public.fn_item_period_end_wac(im.item_id, h.business_date) AS effective_wac,
      hf.has_history
    FROM item_movs im
    LEFT JOIN prior p ON p.item_id = im.item_id
    LEFT JOIN site_correction sc ON sc.item_id = im.item_id
    LEFT JOIN gap_movs gm ON gm.item_id = im.item_id
    JOIN history_flags hf ON hf.item_id = im.item_id
  )
  SELECT COALESCE(jsonb_object_agg(
    item_id::text,
    jsonb_build_object(
      'opening', round(opening_qty, 3),
      'purchased', round(purchased_qty, 3),
      'expected', round(expected_qty, 3),
      'has_balance', (opening_qty > 0 OR purchased_qty > 0 OR expected_qty > 0),
      'has_history', has_history,
      'post_closing_purchases', round(post_closing_purchases, 3),
      'post_closing_issues', round(post_closing_issues, 3),
      'post_closing_delta', round(post_closing_purchases - post_closing_issues, 3),
      'effective_wac', round(effective_wac, 6)
    )
  ), '{}'::jsonb)
  INTO v_result
  FROM final_rows;

  RETURN jsonb_build_object(
    'balances', v_result,
    'closing_date', h.business_date,
    'measured_on', h.closing_measured_on,
    'has_post_closing_gap', v_has_gap
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_admin_get_count_active_balances(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_admin_get_count_active_balances(uuid) TO service_role;

-- 5. Update public.fn_set_item_opening_wac_for_count (SECURITY DEFINER, locked service_role-only)
CREATE OR REPLACE FUNCTION public.fn_set_item_opening_wac_for_count(
  p_item_id uuid,
  p_wac numeric,
  p_location_id uuid DEFAULT NULL,
  p_actor_id uuid DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_item public.inventory_items%rowtype;
  v_draft_cutoff date := NULL;
  v_period_wac numeric := 0;
  v_old_fallback numeric := 0;
  v_new_wac numeric := ROUND(p_wac, 6);
BEGIN
  IF p_wac IS NULL OR p_wac <= 0 OR p_wac >= 100000000 THEN
    RAISE EXCEPTION 'INVALID_WAC_VALUE';
  END IF;

  SELECT * INTO v_item
  FROM public.inventory_items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ITEM_NOT_FOUND';
  END IF;

  SELECT max(business_date) INTO v_draft_cutoff
  FROM public.inventory_counts
  WHERE closing_period IS NOT NULL
    AND status = 'draft'
    AND (closing_scope ? p_item_id::text);

  IF v_draft_cutoff IS NOT NULL THEN
    v_period_wac := public.fn_item_period_end_wac(p_item_id, v_draft_cutoff);
  ELSE
    v_period_wac := GREATEST(COALESCE(v_item.current_weighted_average_cost, 0), COALESCE(v_item.fallback_wac, 0));
  END IF;

  IF v_period_wac > 0 THEN
    RAISE EXCEPTION 'ITEM_ALREADY_COSTED';
  END IF;

  v_old_fallback := COALESCE(v_item.fallback_wac, 0);

  UPDATE public.inventory_items
  SET fallback_wac = v_new_wac,
      current_weighted_average_cost = CASE
        WHEN COALESCE(current_weighted_average_cost, 0) <= 0 THEN v_new_wac
        ELSE current_weighted_average_cost
      END,
      is_costed = true,
      updated_at = now()
  WHERE id = p_item_id;

  INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_values, new_values)
  VALUES (
    p_actor_id,
    'UPDATE',
    'Inventory Fallback WAC',
    p_item_id::text,
    jsonb_build_object('item_code', v_item.item_code, 'wac', v_old_fallback, 'period_wac', v_period_wac),
    jsonb_build_object('item_code', v_item.item_code, 'wac', v_new_wac, 'location_id', p_location_id, 'cutoff_date', v_draft_cutoff, 'source', 'month_end_count')
  );

  RETURN jsonb_build_object(
    'itemId', p_item_id,
    'oldWac', v_period_wac,
    'newWac', v_new_wac
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_set_item_opening_wac_for_count(uuid, numeric, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_set_item_opening_wac_for_count(uuid, numeric, uuid, uuid) TO service_role;

-- 6. Housekeeping P&L variable-cost alignment in public.get_month_end_summary
CREATE OR REPLACE FUNCTION public.get_month_end_summary(p_month text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_start date;
  v_end date;
  v_year integer;
  v_mon integer;

  v_order_count integer := 0;
  v_gross_sales numeric;
  v_discounts numeric;
  v_net_sales numeric;
  v_gst numeric;
  v_grand_total numeric;
  v_total_pax integer;
  v_apc numeric;
  v_foc_billing numeric;
  v_food_cost_sales_basis numeric;

  v_lancho_net numeric := 0;
  v_lancho_pct numeric := 0;
  v_lancho_comm numeric := 0;
  v_taxi_comm numeric := 0;
  v_taxi_count integer := 0;

  v_total_purchases numeric := 0;
  v_conveyance_total numeric := 0;
  v_purchase_categories jsonb := '[]'::jsonb;

  v_has_opening boolean := false;
  v_has_closing boolean := false;
  v_opening_total numeric := null;
  v_closing_total numeric := null;
  v_actual_issues_total numeric := null;
  v_valuation_rows jsonb := '[]'::jsonb;

  v_mineral_water jsonb;

  v_salary_total numeric := null;
  v_salary_count integer := 0;
  v_diesel_cost numeric := null;
  v_lpg_extra_cost numeric := null;
  v_electricity_cost numeric := null;
  v_expense_rows jsonb := '[]'::jsonb;
  v_expenses_total numeric := 0;

  -- 12 MIS bucket purchase totals
  v_dairy_purchases numeric := 0;
  v_mandi_purchases numeric := 0;
  v_grocery_purchases numeric := 0;
  v_beverages_purchases numeric := 0;
  v_ice_cream_purchases numeric := 0;
  v_packaging_purchases numeric := 0;
  v_fuel_purchases numeric := 0;
  v_housekeeping_purchases numeric := 0;
  v_decor_purchases numeric := 0;
  v_admin_purchases numeric := 0;
  v_camel_purchases numeric := 0;
  v_others_purchases numeric := 0;

  -- Fuel sub-lines (detected within Fuel without double-counting)
  v_lpg_purchases numeric := 0;
  v_coal_purchases numeric := 0;
  v_diesel_purchases numeric := 0;
  v_petrol_purchases numeric := 0;
  v_water_purchases numeric := 0;

  v_food_purchases numeric := 0;
  v_food_opening numeric := null;
  v_food_closing numeric := null;
  v_bev_opening numeric := null;
  v_bev_closing numeric := null;
  v_ice_opening numeric := null;
  v_ice_closing numeric := null;
  v_hk_opening numeric := null;
  v_hk_closing numeric := null;
  v_hk_net_expense numeric := null;

  v_calc_food_cost numeric := null;
  v_calc_beverages_cost numeric := null;
  v_calc_ice_cream_cost numeric := null;
  v_total_fb_cogs numeric := null;
  v_actual_food_cost numeric := null;
  v_food_cost_pct numeric := null;
  v_actual_food_cost_pct numeric := null;

  v_fixed_costs numeric := null;
  v_variable_costs numeric := null;
  v_total_operating_expenses numeric := null;
  v_net_profit numeric := null;
  v_avg_op_cost_pax numeric := null;
  v_avg_profit_pax numeric := null;
  v_breakeven_sales numeric := null;

  v_weeks jsonb := '[]'::jsonb;
  v_item_consumption jsonb := '[]'::jsonb;
BEGIN
  IF p_month IS NULL OR p_month !~ '^\d{4}-\d{2}$' THEN
    RAISE EXCEPTION 'Invalid month format. Expected YYYY-MM.';
  END IF;

  v_start := (p_month || '-01')::date;
  v_end := (v_start + interval '1 month - 1 day')::date;
  v_year := extract(year FROM v_start)::integer;
  v_mon := extract(month FROM v_start)::integer;

  -- 1. Sales & PAX
  SELECT
    count(*),
    sum(gross_amount),
    sum(discount_amount),
    sum(net_sales),
    sum(tax_amount),
    sum(grand_total),
    sum(covers_pax),
    coalesce(sum(net_sales) FILTER (
      WHERE upper(coalesce(area,'')) = 'LANCHO'
         OR upper(coalesce(order_type,'')) = 'LANCHO'
         OR lower(coalesce(payment_type,'')) LIKE '%lancho%'
    ), 0)
  INTO
    v_order_count, v_gross_sales, v_discounts, v_net_sales, v_gst, v_grand_total, v_total_pax, v_lancho_net
  FROM sales_orders
  WHERE business_date BETWEEN v_start AND v_end
    AND lower(coalesce(status,'')) NOT IN ('cancelled', 'void');

  IF v_order_count > 0 THEN
    SELECT coalesce(sum(coalesce(taxable_amount, grand_total, 0)), 0)
    INTO v_foc_billing
    FROM sales_complimentary_orders
    WHERE business_date BETWEEN v_start AND v_end;

    v_apc := CASE WHEN coalesce(v_total_pax, 0) > 0 THEN round(v_net_sales / v_total_pax, 2) ELSE null END;
    v_food_cost_sales_basis := coalesce(v_net_sales, 0) + coalesce(v_foc_billing, 0);
  ELSE
    v_gross_sales := null;
    v_discounts := null;
    v_net_sales := null;
    v_gst := null;
    v_grand_total := null;
    v_total_pax := null;
    v_apc := null;
    v_foc_billing := null;
    v_food_cost_sales_basis := null;
  END IF;

  -- 2. Commissions
  SELECT coalesce(max(commission_percent), 0)
  INTO v_lancho_pct
  FROM payment_methods
  WHERE is_active AND lower(name) LIKE '%lancho%';

  v_lancho_comm := round(coalesce(v_lancho_net, 0) * coalesce(v_lancho_pct, 0) / 100.0, 2);

  SELECT count(*), coalesce(sum(coalesce(actual_amount, eligible_amount, 0)), 0)
  INTO v_taxi_count, v_taxi_comm
  FROM taxi_visits
  WHERE business_date BETWEEN v_start AND v_end
    AND voided_at IS NULL;

  -- 3. Purchases Breakdown (12 canonical MIS buckets + defensive legacy normalization)
  SELECT coalesce(sum(net_amount), 0), coalesce(sum(conveyance_amount), 0)
  INTO v_total_purchases, v_conveyance_total
  FROM purchase_headers
  WHERE coalesce(purchase_date, business_date) BETWEEN v_start AND v_end
    AND coalesce(status, 'approved') NOT IN ('cancelled', 'draft');

  -- Sub-lines for Fuel (LPG / Coal / Diesel / Petrol) and Mineral Water display (never double-counted!)
  SELECT
    coalesce(sum(pl.total_amount) FILTER (
      WHERE lower(ii.name) LIKE '%lpg%' OR lower(ii.name) LIKE '%gas%'
    ), 0),
    coalesce(sum(pl.total_amount) FILTER (
      WHERE lower(ii.name) LIKE '%coal%' OR lower(ii.name) LIKE '%koyla%'
    ), 0),
    coalesce(sum(pl.total_amount) FILTER (
      WHERE lower(ii.name) LIKE '%diesel%' OR lower(ii.name) LIKE '%hsd%'
    ), 0),
    coalesce(sum(pl.total_amount) FILTER (
      WHERE lower(ii.name) LIKE '%petrol%'
    ), 0)
  INTO v_lpg_purchases, v_coal_purchases, v_diesel_purchases, v_petrol_purchases
  FROM purchase_lines pl
  JOIN purchase_headers ph ON ph.id = pl.purchase_id
  JOIN inventory_items ii ON ii.id = pl.item_id
  LEFT JOIN inventory_categories ic ON ic.id = ii.category_id
  WHERE coalesce(ph.purchase_date, ph.business_date) BETWEEN v_start AND v_end
    AND coalesce(ph.status, 'approved') NOT IN ('cancelled', 'draft')
    AND CASE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Others')
          WHEN 'Gas' THEN 'Fuel'
          WHEN 'Koyla' THEN 'Fuel'
          ELSE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Others')
        END = 'Fuel';

  SELECT coalesce(sum(pl.total_amount), 0)
  INTO v_water_purchases
  FROM purchase_lines pl
  JOIN purchase_headers ph ON ph.id = pl.purchase_id
  JOIN inventory_items ii ON ii.id = pl.item_id
  WHERE coalesce(ph.purchase_date, ph.business_date) BETWEEN v_start AND v_end
    AND coalesce(ph.status, 'approved') NOT IN ('cancelled', 'draft')
    AND (
      ii.accounting_classification = 'Mineral Water'
      OR lower(ii.name) LIKE '%water bottle%'
      OR lower(ii.name) LIKE '%mineral water%'
    );

  WITH raw_lines AS (
    SELECT
      ii.id AS item_id,
      ii.name AS item_name,
      ii.name_hi AS item_name_hi,
      ii.item_code AS sku,
      coalesce(u.symbol, '') AS unit_symbol,
      coalesce(ic.name, 'Uncategorized') AS sub_cat,
      coalesce(ic.name_hi, ic.name, 'अन्य') AS sub_cat_hi,
      pl.quantity,
      pl.total_amount,
      CASE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Others')
        WHEN 'Dairy' THEN 'dairy'
        WHEN 'Mandi' THEN 'mandi'
        WHEN 'Grocery' THEN 'grocery'
        WHEN 'Beverages' THEN 'beverages'
        WHEN 'Mineral Water' THEN 'beverages'
        WHEN 'Ice Cream' THEN 'ice_cream'
        WHEN 'Packaging & Disposables' THEN 'packaging_disposables'
        WHEN 'Fuel' THEN 'fuel'
        WHEN 'Gas' THEN 'fuel'
        WHEN 'Koyla' THEN 'fuel'
        WHEN 'Housekeeping' THEN 'housekeeping'
        WHEN 'Decor & Events' THEN 'decor_events'
        WHEN 'Administrative' THEN 'administrative'
        WHEN 'Camel' THEN 'camel'
        ELSE 'others'
      END AS acct_group
    FROM purchase_lines pl
    JOIN purchase_headers ph ON ph.id = pl.purchase_id
    JOIN inventory_items ii ON ii.id = pl.item_id
    LEFT JOIN inventory_categories ic ON ic.id = ii.category_id
    LEFT JOIN units u ON u.id = ii.unit_id
    WHERE coalesce(ph.purchase_date, ph.business_date) BETWEEN v_start AND v_end
      AND coalesce(ph.status, 'approved') NOT IN ('cancelled', 'draft')
  ),
  all_lines AS (
    SELECT * FROM raw_lines
    UNION ALL
    SELECT
      null::uuid AS item_id,
      'Conveyance / Freight' AS item_name,
      'किराया / ढुलाई' AS item_name_hi,
      'FREIGHT' AS sku,
      '' AS unit_symbol,
      'Conveyance & Freight' AS sub_cat,
      'किराया एवं ढुलाई' AS sub_cat_hi,
      1::numeric AS quantity,
      v_conveyance_total AS total_amount,
      'others' AS acct_group
    WHERE v_conveyance_total > 0
  ),
  item_agg AS (
    SELECT
      acct_group, sub_cat, sub_cat_hi,
      coalesce(item_id::text, sku) AS item_key,
      item_name, item_name_hi, sku, unit_symbol,
      sum(quantity) AS qty,
      sum(total_amount) AS total,
      count(*) AS line_count
    FROM all_lines
    GROUP BY acct_group, sub_cat, sub_cat_hi, coalesce(item_id::text, sku), item_name, item_name_hi, sku, unit_symbol
  ),
  sub_agg AS (
    SELECT
      acct_group, sub_cat, sub_cat_hi,
      sum(total) AS total,
      sum(line_count) AS line_count,
      jsonb_agg(jsonb_build_object(
        'id', item_key,
        'name', item_name,
        'name_hi', item_name_hi,
        'sku', sku,
        'unit', unit_symbol,
        'qty', round(qty, 3),
        'avg_rate', CASE WHEN qty > 0 THEN round(total / qty, 2) ELSE 0 END,
        'total', round(total, 2),
        'line_count', line_count
      ) ORDER BY total DESC) AS items
    FROM item_agg
    GROUP BY acct_group, sub_cat, sub_cat_hi
  ),
  grp_agg AS (
    SELECT
      acct_group,
      sum(total) AS total,
      sum(line_count) AS line_count,
      jsonb_agg(jsonb_build_object(
        'name', sub_cat,
        'name_hi', sub_cat_hi,
        'total', round(total, 2),
        'line_count', line_count,
        'items', items
      ) ORDER BY total DESC) AS subcategories
    FROM sub_agg
    GROUP BY acct_group
  )
  SELECT
    coalesce(jsonb_agg(jsonb_build_object(
      'key', acct_group,
      'total', round(total, 2),
      'share_pct', CASE WHEN v_total_purchases > 0 THEN round(total * 100.0 / v_total_purchases, 2) ELSE 0 END,
      'line_count', line_count,
      'subcategories', subcategories
    ) ORDER BY total DESC), '[]'::jsonb),
    coalesce(sum(total) FILTER (WHERE acct_group = 'dairy'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'mandi'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'grocery'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'beverages'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'ice_cream'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'packaging_disposables'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'fuel'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'housekeeping'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'decor_events'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'administrative'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'camel'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'others'), 0)
  INTO
    v_purchase_categories,
    v_dairy_purchases, v_mandi_purchases, v_grocery_purchases,
    v_beverages_purchases, v_ice_cream_purchases, v_packaging_purchases,
    v_fuel_purchases, v_housekeeping_purchases, v_decor_purchases,
    v_admin_purchases, v_camel_purchases, v_others_purchases
  FROM grp_agg;

  -- Kitchen Food Cost purchases = Dairy + Mandi + Grocery (keeps Coffee & Tea in Grocery)
  v_food_purchases := v_dairy_purchases + v_mandi_purchases + v_grocery_purchases;

  -- 4. Stock Valuation across all 12 MIS buckets
  SELECT exists(
    SELECT 1 FROM inventory_counts
    WHERE status = 'approved' AND closing_snapshot IS NOT NULL AND closing_period < v_start
  ) INTO v_has_opening;

  SELECT exists(
    SELECT 1 FROM inventory_counts
    WHERE status = 'approved' AND closing_snapshot IS NOT NULL AND closing_period = v_start
  ) INTO v_has_closing;

  WITH prior_snap AS (
    SELECT distinct ON (x->>'item_id')
      (x->>'item_id')::uuid AS item_id,
      coalesce((x->>'physical')::numeric, 0) * coalesce((x->>'wac_cost')::numeric, 0) AS val
    FROM inventory_counts c,
      LATERAL jsonb_array_elements(c.closing_snapshot) x
    WHERE c.status = 'approved' AND c.closing_snapshot IS NOT NULL AND c.closing_period < v_start
    ORDER BY x->>'item_id', c.closing_period DESC, c.approved_at DESC
  ),
  curr_snap AS (
    SELECT distinct ON (x->>'item_id')
      (x->>'item_id')::uuid AS item_id,
      coalesce((x->>'physical')::numeric, 0) * coalesce((x->>'wac_cost')::numeric, 0) AS val
    FROM inventory_counts c,
      LATERAL jsonb_array_elements(c.closing_snapshot) x
    WHERE c.status = 'approved' AND c.closing_snapshot IS NOT NULL AND c.closing_period = v_start
    ORDER BY x->>'item_id', c.approved_at DESC
  ),
  item_bucket AS (
    SELECT
      ii.id AS item_id,
      CASE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Others')
        WHEN 'Dairy' THEN 'dairy'
        WHEN 'Mandi' THEN 'mandi'
        WHEN 'Grocery' THEN 'grocery'
        WHEN 'Beverages' THEN 'beverages'
        WHEN 'Mineral Water' THEN 'beverages'
        WHEN 'Ice Cream' THEN 'ice_cream'
        WHEN 'Packaging & Disposables' THEN 'packaging_disposables'
        WHEN 'Fuel' THEN 'fuel'
        WHEN 'Gas' THEN 'fuel'
        WHEN 'Koyla' THEN 'fuel'
        WHEN 'Housekeeping' THEN 'housekeeping'
        WHEN 'Decor & Events' THEN 'decor_events'
        WHEN 'Administrative' THEN 'administrative'
        WHEN 'Camel' THEN 'camel'
        ELSE 'others'
      END AS bucket
    FROM inventory_items ii
    LEFT JOIN inventory_categories ic ON ic.id = ii.category_id
  ),
  pur_bucket AS (
    SELECT ib.bucket, sum(pl.total_amount) AS pur_val
    FROM purchase_lines pl
    JOIN purchase_headers ph ON ph.id = pl.purchase_id
    JOIN item_bucket ib ON ib.item_id = pl.item_id
    WHERE coalesce(ph.purchase_date, ph.business_date) BETWEEN v_start AND v_end
      AND coalesce(ph.status, 'approved') NOT IN ('cancelled', 'draft')
    GROUP BY ib.bucket
  ),
  iss_bucket AS (
    SELECT
      ib.bucket,
      sum(abs(coalesce(sm.total_value, sm.quantity * coalesce(sm.unit_cost, 0)))) AS iss_val
    FROM stock_movements sm
    JOIN item_bucket ib ON ib.item_id = sm.item_id
    WHERE sm.business_date BETWEEN v_start AND v_end
      AND sm.movement_type IN ('issue', 'consumption_issue', 'consumption', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss')
    GROUP BY ib.bucket
  ),
  open_bucket AS (
    SELECT ib.bucket, sum(p.val) AS open_val FROM prior_snap p JOIN item_bucket ib ON ib.item_id = p.item_id GROUP BY ib.bucket
  ),
  close_bucket AS (
    SELECT ib.bucket, sum(c.val) AS close_val FROM curr_snap c JOIN item_bucket ib ON ib.item_id = c.item_id GROUP BY ib.bucket
  ),
  buckets(bucket, ord) AS (
    VALUES
      ('dairy', 1),
      ('mandi', 2),
      ('grocery', 3),
      ('beverages', 4),
      ('ice_cream', 5),
      ('packaging_disposables', 6),
      ('fuel', 7),
      ('housekeeping', 8),
      ('decor_events', 9),
      ('administrative', 10),
      ('camel', 11),
      ('others', 12)
  ),
  joined AS (
    SELECT
      b.bucket,
      b.ord,
      CASE WHEN v_has_opening THEN round(coalesce(o.open_val, 0), 2) ELSE null END AS opening_val,
      round(coalesce(p.pur_val, 0) + CASE WHEN b.bucket = 'others' THEN v_conveyance_total ELSE 0 END, 2) AS purchase_val,
      CASE WHEN v_has_closing THEN round(coalesce(cl.close_val, 0), 2) ELSE null END AS closing_val,
      CASE WHEN exists(SELECT 1 FROM iss_bucket) THEN round(coalesce(i.iss_val, 0), 2) ELSE null END AS actual_val
    FROM buckets b
    LEFT JOIN open_bucket o ON o.bucket = b.bucket
    LEFT JOIN pur_bucket p ON p.bucket = b.bucket
    LEFT JOIN close_bucket cl ON cl.bucket = b.bucket
    LEFT JOIN iss_bucket i ON i.bucket = b.bucket
  )
  SELECT
    jsonb_agg(jsonb_build_object(
      'key', bucket,
      'opening', opening_val,
      'purchases', purchase_val,
      'closing', closing_val,
      'calculated', CASE WHEN opening_val IS NOT NULL AND closing_val IS NOT NULL THEN round(opening_val + purchase_val - closing_val, 2) ELSE null END,
      'actual', actual_val,
      'variance', CASE WHEN opening_val IS NOT NULL AND closing_val IS NOT NULL AND actual_val IS NOT NULL
                       THEN round((opening_val + purchase_val - closing_val) - actual_val, 2) ELSE null END
    ) ORDER BY ord),
    sum(opening_val),
    sum(closing_val),
    sum(actual_val),
    sum(opening_val) FILTER (WHERE bucket IN ('grocery', 'dairy', 'mandi')),
    sum(closing_val) FILTER (WHERE bucket IN ('grocery', 'dairy', 'mandi')),
    sum(opening_val) FILTER (WHERE bucket = 'beverages'),
    sum(closing_val) FILTER (WHERE bucket = 'beverages'),
    sum(opening_val) FILTER (WHERE bucket = 'ice_cream'),
    sum(closing_val) FILTER (WHERE bucket = 'ice_cream'),
    sum(opening_val) FILTER (WHERE bucket = 'housekeeping'),
    sum(closing_val) FILTER (WHERE bucket = 'housekeeping'),
    sum(actual_val) FILTER (WHERE bucket IN ('grocery', 'dairy', 'mandi'))
  INTO
    v_valuation_rows,
    v_opening_total, v_closing_total, v_actual_issues_total,
    v_food_opening, v_food_closing,
    v_bev_opening, v_bev_closing,
    v_ice_opening, v_ice_closing,
    v_hk_opening, v_hk_closing,
    v_actual_food_cost
  FROM joined;

  -- 5. Mineral Water Economics (preserved intact by item name + legacy classification)
  WITH mw_items AS (
    SELECT id FROM inventory_items
    WHERE accounting_classification = 'Mineral Water'
       OR lower(name) LIKE '%water bottle%'
       OR lower(name) LIKE '%mineral water%'
  ),
  mw_open AS (
    SELECT
      sum(coalesce((x->>'physical')::numeric, 0)) AS qty,
      sum(coalesce((x->>'physical')::numeric, 0) * coalesce((x->>'wac_cost')::numeric, 0)) AS val
    FROM inventory_counts c, LATERAL jsonb_array_elements(c.closing_snapshot) x
    WHERE c.status = 'approved' AND c.closing_snapshot IS NOT NULL AND c.closing_period < v_start
      AND (x->>'item_id')::uuid IN (SELECT id FROM mw_items)
      AND c.closing_period = (
        SELECT max(closing_period) FROM inventory_counts
        WHERE status = 'approved' AND closing_snapshot IS NOT NULL AND closing_period < v_start
      )
  ),
  mw_close AS (
    SELECT
      sum(coalesce((x->>'physical')::numeric, 0)) AS qty,
      sum(coalesce((x->>'physical')::numeric, 0) * coalesce((x->>'wac_cost')::numeric, 0)) AS val
    FROM inventory_counts c, LATERAL jsonb_array_elements(c.closing_snapshot) x
    WHERE c.status = 'approved' AND c.closing_snapshot IS NOT NULL AND c.closing_period = v_start
      AND (x->>'item_id')::uuid IN (SELECT id FROM mw_items)
  ),
  mw_pur AS (
    SELECT coalesce(sum(pl.quantity), 0) AS qty, coalesce(sum(pl.total_amount), 0) AS val
    FROM purchase_lines pl
    JOIN purchase_headers ph ON ph.id = pl.purchase_id
    WHERE pl.item_id IN (SELECT id FROM mw_items)
      AND coalesce(ph.purchase_date, ph.business_date) BETWEEN v_start AND v_end
      AND coalesce(ph.status, 'approved') NOT IN ('cancelled', 'draft')
  ),
  mw_sales AS (
    SELECT coalesce(sum(quantity), 0) AS qty, coalesce(sum(net_sales), 0) AS rev
    FROM sales_order_items
    WHERE business_date BETWEEN v_start AND v_end
      AND lower(coalesce(status,'')) NOT IN ('cancelled', 'void')
      AND (lower(item_name) LIKE '%mineral water%' OR lower(item_name) LIKE '%water bottle%')
  )
  SELECT jsonb_build_object(
    'opening_qty', CASE WHEN v_has_opening THEN round(coalesce((SELECT qty FROM mw_open), 0), 2) ELSE null END,
    'opening_value', CASE WHEN v_has_opening THEN round(coalesce((SELECT val FROM mw_open), 0), 2) ELSE null END,
    'purchased_qty', round((SELECT qty FROM mw_pur), 2),
    'purchased_value', round((SELECT val FROM mw_pur), 2),
    'avg_purchase_rate', CASE WHEN (SELECT qty FROM mw_pur) > 0 THEN round((SELECT val / qty FROM mw_pur), 2) ELSE null END,
    'sold_qty', CASE WHEN v_order_count > 0 THEN round((SELECT qty FROM mw_sales), 2) ELSE null END,
    'sold_revenue', CASE WHEN v_order_count > 0 THEN round((SELECT rev FROM mw_sales), 2) ELSE null END,
    'avg_selling_price', CASE WHEN (SELECT qty FROM mw_sales) > 0 THEN round((SELECT rev / qty FROM mw_sales), 2) ELSE null END,
    'closing_qty', CASE WHEN v_has_closing THEN round(coalesce((SELECT qty FROM mw_close), 0), 2) ELSE null END,
    'closing_value', CASE WHEN v_has_closing THEN round(coalesce((SELECT val FROM mw_close), 0), 2) ELSE null END,
    'gross_profit', CASE
      WHEN v_order_count > 0 AND (SELECT qty FROM mw_sales) > 0 AND (SELECT qty FROM mw_pur) > 0
      THEN round((SELECT rev FROM mw_sales) - ((SELECT qty FROM mw_sales) * (SELECT val / qty FROM mw_pur)), 2)
      ELSE null
    END,
    'margin_pct', CASE
      WHEN v_order_count > 0 AND (SELECT rev FROM mw_sales) > 0 AND (SELECT qty FROM mw_pur) > 0
      THEN round((((SELECT rev FROM mw_sales) - ((SELECT qty FROM mw_sales) * (SELECT val / qty FROM mw_pur))) * 100.0) / (SELECT rev FROM mw_sales), 2)
      ELSE null
    END
  ) INTO v_mineral_water;

  -- 6. Salaries, Utilities & Expenses
  SELECT count(*), sum(coalesce(net_earned_salary, 0))
  INTO v_salary_count, v_salary_total
  FROM employee_salary_periods
  WHERE salary_year = v_year AND salary_month_num = v_mon;
  IF v_salary_count = 0 THEN v_salary_total := null; END IF;

  SELECT sum(total_cost) INTO v_diesel_cost
  FROM diesel_transactions
  WHERE coalesce(transaction_date, business_date) BETWEEN v_start AND v_end;

  SELECT sum(total_cost) INTO v_lpg_extra_cost
  FROM lpg_transactions
  WHERE coalesce(transaction_date, business_date) BETWEEN v_start AND v_end;

  SELECT sum(coalesce(operational_bill_cost, current_bill_amount, 0)) INTO v_electricity_cost
  FROM electricity_bill_reconciliations
  WHERE billing_period_start <= v_end AND billing_period_end >= v_start;

  SELECT
    coalesce(jsonb_agg(row_obj ORDER BY disp_order, cat_name), '[]'::jsonb),
    coalesce(sum(amt), 0)
  INTO v_expense_rows, v_expenses_total
  FROM (
    SELECT
      coalesce(ec.display_order, 999) AS disp_order,
      coalesce(ec.name, 'Miscellaneous') AS cat_name,
      sum(e.amount) AS amt,
      jsonb_build_object(
        'category_id', ec.id,
        'name', coalesce(ec.name, 'Miscellaneous'),
        'name_hi', coalesce(ec.name_hi, ec.name, 'विविध'),
        'amount', round(sum(e.amount), 2),
        'count', count(*)
      ) AS row_obj
    FROM expenses e
    LEFT JOIN expense_categories ec ON ec.id = e.category_id
    WHERE coalesce(e.expense_date, e.business_date) BETWEEN v_start AND v_end
    GROUP BY ec.id, ec.name, ec.name_hi, ec.display_order
  ) sub;

  -- 7. Derived P&L & Executive KPIs (ZERO double-counting across 12 buckets!)
  IF v_food_opening IS NOT NULL AND v_food_closing IS NOT NULL THEN
    v_calc_food_cost := round(v_food_opening + v_food_purchases - v_food_closing, 2);
  END IF;
  IF v_bev_opening IS NOT NULL AND v_bev_closing IS NOT NULL THEN
    v_calc_beverages_cost := round(v_bev_opening + v_beverages_purchases - v_bev_closing, 2);
  END IF;
  IF v_ice_opening IS NOT NULL AND v_ice_closing IS NOT NULL THEN
    v_calc_ice_cream_cost := round(v_ice_opening + v_ice_cream_purchases - v_ice_closing, 2);
  END IF;

  v_total_fb_cogs := round(
    coalesce(v_calc_food_cost, v_food_purchases)
    + coalesce(v_calc_beverages_cost, v_beverages_purchases)
    + coalesce(v_calc_ice_cream_cost, v_ice_cream_purchases),
    2
  );

  IF coalesce(v_food_cost_sales_basis, 0) > 0 THEN
    IF v_calc_food_cost IS NOT NULL THEN
      v_food_cost_pct := round(v_calc_food_cost * 100.0 / v_food_cost_sales_basis, 2);
    END IF;
    IF v_actual_food_cost IS NOT NULL THEN
      v_actual_food_cost_pct := round(v_actual_food_cost * 100.0 / v_food_cost_sales_basis, 2);
    END IF;
  END IF;

  v_fixed_costs := coalesce(v_salary_total, 0) + coalesce(v_electricity_cost, 0) + coalesce(v_expenses_total, 0);
  IF v_salary_total IS NULL AND v_electricity_cost IS NULL AND v_expenses_total = 0 THEN
    v_fixed_costs := null;
  END IF;

  v_hk_net_expense := CASE
    WHEN v_hk_opening IS NOT NULL AND v_hk_closing IS NOT NULL
      THEN round(v_hk_opening + v_housekeeping_purchases - v_hk_closing, 2)
    ELSE null
  END;

  -- Every single purchase rupee appears in EXACTLY ONE term below:
  v_variable_costs :=
    coalesce(v_calc_food_cost, v_food_purchases)               -- Dairy + Mandi + Grocery
    + coalesce(v_calc_beverages_cost, v_beverages_purchases)   -- Beverages (incl. Mineral Water)
    + coalesce(v_calc_ice_cream_cost, v_ice_cream_purchases)   -- Ice Cream
    + coalesce(v_packaging_purchases, 0)                       -- Packaging & Disposables
    + coalesce(v_fuel_purchases, 0)                            -- Fuel (LPG + Coal + HSD + Petrol bills)
    + coalesce(v_lpg_extra_cost, 0) + coalesce(v_diesel_cost, 0) -- Extra utility tables (non-purchase_lines)
    + coalesce(v_hk_net_expense, v_housekeeping_purchases, 0)  -- Housekeeping (net when opening & closing exist)
    + coalesce(v_decor_purchases, 0)                           -- Decor & Events
    + coalesce(v_admin_purchases, 0)                           -- Administrative
    + coalesce(v_camel_purchases, 0)                           -- Camel
    + coalesce(v_taxi_comm, 0) + coalesce(v_lancho_comm, 0)    -- Commissions
    + coalesce(v_others_purchases, 0);                         -- Others (incl. freight)

  v_total_operating_expenses := round(coalesce(v_variable_costs, 0) + coalesce(v_fixed_costs, 0), 2);
  IF v_net_sales IS NOT NULL THEN
    v_net_profit := round(v_net_sales - v_total_operating_expenses, 2);
    IF coalesce(v_total_pax, 0) > 0 THEN
      v_avg_op_cost_pax := round(v_total_operating_expenses / v_total_pax, 2);
      v_avg_profit_pax := round(v_net_profit / v_total_pax, 2);
    END IF;
    IF v_fixed_costs IS NOT NULL AND v_net_sales > 0 AND (1 - (v_variable_costs / v_net_sales)) > 0 THEN
      v_breakeven_sales := round(v_fixed_costs / (1 - (v_variable_costs / v_net_sales)), 2);
    END IF;
  END IF;

  -- 8. Weekly -> Daily Breakdown (defensive normalization of legacy labels)
  WITH days_series AS (
    SELECT d::date AS day,
      ((extract(day FROM d)::integer - 1) / 7) + 1 AS week_num
    FROM generate_series(v_start, v_end, interval '1 day') d
  ),
  daily_sales AS (
    SELECT business_date AS day,
      sum(gross_amount) AS gross_sales,
      sum(net_sales) AS net_sales,
      sum(covers_pax) AS pax
    FROM sales_orders
    WHERE business_date BETWEEN v_start AND v_end
      AND lower(coalesce(status,'')) NOT IN ('cancelled', 'void')
    GROUP BY business_date
  ),
  daily_pur_raw AS (
    SELECT
      coalesce(ph.purchase_date, ph.business_date) AS day,
      pl.total_amount,
      ii.name AS item_name,
      CASE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Others')
        WHEN 'Dairy' THEN 'dairy'
        WHEN 'Mandi' THEN 'mandi'
        WHEN 'Grocery' THEN 'grocery'
        WHEN 'Beverages' THEN 'beverages'
        WHEN 'Mineral Water' THEN 'beverages'
        WHEN 'Ice Cream' THEN 'ice_cream'
        WHEN 'Packaging & Disposables' THEN 'packaging_disposables'
        WHEN 'Fuel' THEN 'fuel'
        WHEN 'Gas' THEN 'fuel'
        WHEN 'Koyla' THEN 'fuel'
        WHEN 'Housekeeping' THEN 'housekeeping'
        WHEN 'Decor & Events' THEN 'decor_events'
        WHEN 'Administrative' THEN 'administrative'
        WHEN 'Camel' THEN 'camel'
        ELSE 'others'
      END AS bucket
    FROM purchase_lines pl
    JOIN purchase_headers ph ON ph.id = pl.purchase_id
    JOIN inventory_items ii ON ii.id = pl.item_id
    LEFT JOIN inventory_categories ic ON ic.id = ii.category_id
    WHERE coalesce(ph.purchase_date, ph.business_date) BETWEEN v_start AND v_end
      AND coalesce(ph.status, 'approved') NOT IN ('cancelled', 'draft')
  ),
  daily_pur AS (
    SELECT day,
      sum(total_amount) FILTER (WHERE bucket = 'grocery') AS grocery,
      sum(total_amount) FILTER (WHERE bucket = 'dairy') AS dairy,
      sum(total_amount) FILTER (WHERE bucket = 'mandi') AS mandi,
      sum(total_amount) FILTER (WHERE bucket = 'beverages') AS beverages,
      sum(total_amount) FILTER (WHERE bucket = 'ice_cream') AS ice_cream,
      sum(total_amount) FILTER (WHERE bucket = 'packaging_disposables') AS packaging_disposables,
      sum(total_amount) FILTER (WHERE bucket = 'fuel') AS fuel,
      sum(total_amount) FILTER (WHERE bucket = 'housekeeping') AS housekeeping,
      sum(total_amount) FILTER (WHERE bucket = 'decor_events') AS decor_events,
      sum(total_amount) FILTER (WHERE bucket = 'administrative') AS administrative,
      sum(total_amount) FILTER (WHERE bucket = 'camel') AS camel,
      sum(total_amount) FILTER (WHERE bucket = 'fuel' AND (lower(item_name) LIKE '%lpg%' OR lower(item_name) LIKE '%gas%')) AS lpg,
      sum(total_amount) FILTER (WHERE bucket = 'fuel' AND (lower(item_name) LIKE '%coal%' OR lower(item_name) LIKE '%koyla%')) AS coal,
      sum(total_amount) FILTER (WHERE bucket = 'beverages' AND (lower(item_name) LIKE '%water bottle%' OR lower(item_name) LIKE '%mineral water%')) AS water,
      sum(total_amount) FILTER (WHERE bucket = 'others') AS other_pur
    FROM daily_pur_raw
    GROUP BY day
  ),
  daily_exp AS (
    SELECT coalesce(expense_date, business_date) AS day, sum(amount) AS exp_amt
    FROM expenses
    WHERE coalesce(expense_date, business_date) BETWEEN v_start AND v_end
    GROUP BY coalesce(expense_date, business_date)
  ),
  daily_joined AS (
    SELECT
      ds.week_num,
      ds.day,
      round(coalesce(s.gross_sales, 0), 2) AS gross_sales,
      round(coalesce(s.net_sales, 0), 2) AS net_sales,
      coalesce(s.pax, 0) AS pax,
      round(coalesce(p.grocery, 0), 2) AS grocery,
      round(coalesce(p.dairy, 0), 2) AS dairy,
      round(coalesce(p.mandi, 0), 2) AS mandi,
      round(coalesce(p.beverages, 0), 2) AS beverages,
      round(coalesce(p.ice_cream, 0), 2) AS ice_cream,
      round(coalesce(p.packaging_disposables, 0), 2) AS packaging_disposables,
      round(coalesce(p.fuel, 0), 2) AS fuel,
      round(coalesce(p.housekeeping, 0), 2) AS housekeeping,
      round(coalesce(p.decor_events, 0), 2) AS decor_events,
      round(coalesce(p.administrative, 0), 2) AS administrative,
      round(coalesce(p.camel, 0), 2) AS camel,
      round(coalesce(p.other_pur, 0), 2) AS other_pur,
      round(coalesce(p.lpg, 0), 2) AS lpg,
      round(coalesce(p.coal, 0), 2) AS coal,
      round(coalesce(p.water, 0), 2) AS water,
      round(coalesce(e.exp_amt, 0), 2) AS fixed_other
    FROM days_series ds
    LEFT JOIN daily_sales s ON s.day = ds.day
    LEFT JOIN daily_pur p ON p.day = ds.day
    LEFT JOIN daily_exp e ON e.day = ds.day
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'week', week_num,
    'start_date', min_day,
    'end_date', max_day,
    'gross_sales', round(sum_gross, 2),
    'net_sales', round(sum_net, 2),
    'pax', sum_pax,
    'apc', CASE WHEN sum_pax > 0 THEN round(sum_net / sum_pax, 2) ELSE null END,
    'grocery', round(sum_grocery, 2),
    'dairy', round(sum_dairy, 2),
    'mandi', round(sum_mandi, 2),
    'beverages', round(sum_bev, 2),
    'ice_cream', round(sum_ice, 2),
    'packaging_disposables', round(sum_pkg, 2),
    'fuel', round(sum_fuel, 2),
    'housekeeping', round(sum_hk, 2),
    'decor_events', round(sum_decor, 2),
    'administrative', round(sum_admin, 2),
    'camel', round(sum_camel, 2),
    'other_pur', round(sum_other, 2),
    'lpg', round(sum_lpg, 2),
    'coal', round(sum_coal, 2),
    'water', round(sum_water, 2),
    'fixed_other', round(sum_fixed, 2),
    'days', days_arr
  ) ORDER BY week_num), '[]'::jsonb)
  INTO v_weeks
  FROM (
    SELECT
      week_num,
      min(day) AS min_day,
      max(day) AS max_day,
      sum(gross_sales) AS sum_gross,
      sum(net_sales) AS sum_net,
      sum(pax) AS sum_pax,
      sum(grocery) AS sum_grocery,
      sum(dairy) AS sum_dairy,
      sum(mandi) AS sum_mandi,
      sum(beverages) AS sum_bev,
      sum(ice_cream) AS sum_ice,
      sum(packaging_disposables) AS sum_pkg,
      sum(fuel) AS sum_fuel,
      sum(housekeeping) AS sum_hk,
      sum(decor_events) AS sum_decor,
      sum(administrative) AS sum_admin,
      sum(camel) AS sum_camel,
      sum(other_pur) AS sum_other,
      sum(lpg) AS sum_lpg,
      sum(coal) AS sum_coal,
      sum(water) AS sum_water,
      sum(fixed_other) AS sum_fixed,
      jsonb_agg(jsonb_build_object(
        'date', day,
        'gross_sales', gross_sales,
        'net_sales', net_sales,
        'pax', pax,
        'apc', CASE WHEN pax > 0 THEN round(net_sales / pax, 2) ELSE null END,
        'grocery', grocery,
        'dairy', dairy,
        'mandi', mandi,
        'beverages', beverages,
        'ice_cream', ice_cream,
        'packaging_disposables', packaging_disposables,
        'fuel', fuel,
        'housekeeping', housekeeping,
        'decor_events', decor_events,
        'administrative', administrative,
        'camel', camel,
        'other_pur', other_pur,
        'lpg', lpg,
        'coal', coal,
        'water', water,
        'fixed_other', fixed_other
      ) ORDER BY day) AS days_arr
    FROM daily_joined
    GROUP BY week_num
  ) wk;

  -- 9. Item-Wise Store Issue Consumption & Cost / PAX
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'category', cat_name,
    'category_hi', cat_name_hi,
    'total_value', round(cat_val, 2),
    'items', items_arr
  ) ORDER BY cat_val DESC), '[]'::jsonb)
  INTO v_item_consumption
  FROM (
    SELECT
      coalesce(ic.name, 'Uncategorized') AS cat_name,
      coalesce(ic.name_hi, ic.name, 'अन्य') AS cat_name_hi,
      sum(item_val) AS cat_val,
      jsonb_agg(jsonb_build_object(
        'item_id', item_id,
        'name', item_name,
        'name_hi', item_name_hi,
        'sku', sku,
        'unit', unit_symbol,
        'qty', round(item_qty, 3),
        'value', round(item_val, 2),
        'avg_qty_per_pax', CASE WHEN coalesce(v_total_pax, 0) > 0 THEN round(item_qty / v_total_pax, 4) ELSE null END,
        'avg_cost_per_pax', CASE WHEN coalesce(v_total_pax, 0) > 0 THEN round(item_val / v_total_pax, 2) ELSE null END
      ) ORDER BY item_val DESC) AS items_arr
    FROM (
      SELECT
        ii.id AS item_id,
        ii.name AS item_name,
        ii.name_hi AS item_name_hi,
        ii.item_code AS sku,
        ii.category_id,
        coalesce(u.symbol, '') AS unit_symbol,
        sum(abs(sm.quantity)) AS item_qty,
        sum(abs(coalesce(sm.total_value, sm.quantity * coalesce(sm.unit_cost, 0)))) AS item_val
      FROM stock_movements sm
      JOIN inventory_items ii ON ii.id = sm.item_id
      LEFT JOIN units u ON u.id = ii.unit_id
      WHERE sm.business_date BETWEEN v_start AND v_end
        AND sm.movement_type IN ('issue', 'consumption_issue', 'consumption', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss')
      GROUP BY ii.id, ii.name, ii.name_hi, ii.item_code, ii.category_id, u.symbol
    ) it
    LEFT JOIN inventory_categories ic ON ic.id = it.category_id
    GROUP BY ic.name, ic.name_hi
  ) cat_grp;

  RETURN jsonb_build_object(
    'month', p_month,
    'start_date', v_start,
    'end_date', v_end,
    'kpis', jsonb_build_object(
      'gross_sales', v_gross_sales,
      'discounts', v_discounts,
      'gst', v_gst,
      'net_sales', v_net_sales,
      'grand_total', v_grand_total,
      'foc_billing', v_foc_billing,
      'food_cost_sales_basis', v_food_cost_sales_basis,
      'total_pax', v_total_pax,
      'apc', v_apc,
      'total_purchases', round(v_total_purchases, 2),
      'opening_stock', v_opening_total,
      'closing_stock', v_closing_total,
      'calculated_consumption', CASE WHEN v_opening_total IS NOT NULL AND v_closing_total IS NOT NULL
                                     THEN round(v_opening_total + v_total_purchases - v_closing_total, 2) ELSE null END,
      'actual_consumption', v_actual_issues_total,
      'food_cost_pct', v_food_cost_pct,
      'actual_food_cost_pct', v_actual_food_cost_pct,
      'total_fb_cogs', v_total_fb_cogs,
      'total_operating_expenses', v_total_operating_expenses,
      'fixed_costs', v_fixed_costs,
      'variable_costs', round(coalesce(v_variable_costs, 0), 2),
      'net_profit', v_net_profit,
      'avg_op_cost_pax', v_avg_op_cost_pax,
      'avg_profit_pax', v_avg_profit_pax,
      'breakeven_sales', v_breakeven_sales
    ),
    'purchases_by_category', v_purchase_categories,
    'valuation', jsonb_build_object(
      'has_opening', v_has_opening,
      'has_closing', v_has_closing,
      'rows', v_valuation_rows
    ),
    'mineral_water', v_mineral_water,
    'pnl', jsonb_build_object(
      'income', jsonb_build_object(
        'gross_sales', v_gross_sales,
        'discounts', v_discounts,
        'gst', v_gst,
        'net_sales', v_net_sales,
        'foc_billing', v_foc_billing,
        'food_cost_sales_basis', v_food_cost_sales_basis,
        'food_cost_used', v_calc_food_cost,
        'food_cost_pct', v_food_cost_pct
      ),
      'food_cost', jsonb_build_object(
        'opening_stock', v_food_opening,
        'grocery', round(v_grocery_purchases, 2),
        'dairy', round(v_dairy_purchases, 2),
        'mandi', round(v_mandi_purchases, 2),
        'beverages', round(v_beverages_purchases, 2),
        'beverages_cogs', round(coalesce(v_calc_beverages_cost, v_beverages_purchases), 2),
        'ice_cream', round(v_ice_cream_purchases, 2),
        'ice_cream_cogs', round(coalesce(v_calc_ice_cream_cost, v_ice_cream_purchases), 2),
        'total_purchases', round(v_food_purchases, 2),
        'total_fb_cogs', v_total_fb_cogs,
        'closing_stock', v_food_closing,
        'calculated', v_calc_food_cost,
        'actual_issues', v_actual_food_cost
      ),
      'fuel_utilities', jsonb_build_object(
        'lpg', round(v_lpg_purchases + coalesce(v_lpg_extra_cost, 0), 2),
        'coal', round(v_coal_purchases, 2),
        'diesel_purchases', round(v_diesel_purchases, 2),
        'petrol', round(v_petrol_purchases, 2),
        'diesel', v_diesel_cost,
        'electricity', v_electricity_cost,
        'mineral_water', round(v_water_purchases, 2),
        'total', round(v_fuel_purchases + coalesce(v_lpg_extra_cost, 0) + coalesce(v_diesel_cost, 0) + coalesce(v_electricity_cost, 0), 2)
      ),
      'housekeeping', jsonb_build_object(
        'opening_stock', v_hk_opening,
        'purchases', round(v_housekeeping_purchases, 2),
        'closing_stock', v_hk_closing,
        'net_expense', v_hk_net_expense
      ),
      'salary_staff', jsonb_build_object(
        'monthly_salaries', v_salary_total,
        'employee_count', v_salary_count
      ),
      'commissions', jsonb_build_object(
        'driver_commission', round(v_taxi_comm, 2),
        'driver_visits', v_taxi_count,
        'lancho_commission', round(v_lancho_comm, 2),
        'lancho_pct', v_lancho_pct,
        'total', round(v_taxi_comm + v_lancho_comm, 2)
      ),
      'other_expenses', jsonb_build_object(
        'other_purchases', round(v_others_purchases, 2),
        'packaging_disposables', round(v_packaging_purchases, 2),
        'decor_events', round(v_decor_purchases, 2),
        'administrative', round(v_admin_purchases, 2),
        'camel', round(v_camel_purchases, 2),
        'categories', v_expense_rows,
        'expenses_total', round(v_expenses_total, 2)
      ),
      'total_expenses', v_total_operating_expenses,
      'net_profit', v_net_profit
    ),
    'weeks', v_weeks,
    'item_consumption', v_item_consumption
  );
END;
$function$;
