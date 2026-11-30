alter table public.purchase_headers add column if not exists conveyance_amount numeric(14,2) not null default 0 check (conveyance_amount >= 0);

-- Preserve the original item and every historical reference. Only the new variant starts empty.
insert into public.inventory_items (item_code,name,name_hi,category_id,inventory_class,unit_id,group_id,brand_name,variant_name,storage_type,abc_class,abc_risk,replenishment_frequency)
select 'BUT-WHITE','White Butter','सफेद मक्खन',category_id,inventory_class,unit_id,group_id,null,'White Butter',storage_type,abc_class,abc_risk,replenishment_frequency
from public.inventory_items where item_code='BUT-001' and not exists (select 1 from public.inventory_items where lower(name)='white butter');
update public.inventory_item_aliases a set item_id=w.id,group_id=w.group_id from public.inventory_items w,public.inventory_items b
where b.item_code='BUT-001' and w.item_code='BUT-WHITE' and a.item_id=b.id and a.normalized_alias='white butter';
insert into public.inventory_item_aliases(item_id,group_id,alias,normalized_alias,alias_type)
select id,group_id,'Mawa','mawa','colloquial' from public.inventory_items where item_code='DAI-007' and lower(name)='khoya'
on conflict(item_id,normalized_alias) do nothing;

create or replace view public.purchase_invoice_index with (security_invoker=true) as
select h.id,h.purchase_number,h.invoice_number,h.purchase_date,h.business_date,h.vendor_id,
v.name vendor_name,v.name_hi vendor_name_hi,v.vendor_code,h.status,h.notes,h.cancelled_at,h.cancelled_reason,
h.total_amount,h.discount_amount,h.tax_amount,h.conveyance_amount,h.net_amount,
p.allocated_amount,case when h.status='cancelled' then 0 else greatest(0,h.net_amount-p.allocated_amount) end balance_due,
case when h.status='cancelled' then 'cancelled' when h.net_amount-p.allocated_amount <= 0.01 then 'settled'
when p.allocated_amount>0.01 then 'partial' else 'unpaid' end payment_status,
(select count(*) from public.purchase_lines l where l.purchase_id=h.id) item_count
from public.purchase_headers h join public.vendors v on v.id=h.vendor_id
cross join lateral (select coalesce(sum(amount_allocated),0) allocated_amount from public.vendor_payment_allocations where purchase_id=h.id) p;

create or replace view public.purchase_item_history with (security_invoker=true) as
select i.*,l.item_id,l.id line_id,l.quantity,l.rate,l.total_amount line_amount,l.packaging_unit_id,l.pack_rate,l.pack_unit_snapshot,l.conversion_factor_snapshot,h.created_at posted_at
from public.purchase_lines l join public.purchase_invoice_index i on i.id=l.purchase_id
join public.purchase_headers h on h.id=i.id where h.status not in ('cancelled','draft');

grant select on public.purchase_invoice_index,public.purchase_item_history to authenticated,service_role;

create or replace function public.purchase_item_statistics(p_item uuid) returns jsonb language sql stable security invoker set search_path=public as $$
with lines as (select l.quantity,l.total_amount,h.purchase_date,h.id,h.created_at,v.name vendor
from purchase_lines l join purchase_headers h on h.id=l.purchase_id join vendors v on v.id=h.vendor_id
where l.item_id=p_item and h.status not in ('draft','cancelled')),
bills as (select id,purchase_date,created_at,sum(quantity) qty,sum(total_amount) amount from lines group by 1,2,3),
latest as (select * from bills order by purchase_date desc,created_at desc,id desc limit 1)
select jsonb_build_object('quantity',sum(qty),'amount',sum(amount),'rate',sum(amount)/nullif(sum(qty),0),
'frequency',(max(purchase_date)-min(purchase_date))::numeric/nullif(count(distinct purchase_date)-1,0),
'last_date',(select purchase_date from latest),'last_qty',(select qty from latest),
'last_rate',(select amount/nullif(qty,0) from latest),'vendors',(select array_agg(distinct vendor order by vendor) from lines)) from bills
$$;
create index if not exists purchase_lines_item_invoice_idx on public.purchase_lines(item_id,purchase_id);
create index if not exists purchase_headers_vendor_date_idx on public.purchase_headers(vendor_id,purchase_date);

