-- Migration: 20270102030000_twelve_classifications_and_admin_count_tools.sql
-- Purpose:
--   1. Upgrade accounting_classification from 8 legacy buckets to 12 MIS classifications
--      in STRICT 4-step order (DROP CHECK -> Backfill -> DEFAULT -> ADD CHECK).
--   2. Safely consolidate legacy secondary_unit_id + conversion_factor into item_packaging_units
--      without dropping legacy columns or creating duplicate / metric / 1-unit garbage packs.
--   3. Update public.get_month_end_summary(p_month) for all 12 MIS buckets with zero double-counting.
--   4. Add 3 strictly Admin-only locked SECURITY DEFINER RPCs for /inventory/count.
-- Safety:
--   - Strictly idempotent & pg-safeupdate-compliant (every UPDATE/DELETE has a WHERE clause).
--   - Does NOT wipe or alter existing inventory_counts / inventory_count_items drafts or history.
--   - audit_logs writes strictly to old_values / new_values (never details).

-- ============================================================================
-- 2.1 Step 1: Drop old CHECK constraints FIRST
-- ============================================================================
ALTER TABLE public.inventory_items
  DROP CONSTRAINT IF EXISTS inventory_items_accounting_classification_check;

ALTER TABLE public.inventory_categories
  DROP CONSTRAINT IF EXISTS inventory_categories_default_acct_class_check;

-- ============================================================================
-- 2.1 Step 2: Idempotent WHERE-guarded Backfill to 12 MIS classifications
-- ============================================================================
-- 2a. inventory_categories.default_accounting_classification
UPDATE public.inventory_categories
SET default_accounting_classification = CASE
  WHEN name IN ('Dairy Products', 'Butter & Butter Substitute') THEN 'Dairy'
  WHEN name IN ('Vegetables', 'Fruits') THEN 'Mandi'
  WHEN name IN (
    'Aata', 'Bakery', 'Canned Foods', 'Chinese Ingredients', 'Coffee & Tea',
    'Dal', 'Dry Fruits & Seeds', 'Dry Grocery', 'Food Additives', 'Frozen',
    'Italian', 'Oils', 'Paan', 'Ready to Eat', 'Rice', 'Sachet', 'Salt',
    'Sauces & Condiments', 'Spices & Masala', 'Starches & Thickeners', 'Sweeteners'
  ) THEN 'Grocery'
  WHEN name IN ('Beverages', 'Beverage Mixers & Syrups', 'Beverage Toppings') THEN 'Beverages'
  WHEN name = 'Ice Cream' THEN 'Ice Cream'
  WHEN name IN ('Disposable Serveware', 'Packaging', 'Tissue', 'Serveware') THEN 'Packaging & Disposables'
  WHEN name IN ('Fuel', 'Fuel & Generator', 'LPG') THEN 'Fuel'
  WHEN name IN ('Cleaning Materials', 'Cleaning Equipment', 'Air Freshener', 'Hygiene', 'Kitchen Consumables') THEN 'Housekeeping'
  WHEN name = 'Decor & Events' THEN 'Decor & Events'
  WHEN name = 'Stationery' THEN 'Administrative'
  WHEN name = 'Camel' THEN 'Camel'
  ELSE 'Others'
END
WHERE default_accounting_classification IS DISTINCT FROM (
  CASE
    WHEN name IN ('Dairy Products', 'Butter & Butter Substitute') THEN 'Dairy'
    WHEN name IN ('Vegetables', 'Fruits') THEN 'Mandi'
    WHEN name IN (
      'Aata', 'Bakery', 'Canned Foods', 'Chinese Ingredients', 'Coffee & Tea',
      'Dal', 'Dry Fruits & Seeds', 'Dry Grocery', 'Food Additives', 'Frozen',
      'Italian', 'Oils', 'Paan', 'Ready to Eat', 'Rice', 'Sachet', 'Salt',
      'Sauces & Condiments', 'Spices & Masala', 'Starches & Thickeners', 'Sweeteners'
    ) THEN 'Grocery'
    WHEN name IN ('Beverages', 'Beverage Mixers & Syrups', 'Beverage Toppings') THEN 'Beverages'
    WHEN name = 'Ice Cream' THEN 'Ice Cream'
    WHEN name IN ('Disposable Serveware', 'Packaging', 'Tissue', 'Serveware') THEN 'Packaging & Disposables'
    WHEN name IN ('Fuel', 'Fuel & Generator', 'LPG') THEN 'Fuel'
    WHEN name IN ('Cleaning Materials', 'Cleaning Equipment', 'Air Freshener', 'Hygiene', 'Kitchen Consumables') THEN 'Housekeeping'
    WHEN name = 'Decor & Events' THEN 'Decor & Events'
    WHEN name = 'Stationery' THEN 'Administrative'
    WHEN name = 'Camel' THEN 'Camel'
    ELSE 'Others'
  END
);

