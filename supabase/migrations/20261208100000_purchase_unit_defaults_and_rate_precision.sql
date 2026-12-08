-- Phase 2: Purchase Unit Defaults (default_purchase_unit_key), vendor_items rate precision (numeric(16,6)),
-- cross-dimension density conversions (yatra_ingredient_unit_conversions), and conditional auto-learning in edit_purchase_invoice.

BEGIN;

-- 1. Widen vendor_items.last_purchase_rate to prevent 2-decimal rounding corruption on /g and /ml rates
ALTER TABLE public.vendor_items
  ALTER COLUMN last_purchase_rate TYPE numeric(16,6);

-- Backfill vendor_items.last_purchase_rate & last_purchase_date from latest non-cancelled purchase line
WITH latest_vi AS (
  SELECT DISTINCT ON (ph.vendor_id, pl.item_id)
    ph.vendor_id,
    pl.item_id,
    pl.rate,
    ph.purchase_date
  FROM public.purchase_lines pl
  JOIN public.purchase_headers ph ON ph.id = pl.purchase_id
  WHERE ph.status <> 'cancelled'
    AND ph.status <> 'draft'
  ORDER BY ph.vendor_id, pl.item_id, ph.purchase_date DESC, ph.created_at DESC, pl.sort_order ASC, pl.id DESC
)
UPDATE public.vendor_items vi
SET last_purchase_rate = lvi.rate,
    last_purchase_date = COALESCE(lvi.purchase_date, vi.last_purchase_date)
FROM latest_vi lvi
WHERE vi.vendor_id = lvi.vendor_id
  AND vi.inventory_item_id = lvi.item_id
  AND (vi.last_purchase_rate IS DISTINCT FROM lvi.rate OR vi.last_purchase_date IS DISTINCT FROM lvi.purchase_date);

-- 2. Add explicit default_purchase_unit_key to inventory_items
-- Values:
--   NULL            => Unset (auto-learn on first confirmed purchase; Bucket C)
--   'ask'           => Ask every time (always blank, never auto-learn; e.g. Pav, Cheese Slice)
--   'base'          => Default to item base unit (unit_id)
--   'secondary'     => Default to secondary_unit_id
--   'unit:<symbol>' => Default to bulk standard/dimension unit (e.g. 'unit:kg', 'unit:L')
--   'pkg:<uuid>'    => Default to item_packaging_units row <uuid>
ALTER TABLE public.inventory_items
  ADD COLUMN IF NOT EXISTS default_purchase_unit_key text;

ALTER TABLE public.inventory_items
  DROP CONSTRAINT IF EXISTS chk_inventory_items_default_purchase_unit_key;

