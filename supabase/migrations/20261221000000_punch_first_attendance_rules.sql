-- ==============================================================================
-- Punch-First Attendance Engine, Configurable Payable-Day Rules & Housekeeping Cap
-- Migration: 20261221000000_punch_first_attendance_rules.sql
--
-- Strictly idempotent (safe under PostgreSQL 17 and PGlite double-execution):
--   1. Extends public.attendance status CHECK constraint for '1.5P' and '2P'
--      while preserving all existing status codes ('FD', 'HD', 'Absent', etc.).
--   2. Adds nullable tracking columns on public.attendance for overtime review
--      flags, unfinished-day On Shift state, rule profile code, and net minutes.
--   3. Creates public.attendance_policy_settings and public.attendance_rule_profiles
--      with sensible seeded defaults + strict threshold validation constraints.
--   4. Seeds Housekeeping shift options (10 AM–10 PM, 11 AM–11 PM, 12 PM–12 AM, 1 PM–1 AM).
--   5. Updates fn_reconcile_employee_punches_atomic to accept '1.5P' / '2P' and
--      record overtime review decisions cleanly.
--   6. Adds fn_recalculate_punch_first_attendance(p_from, p_to, p_reference_date, p_actor_id)
--      which strictly skips pre-December/uncovered dates, exempt/contractor staff,
--      and ALL manually overridden rows (is_admin_override = true).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Extend public.attendance for 5 payable tiers + overtime review metadata
-- ------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.attendance'::regclass
      AND conname = 'attendance_status_check'
  ) THEN
    ALTER TABLE public.attendance DROP CONSTRAINT attendance_status_check;
  END IF;

  ALTER TABLE public.attendance
    ADD CONSTRAINT attendance_status_check
    CHECK (
      status = ANY (ARRAY[
        'FD'::text,
        'HD'::text,
        'Absent'::text,
        'Present'::text,
        'Half Day'::text,
        '1.5P'::text,
        '2P'::text,
        'Weekly Off'::text,
        'Leave'::text
      ])
    );
END $$;

