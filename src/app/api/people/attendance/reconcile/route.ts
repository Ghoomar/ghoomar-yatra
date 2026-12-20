import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { createAdminClient } from '@/lib/supabase/admin';
import { getTodayBusinessDate } from '@/lib/utils';
import {
  addCalendarDaysIso,
  formatIstIsoTimestamp,
  parsePunchTimeToken,
} from '@/lib/petpooja/attendance-parser';
import { recalculateEmployeePeriodAndFifo } from '@/lib/salary-engine';
import {
  loadAttendancePolicyBundle,
  resolveRuleProfileForEmployee,
} from '@/lib/attendance/payable-rules';

const ALLOWED_ATTENDANCE_STATUSES = new Set([
  'FD',
  'HD',
  'Absent',
  'Present',
  'Half Day',
  '1.5P',
  '2P',
  'Weekly Off',
  'Leave',
]);
const EXIT_STATUSES = new Set(['Inactive', 'Left', 'Resigned', 'Terminated']);

function normalizeAttendanceStatusAndMult(
  rawStatus: string,
  explicitMult?: number | string | null
): { status: string; shiftMultiplier: number } {
  const customMult =
    explicitMult !== undefined && explicitMult !== null && Number.isFinite(Number(explicitMult))
      ? Math.max(0, Math.min(3, Math.round(Number(explicitMult) * 100) / 100))
      : null;

  if (rawStatus === '2P') {
    return { status: '2P', shiftMultiplier: customMult ?? 2.0 };
  }
  if (rawStatus === '1.5P') {
    return { status: '1.5P', shiftMultiplier: customMult ?? 1.5 };
  }
  if (rawStatus === 'FD' || rawStatus === 'Present') {
    const mult = customMult ?? 1.0;
    if (Math.abs(mult - 1.5) < 0.05) return { status: '1.5P', shiftMultiplier: 1.5 };
    if (mult >= 1.9 && mult <= 2.05) return { status: '2P', shiftMultiplier: 2.0 };
    return { status: rawStatus, shiftMultiplier: mult };
  }
  if (rawStatus === 'HD' || rawStatus === 'Half Day') {
    return { status: rawStatus, shiftMultiplier: customMult ?? 0.5 };
  }
  return { status: rawStatus, shiftMultiplier: customMult ?? 0.0 };
}

