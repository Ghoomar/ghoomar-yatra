-- Migration: 20261206130000_fix_merge_rpc_xor_and_edge_cases.sql
-- Fixes edge cases in public.merge_inventory_items:
--   1. Preserves ingredient_group_id = NULL when reassigning item-level yatra_ingredient_unit_conversions
--      so chk_conversion_target_xor is never violated.
--   2. Guards yatra_recipe_formulation_ingredients when target item has NULL group_id.
--   3. Preserves ledger_expected in closing_snapshot collision merges.
--   4. Prevents 0.000 rounding check-constraint violations on small g->kg / ml->L unit conversions.

CREATE OR REPLACE FUNCTION public.merge_inventory_items(
    p_source_item_id uuid,
    p_target_item_id uuid,
    p_performed_by uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_source record;
    v_target record;
    v_src_unit_sym text;
    v_tgt_unit_sym text;
    v_unit_factor numeric := 1;
    v_target_group_id uuid;
    v_new_stock numeric;
    v_new_wac numeric;
    v_lines_updated int := 0;
    v_movements_updated int := 0;
    v_aliases_added int := 0;
    v_vendor record;
    v_ci record;
    v_cnt record;
    v_tgt_qty numeric;
    v_src_qty numeric;
    v_new_scope jsonb;
    v_new_totals jsonb;
    v_new_snapshot jsonb;
    v_elem jsonb;
    v_has_target_snap boolean;
    v_src_snap jsonb;
    v_tgt_snap jsonb;
    v_fk record;
    v_rem_count bigint;
    v_norm_alias text;
    v_norm_alias_hi text;
BEGIN
    -- 1. Validation
    IF p_source_item_id IS NULL OR p_target_item_id IS NULL THEN
        RAISE EXCEPTION 'Both source_item_id and target_item_id must be provided';
    END IF;

    IF p_source_item_id = p_target_item_id THEN
        RAISE EXCEPTION 'Source and target items cannot be the same item';
    END IF;

    -- Lock rows consistently
    SELECT * INTO v_source FROM public.inventory_items WHERE id = p_source_item_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Source inventory item % does not exist', p_source_item_id;
    END IF;

    SELECT * INTO v_target FROM public.inventory_items WHERE id = p_target_item_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target inventory item % does not exist', p_target_item_id;
    END IF;

    -- 2. Unit Compatibility Guard
    SELECT symbol INTO v_src_unit_sym FROM public.units WHERE id = v_source.unit_id;
    SELECT symbol INTO v_tgt_unit_sym FROM public.units WHERE id = v_target.unit_id;

    IF v_source.unit_id IS DISTINCT FROM v_target.unit_id THEN
        v_unit_factor := public.month_end_unit_factor(p_target_item_id, v_source.unit_id);
        IF v_unit_factor IS NULL OR v_unit_factor <= 0 THEN
            v_unit_factor := public.month_end_standard_factor(v_src_unit_sym, v_tgt_unit_sym);
        END IF;
        IF v_unit_factor IS NULL OR v_unit_factor <= 0 THEN
            RAISE EXCEPTION 'merge_incompatible_units: Cannot merge % (%) into % (%) — incompatible units with no verified conversion',
                v_source.item_code, COALESCE(v_src_unit_sym, 'unknown'),
                v_target.item_code, COALESCE(v_tgt_unit_sym, 'unknown');
        END IF;
    END IF;

    v_target_group_id := v_target.group_id;

    IF v_target_group_id IS NULL AND EXISTS (
        SELECT 1 FROM public.yatra_recipe_formulation_ingredients WHERE inventory_item_id = p_source_item_id
    ) THEN
        RAISE EXCEPTION 'merge_missing_target_group: Cannot merge % into % because target item lacks a logical ingredient group required by recipe formulations',
            v_source.item_code, v_target.item_code;
    END IF;

    -- 3. Auto-add source item name and Hindi name as aliases on target (conflict-safe)
    v_norm_alias := lower(trim(regexp_replace(v_source.name, '[^a-zA-Z0-9]+', ' ', 'g')));
    IF v_norm_alias <> '' THEN
        INSERT INTO public.inventory_item_aliases (item_id, group_id, alias, normalized_alias, alias_type, notes)
        VALUES (
            p_target_item_id,
            v_target_group_id,
            v_source.name,
            v_norm_alias,
            'colloquial',
            'Auto-aliased from merged item ' || v_source.item_code
        )
        ON CONFLICT (item_id, normalized_alias) DO NOTHING;
        v_aliases_added := v_aliases_added + 1;
    END IF;

    IF v_source.name_hi IS NOT NULL AND trim(v_source.name_hi) <> '' THEN
        v_norm_alias_hi := lower(trim(regexp_replace(v_source.name_hi, '[^a-zA-Z0-9\u0900-\u097F]+', ' ', 'g')));
        IF v_norm_alias_hi <> '' THEN
            INSERT INTO public.inventory_item_aliases (item_id, group_id, alias, normalized_alias, alias_type, notes)
            VALUES (
                p_target_item_id,
                v_target_group_id,
                v_source.name_hi,
                v_norm_alias_hi,
                'hindi',
                'Auto-aliased Hindi name from merged item ' || v_source.item_code
            )
            ON CONFLICT (item_id, normalized_alias) DO NOTHING;
            v_aliases_added := v_aliases_added + 1;
        END IF;
    END IF;

    -- Delete source aliases that would conflict with target aliases, then reassign remaining
    DELETE FROM public.inventory_item_aliases src_a
    WHERE src_a.item_id = p_source_item_id
      AND EXISTS (
          SELECT 1 FROM public.inventory_item_aliases tgt_a
          WHERE tgt_a.item_id = p_target_item_id
            AND tgt_a.normalized_alias = src_a.normalized_alias
      );

    UPDATE public.inventory_item_aliases
    SET item_id = p_target_item_id,
        group_id = COALESCE(v_target_group_id, group_id)
    WHERE item_id = p_source_item_id;

    -- 4. Reassign Foreign Keys across ALL referencing tables (converting units when v_unit_factor <> 1)
    -- 4a. purchase_lines
    WITH upd AS (
        UPDATE public.purchase_lines
        SET item_id = p_target_item_id,
            unit_id = CASE WHEN v_unit_factor <> 1 THEN v_target.unit_id ELSE unit_id END,
            quantity = CASE WHEN v_unit_factor <> 1 THEN round(quantity * v_unit_factor, 3) ELSE quantity END,
            rate = CASE WHEN v_unit_factor <> 1 THEN round(rate / v_unit_factor, 6) ELSE rate END,
            conversion_factor_snapshot = CASE
                WHEN v_unit_factor <> 1 AND conversion_factor_snapshot IS NOT NULL
                THEN conversion_factor_snapshot * v_unit_factor
                ELSE conversion_factor_snapshot
            END
        WHERE item_id = p_source_item_id
        RETURNING id
    )
    SELECT count(*) INTO v_lines_updated FROM upd;

    -- 4b. purchase_request_lines
    UPDATE public.purchase_request_lines
    SET item_id = p_target_item_id,
        requested_quantity = CASE
            WHEN v_unit_factor <> 1 THEN GREATEST(0.000001, round(requested_quantity * v_unit_factor, 6))
            ELSE requested_quantity
        END,
        approved_quantity = CASE
            WHEN v_unit_factor <> 1 AND approved_quantity IS NOT NULL THEN round(approved_quantity * v_unit_factor, 6)
            ELSE approved_quantity
        END,
        estimated_unit_rate = CASE
            WHEN v_unit_factor <> 1 AND estimated_unit_rate IS NOT NULL THEN round(estimated_unit_rate / v_unit_factor, 6)
            ELSE estimated_unit_rate
        END,
        stock_at_request = CASE
            WHEN v_unit_factor <> 1 AND stock_at_request IS NOT NULL THEN round(stock_at_request * v_unit_factor, 6)
            ELSE stock_at_request
        END,
        conversion_factor_snapshot = CASE
            WHEN v_unit_factor <> 1 AND conversion_factor_snapshot IS NOT NULL
            THEN conversion_factor_snapshot * v_unit_factor
            ELSE conversion_factor_snapshot
        END
    WHERE item_id = p_source_item_id;

    -- 4c. stock_movements (preserve non-zero sign for stock_movements_quantity_sign_check)
    WITH upd AS (
        UPDATE public.stock_movements
        SET item_id = p_target_item_id,
            group_id = COALESCE(v_target_group_id, group_id),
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
        WHERE item_id = p_source_item_id
        RETURNING id
    )
    SELECT count(*) INTO v_movements_updated FROM upd;

    -- 4d. consumption_issue_items
    UPDATE public.consumption_issue_items
    SET item_id = p_target_item_id,
        group_id = COALESCE(v_target_group_id, group_id),
        quantity = CASE WHEN v_unit_factor <> 1 THEN round(quantity * v_unit_factor, 3) ELSE quantity END,
        unit_cost = CASE WHEN v_unit_factor <> 1 AND unit_cost IS NOT NULL THEN round(unit_cost / v_unit_factor, 6) ELSE unit_cost END
    WHERE item_id = p_source_item_id;

    -- 4e. inventory_count_items (handle same-count collision cleanly!)
    FOR v_ci IN SELECT * FROM public.inventory_count_items WHERE item_id = p_source_item_id LOOP
        IF EXISTS (SELECT 1 FROM public.inventory_count_items WHERE count_id = v_ci.count_id AND item_id = p_target_item_id) THEN
            UPDATE public.inventory_count_items
            SET expected_quantity = expected_quantity + round(COALESCE(v_ci.expected_quantity, 0) * v_unit_factor, 3),
                physical_quantity = physical_quantity + round(COALESCE(v_ci.physical_quantity, 0) * v_unit_factor, 3),
                variance_quantity = variance_quantity + round(COALESCE(v_ci.variance_quantity, 0) * v_unit_factor, 3),
                variance_value = COALESCE(variance_value, 0) + COALESCE(v_ci.variance_value, 0)
            WHERE count_id = v_ci.count_id AND item_id = p_target_item_id;
            DELETE FROM public.inventory_count_items WHERE id = v_ci.id;
        ELSE
            UPDATE public.inventory_count_items
            SET item_id = p_target_item_id,
                expected_quantity = CASE WHEN v_unit_factor <> 1 THEN round(expected_quantity * v_unit_factor, 3) ELSE expected_quantity END,
                physical_quantity = CASE WHEN v_unit_factor <> 1 THEN round(physical_quantity * v_unit_factor, 3) ELSE physical_quantity END,
                variance_quantity = CASE WHEN v_unit_factor <> 1 THEN round(variance_quantity * v_unit_factor, 3) ELSE variance_quantity END
            WHERE id = v_ci.id;
        END IF;
    END LOOP;

    -- 4f. inventory_counts JSONB maps (closing_scope, closing_totals, closing_snapshot)
    FOR v_cnt IN
        SELECT id, closing_scope, closing_totals, closing_snapshot
        FROM public.inventory_counts
        WHERE (closing_scope ? p_source_item_id::text)
           OR (closing_totals ? p_source_item_id::text)
           OR (closing_snapshot IS NOT NULL AND EXISTS (
               SELECT 1 FROM jsonb_array_elements(closing_snapshot) e WHERE e->>'item_id' = p_source_item_id::text
           ))
        FOR UPDATE
    LOOP
        v_new_scope := v_cnt.closing_scope;
        v_new_totals := v_cnt.closing_totals;
        v_new_snapshot := v_cnt.closing_snapshot;

        IF v_new_scope IS NOT NULL AND (v_new_scope ? p_source_item_id::text) THEN
            IF NOT (v_new_scope ? p_target_item_id::text) THEN
                v_new_scope := jsonb_set(v_new_scope, ARRAY[p_target_item_id::text], to_jsonb(v_target.unit_id::text));
            END IF;
            v_new_scope := v_new_scope - p_source_item_id::text;
        END IF;

        IF v_new_totals IS NOT NULL AND (v_new_totals ? p_source_item_id::text) THEN
            v_src_qty := COALESCE((v_new_totals->>p_source_item_id::text)::numeric, 0) * v_unit_factor;
            IF v_new_totals ? p_target_item_id::text THEN
                v_tgt_qty := COALESCE((v_new_totals->>p_target_item_id::text)::numeric, 0) + v_src_qty;
            ELSE
                v_tgt_qty := v_src_qty;
            END IF;
            v_new_totals := jsonb_set(v_new_totals, ARRAY[p_target_item_id::text], to_jsonb(trim_scale(round(v_tgt_qty, 3))::text));
            v_new_totals := v_new_totals - p_source_item_id::text;
        END IF;

        IF v_new_snapshot IS NOT NULL THEN
            v_src_snap := NULL;
            v_tgt_snap := NULL;
            v_has_target_snap := false;
            FOR v_elem IN SELECT * FROM jsonb_array_elements(v_new_snapshot) LOOP
                IF v_elem->>'item_id' = p_source_item_id::text THEN v_src_snap := v_elem; END IF;
                IF v_elem->>'item_id' = p_target_item_id::text THEN v_tgt_snap := v_elem; v_has_target_snap := true; END IF;
            END LOOP;

            IF v_src_snap IS NOT NULL THEN
                v_new_snapshot := '[]'::jsonb;
                IF v_has_target_snap THEN
                    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_cnt.closing_snapshot) LOOP
                        IF v_elem->>'item_id' = p_source_item_id::text THEN
                            CONTINUE;
                        ELSIF v_elem->>'item_id' = p_target_item_id::text THEN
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
                        IF v_elem->>'item_id' = p_source_item_id::text THEN
                            v_elem := v_elem || jsonb_build_object(
                                'item_id', p_target_item_id,
                                'sku', v_target.item_code,
                                'name', v_target.name,
                                'name_hi', v_target.name_hi,
                                'unit_id', v_target.unit_id,
                                'symbol', COALESCE(v_tgt_unit_sym, v_elem->>'symbol'),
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

    -- 4g. employee_uniform_issue_items
    UPDATE public.employee_uniform_issue_items
    SET item_id = p_target_item_id
    WHERE item_id = p_source_item_id;

    -- 4h. physical_asset_status_ledger
    UPDATE public.physical_asset_status_ledger
    SET item_id = p_target_item_id
    WHERE item_id = p_source_item_id;

    -- 4i. yatra_recipe_ingredients
    UPDATE public.yatra_recipe_ingredients
    SET inventory_item_id = p_target_item_id,
        ingredient_group_id = COALESCE(v_target_group_id, ingredient_group_id),
        quantity = CASE
            WHEN v_unit_factor <> 1 AND lower(trim(unit)) = lower(trim(COALESCE(v_src_unit_sym, '')))
            THEN GREATEST(0.0001, round(quantity * v_unit_factor, 4))
            ELSE quantity
        END,
        unit = CASE
            WHEN v_unit_factor <> 1 AND lower(trim(unit)) = lower(trim(COALESCE(v_src_unit_sym, '')))
            THEN COALESCE(v_tgt_unit_sym, unit)
            ELSE unit
        END
    WHERE inventory_item_id = p_source_item_id;

    -- 4j. yatra_recipe_formulation_ingredients (composite FK: inventory_item_id + ingredient_group_id)
    UPDATE public.yatra_recipe_formulation_ingredients
    SET inventory_item_id = p_target_item_id,
        ingredient_group_id = v_target_group_id,
        quantity = CASE
            WHEN v_unit_factor <> 1 AND lower(trim(unit)) = lower(trim(COALESCE(v_src_unit_sym, '')))
            THEN GREATEST(0.000001, round(quantity * v_unit_factor, 6))
            ELSE quantity
        END,
        unit = CASE
            WHEN v_unit_factor <> 1 AND lower(trim(unit)) = lower(trim(COALESCE(v_src_unit_sym, '')))
            THEN COALESCE(v_tgt_unit_sym, unit)
            ELSE unit
        END
    WHERE inventory_item_id = p_source_item_id;

    -- 4k. yatra_ingredient_unit_conversions (deduplicate uq_item_unit_conv; preserve ingredient_group_id = NULL for chk_conversion_target_xor)
    DELETE FROM public.yatra_ingredient_unit_conversions src_c
    WHERE src_c.inventory_item_id = p_source_item_id
      AND EXISTS (
          SELECT 1 FROM public.yatra_ingredient_unit_conversions tgt_c
          WHERE tgt_c.inventory_item_id = p_target_item_id
            AND lower(trim(tgt_c.from_unit)) = lower(trim(src_c.from_unit))
            AND lower(trim(tgt_c.to_unit)) = lower(trim(src_c.to_unit))
      );

    UPDATE public.yatra_ingredient_unit_conversions
    SET inventory_item_id = p_target_item_id
    WHERE inventory_item_id = p_source_item_id;

    -- 4l. item_packaging_units
    UPDATE public.item_packaging_units
    SET inventory_item_id = p_target_item_id,
        pack_size_in_base_units = CASE WHEN v_unit_factor <> 1 THEN GREATEST(0.000001, round(pack_size_in_base_units * v_unit_factor, 6)) ELSE pack_size_in_base_units END
    WHERE inventory_item_id = p_source_item_id;

    -- 4m. vendor_items (merge/deduplicate per vendor)
    FOR v_vendor IN SELECT * FROM public.vendor_items WHERE inventory_item_id = p_source_item_id LOOP
        IF EXISTS (SELECT 1 FROM public.vendor_items WHERE inventory_item_id = p_target_item_id AND vendor_id = v_vendor.vendor_id) THEN
            UPDATE public.vendor_items
            SET last_purchase_rate = CASE
                    WHEN v_vendor.last_purchase_date > last_purchase_date OR last_purchase_date IS NULL
                    THEN CASE WHEN v_unit_factor <> 1 AND v_vendor.last_purchase_rate IS NOT NULL THEN round(v_vendor.last_purchase_rate / v_unit_factor, 6) ELSE v_vendor.last_purchase_rate END
                    ELSE last_purchase_rate
                END,
                last_purchase_date = GREATEST(last_purchase_date, v_vendor.last_purchase_date)
            WHERE inventory_item_id = p_target_item_id AND vendor_id = v_vendor.vendor_id;
            DELETE FROM public.vendor_items WHERE id = v_vendor.id;
        ELSE
            UPDATE public.vendor_items
            SET inventory_item_id = p_target_item_id,
                last_purchase_rate = CASE WHEN v_unit_factor <> 1 AND last_purchase_rate IS NOT NULL THEN round(last_purchase_rate / v_unit_factor, 6) ELSE last_purchase_rate END
            WHERE id = v_vendor.id;
        END IF;
    END LOOP;

    -- 4n. item_location_stocks (consolidate per location without double counting)
    INSERT INTO public.item_location_stocks (item_id, location_id, quantity)
    SELECT p_target_item_id, location_id, round(quantity * v_unit_factor, 3)
    FROM public.item_location_stocks
    WHERE item_id = p_source_item_id
    ON CONFLICT (item_id, location_id)
    DO UPDATE SET quantity = item_location_stocks.quantity + EXCLUDED.quantity,
                  updated_at = now();

    DELETE FROM public.item_location_stocks WHERE item_id = p_source_item_id;

    -- 5. Authoritative Stock & Moving WAC Consolidation
    SELECT COALESCE(SUM(quantity), 0) INTO v_new_stock
    FROM public.item_location_stocks
    WHERE item_id = p_target_item_id;

    IF v_new_stock = 0 AND (COALESCE(v_target.current_stock, 0) + COALESCE(v_source.current_stock, 0) * v_unit_factor) > 0 THEN
        v_new_stock := round(COALESCE(v_target.current_stock, 0) + COALESCE(v_source.current_stock, 0) * v_unit_factor, 3);
    END IF;

    IF v_new_stock <= 0 THEN
        v_new_wac := COALESCE(v_target.current_weighted_average_cost, 0);
    ELSIF COALESCE(v_target.current_stock, 0) <= 0 OR v_target.is_costed = false OR COALESCE(v_target.current_weighted_average_cost, 0) <= 0 THEN
        v_new_wac := round(COALESCE(v_source.current_weighted_average_cost, 0) / v_unit_factor, 6);
    ELSE
        v_new_wac := round(
            ((COALESCE(v_target.current_stock, 0) * COALESCE(v_target.current_weighted_average_cost, 0)) +
             (COALESCE(v_source.current_stock, 0) * v_unit_factor * (COALESCE(v_source.current_weighted_average_cost, 0) / v_unit_factor)))
            / v_new_stock,
            6
        );
    END IF;

    UPDATE public.inventory_items
    SET current_stock = v_new_stock,
        current_weighted_average_cost = v_new_wac,
        is_costed = (v_new_wac > 0),
        updated_at = now()
    WHERE id = p_target_item_id;

    -- 6. Dynamic FK Zero-Orphan Verification across ALL pg_constraint references before Hard-Delete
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
        USING p_source_item_id;

        IF v_rem_count > 0 THEN
            RAISE EXCEPTION 'merge_orphan_references_remain: % rows remain in %.%(%) referencing source item %',
                v_rem_count, v_fk.schema_name, v_fk.table_name, v_fk.column_name, p_source_item_id;
        END IF;
    END LOOP;

    -- 7. Hard-Delete Source Item (Zero Ghost Records)
    DELETE FROM public.inventory_items
    WHERE id = p_source_item_id;

    -- 8. Deactivate Source Group if orphan (no remaining items)
    IF v_source.group_id IS NOT NULL AND (v_target_group_id IS NULL OR v_source.group_id <> v_target_group_id) THEN
        IF NOT EXISTS (SELECT 1 FROM public.inventory_items WHERE group_id = v_source.group_id AND is_active = true) THEN
            UPDATE public.logical_ingredient_groups
            SET is_active = false,
                updated_at = now()
            WHERE id = v_source.group_id;
        END IF;
    END IF;

    -- 9. Audit Log
    INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_values, new_values)
    VALUES (
        p_performed_by,
        'MERGE',
        'inventory_items',
        p_target_item_id::text,
        jsonb_build_object(
            'source_item_id', p_source_item_id,
            'source_item_code', v_source.item_code,
            'source_name', v_source.name,
            'source_stock', v_source.current_stock
        ),
        jsonb_build_object(
            'target_item_id', p_target_item_id,
            'target_item_code', v_target.item_code,
            'target_name', v_target.name,
            'consolidated_stock', v_new_stock,
            'consolidated_wac', v_new_wac,
            'unit_factor', v_unit_factor,
            'hard_deleted_source', true
        )
    );

    RETURN jsonb_build_object(
        'success', true,
        'hard_deleted', true,
        'source_item_code', v_source.item_code,
        'target_item_code', v_target.item_code,
        'unit_factor', v_unit_factor,
        'consolidated_stock', v_new_stock,
        'consolidated_wac', v_new_wac,
        'purchase_lines_reassigned', v_lines_updated,
        'stock_movements_reassigned', v_movements_updated,
        'aliases_added', v_aliases_added
    );
END;
$function$;
