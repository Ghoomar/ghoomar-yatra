-- ==============================================================================
-- Migration: 20261129102000_people_attendance_shifts_fifo_rls.sql
-- Description: People Master Lifecycle, Shifts, Attendance Overrides,
--              Multi-Month FIFO Payroll & RLS Hardening (Milestone M1)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. RBAC Helper Function: public.has_permission(p_code TEXT)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_permission(p_code TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.roles r ON r.id = p.role_id
    WHERE p.id = auth.uid()
      AND COALESCE(p.is_active, true) = true
      AND (
        r.name = 'Admin'
        OR EXISTS (
          SELECT 1
          FROM public.role_permissions rp
          JOIN public.permissions perm ON perm.id = rp.permission_id
          WHERE rp.role_id = r.id
            AND perm.code IN (p_code, 'admin.manage')
        )
        OR EXISTS (
          SELECT 1
          FROM public.user_permissions up
          JOIN public.permissions perm ON perm.id = up.permission_id
          WHERE up.user_id = p.id
            AND up.is_granted = true
            AND perm.code IN (p_code, 'admin.manage')
        )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.user_permissions up
        JOIN public.permissions perm ON perm.id = up.permission_id
        WHERE up.user_id = p.id
          AND up.is_granted = false
          AND perm.code = p_code
      )
  );
$$;

