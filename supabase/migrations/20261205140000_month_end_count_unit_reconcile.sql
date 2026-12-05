-- Reconcile unit changes and deactivated/merged items cleanly during month-end stock counts
-- instead of blocking submission with a generic count_scope_changed error.

create or replace function public.month_end_count(p_action text, p_args jsonb)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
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
      null; -- A lost response may be retried even after other devices have saved.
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
        -- Keep closing_scope synced to the item's current base unit when saved/re-entered
        select unit_id into item_unit_id from inventory_items where id=item::uuid;
        if item_unit_id is not null and item_unit_id::text is distinct from (h.closing_scope->>item) then
          h.closing_scope := jsonb_set(h.closing_scope, array[item], to_jsonb(item_unit_id::text));
        end if;
      end if;
      update inventory_counts set closing_scope=h.closing_scope, closing_totals=h.closing_totals,
        closing_saved_at=clock_timestamp(), closing_requests=array_append(closing_requests,req)
        where id=h.id returning * into h;
    elsif p_action in ('get','review','submit') then
      -- Reconcile unit changes for active items in scope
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
          -- Uncounted item: safely refresh scope unit to current master unit
          h.closing_scope := jsonb_set(h.closing_scope, array[rec.item_id], to_jsonb(rec.new_unit_id::text));
          reconciled := true;
        else
          conv_factor := month_end_standard_factor(rec.old_symbol, rec.new_symbol);
          if conv_factor is not null and conv_factor > 0 then
            -- Compatible standard mass/volume conversion: convert saved qty & refresh scope unit
            h.closing_totals := jsonb_set(h.closing_totals, array[rec.item_id],
              to_jsonb(trim_scale(rec.counted_qty::numeric * conv_factor)::text));
            h.closing_scope := jsonb_set(h.closing_scope, array[rec.item_id], to_jsonb(rec.new_unit_id::text));
            reconciled := true;
          else
            -- Incompatible unit dimension change on an already-counted item: surface exact item to user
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
        end if;

        select coalesce(jsonb_agg(to_jsonb(r) order by r.item_id), '[]'::jsonb) into review from (
          select i.id as item_id,i.item_code as sku,i.name,i.name_hi,i.unit_id,u.symbol,
            coalesce(ic.name,'') as category, coalesce(ic.name_hi,'') as category_hi,
            i.closing_unit_scale as scale,i.current_weighted_average_cost as wac_cost,
            b.opening,b.expected,b.ledger_expected,
            h.closing_totals ? i.id::text as entered,
            coalesce((h.closing_totals->>i.id::text)::numeric,0) as physical
          from month_end_balances(h.closing_period,h.closing_location) b
          join inventory_items i on i.id=b.item_id
          join units u on u.id=i.unit_id
          left join inventory_categories ic on ic.id=i.category_id
          where h.closing_scope ? i.id::text and i.is_active
        ) r;

        stamp := md5(review::text);
        select count(*) filter(where delta<>0), coalesce(sum(round(delta*cost,2)),0)
          into variance_count, variance_value from (
            select round((x->>'physical')::numeric-coalesce((x->>'expected')::numeric,0),3) delta,
              coalesce((x->>'wac_cost')::numeric,0) cost from jsonb_array_elements(review) x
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
            'missing', missing,
            'counted_count', counted_count,
            'total_count', total_count,
            'uncounted_zero_count', uncounted_zero_count
          );
        end if;
        if stamp is distinct from p_args->>'stamp' then raise exception 'count_changed'; end if;
        if positive_count>0 and (p_args->'acknowledge_zero') is distinct from 'true'::jsonb then raise exception 'count_acknowledge'; end if;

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
end $$;
