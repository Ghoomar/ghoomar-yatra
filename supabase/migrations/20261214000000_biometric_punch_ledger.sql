-- ==============================================================================
-- Biometric Punch Ledger, Provenance & Admin 3-Day Reconciliation Workbench
-- Migration: 20261214000000_biometric_punch_ledger.sql
--
-- Strictly idempotent (safe under PostgreSQL 17 and PGlite double-execution):
--   1. public.attendance.ignore_break_gap column for 24h continuous-shift handling
--   2. public.attendance_punch_batches (Daily Punch Report import history & coverage)
--   3. public.attendance_punch_events (immutable biometric origin + reconciled state)
--   4. public.attendance_punch_audit_log (append-only tamper-evident audit trail)
--   5. Atomic RPCs:
--      - fn_import_daily_punch_report_atomic (idempotent re-import preserving Admin state)
--      - fn_reconcile_employee_punches_atomic (strictly Admin-only multi-day save)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Extend public.attendance for continuous-work gap override
-- ------------------------------------------------------------------------------
ALTER TABLE public.attendance
  ADD COLUMN IF NOT EXISTS ignore_break_gap BOOLEAN NOT NULL DEFAULT false;

-- ------------------------------------------------------------------------------
-- 2. public.attendance_punch_batches
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.attendance_punch_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  file_name TEXT NOT NULL,
  file_checksum TEXT NOT NULL,
  date_from DATE NOT NULL,
  date_to DATE NOT NULL,
  covered_dates DATE[] NOT NULL DEFAULT '{}'::DATE[],
  employee_count INTEGER NOT NULL DEFAULT 0,
  punch_count INTEGER NOT NULL DEFAULT 0,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  skipped_existing_count INTEGER NOT NULL DEFAULT 0,
  imported_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_punch_batches_date_range
  ON public.attendance_punch_batches (date_to DESC, date_from DESC, created_at DESC);

-- ------------------------------------------------------------------------------
-- 3. public.attendance_punch_events (Immutable Origin + Effective Reconciled State)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.attendance_punch_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  petpooja_emp_id INTEGER,
  batch_id UUID REFERENCES public.attendance_punch_batches(id) ON DELETE SET NULL,
  origin_type TEXT NOT NULL CHECK (origin_type IN ('biometric', 'admin_manual')),
  original_punch_at TIMESTAMPTZ NOT NULL,
  original_business_date DATE NOT NULL,
  original_seq INTEGER NOT NULL DEFAULT 0,
  effective_punch_at TIMESTAMPTZ NOT NULL,
  effective_business_date DATE NOT NULL,
  punch_status TEXT NOT NULL DEFAULT 'active' CHECK (punch_status IN ('active', 'ignored_duplicate', 'deleted')),
  is_time_edited BOOLEAN NOT NULL DEFAULT false,
  is_date_reassigned BOOLEAN NOT NULL DEFAULT false,
  modified_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  modified_at TIMESTAMPTZ,
  modification_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Deterministic deduplication for biometric origin rows: survives Admin edits/moves/ignores/deletes
CREATE UNIQUE INDEX IF NOT EXISTS uq_punch_biometric_origin
  ON public.attendance_punch_events (employee_id, original_business_date, original_punch_at, original_seq)
  WHERE origin_type = 'biometric';

CREATE INDEX IF NOT EXISTS idx_punch_events_emp_eff_date
  ON public.attendance_punch_events (employee_id, effective_business_date, effective_punch_at);

CREATE INDEX IF NOT EXISTS idx_punch_events_eff_date
  ON public.attendance_punch_events (effective_business_date);

