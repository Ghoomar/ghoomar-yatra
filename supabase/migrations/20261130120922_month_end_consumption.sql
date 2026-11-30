-- Preserve physical facts in the unit used at count time. Operational ledger rows
-- can subsequently be rebased by the existing, atomic inventory unit conversion.
alter table public.inventory_counts add column closing_snapshot jsonb, add column closing_measured_on date;
alter table public.inventory_items add column closing_unit_scale numeric not null default 1;

do $$
declare
  target regprocedure := 'public.rebase_inventory_item(uuid,uuid,jsonb,numeric,boolean,uuid,numeric)'::regprocedure;
  definition text := pg_get_functiondef(target);
  anchor text := 'update inventory_items set unit_id=new_unit,';
begin
  if strpos(definition,anchor)=0 then raise exception 'Unrecognized inventory rebase definition'; end if;
  execute replace(definition,anchor,anchor || ' closing_unit_scale=original.closing_unit_scale*f,');
end $$;

-- Sum each dated movement once, following the same source/destination rules
-- as execute_inventory_transaction. A cancelled bill and its reversal net to zero.
create function public.month_end_movements(loc uuid, first_day date, last_day date)
returns table(item_id uuid, change numeric, purchases numeric, first_day_opening numeric)
language sql stable security invoker set search_path=public as $$
  with dated as (
    select m.*,coalesce(h.purchase_date,m.business_date) as effective_day
    from stock_movements m left join purchase_headers h
      on m.reference_type='purchase_header' and m.reference_id=h.id
    where m.reference_type is distinct from 'purchase_cancellation'
      and coalesce(h.status,'approved') not in ('cancelled','draft')
  ), movements as (
    select m.*,
      case when m.movement_type in ('count_adjustment','physical_count_adjustment') then
        case when loc is null or loc=coalesce(m.destination_location_id,m.source_location_id) then m.quantity else 0 end
      else
        case when (loc is null or loc=m.destination_location_id) and m.movement_type in ('purchase','opening','adjustment_inc','transfer','return')
          and (m.destination_location_id is not null or m.movement_type in ('purchase','opening','adjustment_inc')) then abs(m.quantity) else 0 end
        - case when (loc is null or loc=m.source_location_id) and m.movement_type in
          ('transfer','issue','consumption_issue','sale','consumption','staff_food','wastage','spoilage','breakage','loss','adjustment_dec','return')
          and (m.source_location_id is not null or m.movement_type not in ('transfer','return')) then abs(m.quantity) else 0 end
      end as delta
    from dated m where m.effective_day between first_day and last_day
  )
  select m.item_id,sum(delta),coalesce(sum(delta) filter(where movement_type='purchase'),0),
    coalesce(sum(delta) filter(where movement_type='opening' and effective_day=first_day),0)
  from movements m group by m.item_id
$$;

-- Prior physical counts anchor subsequent periods. Backdating a purchase into a
-- closed month changes that month's consumption without increasing its closing fact.
create function public.month_end_balances(period_start date,loc uuid)
returns table(item_id uuid,opening numeric,expected numeric,ledger_expected numeric)
language sql stable security invoker set search_path=public as $$
  with prior as (
    select distinct on (ci.item_id) ci.item_id,c.business_date,ci.physical_quantity
    from inventory_counts c join inventory_count_items ci on ci.count_id=c.id
    where c.status='approved' and c.closing_period is not null and c.business_date<period_start
      and c.closing_location is not distinct from loc
    order by ci.item_id,c.business_date desc,c.approved_at desc
  ), anchors as (
    select distinct business_date from prior
  ), since_anchor as (
    select a.business_date,m.* from anchors a
    cross join lateral month_end_movements(loc,a.business_date+1,period_start-1) m
  ), site_anchor as (
    -- Without an earlier combined count, use the latest recorded closing from
    -- each location. Late purchases before those closes belong to prior usage.
    select distinct on (ci.item_id,c.closing_location) ci.item_id,c.closing_location,c.business_date,ci.physical_quantity
    from inventory_counts c join inventory_count_items ci on ci.count_id=c.id
    where loc is null and c.closing_location is not null and c.status='approved' and c.business_date<period_start
    order by ci.item_id,c.closing_location,c.business_date desc,c.approved_at desc
  ), site_dates as (
    select distinct closing_location,business_date from site_anchor
  ), site_ledger as (
    select d.*,m.item_id,m.change from site_dates d cross join lateral
      month_end_movements(d.closing_location,'-infinity'::date,d.business_date) m
  ), site_correction as (
    select a.item_id,sum(a.physical_quantity-coalesce(m.change,0)) as correction from site_anchor a
    left join site_ledger m using (closing_location,business_date,item_id) group by a.item_id
  ), balances as (
    select i.id, coalesce(p.physical_quantity+coalesce(a.change,0),coalesce(before.change,0)+coalesce(sc.correction,0)) as carried,
      coalesce(before.change,0) as ledger_open,coalesce(curr.change,0) as delta,
      coalesce(curr.first_day_opening,0) as first_open
    from inventory_items i left join prior p on p.item_id=i.id
    left join site_correction sc on sc.item_id=i.id
    left join since_anchor a on a.business_date=p.business_date and a.item_id=i.id
    left join month_end_movements(loc,'-infinity'::date,period_start-1) before on before.item_id=i.id
    left join month_end_movements(loc,period_start,(period_start + interval '1 month - 1 day')::date) curr on curr.item_id=i.id
  )
  select id,carried+first_open,carried+delta,ledger_open+delta from balances
