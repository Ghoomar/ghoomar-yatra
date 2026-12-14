-- Migration B: One-Time Idempotent Repair of November 2026 Closing Count Drift (fa0a8b56-7073-43f1-849e-c69a33fdca0f)
-- Safe to run multiple times; second execution is a pure no-op.
-- Leaves uncounted items (ITM-438832-519, ITM-TIN-127223-534) and PO-7302802898BB completely untouched.
-- Preserves all existing inventory_count_items.physical_quantity values (including manually corrected counts).

DO $$
DECLARE
    v_count_id CONSTANT UUID := 'fa0a8b56-7073-43f1-849e-c69a33fdca0f';
    v_count public.inventory_counts%rowtype;
    v_item public.inventory_items%rowtype;
    v_ici RECORD;
    v_true_nov_expected NUMERIC;
    v_true_variance NUMERIC;
    v_post_net NUMERIC;
    v_target_loc_qty NUMERIC;
    v_curr_loc_qty NUMERIC;
    v_loc_row_id UUID;
    v_keep_mov_id UUID;
    v_dup_count INTEGER;
    v_curr_mov_qty NUMERIC;
    v_old_wac NUMERIC;
    v_fresh_wac NUMERIC;
    v_new_var_val NUMERIC;
    v_snap_scale NUMERIC;
    v_item_scale NUMERIC;
    v_snap_expected NUMERIC;
    v_snap_wac NUMERIC;
    v_elem JSONB;
    v_new_elem JSONB;
    v_new_snapshot JSONB := '[]'::jsonb;
    v_snap_changed BOOLEAN := false;
    v_item_changed BOOLEAN;
    v_repaired_items INTEGER := 0;
    v_stock_repaired INTEGER := 0;
    v_expected_repaired INTEGER := 0;
    v_wac_repaired INTEGER := 0;
    v_snapshot_repaired INTEGER := 0;
    v_repaired_skus TEXT[] := '{}';
