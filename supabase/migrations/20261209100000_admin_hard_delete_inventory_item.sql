-- Admin-only atomic hard-delete and dependency check for inventory items (including Physical Assets).

CREATE OR REPLACE FUNCTION public.admin_check_inventory_item_dependencies(p_item_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_item RECORD;
    v_purchase_lines int := 0;
    v_purchase_req_lines int := 0;
    v_stock_movements int := 0;
    v_count_items int := 0;
    v_issue_items int := 0;
    v_uniform_items int := 0;
    v_asset_ledger int := 0;
    v_nonzero_locations int := 0;
    v_nonzero_stock numeric := 0;
    v_recipe_pins int := 0;
    v_deps jsonb := '[]'::jsonb;
    v_total int := 0;
BEGIN
    SELECT id, item_code, name, inventory_class, group_id, is_active
    INTO v_item
    FROM public.inventory_items
    WHERE id = p_item_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'item_not_found: Inventory item % not found', p_item_id;
    END IF;

    SELECT count(*)::int INTO v_purchase_lines FROM public.purchase_lines WHERE item_id = p_item_id;
    SELECT count(*)::int INTO v_purchase_req_lines FROM public.purchase_request_lines WHERE item_id = p_item_id;
    SELECT count(*)::int INTO v_stock_movements FROM public.stock_movements WHERE item_id = p_item_id;
    SELECT count(*)::int INTO v_count_items FROM public.inventory_count_items WHERE item_id = p_item_id;
    SELECT count(*)::int INTO v_issue_items FROM public.consumption_issue_items WHERE item_id = p_item_id;
    SELECT count(*)::int INTO v_uniform_items FROM public.employee_uniform_issue_items WHERE item_id = p_item_id;
    SELECT count(*)::int INTO v_asset_ledger FROM public.physical_asset_status_ledger WHERE item_id = p_item_id;
    SELECT count(*)::int, COALESCE(SUM(ABS(quantity)), 0)
    INTO v_nonzero_locations, v_nonzero_stock
    FROM public.item_location_stocks
    WHERE item_id = p_item_id AND ABS(quantity) > 0;
    SELECT count(*)::int INTO v_recipe_pins FROM public.yatra_recipe_formulation_ingredients WHERE inventory_item_id = p_item_id;

    IF v_purchase_lines > 0 THEN
        v_deps := v_deps || jsonb_build_object('key', 'purchase_lines', 'count', v_purchase_lines);
    END IF;
    IF v_purchase_req_lines > 0 THEN
        v_deps := v_deps || jsonb_build_object('key', 'purchase_request_lines', 'count', v_purchase_req_lines);
    END IF;
    IF v_stock_movements > 0 THEN
        v_deps := v_deps || jsonb_build_object('key', 'stock_movements', 'count', v_stock_movements);
    END IF;
    IF v_count_items > 0 THEN
        v_deps := v_deps || jsonb_build_object('key', 'inventory_count_items', 'count', v_count_items);
    END IF;
    IF v_issue_items > 0 THEN
        v_deps := v_deps || jsonb_build_object('key', 'consumption_issue_items', 'count', v_issue_items);
    END IF;
    IF v_uniform_items > 0 THEN
        v_deps := v_deps || jsonb_build_object('key', 'employee_uniform_issue_items', 'count', v_uniform_items);
    END IF;
    IF v_asset_ledger > 0 THEN
        v_deps := v_deps || jsonb_build_object('key', 'physical_asset_status_ledger', 'count', v_asset_ledger);
    END IF;
    IF v_nonzero_locations > 0 THEN
        v_deps := v_deps || jsonb_build_object('key', 'active_stock', 'count', v_nonzero_locations, 'quantity', v_nonzero_stock);
    END IF;
    IF v_recipe_pins > 0 THEN
        v_deps := v_deps || jsonb_build_object('key', 'recipe_ingredients', 'count', v_recipe_pins);
    END IF;

    v_total := v_purchase_lines + v_purchase_req_lines + v_stock_movements + v_count_items +
               v_issue_items + v_uniform_items + v_asset_ledger + v_nonzero_locations + v_recipe_pins;

    RETURN jsonb_build_object(
        'canDelete', (v_total = 0),
        'totalDependencies', v_total,
        'dependencies', v_deps,
        'item', jsonb_build_object(
            'id', v_item.id,
            'item_code', v_item.item_code,
            'name', v_item.name,
            'inventory_class', v_item.inventory_class,
            'is_active', v_item.is_active
        )
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_hard_delete_inventory_item(
    p_item_id uuid,
    p_admin_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_role_name text;
    v_item RECORD;
    v_dep jsonb;
    v_group_used boolean := false;
    v_deleted_group boolean := false;
BEGIN
    SELECT r.name INTO v_role_name
    FROM public.profiles p
    JOIN public.roles r ON r.id = p.role_id
    WHERE p.id = p_admin_user_id AND COALESCE(p.is_active, true) = true;

    IF v_role_name IS NULL OR lower(v_role_name) <> 'admin' THEN
        RAISE EXCEPTION 'admin_delete_forbidden: Only Admin role users can delete inventory items or assets';
    END IF;

    SELECT * INTO v_item FROM public.inventory_items WHERE id = p_item_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'item_not_found: Inventory item % not found', p_item_id;
    END IF;

    v_dep := public.admin_check_inventory_item_dependencies(p_item_id);
    IF NOT COALESCE((v_dep->>'canDelete')::boolean, false) THEN
        RETURN jsonb_build_object(
            'deleted', false,
            'canDelete', false,
            'totalDependencies', (v_dep->>'totalDependencies')::int,
            'dependencies', v_dep->'dependencies'
        );
    END IF;

    -- Safe atomic removal of all dependent metadata/child rows
    DELETE FROM public.yatra_ingredient_unit_conversions WHERE inventory_item_id = p_item_id;
    DELETE FROM public.item_packaging_units WHERE inventory_item_id = p_item_id;
    DELETE FROM public.inventory_item_aliases WHERE item_id = p_item_id;
    DELETE FROM public.item_location_stocks WHERE item_id = p_item_id;
    DELETE FROM public.vendor_items WHERE inventory_item_id = p_item_id;
    DELETE FROM public.physical_asset_status_ledger WHERE item_id = p_item_id;
    UPDATE public.yatra_recipe_ingredients SET inventory_item_id = NULL WHERE inventory_item_id = p_item_id;

    DELETE FROM public.inventory_items WHERE id = p_item_id;

    -- Clean up orphaned single-item logical_ingredient_groups row if unreferenced elsewhere
    IF v_item.group_id IS NOT NULL THEN
        SELECT (
            EXISTS(SELECT 1 FROM public.inventory_items WHERE group_id = v_item.group_id)
            OR EXISTS(SELECT 1 FROM public.yatra_recipe_formulation_ingredients WHERE ingredient_group_id = v_item.group_id)
            OR EXISTS(SELECT 1 FROM public.yatra_recipe_ingredients WHERE ingredient_group_id = v_item.group_id)
            OR EXISTS(SELECT 1 FROM public.yatra_ingredient_unit_conversions WHERE ingredient_group_id = v_item.group_id)
        ) INTO v_group_used;

        IF NOT v_group_used THEN
            DELETE FROM public.inventory_item_aliases WHERE group_id = v_item.group_id;
            DELETE FROM public.logical_ingredient_groups WHERE id = v_item.group_id;
            v_deleted_group := true;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'deleted', true,
        'canDelete', true,
        'deletedItemId', p_item_id,
        'deletedGroup', v_deleted_group
    );
END;
$function$;