-- ------------------------------------------------------------------------------
-- 4. public.attendance_punch_audit_log (Append-Only Admin Mutation Log)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.attendance_punch_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  punch_event_id UUID NOT NULL REFERENCES public.attendance_punch_events(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (
    action IN ('imported', 'manual_added', 'time_edited', 'date_moved', 'ignored_duplicate', 'deleted', 'restored')
  ),
  before_state JSONB,
  after_state JSONB,
  reason TEXT NOT NULL,
  actor_id UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_punch_audit_log_event
  ON public.attendance_punch_audit_log (punch_event_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_punch_audit_log_emp_date
  ON public.attendance_punch_audit_log (employee_id, created_at DESC);

-- ------------------------------------------------------------------------------
-- 5. Strict Least-Privilege Grants & RLS Policies
-- ------------------------------------------------------------------------------
REVOKE ALL ON TABLE public.attendance_punch_batches FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE public.attendance_punch_batches TO authenticated, service_role;

REVOKE ALL ON TABLE public.attendance_punch_events FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE public.attendance_punch_events TO authenticated, service_role;

REVOKE ALL ON TABLE public.attendance_punch_audit_log FROM anon, PUBLIC;
GRANT SELECT, INSERT ON TABLE public.attendance_punch_audit_log TO authenticated, service_role;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.attendance_punch_audit_log FROM authenticated;

ALTER TABLE public.attendance_punch_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_punch_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_punch_audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS punch_batches_select_policy ON public.attendance_punch_batches;
CREATE POLICY punch_batches_select_policy ON public.attendance_punch_batches
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.has_permission('people.attendance')
    OR public.has_permission('people.employees')
  );

DROP POLICY IF EXISTS punch_batches_insert_policy ON public.attendance_punch_batches;
CREATE POLICY punch_batches_insert_policy ON public.attendance_punch_batches
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_admin()
    OR public.has_permission('people.attendance')
  );

DROP POLICY IF EXISTS punch_batches_update_policy ON public.attendance_punch_batches;
CREATE POLICY punch_batches_update_policy ON public.attendance_punch_batches
  FOR UPDATE TO authenticated
  USING (
    public.is_admin()
    OR public.has_permission('people.attendance')
  )
  WITH CHECK (
    public.is_admin()
    OR public.has_permission('people.attendance')
  );

DROP POLICY IF EXISTS punch_events_select_policy ON public.attendance_punch_events;
CREATE POLICY punch_events_select_policy ON public.attendance_punch_events
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.has_permission('people.attendance')
    OR public.has_permission('people.employees')
  );

-- Direct table writes on attendance_punch_events are Admin-only (imports go through SECURITY DEFINER RPC)
DROP POLICY IF EXISTS punch_events_admin_insert_policy ON public.attendance_punch_events;
CREATE POLICY punch_events_admin_insert_policy ON public.attendance_punch_events
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS punch_events_admin_update_policy ON public.attendance_punch_events;
CREATE POLICY punch_events_admin_update_policy ON public.attendance_punch_events
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS punch_audit_log_select_policy ON public.attendance_punch_audit_log;
CREATE POLICY punch_audit_log_select_policy ON public.attendance_punch_audit_log
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.has_permission('people.attendance')
    OR public.has_permission('people.employees')
  );

DROP POLICY IF EXISTS punch_audit_log_admin_insert_policy ON public.attendance_punch_audit_log;
CREATE POLICY punch_audit_log_admin_insert_policy ON public.attendance_punch_audit_log
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