ALTER TABLE public.attendance
  ADD COLUMN IF NOT EXISTS overtime_flag TEXT,
  ADD COLUMN IF NOT EXISTS overtime_review_status TEXT,
  ADD COLUMN IF NOT EXISTS overtime_reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS overtime_reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS attendance_state TEXT,
  ADD COLUMN IF NOT EXISTS rule_profile_code TEXT,
  ADD COLUMN IF NOT EXISTS net_working_minutes INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.attendance'::regclass
      AND conname = 'attendance_overtime_flag_check'
  ) THEN
    ALTER TABLE public.attendance
      ADD CONSTRAINT attendance_overtime_flag_check
      CHECK (overtime_flag IS NULL OR overtime_flag IN ('POTENTIAL_1_5P', 'POTENTIAL_2P'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.attendance'::regclass
      AND conname = 'attendance_overtime_review_status_check'
  ) THEN
    ALTER TABLE public.attendance
      ADD CONSTRAINT attendance_overtime_review_status_check
      CHECK (
        overtime_review_status IS NULL
        OR overtime_review_status IN ('pending', 'approved_1_5p', 'approved_2p', 'kept_1p')
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.attendance'::regclass
      AND conname = 'attendance_state_check'
  ) THEN
    ALTER TABLE public.attendance
      ADD CONSTRAINT attendance_state_check
      CHECK (
        attendance_state IS NULL
        OR attendance_state IN ('complete', 'on_shift', 'odd_punch', 'no_punch')
      );
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 2. Configurable Attendance Policy Settings & Rule Profiles
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.attendance_policy_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  grace_minutes INTEGER NOT NULL DEFAULT 20 CHECK (grace_minutes >= 0 AND grace_minutes <= 120),
  housekeeping_cap_enabled BOOLEAN NOT NULL DEFAULT true,
  housekeeping_daily_payable_cap NUMERIC(5,2) NOT NULL DEFAULT 8.00 CHECK (housekeeping_daily_payable_cap > 0 AND housekeeping_daily_payable_cap <= 100),
  housekeeping_cap_effective_from DATE NOT NULL DEFAULT DATE '2026-12-21',
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.attendance_policy_settings (
  id,
  grace_minutes,
  housekeeping_cap_enabled,
  housekeeping_daily_payable_cap,
  housekeeping_cap_effective_from
) VALUES (
  1,
  20,
  true,
  8.00,
  DATE '2026-12-21'
)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.attendance_rule_profiles (
  code TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  label_hi TEXT,
  default_shift_start TIME NOT NULL,
  default_shift_end TIME NOT NULL,
  shift_hours NUMERIC(4,2) NOT NULL CHECK (shift_hours > 0 AND shift_hours <= 24),
  half_day_min_minutes INTEGER NOT NULL CHECK (half_day_min_minutes > 0),
  full_day_min_minutes INTEGER NOT NULL,
  overtime_1_5p_min_minutes INTEGER NOT NULL,
  overtime_2p_min_minutes INTEGER NOT NULL,
  department_names TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  department_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
  display_order INTEGER NOT NULL DEFAULT 0,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT attendance_rule_profiles_threshold_order CHECK (
    half_day_min_minutes < full_day_min_minutes
    AND full_day_min_minutes < overtime_1_5p_min_minutes
    AND overtime_1_5p_min_minutes < overtime_2p_min_minutes
  )
);

INSERT INTO public.attendance_rule_profiles (
  code,
  label,
  label_hi,
  default_shift_start,
  default_shift_end,
  shift_hours,
  half_day_min_minutes,
  full_day_min_minutes,
  overtime_1_5p_min_minutes,
  overtime_2p_min_minutes,
  department_names,
  display_order
) VALUES
(
  'standard_12h',
  'Standard (12-Hour Shift)',
  'मानक (12 घंटे शिफ्ट)',
  TIME '12:00:00',
  TIME '00:00:00',
  12.00,
  240,
  540,
  840,
  1140,
  ARRAY['Accounts & Admin', 'Housekeeping', 'Kitchen & Production', 'Security', 'Service & Beverage', 'Stores & Inventory'],
  1
),
(
  'cultural_6h',
  'Cultural (6-Hour Shift)',
  'सांस्कृतिक (6 घंटे शिफ्ट)',
  TIME '17:00:00',
  TIME '23:00:00',
  6.00,
  150,
  300,
  510,
  690,
  ARRAY['Performances & Activities'],
  2
)
ON CONFLICT (code) DO NOTHING;

-- Backfill department_ids for seeded profiles if departments table contains matching names
UPDATE public.attendance_rule_profiles arp
SET department_ids = COALESCE(sub.ids, '{}'::UUID[])
FROM (
  SELECT p.code, array_agg(d.id ORDER BY d.name) AS ids
  FROM public.attendance_rule_profiles p
  JOIN public.departments d
    ON lower(btrim(d.name)) = ANY (SELECT lower(btrim(x)) FROM unnest(p.department_names) x)
  WHERE COALESCE(array_length(p.department_ids, 1), 0) = 0
  GROUP BY p.code
) sub
WHERE arp.code = sub.code
  AND COALESCE(array_length(arp.department_ids, 1), 0) = 0;

-- RLS & Least-Privilege Grants
REVOKE ALL ON TABLE public.attendance_policy_settings FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE public.attendance_policy_settings TO authenticated, service_role;

REVOKE ALL ON TABLE public.attendance_rule_profiles FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE public.attendance_rule_profiles TO authenticated, service_role;

ALTER TABLE public.attendance_policy_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_rule_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS attendance_policy_settings_select_policy ON public.attendance_policy_settings;
CREATE POLICY attendance_policy_settings_select_policy ON public.attendance_policy_settings
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.has_permission('people.attendance')
    OR public.has_permission('people.employees')
    OR public.has_permission('people.financials')
  );

