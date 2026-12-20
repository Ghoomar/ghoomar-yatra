import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { computeArrivalDeltaMinutes } from '@/lib/petpooja/attendance-parser';
import { recalculateEmployeePeriodAndFifo } from '@/lib/salary-engine';

const ALLOWED_STATUSES = new Set(['FD', 'HD', 'Absent', 'Present', 'Half Day', '1.5P', '2P', 'Weekly Off', 'Leave']);
const EXIT_STATUSES = new Set(['Inactive', 'Left', 'Resigned', 'Terminated']);

function resolveStatusAndMultiplier(rawStatus: string): { status: string; shiftMultiplier: number } {
  if (rawStatus === '2P') {
    return { status: '2P', shiftMultiplier: 2.0 };
  }
  if (rawStatus === '1.5P') {
    return { status: '1.5P', shiftMultiplier: 1.5 };
  }
  if (rawStatus === 'FD' || rawStatus === 'Present') {
    return { status: rawStatus, shiftMultiplier: 1.0 };
  }
  if (rawStatus === 'HD' || rawStatus === 'Half Day') {
    return { status: rawStatus, shiftMultiplier: 0.5 };
  }
  return { status: rawStatus, shiftMultiplier: 0.0 };
}

export async function POST(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!caller.isAdmin) {
      return NextResponse.json(
        { error: 'Forbidden: strictly Admin role is required for attendance overrides.' },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const employeeId = typeof body.employee_id === 'string' ? body.employee_id.trim() : '';
    const businessDate = typeof body.business_date === 'string' ? body.business_date.trim() : '';
    const rawStatus = typeof body.status === 'string' ? body.status.trim() : '';
    const overrideReason = String(body.override_reason ?? body.reason ?? '').trim();

    if (!employeeId) {
      return NextResponse.json({ error: 'employee_id is required.' }, { status: 400 });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
      return NextResponse.json({ error: 'Valid business_date (YYYY-MM-DD) is required.' }, { status: 400 });
    }
    if (!ALLOWED_STATUSES.has(rawStatus)) {
      return NextResponse.json({ error: `Unsupported attendance status: ${rawStatus}` }, { status: 400 });
    }
    if (!overrideReason) {
      return NextResponse.json({ error: 'override_reason is mandatory for Admin overrides.' }, { status: 400 });
    }

    const admin = createAdminClient();

    // 1. Load employee & assigned shift
    const { data: emp, error: empErr } = await admin
      .from('employees')
      .select(
        'id, petpooja_emp_id, employment_status, assigned_shift_id, is_attendance_exempt, is_contractor_aggregate, assigned_shift:shifts(start_time)'
      )
      .eq('id', employeeId)
      .maybeSingle();

    if (empErr || !emp) {
      return NextResponse.json({ error: 'Employee not found.' }, { status: 404 });
    }
    if (emp.is_attendance_exempt || emp.is_contractor_aggregate) {
      return NextResponse.json(
        { error: 'Cannot record attendance override for an attendance-exempt or contractor-aggregate employee.' },
        { status: 400 }
      );
    }

    // 2. Fetch existing attendance record (if any)
    const { data: existing, error: exErr } = await admin
      .from('attendance')
      .select('*')
      .eq('employee_id', employeeId)
      .eq('business_date', businessDate)
      .maybeSingle();

    if (exErr) {
      return NextResponse.json({ error: exErr.message }, { status: 500 });
    }

    const { status, shiftMultiplier } = resolveStatusAndMultiplier(rawStatus);
    const punchIn =
      body.punch_in !== undefined ? (body.punch_in ? String(body.punch_in).trim() : null) : existing?.punch_in ?? null;
    const punchOut =
      body.punch_out !== undefined
        ? body.punch_out
          ? String(body.punch_out).trim()
          : null
        : existing?.punch_out ?? null;
    const workingHours =
      body.working_hours !== undefined
        ? body.working_hours
          ? String(body.working_hours).trim()
          : null
        : existing?.working_hours ?? null;

    // Preserve original Attendo biometric values ONLY on first override
    const isFirstOverride = !existing?.is_admin_override;
    const originalStatus = isFirstOverride ? existing?.status ?? null : existing.original_status ?? null;
    const originalShiftMultiplier = isFirstOverride
      ? existing?.shift_multiplier ?? null
      : existing.original_shift_multiplier ?? null;
    const originalPunchIn = isFirstOverride ? existing?.punch_in ?? null : existing.original_punch_in ?? null;
    const originalPunchOut = isFirstOverride ? existing?.punch_out ?? null : existing.original_punch_out ?? null;
    const originalWorkingHours = isFirstOverride
      ? existing?.working_hours ?? null
      : existing.original_working_hours ?? null;

    const shiftObj = Array.isArray(emp.assigned_shift) ? emp.assigned_shift[0] : emp.assigned_shift;
    const scheduledStartTime = shiftObj?.start_time || existing?.scheduled_start_time || null;

    let arrivalDeltaMinutes: number | null = null;
    if (punchIn && scheduledStartTime) {
      const { data: rpcDelta, error: deltaErr } = await admin.rpc('fn_compute_arrival_delta_minutes', {
        p_punch_in: punchIn,
        p_shift_start: scheduledStartTime,
      });
      arrivalDeltaMinutes =
        !deltaErr && rpcDelta !== undefined && rpcDelta !== null
          ? Number(rpcDelta)
          : computeArrivalDeltaMinutes(punchIn, scheduledStartTime);
    }

    const nowIso = new Date().toISOString();
    const resolvedOvertimeReviewStatus: string | null =
      body.overtime_review_status !== undefined
        ? body.overtime_review_status
        : existing?.overtime_flag && existing?.overtime_review_status === 'pending'
        ? shiftMultiplier >= 1.9
          ? 'approved_2p'
          : shiftMultiplier >= 1.45
          ? 'approved_1_5p'
          : 'kept_1p'
        : existing?.overtime_review_status ?? null;
    const isFinalOtDecision =
      resolvedOvertimeReviewStatus === 'approved_1_5p' ||
      resolvedOvertimeReviewStatus === 'approved_2p' ||
      resolvedOvertimeReviewStatus === 'kept_1p';
    const shouldStampOtReviewer =
      isFinalOtDecision &&
      (resolvedOvertimeReviewStatus !== existing?.overtime_review_status ||
        !existing?.overtime_reviewed_by ||
        !existing?.overtime_reviewed_at);

    const upsertPayload = {
      employee_id: employeeId,
      business_date: businessDate,
      status,
      shift_multiplier: shiftMultiplier,
      source: existing?.source || 'admin_override',
      petpooja_emp_id: existing?.petpooja_emp_id ?? emp.petpooja_emp_id ?? null,
      punch_in: punchIn,
      punch_out: punchOut,
      working_hours: workingHours,
      break_hours: existing?.break_hours ?? null,
      notes: existing?.notes ?? null,
      marked_by: caller.user.id,
      raw_metadata: null,
      is_admin_override: true,
      original_status: originalStatus,
      original_shift_multiplier: originalShiftMultiplier,
      original_punch_in: originalPunchIn,
      original_punch_out: originalPunchOut,
      original_working_hours: originalWorkingHours,
      override_reason: overrideReason,
      overridden_by: caller.user.id,
      overridden_at: nowIso,
      scheduled_start_time: scheduledStartTime,
      arrival_delta_minutes: arrivalDeltaMinutes,
      overtime_review_status: resolvedOvertimeReviewStatus,
      overtime_reviewed_by: shouldStampOtReviewer
        ? caller.user.id
        : existing?.overtime_reviewed_by ?? null,
      overtime_reviewed_at: shouldStampOtReviewer
        ? nowIso
        : existing?.overtime_reviewed_at ?? null,
      attendance_state: 'complete',
      updated_at: nowIso,
    };

    const { data: savedAtt, error: upsertErr } = await admin
      .from('attendance')
      .upsert(upsertPayload, { onConflict: 'employee_id,business_date' })
      .select()
      .single();

    if (upsertErr || !savedAtt) {
      return NextResponse.json({ error: upsertErr?.message || 'Failed to save override.' }, { status: 500 });
    }

    // 3. Append immutable audit log in attendance_override_logs
    const { error: logErr } = await admin.from('attendance_override_logs').insert({
      attendance_id: savedAtt.id,
      employee_id: employeeId,
      business_date: businessDate,
      old_status: existing?.status ?? null,
      new_status: status,
      old_punch_in: existing?.punch_in ?? null,
      new_punch_in: punchIn,
      old_punch_out: existing?.punch_out ?? null,
      new_punch_out: punchOut,
      reason: overrideReason,
      overridden_by: caller.user.id,
    });

    if (logErr) {
      return NextResponse.json({ error: `Override saved but audit log failed: ${logErr.message}` }, { status: 500 });
    }

    // 4. Guardrail 2: sync leaving_date if employee is non-Active
    if (EXIT_STATUSES.has(emp.employment_status)) {
      await admin.rpc('fn_sync_employee_leaving_date', { p_employee_id: employeeId });
    }

    // 5. Immediately recalculate month's salary period + FIFO allocation
    const salaryMonth = businessDate.slice(0, 7);
    const salaryResult = await recalculateEmployeePeriodAndFifo(admin, employeeId, salaryMonth);

    return NextResponse.json({
      success: true,
      attendance: savedAtt,
      period: salaryResult.period || null,
      message: 'Attendance override saved and payroll recalculated.',
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to process attendance override.' }, { status: 500 });
  }
}
