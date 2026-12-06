-- Migration: 20261206110000_admin_edit_finalized_closing_and_purchase_idx.sql
-- 1. Adds indexes to accelerate per-item monthly purchase history queries.
-- 2. Adds atomic Admin-only RPC to edit finalized month-end closing counts (quantity + unit)
--    with zero double-adjustment across closing_snapshot, closing_totals, inventory_count_items,
--    stock_movements, item_location_stocks, and inventory_items.current_stock.

CREATE INDEX IF NOT EXISTS idx_purchase_lines_item_purchase
    ON public.purchase_lines (item_id, purchase_id);

CREATE INDEX IF NOT EXISTS idx_purchase_headers_eff_date
    ON public.purchase_headers (COALESCE(purchase_date, business_date), status);

CREATE OR REPLACE FUNCTION public.admin_edit_finalized_month_end_count(
    p_count_id uuid,
    p_item_id uuid,
    p_quantity numeric,
    p_unit_id uuid,
    p_admin_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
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
    v_new_variance numeric;
    v_new_variance_val numeric;
    v_diff numeric;
    v_diff_current_base numeric;
    v_curr_loc_qty numeric;
    v_mov record;
    v_new_mov_qty numeric;
    v_new_snapshot jsonb := '[]'::jsonb;
    v_new_totals jsonb;
    v_unit_symbol text;
BEGIN
    -- 1. Strict Admin Role Verification
    -- Always prefer auth.uid() when called directly from authenticated client; allow p_admin_user_id only from service_role.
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

    -- 2. Input Validation
    IF p_count_id IS NULL OR p_item_id IS NULL OR p_unit_id IS NULL THEN
        RAISE EXCEPTION 'count_missing';
    END IF;

    IF p_quantity IS NULL OR p_quantity < 0 OR p_quantity >= 1000000000 THEN
        RAISE EXCEPTION 'count_quantity';
    END IF;

    -- 3. Lock tables in canonical order to prevent race conditions / deadlocks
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

    -- 4. Resolve unit conversion factor to item's current base unit
    v_factor := public.month_end_unit_factor(p_item_id, p_unit_id);
    IF v_factor IS NULL OR v_factor <= 0 THEN
        RAISE EXCEPTION 'count_quantity';
    END IF;

    SELECT symbol INTO v_unit_symbol FROM public.units WHERE id = p_unit_id;
    IF v_unit_symbol IS NULL THEN
        SELECT pack_unit_name INTO v_unit_symbol FROM public.item_packaging_units WHERE id = p_unit_id AND inventory_item_id = p_item_id;
    END IF;

    -- 5. Find item in closing_snapshot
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
    v_wac := COALESCE((v_snap_entry->>'wac_cost')::numeric, v_item.current_weighted_average_cost, 0);
    v_new_variance := round(v_new_physical - v_expected, 3);
    v_new_variance_val := round(v_new_variance * v_wac, 2);
    v_diff := round(v_new_physical - v_old_physical, 3);
    v_diff_current_base := round(v_diff * v_item_scale / v_snap_scale, 3);

    -- 6. Rebuild closing_snapshot & update closing_totals
    v_snap_entry := jsonb_set(v_snap_entry, '{physical}', to_jsonb(v_new_physical));
    v_snap_entry := jsonb_set(v_snap_entry, '{entered}', 'true'::jsonb);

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

    -- 7. Update authoritative inventory_count_items row
    UPDATE public.inventory_count_items
    SET physical_quantity = v_new_physical,
        variance_quantity = v_new_variance,
        variance_value = v_new_variance_val
    WHERE count_id = p_count_id
      AND item_id = p_item_id;

    IF NOT FOUND THEN
        INSERT INTO public.inventory_count_items (
            count_id, item_id, expected_quantity, physical_quantity, variance_quantity, variance_value
        ) VALUES (
            p_count_id, p_item_id, v_expected, v_new_physical, v_new_variance, v_new_variance_val
        );
    END IF;

    -- 8. Reconcile Stock Balance & Single Count Adjustment Movement (ONLY for location counts, zero double-adjustment)
    IF v_count.closing_location IS NOT NULL AND v_diff_current_base <> 0 THEN
        SELECT COALESCE(quantity, 0) INTO v_curr_loc_qty
        FROM public.item_location_stocks
        WHERE item_id = p_item_id
          AND location_id = v_count.closing_location
        FOR UPDATE;

        IF COALESCE(v_curr_loc_qty, 0) + v_diff_current_base < 0 THEN
            RAISE EXCEPTION 'count_later_movements';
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
                    total_value = round(abs(v_new_mov_qty) * COALESCE(v_mov.unit_cost, v_wac, 0), 2)
                WHERE id = v_mov.id;
            END IF;
        ELSE
            INSERT INTO public.stock_movements (
                business_date, item_id, group_id, movement_type, quantity, unit_cost, total_value,
                destination_location_id, purpose, reference_id, reference_type, notes, created_by
            ) VALUES (
                v_count.business_date, p_item_id, v_item.group_id, 'count_adjustment',
                v_diff_current_base, COALESCE(v_wac, 0), round(abs(v_diff_current_base) * COALESCE(v_wac, 0), 2),
                v_count.closing_location, 'Monthly Physical Verification',
                p_count_id, 'inventory_counts',
                'Admin count correction: ' || trim_scale(p_quantity) || ' ' || COALESCE(v_unit_symbol, ''),
                v_actor
            );
        END IF;

        INSERT INTO public.item_location_stocks (item_id, location_id, quantity, updated_at)
        VALUES (p_item_id, v_count.closing_location, v_diff_current_base, now())
        ON CONFLICT (item_id, location_id)
        DO UPDATE SET
            quantity = item_location_stocks.quantity + v_diff_current_base,
            updated_at = now();

        UPDATE public.inventory_items
        SET current_stock = (
                SELECT COALESCE(SUM(quantity), 0)
                FROM public.item_location_stocks
                WHERE item_id = p_item_id
            ),
            updated_at = now()
        WHERE id = p_item_id;
    END IF;

    -- 9. Audit Log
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
            'stock_delta', v_diff_current_base
        )
    );

    RETURN jsonb_build_object(
        'success', true,
        'count_id', p_count_id,
        'item_id', p_item_id,
        'old_physical', v_old_physical,
        'new_physical', v_new_physical,
        'variance_quantity', v_new_variance,
        'stock_delta', v_diff_current_base
    );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_edit_finalized_month_end_count(uuid, uuid, numeric, uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.admin_edit_finalized_month_end_count(uuid, uuid, numeric, uuid, uuid) TO authenticated, service_role;
