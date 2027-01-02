-- =============================================================================
-- Migration: 20270102223000_fix_rebase_vendor_items_precision.sql
-- Purpose: Fix false "Conversion exceeds stored precision in vendor_items"
--          (and sibling tables) in public.rebase_inventory_item():
--          1. Identity factor fast-path (f = 1): skip numeric rescaling and
--             false precision rejections for unchanged values (pure relabel).
--          2. Align vendor_items.last_purchase_rate scale to actual numeric(16,6)
--             instead of stale hardcoded scale 2.
--          3. Check TRUE numeric(precision, scale) overflow (integer digits
--             >= 10^(p-s)) rather than falsely rejecting normal fractional
--             rounding (e.g. ml -> btl with 1/750 or 1/2000), and round
--             rescaled values cleanly to each column's actual stored scale.
--          4. Keep employee_uniform_issue_items.quantity strictly integer-safe.
-- Notes:
--   - Strictly idempotent & pg-safeupdate compliant (explicit WHERE on every UPDATE).
--   - Preserves exact function signature, search_path, and service_role-only grants.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.rebase_inventory_item(
  p_item uuid,
  p_old uuid,
  p_fields jsonb,
  p_factor numeric,
  p_confirmed boolean,
  p_actor uuid,
  p_stock numeric
)
RETURNS inventory_items
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  original inventory_items;
  edits inventory_items;
  new_unit uuid;
  old_symbol text;
  new_symbol text;
  f numeric;
  standard numeric;
  group_unit uuid;
  group_symbol text;
  group_factor numeric;
