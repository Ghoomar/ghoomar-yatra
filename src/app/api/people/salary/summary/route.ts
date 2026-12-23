import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { createAdminClient } from '@/lib/supabase/admin';
import { getTodayBusinessDate } from '@/lib/utils';
import { fetchAllRows, getNextMonthString, getDaysInSalaryMonth } from '@/lib/salary-engine';
import {
  computeHousekeepingCapSummary,
  isHousekeepingDepartment,
  loadAttendancePolicyBundle,
} from '@/lib/attendance/payable-rules';

type PdfGroupKey =
  | 'Management Staff'
  | 'Support Staff'
  | 'Service Staff'
  | 'Kitchen Staff'
  | 'Cultural Staff'
  | 'Housekeeping Staff';

type KitchenSubgroupKey = 'Rajasthani' | 'Indian';

const GROUP_ORDER: PdfGroupKey[] = [
  'Management Staff',
  'Support Staff',
  'Service Staff',
  'Kitchen Staff',
  'Cultural Staff',
  'Housekeeping Staff',
];

function buildMonthList(fromMonth: string, toMonth: string): string[] {
  const months: string[] = [];
  let cur = fromMonth;
  let guard = 0;
  while (cur <= toMonth && guard < 120) {
    months.push(cur);
    cur = getNextMonthString(cur);
    guard++;
  }
  return months;
}

function resolveGroupAndSubgroup(
  pdfGroup: string | null | undefined,
  emp: {
    is_contractor_aggregate?: boolean;
    department_name?: string | null;
    team_name?: string | null;
    role_name?: string | null;
    designation?: string | null;
  }
): { group: PdfGroupKey; subgroup: KitchenSubgroupKey | null } {
  const raw = (pdfGroup || '').trim();
  if (raw) {
    const lower = raw.toLowerCase();
    if (lower.includes('management')) return { group: 'Management Staff', subgroup: null };
    if (lower.includes('support')) return { group: 'Support Staff', subgroup: null };
    if (lower.includes('service')) return { group: 'Service Staff', subgroup: null };
    if (lower.includes('rajasthani')) return { group: 'Kitchen Staff', subgroup: 'Rajasthani' };
    if (lower.includes('indian') || lower.includes('kitchen')) return { group: 'Kitchen Staff', subgroup: 'Indian' };
    if (lower.includes('cultural')) return { group: 'Cultural Staff', subgroup: null };
    if (lower.includes('housekeeping')) return { group: 'Housekeeping Staff', subgroup: null };
  }

  const dept = (emp.department_name || '').toLowerCase();
  const team = (emp.team_name || '').toLowerCase();
  const role = (emp.role_name || '').toLowerCase();
  const desig = (emp.designation || '').toLowerCase();
  const combined = `${dept} ${team} ${role} ${desig}`;

  if (emp.is_contractor_aggregate || dept.includes('housekeeping') || team.includes('housekeeping')) {
    return { group: 'Housekeeping Staff', subgroup: null };
  }
  if (dept.includes('performance') || dept.includes('cultural') || team.includes('cultural') || /kalbeliya|been|puppet|bhopa|dhol|magician|mehandi|pandit/.test(combined)) {
    return { group: 'Cultural Staff', subgroup: null };
  }
  if (dept.includes('kitchen') || /chef|maharaj|tandoor|chinese|continental|pantry|halwai/.test(combined)) {
    if (/rajasthani|maharaj|dal\s*baati|thali/.test(combined)) {
      return { group: 'Kitchen Staff', subgroup: 'Rajasthani' };
    }
    return { group: 'Kitchen Staff', subgroup: 'Indian' };
  }
  if (dept.includes('service') || team.includes('maharaja') || team.includes('maharani') || team.includes('beverage') || /captain|waiter|steward/.test(combined)) {
    return { group: 'Service Staff', subgroup: null };
  }
  if (dept.includes('accounts') || dept.includes('admin') || team.includes('management') || /manager|cashier|accountant/.test(combined)) {
    return { group: 'Management Staff', subgroup: null };
  }

  return { group: 'Support Staff', subgroup: null };
}

