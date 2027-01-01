-- Stage 1 (Phases A + B): Supabase Storage Optimization & Bug-Fix Pass
-- Strictly idempotent, pg-safeupdate-compliant, zero historical business data loss.
--
-- Scope:
-- 1. Trim public.marketing_orders_import payload stored in public.marketing_requests
--    (both future RPC calls and historical rows where payload ? 'orders'),
--    preserving idempotency replay via compact deterministic summary and preserving result verbatim.
-- 2. Drop 5 proven exact/prefix-redundant indexes + 4 proven low-scan low-selectivity
--    sales_order_items indexes (retain idx_sales_order_items_invoice and idx_sales_order_items_payment).
-- 3. Swap vehicle_counter_events_taxi_visit_id_key to a partial unique index
--    (WHERE taxi_visit_id IS NOT NULL): CREATE INDEX FIRST, THEN DROP CONSTRAINT.
-- 4. Surgically delete strictly the 4 exact 2099-* E2E test rows in
--    public.sales_forecast_snapshots with a strict 4 / 0 / 1..3 count guard.

-- 1A. Replace public.marketing_orders_import to store compact payload summary
CREATE OR REPLACE FUNCTION public.marketing_orders_import(p_request uuid, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  actor uuid := auth.uid();
  req marketing_requests;
  batch sales_import_batches;
  rev bigint;
  result jsonb;
  v_payload_summary jsonb;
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

  v_payload_summary := jsonb_build_object(
    'action', p_data->>'action',
    'business_date', p_data->>'business_date',
    'batch_id', p_data->>'batch_id',
    'file_name', p_data->>'file_name',
    'checksum', p_data->>'checksum',
    'expected_revision', p_data->'expected_revision',
    'overwrite', coalesce((p_data->>'overwrite')::boolean, false),
    'record_count', CASE
      WHEN jsonb_typeof(p_data->'orders') = 'array' THEN jsonb_array_length(p_data->'orders')
      ELSE coalesce((p_data->>'record_count')::int, 0)
    END
  );

  SELECT * INTO req FROM marketing_requests WHERE actor_id = actor AND request_id = p_request;
  IF FOUND THEN
    IF req.action <> 'orders_import' OR req.payload <> v_payload_summary THEN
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

  INSERT INTO marketing_requests VALUES(actor, p_request, 'orders_import', v_payload_summary, result, now());
  RETURN result;
END;
$function$;

REVOKE ALL ON FUNCTION public.marketing_orders_import(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.marketing_orders_import(uuid, jsonb) TO authenticated, service_role;

-- 1B. Trim historical orders_import payloads in marketing_requests (preserving result verbatim)
UPDATE public.marketing_requests
SET payload = jsonb_build_object(
  'action', payload->>'action',
  'business_date', payload->>'business_date',
  'batch_id', payload->>'batch_id',
  'file_name', payload->>'file_name',
  'checksum', payload->>'checksum',
  'expected_revision', payload->'expected_revision',
  'overwrite', coalesce((payload->>'overwrite')::boolean, false),
  'record_count', CASE
    WHEN jsonb_typeof(payload->'orders') = 'array' THEN jsonb_array_length(payload->'orders')
    ELSE coalesce((payload->>'record_count')::int, 0)
  END
)
WHERE action = 'orders_import'
  AND payload ? 'orders';

-- 2A. Drop 5 proven exact/prefix-redundant indexes
DROP INDEX IF EXISTS public.purchase_lines_item_invoice_idx;
DROP INDEX IF EXISTS public.idx_sales_kot_items_date_kot;
DROP INDEX IF EXISTS public.idx_sales_orders_date;
DROP INDEX IF EXISTS public.idx_paytm_settlement_txn_id;
DROP INDEX IF EXISTS public.idx_attendance_petpooja_emp_id;

-- 2B. Drop 4 proven low-scan, low-selectivity sales_order_items indexes
DROP INDEX IF EXISTS public.idx_sales_order_items_captain;
DROP INDEX IF EXISTS public.idx_sales_order_items_category;
DROP INDEX IF EXISTS public.idx_sales_order_items_order_type;
DROP INDEX IF EXISTS public.idx_sales_order_items_parent_cat;

-- 3. Swap vehicle_counter_events_taxi_visit_id_key to partial unique index
--    CREATE FIRST, THEN DROP CONSTRAINT so uniqueness is never unguarded.
CREATE UNIQUE INDEX IF NOT EXISTS uq_vehicle_counter_events_taxi_visit_id_not_null
  ON public.vehicle_counter_events (taxi_visit_id)
  WHERE taxi_visit_id IS NOT NULL;

ALTER TABLE public.vehicle_counter_events
  DROP CONSTRAINT IF EXISTS vehicle_counter_events_taxi_visit_id_key;

-- 4. Surgically remove strictly the 4 exact 2099-* E2E test rows in sales_forecast_snapshots
DO $$
DECLARE
  v_found integer;
  v_deleted integer;
  v_ids uuid[] := ARRAY[
    'd0d133e2-1a2a-4ae6-bddb-2fd8dbe758a5'::uuid,
    '93193932-0430-4155-88bc-5e009795b07e'::uuid,
    '997acf4f-508e-43ee-ab2b-7decfadca7e6'::uuid,
    'a1de19a0-f09f-4045-a158-0bbb79c3bccf'::uuid
  ];
BEGIN
  SELECT count(*)::int INTO v_found
  FROM public.sales_forecast_snapshots
  WHERE id = ANY(v_ids);

  IF v_found = 4 THEN
    DELETE FROM public.sales_forecast_snapshots
    WHERE id = ANY(v_ids);
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    IF v_deleted <> 4 THEN
      RAISE EXCEPTION 'Expected to delete 4 sales_forecast_snapshots test rows, deleted %', v_deleted;
    END IF;
  ELSIF v_found = 0 THEN
    -- Already cleaned up (idempotent re-run)
    NULL;
  ELSE
    RAISE EXCEPTION 'Unexpected count of target sales_forecast_snapshots test rows: found % (expected 4 or 0)', v_found;
  END IF;
END;
$$;
