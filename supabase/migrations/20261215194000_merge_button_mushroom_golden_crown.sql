-- ============================================================================
-- Migration: 20261215194000_merge_button_mushroom_golden_crown.sql
-- Purpose:   Consolidate generic CAN-002 (Button Mushroom) into
--            ITM-TIN-127223-534 (Button Mushroom — Golden Crown), transferring
--            the 30 Nov 2026 finalized count (physical_quantity = 8,000 g),
--            reconciling expected/variance/count_adjustment, item_location_stocks,
--            recalculate_item_wac, closing JSONB maps, and logical group WAC.
--            100% idempotent and pg-safeupdate compliant.
-- ============================================================================

DO $$
DECLARE
    v_source_id UUID;
    v_target_id UUID;
    v_source RECORD;
    v_target RECORD;
    v_src_sym TEXT;
    v_tgt_sym TEXT;
    v_unit_factor NUMERIC := 1;
    v_norm_alias TEXT;
    v_norm_alias_hi TEXT;
    v_ci RECORD;
    v_cnt RECORD;
    v_vendor RECORD;
    v_loc RECORD;
    v_fk RECORD;
    v_rem_count BIGINT;
    v_new_scope JSONB;
    v_new_totals JSONB;
    v_new_snapshot JSONB;
    v_elem JSONB;
    v_src_snap JSONB;
    v_has_target_snap BOOLEAN;
    v_tgt_qty NUMERIC;
    v_src_qty NUMERIC;
    v_new_stock NUMERIC := 0;
    v_new_wac NUMERIC := 0;
    v_adj_count INT := 0;
    v_moved_qty NUMERIC := 0;
    v_closing_cnt RECORD;