-- 2b. inventory_items.accounting_classification (keeps Coffee & Tea strictly inside Grocery!)
UPDATE public.inventory_items ii
SET accounting_classification = CASE
  -- Packing boxes misplaced under Decor & Events
  WHEN lower(btrim(ii.name)) IN ('breakfast packing box', 'popcorn packing sleeve') THEN 'Packaging & Disposables'
  -- Fuel (old Gas, Koyla, or Fuel category incl. High Speed Diesel (HSD) & Petrol)
  WHEN ii.accounting_classification IN ('Gas', 'Koyla')
    OR ic.name IN ('Fuel', 'Fuel & Generator', 'LPG') THEN 'Fuel'
  -- Beverages (old Mineral Water or Beverage categories; Coffee & Tea stays Grocery!)
  WHEN ii.accounting_classification = 'Mineral Water'
    OR ic.name IN ('Beverages', 'Beverage Mixers & Syrups', 'Beverage Toppings') THEN 'Beverages'
  -- Ice Cream
  WHEN ic.name = 'Ice Cream' THEN 'Ice Cream'
  -- Packaging & Disposables
  WHEN ic.name IN ('Disposable Serveware', 'Packaging', 'Tissue', 'Serveware') THEN 'Packaging & Disposables'
  -- Housekeeping
  WHEN ic.name IN ('Cleaning Materials', 'Cleaning Equipment', 'Air Freshener', 'Hygiene', 'Kitchen Consumables') THEN 'Housekeeping'
  -- Decor & Events (excluding the 2 packing boxes handled above)
  WHEN ic.name = 'Decor & Events' THEN 'Decor & Events'
  -- Administrative
  WHEN ic.name = 'Stationery' THEN 'Administrative'
  -- Camel
  WHEN ic.name = 'Camel' THEN 'Camel'
  -- Fix stray food items stuck in 'Other'
  WHEN ic.name = 'Butter & Butter Substitute' THEN 'Dairy'
  WHEN ic.name IN ('Bakery', 'Sauces & Condiments') THEN 'Grocery'
  -- Preserve already-valid 12-value classifications
  WHEN ii.accounting_classification IN (
    'Dairy', 'Mandi', 'Grocery', 'Beverages', 'Ice Cream', 'Packaging & Disposables',
    'Fuel', 'Housekeeping', 'Decor & Events', 'Administrative', 'Camel', 'Others'
  ) THEN ii.accounting_classification
  -- Any remaining 'Other' or NULL -> 'Others'
  ELSE 'Others'
END,
updated_at = now()
FROM (
  SELECT i.id, i.category_id FROM public.inventory_items i
) src
LEFT JOIN public.inventory_categories ic ON ic.id = src.category_id
WHERE ii.id = src.id
  AND ii.accounting_classification IS DISTINCT FROM (
    CASE
      WHEN lower(btrim(ii.name)) IN ('breakfast packing box', 'popcorn packing sleeve') THEN 'Packaging & Disposables'
      WHEN ii.accounting_classification IN ('Gas', 'Koyla')
        OR ic.name IN ('Fuel', 'Fuel & Generator', 'LPG') THEN 'Fuel'
      WHEN ii.accounting_classification = 'Mineral Water'
        OR ic.name IN ('Beverages', 'Beverage Mixers & Syrups', 'Beverage Toppings') THEN 'Beverages'
      WHEN ic.name = 'Ice Cream' THEN 'Ice Cream'
      WHEN ic.name IN ('Disposable Serveware', 'Packaging', 'Tissue', 'Serveware') THEN 'Packaging & Disposables'
      WHEN ic.name IN ('Cleaning Materials', 'Cleaning Equipment', 'Air Freshener', 'Hygiene', 'Kitchen Consumables') THEN 'Housekeeping'
      WHEN ic.name = 'Decor & Events' THEN 'Decor & Events'
      WHEN ic.name = 'Stationery' THEN 'Administrative'
      WHEN ic.name = 'Camel' THEN 'Camel'
      WHEN ic.name = 'Butter & Butter Substitute' THEN 'Dairy'
      WHEN ic.name IN ('Bakery', 'Sauces & Condiments') THEN 'Grocery'
      WHEN ii.accounting_classification IN (
        'Dairy', 'Mandi', 'Grocery', 'Beverages', 'Ice Cream', 'Packaging & Disposables',
        'Fuel', 'Housekeeping', 'Decor & Events', 'Administrative', 'Camel', 'Others'
      ) THEN ii.accounting_classification
      ELSE 'Others'
    END
  );

-- ============================================================================
-- 2.1 Step 3: Update column DEFAULTs to 'Others'
-- ============================================================================
ALTER TABLE public.inventory_items
  ALTER COLUMN accounting_classification SET DEFAULT 'Others';

