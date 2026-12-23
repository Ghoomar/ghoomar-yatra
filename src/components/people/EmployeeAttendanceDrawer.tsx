'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import {
  X,
  ChevronLeft,
  ChevronRight,
  Fingerprint,
  Edit2,
  Clock,
  AlertTriangle,
  Coffee,
  ShieldCheck,
  CalendarDays,
} from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { formatShortCalendarDate } from '@/lib/sales/petpooja-completeness';
import {
  buildMonthCalendarGrid,
  buildMonthDateList,
  classifyAttendanceCellCode,
  computeEmployeeMonthlyTotals,
  formatYearMonthLabel,
  getAdjacentEmployeeIds,
  getWeekdayHeaders,
  resolveEmployeeDepartmentLabel,
  shiftYearMonth,
  type MonthlyAttendanceDayCell,
  type MonthlyAttendanceEmployee,
  type MonthlyCellCode,
} from '@/lib/people/attendance-matrix';

interface EmployeeAttendanceDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  month: string;
  onMonthChange: (month: string) => void;
  employees: MonthlyAttendanceEmployee[];
  selectedEmployeeId: string | null;
  focusDate: string | null;
  onSelectEmployee: (employeeId: string, focusDate?: string | null) => void;
  isAdmin: boolean;
  onOpenReconcile: (
    employee: MonthlyAttendanceEmployee,
    date: string,
    cell: MonthlyAttendanceDayCell | undefined
  ) => void;
}

const CAL_CELL_CLASSES: Record<MonthlyCellCode, string> = {
  P: 'bg-emerald-100 text-emerald-900 border-emerald-200',
  '1.5P': 'bg-indigo-100 text-indigo-900 border-indigo-200',
  '2P': 'bg-purple-100 text-purple-900 border-purple-200',
  HD: 'bg-amber-100 text-amber-950 border-amber-300',
  A: 'bg-rose-100 text-rose-900 border-rose-200',
  ON_SHIFT: 'bg-sky-100 text-sky-900 border-sky-300',
  WO: 'bg-sky-50 text-sky-800 border-sky-200',
  L: 'bg-stone-200 text-stone-800 border-stone-300',
  UNMARKED: 'bg-white text-stone-400 border-stone-200',
};