-- ------------------------------------------------------------------------------
-- 6. Atomic Idempotent Import RPC for Daily Punch Report
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_import_daily_punch_report_atomic(
  p_batch JSONB,
  p_punches JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_batch_id UUID;
  v_date_from DATE;
  v_date_to DATE;
  v_covered_dates DATE[];
  v_emp_count INTEGER := 0;
  v_total_punches INTEGER := 0;
  v_inserted_count INTEGER := 0;
  v_skipped_count INTEGER := 0;
  v_batch_json JSONB;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.is_admin()
     AND NOT public.has_permission('people.attendance') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  v_date_from := (p_batch->>'date_from')::DATE;
  v_date_to := (p_batch->>'date_to')::DATE;
  IF v_date_from IS NULL OR v_date_to IS NULL THEN
    RAISE EXCEPTION 'INVALID_DATE_RANGE';
  END IF;

  SELECT COALESCE(array_agg(d::DATE ORDER BY d), '{}'::DATE[])
  INTO v_covered_dates
  FROM jsonb_array_elements_text(COALESCE(p_batch->'covered_dates', '[]'::JSONB)) AS d;

  SELECT
    COUNT(DISTINCT e.id),
    COUNT(*)
  INTO v_emp_count, v_total_punches
  FROM jsonb_array_elements(COALESCE(p_punches, '[]'::JSONB)) AS elem
  JOIN public.employees e ON e.id = NULLIF(elem->>'employee_id', '')::UUID
  WHERE COALESCE(e.is_attendance_exempt, false) = false
    AND COALESCE(e.is_contractor_aggregate, false) = false;

  INSERT INTO public.attendance_punch_batches (
    file_name,
    file_checksum,
    date_from,
    date_to,
    covered_dates,
    employee_count,
    punch_count,
    inserted_count,
    skipped_existing_count,
    imported_by,
    created_at
  ) VALUES (
    p_batch->>'file_name',
    p_batch->>'file_checksum',
    v_date_from,
    v_date_to,
    v_covered_dates,
    COALESCE((p_batch->>'employee_count')::INTEGER, v_emp_count, 0),
    v_total_punches,
    0,
    0,
    COALESCE(NULLIF(p_batch->>'imported_by', '')::UUID, auth.uid()),
    clock_timestamp()
  )
  RETURNING id INTO v_batch_id;

  WITH inserted AS (
    INSERT INTO public.attendance_punch_events (
      employee_id,
      petpooja_emp_id,
      batch_id,
      origin_type,
      original_punch_at,
      original_business_date,
      original_seq,
      effective_punch_at,
      effective_business_date,
      punch_status,
      is_time_edited,
      is_date_reassigned
    )
    SELECT
      e.id,
      COALESCE((elem->>'petpooja_emp_id')::INTEGER, e.petpooja_emp_id),
      v_batch_id,
      'biometric',
      (elem->>'original_punch_at')::TIMESTAMPTZ,
      (elem->>'original_business_date')::DATE,
      COALESCE((elem->>'original_seq')::INTEGER, 0),
      (elem->>'effective_punch_at')::TIMESTAMPTZ,
      (elem->>'effective_business_date')::DATE,
      'active',
      false,
      false
    FROM jsonb_array_elements(COALESCE(p_punches, '[]'::JSONB)) AS elem
    JOIN public.employees e ON e.id = NULLIF(elem->>'employee_id', '')::UUID
    WHERE COALESCE(e.is_attendance_exempt, false) = false
      AND COALESCE(e.is_contractor_aggregate, false) = false
    ON CONFLICT (employee_id, original_business_date, original_punch_at, original_seq)
      WHERE origin_type = 'biometric'
    DO NOTHING
    RETURNING id
  )
  SELECT COUNT(*) INTO v_inserted_count FROM inserted;

  v_skipped_count := GREATEST(0, v_total_punches - v_inserted_count);

  UPDATE public.attendance_punch_batches
  SET
    inserted_count = v_inserted_count,
    skipped_existing_count = v_skipped_count
  WHERE id = v_batch_id;

  SELECT to_jsonb(b) INTO v_batch_json
  FROM public.attendance_punch_batches b
  WHERE b.id = v_batch_id;

  RETURN jsonb_build_object(
    'success', true,
    'batch', v_batch_json,
    'inserted_count', v_inserted_count,
    'skipped_existing_count', v_skipped_count,
    'total_count', v_total_punches
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_import_daily_punch_report_atomic(JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_import_daily_punch_report_atomic(JSONB, JSONB) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 7. Atomic Admin-Only 3-Day / Multi-Day Punch Reconciliation RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_reconcile_employee_punches_atomic(
  p_employee_id UUID,
  p_actor_id UUID,
  p_punch_mutations JSONB,
  p_attendance_updates JSONB,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_emp RECORD;
  v_actor UUID;
  v_reason TEXT;
  v_mut JSONB;
  v_mut_type TEXT;
  v_punch_id UUID;
  v_existing_punch RECORD;
  v_after_punch RECORD;
  v_before_json JSONB;
  v_after_json JSONB;
  v_new_eff_ts TIMESTAMPTZ;
  v_new_eff_date DATE;
  v_mut_reason TEXT;
  v_audit_action TEXT;
  v_mutated_count INTEGER := 0;

  v_att JSONB;
  v_bdate DATE;
  v_existing_att RECORD;
  v_is_first_override BOOLEAN;
  v_status TEXT;
  v_mult NUMERIC;
  v_punch_in TEXT;
  v_punch_out TEXT;
  v_work_hours TEXT;
  v_break_hours TEXT;
  v_ignore_gap BOOLEAN;
  v_att_reason TEXT;
  v_sched_start TIME;
  v_delta_mins INTEGER;
  v_saved_att_id UUID;
  v_updated_dates TEXT[] := '{}'::TEXT[];
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  v_actor := COALESCE(p_actor_id, auth.uid());
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'ACTOR_REQUIRED';
  END IF;

  v_reason := NULLIF(BTRIM(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'REASON_REQUIRED';
  END IF;

  SELECT
    e.id,
    e.petpooja_emp_id,
    e.employment_status,
    e.is_attendance_exempt,
    e.is_contractor_aggregate,
    s.start_time AS shift_start_time
  INTO v_emp
  FROM public.employees e
  LEFT JOIN public.shifts s ON s.id = e.assigned_shift_id AND s.is_active = true
  WHERE e.id = p_employee_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'EMPLOYEE_NOT_FOUND';
  END IF;

  IF COALESCE(v_emp.is_attendance_exempt, false) OR COALESCE(v_emp.is_contractor_aggregate, false) THEN
    RAISE EXCEPTION 'EMPLOYEE_ATTENDANCE_EXEMPT';
  END IF;

  -- A. Apply staged punch ledger mutations atomically
  FOR v_mut IN
    SELECT value FROM jsonb_array_elements(COALESCE(p_punch_mutations, '[]'::JSONB))
  LOOP
    v_mut_type := COALESCE(v_mut->>'type', '');
    v_mut_reason := COALESCE(NULLIF(BTRIM(COALESCE(v_mut->>'reason', '')), ''), v_reason);

    IF v_mut_type = 'manual_add' THEN
      v_new_eff_ts := (v_mut->>'effective_punch_at')::TIMESTAMPTZ;
      v_new_eff_date := (v_mut->>'effective_business_date')::DATE;
      IF v_new_eff_ts IS NULL OR v_new_eff_date IS NULL THEN
        RAISE EXCEPTION 'INVALID_MANUAL_PUNCH';
      END IF;

      INSERT INTO public.attendance_punch_events (
        employee_id,
        petpooja_emp_id,
        origin_type,
        original_punch_at,
        original_business_date,
        original_seq,
        effective_punch_at,
        effective_business_date,
        punch_status,
        is_time_edited,
        is_date_reassigned,
        modified_by,
        modified_at,
        modification_reason
      ) VALUES (
        p_employee_id,
        v_emp.petpooja_emp_id,
        'admin_manual',
        v_new_eff_ts,
        v_new_eff_date,
        0,
        v_new_eff_ts,
        v_new_eff_date,
        'active',
        false,
        false,
        v_actor,
        clock_timestamp(),
        v_mut_reason
      )
      RETURNING * INTO v_after_punch;

      INSERT INTO public.attendance_punch_audit_log (
        punch_event_id,
        employee_id,
        action,
        before_state,
        after_state,
        reason,
        actor_id
      ) VALUES (
        v_after_punch.id,
        p_employee_id,
        'manual_added',
        NULL,
        to_jsonb(v_after_punch),
        v_mut_reason,
        v_actor
      );
      v_mutated_count := v_mutated_count + 1;

    ELSE
      v_punch_id := NULLIF(v_mut->>'punch_id', '')::UUID;
      IF v_punch_id IS NULL THEN
        RAISE EXCEPTION 'PUNCH_ID_REQUIRED';
      END IF;

      SELECT * INTO v_existing_punch
      FROM public.attendance_punch_events
      WHERE id = v_punch_id
        AND employee_id = p_employee_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'PUNCH_NOT_FOUND';
      END IF;

      v_before_json := to_jsonb(v_existing_punch);
      v_new_eff_ts := COALESCE((v_mut->>'effective_punch_at')::TIMESTAMPTZ, v_existing_punch.effective_punch_at);
      v_new_eff_date := COALESCE((v_mut->>'effective_business_date')::DATE, v_existing_punch.effective_business_date);

      IF v_mut_type = 'edit_time' THEN
        v_audit_action := 'time_edited';
        UPDATE public.attendance_punch_events
        SET
          effective_punch_at = v_new_eff_ts,
          is_time_edited = (v_new_eff_ts IS DISTINCT FROM original_punch_at),
          modified_by = v_actor,
          modified_at = clock_timestamp(),
          modification_reason = v_mut_reason,
          updated_at = clock_timestamp()
        WHERE id = v_punch_id
        RETURNING * INTO v_after_punch;

      ELSIF v_mut_type = 'move_date' THEN
        -- CRITICAL INVARIANT: moving a punch updates effective_business_date ONLY;
        -- physical timestamp effective_punch_at stays untouched.
        v_audit_action := 'date_moved';
        UPDATE public.attendance_punch_events
        SET
          effective_business_date = v_new_eff_date,
          is_date_reassigned = (v_new_eff_date IS DISTINCT FROM original_business_date),
          modified_by = v_actor,
          modified_at = clock_timestamp(),
          modification_reason = v_mut_reason,
          updated_at = clock_timestamp()
        WHERE id = v_punch_id
        RETURNING * INTO v_after_punch;

      ELSIF v_mut_type = 'ignore_duplicate' THEN
        v_audit_action := 'ignored_duplicate';
        UPDATE public.attendance_punch_events
        SET
          punch_status = 'ignored_duplicate',
          modified_by = v_actor,
          modified_at = clock_timestamp(),
          modification_reason = v_mut_reason,
          updated_at = clock_timestamp()
        WHERE id = v_punch_id
        RETURNING * INTO v_after_punch;

      ELSIF v_mut_type = 'delete' THEN
        v_audit_action := 'deleted';
        UPDATE public.attendance_punch_events
        SET
          punch_status = 'deleted',
          modified_by = v_actor,
          modified_at = clock_timestamp(),
          modification_reason = v_mut_reason,
          updated_at = clock_timestamp()
        WHERE id = v_punch_id
        RETURNING * INTO v_after_punch;

      ELSIF v_mut_type = 'restore' THEN
        v_audit_action := 'restored';
        UPDATE public.attendance_punch_events
        SET
          punch_status = 'active',
          modified_by = v_actor,
          modified_at = clock_timestamp(),
          modification_reason = v_mut_reason,
          updated_at = clock_timestamp()
        WHERE id = v_punch_id
        RETURNING * INTO v_after_punch;

      ELSE
        RAISE EXCEPTION 'UNSUPPORTED_PUNCH_MUTATION_TYPE: %', v_mut_type;
      END IF;

      v_after_json := to_jsonb(v_after_punch);

      INSERT INTO public.attendance_punch_audit_log (
        punch_event_id,
        employee_id,
        action,
        before_state,
        after_state,
        reason,
        actor_id
      ) VALUES (
        v_punch_id,
        p_employee_id,
        v_audit_action,
        v_before_json,
        v_after_json,
        v_mut_reason,
        v_actor
      );
      v_mutated_count := v_mutated_count + 1;
    END IF;
  END LOOP;

  -- B. Upsert every affected day in public.attendance + append attendance_override_logs
  FOR v_att IN
    SELECT value FROM jsonb_array_elements(COALESCE(p_attendance_updates, '[]'::JSONB))
  LOOP
    v_bdate := (v_att->>'business_date')::DATE;
    IF v_bdate IS NULL THEN
      RAISE EXCEPTION 'INVALID_ATTENDANCE_DATE';
    END IF;

    v_status := v_att->>'status';
    IF v_status NOT IN ('FD', 'HD', 'Absent', 'Present', 'Half Day', 'Weekly Off', 'Leave') THEN
      RAISE EXCEPTION 'INVALID_ATTENDANCE_STATUS: %', COALESCE(v_status, '<null>');
    END IF;

    v_mult := COALESCE((v_att->>'shift_multiplier')::NUMERIC, 0);
    v_punch_in := NULLIF(BTRIM(COALESCE(v_att->>'punch_in', '')), '');
    v_punch_out := NULLIF(BTRIM(COALESCE(v_att->>'punch_out', '')), '');
    v_work_hours := NULLIF(BTRIM(COALESCE(v_att->>'working_hours', '')), '');
    v_break_hours := NULLIF(BTRIM(COALESCE(v_att->>'break_hours', '')), '');
    v_ignore_gap := COALESCE((v_att->>'ignore_break_gap')::BOOLEAN, false);
    v_att_reason := COALESCE(NULLIF(BTRIM(COALESCE(v_att->>'reason', '')), ''), v_reason);

    SELECT * INTO v_existing_att
    FROM public.attendance
    WHERE employee_id = p_employee_id
      AND business_date = v_bdate
    FOR UPDATE;

    v_is_first_override := (v_existing_att.id IS NULL OR COALESCE(v_existing_att.is_admin_override, false) = false);
    v_sched_start := COALESCE(v_emp.shift_start_time, v_existing_att.scheduled_start_time);
    v_delta_mins := public.fn_compute_arrival_delta_minutes(v_punch_in, v_sched_start);

    INSERT INTO public.attendance (
      employee_id,
      business_date,
      status,
      shift_multiplier,
      source,
      petpooja_emp_id,
      punch_in,
      punch_out,
      working_hours,
      break_hours,
      ignore_break_gap,
      notes,
      marked_by,
      raw_metadata,
      is_admin_override,
      original_status,
      original_shift_multiplier,
      original_punch_in,
      original_punch_out,
      original_working_hours,
      override_reason,
      overridden_by,
      overridden_at,
      scheduled_start_time,
      arrival_delta_minutes,
      updated_at
    ) VALUES (
      p_employee_id,
      v_bdate,
      v_status,
      v_mult,
      COALESCE(v_existing_att.source, 'admin_override'),
      COALESCE(v_existing_att.petpooja_emp_id, v_emp.petpooja_emp_id),
      v_punch_in,
      v_punch_out,
      v_work_hours,
      v_break_hours,
      v_ignore_gap,
      v_existing_att.notes,
      v_actor,
      NULL,
      true,
      CASE WHEN v_existing_att.id IS NOT NULL THEN v_existing_att.status ELSE NULL END,
      CASE WHEN v_existing_att.id IS NOT NULL THEN v_existing_att.shift_multiplier ELSE NULL END,
      CASE WHEN v_existing_att.id IS NOT NULL THEN v_existing_att.punch_in ELSE NULL END,
      CASE WHEN v_existing_att.id IS NOT NULL THEN v_existing_att.punch_out ELSE NULL END,
      CASE WHEN v_existing_att.id IS NOT NULL THEN v_existing_att.working_hours ELSE NULL END,
      v_att_reason,
      v_actor,
      clock_timestamp(),
      v_sched_start,
      v_delta_mins,
      clock_timestamp()
    )
    ON CONFLICT (employee_id, business_date)
    DO UPDATE SET
      status = EXCLUDED.status,
      shift_multiplier = EXCLUDED.shift_multiplier,
      punch_in = EXCLUDED.punch_in,
      punch_out = EXCLUDED.punch_out,
      working_hours = EXCLUDED.working_hours,
      break_hours = EXCLUDED.break_hours,
      ignore_break_gap = EXCLUDED.ignore_break_gap,
      marked_by = EXCLUDED.marked_by,
      is_admin_override = true,
      original_status = CASE
        WHEN COALESCE(public.attendance.is_admin_override, false) THEN public.attendance.original_status
        ELSE public.attendance.status
      END,
      original_shift_multiplier = CASE
        WHEN COALESCE(public.attendance.is_admin_override, false) THEN public.attendance.original_shift_multiplier
        ELSE public.attendance.shift_multiplier
      END,
      original_punch_in = CASE
        WHEN COALESCE(public.attendance.is_admin_override, false) THEN public.attendance.original_punch_in
        ELSE public.attendance.punch_in
      END,
      original_punch_out = CASE
        WHEN COALESCE(public.attendance.is_admin_override, false) THEN public.attendance.original_punch_out
        ELSE public.attendance.punch_out
      END,
      original_working_hours = CASE
        WHEN COALESCE(public.attendance.is_admin_override, false) THEN public.attendance.original_working_hours
        ELSE public.attendance.working_hours
      END,
      override_reason = EXCLUDED.override_reason,
      overridden_by = EXCLUDED.overridden_by,
      overridden_at = EXCLUDED.overridden_at,
      scheduled_start_time = EXCLUDED.scheduled_start_time,
      arrival_delta_minutes = EXCLUDED.arrival_delta_minutes,
      updated_at = EXCLUDED.updated_at
    RETURNING id INTO v_saved_att_id;

    INSERT INTO public.attendance_override_logs (
      attendance_id,
      employee_id,
      business_date,
      old_status,
      new_status,
      old_punch_in,
      new_punch_in,
      old_punch_out,
      new_punch_out,
      reason,
      overridden_by
    ) VALUES (
      v_saved_att_id,
      p_employee_id,
      v_bdate,
      v_existing_att.status,
      v_status,
      v_existing_att.punch_in,
      v_punch_in,
      v_existing_att.punch_out,
      v_punch_out,
      v_att_reason,
      v_actor
    );

    v_updated_dates := array_append(v_updated_dates, to_char(v_bdate, 'YYYY-MM-DD'));
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'mutated_punches', v_mutated_count,
    'updated_attendance_dates', v_updated_dates
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_reconcile_employee_punches_atomic(UUID, UUID, JSONB, JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_reconcile_employee_punches_atomic(UUID, UUID, JSONB, JSONB, TEXT) TO authenticated, service_role;