CREATE OR REPLACE FUNCTION public.edit_purchase_invoice(p_purchase_id uuid, p_vendor_id uuid, p_purchase_date date, p_invoice_number text, p_notes text, p_lines jsonb, p_edited_by uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_header RECORD;
    v_old_line RECORD;
    v_elem JSONB;
    v_target_loc UUID;
    v_line_loc UUID;
    v_allocated_amount NUMERIC := 0;
    v_new_total NUMERIC := 0;
    v_vendor_name TEXT;
    v_item_name TEXT;
    v_loc_name TEXT;
    v_item_id UUID;
    v_group_id UUID;
    v_qty NUMERIC;
    v_rate NUMERIC;
    v_line_total NUMERIC;
    v_pkg_id UUID;
    v_brand_snap TEXT;
    v_pack_unit_snap TEXT;
    v_pack_qty NUMERIC;
    v_pack_rate NUMERIC;
    v_conv_snap NUMERIC;
    v_distinct_item_id UUID;
    r RECORD;
BEGIN
    -- 1. Fetch and validate purchase header
    SELECT * INTO v_header
    FROM public.purchase_headers
    WHERE id = p_purchase_id
    FOR UPDATE;

    IF v_header IS NULL THEN
        RAISE EXCEPTION 'Purchase invoice % not found', p_purchase_id;
    END IF;

    IF v_header.status = 'cancelled' THEN
        RAISE EXCEPTION 'Cannot edit purchase invoice %: invoice is already cancelled', v_header.purchase_number;
    END IF;

    -- 2. Validate p_lines is a non-empty array
    IF p_lines IS NULL OR jsonb_typeof(p_lines) != 'array' OR jsonb_array_length(p_lines) = 0 THEN
        RAISE EXCEPTION 'Purchase invoice must have at least one line item';
    END IF;

    -- Compute new total from lines
    FOR v_elem IN SELECT * FROM jsonb_array_elements(p_lines)
    LOOP
        v_new_total := v_new_total + round((v_elem->>'total_amount')::numeric, 2);
    END LOOP;
    v_new_total := ROUND(v_new_total, 2);

    -- 3. Check payment allocations
    SELECT COALESCE(SUM(amount_allocated), 0) INTO v_allocated_amount
    FROM public.vendor_payment_allocations
    WHERE purchase_id = p_purchase_id;

    -- Reject changing vendor if payments have already been allocated
    IF v_allocated_amount > 0 AND p_vendor_id IS DISTINCT FROM v_header.vendor_id THEN
        RAISE EXCEPTION 'Cannot change vendor on invoice %: Payments (₹%) have already been allocated against this bill',
            v_header.purchase_number, v_allocated_amount;
    END IF;

    -- Reject if new total is less than already allocated payment
    IF v_new_total + v_header.conveyance_amount + coalesce(v_header.tax_amount,0) - coalesce(v_header.discount_amount,0) < v_allocated_amount THEN
        RAISE EXCEPTION 'Cannot update purchase invoice %: New total (₹%) cannot be less than already allocated payment (₹%)',
            v_header.purchase_number, v_new_total, v_allocated_amount;
    END IF;

    -- Determine Central Store location
    SELECT id INTO v_target_loc
    FROM public.inventory_locations
    WHERE code = 'STORE' OR name ILIKE '%central store%'
    LIMIT 1;

    -- Get vendor name for notes
    SELECT name INTO v_vendor_name FROM public.vendors WHERE id = p_vendor_id;

    -- 4. Temporary table to compute net delta per (item_id, location_id)
    CREATE TEMP TABLE tmp_item_loc_delta (
        item_id UUID,
        location_id UUID,
        old_qty NUMERIC DEFAULT 0,
        new_qty NUMERIC DEFAULT 0
    ) ON COMMIT DROP;

    -- Record old line quantities to be reversed
    FOR v_old_line IN
        SELECT pl.*
        FROM public.purchase_lines pl
        WHERE pl.purchase_id = p_purchase_id
    LOOP
        SELECT destination_location_id INTO v_line_loc
        FROM public.stock_movements
        WHERE reference_id = p_purchase_id
          AND reference_type = 'purchase_header'
          AND item_id = v_old_line.item_id
          AND movement_type = 'purchase'
        ORDER BY created_at DESC
        LIMIT 1;

        IF v_line_loc IS NULL THEN
            v_line_loc := v_target_loc;
        END IF;

        INSERT INTO tmp_item_loc_delta (item_id, location_id, old_qty, new_qty)
        VALUES (v_old_line.item_id, v_line_loc, v_old_line.quantity, 0);
    END LOOP;

    -- Record new line quantities to be inwarded
    FOR v_elem IN SELECT * FROM jsonb_array_elements(p_lines)
    LOOP
        v_item_id := (v_elem->>'item_id')::uuid;
        v_qty := (v_elem->>'quantity')::numeric;

        IF v_qty IS NULL OR v_qty <= 0 THEN
            RAISE EXCEPTION 'Line quantity must be greater than zero';
        END IF;

        INSERT INTO tmp_item_loc_delta (item_id, location_id, old_qty, new_qty)
        VALUES (v_item_id, v_target_loc, 0, v_qty);
    END LOOP;

    -- 5. Net delta pre-validation: check that available - old_qty + new_qty >= 0
    FOR r IN
        SELECT 
            d.item_id, 
            d.location_id, 
            SUM(d.old_qty) as total_old_qty, 
            SUM(d.new_qty) as total_new_qty,
            COALESCE(ils.quantity, 0) as current_avail
        FROM tmp_item_loc_delta d
        LEFT JOIN public.item_location_stocks ils ON (ils.item_id = d.item_id AND ils.location_id = d.location_id)
        GROUP BY d.item_id, d.location_id, ils.quantity
    LOOP
        IF (r.current_avail - r.total_old_qty + r.total_new_qty) < 0 THEN
            SELECT name INTO v_item_name FROM public.inventory_items WHERE id = r.item_id;
            SELECT name INTO v_loc_name FROM public.inventory_locations WHERE id = r.location_id;
            RAISE EXCEPTION 'Cannot update purchase invoice %: Insufficient stock for item "%" at location "%" (Available: %, Net change: %, Resulting: %)',
                v_header.purchase_number,
                COALESCE(v_item_name, r.item_id::text),
                COALESCE(v_loc_name, r.location_id::text),
                r.current_avail,
                (r.total_new_qty - r.total_old_qty),
                (r.current_avail - r.total_old_qty + r.total_new_qty);
        END IF;
    END LOOP;

    -- 6. Apply net delta to item_location_stocks
    FOR r IN
        SELECT 
            d.item_id, 
            d.location_id, 
            SUM(d.old_qty) as total_old_qty, 
            SUM(d.new_qty) as total_new_qty
        FROM tmp_item_loc_delta d
        GROUP BY d.item_id, d.location_id
    LOOP
        INSERT INTO public.item_location_stocks (item_id, location_id, quantity, updated_at)
        VALUES (r.item_id, r.location_id, GREATEST(0, r.total_new_qty - r.total_old_qty), now())
        ON CONFLICT (item_id, location_id)
        DO UPDATE SET quantity = item_location_stocks.quantity - r.total_old_qty + r.total_new_qty, updated_at = now();
    END LOOP;

    -- 7. Delete old stock movements and purchase lines
    DELETE FROM public.stock_movements
    WHERE reference_id = p_purchase_id AND reference_type = 'purchase_header';

    DELETE FROM public.purchase_lines
    WHERE purchase_id = p_purchase_id;

    -- 8. Update purchase_headers
    UPDATE public.purchase_headers
    SET vendor_id = p_vendor_id,
        purchase_date = p_purchase_date,
        business_date = p_purchase_date,
        invoice_number = NULLIF(TRIM(p_invoice_number), ''),
        total_amount = v_new_total,
        net_amount = v_new_total + v_header.conveyance_amount + coalesce(v_header.tax_amount,0) - coalesce(v_header.discount_amount,0),
        notes = NULLIF(TRIM(p_notes), ''),
        updated_at = now()
    WHERE id = p_purchase_id;

    -- 9. Insert new purchase_lines and new stock_movements
    FOR v_elem IN SELECT * FROM jsonb_array_elements(p_lines)
    LOOP
        v_item_id := (v_elem->>'item_id')::uuid;
        v_qty := (v_elem->>'quantity')::numeric;
        v_rate := (v_elem->>'rate')::numeric;
        v_line_total := (v_elem->>'total_amount')::numeric;
        v_pkg_id := NULLIF(v_elem->>'packaging_unit_id', '')::uuid;
        v_brand_snap := NULLIF(TRIM(v_elem->>'brand_name_snapshot'), '');
        v_pack_unit_snap := NULLIF(TRIM(v_elem->>'pack_unit_snapshot'), '');
        v_pack_qty := NULLIF(v_elem->>'pack_quantity', '')::numeric;
        v_pack_rate := NULLIF(v_elem->>'pack_rate', '')::numeric;
        v_conv_snap := NULLIF(v_elem->>'conversion_factor_snapshot', '')::numeric;

        -- Fetch group_id for stock_movements
        SELECT group_id INTO v_group_id FROM public.inventory_items WHERE id = v_item_id;

        -- Insert line item with exact total_amount
        INSERT INTO public.purchase_lines (
            purchase_id, item_id, unit_id, quantity, rate, total_amount,
            packaging_unit_id, brand_name_snapshot, pack_unit_snapshot,
            pack_quantity, pack_rate, conversion_factor_snapshot
        ) VALUES (
            p_purchase_id, v_item_id, (select unit_id from inventory_items where id=v_item_id), v_qty, v_rate, v_line_total,
            v_pkg_id, v_brand_snap, v_pack_unit_snap,
            v_pack_qty, v_pack_rate, v_conv_snap
        );

        -- Insert stock movement with group_id populated
        INSERT INTO public.stock_movements (
            business_date, item_id, group_id, movement_type, quantity, unit_cost, total_value,
            source_location_id, destination_location_id, purpose,
            reference_id, reference_type, notes, created_by
        ) VALUES (
            p_purchase_date, v_item_id, v_group_id, 'purchase', v_qty, v_rate, v_line_total,
            NULL, v_target_loc, 'Vendor Inward Receipt (Edited)',
            p_purchase_id, 'purchase_header', 'PO ' || v_header.purchase_number || ' - ' || COALESCE(v_vendor_name, 'Vendor'), p_edited_by
        );

        -- Update vendor price memory
        INSERT INTO public.vendor_items (vendor_id, inventory_item_id, last_purchase_rate, last_purchase_date, is_preferred)
        VALUES (p_vendor_id, v_item_id, v_rate, p_purchase_date, true)
        ON CONFLICT (vendor_id, inventory_item_id)
        DO UPDATE SET last_purchase_rate = v_rate, last_purchase_date = p_purchase_date;
    END LOOP;

    -- 10. Recalculate WAC and synchronized stock for all affected items
    FOR v_distinct_item_id IN
        SELECT DISTINCT item_id FROM tmp_item_loc_delta
    LOOP
        PERFORM public.recalculate_item_wac(v_distinct_item_id);
    END LOOP;

    RETURN jsonb_build_object(
        'success', true,
        'purchase_id', p_purchase_id,
        'purchase_number', v_header.purchase_number,
        'net_amount', (select net_amount from purchase_headers where id=p_purchase_id),
        'status', v_header.status
    );
END;
$function$
;

-- Use the established edit transaction for allocation checks, line validation and stock/WAC updates.
create or replace function public.save_purchase_bill(p_id uuid,p_new boolean,p_vendor uuid,p_date date,p_bill text,p_notes text,p_lines jsonb,p_freight numeric,p_actor uuid,p_ack uuid[])
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare ref text; result jsonb; entry jsonb; request_line uuid; request_id_to_close uuid; duplicates jsonb; vendor_key text;
begin
  if p_freight < 0 or p_freight is null or p_freight <> round(p_freight,2) then raise exception 'Invalid conveyance'; end if;
  if p_new then
    if not exists(select 1 from vendors where id=p_vendor and is_active) then raise exception 'Inactive vendor'; end if;
    select lower(regexp_replace(trim(name),'\s+',' ','g')) into vendor_key from vendors where id=p_vendor;
    perform pg_advisory_xact_lock(hashtextextended(vendor_key,0));
    if not exists(select 1 from purchase_headers where id=p_id) then
      select jsonb_agg(to_jsonb(m)) into duplicates from (
        select i.* from purchase_invoice_index i where i.status not in ('draft','cancelled')
        and (i.vendor_id=p_vendor or lower(regexp_replace(trim(i.vendor_name),'\s+',' ','g'))=vendor_key)
        and (nullif(lower(trim(p_bill)),'')=lower(trim(i.invoice_number)) or
          (i.purchase_date=p_date and i.net_amount=p_freight+(select sum(round((l->>'total_amount')::numeric,2)) from jsonb_array_elements(p_lines) l)))
        and not(i.id=any(coalesce(p_ack,'{}'))) order by i.purchase_date desc,i.id
      ) m;
      if duplicates is not null then return jsonb_build_object('duplicates',duplicates); end if;
    end if;
    ref := 'PO-' || upper(substr(replace(p_id::text,'-',''),1,12));
    insert into purchase_headers(id,purchase_number,vendor_id,purchase_date,business_date,total_amount,net_amount,conveyance_amount,created_by)
    values(p_id,ref,p_vendor,p_date,p_date,0,0,p_freight,p_actor) on conflict(id) do nothing;
    if not found then
      select purchase_number into ref from purchase_headers where id=p_id and created_by=p_actor and vendor_id=p_vendor;
      if ref is null then raise exception 'Invoice identity conflict'; end if;
      return jsonb_build_object('purchase_number',ref);
    end if;
  else
    update purchase_headers set conveyance_amount=coalesce(p_freight,conveyance_amount) where id=p_id;
  end if;
  perform id from inventory_items where id in (select (value->>'item_id')::uuid from jsonb_array_elements(p_lines)) order by id for update;
  for entry in select value from jsonb_array_elements(p_lines) loop
    if (entry->>'quantity')::numeric<=0 or (entry->>'rate')::numeric<0 or (entry->>'total_amount')::numeric<0
      or (entry->>'unit_id')::uuid is distinct from (select unit_id from inventory_items where id=(entry->>'item_id')::uuid)
    then raise exception 'Invalid purchase line or changed base unit'; end if;
  end loop;
  result := edit_purchase_invoice(p_id,p_vendor,p_date,p_bill,p_notes,p_lines,p_actor);
  for entry in select value from jsonb_array_elements(p_lines) loop
    request_line := (entry->>'source_request_line_id')::uuid;
    if p_new and request_line is not null then
      update purchase_request_lines set approval_status='purchased',converted_purchase_id=p_id,updated_at=now()
      where id=request_line and item_id=(entry->>'item_id')::uuid and approval_status in ('approved','auto_approved')
      returning request_id into strict request_id_to_close;
      perform id from purchase_requests where id=request_id_to_close for update;
      update purchase_requests set status='completed',updated_at=now() where id=request_id_to_close
      and not exists(select 1 from purchase_request_lines where request_id=request_id_to_close and approval_status not in ('purchased','rejected'));
    end if;
  end loop;
  return result;
end $$;
revoke all on function public.save_purchase_bill(uuid,boolean,uuid,date,text,text,jsonb,numeric,uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.save_purchase_bill(uuid,boolean,uuid,date,text,text,jsonb,numeric,uuid,uuid[]) to service_role;

CREATE OR REPLACE FUNCTION public.fn_get_unit_conversion_factor(p_from_unit_id uuid, p_to_unit_id uuid, p_item_id uuid DEFAULT NULL::uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_from_symbol TEXT;
  v_to_symbol TEXT;
  v_m_from NUMERIC;
  v_m_to NUMERIC;
  v_v_from NUMERIC;
  v_v_to NUMERIC;
  v_item_base_unit UUID;
  v_item_sec_unit UUID;
  v_conversion_factor NUMERIC;
  v_pack_size NUMERIC;
BEGIN
  IF p_from_unit_id IS NULL OR p_to_unit_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF p_from_unit_id = p_to_unit_id THEN
    RETURN 1.0;
  END IF;

  SELECT LOWER(TRIM(symbol)) INTO v_from_symbol FROM public.units WHERE id = p_from_unit_id;
  SELECT LOWER(TRIM(symbol)) INTO v_to_symbol FROM public.units WHERE id = p_to_unit_id;

  IF v_from_symbol IS NULL OR v_to_symbol IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_from_symbol = v_to_symbol THEN
    RETURN 1.0;
  END IF;

  -- Mass conversions (base: g)
  v_m_from := CASE v_from_symbol
    WHEN 'mg' THEN 0.001
    WHEN 'g' THEN 1.0
    WHEN 'gm' THEN 1.0
    WHEN 't' THEN 1000000.0
    WHEN 'tonne' THEN 1000000.0
    WHEN 'kg' THEN 1000.0
    WHEN 'chutki' THEN 0.36
    ELSE NULL
  END;

  v_m_to := CASE v_to_symbol
    WHEN 'mg' THEN 0.001
    WHEN 'g' THEN 1.0
    WHEN 'gm' THEN 1.0
    WHEN 't' THEN 1000000.0
    WHEN 'tonne' THEN 1000000.0
    WHEN 'kg' THEN 1000.0
    WHEN 'chutki' THEN 0.36
    ELSE NULL
  END;

  IF v_m_from IS NOT NULL AND v_m_to IS NOT NULL AND v_m_to > 0 THEN
    RETURN (v_m_from / v_m_to);
  END IF;

  -- Volume conversions (base: ml)
  v_v_from := CASE v_from_symbol
    WHEN 'ml' THEN 1.0
    WHEN 'l' THEN 1000.0
    WHEN 'ltr' THEN 1000.0
    ELSE NULL
  END;

  v_v_to := CASE v_to_symbol
    WHEN 'ml' THEN 1.0
    WHEN 'l' THEN 1000.0
    WHEN 'ltr' THEN 1000.0
    ELSE NULL
  END;

  IF v_v_from IS NOT NULL AND v_v_to IS NOT NULL AND v_v_to > 0 THEN
    RETURN (v_v_from / v_v_to);
  END IF;

  -- A confirmed item-specific physical relationship takes priority over culinary estimates.
  select case when lower(from_unit)=v_from_symbol then multiplier else 1/multiplier end into v_conversion_factor
  from public.yatra_ingredient_unit_conversions where inventory_item_id=p_item_id and is_verified
    and ((lower(from_unit)=v_from_symbol and lower(to_unit)=v_to_symbol) or (lower(from_unit)=v_to_symbol and lower(to_unit)=v_from_symbol))
  order by verified_at desc limit 1;
  if found then return v_conversion_factor; end if;
  -- Culinary liquid equivalence (1 g = 1 ml, 1 kg = 1 L)
  IF v_m_from IS NOT NULL AND v_v_to IS NOT NULL AND v_v_to > 0 THEN
    RETURN (v_m_from / v_v_to);
  END IF;
  IF v_v_from IS NOT NULL AND v_m_to IS NOT NULL AND v_m_to > 0 THEN
    RETURN (v_v_from / v_m_to);
  END IF;

  -- Metadata-driven Item Specific conversions
  IF p_item_id IS NOT NULL THEN
    SELECT unit_id, secondary_unit_id, conversion_factor 
    INTO v_item_base_unit, v_item_sec_unit, v_conversion_factor
    FROM public.inventory_items
    WHERE id = p_item_id;

    IF v_conversion_factor IS NOT NULL AND v_conversion_factor > 0 AND v_item_base_unit IS NOT NULL AND v_item_sec_unit IS NOT NULL THEN
      IF p_from_unit_id = v_item_base_unit AND p_to_unit_id = v_item_sec_unit THEN
        RETURN v_conversion_factor;
      ELSIF p_from_unit_id = v_item_sec_unit AND p_to_unit_id = v_item_base_unit THEN
        RETURN (1.0 / v_conversion_factor);
      END IF;

      IF v_m_from IS NOT NULL AND p_to_unit_id = v_item_base_unit AND v_item_sec_unit = (SELECT id FROM public.units WHERE symbol = 'g' LIMIT 1) THEN
        RETURN (v_m_from / v_conversion_factor);
      END IF;

      IF p_from_unit_id = v_item_base_unit AND v_m_to IS NOT NULL AND v_item_sec_unit = (SELECT id FROM public.units WHERE symbol = 'g' LIMIT 1) THEN
        RETURN (v_conversion_factor / v_m_to);
      END IF;
    END IF;

    -- Packaging units check
    SELECT pack_size_in_base_units INTO v_pack_size
    FROM public.item_packaging_units
    WHERE inventory_item_id = p_item_id AND is_active = true
      AND (pack_unit_id = p_from_unit_id OR LOWER(TRIM(pack_unit_name)) = v_from_symbol)
    ORDER BY is_default DESC
    LIMIT 1;

    IF v_pack_size IS NOT NULL AND v_pack_size > 0 THEN
      IF p_to_unit_id = v_item_base_unit THEN
        RETURN v_pack_size;
      END IF;
      IF v_conversion_factor IS NOT NULL AND v_conversion_factor > 0 AND p_to_unit_id = v_item_sec_unit THEN
        RETURN (v_pack_size * v_conversion_factor);
      END IF;
      IF v_conversion_factor IS NOT NULL AND v_conversion_factor > 0 AND v_m_to IS NOT NULL AND v_item_sec_unit = (SELECT id FROM public.units WHERE symbol = 'g' LIMIT 1) THEN
        RETURN (v_pack_size * v_conversion_factor / v_m_to);
      END IF;
    END IF;

    SELECT pack_size_in_base_units INTO v_pack_size
    FROM public.item_packaging_units
    WHERE inventory_item_id = p_item_id AND is_active = true
      AND (pack_unit_id = p_to_unit_id OR LOWER(TRIM(pack_unit_name)) = v_to_symbol)
    ORDER BY is_default DESC
    LIMIT 1;

    IF v_pack_size IS NOT NULL AND v_pack_size > 0 THEN
      IF p_from_unit_id = v_item_base_unit THEN
        RETURN (1.0 / v_pack_size);
      END IF;
      IF v_conversion_factor IS NOT NULL AND v_conversion_factor > 0 AND v_m_from IS NOT NULL AND v_item_sec_unit = (SELECT id FROM public.units WHERE symbol = 'g' LIMIT 1) THEN
        RETURN (v_m_from / (v_conversion_factor * v_pack_size));
      END IF;
    END IF;
  END IF;

  RETURN NULL;
END;
$function$
;

-- Changing the unit and all dependent base-unit amounts is one transaction.
create or replace function public.rebase_inventory_item(p_item uuid,p_old uuid,p_fields jsonb,p_factor numeric,p_confirmed boolean,p_actor uuid,p_stock numeric)
returns public.inventory_items language plpgsql security invoker set search_path=public,pg_temp as $$
declare original inventory_items; edits inventory_items; new_unit uuid; old_symbol text; new_symbol text; f numeric;
  standard numeric; group_unit uuid; group_symbol text; group_factor numeric;
begin
  select * into strict original from inventory_items where id=p_item for update;
  if original.unit_id is distinct from p_old or original.current_stock is distinct from p_stock then
    raise exception 'Stock or base unit changed. Reopen the item to review the current quantity.';
  end if;
  edits := jsonb_populate_record(original,p_fields);
  new_unit := edits.unit_id;
  select lower(symbol) into strict old_symbol from units where id=p_old;
  select lower(symbol) into strict new_symbol from units where id=new_unit;
  if new_unit=p_old then raise exception 'Base unit already changed'; end if;
  if (old_symbol in ('mg','g','gm','kg','t','tonne') and new_symbol in ('mg','g','gm','kg','t','tonne')) or
     (old_symbol in ('ml','l','ltr') and new_symbol in ('ml','l','ltr')) then
    standard := fn_get_unit_conversion_factor(p_old,new_unit);
  end if;
  f := coalesce(standard,p_factor);
  if f is null or f<=0 or f::text in ('NaN','Infinity') or (standard is null and p_confirmed is not true) then raise exception 'A confirmed positive conversion factor is required'; end if;
  if f<>p_factor then raise exception 'Conversion factor changed'; end if;
  if original.current_stock*f<>round(original.current_stock*f,3) or edits.minimum_stock*f<>round(edits.minimum_stock*f,2)
    or edits.preferred_stock*f<>round(edits.preferred_stock*f,2) or original.current_weighted_average_cost/f<>round(original.current_weighted_average_cost/f,6)
    then raise exception 'Conversion exceeds inventory precision'; end if;
  if exists(select 1 from stock_movements where item_id=p_item and (quantity * f <> round(quantity * f,3) or unit_cost / f <> round(unit_cost / f,6))) then raise exception 'Conversion exceeds stored precision in stock_movements'; end if;
  if exists(select 1 from item_location_stocks where item_id=p_item and (quantity * f <> round(quantity * f,3))) then raise exception 'Conversion exceeds stored precision in item_location_stocks'; end if;
  if exists(select 1 from purchase_lines where item_id=p_item and (quantity * f <> round(quantity * f,3) or rate / f <> round(rate / f,6))) then raise exception 'Conversion exceeds stored precision in purchase_lines'; end if;
  if exists(select 1 from consumption_issue_items where item_id=p_item and (quantity * f <> round(quantity * f,3) or unit_cost / f <> round(unit_cost / f,2))) then raise exception 'Conversion exceeds stored precision in consumption_issue_items'; end if;
  if exists(select 1 from inventory_count_items where item_id=p_item and (expected_quantity * f <> round(expected_quantity * f,3) or physical_quantity * f <> round(physical_quantity * f,3) or variance_quantity * f <> round(variance_quantity * f,3))) then raise exception 'Conversion exceeds stored precision in inventory_count_items'; end if;
  if exists(select 1 from vendor_items where inventory_item_id=p_item and (last_purchase_rate / f <> round(last_purchase_rate / f,2))) then raise exception 'Conversion exceeds stored precision in vendor_items'; end if;
  if exists(select 1 from physical_asset_status_ledger where item_id=p_item and (quantity * f <> round(quantity * f,2))) then raise exception 'Conversion exceeds stored precision in physical_asset_status_ledger'; end if;
  if exists(select 1 from employee_uniform_issue_items where item_id=p_item and (quantity * f <> round(quantity * f,0))) then raise exception 'Conversion exceeds stored precision in employee_uniform_issue_items'; end if;
  update stock_movements set quantity=quantity * f, unit_cost=unit_cost / f where item_id=p_item;
  update item_location_stocks set quantity=quantity * f where item_id=p_item;
  update purchase_lines set quantity=quantity * f, conversion_factor_snapshot=conversion_factor_snapshot * f, rate=rate / f, unit_id=new_unit where item_id=p_item;
  update consumption_issue_items set quantity=quantity * f, unit_cost=unit_cost / f where item_id=p_item;
  update inventory_count_items set expected_quantity=expected_quantity * f, physical_quantity=physical_quantity * f, variance_quantity=variance_quantity * f where item_id=p_item;
  update purchase_request_lines set requested_quantity=requested_quantity * f, approved_quantity=approved_quantity * f, conversion_factor_snapshot=conversion_factor_snapshot * f, stock_at_request=stock_at_request * f, min_par_snapshot=min_par_snapshot * f, max_par_snapshot=max_par_snapshot * f, estimated_unit_rate=estimated_unit_rate / f where item_id=p_item;
  update item_packaging_units set pack_size_in_base_units=pack_size_in_base_units * f where inventory_item_id=p_item;
  update vendor_items set last_purchase_rate=last_purchase_rate / f where inventory_item_id=p_item;
  update physical_asset_status_ledger set quantity=quantity * f where item_id=p_item;
  update employee_uniform_issue_items set quantity=quantity * f where item_id=p_item;
  -- Historical pack counts and pack prices, extended money values, and recipe quantities in explicitly named units stay meaningful.
  if standard is null then
    select g.base_unit_id,lower(u.symbol) into group_unit,group_symbol from logical_ingredient_groups g join units u on u.id=g.base_unit_id where g.id=original.group_id;
    group_factor := fn_get_unit_conversion_factor(p_old,group_unit,p_item);
    update yatra_ingredient_unit_conversions set multiplier=case when lower(from_unit)=old_symbol then f else 1/f end,is_verified=true,verified_by=p_actor,verified_at=now()
      where inventory_item_id=p_item and ((lower(from_unit)=old_symbol and lower(to_unit)=new_symbol) or (lower(from_unit)=new_symbol and lower(to_unit)=old_symbol));
    if not found then insert into yatra_ingredient_unit_conversions(inventory_item_id,from_unit,to_unit,multiplier,is_verified,verified_by,verified_at)
    values(p_item,old_symbol,new_symbol,f,true,p_actor,now()); end if;
    if group_unit is not null and group_unit not in (p_old,new_unit) and group_factor>0 then
      update yatra_ingredient_unit_conversions set multiplier=group_factor/f,verified_by=p_actor,verified_at=now(),is_verified=true
        where inventory_item_id=p_item and lower(from_unit)=new_symbol and lower(to_unit)=group_symbol;
      if not found then insert into yatra_ingredient_unit_conversions(inventory_item_id,from_unit,to_unit,multiplier,is_verified,verified_by,verified_at)
        values(p_item,new_symbol,group_symbol,group_factor/f,true,p_actor,now()); end if;
    end if;
  end if;
  perform set_config('yatra.rebase_item',p_item::text,true);
  update inventory_items set unit_id=new_unit, current_stock=original.current_stock*f,current_weighted_average_cost=original.current_weighted_average_cost/f,
    minimum_stock=edits.minimum_stock*f,preferred_stock=edits.preferred_stock*f,max_stock_level=edits.max_stock_level*f,
    conversion_factor=case when edits.secondary_unit_id is null or edits.secondary_unit_id=new_unit then 1 else edits.conversion_factor*f end,
    item_code=edits.item_code,name=edits.name,name_hi=edits.name_hi,name_hi_is_custom=edits.name_hi_is_custom,category_id=edits.category_id,inventory_class=edits.inventory_class,secondary_unit_id=edits.secondary_unit_id,storage_type=edits.storage_type,shelf_life_days=edits.shelf_life_days,abc_class=edits.abc_class,abc_risk=edits.abc_risk,replenishment_frequency=edits.replenishment_frequency,notes=edits.notes,is_active=edits.is_active,group_id=edits.group_id, updated_at=now() where id=p_item returning * into edits;
  return edits;
end $$;
revoke all on function public.rebase_inventory_item(uuid,uuid,jsonb,numeric,boolean,uuid,numeric) from public,anon,authenticated;
grant execute on function public.rebase_inventory_item(uuid,uuid,jsonb,numeric,boolean,uuid,numeric) to service_role;
create or replace function public.require_inventory_rebase() returns trigger language plpgsql set search_path=public as $$
begin
  if old.unit_id is distinct from new.unit_id and old.unit_id is not null and current_setting('yatra.rebase_item',true) is distinct from old.id::text then
    raise exception 'Change the base unit using the inventory conversion dialog';
  end if;
  return new;
end $$;
create trigger inventory_unit_change before update of unit_id on public.inventory_items for each row execute function public.require_inventory_rebase();