$$;

revoke all on function public.month_end_movements(uuid,date,date),public.month_end_balances(date,uuid) from public,anon;
grant execute on function public.month_end_movements(uuid,date,date),public.month_end_balances(date,uuid) to authenticated,service_role;

-- Physical counts use standard mass/volume conversions or an explicitly configured relationship.
-- Culinary mass/volume estimates are deliberately excluded here.
create function public.month_end_standard_factor(source_symbol text,target_symbol text) returns numeric
language sql immutable strict set search_path=public as $$
  with measures(symbol,dimension,factor) as (values
    ('mg','mass',0.001::numeric),('g','mass',1),('gm','mass',1),('kg','mass',1000),('t','mass',1000000),
    ('tonne','mass',1000000),('ml','volume',1),('l','volume',1000),('ltr','volume',1000))
  select case when lower(trim(source_symbol))=lower(trim(target_symbol)) then 1 else (
    select a.factor/b.factor from measures a join measures b using (dimension)
    where a.symbol=lower(trim(source_symbol)) and b.symbol=lower(trim(target_symbol))) end
$$;

create function public.month_end_unit_factor(sku uuid, choice uuid) returns numeric
language sql stable security invoker set search_path=public as $$
  select case when choice=i.unit_id then 1 when pack.id is not null then pack.pack_size_in_base_units
    when i.secondary_unit_id=choice and i.conversion_factor>0 then i.conversion_factor
    else coalesce(month_end_standard_factor(selected.symbol,base.symbol),verified.factor) end
  from inventory_items i join units base on base.id=i.unit_id
  left join units selected on selected.id=choice
  left join item_packaging_units pack on pack.id=choice and pack.inventory_item_id=i.id and pack.is_active
  left join lateral (
    select f.factor
    from yatra_ingredient_unit_conversions c
    cross join lateral (select coalesce(
      month_end_standard_factor(selected.symbol,c.from_unit)*c.multiplier*month_end_standard_factor(c.to_unit,base.symbol),
      month_end_standard_factor(selected.symbol,c.to_unit)/nullif(c.multiplier,0)*month_end_standard_factor(c.from_unit,base.symbol)) as factor) f
    where f.factor is not null and c.is_verified and c.multiplier>0
      and (c.inventory_item_id=i.id or (c.inventory_item_id is null and c.ingredient_group_id=i.group_id))
    order by (c.inventory_item_id is not null) desc,c.verified_at desc nulls last,c.id limit 1
  ) verified on true where i.id=sku
$$;
revoke all on function public.month_end_unit_factor(uuid,uuid) from public,anon;
grant execute on function public.month_end_unit_factor(uuid,uuid) to authenticated;

-- Both closing history and the count-bounded variance report read these figures.
create view public.month_end_consumption with (security_invoker=true) as
select h.id as count_id,h.closing_period,h.closing_location,h.approved_at,j.*,
  m.qty as purchases,j.opening + m.qty - j.physical as consumption,
  (j.opening - j.physical)*i.closing_unit_scale/j.scale + coalesce(p.purchases,0) as consumption_current_unit
from inventory_counts h cross join lateral jsonb_to_recordset(h.closing_snapshot) as j(
  item_id uuid,sku text,name text,name_hi text,symbol text,unit_id uuid,scale numeric,
  opening numeric,physical numeric,expected numeric,entered boolean)
join inventory_items i on i.id=j.item_id
left join lateral month_end_movements(h.closing_location,h.closing_period,(h.closing_period+interval '1 month - 1 day')::date) p on p.item_id=j.item_id
cross join lateral (select coalesce(p.purchases,0)*j.scale/i.closing_unit_scale as qty) m
where h.status='approved' and h.closing_snapshot is not null
  and (current_user='service_role' or public.has_permission('inventory.count'));
