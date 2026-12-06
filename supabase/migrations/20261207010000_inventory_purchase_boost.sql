-- Migration: 20261207010000_inventory_purchase_boost.sql
-- 1. Nested packaging support on item_packaging_units (parent_packaging_unit_id, units_per_parent) + auto-recompute trigger
-- 2. Purchase line sort_order column + backfill + edit_purchase_invoice RPC update
-- 3. Atomic historical packaging conversion recalculation RPC (recalculate_packaging_unit_history)
-- 4. Sync custom secondary_unit_id / custom_unit_conversions into item_packaging_units (incl. Green Chilli Sauce & White Pepper Powder)
-- 5. Direct November 2026 data fixes: DIS-002 & Maida (AAT-007)
-- 6. Live corrections: Button Mushroom (Golden Crown, Tin 650 g) & Kitchen King Masala — MDH (Box 100 g)

-- ============================================================
-- 1. Nested Packaging Support on item_packaging_units
-- ============================================================
ALTER TABLE public.item_packaging_units
  ADD COLUMN IF NOT EXISTS parent_packaging_unit_id UUID NULL REFERENCES public.item_packaging_units(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS units_per_parent NUMERIC NULL;

ALTER TABLE public.item_packaging_units
  DROP CONSTRAINT IF EXISTS chk_ipu_units_per_parent_pos;
ALTER TABLE public.item_packaging_units
  ADD CONSTRAINT chk_ipu_units_per_parent_pos CHECK (units_per_parent IS NULL OR units_per_parent > 0);

ALTER TABLE public.item_packaging_units
  DROP CONSTRAINT IF EXISTS chk_ipu_no_self_parent;
ALTER TABLE public.item_packaging_units
  ADD CONSTRAINT chk_ipu_no_self_parent CHECK (parent_packaging_unit_id IS DISTINCT FROM id);

CREATE INDEX IF NOT EXISTS idx_item_pkg_parent_id
  ON public.item_packaging_units (parent_packaging_unit_id)
  WHERE parent_packaging_unit_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.recompute_nested_packaging_units(p_item_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_depth integer := 0;
  v_updated integer := 1;
  v_cyclic boolean := false;
BEGIN
  IF p_item_id IS NULL THEN
    RETURN;
  END IF;

  -- Verify all parent links belong to the same item
  IF EXISTS (
    SELECT 1
    FROM public.item_packaging_units child
    JOIN public.item_packaging_units parent ON parent.id = child.parent_packaging_unit_id
    WHERE child.inventory_item_id = p_item_id
      AND parent.inventory_item_id IS DISTINCT FROM child.inventory_item_id
  ) THEN
    RAISE EXCEPTION 'Nested packaging parent must belong to the same inventory item';
  END IF;

  -- Cycle detection via recursive CTE
  WITH RECURSIVE walk AS (
    SELECT id, parent_packaging_unit_id, ARRAY[id] AS path, false AS is_cycle
    FROM public.item_packaging_units
    WHERE inventory_item_id = p_item_id AND parent_packaging_unit_id IS NOT NULL
    UNION ALL
    SELECT p.id, p.parent_packaging_unit_id, w.path || p.id, p.id = ANY(w.path)
    FROM walk w
    JOIN public.item_packaging_units p ON p.id = w.parent_packaging_unit_id
    WHERE NOT w.is_cycle AND array_length(w.path, 1) < 20
  )
  SELECT EXISTS (SELECT 1 FROM walk WHERE is_cycle) INTO v_cyclic;

  IF v_cyclic THEN
    RAISE EXCEPTION 'Cyclic nested packaging definition detected';
  END IF;

  PERFORM set_config('yatra.recomputing_pkg', '1', true);

  WHILE v_updated > 0 AND v_depth < 15 LOOP
    UPDATE public.item_packaging_units child
    SET pack_size_in_base_units = ROUND((child.units_per_parent * parent.pack_size_in_base_units)::numeric, 6),
        updated_at = now()
    FROM public.item_packaging_units parent
    WHERE child.inventory_item_id = p_item_id
      AND child.parent_packaging_unit_id = parent.id
      AND child.units_per_parent IS NOT NULL
      AND child.units_per_parent > 0
      AND child.pack_size_in_base_units IS DISTINCT FROM ROUND((child.units_per_parent * parent.pack_size_in_base_units)::numeric, 6);

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    v_depth := v_depth + 1;
  END LOOP;

  PERFORM set_config('yatra.recomputing_pkg', '0', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_recompute_nested_packaging_units()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_setting('yatra.recomputing_pkg', true) = '1' THEN
    RETURN NEW;
  END IF;
  PERFORM public.recompute_nested_packaging_units(NEW.inventory_item_id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ipu_recompute_nested ON public.item_packaging_units;
CREATE TRIGGER trg_ipu_recompute_nested
  AFTER INSERT OR UPDATE OF pack_size_in_base_units, parent_packaging_unit_id, units_per_parent
  ON public.item_packaging_units
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_recompute_nested_packaging_units();

-- ============================================================
-- 2. Purchase Line Exact Order (sort_order)
-- ============================================================
ALTER TABLE public.purchase_lines
  ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;

-- Preserve consistent existing display order (id ASC) for historical invoices
WITH ordered AS (
  SELECT id, (ROW_NUMBER() OVER (PARTITION BY purchase_id ORDER BY id ASC) - 1)::integer AS rn
  FROM public.purchase_lines
)
UPDATE public.purchase_lines pl
SET sort_order = o.rn
FROM ordered o
WHERE pl.id = o.id
  AND pl.sort_order IS DISTINCT FROM o.rn;

CREATE INDEX IF NOT EXISTS idx_purchase_lines_purchase_sort
  ON public.purchase_lines (purchase_id, sort_order, id);

CREATE OR REPLACE FUNCTION public.edit_purchase_invoice(
  p_purchase_id uuid,
  p_vendor_id uuid,
  p_purchase_date date,
  p_invoice_number text,
  p_notes text,
  p_lines jsonb,
  p_edited_by uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_header RECORD;
    v_old_line RECORD;
    v_elem JSONB;
    v_ord BIGINT;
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
    v_sort_order INTEGER;
    v_distinct_item_id UUID;
    r RECORD;
BEGIN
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

    IF p_lines IS NULL OR jsonb_typeof(p_lines) != 'array' OR jsonb_array_length(p_lines) = 0 THEN
        RAISE EXCEPTION 'Purchase invoice must have at least one line item';
    END IF;

    FOR v_elem IN SELECT * FROM jsonb_array_elements(p_lines)
    LOOP
        v_new_total := v_new_total + round((v_elem->>'total_amount')::numeric, 2);
    END LOOP;
    v_new_total := ROUND(v_new_total, 2);

    SELECT COALESCE(SUM(amount_allocated), 0) INTO v_allocated_amount
    FROM public.vendor_payment_allocations
    WHERE purchase_id = p_purchase_id;

    IF v_allocated_amount > 0 AND p_vendor_id IS DISTINCT FROM v_header.vendor_id THEN
        RAISE EXCEPTION 'Cannot change vendor on invoice %: Payments (₹%) have already been allocated against this bill',
            v_header.purchase_number, v_allocated_amount;
    END IF;

    IF v_new_total + v_header.conveyance_amount + coalesce(v_header.tax_amount,0) - coalesce(v_header.discount_amount,0) < v_allocated_amount THEN
        RAISE EXCEPTION 'Cannot update purchase invoice %: New total (₹%) cannot be less than already allocated payment (₹%)',
            v_header.purchase_number, v_new_total, v_allocated_amount;
    END IF;

    SELECT id INTO v_target_loc
    FROM public.inventory_locations
    WHERE code = 'STORE' OR name ILIKE '%central store%'
    LIMIT 1;

    SELECT name INTO v_vendor_name FROM public.vendors WHERE id = p_vendor_id;

    CREATE TEMP TABLE tmp_item_loc_delta (
        item_id UUID,
        location_id UUID,
        old_qty NUMERIC DEFAULT 0,
        new_qty NUMERIC DEFAULT 0
    ) ON COMMIT DROP;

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

    DELETE FROM public.stock_movements
    WHERE reference_id = p_purchase_id AND reference_type = 'purchase_header';

    DELETE FROM public.purchase_lines
    WHERE purchase_id = p_purchase_id;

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

    FOR v_elem, v_ord IN SELECT t.value, t.ordinality FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t(value, ordinality)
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
        v_sort_order := COALESCE(NULLIF(v_elem->>'sort_order', '')::integer, (v_ord - 1)::integer);

        SELECT group_id INTO v_group_id FROM public.inventory_items WHERE id = v_item_id;

        INSERT INTO public.purchase_lines (
            purchase_id, item_id, unit_id, quantity, rate, total_amount,
            packaging_unit_id, brand_name_snapshot, pack_unit_snapshot,
            pack_quantity, pack_rate, conversion_factor_snapshot, sort_order
        ) VALUES (
            p_purchase_id, v_item_id, (select unit_id from inventory_items where id=v_item_id), v_qty, v_rate, v_line_total,
            v_pkg_id, v_brand_snap, v_pack_unit_snap,
            v_pack_qty, v_pack_rate, v_conv_snap, v_sort_order
        );

        INSERT INTO public.stock_movements (
            business_date, item_id, group_id, movement_type, quantity, unit_cost, total_value,
            source_location_id, destination_location_id, purpose,
            reference_id, reference_type, notes, created_by
        ) VALUES (
            p_purchase_date, v_item_id, v_group_id, 'purchase', v_qty, v_rate, v_line_total,
            NULL, v_target_loc, 'Vendor Inward Receipt (Edited)',
            p_purchase_id, 'purchase_header', 'PO ' || v_header.purchase_number || ' - ' || COALESCE(v_vendor_name, 'Vendor'), p_edited_by
        );

        INSERT INTO public.vendor_items (vendor_id, inventory_item_id, last_purchase_rate, last_purchase_date, is_preferred)
        VALUES (p_vendor_id, v_item_id, v_rate, p_purchase_date, true)
        ON CONFLICT (vendor_id, inventory_item_id)
        DO UPDATE SET last_purchase_rate = v_rate, last_purchase_date = p_purchase_date;
    END LOOP;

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
$function$;

-- ============================================================
-- 3. Historical Packaging Unit Recalculation RPC
-- ============================================================
CREATE OR REPLACE FUNCTION public.recalculate_packaging_unit_history(
  p_packaging_unit_id uuid,
  p_actor_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_root public.item_packaging_units%rowtype;
  v_affected_ids uuid[];
  v_line record;
  v_new_qty numeric;
  v_new_rate numeric;
  v_delta numeric;
  v_loc_id uuid;
  v_store_loc uuid;
  v_curr_loc_qty numeric;
  v_updated_lines integer := 0;
BEGIN
  SELECT * INTO v_root
  FROM public.item_packaging_units
  WHERE id = p_packaging_unit_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Packaging unit % not found', p_packaging_unit_id;
  END IF;

  LOCK TABLE public.stock_movements, public.item_location_stocks IN SHARE ROW EXCLUSIVE MODE;
  PERFORM id FROM public.inventory_items WHERE id = v_root.inventory_item_id FOR UPDATE;

  SELECT id INTO v_store_loc
  FROM public.inventory_locations
  WHERE code = 'STORE' OR name ILIKE '%central store%'
  LIMIT 1;

  -- Gather root unit + all nested parent units referencing it
  WITH RECURSIVE tree AS (
    SELECT id, pack_unit_name, pack_size_in_base_units
    FROM public.item_packaging_units
    WHERE id = p_packaging_unit_id
    UNION ALL
    SELECT c.id, c.pack_unit_name, c.pack_size_in_base_units
    FROM public.item_packaging_units c
    JOIN tree t ON c.parent_packaging_unit_id = t.id
  )
  SELECT array_agg(id) INTO v_affected_ids FROM tree;

  FOR v_line IN
    SELECT pl.*, ipu.pack_unit_name AS curr_pack_name, ipu.pack_size_in_base_units AS curr_pack_size
    FROM public.purchase_lines pl
    JOIN public.purchase_headers ph ON ph.id = pl.purchase_id
    JOIN public.item_packaging_units ipu ON ipu.id = pl.packaging_unit_id
    WHERE pl.packaging_unit_id = ANY(v_affected_ids)
      AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
      AND pl.pack_quantity IS NOT NULL
      AND pl.pack_quantity > 0
  LOOP
    v_new_qty := ROUND((v_line.pack_quantity * v_line.curr_pack_size)::numeric, 3);
    IF v_new_qty <= 0 THEN
      RAISE EXCEPTION 'Recalculated quantity must be positive';
    END IF;
    v_new_rate := ROUND((v_line.total_amount / v_new_qty)::numeric, 6);
    v_delta := v_new_qty - v_line.quantity;

    UPDATE public.purchase_lines
    SET quantity = v_new_qty,
        rate = v_new_rate,
        pack_unit_snapshot = v_line.curr_pack_name,
        conversion_factor_snapshot = v_line.curr_pack_size
    WHERE id = v_line.id;

    UPDATE public.stock_movements
    SET quantity = v_new_qty,
        unit_cost = v_new_rate,
        total_value = v_line.total_amount
    WHERE reference_type = 'purchase_header'
      AND reference_id = v_line.purchase_id
      AND item_id = v_line.item_id
      AND movement_type = 'purchase'
      AND quantity = v_line.quantity
    RETURNING destination_location_id INTO v_loc_id;

    v_loc_id := COALESCE(v_loc_id, v_store_loc);

    IF v_loc_id IS NOT NULL AND v_delta <> 0 THEN
      SELECT COALESCE(quantity, 0) INTO v_curr_loc_qty
      FROM public.item_location_stocks
      WHERE item_id = v_line.item_id AND location_id = v_loc_id
      FOR UPDATE;

      IF FOUND THEN
        IF v_curr_loc_qty + v_delta < 0 THEN
          RAISE EXCEPTION 'Cannot recalculate historical purchases: insufficient location stock (% + % < 0)', v_curr_loc_qty, v_delta;
        END IF;
        UPDATE public.item_location_stocks
        SET quantity = quantity + v_delta,
            updated_at = now()
        WHERE item_id = v_line.item_id AND location_id = v_loc_id;
      ELSIF v_delta > 0 THEN
        INSERT INTO public.item_location_stocks (item_id, location_id, quantity, updated_at)
        VALUES (v_line.item_id, v_loc_id, v_delta, now());
      END IF;
    END IF;

    v_updated_lines := v_updated_lines + 1;
  END LOOP;

  PERFORM public.recalculate_item_wac(v_root.inventory_item_id);

  IF p_actor_id IS NOT NULL THEN
    INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, new_values)
    VALUES (
      p_actor_id,
      'UPDATE',
      'item_packaging_units_recalculate',
      p_packaging_unit_id::text,
      jsonb_build_object('item_id', v_root.inventory_item_id, 'updated_lines', v_updated_lines)
    );
  END IF;

  RETURN jsonb_build_object('success', true, 'updated_lines', v_updated_lines);
END;
$$;

REVOKE ALL ON FUNCTION public.recalculate_packaging_unit_history(uuid, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_packaging_unit_history(uuid, uuid) TO service_role;

-- ============================================================
-- 4. Unify custom secondary_unit_id into item_packaging_units
-- ============================================================
INSERT INTO public.item_packaging_units (
  inventory_item_id,
  brand_name,
  pack_unit_id,
  pack_unit_name,
  pack_size_in_base_units,
  is_default,
  is_active
)
SELECT
  ii.id,
  COALESCE(NULLIF(TRIM(ii.brand_name), ''), 'Generic'),
  ii.secondary_unit_id,
  CASE
    WHEN ii.conversion_factor >= 1000 AND LOWER(TRIM(bu.symbol)) = 'g'
      THEN INITCAP(su.name) || ' (' || trim_scale(ROUND((ii.conversion_factor / 1000.0)::numeric, 3))::text || ' kg)'
    WHEN ii.conversion_factor >= 1000 AND LOWER(TRIM(bu.symbol)) = 'ml'
      THEN INITCAP(su.name) || ' (' || trim_scale(ROUND((ii.conversion_factor / 1000.0)::numeric, 3))::text || ' L)'
    ELSE INITCAP(su.name) || ' (' || trim_scale(ROUND(ii.conversion_factor::numeric, 3))::text || ' ' || bu.symbol || ')'
  END,
  ii.conversion_factor,
  NOT EXISTS (
    SELECT 1 FROM public.item_packaging_units existing
    WHERE existing.inventory_item_id = ii.id AND existing.is_active = true AND existing.is_default = true
  ),
  true
FROM public.inventory_items ii
JOIN public.units bu ON bu.id = ii.unit_id
JOIN public.units su ON su.id = ii.secondary_unit_id
WHERE ii.secondary_unit_id IS NOT NULL
  AND ii.secondary_unit_id <> ii.unit_id
  AND ii.conversion_factor > 0
  -- Skip standard metric pairs (automatically resolved without a packaging row)
  AND NOT (
    (LOWER(TRIM(bu.symbol)) IN ('mg', 'g', 'gm', 'kg', 't', 'tonne') AND LOWER(TRIM(su.symbol)) IN ('mg', 'g', 'gm', 'kg', 't', 'tonne'))
    OR (LOWER(TRIM(bu.symbol)) IN ('ml', 'l', 'ltr') AND LOWER(TRIM(su.symbol)) IN ('ml', 'l', 'ltr'))
    OR (LOWER(TRIM(bu.symbol)) IN ('pcs', 'pc', 'dozen') AND LOWER(TRIM(su.symbol)) IN ('pcs', 'pc', 'dozen'))
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.item_packaging_units existing
    WHERE existing.inventory_item_id = ii.id
      AND existing.is_active = true
      AND (
        (existing.pack_unit_id = ii.secondary_unit_id AND ABS(existing.pack_size_in_base_units - ii.conversion_factor) <= 0.001)
        OR ABS(existing.pack_size_in_base_units - ii.conversion_factor) <= 0.001
      )
  );

-- ============================================================
-- 5. Direct November 2026 Corrections: DIS-002 & Maida (AAT-007)
-- ============================================================

-- 5a. DIS-002 (7" Disposable Plates Bamboo Fiber): Opening 2,000 pkt -> 40 pkt (2,000 pcs @ ₹2/pc = ₹4,000)
UPDATE public.stock_movements
SET quantity = 2000.000,
    unit_cost = 2.000000,
    total_value = 4000.00,
    notes = 'Verified physical count as of 31 Oct 2026: 40 pkt (2000 pcs)'
WHERE id = 'da04ab21-23a0-4463-adf2-fa134c3c0d62'
  AND item_id = 'c92b8e26-2b0d-409b-8ff5-663aaf0357eb';

UPDATE public.inventory_count_items
SET physical_quantity = 2000.000,
    variance_quantity = 2000.000,
    variance_value = 4000.00,
    reason = 'Physical closing stock as of 31 Oct 2026 (40 pkt / 2,000 pcs)'
WHERE id = 'c81da3e9-588c-4029-a1d4-f612d6ddc352'
  AND item_id = 'c92b8e26-2b0d-409b-8ff5-663aaf0357eb';

-- Update Nov 2026 closing snapshot for DIS-002 (opening 40 pkt, expected 80 pkt, physical 8 pkt, wac_cost 100)
UPDATE public.inventory_counts c
SET closing_snapshot = (
  SELECT jsonb_agg(
    CASE
      WHEN (elem->>'item_id')::uuid = 'c92b8e26-2b0d-409b-8ff5-663aaf0357eb'
      THEN jsonb_set(
        jsonb_set(
          jsonb_set(elem, '{opening}', '40'::jsonb),
          '{expected}', '80'::jsonb
        ),
        '{wac_cost}', '100'::jsonb
      )
      ELSE elem
    END
  )
  FROM jsonb_array_elements(c.closing_snapshot) elem
)
WHERE c.id = 'fa0a8b56-7073-43f1-849e-c69a33fdca0f';

UPDATE public.inventory_count_items
SET expected_quantity = 4000.000,
    physical_quantity = 400.000,
    variance_quantity = -3600.000,
    variance_value = -7200.00
WHERE id = '8b8f7e1e-4d2d-4698-a66f-8cb2baabc293'
  AND item_id = 'c92b8e26-2b0d-409b-8ff5-663aaf0357eb';

UPDATE public.stock_movements
SET quantity = -3600.000,
    unit_cost = 2.000000,
    total_value = 7200.00
WHERE id = 'b2323a72-c7f2-4e91-a63b-469c76dcc61e'
  AND item_id = 'c92b8e26-2b0d-409b-8ff5-663aaf0357eb';

SELECT public.recalculate_item_wac('c92b8e26-2b0d-409b-8ff5-663aaf0357eb');

-- 5b. Maida (AAT-007):
-- Ensure PO-6B47926BFB3D is 50 kg @ ₹34/kg (₹1,700)
UPDATE public.purchase_lines
SET quantity = 50000.000,
    rate = 0.034000,
    total_amount = 1700.00,
    pack_unit_snapshot = 'kg',
    pack_quantity = 50,
    pack_rate = 34,
    conversion_factor_snapshot = 1000
WHERE id = '13035a44-b8d4-4eea-a14b-23f425688980'
  AND item_id = '60de99a4-8c8b-4c5d-ad62-ed94c5eadf05';

UPDATE public.stock_movements
SET quantity = 50000.000,
    unit_cost = 0.034000,
    total_value = 1700.00
WHERE id = 'ab627f7d-9337-4800-961c-135df4e3f38f'
  AND item_id = '60de99a4-8c8b-4c5d-ad62-ed94c5eadf05';

-- Also correct PO-3ACA6B3FF947 (Dec 1) Maida 50 g @ ₹34/g -> 50 kg @ ₹34/kg (preserving ₹1,700 total)
UPDATE public.purchase_lines
SET quantity = 50000.000,
    rate = 0.034000,
    total_amount = 1700.00,
    pack_unit_snapshot = 'kg',
    pack_quantity = 50,
    pack_rate = 34,
    conversion_factor_snapshot = 1000
WHERE id = '4ae9d9f3-7200-4daf-8702-0fcf515a7bf0'
  AND item_id = '60de99a4-8c8b-4c5d-ad62-ed94c5eadf05';

UPDATE public.stock_movements
SET quantity = 50000.000,
    unit_cost = 0.034000,
    total_value = 1700.00
WHERE id = '1e0344c5-6998-41d0-8a7f-96712c43f310'
  AND item_id = '60de99a4-8c8b-4c5d-ad62-ed94c5eadf05';

-- Set Nov 1 opening stock (39 kg) valuation at ₹34/kg (₹0.034/g = ₹1,326)
UPDATE public.stock_movements
SET quantity = 39000.000,
    unit_cost = 0.034000,
    total_value = 1326.00
WHERE id = '014bda43-4978-43d5-aa4d-43bdd155ff3f'
  AND item_id = '60de99a4-8c8b-4c5d-ad62-ed94c5eadf05';

UPDATE public.inventory_count_items
SET physical_quantity = 39000.000,
    variance_quantity = 39000.000,
    variance_value = 1326.00
WHERE id = '395b9fd1-503d-4a81-a506-ae5d768be228'
  AND item_id = '60de99a4-8c8b-4c5d-ad62-ed94c5eadf05';

-- Update Nov 2026 closing snapshot, count item, and movement for Maida
-- Opening 39,000 g + Purchases 250,000 g = 289,000 g expected; Physical 25,000 g -> -264,000 g (-₹8,976)
UPDATE public.inventory_counts c
SET closing_snapshot = (
  SELECT jsonb_agg(
    CASE
      WHEN (elem->>'item_id')::uuid = '60de99a4-8c8b-4c5d-ad62-ed94c5eadf05'
      THEN jsonb_set(
        jsonb_set(
          jsonb_set(elem, '{opening}', '39000'::jsonb),
          '{expected}', '289000'::jsonb
        ),
        '{wac_cost}', '0.034'::jsonb
      )
      ELSE elem
    END
  )
  FROM jsonb_array_elements(c.closing_snapshot) elem
)
WHERE c.id = 'fa0a8b56-7073-43f1-849e-c69a33fdca0f';

UPDATE public.inventory_count_items
SET expected_quantity = 289000.000,
    physical_quantity = 25000.000,
    variance_quantity = -264000.000,
    variance_value = -8976.00
WHERE id = '6fda77d2-365f-4ac4-bc8d-fc8cce716c39'
  AND item_id = '60de99a4-8c8b-4c5d-ad62-ed94c5eadf05';

UPDATE public.stock_movements
SET quantity = -264000.000,
    unit_cost = 0.034000,
    total_value = 8976.00
WHERE id = '136a6d5a-4ed3-4470-b3bb-60ae8ad776bd'
  AND item_id = '60de99a4-8c8b-4c5d-ad62-ed94c5eadf05';

-- Reconcile STORE location balance (39,000 + 250,000 - 264,000 + 50,000 = 75,000 g = 75 kg) & WAC (₹0.034/g = ₹34/kg)
UPDATE public.item_location_stocks
SET quantity = 75000.000,
    updated_at = now()
WHERE item_id = '60de99a4-8c8b-4c5d-ad62-ed94c5eadf05'
  AND location_id = 'a89335e9-01b4-4edd-bee5-a894053d798d';

UPDATE public.vendor_items
SET last_purchase_rate = 0.034
WHERE inventory_item_id = '60de99a4-8c8b-4c5d-ad62-ed94c5eadf05';

SELECT public.recalculate_item_wac('60de99a4-8c8b-4c5d-ad62-ed94c5eadf05');

-- ============================================================
-- 6. Live Item, Packaging & Historical Corrections
-- ============================================================

-- 6a. Button Mushroom (ITM-TIN-127223-534): Brand Tin -> Golden Crown, Unit Tin (650 g), 4kg/10kg -> 4 Tin/10 Tin
UPDATE public.inventory_items
SET name = 'Button Mushroom — Golden Crown',
    brand_name = 'Golden Crown',
    updated_at = now()
WHERE id = '5a08bb46-3a7c-470a-aabc-d468b4b5a8d3';

DO $$
DECLARE
  v_tin_pkg_id uuid;
BEGIN
  SELECT id INTO v_tin_pkg_id
  FROM public.item_packaging_units
  WHERE inventory_item_id = '5a08bb46-3a7c-470a-aabc-d468b4b5a8d3'
    AND pack_unit_name = 'Tin (650 g)'
  LIMIT 1;

  IF v_tin_pkg_id IS NULL THEN
    INSERT INTO public.item_packaging_units (
      inventory_item_id, brand_name, pack_unit_name, pack_size_in_base_units, is_default, is_active
    ) VALUES (
      '5a08bb46-3a7c-470a-aabc-d468b4b5a8d3', 'Golden Crown', 'Tin (650 g)', 650, true, true
    )
    RETURNING id INTO v_tin_pkg_id;
  ELSE
    UPDATE public.item_packaging_units
    SET brand_name = 'Golden Crown',
        pack_size_in_base_units = 650,
        is_default = true,
        is_active = true,
        updated_at = now()
    WHERE id = v_tin_pkg_id;
  END IF;

  -- PO-6B47926BFB3D: 4 kg -> 4 Tin (2,600 g), ₹640 preserved
  UPDATE public.purchase_lines
  SET quantity = 2600.000,
      rate = ROUND(total_amount / 2600.0, 6),
      packaging_unit_id = v_tin_pkg_id,
      brand_name_snapshot = 'Golden Crown',
      pack_unit_snapshot = 'Tin (650 g)',
      pack_quantity = 4,
      pack_rate = ROUND(total_amount / 4.0, 4),
      conversion_factor_snapshot = 650
  WHERE id = '3eaa3e74-9cb7-4cc6-be30-f6a23c6a5444'
    AND item_id = '5a08bb46-3a7c-470a-aabc-d468b4b5a8d3';

  UPDATE public.stock_movements
  SET quantity = 2600.000,
      unit_cost = ROUND(640.0 / 2600.0, 6),
      total_value = 640.00
  WHERE id = '2b474f82-b6d0-4009-911b-3b11e3dc0bf9'
    AND item_id = '5a08bb46-3a7c-470a-aabc-d468b4b5a8d3';

  -- PO-44708A1CFD0F: 10 kg -> 10 Tin (6,500 g), ₹1,600 preserved
  UPDATE public.purchase_lines
  SET quantity = 6500.000,
      rate = ROUND(total_amount / 6500.0, 6),
      packaging_unit_id = v_tin_pkg_id,
      brand_name_snapshot = 'Golden Crown',
      pack_unit_snapshot = 'Tin (650 g)',
      pack_quantity = 10,
      pack_rate = ROUND(total_amount / 10.0, 4),
      conversion_factor_snapshot = 650
  WHERE id = '454bcb7e-e445-4299-a1bb-f5ca723900c6'
    AND item_id = '5a08bb46-3a7c-470a-aabc-d468b4b5a8d3';

  UPDATE public.stock_movements
  SET quantity = 6500.000,
      unit_cost = ROUND(1600.0 / 6500.0, 6),
      total_value = 1600.00
  WHERE id = '2b19bc35-cb90-46a5-a567-1558198318c6'
    AND item_id = '5a08bb46-3a7c-470a-aabc-d468b4b5a8d3';

  -- PO-978F37A9FB35: 10 kg -> 10 Tin (6,500 g), ₹1,600 preserved
  UPDATE public.purchase_lines
  SET quantity = 6500.000,
      rate = ROUND(total_amount / 6500.0, 6),
      packaging_unit_id = v_tin_pkg_id,
      brand_name_snapshot = 'Golden Crown',
      pack_unit_snapshot = 'Tin (650 g)',
      pack_quantity = 10,
      pack_rate = ROUND(total_amount / 10.0, 4),
      conversion_factor_snapshot = 650
  WHERE id = '69fd96e8-f286-4c1e-a6d4-89c8819c97f1'
    AND item_id = '5a08bb46-3a7c-470a-aabc-d468b4b5a8d3';

  UPDATE public.stock_movements
  SET quantity = 6500.000,
      unit_cost = ROUND(1600.0 / 6500.0, 6),
      total_value = 1600.00
  WHERE id = '3d3f9344-b9b9-4faa-98d9-9982dba271af'
    AND item_id = '5a08bb46-3a7c-470a-aabc-d468b4b5a8d3';
END $$;

UPDATE public.item_location_stocks
SET quantity = 15600.000,
    updated_at = now()
WHERE item_id = '5a08bb46-3a7c-470a-aabc-d468b4b5a8d3'
  AND location_id = 'a89335e9-01b4-4edd-bee5-a894053d798d';

UPDATE public.vendor_items
SET last_purchase_rate = ROUND(1600.0 / 6500.0, 6)
WHERE inventory_item_id = '5a08bb46-3a7c-470a-aabc-d468b4b5a8d3';

SELECT public.recalculate_item_wac('5a08bb46-3a7c-470a-aabc-d468b4b5a8d3');

-- 6b. Kitchen King Masala — MDH: rename Packet (100 g) -> Box (100 g)
UPDATE public.item_packaging_units
SET pack_unit_name = 'Box (100 g)',
    pack_unit_id = '4a93b394-1807-452d-bbd6-009419908efb',
    updated_at = now()
WHERE id = 'f68b7d86-1814-4e75-924c-b870d752529e'
  AND inventory_item_id = '731e93e2-4b0e-49e5-a2b1-8acc5364b691';

UPDATE public.purchase_lines
SET pack_unit_snapshot = 'Box (100 g)'
WHERE packaging_unit_id = 'f68b7d86-1814-4e75-924c-b870d752529e';