export function EmployeeAttendanceDrawer({
  isOpen,
  onClose,
  month,
  onMonthChange,
  employees,
  selectedEmployeeId,
  focusDate,
  onSelectEmployee,
  isAdmin,
  onOpenReconcile,
}: EmployeeAttendanceDrawerProps) {
  const { t, locale } = useI18n();
  const shortLocale = locale === 'hi' ? 'hi' : 'en';
  const [activeDate, setActiveDate] = useState<string | null>(focusDate);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  useModalKeyboard(isOpen && Boolean(selectedEmployeeId), onClose);

  useEffect(() => {
    setActiveDate(focusDate);
  }, [focusDate, selectedEmployeeId, month]);

  const employee = useMemo(
    () => employees.find((e) => e.employee_id === selectedEmployeeId) || null,
    [employees, selectedEmployeeId]
  );

  const adjacent = useMemo(
    () => getAdjacentEmployeeIds(employees, selectedEmployeeId),
    [employees, selectedEmployeeId]
  );

  const monthDates = useMemo(() => buildMonthDateList(month), [month]);
  const calendarCells = useMemo(() => buildMonthCalendarGrid(month), [month]);
  const weekdayHeaders = useMemo(() => getWeekdayHeaders(shortLocale), [shortLocale]);

  const totals = useMemo(
    () => (employee ? computeEmployeeMonthlyTotals(employee, monthDates) : null),
    [employee, monthDates]
  );

  // Scroll focused day row into view inside the drawer
  useEffect(() => {
    if (!isOpen || !activeDate) return;
    const timer = setTimeout(() => {
      const el = document.getElementById(`emp-att-day-${activeDate}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 80);
    return () => clearTimeout(timer);
  }, [isOpen, activeDate, selectedEmployeeId, month]);

  if (!isOpen || !employee || !totals) return null;

  const deptLabel = resolveEmployeeDepartmentLabel(
    employee,
    shortLocale,
    t('people.employees.unassigned')
  );
  const roleLabel =
    (shortLocale === 'hi'
      ? employee.role_name_hi || employee.role_name
      : employee.role_name || employee.role_name_hi) || t('people.employees.staff');

  const handleSelectDate = (date: string) => {
    setActiveDate(date);
    const el = document.getElementById(`emp-att-day-${date}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        onClick={onClose}
        className="fixed inset-0 bg-stone-900/45 backdrop-blur-[1px]"
        aria-hidden="true"
      />

      {/* Drawer (Desktop right-side) / Full-screen sheet (Mobile) */}
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={t('people.attendance.drawer.ariaLabel', { name: getLocalizedMasterName(employee, locale) || employee.name })}
        className="relative z-10 w-full sm:max-w-xl bg-[#FAF7F2] h-full flex flex-col shadow-2xl border-l border-stone-200"
      >
        {/* Header */}
        <div className="bg-white border-b border-stone-200 px-4 py-3.5 space-y-3 shrink-0">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="text-base sm:text-lg font-bold text-stone-900 truncate">
                  {getLocalizedMasterName(employee, locale) || employee.name}
                </h2>
                {employee.petpooja_emp_id && (
                  <span className="font-mono text-[11px] font-semibold text-stone-500">
                    #{employee.petpooja_emp_id}
                  </span>
                )}
                {employee.employment_status !== 'Active' && (
                  <Badge className="bg-stone-200 text-stone-700 border-stone-300 text-[10px]">
                    {t('people.attendance.monthly.inactiveTag')}
                  </Badge>
                )}
              </div>
              <p className="text-xs text-stone-500 mt-0.5 truncate">
                {deptLabel} · {roleLabel}
              </p>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label={t('people.attendance.close')}
              className="p-2 -mr-1 rounded-xl text-stone-500 hover:text-stone-900 hover:bg-stone-100 cursor-pointer shrink-0"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Prev/Next Employee + Month Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!adjacent.prevId}
                onClick={() => adjacent.prevId && onSelectEmployee(adjacent.prevId, null)}
                className="h-7 px-2 text-[11px] gap-1"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                {t('people.attendance.drawer.prevEmployee')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!adjacent.nextId}
                onClick={() => adjacent.nextId && onSelectEmployee(adjacent.nextId, null)}
                className="h-7 px-2 text-[11px] gap-1"
              >
                {t('people.attendance.drawer.nextEmployee')}
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>

            <div className="flex items-center bg-stone-50 border border-stone-300 rounded-lg p-0.5">
              <button
                type="button"
                onClick={() => onMonthChange(shiftYearMonth(month, -1))}
                aria-label={t('people.attendance.monthly.prevMonth')}
                className="p-1 rounded hover:bg-stone-200/70 text-stone-700 cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="px-2 text-[11px] font-bold text-stone-900 whitespace-nowrap">
                {formatYearMonthLabel(month, shortLocale, true)}
              </span>
              <button
                type="button"
                onClick={() => onMonthChange(shiftYearMonth(month, 1))}
                aria-label={t('people.attendance.monthly.nextMonth')}
                className="p-1 rounded hover:bg-stone-200/70 text-stone-700 cursor-pointer"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Scrollable Body */}
        <div ref={scrollContainerRef} className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Monthly Totals Strip */}
          <div className="grid grid-cols-4 gap-2">
            <div className="bg-white rounded-xl border border-emerald-200 p-2.5 text-center">
              <div className="text-[10px] font-semibold text-emerald-700">
                {t('people.attendance.drawer.presentLabel')}
              </div>
              <div className="text-lg font-bold text-emerald-900 tabular-nums">
                {totals.presentDays}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-amber-200 p-2.5 text-center">
              <div className="text-[10px] font-semibold text-amber-700">
                {t('people.attendance.drawer.halfDayLabel')}
              </div>
              <div className="text-lg font-bold text-amber-900 tabular-nums">
                {totals.halfDays}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-rose-200 p-2.5 text-center">
              <div className="text-[10px] font-semibold text-rose-700">
                {t('people.attendance.drawer.absentLabel')}
              </div>
              <div className="text-lg font-bold text-rose-900 tabular-nums">
                {totals.absentDays}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-purple-200 p-2.5 text-center">
              <div className="text-[10px] font-semibold text-purple-700">
                {t('people.attendance.drawer.effectiveLabel')}
              </div>
              <div className="text-lg font-bold text-purple-900 font-mono tabular-nums">
                {totals.effectiveDays.toFixed(1)}
              </div>
            </div>
          </div>

          {/* Complete 7-Column Calendar */}
          <div className="bg-white rounded-2xl border border-stone-200 p-3 shadow-2xs space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-stone-800 flex items-center gap-1.5">
                <CalendarDays className="h-3.5 w-3.5 text-amber-600" />
                {formatYearMonthLabel(month, shortLocale)}
              </h3>
              {totals.issueCount > 0 && (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded-full">
                  <AlertTriangle className="h-3 w-3" />
                  {t('people.attendance.monthly.flaggedDays', { count: totals.issueCount })}
                </span>
              )}
            </div>

            <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-bold text-stone-500">
              {weekdayHeaders.map((w, i) => (
                <div key={`${w}-${i}`} className="py-1">
                  {w}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1">
              {calendarCells.map((slot, idx) => {
                if (!slot.date) {
                  return <div key={`blank-${idx}`} className="h-11" />;
                }
                const cell = employee.days[slot.date];
                const code = classifyAttendanceCellCode(cell);
                const isSelected = activeDate === slot.date;

                return (
                  <button
                    key={slot.date}
                    type="button"
                    onClick={() => handleSelectDate(slot.date!)}
                    className={`relative h-11 rounded-lg border flex flex-col items-center justify-center transition-all cursor-pointer ${CAL_CELL_CLASSES[code]} ${
                      isSelected ? 'ring-2 ring-amber-600 ring-offset-1 z-10' : ''
                    }`}
                  >
                    <span className="text-[11px] font-bold leading-none tabular-nums">
                      {slot.day}
                    </span>
                    <span className="text-[9px] font-bold leading-tight opacity-85 mt-0.5">
                      {code === 'UNMARKED' ? '–' : code}
                    </span>
                    {cell?.is_admin_override && (
                      <span
                        className="absolute bottom-1 left-1 w-1.5 h-1.5 rounded-full bg-amber-600 ring-1 ring-white"
                        aria-hidden="true"
                      />
                    )}
                    {cell && cell.issue_count > 0 && (
                      <span
                        className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-rose-600 ring-1 ring-white"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Daily Breakdown List */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold text-stone-700 px-0.5">
              {t('people.attendance.drawer.dailyBreakdownTitle')}
            </h3>

            <div className="space-y-2">
              {monthDates.map((d) => {
                const cell = employee.days[d];
                const code = classifyAttendanceCellCode(cell);
                const isSelected = activeDate === d;
                const isOverridden = Boolean(cell?.is_admin_override);

                return (
                  <div
                    key={d}
                    id={`emp-att-day-${d}`}
                    className={`rounded-xl border bg-white p-3 transition-colors space-y-2 ${
                      isSelected
                        ? 'border-amber-500 ring-1 ring-amber-400 bg-amber-50/30'
                        : 'border-stone-200'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span className="text-xs font-bold text-stone-900 whitespace-nowrap">
                          {formatShortCalendarDate(d, shortLocale)}
                        </span>
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${CAL_CELL_CLASSES[code]}`}
                        >
                          {code === 'UNMARKED'
                            ? t('people.attendance.monthly.legend.unmarked')
                            : `${code} · ${Number(cell?.shift_multiplier ?? 0).toFixed(1)}×`}
                        </span>
                        {isOverridden && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold">
                            <ShieldCheck className="h-2.5 w-2.5" />
                            {t('people.attendance.drawer.overrideBadge')}
                          </span>
                        )}
                        {cell &&
                          cell.issue_codes.map((issueCode) => (
                            <span
                              key={issueCode}
                              className="inline-flex items-center px-1.5 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 text-[10px] font-semibold"
                            >
                              {t(`people.attendance.issueBadges.${issueCode}`)}
                            </span>
                          ))}
                      </div>

                      {isAdmin && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => onOpenReconcile(employee, d, cell)}
                          className="h-7 px-2 text-[10px] gap-1 shrink-0"
                        >
                          <Edit2 className="h-3 w-3" />
                          {t('people.attendance.drawer.editReconcileShort')}
                        </Button>
                      )}
                    </div>

                    {cell ? (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-stone-600">
                        <span className="inline-flex items-center gap-1 font-mono text-stone-800">
                          <Clock className="h-3 w-3 text-stone-400" />
                          {cell.punch_in || '—'} → {cell.punch_out || '—'}
                        </span>
                        {cell.working_hours && (
                          <span className="font-mono font-semibold text-stone-900">
                            {cell.working_hours}
                          </span>
                        )}
                        {cell.break_hours && (
                          <span className="inline-flex items-center gap-1 font-mono text-stone-500">
                            <Coffee className="h-3 w-3 text-stone-400" />
                            {cell.break_hours}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 text-[10px] text-stone-500 ml-auto">
                          <Fingerprint className="h-3 w-3 text-emerald-600" />
                          {cell.source_display_mode === 'biometric_adjusted'
                            ? t('people.attendance.sourceBiometricAdjusted')
                            : cell.source_display_mode === 'admin_manual'
                            ? t('people.attendance.sourceAdminManual')
                            : cell.source_display_mode === 'petpooja_biometric'
                            ? t('people.attendance.sourceBiometric')
                            : t('people.attendance.sourceUnrecorded')}
                        </span>
                      </div>
                    ) : (
                      <div className="text-[11px] text-stone-400">
                        {t('people.attendance.drawer.noRecordForDay')}
                      </div>
                    )}

                    {cell?.override_reason && (
                      <div className="text-[10px] text-amber-900 bg-amber-50/70 rounded-lg px-2 py-1 border border-amber-200/70">
                        <strong>{t('people.attendance.overrideReasonLabel')}:</strong>{' '}
                        {cell.override_reason}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
