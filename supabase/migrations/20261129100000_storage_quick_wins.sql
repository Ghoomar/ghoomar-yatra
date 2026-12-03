-- ============================================================================
-- Migration: 20261129100000_storage_quick_wins.sql
-- Description: Safe non-destructive storage quick wins:
--   - Drop 7 exact duplicate indexes, 4 safe prefix-duplicate indexes, 1 unused index
--   - Add 5 missing high-impact composite indexes
-- NOTE: Run `VACUUM (ANALYZE) public.sales_hourly_items;` OUTSIDE the transaction
--       block immediately after committing this migration.
-- ============================================================================

-- 1. Drop 7 exact duplicate non-unique indexes (authoritative PK/UNIQUE indexes exist)
DROP INDEX IF EXISTS public.idx_bill_class_order;
DROP INDEX IF EXISTS public.idx_pos_menu_items_name;
DROP INDEX IF EXISTS public.idx_forecast_snapshots_date;
DROP INDEX IF EXISTS public.idx_combos_thalis_menu_item;
DROP INDEX IF EXISTS public.idx_employees_petpooja_emp_id;
DROP INDEX IF EXISTS public.idx_gate_device_auth_device_id;
DROP INDEX IF EXISTS public.idx_inventory_locations_code;

-- 2. Drop 4 safe prefix-duplicate narrower indexes + 1 unused index
DROP INDEX IF EXISTS public.idx_item_loc_stock_item;
DROP INDEX IF EXISTS public.idx_salary_periods_employee;
DROP INDEX IF EXISTS public.idx_dept_inv_cat_dept;
DROP INDEX IF EXISTS public.idx_inv_aliases_item;
DROP INDEX IF EXISTS public.idx_sales_order_items_hour;

-- 3. Create 5 missing high-impact composite indexes
CREATE INDEX IF NOT EXISTS idx_sales_order_items_date_invoice
  ON public.sales_order_items (business_date, invoice_no);

CREATE INDEX IF NOT EXISTS idx_visitor_counter_events_business_date
  ON public.visitor_counter_events (business_date);

CREATE INDEX IF NOT EXISTS idx_sales_orders_date_timestamp_desc
  ON public.sales_orders (business_date, order_timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_attendance_petpooja_emp_date
  ON public.attendance (petpooja_emp_id, business_date);

CREATE INDEX IF NOT EXISTS idx_salary_payments_emp_date_created
  ON public.employee_salary_payments (employee_id, payment_date, created_at);
