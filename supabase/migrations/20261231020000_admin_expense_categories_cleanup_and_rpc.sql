-- Admin Settings Redesign: Hard-Delete Redundant/Fuel Expense Categories,
-- Case-Insensitive Unique Index, RLS, and Atomic Safe Delete/Merge RPC.
-- Strictly idempotent and pg-safeupdate-compliant (explicit WHERE on every UPDATE/DELETE).

-- 1. Permanent cleanup of 3 redundant/fuel rows in public.expense_categories
DO $$
DECLARE
  v_dup_maint_id UUID;
  v_keep_maint_id UUID;
  v_dup_staff_id UUID;
  v_keep_staff_id UUID;
  v_fuel_id UUID;
  v_fuel_refs INT;
BEGIN
  -- 1a. Maintenance & Repairs -> Repairs & Maintenance
  SELECT id INTO v_dup_maint_id FROM public.expense_categories WHERE lower(trim(name)) = 'maintenance & repairs' LIMIT 1;
  SELECT id INTO v_keep_maint_id FROM public.expense_categories WHERE lower(trim(name)) = 'repairs & maintenance' LIMIT 1;
  IF v_dup_maint_id IS NOT NULL AND v_keep_maint_id IS NOT NULL THEN
    UPDATE public.expenses SET category_id = v_keep_maint_id WHERE category_id = v_dup_maint_id;
    IF to_regclass('public.daily_cash_drawer_entries') IS NOT NULL THEN
      UPDATE public.daily_cash_drawer_entries
      SET expense_category_id = v_keep_maint_id, category_label = 'Repairs & Maintenance'
      WHERE expense_category_id = v_dup_maint_id;
    END IF;
    DELETE FROM public.expense_categories WHERE id = v_dup_maint_id;
  END IF;

  -- 1b. Staff Room Rent & Welfare -> Staff Welfare
  SELECT id INTO v_dup_staff_id FROM public.expense_categories WHERE lower(trim(name)) = 'staff room rent & welfare' LIMIT 1;
  SELECT id INTO v_keep_staff_id FROM public.expense_categories WHERE lower(trim(name)) = 'staff welfare' LIMIT 1;
  IF v_dup_staff_id IS NOT NULL AND v_keep_staff_id IS NOT NULL THEN
    UPDATE public.expenses SET category_id = v_keep_staff_id WHERE category_id = v_dup_staff_id;
    IF to_regclass('public.daily_cash_drawer_entries') IS NOT NULL THEN
      UPDATE public.daily_cash_drawer_entries
      SET expense_category_id = v_keep_staff_id, category_label = 'Staff Welfare'
      WHERE expense_category_id = v_dup_staff_id;
    END IF;
    DELETE FROM public.expense_categories WHERE id = v_dup_staff_id;
  END IF;

  -- 1c. Fuel & Generator -> permanent DELETE if 0 references (fallback deactivate only if live refs exist)
  SELECT id INTO v_fuel_id FROM public.expense_categories WHERE lower(trim(name)) = 'fuel & generator' LIMIT 1;
  IF v_fuel_id IS NOT NULL THEN
    SELECT count(*)::INT INTO v_fuel_refs FROM public.expenses WHERE category_id = v_fuel_id;
    IF to_regclass('public.daily_cash_drawer_entries') IS NOT NULL THEN
      v_fuel_refs := v_fuel_refs + (
        SELECT count(*)::INT FROM public.daily_cash_drawer_entries WHERE expense_category_id = v_fuel_id
      );
    END IF;
    IF v_fuel_refs = 0 THEN
      DELETE FROM public.expense_categories WHERE id = v_fuel_id;
    ELSE
      UPDATE public.expense_categories SET is_active = false WHERE id = v_fuel_id;
    END IF;
  END IF;
END;
$$;

-- 2. Case-insensitive unique index on expense_categories.name
CREATE UNIQUE INDEX IF NOT EXISTS uq_expense_categories_lower_name
  ON public.expense_categories (lower(trim(name)));

