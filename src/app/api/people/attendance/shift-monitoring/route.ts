import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { createAdminClient } from '@/lib/supabase/admin';
import { getTodayBusinessDate } from '@/lib/utils';
import { computeArrivalDeltaMinutes } from '@/lib/petpooja/attendance-parser';
import { fetchAllRows } from '@/lib/salary-engine';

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

    const url = new URL(request.url);
    const searchParams = request.nextUrl ? request.nextUrl.searchParams : url.searchParams;

    const today = getTodayBusinessDate();
    const defaultFrom = `${today.slice(0, 7)}-01`;
    const fromDate = searchParams.get('from') || searchParams.get('start_date') || defaultFrom;
    const toDate = searchParams.get('to') || searchParams.get('end_date') || today;
    const employeeId = searchParams.get('employee_id') || null;

    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      return NextResponse.json({ error: 'Invalid date format. Expected YYYY-MM-DD.' }, { status: 400 });
    }
    if (fromDate > toDate) {
      return NextResponse.json({ error: 'from date must be <= to date.' }, { status: 400 });
    }

    const admin = createAdminClient();

    // 1. Load non-exempt, non-contractor employees with shift & department info
    const emps = await fetchAllRows<any>(() => {
      let empQuery = admin
        .from('employees')
        .select(
          'id, petpooja_emp_id, employee_code, name, employment_status, assigned_shift_id, department:departments(name, name_hi), role:employee_roles(name, name_hi), assigned_shift:shifts(id, name, name_hi, start_time, end_time, crosses_midnight, grace_minutes)'
        )
        .eq('is_attendance_exempt', false)
        .eq('is_contractor_aggregate', false)
        .order('name', { ascending: true })
        .order('id', { ascending: true });

      if (employeeId) {
        empQuery = empQuery.eq('id', employeeId);
      }
      return empQuery;
    });

    const empMap = new Map<string, any>();
    emps.forEach((e: any) => empMap.set(e.id, e));

    // 2. Load all attendance rows in date range (paginated >1,000 rows)
    const attRows = await fetchAllRows<any>(() => {
      let attQuery = admin
        .from('attendance')
        .select(
          'id, employee_id, business_date, status, shift_multiplier, punch_in, punch_out, working_hours, scheduled_start_time, arrival_delta_minutes, is_admin_override, override_reason'
        )
        .gte('business_date', fromDate)
        .lte('business_date', toDate)
        .order('business_date', { ascending: true })
        .order('id', { ascending: true });

      if (employeeId) {
        attQuery = attQuery.eq('employee_id', employeeId);
      }
      return attQuery;
    });

    const attByEmp = new Map<string, any[]>();
    for (const row of attRows || []) {
      if (!empMap.has(row.employee_id)) continue; // Exclude exempt & contractor staff
      const list = attByEmp.get(row.employee_id) || [];
      list.push(row);
      attByEmp.set(row.employee_id, list);
    }

    let totalTrackedRecords = 0;
    let totalEarly = 0;
    let totalOnTime = 0;
    let totalLate = 0;
    let globalDeltaSum = 0;

    const employeesSummary: any[] = [];

    for (const emp of emps || []) {
      const empAtt = attByEmp.get(emp.id) || [];
      // Include employee if Active, assigned a shift, or has attendance in range
      if (emp.employment_status !== 'Active' && empAtt.length === 0 && !emp.assigned_shift_id) {
        continue;
      }

      const shiftObj = Array.isArray(emp.assigned_shift) ? emp.assigned_shift[0] : emp.assigned_shift;
      const deptObj = Array.isArray(emp.department) ? emp.department[0] : emp.department;
      const roleObj = Array.isArray(emp.role) ? emp.role[0] : emp.role;
      const graceMinutes = Number(shiftObj?.grace_minutes || 0);

      let daysTracked = 0;
      let deltaSum = 0;
      let earlyCount = 0;
      let onTimeCount = 0;
      let lateCount = 0;

      const dailyLogs = empAtt.map((a) => {
        const scheduledStart = a.scheduled_start_time || shiftObj?.start_time || null;
        const computedDelta = computeArrivalDeltaMinutes(a.punch_in, scheduledStart);
        const delta =
          computedDelta !== null
            ? computedDelta
            : a.arrival_delta_minutes !== null && a.arrival_delta_minutes !== undefined
            ? Number(a.arrival_delta_minutes)
            : null;

        if (delta !== null && a.punch_in) {
          daysTracked++;
          deltaSum += delta;
          totalTrackedRecords++;
          globalDeltaSum += delta;

          if (delta < 0) {
            earlyCount++;
            totalEarly++;
          } else if (delta > graceMinutes) {
            lateCount++;
            totalLate++;
          } else {
            onTimeCount++;
            totalOnTime++;
          }
        }

        return {
          business_date: a.business_date,
          status: a.status,
          shift_multiplier: a.shift_multiplier !== null && a.shift_multiplier !== undefined ? Number(a.shift_multiplier) : null,
          punch_in: a.punch_in,
          punch_out: a.punch_out,
          working_hours: a.working_hours,
          scheduled_start_time: scheduledStart,
          arrival_delta_minutes: delta,
          is_admin_override: Boolean(a.is_admin_override),
          override_reason: a.override_reason || null,
        };
      });

      const avgDelta = daysTracked > 0 ? Math.round((deltaSum / daysTracked) * 10) / 10 : null;

      employeesSummary.push({
        employee_id: emp.id,
        employee_name: emp.name,
        employee_code: emp.employee_code,
        petpooja_emp_id: emp.petpooja_emp_id,
        department_name: deptObj?.name || null,
        department_name_hi: deptObj?.name_hi || null,
        role_name: roleObj?.name || null,
        role_name_hi: roleObj?.name_hi || null,
        assigned_shift_id: emp.assigned_shift_id || null,
        shift_name: shiftObj?.name || null,
        shift_name_hi: shiftObj?.name_hi || null,
        scheduled_start_time: shiftObj?.start_time || null,
        scheduled_end_time: shiftObj?.end_time || null,
        grace_minutes: graceMinutes,
        days_tracked: daysTracked,
        avg_delta_minutes: avgDelta,
        early_count: earlyCount,
        on_time_count: onTimeCount,
        late_count: lateCount,
        daily_logs: dailyLogs,
      });
    }

    const overallAvgDelta =
      totalTrackedRecords > 0 ? Math.round((globalDeltaSum / totalTrackedRecords) * 10) / 10 : null;

    return NextResponse.json({
      from_date: fromDate,
      to_date: toDate,
      monitoring_only: true,
      summary: {
        total_employees: employeesSummary.length,
        tracked_records: totalTrackedRecords,
        avg_delta_minutes: overallAvgDelta,
        early_count: totalEarly,
        on_time_count: totalOnTime,
        late_count: totalLate,
      },
      employees: employeesSummary,
      rows: employeesSummary,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to load shift monitoring report.' }, { status: 500 });
  }
}
