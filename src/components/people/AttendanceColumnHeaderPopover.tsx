'use client';

import React, { useEffect, useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Filter,
  RotateCcw,
} from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import {
  isColumnFilterActive,
  type AttendanceColumnFilters,
  type AttendanceColumnKey,
  type AttendanceSortState,
  type BreakHoursBucket,
  type PresenceFilterMode,
  type SortDirection,
  type StaffFlagMode,
  type TimingBucket,
  type WorkingHoursBucket,
} from '@/lib/attendance/table-filters';

export interface AttendanceColumnOptionItem {
  value: string;
  label: string;
}

interface AttendanceColumnHeaderProps {
  columnKey: AttendanceColumnKey;
  label: string;
  align?: 'left' | 'center' | 'right';
  popoverAlign?: 'left' | 'right';
  className?: string;
  sort: AttendanceSortState | null;
  onToggleSort: (key: AttendanceColumnKey, explicitDir?: SortDirection | null) => void;
  filters: AttendanceColumnFilters;
  onUpdateFilters: (updater: (prev: AttendanceColumnFilters) => AttendanceColumnFilters) => void;
  isOpen: boolean;
  onOpenChange: (openKey: AttendanceColumnKey | null) => void;
  departmentOptions: AttendanceColumnOptionItem[];
  shiftOptions: AttendanceColumnOptionItem[];
  statusOptions: AttendanceColumnOptionItem[];
  multiplierOptions: AttendanceColumnOptionItem[];
  sourceOptions: AttendanceColumnOptionItem[];
}

function toggleArrayItem<T>(arr: T[], item: T): T[] {
  return arr.includes(item) ? arr.filter((x) => x !== item) : [...arr, item];
}

