import { SupabaseClient } from '@supabase/supabase-js';
import { EmployeeSalaryPeriod, EmployeeSalarySummaryRow, SalaryPaymentStatus } from './types/database';

export type { EmployeeSalarySummaryRow, SalaryPaymentStatus };

export interface PaginatedQueryBuilder<T = any> {
  range(
    from: number,
    to: number
  ): PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
}

/**
 * Fetches all rows from a PostgREST query using deterministic 1,000-row .range() pages
 * so queries exceeding PostgREST's default 1,000-row max_rows limit are never truncated.
 * Callers should always include a deterministic .order(..., { ascending: true }) tiebreaker
 * (such as .order('id', { ascending: true })) in buildQuery.
 */
export async function fetchAllRows<T = any>(
  buildQuery: () => PaginatedQueryBuilder<T>,
  pageSize = 1000
): Promise<T[]> {
  const allRows: T[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await buildQuery().range(offset, offset + pageSize - 1);
    if (error) {
      throw new Error(error.message);
    }
    const batch = data || [];
    allRows.push(...batch);
    if (batch.length < pageSize) {
      break;
    }
    offset += pageSize;
  }

  return allRows;
}

export interface SalaryCalculationInput {
  monthlySalary: number;
  daysInMonth: number;
  presentDays: number;
  allottedWeeklyOff?: number | null;
  attendancePenalties?: number;
  manualDeductions?: number;
  previousPendingSalary?: number;
}

export interface SalaryCalculationResult {
  presentDays: number;
  allottedWeeklyOff: number | null;
  perDaySalary: number;
  payDays: number;
  grossEarnedSalary: number;
  attendancePenalties: number;
  manualDeductions: number;
  totalDeductions: number;
  netEarnedSalary: number;
  previousPendingSalary: number;
  totalSalaryDue: number;
}

/**
 * Calculates earned salary, pay days, deductions, and total salary due for an employee period.
 * Adheres strictly to the authentic formula:
 * Total Salary Due = Previous Month Pending + Net Earned Salary
 */
export function calculateEmployeeSalaryPeriod(input: SalaryCalculationInput): SalaryCalculationResult {
  const {
    monthlySalary,
    daysInMonth,
    presentDays,
    allottedWeeklyOff,
    attendancePenalties = 0,
    manualDeductions = 0,
    previousPendingSalary = 0,
  } = input;

  const validDaysInMonth = daysInMonth > 0 ? daysInMonth : 30;
  const perDaySalary = Number((monthlySalary / validDaysInMonth).toFixed(2));
  const weeklyOffToAdd = (allottedWeeklyOff !== null && allottedWeeklyOff !== undefined) ? Number(allottedWeeklyOff) : 0;
  const payDays = Number((presentDays + weeklyOffToAdd).toFixed(2));
  const grossEarnedSalary = Math.round(payDays * perDaySalary * 100) / 100;

  const totalDeductions = Math.round((attendancePenalties + manualDeductions) * 100) / 100;
  const netEarnedSalary = Math.round((grossEarnedSalary - totalDeductions) * 100) / 100;
  const totalSalaryDue = Math.round((previousPendingSalary + netEarnedSalary) * 100) / 100;

  return {
    presentDays,
    allottedWeeklyOff: (allottedWeeklyOff !== null && allottedWeeklyOff !== undefined) ? Number(allottedWeeklyOff) : null,
    perDaySalary,
    payDays,
    grossEarnedSalary,
    attendancePenalties,
    manualDeductions,
    totalDeductions,
    netEarnedSalary,
    previousPendingSalary,
    totalSalaryDue,
  };
}

/**
 * Derives previous month string 'YYYY-MM'
 */
export function getPreviousMonthString(salaryMonth: string): string {
  const [yearStr, monthStr] = salaryMonth.split('-');
  let year = parseInt(yearStr, 10);
  let month = parseInt(monthStr, 10);

  month -= 1;
  if (month < 1) {
    month = 12;
    year -= 1;
  }
  return `${year}-${String(month).padStart(2, '0')}`;
}

/**
 * Derives next month string 'YYYY-MM'
 */