BEGIN
    SELECT id INTO v_source_id
    FROM public.inventory_items
    WHERE id = '6865ab93-87b3-4c2e-a622-56ebcc70c5de'
    LIMIT 1;

    IF v_source_id IS NULL THEN
        SELECT id INTO v_source_id
        FROM public.inventory_items
        WHERE item_code = 'CAN-002'
        LIMIT 1;
    END IF;

    SELECT id INTO v_target_id
    FROM public.inventory_items
    WHERE id = '5a08bb46-3a7c-470a-aabc-d468b4b5a8d3'
    LIMIT 1;

    IF v_target_id IS NULL THEN
        SELECT id INTO v_target_id
        FROM public.inventory_items
        WHERE item_code = 'ITM-TIN-127223-534'
        LIMIT 1;
    END IF;

    -- Already consolidated or target absent -> clean no-op
    IF v_source_id IS NULL OR v_target_id IS NULL OR v_source_id = v_target_id THEN
        RETURN;
    END IF;

    -- Deterministic lock ordering by UUID
    IF v_source_id < v_target_id THEN
        SELECT * INTO v_source FROM public.inventory_items WHERE id = v_source_id FOR UPDATE;
        SELECT * INTO v_target FROM public.inventory_items WHERE id = v_target_id FOR UPDATE;
    ELSE
        SELECT * INTO v_target FROM public.inventory_items WHERE id = v_target_id FOR UPDATE;
        SELECT * INTO v_source FROM public.inventory_items WHERE id = v_source_id FOR UPDATE;
    END IF;

    IF v_source.id IS NULL OR v_target.id IS NULL THEN
        RETURN;
    END IF;

    LOCK TABLE public.stock_movements, public.item_location_stocks IN SHARE ROW EXCLUSIVE MODE;

    SELECT symbol INTO v_src_sym FROM public.units WHERE id = v_source.unit_id;
    SELECT symbol INTO v_tgt_sym FROM public.units WHERE id = v_target.unit_id;

    IF v_source.unit_id IS DISTINCT FROM v_target.unit_id THEN
        v_unit_factor := public.month_end_unit_factor(v_target_id, v_source.unit_id);
        IF v_unit_factor IS NULL OR v_unit_factor <= 0 THEN
            v_unit_factor := public.month_end_standard_factor(v_src_sym, v_tgt_sym);
        END IF;
        IF v_unit_factor IS NULL OR v_unit_factor <= 0 THEN
            RAISE EXCEPTION 'Incompatible units when merging % (%) into % (%)',
                v_source.item_code, COALESCE(v_src_sym, 'unknown'),
                v_target.item_code, COALESCE(v_tgt_sym, 'unknown');
        END IF;
    END IF;

    -- 1. Preserve colloquial & Hindi aliases cleanly if aliases table exists
    IF to_regclass('public.inventory_item_aliases') IS NOT NULL THEN
        v_norm_alias := lower(trim(regexp_replace(v_source.name, '[^a-zA-Z0-9]+', ' ', 'g')));
        IF v_norm_alias <> '' THEN
            INSERT INTO public.inventory_item_aliases (item_id, group_id, alias, normalized_alias, alias_type, notes)
            VALUES (
                v_target_id,
                v_target.group_id,
                v_source.name,
                v_norm_alias,
                'colloquial',
                'Auto-aliased from merged item ' || COALESCE(v_source.item_code, v_source_id::text)
            )
            ON CONFLICT (item_id, normalized_alias) DO NOTHING;
        END IF;

        IF v_source.name_hi IS NOT NULL AND trim(v_source.name_hi) <> '' THEN
            v_norm_alias_hi := lower(trim(regexp_replace(v_source.name_hi, '[^a-zA-Z0-9\u0900-\u097F]+', ' ', 'g')));
            IF v_norm_alias_hi <> '' THEN
                INSERT INTO public.inventory_item_aliases (item_id, group_id, alias, normalized_alias, alias_type, notes)
                VALUES (
                    v_target_id,
                    v_target.group_id,
                    v_source.name_hi,
                    v_norm_alias_hi,
                    'hindi',
                    'Auto-aliased Hindi name from merged item ' || COALESCE(v_source.item_code, v_source_id::text)
                )
                ON CONFLICT (item_id, normalized_alias) DO NOTHING;
            END IF;
        END IF;

        DELETE FROM public.inventory_item_aliases src_a
        WHERE src_a.item_id = v_source_id
          AND EXISTS (
              SELECT 1 FROM public.inventory_item_aliases tgt_a
              WHERE tgt_a.item_id = v_target_id
                AND tgt_a.normalized_alias = src_a.normalized_alias
          );

        UPDATE public.inventory_item_aliases
        SET item_id = v_target_id,
            group_id = COALESCE(v_target.group_id, group_id)
        WHERE item_id = v_source_id;
    END IF;

    -- 2. Reassign purchase lines & requests
    UPDATE public.purchase_lines
    SET item_id = v_target_id,
        unit_id = CASE WHEN v_unit_factor <> 1 THEN v_target.unit_id ELSE unit_id END,
        quantity = CASE WHEN v_unit_factor <> 1 THEN round(quantity * v_unit_factor, 3) ELSE quantity END,
        rate = CASE WHEN v_unit_factor <> 1 THEN round(rate / v_unit_factor, 6) ELSE rate END,
        conversion_factor_snapshot = CASE
            WHEN v_unit_factor <> 1 AND conversion_factor_snapshot IS NOT NULL
            THEN conversion_factor_snapshot * v_unit_factor
            ELSE conversion_factor_snapshot
        END
    WHERE item_id = v_source_id;

    UPDATE public.purchase_request_lines
    SET item_id = v_target_id
    WHERE item_id = v_source_id;

    -- 3. Reassign stock movements
    UPDATE public.stock_movements
    SET item_id = v_target_id,
        group_id = COALESCE(v_target.group_id, group_id),
        quantity = CASE
            WHEN v_unit_factor <> 1 THEN
                CASE
                    WHEN round(quantity * v_unit_factor, 3) = 0 AND quantity > 0 THEN 0.001
                    WHEN round(quantity * v_unit_factor, 3) = 0 AND quantity < 0 THEN -0.001
                    ELSE round(quantity * v_unit_factor, 3)
                END
            ELSE quantity
        END,
        unit_cost = CASE WHEN v_unit_factor <> 1 AND unit_cost IS NOT NULL THEN round(unit_cost / v_unit_factor, 6) ELSE unit_cost END
    WHERE item_id = v_source_id;

    -- 4. Optional issue / asset / recipe / conversion tables (present on live Supabase)
    IF to_regclass('public.consumption_issue_items') IS NOT NULL THEN
        EXECUTE 'UPDATE public.consumption_issue_items SET item_id = $1, group_id = COALESCE($2, group_id), quantity = CASE WHEN $3 <> 1 THEN round(quantity * $3, 3) ELSE quantity END, unit_cost = CASE WHEN $3 <> 1 AND unit_cost IS NOT NULL THEN round(unit_cost / $3, 6) ELSE unit_cost END WHERE item_id = $4'
        USING v_target_id, v_target.group_id, v_unit_factor, v_source_id;
    END IF;

    IF to_regclass('public.employee_uniform_issue_items') IS NOT NULL THEN
        EXECUTE 'UPDATE public.employee_uniform_issue_items SET item_id = $1 WHERE item_id = $2'
        USING v_target_id, v_source_id;
    END IF;

    IF to_regclass('public.physical_asset_status_ledger') IS NOT NULL THEN
        EXECUTE 'UPDATE public.physical_asset_status_ledger SET item_id = $1 WHERE item_id = $2'
        USING v_target_id, v_source_id;
    END IF;

    IF to_regclass('public.yatra_recipe_ingredients') IS NOT NULL THEN
        EXECUTE 'UPDATE public.yatra_recipe_ingredients SET inventory_item_id = $1, ingredient_group_id = COALESCE($2, ingredient_group_id) WHERE inventory_item_id = $3'
        USING v_target_id, v_target.group_id, v_source_id;
    END IF;

    IF to_regclass('public.yatra_recipe_formulation_ingredients') IS NOT NULL THEN
        EXECUTE 'UPDATE public.yatra_recipe_formulation_ingredients SET inventory_item_id = $1, ingredient_group_id = COALESCE($2, ingredient_group_id) WHERE inventory_item_id = $3'
        USING v_target_id, v_target.group_id, v_source_id;
    END IF;

    IF to_regclass('public.yatra_ingredient_unit_conversions') IS NOT NULL THEN
        DELETE FROM public.yatra_ingredient_unit_conversions src_c
        WHERE src_c.inventory_item_id = v_source_id
          AND EXISTS (
              SELECT 1 FROM public.yatra_ingredient_unit_conversions tgt_c
              WHERE tgt_c.inventory_item_id = v_target_id
                AND lower(trim(tgt_c.from_unit)) = lower(trim(src_c.from_unit))
                AND lower(trim(tgt_c.to_unit)) = lower(trim(src_c.to_unit))
          );

        UPDATE public.yatra_ingredient_unit_conversions
        SET inventory_item_id = v_target_id
        WHERE inventory_item_id = v_source_id;
    END IF;

    -- Keep ITM-TIN-127223-534 Tin (650 g) packaging untouched; transfer any source packs if present
    UPDATE public.item_packaging_units
    SET inventory_item_id = v_target_id,
        is_default = false,
        pack_size_in_base_units = CASE WHEN v_unit_factor <> 1 THEN GREATEST(0.000001, round(pack_size_in_base_units * v_unit_factor, 6)) ELSE pack_size_in_base_units END
    WHERE inventory_item_id = v_source_id;

    -- 5. Merge vendor_items and refresh authoritative vendor memory
    FOR v_vendor IN
        SELECT * FROM public.vendor_items WHERE inventory_item_id = v_source_id
    LOOP
        IF EXISTS (
            SELECT 1 FROM public.vendor_items
            WHERE inventory_item_id = v_target_id AND vendor_id = v_vendor.vendor_id
        ) THEN
            DELETE FROM public.vendor_items WHERE id = v_vendor.id;
        ELSE
            UPDATE public.vendor_items
            SET inventory_item_id = v_target_id
            WHERE id = v_vendor.id;
        END IF;
    END LOOP;

    -- 6. Transfer inventory_count_items rows cleanly (preserving physical_quantity = 8,000 g on 30 Nov 2026)
    FOR v_ci IN
        SELECT * FROM public.inventory_count_items WHERE item_id = v_source_id
    LOOP
        IF EXISTS (
            SELECT 1 FROM public.inventory_count_items
            WHERE count_id = v_ci.count_id AND item_id = v_target_id
        ) THEN
            UPDATE public.inventory_count_items
            SET physical_quantity = round(COALESCE(physical_quantity, 0) + COALESCE(v_ci.physical_quantity, 0) * v_unit_factor, 3),
                expected_quantity = round(COALESCE(expected_quantity, 0) + COALESCE(v_ci.expected_quantity, 0) * v_unit_factor, 3)
            WHERE count_id = v_ci.count_id AND item_id = v_target_id;
            DELETE FROM public.inventory_count_items WHERE id = v_ci.id;
        ELSE
            UPDATE public.inventory_count_items
            SET item_id = v_target_id,
                expected_quantity = CASE WHEN v_unit_factor <> 1 THEN round(expected_quantity * v_unit_factor, 3) ELSE expected_quantity END,
                physical_quantity = CASE WHEN v_unit_factor <> 1 THEN round(physical_quantity * v_unit_factor, 3) ELSE physical_quantity END,
                variance_quantity = CASE WHEN v_unit_factor <> 1 THEN round(variance_quantity * v_unit_factor, 3) ELSE variance_quantity END
            WHERE id = v_ci.id;
        END IF;
    END LOOP;

    -- 7. Update inventory_counts JSONB maps (closing_scope, closing_totals, closing_snapshot)
    FOR v_cnt IN
        SELECT id, closing_scope, closing_totals, closing_snapshot
        FROM public.inventory_counts
        WHERE (closing_scope ? v_source_id::text)
           OR (closing_totals ? v_source_id::text)
           OR (closing_snapshot IS NOT NULL AND EXISTS (
               SELECT 1 FROM jsonb_array_elements(closing_snapshot) e WHERE e->>'item_id' = v_source_id::text
           ))
        FOR UPDATE
    LOOP
        v_new_scope := v_cnt.closing_scope;
        v_new_totals := v_cnt.closing_totals;
        v_new_snapshot := v_cnt.closing_snapshot;

        IF v_new_scope IS NOT NULL AND (v_new_scope ? v_source_id::text) THEN
            IF NOT (v_new_scope ? v_target_id::text) THEN
                v_new_scope := jsonb_set(v_new_scope, ARRAY[v_target_id::text], to_jsonb(v_target.unit_id::text));
            END IF;
            v_new_scope := v_new_scope - v_source_id::text;
        END IF;

        IF v_new_totals IS NOT NULL AND (v_new_totals ? v_source_id::text) THEN
            v_src_qty := COALESCE((v_new_totals->>v_source_id::text)::numeric, 0) * v_unit_factor;
            IF v_new_totals ? v_target_id::text THEN
                v_tgt_qty := COALESCE((v_new_totals->>v_target_id::text)::numeric, 0) + v_src_qty;
            ELSE
                v_tgt_qty := v_src_qty;
            END IF;
            v_new_totals := jsonb_set(v_new_totals, ARRAY[v_target_id::text], to_jsonb(trim_scale(round(v_tgt_qty, 3))::text));
            v_new_totals := v_new_totals - v_source_id::text;
        END IF;

        IF v_new_snapshot IS NOT NULL THEN
            v_src_snap := NULL;
            v_has_target_snap := false;
            FOR v_elem IN SELECT * FROM jsonb_array_elements(v_new_snapshot) LOOP
                IF v_elem->>'item_id' = v_source_id::text THEN v_src_snap := v_elem; END IF;
                IF v_elem->>'item_id' = v_target_id::text THEN v_has_target_snap := true; END IF;
            END LOOP;

            IF v_src_snap IS NOT NULL THEN
                v_new_snapshot := '[]'::jsonb;
                IF v_has_target_snap THEN
                    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_cnt.closing_snapshot) LOOP
                        IF v_elem->>'item_id' = v_source_id::text THEN
                            CONTINUE;
                        ELSIF v_elem->>'item_id' = v_target_id::text THEN
                            v_elem := jsonb_set(v_elem, '{opening}', to_jsonb(round(COALESCE((v_elem->>'opening')::numeric, 0) + COALESCE((v_src_snap->>'opening')::numeric, 0) * v_unit_factor, 3)));
                            v_elem := jsonb_set(v_elem, '{physical}', to_jsonb(round(COALESCE((v_elem->>'physical')::numeric, 0) + COALESCE((v_src_snap->>'physical')::numeric, 0) * v_unit_factor, 3)));
                            v_elem := jsonb_set(v_elem, '{expected}', to_jsonb(round(COALESCE((v_elem->>'expected')::numeric, 0) + COALESCE((v_src_snap->>'expected')::numeric, 0) * v_unit_factor, 3)));
                            IF v_elem ? 'ledger_expected' OR v_src_snap ? 'ledger_expected' THEN
                                v_elem := jsonb_set(v_elem, '{ledger_expected}', to_jsonb(round(COALESCE((v_elem->>'ledger_expected')::numeric, 0) + COALESCE((v_src_snap->>'ledger_expected')::numeric, 0) * v_unit_factor, 3)));
                            END IF;
                            IF (v_src_snap->>'entered')::boolean THEN
                                v_elem := jsonb_set(v_elem, '{entered}', 'true'::jsonb);
                            END IF;
                            v_new_snapshot := v_new_snapshot || jsonb_build_array(v_elem);
                        ELSE
                            v_new_snapshot := v_new_snapshot || jsonb_build_array(v_elem);
                        END IF;
                    END LOOP;
                ELSE
                    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_cnt.closing_snapshot) LOOP
                        IF v_elem->>'item_id' = v_source_id::text THEN
                            v_elem := v_elem || jsonb_build_object(
                                'item_id', v_target_id,
                                'sku', v_target.item_code,
                                'name', v_target.name,
                                'name_hi', v_target.name_hi,
                                'unit_id', v_target.unit_id,
                                'symbol', COALESCE(v_tgt_sym, v_elem->>'symbol'),
                                'opening', round(COALESCE((v_elem->>'opening')::numeric, 0) * v_unit_factor, 3),
                                'physical', round(COALESCE((v_elem->>'physical')::numeric, 0) * v_unit_factor, 3),
                                'expected', round(COALESCE((v_elem->>'expected')::numeric, 0) * v_unit_factor, 3),
                                'ledger_expected', round(COALESCE((v_elem->>'ledger_expected')::numeric, 0) * v_unit_factor, 3),
                                'wac_cost', round(COALESCE((v_elem->>'wac_cost')::numeric, 0) / v_unit_factor, 6)
                            );
                        END IF;
                        v_new_snapshot := v_new_snapshot || jsonb_build_array(v_elem);
                    END LOOP;
                END IF;
            END IF;
        END IF;

        UPDATE public.inventory_counts
        SET closing_scope = v_new_scope,
            closing_totals = v_new_totals,
            closing_snapshot = v_new_snapshot
        WHERE id = v_cnt.id;
    END LOOP;

    -- 8. Remove source item_location_stocks without double-adding; rebuild target from ledger + closing
    DELETE FROM public.item_location_stocks WHERE item_id = v_source_id;

    -- 9. Phase 1 closing ledger reconciliation (adjusts 30 Nov count_adjustment to physical 8,000 - combined expected 21,600 = -13,600 g)
    FOR v_closing_cnt IN
        SELECT c.id
        FROM public.inventory_counts c
        WHERE c.status = 'approved'
          AND c.closing_period IS NOT NULL
          AND c.closing_snapshot IS NOT NULL
          AND c.closing_location IS NOT NULL
          AND EXISTS (
              SELECT 1 FROM public.inventory_count_items ci
              WHERE ci.count_id = c.id AND ci.item_id = v_target_id
          )
        ORDER BY c.business_date ASC, c.approved_at ASC NULLS LAST
    LOOP
        PERFORM public.reconcile_closing_count_item(v_closing_cnt.id, v_target_id, NULL, 'ledger_only');
    END LOOP;

    -- 10. Rebuild item_location_stocks for v_target_id strictly from authoritative stock_movements
    DELETE FROM public.item_location_stocks WHERE item_id = v_target_id;

    FOR v_loc IN
        SELECT
            loc_id,
            ROUND(SUM(delta), 3) AS qty
        FROM (
            SELECT
                CASE
                    WHEN sm.movement_type IN ('count_adjustment', 'physical_count_adjustment')
                    THEN COALESCE(sm.destination_location_id, sm.source_location_id)
                    ELSE sm.destination_location_id
                END AS loc_id,
                CASE
                    WHEN sm.movement_type IN ('count_adjustment', 'physical_count_adjustment') THEN sm.quantity
                    WHEN sm.movement_type IN ('purchase', 'opening', 'adjustment_inc', 'transfer', 'return') THEN ABS(sm.quantity)
                    ELSE 0
                END AS delta
            FROM public.stock_movements sm
            LEFT JOIN public.purchase_headers ph
              ON sm.reference_type = 'purchase_header' AND sm.reference_id = ph.id
            WHERE sm.item_id = v_target_id
              AND COALESCE(sm.reference_type, '') IS DISTINCT FROM 'purchase_cancellation'
              AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
            UNION ALL
            SELECT
                sm.source_location_id AS loc_id,
                -ABS(sm.quantity) AS delta
            FROM public.stock_movements sm
            LEFT JOIN public.purchase_headers ph
              ON sm.reference_type = 'purchase_header' AND sm.reference_id = ph.id
            WHERE sm.item_id = v_target_id
              AND sm.source_location_id IS NOT NULL
              AND sm.movement_type IN ('transfer', 'issue', 'consumption_issue', 'sale', 'consumption', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss', 'adjustment_dec', 'return')
              AND COALESCE(sm.reference_type, '') IS DISTINCT FROM 'purchase_cancellation'
              AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
        ) m
        WHERE loc_id IS NOT NULL
        GROUP BY loc_id
        HAVING ROUND(SUM(delta), 3) <> 0
    LOOP
        IF v_loc.qty < 0 THEN
            RAISE EXCEPTION 'Cannot consolidate % into %: negative resulting stock balance (% g) at location %',
                v_source.item_code, v_target.item_code, v_loc.qty, v_loc.loc_id;
        END IF;

        INSERT INTO public.item_location_stocks (item_id, location_id, quantity, updated_at)
        VALUES (v_target_id, v_loc.loc_id, v_loc.qty, now())
        ON CONFLICT (item_id, location_id)
        DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = now();
    END LOOP;

    -- 11. Recalculate authoritative WAC & stock balance (and sync logical group WAC)
    v_new_wac := public.recalculate_item_wac(v_target_id);

    SELECT COALESCE(current_stock, 0) INTO v_new_stock
    FROM public.inventory_items
    WHERE id = v_target_id;

    -- 12. Phase 2 closing valuation refresh with updated WAC
    FOR v_closing_cnt IN
        SELECT c.id
        FROM public.inventory_counts c
        WHERE c.status = 'approved'
          AND c.closing_period IS NOT NULL
          AND c.closing_snapshot IS NOT NULL
          AND c.closing_location IS NOT NULL
          AND EXISTS (
              SELECT 1 FROM public.inventory_count_items ci
              WHERE ci.count_id = c.id AND ci.item_id = v_target_id
          )
        ORDER BY c.business_date ASC, c.approved_at ASC NULLS LAST
    LOOP
        PERFORM public.reconcile_closing_count_item(v_closing_cnt.id, v_target_id, NULL, 'valuation_only');
    END LOOP;

    -- Refresh vendor_items last purchase rate & date accurately across all merged vendors
    FOR v_vendor IN
        SELECT DISTINCT vendor_id FROM public.vendor_items WHERE inventory_item_id = v_target_id
    LOOP
        PERFORM public.recompute_vendor_item_memory(v_vendor.vendor_id, v_target_id);
    END LOOP;

    -- 13. Ensure zero orphan FK references before hard-delete of CAN-002
    FOR v_fk IN
        SELECT
            n.nspname AS schema_name,
            cls.relname AS table_name,
            a.attname AS column_name
        FROM pg_constraint con
        JOIN pg_class cls ON cls.oid = con.conrelid
        JOIN pg_namespace n ON n.oid = cls.relnamespace
        JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
        WHERE con.confrelid = 'public.inventory_items'::regclass
          AND con.contype = 'f'
    LOOP
        EXECUTE format('SELECT count(*) FROM %I.%I WHERE %I = $1', v_fk.schema_name, v_fk.table_name, v_fk.column_name)
        INTO v_rem_count
        USING v_source_id;

        IF v_rem_count > 0 THEN
            RAISE EXCEPTION 'merge_orphan_references_remain: % rows remain in %.%(%) referencing source item %',
                v_rem_count, v_fk.schema_name, v_fk.table_name, v_fk.column_name, v_source_id;
        END IF;
    END LOOP;

    DELETE FROM public.inventory_items
    WHERE id = v_source_id;

    -- Keep target group active and refresh its last_valid_wac explicitly
    IF v_target.group_id IS NOT NULL THEN
        UPDATE public.logical_ingredient_groups
        SET is_active = true, updated_at = now()
        WHERE id = v_target.group_id;

        IF to_regprocedure('public.sync_logical_group_last_valid_wac(uuid)') IS NOT NULL THEN
            PERFORM public.sync_logical_group_last_valid_wac(v_target.group_id);
        END IF;
    END IF;

    INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_values, new_values)
    VALUES (
        NULL,
        'MERGE',
        'inventory_items',
        v_target_id::text,
        jsonb_build_object(
            'source_item_id', v_source_id,
            'source_item_code', v_source.item_code,
            'source_name', v_source.name,
            'source_stock', v_source.current_stock,
            'target_pre_stock', v_target.current_stock,
            'target_pre_wac', v_target.current_weighted_average_cost
        ),
        jsonb_build_object(
            'target_item_id', v_target_id,
            'target_item_code', v_target.item_code,
            'target_name', v_target.name,
            'consolidated_stock', v_new_stock,
            'consolidated_wac', v_new_wac,
            'migration', '20261215194000_merge_button_mushroom_golden_crown'
        )
    );
END $$;
