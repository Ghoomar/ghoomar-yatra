-- Migration: 20261206180000_fix_closing_edit_units_and_valuation.sql
-- 1. Fix DIS-002 stale conversion_factor (2500 -> 50 matching verified 1 pkt = 50 pcs rule) and prevent rebase_inventory_item from squaring secondary_unit factor.
-- 2. Prioritize verified yatra_ingredient_unit_conversions over secondary_unit_id in month_end_unit_factor.
-- 3. Fix item_location_stocks_quantity_check failure in admin_edit_finalized_month_end_count (no negative VALUES in INSERT ... ON CONFLICT)
--    and keep inventory_count_items consistently in current base units.
-- 4. Enrich month_end_consumption view with current unit metadata, unit_cost, purchase_value, and recorded Store Issues consumption + values.

-- 1a. Fix DIS-002 stale secondary_unit conversion_factor (2500 -> 50)
UPDATE public.inventory_items
SET conversion_factor = 50,
    updated_at = now()
WHERE id = 'c92b8e26-2b0d-409b-8ff5-663aaf0357eb'
  AND conversion_factor = 2500;

-- 1b. Fix rebase_inventory_item when secondary_unit_id = p_old
DO $$
DECLARE
  target regprocedure := 'public.rebase_inventory_item(uuid,uuid,jsonb,numeric,boolean,uuid,numeric)'::regprocedure;
  definition text := pg_get_functiondef(target);
  old_expr text := 'conversion_factor=case when edits.secondary_unit_id is null or edits.secondary_unit_id=new_unit then 1 else edits.conversion_factor*f end';
  new_expr text := 'conversion_factor=case when edits.secondary_unit_id is null or edits.secondary_unit_id=new_unit then 1 when edits.secondary_unit_id=p_old then f else edits.conversion_factor*f end';
BEGIN
  IF strpos(definition, old_expr) > 0 THEN
    EXECUTE replace(definition, old_expr, new_expr);
  END IF;
END $$;

-- 2. Prioritize verified yatra_ingredient_unit_conversions over potentially stale secondary_unit_id
CREATE OR REPLACE FUNCTION public.month_end_unit_factor(sku uuid, choice uuid)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT CASE
    WHEN choice = i.unit_id THEN 1
    WHEN pack.id IS NOT NULL THEN pack.pack_size_in_base_units
    ELSE COALESCE(
      public.month_end_standard_factor(selected.symbol, base.symbol),
      verified.factor,
      CASE WHEN i.secondary_unit_id = choice AND i.conversion_factor > 0 THEN i.conversion_factor ELSE NULL END
    )
  END
  FROM public.inventory_items i
  JOIN public.units base ON base.id = i.unit_id
  LEFT JOIN public.units selected ON selected.id = choice
  LEFT JOIN public.item_packaging_units pack ON pack.id = choice AND pack.inventory_item_id = i.id AND pack.is_active
  LEFT JOIN LATERAL (
    SELECT f.factor
    FROM public.yatra_ingredient_unit_conversions c
    CROSS JOIN LATERAL (
      SELECT COALESCE(
        public.month_end_standard_factor(selected.symbol, c.from_unit) * c.multiplier * public.month_end_standard_factor(c.to_unit, base.symbol),
        public.month_end_standard_factor(selected.symbol, c.to_unit) / NULLIF(c.multiplier, 0) * public.month_end_standard_factor(c.from_unit, base.symbol)
      ) AS factor
    ) f
    WHERE f.factor IS NOT NULL
      AND c.is_verified
      AND c.multiplier > 0
      AND (c.inventory_item_id = i.id OR (c.inventory_item_id IS NULL AND c.ingredient_group_id = i.group_id))
    ORDER BY (c.inventory_item_id IS NOT NULL) DESC, c.verified_at DESC NULLS LAST, c.id
    LIMIT 1
  ) verified ON true
  WHERE i.id = sku
$$;

