-- Food-Cost-Safe Inline Brand Cleanup & Multi-Brand Sibling Creation in Month-End Stock Count
-- Strictly additive, idempotent, pg-safeupdate-compliant, SECURITY DEFINER locked to service_role.

-- 1. Strictly additive fallback_wac column on public.inventory_items
--    Protects seeded/review-screen fallback rates for items with zero purchases and zero opening
--    movements when recalculate_item_wac runs during month-end approval. Real transaction WAC
--    takes over automatically as soon as any real purchase or opening movement exists.
ALTER TABLE public.inventory_items
  ADD COLUMN IF NOT EXISTS fallback_wac numeric DEFAULT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.inventory_items'::regclass
      AND conname = 'inventory_items_fallback_wac_check'
  ) THEN
    ALTER TABLE public.inventory_items
      ADD CONSTRAINT inventory_items_fallback_wac_check
      CHECK (fallback_wac IS NULL OR fallback_wac >= 0);
  END IF;
END;
$$;

-- 2. Update public.recalculate_item_wac to honor fallback_wac strictly when an item has
--    neither active purchases nor opening valuation movements (zero fake stock_movements).
CREATE OR REPLACE FUNCTION public.recalculate_item_wac(p_item_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    m RECORD;
    v_running_stock NUMERIC := 0;
    v_running_wac NUMERIC := 0;
    v_is_costed BOOLEAN := false;
    v_location_total NUMERIC := 0;
    v_has_active_purchases BOOLEAN := false;
    v_has_opening_valuation BOOLEAN := false;
    v_group_id UUID;
    v_fallback_wac NUMERIC := NULL;
BEGIN
    SELECT fallback_wac INTO v_fallback_wac
    FROM public.inventory_items
    WHERE id = p_item_id;

    FOR m IN
        SELECT sm.*
        FROM public.stock_movements sm
        LEFT JOIN public.purchase_headers ph
          ON (sm.reference_type = 'purchase_header' AND sm.reference_id = ph.id)
        WHERE sm.item_id = p_item_id
          AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
          AND COALESCE(sm.reference_type, '') != 'purchase_cancellation'
        ORDER BY sm.business_date ASC,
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

    SELECT COALESCE(SUM(quantity), 0) INTO v_location_total
    FROM public.item_location_stocks
    WHERE item_id = p_item_id;

    IF NOT (v_has_active_purchases OR v_has_opening_valuation) THEN
        IF v_fallback_wac IS NOT NULL AND v_fallback_wac > 0 THEN
            v_running_wac := ROUND(v_fallback_wac, 6);
            v_is_costed := true;
        ELSE
            v_running_wac := 0;
            v_is_costed := false;
        END IF;
    END IF;

    UPDATE public.inventory_items
    SET current_stock = v_location_total,
        current_weighted_average_cost = v_running_wac,
        is_costed = v_is_costed,
        updated_at = now()
    WHERE id = p_item_id
    RETURNING group_id INTO v_group_id;

    IF v_group_id IS NOT NULL AND to_regprocedure('public.sync_logical_group_last_valid_wac(uuid)') IS NOT NULL THEN
        PERFORM public.sync_logical_group_last_valid_wac(v_group_id);
    END IF;

    RETURN v_running_wac;
END;
$function$;

-- 3. Enhance month_end_count review response with closing_value and zero_cost_counted
--    (keeps exact existing draft-save, unit reconciliation, submit, and Job C logic verbatim,
--     plus Job C fallback preservation safety).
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
      closing_class,closing_scope,closing_totals,closing_requests,closing_saved_at)
    values(coalesce((p_args->>'measured')::date,(now() at time zone 'Asia/Kolkata')::date),day,'Month-End Physical Verification','draft',auth.uid(),period,loc,cls,scope,'{}','{}',now())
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
          )
          select i.id as item_id, i.item_code as sku, i.name, i.name_hi, i.unit_id, u.symbol,
            coalesce(ic.name,'') as category, coalesce(ic.name_hi,'') as category_hi,
            i.closing_unit_scale as scale,
            case
              when coalesce(i.current_weighted_average_cost, 0) > 0 then i.current_weighted_average_cost
              when coalesce(i.fallback_wac, 0) > 0 then i.fallback_wac
              else 0
            end as wac_cost,
            (b.carried + b.first_open) as opening,
            (b.carried + b.curr_delta) as expected,
            (b.ledger_open + b.curr_delta) as ledger_expected,
            h.closing_totals ? i.id::text as entered,
            coalesce((h.closing_totals->>i.id::text)::numeric, 0) as physical
          from balances b
          join inventory_items i on i.id = b.item_id
          join units u on u.id = i.unit_id
          left join inventory_categories ic on ic.id = i.category_id
          where h.closing_scope ? i.id::text and i.is_active
        ) r;

        stamp := md5(review::text);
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
            'uncounted_zero_count', uncounted_zero_count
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

          update inventory_count_items ci
          set variance_value = round(ci.variance_quantity * coalesce(
            nullif(ii.current_weighted_average_cost, 0),
            nullif(ii.fallback_wac, 0),
            0
          ), 2)
          from inventory_items ii
          where ci.count_id = h.id
            and ii.id = ci.item_id
            and ci.variance_value is distinct from round(ci.variance_quantity * coalesce(
              nullif(ii.current_weighted_average_cost, 0),
              nullif(ii.fallback_wac, 0),
              0
            ), 2);

          select coalesce(jsonb_agg(
            case
              when coalesce(
                nullif(ii.current_weighted_average_cost, 0),
                nullif(ii.fallback_wac, 0),
                0
              ) is distinct from coalesce((x->>'wac_cost')::numeric, 0)
              then jsonb_set(x, '{wac_cost}', to_jsonb(coalesce(
                nullif(ii.current_weighted_average_cost, 0),
                nullif(ii.fallback_wac, 0),
                0
              )))
              else x
            end
            order by (x->>'item_id')::uuid
          ), '[]'::jsonb)
          into review
          from jsonb_array_elements(review) x
          join inventory_items ii on ii.id = (x->>'item_id')::uuid;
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
          jsonb_build_object('business_date',h.business_date,'location',h.closing_location,
            'adjustments_count',variance_count,'total_variance_value',variance_value));
      end if;
    else
      raise exception 'count_action';
    end if;
  end if;

  return jsonb_build_object('id',h.id,'date',h.business_date,'location',h.closing_location,'class',h.closing_class,
    'status',h.status,'scope',h.closing_scope,'totals',h.closing_totals,'saved',h.closing_saved_at,
    'measured',h.closing_measured_on,'version',cardinality(h.closing_requests),
    'unit_conflicts', unit_conflicts);
