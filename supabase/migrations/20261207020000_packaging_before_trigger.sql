-- Ensure nested item_packaging_units rows compute pack_size_in_base_units BEFORE INSERT/UPDATE
-- so INSERT ... RETURNING and downstream queries immediately observe the authoritative computed size.

CREATE OR REPLACE FUNCTION public.trg_before_ipu_compute_nested()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_parent_item uuid;
  v_parent_size numeric;
BEGIN
  IF NEW.parent_packaging_unit_id IS NOT NULL AND NEW.units_per_parent IS NOT NULL AND NEW.units_per_parent > 0 THEN
    IF NEW.parent_packaging_unit_id = NEW.id THEN
      RAISE EXCEPTION 'Packaging unit cannot reference itself as parent';
    END IF;
    SELECT inventory_item_id, pack_size_in_base_units
      INTO v_parent_item, v_parent_size
    FROM public.item_packaging_units
    WHERE id = NEW.parent_packaging_unit_id;

    IF v_parent_item IS NULL OR v_parent_item IS DISTINCT FROM NEW.inventory_item_id THEN
      RAISE EXCEPTION 'Nested packaging parent must belong to the same inventory item';
    END IF;

    IF v_parent_size IS NOT NULL AND v_parent_size > 0 THEN
      NEW.pack_size_in_base_units := ROUND((NEW.units_per_parent * v_parent_size)::numeric, 6);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ipu_before_compute_nested ON public.item_packaging_units;
CREATE TRIGGER trg_ipu_before_compute_nested
  BEFORE INSERT OR UPDATE OF parent_packaging_unit_id, units_per_parent
  ON public.item_packaging_units
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_before_ipu_compute_nested();
