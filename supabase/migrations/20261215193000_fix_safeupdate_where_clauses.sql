-- ============================================================================
-- Migration: 20261215193000_fix_safeupdate_where_clauses.sql
-- Purpose:   Fix pg-safeupdate ("UPDATE requires a WHERE clause") on pg_temp
--            tables in edit_purchase_invoice, cancel_purchase_invoice, and
--            delete_purchase_invoice so pre-closing invoice edits succeed on
--            live Supabase.
-- ============================================================================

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
    )
    WHERE TRUE;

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
    SET closing_id = public.find_earliest_finalized_closing(t.item_id, t.location_id, v_eff_date)
    WHERE TRUE;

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
        SET closing_id = public.find_earliest_finalized_closing(t.item_id, t.location_id, v_eff_date)
        WHERE TRUE;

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