ALTER TABLE public.inventory_categories
  ALTER COLUMN default_accounting_classification SET DEFAULT 'Others';

-- ============================================================================
-- 2.1 Step 4: Add new 12-value CHECK constraints LAST
-- ============================================================================
ALTER TABLE public.inventory_items
  ADD CONSTRAINT inventory_items_accounting_classification_check
  CHECK (
    accounting_classification IS NULL
    OR accounting_classification = ANY (ARRAY[
      'Dairy'::text,
      'Mandi'::text,
      'Grocery'::text,
      'Beverages'::text,
      'Ice Cream'::text,
      'Packaging & Disposables'::text,
      'Fuel'::text,
      'Housekeeping'::text,
      'Decor & Events'::text,
      'Administrative'::text,
      'Camel'::text,
      'Others'::text
    ])
  );

ALTER TABLE public.inventory_categories
  ADD CONSTRAINT inventory_categories_default_acct_class_check
  CHECK (
    default_accounting_classification IS NULL
    OR default_accounting_classification = ANY (ARRAY[
      'Dairy'::text,
      'Mandi'::text,
      'Grocery'::text,
      'Beverages'::text,
      'Ice Cream'::text,
      'Packaging & Disposables'::text,
      'Fuel'::text,
      'Housekeeping'::text,
      'Decor & Events'::text,
      'Administrative'::text,
      'Camel'::text,
      'Others'::text
    ])
  );

-- ============================================================================
-- 2.1 Step 5: Idempotent Legacy secondary_unit_id -> item_packaging_units Consolidation
-- (Keeps secondary_unit_id & conversion_factor columns intact for backward compatibility)
-- ============================================================================
DO $$
DECLARE
  r record;
  v_matching_pack_id uuid;
  v_new_pack_id uuid;
  v_is_standard boolean;
  v_is_unconfigured_pack boolean;
  v_new_default_key text;
BEGIN
  -- Clear self-referencing secondary_unit_id = unit_id rows first
  UPDATE public.inventory_items
  SET
    default_purchase_unit_key = CASE
      WHEN default_purchase_unit_key = 'secondary' THEN 'base'
      ELSE default_purchase_unit_key
    END,
    secondary_unit_id = NULL,
    conversion_factor = 1,
    updated_at = now()
  WHERE secondary_unit_id IS NOT NULL
    AND secondary_unit_id = unit_id;

  -- Consolidate remaining secondary_unit_id <> unit_id rows
  FOR r IN
    SELECT
      ii.id,
      ii.unit_id,
      ii.secondary_unit_id,
      ii.conversion_factor,
      ii.brand_name,
      ii.default_purchase_unit_key,
      u_base.symbol AS base_sym,
      u_sec.symbol AS sec_sym,
      u_sec.name AS sec_name
    FROM public.inventory_items ii
    JOIN public.units u_base ON u_base.id = ii.unit_id
    JOIN public.units u_sec ON u_sec.id = ii.secondary_unit_id
    WHERE ii.secondary_unit_id IS NOT NULL
      AND ii.secondary_unit_id <> ii.unit_id
  LOOP
    v_matching_pack_id := NULL;
    v_new_pack_id := NULL;
    v_new_default_key := r.default_purchase_unit_key;

    -- Guard 1: Standard metric pairs (ml<->L, g<->kg, etc.) work natively
    v_is_standard := (public.month_end_standard_factor(r.base_sym, r.sec_sym) IS NOT NULL);

    -- Guard 2: Existing active item_packaging_units row matching unit, name, "name (..." prefix, or exact factor
    SELECT p.id INTO v_matching_pack_id
    FROM public.item_packaging_units p
    WHERE p.inventory_item_id = r.id
      AND p.is_active = true
      AND (
        p.pack_unit_id = r.secondary_unit_id
        OR lower(btrim(p.pack_unit_name)) IN (lower(btrim(r.sec_name)), lower(btrim(r.sec_sym)))
        OR lower(btrim(p.pack_unit_name)) LIKE lower(btrim(r.sec_name)) || ' (%'
        OR lower(btrim(p.pack_unit_name)) LIKE lower(btrim(r.sec_sym)) || ' (%'
        OR (COALESCE(r.conversion_factor, 0) > 0 AND abs(p.pack_size_in_base_units - r.conversion_factor) <= 0.0001)
      )
    ORDER BY (p.pack_unit_id = r.secondary_unit_id) DESC, p.is_default DESC, p.created_at ASC
    LIMIT 1;

    -- Guard 3: Unconfigured legacy default (factor = 1 on container unit over mass/volume base unit)
    v_is_unconfigured_pack := (
      COALESCE(r.conversion_factor, 0) = 1
      AND lower(btrim(r.sec_sym)) IN ('btl', 'pkt', 'box', 'jar', 'tin', 'bag', 'carton', 'can', 'cyl')
      AND lower(btrim(r.base_sym)) IN ('g', 'gm', 'mg', 'kg', 'ml', 'l', 'ltr')
    );

    IF v_matching_pack_id IS NOT NULL THEN
      IF r.default_purchase_unit_key = 'secondary' THEN
        v_new_default_key := 'pkg:' || v_matching_pack_id::text;
      END IF;
    ELSIF v_is_standard THEN
      IF r.default_purchase_unit_key = 'secondary' THEN
        IF r.sec_sym ~ '^[A-Za-z0-9_]+$' THEN
          v_new_default_key := 'unit:' || r.sec_sym;
        ELSE
          v_new_default_key := NULL;
        END IF;
      END IF;
    ELSIF v_is_unconfigured_pack OR COALESCE(r.conversion_factor, 0) <= 0 THEN
      IF r.default_purchase_unit_key = 'secondary' THEN
        v_new_default_key := NULL;
      END IF;
    ELSE
      -- Genuine unmigrated legacy pack unit -> create ONE clean item_packaging_units row
      INSERT INTO public.item_packaging_units (
        inventory_item_id,
        brand_name,
        pack_unit_id,
        pack_unit_name,
        pack_size_in_base_units,
        is_default,
        is_active
      ) VALUES (
        r.id,
        COALESCE(NULLIF(btrim(r.brand_name), ''), 'Generic'),
        r.secondary_unit_id,
        r.sec_name,
        r.conversion_factor,
        (r.default_purchase_unit_key = 'secondary'),
        true
      )
      RETURNING id INTO v_new_pack_id;

      IF r.default_purchase_unit_key = 'secondary' THEN
        v_new_default_key := 'pkg:' || v_new_pack_id::text;
      END IF;
    END IF;

    UPDATE public.inventory_items
    SET
      default_purchase_unit_key = v_new_default_key,
      secondary_unit_id = NULL,
      conversion_factor = 1,
      updated_at = now()
    WHERE id = r.id;
  END LOOP;
