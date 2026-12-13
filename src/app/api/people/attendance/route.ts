import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { createAdminClient } from '@/lib/supabase/admin';
import { getTodayBusinessDate } from '@/lib/utils';
import {
  addCalendarDaysIso,
  computeArrivalDeltaMinutes,
  formatIsoToIstTime12h,
} from '@/lib/petpooja/attendance-parser';
import {
  evaluateEmployeeDayDiscrepancies,
  type PunchEventRecord,
} from '@/lib/attendance/punch-reconciliation';

export async function GET(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.attendance') &&
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.employees')
    ) {
      return NextResponse.json({ error: 'Forbidden: attendance permission required.' }, { status: 403 });
    }

    const admin = createAdminClient();
    const url = new URL(request.url);
    const searchParams = request.nextUrl ? request.nextUrl.searchParams : url.searchParams;
    const businessDate =
      searchParams.get('business_date') || searchParams.get('date') || getTodayBusinessDate();
    const prevDate = addCalendarDaysIso(businessDate, -1);
    const nextDate = addCalendarDaysIso(businessDate, 1);

    // 1. Fetch attendance + [D-1..D+1] punch events + batches in parallel (zero N+1)
    const [attRes, batchesRes, punchBatchesRes, punchEventsRes] = await Promise.all([
      admin
        .from('attendance')
        .select(
          'id, employee_id, business_date, status, shift_multiplier, source, petpooja_emp_id, punch_in, punch_out, working_hours, break_hours, overtime_hours, notes, is_admin_override, ignore_break_gap, original_status, original_shift_multiplier, original_punch_in, original_punch_out, original_working_hours, override_reason, overridden_by, overridden_at, scheduled_start_time, arrival_delta_minutes'
        )
        .eq('business_date', businessDate),
      admin
        .from('attendance_import_batches')
        .select('*')
        .eq('business_date', businessDate)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(1),
      admin
        .from('attendance_punch_batches')
        .select('id, file_name, date_from, date_to, punch_count, inserted_count, created_at')
        .contains('covered_dates', [businessDate])
        .order('created_at', { ascending: false })
        .limit(1),
      admin
        .from('attendance_punch_events')
        .select('*')
        .in('effective_business_date', [prevDate, businessDate, nextDate])
        .order('effective_punch_at', { ascending: true })
        .range(0, 4999),
    ]);

    if (attRes.error) {
      return NextResponse.json({ error: attRes.error.message }, { status: 500 });
    }
    const attData = attRes.data;
    const batches = batchesRes.data;
    const batch = batches && batches.length > 0 ? batches[0] : null;
    const punchBatch =
      punchBatchesRes.data && punchBatchesRes.data.length > 0 ? punchBatchesRes.data[0] : null;

    // Group punch events by employee_id -> effective_business_date
    const punchesByEmpAndDate = new Map<string, Record<string, PunchEventRecord[]>>();
    for (const ev of (punchEventsRes.data || []) as PunchEventRecord[]) {
      let empDates = punchesByEmpAndDate.get(ev.employee_id);
      if (!empDates) {
        empDates = {};
        punchesByEmpAndDate.set(ev.employee_id, empDates);
      }
      const dKey = String(ev.effective_business_date).slice(0, 10);
      if (!empDates[dKey]) empDates[dKey] = [];
      empDates[dKey].push(ev);
    }

    // 3. Fetch active non-exempt employees PLUS non-exempt employees with attendance on this date
    const attEmpIds = (attData || []).map((a: any) => a.employee_id).filter(Boolean);
    let empQuery = admin
      .from('employees')
      .select(
        'id, petpooja_emp_id, employee_code, name, department_id, role_id, employment_status, assigned_shift_id, is_attendance_exempt, is_contractor_aggregate, department:departments(name, name_hi), role:employee_roles(name, name_hi), assigned_shift:shifts(id, name, name_hi, start_time, end_time, crosses_midnight, grace_minutes)'
      )
      .eq('is_attendance_exempt', false)
      .eq('is_contractor_aggregate', false);

    if (attEmpIds.length > 0) {
      empQuery = empQuery.or(`employment_status.eq.Active,id.in.(${attEmpIds.join(',')})`);
    } else {
      empQuery = empQuery.eq('employment_status', 'Active');
    }

    const { data: emps, error: empErr } = await empQuery.order('name');
    if (empErr) {
      return NextResponse.json({ error: empErr.message }, { status: 500 });
    }

    const attMap = new Map<string, any>();
    (attData || []).forEach((a: any) => attMap.set(a.employee_id, a));

    let fdCount = 0;
    let hdCount = 0;
    let absentCount = 0;
    let totalMultiplier = 0;
    let reportedCount = 0;
    let attentionCount = 0;

    const rows = (emps || []).map((emp: any) => {
      const existing = attMap.get(emp.id);
      if (existing) reportedCount++;

      const status = existing ? existing.status : 'Absent';
      const shiftMultiplier = existing ? Number(existing.shift_multiplier ?? 0) : 0.0;
      const source = existing?.source || (batch ? 'petpooja_biometric' : 'unrecorded');

      if (status === 'FD' || status === 'Present' || status === '2P') fdCount++;
      else if (status === 'HD' || status === 'Half Day') hdCount++;
      else absentCount++;

      totalMultiplier += shiftMultiplier;

      const empDatesMap = punchesByEmpAndDate.get(emp.id) || {};
      const dayPunches = empDatesMap[businessDate] || [];
      const hasBiometricPunches =
        dayPunches.some((p) => p.origin_type === 'biometric') ||
        existing?.source === 'petpooja_biometric' ||
        Boolean(existing?.original_punch_in || existing?.original_punch_out);
      const isAdjusted =
        Boolean(existing?.is_admin_override) ||
        dayPunches.some(
          (p) =>
            p.origin_type === 'admin_manual' ||
            p.is_time_edited ||
            p.is_date_reassigned ||
            p.punch_status !== 'active'
        );

      const sourceDisplayMode =
        hasBiometricPunches && isAdjusted
          ? 'biometric_adjusted'
          : isAdjusted
          ? 'admin_manual'
          : hasBiometricPunches || source === 'petpooja_biometric'
          ? 'petpooja_biometric'
          : 'unrecorded';

      const evalRes = evaluateEmployeeDayDiscrepancies({
        targetDate: businessDate,
        punchesByDate: empDatesMap,
        masterRecord: existing || null,
      });
      if (evalRes.issueCount > 0) attentionCount++;

      const activeDayTimes = dayPunches
        .filter((p) => p.punch_status === 'active')
        .map((p) => formatIsoToIstTime12h(p.effective_punch_at));

      const shiftObj = Array.isArray(emp.assigned_shift) ? emp.assigned_shift[0] : emp.assigned_shift;
      const scheduledStartTime = existing?.scheduled_start_time || shiftObj?.start_time || null;
      const arrivalDeltaMinutes =
        existing?.arrival_delta_minutes !== null && existing?.arrival_delta_minutes !== undefined
          ? Number(existing.arrival_delta_minutes)
          : computeArrivalDeltaMinutes(existing?.punch_in, scheduledStartTime);

      return {
        attendance_id: existing?.id || null,
        employee_id: emp.id,
        petpooja_emp_id: emp.petpooja_emp_id,
        employee_code: emp.employee_code,
        name: emp.name,
        department: emp.department,
        role: emp.role,
        assigned_shift_id: emp.assigned_shift_id || null,
        shift_id: emp.assigned_shift_id || null,
        shift_name: shiftObj?.name || null,
        shift_name_hi: shiftObj?.name_hi || null,
        scheduled_start_time: scheduledStartTime,
        arrival_delta_minutes: arrivalDeltaMinutes,
        status,
        shift_multiplier: shiftMultiplier,
        punch_in: existing?.punch_in || null,
        punch_out: existing?.punch_out || null,
        working_hours: existing?.working_hours || null,
        break_hours: existing?.break_hours || null,
        overtime_hours: existing ? Number(existing.overtime_hours || 0) : 0,
        source,
        source_display_mode: sourceDisplayMode,
        notes: existing?.notes || null,
        is_admin_override: Boolean(existing?.is_admin_override),
        ignore_break_gap: Boolean(existing?.ignore_break_gap),
        original_status: existing?.original_status || null,
        original_shift_multiplier:
          existing?.original_shift_multiplier !== null && existing?.original_shift_multiplier !== undefined
            ? Number(existing.original_shift_multiplier)
            : null,
        original_punch_in: existing?.original_punch_in || null,
        original_punch_out: existing?.original_punch_out || null,
        original_working_hours: existing?.original_working_hours || null,
        override_reason: existing?.override_reason || null,
        overridden_at: existing?.overridden_at || null,
        punch_summary: {
          activeCount: evalRes.metrics.activeCount,
          ignoredCount: evalRes.metrics.ignoredCount,
          deletedCount: evalRes.metrics.deletedCount,
          hasBiometricPunches,
          previewTimes: activeDayTimes,
          issues: evalRes.issues,
          issueCodes: evalRes.issueCodes,
          issueCount: evalRes.issueCount,
        },
      };
    });

    const finalTotalMultiplier = Math.round(totalMultiplier * 100) / 100;

    return NextResponse.json({
      businessDate,
      callerRole: caller.roleName,
      isAdmin: caller.isAdmin,
      isReported: reportedCount > 0,
      isBiometric: Boolean(batch || attData?.some((a: any) => a.source === 'petpooja_biometric')),
      batch: batch || null,
      punchBatch,
      stats: {
        totalEmployees: rows.length,
        reportedCount,
        fdCount,
        hdCount,
        absentCount,
        totalMultiplier: finalTotalMultiplier,
        attentionCount,
      },
      rows,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to load attendance.' }, { status: 500 });
  }
}
