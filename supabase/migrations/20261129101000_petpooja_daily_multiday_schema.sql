-- ============================================================================
-- Migration: 20261129101000_petpooja_daily_multiday_schema.sql
-- Description: R2/R3 Petpooja Daily & Multi-Day Schema, RPC & RLS
--   1. Extend sales_orders (tip_amount, cancel_reason, sub_order_type)
--   2. Update public.marketing_orders_import(uuid, jsonb)
--   3. Alter sales_import_batches_report_type_check to include 'KOT_ITEMWISE'
--   4. Create public.sales_kot_items (Guardrail 3 line_index + minimal indexes)
--   5. Create public.sales_multiday_import_batches + 5 multi-day tables
--   6. Enable RLS, revoke anon/public, and attach authenticated/manager policies
-- ============================================================================

-- 1. Extend public.sales_orders
ALTER TABLE public.sales_orders
  ADD COLUMN IF NOT EXISTS tip_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cancel_reason TEXT,
  ADD COLUMN IF NOT EXISTS sub_order_type TEXT;

-- 2. Update public.marketing_orders_import(uuid, jsonb) preserving all locks,
--    idempotency, revisions, reconciliation, and audit logging while adding the 3 new columns.
CREATE OR REPLACE FUNCTION public.marketing_orders_import(p_request uuid, p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  actor uuid := auth.uid();
  req marketing_requests;
  batch sales_import_batches;
  rev bigint;
  result jsonb;
  day date := (p_data->>'business_date')::date;
  row_data jsonb;
  sale sales_orders;
  seen text[] := ARRAY[]::text[];
  previous_setting text := coalesce(current_setting('yatra.atomic_orders', true), '');
BEGIN
  PERFORM marketing_assert('finance.sales');
  PERFORM marketing_lock();
  IF p_request IS NULL OR day IS NULL OR p_data->>'action' NOT IN ('REPLACE', 'DELETE') THEN
    RAISE EXCEPTION 'INVALID_REQUEST';
  END IF;

  SELECT * INTO req FROM marketing_requests WHERE actor_id = actor AND request_id = p_request;
  IF FOUND THEN
    IF req.action <> 'orders_import' OR req.payload <> p_data THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE = '23505';
    END IF;
    RETURN req.result;
  END IF;

  SELECT * INTO batch FROM sales_import_batches WHERE business_date = day AND report_type = 'ORDERS_MASTER' FOR UPDATE;
  SELECT coalesce(max(revision), 0) INTO rev FROM sales_import_revisions WHERE business_date = day;

  IF p_data->>'action' = 'REPLACE' AND batch.id IS NOT NULL AND NOT coalesce((p_data->>'overwrite')::boolean, false) THEN
    RETURN jsonb_build_object('isDuplicate', true, 'code', 'IMPORT_EXISTS', 'existingBatch', to_jsonb(batch), 'expectedRevision', rev);
  END IF;
  IF coalesce((p_data->>'expected_revision')::bigint, -1) <> rev THEN
    RETURN jsonb_build_object('isDuplicate', batch.id IS NOT NULL, 'code', 'REVISION_CONFLICT', 'existingBatch', to_jsonb(batch), 'expectedRevision', rev);
  END IF;

  PERFORM set_config('yatra.atomic_orders', 'on', true);

  IF p_data->>'action' = 'DELETE' THEN
    IF batch.id IS NULL OR batch.id::text IS DISTINCT FROM p_data->>'batch_id' THEN
      RAISE EXCEPTION 'BATCH_NOT_FOUND';
    END IF;
    DELETE FROM sales_import_batches WHERE id = batch.id;
  ELSE
    IF jsonb_typeof(p_data->'orders') <> 'array' OR jsonb_array_length(p_data->'orders') = 0 THEN
      RAISE EXCEPTION 'EMPTY_ORDERS_REPORT';
    END IF;
    IF batch.id IS NULL THEN
      INSERT INTO sales_import_batches(
        report_type, business_date, file_name, file_checksum, record_count,
        total_net_sales, total_gross_sales, raw_metadata, imported_by, revision
      )
      VALUES(
        'ORDERS_MASTER', day, p_data->>'file_name', p_data->>'checksum',
        jsonb_array_length(p_data->'orders'), 0, 0, coalesce(p_data->'metadata', '{}'), actor, rev + 1
      )
      RETURNING * INTO batch;
    END IF;

    FOR row_data IN SELECT value FROM jsonb_array_elements(p_data->'orders') LOOP
      sale := jsonb_populate_record(NULL::sales_orders, row_data);
      IF sale.business_date IS DISTINCT FROM day
        OR sale.order_timestamp IS NULL
        OR nullif(trim(sale.invoice_no), '') IS NULL
        OR sale.status IS NULL
        OR sale.net_sales IS NULL
        OR sale.covers_pax IS NULL
        OR sale.covers_pax < 0 THEN
        RAISE EXCEPTION 'INVALID_ORDER';
      END IF;
      IF sale.invoice_no = ANY(seen) THEN
        RAISE EXCEPTION 'DUPLICATE_INVOICE';
      END IF;
      seen := array_append(seen, sale.invoice_no);

      INSERT INTO sales_orders(
        batch_id, business_date, invoice_no, order_timestamp, hour_of_day,
        biller, kot_numbers, payment_type, order_type, status, area,
        captain_name, customer_name, customer_phone, covers_pax,
        gross_amount, discount_amount, net_sales, tax_amount,
        round_off, waived_off, grand_total,
        tip_amount, cancel_reason, sub_order_type
      )
      VALUES(
        batch.id, day, sale.invoice_no, sale.order_timestamp, sale.hour_of_day,
        sale.biller, sale.kot_numbers, sale.payment_type, sale.order_type, sale.status, sale.area,
        sale.captain_name, sale.customer_name, sale.customer_phone, sale.covers_pax,
        sale.gross_amount, sale.discount_amount, sale.net_sales, sale.tax_amount,
        sale.round_off, sale.waived_off, sale.grand_total,
        coalesce(sale.tip_amount, 0), sale.cancel_reason, sale.sub_order_type
      )
      ON CONFLICT (business_date, invoice_no) DO UPDATE SET
        batch_id = excluded.batch_id,
        order_timestamp = excluded.order_timestamp,
        hour_of_day = excluded.hour_of_day,
        biller = excluded.biller,
        kot_numbers = excluded.kot_numbers,
        payment_type = excluded.payment_type,
        order_type = excluded.order_type,
        status = excluded.status,
        area = excluded.area,
        captain_name = excluded.captain_name,
        customer_name = excluded.customer_name,
        customer_phone = excluded.customer_phone,
        covers_pax = excluded.covers_pax,
        gross_amount = excluded.gross_amount,
        discount_amount = excluded.discount_amount,
        net_sales = excluded.net_sales,
        tax_amount = excluded.tax_amount,
        round_off = excluded.round_off,
        waived_off = excluded.waived_off,
        grand_total = excluded.grand_total,
        tip_amount = excluded.tip_amount,
        cancel_reason = excluded.cancel_reason,
        sub_order_type = excluded.sub_order_type;
    END LOOP;

    DELETE FROM sales_orders WHERE business_date = day AND NOT (invoice_no = ANY(seen));

    UPDATE sales_import_batches SET
      file_name = p_data->>'file_name',
      file_checksum = p_data->>'checksum',
      record_count = cardinality(seen),
      total_net_sales = (SELECT sum(net_sales) FROM sales_orders WHERE batch_id = batch.id),
      total_gross_sales = (SELECT sum(grand_total) FROM sales_orders WHERE batch_id = batch.id),
      raw_metadata = coalesce(p_data->'metadata', '{}'),
      imported_by = actor,
      revision = rev + 1
    WHERE id = batch.id
    RETURNING * INTO batch;
  END IF;

  INSERT INTO sales_import_revisions(business_date, revision, batch_id, checksum, action, actor_id)
  VALUES(day, rev + 1, batch.id, p_data->>'checksum', p_data->>'action', actor);

  PERFORM set_config('yatra.atomic_orders', previous_setting, true);
  PERFORM marketing_reconcile('ORDERS_' || (p_data->>'action'), ARRAY[day]);

  result := marketing_money_json(jsonb_build_object(
    'success', true,
    'batch', to_jsonb(batch),
    'reportType', 'ORDERS_MASTER',
    'businessDate', day,
    'recordCount', CASE WHEN p_data->>'action' = 'DELETE' THEN 0 ELSE cardinality(seen) END,
    'revision', rev + 1
  ));

  INSERT INTO audit_logs(user_id, action, entity_type, entity_id, old_values, new_values)
  VALUES(actor, 'ORDERS_' || (p_data->>'action'), 'sales_import_batches', batch.id::text, NULL, result);

  INSERT INTO marketing_requests VALUES(actor, p_request, 'orders_import', p_data, result, now());
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.marketing_orders_import(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.marketing_orders_import(uuid, jsonb) TO authenticated, service_role;

-- 3. Allow 'KOT_ITEMWISE' in sales_import_batches.report_type
ALTER TABLE public.sales_import_batches
  DROP CONSTRAINT IF EXISTS sales_import_batches_report_type_check;

ALTER TABLE public.sales_import_batches
  ADD CONSTRAINT sales_import_batches_report_type_check
  CHECK (report_type IN (
    'HOURLY_ITEM_SALES',
    'ORDERS_MASTER',
    'EXECUTIVE_SUMMARY',
    'MENU_MASTER',
    'ITEM_ORDER_DETAILS',
    'KOT_ITEMWISE'
  ));

-- 4. Daily #5: public.sales_kot_items (NO raw_metadata JSONB; Guardrail 3 line_index)
CREATE TABLE IF NOT EXISTS public.sales_kot_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES public.sales_import_batches(id) ON DELETE CASCADE,
  business_date DATE NOT NULL,
  kot_id TEXT NOT NULL,
  order_type TEXT,
  table_no TEXT,
  server_name TEXT,
  item_name TEXT NOT NULL,
  qty NUMERIC(10,2) NOT NULL DEFAULT 1,
  price NUMERIC(10,2) NOT NULL DEFAULT 0,
  item_status TEXT NOT NULL CHECK (item_status IN ('Success', 'Cancelled')),
  punch_time TIMESTAMPTZ NOT NULL,
  prepared_time TIMESTAMPTZ,
  prep_time_mins NUMERIC(8,2),
  line_index INTEGER NOT NULL DEFAULT 0,
  sales_order_id UUID NULL REFERENCES public.sales_orders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_sales_kot_items_natural UNIQUE (business_date, kot_id, item_name, punch_time, item_status, line_index)
);

CREATE INDEX IF NOT EXISTS idx_sales_kot_items_date_kot
  ON public.sales_kot_items (business_date, kot_id);

CREATE INDEX IF NOT EXISTS idx_sales_kot_items_cancelled_date
  ON public.sales_kot_items (business_date)
  WHERE item_status = 'Cancelled';

-- 5. Multi-Day Batch Log & 5 Multi-Day Tables (NO raw_metadata JSONB; nullable sales_order_id)
CREATE TABLE IF NOT EXISTS public.sales_multiday_import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_type TEXT NOT NULL CHECK (report_type IN (
    'COMPLIMENTARY_ORDERS',
    'DISCOUNTED_ORDERS',
    'DUE_PAYMENTS',
    'ORDER_PRINT_COUNTS',
    'ORDER_AUDIT_ITEMWISE'
  )),
  date_from DATE NOT NULL,
  date_to DATE NOT NULL,
  file_name TEXT NOT NULL,
  file_checksum TEXT NOT NULL,
  total_rows_parsed INTEGER NOT NULL DEFAULT 0,
  new_rows_count INTEGER NOT NULL DEFAULT 0,
  updated_rows_count INTEGER NOT NULL DEFAULT 0,
  unchanged_rows_count INTEGER NOT NULL DEFAULT 0,
  imported_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sales_multiday_batches_type_created
  ON public.sales_multiday_import_batches (report_type, created_at DESC);

CREATE TABLE IF NOT EXISTS public.sales_complimentary_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID REFERENCES public.sales_multiday_import_batches(id) ON DELETE SET NULL,
  business_date DATE NOT NULL,
  order_no TEXT NOT NULL,
  created_date DATE NOT NULL,
  customer_name TEXT,
  customer_phone TEXT,
  reason TEXT,
  gstin TEXT,
  order_type TEXT,
  taxable_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  container_charge NUMERIC(10,2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  round_off NUMERIC(10,2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  remark TEXT,
  sales_order_id UUID NULL REFERENCES public.sales_orders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_sales_complimentary_orders_date_order UNIQUE (business_date, order_no)
);

CREATE INDEX IF NOT EXISTS idx_sales_comp_orders_sale_id
  ON public.sales_complimentary_orders (sales_order_id)
  WHERE sales_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.sales_discounted_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID REFERENCES public.sales_multiday_import_batches(id) ON DELETE SET NULL,
  business_date DATE NOT NULL,
  order_no TEXT NOT NULL,
  created_date DATE NOT NULL,
  order_type TEXT,
  biller_name TEXT,
  customer_name TEXT,
  customer_phone TEXT,
  coupon TEXT,
  discount_name TEXT,
  reason TEXT,
  my_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  round_off NUMERIC(10,2) NOT NULL DEFAULT 0,
  grand_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  sales_order_id UUID NULL REFERENCES public.sales_orders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_sales_discounted_orders_date_order UNIQUE (business_date, order_no)
);

CREATE INDEX IF NOT EXISTS idx_sales_disc_orders_sale_id
  ON public.sales_discounted_orders (sales_order_id)
  WHERE sales_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.sales_due_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID REFERENCES public.sales_multiday_import_batches(id) ON DELETE SET NULL,
  business_date DATE NOT NULL,
  invoice_no TEXT NOT NULL,
  order_timestamp TIMESTAMPTZ NOT NULL,
  customer_name TEXT,
  customer_phone TEXT,
  settled_by TEXT,
  total_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  received_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  remaining_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  sales_order_id UUID NULL REFERENCES public.sales_orders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_sales_due_payments_date_inv UNIQUE (business_date, invoice_no)
);

