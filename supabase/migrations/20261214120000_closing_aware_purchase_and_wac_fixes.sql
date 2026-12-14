-- Migration A: Closing-Aware Purchase Operations, Month-End Count Live Ledger Recalculation & Same-Day WAC Ordering
-- Idempotent PostgreSQL 17 migration.

-- 1. Helper: Human-readable quantity formatting alongside base units for error messages
CREATE OR REPLACE FUNCTION public.format_qty_with_bulk_unit(p_qty numeric, p_symbol text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT CASE
    WHEN lower(coalesce(trim(p_symbol), '')) IN ('g', 'gm') THEN
      trim_scale(round(coalesce(p_qty, 0), 3))::text || ' ' || trim(p_symbol) || ' (' || trim_scale(round(coalesce(p_qty, 0) / 1000.0, 3))::text || ' kg)'
    WHEN lower(coalesce(trim(p_symbol), '')) = 'ml' THEN
      trim_scale(round(coalesce(p_qty, 0), 3))::text || ' ' || trim(p_symbol) || ' (' || trim_scale(round(coalesce(p_qty, 0) / 1000.0, 3))::text || ' L)'
    WHEN coalesce(trim(p_symbol), '') <> '' THEN
      trim_scale(round(coalesce(p_qty, 0), 3))::text || ' ' || trim(p_symbol)
    ELSE
      trim_scale(round(coalesce(p_qty, 0), 3))::text
  END
$$;

-- 2. Job C: Fix recalculate_item_wac same-day ordering (purchases before count_adjustment on same business_date)
--    and guarantee logical_ingredient_groups WAC sync without altering item_location_stocks.
CREATE OR REPLACE FUNCTION public.recalculate_item_wac(p_item_id uuid)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    m RECORD;
    v_running_stock NUMERIC := 0;
    v_running_wac NUMERIC := 0;
    v_is_costed BOOLEAN := false;
    v_location_total NUMERIC := 0;
    v_has_active_purchases BOOLEAN := false;
    v_has_opening_valuation BOOLEAN := false;
    v_group_id UUID;
BEGIN
    FOR m IN
        SELECT sm.*
        FROM public.stock_movements sm
        LEFT JOIN public.purchase_headers ph
          ON (sm.reference_type = 'purchase_header' AND sm.reference_id = ph.id)
        WHERE sm.item_id = p_item_id
          AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
          AND COALESCE(sm.reference_type, '') != 'purchase_cancellation'
        ORDER BY sm.business_date ASC,
                 CASE WHEN sm.movement_type IN ('count_adjustment', 'physical_count_adjustment') THEN 1 ELSE 0 END ASC,
                 sm.created_at ASC,
                 sm.id ASC
    LOOP
        IF m.movement_type IN ('purchase', 'opening') OR (m.movement_type = 'adjustment_inc' AND m.unit_cost > 0) THEN
            IF m.quantity > 0 THEN
                IF v_running_stock > 0 AND v_is_costed THEN
                    v_running_wac := ROUND(((v_running_stock * v_running_wac) + (m.quantity * m.unit_cost)) / (v_running_stock + m.quantity), 6);
                ELSE
                    v_running_wac := ROUND(m.unit_cost, 6);
                END IF;
                v_running_stock := v_running_stock + m.quantity;
                v_is_costed := true;
                IF m.movement_type = 'purchase' THEN v_has_active_purchases := true; END IF;
                IF m.movement_type = 'opening' THEN v_has_opening_valuation := true; END IF;
            END IF;
        ELSIF m.movement_type IN ('issue', 'consumption_issue', 'consumption', 'sale', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss', 'return', 'adjustment_dec') THEN
            v_running_stock := GREATEST(0, v_running_stock - ABS(m.quantity));
        ELSIF m.movement_type IN ('count_adjustment', 'physical_count_adjustment') THEN
            v_running_stock := GREATEST(0, v_running_stock + m.quantity);
        END IF;
    END LOOP;

    SELECT COALESCE(SUM(quantity), 0) INTO v_location_total
    FROM public.item_location_stocks
    WHERE item_id = p_item_id;

    IF NOT (v_has_active_purchases OR v_has_opening_valuation) THEN
        v_running_wac := 0;
        v_is_costed := false;
    END IF;

    UPDATE public.inventory_items
    SET current_stock = v_location_total,
        current_weighted_average_cost = v_running_wac,
        is_costed = v_is_costed,
        updated_at = now()
    WHERE id = p_item_id
    RETURNING group_id INTO v_group_id;

    IF v_group_id IS NOT NULL AND to_regprocedure('public.sync_logical_group_last_valid_wac(uuid)') IS NOT NULL THEN
        PERFORM public.sync_logical_group_last_valid_wac(v_group_id);
    END IF;

    RETURN v_running_wac;
END;
$function$;

-- 3. Helper: Identify earliest finalized closing genuinely covering (item_id, location_id) on or after effective_date
CREATE OR REPLACE FUNCTION public.find_earliest_finalized_closing(
    p_item_id uuid,
    p_location_id uuid,
    p_effective_date date
)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT c.id
    FROM public.inventory_counts c
    WHERE p_item_id IS NOT NULL
      AND p_location_id IS NOT NULL
      AND p_effective_date IS NOT NULL
      AND c.status = 'approved'
      AND c.closing_period IS NOT NULL
      AND c.closing_snapshot IS NOT NULL
      AND c.closing_location = p_location_id
      AND c.business_date >= p_effective_date
      AND (
          EXISTS (
              SELECT 1
              FROM public.inventory_count_items ici
              WHERE ici.count_id = c.id
                AND ici.item_id = p_item_id
          )
          OR EXISTS (
              SELECT 1
              FROM jsonb_array_elements(c.closing_snapshot) x
              WHERE (x->>'item_id')::uuid = p_item_id
          )
      )
    ORDER BY c.business_date ASC, c.approved_at ASC NULLS LAST, c.id ASC
    LIMIT 1
$$;

-- 4. Helper: Recompute vendor_items.last_purchase_rate & last_purchase_date from latest non-cancelled purchase line
CREATE OR REPLACE FUNCTION public.recompute_vendor_item_memory(
    p_vendor_id uuid,
    p_item_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_rate NUMERIC;
    v_date DATE;
BEGIN
    IF p_vendor_id IS NULL OR p_item_id IS NULL THEN
        RETURN;
    END IF;

    SELECT pl.rate, COALESCE(ph.purchase_date, ph.business_date)
    INTO v_rate, v_date
    FROM public.purchase_lines pl
    JOIN public.purchase_headers ph ON ph.id = pl.purchase_id
    WHERE ph.vendor_id = p_vendor_id
      AND pl.item_id = p_item_id
      AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
    ORDER BY COALESCE(ph.purchase_date, ph.business_date) DESC,
             ph.created_at DESC,
             pl.sort_order DESC,
             pl.id DESC
    LIMIT 1;

    IF FOUND THEN
        INSERT INTO public.vendor_items (vendor_id, inventory_item_id, last_purchase_rate, last_purchase_date, is_preferred)
        VALUES (p_vendor_id, p_item_id, v_rate, v_date, true)
        ON CONFLICT (vendor_id, inventory_item_id)
        DO UPDATE SET
            last_purchase_rate = EXCLUDED.last_purchase_rate,
            last_purchase_date = EXCLUDED.last_purchase_date;
    ELSE
        UPDATE public.vendor_items
        SET last_purchase_rate = NULL,
            last_purchase_date = NULL
        WHERE vendor_id = p_vendor_id
          AND inventory_item_id = p_item_id;
    END IF;
END;
$$;

-- 5. Helper: Reconcile a single (count_id, item_id) against the authoritative stock_movements ledger
--    p_mode:
--      'ledger_only'    -> recompute expected/ledger_expected/adj, upsert/delete count_adjustment in stock_movements (run before WAC)
--      'valuation_only' -> refresh inventory_count_items + closing_snapshot + count_adjustment cost using current WAC (run after WAC)
--      'full'           -> ledger_only -> recalculate_item_wac -> valuation_only
CREATE OR REPLACE FUNCTION public.reconcile_closing_count_item(
    p_count_id uuid,
    p_item_id uuid,
    p_actor_id uuid DEFAULT NULL,
    p_mode text DEFAULT 'full'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_count public.inventory_counts%rowtype;
    v_item public.inventory_items%rowtype;
    v_ici public.inventory_count_items%rowtype;
    v_has_ici BOOLEAN := false;
    v_snap_entry jsonb := NULL;
    v_snap_idx integer := -1;
    v_i integer := 0;
    v_elem jsonb;
    v_snap_scale numeric := 1;
    v_item_scale numeric := 1;
    v_physical_base numeric;
    v_ledger_expected numeric := 0;
    v_expected numeric := 0;
    v_prior record;
    v_since_prior numeric := 0;
    v_variance_base numeric;
    v_adj_qty numeric;
    v_keep_mov_id uuid;
    v_fresh_wac numeric := 0;
    v_variance_val numeric := 0;
    v_snap_expected numeric;
    v_snap_ledger_expected numeric;
    v_snap_wac numeric;
    v_new_snapshot jsonb := '[]'::jsonb;
BEGIN
    SELECT * INTO v_count
    FROM public.inventory_counts
    WHERE id = p_count_id
    FOR UPDATE;

    IF NOT FOUND OR v_count.status <> 'approved' OR v_count.closing_period IS NULL OR v_count.closing_snapshot IS NULL OR v_count.closing_location IS NULL THEN
        RETURN jsonb_build_object('reconciled', false, 'reason', 'count_not_eligible');
    END IF;

    SELECT * INTO v_item
    FROM public.inventory_items
    WHERE id = p_item_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('reconciled', false, 'reason', 'item_missing');
    END IF;

    SELECT * INTO v_ici
    FROM public.inventory_count_items
    WHERE count_id = p_count_id AND item_id = p_item_id
    FOR UPDATE;
    v_has_ici := FOUND;

    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_count.closing_snapshot) LOOP
        IF (v_elem->>'item_id')::uuid = p_item_id THEN
            v_snap_entry := v_elem;
            v_snap_idx := v_i;
            EXIT;
        END IF;
        v_i := v_i + 1;
    END LOOP;

    -- Never fabricate a 0 physical count for uncovered items
    IF NOT v_has_ici AND v_snap_entry IS NULL THEN
        RETURN jsonb_build_object('reconciled', false, 'reason', 'item_uncovered');
    END IF;

    v_snap_scale := COALESCE(NULLIF((v_snap_entry->>'scale')::numeric, 0), 1);
    v_item_scale := COALESCE(NULLIF(v_item.closing_unit_scale, 0), 1);

    IF v_has_ici THEN
        v_physical_base := v_ici.physical_quantity;
    ELSE
        v_physical_base := ROUND(COALESCE((v_snap_entry->>'physical')::numeric, 0) * v_item_scale / v_snap_scale, 3);
    END IF;

    -- Authoritative ledger expected up to v_count.business_date (excluding this count's own adjustment)
    SELECT COALESCE(SUM(
        CASE
            WHEN sm.movement_type IN ('count_adjustment', 'physical_count_adjustment') THEN
                CASE WHEN v_count.closing_location = COALESCE(sm.destination_location_id, sm.source_location_id) THEN sm.quantity ELSE 0 END
            ELSE
                CASE WHEN v_count.closing_location = sm.destination_location_id
                      AND sm.movement_type IN ('purchase', 'opening', 'adjustment_inc', 'transfer', 'return')
                     THEN ABS(sm.quantity) ELSE 0 END
                - CASE WHEN v_count.closing_location = sm.source_location_id
                        AND sm.movement_type IN ('transfer', 'issue', 'consumption_issue', 'sale', 'consumption', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss', 'adjustment_dec', 'return')
                       THEN ABS(sm.quantity) ELSE 0 END
        END
    ), 0)
    INTO v_ledger_expected
    FROM public.stock_movements sm
    LEFT JOIN public.purchase_headers ph
      ON sm.reference_type = 'purchase_header' AND sm.reference_id = ph.id
    WHERE sm.item_id = p_item_id
      AND COALESCE(sm.reference_type, '') IS DISTINCT FROM 'purchase_cancellation'
      AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
      AND (sm.reference_type IS DISTINCT FROM 'inventory_counts' OR sm.reference_id IS DISTINCT FROM p_count_id)
      AND COALESCE(ph.purchase_date, sm.business_date) <= v_count.business_date;

    v_ledger_expected := ROUND(v_ledger_expected, 3);

    -- Check if an earlier approved closing anchors this period (matching month_end_balances)
    SELECT c.business_date, ci.physical_quantity
    INTO v_prior
    FROM public.inventory_counts c
    JOIN public.inventory_count_items ci ON ci.count_id = c.id
    WHERE c.status = 'approved'
      AND c.closing_period IS NOT NULL
      AND c.business_date < v_count.closing_period
      AND c.closing_location IS NOT DISTINCT FROM v_count.closing_location
      AND ci.item_id = p_item_id
    ORDER BY c.business_date DESC, c.approved_at DESC NULLS LAST
    LIMIT 1;

    IF FOUND THEN
        SELECT COALESCE(SUM(
            CASE
                WHEN sm.movement_type IN ('count_adjustment', 'physical_count_adjustment') THEN
                    CASE WHEN v_count.closing_location = COALESCE(sm.destination_location_id, sm.source_location_id) THEN sm.quantity ELSE 0 END
                ELSE
                    CASE WHEN v_count.closing_location = sm.destination_location_id
                          AND sm.movement_type IN ('purchase', 'opening', 'adjustment_inc', 'transfer', 'return')
                         THEN ABS(sm.quantity) ELSE 0 END
                    - CASE WHEN v_count.closing_location = sm.source_location_id
                            AND sm.movement_type IN ('transfer', 'issue', 'consumption_issue', 'sale', 'consumption', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss', 'adjustment_dec', 'return')
                           THEN ABS(sm.quantity) ELSE 0 END
            END
        ), 0)
        INTO v_since_prior
        FROM public.stock_movements sm
        LEFT JOIN public.purchase_headers ph
          ON sm.reference_type = 'purchase_header' AND sm.reference_id = ph.id
        WHERE sm.item_id = p_item_id
          AND COALESCE(sm.reference_type, '') IS DISTINCT FROM 'purchase_cancellation'
          AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
          AND (sm.reference_type IS DISTINCT FROM 'inventory_counts' OR sm.reference_id IS DISTINCT FROM p_count_id)
          AND COALESCE(ph.purchase_date, sm.business_date) > v_prior.business_date
          AND COALESCE(ph.purchase_date, sm.business_date) <= v_count.business_date;

        v_expected := ROUND(v_prior.physical_quantity + v_since_prior, 3);
    ELSE
        v_expected := v_ledger_expected;
    END IF;

    v_variance_base := ROUND(v_physical_base - v_expected, 3);
    v_adj_qty := ROUND(v_physical_base - v_ledger_expected, 3);

    -- Phase 1: Reconcile count_adjustment movement in stock_movements
    IF p_mode IN ('ledger_only', 'full') THEN
        SELECT sm.id INTO v_keep_mov_id
        FROM public.stock_movements sm
        WHERE sm.reference_type = 'inventory_counts'
          AND sm.reference_id = p_count_id
          AND sm.item_id = p_item_id
          AND sm.movement_type IN ('count_adjustment', 'physical_count_adjustment')
        ORDER BY sm.created_at ASC, sm.id ASC
        LIMIT 1
        FOR UPDATE;

        IF v_adj_qty = 0 THEN
            DELETE FROM public.stock_movements
            WHERE reference_type = 'inventory_counts'
              AND reference_id = p_count_id
              AND item_id = p_item_id
              AND movement_type IN ('count_adjustment', 'physical_count_adjustment');
        ELSIF v_keep_mov_id IS NOT NULL THEN
            UPDATE public.stock_movements
            SET business_date = v_count.business_date,
                group_id = v_item.group_id,
                movement_type = 'count_adjustment',
                quantity = v_adj_qty,
                source_location_id = NULL,
                destination_location_id = v_count.closing_location
            WHERE id = v_keep_mov_id;

            DELETE FROM public.stock_movements
            WHERE reference_type = 'inventory_counts'
              AND reference_id = p_count_id
              AND item_id = p_item_id
              AND movement_type IN ('count_adjustment', 'physical_count_adjustment')
              AND id <> v_keep_mov_id;
        ELSE
            INSERT INTO public.stock_movements (
                business_date, item_id, group_id, movement_type, quantity, unit_cost, total_value,
                destination_location_id, purpose, reference_id, reference_type, notes, created_by
            ) VALUES (
                v_count.business_date, p_item_id, v_item.group_id, 'count_adjustment', v_adj_qty,
                COALESCE(v_item.current_weighted_average_cost, 0),
                ROUND(ABS(v_adj_qty) * COALESCE(v_item.current_weighted_average_cost, 0), 2),
                v_count.closing_location, 'Monthly Physical Verification',
                p_count_id, 'inventory_counts', 'Closing count reconciliation', p_actor_id
            );
        END IF;
    END IF;

    IF p_mode = 'full' THEN
        PERFORM public.recalculate_item_wac(p_item_id);
    END IF;

    -- Phase 2: Refresh inventory_count_items, movement cost, and closing_snapshot with current WAC
    IF p_mode IN ('valuation_only', 'full') THEN
        SELECT COALESCE(current_weighted_average_cost, 0) INTO v_fresh_wac
        FROM public.inventory_items
        WHERE id = p_item_id;

        v_variance_val := ROUND(v_variance_base * v_fresh_wac, 2);

        IF v_adj_qty <> 0 THEN
            UPDATE public.stock_movements
            SET unit_cost = v_fresh_wac,
                total_value = ROUND(ABS(v_adj_qty) * v_fresh_wac, 2)
            WHERE reference_type = 'inventory_counts'
              AND reference_id = p_count_id
              AND item_id = p_item_id
              AND movement_type IN ('count_adjustment', 'physical_count_adjustment');
        END IF;

        IF v_has_ici THEN
            UPDATE public.inventory_count_items
            SET expected_quantity = v_expected,
                variance_quantity = v_variance_base,
                variance_value = v_variance_val
            WHERE count_id = p_count_id
              AND item_id = p_item_id;
        ELSE
            INSERT INTO public.inventory_count_items (
                count_id, item_id, expected_quantity, physical_quantity, variance_quantity, variance_value
            ) VALUES (
                p_count_id, p_item_id, v_expected, v_physical_base, v_variance_base, v_variance_val
            );
        END IF;

        IF v_snap_idx >= 0 THEN
            v_snap_expected := ROUND(v_expected * v_snap_scale / v_item_scale, 3);
            v_snap_ledger_expected := ROUND(v_ledger_expected * v_snap_scale / v_item_scale, 3);
            v_snap_wac := ROUND(v_fresh_wac * v_item_scale / v_snap_scale, 6);

            v_snap_entry := jsonb_set(v_snap_entry, '{expected}', to_jsonb(v_snap_expected));
            v_snap_entry := jsonb_set(v_snap_entry, '{ledger_expected}', to_jsonb(v_snap_ledger_expected));
            v_snap_entry := jsonb_set(v_snap_entry, '{wac_cost}', to_jsonb(v_snap_wac));

            v_i := 0;
            FOR v_elem IN SELECT * FROM jsonb_array_elements(v_count.closing_snapshot) LOOP
                IF v_i = v_snap_idx THEN
                    v_new_snapshot := v_new_snapshot || jsonb_build_array(v_snap_entry);
                ELSE
                    v_new_snapshot := v_new_snapshot || jsonb_build_array(v_elem);
                END IF;
                v_i := v_i + 1;
            END LOOP;

            UPDATE public.inventory_counts
            SET closing_snapshot = v_new_snapshot
            WHERE id = p_count_id;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'reconciled', true,
        'count_id', p_count_id,
        'item_id', p_item_id,
        'expected', v_expected,
        'ledger_expected', v_ledger_expected,
        'physical', v_physical_base,
        'variance', v_variance_base,
        'adj_qty', v_adj_qty,
        'wac', v_fresh_wac
    );
END;
$$;

-- 6. Job A: Closing-Aware edit_purchase_invoice (also used by save_purchase_bill for both create & edit)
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
    v_old_date DATE;
    v_new_date DATE;
    v_elem JSONB;
    v_ord BIGINT;
    v_target_loc UUID;
    v_allocated_amount NUMERIC := 0;
    v_new_total NUMERIC := 0;
    v_vendor_name TEXT;
    v_item_name TEXT;
    v_item_sym TEXT;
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
    v_cur_def_key TEXT;
    v_base_sym TEXT;
    v_sec_sym TEXT;
    v_learned_key TEXT;
    v_norm_snap TEXT;
    v_has_old_movs BOOLEAN := false;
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

    IF v_new_total + COALESCE(v_header.conveyance_amount, 0) + COALESCE(v_header.tax_amount, 0) - COALESCE(v_header.discount_amount, 0) < v_allocated_amount THEN
        RAISE EXCEPTION 'Cannot update purchase invoice %: New total (₹%) cannot be less than already allocated payment (₹%)',
            v_header.purchase_number, v_new_total, v_allocated_amount;
    END IF;

    SELECT id INTO v_target_loc
    FROM public.inventory_locations
    WHERE code = 'STORE' OR name ILIKE '%central store%'
    LIMIT 1;

    SELECT name INTO v_vendor_name FROM public.vendors WHERE id = p_vendor_id;

    -- Canonical lock ordering
    LOCK TABLE public.stock_movements, public.item_location_stocks IN SHARE ROW EXCLUSIVE MODE;

    v_old_date := COALESCE(v_header.purchase_date, v_header.business_date);
    v_new_date := p_purchase_date;

    DROP TABLE IF EXISTS pg_temp.tmp_edit_sides;
    DROP TABLE IF EXISTS pg_temp.tmp_live_deltas;
    DROP TABLE IF EXISTS pg_temp.tmp_vendor_item_pairs;
    DROP TABLE IF EXISTS pg_temp.tmp_closing_targets;

    CREATE TEMP TABLE tmp_edit_sides (
        side TEXT NOT NULL, -- 'old' or 'new'
        item_id UUID NOT NULL,
        location_id UUID NOT NULL,
        qty NUMERIC NOT NULL,
        closing_id UUID
    ) ON COMMIT DROP;

    -- Collect old side from existing purchase stock_movements (or fallback to purchase_lines if missing)
    SELECT EXISTS (
        SELECT 1
        FROM public.stock_movements sm
        WHERE sm.reference_id = p_purchase_id
          AND sm.reference_type = 'purchase_header'
          AND sm.movement_type = 'purchase'
    ) INTO v_has_old_movs;

    IF v_has_old_movs THEN
        INSERT INTO tmp_edit_sides (side, item_id, location_id, qty, closing_id)
        SELECT 'old',
               sm.item_id,
               COALESCE(sm.destination_location_id, v_target_loc),
               SUM(sm.quantity),
               NULL::uuid
        FROM public.stock_movements sm
        WHERE sm.reference_id = p_purchase_id
          AND sm.reference_type = 'purchase_header'
          AND sm.movement_type = 'purchase'
        GROUP BY sm.item_id, COALESCE(sm.destination_location_id, v_target_loc);
    ELSE
        INSERT INTO tmp_edit_sides (side, item_id, location_id, qty, closing_id)
        SELECT 'old',
               pl.item_id,
               v_target_loc,
               SUM(pl.quantity),
               NULL::uuid
        FROM public.purchase_lines pl
        WHERE pl.purchase_id = p_purchase_id
        GROUP BY pl.item_id;
    END IF;

    -- Collect new side from incoming p_lines
    FOR v_elem IN SELECT * FROM jsonb_array_elements(p_lines)
    LOOP
        v_item_id := (v_elem->>'item_id')::uuid;
        v_qty := (v_elem->>'quantity')::numeric;

        IF v_qty IS NULL OR v_qty <= 0 THEN
            RAISE EXCEPTION 'Line quantity must be greater than zero';
        END IF;

        INSERT INTO tmp_edit_sides (side, item_id, location_id, qty, closing_id)
        VALUES ('new', v_item_id, v_target_loc, v_qty, NULL::uuid);
    END LOOP;

    -- Lock all distinct affected inventory_items deterministically
    PERFORM ii.id
    FROM public.inventory_items ii
    WHERE ii.id IN (SELECT DISTINCT item_id FROM tmp_edit_sides)
    ORDER BY ii.id
    FOR UPDATE;

    -- Resolve applicable finalized closing independently for old side and new side per (item_id, location_id)
    UPDATE tmp_edit_sides s
    SET closing_id = public.find_earliest_finalized_closing(
        s.item_id,
        s.location_id,
        CASE WHEN s.side = 'old' THEN v_old_date ELSE v_new_date END
    );

    -- Compute live stock delta ONLY from open / post-closing sides (closing_id IS NULL)
    CREATE TEMP TABLE tmp_live_deltas ON COMMIT DROP AS
    SELECT
        s.item_id,
        s.location_id,
        COALESCE(SUM(CASE WHEN s.side = 'new' AND s.closing_id IS NULL THEN s.qty ELSE 0 END), 0)
        - COALESCE(SUM(CASE WHEN s.side = 'old' AND s.closing_id IS NULL THEN s.qty ELSE 0 END), 0) AS live_delta
    FROM tmp_edit_sides s
    GROUP BY s.item_id, s.location_id
    HAVING COALESCE(SUM(CASE WHEN s.side = 'new' AND s.closing_id IS NULL THEN s.qty ELSE 0 END), 0)
         - COALESCE(SUM(CASE WHEN s.side = 'old' AND s.closing_id IS NULL THEN s.qty ELSE 0 END), 0) <> 0;

    -- Strict negative-stock validation for any negative live_delta in open / post-closing periods
    FOR r IN
        SELECT
            d.item_id,
            d.location_id,
            d.live_delta,
            COALESCE(ils.quantity, 0) AS current_avail
        FROM tmp_live_deltas d
        LEFT JOIN public.item_location_stocks ils
          ON (ils.item_id = d.item_id AND ils.location_id = d.location_id)
        ORDER BY d.item_id, d.location_id
    LOOP
        IF r.live_delta < 0 AND (r.current_avail + r.live_delta) < 0 THEN
            SELECT ii.name, u.symbol INTO v_item_name, v_item_sym
            FROM public.inventory_items ii
            LEFT JOIN public.units u ON u.id = ii.unit_id
            WHERE ii.id = r.item_id;

            SELECT name INTO v_loc_name FROM public.inventory_locations WHERE id = r.location_id;

            RAISE EXCEPTION 'Cannot update purchase invoice %: Insufficient stock for item "%" at location "%" (Available: %, Net change: %, Resulting: %)',
                v_header.purchase_number,
                COALESCE(v_item_name, r.item_id::text),
                COALESCE(v_loc_name, r.location_id::text),
                public.format_qty_with_bulk_unit(r.current_avail, v_item_sym),
                public.format_qty_with_bulk_unit(r.live_delta, v_item_sym),
                public.format_qty_with_bulk_unit(r.current_avail + r.live_delta, v_item_sym);
        END IF;
    END LOOP;

    -- Apply live deltas (Case B / open-side movements only; Case A leaves live stock untouched)
    FOR r IN SELECT * FROM tmp_live_deltas LOOP
        IF r.live_delta > 0 THEN
            INSERT INTO public.item_location_stocks (item_id, location_id, quantity, updated_at)
            VALUES (r.item_id, r.location_id, r.live_delta, now())
            ON CONFLICT (item_id, location_id)
            DO UPDATE SET quantity = item_location_stocks.quantity + EXCLUDED.quantity, updated_at = now();
        ELSE
            UPDATE public.item_location_stocks
            SET quantity = quantity + r.live_delta,
                updated_at = now()
            WHERE item_id = r.item_id
              AND location_id = r.location_id;
        END IF;
    END LOOP;

    -- Capture old (vendor, item) pairs before deleting purchase_lines
    CREATE TEMP TABLE tmp_vendor_item_pairs (
        vendor_id UUID NOT NULL,
        item_id UUID NOT NULL
    ) ON COMMIT DROP;

    INSERT INTO tmp_vendor_item_pairs (vendor_id, item_id)
    SELECT DISTINCT v_header.vendor_id, pl.item_id
    FROM public.purchase_lines pl
    WHERE pl.purchase_id = p_purchase_id;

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
        net_amount = v_new_total + COALESCE(v_header.conveyance_amount, 0) + COALESCE(v_header.tax_amount, 0) - COALESCE(v_header.discount_amount, 0),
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
            p_purchase_id, v_item_id, (SELECT unit_id FROM public.inventory_items WHERE id = v_item_id), v_qty, v_rate, v_line_total,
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

        INSERT INTO tmp_vendor_item_pairs (vendor_id, item_id)
        VALUES (p_vendor_id, v_item_id);

        -- Conditional auto-learning ONLY when default_purchase_unit_key IS NULL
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

    -- Recompute vendor_items from latest non-cancelled purchase line (never clobbering newer bills)
    FOR r IN SELECT DISTINCT vendor_id, item_id FROM tmp_vendor_item_pairs LOOP
        PERFORM public.recompute_vendor_item_memory(r.vendor_id, r.item_id);
    END LOOP;

    -- Phase 1 of closing reconciliation: update count_adjustment movements before WAC recalculation
    CREATE TEMP TABLE tmp_closing_targets ON COMMIT DROP AS
    SELECT DISTINCT closing_id, item_id
    FROM tmp_edit_sides
    WHERE closing_id IS NOT NULL
    ORDER BY closing_id, item_id;

    FOR r IN SELECT closing_id, item_id FROM tmp_closing_targets LOOP
        PERFORM public.reconcile_closing_count_item(r.closing_id, r.item_id, p_edited_by, 'ledger_only');
    END LOOP;

    -- Recalculate WAC ONCE per distinct affected item
    FOR r IN SELECT DISTINCT item_id FROM tmp_edit_sides ORDER BY item_id LOOP
        PERFORM public.recalculate_item_wac(r.item_id);
    END LOOP;

    -- Phase 2 of closing reconciliation: refresh inventory_count_items + closing_snapshot using refreshed WAC
    FOR r IN SELECT closing_id, item_id FROM tmp_closing_targets LOOP
        PERFORM public.reconcile_closing_count_item(r.closing_id, r.item_id, p_edited_by, 'valuation_only');
    END LOOP;

    RETURN jsonb_build_object(
        'success', true,
        'purchase_id', p_purchase_id,
        'purchase_number', v_header.purchase_number,
        'net_amount', (SELECT net_amount FROM public.purchase_headers WHERE id = p_purchase_id),
        'status', v_header.status
    );
END;
$function$;

-- 7. Job A: Closing-Aware cancel_purchase_invoice
CREATE OR REPLACE FUNCTION public.cancel_purchase_invoice(
    p_purchase_id uuid,
    p_reason text DEFAULT 'Cancelled by authorized user'::text,
    p_cancelled_by uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_header RECORD;
    v_eff_date DATE;
    v_line RECORD;
    v_lines_count INT := 0;
    v_target_loc UUID;
    v_line_loc UUID;
    v_group_id UUID;
    v_avail_stock NUMERIC;
    v_item_name TEXT;
    v_item_sym TEXT;
    v_loc_name TEXT;
    v_has_movs BOOLEAN := false;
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
        RAISE EXCEPTION 'Purchase invoice % is already cancelled', v_header.purchase_number;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.vendor_payment_allocations
        WHERE purchase_id = p_purchase_id AND amount_allocated > 0
    ) THEN
        RAISE EXCEPTION 'Cannot cancel purchase invoice %: payments have been allocated to this invoice. Please reverse payment allocations first.', v_header.purchase_number;
    END IF;

    SELECT id INTO v_target_loc
    FROM public.inventory_locations
    WHERE code = 'STORE' OR name ILIKE '%central store%'
    LIMIT 1;

    LOCK TABLE public.stock_movements, public.item_location_stocks IN SHARE ROW EXCLUSIVE MODE;

    v_eff_date := COALESCE(v_header.purchase_date, v_header.business_date);

    DROP TABLE IF EXISTS pg_temp.tmp_cancel_req;

    CREATE TEMP TABLE tmp_cancel_req (
        item_id UUID NOT NULL,
        location_id UUID NOT NULL,
        required_qty NUMERIC NOT NULL,
        closing_id UUID
    ) ON COMMIT DROP;

    SELECT EXISTS (
        SELECT 1
        FROM public.stock_movements sm
        WHERE sm.reference_id = p_purchase_id
          AND sm.reference_type = 'purchase_header'
          AND sm.movement_type = 'purchase'
    ) INTO v_has_movs;

    IF v_has_movs THEN
        INSERT INTO tmp_cancel_req (item_id, location_id, required_qty, closing_id)
        SELECT sm.item_id,
               COALESCE(sm.destination_location_id, v_target_loc),
               SUM(sm.quantity),
               NULL::uuid
        FROM public.stock_movements sm
        WHERE sm.reference_id = p_purchase_id
          AND sm.reference_type = 'purchase_header'
          AND sm.movement_type = 'purchase'
        GROUP BY sm.item_id, COALESCE(sm.destination_location_id, v_target_loc);
    ELSE
        INSERT INTO tmp_cancel_req (item_id, location_id, required_qty, closing_id)
        SELECT pl.item_id,
               v_target_loc,
               SUM(pl.quantity),
               NULL::uuid
        FROM public.purchase_lines pl
        WHERE pl.purchase_id = p_purchase_id
        GROUP BY pl.item_id;
    END IF;

    PERFORM ii.id
    FROM public.inventory_items ii
    WHERE ii.id IN (SELECT DISTINCT item_id FROM tmp_cancel_req)
    ORDER BY ii.id
    FOR UPDATE;

    UPDATE tmp_cancel_req t
    SET closing_id = public.find_earliest_finalized_closing(t.item_id, t.location_id, v_eff_date);

    -- Pre-validation ONLY for Case B (open / post-closing items)
    FOR r IN
        SELECT t.*, COALESCE(ils.quantity, 0) AS avail_stock
        FROM tmp_cancel_req t
        LEFT JOIN public.item_location_stocks ils
          ON ils.item_id = t.item_id AND ils.location_id = t.location_id
        WHERE t.closing_id IS NULL
        ORDER BY t.item_id, t.location_id
    LOOP
        IF r.avail_stock < r.required_qty THEN
            SELECT ii.name, u.symbol INTO v_item_name, v_item_sym
            FROM public.inventory_items ii
            LEFT JOIN public.units u ON u.id = ii.unit_id
            WHERE ii.id = r.item_id;
            SELECT name INTO v_loc_name FROM public.inventory_locations WHERE id = r.location_id;
            RAISE EXCEPTION 'Cannot cancel purchase invoice %: Insufficient stock for item "%" at location "%". Required to reverse: %, Available: %',
                v_header.purchase_number,
                COALESCE(v_item_name, r.item_id::text),
                COALESCE(v_loc_name, r.location_id::text),
                public.format_qty_with_bulk_unit(r.required_qty, v_item_sym),
                public.format_qty_with_bulk_unit(r.avail_stock, v_item_sym);
        END IF;
    END LOOP;

    UPDATE public.purchase_headers
    SET status = 'cancelled',
        cancelled_at = now(),
        cancelled_reason = p_reason,
        updated_at = now()
    WHERE id = p_purchase_id;

    -- Deduct live stock ONLY for Case B (open / post-closing)
    FOR r IN SELECT * FROM tmp_cancel_req WHERE closing_id IS NULL LOOP
        UPDATE public.item_location_stocks
        SET quantity = quantity - r.required_qty,
            updated_at = now()
        WHERE item_id = r.item_id AND location_id = r.location_id;
    END LOOP;

    -- Record offsetting purchase_cancellation movements for each line
    FOR v_line IN
        SELECT pl.*
        FROM public.purchase_lines pl
        WHERE pl.purchase_id = p_purchase_id
        ORDER BY pl.sort_order, pl.id
    LOOP
        v_lines_count := v_lines_count + 1;

        SELECT destination_location_id INTO v_line_loc
        FROM public.stock_movements
        WHERE reference_id = p_purchase_id
          AND reference_type = 'purchase_header'
          AND item_id = v_line.item_id
          AND movement_type = 'purchase'
        ORDER BY created_at DESC
        LIMIT 1;

        v_line_loc := COALESCE(v_line_loc, v_target_loc);
        SELECT group_id INTO v_group_id FROM public.inventory_items WHERE id = v_line.item_id;

        INSERT INTO public.stock_movements (
            business_date, item_id, group_id, movement_type, quantity, unit_cost, total_value,
            source_location_id, destination_location_id, purpose,
            reference_id, reference_type, notes, created_by
        ) VALUES (
            CURRENT_DATE, v_line.item_id, v_group_id, 'adjustment_dec', v_line.quantity, v_line.rate, ROUND(v_line.quantity * v_line.rate, 2),
            v_line_loc, NULL, 'Purchase Cancellation Reversal',
            p_purchase_id, 'purchase_cancellation', p_reason, p_cancelled_by
        );
    END LOOP;

    -- Reconcile Case A closing ledger adjustments BEFORE WAC recalculation
    FOR r IN
        SELECT DISTINCT closing_id, item_id
        FROM tmp_cancel_req
        WHERE closing_id IS NOT NULL
        ORDER BY closing_id, item_id
    LOOP
        PERFORM public.reconcile_closing_count_item(r.closing_id, r.item_id, p_cancelled_by, 'ledger_only');
    END LOOP;

    -- Recalculate WAC & vendor memory ONCE per distinct affected item
    FOR r IN SELECT DISTINCT item_id FROM tmp_cancel_req ORDER BY item_id LOOP
        PERFORM public.recalculate_item_wac(r.item_id);
        PERFORM public.recompute_vendor_item_memory(v_header.vendor_id, r.item_id);
    END LOOP;

    -- Refresh Case A closing valuation & snapshot with updated WAC
    FOR r IN
        SELECT DISTINCT closing_id, item_id
        FROM tmp_cancel_req
        WHERE closing_id IS NOT NULL
        ORDER BY closing_id, item_id
    LOOP
        PERFORM public.reconcile_closing_count_item(r.closing_id, r.item_id, p_cancelled_by, 'valuation_only');
    END LOOP;

    RETURN jsonb_build_object(
        'success', true,
        'purchase_id', p_purchase_id,
        'purchase_number', v_header.purchase_number,
        'reversed_lines', v_lines_count,
        'status', 'cancelled'
    );
END;
$function$;

-- 8. Closing-Aware delete_purchase_invoice
CREATE OR REPLACE FUNCTION public.delete_purchase_invoice(
    p_purchase_id uuid,
    p_deleted_by uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_header RECORD;
    v_eff_date DATE;
    v_target_loc UUID;
    v_item_name TEXT;
    v_item_sym TEXT;
    v_loc_name TEXT;
    v_has_movs BOOLEAN := false;
    r RECORD;
BEGIN
    SELECT * INTO v_header
    FROM public.purchase_headers
    WHERE id = p_purchase_id
    FOR UPDATE;

    IF v_header IS NULL THEN
        RAISE EXCEPTION 'Purchase invoice % not found', p_purchase_id;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.vendor_payment_allocations
        WHERE purchase_id = p_purchase_id AND amount_allocated > 0
    ) THEN
        RAISE EXCEPTION 'Cannot delete purchase invoice %: payments have been allocated to this invoice. Please delete or unlink the payment first.', v_header.purchase_number;
    END IF;

    SELECT id INTO v_target_loc
    FROM public.inventory_locations
    WHERE code = 'STORE' OR name ILIKE '%central store%'
    LIMIT 1;

    LOCK TABLE public.stock_movements, public.item_location_stocks IN SHARE ROW EXCLUSIVE MODE;

    v_eff_date := COALESCE(v_header.purchase_date, v_header.business_date);

    DROP TABLE IF EXISTS pg_temp.tmp_del_items;
    DROP TABLE IF EXISTS pg_temp.tmp_del_loc_req;

    CREATE TEMP TABLE tmp_del_items ON COMMIT DROP AS
    SELECT DISTINCT item_id FROM public.purchase_lines WHERE purchase_id = p_purchase_id;

    PERFORM ii.id
    FROM public.inventory_items ii
    WHERE ii.id IN (SELECT item_id FROM tmp_del_items)
    ORDER BY ii.id
    FOR UPDATE;

    CREATE TEMP TABLE tmp_del_loc_req (
        item_id UUID NOT NULL,
        location_id UUID NOT NULL,
        required_qty NUMERIC NOT NULL,
        closing_id UUID
    ) ON COMMIT DROP;

    IF COALESCE(v_header.status, 'approved') != 'cancelled' THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.stock_movements sm
            WHERE sm.reference_id = p_purchase_id
              AND sm.reference_type = 'purchase_header'
              AND sm.movement_type = 'purchase'
        ) INTO v_has_movs;

        IF v_has_movs THEN
            INSERT INTO tmp_del_loc_req (item_id, location_id, required_qty, closing_id)
            SELECT sm.item_id,
                   COALESCE(sm.destination_location_id, v_target_loc),
                   SUM(sm.quantity),
                   NULL::uuid
            FROM public.stock_movements sm
            WHERE sm.reference_id = p_purchase_id
              AND sm.reference_type = 'purchase_header'
              AND sm.movement_type = 'purchase'
            GROUP BY sm.item_id, COALESCE(sm.destination_location_id, v_target_loc);
        ELSE
            INSERT INTO tmp_del_loc_req (item_id, location_id, required_qty, closing_id)
            SELECT pl.item_id,
                   v_target_loc,
                   SUM(pl.quantity),
                   NULL::uuid
            FROM public.purchase_lines pl
            WHERE pl.purchase_id = p_purchase_id
            GROUP BY pl.item_id;
        END IF;

        UPDATE tmp_del_loc_req t
        SET closing_id = public.find_earliest_finalized_closing(t.item_id, t.location_id, v_eff_date);

        FOR r IN
            SELECT t.*, COALESCE(ils.quantity, 0) AS avail_stock
            FROM tmp_del_loc_req t
            LEFT JOIN public.item_location_stocks ils
              ON ils.item_id = t.item_id AND ils.location_id = t.location_id
            WHERE t.closing_id IS NULL
            ORDER BY t.item_id, t.location_id
        LOOP
            IF r.avail_stock < r.required_qty THEN
                SELECT ii.name, u.symbol INTO v_item_name, v_item_sym
                FROM public.inventory_items ii
                LEFT JOIN public.units u ON u.id = ii.unit_id
                WHERE ii.id = r.item_id;
                SELECT name INTO v_loc_name FROM public.inventory_locations WHERE id = r.location_id;
                RAISE EXCEPTION 'Cannot delete purchase invoice %: Insufficient stock for item "%" at location "%" (Available: %, Required: %)',
                    v_header.purchase_number,
                    COALESCE(v_item_name, r.item_id::text),
                    COALESCE(v_loc_name, r.location_id::text),
                    public.format_qty_with_bulk_unit(r.avail_stock, v_item_sym),
                    public.format_qty_with_bulk_unit(r.required_qty, v_item_sym);
            END IF;
        END LOOP;

        FOR r IN SELECT * FROM tmp_del_loc_req WHERE closing_id IS NULL LOOP
            UPDATE public.item_location_stocks
            SET quantity = quantity - r.required_qty,
                updated_at = now()
            WHERE item_id = r.item_id AND location_id = r.location_id;
        END LOOP;
    END IF;

    DELETE FROM public.stock_movements
    WHERE reference_id = p_purchase_id
      AND (reference_type = 'purchase_header' OR reference_type = 'purchase_cancellation');

    DELETE FROM public.vendor_payment_allocations WHERE purchase_id = p_purchase_id;
    DELETE FROM public.purchase_lines WHERE purchase_id = p_purchase_id;
    DELETE FROM public.purchase_headers WHERE id = p_purchase_id;

    FOR r IN
        SELECT DISTINCT closing_id, item_id
        FROM tmp_del_loc_req
        WHERE closing_id IS NOT NULL
        ORDER BY closing_id, item_id
    LOOP
        PERFORM public.reconcile_closing_count_item(r.closing_id, r.item_id, p_deleted_by, 'ledger_only');
    END LOOP;

    FOR r IN SELECT item_id FROM tmp_del_items ORDER BY item_id LOOP
        PERFORM public.recalculate_item_wac(r.item_id);
        PERFORM public.recompute_vendor_item_memory(v_header.vendor_id, r.item_id);
    END LOOP;

    FOR r IN
        SELECT DISTINCT closing_id, item_id
        FROM tmp_del_loc_req
        WHERE closing_id IS NOT NULL
        ORDER BY closing_id, item_id
    LOOP
        PERFORM public.reconcile_closing_count_item(r.closing_id, r.item_id, p_deleted_by, 'valuation_only');
    END LOOP;

    RETURN jsonb_build_object(
        'success', true,
        'purchase_number', v_header.purchase_number
    );
END;
$function$;

-- 9. Job B & C: Fix month_end_count so finalization recalculates from live eligible stock_movements
--    up to count.business_date, excludes any prior adjustment for this count, preserves physical_quantity,
--    and calls recalculate_item_wac for finalized items.
CREATE OR REPLACE FUNCTION public.month_end_count(p_action text, p_args jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  h inventory_counts%rowtype;
  loc uuid := (p_args->>'location')::uuid;
  cls text := p_args->>'class';
  day date := (p_args->>'date')::date;
  period date := date_trunc('month',day)::date;
  item text := p_args->>'item';
  req uuid := (p_args->>'request')::uuid;
  qty numeric;
  scope jsonb;
  review jsonb;
  line record;
  stamp text;
  variance_count integer;
  variance_value numeric;
  missing jsonb;
  positive_count integer;
  counted_count integer;
  total_count integer;
  uncounted_zero_count integer;
  chosen_factor numeric;
  unit_conflicts jsonb := '[]'::jsonb;
  reconciled boolean := false;
  rec record;
  conv_factor numeric;
  item_unit_id uuid;
begin
  if not coalesce(public.has_permission('inventory.count'), false) then
    raise exception 'count_forbidden';
  end if;

  if p_action = 'start' then
    if day is null or cls is null or cls not in ('CONSUMABLES','All','Food Raw Material','Non-Food Consumable','Physical Asset','Uniform') then
      raise exception 'count_scope';
    end if;
    if loc is not null and not exists(select 1 from inventory_locations where id=loc and is_active) then
      raise exception 'count_location';
    end if;
    select jsonb_object_agg(item_id::text, unit_id) into scope
    from inventory_current_position where is_active and
      (cls='All' or inventory_class=cls or
       (cls='CONSUMABLES' and inventory_class in ('Food Raw Material','Non-Food Consumable')));
    if scope is null then raise exception 'count_empty'; end if;
    day := (period + interval '1 month - 1 day')::date;
    insert into inventory_counts(closing_measured_on,business_date,count_type,status,created_by,closing_period,closing_location,
      closing_class,closing_scope,closing_totals,closing_requests,closing_saved_at)
    values(coalesce((p_args->>'measured')::date,(now() at time zone 'Asia/Kolkata')::date),day,'Month-End Physical Verification','draft',auth.uid(),period,loc,cls,scope,'{}','{}',now())
    on conflict do nothing;
    select * into strict h from inventory_counts where closing_period=period
      and closing_location is not distinct from loc and closing_class=cls;
  else
    select * into h from inventory_counts where id=(p_args->>'id')::uuid and closing_period is not null for update;
    if not found then
      if p_action='discard' then return 'null'::jsonb; end if;
      raise exception 'count_missing';
    end if;

    if p_action='history' and h.status='approved' then
      return (select jsonb_agg(to_jsonb(r) order by r.name,r.sku)
        from month_end_consumption r where r.count_id=h.id);
    end if;

    if h.status='approved' then
      if p_action <> 'submit' then raise exception 'count_closed'; end if;
    elsif p_action in ('add','replace','remove','discard','submit') and req is null then
      raise exception 'count_request';
    elsif req = any(h.closing_requests) then
      null;
    elsif p_action in ('replace','remove','discard','submit') and
        (p_args->>'version')::integer is distinct from cardinality(h.closing_requests) then
      raise exception 'count_changed';
    elsif p_action='discard' then
      delete from inventory_counts where id=h.id and status='draft';
      return 'null'::jsonb;
    elsif p_action in ('add','replace','remove') then
      if item is null or not (h.closing_scope ? item) then raise exception 'count_scope'; end if;
      if p_action='remove' then
        h.closing_totals := h.closing_totals - item;
      else
        if coalesce(p_args->>'quantity','') !~ '^[0-9]+([.][0-9]+)?$' or
           coalesce(p_args->>'factor','') !~ '^[0-9]+([.][0-9]+)?([eE][+-]?[0-9]+)?$' then
          raise exception 'count_quantity';
        end if;
        if p_args->>'unit' is not null then
          chosen_factor := month_end_unit_factor(item::uuid,(p_args->>'unit')::uuid);
        else
          select f into chosen_factor from (
            select month_end_unit_factor(item::uuid,u.id) as f from units u
            union all select pack_size_in_base_units from item_packaging_units where inventory_item_id=item::uuid and is_active
          ) options where abs(f-(p_args->>'factor')::numeric)<=abs(f)*0.000000000001 limit 1;
        end if;
        if chosen_factor is null or chosen_factor<=0 or abs(chosen_factor-(p_args->>'factor')::numeric)>chosen_factor*0.000000000001 then
          raise exception 'count_quantity';
        end if;
        qty := (p_args->>'quantity')::numeric * chosen_factor;
        if (p_args->>'factor')::numeric <= 0 then raise exception 'count_quantity'; end if;
        if p_action='add' then qty := qty + coalesce((h.closing_totals->>item)::numeric,0); end if;
        if qty >= 1000000000 then raise exception 'count_quantity'; end if;
        h.closing_totals := jsonb_set(h.closing_totals,array[item],to_jsonb(trim_scale(qty)::text));
        select unit_id into item_unit_id from inventory_items where id=item::uuid;
        if item_unit_id is not null and item_unit_id::text is distinct from (h.closing_scope->>item) then
          h.closing_scope := jsonb_set(h.closing_scope, array[item], to_jsonb(item_unit_id::text));
        end if;
      end if;
      update inventory_counts set closing_scope=h.closing_scope, closing_totals=h.closing_totals,
        closing_saved_at=clock_timestamp(), closing_requests=array_append(closing_requests,req)
        where id=h.id returning * into h;
    elsif p_action in ('get','review','submit') then
      for rec in
        select s.k as item_id, s.v as old_unit_id, i.unit_id as new_unit_id,
          i.name, i.name_hi, i.item_code as sku,
          u_old.symbol as old_symbol, u_new.symbol as new_symbol,
          (h.closing_totals ? s.k) as is_counted,
          (h.closing_totals->>s.k) as counted_qty
        from jsonb_each_text(h.closing_scope) as s(k, v)
        join inventory_items i on i.id::text = s.k and i.is_active
        left join units u_old on u_old.id::text = s.v
        left join units u_new on u_new.id = i.unit_id
        where i.unit_id::text is distinct from s.v
        order by i.name
      loop
        if not rec.is_counted then
          h.closing_scope := jsonb_set(h.closing_scope, array[rec.item_id], to_jsonb(rec.new_unit_id::text));
          reconciled := true;
        else
          conv_factor := month_end_standard_factor(rec.old_symbol, rec.new_symbol);
          if conv_factor is not null and conv_factor > 0 then
            h.closing_totals := jsonb_set(h.closing_totals, array[rec.item_id],
              to_jsonb(trim_scale(rec.counted_qty::numeric * conv_factor)::text));
            h.closing_scope := jsonb_set(h.closing_scope, array[rec.item_id], to_jsonb(rec.new_unit_id::text));
            reconciled := true;
          else
            unit_conflicts := unit_conflicts || jsonb_build_array(jsonb_build_object(
              'id', rec.item_id,
              'name', rec.name,
              'name_hi', rec.name_hi,
              'sku', rec.sku,
              'old_unit_id', rec.old_unit_id,
              'old_symbol', coalesce(rec.old_symbol, ''),
              'new_unit_id', rec.new_unit_id,
              'new_symbol', coalesce(rec.new_symbol, ''),
              'qty', rec.counted_qty
            ));
          end if;
        end if;
      end loop;

      if reconciled then
        update inventory_counts set closing_scope=h.closing_scope, closing_totals=h.closing_totals
          where id=h.id returning * into h;
      end if;

      if p_action in ('review','submit') then
        if jsonb_array_length(unit_conflicts) > 0 then
          if p_action = 'review' then
            return jsonb_build_object('status','unit_conflicts','unit_conflicts',unit_conflicts);
          end if;
          raise exception 'count_scope_changed';
        end if;

        if h.closing_location is not null and not exists(select 1 from inventory_locations where id=h.closing_location and is_active) then
          raise exception 'count_location';
        end if;
        if p_action='submit' then
          lock table stock_movements, item_location_stocks in share row exclusive mode;
          perform i.id from inventory_items i where h.closing_scope ? i.id::text and i.is_active order by i.id for update;
          -- Remove any orphaned adjustments belonging to this draft count before recalculating live ledger expected
          delete from stock_movements where reference_type = 'inventory_counts' and reference_id = h.id;
        end if;

        -- Always compute live expected / ledger_expected from eligible stock_movements up to h.business_date
        -- (never trusting any stale draft closing_snapshot)
        select coalesce(jsonb_agg(to_jsonb(r) order by r.item_id), '[]'::jsonb) into review from (
          with prior as (
            select distinct on (ci.item_id) ci.item_id, c.business_date, ci.physical_quantity
            from inventory_counts c join inventory_count_items ci on ci.count_id = c.id
            where c.status = 'approved' and c.closing_period is not null and c.business_date < h.closing_period
              and c.closing_location is not distinct from h.closing_location
              and c.id <> h.id
            order by ci.item_id, c.business_date desc, c.approved_at desc nulls last
          ),
          dated as (
            select m.*, coalesce(ph.purchase_date, m.business_date) as effective_day
            from stock_movements m
            left join purchase_headers ph on m.reference_type = 'purchase_header' and m.reference_id = ph.id
            where m.reference_type is distinct from 'purchase_cancellation'
              and coalesce(ph.status, 'approved') not in ('cancelled', 'draft')
              and (m.reference_type is distinct from 'inventory_counts' or m.reference_id is distinct from h.id)
          ),
          mov_signed as (
            select m.item_id, m.effective_day, m.movement_type,
              case when m.movement_type in ('count_adjustment', 'physical_count_adjustment') then
                case when h.closing_location is null or h.closing_location = coalesce(m.destination_location_id, m.source_location_id) then m.quantity else 0 end
              else
                case when (h.closing_location is null or h.closing_location = m.destination_location_id)
                      and m.movement_type in ('purchase', 'opening', 'adjustment_inc', 'transfer', 'return')
                      and (m.destination_location_id is not null or m.movement_type in ('purchase', 'opening', 'adjustment_inc'))
                     then abs(m.quantity) else 0 end
                - case when (h.closing_location is null or h.closing_location = m.source_location_id)
                        and m.movement_type in ('transfer', 'issue', 'consumption_issue', 'sale', 'consumption', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss', 'adjustment_dec', 'return')
                        and (m.source_location_id is not null or m.movement_type not in ('transfer', 'return'))
                       then abs(m.quantity) else 0 end
              end as delta
            from dated m
            where m.effective_day <= h.business_date
          ),
          site_anchor as (
            select distinct on (ci.item_id, c.closing_location) ci.item_id, c.closing_location, c.business_date, ci.physical_quantity
            from inventory_counts c join inventory_count_items ci on ci.count_id = c.id
            where h.closing_location is null and c.closing_location is not null and c.status = 'approved'
              and c.business_date < h.closing_period and c.id <> h.id
            order by ci.item_id, c.closing_location, c.business_date desc, c.approved_at desc nulls last
          ),
          site_dates as (
            select distinct closing_location, business_date from site_anchor
          ),
          site_ledger as (
            select d.closing_location, d.business_date, m.item_id, m.change
            from site_dates d
            cross join lateral month_end_movements(d.closing_location, '-infinity'::date, d.business_date) m
          ),
          site_correction as (
            select a.item_id, sum(a.physical_quantity - coalesce(sl.change, 0)) as correction
            from site_anchor a
            left join site_ledger sl using (closing_location, business_date, item_id)
            group by a.item_id
          ),
          item_movs as (
            select
              i.id as item_id,
              coalesce(sum(ms.delta) filter (where ms.effective_day < h.closing_period), 0) as ledger_open,
              coalesce(sum(ms.delta) filter (where ms.effective_day >= h.closing_period and ms.effective_day <= h.business_date), 0) as curr_delta,
              coalesce(sum(ms.delta) filter (where ms.movement_type = 'opening' and ms.effective_day = h.closing_period), 0) as first_open,
              coalesce(sum(ms.delta) filter (where p.item_id is not null and ms.effective_day > p.business_date and ms.effective_day < h.closing_period), 0) as since_prior_before_period
            from inventory_items i
            left join prior p on p.item_id = i.id
            left join mov_signed ms on ms.item_id = i.id
            where h.closing_scope ? i.id::text and i.is_active
            group by i.id
          ),
          balances as (
            select
              im.item_id,
              coalesce(p.physical_quantity + im.since_prior_before_period, im.ledger_open + coalesce(sc.correction, 0)) as carried,
              im.ledger_open,
              im.curr_delta,
              im.first_open
            from item_movs im
            left join prior p on p.item_id = im.item_id
            left join site_correction sc on sc.item_id = im.item_id
          )
          select i.id as item_id, i.item_code as sku, i.name, i.name_hi, i.unit_id, u.symbol,
            coalesce(ic.name,'') as category, coalesce(ic.name_hi,'') as category_hi,
            i.closing_unit_scale as scale, i.current_weighted_average_cost as wac_cost,
            (b.carried + b.first_open) as opening,
            (b.carried + b.curr_delta) as expected,
            (b.ledger_open + b.curr_delta) as ledger_expected,
            h.closing_totals ? i.id::text as entered,
            coalesce((h.closing_totals->>i.id::text)::numeric, 0) as physical
          from balances b
          join inventory_items i on i.id = b.item_id
          join units u on u.id = i.unit_id
          left join inventory_categories ic on ic.id = i.category_id
          where h.closing_scope ? i.id::text and i.is_active
        ) r;

        stamp := md5(review::text);
        select count(*) filter(where delta<>0), coalesce(sum(round(delta*cost,2)),0)
          into variance_count, variance_value from (
            select round((x->>'physical')::numeric-coalesce((x->>'expected')::numeric,0),3) delta,
              coalesce((x->>'wac_cost')::numeric,0) cost from jsonb_array_elements(review) x
          ) v;

        select coalesce(jsonb_agg(jsonb_build_object(
          'id', x->>'item_id',
          'name', x->>'name',
          'name_hi', x->>'name_hi',
          'sku', x->>'sku',
          'category', x->>'category',
          'category_hi', x->>'category_hi',
          'unit_symbol', x->>'symbol',
          'expected', (x->>'expected')::numeric,
          'wac_cost', coalesce((x->>'wac_cost')::numeric,0),
          'value', round((x->>'expected')::numeric * coalesce((x->>'wac_cost')::numeric,0), 2)
        ) order by x->>'name'), '[]'::jsonb)
        into missing
        from jsonb_array_elements(review) x
        where not (x->>'entered')::boolean and (x->>'expected')::numeric > 0;

        select count(*) filter (where (x->>'entered')::boolean),
               count(*),
               count(*) filter (where not (x->>'entered')::boolean and coalesce((x->>'expected')::numeric,0) <= 0)
        into counted_count, total_count, uncounted_zero_count
        from jsonb_array_elements(review) x;

        positive_count := jsonb_array_length(missing);
        if p_action='review' then
          return jsonb_build_object(
            'stamp', stamp,
            'variances', variance_count,
            'value', variance_value,
            'missing', missing,
            'counted_count', counted_count,
            'total_count', total_count,
            'uncounted_zero_count', uncounted_zero_count
          );
        end if;
        if stamp is distinct from p_args->>'stamp' then raise exception 'count_changed'; end if;
        if positive_count>0 and (p_args->'acknowledge_zero') is distinct from 'true'::jsonb then raise exception 'count_acknowledge'; end if;

        delete from inventory_count_items where count_id = h.id;

        for line in select *,round(physical-coalesce(expected,0),3) delta from jsonb_to_recordset(review)
          as r(item_id uuid,expected numeric,ledger_expected numeric,physical numeric,wac_cost numeric) order by item_id loop
          insert into inventory_count_items(count_id,item_id,expected_quantity,physical_quantity,variance_quantity,variance_value)
            values(h.id,line.item_id,coalesce(line.expected,0),line.physical,line.delta,round(line.delta*coalesce(line.wac_cost,0),2));
          if h.closing_location is not null and round(line.physical-line.ledger_expected,3)<>0 then
            if coalesce((select quantity from item_location_stocks where item_id=line.item_id and location_id=h.closing_location),0)
               + round(line.physical-line.ledger_expected,3)<0 then raise exception 'count_later_movements'; end if;
            perform execute_inventory_transaction(p_item_id=>line.item_id,p_business_date=>h.business_date,
              p_movement_type=>'count_adjustment',p_quantity=>round(line.physical-line.ledger_expected,3),p_unit_cost=>coalesce(line.wac_cost,0),
              p_destination_location_id=>h.closing_location,p_purpose=>'Monthly Physical Verification',
              p_reference_id=>h.id,p_reference_type=>'inventory_counts',p_created_by=>auth.uid());
          end if;
        end loop;

        -- Job C: Ensure WAC (and logical_ingredient_groups WAC) is recalculated for all finalized items
        if to_regprocedure('public.recalculate_item_wac(uuid)') is not null then
          for line in select distinct item_id from jsonb_to_recordset(review) as r(item_id uuid) order by item_id loop
            perform public.recalculate_item_wac(line.item_id);
          end loop;

          update inventory_count_items ci
          set variance_value = round(ci.variance_quantity * coalesce(ii.current_weighted_average_cost, 0), 2)
          from inventory_items ii
          where ci.count_id = h.id
            and ii.id = ci.item_id
            and ci.variance_value is distinct from round(ci.variance_quantity * coalesce(ii.current_weighted_average_cost, 0), 2);

          select coalesce(jsonb_agg(
            case when ii.current_weighted_average_cost is distinct from coalesce((x->>'wac_cost')::numeric, 0)
                 then jsonb_set(x, '{wac_cost}', to_jsonb(coalesce(ii.current_weighted_average_cost, 0)))
                 else x end
            order by (x->>'item_id')::uuid
          ), '[]'::jsonb)
          into review
          from jsonb_array_elements(review) x
          join inventory_items ii on ii.id = (x->>'item_id')::uuid;
        end if;

        perform record_inventory_count_verification(
          array(select i.id from inventory_items i where h.closing_totals ? i.id::text
            and (i.last_counted_at is null or (i.last_counted_at at time zone 'Asia/Kolkata')::date
                < coalesce(h.closing_measured_on,h.business_date))),
          case when coalesce(h.closing_measured_on,h.business_date)=(now() at time zone 'Asia/Kolkata')::date then now()
               else coalesce(h.closing_measured_on,h.business_date)::timestamp at time zone 'Asia/Kolkata' end);

        update inventory_counts set status='approved',approved_at=now(),approved_by=auth.uid(),
          closing_saved_at=now(),closing_snapshot=review where id=h.id returning * into h;
        insert into audit_logs(user_id,action,entity_type,entity_id,new_values)
          values(auth.uid(),'CREATE','Physical Count Verification',h.id::text,
          jsonb_build_object('business_date',h.business_date,'location',h.closing_location,
            'adjustments_count',variance_count,'total_variance_value',variance_value));
      end if;
    else
      raise exception 'count_action';
    end if;
  end if;

  return jsonb_build_object('id',h.id,'date',h.business_date,'location',h.closing_location,'class',h.closing_class,
    'status',h.status,'scope',h.closing_scope,'totals',h.closing_totals,'saved',h.closing_saved_at,
    'measured',h.closing_measured_on,'version',cardinality(h.closing_requests),
    'unit_conflicts', unit_conflicts);
end $function$;

-- 10. Job C: Ensure admin_edit_finalized_month_end_count calls recalculate_item_wac (and syncs snapshot/variance)
CREATE OR REPLACE FUNCTION public.admin_edit_finalized_month_end_count(
    p_count_id uuid,
    p_item_id uuid,
    p_quantity numeric,
    p_unit_id uuid,
    p_admin_user_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor uuid;
    v_is_admin boolean := false;
    v_count public.inventory_counts%rowtype;
    v_item public.inventory_items%rowtype;
    v_factor numeric;
    v_qty_current_base numeric;
    v_snap_entry jsonb := NULL;
    v_snap_idx integer := -1;
    v_i integer := 0;
    v_elem jsonb;
    v_snap_scale numeric := 1;
    v_item_scale numeric := 1;
    v_old_physical numeric;
    v_new_physical numeric;
    v_expected numeric;
    v_wac numeric;
    v_wac_current numeric;
    v_new_variance numeric;
    v_new_variance_val numeric;
    v_diff numeric;
    v_diff_current_base numeric;
    v_loc_row_id uuid;
    v_curr_loc_qty numeric;
    v_mov record;
    v_new_mov_qty numeric;
    v_new_snapshot jsonb := '[]'::jsonb;
    v_new_totals jsonb;
    v_unit_symbol text;
    v_ci_expected numeric;
    v_ci_physical numeric;
    v_ci_variance numeric;
BEGIN
    IF auth.uid() IS NOT NULL THEN
        v_actor := auth.uid();
    ELSE
        v_actor := p_admin_user_id;
    END IF;

    IF v_actor IS NULL THEN
        RAISE EXCEPTION 'admin_edit_forbidden';
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.profiles p
        JOIN public.roles r ON r.id = p.role_id
        WHERE p.id = v_actor
          AND COALESCE(p.is_active, true) = true
          AND r.name = 'Admin'
    ) INTO v_is_admin;

    IF NOT v_is_admin THEN
        RAISE EXCEPTION 'admin_edit_forbidden';
    END IF;

    IF p_count_id IS NULL OR p_item_id IS NULL OR p_unit_id IS NULL THEN
        RAISE EXCEPTION 'count_missing';
    END IF;

    IF p_quantity IS NULL OR p_quantity < 0 OR p_quantity >= 1000000000 THEN
        RAISE EXCEPTION 'count_quantity';
    END IF;

    LOCK TABLE public.stock_movements, public.item_location_stocks IN SHARE ROW EXCLUSIVE MODE;

    SELECT * INTO v_count
    FROM public.inventory_counts
    WHERE id = p_count_id
      AND closing_period IS NOT NULL
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'count_missing';
    END IF;

    IF v_count.status <> 'approved' OR v_count.closing_snapshot IS NULL THEN
        RAISE EXCEPTION 'count_not_finalized';
    END IF;

    SELECT * INTO v_item
    FROM public.inventory_items
    WHERE id = p_item_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'count_scope';
    END IF;

    v_factor := public.month_end_unit_factor(p_item_id, p_unit_id);
    IF v_factor IS NULL OR v_factor <= 0 THEN
        RAISE EXCEPTION 'count_quantity';
    END IF;

    SELECT symbol INTO v_unit_symbol FROM public.units WHERE id = p_unit_id;
    IF v_unit_symbol IS NULL THEN
        SELECT pack_unit_name INTO v_unit_symbol
        FROM public.item_packaging_units
        WHERE id = p_unit_id AND inventory_item_id = p_item_id;
    END IF;

    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_count.closing_snapshot) LOOP
        IF (v_elem->>'item_id')::uuid = p_item_id THEN
            v_snap_entry := v_elem;
            v_snap_idx := v_i;
            EXIT;
        END IF;
        v_i := v_i + 1;
    END LOOP;

    IF v_snap_entry IS NULL THEN
        RAISE EXCEPTION 'count_scope';
    END IF;

    v_snap_scale := COALESCE(NULLIF((v_snap_entry->>'scale')::numeric, 0), 1);
    v_item_scale := COALESCE(NULLIF(v_item.closing_unit_scale, 0), 1);

    v_qty_current_base := p_quantity * v_factor;
    v_new_physical := round(v_qty_current_base * v_snap_scale / v_item_scale, 3);
    IF v_new_physical < 0 OR v_new_physical >= 1000000000 THEN
        RAISE EXCEPTION 'count_quantity';
    END IF;

    v_old_physical := COALESCE((v_snap_entry->>'physical')::numeric, (v_count.closing_totals->>p_item_id::text)::numeric, 0);
    v_expected := COALESCE((v_snap_entry->>'expected')::numeric, 0);
    v_wac_current := COALESCE(v_item.current_weighted_average_cost, 0);
    v_wac := COALESCE(NULLIF((v_snap_entry->>'wac_cost')::numeric, 0), round(v_wac_current * v_item_scale / v_snap_scale, 6), 0);

    v_new_variance := round(v_new_physical - v_expected, 3);
    v_new_variance_val := round(v_new_variance * v_wac, 2);

    v_diff := round(v_new_physical - v_old_physical, 3);
    v_diff_current_base := round(v_qty_current_base - (v_old_physical * v_item_scale / v_snap_scale), 3);

    IF v_count.closing_location IS NOT NULL AND v_diff_current_base <> 0 THEN
        SELECT id, COALESCE(quantity, 0) INTO v_loc_row_id, v_curr_loc_qty
        FROM public.item_location_stocks
        WHERE item_id = p_item_id
          AND location_id = v_count.closing_location
        FOR UPDATE;

        IF FOUND THEN
            IF v_curr_loc_qty + v_diff_current_base < 0 THEN
                RAISE EXCEPTION 'count_later_movements';
            END IF;
            UPDATE public.item_location_stocks
            SET quantity = quantity + v_diff_current_base,
                updated_at = now()
            WHERE id = v_loc_row_id;
        ELSE
            IF v_diff_current_base < 0 THEN
                RAISE EXCEPTION 'count_later_movements';
            END IF;
            INSERT INTO public.item_location_stocks (item_id, location_id, quantity, updated_at)
            VALUES (p_item_id, v_count.closing_location, v_diff_current_base, now());
        END IF;

        SELECT id, quantity, unit_cost INTO v_mov
        FROM public.stock_movements
        WHERE reference_type = 'inventory_counts'
          AND reference_id = p_count_id
          AND item_id = p_item_id
          AND movement_type = 'count_adjustment'
        ORDER BY created_at ASC
        LIMIT 1
        FOR UPDATE;

        IF FOUND THEN
            v_new_mov_qty := round(v_mov.quantity + v_diff_current_base, 3);
            IF v_new_mov_qty = 0 THEN
                DELETE FROM public.stock_movements WHERE id = v_mov.id;
            ELSE
                UPDATE public.stock_movements
                SET quantity = v_new_mov_qty,
                    total_value = round(abs(v_new_mov_qty) * COALESCE(NULLIF(v_mov.unit_cost, 0), v_wac_current, 0), 2)
                WHERE id = v_mov.id;
            END IF;
        ELSE
            INSERT INTO public.stock_movements (
                business_date, item_id, group_id, movement_type, quantity, unit_cost, total_value,
                destination_location_id, purpose, reference_id, reference_type, notes, created_by
            ) VALUES (
                v_count.business_date, p_item_id, v_item.group_id, 'count_adjustment',
                v_diff_current_base, COALESCE(v_wac_current, 0), round(abs(v_diff_current_base) * COALESCE(v_wac_current, 0), 2),
                v_count.closing_location, 'Monthly Physical Verification',
                p_count_id, 'inventory_counts',
                'Admin count correction: ' || trim_scale(p_quantity) || ' ' || COALESCE(v_unit_symbol, ''),
                v_actor
            );
        END IF;
    END IF;

    -- Recalculate WAC (and sync current_stock + logical_ingredient_groups WAC) without modifying item_location_stocks
    v_wac_current := COALESCE(public.recalculate_item_wac(p_item_id), 0);
    v_wac := round(v_wac_current * v_item_scale / v_snap_scale, 6);
    v_new_variance_val := round(v_new_variance * v_wac, 2);

    v_snap_entry := jsonb_set(v_snap_entry, '{physical}', to_jsonb(v_new_physical));
    v_snap_entry := jsonb_set(v_snap_entry, '{entered}', 'true'::jsonb);
    v_snap_entry := jsonb_set(v_snap_entry, '{wac_cost}', to_jsonb(v_wac));

    v_i := 0;
    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_count.closing_snapshot) LOOP
        IF v_i = v_snap_idx THEN
            v_new_snapshot := v_new_snapshot || jsonb_build_array(v_snap_entry);
        ELSE
            v_new_snapshot := v_new_snapshot || jsonb_build_array(v_elem);
        END IF;
        v_i := v_i + 1;
    END LOOP;

    v_new_totals := jsonb_set(
        COALESCE(v_count.closing_totals, '{}'::jsonb),
        ARRAY[p_item_id::text],
        to_jsonb(trim_scale(v_new_physical)::text)
    );

    UPDATE public.inventory_counts
    SET closing_totals = v_new_totals,
        closing_snapshot = v_new_snapshot,
        closing_saved_at = now()
    WHERE id = p_count_id;

    v_ci_expected := round(v_expected * v_item_scale / v_snap_scale, 3);
    v_ci_physical := round(v_qty_current_base, 3);
    v_ci_variance := round(v_ci_physical - v_ci_expected, 3);

    UPDATE public.inventory_count_items
    SET expected_quantity = v_ci_expected,
        physical_quantity = v_ci_physical,
        variance_quantity = v_ci_variance,
        variance_value = v_new_variance_val
    WHERE count_id = p_count_id
      AND item_id = p_item_id;

    IF NOT FOUND THEN
        INSERT INTO public.inventory_count_items (
            count_id, item_id, expected_quantity, physical_quantity, variance_quantity, variance_value
        ) VALUES (
            p_count_id, p_item_id, v_ci_expected, v_ci_physical, v_ci_variance, v_new_variance_val
        );
    END IF;

    INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_values, new_values)
    VALUES (
        v_actor,
        'UPDATE',
        'Physical Count Verification',
        p_count_id::text,
        jsonb_build_object(
            'item_id', p_item_id,
            'sku', v_item.item_code,
            'physical_quantity', v_old_physical
        ),
        jsonb_build_object(
            'item_id', p_item_id,
            'sku', v_item.item_code,
            'physical_quantity', v_new_physical,
            'entered_quantity', p_quantity,
            'entered_unit', COALESCE(v_unit_symbol, p_unit_id::text),
            'variance_quantity', v_new_variance,
            'stock_delta', v_diff_current_base,
            'wac_after', v_wac_current
        )
    );

    RETURN jsonb_build_object(
        'success', true,
        'count_id', p_count_id,
        'item_id', p_item_id,
        'old_physical', v_old_physical,
        'new_physical', v_new_physical,
        'variance_quantity', v_new_variance,
        'stock_delta', v_diff_current_base,
        'wac_after', v_wac_current
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.find_earliest_finalized_closing(uuid, uuid, date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.find_earliest_finalized_closing(uuid, uuid, date) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.reconcile_closing_count_item(uuid, uuid, uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reconcile_closing_count_item(uuid, uuid, uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.recompute_vendor_item_memory(uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.recompute_vendor_item_memory(uuid, uuid) TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.edit_purchase_invoice(uuid, uuid, date, text, text, jsonb, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_purchase_invoice(uuid, text, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_purchase_invoice(uuid, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_edit_finalized_month_end_count(uuid, uuid, numeric, uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.admin_edit_finalized_month_end_count(uuid, uuid, numeric, uuid, uuid) TO authenticated, service_role;
