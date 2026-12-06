-- Migration: 20261206181000_accounting_classification.sql
-- Adds authoritative persistent accounting_classification on inventory_items
-- and default_accounting_classification on inventory_categories, backfills all items,
-- and wires get_month_end_summary to read directly from this authoritative column.

ALTER TABLE public.inventory_categories
  ADD COLUMN IF NOT EXISTS default_accounting_classification TEXT;

ALTER TABLE public.inventory_categories
  DROP CONSTRAINT IF EXISTS inventory_categories_default_acct_class_check;

ALTER TABLE public.inventory_categories
  ADD CONSTRAINT inventory_categories_default_acct_class_check
  CHECK (
    default_accounting_classification IS NULL
    OR default_accounting_classification IN (
      'Dairy', 'Mandi', 'Grocery', 'Housekeeping', 'Mineral Water', 'Gas', 'Koyla', 'Other'
    )
  );

UPDATE public.inventory_categories
SET default_accounting_classification = CASE
  WHEN name IN ('Dairy Products', 'Butter & Butter Substitute') THEN 'Dairy'
  WHEN name IN ('Vegetables', 'Fruits') THEN 'Mandi'
  WHEN name IN (
    'Cleaning Materials', 'Cleaning Equipment', 'Hygiene', 'Air Freshener',
    'Disposable Serveware', 'Packaging', 'Tissue', 'Serveware', 'Kitchen Consumables'
  ) THEN 'Housekeeping'
  WHEN name = 'LPG' THEN 'Gas'
  WHEN inventory_class = 'Food Raw Material' THEN 'Grocery'
  ELSE 'Other'
END;

ALTER TABLE public.inventory_items
  ADD COLUMN IF NOT EXISTS accounting_classification TEXT;

ALTER TABLE public.inventory_items
  DROP CONSTRAINT IF EXISTS inventory_items_accounting_classification_check;

ALTER TABLE public.inventory_items
  ADD CONSTRAINT inventory_items_accounting_classification_check
  CHECK (
    accounting_classification IS NULL
    OR accounting_classification IN (
      'Dairy', 'Mandi', 'Grocery', 'Housekeeping', 'Mineral Water', 'Gas', 'Koyla', 'Other'
    )
  );

UPDATE public.inventory_items ii
SET accounting_classification = CASE
  WHEN ic.name IN ('Dairy Products', 'Butter & Butter Substitute') THEN 'Dairy'
  WHEN ic.name IN ('Vegetables', 'Fruits') THEN 'Mandi'
  WHEN ic.name IN (
    'Cleaning Materials', 'Cleaning Equipment', 'Hygiene', 'Air Freshener',
    'Disposable Serveware', 'Packaging', 'Tissue', 'Serveware', 'Kitchen Consumables'
  ) THEN 'Housekeeping'
  WHEN ic.name = 'LPG' OR lower(ii.name) LIKE '%lpg%' OR lower(ii.name) LIKE '%gas cylinder%' THEN 'Gas'
  WHEN lower(ii.name) LIKE '%coal%' OR lower(ii.name) LIKE '%koyla%' THEN 'Koyla'
  WHEN lower(ii.name) LIKE '%water bottle%' OR lower(ii.name) LIKE '%mineral water%' THEN 'Mineral Water'
  WHEN ic.inventory_class = 'Food Raw Material' THEN 'Grocery'
  ELSE COALESCE(ic.default_accounting_classification, 'Other')
END
FROM public.inventory_categories ic
WHERE ic.id = ii.category_id;

UPDATE public.inventory_items ii
SET accounting_classification = CASE
  WHEN lower(ii.name) LIKE '%lpg%' OR lower(ii.name) LIKE '%gas cylinder%' THEN 'Gas'
  WHEN lower(ii.name) LIKE '%coal%' OR lower(ii.name) LIKE '%koyla%' THEN 'Koyla'
  WHEN lower(ii.name) LIKE '%water bottle%' OR lower(ii.name) LIKE '%mineral water%' THEN 'Mineral Water'
  WHEN ii.inventory_class = 'Food Raw Material' THEN 'Grocery'
  ELSE 'Other'