-- 3. RLS on public.expense_categories (SELECT for authenticated; writes strictly for Admin)
ALTER TABLE public.expense_categories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.expense_categories FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.expense_categories TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_expense_categories ON public.expense_categories;
CREATE POLICY p_select_expense_categories
  ON public.expense_categories FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS p_insert_expense_categories ON public.expense_categories;
CREATE POLICY p_insert_expense_categories
  ON public.expense_categories FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS p_update_expense_categories ON public.expense_categories;
CREATE POLICY p_update_expense_categories
  ON public.expense_categories FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS p_delete_expense_categories ON public.expense_categories;
CREATE POLICY p_delete_expense_categories
  ON public.expense_categories FOR DELETE TO authenticated
  USING (public.is_admin());

-- 4. Atomic Safe Delete / Merge-and-Delete RPC
CREATE OR REPLACE FUNCTION public.fn_merge_or_delete_expense_category_atomic(
  p_source_id UUID,
  p_target_id UUID DEFAULT NULL,
  p_actor_id UUID DEFAULT NULL,
  p_caller_is_admin BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_source_name TEXT;
  v_target_name TEXT;
  v_target_active BOOLEAN;
  v_exp_count INT := 0;
  v_drawer_count INT := 0;
BEGIN
  IF NOT (COALESCE(p_caller_is_admin, false) OR public.is_admin()) THEN
    RAISE EXCEPTION 'ADMIN_REQUIRED';
  END IF;

  SELECT name INTO v_source_name FROM public.expense_categories WHERE id = p_source_id FOR UPDATE;
  IF v_source_name IS NULL THEN
    RAISE EXCEPTION 'CATEGORY_NOT_FOUND';
  END IF;

  SELECT count(*)::INT INTO v_exp_count FROM public.expenses WHERE category_id = p_source_id;
  IF to_regclass('public.daily_cash_drawer_entries') IS NOT NULL THEN
    SELECT count(*)::INT INTO v_drawer_count
    FROM public.daily_cash_drawer_entries
    WHERE expense_category_id = p_source_id;
  END IF;

  IF p_target_id IS NULL THEN
    IF (v_exp_count + v_drawer_count) > 0 THEN
      RAISE EXCEPTION 'CATEGORY_IN_USE: % expense(s), % drawer entry/entries', v_exp_count, v_drawer_count;
    END IF;
    DELETE FROM public.expense_categories WHERE id = p_source_id;
    RETURN jsonb_build_object(
      'deletedId', p_source_id,
      'mergedIntoId', NULL,
      'movedExpensesCount', 0,
      'movedDrawerEntriesCount', 0
    );
  END IF;

  IF p_target_id = p_source_id THEN
    RAISE EXCEPTION 'INVALID_MERGE_TARGET';
  END IF;

  SELECT name, COALESCE(is_active, true)
  INTO v_target_name, v_target_active
  FROM public.expense_categories
  WHERE id = p_target_id
  FOR UPDATE;

  IF v_target_name IS NULL THEN
    RAISE EXCEPTION 'TARGET_CATEGORY_NOT_FOUND';
  END IF;
  IF NOT v_target_active THEN
    RAISE EXCEPTION 'TARGET_CATEGORY_INACTIVE';
  END IF;

  UPDATE public.expenses
  SET category_id = p_target_id
  WHERE category_id = p_source_id;

  IF to_regclass('public.daily_cash_drawer_entries') IS NOT NULL THEN
    UPDATE public.daily_cash_drawer_entries
    SET expense_category_id = p_target_id,
        category_label = v_target_name
    WHERE expense_category_id = p_source_id;
  END IF;

  DELETE FROM public.expense_categories WHERE id = p_source_id;

  RETURN jsonb_build_object(
    'deletedId', p_source_id,
    'mergedIntoId', p_target_id,
    'movedExpensesCount', v_exp_count,
    'movedDrawerEntriesCount', v_drawer_count
  );
END;
$$;