ALTER TABLE public.inventory_items
  ADD CONSTRAINT chk_inventory_items_default_purchase_unit_key
  CHECK (
    default_purchase_unit_key IS NULL
    OR default_purchase_unit_key IN ('ask', 'base', 'secondary')
    OR default_purchase_unit_key ~ '^unit:[A-Za-z0-9_]+$'
    OR default_purchase_unit_key ~ '^pkg:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  );

-- 3. Deactivate duplicate Packet (12 pcs) on BAK-006 (Pav) without touching historical purchase_lines FKs
UPDATE public.item_packaging_units
SET is_active = false,
    is_default = false,
    updated_at = now()
WHERE id = 'aedb6bf0-ae78-4b26-8ffc-ba53bafc767c'
  AND inventory_item_id = 'fedb3671-2d6e-4b00-8e3b-b6968340b600';

-- 4. Backfill Bucket B (158 items with 1 consistent purchase unit in 2026-11-01..2026-12-08)
WITH period_stats AS (
  SELECT
    ii.id AS item_id,
    bu.symbol AS base_sym,
    su.symbol AS sec_sym,
    ii.conversion_factor,
    array_agg(DISTINCT COALESCE(pl.pack_unit_snapshot, bu.symbol)) AS used_units,
    (array_agg(pl.packaging_unit_id ORDER BY ph.purchase_date DESC, ph.created_at DESC)
      FILTER (WHERE pl.packaging_unit_id IS NOT NULL))[1] AS latest_pkg_id
  FROM public.purchase_lines pl
  JOIN public.purchase_headers ph ON ph.id = pl.purchase_id
  JOIN public.inventory_items ii ON ii.id = pl.item_id
  JOIN public.units bu ON bu.id = ii.unit_id
  LEFT JOIN public.units su ON su.id = ii.secondary_unit_id
  WHERE ph.status <> 'cancelled'
    AND ph.purchase_date BETWEEN '2026-11-01' AND '2026-12-08'
    AND ii.is_active = true
  GROUP BY ii.id, bu.symbol, su.symbol, ii.conversion_factor
),
bucket_b AS (
  SELECT
    ps.item_id,
    ps.used_units[1] AS used_unit,
    CASE
      WHEN ps.used_units[1] = ps.base_sym THEN 'base'
      WHEN ps.latest_pkg_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.item_packaging_units ipu
        WHERE ipu.id = ps.latest_pkg_id AND ipu.is_active IS NOT FALSE
      ) THEN 'pkg:' || ps.latest_pkg_id::text
      WHEN ps.used_units[1] IN ('kg', 'L') THEN
        CASE
          WHEN ps.sec_sym = ps.used_units[1] AND COALESCE(ps.conversion_factor, 1) = 1000 THEN 'secondary'
          ELSE 'unit:' || ps.used_units[1]
        END
      WHEN ps.sec_sym IS NOT NULL AND ps.used_units[1] = ps.sec_sym THEN 'secondary'
      ELSE NULL
    END AS resolved_key
  FROM period_stats ps
  WHERE cardinality(ps.used_units) = 1
)
UPDATE public.inventory_items ii
SET default_purchase_unit_key = bb.resolved_key,
    updated_at = now()
FROM bucket_b bb
WHERE ii.id = bb.item_id
  AND bb.resolved_key IS NOT NULL;

-- 5. Apply explicit confirmed Bucket A (9 items) default_purchase_unit_key mapping
-- SPM-014-MDH -> Box (100 g)
UPDATE public.inventory_items
SET default_purchase_unit_key = 'pkg:f68b7d86-1814-4e75-924c-b870d752529e', updated_at = now()
WHERE id = '731e93e2-4b0e-49e5-a2b1-8acc5364b691';

-- VEG-005 (Big Aloo), FRZ-003 (Fresh Noodles), SAU-003 (Mayonnaise) -> kg
UPDATE public.inventory_items
SET default_purchase_unit_key = 'unit:kg', updated_at = now()
WHERE id IN (
  '3a80b147-0abe-44a1-89d7-58f58a8eff55',
  'f90c0773-3781-459e-9d6a-3600064edb60',
  'f49c2812-9bec-4e9e-ab0d-93d74d743b0f'
);

-- ITM-BONN-383346-902 (Pizza Base — Bonn) -> Packet (2 pcs)
UPDATE public.inventory_items
SET default_purchase_unit_key = 'pkg:b7731f9c-1741-4e98-ac9c-a17a68d3ca89', updated_at = now()
WHERE id = 'c355d7ef-b24c-4ae9-b111-d8e79cb20e58';

-- FRZ-002 (French Fries) -> Packet (2.5 kg)
UPDATE public.inventory_items
SET default_purchase_unit_key = 'pkg:7f92b1d2-8d32-44fd-be5a-458d694622e8', updated_at = now()
WHERE id = 'e54024ed-7635-4013-b0d5-5b2481197ec7';

-- RTE-013 (Frooti) -> Box (40 pcs)
UPDATE public.inventory_items
SET default_purchase_unit_key = 'pkg:0b904706-fe80-4e21-951e-a8126afe4db3', updated_at = now()
WHERE id = '5f68aaa7-f1db-4f3e-b1cc-c84e68bea445';

