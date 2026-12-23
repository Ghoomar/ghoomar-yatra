export type MonthlyCellCode = 'P' | '1.5P' | '2P' | 'HD' | 'A' | 'ON_SHIFT' | 'WO' | 'L' | 'UNMARKED';

export interface MonthlyAttendanceDayCell {
  business_date: string;
  attendance_id: string | null;
  status: string;
  shift_multiplier: number;
  punch_in: string | null;
  punch_out: string | null;
  working_hours: string | null;
  break_hours: string | null;
  overtime_hours: number;
  source: string;
  source_display_mode: 'petpooja_biometric' | 'biometric_adjusted' | 'admin_manual' | 'unrecorded';
  is_admin_override: boolean;
  ignore_break_gap: boolean;
  notes: string | null;
  original_status: string | null;
  original_shift_multiplier: number | null;
  original_punch_in: string | null;
  original_punch_out: string | null;
  original_working_hours: string | null;
  override_reason: string | null;
  overridden_at: string | null;
  scheduled_start_time: string | null;
  arrival_delta_minutes: number | null;
  overtime_flag?: string | null;
  overtime_review_status?: string | null;
  attendance_state?: string | null;
  rule_profile_code?: string | null;
  net_working_minutes?: number | null;
  issue_codes: string[];
  issue_count: number;
}

export interface MonthlyAttendanceEmployee {
  employee_id: string;
  petpooja_emp_id: number | null;
  employee_code: string | null;
  name: string;
  name_hi?: string | null;
  employment_status: string;
  department_id: string | null;
  department_name: string | null;
  department_name_hi: string | null;
  role_name: string | null;
  role_name_hi: string | null;
  designation?: string | null;
  shift_id: string | null;
  shift_name: string | null;
  shift_name_hi: string | null;
  scheduled_start_time: string | null;
  days: Record<string, MonthlyAttendanceDayCell>;
}

export interface EmployeeMonthlyTotals {
  presentDays: number;
  doubleShiftDays: number;
  halfDays: number;
  absentDays: number;
  weeklyOffDays: number;
  leaveDays: number;
  unmarkedDays: number;
  effectiveDays: number;
  overrideCount: number;
  issueCount: number;
}

export interface DepartmentEmployeeGroup<T extends MonthlyAttendanceEmployee = MonthlyAttendanceEmployee> {
  key: string;
  label: string;
  employees: T[];
  headcount: number;
}

export interface ActivityStripDay {
  date: string;
  day: number;
  code: MonthlyCellCode;
  isWeekend: boolean;
  isAdminOverride: boolean;
  hasIssue: boolean;
}

export interface MonthCalendarCell {
  date: string | null;
  day: number | null;
  isWeekend: boolean;
}

const WEEKDAY_EN = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;
const WEEKDAY_HI = ['सो', 'मं', 'बु', 'गु', 'शु', 'श', 'र'] as const;
const MONTH_NAMES_EN = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;
const MONTH_NAMES_SHORT_EN = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;
const MONTH_NAMES_HI = [
  'जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून',
  'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर',
] as const;

export function isValidYearMonth(month: string | null | undefined): month is string {
  return typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
}