-- 3. Fix admin_edit_finalized_month_end_count (avoid negative VALUES in INSERT ... ON CONFLICT & keep inventory_count_items in current base unit)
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
    -- 1. Strict Admin Role Verification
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

    -- 3. Lock tables in canonical order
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
        SELECT pack_unit_name INTO v_unit_symbol
        FROM public.item_packaging_units
        WHERE id = p_unit_id AND inventory_item_id = p_item_id;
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

    -- Convert entered quantity -> current base unit -> snapshot unit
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

    -- 7. Update authoritative inventory_count_items row in current base unit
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

    -- 8. Reconcile Stock Balance & Single Count Adjustment Movement (never negative INSERT tuple, never silently clamp)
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

-- 4. Enrich month_end_consumption view (append new columns cleanly at the end so existing callers remain intact)
CREATE OR REPLACE VIEW public.month_end_consumption WITH (security_invoker = true) AS
SELECT
  h.id AS count_id,
  h.closing_period,
  h.closing_location,
  h.approved_at,
  j.item_id,
  j.sku,
  j.name,
  j.name_hi,
  j.symbol,
  j.unit_id,
  j.scale,
  j.opening,
  j.physical,
  j.expected,
  j.entered,
  m.qty AS purchases,
  j.opening + m.qty - j.physical AS consumption,
  (j.opening - j.physical) * i.closing_unit_scale / j.scale + COALESCE(p.purchases, 0) AS consumption_current_unit,
  i.closing_unit_scale AS current_scale,
  i.unit_id AS current_unit_id,
  u_curr.symbol AS current_symbol,
  u_curr.symbol_hi AS current_symbol_hi,
  u_snap.symbol_hi AS symbol_hi,
  COALESCE(NULLIF(i.current_weighted_average_cost * i.closing_unit_scale / NULLIF(j.scale, 0), 0), j.wac_cost, 0) AS unit_cost,
  i.is_costed,
  COALESCE(pv.pur_val, 0) AS purchase_value,
  COALESCE(iss.qty, 0) * j.scale / NULLIF(i.closing_unit_scale, 0) AS recorded_consumption,
  iss.val AS recorded_consumption_value
FROM public.inventory_counts h
CROSS JOIN LATERAL jsonb_to_recordset(h.closing_snapshot) AS j(
  item_id uuid,
  sku text,
  name text,
  name_hi text,
  symbol text,
  unit_id uuid,
  scale numeric,
  opening numeric,
  physical numeric,
  expected numeric,
  entered boolean,
  wac_cost numeric
)
JOIN public.inventory_items i ON i.id = j.item_id
JOIN public.units u_curr ON u_curr.id = i.unit_id
LEFT JOIN public.units u_snap ON u_snap.id = j.unit_id
LEFT JOIN LATERAL public.month_end_movements(
  h.closing_location,
  h.closing_period,
  (h.closing_period + interval '1 month - 1 day')::date
) p ON p.item_id = j.item_id
CROSS JOIN LATERAL (SELECT COALESCE(p.purchases, 0) * j.scale / i.closing_unit_scale AS qty) m
LEFT JOIN LATERAL (
  SELECT COALESCE(SUM(pl.total_amount), 0) AS pur_val
  FROM public.purchase_lines pl
  JOIN public.purchase_headers ph ON ph.id = pl.purchase_id
  WHERE pl.item_id = j.item_id
    AND COALESCE(ph.purchase_date, ph.business_date) BETWEEN h.closing_period AND (h.closing_period + interval '1 month - 1 day')::date
    AND COALESCE(ph.status, 'approved') NOT IN ('cancelled', 'draft')
) pv ON true
LEFT JOIN LATERAL (
  SELECT
    SUM(ABS(sm.quantity)) AS qty,
    SUM(ABS(COALESCE(sm.total_value, sm.quantity * COALESCE(sm.unit_cost, 0)))) AS val
  FROM public.stock_movements sm
  WHERE sm.item_id = j.item_id
    AND (h.closing_location IS NULL OR h.closing_location = sm.source_location_id)
    AND sm.business_date BETWEEN h.closing_period AND (h.closing_period + interval '1 month - 1 day')::date
    AND sm.movement_type IN ('issue', 'consumption_issue', 'consumption', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss')
) iss ON true
WHERE h.status = 'approved'
  AND h.closing_snapshot IS NOT NULL
  AND (current_user = 'service_role' OR public.has_permission('inventory.count'));