end $function$;

-- 4. RPC 1: fn_rebrand_inventory_item_inline
CREATE OR REPLACE FUNCTION public.fn_rebrand_inventory_item_inline(
  p_item_id uuid,
  p_new_brand text,
  p_actor_id uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_clean_brand text := btrim(coalesce(p_new_brand, ''));
  v_item public.inventory_items%rowtype;
  v_existing RECORD;
  v_old_brand text;
BEGIN
  IF v_clean_brand = '' THEN
    RAISE EXCEPTION 'INVALID_BRAND_EMPTY';
  END IF;

  SELECT * INTO v_item
  FROM public.inventory_items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ITEM_NOT_FOUND';
  END IF;

  -- Duplicate guard inside the same logical group (or same normalized name when ungrouped)
  -- Allows reverting to 'Generic' cleanly for Loose Undo.
  IF lower(v_clean_brand) <> 'generic' THEN
    IF v_item.group_id IS NOT NULL THEN
      SELECT id, item_code, brand_name
      INTO v_existing
      FROM public.inventory_items
      WHERE is_active = true
        AND id <> p_item_id
        AND group_id = v_item.group_id
        AND lower(btrim(coalesce(brand_name, ''))) = lower(v_clean_brand)
      LIMIT 1;
    ELSE
      SELECT id, item_code, brand_name
      INTO v_existing
      FROM public.inventory_items
      WHERE is_active = true
        AND id <> p_item_id
        AND lower(btrim(name)) = lower(btrim(v_item.name))
        AND lower(btrim(coalesce(brand_name, ''))) = lower(v_clean_brand)
      LIMIT 1;
    END IF;

    IF v_existing.id IS NOT NULL THEN
      RETURN jsonb_build_object(
        'status', 'existing_sibling',
        'existingItemId', v_existing.id,
        'existingItemCode', v_existing.item_code,
        'existingBrandName', v_existing.brand_name
      );
    END IF;
  END IF;

  v_old_brand := v_item.brand_name;

  UPDATE public.inventory_items
  SET brand_name = v_clean_brand,
      updated_at = now()
  WHERE id = p_item_id;

  INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_values, new_values)
  VALUES (
    p_actor_id,
    'UPDATE',
    'Inventory Item Brand',
    p_item_id::text,
    jsonb_build_object('item_code', v_item.item_code, 'brand_name', v_old_brand),
    jsonb_build_object('item_code', v_item.item_code, 'brand_name', v_clean_brand, 'source', 'month_end_count')
  );

  RETURN jsonb_build_object(
    'status', 'rebranded',
    'itemId', p_item_id,
    'oldBrand', v_old_brand,
    'newBrand', v_clean_brand
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_rebrand_inventory_item_inline(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_rebrand_inventory_item_inline(uuid, text, uuid) TO service_role;

-- 5. RPC 2: fn_create_sibling_brand_item_atomic
CREATE OR REPLACE FUNCTION public.fn_create_sibling_brand_item_atomic(
  p_source_item_id uuid,
  p_new_brand text,
  p_location_id uuid DEFAULT NULL,
  p_initial_wac numeric DEFAULT NULL,
  p_active_count_id uuid DEFAULT NULL,
  p_actor_id uuid DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_clean_brand text := btrim(coalesce(p_new_brand, ''));
  v_source public.inventory_items%rowtype;
  v_existing RECORD;
  v_group_id uuid;
  v_group_code text;
  v_group_name text;
  v_group_avg_wac numeric := 0;
  v_source_effective_wac numeric := 0;
  v_seeded_wac numeric := 0;
  v_brand_tag text;
  v_new_code text;
  v_attempt integer := 0;
  v_new_id uuid;
  v_pack RECORD;
  v_cloned_packs integer := 0;
  v_scope_synced boolean := false;
  v_draft_status text;
BEGIN
  IF v_clean_brand = '' THEN
    RAISE EXCEPTION 'INVALID_BRAND_EMPTY';
  END IF;
  IF lower(v_clean_brand) = 'generic' THEN
    RAISE EXCEPTION 'INVALID_BRAND_GENERIC';
  END IF;
  IF p_initial_wac IS NOT NULL AND p_initial_wac < 0 THEN
    RAISE EXCEPTION 'INVALID_INITIAL_WAC';
  END IF;

  SELECT * INTO v_source
  FROM public.inventory_items
  WHERE id = p_source_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SOURCE_ITEM_NOT_FOUND';
  END IF;

  v_group_id := v_source.group_id;

  -- Check duplicate BEFORE creating a group if source already belongs to a group
  IF v_group_id IS NOT NULL THEN
    SELECT id, item_code, brand_name
    INTO v_existing
    FROM public.inventory_items
    WHERE is_active = true
      AND group_id = v_group_id
      AND lower(btrim(coalesce(brand_name, ''))) = lower(v_clean_brand)
    LIMIT 1;
  ELSE
    SELECT id, item_code, brand_name
    INTO v_existing
    FROM public.inventory_items
    WHERE is_active = true
      AND lower(btrim(name)) = lower(btrim(v_source.name))
      AND lower(btrim(coalesce(brand_name, ''))) = lower(v_clean_brand)
    LIMIT 1;
  END IF;

  IF v_existing.id IS NOT NULL THEN
    -- Ensure existing sibling is in open draft scope too if requested
    IF p_active_count_id IS NOT NULL THEN
      SELECT status INTO v_draft_status
      FROM public.inventory_counts
      WHERE id = p_active_count_id
      FOR UPDATE;

      IF v_draft_status = 'draft' THEN
        UPDATE public.inventory_counts
        SET closing_scope = COALESCE(closing_scope, '{}'::jsonb) || jsonb_build_object(v_existing.id::text, v_source.unit_id),
            closing_saved_at = clock_timestamp()
        WHERE id = p_active_count_id
          AND status = 'draft'
          AND NOT (COALESCE(closing_scope, '{}'::jsonb) ? v_existing.id::text);
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'status', 'existing_sibling',
      'itemId', v_existing.id,
      'itemCode', v_existing.item_code,
      'brandName', v_existing.brand_name
    );
  END IF;

  -- Auto-ensure logical_ingredient_groups row when source has group_id IS NULL
  IF v_group_id IS NULL THEN
    SELECT id INTO v_group_id
    FROM public.logical_ingredient_groups
    WHERE lower(btrim(name)) = lower(btrim(v_source.name))
    LIMIT 1;

    IF v_group_id IS NULL THEN
      v_group_code := 'GRP-' || COALESCE(NULLIF(btrim(v_source.item_code), ''), substr(v_source.id::text, 1, 8));
      IF EXISTS (SELECT 1 FROM public.logical_ingredient_groups WHERE group_code = v_group_code) THEN
        v_group_code := v_group_code || '-' || floor(random() * 900 + 100)::int::text;
      END IF;
      v_group_name := btrim(v_source.name);

      INSERT INTO public.logical_ingredient_groups (
        group_code, name, name_hi, category_id, inventory_class, base_unit_id, abc_risk, is_active, last_valid_wac
      ) VALUES (
        v_group_code,
        v_group_name,
        v_source.name_hi,
        v_source.category_id,
        v_source.inventory_class,
        v_source.unit_id,
        v_source.abc_risk,
        true,
        NULLIF(GREATEST(COALESCE(v_source.current_weighted_average_cost, 0), COALESCE(v_source.fallback_wac, 0)), 0)
      )
      RETURNING id INTO v_group_id;
    END IF;

    UPDATE public.inventory_items
    SET group_id = v_group_id,
        updated_at = now()
    WHERE id = v_source.id;
  END IF;

  -- Resolve inherited WAC (strictly in base stock unit)
  v_source_effective_wac := GREATEST(
    COALESCE(v_source.current_weighted_average_cost, 0),
    COALESCE(v_source.fallback_wac, 0)
  );

  SELECT COALESCE(
    AVG(GREATEST(COALESCE(current_weighted_average_cost, 0), COALESCE(fallback_wac, 0)))
      FILTER (WHERE GREATEST(COALESCE(current_weighted_average_cost, 0), COALESCE(fallback_wac, 0)) > 0),
    0
  )
  INTO v_group_avg_wac
  FROM public.inventory_items
  WHERE group_id = v_group_id
    AND is_active = true;

  v_seeded_wac := COALESCE(
    p_initial_wac,
    NULLIF(v_source_effective_wac, 0),
    NULLIF(v_group_avg_wac, 0),
    0
  );
  v_seeded_wac := ROUND(v_seeded_wac, 6);

  -- Deterministic unique item_code matching ITM-<4CHAR>-<6DIGIT>-<3DIGIT>
  v_brand_tag := upper(regexp_replace(v_clean_brand, '[^A-Za-z0-9]', '', 'g'));
  v_brand_tag := left(COALESCE(NULLIF(v_brand_tag, ''), 'BRND'), 4);

  LOOP
    v_attempt := v_attempt + 1;
    v_new_code := 'ITM-' || v_brand_tag || '-' ||
      lpad((floor(extract(epoch from clock_timestamp()) * 1000)::bigint % 1000000)::text, 6, '0') || '-' ||
      lpad((floor(random() * 900 + 100)::int)::text, 3, '0');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.inventory_items WHERE item_code = v_new_code);
    IF v_attempt >= 12 THEN
      v_new_code := 'ITM-' || v_brand_tag || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 9));
      EXIT;
    END IF;
  END LOOP;

  -- Insert sibling SKU inheriting master metadata from source
  INSERT INTO public.inventory_items (
    item_code,
    name,
    name_hi,
    name_hi_is_custom,
    group_id,
    brand_name,
    variant_name,
    category_id,
    inventory_class,
    accounting_classification,
    unit_id,
    secondary_unit_id,
    conversion_factor,
    closing_unit_scale,
    default_purchase_unit_key,
    replenishment_frequency,
    storage_type,
    abc_class,
    abc_risk,
    minimum_stock,
    preferred_stock,
    current_stock,
    current_weighted_average_cost,
    fallback_wac,
    is_costed,
    is_active
  ) VALUES (
    v_new_code,
    v_source.name,
    v_source.name_hi,
    COALESCE(v_source.name_hi_is_custom, false),
    v_group_id,
    v_clean_brand,
    NULL,
    v_source.category_id,
    v_source.inventory_class,
    COALESCE(v_source.accounting_classification, 'Other'),
    v_source.unit_id,
    v_source.secondary_unit_id,
    v_source.conversion_factor,
    COALESCE(v_source.closing_unit_scale, 1),
    v_source.default_purchase_unit_key,
    COALESCE(v_source.replenishment_frequency, 'As Required'),
    COALESCE(v_source.storage_type, 'Ambient'),
    COALESCE(v_source.abc_class, 'routine_monitoring'),
    v_source.abc_risk,
    0,
    0,
    0,
    v_seeded_wac,
    CASE WHEN v_seeded_wac > 0 THEN v_seeded_wac ELSE NULL END,
    v_seeded_wac > 0,
    true
  )
  RETURNING id INTO v_new_id;

  -- Clone active packaging unit conversions from source
  FOR v_pack IN
    SELECT pack_unit_id, pack_unit_name, pack_size_in_base_units, is_default
    FROM public.item_packaging_units
    WHERE inventory_item_id = p_source_item_id
      AND is_active = true
      AND parent_packaging_unit_id IS NULL
    ORDER BY is_default DESC, created_at ASC
  LOOP
    INSERT INTO public.item_packaging_units (
      inventory_item_id,
      brand_name,
      pack_unit_id,
      pack_unit_name,
      pack_size_in_base_units,
      is_default,
      is_active
    ) VALUES (
      v_new_id,
      v_clean_brand,
      v_pack.pack_unit_id,
      v_pack.pack_unit_name,
      v_pack.pack_size_in_base_units,
      v_pack.is_default,
      true
    );
    v_cloned_packs := v_cloned_packs + 1;
  END LOOP;

  -- Initialize item_location_stocks at 0 for target location
  IF p_location_id IS NOT NULL THEN
    INSERT INTO public.item_location_stocks (item_id, location_id, quantity)
    VALUES (v_new_id, p_location_id, 0)
    ON CONFLICT (item_id, location_id) DO NOTHING;
  END IF;

  -- Append sibling to active draft closing_scope so finalization never drops or rejects it
  IF p_active_count_id IS NOT NULL THEN
    SELECT status INTO v_draft_status
    FROM public.inventory_counts
    WHERE id = p_active_count_id
    FOR UPDATE;

    IF v_draft_status = 'draft' THEN
      UPDATE public.inventory_counts
      SET closing_scope = COALESCE(closing_scope, '{}'::jsonb) || jsonb_build_object(v_new_id::text, v_source.unit_id),
          closing_saved_at = clock_timestamp()
      WHERE id = p_active_count_id
        AND status = 'draft';
      v_scope_synced := true;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, new_values)
  VALUES (
    p_actor_id,
    'CREATE',
    'Inventory Sibling Brand',
    v_new_id::text,
    jsonb_build_object(
      'source_item_id', p_source_item_id,
      'source_item_code', v_source.item_code,
      'item_code', v_new_code,
      'group_id', v_group_id,
      'brand_name', v_clean_brand,
      'seeded_wac', v_seeded_wac,
      'cloned_packaging_count', v_cloned_packs,
      'scope_synced', v_scope_synced,
      'active_count_id', p_active_count_id
    )
  );

  RETURN jsonb_build_object(
    'status', 'created',
    'itemId', v_new_id,
    'itemCode', v_new_code,
    'groupId', v_group_id,
    'brandName', v_clean_brand,
    'inheritedWac', v_seeded_wac,
    'clonedPackagingCount', v_cloned_packs,
    'scopeSynced', v_scope_synced
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_create_sibling_brand_item_atomic(uuid, text, uuid, numeric, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_create_sibling_brand_item_atomic(uuid, text, uuid, numeric, uuid, uuid) TO service_role;

-- 6. RPC 3: fn_set_item_opening_wac_for_count
--    Strictly scoped to items currently valued at ₹0 (or NULL).
--    NEVER modifies historical purchase_headers, purchase_lines, or stock_movements.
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
  v_old_wac numeric := 0;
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

  v_old_wac := GREATEST(
    COALESCE(v_item.current_weighted_average_cost, 0),
    COALESCE(v_item.fallback_wac, 0)
  );

  IF v_old_wac > 0 THEN
    RAISE EXCEPTION 'ITEM_ALREADY_COSTED';
  END IF;

  UPDATE public.inventory_items
  SET fallback_wac = v_new_wac,
      current_weighted_average_cost = v_new_wac,
      is_costed = true,
      updated_at = now()
  WHERE id = p_item_id;

  INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_values, new_values)
  VALUES (
    p_actor_id,
    'UPDATE',
    'Inventory Fallback WAC',
    p_item_id::text,
    jsonb_build_object('item_code', v_item.item_code, 'wac', v_old_wac),
    jsonb_build_object('item_code', v_item.item_code, 'wac', v_new_wac, 'location_id', p_location_id, 'source', 'month_end_review')
  );

  RETURN jsonb_build_object(
    'itemId', p_item_id,
    'oldWac', v_old_wac,
    'newWac', v_new_wac
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_set_item_opening_wac_for_count(uuid, numeric, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_set_item_opening_wac_for_count(uuid, numeric, uuid, uuid) TO service_role;
