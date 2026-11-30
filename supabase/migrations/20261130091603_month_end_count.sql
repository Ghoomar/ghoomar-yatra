-- Existing headers own the draft. Only approved counts acquire historical lines.
alter table public.inventory_counts
  add column closing_period date,
  add column closing_location uuid references public.inventory_locations(id),
  add column closing_class text,
  add column closing_scope jsonb,
  add column closing_totals jsonb,
  add column closing_requests uuid[],
  add column closing_saved_at timestamptz;

create unique index inventory_month_end_scope on public.inventory_counts
  (closing_period, closing_location, closing_class) nulls not distinct
  where closing_period is not null;

create function public.month_end_count(p_action text, p_args jsonb)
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
    insert into inventory_counts(business_date,count_type,status,created_by,closing_period,closing_location,
      closing_class,closing_scope,closing_totals,closing_requests,closing_saved_at)
    values(day,'Month-End Physical Verification','draft',auth.uid(),period,loc,cls,scope,'{}','{}',now())
    on conflict do nothing;
    select * into strict h from inventory_counts where closing_period=period
      and closing_location is not distinct from loc and closing_class=cls;
  else
    select * into h from inventory_counts where id=(p_args->>'id')::uuid and closing_period is not null for update;
    if not found then
      if p_action='discard' then return 'null'::jsonb; end if;
      raise exception 'count_missing';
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
        qty := (p_args->>'quantity')::numeric * (p_args->>'factor')::numeric;
        if (p_args->>'factor')::numeric <= 0 then raise exception 'count_quantity'; end if;
        if p_action='add' then qty := qty + coalesce((h.closing_totals->>item)::numeric,0); end if;
        if qty >= 1000000000 then raise exception 'count_quantity'; end if;
        h.closing_totals := jsonb_set(h.closing_totals,array[item],to_jsonb(trim_scale(qty)::text));
      end if;
      update inventory_counts set closing_totals=h.closing_totals,closing_saved_at=clock_timestamp(),
        closing_requests=array_append(closing_requests,req) where id=h.id returning * into h;
    elsif p_action in ('review','submit') then
      if exists(select 1 from jsonb_object_keys(h.closing_scope) k where not (h.closing_totals ? k)) then
        raise exception 'count_incomplete';
      end if;
      if h.closing_location is not null and not exists(select 1 from inventory_locations where id=h.closing_location and is_active) then
        raise exception 'count_location';
      end if;
      if p_action='submit' then
        -- Protect the reviewed balances, including SKU/location pairs with no stock row yet.
        lock table item_location_stocks in share row exclusive mode;
        perform i.id from inventory_items i where h.closing_scope ? i.id::text order by i.id for update;
      end if;
      select jsonb_agg(to_jsonb(r) order by r.item_id) into review from (
        select p.item_id,p.unit_id,p.wac_cost,
          case when h.closing_location is null then p.current_quantity else coalesce(s.quantity,0) end as expected,
          (h.closing_totals->>p.item_id::text)::numeric as physical
        from inventory_current_position p left join item_location_stocks s
          on s.location_id=h.closing_location and s.item_id=p.item_id
        where h.closing_scope ? p.item_id::text
      ) r;
      if jsonb_array_length(review) is distinct from (select count(*) from jsonb_object_keys(h.closing_scope))
         or exists(select 1 from jsonb_array_elements(review) x where x->>'unit_id' is distinct from h.closing_scope->>(x->>'item_id')) then
        raise exception 'count_scope_changed';
      end if;
      stamp := md5(review::text);
      select count(*) filter(where delta<>0),coalesce(sum(round(delta*cost,2)),0)
        into variance_count,variance_value from (
          select round((x->>'physical')::numeric-coalesce((x->>'expected')::numeric,0),3) delta,
            coalesce((x->>'wac_cost')::numeric,0) cost from jsonb_array_elements(review) x
        ) v;
      if p_action='review' then
        return jsonb_build_object('stamp',stamp,'variances',variance_count,'value',variance_value);
      end if;
      if stamp is distinct from p_args->>'stamp' then raise exception 'count_changed'; end if;
      if h.closing_location is null and variance_count>0 then raise exception 'count_consolidated'; end if;
      for line in select *,round(physical-coalesce(expected,0),3) delta from jsonb_to_recordset(review)
        as r(item_id uuid,expected numeric, physical numeric,wac_cost numeric) order by item_id loop
        insert into inventory_count_items(count_id,item_id,expected_quantity,physical_quantity,variance_quantity,variance_value)
          values(h.id,line.item_id,coalesce(line.expected,0),line.physical,line.delta,round(line.delta*coalesce(line.wac_cost,0),2));
        if line.delta<>0 then
          perform execute_inventory_transaction(p_item_id=>line.item_id,p_business_date=>h.business_date,
            p_movement_type=>'count_adjustment',p_quantity=>line.delta,p_unit_cost=>coalesce(line.wac_cost,0),
            p_destination_location_id=>h.closing_location,p_purpose=>'Monthly Physical Verification',
            p_reference_id=>h.id,p_reference_type=>'inventory_counts',p_created_by=>auth.uid());
        end if;
      end loop;
      perform record_inventory_count_verification(array(select k::uuid from jsonb_object_keys(h.closing_scope) k), now());
      update inventory_counts set status='approved',approved_at=now(),approved_by=auth.uid(),
        closing_saved_at=now() where id=h.id returning * into h;
      insert into audit_logs(user_id,action,entity_type,entity_id,new_values)
        values(auth.uid(),'CREATE','Physical Count Verification',h.id::text,
        jsonb_build_object('business_date',h.business_date,'location',h.closing_location,
          'adjustments_count',variance_count,'total_variance_value',variance_value));
    elsif p_action <> 'get' then raise exception 'count_action';
    end if;
  end if;
  return jsonb_build_object('id',h.id,'date',h.business_date,'location',h.closing_location,'class',h.closing_class,
    'status',h.status,'scope',h.closing_scope,'totals',h.closing_totals,'saved',h.closing_saved_at,
    'version',cardinality(h.closing_requests));
end $$;
revoke all on function public.month_end_count(text,jsonb) from public, anon;
grant execute on function public.month_end_count(text,jsonb) to authenticated;