BEGIN
    IF to_regclass('public.inventory_counts') IS NULL THEN
        RETURN;
    END IF;

    LOCK TABLE public.stock_movements, public.item_location_stocks IN SHARE ROW EXCLUSIVE MODE;

    SELECT * INTO v_count
    FROM public.inventory_counts
    WHERE id = v_count_id
    FOR UPDATE;

    IF NOT FOUND OR v_count.status <> 'approved' OR v_count.closing_location IS NULL OR v_count.closing_snapshot IS NULL THEN
        RETURN;
    END IF;

    -- Lock all counted inventory_items deterministically
    PERFORM ii.id
    FROM public.inventory_items ii
    JOIN public.inventory_count_items ici ON ici.item_id = ii.id
    WHERE ici.count_id = v_count_id
    ORDER BY ii.id
    FOR UPDATE;

    -- Sweep all counted items in fa0a8b56-7073-43f1-849e-c69a33fdca0f
    FOR v_ici IN
        SELECT ici.*, ii.item_code, ii.group_id, ii.closing_unit_scale, ii.current_weighted_average_cost, ii.current_stock
        FROM public.inventory_count_items ici
        JOIN public.inventory_items ii ON ii.id = ici.item_id
        WHERE ici.count_id = v_count_id
        ORDER BY ii.item_code, ici.item_id
    LOOP
        v_item_changed := false;
        v_old_wac := COALESCE(v_ici.current_weighted_average_cost, 0);

        -- 1. Compute true_nov_expected from eligible stock_movements up to 2026-11-30 (excluding this count's own adjustment)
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
        INTO v_true_nov_expected
        FROM public.stock_movements sm
        LEFT JOIN public.purchase_headers ph
          ON sm.reference_type = 'purchase_header' AND sm.reference_id = ph.id
        WHERE sm.item_id = v_ici.item_id
          AND COALESCE(sm.reference_type, '') IS DISTINCT FROM 'purchase_cancellation'
          AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
          AND (sm.reference_type IS DISTINCT FROM 'inventory_counts' OR sm.reference_id IS DISTINCT FROM v_count_id)
          AND COALESCE(ph.purchase_date, sm.business_date) <= v_count.business_date;

        v_true_nov_expected := ROUND(v_true_nov_expected, 3);
        v_true_variance := ROUND(v_ici.physical_quantity - v_true_nov_expected, 3);

        -- 2. Reconcile count_adjustment movement in stock_movements (single row or deleted if 0)
        SELECT COUNT(*)
        INTO v_dup_count
        FROM public.stock_movements sm
        WHERE sm.reference_type = 'inventory_counts'
          AND sm.reference_id = v_count_id
          AND sm.item_id = v_ici.item_id
          AND sm.movement_type IN ('count_adjustment', 'physical_count_adjustment');

        IF v_true_variance = 0 THEN
            IF v_dup_count > 0 THEN
                DELETE FROM public.stock_movements
                WHERE reference_type = 'inventory_counts'
                  AND reference_id = v_count_id
                  AND item_id = v_ici.item_id
                  AND movement_type IN ('count_adjustment', 'physical_count_adjustment');
                v_item_changed := true;
            END IF;
        ELSE
            IF v_dup_count = 0 THEN
                INSERT INTO public.stock_movements (
                    business_date, item_id, group_id, movement_type, quantity, unit_cost, total_value,
                    destination_location_id, purpose, reference_id, reference_type, notes
                ) VALUES (
                    v_count.business_date, v_ici.item_id, v_ici.group_id, 'count_adjustment',
                    v_true_variance, v_old_wac, ROUND(ABS(v_true_variance) * v_old_wac, 2),
                    v_count.closing_location, 'Monthly Physical Verification',
                    v_count_id, 'inventory_counts', 'Nov 2026 closing reconciliation repair'
                );
                v_item_changed := true;
            ELSE
                SELECT sm.id, sm.quantity INTO v_keep_mov_id, v_curr_mov_qty
                FROM public.stock_movements sm
                WHERE sm.reference_type = 'inventory_counts'
                  AND sm.reference_id = v_count_id
                  AND sm.item_id = v_ici.item_id
                  AND sm.movement_type IN ('count_adjustment', 'physical_count_adjustment')
                ORDER BY sm.created_at ASC, sm.id ASC
                LIMIT 1
                FOR UPDATE;

                IF v_dup_count > 1 THEN
                    DELETE FROM public.stock_movements
                    WHERE reference_type = 'inventory_counts'
                      AND reference_id = v_count_id
                      AND item_id = v_ici.item_id
                      AND movement_type IN ('count_adjustment', 'physical_count_adjustment')
                      AND id <> v_keep_mov_id;
                    v_item_changed := true;
                END IF;

                IF v_curr_mov_qty IS DISTINCT FROM v_true_variance THEN
                    UPDATE public.stock_movements
                    SET quantity = v_true_variance,
                        business_date = v_count.business_date,
                        group_id = v_ici.group_id,
                        movement_type = 'count_adjustment',
                        source_location_id = NULL,
                        destination_location_id = v_count.closing_location
                    WHERE id = v_keep_mov_id;
                    v_item_changed := true;
                END IF;
            END IF;
        END IF;

        -- 3. Compute post-30-Nov legitimate net movements at closing location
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
        INTO v_post_net
        FROM public.stock_movements sm
        LEFT JOIN public.purchase_headers ph
          ON sm.reference_type = 'purchase_header' AND sm.reference_id = ph.id
        WHERE sm.item_id = v_ici.item_id
          AND COALESCE(sm.reference_type, '') IS DISTINCT FROM 'purchase_cancellation'
          AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
          AND (sm.reference_type IS DISTINCT FROM 'inventory_counts' OR sm.reference_id IS DISTINCT FROM v_count_id)
          AND COALESCE(ph.purchase_date, sm.business_date) > v_count.business_date;

        v_target_loc_qty := ROUND(v_ici.physical_quantity + v_post_net, 3);
        IF v_target_loc_qty < 0 THEN
            RAISE EXCEPTION 'Cannot repair item % (%): target_loc_qty % < 0 (physical %, post_net %)',
                v_ici.item_code, v_ici.item_id, v_target_loc_qty, v_ici.physical_quantity, v_post_net;
        END IF;

        SELECT id, quantity INTO v_loc_row_id, v_curr_loc_qty
        FROM public.item_location_stocks
        WHERE item_id = v_ici.item_id
          AND location_id = v_count.closing_location
        FOR UPDATE;

        IF FOUND THEN
            IF v_curr_loc_qty IS DISTINCT FROM v_target_loc_qty THEN
                UPDATE public.item_location_stocks
                SET quantity = v_target_loc_qty,
                    updated_at = now()
                WHERE id = v_loc_row_id;
                v_stock_repaired := v_stock_repaired + 1;
                v_item_changed := true;
            END IF;
        ELSIF v_target_loc_qty > 0 THEN
            INSERT INTO public.item_location_stocks (item_id, location_id, quantity, updated_at)
            VALUES (v_ici.item_id, v_count.closing_location, v_target_loc_qty, now());
            v_stock_repaired := v_stock_repaired + 1;
            v_item_changed := true;
        END IF;

        -- 4. Re-run recalculate_item_wac (fixes stale WAC, updates current_stock & logical_ingredient_groups WAC)
        v_fresh_wac := COALESCE(public.recalculate_item_wac(v_ici.item_id), 0);
        IF v_fresh_wac IS DISTINCT FROM v_old_wac THEN
            v_wac_repaired := v_wac_repaired + 1;
            v_item_changed := true;
        END IF;

        -- Sync count_adjustment unit_cost/total_value if changed
        IF v_true_variance <> 0 THEN
            UPDATE public.stock_movements
            SET unit_cost = v_fresh_wac,
                total_value = ROUND(ABS(v_true_variance) * v_fresh_wac, 2)
            WHERE reference_type = 'inventory_counts'
              AND reference_id = v_count_id
              AND item_id = v_ici.item_id
              AND movement_type = 'count_adjustment'
              AND (unit_cost IS DISTINCT FROM v_fresh_wac OR total_value IS DISTINCT FROM ROUND(ABS(v_true_variance) * v_fresh_wac, 2));
        END IF;

        -- 5. Update inventory_count_items (strictly preserving physical_quantity)
        v_new_var_val := ROUND(v_true_variance * v_fresh_wac, 2);
        IF v_ici.expected_quantity IS DISTINCT FROM v_true_nov_expected
           OR v_ici.variance_quantity IS DISTINCT FROM v_true_variance
           OR v_ici.variance_value IS DISTINCT FROM v_new_var_val THEN
            IF v_ici.expected_quantity IS DISTINCT FROM v_true_nov_expected THEN
                v_expected_repaired := v_expected_repaired + 1;
            END IF;
            UPDATE public.inventory_count_items
            SET expected_quantity = v_true_nov_expected,
                variance_quantity = v_true_variance,
                variance_value = v_new_var_val
            WHERE count_id = v_count_id
              AND item_id = v_ici.item_id;
            v_item_changed := true;
        END IF;

        IF v_item_changed THEN
            v_repaired_items := v_repaired_items + 1;
            IF v_ici.item_code IS NOT NULL THEN
                v_repaired_skus := array_append(v_repaired_skus, v_ici.item_code);
            END IF;
        END IF;
    END LOOP;

    -- 6. Rebuild closing_snapshot updating ONLY expected, ledger_expected, and wac_cost (preserving physical and all other JSON fields)
    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_count.closing_snapshot) LOOP
        SELECT ici.expected_quantity, ii.closing_unit_scale, ii.current_weighted_average_cost
        INTO v_true_nov_expected, v_item_scale, v_fresh_wac
        FROM public.inventory_count_items ici
        JOIN public.inventory_items ii ON ii.id = ici.item_id
        WHERE ici.count_id = v_count_id
          AND ici.item_id = (v_elem->>'item_id')::uuid;

        IF FOUND THEN
            v_snap_scale := COALESCE(NULLIF((v_elem->>'scale')::numeric, 0), 1);
            v_item_scale := COALESCE(NULLIF(v_item_scale, 0), 1);
            v_snap_expected := ROUND(v_true_nov_expected * v_snap_scale / v_item_scale, 3);
            v_snap_wac := ROUND(COALESCE(v_fresh_wac, 0) * v_item_scale / v_snap_scale, 6);

            IF (v_elem->>'expected')::numeric IS DISTINCT FROM v_snap_expected
               OR (v_elem->>'ledger_expected')::numeric IS DISTINCT FROM v_snap_expected
               OR (v_elem->>'wac_cost')::numeric IS DISTINCT FROM v_snap_wac THEN
                v_new_elem := jsonb_set(v_elem, '{expected}', to_jsonb(v_snap_expected));
                v_new_elem := jsonb_set(v_new_elem, '{ledger_expected}', to_jsonb(v_snap_expected));
                v_new_elem := jsonb_set(v_new_elem, '{wac_cost}', to_jsonb(v_snap_wac));
                v_snap_changed := true;
                v_snapshot_repaired := v_snapshot_repaired + 1;
                v_new_snapshot := v_new_snapshot || jsonb_build_array(v_new_elem);
            ELSE
                v_new_snapshot := v_new_snapshot || jsonb_build_array(v_elem);
            END IF;
        ELSE
            v_new_snapshot := v_new_snapshot || jsonb_build_array(v_elem);
        END IF;
    END LOOP;

    IF v_snap_changed THEN
        UPDATE public.inventory_counts
        SET closing_snapshot = v_new_snapshot
        WHERE id = v_count_id;
    END IF;

    -- 7. Record concise audit_logs summary ONLY if changes were applied (so second run is a true no-op)
    IF v_repaired_items > 0 OR v_snap_changed THEN
        INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, new_values)
        VALUES (
            NULL,
            'UPDATE',
            'Physical Count Verification',
            v_count_id::text,
            jsonb_build_object(
                'repair_migration', '20261214121000_repair_nov30_post_closing_drift',
                'repaired_items_count', v_repaired_items,
                'stock_repaired_count', v_stock_repaired,
                'expected_repaired_count', v_expected_repaired,
                'wac_repaired_count', v_wac_repaired,
                'snapshot_repaired_count', v_snapshot_repaired,
                'repaired_skus', to_jsonb(v_repaired_skus)
            )
        );
    END IF;
END $$;