export async function GET(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (
      !caller.isAdmin &&
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.attendance') &&
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.employees')
    ) {
      return NextResponse.json({ error: 'Forbidden: attendance permission required.' }, { status: 403 });
    }

    const searchParams = request.nextUrl.searchParams;
    const employeeId = String(searchParams.get('employee_id') || '').trim();
    const anchorDate = String(searchParams.get('date') || searchParams.get('business_date') || getTodayBusinessDate()).trim();

    if (!employeeId || !/^\d{4}-\d{2}-\d{2}$/.test(anchorDate)) {
      return NextResponse.json({ error: 'employee_id and valid YYYY-MM-DD date are required.' }, { status: 400 });
    }

    const fromDate = addCalendarDaysIso(anchorDate, -6);
    const toDate = addCalendarDaysIso(anchorDate, 1);

    // Collect distinct YYYY-MM salary months covered by [D-6..D+1]
    const months = Array.from(
      new Set([fromDate.slice(0, 7), anchorDate.slice(0, 7), toDate.slice(0, 7)])
    );

    const admin = createAdminClient();
    const [empRes, punchesRes, attRes, periodsRes, punchLogsRes, overrideLogsRes, policyBundle] = await Promise.all([
      admin
        .from('employees')
        .select('id, petpooja_emp_id, employee_code, name, department_id, employment_status, department:departments(name, name_hi), role:employee_roles(name, name_hi), assigned_shift:shifts(id, name, name_hi, start_time, end_time, crosses_midnight)')
        .eq('id', employeeId)
        .maybeSingle(),
      admin
        .from('attendance_punch_events')
        .select('*')
        .eq('employee_id', employeeId)
        .or(
          `and(effective_business_date.gte.${fromDate},effective_business_date.lte.${toDate}),and(original_business_date.gte.${fromDate},original_business_date.lte.${toDate})`
        )
        .order('effective_punch_at', { ascending: true })
        .range(0, 999),
      admin
        .from('attendance')
        .select('*')
        .eq('employee_id', employeeId)
        .gte('business_date', fromDate)
        .lte('business_date', toDate)
        .order('business_date', { ascending: true }),
      admin
        .from('employee_salary_periods')
        .select('salary_month, status')
        .eq('employee_id', employeeId)
        .in('salary_month', months),
      admin
        .from('attendance_punch_audit_log')
        .select('*')
        .eq('employee_id', employeeId)
        .order('created_at', { ascending: false })
        .limit(40),
      admin
        .from('attendance_override_logs')
        .select('*')
        .eq('employee_id', employeeId)
        .gte('business_date', fromDate)
        .lte('business_date', toDate)
        .order('created_at', { ascending: false })
        .limit(40),
      loadAttendancePolicyBundle(admin),
    ]);

    if (empRes.error || !empRes.data) {
      return NextResponse.json({ error: empRes.error?.message || 'Employee not found.' }, { status: 404 });
    }

    const deptObj = Array.isArray(empRes.data.department)
      ? empRes.data.department[0]
      : empRes.data.department;
    const ruleProfile = resolveRuleProfileForEmployee(
      { departmentId: empRes.data.department_id, departmentName: deptObj?.name || null },
      policyBundle.profiles
    );

    const closedMonths = (periodsRes.data || [])
      .filter((p: any) => p.status === 'closed')
      .map((p: any) => p.salary_month);

    return NextResponse.json({
      employee: empRes.data,
      ruleProfile,
      graceMinutes: policyBundle.settings.grace_minutes,
      anchorDate,
      windowFrom: fromDate,
      windowTo: toDate,
      punches: punchesRes.data || [],
      attendanceRows: attRes.data || [],
      closedMonths,
      punchAuditLogs: punchLogsRes.data || [],
      overrideLogs: overrideLogsRes.data || [],
      isAdmin: caller.isAdmin,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to load reconciliation workbench.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!caller.isAdmin) {
      return NextResponse.json(
        { error: 'Forbidden: strictly Admin role is required to modify biometric punches or reconcile attendance.' },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const employeeId = String(body.employee_id || '').trim();
    const reason = String(body.reason || body.override_reason || '').trim();
    const rawMutations = Array.isArray(body.punch_mutations) ? body.punch_mutations : [];
    const rawUpdates = Array.isArray(body.attendance_updates) ? body.attendance_updates : [];

    if (!employeeId) {
      return NextResponse.json({ error: 'employee_id is required.' }, { status: 400 });
    }
    if (!reason) {
      return NextResponse.json({ error: 'Reconciliation reason is mandatory.' }, { status: 400 });
    }

    // Normalize punch mutations and enforce Move-Date vs Edit-Time timestamp invariant
    const normalizedMutations: any[] = [];
    for (const mut of rawMutations) {
      const mutType = String(mut?.type || '').trim();
      if (!mutType) continue;

      if (mutType === 'manual_add' || mutType === 'edit_time') {
        let isoTs = typeof mut.effective_punch_at === 'string' ? mut.effective_punch_at.trim() : '';
        const effDate = String(mut.effective_business_date || '').trim();

        if (!isoTs && mut.time_str && /^\d{4}-\d{2}-\d{2}$/.test(effDate)) {
          const parsedTime = parsePunchTimeToken(String(mut.time_str));
          if (!parsedTime) {
            return NextResponse.json({ error: `Invalid time format: ${mut.time_str}` }, { status: 400 });
          }
          const physicalDate = mut.is_next_morning ? addCalendarDaysIso(effDate, 1) : effDate;
          isoTs = formatIstIsoTimestamp(physicalDate, parsedTime.hours24, parsedTime.minutes, parsedTime.seconds);
        }

        if (!isoTs) {
          return NextResponse.json({ error: `effective_punch_at or time_str is required for ${mutType}.` }, { status: 400 });
        }
        if (mutType === 'manual_add' && !/^\d{4}-\d{2}-\d{2}$/.test(effDate)) {
          return NextResponse.json({ error: 'effective_business_date (YYYY-MM-DD) is required for manual_add.' }, { status: 400 });
        }

        normalizedMutations.push({
          type: mutType,
          punch_id: mut.punch_id || null,
          effective_punch_at: isoTs,
          effective_business_date: effDate || null,
          reason: mut.reason || reason,
        });
      } else if (mutType === 'move_date') {
        const targetDate = String(mut.effective_business_date || '').trim();
        if (!mut.punch_id || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
          return NextResponse.json({ error: 'punch_id and effective_business_date are required for move_date.' }, { status: 400 });
        }
        // Explicitly omit effective_punch_at so physical timestamp NEVER shifts by ±24h
        normalizedMutations.push({
          type: 'move_date',
          punch_id: mut.punch_id,
          effective_business_date: targetDate,
          reason: mut.reason || reason,
        });
      } else if (mutType === 'ignore_duplicate' || mutType === 'delete' || mutType === 'restore') {
        if (!mut.punch_id) {
          return NextResponse.json({ error: `punch_id is required for ${mutType}.` }, { status: 400 });
        }
        normalizedMutations.push({
          type: mutType,
          punch_id: mut.punch_id,
          reason: mut.reason || reason,
        });
      } else {
        return NextResponse.json({ error: `Unsupported punch mutation type: ${mutType}` }, { status: 400 });
      }
    }

    const normalizedUpdates: any[] = [];
    for (const upd of rawUpdates) {
      const bDate = String(upd?.business_date || '').trim();
      const rawStatus = String(upd?.status || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(bDate)) {
        return NextResponse.json({ error: `Invalid attendance business_date: ${bDate}` }, { status: 400 });
      }
      if (!ALLOWED_ATTENDANCE_STATUSES.has(rawStatus)) {
        return NextResponse.json({ error: `Unsupported attendance status: ${rawStatus}` }, { status: 400 });
      }
      const { status, shiftMultiplier } = normalizeAttendanceStatusAndMult(rawStatus, upd.shift_multiplier);
      normalizedUpdates.push({
        business_date: bDate,
        status,
        shift_multiplier: shiftMultiplier,
        punch_in: upd.punch_in || null,
        punch_out: upd.punch_out || null,
        working_hours: upd.working_hours || null,
        break_hours: upd.break_hours || null,
        ignore_break_gap: Boolean(upd.ignore_break_gap),
        overtime_review_status: upd.overtime_review_status || null,
        overtime_flag: upd.overtime_flag || null,
        reason: upd.reason || reason,
      });
    }

    const admin = createAdminClient();

    const { data: rpcRes, error: rpcErr } = await admin.rpc('fn_reconcile_employee_punches_atomic', {
      p_employee_id: employeeId,
      p_actor_id: caller.user.id,
      p_punch_mutations: normalizedMutations,
      p_attendance_updates: normalizedUpdates,
      p_reason: reason,
    });

    if (rpcErr || !rpcRes?.success) {
      const status = rpcErr?.code === '42501' ? 403 : 500;
      return NextResponse.json(
        { error: rpcErr?.message || 'Failed to reconcile biometric punches.' },
        { status }
      );
    }

    // Sync leaving date if employee is non-Active
    const { data: empRow } = await admin
      .from('employees')
      .select('employment_status')
      .eq('id', employeeId)
      .maybeSingle();

    if (empRow && EXIT_STATUSES.has(empRow.employment_status)) {
      await admin.rpc('fn_sync_employee_leaving_date', { p_employee_id: employeeId });
    }

    // Recalculate draft salary periods across all touched months; report closed months cleanly (Warn & Allow)
    const touchedMonths = Array.from(
      new Set<string>(normalizedUpdates.map((u) => String(u.business_date).slice(0, 7)))
    ).sort();

    const closedMonthsSkipped: string[] = [];
    const recalculatedMonths: string[] = [];

    for (const month of touchedMonths) {
      const salRes = await recalculateEmployeePeriodAndFifo(admin, employeeId, month);
      if (salRes.skippedClosed) {
        closedMonthsSkipped.push(month);
      } else if (salRes.success) {
        recalculatedMonths.push(month);
      }
    }

    return NextResponse.json({
      success: true,
      mutatedPunches: Number(rpcRes.mutated_punches || 0),
      updatedAttendanceDates: rpcRes.updated_attendance_dates || [],
      closedMonthsSkipped,
      recalculatedMonths,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'Failed to save punch reconciliation.' },
      { status: 500 }
    );
  }
}
