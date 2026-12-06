-- Migration: 20261207030000_fix_packaging_recalc_and_snapshot.sql
-- 1. Harden recalculate_packaging_unit_history against multi-line same-item invoices (single-row ctid match on stock_movements)
-- 2. Sync ledger_expected in 2026-11 closing_snapshot for DIS-002 (80) and AAT-007 (289000)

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
  v_mov_id uuid;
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
    ORDER BY pl.purchase_id, pl.sort_order, pl.id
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

    -- Select a single matching stock_movement row deterministically so duplicate-item lines never raise cardinality_violation
    SELECT sm.id, sm.destination_location_id
      INTO v_mov_id, v_loc_id
    FROM public.stock_movements sm
    WHERE sm.reference_type = 'purchase_header'
      AND sm.reference_id = v_line.purchase_id
      AND sm.item_id = v_line.item_id
      AND sm.movement_type = 'purchase'
      AND sm.quantity = v_line.quantity
    ORDER BY sm.created_at ASC, sm.id ASC
    LIMIT 1
    FOR UPDATE;

    IF v_mov_id IS NOT NULL THEN
      UPDATE public.stock_movements
      SET quantity = v_new_qty,
          unit_cost = v_new_rate,
          total_value = v_line.total_amount
      WHERE id = v_mov_id;
    END IF;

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

-- Sync ledger_expected in 2026-11 closing_snapshot for DIS-002 (80) and AAT-007 (289000)
UPDATE public.inventory_counts c
SET closing_snapshot = (
  SELECT jsonb_agg(
    CASE
      WHEN (elem->>'item_id')::uuid = 'c92b8e26-2b0d-409b-8ff5-663aaf0357eb'
        THEN jsonb_set(elem, '{ledger_expected}', '80'::jsonb)
      WHEN (elem->>'item_id')::uuid = '60de99a4-8c8b-4c5d-ad62-ed94c5eadf05'
        THEN jsonb_set(elem, '{ledger_expected}', '289000'::jsonb)
      ELSE elem
    END
  )
  FROM jsonb_array_elements(c.closing_snapshot) elem
)
WHERE c.id = 'fa0a8b56-7073-43f1-849e-c69a33fdca0f';
