-- Stage 2 (Phase C): Convert public.sales_hourly_items physical table to a lossless SQL VIEW
-- derived directly from public.sales_order_items (WHERE status = 'Success').
--
-- Safety & Invariants:
-- 1. Idempotent: category backfill + DROP TABLE run strictly when relkind = 'r'.
-- 2. Preserves all 170+ previously reclassified non-Uncategorized categories by aligning
--    public.sales_order_items BEFORE dropping the physical table (only filling rows where
--    sales_order_items is Uncategorized/blank/General and sales_hourly_items has a real category).
--    Intentional authoritative mismatches (e.g. Extra Bati: pos_menu_items = Rajasthani /
--    Rajasthani Specialities, matching sales_order_items) are NOT overwritten.
-- 3. Fixes 2026-09-17 total_sales bug (was 0.00 in physical table; view computes true 69,254.32).
-- 4. All 3 views created WITH (security_invoker = true) and explicit SELECT grants to
--    authenticated and service_role only (revoked from PUBLIC and anon).
-- 5. Both RPCs (fn_import_item_order_details_atomic, fn_merge_pos_menu_items_atomic) updated
--    so ZERO writes target public.sales_hourly_items.
-- 6. pg-safeupdate-compliant: explicit WHERE clause on every UPDATE and DELETE.

DO $$
DECLARE
  v_is_table boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'sales_hourly_items'
      AND c.relkind = 'r'
  ) INTO v_is_table;

  IF v_is_table THEN
    -- Preserve historical non-Uncategorized reclassifications into authoritative sales_order_items
    -- strictly where sales_order_items is Uncategorized / blank / General.
    UPDATE public.sales_order_items oi
    SET parent_category = h.parent_category,
        category = h.category
    FROM (
      SELECT DISTINCT ON (business_date, lower(btrim(item_name)))
        business_date,
        lower(btrim(item_name)) AS norm_name,
        parent_category,
        category
      FROM public.sales_hourly_items
      WHERE NULLIF(btrim(parent_category), '') IS NOT NULL
        AND parent_category <> 'Uncategorized'
        AND NULLIF(btrim(category), '') IS NOT NULL
        AND category NOT IN ('Uncategorized', 'General')
      ORDER BY business_date, lower(btrim(item_name)), created_at DESC NULLS LAST
    ) h
    WHERE oi.business_date = h.business_date
      AND lower(btrim(oi.item_name)) = h.norm_name
      AND oi.status = 'Success'
      AND (
        oi.parent_category IS NULL
        OR btrim(oi.parent_category) = ''
        OR oi.parent_category = 'Uncategorized'
        OR oi.category IS NULL
        OR btrim(oi.category) = ''
        OR oi.category IN ('Uncategorized', 'General')
      );

    -- Drop dependent views first, then drop the redundant physical table.
    DROP VIEW IF EXISTS public.daily_sales_reconciliation;
    DROP VIEW IF EXISTS public.distinct_sales_items;
    DROP TABLE public.sales_hourly_items;
  END IF;
END;
$$;

-- Recreate sales_hourly_items as a lossless security_invoker VIEW
CREATE OR REPLACE VIEW public.sales_hourly_items
WITH (security_invoker = true) AS
SELECT
  (
    substr(md5(oi.business_date::text || '|' || oi.hour_of_day::text || '|' || oi.item_name), 1, 8) || '-' ||
    substr(md5(oi.business_date::text || '|' || oi.hour_of_day::text || '|' || oi.item_name), 9, 4) || '-' ||
    substr(md5(oi.business_date::text || '|' || oi.hour_of_day::text || '|' || oi.item_name), 13, 4) || '-' ||
    substr(md5(oi.business_date::text || '|' || oi.hour_of_day::text || '|' || oi.item_name), 17, 4) || '-' ||
    substr(md5(oi.business_date::text || '|' || oi.hour_of_day::text || '|' || oi.item_name), 21, 12)
  )::uuid AS id,
  max(oi.batch_id::text)::uuid AS batch_id,
  oi.business_date,
  oi.hour_of_day,
  to_char(make_time(GREATEST(0, LEAST(23, COALESCE(oi.hour_of_day, 0))), 0, 0), 'HH12:00 AM') AS hour_label,
  oi.item_name,
  COALESCE(NULLIF(btrim(max(oi.parent_category)), ''), 'Uncategorized') AS parent_category,
  COALESCE(NULLIF(btrim(max(oi.category)), ''), 'General') AS category,
  CASE
    WHEN sum(oi.quantity) > 0 THEN round(sum(oi.subtotal) / sum(oi.quantity), 2)
    ELSE round(COALESCE(max(oi.unit_price), 0), 2)
  END AS unit_price,
  sum(oi.quantity) AS quantity,
  round(sum(oi.subtotal), 2) AS net_amount,
  round(sum(oi.discount_amount), 2) AS discount_amount,
  round(sum(oi.tax_amount), 2) AS tax_amount,
  round(sum(oi.final_total), 2) AS total_sales,
  round(sum(oi.net_sales), 2) AS net_sales,
  min(oi.created_at) AS created_at
