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
import {
  buildMonthDateList,
  getDaysInMonth,
  isValidYearMonth,
  type MonthlyAttendanceDayCell,
  type MonthlyAttendanceEmployee,
} from '@/lib/people/attendance-matrix';
import {
  computeHousekeepingCapSummary,
  loadAttendancePolicyBundle,
  PUNCH_FIRST_CUTOVER_DATE,
  resolveRuleProfileForEmployee,
} from '@/lib/attendance/payable-rules';

const POSTGREST_PAGE_SIZE = 1000;

async function fetchAllRowsPaged<T>(
  buildQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>
): Promise<{ data: T[]; error: any }> {
  const all: T[] = [];
  for (let page = 0; page < 20; page++) {
    const from = page * POSTGREST_PAGE_SIZE;
    const to = from + POSTGREST_PAGE_SIZE - 1;
    const { data, error } = await buildQuery(from, to);
    if (error) return { data: [], error };
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < POSTGREST_PAGE_SIZE) break;
  }
  return { data: all, error: null };
}

async function handleMonthlyAttendanceGet(
  admin: ReturnType<typeof createAdminClient>,
  caller: { roleName: string | null; isAdmin: boolean },
  rawMonth: string | null
) {
  const month = isValidYearMonth(rawMonth) ? rawMonth : getTodayBusinessDate().slice(0, 7);
  const monthDates = buildMonthDateList(month);
  const startDate = monthDates[0];
  const endDate = monthDates[monthDates.length - 1];
  const punchStartDate = addCalendarDaysIso(startDate, -1);
  const punchEndDate = addCalendarDaysIso(endDate, 1);

  // Batch fetch full month attendance + punch events + policy rules in parallel (zero 31-day loops / zero N+1)
  const todayStr = getTodayBusinessDate();
  const [attRes, punchRes, policyBundle] = await Promise.all([
    fetchAllRowsPaged<any>((from, to) =>
      admin
        .from('attendance')
        .select(
          'id, employee_id, business_date, status, shift_multiplier, source, petpooja_emp_id, punch_in, punch_out, working_hours, break_hours, overtime_hours, notes, is_admin_override, ignore_break_gap, original_status, original_shift_multiplier, original_punch_in, original_punch_out, original_working_hours, override_reason, overridden_by, overridden_at, scheduled_start_time, arrival_delta_minutes, overtime_flag, overtime_review_status, attendance_state, rule_profile_code, net_working_minutes'
        )
        .gte('business_date', startDate)
        .lte('business_date', endDate)
        .order('business_date', { ascending: true })
        .order('employee_id', { ascending: true })
        .range(from, to)
    ),
    fetchAllRowsPaged<PunchEventRecord>((from, to) =>
      admin
        .from('attendance_punch_events')
        .select(
          'id, employee_id, petpooja_emp_id, batch_id, origin_type, original_punch_at, original_business_date, original_seq, effective_punch_at, effective_business_date, punch_status, is_time_edited, is_date_reassigned, modified_by, modified_at, modification_reason'
        )
        .gte('effective_business_date', punchStartDate)
        .lte('effective_business_date', punchEndDate)
        .order('effective_punch_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to)
    ),
    loadAttendancePolicyBundle(admin),
  ]);

  if (attRes.error) {
    return NextResponse.json({ error: attRes.error.message }, { status: 500 });
  }

  const attRows = attRes.data;
  const punchRows = punchRes.error ? [] : punchRes.data;

  // Include active attendance-tracked staff PLUS any inactive/left employee with records in this month
  const attEmpIds = Array.from(
    new Set(attRows.map((a: any) => String(a.employee_id || '')).filter(Boolean))
  );

  let empQuery = admin
    .from('employees')
    .select(
      'id, petpooja_emp_id, employee_code, name, name_hi, department_id, role_id, employment_status, assigned_shift_id, is_attendance_exempt, is_contractor_aggregate, department:departments(name, name_hi), role:employee_roles(name, name_hi), assigned_shift:shifts(id, name, name_hi, start_time, end_time, crosses_midnight, grace_minutes)'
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

  // Group attendance rows by employee_id -> business_date
  const attByEmp = new Map<string, Map<string, any>>();
  const datesWithRecords = new Set<string>();
  for (const a of attRows) {
    const empId = String(a.employee_id);
    const dKey = String(a.business_date).slice(0, 10);
    datesWithRecords.add(dKey);
    let empMap = attByEmp.get(empId);
    if (!empMap) {
      empMap = new Map();
      attByEmp.set(empId, empMap);
    }
    empMap.set(dKey, a);
  }

  // Group punch events by employee_id -> effective_business_date
  const punchesByEmp = new Map<string, Record<string, PunchEventRecord[]>>();
  for (const ev of punchRows) {
    const empId = String(ev.employee_id);
    const dKey = String(ev.effective_business_date).slice(0, 10);
    let empDates = punchesByEmp.get(empId);
    if (!empDates) {
      empDates = {};
      punchesByEmp.set(empId, empDates);
    }
    if (!empDates[dKey]) empDates[dKey] = [];
    empDates[dKey].push(ev);
  }

  let totalPresent = 0;
  let totalHalfDay = 0;
  let totalAbsent = 0;
  let totalOnShift = 0;
  let totalOvertimeFlags = 0;
  let totalEffective = 0;
  let totalIssues = 0;
  let totalOverrides = 0;
  const hkRecords: Array<{ business_date: string; shift_multiplier: number; department_name?: string | null }> = [];

  const employees: MonthlyAttendanceEmployee[] = (emps || []).map((emp: any) => {
    const deptObj = Array.isArray(emp.department) ? emp.department[0] : emp.department;
    const roleObj = Array.isArray(emp.role) ? emp.role[0] : emp.role;
    const shiftObj = Array.isArray(emp.assigned_shift) ? emp.assigned_shift[0] : emp.assigned_shift;
    const empAttMap = attByEmp.get(emp.id) || new Map<string, any>();
    const empPunchesMap = punchesByEmp.get(emp.id) || {};
    const empProfile = resolveRuleProfileForEmployee(
      { departmentId: emp.department_id, departmentName: deptObj?.name || null },
      policyBundle.profiles
    );

    const days: Record<string, MonthlyAttendanceDayCell> = {};

    for (const d of monthDates) {
      const existing = empAttMap.get(d);
      const dayPunches = empPunchesMap[d] || [];

      // Skip unmarked days that have neither an attendance row nor biometric punches
      if (!existing && dayPunches.length === 0) continue;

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

      const sourceDisplayMode: MonthlyAttendanceDayCell['source_display_mode'] =
        hasBiometricPunches && isAdjusted
          ? 'biometric_adjusted'
          : isAdjusted
          ? 'admin_manual'
          : hasBiometricPunches || existing?.source === 'petpooja_biometric'
          ? 'petpooja_biometric'
          : 'unrecorded';

      const isPunchFirstDay = d >= PUNCH_FIRST_CUTOVER_DATE;
      const evalRes = evaluateEmployeeDayDiscrepancies({
        targetDate: d,
        punchesByDate: empPunchesMap,
        masterRecord: existing || null,
        referenceDate: isPunchFirstDay ? todayStr : undefined,
        profile: isPunchFirstDay ? empProfile : null,
        graceMinutes: policyBundle.settings.grace_minutes,
        suppressMasterMismatch: isPunchFirstDay,
      });

      const status = existing ? existing.status : 'Unmarked';
      const shiftMultiplier = existing ? Number(existing.shift_multiplier ?? 0) : 0;
      const scheduledStartTime = existing?.scheduled_start_time || shiftObj?.start_time || null;
      const arrivalDeltaMinutes =
        existing?.arrival_delta_minutes !== null && existing?.arrival_delta_minutes !== undefined
          ? Number(existing.arrival_delta_minutes)
          : computeArrivalDeltaMinutes(existing?.punch_in, scheduledStartTime);

      const isOnShiftDay =
        existing?.attendance_state === 'on_shift' || (evalRes.hasOnShift && shiftMultiplier === 0);

      if (existing) {
        if (status === 'FD' || status === 'Present' || status === '1.5P' || status === '2P') totalPresent++;
        else if (status === 'HD' || status === 'Half Day') totalHalfDay++;
        else if (isOnShiftDay) totalOnShift++;
        else if (status === 'Absent') totalAbsent++;
        totalEffective += shiftMultiplier;
        if (existing.is_admin_override) totalOverrides++;
        hkRecords.push({
          business_date: d,
          shift_multiplier: shiftMultiplier,
          department_name: deptObj?.name || null,
        });
      } else if (isOnShiftDay) {
        totalOnShift++;
      }
      if (evalRes.hasPotential15p || evalRes.hasPotential2p) totalOvertimeFlags++;
      if (evalRes.issueCount > 0) totalIssues++;

      days[d] = {
        business_date: d,
        attendance_id: existing?.id || null,
        status,
        shift_multiplier: shiftMultiplier,
        punch_in: existing?.punch_in || evalRes.metrics.firstPunch12h || null,
        punch_out: existing?.punch_out || null,
        working_hours: existing?.working_hours || null,
        break_hours: existing?.break_hours || null,
        overtime_hours: existing ? Number(existing.overtime_hours || 0) : 0,
        source: existing?.source || (hasBiometricPunches ? 'petpooja_biometric' : 'unrecorded'),
        source_display_mode: sourceDisplayMode,
        is_admin_override: Boolean(existing?.is_admin_override),
        ignore_break_gap: Boolean(existing?.ignore_break_gap),
        notes: existing?.notes || null,
        original_status: existing?.original_status || null,
        original_shift_multiplier:
          existing?.original_shift_multiplier !== null &&
          existing?.original_shift_multiplier !== undefined
            ? Number(existing.original_shift_multiplier)
            : null,
        original_punch_in: existing?.original_punch_in || null,
        original_punch_out: existing?.original_punch_out || null,
        original_working_hours: existing?.original_working_hours || null,
        override_reason: existing?.override_reason || null,
        overridden_at: existing?.overridden_at || null,
        scheduled_start_time: scheduledStartTime,
        arrival_delta_minutes: arrivalDeltaMinutes,
        overtime_flag: existing?.overtime_flag || (evalRes.hasPotential2p ? 'POTENTIAL_2P' : evalRes.hasPotential15p ? 'POTENTIAL_1_5P' : null),
        overtime_review_status: existing?.overtime_review_status || null,
        attendance_state: isOnShiftDay ? 'on_shift' : existing?.attendance_state || null,
        rule_profile_code: existing?.rule_profile_code || empProfile.code,
        net_working_minutes: existing?.net_working_minutes ?? evalRes.metrics.workingMinutes,
        issue_codes: evalRes.issueCodes,
        issue_count: evalRes.issueCount,
      };
    }

    return {
      employee_id: emp.id,
      petpooja_emp_id: emp.petpooja_emp_id ?? null,
      employee_code: emp.employee_code ?? null,
      name: emp.name,
      name_hi: emp.name_hi || null,
      employment_status: emp.employment_status || 'Active',
      department_id: emp.department_id ?? null,
      department_name: deptObj?.name || null,
      department_name_hi: deptObj?.name_hi || null,
      role_name: roleObj?.name || null,
      role_name_hi: roleObj?.name_hi || null,
      shift_id: emp.assigned_shift_id || null,
      shift_name: shiftObj?.name || null,
      shift_name_hi: shiftObj?.name_hi || null,
      scheduled_start_time: shiftObj?.start_time || null,
      days,
    };
  });

  const housekeepingCap = computeHousekeepingCapSummary({
    records: hkRecords,
    settings: policyBundle.settings,
  });

  return NextResponse.json({
    mode: 'monthly',
    month,
    startDate,
    endDate,
    daysInMonth: getDaysInMonth(month),
    callerRole: caller.roleName,
    isAdmin: caller.isAdmin,
    housekeepingCap,
    summary: {
      totalEmployees: employees.length,
      daysWithRecords: datesWithRecords.size,
      totalPresent,
      totalHalfDay,
      totalAbsent,
      totalOnShift,
      totalOvertimeFlags,
      totalEffective: Math.round(totalEffective * 100) / 100,
      totalOverrides,
      totalIssues,
    },
    employees,
  });
}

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
    if (searchParams.get('mode') === 'monthly') {
      return await handleMonthlyAttendanceGet(admin, caller, searchParams.get('month'));
    }
    const businessDate =
      searchParams.get('business_date') || searchParams.get('date') || getTodayBusinessDate();
    const prevDate = addCalendarDaysIso(businessDate, -1);
    const nextDate = addCalendarDaysIso(businessDate, 1);

    // 1. Fetch attendance + [D-1..D+1] punch events + batches + policy rules in parallel (zero N+1)
    const todayStr = getTodayBusinessDate();
    const isPunchFirstDay = businessDate >= PUNCH_FIRST_CUTOVER_DATE;
    const [attRes, batchesRes, punchBatchesRes, punchEventsRes, policyBundle] = await Promise.all([
      admin
        .from('attendance')
        .select(
          'id, employee_id, business_date, status, shift_multiplier, source, petpooja_emp_id, punch_in, punch_out, working_hours, break_hours, overtime_hours, notes, is_admin_override, ignore_break_gap, original_status, original_shift_multiplier, original_punch_in, original_punch_out, original_working_hours, override_reason, overridden_by, overridden_at, scheduled_start_time, arrival_delta_minutes, overtime_flag, overtime_review_status, attendance_state, rule_profile_code, net_working_minutes'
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
      loadAttendancePolicyBundle(admin),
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
        'id, petpooja_emp_id, employee_code, name, name_hi, department_id, role_id, employment_status, assigned_shift_id, is_attendance_exempt, is_contractor_aggregate, department:departments(name, name_hi), role:employee_roles(name, name_hi), assigned_shift:shifts(id, name, name_hi, start_time, end_time, crosses_midnight, grace_minutes)'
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
    let onShiftCount = 0;
    let overtimeFlagCount = 0;
    let totalMultiplier = 0;
    let reportedCount = 0;
    let attentionCount = 0;
    const hkDayRecords: Array<{ business_date: string; shift_multiplier: number; department_name?: string | null }> = [];

    const rows = (emps || []).map((emp: any) => {
      const existing = attMap.get(emp.id);
      if (existing) reportedCount++;

      const deptObj = Array.isArray(emp.department) ? emp.department[0] : emp.department;
      const empProfile = resolveRuleProfileForEmployee(
        { departmentId: emp.department_id, departmentName: deptObj?.name || null },
        policyBundle.profiles
      );

      const status = existing ? existing.status : 'Absent';
      const shiftMultiplier = existing ? Number(existing.shift_multiplier ?? 0) : 0.0;
      const source = existing?.source || (punchBatch || batch ? 'petpooja_biometric' : 'unrecorded');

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
        referenceDate: isPunchFirstDay ? todayStr : undefined,
        profile: isPunchFirstDay ? empProfile : null,
        graceMinutes: policyBundle.settings.grace_minutes,
        suppressMasterMismatch: isPunchFirstDay,
      });

      const isOnShift =
        existing?.attendance_state === 'on_shift' || (evalRes.hasOnShift && shiftMultiplier === 0);

      if (status === 'FD' || status === 'Present' || status === '1.5P' || status === '2P') fdCount++;
      else if (status === 'HD' || status === 'Half Day') hdCount++;
      else if (isOnShift) onShiftCount++;
      else absentCount++;

      if (evalRes.hasPotential15p || evalRes.hasPotential2p) overtimeFlagCount++;
      if (evalRes.issueCount > 0) attentionCount++;
      totalMultiplier += shiftMultiplier;

      hkDayRecords.push({
        business_date: businessDate,
        shift_multiplier: shiftMultiplier,
        department_name: deptObj?.name || null,
      });

      const activeDayTimes = dayPunches
        .filter((p) => p.punch_status === 'active')
        .map((p) => formatIsoToIstTime12h(p.effective_punch_at));

      const shiftObj = Array.isArray(emp.assigned_shift) ? emp.assigned_shift[0] : emp.assigned_shift;
      const scheduledStartTime = existing?.scheduled_start_time || shiftObj?.start_time || null;
      const arrivalDeltaMinutes =
        existing?.arrival_delta_minutes !== null && existing?.arrival_delta_minutes !== undefined
          ? Number(existing.arrival_delta_minutes)
          : computeArrivalDeltaMinutes(existing?.punch_in || evalRes.metrics.firstPunch12h, scheduledStartTime);

      return {
        attendance_id: existing?.id || null,
        employee_id: emp.id,
        petpooja_emp_id: emp.petpooja_emp_id,
        employee_code: emp.employee_code,
        name: emp.name,
        name_hi: emp.name_hi || null,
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
        punch_in: existing?.punch_in || evalRes.metrics.firstPunch12h || null,
        punch_out: existing?.punch_out || null,
        working_hours: existing?.working_hours || null,
        break_hours: existing?.break_hours || null,
        overtime_hours: existing ? Number(existing.overtime_hours || 0) : 0,
        overtime_flag: existing?.overtime_flag || (evalRes.hasPotential2p ? 'POTENTIAL_2P' : evalRes.hasPotential15p ? 'POTENTIAL_1_5P' : null),
        overtime_review_status: existing?.overtime_review_status || null,
        attendance_state: isOnShift ? 'on_shift' : existing?.attendance_state || null,
        rule_profile_code: existing?.rule_profile_code || empProfile.code,
        net_working_minutes: existing?.net_working_minutes ?? evalRes.metrics.workingMinutes,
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
    const housekeepingCap = computeHousekeepingCapSummary({
      records: hkDayRecords,
      settings: policyBundle.settings,
    });

    return NextResponse.json({
      businessDate,
      callerRole: caller.roleName,
      isAdmin: caller.isAdmin,
      isReported: reportedCount > 0 || Boolean(punchBatch),
      isBiometric: Boolean(punchBatch || batch || attData?.some((a: any) => a.source === 'petpooja_biometric')),
      isPunchFirst: isPunchFirstDay,
      batch: batch || null,
      punchBatch,
      housekeepingCap,
      stats: {
        totalEmployees: rows.length,
        reportedCount,
        fdCount,
        hdCount,
        absentCount,
        onShiftCount,
        overtimeFlagCount,
        totalMultiplier: finalTotalMultiplier,
        attentionCount,
      },
      rows,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to load attendance.' }, { status: 500 });
  }
}