export function getNextMonthString(salaryMonth: string): string {
  const [yearStr, monthStr] = salaryMonth.split('-');
  let year = parseInt(yearStr, 10);
  let month = parseInt(monthStr, 10);

  month += 1;
  if (month > 12) {
    month = 1;
    year += 1;
  }
  return `${year}-${String(month).padStart(2, '0')}`;
}

/**
 * Gets the number of days in a given salary month (YYYY-MM)
 */
export function getDaysInSalaryMonth(salaryMonth: string): number {
  const [yearStr, monthStr] = salaryMonth.split('-');
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10);
  return new Date(year, month, 0).getDate();
}

/**
 * Resolves previous month's closing pending balance for an employee.
 * If previous month was closed, uses closing_pending_salary.
 * If previous month was draft, calculates (total_salary_due - sum(payments)).
 * If no previous record, returns 0.
 */
export async function getPreviousMonthPendingSalary(
  supabase: SupabaseClient,
  employeeId: string,
  currentSalaryMonth: string
): Promise<number> {
  const prevMonth = getPreviousMonthString(currentSalaryMonth);

  const { data: prevPeriod, error } = await supabase
    .from('employee_salary_periods')
    .select('id, total_salary_due, closing_pending_salary, status')
    .eq('employee_id', employeeId)
    .eq('salary_month', prevMonth)
    .maybeSingle();

  if (error || !prevPeriod) {
    return 0;
  }

  if (prevPeriod.status === 'closed' && prevPeriod.closing_pending_salary !== null) {
    return Number(prevPeriod.closing_pending_salary);
  }

  // If draft, sum payments made against that period
  const payments = await fetchAllRows<{ amount: number | string | null }>(() =>
    supabase
      .from('employee_salary_payments')
      .select('amount')
      .eq('salary_period_id', prevPeriod.id)
      .order('id', { ascending: true })
  );

  const totalPaid = payments.reduce((sum, p) => sum + Number(p.amount), 0);
  return Math.round((Number(prevPeriod.total_salary_due) - totalPaid) * 100) / 100;
}

const EXIT_STATUSES = new Set(['Inactive', 'Left', 'Resigned', 'Terminated']);

function computeAttendanceRollup(
  attendanceRecords: Array<{ status?: string | null; shift_multiplier?: number | string | null; penalty_amount?: number | string | null }> | undefined,
  existingPeriod?: any
): { presentDays: number; attendancePenalties: number } {
  let presentDays = 0;
  let attendancePenalties = 0;

  if (attendanceRecords && attendanceRecords.length > 0) {
    for (const att of attendanceRecords) {
      if (att.shift_multiplier !== null && att.shift_multiplier !== undefined) {
        presentDays += Number(att.shift_multiplier);
      } else {
        // Biometric canonical statuses: FD = 1.0, 1.5P = 1.5, 2P = 2.0, HD = 0.5, Absent = 0.0
        if (att.status === '2P') {
          presentDays += 2.0;
        } else if (att.status === '1.5P') {
          presentDays += 1.5;
        } else if (att.status === 'FD' || att.status === 'P' || att.status === 'Present') {
          presentDays += 1.0;
        } else if (att.status === 'HD' || att.status === 'Half Day') {
          presentDays += 0.5;
        }
      }
      // Shift lateness never adds penalties; only preserve legacy explicit penalties if any
      if (att.penalty_amount) {
        attendancePenalties += Number(att.penalty_amount);
      }
    }
  } else if (existingPeriod) {
    presentDays = Number(existingPeriod.present_days) || 0;
  }

  return {
    presentDays: Math.round(presentDays * 100) / 100,
    attendancePenalties: Math.round(attendancePenalties * 100) / 100,
  };
}

/**
 * Recalculates a single employee's draft salary period for YYYY-MM,
 * runs deterministic chronological FIFO allocation (fn_reallocate_employee_salary_fifo),
 * and refreshes Guardrail 2 leaving_date for non-Active staff.
 */