FROM public.sales_order_items oi
WHERE oi.status = 'Success'
GROUP BY oi.business_date, oi.hour_of_day, oi.item_name;

REVOKE ALL ON public.sales_hourly_items FROM PUBLIC, anon;
GRANT SELECT ON public.sales_hourly_items TO authenticated, service_role;

-- Recreate distinct_sales_items dependent view (security_invoker)
CREATE OR REPLACE VIEW public.distinct_sales_items
WITH (security_invoker = true) AS
SELECT
  btrim(item_name) AS item_name,
  max(unit_price) AS unit_price,
  sum(quantity) AS total_units_sold,
  sum(net_sales) AS total_net_sales
FROM public.sales_hourly_items
WHERE item_name IS NOT NULL AND btrim(item_name) <> ''::text
GROUP BY btrim(item_name);

REVOKE ALL ON public.distinct_sales_items FROM PUBLIC, anon;
GRANT SELECT ON public.distinct_sales_items TO authenticated, service_role;

-- Recreate daily_sales_reconciliation dependent view (security_invoker)
CREATE OR REPLACE VIEW public.daily_sales_reconciliation
WITH (security_invoker = true) AS
SELECT
  COALESCE(e.business_date, o.business_date, h.business_date) AS business_date,
  e.net_sales AS exec_net_sales,
  e.grand_total AS exec_grand_total,
  e.successful_bills_count AS exec_bills_count,
  o.orders_net_sales,
  o.orders_grand_total,
  o.orders_count,
  h.hourly_net_sales,
  h.hourly_items_sold,
  COALESCE(o.orders_net_sales, 0::numeric) - COALESCE(e.net_sales, 0::numeric) AS orders_exec_diff,
  COALESCE(h.hourly_net_sales, 0::numeric) - COALESCE(e.net_sales, 0::numeric) AS hourly_exec_diff,
  CASE
    WHEN e.net_sales IS NULL THEN 'Missing Executive Summary'::text
    WHEN o.orders_net_sales IS NULL AND h.hourly_net_sales IS NULL THEN 'Only Executive Summary Imported'::text
    WHEN abs(COALESCE(o.orders_net_sales, e.net_sales) - e.net_sales) < 1.0
     AND abs(COALESCE(h.hourly_net_sales, e.net_sales) - e.net_sales) < 1.0 THEN 'Reconciled'::text
    ELSE 'Difference Found'::text
  END AS reconciliation_status
FROM public.sales_executive_summaries e
FULL JOIN (
  SELECT
    sales_orders.business_date,
    sum(sales_orders.net_sales) AS orders_net_sales,
    sum(sales_orders.grand_total) AS orders_grand_total,
    count(*) AS orders_count
  FROM public.sales_orders
  WHERE sales_orders.status = 'Success'::text
  GROUP BY sales_orders.business_date
) o ON e.business_date = o.business_date
FULL JOIN (
  SELECT
    sales_hourly_items.business_date,
    sum(sales_hourly_items.net_sales) AS hourly_net_sales,
    sum(sales_hourly_items.quantity) AS hourly_items_sold
  FROM public.sales_hourly_items
  GROUP BY sales_hourly_items.business_date
) h ON COALESCE(e.business_date, o.business_date) = h.business_date;

REVOKE ALL ON public.daily_sales_reconciliation FROM PUBLIC, anon;
GRANT SELECT ON public.daily_sales_reconciliation TO authenticated, service_role;