-- BAK-006 (Pav), DAI-013 (Cheese Slice) -> 'ask' (ask every time, never auto-learn)
UPDATE public.inventory_items
SET default_purchase_unit_key = 'ask', updated_at = now()
WHERE id IN (
  'fedb3671-2d6e-4b00-8e3b-b6968340b600',
  'bc94f42d-9e29-4a5f-a592-be1788dab983'
);

-- 6. Synchronize item_packaging_units.is_default strictly with inventory_items.default_purchase_unit_key
-- Ensures legacy is_default=true rows (OIL-001 Liter (920 g), DAI-013 Piece (20 g), BUT-001 Packet (500 g), SPM-014-MDH Box (500 g)) never cause fallback confusion
UPDATE public.item_packaging_units ipu
SET is_default = COALESCE(ii.default_purchase_unit_key = 'pkg:' || ipu.id::text, false),
    updated_at = now()
FROM public.inventory_items ii
WHERE ipu.inventory_item_id = ii.id
  AND ipu.is_default IS DISTINCT FROM COALESCE(ii.default_purchase_unit_key = 'pkg:' || ipu.id::text, false);

-- 7. Seed verified cross-dimension density conversions in yatra_ingredient_unit_conversions
-- All Edible Oils & Ghee: 1 L = 920 g (0.92 kg/L)
WITH oil_targets AS (
  SELECT id
  FROM public.inventory_items
  WHERE item_code IN (
    'OIL-001',
    'ITM-ANAN-414659-816',
    'OIL-002',
    'OIL-003',
    'OIL-004',
    'OIL-005',
    'OIL-006'
  )
),
verifier AS (
  SELECT id FROM auth.users ORDER BY created_at ASC LIMIT 1
)
INSERT INTO public.yatra_ingredient_unit_conversions (
  ingredient_group_id, inventory_item_id, from_unit, to_unit, multiplier, notes,
  is_verified, verified_by, verified_at, created_at, updated_at
)
SELECT
  NULL,
  ot.id,
  'l',
  'g',
  920,
  'Edible oil / ghee density: 1 L = 920 g (0.92 kg/L)',
  true,
  (SELECT id FROM verifier),
  now(),
  now(),
  now()
FROM oil_targets ot
WHERE NOT EXISTS (
  SELECT 1 FROM public.yatra_ingredient_unit_conversions y
  WHERE y.inventory_item_id = ot.id AND lower(y.from_unit) = 'l' AND lower(y.to_unit) = 'g'
);

-- Dairy g-base liquids (Curd, Fresh Cream): 1 L = 1,000 g (1 kg/L)
WITH dairy_g_targets AS (
  SELECT id FROM public.inventory_items WHERE item_code IN ('DAI-002', 'DAI-004')
),
verifier AS (
  SELECT id FROM auth.users ORDER BY created_at ASC LIMIT 1
)
INSERT INTO public.yatra_ingredient_unit_conversions (
  ingredient_group_id, inventory_item_id, from_unit, to_unit, multiplier, notes,
  is_verified, verified_by, verified_at, created_at, updated_at
)
SELECT
  NULL,
  dt.id,
  'l',
  'g',
  1000,
  'Dairy density: 1 L = 1,000 g (1 kg/L)',
  true,
  (SELECT id FROM verifier),
  now(),
  now(),
  now()
FROM dairy_g_targets dt
WHERE NOT EXISTS (
  SELECT 1 FROM public.yatra_ingredient_unit_conversions y
  WHERE y.inventory_item_id = dt.id AND lower(y.from_unit) = 'l' AND lower(y.to_unit) = 'g'
);

