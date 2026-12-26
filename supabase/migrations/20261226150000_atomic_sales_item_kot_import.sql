-- Atomic single-transaction import RPCs for ITEM_ORDER_DETAILS and KOT_ITEMWISE
-- Guarantees zero partial-write / empty-day window when overwriting an existing business_date.
-- Strictly pg-safeupdate compliant (explicit WHERE clauses on every DELETE/UPDATE).
-- Preserves existing marketing_orders_import RPC for ORDERS_MASTER unchanged.

CREATE OR REPLACE FUNCTION public.fn_import_item_order_details_atomic(
  p_batch JSONB,
  p_items JSONB,
  p_hourly_items JSONB DEFAULT '[]'::JSONB,
  p_overwrite BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_business_date DATE;
  v_existing_batch_id UUID;
  v_batch_row public.sales_import_batches;
  v_inserted_count INTEGER := 0;
  v_hourly_count INTEGER := 0;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.is_admin()
     AND NOT public.has_permission('finance.sales') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  v_business_date := NULLIF(btrim(p_batch->>'business_date'), '')::DATE;
  IF v_business_date IS NULL THEN
    RAISE EXCEPTION 'INVALID_BUSINESS_DATE';
  END IF;

  SELECT id INTO v_existing_batch_id
  FROM public.sales_import_batches
  WHERE business_date = v_business_date
    AND report_type = 'ITEM_ORDER_DETAILS'
  FOR UPDATE;

  IF v_existing_batch_id IS NOT NULL AND NOT COALESCE(p_overwrite, false) THEN
    RAISE EXCEPTION 'DUPLICATE_IMPORT';
  END IF;

  IF COALESCE(p_overwrite, false) THEN
    DELETE FROM public.sales_order_items
    WHERE business_date = v_business_date;

    DELETE FROM public.sales_hourly_items
    WHERE business_date = v_business_date;

    IF v_existing_batch_id IS NOT NULL THEN
      DELETE FROM public.sales_import_batches
      WHERE id = v_existing_batch_id
        AND business_date = v_business_date
        AND report_type = 'ITEM_ORDER_DETAILS';
    END IF;
  END IF;

  INSERT INTO public.sales_import_batches (
    report_type,
    business_date,
    file_name,
    file_checksum,
    record_count,
    total_net_sales,
    total_gross_sales,
    raw_metadata,
    imported_by
  ) VALUES (
    'ITEM_ORDER_DETAILS',
    v_business_date,
    COALESCE(p_batch->>'file_name', 'unknown'),
    COALESCE(p_batch->>'file_checksum', ''),
    COALESCE((p_batch->>'record_count')::INTEGER, 0),
    COALESCE((p_batch->>'total_net_sales')::NUMERIC, 0),
    COALESCE((p_batch->>'total_gross_sales')::NUMERIC, 0),
    p_batch->'raw_metadata',
    COALESCE(NULLIF(p_batch->>'imported_by', '')::UUID, auth.uid())
  )
  RETURNING * INTO v_batch_row;

  IF jsonb_typeof(COALESCE(p_items, '[]'::JSONB)) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_ITEMS_PAYLOAD';
  END IF;

  WITH inserted AS (
    INSERT INTO public.sales_order_items (
      batch_id,
      business_date,
      order_timestamp,
      hour_of_day,
      invoice_no,
      payment_type,
      order_type,
      area,
      table_no,
      server_name,
      captain_name,
      covers,
      item_name,
      variation,
      parent_category,
      category,
      raw_group_name,
      raw_category,
      unit_price,
      quantity,
      subtotal,
      discount_amount,
      tax_amount,
      net_sales,
      final_total,
      status,
      customer_phone,
      customer_name
    )
    SELECT
      v_batch_row.id,
      v_business_date,
      NULLIF(elem->>'order_timestamp', '')::TIMESTAMPTZ,
      (elem->>'hour_of_day')::INTEGER,
      elem->>'invoice_no',
      elem->>'payment_type',
      elem->>'order_type',
      elem->>'area',
      elem->>'table_no',
      elem->>'server_name',
      elem->>'captain_name',
      COALESCE((elem->>'covers')::INTEGER, 1),
      elem->>'item_name',
      elem->>'variation',
      elem->>'parent_category',
      elem->>'category',
      elem->>'raw_group_name',
      elem->>'raw_category',
      COALESCE((elem->>'unit_price')::NUMERIC, 0),
      COALESCE((elem->>'quantity')::NUMERIC, 1),
      COALESCE((elem->>'subtotal')::NUMERIC, 0),
      COALESCE((elem->>'discount_amount')::NUMERIC, 0),
      COALESCE((elem->>'tax_amount')::NUMERIC, 0),
      COALESCE((elem->>'net_sales')::NUMERIC, 0),
      COALESCE((elem->>'final_total')::NUMERIC, 0),
      COALESCE(NULLIF(elem->>'status', ''), 'Success'),
      elem->>'customer_phone',
      elem->>'customer_name'
    FROM jsonb_array_elements(COALESCE(p_items, '[]'::JSONB)) AS elem
    RETURNING id
  )
  SELECT COUNT(*) INTO v_inserted_count FROM inserted;

  DELETE FROM public.sales_hourly_items
  WHERE business_date = v_business_date;

  IF jsonb_typeof(COALESCE(p_hourly_items, '[]'::JSONB)) = 'array'
     AND jsonb_array_length(COALESCE(p_hourly_items, '[]'::JSONB)) > 0 THEN
    WITH inserted_hourly AS (
      INSERT INTO public.sales_hourly_items (
        batch_id,
        business_date,
        hour_of_day,
        hour_label,
        item_name,
        parent_category,
        category,
        unit_price,
        quantity,
        net_amount,
        discount_amount,
        tax_amount,
        total_sales,
        net_sales
      )
      SELECT
        v_batch_row.id,
        v_business_date,
        (elem->>'hour_of_day')::INTEGER,
        elem->>'hour_label',
        elem->>'item_name',
        COALESCE(elem->>'parent_category', 'Uncategorized'),
        COALESCE(elem->>'category', 'General'),
        COALESCE((elem->>'unit_price')::NUMERIC, 0),
        COALESCE((elem->>'quantity')::NUMERIC, 0),
        COALESCE((elem->>'net_amount')::NUMERIC, 0),
        COALESCE((elem->>'discount_amount')::NUMERIC, 0),
        COALESCE((elem->>'tax_amount')::NUMERIC, 0),
        COALESCE((elem->>'total_sales')::NUMERIC, 0),
        COALESCE((elem->>'net_sales')::NUMERIC, 0)
      FROM jsonb_array_elements(COALESCE(p_hourly_items, '[]'::JSONB)) AS elem
      RETURNING id
    )
    SELECT COUNT(*) INTO v_hourly_count FROM inserted_hourly;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'batch', to_jsonb(v_batch_row),
    'inserted_count', v_inserted_count,
    'hourly_inserted_count', v_hourly_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_import_item_order_details_atomic(JSONB, JSONB, JSONB, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_import_item_order_details_atomic(JSONB, JSONB, JSONB, BOOLEAN) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_import_kot_itemwise_atomic(
  p_batch JSONB,
  p_items JSONB,
  p_overwrite BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_business_date DATE;
  v_existing_batch_id UUID;
  v_batch_row public.sales_import_batches;
  v_inserted_count INTEGER := 0;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.is_admin()
     AND NOT public.has_permission('finance.sales') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  v_business_date := NULLIF(btrim(p_batch->>'business_date'), '')::DATE;
  IF v_business_date IS NULL THEN
    RAISE EXCEPTION 'INVALID_BUSINESS_DATE';
  END IF;

  SELECT id INTO v_existing_batch_id
  FROM public.sales_import_batches
  WHERE business_date = v_business_date
    AND report_type = 'KOT_ITEMWISE'
  FOR UPDATE;

  IF v_existing_batch_id IS NOT NULL AND NOT COALESCE(p_overwrite, false) THEN
    RAISE EXCEPTION 'DUPLICATE_IMPORT';
  END IF;

  IF COALESCE(p_overwrite, false) THEN
    DELETE FROM public.sales_kot_items
    WHERE business_date = v_business_date;

    IF v_existing_batch_id IS NOT NULL THEN
      DELETE FROM public.sales_import_batches
      WHERE id = v_existing_batch_id
        AND business_date = v_business_date
        AND report_type = 'KOT_ITEMWISE';
    END IF;
  END IF;

  INSERT INTO public.sales_import_batches (
    report_type,
    business_date,
    file_name,
    file_checksum,
    record_count,
    total_net_sales,
    total_gross_sales,
    raw_metadata,
    imported_by
  ) VALUES (
    'KOT_ITEMWISE',
    v_business_date,
    COALESCE(p_batch->>'file_name', 'unknown'),
    COALESCE(p_batch->>'file_checksum', ''),
    COALESCE((p_batch->>'record_count')::INTEGER, 0),
    COALESCE((p_batch->>'total_net_sales')::NUMERIC, 0),
    COALESCE((p_batch->>'total_gross_sales')::NUMERIC, 0),
    p_batch->'raw_metadata',
    COALESCE(NULLIF(p_batch->>'imported_by', '')::UUID, auth.uid())
  )
  RETURNING * INTO v_batch_row;

  IF jsonb_typeof(COALESCE(p_items, '[]'::JSONB)) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_ITEMS_PAYLOAD';
  END IF;

  WITH inserted AS (
    INSERT INTO public.sales_kot_items (
      batch_id,
      business_date,
      kot_id,
      order_type,
      table_no,
      server_name,
      item_name,
      qty,
      price,
      item_status,
      punch_time,
      prepared_time,
      prep_time_mins,
      line_index,
      sales_order_id
    )
    SELECT
      v_batch_row.id,
      v_business_date,
      btrim(elem->>'kot_id'),
      NULLIF(elem->>'order_type', ''),
      NULLIF(elem->>'table_no', ''),
      NULLIF(elem->>'server_name', ''),
      elem->>'item_name',
      COALESCE((elem->>'qty')::NUMERIC, 1),
      COALESCE((elem->>'price')::NUMERIC, 0),
      CASE WHEN elem->>'item_status' = 'Cancelled' THEN 'Cancelled' ELSE 'Success' END,
      (elem->>'punch_time')::TIMESTAMPTZ,
      NULLIF(elem->>'prepared_time', '')::TIMESTAMPTZ,
      NULLIF(elem->>'prep_time_mins', '')::NUMERIC,
      COALESCE((elem->>'line_index')::INTEGER, 0),
      NULLIF(elem->>'sales_order_id', '')::UUID
    FROM jsonb_array_elements(COALESCE(p_items, '[]'::JSONB)) AS elem
    RETURNING id
  )
  SELECT COUNT(*) INTO v_inserted_count FROM inserted;

  RETURN jsonb_build_object(
    'success', true,
    'batch', to_jsonb(v_batch_row),
    'inserted_count', v_inserted_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_import_kot_itemwise_atomic(JSONB, JSONB, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_import_kot_itemwise_atomic(JSONB, JSONB, BOOLEAN) TO authenticated, service_role;
