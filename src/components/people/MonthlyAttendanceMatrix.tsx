'use client';

import React, { useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import {
  ChevronLeft,
  ChevronRight,
  Search,
  RefreshCw,
  AlertTriangle,
  UserCheck,
  X,
} from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { getTodayBusinessDate } from '@/lib/utils';
import { formatShortCalendarDate } from '@/lib/sales/petpooja-completeness';
import {
  buildEmployeeActivityStrip,
  buildMonthDateList,
  classifyAttendanceCellCode,
  computeEmployeeMonthlyTotals,
  formatYearMonthLabel,
  getWeekdayInitial,
  groupMonthlyEmployeesByDepartment,
  isWeekendDate,
  resolveEmployeeDepartmentLabel,
  shiftYearMonth,
  type MonthlyAttendanceDayCell,
  type MonthlyAttendanceEmployee,
  type MonthlyCellCode,
} from '@/lib/people/attendance-matrix';
import { HousekeepingCapBanner } from '@/components/people/HousekeepingCapBanner';
import type { HousekeepingCapSummary } from '@/lib/attendance/payable-rules';
import { handleInteractiveRowKeyDown } from '@/hooks/useListKeyboardNav';

interface MonthlyAttendanceMatrixProps {
  month: string;
  onMonthChange: (month: string) => void;
  employees: MonthlyAttendanceEmployee[];
  housekeepingCap?: HousekeepingCapSummary | null;
  loading: boolean;
  searchQuery: string;
  onSearchQueryChange: (q: string) => void;
  selectedDepartment: string;
  onSelectedDepartmentChange: (dept: string) => void;
  onSelectEmployee: (employeeId: string, focusDate?: string | null) => void;
  onRefresh: () => void;
}

const CELL_STYLES: Record<MonthlyCellCode, { bg: string; text: string; strip: string; label: string }> = {
  P: {
    bg: 'bg-emerald-100/90 hover:bg-emerald-200/90',
    text: 'text-emerald-900',
    strip: 'bg-emerald-500',
    label: 'P',
  },
  '1.5P': {
    bg: 'bg-indigo-100 hover:bg-indigo-200',
    text: 'text-indigo-900',
    strip: 'bg-indigo-500',
    label: '1.5',
  },
  '2P': {
    bg: 'bg-purple-100 hover:bg-purple-200',
    text: 'text-purple-900',
    strip: 'bg-purple-600',
    label: '2P',
  },
  HD: {
    bg: 'bg-amber-100 hover:bg-amber-200',
    text: 'text-amber-950',
    strip: 'bg-amber-400',
    label: 'HD',
  },
  A: {
    bg: 'bg-rose-100 hover:bg-rose-200',
    text: 'text-rose-900',
    strip: 'bg-rose-500',
    label: 'A',
  },
  ON_SHIFT: {
    bg: 'bg-sky-100 hover:bg-sky-200',
    text: 'text-sky-900',
    strip: 'bg-sky-500',
    label: '●',
  },
  WO: {
    bg: 'bg-sky-50 hover:bg-sky-100',
    text: 'text-sky-700',
    strip: 'bg-sky-400',
    label: 'WO',
  },
  L: {
    bg: 'bg-stone-200/80 hover:bg-stone-300/80',
    text: 'text-stone-700',
    strip: 'bg-stone-400',
    label: 'L',
  },
  UNMARKED: {
    bg: 'bg-transparent hover:bg-stone-100',
    text: 'text-stone-300',
    strip: 'bg-stone-200',
    label: '–',
  },
};

interface HoveredTooltipState {
  x: number;
  y: number;
  employeeName: string;
  date: string;
  code: MonthlyCellCode;
  cell: MonthlyAttendanceDayCell;
}

export function MonthlyAttendanceMatrix({
  month,
  onMonthChange,
  employees,
  housekeepingCap,
  loading,
  searchQuery,
  onSearchQueryChange,
  selectedDepartment,
  onSelectedDepartmentChange,
  onSelectEmployee,
  onRefresh,
}: MonthlyAttendanceMatrixProps) {
  const { t, locale } = useI18n();
  const shortLocale = locale === 'hi' ? 'hi' : 'en';
  const todayStr = getTodayBusinessDate();
  const currentMonth = todayStr.slice(0, 7);
  const unassignedLabel = t('people.employees.unassigned');

  const [hovered, setHovered] = useState<HoveredTooltipState | null>(null);

  const monthDates = useMemo(() => buildMonthDateList(month), [month]);

  const departmentPills = useMemo(() => {
    const counts = new Map<string, { key: string; label: string; count: number }>();
    for (const emp of employees) {
      const label = resolveEmployeeDepartmentLabel(emp, shortLocale, unassignedLabel);
      const isUnassigned = !emp.department_name && !emp.department_name_hi;
      const key = isUnassigned ? '__unassigned__' : emp.department_id || label.toLowerCase();
      const existing = counts.get(key);
      if (existing) existing.count++;
      else counts.set(key, { key, label, count: 1 });
    }
    return Array.from(counts.values()).sort((a, b) => {
      if (a.key === '__unassigned__') return 1;
      if (b.key === '__unassigned__') return -1;
      return a.label.localeCompare(b.label);
    });
  }, [employees, shortLocale, unassignedLabel]);

  const filteredEmployees = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return employees.filter((emp) => {
      if (selectedDepartment !== 'ALL') {
        const label = resolveEmployeeDepartmentLabel(emp, shortLocale, unassignedLabel);
        const isUnassigned = !emp.department_name && !emp.department_name_hi;
        const key = isUnassigned ? '__unassigned__' : emp.department_id || label.toLowerCase();
        if (key !== selectedDepartment) return false;
      }
      if (!q) return true;
      const dept = (emp.department_name || '').toLowerCase();
      const deptHi = (emp.department_name_hi || '').toLowerCase();
      const role = (emp.role_name || '').toLowerCase();
      const roleHi = (emp.role_name_hi || '').toLowerCase();
      return (
        emp.name.toLowerCase().includes(q) ||
      emp.name_hi?.toLowerCase().includes(q) ||
        dept.includes(q) ||
        deptHi.includes(q) ||
        role.includes(q) ||
        roleHi.includes(q) ||
        (emp.petpooja_emp_id !== null && String(emp.petpooja_emp_id).includes(q)) ||
        (emp.employee_code && emp.employee_code.toLowerCase().includes(q))
      );
    });
  }, [employees, searchQuery, selectedDepartment, shortLocale, unassignedLabel]);

  const departmentGroups = useMemo(
    () => groupMonthlyEmployeesByDepartment(filteredEmployees, shortLocale, unassignedLabel),
    [filteredEmployees, shortLocale, unassignedLabel]
  );

  // Totals per employee memoized once per render
  const totalsByEmpId = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeEmployeeMonthlyTotals>>();
    for (const emp of filteredEmployees) {
      map.set(emp.employee_id, computeEmployeeMonthlyTotals(emp, monthDates));
    }
    return map;
  }, [filteredEmployees, monthDates]);

  const monthSummary = useMemo(() => {
    let present = 0;
    let half = 0;
    let absent = 0;
    let effective = 0;
    let issues = 0;
    for (const totals of totalsByEmpId.values()) {
      present += totals.presentDays;
      half += totals.halfDays;
      absent += totals.absentDays;
      effective += totals.effectiveDays;
      issues += totals.issueCount;
    }
    return {
      staff: filteredEmployees.length,
      present,
      half,
      absent,
      effective: Math.round(effective * 100) / 100,
      issues,
    };
  }, [totalsByEmpId, filteredEmployees.length]);

  const handleCellEnter = (
    e: React.MouseEvent<HTMLButtonElement>,
    emp: MonthlyAttendanceEmployee,
    date: string,
    cell: MonthlyAttendanceDayCell | undefined,
    code: MonthlyCellCode
  ) => {
    if (!cell) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setHovered({
      x: Math.min(window.innerWidth - 220, Math.max(12, rect.left + rect.width / 2 - 105)),
      y: rect.top > 120 ? rect.top - 8 : rect.bottom + 8,
      employeeName: emp.name,
      date,
      code,
      cell,
    });
  };

  const getRoleSubLabel = (emp: MonthlyAttendanceEmployee) => {
    return (
      (shortLocale === 'hi' ? emp.role_name_hi || emp.role_name : emp.role_name || emp.role_name_hi) ||
      emp.designation ||
      t('people.employees.staff')
    );
  };

  const formatCellTooltipTitle = (
    emp: MonthlyAttendanceEmployee,
    date: string,
    cell: MonthlyAttendanceDayCell | undefined,
    code: MonthlyCellCode
  ) => {
    const dateLabel = formatShortCalendarDate(date, shortLocale);
    if (!cell) return `${emp.name} · ${dateLabel} · ${t('people.attendance.monthly.legend.unmarked')}`;
    const parts = [
      `${dateLabel}`,
      `${code} (${Number(cell.shift_multiplier ?? 0).toFixed(1)}×)`,
    ];
    if (cell.punch_in || cell.punch_out) {
      parts.push(`${cell.punch_in || '—'} / ${cell.punch_out || '—'}`);
    }
    if (cell.working_hours) {
      parts.push(cell.working_hours);
    }
    if (cell.is_admin_override) {
      parts.push(t('people.attendance.monthly.adminOverrideHint'));
    }
    if (cell.issue_count > 0) {
      parts.push(cell.issue_codes.map((c) => t(`people.attendance.issueBadges.${c}`)).join(', '));
    }
    return parts.join(' · ');
  };

  const rulerMarks = monthDates.length >= 30 ? [1, 10, 20, monthDates.length] : [1, 10, 20, monthDates.length];

  return (
    <div className="space-y-4">
      {/* Controls Bar */}
      <div className="bg-white rounded-2xl border border-stone-200 shadow-xs p-3 sm:p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Month Switcher + Summary Chips */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center bg-stone-50 border border-stone-300 rounded-xl p-0.5 shadow-2xs">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onMonthChange(shiftYearMonth(month, -1))}
                aria-label={t('people.attendance.monthly.prevMonth')}
                title={t('people.attendance.monthly.prevMonth')}
                className="h-8 w-8 p-0 border-0 hover:bg-stone-200/70"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="px-3 text-xs sm:text-sm font-bold text-stone-900 min-w-[116px] text-center whitespace-nowrap">
                {formatYearMonthLabel(month, shortLocale)}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onMonthChange(shiftYearMonth(month, 1))}
                aria-label={t('people.attendance.monthly.nextMonth')}
                title={t('people.attendance.monthly.nextMonth')}
                className="h-8 w-8 p-0 border-0 hover:bg-stone-200/70"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>

            {month !== currentMonth && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onMonthChange(currentMonth)}
                className="h-8 text-xs font-semibold"
              >
                {t('people.attendance.monthly.thisMonth')}
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRefresh}
              disabled={loading}
              aria-label={t('people.attendance.refresh')}
              title={t('people.attendance.refresh')}
              className="h-8 w-8 p-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </Button>

            {/* Compact Summary Chips */}
            <div className="hidden sm:flex items-center gap-1.5 ml-1 text-[11px] font-semibold tabular-nums">
              <span className="px-2 py-1 rounded-lg bg-stone-100 text-stone-700 border border-stone-200">
                {t('people.attendance.monthly.staffCount', { count: monthSummary.staff })}
              </span>
              <span className="px-2 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200">
                {monthSummary.effective} {t('people.attendance.monthly.effectiveShort')}
              </span>
              {monthSummary.issues > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-50 text-amber-900 border border-amber-200">
                  <AlertTriangle className="h-3 w-3 text-amber-600" />
                  {t('people.attendance.monthly.flaggedDays', { count: monthSummary.issues })}
                </span>
              )}
            </div>
          </div>

          {/* Search */}
          <div className="relative w-full lg:w-64">
            <Search className="h-3.5 w-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              role="searchbox"
              name="yatra-filter-query"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              data-lpignore="true"
              data-1p-ignore="true"
              data-bwignore="true"
              data-form-type="other"
              value={searchQuery}
              onChange={(e) => onSearchQueryChange(e.target.value)}
              placeholder={t('people.attendance.monthly.searchPlaceholder')}
              className="w-full h-9 rounded-xl border border-stone-300 bg-white pl-8 pr-8 text-xs text-stone-900 focus:outline-none focus:border-amber-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchQueryChange('')}
                aria-label={t('people.attendance.close')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Department Filter Pills + Status Legend */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5 pt-2 border-t border-stone-100">
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none pb-0.5">
            <button
              type="button"
              onClick={() => onSelectedDepartmentChange('ALL')}
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
                selectedDepartment === 'ALL'
                  ? 'bg-stone-900 text-white border-stone-900'
                  : 'bg-stone-50 text-stone-600 border-stone-200 hover:bg-stone-100'
              }`}
            >
              {t('people.attendance.monthly.allDepartments')} ({employees.length})
            </button>
            {departmentPills.map((pill) => (
              <button
                key={pill.key}
                type="button"
                onClick={() => onSelectedDepartmentChange(pill.key)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
                  selectedDepartment === pill.key
                    ? 'bg-amber-600 text-white border-amber-600'
                    : 'bg-white text-stone-600 border-stone-200 hover:bg-stone-50'
                }`}
              >
                {pill.label} ({pill.count})
              </button>
            ))}
          </div>

          {/* Legend */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] font-semibold text-stone-600 shrink-0">
            <span className="inline-flex items-center gap-1">
              <span className="w-4 h-4 rounded bg-emerald-100 text-emerald-900 inline-flex items-center justify-center font-bold text-[9px]">P</span>
              {t('people.attendance.monthly.legend.present')}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-4 h-4 rounded bg-amber-100 text-amber-950 inline-flex items-center justify-center font-bold text-[9px]">HD</span>
              {t('people.attendance.monthly.legend.halfDay')}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-4 h-4 rounded bg-rose-100 text-rose-900 inline-flex items-center justify-center font-bold text-[9px]">A</span>
              {t('people.attendance.monthly.legend.absent')}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-4 h-4 rounded bg-indigo-100 text-indigo-900 inline-flex items-center justify-center font-bold text-[8px]">1.5</span>
              {t('people.attendance.monthly.legend.oneHalf')}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-4 h-4 rounded bg-purple-100 text-purple-900 inline-flex items-center justify-center font-bold text-[9px]">2P</span>
              {t('people.attendance.monthly.legend.double')}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-4 h-4 rounded bg-sky-100 text-sky-900 inline-flex items-center justify-center font-bold text-[9px]">●</span>
              {t('people.attendance.monthly.legend.onShift')}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="px-1 h-4 rounded bg-stone-200 text-stone-700 inline-flex items-center justify-center font-bold text-[9px]">WO/L</span>
              {t('people.attendance.monthly.legend.offLeave')}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-3 text-center text-stone-400 font-bold">–</span>
              {t('people.attendance.monthly.legend.unmarked')}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-600 inline-block" />
              {t('people.attendance.monthly.legend.overrideDot')}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-600 inline-block" />
              {t('people.attendance.monthly.legend.issueDot')}
            </span>
          </div>
        </div>
      </div>

      {/* Housekeeping Contractor Payable Summary (from cap effective date onward) */}
      {housekeepingCap && (
        <HousekeepingCapBanner summary={housekeepingCap} mode="monthly" />
      )}

      {/* Loading / Empty States */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-stone-200 shadow-xs py-16 text-center text-xs text-stone-400 flex items-center justify-center gap-2">
          <RefreshCw className="h-4 w-4 animate-spin text-amber-600" />
          <span>{t('people.attendance.monthly.loading')}</span>
        </div>
      ) : filteredEmployees.length === 0 ? (
        <div className="bg-white rounded-2xl border border-stone-200 shadow-xs py-16 text-center text-xs text-stone-400">
          {t('people.attendance.monthly.noEmployees')}
        </div>
      ) : (
        <>
          {/* DESKTOP SPREADSHEET MATRIX (lg+) */}
          <div className="hidden lg:block bg-white rounded-2xl border border-stone-200 shadow-xs overflow-hidden">
            <div
              tabIndex={0}
              role="region"
              aria-label={t('people.attendance.monthly.matrixAriaLabel', {
                month: formatYearMonthLabel(month, shortLocale),
              })}
              onMouseLeave={() => setHovered(null)}
              className="overflow-x-auto max-h-[calc(100vh-230px)] overflow-y-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              <table className="w-full table-fixed border-collapse text-left">
                <colgroup>
                  <col className="w-[152px] xl:w-[172px]" />
                  {monthDates.map((d) => (
                    <col key={d} className="w-[24px] xl:w-auto" />
                  ))}
                  <col className="w-[52px] xl:w-[60px]" />
                </colgroup>
                <thead>
                  <tr className="bg-stone-50 border-b border-stone-200">
                    {/* Sticky top-left corner cell */}
                    <th
                      scope="col"
                      className="sticky top-0 left-0 z-30 bg-stone-50 py-2 px-2.5 text-[11px] font-bold text-stone-700 border-r border-stone-200 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]"
                    >
                      {t('people.attendance.monthly.employeeCol')}
                    </th>
                    {monthDates.map((d) => {
                      const dayNum = Number(d.slice(8, 10));
                      const isWknd = isWeekendDate(d);
                      const isToday = d === todayStr;
                      const wk = getWeekdayInitial(d, shortLocale);
                      return (
                        <th
                          key={d}
                          scope="col"
                          title={formatShortCalendarDate(d, shortLocale)}
                          className={`sticky top-0 z-10 py-1 px-0 text-center border-r border-stone-100 select-none ${
                            isToday
                              ? 'bg-amber-100 text-amber-950'
                              : isWknd
                              ? 'bg-stone-100/95 text-stone-500'
                              : 'bg-stone-50 text-stone-700'
                          }`}
                        >
                          <div className="text-[10px] font-bold leading-tight tabular-nums">
                            {dayNum}
                          </div>
                          <div className="text-[8.5px] font-medium leading-tight opacity-75">
                            {wk}
                          </div>
                        </th>
                      );
                    })}
                    <th
                      scope="col"
                      className="sticky top-0 right-0 z-20 bg-stone-50 py-2 px-1 text-center text-[10px] font-bold text-stone-700 border-l border-stone-200 shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.06)]"
                    >
                      {t('people.attendance.monthly.totalCol')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {departmentGroups.map((group) => (
                    <React.Fragment key={group.key}>
                      {/* Department Divider Row */}
                      <tr className="bg-amber-50/70 border-t border-b border-amber-200/80">
                        <td
                          colSpan={monthDates.length + 2}
                          className="py-1.5 px-2.5 text-[11px] font-extrabold text-amber-950 tracking-wide uppercase sticky left-0"
                        >
                          <div className="flex items-center gap-2">
                            <span>{group.label}</span>
                            <span className="text-[10px] font-bold px-1.5 py-0.2 rounded-full bg-amber-200/70 text-amber-900 normal-case tabular-nums">
                              {group.headcount}
                            </span>
                          </div>
                        </td>
                      </tr>

                      {/* Employee Rows */}
                      {group.employees.map((emp) => {
                        const totals = totalsByEmpId.get(emp.employee_id);
                        const isInactive = emp.employment_status !== 'Active';
                        return (
                          <tr
                            key={emp.employee_id}
                            data-kbd-row="true"
                            tabIndex={0}
                            onClick={() => onSelectEmployee(emp.employee_id, null)}
                            onKeyDown={(e) =>
                              handleInteractiveRowKeyDown(e, () =>
                                onSelectEmployee(emp.employee_id, null)
                              )
                            }
                            className="group hover:bg-amber-50/30 transition-colors cursor-pointer"
                          >
                            {/* Sticky Left Employee Name Cell */}
                            <td className="sticky left-0 z-20 bg-white group-hover:bg-amber-50/60 py-1.5 px-2.5 border-r border-stone-200 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]">
                              <div className="flex items-center gap-1 min-w-0">
                                <span
                                  className="text-[11px] font-semibold text-stone-900 truncate"
                                  title={emp.name}
                                >
                                  {locale === 'hi' && emp.name_hi ? emp.name_hi : emp.name}
                                </span>
                                {isInactive && (
                                  <span className="text-[8px] px-1 rounded bg-stone-200 text-stone-600 font-bold shrink-0">
                                    {t('people.attendance.monthly.inactiveTag')}
                                  </span>
                                )}
                              </div>
                              <div className="text-[9.5px] text-stone-400 truncate leading-tight">
                                {getRoleSubLabel(emp)}
                              </div>
                            </td>

                            {/* Compact Status-Only Day Cells */}
                            {monthDates.map((d) => {
                              const cell = emp.days[d];
                              const code = classifyAttendanceCellCode(cell);
                              const style = CELL_STYLES[code];
                              const isWknd = isWeekendDate(d);
                              const isToday = d === todayStr;

                              return (
                                <td
                                  key={d}
                                  className={`p-0.5 text-center border-r border-stone-100/80 ${
                                    isToday
                                      ? 'bg-amber-50/60'
                                      : isWknd
                                      ? 'bg-stone-50/70'
                                      : ''
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onSelectEmployee(emp.employee_id, d);
                                    }}
                                    onMouseEnter={(e) => handleCellEnter(e, emp, d, cell, code)}
                                    onMouseLeave={() => setHovered(null)}
                                    title={formatCellTooltipTitle(emp, d, cell, code)}
                                    aria-label={formatCellTooltipTitle(emp, d, cell, code)}
                                    className={`relative w-full h-6 rounded-[4px] flex items-center justify-center text-[9px] font-bold leading-none transition-colors cursor-pointer ${style.bg} ${style.text}`}
                                  >
                                    {code === 'UNMARKED' ? '–' : style.label}
                                    {cell?.is_admin_override && (
                                      <span
                                        className="absolute bottom-[1px] left-[2px] w-1.5 h-1.5 rounded-full bg-amber-600 ring-1 ring-white"
                                        aria-hidden="true"
                                      />
                                    )}
                                    {cell && cell.issue_count > 0 && (
                                      <span
                                        className="absolute top-[1px] right-[1px] w-1.5 h-1.5 rounded-full bg-rose-600 ring-1 ring-white"
                                        aria-hidden="true"
                                      />
                                    )}
                                  </button>
                                </td>
                              );
                            })}

                            {/* Right Total Column */}
                            <td className="sticky right-0 z-10 bg-white group-hover:bg-amber-50/60 py-1.5 px-1 text-center font-mono text-[11px] font-bold text-stone-900 border-l border-stone-200 tabular-nums shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.06)]">
                              <div>{totals ? totals.effectiveDays.toFixed(1) : '0.0'}</div>
                            </td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Floating Hover Tooltip (Desktop) */}
          {hovered && (
            <div
              role="tooltip"
              style={{
                left: hovered.x,
                top: hovered.y,
                transform: hovered.y > 120 ? 'translateY(-100%)' : undefined,
              }}
              className="hidden lg:block fixed z-50 pointer-events-none w-[212px] rounded-xl border border-stone-700 bg-stone-900/95 text-white shadow-xl px-3 py-2 text-[11px] space-y-1"
            >
              <div className="font-bold truncate">{hovered.employeeName}</div>
              <div className="flex items-center justify-between text-stone-300">
                <span>{formatShortCalendarDate(hovered.date, shortLocale)}</span>
                <span className="font-bold text-white">
                  {hovered.code} ({Number(hovered.cell.shift_multiplier ?? 0).toFixed(1)}×)
                </span>
              </div>
              {(hovered.cell.punch_in || hovered.cell.punch_out) && (
                <div className="font-mono text-[10px] text-emerald-300">
                  {hovered.cell.punch_in || '—'} → {hovered.cell.punch_out || '—'}
                </div>
              )}
              {hovered.cell.working_hours && (
                <div className="text-[10px] text-stone-300">
                  {t('attendance.table.workingHours')}: {hovered.cell.working_hours}
                </div>
              )}
              {hovered.cell.is_admin_override && (
                <div className="text-[10px] text-amber-300 font-semibold">
                  ● {t('people.attendance.monthly.adminOverrideHint')}
                </div>
              )}
              {hovered.cell.issue_count > 0 && (
                <div className="text-[10px] text-rose-300 font-semibold">
                  ● {hovered.cell.issue_codes.map((c) => t(`people.attendance.issueBadges.${c}`)).join(', ')}
                </div>
              )}
            </div>
          )}

          {/* MOBILE MONTHLY EXPERIENCE (< lg) */}
          <div className="lg:hidden space-y-3">
            {/* Shared Compact Date Ruler Header */}
            <div className="bg-stone-100/90 border border-stone-200 rounded-xl px-3 py-2 flex items-center justify-between text-[10px] font-bold text-stone-600">
              <span>{t('people.attendance.monthly.tapRowHint')}</span>
              <div className="flex items-center gap-2 font-mono tabular-nums text-stone-500">
                {rulerMarks.map((mark) => (
                  <span key={mark}>{mark}</span>
                ))}
              </div>
            </div>

            {departmentGroups.map((group) => (
              <div
                key={group.key}
                className="bg-white rounded-2xl border border-stone-200 shadow-xs overflow-hidden"
              >
                <div className="px-3.5 py-2 bg-amber-50/70 border-b border-amber-200/80 flex items-center justify-between">
                  <span className="text-[11px] font-extrabold text-amber-950 uppercase tracking-wide">
                    {group.label}
                  </span>
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-200/70 text-amber-900 tabular-nums">
                    {group.headcount}
                  </span>
                </div>

                <div className="divide-y divide-stone-100">
                  {group.employees.map((emp) => {
                    const totals = totalsByEmpId.get(emp.employee_id);
                    const strip = buildEmployeeActivityStrip(emp, monthDates);
                    const isInactive = emp.employment_status !== 'Active';

                    return (
                      <button
                        key={emp.employee_id}
                        type="button"
                        onClick={() => onSelectEmployee(emp.employee_id, null)}
                        className="w-full text-left px-3.5 py-3 hover:bg-amber-50/40 active:bg-amber-50 transition-colors space-y-2 cursor-pointer"
                      >
                        <div className="flex items-start justify-between gap-2 min-w-0">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-xs font-bold text-stone-900 truncate">
                                {locale === 'hi' && emp.name_hi ? emp.name_hi : emp.name}
                              </span>
                              {isInactive && (
                                <span className="text-[9px] px-1 rounded bg-stone-200 text-stone-600 font-bold shrink-0">
                                  {t('people.attendance.monthly.inactiveTag')}
                                </span>
                              )}
                              {totals && totals.issueCount > 0 && (
                                <span
                                  className="w-2 h-2 rounded-full bg-rose-500 shrink-0"
                                  aria-label={t('people.attendance.monthly.legend.issueDot')}
                                />
                              )}
                              {totals && totals.overrideCount > 0 && (
                                <span
                                  className="w-2 h-2 rounded-full bg-amber-500 shrink-0"
                                  aria-label={t('people.attendance.monthly.legend.overrideDot')}
                                />
                              )}
                            </div>
                            <div className="text-[11px] text-stone-500 truncate">
                              {getRoleSubLabel(emp)}
                            </div>
                          </div>

                          <div className="shrink-0 flex items-center gap-1 text-[10px] font-bold tabular-nums">
                            <span className="px-2 py-0.5 rounded-full bg-stone-100 text-stone-800 border border-stone-200 whitespace-nowrap">
                              {totals
                                ? t('people.attendance.monthly.mobileTotalsPill', {
                                    p: totals.presentDays,
                                    hd: totals.halfDays,
                                    a: totals.absentDays,
                                  })
                                : '0 P'}
                            </span>
                            <ChevronRight className="h-3.5 w-3.5 text-stone-400" />
                          </div>
                        </div>

                        {/* 31-Day Miniature Color-Coded Activity Strip */}
                        <div className="space-y-1">
                          <div className="flex gap-[2px] w-full h-3 rounded overflow-hidden">
                            {strip.map((seg) => (
                              <span
                                key={seg.date}
                                className={`flex-1 min-w-0 h-full relative ${CELL_STYLES[seg.code].strip} ${
                                  seg.isWeekend && seg.code === 'UNMARKED' ? 'opacity-60' : ''
                                }`}
                              >
                                {seg.hasIssue && (
                                  <span className="absolute inset-x-0 top-0 h-[3px] bg-stone-900/70" />
                                )}
                              </span>
                            ))}
                          </div>
                          <div className="flex items-center justify-between text-[9px] font-mono text-stone-400 tabular-nums px-0.5">
                            <span>1</span>
                            <span>10</span>
                            <span>20</span>
                            <span>{monthDates.length}</span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}

            {/* Small Mobile Summary Footer */}
            <div className="flex items-center justify-between text-[11px] text-stone-600 bg-white border border-stone-200 rounded-xl px-3.5 py-2.5 tabular-nums">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <UserCheck className="h-3.5 w-3.5 text-emerald-600" />
                {t('people.attendance.monthly.staffCount', { count: monthSummary.staff })}
              </span>
              <span className="font-bold text-stone-900">
                {monthSummary.effective} {t('people.attendance.monthly.effectiveShort')}
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