export async function recalculateEmployeePeriodAndFifo(
  supabase: SupabaseClient,
  employeeId: string,
  salaryMonth: string
): Promise<{ success: boolean; period?: any; skippedClosed?: boolean; message?: string }> {
  if (!/^\d{4}-\d{2}$/.test(salaryMonth)) {
    return { success: false, message: `Invalid salary_month format: ${salaryMonth}` };
  }

  const { data: emp, error: empErr } = await supabase
    .from('employees')
    .select('id, name, monthly_salary, employment_status, is_attendance_exempt, is_contractor_aggregate')
    .eq('id', employeeId)
    .maybeSingle();

  if (empErr || !emp) {
    return { success: false, message: empErr?.message || 'Employee not found.' };
  }

  if (emp.is_attendance_exempt || emp.is_contractor_aggregate) {
    return { success: true, skippedClosed: false, message: 'Skipped attendance-exempt or contractor-aggregate employee.' };
  }

  const { data: existingPeriod } = await supabase
    .from('employee_salary_periods')
    .select('*')
    .eq('employee_id', employeeId)
    .eq('salary_month', salaryMonth)
    .maybeSingle();

  if (existingPeriod && (existingPeriod.status === 'closed' || existingPeriod.is_contractor_aggregate)) {
    // Still re-run FIFO in case allocations need refresh, without mutating closed earned salary
    await supabase.rpc('fn_reallocate_employee_salary_fifo', { p_employee_id: employeeId });
    return { success: true, period: existingPeriod, skippedClosed: true };
  }

  const daysInMonth = getDaysInSalaryMonth(salaryMonth);
  const startDate = `${salaryMonth}-01`;
  const endDate = `${salaryMonth}-${String(daysInMonth).padStart(2, '0')}`;

  const attendanceRecords = await fetchAllRows<{
    status: string | null;
    shift_multiplier: number | string | null;
    penalty_amount: number | string | null;
  }>(() =>
    supabase
      .from('attendance')
      .select('status, shift_multiplier, penalty_amount')
      .eq('employee_id', employeeId)
      .gte('business_date', startDate)
      .lte('business_date', endDate)
      .order('id', { ascending: true })
  );

  const hasAttendanceInMonth = attendanceRecords.length > 0;
  if (emp.employment_status !== 'Active' && !hasAttendanceInMonth && !existingPeriod) {
    return { success: true, message: 'Inactive employee has no attendance or period in month.' };
  }

  const { presentDays, attendancePenalties } = computeAttendanceRollup(attendanceRecords || [], existingPeriod);

  // Authoritative source of truth: manager-entered monthly entitlement on the salary period ONLY.
  const allottedWeeklyOff =
    existingPeriod?.allotted_weekly_off !== null && existingPeriod?.allotted_weekly_off !== undefined
      ? Number(existingPeriod.allotted_weekly_off)
      : null;

  const manualDeductions = existingPeriod ? Number(existingPeriod.manual_deductions) || 0 : 0;
  const monthlySalary =
    Number(emp.monthly_salary) > 0
      ? Number(emp.monthly_salary)
      : existingPeriod
      ? Number(existingPeriod.monthly_salary) || 0
      : 0;

  // Standalone monthly net_earned_salary (FIFO handles cross-month carry-forward cleanly without double-counting)
  const calc = calculateEmployeeSalaryPeriod({
    monthlySalary,
    daysInMonth,
    presentDays,
    allottedWeeklyOff,
    attendancePenalties,
    manualDeductions,
    previousPendingSalary: 0,
  });

  const [yearStr, monthNumStr] = salaryMonth.split('-');
  const periodPayload: Partial<EmployeeSalaryPeriod> = {
    employee_id: employeeId,
    salary_month: salaryMonth,
    salary_year: parseInt(yearStr, 10),
    salary_month_num: parseInt(monthNumStr, 10),
    monthly_salary: monthlySalary,
    days_in_month: daysInMonth,
    present_days: calc.presentDays,
    allotted_weekly_off: calc.allottedWeeklyOff,
    pay_days: calc.payDays,
    per_day_salary: calc.perDaySalary,
    gross_earned_salary: calc.grossEarnedSalary,
    attendance_penalties: calc.attendancePenalties,
    manual_deductions: calc.manualDeductions,
    total_deductions: calc.totalDeductions,
    net_earned_salary: calc.netEarnedSalary,
    previous_pending_salary: 0,
    total_salary_due: calc.netEarnedSalary,
    status: 'draft',
  };

  let savedPeriod: any = null;
  if (existingPeriod) {
    const { data: updated, error: updErr } = await supabase
      .from('employee_salary_periods')
      .update({
        ...periodPayload,
        updated_at: new Date().toISOString(),
      })
      .eq('id', existingPeriod.id)
      .select()
      .single();
    if (updErr) throw new Error(updErr.message);
    savedPeriod = updated;
  } else {
    const { data: inserted, error: insErr } = await supabase
      .from('employee_salary_periods')
      .insert({
        ...periodPayload,
        paid_amount: 0,
        pending_balance: calc.netEarnedSalary,
        payment_status: calc.netEarnedSalary <= 0 ? 'Cleared' : 'Pending',
      })
      .select()
      .single();
    if (insErr) throw new Error(insErr.message);
    savedPeriod = inserted;
  }

  // Re-run deterministic FIFO allocation across all months for this employee
  const { error: fifoErr } = await supabase.rpc('fn_reallocate_employee_salary_fifo', {
    p_employee_id: employeeId,
  });
  if (fifoErr) {
    throw new Error(`FIFO reallocation failed for ${employeeId}: ${fifoErr.message}`);
  }

  // Guardrail 2: refresh leaving_date for non-Active staff
  if (EXIT_STATUSES.has(emp.employment_status)) {
    await supabase.rpc('fn_sync_employee_leaving_date', { p_employee_id: employeeId });
  }

  // Re-read period after FIFO updates paid_amount / pending_balance / payment_status
  const { data: refreshed } = await supabase
    .from('employee_salary_periods')
    .select('*')
    .eq('id', savedPeriod.id)
    .maybeSingle();

  return { success: true, period: refreshed || savedPeriod };
}

