-- Migration: 20270102040000_fix_packaging_default_clear.sql
-- Purpose:
--   1. Clear dangling inventory_items.default_purchase_unit_key when fn_admin_manage_packaging_unit
--      explicitly sets is_default = false on the currently default packaging unit.
--   2. Clear pack_unit_id when pack_unit_name is renamed without explicitly supplying pack_unit_id,
--      so countUnits() displays the edited pack name rather than the stale linked unit symbol.
-- Safety: Strictly idempotent, pg-safeupdate-compliant, executes locked to service_role only.

CREATE OR REPLACE FUNCTION public.fn_admin_manage_packaging_unit(
  p_action text,
  p_item_id uuid,
  p_packaging_id uuid,
  p_payload jsonb,
  p_actor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item public.inventory_items%rowtype;
  v_pack public.item_packaging_units%rowtype;
  v_name text;
  v_unit_id uuid;
  v_size numeric;
  v_brand text;
  v_is_default boolean;
  v_ref_count bigint := 0;
  v_child_count bigint := 0;
  v_mode text := 'updated';
  v_old_values jsonb := NULL;
  v_new_values jsonb := NULL;
BEGIN
  IF p_item_id IS NULL THEN
    RAISE EXCEPTION 'ITEM_REQUIRED';
  END IF;

  SELECT * INTO v_item
  FROM public.inventory_items
  WHERE id = p_item_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ITEM_NOT_FOUND';
  END IF;

  IF p_action = 'add' THEN
    v_name := NULLIF(btrim(COALESCE(p_payload->>'pack_unit_name', '')), '');
    v_size := NULLIF(btrim(COALESCE(p_payload->>'pack_size_in_base_units', '')), '')::numeric;
    v_unit_id := NULLIF(btrim(COALESCE(p_payload->>'pack_unit_id', '')), '')::uuid;
    v_brand := COALESCE(NULLIF(btrim(COALESCE(p_payload->>'brand_name', '')), ''), COALESCE(NULLIF(btrim(v_item.brand_name), ''), 'Generic'));
    v_is_default := COALESCE((p_payload->>'is_default')::boolean, false);

    IF v_name IS NULL THEN
      RAISE EXCEPTION 'PACK_NAME_REQUIRED';
    END IF;
    IF v_size IS NULL OR v_size <= 0 THEN
      RAISE EXCEPTION 'PACK_SIZE_INVALID';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.item_packaging_units
      WHERE inventory_item_id = p_item_id
        AND is_active = true
        AND lower(btrim(pack_unit_name)) = lower(v_name)
        AND abs(pack_size_in_base_units - v_size) <= 0.0001
    ) THEN
      RAISE EXCEPTION 'DUPLICATE_PACKAGING_UNIT';
    END IF;

    IF v_is_default THEN
      UPDATE public.item_packaging_units
      SET is_default = false, updated_at = now()
      WHERE inventory_item_id = p_item_id AND is_default = true;
    END IF;

    INSERT INTO public.item_packaging_units (
      inventory_item_id,
      brand_name,
      pack_unit_id,
      pack_unit_name,
      pack_size_in_base_units,
      is_default,
      is_active
    ) VALUES (
      p_item_id,
      v_brand,
      v_unit_id,
      v_name,
      v_size,
      v_is_default,
      true
    )
    RETURNING * INTO v_pack;

    IF v_is_default THEN
      UPDATE public.inventory_items
      SET default_purchase_unit_key = 'pkg:' || v_pack.id::text, updated_at = now()
      WHERE id = p_item_id;
    END IF;

    v_mode := 'added';
    v_new_values := to_jsonb(v_pack);

    INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_values, new_values)
    VALUES (p_actor_id, 'CREATE', 'item_packaging_units', v_pack.id::text, NULL, v_new_values);

  ELSIF p_action = 'update' THEN
    IF p_packaging_id IS NULL THEN
      RAISE EXCEPTION 'PACKAGING_ID_REQUIRED';
    END IF;

    SELECT * INTO v_pack
    FROM public.item_packaging_units
    WHERE id = p_packaging_id AND inventory_item_id = p_item_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PACKAGING_NOT_FOUND';
    END IF;

    v_old_values := to_jsonb(v_pack);
    v_name := COALESCE(NULLIF(btrim(COALESCE(p_payload->>'pack_unit_name', '')), ''), v_pack.pack_unit_name);
    v_size := CASE
      WHEN p_payload ? 'pack_size_in_base_units' AND NULLIF(btrim(p_payload->>'pack_size_in_base_units'), '') IS NOT NULL
        THEN btrim(p_payload->>'pack_size_in_base_units')::numeric
      ELSE v_pack.pack_size_in_base_units
    END;
    v_unit_id := CASE
      WHEN p_payload ? 'pack_unit_id' THEN NULLIF(btrim(COALESCE(p_payload->>'pack_unit_id', '')), '')::uuid
      WHEN lower(btrim(v_name)) IS DISTINCT FROM lower(btrim(v_pack.pack_unit_name)) THEN NULL
      ELSE v_pack.pack_unit_id
    END;
    v_brand := CASE
      WHEN p_payload ? 'brand_name' THEN COALESCE(NULLIF(btrim(COALESCE(p_payload->>'brand_name', '')), ''), 'Generic')
      ELSE v_pack.brand_name
    END;
    v_is_default := CASE
      WHEN p_payload ? 'is_default' THEN COALESCE((p_payload->>'is_default')::boolean, false)
      ELSE v_pack.is_default
    END;

    IF v_size <= 0 THEN
      RAISE EXCEPTION 'PACK_SIZE_INVALID';
    END IF;

    IF abs(v_size - v_pack.pack_size_in_base_units) > 0.0001 THEN
      SELECT count(*) INTO v_ref_count
      FROM public.purchase_lines
      WHERE packaging_unit_id = p_packaging_id;

      IF v_ref_count > 0 THEN
        RAISE EXCEPTION 'PACKAGING_IN_USE_CANNOT_RESIZE';
      END IF;
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.item_packaging_units
      WHERE inventory_item_id = p_item_id
        AND id <> p_packaging_id
        AND is_active = true
        AND lower(btrim(pack_unit_name)) = lower(v_name)
        AND abs(pack_size_in_base_units - v_size) <= 0.0001
    ) THEN
      RAISE EXCEPTION 'DUPLICATE_PACKAGING_UNIT';
    END IF;

    IF v_is_default THEN
      UPDATE public.item_packaging_units
      SET is_default = false, updated_at = now()
      WHERE inventory_item_id = p_item_id AND id <> p_packaging_id AND is_default = true;
    END IF;

    UPDATE public.item_packaging_units
    SET
      pack_unit_name = v_name,
      pack_unit_id = v_unit_id,
      pack_size_in_base_units = v_size,
      brand_name = v_brand,
      is_default = v_is_default,
      updated_at = now()
    WHERE id = p_packaging_id AND inventory_item_id = p_item_id
    RETURNING * INTO v_pack;

    IF v_is_default THEN
      UPDATE public.inventory_items
      SET default_purchase_unit_key = 'pkg:' || v_pack.id::text, updated_at = now()
      WHERE id = p_item_id;
    ELSIF p_payload ? 'is_default' AND v_item.default_purchase_unit_key = 'pkg:' || p_packaging_id::text THEN
      UPDATE public.inventory_items
      SET default_purchase_unit_key = NULL, updated_at = now()
      WHERE id = p_item_id;
    END IF;

    v_mode := 'updated';
    v_new_values := to_jsonb(v_pack);

    INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_values, new_values)
    VALUES (p_actor_id, 'UPDATE', 'item_packaging_units', p_packaging_id::text, v_old_values, v_new_values);

  ELSIF p_action = 'delete' THEN
    IF p_packaging_id IS NULL THEN
      RAISE EXCEPTION 'PACKAGING_ID_REQUIRED';
    END IF;

    SELECT * INTO v_pack
    FROM public.item_packaging_units
    WHERE id = p_packaging_id AND inventory_item_id = p_item_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PACKAGING_NOT_FOUND';
    END IF;

    v_old_values := to_jsonb(v_pack);

    SELECT count(*) INTO v_ref_count
    FROM public.purchase_lines
    WHERE packaging_unit_id = p_packaging_id;

    SELECT count(*) INTO v_child_count
    FROM public.item_packaging_units
    WHERE parent_packaging_unit_id = p_packaging_id;

    IF v_ref_count = 0 AND v_child_count = 0 THEN
      DELETE FROM public.item_packaging_units
      WHERE id = p_packaging_id AND inventory_item_id = p_item_id;
      v_mode := 'deleted';
    ELSE
      UPDATE public.item_packaging_units
      SET is_active = false, is_default = false, updated_at = now()
      WHERE id = p_packaging_id AND inventory_item_id = p_item_id;
      v_mode := 'deactivated';
    END IF;

    IF v_item.default_purchase_unit_key = 'pkg:' || p_packaging_id::text THEN
      UPDATE public.inventory_items
      SET default_purchase_unit_key = NULL, updated_at = now()
      WHERE id = p_item_id;
    END IF;

    INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, old_values, new_values)
    VALUES (
      p_actor_id,
      CASE WHEN v_mode = 'deleted' THEN 'DELETE' ELSE 'UPDATE' END,
      'item_packaging_units',
      p_packaging_id::text,
      v_old_values,
      jsonb_build_object('mode', v_mode, 'referenced_purchase_lines', v_ref_count, 'child_packs', v_child_count)
    );
  ELSE
    RAISE EXCEPTION 'INVALID_PACKAGING_ACTION';
  END IF;

  RETURN jsonb_build_object(
    'mode', v_mode,
    'packagingId', COALESCE(v_pack.id, p_packaging_id),
    'referencedPurchaseLines', v_ref_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_admin_manage_packaging_unit(text, uuid, uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_admin_manage_packaging_unit(text, uuid, uuid, jsonb, uuid) TO service_role;
