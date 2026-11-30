-- An acknowledged zero is a closing fact, not a physical verification for weekly controls.
do $migration$
declare
  definition text := pg_get_functiondef('public.month_end_count(text,jsonb)'::regprocedure);
  original text := 'perform record_inventory_count_verification(array(select k::uuid from jsonb_object_keys(h.closing_scope) k), now());';
  replacement text := $body$perform record_inventory_count_verification(
        array(select i.id from inventory_items i where h.closing_totals ? i.id::text
          and (i.last_counted_at is null or (i.last_counted_at at time zone 'Asia/Kolkata')::date
              < coalesce(h.closing_measured_on,h.business_date))),
        case when coalesce(h.closing_measured_on,h.business_date)=(now() at time zone 'Asia/Kolkata')::date then now()
             else coalesce(h.closing_measured_on,h.business_date)::timestamp at time zone 'Asia/Kolkata' end);$body$;
begin
  if strpos(definition,original)=0 then raise exception 'Unexpected month_end_count verification call'; end if;
  execute replace(definition,original,replacement);
end $migration$;
