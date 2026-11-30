-- Schema-only fixture for the purchase and inventory migration rehearsal. All business rows are synthetic.
create role anon; create role authenticated; create role service_role; create schema auth; create function auth.uid() returns uuid language sql as $$select null::uuid$$;
create table consumption_issue_items(id uuid default gen_random_uuid() not null,issue_id uuid not null,item_id uuid not null,quantity numeric(12,3) not null,unit_cost numeric(12,2) not null,total_value numeric(12,2) not null,group_id uuid);
create table employee_uniform_issue_items(id uuid default gen_random_uuid() not null,issue_id uuid not null,uniform_item_id uuid,quantity integer default 1 not null,status text default 'Issued'::text not null,returned_at timestamp with time zone,notes text,item_id uuid);
create table inventory_count_items(id uuid default gen_random_uuid() not null,count_id uuid not null,item_id uuid not null,expected_quantity numeric(12,3) not null,physical_quantity numeric(12,3) not null,variance_quantity numeric(12,3) not null,variance_value numeric(12,2) not null,reason text,notes text);
create table inventory_item_aliases(id uuid default gen_random_uuid() not null,item_id uuid,alias text not null,normalized_alias text not null,alias_type text not null,notes text,created_at timestamp with time zone default now() not null,group_id uuid);
create table inventory_items(id uuid default gen_random_uuid() not null,item_code text,name text not null,category_id uuid,inventory_class text not null,unit_id uuid,secondary_unit_id uuid,minimum_stock numeric(10,2) default 0.00,preferred_stock numeric(10,2) default 0.00,replenishment_frequency text default 'As Required'::text,storage_type text default 'Ambient'::text,current_stock numeric(12,3) default 0.00,current_weighted_average_cost numeric(16,6) default 0.00,is_active boolean default true,notes text,created_at timestamp with time zone default now(),updated_at timestamp with time zone default now(),conversion_factor numeric default 1,name_hi text,name_hi_is_custom boolean default false,abc_risk text,is_costed boolean default false not null,group_id uuid,brand_name text,variant_name text,abc_class text default 'routine_monitoring'::text not null,max_stock_level numeric,shelf_life_days integer,last_counted_at timestamp with time zone);
create table inventory_locations(id uuid default gen_random_uuid() not null,code text not null,name text not null,location_type text not null,department_id uuid,parent_location_id uuid,is_active boolean default true not null,notes text,created_at timestamp with time zone default now(),updated_at timestamp with time zone default now(),name_hi text);
create table item_location_stocks(id uuid default gen_random_uuid() not null,item_id uuid not null,location_id uuid not null,quantity numeric(15,3) default 0.000 not null,created_at timestamp with time zone default now(),updated_at timestamp with time zone default now());
create table item_packaging_units(id uuid default gen_random_uuid() not null,inventory_item_id uuid not null,brand_name text not null,pack_unit_id uuid,pack_unit_name text not null,pack_size_in_base_units numeric not null,vendor_id uuid,is_default boolean default false not null,is_active boolean default true not null,created_at timestamp with time zone default now() not null,updated_at timestamp with time zone default now() not null);
create table logical_ingredient_groups(id uuid default gen_random_uuid() not null,group_code text not null,name text not null,name_hi text,category_id uuid,inventory_class text not null,base_unit_id uuid not null,abc_risk text,search_family text,is_active boolean default true not null,notes text,created_at timestamp with time zone default now() not null,updated_at timestamp with time zone default now() not null,last_valid_wac numeric(16,6) default NULL::numeric);
create table physical_asset_status_ledger(id uuid default gen_random_uuid() not null,item_id uuid not null,business_date date not null,event_type text not null,quantity numeric(10,2) not null,location_id uuid,notes text,recorded_by uuid,created_at timestamp with time zone default now());
create table purchase_headers(id uuid default gen_random_uuid() not null,purchase_number text not null,vendor_id uuid not null,purchase_date date not null,business_date date not null,invoice_number text,total_amount numeric(12,2) default 0.00 not null,discount_amount numeric(12,2) default 0.00,tax_amount numeric(12,2) default 0.00,net_amount numeric(12,2) default 0.00 not null,notes text,created_by uuid default auth.uid(),created_at timestamp with time zone default now(),updated_at timestamp with time zone default now(),status text default 'approved'::text,cancelled_at timestamp with time zone,cancelled_reason text);
create table purchase_lines(id uuid default gen_random_uuid() not null,purchase_id uuid not null,item_id uuid not null,quantity numeric(12,3) not null,unit_id uuid,rate numeric(16,6) not null,total_amount numeric(12,2) not null,storage_type text,notes text,packaging_unit_id uuid,brand_name_snapshot text,pack_unit_snapshot text,pack_quantity numeric,pack_rate numeric,conversion_factor_snapshot numeric);
create table purchase_request_lines(id uuid default gen_random_uuid() not null,request_id uuid not null,item_id uuid not null,preferred_vendor_id uuid,requested_quantity numeric not null,approved_quantity numeric,pack_unit_snapshot text,pack_quantity numeric,conversion_factor_snapshot numeric default 1,estimated_unit_rate numeric default 0 not null,estimated_total numeric default 0 not null,stock_at_request numeric default 0,min_par_snapshot numeric,max_par_snapshot numeric,abc_class_snapshot text,approval_status text default 'pending_approval'::text not null,was_auto_approved boolean default false not null,routing_reasons text[] default '{}'::text[],reviewed_by uuid,reviewed_at timestamp with time zone,review_note text,converted_purchase_id uuid,created_at timestamp with time zone default now(),updated_at timestamp with time zone default now());
create table purchase_requests(id uuid default gen_random_uuid() not null,request_number text not null,target_purchase_date date default CURRENT_DATE not null,status text default 'open'::text not null,notes text,requested_by uuid,created_at timestamp with time zone default now(),updated_at timestamp with time zone default now());
create table stock_movements(id uuid default gen_random_uuid() not null,business_date date not null,movement_date timestamp with time zone default now() not null,item_id uuid not null,movement_type text not null,quantity numeric(12,3) not null,unit_cost numeric(16,6) default 0.00 not null,total_value numeric(12,2) default 0.00 not null,department_id uuid,responsible_person_id uuid,purpose text,reference_id uuid,reference_type text,notes text,created_by uuid,created_at timestamp with time zone default now(),source_location_id uuid,destination_location_id uuid,group_id uuid);
create table units(id uuid default gen_random_uuid() not null,name text not null,symbol text not null,is_active boolean default true,created_at timestamp with time zone default now(),name_hi text,symbol_hi text);
create table vendor_items(id uuid default gen_random_uuid() not null,vendor_id uuid not null,inventory_item_id uuid not null,last_purchase_rate numeric(12,2),last_purchase_date date,is_preferred boolean default false,created_at timestamp with time zone default now());
create table vendor_payment_allocations(id uuid default gen_random_uuid() not null,payment_id uuid not null,purchase_id uuid not null,amount_allocated numeric(12,2) not null,created_at timestamp with time zone default now());
create table vendors(id uuid default gen_random_uuid() not null,vendor_code text,name text not null,contact_person text,phone text,address text,payment_terms text,payment_frequency text,preferred_payment_method_id uuid,is_active boolean default true,notes text,created_at timestamp with time zone default now(),updated_at timestamp with time zone default now(),alternate_phone text,supplier_categories text[] default '{}'::text[],name_hi text);
create table yatra_ingredient_unit_conversions(id uuid default gen_random_uuid() not null,ingredient_group_id uuid,inventory_item_id uuid,from_unit text not null,to_unit text not null,multiplier numeric not null,notes text,is_verified boolean default false not null,verified_by uuid,verified_at timestamp with time zone,created_at timestamp with time zone default now() not null,updated_at timestamp with time zone default now() not null);
alter table units add PRIMARY KEY (id);
alter table units add UNIQUE (symbol);
alter table inventory_items add CHECK ((inventory_class = ANY (ARRAY['Food Raw Material'::text, 'Non-Food Consumable'::text, 'Physical Asset'::text, 'Uniform'::text])));
alter table inventory_items add CHECK ((replenishment_frequency = ANY (ARRAY['Daily'::text, 'Periodic'::text, 'Monthly'::text, 'As Required'::text])));
alter table inventory_items add CHECK ((storage_type = ANY (ARRAY['Ambient'::text, 'Refrigerated'::text, 'Frozen'::text, 'Fresh'::text, 'Other'::text])));
alter table inventory_items add PRIMARY KEY (id);
alter table inventory_items add UNIQUE (item_code);
alter table stock_movements add PRIMARY KEY (id);
alter table consumption_issue_items add PRIMARY KEY (id);
alter table inventory_count_items add PRIMARY KEY (id);
alter table employee_uniform_issue_items add CHECK ((status = ANY (ARRAY['Issued'::text, 'Returned'::text, 'Lost'::text, 'Damaged'::text, 'Replaced'::text, 'Written Off'::text])));
alter table employee_uniform_issue_items add PRIMARY KEY (id);
alter table vendors add PRIMARY KEY (id);
alter table vendors add UNIQUE (vendor_code);
alter table vendor_items add PRIMARY KEY (id);
alter table vendor_items add UNIQUE (vendor_id, inventory_item_id);
alter table purchase_headers add PRIMARY KEY (id);
alter table purchase_headers add UNIQUE (purchase_number);
alter table purchase_lines add PRIMARY KEY (id);
alter table vendor_payment_allocations add PRIMARY KEY (id);
alter table inventory_items add CHECK (((conversion_factor IS NULL) OR (conversion_factor > (0)::numeric)));
alter table inventory_locations add PRIMARY KEY (id);
alter table inventory_locations add UNIQUE (code);
alter table item_location_stocks add CHECK ((quantity >= (0)::numeric));
alter table item_location_stocks add PRIMARY KEY (id);
alter table item_location_stocks add UNIQUE (item_id, location_id);
alter table physical_asset_status_ledger add CHECK ((quantity > (0)::numeric));
alter table physical_asset_status_ledger add PRIMARY KEY (id);
alter table stock_movements add CHECK ((movement_type = ANY (ARRAY['opening'::text, 'purchase'::text, 'issue'::text, 'consumption_issue'::text, 'transfer'::text, 'sale'::text, 'consumption'::text, 'staff_food'::text, 'wastage'::text, 'spoilage'::text, 'breakage'::text, 'loss'::text, 'return'::text, 'adjustment_inc'::text, 'adjustment_dec'::text, 'count_adjustment'::text, 'physical_count_adjustment'::text])));
alter table stock_movements add CHECK ((((movement_type = ANY (ARRAY['count_adjustment'::text, 'physical_count_adjustment'::text])) AND (quantity <> (0)::numeric)) OR ((movement_type <> ALL (ARRAY['count_adjustment'::text, 'physical_count_adjustment'::text])) AND (quantity > (0)::numeric))));
alter table inventory_items add CHECK ((abc_class = ANY (ARRAY['high_control'::text, 'frequent_monitoring'::text, 'routine_monitoring'::text])));
alter table inventory_items add CHECK ((abc_risk = ANY (ARRAY['Routine Monitoring'::text, 'Frequent Monitoring'::text, 'High Control'::text])));
alter table inventory_item_aliases add CHECK ((alias_type = ANY (ARRAY['hindi'::text, 'transliteration'::text, 'brand'::text, 'colloquial'::text, 'common'::text])));
alter table inventory_item_aliases add PRIMARY KEY (id);
alter table inventory_item_aliases add UNIQUE (item_id, normalized_alias);
alter table item_packaging_units add CHECK ((pack_size_in_base_units > (0)::numeric));
alter table item_packaging_units add PRIMARY KEY (id);
alter table purchase_headers add CHECK ((status = ANY (ARRAY['draft'::text, 'approved'::text, 'cancelled'::text])));
alter table logical_ingredient_groups add CHECK ((inventory_class = ANY (ARRAY['Food Raw Material'::text, 'Non-Food Consumable'::text, 'Physical Asset'::text, 'Uniform'::text])));
alter table logical_ingredient_groups add CHECK ((abc_risk = ANY (ARRAY['Routine Monitoring'::text, 'Frequent Monitoring'::text, 'High Control'::text])));
alter table logical_ingredient_groups add PRIMARY KEY (id);
alter table logical_ingredient_groups add UNIQUE (group_code);
alter table logical_ingredient_groups add UNIQUE (name);
alter table purchase_requests add CHECK ((status = ANY (ARRAY['open'::text, 'completed'::text, 'cancelled'::text])));
alter table purchase_requests add PRIMARY KEY (id);
alter table purchase_requests add UNIQUE (request_number);
alter table purchase_request_lines add CHECK ((requested_quantity > (0)::numeric));
alter table purchase_request_lines add CHECK ((approval_status = ANY (ARRAY['auto_approved'::text, 'pending_approval'::text, 'approved'::text, 'rejected'::text, 'purchased'::text])));
alter table purchase_request_lines add PRIMARY KEY (id);
alter table inventory_items add UNIQUE (id, group_id);
alter table yatra_ingredient_unit_conversions add CHECK ((multiplier > (0)::numeric));
alter table yatra_ingredient_unit_conversions add CHECK ((((ingredient_group_id IS NOT NULL) AND (inventory_item_id IS NULL)) OR ((ingredient_group_id IS NULL) AND (inventory_item_id IS NOT NULL))));
alter table yatra_ingredient_unit_conversions add CHECK (((NOT is_verified) OR ((verified_by IS NOT NULL) AND (verified_at IS NOT NULL))));
alter table yatra_ingredient_unit_conversions add PRIMARY KEY (id);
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
BEGIN
    FOR m IN 
        SELECT sm.*
        FROM public.stock_movements sm
        LEFT JOIN public.purchase_headers ph ON (sm.reference_type = 'purchase_header' AND sm.reference_id = ph.id)
        WHERE sm.item_id = p_item_id
          AND (ph.status IS NULL OR ph.status != 'cancelled')
          AND COALESCE(sm.reference_type, '') != 'purchase_cancellation'
        ORDER BY sm.business_date ASC, sm.created_at ASC, sm.id ASC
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
        v_running_wac := 0;
        v_is_costed := false;
    END IF;

    UPDATE public.inventory_items
    SET current_stock = v_location_total,
        current_weighted_average_cost = v_running_wac,
        is_costed = v_is_costed,
        updated_at = now()
    WHERE id = p_item_id;

    RETURN v_running_wac;
END;
$function$
;