END $$;

-- ============================================================================
-- 2.1 Step 6: Update public.get_month_end_summary(p_month) for all 12 MIS buckets
-- Zero double-counting; defensive normalization of legacy labels; keeps Coffee & Tea in Grocery
-- ============================================================================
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

  -- Every single purchase rupee appears in EXACTLY ONE term below:
  v_variable_costs :=
    coalesce(v_calc_food_cost, v_food_purchases)               -- Dairy + Mandi + Grocery
    + coalesce(v_calc_beverages_cost, v_beverages_purchases)   -- Beverages (incl. Mineral Water)
    + coalesce(v_calc_ice_cream_cost, v_ice_cream_purchases)   -- Ice Cream
    + coalesce(v_packaging_purchases, 0)                       -- Packaging & Disposables
    + coalesce(v_fuel_purchases, 0)                            -- Fuel (LPG + Coal + HSD + Petrol bills)
    + coalesce(v_lpg_extra_cost, 0) + coalesce(v_diesel_cost, 0) -- Extra utility tables (non-purchase_lines)
    + coalesce(v_housekeeping_purchases, 0)                    -- Housekeeping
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
        'net_expense', CASE WHEN v_hk_opening IS NOT NULL AND v_hk_closing IS NOT NULL
                            THEN round(v_hk_opening + v_housekeeping_purchases - v_hk_closing, 2) ELSE null END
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

-- ============================================================================
-- 2.2 Strictly Admin-Only Locked SECURITY DEFINER RPCs
-- ============================================================================