export function getDaysInMonth(yearMonth: string): number {
  const [y, m] = yearMonth.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function buildMonthDateList(yearMonth: string): string[] {
  const total = getDaysInMonth(yearMonth);
  const res: string[] = [];
  for (let d = 1; d <= total; d++) {
    res.push(`${yearMonth}-${String(d).padStart(2, '0')}`);
  }
  return res;
}

export function shiftYearMonth(yearMonth: string, deltaMonths: number): string {
  const [y, m] = yearMonth.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function getIsoDayOfWeekMondayFirst(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
  return utcDay === 0 ? 6 : utcDay - 1; // 0=Mon..6=Sun
}

export function isWeekendDate(isoDate: string): boolean {
  const dow = getIsoDayOfWeekMondayFirst(isoDate);
  return dow === 5 || dow === 6; // Sat or Sun
}

export function getWeekdayInitial(isoDate: string, locale: 'en' | 'hi' = 'en'): string {
  const idx = getIsoDayOfWeekMondayFirst(isoDate);
  return locale === 'hi' ? WEEKDAY_HI[idx] : WEEKDAY_EN[idx];
}

export function getWeekdayHeaders(locale: 'en' | 'hi' = 'en'): readonly string[] {
  return locale === 'hi' ? WEEKDAY_HI : WEEKDAY_EN;
}

export function formatYearMonthLabel(
  yearMonth: string,
  locale: 'en' | 'hi' = 'en',
  short = false
): string {
  if (!isValidYearMonth(yearMonth)) return yearMonth;
  const [y, m] = yearMonth.split('-').map(Number);
  const name =
    locale === 'hi'
      ? MONTH_NAMES_HI[m - 1]
      : short
      ? MONTH_NAMES_SHORT_EN[m - 1]
      : MONTH_NAMES_EN[m - 1];
  return `${name} ${y}`;
}

export function buildMonthCalendarGrid(yearMonth: string): MonthCalendarCell[] {
  const dates = buildMonthDateList(yearMonth);
  if (dates.length === 0) return [];
  const leadingBlanks = getIsoDayOfWeekMondayFirst(dates[0]);
  const cells: MonthCalendarCell[] = [];
  for (let i = 0; i < leadingBlanks; i++) {
    cells.push({ date: null, day: null, isWeekend: false });
  }
  for (const date of dates) {
    cells.push({
      date,
      day: Number(date.slice(8, 10)),
      isWeekend: isWeekendDate(date),
    });
  }
  while (cells.length % 7 !== 0) {
    cells.push({ date: null, day: null, isWeekend: false });
  }
  return cells;
}

/**
 * Classifies a day's attendance cell into a compact display code.
 * Never treats missing/unmarked records as Absent.
 */
export function classifyAttendanceCellCode(
  cell: Pick<MonthlyAttendanceDayCell, 'status' | 'shift_multiplier' | 'attendance_state' | 'issue_codes'> | null | undefined
): MonthlyCellCode {
  if (!cell) return 'UNMARKED';
  const st = String(cell.status || '').trim();
  const mult = Number(cell.shift_multiplier ?? 0);

  if (cell.attendance_state === 'on_shift' || (Array.isArray(cell.issue_codes) && cell.issue_codes.includes('ON_SHIFT') && mult === 0)) {
    return 'ON_SHIFT';
  }
  if (st === '2P' || ((st === 'FD' || st === 'Present') && mult >= 1.9)) return '2P';
  if (st === '1.5P' || ((st === 'FD' || st === 'Present') && mult >= 1.45 && mult < 1.9)) return '1.5P';
  if (st === 'FD' || st === 'Present') return 'P';
  if (st === 'HD' || st === 'Half Day') return 'HD';
  if (st === 'Weekly Off' || st === 'WO') return 'WO';
  if (st === 'Leave' || st === 'L') return 'L';
  if (st === 'Absent' || st === 'A') return 'A';
  return 'UNMARKED';
}

export function computeEmployeeMonthlyTotals(
  employee: Pick<MonthlyAttendanceEmployee, 'days'>,
  monthDates: string[]
): EmployeeMonthlyTotals {
  let presentDays = 0;
  let doubleShiftDays = 0;
  let halfDays = 0;
  let absentDays = 0;
  let weeklyOffDays = 0;
  let leaveDays = 0;
  let unmarkedDays = 0;
  let effectiveDays = 0;
  let overrideCount = 0;
  let issueCount = 0;

  for (const d of monthDates) {
    const cell = employee.days?.[d];
    if (!cell) {
      unmarkedDays++;
      continue;
    }

    const code = classifyAttendanceCellCode(cell);
    if (code === '2P') {
      presentDays++;
      doubleShiftDays++;
    } else if (code === '1.5P' || code === 'P') {
      presentDays++;
    } else if (code === 'HD') {
      halfDays++;
    } else if (code === 'ON_SHIFT') {
      // Pending punch-out today — do not falsely count as Absent
      unmarkedDays++;
    } else if (code === 'A') {
      absentDays++;
    } else if (code === 'WO') {
      weeklyOffDays++;
    } else if (code === 'L') {
      leaveDays++;
    } else {
      unmarkedDays++;
    }

    effectiveDays += Number(cell.shift_multiplier ?? 0);
    if (cell.is_admin_override) overrideCount++;
    if (cell.issue_count > 0) issueCount++;
  }

  return {
    presentDays,
    doubleShiftDays,
    halfDays,
    absentDays,
    weeklyOffDays,
    leaveDays,
    unmarkedDays,
    effectiveDays: Math.round(effectiveDays * 100) / 100,
    overrideCount,
    issueCount,
  };
}

export function buildEmployeeActivityStrip(
  employee: Pick<MonthlyAttendanceEmployee, 'days'>,
  monthDates: string[]
): ActivityStripDay[] {
  return monthDates.map((date) => {
    const cell = employee.days?.[date];
    return {
      date,
      day: Number(date.slice(8, 10)),
      code: classifyAttendanceCellCode(cell),
      isWeekend: isWeekendDate(date),
      isAdminOverride: Boolean(cell?.is_admin_override),
      hasIssue: Boolean(cell && cell.issue_count > 0),
    };
  });
}

export function resolveEmployeeDepartmentLabel(
  employee: Pick<MonthlyAttendanceEmployee, 'department_name' | 'department_name_hi'>,
  locale: 'en' | 'hi',
  unassignedLabel: string
): string {
  const localized =
    locale === 'hi'
      ? employee.department_name_hi || employee.department_name
      : employee.department_name || employee.department_name_hi;
  const trimmed = String(localized || '').trim();
  return trimmed || unassignedLabel;
}

export function groupMonthlyEmployeesByDepartment<T extends MonthlyAttendanceEmployee>(
  employees: T[],
  locale: 'en' | 'hi',
  unassignedLabel: string
): DepartmentEmployeeGroup<T>[] {
  const buckets = new Map<string, { label: string; employees: T[]; isUnassigned: boolean }>();

  for (const emp of employees) {
    const label = resolveEmployeeDepartmentLabel(emp, locale, unassignedLabel);
    const isUnassigned = !emp.department_name && !emp.department_name_hi;
    const key = isUnassigned ? '__unassigned__' : (emp.department_id || label.toLowerCase());
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { label, employees: [], isUnassigned };
      buckets.set(key, bucket);
    }
    bucket.employees.push(emp);
  }

  return Array.from(buckets.entries())
    .sort(([, a], [, b]) => {
      if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
      return a.label.localeCompare(b.label);
    })
    .map(([key, bucket]) => ({
      key,
      label: bucket.label,
      employees: [...bucket.employees].sort((x, y) => x.name.localeCompare(y.name)),
      headcount: bucket.employees.length,
    }));
}

export function getAdjacentEmployeeIds(
  orderedEmployees: Array<{ employee_id: string }>,
  currentEmployeeId: string | null
): { prevId: string | null; nextId: string | null; currentIndex: number; total: number } {
  const total = orderedEmployees.length;
  if (!currentEmployeeId || total === 0) {
    return { prevId: null, nextId: null, currentIndex: -1, total };
  }
  const idx = orderedEmployees.findIndex((e) => e.employee_id === currentEmployeeId);
  if (idx === -1) {
    return { prevId: null, nextId: null, currentIndex: -1, total };
  }
  return {
    prevId: idx > 0 ? orderedEmployees[idx - 1].employee_id : null,
    nextId: idx < total - 1 ? orderedEmployees[idx + 1].employee_id : null,
    currentIndex: idx,
    total,
  };
}