export function AttendanceColumnHeader({
  columnKey,
  label,
  align = 'left',
  popoverAlign = 'left',
  className = '',
  sort,
  onToggleSort,
  filters,
  onUpdateFilters,
  isOpen,
  onOpenChange,
  departmentOptions,
  shiftOptions,
  statusOptions,
  multiplierOptions,
  sourceOptions,
}: AttendanceColumnHeaderProps) {
  const { t } = useI18n();
  const wrapperRef = useRef<HTMLTableCellElement>(null);

  useModalKeyboard(isOpen, () => onOpenChange(null));

  useEffect(() => {
    if (!isOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        onOpenChange(null);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, [isOpen, onOpenChange]);

  const isSortedAsc = sort?.key === columnKey && sort.dir === 'asc';
  const isSortedDesc = sort?.key === columnKey && sort.dir === 'desc';
  const isFiltered = isColumnFilterActive(filters, columnKey);

  const handleResetColumn = () => {
    if (sort?.key === columnKey) {
      onToggleSort(columnKey, null);
    }
    onUpdateFilters((prev) => {
      const next = { ...prev };
      switch (columnKey) {
        case 'petpoojaId':
          next.petpoojaIdQuery = '';
          next.petpoojaIdMode = 'all';
          break;
        case 'staffMember':
          next.staffQuery = '';
          next.staffFlag = 'all';
          break;
        case 'deptRole':
          next.departments = [];
          break;
        case 'shiftTiming':
          next.shifts = [];
          next.timingBuckets = [];
          break;
        case 'status':
          next.statuses = [];
          break;
        case 'punchIn':
          next.punchInMode = 'all';
          break;
        case 'punchOut':
          next.punchOutMode = 'all';
          break;
        case 'workingHours':
          next.workingHoursBucket = 'all';
          break;
        case 'breakHours':
          next.breakHoursBucket = 'all';
          break;
        case 'attendance':
          next.multipliers = [];
          break;
        case 'source':
          next.sources = [];
          break;
      }
      return next;
    });
  };

  const renderChecklist = (
    items: AttendanceColumnOptionItem[],
    selected: string[],
    onToggle: (val: string) => void
  ) => (
    <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
      {items.map((opt) => {
        const checked = selected.includes(opt.value);
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onToggle(opt.value)}
            className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left text-[11px] font-medium transition-colors cursor-pointer ${
              checked
                ? 'bg-amber-50 text-amber-950 font-semibold'
                : 'text-stone-700 hover:bg-stone-100'
            }`}
          >
            <span
              className={`h-3.5 w-3.5 rounded border flex items-center justify-center shrink-0 ${
                checked
                  ? 'bg-amber-600 border-amber-600 text-white'
                  : 'border-stone-300 bg-white'
              }`}
            >
              {checked && <Check className="h-2.5 w-2.5" />}
            </span>
            <span className="truncate">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );

  const renderModeChips = <T extends string>(
    options: Array<{ value: T; label: string }>,
    current: T,
    onSelect: (v: T) => void
  ) => (
    <div className="flex flex-wrap gap-1.5">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onSelect(opt.value)}
          className={`px-2 py-1 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
            current === opt.value
              ? 'bg-amber-600 border-amber-600 text-white'
              : 'bg-white border-stone-200 text-stone-700 hover:bg-stone-100'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );

  const justifyClass =
    align === 'right'
      ? 'justify-end'
      : align === 'center'
      ? 'justify-center'
      : 'justify-start';

  return (
    <th
      ref={wrapperRef}
      scope="col"
      className={`relative py-2.5 px-2 select-none whitespace-nowrap ${className}`}
    >
      <div className={`flex items-center gap-1 ${justifyClass}`}>
        <button
          type="button"
          onClick={() => onToggleSort(columnKey)}
          className={`inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs font-semibold transition-colors cursor-pointer ${
            isSortedAsc || isSortedDesc
              ? 'text-amber-800 bg-amber-50'
              : 'text-stone-600 hover:text-stone-900 hover:bg-stone-100'
          }`}
        >
          <span>{label}</span>
          {isSortedAsc ? (
            <ArrowUp className="h-3 w-3 text-amber-700 shrink-0" />
          ) : isSortedDesc ? (
            <ArrowDown className="h-3 w-3 text-amber-700 shrink-0" />
          ) : (
            <ArrowUpDown className="h-3 w-3 text-stone-400 shrink-0" />
          )}
        </button>

        <button
          type="button"
          onClick={() => onOpenChange(isOpen ? null : columnKey)}
          aria-expanded={isOpen}
          aria-label={t('people.attendance.tableFilters.filterColTooltip', { col: label })}
          title={t('people.attendance.tableFilters.filterColTooltip', { col: label })}
          className={`relative p-1 rounded transition-colors cursor-pointer ${
            isOpen || isFiltered
              ? 'bg-amber-100 text-amber-800'
              : 'text-stone-400 hover:text-stone-700 hover:bg-stone-100'
          }`}
        >
          <Filter className="h-3 w-3" />
          {isFiltered && (
            <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-amber-600 ring-1 ring-white" />
          )}
        </button>
      </div>

      {isOpen && (
        <div
          role="dialog"
          aria-label={label}
          className={`absolute top-full mt-1 z-40 w-60 rounded-xl border border-stone-200 bg-white shadow-lg p-3 space-y-2.5 text-left font-normal ${
            popoverAlign === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {/* Header & Reset */}
          <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-stone-100">
            <span className="text-[11px] font-bold text-stone-900 truncate">{label}</span>
            {(isFiltered || isSortedAsc || isSortedDesc) && (
              <button
                type="button"
                onClick={handleResetColumn}
                className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 hover:text-amber-900 cursor-pointer"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                {t('people.attendance.tableFilters.clearColFilter')}
              </button>
            )}
          </div>

          {/* Sort Strip */}
          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              onClick={() => onToggleSort(columnKey, 'asc')}
              className={`inline-flex items-center justify-center gap-1 py-1 px-1.5 rounded-lg border text-[10px] font-semibold cursor-pointer ${
                isSortedAsc
                  ? 'bg-amber-600 border-amber-600 text-white'
                  : 'bg-stone-50 border-stone-200 text-stone-700 hover:bg-stone-100'
              }`}
            >
              <ArrowUp className="h-2.5 w-2.5" />
              {t('people.attendance.tableFilters.sortAsc')}
            </button>
            <button
              type="button"
              onClick={() => onToggleSort(columnKey, 'desc')}
              className={`inline-flex items-center justify-center gap-1 py-1 px-1.5 rounded-lg border text-[10px] font-semibold cursor-pointer ${
                isSortedDesc
                  ? 'bg-amber-600 border-amber-600 text-white'
                  : 'bg-stone-50 border-stone-200 text-stone-700 hover:bg-stone-100'
              }`}
            >
              <ArrowDown className="h-2.5 w-2.5" />
              {t('people.attendance.tableFilters.sortDesc')}
            </button>
            <button
              type="button"
              onClick={() => onToggleSort(columnKey, null)}
              className={`inline-flex items-center justify-center py-1 px-1.5 rounded-lg border text-[10px] font-semibold cursor-pointer ${
                !isSortedAsc && !isSortedDesc
                  ? 'bg-stone-800 border-stone-800 text-white'
                  : 'bg-stone-50 border-stone-200 text-stone-600 hover:bg-stone-100'
              }`}
            >
              {t('people.attendance.tableFilters.clearSort')}
            </button>
          </div>

          {/* Column-specific Filter Body */}
          {columnKey === 'petpoojaId' && (
            <div className="space-y-2 pt-1 border-t border-stone-100">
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
                autoFocus
                value={filters.petpoojaIdQuery}
                onChange={(e) =>
                  onUpdateFilters((prev) => ({ ...prev, petpoojaIdQuery: e.target.value }))
                }
                placeholder={t('people.attendance.tableFilters.searchPlaceholder')}
                className="w-full h-8 rounded-lg border border-stone-300 px-2.5 text-xs text-stone-900 focus:outline-none focus:border-amber-500"
              />
              {renderModeChips<PresenceFilterMode>(
                [
                  { value: 'all', label: t('people.attendance.tableFilters.all') },
                  { value: 'has', label: t('people.attendance.tableFilters.idHas') },
                  { value: 'missing', label: t('people.attendance.tableFilters.idMissing') },
                ],
                filters.petpoojaIdMode,
                (v) => onUpdateFilters((prev) => ({ ...prev, petpoojaIdMode: v }))
              )}
            </div>
          )}

          {columnKey === 'staffMember' && (
            <div className="space-y-2 pt-1 border-t border-stone-100">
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
                autoFocus
                value={filters.staffQuery}
                onChange={(e) =>
                  onUpdateFilters((prev) => ({ ...prev, staffQuery: e.target.value }))
                }
                placeholder={t('people.attendance.tableFilters.searchPlaceholder')}
                className="w-full h-8 rounded-lg border border-stone-300 px-2.5 text-xs text-stone-900 focus:outline-none focus:border-amber-500"
              />
              {renderModeChips<StaffFlagMode>(
                [
                  { value: 'all', label: t('people.attendance.tableFilters.all') },
                  { value: 'issues', label: t('people.attendance.tableFilters.flagIssues') },
                  { value: 'overridden', label: t('people.attendance.tableFilters.flagOverridden') },
                ],
                filters.staffFlag,
                (v) => onUpdateFilters((prev) => ({ ...prev, staffFlag: v }))
              )}
            </div>
          )}

          {columnKey === 'deptRole' && (
            <div className="space-y-1.5 pt-1 border-t border-stone-100">
              <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                {t('people.attendance.tableFilters.departmentsLabel')}
              </div>
              {renderChecklist(departmentOptions, filters.departments, (val) =>
                onUpdateFilters((prev) => ({
                  ...prev,
                  departments: toggleArrayItem(prev.departments, val),
                }))
              )}
            </div>
          )}

          {columnKey === 'shiftTiming' && (
            <div className="space-y-2 pt-1 border-t border-stone-100">
              <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                {t('people.attendance.tableFilters.shiftsLabel')}
              </div>
              {renderChecklist(shiftOptions, filters.shifts, (val) =>
                onUpdateFilters((prev) => ({
                  ...prev,
                  shifts: toggleArrayItem(prev.shifts, val),
                }))
              )}
              <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400 pt-1">
                {t('people.attendance.tableFilters.timingLabel')}
              </div>
              <div className="flex flex-wrap gap-1">
                {(['early', 'ontime', 'late'] as TimingBucket[]).map((tb) => {
                  const active = filters.timingBuckets.includes(tb);
                  return (
                    <button
                      key={tb}
                      type="button"
                      onClick={() =>
                        onUpdateFilters((prev) => ({
                          ...prev,
                          timingBuckets: toggleArrayItem(prev.timingBuckets, tb),
                        }))
                      }
                      className={`px-2 py-1 rounded-lg border text-[10px] font-semibold cursor-pointer ${
                        active
                          ? 'bg-amber-600 border-amber-600 text-white'
                          : 'bg-white border-stone-200 text-stone-700 hover:bg-stone-100'
                      }`}
                    >
                      {tb === 'early'
                        ? t('people.attendance.tableFilters.early')
                        : tb === 'ontime'
                        ? t('people.attendance.tableFilters.onTime')
                        : t('people.attendance.tableFilters.late')}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {columnKey === 'status' && (
            <div className="space-y-1.5 pt-1 border-t border-stone-100">
              <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                {t('people.attendance.tableFilters.statusesLabel')}
              </div>
              {renderChecklist(statusOptions, filters.statuses, (val) =>
                onUpdateFilters((prev) => ({
                  ...prev,
                  statuses: toggleArrayItem(prev.statuses, val),
                }))
              )}
            </div>
          )}

          {columnKey === 'punchIn' && (
            <div className="pt-1 border-t border-stone-100">
              {renderModeChips<PresenceFilterMode>(
                [
                  { value: 'all', label: t('people.attendance.tableFilters.all') },
                  { value: 'has', label: t('people.attendance.tableFilters.hasValue') },
                  { value: 'missing', label: t('people.attendance.tableFilters.missingValue') },
                ],
                filters.punchInMode,
                (v) => onUpdateFilters((prev) => ({ ...prev, punchInMode: v }))
              )}
            </div>
          )}

          {columnKey === 'punchOut' && (
            <div className="pt-1 border-t border-stone-100">
              {renderModeChips<PresenceFilterMode>(
                [
                  { value: 'all', label: t('people.attendance.tableFilters.all') },
                  { value: 'has', label: t('people.attendance.tableFilters.hasValue') },
                  { value: 'missing', label: t('people.attendance.tableFilters.missingValue') },
                ],
                filters.punchOutMode,
                (v) => onUpdateFilters((prev) => ({ ...prev, punchOutMode: v }))
              )}
            </div>
          )}

          {columnKey === 'workingHours' && (
            <div className="pt-1 border-t border-stone-100">
              {renderModeChips<WorkingHoursBucket>(
                [
                  { value: 'all', label: t('people.attendance.tableFilters.all') },
                  { value: 'ge8', label: t('people.attendance.tableFilters.workGe8') },
                  { value: '4to8', label: t('people.attendance.tableFilters.work4to8') },
                  { value: 'lt4', label: t('people.attendance.tableFilters.workLt4') },
                  { value: 'missing', label: t('people.attendance.tableFilters.missingValue') },
                ],
                filters.workingHoursBucket,
                (v) => onUpdateFilters((prev) => ({ ...prev, workingHoursBucket: v }))
              )}
            </div>
          )}

          {columnKey === 'breakHours' && (
            <div className="pt-1 border-t border-stone-100">
              {renderModeChips<BreakHoursBucket>(
                [
                  { value: 'all', label: t('people.attendance.tableFilters.all') },
                  { value: 'has', label: t('people.attendance.tableFilters.breakHas') },
                  { value: 'none', label: t('people.attendance.tableFilters.breakNone') },
                  { value: 'gt2', label: t('people.attendance.tableFilters.breakGt2') },
                ],
                filters.breakHoursBucket,
                (v) => onUpdateFilters((prev) => ({ ...prev, breakHoursBucket: v }))
              )}
            </div>
          )}

          {columnKey === 'attendance' && (
            <div className="space-y-1.5 pt-1 border-t border-stone-100">
              <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                {t('people.attendance.tableFilters.multipliersLabel')}
              </div>
              {renderChecklist(multiplierOptions, filters.multipliers, (val) =>
                onUpdateFilters((prev) => ({
                  ...prev,
                  multipliers: toggleArrayItem(prev.multipliers, val),
                }))
              )}
            </div>
          )}

          {columnKey === 'source' && (
            <div className="space-y-1.5 pt-1 border-t border-stone-100">
              <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400">
                {t('people.attendance.tableFilters.sourcesLabel')}
              </div>
              {renderChecklist(sourceOptions, filters.sources, (val) =>
                onUpdateFilters((prev) => ({
                  ...prev,
                  sources: toggleArrayItem(prev.sources, val),
                }))
              )}
            </div>
          )}
        </div>
      )}
    </th>
  );
}