function emptyTotals(months: string[]) {
  const monthMap: Record<string, { gross: number; paid: number; pending: number }> = {};
  for (const m of months) {
    monthMap[m] = { gross: 0, paid: 0, pending: 0 };
  }
  return {
    months: monthMap,
    overall: { total_gross: 0, total_paid: 0, total_pending: 0 },
  };
}

function accumulateTotals(
  target: ReturnType<typeof emptyTotals>,
  rows: Array<{ months: Record<string, { gross: number; paid: number; pending: number }>; overall: { total_gross: number; total_paid: number; total_pending: number } }>,
  months: string[]
) {
  for (const r of rows) {
    for (const m of months) {
      const cell = r.months[m];
      if (!cell) continue;
      target.months[m].gross = Math.round((target.months[m].gross + cell.gross) * 100) / 100;
      target.months[m].paid = Math.round((target.months[m].paid + cell.paid) * 100) / 100;
      target.months[m].pending = Math.round((target.months[m].pending + cell.pending) * 100) / 100;
    }
    target.overall.total_gross = Math.round((target.overall.total_gross + r.overall.total_gross) * 100) / 100;
    target.overall.total_paid = Math.round((target.overall.total_paid + r.overall.total_paid) * 100) / 100;
    target.overall.total_pending = Math.round((target.overall.total_pending + r.overall.total_pending) * 100) / 100;
  }
  return target;
}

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

    const searchParams = request.nextUrl.searchParams;
    const currentMonth = getTodayBusinessDate().slice(0, 7);
    const fromMonth = searchParams.get('from') || searchParams.get('from_month') || currentMonth;
    const toMonth = searchParams.get('to') || searchParams.get('to_month') || currentMonth;

    if (!/^\d{4}-\d{2}$/.test(fromMonth) || !/^\d{4}-\d{2}$/.test(toMonth)) {
      return NextResponse.json({ error: 'Invalid month format. Expected YYYY-MM.' }, { status: 400 });
    }
    if (fromMonth > toMonth) {
      return NextResponse.json({ error: 'from_month must be <= to_month.' }, { status: 400 });
    }

    const months = buildMonthList(fromMonth, toMonth);
    const admin = createAdminClient();

    const fromStartDate = `${fromMonth}-01`;
    const toEndDate = `${toMonth}-${String(getDaysInSalaryMonth(toMonth)).padStart(2, '0')}`;

    // 1. Fetch summary periods in range, employee metadata, all-time balances, housekeeping attendance & policy (paginated >1,000 rows)
    const [periodRows, emps, allPeriods, allPayments, hkAttRows, policyBundle] = await Promise.all([
      fetchAllRows<any>(() =>
        admin
          .from('employee_salary_summary')
          .select('*')
          .gte('salary_month', fromMonth)
          .lte('salary_month', toMonth)
          .or('is_attendance_exempt.eq.false,is_contractor_aggregate.eq.true')
          .order('salary_month', { ascending: true })
          .order('period_id', { ascending: true })
      ),
      fetchAllRows<any>(() =>
        admin
          .from('employees')
          .select(
            'id, petpooja_emp_id, employee_code, name, name_hi, designation, employment_status, leaving_date, monthly_salary, is_attendance_exempt, is_contractor_aggregate, department:departments(name, name_hi), team:teams(name, name_hi), role:employee_roles(name, name_hi)'
          )
          .order('id', { ascending: true })
      ),
      fetchAllRows<{ employee_id: string; pending_balance: number | string | null }>(() =>
        admin
          .from('employee_salary_periods')
          .select('employee_id, pending_balance')
          .order('id', { ascending: true })
      ),
      fetchAllRows<{ employee_id: string; unallocated_advance: number | string | null }>(() =>
        admin
          .from('employee_salary_payments')
          .select('employee_id, unallocated_advance')
          .order('id', { ascending: true })
      ),
      fetchAllRows<{ employee_id: string; business_date: string; shift_multiplier: number | string | null }>(() =>
        admin
          .from('attendance')
          .select('employee_id, business_date, shift_multiplier')
          .gte('business_date', fromStartDate)
          .lte('business_date', toEndDate)
          .order('business_date', { ascending: true })
          .order('id', { ascending: true })
      ),
      loadAttendancePolicyBundle(admin),
    ]);

    const empMap = new Map<string, any>();
    for (const e of emps || []) {
      empMap.set(e.id, e);
    }

    const allTimePendingMap = new Map<string, number>();
    for (const p of allPeriods || []) {
      allTimePendingMap.set(
        p.employee_id,
        (allTimePendingMap.get(p.employee_id) || 0) + Number(p.pending_balance || 0)
      );
    }

    const unallocatedAdvMap = new Map<string, number>();
    for (const pay of allPayments || []) {
      unallocatedAdvMap.set(
        pay.employee_id,
        (unallocatedAdvMap.get(pay.employee_id) || 0) + Number(pay.unallocated_advance || 0)
      );
    }

    // 2. Group period rows by employee_id
    const byEmployee = new Map<
      string,
      {
        employee_id: string;
        name: string;
        name_hi: string | null;
        employee_name: string;
        employee_code: string | null;
        petpooja_emp_id: number | null;
        designation: string | null;
        role_name: string | null;
        role_name_hi: string | null;
        department_name: string | null;
        department_name_hi: string | null;
        employment_status: string;
        leaving_date: string | null;
        is_contractor_aggregate: boolean;
        monthly_salary: number;
        pdf_group: string | null;
        pending_clearance: boolean;
        total_balance: number;
        unallocated_advance: number;
        group: PdfGroupKey;
        subgroup: KitchenSubgroupKey | null;
        months: Record<string, { gross: number; paid: number; pending: number; payment_status: string; period_status: string }>;
        overall: { total_gross: number; total_paid: number; total_pending: number };
      }
    >();

    for (const row of periodRows || []) {
      const emp = empMap.get(row.employee_id);
      const deptObj = emp?.department ? (Array.isArray(emp.department) ? emp.department[0] : emp.department) : null;
      const teamObj = emp?.team ? (Array.isArray(emp.team) ? emp.team[0] : emp.team) : null;
      const roleObj = emp?.role ? (Array.isArray(emp.role) ? emp.role[0] : emp.role) : null;

      let entry = byEmployee.get(row.employee_id);
      if (!entry) {
        const allTimePending = allTimePendingMap.get(row.employee_id) || 0;
        const adv = Math.round((unallocatedAdvMap.get(row.employee_id) || 0) * 100) / 100;
        const totalBalance = Math.round((allTimePending - adv) * 100) / 100;
        const empStatus = emp?.employment_status || row.employment_status || 'Active';
        const isContractor = Boolean(row.is_contractor_aggregate || emp?.is_contractor_aggregate);

        const resolvedGroup = resolveGroupAndSubgroup(row.pdf_group, {
          is_contractor_aggregate: isContractor,
          department_name: row.department_name || deptObj?.name,
          team_name: teamObj?.name,
          role_name: row.role_name || roleObj?.name,
          designation: emp?.designation,
        });

        const monthRecord: Record<string, any> = {};
        for (const m of months) {
          monthRecord[m] = { gross: 0, paid: 0, pending: 0, payment_status: 'Pending', period_status: 'draft' };
        }

        entry = {
          employee_id: row.employee_id,
          name: row.employee_name || emp?.name || 'Unknown',
          name_hi: emp?.name_hi || null,
          employee_name: row.employee_name || emp?.name || 'Unknown',
          employee_code: row.employee_code || emp?.employee_code || null,
          petpooja_emp_id: emp?.petpooja_emp_id ?? null,
          designation: emp?.designation || row.role_name || roleObj?.name || null,
          role_name: row.role_name || roleObj?.name || null,
          role_name_hi: row.role_name_hi || roleObj?.name_hi || null,
          department_name: row.department_name || deptObj?.name || null,
          department_name_hi: row.department_name_hi || deptObj?.name_hi || null,
          employment_status: empStatus,
          leaving_date: row.leaving_date || emp?.leaving_date || null,
          is_contractor_aggregate: isContractor,
          monthly_salary: Number(row.monthly_salary ?? emp?.monthly_salary ?? 0),
          pdf_group: row.pdf_group || null,
          pending_clearance: empStatus !== 'Active' && totalBalance > 0,
          total_balance: totalBalance,
          unallocated_advance: adv,
          group: resolvedGroup.group,
          subgroup: resolvedGroup.subgroup,
          months: monthRecord,
          overall: { total_gross: 0, total_paid: 0, total_pending: 0 },
        };
        byEmployee.set(row.employee_id, entry);
      } else if (row.pdf_group && !entry.pdf_group) {
        const resolvedGroup = resolveGroupAndSubgroup(row.pdf_group, {
          is_contractor_aggregate: entry.is_contractor_aggregate,
          department_name: entry.department_name,
          team_name: teamObj?.name,
          role_name: entry.role_name,
          designation: entry.designation,
        });
        entry.pdf_group = row.pdf_group;
        entry.group = resolvedGroup.group;
        entry.subgroup = resolvedGroup.subgroup;
      }

      const gross = Math.round(Number(row.net_earned_salary || 0) * 100) / 100;
      const paid = Math.round(Number(row.paid_amount ?? row.total_salary_given ?? 0) * 100) / 100;
      const pending = Math.round(Number(row.pending_balance ?? row.pending_salary_balance ?? 0) * 100) / 100;

      entry.months[row.salary_month] = {
        gross,
        paid,
        pending,
        payment_status: row.payment_status || 'Pending',
        period_status: row.period_status || 'draft',
      };
      entry.overall.total_gross = Math.round((entry.overall.total_gross + gross) * 100) / 100;
      entry.overall.total_paid = Math.round((entry.overall.total_paid + paid) * 100) / 100;
      entry.overall.total_pending = Math.round((entry.overall.total_pending + pending) * 100) / 100;
      if (Number(row.monthly_salary) > 0) {
        entry.monthly_salary = Number(row.monthly_salary);
      }
    }

    const allEntries = Array.from(byEmployee.values());

    // 3. Build department-grouped structure matching office PDF
    const groups = GROUP_ORDER.map((groupName) => {
      const groupEntries = allEntries
        .filter((e) => e.group === groupName)
        .sort((a, b) => a.name.localeCompare(b.name));

      if (groupName === 'Kitchen Staff') {
        const rajasthaniRows = groupEntries.filter((e) => e.subgroup === 'Rajasthani');
        const indianRows = groupEntries.filter((e) => e.subgroup !== 'Rajasthani');

        const subgroups = [
          {
            key: 'Rajasthani',
            label: 'Rajasthani',
            rows: rajasthaniRows,
            subtotals: accumulateTotals(emptyTotals(months), rajasthaniRows, months),
          },
          {
            key: 'Indian',
            label: 'Indian',
            rows: indianRows,
            subtotals: accumulateTotals(emptyTotals(months), indianRows, months),
          },
        ];

        return {
          key: groupName,
          label: groupName,
          rows: groupEntries,
          subgroups,
          subtotals: accumulateTotals(emptyTotals(months), groupEntries, months),
        };
      }

      return {
        key: groupName,
        label: groupName,
        rows: groupEntries,
        subgroups: null,
        subtotals: accumulateTotals(emptyTotals(months), groupEntries, months),
      };
    });

    const grandTotal = accumulateTotals(emptyTotals(months), allEntries, months);

    // Compute Housekeeping Contractor daily payable cap summary (<= 2026-12-20 uncapped, >= 2026-12-21 capped)
    const hkEmpIds = new Set<string>();
    for (const e of emps || []) {
      const deptObj = e.department ? (Array.isArray(e.department) ? e.department[0] : e.department) : null;
      if (!e.is_contractor_aggregate && isHousekeepingDepartment(deptObj?.name)) {
        hkEmpIds.add(e.id);
      }
    }
    const hkCapRecords = (hkAttRows || [])
      .filter((r) => hkEmpIds.has(r.employee_id))
      .map((r) => ({
        business_date: String(r.business_date).slice(0, 10),
        shift_multiplier: Number(r.shift_multiplier ?? 0),
        is_housekeeping: true,
      }));
    const housekeepingCap = computeHousekeepingCapSummary({
      records: hkCapRecords,
      settings: policyBundle.settings,
    });

    return NextResponse.json({
      from_month: fromMonth,
      to_month: toMonth,
      months,
      total_rows: allEntries.length,
      groups,
      grand_total: grandTotal,
      housekeeping_cap: housekeepingCap,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to compute salary summary.' }, { status: 500 });
  }
}