REVOKE ALL ON FUNCTION public.has_permission(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_permission(TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 2. Shifts Master Table + Sensible Default Seeds (if empty)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  name_hi TEXT,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  crosses_midnight BOOLEAN NOT NULL DEFAULT false,
  grace_minutes INTEGER NOT NULL DEFAULT 0 CHECK (grace_minutes >= 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_shifts_updated_at ON public.shifts;
CREATE TRIGGER trg_shifts_updated_at
  BEFORE UPDATE ON public.shifts
  FOR EACH ROW
  EXECUTE FUNCTION public.update_timestamp();

INSERT INTO public.shifts (name, name_hi, start_time, end_time, crosses_midnight, grace_minutes, is_active)
SELECT v.name, v.name_hi, v.start_time, v.end_time, v.crosses_midnight, v.grace_minutes, true
FROM (
  VALUES
    ('Morning Shift', 'सुबह की शिफ्ट', TIME '09:00:00', TIME '18:00:00', false, 15),
    ('General Day Shift', 'सामान्य दिन शिफ्ट', TIME '10:00:00', TIME '19:00:00', false, 15),
    ('Afternoon / Evening Shift', 'दोपहर / शाम शिफ्ट', TIME '13:00:00', TIME '23:30:00', false, 15),
    ('Late / Night Shift', 'रात्रि शिफ्ट', TIME '14:00:00', TIME '01:00:00', true, 15)
) AS v(name, name_hi, start_time, end_time, crosses_midnight, grace_minutes)
WHERE NOT EXISTS (SELECT 1 FROM public.shifts);

-- ------------------------------------------------------------------------------
-- 3. Extend public.employees (Non-destructive, zero duplicate columns)
-- ------------------------------------------------------------------------------
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS gender TEXT,
  ADD COLUMN IF NOT EXISTS date_of_birth DATE,
  ADD COLUMN IF NOT EXISTS permanent_address TEXT,
  ADD COLUMN IF NOT EXISTS designation TEXT,
  ADD COLUMN IF NOT EXISTS employment_type TEXT NOT NULL DEFAULT 'Full-Time',
  ADD COLUMN IF NOT EXISTS assigned_shift_id UUID REFERENCES public.shifts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_attendance_exempt BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_contractor_aggregate BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS emergency_mobile TEXT,
  ADD COLUMN IF NOT EXISTS emergency_contact_name TEXT,
  ADD COLUMN IF NOT EXISTS emergency_contact_relation TEXT,
  ADD COLUMN IF NOT EXISTS emergency_contact_address TEXT,
  ADD COLUMN IF NOT EXISTS reference_name TEXT,
  ADD COLUMN IF NOT EXISTS reference_number TEXT,
  ADD COLUMN IF NOT EXISTS aadhaar_uploaded BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS photo_uploaded BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pan_uploaded BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS fingerprint_added BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_gender_check;
ALTER TABLE public.employees ADD CONSTRAINT employees_gender_check
  CHECK (gender IS NULL OR gender IN ('Male', 'Female', 'Other'));

ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_employment_type_check;
ALTER TABLE public.employees ADD CONSTRAINT employees_employment_type_check
  CHECK (employment_type IN ('Full-Time', 'Part-Time', 'Contract', 'Daily'));

CREATE INDEX IF NOT EXISTS idx_employees_active_non_exempt
  ON public.employees (employment_status)
  WHERE is_attendance_exempt = false;

CREATE INDEX IF NOT EXISTS idx_employees_assigned_shift
  ON public.employees (assigned_shift_id)
  WHERE assigned_shift_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- 4. Employee Employment History (Re-joiner & Lifecycle Audit)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.employee_employment_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('joined', 'left', 'rejoined', 'status_change')),
  effective_date DATE NOT NULL,
  previous_status TEXT,
  new_status TEXT NOT NULL,
  notes TEXT,
  changed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_emp_history_employee_date
  ON public.employee_employment_history (employee_id, effective_date DESC, created_at DESC);

-- ------------------------------------------------------------------------------
-- 5. Guardrail 2: Auto-Sync employees.leaving_date + Lifecycle Triggers
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_sync_employee_leaving_date(
  p_employee_id UUID,
  p_fallback_date DATE DEFAULT CURRENT_DATE
)
RETURNS DATE
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_status TEXT;
  v_current_leaving_date DATE;
  v_last_worked_date DATE;
  v_target_leaving_date DATE;
BEGIN
  SELECT employment_status, leaving_date
  INTO v_status, v_current_leaving_date
  FROM public.employees
  WHERE id = p_employee_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_status IN ('Inactive', 'Left', 'Resigned', 'Terminated') THEN
    SELECT MAX(a.business_date)
    INTO v_last_worked_date
    FROM public.attendance a
    WHERE a.employee_id = p_employee_id
      AND a.status IN ('FD', 'HD', 'Present', 'Half Day', '2P');

    v_target_leaving_date := COALESCE(
      v_last_worked_date,
      v_current_leaving_date,
      p_fallback_date,
      (now() AT TIME ZONE 'Asia/Kolkata')::DATE
    );
  ELSIF v_status = 'Active' THEN
    v_target_leaving_date := NULL;
  ELSE
    RETURN v_current_leaving_date;
  END IF;

  IF v_current_leaving_date IS DISTINCT FROM v_target_leaving_date THEN
    UPDATE public.employees
    SET leaving_date = v_target_leaving_date,
        updated_at = now()
    WHERE id = p_employee_id
      AND leaving_date IS DISTINCT FROM v_target_leaving_date;
  END IF;

  RETURN v_target_leaving_date;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_sync_employee_leaving_date(UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_sync_employee_leaving_date(UUID, DATE) TO authenticated, service_role;

-- BEFORE trigger on employees: sets NEW.leaving_date in-place (zero recursion)
CREATE OR REPLACE FUNCTION public.fn_trg_employees_lifecycle_before()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_last_worked_date DATE;
  v_ist_today DATE := (now() AT TIME ZONE 'Asia/Kolkata')::DATE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := now();
  END IF;

  IF NEW.employment_status IN ('Inactive', 'Left', 'Resigned', 'Terminated') THEN
    IF TG_OP = 'INSERT' OR NEW.employment_status IS DISTINCT FROM OLD.employment_status THEN
      SELECT MAX(a.business_date)
      INTO v_last_worked_date
      FROM public.attendance a
      WHERE a.employee_id = NEW.id
        AND a.status IN ('FD', 'HD', 'Present', 'Half Day', '2P');

      NEW.leaving_date := COALESCE(v_last_worked_date, NEW.leaving_date, v_ist_today);
    END IF;
  ELSIF NEW.employment_status = 'Active' THEN
    IF TG_OP = 'UPDATE' AND OLD.employment_status IS DISTINCT FROM 'Active' THEN
      NEW.leaving_date := NULL;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_employees_lifecycle_before ON public.employees;
CREATE TRIGGER trg_employees_lifecycle_before
  BEFORE INSERT OR UPDATE ON public.employees
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_trg_employees_lifecycle_before();

-- AFTER trigger on employees: appends immutable employee_employment_history
CREATE OR REPLACE FUNCTION public.fn_trg_employees_history_after()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_event_type TEXT;
  v_ist_today DATE := (now() AT TIME ZONE 'Asia/Kolkata')::DATE;
  v_effective_date DATE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_event_type := CASE WHEN NEW.employment_status = 'Active' THEN 'joined' ELSE 'status_change' END;
    v_effective_date := COALESCE(NEW.leaving_date, NEW.joining_date, v_ist_today);
    INSERT INTO public.employee_employment_history (
      employee_id, event_type, effective_date, previous_status, new_status, changed_by
    ) VALUES (
      NEW.id, v_event_type, v_effective_date, NULL, NEW.employment_status, auth.uid()
    );
  ELSIF TG_OP = 'UPDATE' AND NEW.employment_status IS DISTINCT FROM OLD.employment_status THEN
    IF NEW.employment_status IN ('Inactive', 'Left', 'Resigned', 'Terminated')
       AND OLD.employment_status IN ('Active', 'On Leave') THEN
      v_event_type := 'left';
      v_effective_date := COALESCE(NEW.leaving_date, v_ist_today);
    ELSIF NEW.employment_status = 'Active'
       AND OLD.employment_status IN ('Inactive', 'Left', 'Resigned', 'Terminated') THEN
      v_event_type := 'rejoined';
      v_effective_date := v_ist_today;
    ELSE
      v_event_type := 'status_change';
      v_effective_date := COALESCE(NEW.leaving_date, v_ist_today);
    END IF;

    INSERT INTO public.employee_employment_history (
      employee_id, event_type, effective_date, previous_status, new_status, changed_by
    ) VALUES (
      NEW.id, v_event_type, v_effective_date, OLD.employment_status, NEW.employment_status, auth.uid()
    );
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_employees_history_after ON public.employees;
CREATE TRIGGER trg_employees_history_after
  AFTER INSERT OR UPDATE ON public.employees
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_trg_employees_history_after();

-- AFTER trigger on attendance: syncs leaving_date only for non-Active employees
CREATE OR REPLACE FUNCTION public.fn_trg_attendance_sync_leaving_date()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_emp_id UUID;
  v_ist_today DATE := (now() AT TIME ZONE 'Asia/Kolkata')::DATE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_emp_id := OLD.employee_id;
    IF OLD.status NOT IN ('FD', 'HD', 'Present', 'Half Day', '2P') THEN
      RETURN NULL;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    v_emp_id := NEW.employee_id;
    IF NEW.status NOT IN ('FD', 'HD', 'Present', 'Half Day', '2P') THEN
      RETURN NULL;
    END IF;
  ELSE
    v_emp_id := NEW.employee_id;
    IF NEW.status NOT IN ('FD', 'HD', 'Present', 'Half Day', '2P')
       AND OLD.status NOT IN ('FD', 'HD', 'Present', 'Half Day', '2P') THEN
      RETURN NULL;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.employees e
    WHERE e.id = v_emp_id
      AND e.employment_status IN ('Inactive', 'Left', 'Resigned', 'Terminated')
  ) THEN
    PERFORM public.fn_sync_employee_leaving_date(v_emp_id, v_ist_today);
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_attendance_sync_leaving_date ON public.attendance;
CREATE TRIGGER trg_attendance_sync_leaving_date
  AFTER INSERT OR UPDATE OR DELETE ON public.attendance
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_trg_attendance_sync_leaving_date();

-- ------------------------------------------------------------------------------
-- 6. Extend public.attendance + Immutable public.attendance_override_logs
-- ------------------------------------------------------------------------------
ALTER TABLE public.attendance
  ADD COLUMN IF NOT EXISTS is_admin_override BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS original_status TEXT,
  ADD COLUMN IF NOT EXISTS original_shift_multiplier NUMERIC,
  ADD COLUMN IF NOT EXISTS original_punch_in TEXT,
  ADD COLUMN IF NOT EXISTS original_punch_out TEXT,
  ADD COLUMN IF NOT EXISTS original_working_hours TEXT,
  ADD COLUMN IF NOT EXISTS override_reason TEXT,
  ADD COLUMN IF NOT EXISTS overridden_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS overridden_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS scheduled_start_time TIME,
  ADD COLUMN IF NOT EXISTS arrival_delta_minutes INTEGER;

CREATE TABLE IF NOT EXISTS public.attendance_override_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  attendance_id UUID REFERENCES public.attendance(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  business_date DATE NOT NULL,
  old_status TEXT,
  new_status TEXT NOT NULL,
  old_punch_in TEXT,
  new_punch_in TEXT,
  old_punch_out TEXT,
  new_punch_out TEXT,
  reason TEXT NOT NULL,
  overridden_by UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_att_override_logs_att_id
  ON public.attendance_override_logs (attendance_id);
CREATE INDEX IF NOT EXISTS idx_att_override_logs_emp_date
  ON public.attendance_override_logs (employee_id, business_date DESC);

-- Helper: Compute signed arrival delta (negative = early, positive = late; monitoring only)
CREATE OR REPLACE FUNCTION public.fn_compute_arrival_delta_minutes(
  p_punch_in TEXT,
  p_shift_start TIME
)
RETURNS INTEGER
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_clean TEXT;
  v_norm TEXT;
  v_time TIME;
  v_punch_mins INTEGER;
  v_shift_mins INTEGER;
  v_diff INTEGER;
BEGIN
  IF p_punch_in IS NULL OR p_shift_start IS NULL THEN
    RETURN NULL;
  END IF;

  v_clean := NULLIF(TRIM(p_punch_in), '');
  IF v_clean IS NULL OR v_clean = '-' THEN
    RETURN NULL;
  END IF;

  v_norm := regexp_replace(UPPER(v_clean), '\s*(AM|PM)$', ' \1');
  -- Normalize 00:MM(:SS)? AM (or 0:MM(:SS)? AM) to 12:MM(:SS)? AM for HH12 parsing
  IF v_norm ~ '^0?0:\d{2}(:\d{2})? AM$' THEN
    v_norm := regexp_replace(v_norm, '^0?0:', '12:');
  END IF;

  BEGIN
    IF v_norm ~ '^\d{1,2}:\d{2}:\d{2} (AM|PM)$' THEN
      v_time := to_timestamp(v_norm, 'HH12:MI:SS AM')::TIME;
    ELSIF v_norm ~ '^\d{1,2}:\d{2} (AM|PM)$' THEN
      v_time := to_timestamp(v_norm, 'HH12:MI AM')::TIME;
    ELSIF v_norm ~ '^\d{1,2}:\d{2}(:\d{2})?$' THEN
      v_time := v_norm::TIME;
    ELSE
      RETURN NULL;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;

  v_punch_mins := EXTRACT(HOUR FROM v_time)::INTEGER * 60 + EXTRACT(MINUTE FROM v_time)::INTEGER;
  v_shift_mins := EXTRACT(HOUR FROM p_shift_start)::INTEGER * 60 + EXTRACT(MINUTE FROM p_shift_start)::INTEGER;
  v_diff := v_punch_mins - v_shift_mins;

  -- Normalize across midnight within a +/- 12h window for PM->AM shifts
  IF v_diff < -720 THEN
    v_diff := v_diff + 1440;
  ELSIF v_diff > 720 THEN
    v_diff := v_diff - 1440;
  END IF;

  RETURN v_diff;
END;
$$;

-- Updated Atomic Biometric Import RPC:
--   1. Requires people.attendance permission when called by authenticated user
--   2. Excludes is_attendance_exempt = true employees
--   3. Protects is_admin_override = true rows from deletion & status/punch overwrite
--   4. Omits per-row raw_metadata JSONB on attendance rows (Storage Quick Win)
--   5. Populates scheduled_start_time & arrival_delta_minutes (monitoring only)
CREATE OR REPLACE FUNCTION public.fn_import_biometric_attendance_atomic(
  p_batch JSONB,
  p_records JSONB,
  p_overwrite BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_batch_id UUID;
  v_business_date DATE;
  v_existing_batch_id UUID;
  v_new_batch JSONB;
  v_mapped_count INTEGER := 0;
  v_fd_count INTEGER := 0;
  v_hd_count INTEGER := 0;
  v_absent_count INTEGER := 0;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.has_permission('people.attendance') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  v_business_date := (p_batch->>'business_date')::DATE;
  IF v_business_date IS NULL THEN
    RAISE EXCEPTION 'INVALID_BUSINESS_DATE';
  END IF;

  -- 1. Check for existing batch for this date
  SELECT id INTO v_existing_batch_id
  FROM public.attendance_import_batches
  WHERE business_date = v_business_date
  ORDER BY created_at DESC
  LIMIT 1;

  IF v_existing_batch_id IS NOT NULL AND NOT p_overwrite THEN
    RAISE EXCEPTION 'DUPLICATE_IMPORT';
  END IF;

  -- 2. If overwriting, clear ONLY non-overridden biometric attendance rows
  IF p_overwrite THEN
    DELETE FROM public.attendance
    WHERE business_date = v_business_date
      AND source = 'petpooja_biometric'
      AND is_admin_override = false;
  END IF;

  -- Compute authoritative non-exempt counts from p_records
  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE elem->>'status' IN ('FD', 'Present', '2P')),
    COUNT(*) FILTER (WHERE elem->>'status' IN ('HD', 'Half Day')),
    COUNT(*) FILTER (WHERE elem->>'status' IN ('Absent', 'Weekly Off', 'Leave'))
  INTO v_mapped_count, v_fd_count, v_hd_count, v_absent_count
  FROM jsonb_array_elements(COALESCE(p_records, '[]'::jsonb)) AS elem
  JOIN public.employees e ON e.id = NULLIF(elem->>'employee_id', '')::UUID
  WHERE COALESCE(e.is_attendance_exempt, false) = false;

  -- 3. Insert new audit batch row (compact metadata, no bloated per-row copy)
  INSERT INTO public.attendance_import_batches (
    business_date,
    file_name,
    file_checksum,
    record_count,
    mapped_count,
    unmapped_count,
    fd_count,
    hd_count,
    absent_count,
    report_structure,
    source,
    imported_by,
    raw_metadata,
    created_at
  ) VALUES (
    v_business_date,
    p_batch->>'file_name',
    p_batch->>'file_checksum',
    v_mapped_count,
    v_mapped_count,
    COALESCE((p_batch->>'unmapped_count')::INTEGER, 0),
    v_fd_count,
    v_hd_count,
    v_absent_count,
    COALESCE(p_batch->>'report_structure', 'ATTENDANCE_MASTER'),
    COALESCE(p_batch->>'source', 'petpooja_biometric'),
    COALESCE(NULLIF(p_batch->>'imported_by', '')::UUID, auth.uid()),
    NULL,
    clock_timestamp()
  ) RETURNING id INTO v_batch_id;

  -- 4. Bulk upsert non-exempt attendance records, protecting Admin overrides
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
    notes,
    marked_by,
    raw_metadata,
    import_batch_id,
    scheduled_start_time,
    arrival_delta_minutes
  )
  SELECT
    NULLIF(elem->>'employee_id', '')::UUID,
    COALESCE((elem->>'business_date')::DATE, v_business_date),
    elem->>'status',
    (elem->>'shift_multiplier')::NUMERIC,
    COALESCE(elem->>'source', 'petpooja_biometric'),
    COALESCE((elem->>'petpooja_emp_id')::INTEGER, e.petpooja_emp_id),
    elem->>'punch_in',
    elem->>'punch_out',
    elem->>'working_hours',
    elem->>'break_hours',
    elem->>'notes',
    COALESCE(NULLIF(elem->>'marked_by', '')::UUID, auth.uid()),
    NULL,
    v_batch_id,
    s.start_time,
    public.fn_compute_arrival_delta_minutes(elem->>'punch_in', s.start_time)
  FROM jsonb_array_elements(COALESCE(p_records, '[]'::jsonb)) AS elem
  JOIN public.employees e ON e.id = NULLIF(elem->>'employee_id', '')::UUID
  LEFT JOIN public.shifts s ON s.id = e.assigned_shift_id AND s.is_active = true
  WHERE COALESCE(e.is_attendance_exempt, false) = false
  ON CONFLICT (employee_id, business_date)
  DO UPDATE SET
    -- Preserve Admin override fields; refresh original_* snapshot if overridden
    original_status = CASE
      WHEN public.attendance.is_admin_override THEN EXCLUDED.status
      ELSE public.attendance.original_status
    END,
    original_shift_multiplier = CASE
      WHEN public.attendance.is_admin_override THEN EXCLUDED.shift_multiplier
      ELSE public.attendance.original_shift_multiplier
    END,
    original_punch_in = CASE
      WHEN public.attendance.is_admin_override THEN EXCLUDED.punch_in
      ELSE public.attendance.original_punch_in
    END,
    original_punch_out = CASE
      WHEN public.attendance.is_admin_override THEN EXCLUDED.punch_out
      ELSE public.attendance.original_punch_out
    END,
    original_working_hours = CASE
      WHEN public.attendance.is_admin_override THEN EXCLUDED.working_hours
      ELSE public.attendance.original_working_hours
    END,
    status = CASE
      WHEN public.attendance.is_admin_override THEN public.attendance.status
      ELSE EXCLUDED.status
    END,
    shift_multiplier = CASE
      WHEN public.attendance.is_admin_override THEN public.attendance.shift_multiplier
      ELSE EXCLUDED.shift_multiplier
    END,
    source = CASE
      WHEN public.attendance.is_admin_override THEN public.attendance.source
      ELSE EXCLUDED.source
    END,
    petpooja_emp_id = EXCLUDED.petpooja_emp_id,
    punch_in = CASE
      WHEN public.attendance.is_admin_override THEN public.attendance.punch_in
      ELSE EXCLUDED.punch_in
    END,
    punch_out = CASE
      WHEN public.attendance.is_admin_override THEN public.attendance.punch_out
      ELSE EXCLUDED.punch_out
    END,
    working_hours = CASE
      WHEN public.attendance.is_admin_override THEN public.attendance.working_hours
      ELSE EXCLUDED.working_hours
    END,
    break_hours = CASE
      WHEN public.attendance.is_admin_override THEN public.attendance.break_hours
      ELSE EXCLUDED.break_hours
    END,
    notes = CASE
      WHEN public.attendance.is_admin_override THEN public.attendance.notes
      ELSE EXCLUDED.notes
    END,
    marked_by = CASE
      WHEN public.attendance.is_admin_override THEN public.attendance.marked_by
      ELSE EXCLUDED.marked_by
    END,
    raw_metadata = NULL,
    import_batch_id = EXCLUDED.import_batch_id,
    scheduled_start_time = EXCLUDED.scheduled_start_time,
    arrival_delta_minutes = public.fn_compute_arrival_delta_minutes(
      CASE WHEN public.attendance.is_admin_override THEN public.attendance.punch_in ELSE EXCLUDED.punch_in END,
      EXCLUDED.scheduled_start_time
    ),
    updated_at = now();

  SELECT to_jsonb(b) INTO v_new_batch
  FROM public.attendance_import_batches b
  WHERE b.id = v_batch_id;

  RETURN jsonb_build_object(
    'success', true,
    'batch', v_new_batch
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_import_biometric_attendance_atomic(JSONB, JSONB, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_import_biometric_attendance_atomic(JSONB, JSONB, BOOLEAN) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 7. Multi-Month Payroll & FIFO Allocation Schema
-- ------------------------------------------------------------------------------
ALTER TABLE public.employee_salary_periods
  ADD COLUMN IF NOT EXISTS salary_year INTEGER,
  ADD COLUMN IF NOT EXISTS salary_month_num INTEGER,
  ADD COLUMN IF NOT EXISTS paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pending_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'Pending',
  ADD COLUMN IF NOT EXISTS is_contractor_aggregate BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pdf_group TEXT;

ALTER TABLE public.employee_salary_periods DROP CONSTRAINT IF EXISTS employee_salary_periods_payment_status_check;
ALTER TABLE public.employee_salary_periods ADD CONSTRAINT employee_salary_periods_payment_status_check
  CHECK (payment_status IN ('Pending', 'Partial', 'Cleared', 'Overpaid / Advance'));

-- Sync salary_year / salary_month_num from salary_month ('YYYY-MM')
CREATE OR REPLACE FUNCTION public.fn_sync_salary_period_year_month()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.salary_month ~ '^\d{4}-\d{2}$' THEN
    NEW.salary_year := split_part(NEW.salary_month, '-', 1)::INTEGER;
    NEW.salary_month_num := split_part(NEW.salary_month, '-', 2)::INTEGER;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_salary_periods_year_month ON public.employee_salary_periods;
CREATE TRIGGER trg_salary_periods_year_month
  BEFORE INSERT OR UPDATE ON public.employee_salary_periods
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_sync_salary_period_year_month();

-- Backfill existing salary period rows safely
UPDATE public.employee_salary_periods
SET salary_year = CASE WHEN salary_month ~ '^\d{4}-\d{2}$' THEN split_part(salary_month, '-', 1)::INTEGER ELSE salary_year END,
    salary_month_num = CASE WHEN salary_month ~ '^\d{4}-\d{2}$' THEN split_part(salary_month, '-', 2)::INTEGER ELSE salary_month_num END,
    pending_balance = ROUND(COALESCE(net_earned_salary, 0) - COALESCE(paid_amount, 0), 2),
    payment_status = CASE
      WHEN ROUND(COALESCE(net_earned_salary, 0) - COALESCE(paid_amount, 0), 2) < 0 THEN 'Overpaid / Advance'
      WHEN ROUND(COALESCE(net_earned_salary, 0) - COALESCE(paid_amount, 0), 2) <= 0 THEN 'Cleared'
      WHEN COALESCE(paid_amount, 0) > 0 THEN 'Partial'
      ELSE 'Pending'
    END;

-- Alter employee_salary_payments for lump-sum FIFO payouts
ALTER TABLE public.employee_salary_payments
  ALTER COLUMN salary_period_id DROP NOT NULL,
  ALTER COLUMN salary_month DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS unallocated_advance NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.employee_salary_payments
  DROP CONSTRAINT IF EXISTS employee_salary_payments_salary_period_id_fkey;
ALTER TABLE public.employee_salary_payments
  ADD CONSTRAINT employee_salary_payments_salary_period_id_fkey
  FOREIGN KEY (salary_period_id) REFERENCES public.employee_salary_periods(id) ON DELETE SET NULL;

DROP TRIGGER IF EXISTS trg_salary_payments_updated_at ON public.employee_salary_payments;
CREATE TRIGGER trg_salary_payments_updated_at
  BEFORE UPDATE ON public.employee_salary_payments
  FOR EACH ROW
  EXECUTE FUNCTION public.update_timestamp();

-- Payment allocations join table
CREATE TABLE IF NOT EXISTS public.employee_salary_payment_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES public.employee_salary_payments(id) ON DELETE CASCADE,
  salary_period_id UUID NOT NULL REFERENCES public.employee_salary_periods(id) ON DELETE CASCADE,
  allocated_amount NUMERIC(12,2) NOT NULL CHECK (allocated_amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (payment_id, salary_period_id)
);

CREATE INDEX IF NOT EXISTS idx_salary_alloc_payment
  ON public.employee_salary_payment_allocations (payment_id);
CREATE INDEX IF NOT EXISTS idx_salary_alloc_period
  ON public.employee_salary_payment_allocations (salary_period_id);

-- Deterministic Chronological FIFO Allocation RPC
CREATE OR REPLACE FUNCTION public.fn_reallocate_employee_salary_fifo(p_employee_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_pay RECORD;
  v_per RECORD;
  v_remaining NUMERIC(12,2);
  v_net_payable NUMERIC(12,2);
  v_current_paid NUMERIC(12,2);
  v_owed NUMERIC(12,2);
  v_alloc NUMERIC(12,2);
  v_total_advance NUMERIC(12,2) := 0;
  v_latest_month TEXT;
  v_total_periods INTEGER := 0;
  v_total_payments INTEGER := 0;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.has_permission('people.financials') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  -- Canonical lock order: employee -> periods -> payments (deadlock-free)
  PERFORM 1 FROM public.employees WHERE id = p_employee_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Employee % not found', p_employee_id;
  END IF;

  PERFORM 1 FROM public.employee_salary_periods WHERE employee_id = p_employee_id FOR UPDATE;
  PERFORM 1 FROM public.employee_salary_payments WHERE employee_id = p_employee_id FOR UPDATE;

  -- Clear existing allocations for this employee
  DELETE FROM public.employee_salary_payment_allocations a
  WHERE a.payment_id IN (SELECT id FROM public.employee_salary_payments WHERE employee_id = p_employee_id)
     OR a.salary_period_id IN (SELECT id FROM public.employee_salary_periods WHERE employee_id = p_employee_id);

  -- Reset period paid_amount and payment unallocated_advance
  UPDATE public.employee_salary_periods
  SET paid_amount = 0
  WHERE employee_id = p_employee_id;

  UPDATE public.employee_salary_payments
  SET unallocated_advance = 0
  WHERE employee_id = p_employee_id;

  -- Iterate payments chronologically: oldest payment first
  FOR v_pay IN
    SELECT id, amount
    FROM public.employee_salary_payments
    WHERE employee_id = p_employee_id
    ORDER BY payment_date ASC, created_at ASC, id ASC
  LOOP
    v_total_payments := v_total_payments + 1;
    v_remaining := ROUND(GREATEST(0, COALESCE(v_pay.amount, 0)), 2);

    -- Allocate across periods chronologically: oldest unpaid month first
    FOR v_per IN
      SELECT id, net_earned_salary
      FROM public.employee_salary_periods
      WHERE employee_id = p_employee_id
      ORDER BY salary_month ASC, created_at ASC, id ASC
    LOOP
      EXIT WHEN v_remaining <= 0;

      SELECT paid_amount INTO v_current_paid
      FROM public.employee_salary_periods
      WHERE id = v_per.id;

      v_net_payable := ROUND(COALESCE(v_per.net_earned_salary, 0), 2);
      v_owed := ROUND(GREATEST(0, v_net_payable - COALESCE(v_current_paid, 0)), 2);

      IF v_owed > 0 THEN
        v_alloc := ROUND(LEAST(v_remaining, v_owed), 2);
        IF v_alloc > 0 THEN
          INSERT INTO public.employee_salary_payment_allocations (payment_id, salary_period_id, allocated_amount)
          VALUES (v_pay.id, v_per.id, v_alloc);

          UPDATE public.employee_salary_periods
          SET paid_amount = ROUND(paid_amount + v_alloc, 2)
          WHERE id = v_per.id;

          v_remaining := ROUND(v_remaining - v_alloc, 2);
        END IF;
      END IF;
    END LOOP;

    UPDATE public.employee_salary_payments
    SET unallocated_advance = v_remaining,
        updated_at = now()
    WHERE id = v_pay.id;

    v_total_advance := ROUND(v_total_advance + v_remaining, 2);
  END LOOP;

  SELECT MAX(salary_month), COUNT(*)
  INTO v_latest_month, v_total_periods
  FROM public.employee_salary_periods
  WHERE employee_id = p_employee_id;

  -- Finalize per-period pending_balance, closing_pending_salary (for closed periods), & payment_status
  UPDATE public.employee_salary_periods p
  SET pending_balance = ROUND(COALESCE(p.net_earned_salary, 0) - COALESCE(p.paid_amount, 0), 2),
      closing_pending_salary = CASE
        WHEN p.status = 'closed' AND p.closing_pending_salary IS NOT NULL
          THEN ROUND(COALESCE(p.net_earned_salary, 0) - COALESCE(p.paid_amount, 0), 2)
        ELSE p.closing_pending_salary
      END,
      payment_status = CASE
        WHEN ROUND(COALESCE(p.net_earned_salary, 0) - COALESCE(p.paid_amount, 0), 2) < 0 THEN 'Overpaid / Advance'
        WHEN ROUND(COALESCE(p.net_earned_salary, 0) - COALESCE(p.paid_amount, 0), 2) <= 0
             AND v_total_advance > 0
             AND p.salary_month = v_latest_month THEN 'Overpaid / Advance'
        WHEN ROUND(COALESCE(p.net_earned_salary, 0) - COALESCE(p.paid_amount, 0), 2) <= 0 THEN 'Cleared'
        WHEN COALESCE(p.paid_amount, 0) > 0 THEN 'Partial'
        ELSE 'Pending'
      END,
      updated_at = now()
  WHERE p.employee_id = p_employee_id;

  RETURN jsonb_build_object(
    'success', true,
    'employee_id', p_employee_id,
    'periods_processed', v_total_periods,
    'payments_processed', v_total_payments,
    'unallocated_advance', v_total_advance
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_reallocate_employee_salary_fifo(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_reallocate_employee_salary_fifo(UUID) TO authenticated, service_role;

-- Update employee_salary_summary view (preserving all 31 original columns in exact order; appending FIFO fields)
CREATE OR REPLACE VIEW public.employee_salary_summary AS
SELECT
  p.id AS period_id,
  p.employee_id,
  e.employee_code,
  e.name AS employee_name,
  e.employment_status,
  d.name AS department_name,
  r.name AS role_name,
  e.contractor_name,
  p.salary_month,
  p.monthly_salary,
  p.days_in_month,
  p.present_days,
  p.allotted_weekly_off,
  p.pay_days,
  p.per_day_salary,
  p.gross_earned_salary,
  p.attendance_penalties,
  p.manual_deductions,
  p.total_deductions,
  p.net_earned_salary,
  p.previous_pending_salary,
  p.total_salary_due,
  p.paid_amount::numeric AS total_salary_given,
  p.pending_balance::numeric AS pending_salary_balance,
  COALESCE((
    SELECT COUNT(DISTINCT a.payment_id)
    FROM public.employee_salary_payment_allocations a
    WHERE a.salary_period_id = p.id
  ), 0) AS payments_count,
  (
    SELECT MAX(pay.payment_date)
    FROM public.employee_salary_payment_allocations a
    JOIN public.employee_salary_payments pay ON pay.id = a.payment_id
    WHERE a.salary_period_id = p.id
  ) AS last_payment_date,
  p.status AS period_status,
  p.notes,
  p.updated_at,
  d.name_hi AS department_name_hi,
  r.name_hi AS role_name_hi,
  p.paid_amount,
  p.pending_balance,
  p.payment_status,
  p.is_contractor_aggregate,
  p.pdf_group,
  e.is_attendance_exempt,
  e.leaving_date
FROM public.employee_salary_periods p
JOIN public.employees e ON p.employee_id = e.id
LEFT JOIN public.departments d ON e.department_id = d.id
LEFT JOIN public.employee_roles r ON e.role_id = r.id;

REVOKE ALL ON TABLE public.employee_salary_summary FROM anon, PUBLIC;
GRANT SELECT ON TABLE public.employee_salary_summary TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 8. RLS Hardening & anon Grant Revocations (16 People/Payroll/Org/Tips Tables)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  t TEXT;
  target_tables TEXT[] := ARRAY[
    'shifts',
    'employees',
    'employee_employment_history',
    'attendance',
    'attendance_import_batches',
    'attendance_override_logs',
    'employee_salary_periods',
    'employee_salary_payments',
    'employee_salary_payment_allocations',
    'employee_financial_transactions',
    'employee_uniform_issues',
    'employee_uniform_issue_items',
    'departments',
    'teams',
    'employee_roles',
    'tips'
  ];
BEGIN
  FOREACH t IN ARRAY target_tables LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, PUBLIC;', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated, service_role;', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
  END LOOP;
END $$;

-- Preserve immutable append-only privileges on attendance_override_logs
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.attendance_override_logs FROM authenticated;

-- 8a. shifts
DROP POLICY IF EXISTS shifts_select_authenticated ON public.shifts;
CREATE POLICY shifts_select_authenticated ON public.shifts
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS shifts_admin_all ON public.shifts;
CREATE POLICY shifts_admin_all ON public.shifts
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 8b. employees
DROP POLICY IF EXISTS employees_select_authenticated ON public.employees;
CREATE POLICY employees_select_authenticated ON public.employees
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS employees_insert_authorized ON public.employees;
CREATE POLICY employees_insert_authorized ON public.employees
  FOR INSERT TO authenticated WITH CHECK (public.has_permission('people.employees'));
DROP POLICY IF EXISTS employees_update_authorized ON public.employees;
CREATE POLICY employees_update_authorized ON public.employees
  FOR UPDATE TO authenticated
  USING (public.has_permission('people.employees'))
  WITH CHECK (public.has_permission('people.employees'));
DROP POLICY IF EXISTS employees_delete_admin ON public.employees;
CREATE POLICY employees_delete_admin ON public.employees
  FOR DELETE TO authenticated USING (public.is_admin());

-- 8c. employee_employment_history
DROP POLICY IF EXISTS emp_history_select_authorized ON public.employee_employment_history;
CREATE POLICY emp_history_select_authorized ON public.employee_employment_history
  FOR SELECT TO authenticated
  USING (public.has_permission('people.employees') OR public.has_permission('people.financials'));
DROP POLICY IF EXISTS emp_history_insert_authorized ON public.employee_employment_history;
CREATE POLICY emp_history_insert_authorized ON public.employee_employment_history
  FOR INSERT TO authenticated WITH CHECK (public.has_permission('people.employees'));
DROP POLICY IF EXISTS emp_history_admin_update ON public.employee_employment_history;
CREATE POLICY emp_history_admin_update ON public.employee_employment_history
  FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());
DROP POLICY IF EXISTS emp_history_admin_delete ON public.employee_employment_history;
CREATE POLICY emp_history_admin_delete ON public.employee_employment_history
  FOR DELETE TO authenticated USING (public.is_admin());

-- 8d. attendance (tighten direct client writes strictly to Admin; SELECT stays open to authenticated)
DROP POLICY IF EXISTS attendance_select_authenticated ON public.attendance;
CREATE POLICY attendance_select_authenticated ON public.attendance
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS attendance_insert_authenticated ON public.attendance;
DROP POLICY IF EXISTS attendance_insert_admin ON public.attendance;
CREATE POLICY attendance_insert_admin ON public.attendance
  FOR INSERT TO authenticated WITH CHECK (public.is_admin());
DROP POLICY IF EXISTS attendance_update_authenticated ON public.attendance;
DROP POLICY IF EXISTS attendance_update_admin ON public.attendance;
CREATE POLICY attendance_update_admin ON public.attendance
  FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());
DROP POLICY IF EXISTS attendance_delete_admin ON public.attendance;
CREATE POLICY attendance_delete_admin ON public.attendance
  FOR DELETE TO authenticated USING (public.is_admin());

-- 8e. attendance_import_batches
DROP POLICY IF EXISTS attendance_batches_select_authenticated ON public.attendance_import_batches;
CREATE POLICY attendance_batches_select_authenticated ON public.attendance_import_batches
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS attendance_batches_insert_authenticated ON public.attendance_import_batches;
CREATE POLICY attendance_batches_insert_authenticated ON public.attendance_import_batches
  FOR INSERT TO authenticated WITH CHECK (public.has_permission('people.attendance'));
DROP POLICY IF EXISTS attendance_batches_update_authenticated ON public.attendance_import_batches;
CREATE POLICY attendance_batches_update_authenticated ON public.attendance_import_batches
  FOR UPDATE TO authenticated
  USING (public.has_permission('people.attendance'))
  WITH CHECK (public.has_permission('people.attendance'));
DROP POLICY IF EXISTS attendance_batches_delete_admin ON public.attendance_import_batches;
CREATE POLICY attendance_batches_delete_admin ON public.attendance_import_batches
  FOR DELETE TO authenticated USING (public.is_admin());

-- 8f. attendance_override_logs (Admin-only immutable audit)
DROP POLICY IF EXISTS att_override_logs_select ON public.attendance_override_logs;
CREATE POLICY att_override_logs_select ON public.attendance_override_logs
  FOR SELECT TO authenticated
  USING (public.has_permission('people.attendance') OR public.is_admin());
DROP POLICY IF EXISTS att_override_logs_insert_admin ON public.attendance_override_logs;
CREATE POLICY att_override_logs_insert_admin ON public.attendance_override_logs
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin() AND overridden_by = auth.uid());

-- 8g. employee_salary_periods
DROP POLICY IF EXISTS salary_periods_select_authorized ON public.employee_salary_periods;
CREATE POLICY salary_periods_select_authorized ON public.employee_salary_periods
  FOR SELECT TO authenticated
  USING (public.has_permission('people.financials') OR public.has_permission('people.employees'));
DROP POLICY IF EXISTS salary_periods_insert_authorized ON public.employee_salary_periods;
CREATE POLICY salary_periods_insert_authorized ON public.employee_salary_periods
  FOR INSERT TO authenticated WITH CHECK (public.has_permission('people.financials'));
DROP POLICY IF EXISTS salary_periods_update_authorized ON public.employee_salary_periods;
CREATE POLICY salary_periods_update_authorized ON public.employee_salary_periods
  FOR UPDATE TO authenticated
  USING (public.has_permission('people.financials'))
  WITH CHECK (public.has_permission('people.financials'));
DROP POLICY IF EXISTS salary_periods_delete_admin ON public.employee_salary_periods;
CREATE POLICY salary_periods_delete_admin ON public.employee_salary_periods
  FOR DELETE TO authenticated USING (public.is_admin());

-- 8h. employee_salary_payments
DROP POLICY IF EXISTS salary_payments_select_authorized ON public.employee_salary_payments;
CREATE POLICY salary_payments_select_authorized ON public.employee_salary_payments
  FOR SELECT TO authenticated
  USING (public.has_permission('people.financials') OR public.has_permission('people.employees'));
DROP POLICY IF EXISTS salary_payments_insert_authorized ON public.employee_salary_payments;
CREATE POLICY salary_payments_insert_authorized ON public.employee_salary_payments
  FOR INSERT TO authenticated WITH CHECK (public.has_permission('people.financials'));
DROP POLICY IF EXISTS salary_payments_update_authorized ON public.employee_salary_payments;
CREATE POLICY salary_payments_update_authorized ON public.employee_salary_payments
  FOR UPDATE TO authenticated
  USING (public.has_permission('people.financials'))
  WITH CHECK (public.has_permission('people.financials'));
DROP POLICY IF EXISTS salary_payments_delete_admin ON public.employee_salary_payments;
CREATE POLICY salary_payments_delete_admin ON public.employee_salary_payments
  FOR DELETE TO authenticated USING (public.is_admin());

-- 8i. employee_salary_payment_allocations
DROP POLICY IF EXISTS salary_alloc_select_authorized ON public.employee_salary_payment_allocations;
CREATE POLICY salary_alloc_select_authorized ON public.employee_salary_payment_allocations
  FOR SELECT TO authenticated
  USING (public.has_permission('people.financials') OR public.has_permission('people.employees'));
DROP POLICY IF EXISTS salary_alloc_admin_all ON public.employee_salary_payment_allocations;
CREATE POLICY salary_alloc_admin_all ON public.employee_salary_payment_allocations
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 8j. employee_financial_transactions
DROP POLICY IF EXISTS emp_fin_tx_select_authorized ON public.employee_financial_transactions;
CREATE POLICY emp_fin_tx_select_authorized ON public.employee_financial_transactions
  FOR SELECT TO authenticated
  USING (public.has_permission('people.financials') OR public.has_permission('people.employees'));
DROP POLICY IF EXISTS emp_fin_tx_insert_authorized ON public.employee_financial_transactions;
CREATE POLICY emp_fin_tx_insert_authorized ON public.employee_financial_transactions
  FOR INSERT TO authenticated WITH CHECK (public.has_permission('people.financials'));
DROP POLICY IF EXISTS emp_fin_tx_update_authorized ON public.employee_financial_transactions;
CREATE POLICY emp_fin_tx_update_authorized ON public.employee_financial_transactions
  FOR UPDATE TO authenticated
  USING (public.has_permission('people.financials'))
  WITH CHECK (public.has_permission('people.financials'));
DROP POLICY IF EXISTS emp_fin_tx_delete_admin ON public.employee_financial_transactions;
CREATE POLICY emp_fin_tx_delete_admin ON public.employee_financial_transactions
  FOR DELETE TO authenticated USING (public.is_admin());

-- 8k. employee_uniform_issues & employee_uniform_issue_items
DROP POLICY IF EXISTS emp_uniform_issues_select ON public.employee_uniform_issues;
CREATE POLICY emp_uniform_issues_select ON public.employee_uniform_issues
  FOR SELECT TO authenticated
  USING (public.has_permission('uniforms.ledger') OR public.has_permission('people.employees'));
DROP POLICY IF EXISTS emp_uniform_issues_insert ON public.employee_uniform_issues;
CREATE POLICY emp_uniform_issues_insert ON public.employee_uniform_issues
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('uniforms.ledger') OR public.has_permission('people.employees'));
DROP POLICY IF EXISTS emp_uniform_issues_update ON public.employee_uniform_issues;
CREATE POLICY emp_uniform_issues_update ON public.employee_uniform_issues
  FOR UPDATE TO authenticated
  USING (public.has_permission('uniforms.ledger') OR public.has_permission('people.employees'))
  WITH CHECK (public.has_permission('uniforms.ledger') OR public.has_permission('people.employees'));
DROP POLICY IF EXISTS emp_uniform_issues_delete_admin ON public.employee_uniform_issues;
CREATE POLICY emp_uniform_issues_delete_admin ON public.employee_uniform_issues
  FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS emp_uniform_issue_items_select ON public.employee_uniform_issue_items;
CREATE POLICY emp_uniform_issue_items_select ON public.employee_uniform_issue_items
  FOR SELECT TO authenticated
  USING (public.has_permission('uniforms.ledger') OR public.has_permission('people.employees'));
DROP POLICY IF EXISTS emp_uniform_issue_items_insert ON public.employee_uniform_issue_items;
CREATE POLICY emp_uniform_issue_items_insert ON public.employee_uniform_issue_items
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('uniforms.ledger') OR public.has_permission('people.employees'));
DROP POLICY IF EXISTS emp_uniform_issue_items_update ON public.employee_uniform_issue_items;
CREATE POLICY emp_uniform_issue_items_update ON public.employee_uniform_issue_items
  FOR UPDATE TO authenticated
  USING (public.has_permission('uniforms.ledger') OR public.has_permission('people.employees'))
  WITH CHECK (public.has_permission('uniforms.ledger') OR public.has_permission('people.employees'));
DROP POLICY IF EXISTS emp_uniform_issue_items_delete_admin ON public.employee_uniform_issue_items;
CREATE POLICY emp_uniform_issue_items_delete_admin ON public.employee_uniform_issue_items
  FOR DELETE TO authenticated USING (public.is_admin());

-- 8l. departments, teams, employee_roles
DROP POLICY IF EXISTS departments_select_authenticated ON public.departments;
CREATE POLICY departments_select_authenticated ON public.departments
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS departments_insert_authorized ON public.departments;
CREATE POLICY departments_insert_authorized ON public.departments
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('people.employees') OR public.has_permission('admin.manage'));
DROP POLICY IF EXISTS departments_update_authorized ON public.departments;
CREATE POLICY departments_update_authorized ON public.departments
  FOR UPDATE TO authenticated
  USING (public.has_permission('people.employees') OR public.has_permission('admin.manage'))
  WITH CHECK (public.has_permission('people.employees') OR public.has_permission('admin.manage'));
DROP POLICY IF EXISTS departments_delete_admin ON public.departments;
CREATE POLICY departments_delete_admin ON public.departments
  FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS teams_select_authenticated ON public.teams;
CREATE POLICY teams_select_authenticated ON public.teams
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS teams_insert_authorized ON public.teams;
CREATE POLICY teams_insert_authorized ON public.teams
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('people.employees') OR public.has_permission('admin.manage'));
DROP POLICY IF EXISTS teams_update_authorized ON public.teams;
CREATE POLICY teams_update_authorized ON public.teams
  FOR UPDATE TO authenticated
  USING (public.has_permission('people.employees') OR public.has_permission('admin.manage'))
  WITH CHECK (public.has_permission('people.employees') OR public.has_permission('admin.manage'));