DROP POLICY IF EXISTS attendance_policy_settings_admin_write_policy ON public.attendance_policy_settings;
CREATE POLICY attendance_policy_settings_admin_write_policy ON public.attendance_policy_settings
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS attendance_rule_profiles_select_policy ON public.attendance_rule_profiles;
CREATE POLICY attendance_rule_profiles_select_policy ON public.attendance_rule_profiles
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.has_permission('people.attendance')
    OR public.has_permission('people.employees')
    OR public.has_permission('people.financials')
  );

DROP POLICY IF EXISTS attendance_rule_profiles_admin_write_policy ON public.attendance_rule_profiles;
CREATE POLICY attendance_rule_profiles_admin_write_policy ON public.attendance_rule_profiles
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ------------------------------------------------------------------------------
-- 3. Seed Housekeeping Shift Options (idempotent on UNIQUE name)
-- ------------------------------------------------------------------------------
INSERT INTO public.shifts (name, name_hi, start_time, end_time, crosses_midnight, grace_minutes, is_active)
VALUES
  ('Housekeeping 10 AM – 10 PM', 'हाउसकीपिंग 10 AM – 10 PM', TIME '10:00:00', TIME '22:00:00', false, 20, true),
  ('Housekeeping 11 AM – 11 PM', 'हाउसकीपिंग 11 AM – 11 PM', TIME '11:00:00', TIME '23:00:00', false, 20, true),
  ('Housekeeping 12 PM – 12 AM', 'हाउसकीपिंग 12 PM – 12 AM', TIME '12:00:00', TIME '00:00:00', true, 20, true),
  ('Housekeeping 1 PM – 1 AM',   'हाउसकीपिंग 1 PM – 1 AM',   TIME '13:00:00', TIME '01:00:00', true, 20, true)
ON CONFLICT (name) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 4. Update fn_reconcile_employee_punches_atomic to support 1.5P/2P & OT review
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
  v_status TEXT;
  v_mult NUMERIC;
  v_punch_in TEXT;
  v_punch_out TEXT;
  v_work_hours TEXT;
  v_break_hours TEXT;
  v_ignore_gap BOOLEAN;
  v_att_reason TEXT;
  v_ot_review TEXT;
  v_ot_flag TEXT;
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
    IF v_status NOT IN ('FD', 'HD', 'Absent', 'Present', 'Half Day', '1.5P', '2P', 'Weekly Off', 'Leave') THEN
      RAISE EXCEPTION 'INVALID_ATTENDANCE_STATUS: %', COALESCE(v_status, '<null>');
    END IF;

    v_mult := COALESCE((v_att->>'shift_multiplier')::NUMERIC, 0);
    v_punch_in := NULLIF(BTRIM(COALESCE(v_att->>'punch_in', '')), '');
    v_punch_out := NULLIF(BTRIM(COALESCE(v_att->>'punch_out', '')), '');
    v_work_hours := NULLIF(BTRIM(COALESCE(v_att->>'working_hours', '')), '');
    v_break_hours := NULLIF(BTRIM(COALESCE(v_att->>'break_hours', '')), '');
    v_ignore_gap := COALESCE((v_att->>'ignore_break_gap')::BOOLEAN, false);
    v_att_reason := COALESCE(NULLIF(BTRIM(COALESCE(v_att->>'reason', '')), ''), v_reason);
    v_ot_review := NULLIF(BTRIM(COALESCE(v_att->>'overtime_review_status', '')), '');
    v_ot_flag := NULLIF(BTRIM(COALESCE(v_att->>'overtime_flag', '')), '');

    SELECT * INTO v_existing_att
    FROM public.attendance
    WHERE employee_id = p_employee_id
      AND business_date = v_bdate
    FOR UPDATE;

    v_sched_start := COALESCE(v_emp.shift_start_time, v_existing_att.scheduled_start_time);
    v_delta_mins := public.fn_compute_arrival_delta_minutes(v_punch_in, v_sched_start);

    IF v_ot_review IS NULL THEN
      IF v_existing_att.id IS NOT NULL
         AND v_existing_att.overtime_flag IS NOT NULL
         AND v_existing_att.overtime_review_status = 'pending' THEN
        IF v_mult >= 1.9 THEN
          v_ot_review := 'approved_2p';
        ELSIF v_mult >= 1.45 THEN
          v_ot_review := 'approved_1_5p';
        ELSE
          v_ot_review := 'kept_1p';
        END IF;
      ELSIF v_existing_att.id IS NOT NULL THEN
        v_ot_review := v_existing_att.overtime_review_status;
      END IF;
    END IF;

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
      overtime_flag,
      overtime_review_status,
      overtime_reviewed_by,
      overtime_reviewed_at,
      attendance_state,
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
      COALESCE(v_ot_flag, v_existing_att.overtime_flag),
      v_ot_review,
      CASE WHEN v_ot_review IN ('approved_1_5p', 'approved_2p', 'kept_1p') THEN v_actor ELSE v_existing_att.overtime_reviewed_by END,
      CASE WHEN v_ot_review IN ('approved_1_5p', 'approved_2p', 'kept_1p') THEN clock_timestamp() ELSE v_existing_att.overtime_reviewed_at END,
      'complete',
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
      overtime_flag = COALESCE(EXCLUDED.overtime_flag, public.attendance.overtime_flag),
      overtime_review_status = COALESCE(EXCLUDED.overtime_review_status, public.attendance.overtime_review_status),
      overtime_reviewed_by = COALESCE(EXCLUDED.overtime_reviewed_by, public.attendance.overtime_reviewed_by),
      overtime_reviewed_at = COALESCE(EXCLUDED.overtime_reviewed_at, public.attendance.overtime_reviewed_at),
      attendance_state = 'complete',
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