begin
  select * into strict original from inventory_items where id = p_item for update;
  if original.unit_id is distinct from p_old or original.current_stock is distinct from p_stock then
    raise exception 'Stock or base unit changed. Reopen the item to review the current quantity.';
  end if;

  edits := jsonb_populate_record(original, p_fields);
  new_unit := edits.unit_id;
  select lower(symbol) into strict old_symbol from units where id = p_old;
  select lower(symbol) into strict new_symbol from units where id = new_unit;
  if new_unit = p_old then
    raise exception 'Base unit already changed';
  end if;

  if (old_symbol in ('mg','g','gm','kg','t','tonne') and new_symbol in ('mg','g','gm','kg','t','tonne')) or
     (old_symbol in ('ml','l','ltr') and new_symbol in ('ml','l','ltr')) then
    standard := fn_get_unit_conversion_factor(p_old, new_unit);
  end if;

  f := coalesce(standard, p_factor);
  if f is null or f <= 0 or f::text in ('NaN','Infinity') or (standard is null and p_confirmed is not true) then
    raise exception 'A confirmed positive conversion factor is required';
  end if;
  if f <> p_factor then
    raise exception 'Conversion factor changed';
  end if;

  if f <> 1 then
    -- True numeric(precision, scale) overflow checks matching live schema:
    --   inventory_items.current_stock: numeric(12,3) -> < 1e9
    --   inventory_items.minimum_stock / preferred_stock: numeric(10,2) -> < 1e8
    --   inventory_items.current_weighted_average_cost: numeric(16,6) -> < 1e10
    if abs(round(coalesce(original.current_stock, 0) * f, 3)) >= 1000000000
       or abs(round(coalesce(edits.minimum_stock, 0) * f, 2)) >= 100000000
       or abs(round(coalesce(edits.preferred_stock, 0) * f, 2)) >= 100000000
       or abs(round(coalesce(original.current_weighted_average_cost, 0) / f, 6)) >= 10000000000
    then
      raise exception 'Conversion exceeds inventory precision';
    end if;

    -- stock_movements: quantity numeric(12,3), unit_cost numeric(16,6)
    if exists (
      select 1 from stock_movements
      where item_id = p_item
        and (
          abs(round(coalesce(quantity, 0) * f, 3)) >= 1000000000
          or abs(round(coalesce(unit_cost, 0) / f, 6)) >= 10000000000
        )
    ) then
      raise exception 'Conversion exceeds stored precision in stock_movements';
    end if;

    -- item_location_stocks: quantity numeric(15,3)
    if exists (
      select 1 from item_location_stocks
      where item_id = p_item
        and abs(round(coalesce(quantity, 0) * f, 3)) >= 1000000000000
    ) then
      raise exception 'Conversion exceeds stored precision in item_location_stocks';
    end if;

    -- purchase_lines: quantity numeric(12,3), rate numeric(16,6)
    if exists (
      select 1 from purchase_lines
      where item_id = p_item
        and (
          abs(round(coalesce(quantity, 0) * f, 3)) >= 1000000000
          or abs(round(coalesce(rate, 0) / f, 6)) >= 10000000000
        )
    ) then
      raise exception 'Conversion exceeds stored precision in purchase_lines';
    end if;

    -- consumption_issue_items: quantity numeric(12,3), unit_cost numeric(12,2)
    if exists (
      select 1 from consumption_issue_items
      where item_id = p_item
        and (
          abs(round(coalesce(quantity, 0) * f, 3)) >= 1000000000
          or abs(round(coalesce(unit_cost, 0) / f, 2)) >= 10000000000
        )
    ) then
      raise exception 'Conversion exceeds stored precision in consumption_issue_items';
    end if;

    -- inventory_count_items: expected/physical/variance_quantity numeric(12,3)
    if exists (
      select 1 from inventory_count_items
      where item_id = p_item
        and (
          abs(round(coalesce(expected_quantity, 0) * f, 3)) >= 1000000000
          or abs(round(coalesce(physical_quantity, 0) * f, 3)) >= 1000000000
          or abs(round(coalesce(variance_quantity, 0) * f, 3)) >= 1000000000
        )
    ) then
      raise exception 'Conversion exceeds stored precision in inventory_count_items';
    end if;

    -- vendor_items: last_purchase_rate numeric(16,6) (was wrongly checked at scale 2!)
    if exists (
      select 1 from vendor_items
      where inventory_item_id = p_item
        and last_purchase_rate is not null
        and abs(round(last_purchase_rate / f, 6)) >= 10000000000
    ) then
      raise exception 'Conversion exceeds stored precision in vendor_items';
    end if;

    -- physical_asset_status_ledger: quantity numeric(10,2)
    if exists (
      select 1 from physical_asset_status_ledger
      where item_id = p_item
        and abs(round(coalesce(quantity, 0) * f, 2)) >= 100000000
    ) then
      raise exception 'Conversion exceeds stored precision in physical_asset_status_ledger';
    end if;

    -- employee_uniform_issue_items: quantity integer (strict whole-unit count)
    if exists (
      select 1 from employee_uniform_issue_items
      where item_id = p_item
        and quantity is not null
        and (
          quantity * f <> round(quantity * f, 0)
          or abs(round(quantity * f, 0)) > 2147483647
        )
    ) then
      raise exception 'Conversion exceeds stored precision in employee_uniform_issue_items';
    end if;

    -- Perform rounded rescaling updates (all with explicit WHERE clauses for pg-safeupdate)
    update stock_movements
      set quantity = round(quantity * f, 3),
          unit_cost = round(unit_cost / f, 6)
      where item_id = p_item;

    update item_location_stocks
      set quantity = round(quantity * f, 3)
      where item_id = p_item;

    update purchase_lines
      set quantity = round(quantity * f, 3),
          conversion_factor_snapshot = conversion_factor_snapshot * f,
          rate = round(rate / f, 6),
          unit_id = new_unit
      where item_id = p_item;

    update consumption_issue_items
      set quantity = round(quantity * f, 3),
          unit_cost = round(unit_cost / f, 2)
      where item_id = p_item;

    update inventory_count_items
      set expected_quantity = round(expected_quantity * f, 3),
          physical_quantity = round(physical_quantity * f, 3),
          variance_quantity = round(variance_quantity * f, 3)
      where item_id = p_item;

    update purchase_request_lines
      set requested_quantity = requested_quantity * f,
          approved_quantity = approved_quantity * f,
          conversion_factor_snapshot = conversion_factor_snapshot * f,
          stock_at_request = stock_at_request * f,
          min_par_snapshot = min_par_snapshot * f,
          max_par_snapshot = max_par_snapshot * f,
          estimated_unit_rate = estimated_unit_rate / f
      where item_id = p_item;

    update item_packaging_units
      set pack_size_in_base_units = pack_size_in_base_units * f
      where inventory_item_id = p_item;

    update vendor_items
      set last_purchase_rate = round(last_purchase_rate / f, 6)
      where inventory_item_id = p_item;

    update physical_asset_status_ledger
      set quantity = round(quantity * f, 2)
      where item_id = p_item;

    update employee_uniform_issue_items
      set quantity = round(quantity * f, 0)::integer
      where item_id = p_item;
  else
    -- Identity factor fast-path (f = 1): pure unit relabel without numeric rescaling.
    update purchase_lines
      set unit_id = new_unit
      where item_id = p_item;
  end if;

  -- Historical pack counts and pack prices, extended money values, and recipe quantities in explicitly named units stay meaningful.
  if standard is null then
    select g.base_unit_id, lower(u.symbol) into group_unit, group_symbol
      from logical_ingredient_groups g
      join units u on u.id = g.base_unit_id
      where g.id = original.group_id;
    group_factor := fn_get_unit_conversion_factor(p_old, group_unit, p_item);

    update yatra_ingredient_unit_conversions
      set multiplier = case when lower(from_unit) = old_symbol then f else 1 / f end,
          is_verified = true,
          verified_by = p_actor,
          verified_at = now()
      where inventory_item_id = p_item
        and (
          (lower(from_unit) = old_symbol and lower(to_unit) = new_symbol)
          or (lower(from_unit) = new_symbol and lower(to_unit) = old_symbol)
        );
    if not found then
      insert into yatra_ingredient_unit_conversions(inventory_item_id, from_unit, to_unit, multiplier, is_verified, verified_by, verified_at)
      values (p_item, old_symbol, new_symbol, f, true, p_actor, now());
    end if;

    if group_unit is not null and group_unit not in (p_old, new_unit) and group_factor > 0 then
      update yatra_ingredient_unit_conversions
        set multiplier = group_factor / f,
            verified_by = p_actor,
            verified_at = now(),
            is_verified = true
        where inventory_item_id = p_item
          and lower(from_unit) = new_symbol
          and lower(to_unit) = group_symbol;
      if not found then
        insert into yatra_ingredient_unit_conversions(inventory_item_id, from_unit, to_unit, multiplier, is_verified, verified_by, verified_at)
        values (p_item, new_symbol, group_symbol, group_factor / f, true, p_actor, now());
      end if;
    end if;
  end if;

  perform set_config('yatra.rebase_item', p_item::text, true);
  update inventory_items
    set unit_id = new_unit,
        closing_unit_scale = original.closing_unit_scale * f,
        current_stock = case when f = 1 then original.current_stock else round(original.current_stock * f, 3) end,
        current_weighted_average_cost = case when f = 1 then original.current_weighted_average_cost else round(original.current_weighted_average_cost / f, 6) end,
        minimum_stock = case when f = 1 then edits.minimum_stock else round(edits.minimum_stock * f, 2) end,
        preferred_stock = case when f = 1 then edits.preferred_stock else round(edits.preferred_stock * f, 2) end,
        max_stock_level = case when f = 1 then edits.max_stock_level else edits.max_stock_level * f end,
        conversion_factor = case
          when edits.secondary_unit_id is null or edits.secondary_unit_id = new_unit then 1
          when edits.secondary_unit_id = p_old then f
          else edits.conversion_factor * f
        end,
        item_code = edits.item_code,
        name = edits.name,
        name_hi = edits.name_hi,
        name_hi_is_custom = edits.name_hi_is_custom,
        category_id = edits.category_id,
        inventory_class = edits.inventory_class,
        secondary_unit_id = edits.secondary_unit_id,
        storage_type = edits.storage_type,
        shelf_life_days = edits.shelf_life_days,
        abc_class = edits.abc_class,
        abc_risk = edits.abc_risk,
        replenishment_frequency = edits.replenishment_frequency,
        notes = edits.notes,
        is_active = edits.is_active,
        group_id = edits.group_id,
        updated_at = now()
    where id = p_item
    returning * into edits;

  return edits;
end
$function$;

revoke all on function public.rebase_inventory_item(uuid, uuid, jsonb, numeric, boolean, uuid, numeric) from public, anon, authenticated;
grant execute on function public.rebase_inventory_item(uuid, uuid, jsonb, numeric, boolean, uuid, numeric) to service_role;