END
WHERE ii.category_id IS NULL
  AND ii.accounting_classification IS NULL;

ALTER TABLE public.inventory_items
  ALTER COLUMN accounting_classification SET DEFAULT 'Other',
  ALTER COLUMN accounting_classification SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_inventory_items_accounting_classification
  ON public.inventory_items (accounting_classification);

-- Update get_month_end_summary to read directly from authoritative inventory_items.accounting_classification
CREATE OR REPLACE FUNCTION public.get_month_end_summary(p_month text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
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

  v_food_purchases numeric := 0;
  v_dairy_purchases numeric := 0;
  v_mandi_purchases numeric := 0;
  v_grocery_purchases numeric := 0;
  v_housekeeping_purchases numeric := 0;
  v_lpg_purchases numeric := 0;
  v_coal_purchases numeric := 0;
  v_water_purchases numeric := 0;
  v_other_purchases numeric := 0;

  v_food_opening numeric := null;
  v_food_closing numeric := null;
  v_hk_opening numeric := null;
  v_hk_closing numeric := null;

  v_calc_food_cost numeric := null;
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

  -- 3. Purchases Breakdown (driven directly by authoritative inventory_items.accounting_classification)
  SELECT coalesce(sum(net_amount), 0), coalesce(sum(conveyance_amount), 0)
  INTO v_total_purchases, v_conveyance_total
  FROM purchase_headers
  WHERE coalesce(purchase_date, business_date) BETWEEN v_start AND v_end
    AND coalesce(status, 'approved') NOT IN ('cancelled', 'draft');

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
      CASE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Other')
        WHEN 'Dairy' THEN 'dairy'
        WHEN 'Mandi' THEN 'mandi'
        WHEN 'Housekeeping' THEN 'housekeeping'
        WHEN 'Gas' THEN 'lpg'
        WHEN 'Koyla' THEN 'coal'
        WHEN 'Mineral Water' THEN 'mineral_water'
        WHEN 'Grocery' THEN 'grocery'
        ELSE 'other'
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
      'other' AS acct_group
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
    coalesce(sum(total) FILTER (WHERE acct_group = 'grocery'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'dairy'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'mandi'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'housekeeping'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'lpg'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'coal'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'mineral_water'), 0),
    coalesce(sum(total) FILTER (WHERE acct_group = 'other'), 0)
  INTO
    v_purchase_categories,
    v_grocery_purchases, v_dairy_purchases, v_mandi_purchases,
    v_housekeeping_purchases, v_lpg_purchases, v_coal_purchases,
    v_water_purchases, v_other_purchases
  FROM grp_agg;

  v_food_purchases := v_grocery_purchases + v_dairy_purchases + v_mandi_purchases;

  -- 4. Stock Valuation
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
      CASE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Other')
        WHEN 'Dairy' THEN 'dairy'
        WHEN 'Mandi' THEN 'mandi'
        WHEN 'Housekeeping' THEN 'housekeeping'
        WHEN 'Grocery' THEN 'grocery'
        ELSE 'other'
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
    VALUES ('grocery', 1), ('dairy', 2), ('mandi', 3), ('housekeeping', 4), ('other', 5)
  ),
  joined AS (
    SELECT
      b.bucket,
      b.ord,
      CASE WHEN v_has_opening THEN round(coalesce(o.open_val, 0), 2) ELSE null END AS opening_val,
      round(coalesce(p.pur_val, 0) + CASE WHEN b.bucket = 'other' THEN v_conveyance_total ELSE 0 END, 2) AS purchase_val,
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
    sum(opening_val) FILTER (WHERE bucket = 'housekeeping'),
    sum(closing_val) FILTER (WHERE bucket = 'housekeeping'),
    sum(actual_val) FILTER (WHERE bucket IN ('grocery', 'dairy', 'mandi'))
  INTO
    v_valuation_rows,
    v_opening_total, v_closing_total, v_actual_issues_total,
    v_food_opening, v_food_closing,
    v_hk_opening, v_hk_closing,
    v_actual_food_cost
  FROM joined;

  -- 5. Mineral Water Economics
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

  -- Electricity matched by usage period (billing_period_start / billing_period_end)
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

  -- 7. Derived P&L & Executive KPIs
  IF v_food_opening IS NOT NULL AND v_food_closing IS NOT NULL THEN
    v_calc_food_cost := round(v_food_opening + v_food_purchases - v_food_closing, 2);
  END IF;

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

  v_variable_costs := coalesce(v_calc_food_cost, v_food_purchases)
    + coalesce(v_lpg_purchases, 0) + coalesce(v_lpg_extra_cost, 0)
    + coalesce(v_coal_purchases, 0) + coalesce(v_diesel_cost, 0)
    + coalesce(v_water_purchases, 0)
    + coalesce(v_housekeeping_purchases, 0)
    + coalesce(v_taxi_comm, 0) + coalesce(v_lancho_comm, 0)
    + coalesce(v_other_purchases, 0);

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

  -- 8. Weekly -> Daily Breakdown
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
  daily_pur AS (
    SELECT coalesce(ph.purchase_date, ph.business_date) AS day,
      sum(pl.total_amount) FILTER (WHERE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Other') = 'Grocery') AS grocery,
      sum(pl.total_amount) FILTER (WHERE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Other') = 'Dairy') AS dairy,
      sum(pl.total_amount) FILTER (WHERE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Other') = 'Mandi') AS mandi,
      sum(pl.total_amount) FILTER (WHERE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Other') = 'Housekeeping') AS housekeeping,
      sum(pl.total_amount) FILTER (WHERE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Other') = 'Gas') AS lpg,
      sum(pl.total_amount) FILTER (WHERE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Other') = 'Koyla') AS coal,
      sum(pl.total_amount) FILTER (WHERE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Other') = 'Mineral Water') AS water,
      sum(pl.total_amount) FILTER (WHERE coalesce(ii.accounting_classification, ic.default_accounting_classification, 'Other') = 'Other') AS other_pur
    FROM purchase_lines pl
    JOIN purchase_headers ph ON ph.id = pl.purchase_id
    JOIN inventory_items ii ON ii.id = pl.item_id
    LEFT JOIN inventory_categories ic ON ic.id = ii.category_id
    WHERE coalesce(ph.purchase_date, ph.business_date) BETWEEN v_start AND v_end
      AND coalesce(ph.status, 'approved') NOT IN ('cancelled', 'draft')
    GROUP BY coalesce(ph.purchase_date, ph.business_date)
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
      round(coalesce(p.other_pur, 0), 2) AS other_pur,
      round(coalesce(p.housekeeping, 0), 2) AS housekeeping,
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
    'other_pur', round(sum_other, 2),
    'housekeeping', round(sum_hk, 2),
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
      sum(other_pur) AS sum_other,
      sum(housekeeping) AS sum_hk,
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
        'other_pur', other_pur,
        'housekeeping', housekeeping,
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
        'total_purchases', round(v_food_purchases, 2),
        'closing_stock', v_food_closing,
        'calculated', v_calc_food_cost,
        'actual_issues', v_actual_food_cost
      ),
      'fuel_utilities', jsonb_build_object(
        'lpg', round(v_lpg_purchases + coalesce(v_lpg_extra_cost, 0), 2),
        'coal', round(v_coal_purchases, 2),
        'diesel', v_diesel_cost,
        'electricity', v_electricity_cost,
        'mineral_water', round(v_water_purchases, 2),
        'total', round(v_lpg_purchases + coalesce(v_lpg_extra_cost, 0) + v_coal_purchases + coalesce(v_diesel_cost, 0) + coalesce(v_electricity_cost, 0) + v_water_purchases, 2)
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
        'other_purchases', round(v_other_purchases, 2),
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
$$;