-- ------------------------------------------------------------------------------
-- 5. Punch-First Attendance Recalculation RPC (Never touches pre-Dec or overrides)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_recalculate_punch_first_attendance(
  p_from DATE,
  p_to DATE,
  p_reference_date DATE DEFAULT (now() AT TIME ZONE 'Asia/Kolkata')::DATE,
  p_actor_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_grace INTEGER := 20;
  v_effective_from DATE := GREATEST(p_from, DATE '2026-12-01');
  v_covered_dates DATE[] := '{}'::DATE[];
  v_d DATE;
  v_emp RECORD;
  v_existing RECORD;
  v_profile RECORD;
  v_punches TIMESTAMPTZ[];
  v_punch_count INTEGER;
  v_pair_idx INTEGER;
  v_pair_count INTEGER;
  v_net_mins INTEGER;
  v_break_mins INTEGER;
  v_span_mins INTEGER;
  v_punch_in TEXT;
  v_punch_out TEXT;
  v_work_hours TEXT;
  v_break_hours TEXT;
  v_status TEXT;
  v_mult NUMERIC;
  v_ot_flag TEXT;
  v_ot_review TEXT;
  v_att_state TEXT;
  v_half_eff INTEGER;
  v_full_eff INTEGER;
  v_ot15_eff INTEGER;
  v_ot20_eff INTEGER;
  v_delta_mins INTEGER;
  v_updated_count INTEGER := 0;
  v_inserted_count INTEGER := 0;
  v_skipped_override_count INTEGER := 0;
  v_skipped_no_punch_date_count INTEGER := 0;
  v_on_shift_count INTEGER := 0;
  v_odd_punch_count INTEGER := 0;
  v_ot_flag_count INTEGER := 0;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.is_admin()
     AND NOT public.has_permission('people.attendance') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'INVALID_DATE_RANGE';
  END IF;

  -- Hard historical guardrail: never modify pre-December 2026 closed/historical rows
  IF p_to < DATE '2026-12-01' THEN
    RETURN jsonb_build_object(
      'success', true,
      'covered_dates', '[]'::JSONB,
      'updated_count', 0,
      'inserted_count', 0,
      'skipped_override_count', 0,
      'on_shift_count', 0,
      'odd_punch_count', 0,
      'overtime_flag_count', 0,
      'skipped_pre_december', true
    );
  END IF;

  SELECT COALESCE(grace_minutes, 20)
  INTO v_grace
  FROM public.attendance_policy_settings
  WHERE id = 1;

  IF v_grace IS NULL THEN
    v_grace := 20;
  END IF;

  -- Only recalculate dates that have Daily Punch Report coverage or punch events
  SELECT COALESCE(array_agg(DISTINCT d ORDER BY d), '{}'::DATE[])
  INTO v_covered_dates
  FROM (
    SELECT d_cov AS d
    FROM public.attendance_punch_batches b, unnest(b.covered_dates) AS d_cov
    WHERE d_cov BETWEEN v_effective_from AND p_to
    UNION
    SELECT pe.effective_business_date AS d
    FROM public.attendance_punch_events pe
    WHERE pe.effective_business_date BETWEEN v_effective_from AND p_to
  ) cov;

  IF COALESCE(array_length(v_covered_dates, 1), 0) = 0 THEN
    RETURN jsonb_build_object(
      'success', true,
      'covered_dates', '[]'::JSONB,
      'updated_count', 0,
      'inserted_count', 0,
      'skipped_override_count', 0,
      'on_shift_count', 0,
      'odd_punch_count', 0,
      'overtime_flag_count', 0
    );
  END IF;

  FOREACH v_d IN ARRAY v_covered_dates LOOP
    -- Iterate all non-exempt, non-contractor employees who either have an attendance row
    -- on v_d or have punch events on v_d (plus Active staff so punch-first days stay complete).
    FOR v_emp IN
      SELECT DISTINCT
        e.id,
        e.petpooja_emp_id,
        e.department_id,
        d.name AS department_name,
        s.start_time AS shift_start_time
      FROM public.employees e
      LEFT JOIN public.departments d ON d.id = e.department_id
      LEFT JOIN public.shifts s ON s.id = e.assigned_shift_id AND s.is_active = true
      WHERE COALESCE(e.is_attendance_exempt, false) = false
        AND COALESCE(e.is_contractor_aggregate, false) = false
        AND (
          EXISTS (
            SELECT 1 FROM public.attendance a
            WHERE a.employee_id = e.id AND a.business_date = v_d
          )
          OR EXISTS (
            SELECT 1 FROM public.attendance_punch_events pe
            WHERE pe.employee_id = e.id AND pe.effective_business_date = v_d
          )
        )
    LOOP
      SELECT * INTO v_existing
      FROM public.attendance
      WHERE employee_id = v_emp.id
        AND business_date = v_d
      FOR UPDATE;

      -- Hard guardrail: NEVER touch manually overridden / reconciled rows
      IF v_existing.id IS NOT NULL AND COALESCE(v_existing.is_admin_override, false) = true THEN
        v_skipped_override_count := v_skipped_override_count + 1;
        CONTINUE;
      END IF;

      -- Resolve configurable rule profile for employee's department
      SELECT * INTO v_profile
      FROM public.attendance_rule_profiles p
      WHERE (v_emp.department_id IS NOT NULL AND v_emp.department_id = ANY (p.department_ids))
         OR (v_emp.department_name IS NOT NULL AND lower(btrim(v_emp.department_name)) = ANY (
               SELECT lower(btrim(x)) FROM unnest(p.department_names) x
             ))
      ORDER BY p.display_order ASC
      LIMIT 1;

      IF NOT FOUND THEN
        SELECT * INTO v_profile
        FROM public.attendance_rule_profiles
        WHERE code = 'standard_12h'
        LIMIT 1;
      END IF;

      -- Load active punches for this employee & business date chronologically
      SELECT COALESCE(array_agg(pe.effective_punch_at ORDER BY pe.effective_punch_at ASC, pe.id ASC), '{}'::TIMESTAMPTZ[])
      INTO v_punches
      FROM public.attendance_punch_events pe
      WHERE pe.employee_id = v_emp.id
        AND pe.effective_business_date = v_d
        AND pe.punch_status = 'active';

      v_punch_count := COALESCE(array_length(v_punches, 1), 0);
      v_net_mins := 0;
      v_break_mins := 0;
      v_span_mins := 0;
      v_punch_in := NULL;
      v_punch_out := NULL;
      v_work_hours := NULL;
      v_break_hours := NULL;
      v_status := 'Absent';
      v_mult := 0.0;
      v_ot_flag := NULL;
      v_ot_review := NULL;
      v_att_state := 'no_punch';

      IF v_punch_count = 0 THEN
        v_att_state := 'no_punch';
        v_status := 'Absent';
        v_mult := 0.0;
      ELSE
        v_punch_in := to_char(v_punches[1] AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM');

        IF v_punch_count >= 2 THEN
          v_span_mins := GREATEST(0, ROUND(EXTRACT(EPOCH FROM (v_punches[v_punch_count] - v_punches[1])) / 60.0)::INTEGER);
          v_pair_count := v_punch_count / 2;
          FOR v_pair_idx IN 1..v_pair_count LOOP
            v_net_mins := v_net_mins + GREATEST(
              0,
              ROUND(EXTRACT(EPOCH FROM (v_punches[v_pair_idx * 2] - v_punches[v_pair_idx * 2 - 1])) / 60.0)::INTEGER
            );
            IF v_pair_idx > 1 THEN
              v_break_mins := v_break_mins + GREATEST(
                0,
                ROUND(EXTRACT(EPOCH FROM (v_punches[v_pair_idx * 2 - 1] - v_punches[v_pair_idx * 2 - 2])) / 60.0)::INTEGER
              );
            END IF;
          END LOOP;
        END IF;

        IF v_punch_count % 2 = 1 THEN
          IF v_d >= p_reference_date THEN
            -- Today / unfinished day: mark On Shift (Pending Out) without false final Absent penalty
            v_att_state := 'on_shift';
            v_status := 'Absent';
            v_mult := 0.0;
            v_punch_out := NULL;
            v_work_hours := NULL;
            v_break_hours := NULL;
            v_on_shift_count := v_on_shift_count + 1;
          ELSE
            -- Completed past day with odd punches: stays flagged for Admin reconciliation
            v_att_state := 'odd_punch';
            v_status := 'Absent';
            v_mult := 0.0;
            IF v_punch_count >= 3 THEN
              v_punch_out := to_char(v_punches[v_punch_count] AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM');
              v_work_hours := (v_net_mins / 60)::TEXT || 'h ' || (v_net_mins % 60)::TEXT || 'm';
              v_break_hours := (v_break_mins / 60)::TEXT || 'h ' || (v_break_mins % 60)::TEXT || 'm';
            END IF;
            v_odd_punch_count := v_odd_punch_count + 1;
          END IF;
        ELSE
          -- Even punch sequence (2, 4, 6...): pair chronologically & evaluate configurable thresholds
          v_att_state := 'complete';
          v_punch_out := to_char(v_punches[v_punch_count] AT TIME ZONE 'Asia/Kolkata', 'HH12:MI AM');
          v_work_hours := (v_net_mins / 60)::TEXT || 'h ' || (v_net_mins % 60)::TEXT || 'm';
          v_break_hours := (v_break_mins / 60)::TEXT || 'h ' || (v_break_mins % 60)::TEXT || 'm';

          v_half_eff := GREATEST(0, COALESCE(v_profile.half_day_min_minutes, 240) - v_grace);
          v_full_eff := GREATEST(0, COALESCE(v_profile.full_day_min_minutes, 540) - v_grace);
          v_ot15_eff := GREATEST(0, COALESCE(v_profile.overtime_1_5p_min_minutes, 840) - v_grace);
          v_ot20_eff := GREATEST(0, COALESCE(v_profile.overtime_2p_min_minutes, 1140) - v_grace);

          IF v_net_mins < v_half_eff THEN
            v_status := 'Absent';
            v_mult := 0.0;
          ELSIF v_net_mins < v_full_eff THEN
            v_status := 'HD';
            v_mult := 0.5;
          ELSIF v_net_mins < v_ot15_eff THEN
            v_status := 'FD';
            v_mult := 1.0;
          ELSIF v_net_mins < v_ot20_eff THEN
            -- NEVER auto-approve 1.5P: mark 1P and raise review flag
            v_status := 'FD';
            v_mult := 1.0;
            v_ot_flag := 'POTENTIAL_1_5P';
            v_ot_review := 'pending';
            v_ot_flag_count := v_ot_flag_count + 1;
          ELSE
            -- NEVER auto-approve 2P: mark 1P and raise review flag
            v_status := 'FD';
            v_mult := 1.0;
            v_ot_flag := 'POTENTIAL_2P';
            v_ot_review := 'pending';
            v_ot_flag_count := v_ot_flag_count + 1;
          END IF;
        END IF;
      END IF;

      v_delta_mins := public.fn_compute_arrival_delta_minutes(
        v_punch_in,
        COALESCE(v_emp.shift_start_time, v_existing.scheduled_start_time)
      );

      IF v_existing.id IS NULL THEN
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
          marked_by,
          is_admin_override,
          scheduled_start_time,
          arrival_delta_minutes,
          overtime_flag,
          overtime_review_status,
          attendance_state,
          rule_profile_code,
          net_working_minutes,
          updated_at
        ) VALUES (
          v_emp.id,
          v_d,
          v_status,
          v_mult,
          'petpooja_biometric',
          v_emp.petpooja_emp_id,
          v_punch_in,
          v_punch_out,
          v_work_hours,
          v_break_hours,
          p_actor_id,
          false,
          v_emp.shift_start_time,
          v_delta_mins,
          v_ot_flag,
          v_ot_review,
          v_att_state,
          COALESCE(v_profile.code, 'standard_12h'),
          v_net_mins,
          clock_timestamp()
        );
        v_inserted_count := v_inserted_count + 1;
      ELSE
        UPDATE public.attendance
        SET
          status = v_status,
          shift_multiplier = v_mult,
          source = 'petpooja_biometric',
          punch_in = v_punch_in,
          punch_out = v_punch_out,
          working_hours = v_work_hours,
          break_hours = v_break_hours,
          scheduled_start_time = COALESCE(v_emp.shift_start_time, scheduled_start_time),
          arrival_delta_minutes = v_delta_mins,
          overtime_flag = v_ot_flag,
          overtime_review_status = v_ot_review,
          attendance_state = v_att_state,
          rule_profile_code = COALESCE(v_profile.code, 'standard_12h'),
          net_working_minutes = v_net_mins,
          updated_at = clock_timestamp()
        WHERE id = v_existing.id
          AND COALESCE(is_admin_override, false) = false;
        v_updated_count := v_updated_count + 1;
      END IF;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'covered_dates', to_jsonb(v_covered_dates),
    'updated_count', v_updated_count,
    'inserted_count', v_inserted_count,
    'skipped_override_count', v_skipped_override_count,
    'skipped_no_punch_date_count', v_skipped_no_punch_date_count,
    'on_shift_count', v_on_shift_count,
    'odd_punch_count', v_odd_punch_count,
    'overtime_flag_count', v_ot_flag_count,
    'grace_minutes', v_grace
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_recalculate_punch_first_attendance(DATE, DATE, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_recalculate_punch_first_attendance(DATE, DATE, DATE, UUID) TO authenticated, service_role;