revoke all on public.month_end_consumption from public,anon;
grant select on public.month_end_consumption to authenticated,service_role;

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
  chosen_factor numeric;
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
          -- An already open tab may still send only its factor during rollout.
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
      end if;
      update inventory_counts set closing_totals=h.closing_totals,closing_saved_at=clock_timestamp(),
        closing_requests=array_append(closing_requests,req) where id=h.id returning * into h;
    elsif p_action in ('review','submit') then
      if h.closing_location is not null and not exists(select 1 from inventory_locations where id=h.closing_location and is_active) then
        raise exception 'count_location';
      end if;
      if p_action='submit' then
        -- Protect the reviewed balances, including SKU/location pairs with no stock row yet.
        lock table stock_movements, item_location_stocks in share row exclusive mode;
        perform i.id from inventory_items i where h.closing_scope ? i.id::text order by i.id for update;
      end if;
      select jsonb_agg(to_jsonb(r) order by r.item_id) into review from (
        select i.id as item_id,i.item_code as sku,i.name,i.name_hi,i.unit_id,u.symbol,
          i.closing_unit_scale as scale,i.current_weighted_average_cost as wac_cost,
          b.opening,b.expected,b.ledger_expected,
          h.closing_totals ? i.id::text as entered,
          coalesce((h.closing_totals->>i.id::text)::numeric,0) as physical
        from month_end_balances(h.closing_period,h.closing_location) b
        join inventory_items i on i.id=b.item_id join units u on u.id=i.unit_id
        where h.closing_scope ? i.id::text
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
      select coalesce(jsonb_agg(jsonb_build_object('id',x->>'item_id','expected',x->'expected') order by x->>'name'),'[]')
        into missing from jsonb_array_elements(review) x where not (x->>'entered')::boolean and (x->>'expected')::numeric>0;
      positive_count := jsonb_array_length(missing);
      if p_action='review' then
        return jsonb_build_object('stamp',stamp,'variances',variance_count,'value',variance_value,'missing',missing);
      end if;
      if stamp is distinct from p_args->>'stamp' then raise exception 'count_changed'; end if;
      if positive_count>0 and (p_args->'acknowledge_zero') is distinct from 'true'::jsonb then raise exception 'count_acknowledge'; end if;
      for line in select *,round(physical-coalesce(expected,0),3) delta from jsonb_to_recordset(review)
        as r(item_id uuid,expected numeric,ledger_expected numeric,physical numeric,wac_cost numeric) order by item_id loop
        insert into inventory_count_items(count_id,item_id,expected_quantity,physical_quantity,variance_quantity,variance_value)
          values(h.id,line.item_id,coalesce(line.expected,0),line.physical,line.delta,round(line.delta*coalesce(line.wac_cost,0),2));
        -- Consolidated measurements have no physical bin attribution. Only location counts post movements.
        if h.closing_location is not null and round(line.physical-line.ledger_expected,3)<>0 then
          if coalesce((select quantity from item_location_stocks where item_id=line.item_id and location_id=h.closing_location),0)
             + round(line.physical-line.ledger_expected,3)<0 then raise exception 'count_later_movements'; end if;
          perform execute_inventory_transaction(p_item_id=>line.item_id,p_business_date=>h.business_date,
            p_movement_type=>'count_adjustment',p_quantity=>round(line.physical-line.ledger_expected,3),p_unit_cost=>coalesce(line.wac_cost,0),
            p_destination_location_id=>h.closing_location,p_purpose=>'Monthly Physical Verification',
            p_reference_id=>h.id,p_reference_type=>'inventory_counts',p_created_by=>auth.uid());
        end if;
      end loop;
      perform record_inventory_count_verification(array(select k::uuid from jsonb_object_keys(h.closing_scope) k), now());
      update inventory_counts set status='approved',approved_at=now(),approved_by=auth.uid(),
        closing_saved_at=now(),closing_snapshot=review where id=h.id returning * into h;
      insert into audit_logs(user_id,action,entity_type,entity_id,new_values)
        values(auth.uid(),'CREATE','Physical Count Verification',h.id::text,
        jsonb_build_object('business_date',h.business_date,'location',h.closing_location,
          'adjustments_count',variance_count,'total_variance_value',variance_value));
    elsif p_action <> 'get' then raise exception 'count_action';
    end if;
  end if;
  return jsonb_build_object('id',h.id,'date',h.business_date,'location',h.closing_location,'class',h.closing_class,
    'status',h.status,'scope',h.closing_scope,'totals',h.closing_totals,'saved',h.closing_saved_at,
    'measured',h.closing_measured_on,'version',cardinality(h.closing_requests));
end $$;
revoke all on function public.month_end_count(text,jsonb) from public, anon;
grant execute on function public.month_end_count(text,jsonb) to authenticated;