-- Dairy ml-base liquids (Full Cream Milk, Toned Milk): 1 kg = 1,000 ml (1 kg/L)
WITH dairy_ml_targets AS (
  SELECT id FROM public.inventory_items WHERE item_code IN ('DAI-005', 'DAI-009')
),
verifier AS (
  SELECT id FROM auth.users ORDER BY created_at ASC LIMIT 1
)
INSERT INTO public.yatra_ingredient_unit_conversions (
  ingredient_group_id, inventory_item_id, from_unit, to_unit, multiplier, notes,
  is_verified, verified_by, verified_at, created_at, updated_at
)
SELECT
  NULL,
  dm.id,
  'kg',
  'ml',
  1000,
  'Liquid milk density: 1 kg = 1,000 ml (1 kg/L)',
  true,
  (SELECT id FROM verifier),
  now(),
  now(),
  now()
FROM dairy_ml_targets dm
WHERE NOT EXISTS (
  SELECT 1 FROM public.yatra_ingredient_unit_conversions y
  WHERE y.inventory_item_id = dm.id AND lower(y.from_unit) = 'kg' AND lower(y.to_unit) = 'ml'
);

-- 8. Update edit_purchase_invoice RPC to conditionally auto-learn default_purchase_unit_key ONLY when NULL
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
    v_cur_def_key TEXT;
    v_base_sym TEXT;
    v_sec_sym TEXT;
    v_learned_key TEXT;
    v_norm_snap TEXT;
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

        SELECT ii.group_id, ii.default_purchase_unit_key, bu.symbol, su.symbol
        INTO v_group_id, v_cur_def_key, v_base_sym, v_sec_sym
        FROM public.inventory_items ii
        JOIN public.units bu ON bu.id = ii.unit_id
        LEFT JOIN public.units su ON su.id = ii.secondary_unit_id
        WHERE ii.id = v_item_id;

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

        -- Conditional auto-learning ONLY when default_purchase_unit_key IS NULL (never overwrite 'ask' or explicit defaults)
        IF v_cur_def_key IS NULL THEN
            v_learned_key := NULL;
            IF v_pkg_id IS NOT NULL THEN
                v_learned_key := 'pkg:' || v_pkg_id::text;
                UPDATE public.item_packaging_units
                SET is_default = (id = v_pkg_id), updated_at = now()
                WHERE inventory_item_id = v_item_id;
            ELSIF v_pack_unit_snap IS NOT NULL THEN
                v_norm_snap := CASE
                    WHEN lower(v_pack_unit_snap) IN ('l', 'ltr', 'liter', 'litre') THEN 'L'
                    WHEN lower(v_pack_unit_snap) IN ('kg', 'kgs', 'kilogram', 'kilograms') THEN 'kg'
                    WHEN lower(v_pack_unit_snap) IN ('ml', 'milliliter', 'millilitre') THEN 'ml'
                    WHEN lower(v_pack_unit_snap) IN ('g', 'gm', 'gms', 'gram', 'grams') THEN 'g'
                    WHEN lower(v_pack_unit_snap) IN ('pc', 'pcs', 'piece', 'pieces') THEN 'pcs'
                    ELSE v_pack_unit_snap
                END;
                IF v_sec_sym IS NOT NULL AND lower(v_norm_snap) = lower(v_sec_sym) THEN
                    v_learned_key := 'secondary';
                ELSIF v_base_sym IS NOT NULL AND lower(v_norm_snap) = lower(v_base_sym) THEN
                    v_learned_key := 'base';
                ELSIF v_norm_snap ~ '^[A-Za-z0-9_]+$' THEN
                    v_learned_key := 'unit:' || v_norm_snap;
                END IF;
            ELSE
                v_learned_key := 'base';
            END IF;

            IF v_learned_key IS NOT NULL THEN
                UPDATE public.inventory_items
                SET default_purchase_unit_key = v_learned_key,
                    updated_at = now()
                WHERE id = v_item_id
                  AND default_purchase_unit_key IS NULL;
            END IF;
        END IF;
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

COMMIT;