/**
 * Synchronizes daily attendance records and allotments into employee_salary_periods
 * for a specific salary month.
 * - Includes Active staff AND non-Active staff who have attendance or existing periods in that month
 * - Excludes is_attendance_exempt = true and is_contractor_aggregate = true
 * - Preserves manual deductions and notes; NEVER overwrites closed periods
 * - Re-runs fn_reallocate_employee_salary_fifo(employeeId) and Guardrail 2 leaving_date sync
 */
export async function syncMonthAttendanceToPeriods(
  supabase: SupabaseClient,
  salaryMonth: string
): Promise<{ success: boolean; updatedCount: number; message: string }> {
  try {
    if (!/^\d{4}-\d{2}$/.test(salaryMonth)) {
      throw new Error(`Invalid salary_month format: ${salaryMonth}`);
    }

    const daysInMonth = getDaysInSalaryMonth(salaryMonth);
    const startDate = `${salaryMonth}-01`;
    const endDate = `${salaryMonth}-${String(daysInMonth).padStart(2, '0')}`;
    const [yearStr, monthNumStr] = salaryMonth.split('-');
    const salaryYear = parseInt(yearStr, 10);
    const salaryMonthNum = parseInt(monthNumStr, 10);

    // 1. Fetch all non-exempt, non-contractor employees (Active and former)
    const employees = await fetchAllRows<{
      id: string;
      name: string;
      monthly_salary: number | string | null;
      employment_status: string;
      is_attendance_exempt: boolean;
      is_contractor_aggregate: boolean;
    }>(() =>
      supabase
        .from('employees')
        .select('id, name, monthly_salary, employment_status, is_attendance_exempt, is_contractor_aggregate')
        .eq('is_attendance_exempt', false)
        .eq('is_contractor_aggregate', false)
        .order('id', { ascending: true })
    );

    // 2. Batch-fetch all attendance records and existing salary periods for this month (paginated >1,000 rows)
    const [monthAttendance, monthPeriods] = await Promise.all([
      fetchAllRows<{
        employee_id: string;
        status: string | null;
        shift_multiplier: number | string | null;
        penalty_amount: number | string | null;
      }>(() =>
        supabase
          .from('attendance')
          .select('employee_id, status, shift_multiplier, penalty_amount')
          .gte('business_date', startDate)
          .lte('business_date', endDate)
          .order('id', { ascending: true })
      ),
      fetchAllRows<any>(() =>
        supabase
          .from('employee_salary_periods')
          .select('*')
          .eq('salary_month', salaryMonth)
          .order('id', { ascending: true })
      ),
    ]);

    const attendanceByEmp = new Map<string, any[]>();
    for (const row of monthAttendance || []) {
      const list = attendanceByEmp.get(row.employee_id) || [];
      list.push(row);
      attendanceByEmp.set(row.employee_id, list);
    }

    const existingPeriodByEmp = new Map<string, any>();
    for (const p of monthPeriods || []) {
      existingPeriodByEmp.set(p.employee_id, p);
    }

    let updatedCount = 0;

    for (const emp of employees) {
      const attList = attendanceByEmp.get(emp.id);
      const existingPeriod = existingPeriodByEmp.get(emp.id);

      // Include Active employees, plus any non-Active employee with attendance or an existing period in this month
      const isIncluded =
        emp.employment_status === 'Active' ||
        (attList && attList.length > 0) ||
        Boolean(existingPeriod);

      if (!isIncluded) {
        continue;
      }

      // NEVER overwrite historical closed records or contractor aggregate lines
      if (existingPeriod && (existingPeriod.status === 'closed' || existingPeriod.is_contractor_aggregate)) {
        continue;
      }

      const { presentDays, attendancePenalties } = computeAttendanceRollup(attList, existingPeriod);

      const allottedWeeklyOff =
        existingPeriod?.allotted_weekly_off !== null && existingPeriod?.allotted_weekly_off !== undefined
          ? Number(existingPeriod.allotted_weekly_off)
          : null;

      const manualDeductions = existingPeriod ? Number(existingPeriod.manual_deductions) || 0 : 0;
      const monthlySalary =
        Number(emp.monthly_salary) > 0
          ? Number(emp.monthly_salary)
          : existingPeriod
          ? Number(existingPeriod.monthly_salary) || 0
          : 0;

      // Standalone monthly net_earned_salary (FIFO allocates cross-month payments cleanly)
      const calc = calculateEmployeeSalaryPeriod({
        monthlySalary,
        daysInMonth,
        presentDays,
        allottedWeeklyOff,
        attendancePenalties,
        manualDeductions,
        previousPendingSalary: 0,
      });

      const periodPayload: Partial<EmployeeSalaryPeriod> = {
        employee_id: emp.id,
        salary_month: salaryMonth,
        salary_year: salaryYear,
        salary_month_num: salaryMonthNum,
        monthly_salary: monthlySalary,
        days_in_month: daysInMonth,
        present_days: calc.presentDays,
        allotted_weekly_off: calc.allottedWeeklyOff,
        pay_days: calc.payDays,
        per_day_salary: calc.perDaySalary,
        gross_earned_salary: calc.grossEarnedSalary,
        attendance_penalties: calc.attendancePenalties,
        manual_deductions: calc.manualDeductions,
        total_deductions: calc.totalDeductions,
        net_earned_salary: calc.netEarnedSalary,
        previous_pending_salary: 0,
        total_salary_due: calc.netEarnedSalary,
        status: 'draft',
      };

      if (existingPeriod) {
        const { error: updErr } = await supabase
          .from('employee_salary_periods')
          .update({
            ...periodPayload,
            updated_at: new Date().toISOString(),
          })
          .eq('id', existingPeriod.id);
        if (updErr) throw new Error(updErr.message);
      } else {
        const { error: insErr } = await supabase
          .from('employee_salary_periods')
          .insert({
            ...periodPayload,
            paid_amount: 0,
            pending_balance: calc.netEarnedSalary,
            payment_status: calc.netEarnedSalary <= 0 ? 'Cleared' : 'Pending',
          });
        if (insErr) throw new Error(insErr.message);
      }

      // Deterministic FIFO allocation per affected employee
      const { error: fifoErr } = await supabase.rpc('fn_reallocate_employee_salary_fifo', {
        p_employee_id: emp.id,
      });
      if (fifoErr) {
        throw new Error(`FIFO reallocation failed for ${emp.name}: ${fifoErr.message}`);
      }

      // Guardrail 2: refresh leaving_date for non-Active staff
      if (EXIT_STATUSES.has(emp.employment_status)) {
        await supabase.rpc('fn_sync_employee_leaving_date', { p_employee_id: emp.id });
      }

      updatedCount++;
    }

    return {
      success: true,
      updatedCount,
      message: `Successfully synchronized ${updatedCount} staff salary records for ${salaryMonth}.`,
    };
  } catch (err: any) {
    return {
      success: false,
      updatedCount: 0,
      message: err.message || 'Error synchronizing salary periods.',
    };
  }
}
