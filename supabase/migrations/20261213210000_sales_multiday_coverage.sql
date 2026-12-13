-- ============================================================================
-- Migration: 20261213210000_sales_multiday_coverage.sql
-- Description: Persist accurate covered_through_date per Multi-Day Audit Report
--              so quiet zero-row date ranges (checked & empty) are never reported
--              as missing gaps in the Catch-Up Strip.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.sales_multiday_coverage (
  report_type TEXT PRIMARY KEY CHECK (report_type IN (
    'COMPLIMENTARY_ORDERS',
    'DISCOUNTED_ORDERS',
    'DUE_PAYMENTS',
    'ORDER_PRINT_COUNTS',
    'ORDER_AUDIT_ITEMWISE'
  )),
  covered_through_date DATE NOT NULL,
  last_batch_id UUID REFERENCES public.sales_multiday_import_batches(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES auth.users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.sales_multiday_coverage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sales_multiday_coverage FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.sales_multiday_coverage TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_sales_multiday_coverage ON public.sales_multiday_coverage;
CREATE POLICY p_select_sales_multiday_coverage
  ON public.sales_multiday_coverage
  FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS p_all_sales_multiday_coverage ON public.sales_multiday_coverage;
CREATE POLICY p_all_sales_multiday_coverage
  ON public.sales_multiday_coverage
  FOR ALL TO authenticated
  USING (public.can_manage_sales_forecast())
  WITH CHECK (public.can_manage_sales_forecast());

-- Backfill initial covered_through_date from MAX(batch.date_to) & MAX(table.business_date)
WITH batch_max AS (
  SELECT report_type, MAX(date_to) AS max_dt
  FROM public.sales_multiday_import_batches
  GROUP BY report_type
),
row_max AS (
  SELECT 'COMPLIMENTARY_ORDERS'::text AS report_type, MAX(business_date) AS max_dt FROM public.sales_complimentary_orders
  UNION ALL
  SELECT 'DISCOUNTED_ORDERS'::text, MAX(business_date) FROM public.sales_discounted_orders
  UNION ALL
  SELECT 'DUE_PAYMENTS'::text, MAX(business_date) FROM public.sales_due_payments
  UNION ALL
  SELECT 'ORDER_PRINT_COUNTS'::text, MAX(business_date) FROM public.sales_order_print_counts
  UNION ALL
  SELECT 'ORDER_AUDIT_ITEMWISE'::text, MAX(business_date) FROM public.sales_order_item_audits
),
combined AS (
  SELECT
    r.report_type,
    NULLIF(
      GREATEST(
        COALESCE(b.max_dt, DATE '1900-01-01'),
        COALESCE(r.max_dt, DATE '1900-01-01')
      ),
      DATE '1900-01-01'
    ) AS covered_through_date
  FROM row_max r
  LEFT JOIN batch_max b ON b.report_type = r.report_type
)
INSERT INTO public.sales_multiday_coverage (report_type, covered_through_date)
SELECT report_type, covered_through_date
FROM combined
WHERE covered_through_date IS NOT NULL
ON CONFLICT (report_type) DO UPDATE SET
  covered_through_date = GREATEST(public.sales_multiday_coverage.covered_through_date, EXCLUDED.covered_through_date),
  updated_at = now();