CREATE INDEX IF NOT EXISTS idx_sales_due_payments_unpaid
  ON public.sales_due_payments (business_date)
  WHERE remaining_amount > 0;

CREATE INDEX IF NOT EXISTS idx_sales_due_payments_sale_id
  ON public.sales_due_payments (sales_order_id)
  WHERE sales_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.sales_order_print_counts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID REFERENCES public.sales_multiday_import_batches(id) ON DELETE SET NULL,
  business_date DATE NOT NULL,
  invoice_no TEXT NOT NULL,
  order_timestamp TIMESTAMPTZ NOT NULL,
  print_count INTEGER NOT NULL DEFAULT 0,
  print_timings TEXT[] NOT NULL DEFAULT '{}',
  has_timing_burst BOOLEAN NOT NULL DEFAULT false,
  sales_order_id UUID NULL REFERENCES public.sales_orders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_sales_order_print_counts_date_inv UNIQUE (business_date, invoice_no)
);

CREATE INDEX IF NOT EXISTS idx_sales_print_counts_sale_id
  ON public.sales_order_print_counts (sales_order_id)
  WHERE sales_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.sales_order_item_audits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID REFERENCES public.sales_multiday_import_batches(id) ON DELETE SET NULL,
  business_date DATE NOT NULL,
  invoice_no TEXT NOT NULL,
  created_at_pos TIMESTAMPTZ NOT NULL,
  order_type TEXT,
  payment_type TEXT,
  customer_name TEXT,
  customer_phone TEXT,
  order_status TEXT,
  item_name TEXT NOT NULL,
  item_modified_at TIMESTAMPTZ NOT NULL,
  by_user TEXT,
  old_value TEXT NOT NULL DEFAULT '',
  new_value TEXT NOT NULL DEFAULT '',
  item_status TEXT NOT NULL,
  when_modified TEXT NOT NULL,
  reason TEXT,
  delay_after_print_mins NUMERIC(10,2),
  sales_order_id UUID NULL REFERENCES public.sales_orders(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_sales_order_item_audits_natural UNIQUE (
    business_date, invoice_no, item_name, item_modified_at, item_status, old_value, new_value
  )
);

CREATE INDEX IF NOT EXISTS idx_sales_item_audits_date_when
  ON public.sales_order_item_audits (business_date, when_modified);

CREATE INDEX IF NOT EXISTS idx_sales_item_audits_sale_id
  ON public.sales_order_item_audits (sales_order_id)
  WHERE sales_order_id IS NOT NULL;

-- 6. RLS Policies & Grants (consistent with sales_bill_classifications / sales_forecast_*)
DO $$
DECLARE
  t TEXT;
  tbls TEXT[] := ARRAY[
    'sales_kot_items',
    'sales_multiday_import_batches',
    'sales_complimentary_orders',
    'sales_discounted_orders',
    'sales_due_payments',
    'sales_order_print_counts',
    'sales_order_item_audits'
  ];
BEGIN
  FOREACH t IN ARRAY tbls LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, public;', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated, service_role;', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', 'p_select_' || t, t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (true);', 'p_select_' || t, t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', 'p_all_' || t, t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (public.can_manage_sales_forecast()) WITH CHECK (public.can_manage_sales_forecast());',
      'p_all_' || t, t
    );
  END LOOP;
END $$;