DROP POLICY IF EXISTS teams_delete_admin ON public.teams;
CREATE POLICY teams_delete_admin ON public.teams
  FOR DELETE TO authenticated USING (public.is_admin());

DROP POLICY IF EXISTS employee_roles_select_authenticated ON public.employee_roles;
CREATE POLICY employee_roles_select_authenticated ON public.employee_roles
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS employee_roles_insert_authorized ON public.employee_roles;
CREATE POLICY employee_roles_insert_authorized ON public.employee_roles
  FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('people.employees') OR public.has_permission('admin.manage'));
DROP POLICY IF EXISTS employee_roles_update_authorized ON public.employee_roles;
CREATE POLICY employee_roles_update_authorized ON public.employee_roles
  FOR UPDATE TO authenticated
  USING (public.has_permission('people.employees') OR public.has_permission('admin.manage'))
  WITH CHECK (public.has_permission('people.employees') OR public.has_permission('admin.manage'));
DROP POLICY IF EXISTS employee_roles_delete_admin ON public.employee_roles;
CREATE POLICY employee_roles_delete_admin ON public.employee_roles
  FOR DELETE TO authenticated USING (public.is_admin());

-- 8m. tips
DROP POLICY IF EXISTS tips_select_authorized ON public.tips;
CREATE POLICY tips_select_authorized ON public.tips
  FOR SELECT TO authenticated
  USING (
    public.has_permission('people.tips')
    OR public.has_permission('people.financials')
    OR public.has_permission('finance.sales')
  );
DROP POLICY IF EXISTS tips_insert_authorized ON public.tips;
CREATE POLICY tips_insert_authorized ON public.tips
  FOR INSERT TO authenticated WITH CHECK (public.has_permission('people.tips'));
DROP POLICY IF EXISTS tips_update_authorized ON public.tips;
CREATE POLICY tips_update_authorized ON public.tips
  FOR UPDATE TO authenticated
  USING (public.has_permission('people.tips'))
  WITH CHECK (public.has_permission('people.tips'));
DROP POLICY IF EXISTS tips_delete_admin ON public.tips;
CREATE POLICY tips_delete_admin ON public.tips
  FOR DELETE TO authenticated USING (public.is_admin());
