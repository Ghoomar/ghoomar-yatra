-- Allow newly created active in-scope inventory items (e.g. BEV-017 / 7 Up)
-- to appear in and be counted inside an already-open month-end count draft
-- without discarding the draft or altering any counted rows.
-- Strictly additive/idempotent, pg-safeupdate-compliant, preserves SECURITY INVOKER.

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
  v_new_scope jsonb;
  scope_synced boolean := false;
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

    -- Dynamically fold any newly created active in-scope items into an open draft's closing_scope
    -- without altering closing_requests (version) or any existing counted totals.
    if h.status='draft' and p_action in ('get','add','replace','review','submit','set_rollback_mode') then
      select jsonb_object_agg(i.id::text, i.unit_id) into v_new_scope
      from inventory_items i
      where i.is_active
        and i.unit_id is not null
        and not (coalesce(h.closing_scope, '{}'::jsonb) ? i.id::text)
        and (
          h.closing_class = 'All'
          or i.inventory_class = h.closing_class
          or (h.closing_class = 'CONSUMABLES' and i.inventory_class in ('Food Raw Material','Non-Food Consumable'))
        );
      if v_new_scope is not null then
        h.closing_scope := coalesce(h.closing_scope, '{}'::jsonb) || v_new_scope;
        scope_synced := true;
      end if;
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
      set closing_scope = h.closing_scope,
          post_closing_overrides = v_overrides,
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

      if reconciled or scope_synced then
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

REVOKE ALL ON FUNCTION public.month_end_count(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.month_end_count(text, jsonb) TO authenticated, service_role;
