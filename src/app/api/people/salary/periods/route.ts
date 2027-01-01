import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { createAdminClient } from '@/lib/supabase/admin';
import { getTodayBusinessDate } from '@/lib/utils';
import {
  fetchAllRows,
  syncMonthAttendanceToPeriods,
  calculateEmployeeSalaryPeriod,
  getDaysInSalaryMonth,
} from '@/lib/salary-engine';
import {
  computeHousekeepingCapSummary,
  isHousekeepingDepartment,
  loadAttendancePolicyBundle,
} from '@/lib/attendance/payable-rules';

export async function GET(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.financials') &&
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.employees')
    ) {
      return NextResponse.json({ error: 'Forbidden: people.financials permission required.' }, { status: 403 });
    }

    const admin = createAdminClient();
    const searchParams = request.nextUrl.searchParams;
    const rawSalaryMonth = searchParams.get('salary_month');
    const employeeId = searchParams.get('employee_id');
    const salaryMonth =
      rawSalaryMonth || (!employeeId ? getTodayBusinessDate().slice(0, 7) : null);

    const [data, empHiRows] = await Promise.all([
      fetchAllRows<any>(() => {
        let query = admin
          .from('employee_salary_summary')
          .select('*')
          .or('is_attendance_exempt.eq.false,is_contractor_aggregate.eq.true');

        if (salaryMonth) {
          query = query
            .eq('salary_month', salaryMonth)
            .order('employee_name', { ascending: true })
            .order('period_id', { ascending: true });
        } else {
          query = query
            .order('salary_month', { ascending: false })
            .order('employee_name', { ascending: true })
            .order('period_id', { ascending: true });
        }

        if (employeeId) {
          query = query.eq('employee_id', employeeId);
        }

        return query;
      }),
      fetchAllRows<{ id: string; name_hi: string | null }>(() =>
        admin.from('employees').select('id, name_hi').order('id', { ascending: true })
      ),
    ]);

    const empNameHiMap = new Map<string, string>();
    for (const e of empHiRows || []) {
      if (e.id && e.name_hi) empNameHiMap.set(e.id, e.name_hi);
    }

    const summaryRows = (data || []).map((r: any) => {
      const pendingBal = Number(r.pending_balance ?? r.pending_salary_balance ?? 0);
      const nameHi = empNameHiMap.get(r.employee_id) || null;
      return {
        ...r,
        name_hi: nameHi,
        employee_name_hi: nameHi,
        paid_amount: Number(r.paid_amount ?? r.total_salary_given ?? 0),
        pending_balance: pendingBal,
        pending_clearance: r.employment_status !== 'Active' && pendingBal > 0,
      };
    });

    const totalDue = summaryRows.reduce((sum, r) => sum + (Number(r.net_earned_salary) || 0), 0);
    const totalGiven = summaryRows.reduce((sum, r) => sum + (Number(r.paid_amount ?? r.total_salary_given) || 0), 0);
    const pendingBalance = summaryRows.reduce(
      (sum, r) => sum + (Number(r.pending_balance ?? r.pending_salary_balance) || 0),
      0
    );
    const netEarned = summaryRows.reduce((sum, r) => sum + (Number(r.net_earned_salary) || 0), 0);
    const totalDeductions = summaryRows.reduce((sum, r) => sum + (Number(r.total_deductions) || 0), 0);

    let housekeepingCap = null;
    if (salaryMonth && /^\d{4}-\d{2}$/.test(salaryMonth) && !employeeId) {
      const monthStart = `${salaryMonth}-01`;
      const monthEnd = `${salaryMonth}-${String(getDaysInSalaryMonth(salaryMonth)).padStart(2, '0')}`;
      const [hkEmps, hkAttRows, policyBundle] = await Promise.all([
        fetchAllRows<any>(() =>
          admin
            .from('employees')
            .select('id, is_contractor_aggregate, department:departments(name)')
            .eq('is_contractor_aggregate', false)
            .order('id', { ascending: true })
        ),
        fetchAllRows<{ employee_id: string; business_date: string; shift_multiplier: number | string | null }>(() =>
          admin
            .from('attendance')
            .select('employee_id, business_date, shift_multiplier')
            .gte('business_date', monthStart)
            .lte('business_date', monthEnd)
            .order('business_date', { ascending: true })
            .order('id', { ascending: true })
        ),
        loadAttendancePolicyBundle(admin),
      ]);
      const hkEmpIds = new Set<string>();
      for (const e of hkEmps || []) {
        const deptObj = Array.isArray(e.department) ? e.department[0] : e.department;
        if (isHousekeepingDepartment(deptObj?.name)) hkEmpIds.add(e.id);
      }
      housekeepingCap = computeHousekeepingCapSummary({
        records: (hkAttRows || [])
          .filter((r) => hkEmpIds.has(r.employee_id))
          .map((r) => ({
            business_date: String(r.business_date).slice(0, 10),
            shift_multiplier: Number(r.shift_multiplier ?? 0),
            is_housekeeping: true,
          })),
        settings: policyBundle.settings,
      });
    }

    return NextResponse.json({
      salaryMonth,
      callerRole: caller.roleName,
      isAdmin: caller.isAdmin,
      housekeepingCap,
      summary: {
        totalDue: Math.round(totalDue * 100) / 100,
        totalGiven: Math.round(totalGiven * 100) / 100,
        pendingBalance: Math.round(pendingBalance * 100) / 100,
        netEarned: Math.round(netEarned * 100) / 100,
        totalDeductions: Math.round(totalDeductions * 100) / 100,
        staffCount: summaryRows.length,
      },
      rows: summaryRows,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to fetch salary periods' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!hasPermission(caller.roleName, caller.permissionCodes, 'people.financials')) {
      return NextResponse.json({ error: 'Forbidden: people.financials permission required.' }, { status: 403 });
    }

    const admin = createAdminClient();
    const body = await request.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const { action, salary_month, period_id, manual_deductions, notes, allotted_weekly_off } = body;

    // Action 1: Sync attendance and allotments for a month + FIFO reallocation
    if (action === 'sync') {
      if (!salary_month) {
        return NextResponse.json({ error: 'salary_month is required for sync.' }, { status: 400 });
      }
      const syncResult = await syncMonthAttendanceToPeriods(admin, salary_month);
      return NextResponse.json(syncResult, { status: syncResult.success ? 200 : 400 });
    }

    // Action 2: Update manual deductions/notes/allotted_weekly_off for a draft period + FIFO reallocation
    if (action === 'update') {
      if (!period_id) {
        return NextResponse.json({ error: 'period_id is required for update.' }, { status: 400 });
      }

      const { data: period, error: pErr } = await admin
        .from('employee_salary_periods')
        .select('*')
        .eq('id', period_id)
        .single();

      if (pErr || !period) {
        return NextResponse.json({ error: 'Salary period not found.' }, { status: 404 });
      }

      if (period.status === 'closed') {
        return NextResponse.json({ error: 'This month is locked. Unlock it first to make changes.' }, { status: 400 });
      }

      const updatedManualDeductions =
        manual_deductions !== undefined ? Number(manual_deductions) : Number(period.manual_deductions);
      const updatedAllottedWeeklyOff =
        allotted_weekly_off !== undefined
          ? allotted_weekly_off === null
            ? null
            : Number(allotted_weekly_off)
          : period.allotted_weekly_off !== null && period.allotted_weekly_off !== undefined
          ? Number(period.allotted_weekly_off)
          : null;
      const updatedNotes = notes !== undefined ? notes : period.notes;

      const calc = calculateEmployeeSalaryPeriod({
        monthlySalary: Number(period.monthly_salary),
        daysInMonth: Number(period.days_in_month),
        presentDays: Number(period.present_days),
        allottedWeeklyOff: updatedAllottedWeeklyOff,
        attendancePenalties: Number(period.attendance_penalties),
        manualDeductions: updatedManualDeductions,
        previousPendingSalary: 0,
      });

      const { data: updated, error: uErr } = await admin
        .from('employee_salary_periods')
        .update({
          allotted_weekly_off: calc.allottedWeeklyOff,
          pay_days: calc.payDays,
          gross_earned_salary: calc.grossEarnedSalary,
          manual_deductions: calc.manualDeductions,
          total_deductions: calc.totalDeductions,
          net_earned_salary: calc.netEarnedSalary,
          previous_pending_salary: 0,
          total_salary_due: calc.netEarnedSalary,
          notes: updatedNotes,
          updated_at: new Date().toISOString(),
        })
        .eq('id', period_id)
        .select()
        .single();

      if (uErr) {
        return NextResponse.json({ error: uErr.message }, { status: 500 });
      }

      // Re-run FIFO reallocation for the employee
      await admin.rpc('fn_reallocate_employee_salary_fifo', {
        p_employee_id: period.employee_id,
      });

      const { data: refreshed } = await admin
        .from('employee_salary_periods')
        .select('*')
        .eq('id', period_id)
        .single();

      return NextResponse.json({ success: true, period: refreshed || updated });
    }

    // Action 3: Close period (lock historical period & refresh FIFO closing balance)
    if (action === 'close') {
      if (!period_id && !salary_month) {
        return NextResponse.json({ error: 'period_id or salary_month is required to close.' }, { status: 400 });
      }

      const periodsToClose = await fetchAllRows<any>(() => {
        let periodsToCloseQuery = admin
          .from('employee_salary_periods')
          .select('*')
          .order('id', { ascending: true });
        if (period_id) {
          periodsToCloseQuery = periodsToCloseQuery.eq('id', period_id);
        } else if (salary_month) {
          periodsToCloseQuery = periodsToCloseQuery.eq('salary_month', salary_month);
        }
        return periodsToCloseQuery;
      });
      if (periodsToClose.length === 0) {
        return NextResponse.json({ error: 'No matching periods found.' }, { status: 404 });
      }

      let closedCount = 0;
      const empIds = new Set<string>();

      for (const p of periodsToClose) {
        if (p.status === 'closed') continue;
        empIds.add(p.employee_id);

        const closingPending = Math.round((Number(p.net_earned_salary || 0) - Number(p.paid_amount || 0)) * 100) / 100;

        await admin
          .from('employee_salary_periods')
          .update({
            status: 'closed',
            closing_pending_salary: closingPending,
            updated_at: new Date().toISOString(),
          })
          .eq('id', p.id);

        closedCount++;
      }

      for (const empId of empIds) {
        await admin.rpc('fn_reallocate_employee_salary_fifo', { p_employee_id: empId });
      }

      try {
        await admin.from('audit_logs').insert({
          user_id: caller.user.id,
          action: 'STATUS_CHANGE',
          entity_type: 'Salary Period',
          new_values: {
            action: 'close',
            salary_month,
            period_id,
            closedCount,
          },
        });
      } catch {
        // Non-blocking audit log
      }

      return NextResponse.json({
        success: true,
        closedCount,
        message: `Locked ${closedCount} salary record(s).`,
      });
    }

    // Action 4: Reopen closed period (Admin only)
    if (action === 'reopen') {
      if (!caller.isAdmin) {
        return NextResponse.json({ error: 'Forbidden: Admin role required to reopen a closed period.' }, { status: 403 });
      }
      if (!period_id && !salary_month) {
        return NextResponse.json({ error: 'period_id or salary_month is required to reopen.' }, { status: 400 });
      }

      let q = admin.from('employee_salary_periods').update({
        status: 'draft',
        closing_pending_salary: null,
        updated_at: new Date().toISOString(),
      });
      if (period_id) q = q.eq('id', period_id);
      else q = q.eq('salary_month', salary_month);

      const { data: reopened, error: reErr } = await q.select('id');
      if (reErr) {
        return NextResponse.json({ error: reErr.message }, { status: 500 });
      }

      return NextResponse.json({
        success: true,
        reopenedCount: (reopened || []).length,
        message: `Unlocked ${(reopened || []).length} salary record(s).`,
      });
    }

    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to process salary period request' }, { status: 500 });
  }
}