-- RPC 1: Read-only active balances for Admin on /inventory/count
CREATE OR REPLACE FUNCTION public.fn_admin_get_count_active_balances(p_count_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  h public.inventory_counts%rowtype;
  v_result jsonb := '{}'::jsonb;
BEGIN
  SELECT * INTO h
  FROM public.inventory_counts
  WHERE id = p_count_id
    AND closing_period IS NOT NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'count_missing';
  END IF;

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
      hf.has_history
    FROM item_movs im
    LEFT JOIN prior p ON p.item_id = im.item_id
    LEFT JOIN site_correction sc ON sc.item_id = im.item_id
    JOIN history_flags hf ON hf.item_id = im.item_id
  )
  SELECT COALESCE(jsonb_object_agg(
    item_id::text,
    jsonb_build_object(
      'opening', round(opening_qty, 3),
      'purchased', round(purchased_qty, 3),
      'expected', round(expected_qty, 3),
      'has_balance', (opening_qty > 0 OR purchased_qty > 0 OR expected_qty > 0),
      'has_history', has_history
    )
  ), '{}'::jsonb)
  INTO v_result
  FROM final_rows;

  RETURN jsonb_build_object('balances', v_result);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_admin_get_count_active_balances(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_admin_get_count_active_balances(uuid) TO service_role;

-- RPC 2: Safe inline item metadata editor inside /inventory/count
CREATE OR REPLACE FUNCTION public.fn_admin_update_item_inline_in_count(
  p_item_id uuid,
  p_count_id uuid,
  p_payload jsonb,
  p_actor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item public.inventory_items%rowtype;
  v_count public.inventory_counts%rowtype;
  v_name text;
  v_name_hi text;
  v_brand text;
  v_class text;
  v_category_id uuid;
  v_acct_class text;
  v_group_id uuid;
  v_new_group_name text;
  v_new_group_code text;
  v_new_unit_id uuid;
  v_existing_sibling record;
  v_history_count bigint := 0;
  v_deactivated_packs integer := 0;
  v_updated_scope jsonb := NULL;
  v_old_snapshot jsonb;
  v_new_snapshot jsonb;
  v_valid_classes constant text[] := ARRAY[
    'Dairy', 'Mandi', 'Grocery', 'Beverages', 'Ice Cream', 'Packaging & Disposables',
    'Fuel', 'Housekeeping', 'Decor & Events', 'Administrative', 'Camel', 'Others'
  ];
BEGIN
  IF p_item_id IS NULL THEN
    RAISE EXCEPTION 'ITEM_REQUIRED';
  END IF;

  SELECT * INTO v_item
  FROM public.inventory_items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ITEM_NOT_FOUND';
  END IF;

  IF p_count_id IS NOT NULL THEN
    SELECT * INTO v_count
    FROM public.inventory_counts
    WHERE id = p_count_id
      AND closing_period IS NOT NULL
    FOR UPDATE;
  END IF;

  v_old_snapshot := jsonb_build_object(
    'name', v_item.name,
    'name_hi', v_item.name_hi,
    'brand_name', v_item.brand_name,
    'inventory_class', v_item.inventory_class,
    'category_id', v_item.category_id,
    'accounting_classification', v_item.accounting_classification,
    'group_id', v_item.group_id,
    'unit_id', v_item.unit_id
  );

  v_name := COALESCE(NULLIF(btrim(p_payload->>'name'), ''), v_item.name);
  v_name_hi := CASE
    WHEN p_payload ? 'name_hi' THEN NULLIF(btrim(p_payload->>'name_hi'), '')
    ELSE v_item.name_hi
  END;
  v_brand := CASE
    WHEN p_payload ? 'brand_name' THEN COALESCE(NULLIF(btrim(p_payload->>'brand_name'), ''), 'Generic')
    ELSE v_item.brand_name
  END;
  v_class := CASE
    WHEN p_payload ? 'inventory_class' AND NULLIF(btrim(p_payload->>'inventory_class'), '') IS NOT NULL
      THEN btrim(p_payload->>'inventory_class')
    ELSE v_item.inventory_class
  END;
  IF v_class NOT IN ('Food Raw Material', 'Non-Food Consumable', 'Physical Asset', 'Uniform') THEN
    RAISE EXCEPTION 'INVALID_INVENTORY_CLASS';
  END IF;

  v_category_id := CASE
    WHEN p_payload ? 'category_id' THEN NULLIF(btrim(p_payload->>'category_id'), '')::uuid
    ELSE v_item.category_id
  END;
  v_acct_class := CASE
    WHEN p_payload ? 'accounting_classification' AND NULLIF(btrim(p_payload->>'accounting_classification'), '') IS NOT NULL
      THEN btrim(p_payload->>'accounting_classification')
    ELSE COALESCE(v_item.accounting_classification, 'Others')
  END;
  IF NOT (v_acct_class = ANY(v_valid_classes)) THEN
    RAISE EXCEPTION 'INVALID_CLASSIFICATION';
  END IF;

  v_new_unit_id := CASE
    WHEN p_payload ? 'unit_id' AND NULLIF(btrim(p_payload->>'unit_id'), '') IS NOT NULL
      THEN btrim(p_payload->>'unit_id')::uuid
    ELSE v_item.unit_id
  END;

  -- Handle optional new logical ingredient group creation
  v_new_group_name := NULLIF(btrim(COALESCE(p_payload->>'new_group_name', '')), '');
  IF v_new_group_name IS NOT NULL THEN
    SELECT id INTO v_group_id
    FROM public.logical_ingredient_groups
    WHERE lower(btrim(name)) = lower(v_new_group_name)
    LIMIT 1;

    IF v_group_id IS NULL THEN
      v_new_group_code := 'GRP-' || upper(regexp_replace(substr(v_new_group_name, 1, 6), '[^A-Za-z0-9]', '', 'g'))
        || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
      INSERT INTO public.logical_ingredient_groups (
        group_code,
        name,
        name_hi,
        category_id,
        inventory_class,
        base_unit_id,
        is_active
      ) VALUES (
        v_new_group_code,
        v_new_group_name,
        v_name_hi,
        v_category_id,
        v_class,
        v_new_unit_id,
        true
      )
      RETURNING id INTO v_group_id;
    END IF;
  ELSIF p_payload ? 'group_id' THEN
    v_group_id := NULLIF(btrim(p_payload->>'group_id'), '')::uuid;
  ELSE
    v_group_id := v_item.group_id;
  END IF;

  -- Active-sibling duplicate brand guard (exact same contract as fn_rebrand_inventory_item_inline)
  IF v_group_id IS NOT NULL AND lower(btrim(COALESCE(v_brand, ''))) NOT IN ('', 'generic') THEN
    SELECT id, item_code, brand_name
    INTO v_existing_sibling
    FROM public.inventory_items
    WHERE group_id = v_group_id
      AND id <> p_item_id
      AND is_active = true
      AND lower(btrim(COALESCE(brand_name, ''))) = lower(btrim(v_brand))
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'EXISTING_SIBLING_BRAND:%:%:%',
        v_existing_sibling.id,
        v_existing_sibling.item_code,
        v_existing_sibling.brand_name;
    END IF;
  END IF;

  -- Zero-Corruption Base-Unit Guard
  IF v_new_unit_id IS DISTINCT FROM v_item.unit_id THEN
    SELECT (
      (SELECT count(*) FROM public.purchase_lines pl WHERE pl.item_id = p_item_id)
      + (SELECT count(*) FROM public.stock_movements sm WHERE sm.item_id = p_item_id)
      + (
        SELECT count(*)
        FROM public.inventory_count_items ci
        JOIN public.inventory_counts c ON c.id = ci.count_id
        WHERE ci.item_id = p_item_id AND c.status = 'approved'
      )
    ) INTO v_history_count;

    IF v_history_count > 0 THEN
      RAISE EXCEPTION 'UNIT_LOCKED_HAS_HISTORY';
    END IF;

    IF p_count_id IS NOT NULL AND v_count.id IS NOT NULL AND v_count.status = 'draft' AND (v_count.closing_totals ? p_item_id::text) THEN
      RAISE EXCEPTION 'ITEM_COUNTED_CLEAR_FIRST';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.units WHERE id = v_new_unit_id) THEN
      RAISE EXCEPTION 'UNIT_NOT_FOUND';
    END IF;

    -- Deactivate active packaging units tied to the old base unit
    UPDATE public.item_packaging_units
    SET is_active = false, is_default = false, updated_at = now()
    WHERE inventory_item_id = p_item_id
      AND is_active = true;
    GET DIAGNOSTICS v_deactivated_packs = ROW_COUNT;

    -- Allow verified 0-history unit change past inventory_unit_change trigger (transaction-local)
    PERFORM set_config('yatra.rebase_item', p_item_id::text, true);

    UPDATE public.inventory_items
    SET
      name = v_name,
      name_hi = v_name_hi,
      brand_name = v_brand,
      inventory_class = v_class,
      category_id = v_category_id,
      accounting_classification = v_acct_class,
      group_id = v_group_id,
      unit_id = v_new_unit_id,
      secondary_unit_id = NULL,
      conversion_factor = 1,
      default_purchase_unit_key = CASE
        WHEN default_purchase_unit_key LIKE 'pkg:%' OR default_purchase_unit_key = 'secondary' THEN NULL
        ELSE default_purchase_unit_key
      END,
      updated_at = now()
    WHERE id = p_item_id
    RETURNING * INTO v_item;

    PERFORM set_config('yatra.rebase_item', '', true);

    -- Update closing_scope on active draft count
    IF p_count_id IS NOT NULL AND v_count.id IS NOT NULL AND v_count.status = 'draft' AND (v_count.closing_scope ? p_item_id::text) THEN
      v_updated_scope := jsonb_set(v_count.closing_scope, array[p_item_id::text], to_jsonb(v_new_unit_id::text));
      UPDATE public.inventory_counts
      SET closing_scope = v_updated_scope, closing_saved_at = clock_timestamp()
      WHERE id = v_count.id;
    END IF;
  ELSE
    UPDATE public.inventory_items
    SET
      name = v_name,
      name_hi = v_name_hi,
      brand_name = v_brand,
      inventory_class = v_class,
      category_id = v_category_id,
      accounting_classification = v_acct_class,
      group_id = v_group_id,
      updated_at = now()
    WHERE id = p_item_id
    RETURNING * INTO v_item;

    IF p_count_id IS NOT NULL AND v_count.id IS NOT NULL THEN
      v_updated_scope := v_count.closing_scope;
    END IF;
  END IF;

  v_new_snapshot := jsonb_build_object(
    'name', v_item.name,
    'name_hi', v_item.name_hi,
    'brand_name', v_item.brand_name,
    'inventory_class', v_item.inventory_class,
    'category_id', v_item.category_id,
    'accounting_classification', v_item.accounting_classification,
    'group_id', v_item.group_id,
    'unit_id', v_item.unit_id,
    'deactivated_packaging_count', v_deactivated_packs
  );

  INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_values, new_values)
  VALUES (
    p_actor_id,
    'UPDATE',
    'inventory_items',
    p_item_id::text,
    v_old_snapshot,
    v_new_snapshot
  );

  RETURN jsonb_build_object(
    'item', to_jsonb(v_item),
    'updatedScope', v_updated_scope,
    'deactivatedPackagingCount', v_deactivated_packs
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_admin_update_item_inline_in_count(uuid, uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_admin_update_item_inline_in_count(uuid, uuid, jsonb, uuid) TO service_role;

-- RPC 3: Safe packaging unit CRUD inside /inventory/count
CREATE OR REPLACE FUNCTION public.fn_admin_manage_packaging_unit(
  p_action text,
  p_item_id uuid,
  p_packaging_id uuid,
  p_payload jsonb,
  p_actor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item public.inventory_items%rowtype;
  v_pack public.item_packaging_units%rowtype;
  v_name text;
  v_unit_id uuid;
  v_size numeric;
  v_brand text;
  v_is_default boolean;
  v_ref_count bigint := 0;
  v_child_count bigint := 0;
  v_mode text := 'updated';
  v_old_values jsonb := NULL;
  v_new_values jsonb := NULL;
BEGIN
  IF p_item_id IS NULL THEN
    RAISE EXCEPTION 'ITEM_REQUIRED';
  END IF;

  SELECT * INTO v_item
  FROM public.inventory_items
  WHERE id = p_item_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ITEM_NOT_FOUND';
  END IF;

  IF p_action = 'add' THEN
    v_name := NULLIF(btrim(COALESCE(p_payload->>'pack_unit_name', '')), '');
    v_size := NULLIF(btrim(COALESCE(p_payload->>'pack_size_in_base_units', '')), '')::numeric;
    v_unit_id := NULLIF(btrim(COALESCE(p_payload->>'pack_unit_id', '')), '')::uuid;
    v_brand := COALESCE(NULLIF(btrim(COALESCE(p_payload->>'brand_name', '')), ''), COALESCE(NULLIF(btrim(v_item.brand_name), ''), 'Generic'));
    v_is_default := COALESCE((p_payload->>'is_default')::boolean, false);

    IF v_name IS NULL THEN
      RAISE EXCEPTION 'PACK_NAME_REQUIRED';
    END IF;
    IF v_size IS NULL OR v_size <= 0 THEN
      RAISE EXCEPTION 'PACK_SIZE_INVALID';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.item_packaging_units
      WHERE inventory_item_id = p_item_id
        AND is_active = true
        AND lower(btrim(pack_unit_name)) = lower(v_name)
        AND abs(pack_size_in_base_units - v_size) <= 0.0001
    ) THEN
      RAISE EXCEPTION 'DUPLICATE_PACKAGING_UNIT';
    END IF;

    IF v_is_default THEN
      UPDATE public.item_packaging_units
      SET is_default = false, updated_at = now()
      WHERE inventory_item_id = p_item_id AND is_default = true;
    END IF;

    INSERT INTO public.item_packaging_units (
      inventory_item_id,
      brand_name,
      pack_unit_id,
      pack_unit_name,
      pack_size_in_base_units,
      is_default,
      is_active
    ) VALUES (
      p_item_id,
      v_brand,
      v_unit_id,
      v_name,
      v_size,
      v_is_default,
      true
    )
    RETURNING * INTO v_pack;

    IF v_is_default THEN
      UPDATE public.inventory_items
      SET default_purchase_unit_key = 'pkg:' || v_pack.id::text, updated_at = now()
      WHERE id = p_item_id;
    END IF;

    v_mode := 'added';
    v_new_values := to_jsonb(v_pack);

    INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_values, new_values)
    VALUES (p_actor_id, 'CREATE', 'item_packaging_units', v_pack.id::text, NULL, v_new_values);

  ELSIF p_action = 'update' THEN
    IF p_packaging_id IS NULL THEN
      RAISE EXCEPTION 'PACKAGING_ID_REQUIRED';
    END IF;

    SELECT * INTO v_pack
    FROM public.item_packaging_units
    WHERE id = p_packaging_id AND inventory_item_id = p_item_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PACKAGING_NOT_FOUND';
    END IF;

    v_old_values := to_jsonb(v_pack);
    v_name := COALESCE(NULLIF(btrim(COALESCE(p_payload->>'pack_unit_name', '')), ''), v_pack.pack_unit_name);
    v_size := CASE
      WHEN p_payload ? 'pack_size_in_base_units' AND NULLIF(btrim(p_payload->>'pack_size_in_base_units'), '') IS NOT NULL
        THEN btrim(p_payload->>'pack_size_in_base_units')::numeric
      ELSE v_pack.pack_size_in_base_units
    END;
    v_unit_id := CASE
      WHEN p_payload ? 'pack_unit_id' THEN NULLIF(btrim(COALESCE(p_payload->>'pack_unit_id', '')), '')::uuid
      ELSE v_pack.pack_unit_id
    END;
    v_brand := CASE
      WHEN p_payload ? 'brand_name' THEN COALESCE(NULLIF(btrim(COALESCE(p_payload->>'brand_name', '')), ''), 'Generic')
      ELSE v_pack.brand_name
    END;
    v_is_default := CASE
      WHEN p_payload ? 'is_default' THEN COALESCE((p_payload->>'is_default')::boolean, false)
      ELSE v_pack.is_default
    END;

    IF v_size <= 0 THEN
      RAISE EXCEPTION 'PACK_SIZE_INVALID';
    END IF;

    IF abs(v_size - v_pack.pack_size_in_base_units) > 0.0001 THEN
      SELECT count(*) INTO v_ref_count
      FROM public.purchase_lines
      WHERE packaging_unit_id = p_packaging_id;

      IF v_ref_count > 0 THEN
        RAISE EXCEPTION 'PACKAGING_IN_USE_CANNOT_RESIZE';
      END IF;
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.item_packaging_units
      WHERE inventory_item_id = p_item_id
        AND id <> p_packaging_id
        AND is_active = true
        AND lower(btrim(pack_unit_name)) = lower(v_name)
        AND abs(pack_size_in_base_units - v_size) <= 0.0001
    ) THEN
      RAISE EXCEPTION 'DUPLICATE_PACKAGING_UNIT';
    END IF;

    IF v_is_default THEN
      UPDATE public.item_packaging_units
      SET is_default = false, updated_at = now()
      WHERE inventory_item_id = p_item_id AND id <> p_packaging_id AND is_default = true;
    END IF;

    UPDATE public.item_packaging_units
    SET
      pack_unit_name = v_name,
      pack_unit_id = v_unit_id,
      pack_size_in_base_units = v_size,
      brand_name = v_brand,
      is_default = v_is_default,
      updated_at = now()
    WHERE id = p_packaging_id AND inventory_item_id = p_item_id
    RETURNING * INTO v_pack;

    IF v_is_default THEN
      UPDATE public.inventory_items
      SET default_purchase_unit_key = 'pkg:' || v_pack.id::text, updated_at = now()
      WHERE id = p_item_id;
    END IF;

    v_mode := 'updated';
    v_new_values := to_jsonb(v_pack);

    INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_values, new_values)
    VALUES (p_actor_id, 'UPDATE', 'item_packaging_units', p_packaging_id::text, v_old_values, v_new_values);

  ELSIF p_action = 'delete' THEN
    IF p_packaging_id IS NULL THEN
      RAISE EXCEPTION 'PACKAGING_ID_REQUIRED';
    END IF;

    SELECT * INTO v_pack
    FROM public.item_packaging_units
    WHERE id = p_packaging_id AND inventory_item_id = p_item_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PACKAGING_NOT_FOUND';
    END IF;

    v_old_values := to_jsonb(v_pack);

    SELECT count(*) INTO v_ref_count
    FROM public.purchase_lines
    WHERE packaging_unit_id = p_packaging_id;

    SELECT count(*) INTO v_child_count
    FROM public.item_packaging_units
    WHERE parent_packaging_unit_id = p_packaging_id;

    IF v_ref_count = 0 AND v_child_count = 0 THEN
      DELETE FROM public.item_packaging_units
      WHERE id = p_packaging_id AND inventory_item_id = p_item_id;
      v_mode := 'deleted';
    ELSE
      UPDATE public.item_packaging_units
      SET is_active = false, is_default = false, updated_at = now()
      WHERE id = p_packaging_id AND inventory_item_id = p_item_id;
      v_mode := 'deactivated';
    END IF;

    IF v_item.default_purchase_unit_key = 'pkg:' || p_packaging_id::text THEN
      UPDATE public.inventory_items
      SET default_purchase_unit_key = NULL, updated_at = now()
      WHERE id = p_item_id;
    END IF;

    INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_values, new_values)
    VALUES (
      p_actor_id,
      CASE WHEN v_mode = 'deleted' THEN 'DELETE' ELSE 'UPDATE' END,
      'item_packaging_units',
      p_packaging_id::text,
      v_old_values,
      jsonb_build_object('mode', v_mode, 'referenced_purchase_lines', v_ref_count, 'child_packs', v_child_count)
    );
  ELSE
    RAISE EXCEPTION 'INVALID_PACKAGING_ACTION';
  END IF;

  RETURN jsonb_build_object(
    'mode', v_mode,
    'packagingId', COALESCE(v_pack.id, p_packaging_id),
    'referencedPurchaseLines', v_ref_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_admin_manage_packaging_unit(text, uuid, uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_admin_manage_packaging_unit(text, uuid, uuid, jsonb, uuid) TO service_role;