-- Update fn_import_item_order_details_atomic: preserve signature for rolling-deploy safety,
-- but eliminate all DELETE/INSERT operations against sales_hourly_items (now a VIEW).
CREATE OR REPLACE FUNCTION public.fn_import_item_order_details_atomic(
  p_batch jsonb,
  p_items jsonb,
  p_hourly_items jsonb DEFAULT '[]'::jsonb,
  p_overwrite boolean DEFAULT false
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
    AND report_type = 'ITEM_ORDER_DETAILS'
  FOR UPDATE;

  IF v_existing_batch_id IS NOT NULL AND NOT COALESCE(p_overwrite, false) THEN
    RAISE EXCEPTION 'DUPLICATE_IMPORT';
  END IF;

  IF COALESCE(p_overwrite, false) THEN
    DELETE FROM public.sales_order_items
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

  RETURN jsonb_build_object(
    'success', true,
    'batch', to_jsonb(v_batch_row),
    'inserted_count', v_inserted_count,
    'hourly_inserted_count', 0
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_import_item_order_details_atomic(jsonb, jsonb, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_import_item_order_details_atomic(jsonb, jsonb, jsonb, boolean) TO authenticated, service_role;

-- Update fn_merge_pos_menu_items_atomic: reclassify authoritative sales_order_items
-- instead of the read-only sales_hourly_items VIEW.
CREATE OR REPLACE FUNCTION public.fn_merge_pos_menu_items_atomic(
  p_target_menu_item_id uuid,
  p_source_menu_item_ids uuid[],
  p_merged_by uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_source_id UUID;
  v_deduped_source_ids UUID[];
  v_target RECORD;
  v_source RECORD;
  v_existing_alias_target UUID;
  v_conflict_alias_target UUID;
  v_norm_source_alias TEXT;
  v_target_has_default_variant BOOLEAN;
  v_var RECORD;
  v_snapshot_json JSONB;
  v_merged_count INTEGER := 0;
BEGIN
  -- 1. Validate target menu item exists and is active
  SELECT * INTO v_target FROM public.pos_menu_items WHERE id = p_target_menu_item_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target menu item % not found', p_target_menu_item_id USING ERRCODE = 'P0002';
  END IF;
  IF NOT v_target.is_active THEN
    RAISE EXCEPTION 'Target menu item % is inactive', p_target_menu_item_id USING ERRCODE = '23514';
  END IF;

  -- 2. Deduplicate source menu item IDs and exclude target
  SELECT ARRAY_AGG(DISTINCT s_id)
  INTO v_deduped_source_ids
  FROM unnest(p_source_menu_item_ids) AS s_id
  WHERE s_id IS NOT NULL AND s_id <> p_target_menu_item_id;

  IF v_deduped_source_ids IS NULL OR array_length(v_deduped_source_ids, 1) = 0 THEN
    RETURN jsonb_build_object('success', true, 'target_menu_item_id', p_target_menu_item_id, 'merged_count', 0);
  END IF;

  FOREACH v_source_id IN ARRAY v_deduped_source_ids
  LOOP
    SELECT * INTO v_source FROM public.pos_menu_items WHERE id = v_source_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Source menu item % not found', v_source_id USING ERRCODE = 'P0002';
    END IF;

    -- Merge Idempotency & Conflict Check
    IF NOT v_source.is_active THEN
      IF EXISTS (
        SELECT 1 FROM public.yatra_menu_merge_logs
        WHERE source_menu_item_id = v_source_id AND target_menu_item_id = p_target_menu_item_id
      ) THEN
        CONTINUE;
      ELSE
        RAISE EXCEPTION 'Source menu item % is already inactive and was not merged into target % (HTTP 409 Conflict)',
          v_source_id, p_target_menu_item_id USING ERRCODE = '23505';
      END IF;
    END IF;

    -- Block merging structured COMBO/THALI compositions into incompatible INDIVIDUAL_DISH only when source actually owns compositions
    IF NOT v_source.needs_setup
       AND v_source.product_type IN ('COMBO', 'THALI')
       AND v_target.product_type = 'INDIVIDUAL_DISH'
       AND EXISTS (SELECT 1 FROM public.yatra_menu_item_compositions WHERE menu_item_id = v_source_id) THEN
      RAISE EXCEPTION 'Cannot merge structured % % into INDIVIDUAL_DISH %: active combo compositions exist',
        v_source.product_type, v_source.name, v_target.name USING ERRCODE = '23514';
    END IF;

    -- 3. Capture Pre-Merge Snapshot inside source_snapshot_json (including variants)
    SELECT jsonb_build_object(
      'menu_item', to_jsonb(v_source),
      'aliases', (SELECT COALESCE(jsonb_agg(to_jsonb(a)), '[]'::jsonb) FROM public.pos_menu_item_aliases a WHERE a.menu_item_id = v_source_id),
      'variants', (SELECT COALESCE(jsonb_agg(to_jsonb(v)), '[]'::jsonb) FROM public.yatra_menu_item_variants v WHERE v.menu_item_id = v_source_id),
      'external_mappings', (SELECT COALESCE(jsonb_agg(to_jsonb(e)), '[]'::jsonb) FROM public.pos_external_item_mappings e WHERE e.menu_item_id = v_source_id),
      'open_item_mappings', (SELECT COALESCE(jsonb_agg(to_jsonb(o)), '[]'::jsonb) FROM public.pos_open_item_mappings o WHERE o.target_menu_item_id = v_source_id),
      'compositions', (SELECT COALESCE(jsonb_agg(to_jsonb(c)), '[]'::jsonb) FROM public.yatra_menu_item_compositions c WHERE c.menu_item_id = v_source_id)
    ) INTO v_snapshot_json;

    -- 4. Handle pos_menu_item_aliases (exact alias check + cardinality-safe normalized check; no updated_at column)
    v_norm_source_alias := COALESCE(
      NULLIF(trim(v_source.normalized_name), ''),
      public.normalize_pos_menu_name(v_source.name)
    );

    SELECT menu_item_id INTO v_existing_alias_target
    FROM public.pos_menu_item_aliases
    WHERE alias = v_source.name
    LIMIT 1;

    IF v_existing_alias_target IS NULL THEN
      SELECT a.menu_item_id INTO v_conflict_alias_target
      FROM public.pos_menu_item_aliases a
      JOIN public.pos_menu_items pm ON pm.id = a.menu_item_id
      WHERE pm.is_active = true
        AND public.normalize_pos_menu_name(a.alias) = v_norm_source_alias
        AND a.menu_item_id NOT IN (v_source_id, p_target_menu_item_id)
      LIMIT 1;

      IF v_conflict_alias_target IS NOT NULL THEN
        RAISE EXCEPTION 'Alias % already points to active menu item % (HTTP 409 Conflict)',
          v_source.name, v_conflict_alias_target USING ERRCODE = '23505';
      END IF;

      INSERT INTO public.pos_menu_item_aliases (menu_item_id, alias, normalized_alias)
      VALUES (p_target_menu_item_id, v_source.name, v_norm_source_alias)
      ON CONFLICT (alias) DO NOTHING;
    ELSIF v_existing_alias_target = v_source_id THEN
      UPDATE public.pos_menu_item_aliases
      SET menu_item_id = p_target_menu_item_id,
          normalized_alias = v_norm_source_alias
      WHERE alias = v_source.name;
    ELSIF v_existing_alias_target <> p_target_menu_item_id THEN
      RAISE EXCEPTION 'Alias % already points to different menu item % (HTTP 409 Conflict)',
        v_source.name, v_existing_alias_target USING ERRCODE = '23505';
    END IF;

    -- Repoint all remaining aliases belonging to source (deduping exact target collision cleanly)
    UPDATE public.pos_menu_item_aliases
    SET menu_item_id = p_target_menu_item_id
    WHERE menu_item_id = v_source_id;

    -- 5. Handle pos_external_item_mappings
    DELETE FROM public.pos_external_item_mappings s
    WHERE s.menu_item_id = v_source_id
      AND EXISTS (
        SELECT 1 FROM public.pos_external_item_mappings t
        WHERE t.provider = s.provider AND t.outlet_id = s.outlet_id AND t.external_item_id = s.external_item_id
          AND t.menu_item_id = p_target_menu_item_id
      );

    UPDATE public.pos_external_item_mappings
    SET menu_item_id = p_target_menu_item_id, updated_at = now()
    WHERE menu_item_id = v_source_id;

    -- 6. Handle pos_open_item_mappings
    DELETE FROM public.pos_open_item_mappings s
    WHERE s.target_menu_item_id = v_source_id
      AND EXISTS (
        SELECT 1 FROM public.pos_open_item_mappings t
        WHERE t.provider = s.provider AND t.outlet_id = s.outlet_id AND t.normalized_description = s.normalized_description
          AND t.target_menu_item_id = p_target_menu_item_id
      );

    UPDATE public.pos_open_item_mappings
    SET target_menu_item_id = p_target_menu_item_id
    WHERE target_menu_item_id = v_source_id;

    -- 7. Repoint yatra_combos_thalis
    UPDATE public.yatra_combos_thalis
    SET menu_item_id = p_target_menu_item_id, updated_at = now()
    WHERE menu_item_id = v_source_id;

    -- 7b. Repoint yatra_menu_item_variants safely (respecting idx_yatra_menu_item_variants_default)
    SELECT EXISTS (
      SELECT 1 FROM public.yatra_menu_item_variants
      WHERE menu_item_id = p_target_menu_item_id
        AND is_default = true
        AND is_active = true
    ) INTO v_target_has_default_variant;

    FOR v_var IN
      SELECT id, variant_name, recipe_id, is_default, is_active
      FROM public.yatra_menu_item_variants
      WHERE menu_item_id = v_source_id
      ORDER BY is_default DESC, created_at ASC
    LOOP
      IF EXISTS (
        SELECT 1 FROM public.yatra_menu_item_variants tv
        WHERE tv.menu_item_id = p_target_menu_item_id
          AND tv.recipe_id = v_var.recipe_id
          AND public.normalize_pos_menu_name(tv.variant_name) = public.normalize_pos_menu_name(v_var.variant_name)
      ) THEN
        DELETE FROM public.yatra_menu_item_variants WHERE id = v_var.id;
      ELSE
        UPDATE public.yatra_menu_item_variants
        SET menu_item_id = p_target_menu_item_id,
            is_default = CASE
              WHEN v_var.is_default AND v_var.is_active AND NOT v_target_has_default_variant THEN true
              ELSE false
            END,
            updated_at = now()
        WHERE id = v_var.id;

        IF v_var.is_default AND v_var.is_active AND NOT v_target_has_default_variant THEN
          v_target_has_default_variant := true;
        END IF;
      END IF;
    END LOOP;

    -- 8. Repoint or validate yatra_menu_item_compositions
    IF EXISTS (SELECT 1 FROM public.yatra_menu_item_compositions WHERE menu_item_id = v_source_id) THEN
      IF NOT EXISTS (SELECT 1 FROM public.yatra_menu_item_compositions WHERE menu_item_id = p_target_menu_item_id) THEN
        UPDATE public.yatra_menu_item_compositions
        SET menu_item_id = p_target_menu_item_id, updated_at = now()
        WHERE menu_item_id = v_source_id;
      ELSE
        RAISE EXCEPTION 'Merge conflict on compositions: both source % and target % have active combo compositions',
          v_source_id, p_target_menu_item_id USING ERRCODE = '23505';
      END IF;
    END IF;

    -- 9. Mark source inactive & record merge log
    UPDATE public.pos_menu_items
    SET is_active = false,
        needs_setup = false,
        updated_at = now()
    WHERE id = v_source_id;

    -- Reclassify authoritative sales_order_items (sales_hourly_items is a derived VIEW)
    IF v_target.category IS NOT NULL OR v_target.parent_category IS NOT NULL THEN
      UPDATE public.sales_order_items
      SET parent_category = COALESCE(v_target.parent_category, parent_category),
          category = COALESCE(v_target.category, category)
      WHERE public.normalize_pos_menu_name(item_name) = public.normalize_pos_menu_name(v_source.name);
    END IF;

    INSERT INTO public.yatra_menu_merge_logs (target_menu_item_id, source_menu_item_id, merged_by, source_snapshot_json)
    VALUES (p_target_menu_item_id, v_source_id, p_merged_by, v_snapshot_json);

    v_merged_count := v_merged_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'target_menu_item_id', p_target_menu_item_id,
    'merged_count', v_merged_count
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_merge_pos_menu_items_atomic(uuid, uuid[], uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_merge_pos_menu_items_atomic(uuid, uuid[], uuid) TO service_role;
