'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { DatePicker } from '@/components/ui/DatePicker';
import { Badge } from '@/components/ui/Badge';
import {
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  RefreshCw,
  X,
  History,
  ChevronLeft,
  ChevronRight,
  Search,
  Fingerprint,
  Info,
  Clock,
  ShieldCheck,
  Edit2,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  RotateCcw,
} from 'lucide-react';
import { getTodayBusinessDate } from '@/lib/utils';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { AttendanceImportBatch } from '@/lib/types/database';
import { useAppRole } from '@/components/layout/AppShell';
import { PunchReconciliationModal } from '@/components/people/PunchReconciliationModal';
import type { AttendanceRowForOverride } from '@/components/people/AttendanceOverrideModal';
import { ShiftConfigDrawer } from '@/components/people/ShiftConfigDrawer';
import {
  AttendanceColumnHeader,
  type AttendanceColumnOptionItem,
} from '@/components/people/AttendanceColumnHeaderPopover';
import {
  countActiveColumnFilters,
  createEmptyAttendanceColumnFilters,
  filterAndSortAttendanceRows,
  normalizeAttendanceSourceBucket,
  type AttendanceColumnFilters,
  type AttendanceColumnKey,
  type AttendanceSortState,
  type SortDirection,
} from '@/lib/attendance/table-filters';
import { handleTabListKeyDown, handleInteractiveRowKeyDown } from '@/hooks/useListKeyboardNav';

interface AttendanceReviewRow extends AttendanceRowForOverride {
  department?: any;
  role?: any;
  designation?: string | null;
  shift_multiplier: number;
  break_hours: string | null;
  overtime_hours: number;
  source: string;
  source_display_mode?: 'petpooja_biometric' | 'biometric_adjusted' | 'admin_manual' | 'unrecorded';
  notes: string | null;
  shift_id?: string | null;
  assigned_shift_id?: string | null;
  shift_name?: string | null;
  shift_name_hi?: string | null;
  scheduled_start_time?: string | null;
  arrival_delta_minutes?: number | null;
  is_attendance_exempt?: boolean;
  ignore_break_gap?: boolean;
  punch_summary?: {
    activeCount: number;
    ignoredCount: number;
    deletedCount: number;
    hasBiometricPunches: boolean;
    previewTimes: string[];
    issues: any[];
    issueCodes: string[];
    issueCount: number;
  };
}

interface ShiftMonitoringDailyRow {
  business_date: string;
  status: string;
  shift_multiplier?: number | null;
  scheduled_start_time?: string | null;
  punch_in?: string | null;
  punch_out?: string | null;
  arrival_delta_minutes?: number | null;
  is_admin_override?: boolean;
}

interface ShiftMonitoringEmployeeRow {
  employee_id: string;
  employee_name: string;
  name?: string;
  petpooja_emp_id?: number | null;
  department_name?: string | null;
  department_name_hi?: string | null;
  shift_name?: string | null;
  shift_name_hi?: string | null;
  scheduled_start_time?: string | null;
  days_tracked: number;
  avg_delta_minutes: number | null;
  early_count: number;
  on_time_count: number;
  late_count: number;
  history?: ShiftMonitoringDailyRow[];
  logs?: ShiftMonitoringDailyRow[];
  daily_logs?: ShiftMonitoringDailyRow[];
}

export default function BiometricAttendancePage() {
  const { t, locale } = useI18n();
  const { role } = useAppRole();
  const isAdmin = role === 'Admin';

  const [activeView, setActiveView] = useState<'daily' | 'monitoring'>('daily');
  const [businessDate, setBusinessDate] = useState<string>(() => getTodayBusinessDate());

  // Daily Attendance states
  const [rows, setRows] = useState<AttendanceReviewRow[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [currentBatch, setCurrentBatch] = useState<AttendanceImportBatch | null>(null);
  const [stats, setStats] = useState({
    totalEmployees: 0,
    reportedCount: 0,
    fdCount: 0,
    hdCount: 0,
    absentCount: 0,
    totalMultiplier: 0,
    attentionCount: 0,
  });

  // UI / Filter states
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ATTENTION' | 'FD' | 'HD' | 'Absent'>('ALL');
  const [colFilters, setColFilters] = useState<AttendanceColumnFilters>(() =>
    createEmptyAttendanceColumnFilters()
  );
  const [sortState, setSortState] = useState<AttendanceSortState | null>(null);
  const [openFilterCol, setOpenFilterCol] = useState<AttendanceColumnKey | null>(null);
  const [expandedOriginalId, setExpandedOriginalId] = useState<string | null>(null);

  // Admin Override & Shift Config states
  const [overrideRow, setOverrideRow] = useState<AttendanceReviewRow | null>(null);
  const [shiftDrawerOpen, setShiftDrawerOpen] = useState<boolean>(false);

  // Shift Monitoring states
  const [monFromDate, setMonFromDate] = useState<string>(() => {
    const today = getTodayBusinessDate();
    return `${today.slice(0, 7)}-01`;
  });
  const [monToDate, setMonToDate] = useState<string>(() => getTodayBusinessDate());
  const [monRows, setMonRows] = useState<ShiftMonitoringEmployeeRow[]>([]);
  const [monLoading, setMonLoading] = useState<boolean>(false);
  const [monSearch, setMonSearch] = useState<string>('');
  const [expandedMonEmpId, setExpandedMonEmpId] = useState<string | null>(null);

  const [message, setMessage] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);

  // 1. Fetch attendance review data for selected date
  const loadDailyAttendance = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/people/attendance?business_date=${encodeURIComponent(businessDate)}&date=${encodeURIComponent(businessDate)}`,
        { cache: 'no-store' }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load attendance.');

      const visibleRows = (data.rows || []).filter((r: AttendanceReviewRow) => !r.is_attendance_exempt);
      setRows(visibleRows);
      setCurrentBatch(data.batch || null);
      if (data.stats) {
        setStats(data.stats);
      }
    } catch (err: any) {
      console.error(err);
      setMessage({ type: 'error', text: t('attendance.messages.loadFailed') });
    } finally {
      setLoading(false);
    }
  }, [businessDate, t]);

  // 2. Fetch shift monitoring report
  const loadShiftMonitoring = useCallback(async () => {
    setMonLoading(true);
    try {
      const params = new URLSearchParams({
        from: monFromDate,
        to: monToDate,
        start_date: monFromDate,
        end_date: monToDate,
      });
      const res = await fetch(`/api/people/attendance/shift-monitoring?${params.toString()}`, {
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Failed to load shift monitoring.');

      const list: ShiftMonitoringEmployeeRow[] = Array.isArray(data.employees)
        ? data.employees
        : Array.isArray(data.rows)
        ? data.rows
        : [];
      setMonRows(list);
    } catch (err: any) {
      console.error(err);
      setMessage({
        type: 'error',
        text: t('people.attendance.shiftMonitoring.loadFailed', { error: err.message || '' }),
      });
    } finally {
      setMonLoading(false);
    }
  }, [monFromDate, monToDate, t]);

  useEffect(() => {
    loadDailyAttendance();
  }, [loadDailyAttendance]);

  useEffect(() => {
    if (activeView === 'monitoring') {
      loadShiftMonitoring();
    }
  }, [activeView, loadShiftMonitoring]);

  // Date navigation helpers
  const handlePrevDay = () => {
    const [y, m, d] = businessDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d - 1));
    setBusinessDate(dt.toISOString().substring(0, 10));
  };

  const handleNextDay = () => {
    const [y, m, d] = businessDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + 1));
    setBusinessDate(dt.toISOString().substring(0, 10));
  };

  const renderDeltaBadge = (delta: number | null | undefined) => {
    if (delta === null || delta === undefined || Number.isNaN(Number(delta))) {
      return <span className="text-[11px] text-stone-400">—</span>;
    }
    const mins = Math.round(Number(delta));
    if (mins < 0) {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap">
          {t('people.attendance.earlyLabel', { mins: Math.abs(mins) })}
        </span>
      );
    }
    if (mins > 0) {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 whitespace-nowrap">
          {t('people.attendance.lateLabel', { mins })}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-stone-100 text-stone-700 border border-stone-200 whitespace-nowrap">
        {t('people.attendance.onTimeLabel')}
      </span>
    );
  };

  const renderStatusBadge = (statusVal: string, shiftMultiplier?: number | null) => {
    const isDoubleShift =
      statusVal === '2P' ||
      ((statusVal === 'FD' || statusVal === 'Present') && Number(shiftMultiplier) >= 2);
    const isFD = statusVal === 'FD' || statusVal === 'Present' || isDoubleShift;
    const isHD = statusVal === 'HD' || statusVal === 'Half Day';
    if (isDoubleShift) {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-purple-100 text-purple-800 border border-purple-200">
          2P
        </span>
      );
    }
    if (isFD) {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
          FD
        </span>
      );
    }
    if (isHD) {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
          HD
        </span>
      );
    }
    if (statusVal === 'Weekly Off') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-50 text-sky-700 border border-sky-200">
          {t('people.attendance.overrideModal.statuses.Weekly Off')}
        </span>
      );
    }
    if (statusVal === 'Leave') {
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-stone-100 text-stone-700 border border-stone-200">
          {t('people.attendance.overrideModal.statuses.Leave')}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
        {t('attendance.statusOptions.absent')}
      </span>
    );
  };

  const getDepartmentLabel = useCallback(
    (r: AttendanceReviewRow) =>
      getLocalizedMasterName(r.department, locale) || t('people.employees.unassigned'),
    [locale, t]
  );

  const getRoleLabel = useCallback(
    (r: AttendanceReviewRow) =>
      getLocalizedMasterName(r.role, locale) || r.designation || t('people.employees.staff'),
    [locale, t]
  );

  const getShiftLabel = useCallback(
    (r: AttendanceReviewRow) =>
      (locale === 'hi' ? r.shift_name_hi || r.shift_name : r.shift_name) || '',
    [locale]
  );

  const getSourceLabel = useCallback(
    (r: AttendanceReviewRow) => {
      const bucket = normalizeAttendanceSourceBucket(r);
      if (bucket === 'biometric_adjusted') return t('people.attendance.sourceBiometricAdjusted');
      if (bucket === 'admin_manual') return t('people.attendance.sourceAdminManual');
      if (bucket === 'petpooja_biometric') return t('people.attendance.sourceBiometric');
      if (bucket === 'unrecorded') return t('people.attendance.sourceUnrecorded');
      return t('people.attendance.sourceLegacyManual');
    },
    [t]
  );

  const departmentOptions = useMemo<AttendanceColumnOptionItem[]>(() => {
    const uniq = new Set<string>();
    for (const r of rows) uniq.add(getDepartmentLabel(r));
    return Array.from(uniq)
      .sort((a, b) => a.localeCompare(b))
      .map((val) => ({ value: val, label: val }));
  }, [rows, getDepartmentLabel]);

  const shiftOptions = useMemo<AttendanceColumnOptionItem[]>(() => {
    const uniq = new Map<string, string>();
    for (const r of rows) {
      const lbl = getShiftLabel(r);
      if (lbl) uniq.set(lbl, lbl);
      else uniq.set('__NONE__', t('people.attendance.tableFilters.noShift'));
    }
    return Array.from(uniq.entries())
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([value, label]) => ({ value, label }));
  }, [rows, getShiftLabel, t]);

  const statusOptions = useMemo<AttendanceColumnOptionItem[]>(
    () => [
      { value: 'FD', label: 'FD' },
      { value: 'HD', label: 'HD' },
      { value: '2P', label: '2P' },
      { value: 'Absent', label: t('attendance.statusOptions.absent') },
      { value: 'Weekly Off', label: t('people.attendance.overrideModal.statuses.Weekly Off') },
      { value: 'Leave', label: t('people.attendance.overrideModal.statuses.Leave') },
    ],
    [t]
  );

  const multiplierOptions = useMemo<AttendanceColumnOptionItem[]>(() => {
    const uniq = new Set<string>();
    for (const r of rows) uniq.add(Number(r.shift_multiplier || 0).toFixed(1));
    return Array.from(uniq)
      .sort((a, b) => Number(b) - Number(a))
      .map((v) => ({ value: v, label: `${v}×` }));
  }, [rows]);

  const sourceOptions = useMemo<AttendanceColumnOptionItem[]>(
    () => [
      { value: 'petpooja_biometric', label: t('people.attendance.sourceBiometric') },
      { value: 'biometric_adjusted', label: t('people.attendance.sourceBiometricAdjusted') },
      { value: 'admin_manual', label: t('people.attendance.sourceAdminManual') },
      { value: 'unrecorded', label: t('people.attendance.sourceUnrecorded') },
      { value: 'legacy_manual', label: t('people.attendance.sourceLegacyManual') },
    ],
    [t]
  );

  const handleToggleSort = useCallback(
    (key: AttendanceColumnKey, explicitDir?: SortDirection | null) => {
      if (explicitDir === null) {
        setSortState((prev) => (prev?.key === key ? null : prev));
        return;
      }
      if (explicitDir === 'asc' || explicitDir === 'desc') {
        setSortState({ key, dir: explicitDir });
        return;
      }
      setSortState((prev) => {
        if (!prev || prev.key !== key) return { key, dir: 'asc' };
        if (prev.dir === 'asc') return { key, dir: 'desc' };
        return null;
      });
    },
    []
  );

  const activeColFilterCount = useMemo(
    () => countActiveColumnFilters(colFilters),
    [colFilters]
  );

  const hasAnyActiveFilter =
    activeColFilterCount > 0 ||
    sortState !== null ||
    statusFilter !== 'ALL' ||
    Boolean(searchQuery.trim());

  const handleClearAllFilters = useCallback(() => {
    setColFilters(createEmptyAttendanceColumnFilters());
    setSortState(null);
    setStatusFilter('ALL');
    setSearchQuery('');
    setOpenFilterCol(null);
  }, []);

  // Filtered and sorted rows for daily review
  const filteredRows = useMemo(
    () =>
      filterAndSortAttendanceRows(rows, {
        searchQuery,
        quickStatusFilter: statusFilter,
        columnFilters: colFilters,
        sort: sortState,
        getDepartmentLabel,
        getRoleLabel,
        getShiftLabel,
        getSourceLabel,
      }),
    [
      rows,
      searchQuery,
      statusFilter,
      colFilters,
      sortState,
      getDepartmentLabel,
      getRoleLabel,
      getShiftLabel,
      getSourceLabel,
    ]
  );

  // Filtered rows for Shift Monitoring
  const filteredMonRows = monRows.filter((m) => {
    const q = monSearch.trim().toLowerCase();
    if (!q) return true;
    const empName = (m.employee_name || m.name || '').toLowerCase();
    const dept = (locale === 'hi' ? m.department_name_hi || m.department_name || '' : m.department_name || '').toLowerCase();
    const shift = (locale === 'hi' ? m.shift_name_hi || m.shift_name || '' : m.shift_name || '').toLowerCase();
    return (
      empName.includes(q) ||
      dept.includes(q) ||
      shift.includes(q) ||
      (m.petpooja_emp_id && String(m.petpooja_emp_id).includes(q))
    );
  });

  const monSummary = (() => {
    let early = 0;
    let late = 0;
    let onTime = 0;
    let tracked = 0;
    let weightedDelta = 0;
    let deltaCount = 0;

    for (const r of filteredMonRows) {
      early += Number(r.early_count || 0);
      late += Number(r.late_count || 0);
      onTime += Number(r.on_time_count || 0);
      const dTracked = Number(r.days_tracked || 0);
      tracked += dTracked;
      if (r.avg_delta_minutes !== null && r.avg_delta_minutes !== undefined && dTracked > 0) {
        weightedDelta += Number(r.avg_delta_minutes) * dTracked;
        deltaCount += dTracked;
      }
    }

    return {
      early,
      late,
      onTime,
      tracked,
      avgDelta: deltaCount > 0 ? Math.round(weightedDelta / deltaCount) : null,
    };
  })();

  const tableColSpan = isAdmin ? 12 : 11;

  return (
    <div className="space-y-6 max-w-full overflow-x-hidden">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-stone-200 pb-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-stone-900">
              {t('attendance.title')}
            </h1>
            <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 font-medium text-xs flex items-center gap-1">
              <Fingerprint className="h-3 w-3" />
              {t('attendance.biometric.sourceBadge')}
            </Badge>
          </div>
          <p className="text-xs sm:text-sm text-stone-500 mt-1 flex items-start gap-1.5">
            <Info className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <span>{t('people.attendance.trustNotice')}</span>
          </p>
        </div>

        {/* Date Selector, History & Shift Config */}
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShiftDrawerOpen(true)}
              className="flex items-center gap-1.5 text-xs border-amber-300 bg-amber-50/70 text-amber-900 hover:bg-amber-100"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {t('people.attendance.shiftConfigBtn')}
            </Button>
          )}

          {activeView === 'daily' && (
            <>
              <div className="flex items-center bg-white border border-stone-300 rounded-lg p-0.5 shadow-2xs">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handlePrevDay}
                  className="h-8 w-8 p-0 border-0 hover:bg-stone-100"
                  title={t('people.attendance.prevDay')}
                  aria-label={t('people.attendance.prevDay')}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>

                <DatePicker
                  value={businessDate}
                  onChange={(val) => setBusinessDate(val)}
                  clearable={false}
                  triggerClassName="border-0 shadow-none bg-transparent p-0 text-xs font-semibold text-stone-900"
                />

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleNextDay}
                  className="h-8 w-8 p-0 border-0 hover:bg-stone-100"
                  title={t('people.attendance.nextDay')}
                  aria-label={t('people.attendance.nextDay')}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setBusinessDate(getTodayBusinessDate())}
                className="text-xs"
              >
                {t('people.attendance.today')}
              </Button>
            </>
          )}
        </div>
      </div>

      {/* View Switcher Tabs */}
      <div
        role="tablist"
        aria-label={t('attendance.title')}
        onKeyDown={(e) =>
          handleTabListKeyDown(e, ['daily', 'monitoring'] as const, activeView, setActiveView)
        }
        className="flex items-center gap-1 border-b border-stone-200 overflow-x-auto scrollbar-none"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeView === 'daily'}
          onClick={() => setActiveView('daily')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 whitespace-nowrap cursor-pointer shrink-0 flex items-center gap-1.5 transition-colors ${
            activeView === 'daily'
              ? 'border-amber-600 text-amber-800 bg-white rounded-t-lg'
              : 'border-transparent text-stone-500 hover:text-stone-800'
          }`}
        >
          <Fingerprint className="h-3.5 w-3.5" />
          {t('people.attendance.tabs.dailyReview')}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeView === 'monitoring'}
          onClick={() => setActiveView('monitoring')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 whitespace-nowrap cursor-pointer shrink-0 flex items-center gap-1.5 transition-colors ${
            activeView === 'monitoring'
              ? 'border-amber-600 text-amber-800 bg-white rounded-t-lg'
              : 'border-transparent text-stone-500 hover:text-stone-800'
          }`}
        >
          <Clock className="h-3.5 w-3.5" />
          {t('people.attendance.tabs.shiftMonitoring')}
        </button>
      </div>

      {/* Message Banner */}
      {message && (
        <div
          role="status"
          aria-live="polite"
          className={`flex items-center justify-between p-3.5 rounded-xl border text-xs font-medium ${
            message.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : message.type === 'warning'
              ? 'bg-amber-50 text-amber-800 border-amber-200'
              : 'bg-rose-50 text-rose-800 border-rose-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {message.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            ) : message.type === 'warning' ? (
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
            )}
            <span>{message.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setMessage(null)}
            aria-label={t('people.attendance.close')}
            className="p-1 hover:bg-black/5 rounded-md text-stone-500"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* TAB 1: DAILY ATTENDANCE */}
      {activeView === 'daily' && (
        <div role="tabpanel" className="space-y-6">
          {/* Daily Attendance Review & Admin Override */}
          <Card className="border-stone-200 shadow-xs">
            <CardHeader className="pb-3 border-b border-stone-100">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle className="text-base font-bold text-stone-900">
                      {t('people.attendance.reviewTitle', { date: businessDate })}
                    </CardTitle>
                    {currentBatch ? (
                      <Badge className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[11px] font-semibold flex items-center gap-1">
                        <ShieldCheck className="h-3 w-3" />
                        {t('people.attendance.biometricVerified', { file: currentBatch.file_name })}
                      </Badge>
                    ) : (
                      <Badge className="bg-stone-100 text-stone-500 border-stone-200 text-[11px] font-normal">
                        {t('attendance.biometric.unrecorded')}
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-stone-500 mt-1">
                    {t('people.attendance.markedBreakdown', {
                      marked: stats.reportedCount,
                      unmarked: Math.max(0, stats.totalEmployees - stats.reportedCount),
                    })}
                  </p>
                </div>

                {/* Status filters & search */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1 bg-stone-100 p-0.5 rounded-lg border border-stone-200 overflow-x-auto max-w-full scrollbar-none">
                    {(['ALL', 'ATTENTION', 'FD', 'HD', 'Absent'] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setStatusFilter(st)}
                        className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                          statusFilter === st
                            ? st === 'ATTENTION'
                              ? 'bg-amber-600 text-white shadow-xs'
                              : 'bg-white text-stone-900 shadow-xs'
                            : st === 'ATTENTION' && Number(stats.attentionCount || 0) > 0
                            ? 'text-amber-800 hover:bg-amber-100/70'
                            : 'text-stone-500 hover:text-stone-800'
                        }`}
                      >
                        {st === 'ALL'
                          ? t('people.attendance.allStaffFilter')
                          : st === 'ATTENTION'
                          ? t('people.attendance.needsAttentionFilter', { count: stats.attentionCount || 0 })
                          : st === 'FD'
                          ? t('people.attendance.fdFilter')
                          : st === 'HD'
                          ? t('people.attendance.hdFilter')
                          : t('people.attendance.absentFilter')}
                      </button>
                    ))}
                  </div>

                  <div className="relative w-full sm:w-56">
                    <Search className="h-3.5 w-3.5 text-stone-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder={t('attendance.messages.searchPlaceholder')}
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="rounded-lg border border-stone-300 pl-8 pr-3 py-1.5 text-xs text-stone-900 focus:outline-none focus:border-amber-500 w-full"
                    />
                  </div>
                </div>
              </div>
            </CardHeader>

            {/* Daily KPI Badges */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 p-4 bg-stone-50/50 border-b border-stone-100">
              <div className="bg-white p-3 rounded-xl border border-stone-200 shadow-2xs">
                <span className="text-[11px] font-medium text-stone-500 block">
                  {t('attendance.stats.totalStaff')}
                </span>
                <span className="text-lg font-bold text-stone-900">{stats.totalEmployees}</span>
              </div>
              <div className="bg-white p-3 rounded-xl border border-emerald-200 shadow-2xs">
                <span className="text-[11px] font-medium text-emerald-700 block">
                  {t('attendance.stats.fullDay')}
                </span>
                <span className="text-lg font-bold text-emerald-800">{stats.fdCount}</span>
              </div>
              <div className="bg-white p-3 rounded-xl border border-amber-200 shadow-2xs">
                <span className="text-[11px] font-medium text-amber-700 block">
                  {t('attendance.stats.halfDay')}
                </span>
                <span className="text-lg font-bold text-amber-800">{stats.hdCount}</span>
              </div>
              <div className="bg-white p-3 rounded-xl border border-rose-200 shadow-2xs">
                <span className="text-[11px] font-medium text-rose-700 block">
                  {t('attendance.stats.absent')}
                </span>
                <span className="text-lg font-bold text-rose-800">{stats.absentCount}</span>
              </div>
              <div className="bg-white p-3 rounded-xl border border-purple-200 shadow-2xs col-span-2 sm:col-span-1">
                <span className="text-[11px] font-medium text-purple-700 block">
                  {t('attendance.stats.totalDays')}
                </span>
                <span className="text-lg font-bold text-purple-900 font-mono">
                  {stats.totalMultiplier}
                </span>
              </div>
            </div>

            <CardContent className="pt-0">
              {hasAnyActiveFilter && (
                <div className="flex flex-wrap items-center justify-between gap-2 py-2.5 border-b border-stone-100 text-xs">
                  <span className="text-stone-600 font-medium">
                    {t('people.attendance.tableFilters.showingFiltered', {
                      shown: filteredRows.length,
                      total: rows.length,
                    })}
                  </span>
                  <button
                    type="button"
                    onClick={handleClearAllFilters}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 font-bold text-[11px] transition-colors cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>{t('people.attendance.tableFilters.clearAllFilters')}</span>
                  </button>
                </div>
              )}

              {loading ? (
                <div className="py-16 text-center text-xs text-stone-400 flex items-center justify-center gap-2">
                  <RefreshCw className="h-4 w-4 animate-spin text-amber-600" />
                  {t('people.attendance.loadingDaily')}
                </div>
              ) : (
                <div
                  tabIndex={0}
                  role="region"
                  aria-label={t('people.attendance.reviewTitle', { date: businessDate })}
                  className={`overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                    openFilterCol ? 'pb-64' : ''
                  }`}
                >
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-stone-200 text-stone-500 font-semibold bg-stone-50/50">
                        <AttendanceColumnHeader
                          columnKey="petpoojaId"
                          label={t('attendance.table.petpoojaId')}
                          align="left"
                          popoverAlign="left"
                          sort={sortState}
                          onToggleSort={handleToggleSort}
                          filters={colFilters}
                          onUpdateFilters={setColFilters}
                          isOpen={openFilterCol === 'petpoojaId'}
                          onOpenChange={setOpenFilterCol}
                          departmentOptions={departmentOptions}
                          shiftOptions={shiftOptions}
                          statusOptions={statusOptions}
                          multiplierOptions={multiplierOptions}
                          sourceOptions={sourceOptions}
                        />
                        <AttendanceColumnHeader
                          columnKey="staffMember"
                          label={t('attendance.table.staffMember')}
                          align="left"
                          popoverAlign="left"
                          sort={sortState}
                          onToggleSort={handleToggleSort}
                          filters={colFilters}
                          onUpdateFilters={setColFilters}
                          isOpen={openFilterCol === 'staffMember'}
                          onOpenChange={setOpenFilterCol}
                          departmentOptions={departmentOptions}
                          shiftOptions={shiftOptions}
                          statusOptions={statusOptions}
                          multiplierOptions={multiplierOptions}
                          sourceOptions={sourceOptions}
                        />
                        <AttendanceColumnHeader
                          columnKey="deptRole"
                          label={t('attendance.table.deptRole')}
                          align="left"
                          popoverAlign="left"
                          sort={sortState}
                          onToggleSort={handleToggleSort}
                          filters={colFilters}
                          onUpdateFilters={setColFilters}
                          isOpen={openFilterCol === 'deptRole'}
                          onOpenChange={setOpenFilterCol}
                          departmentOptions={departmentOptions}
                          shiftOptions={shiftOptions}
                          statusOptions={statusOptions}
                          multiplierOptions={multiplierOptions}
                          sourceOptions={sourceOptions}
                        />
                        <AttendanceColumnHeader
                          columnKey="shiftTiming"
                          label={t('people.attendance.shiftCol')}
                          align="left"
                          popoverAlign="left"
                          sort={sortState}
                          onToggleSort={handleToggleSort}
                          filters={colFilters}
                          onUpdateFilters={setColFilters}
                          isOpen={openFilterCol === 'shiftTiming'}
                          onOpenChange={setOpenFilterCol}
                          departmentOptions={departmentOptions}
                          shiftOptions={shiftOptions}
                          statusOptions={statusOptions}
                          multiplierOptions={multiplierOptions}
                          sourceOptions={sourceOptions}
                        />
                        <AttendanceColumnHeader
                          columnKey="status"
                          label={t('attendance.table.status')}
                          align="center"
                          popoverAlign="left"
                          sort={sortState}
                          onToggleSort={handleToggleSort}
                          filters={colFilters}
                          onUpdateFilters={setColFilters}
                          isOpen={openFilterCol === 'status'}
                          onOpenChange={setOpenFilterCol}
                          departmentOptions={departmentOptions}
                          shiftOptions={shiftOptions}
                          statusOptions={statusOptions}
                          multiplierOptions={multiplierOptions}
                          sourceOptions={sourceOptions}
                        />
                        <AttendanceColumnHeader
                          columnKey="punchIn"
                          label={t('attendance.table.punchIn')}
                          align="center"
                          popoverAlign="left"
                          sort={sortState}
                          onToggleSort={handleToggleSort}
                          filters={colFilters}
                          onUpdateFilters={setColFilters}
                          isOpen={openFilterCol === 'punchIn'}
                          onOpenChange={setOpenFilterCol}
                          departmentOptions={departmentOptions}
                          shiftOptions={shiftOptions}
                          statusOptions={statusOptions}
                          multiplierOptions={multiplierOptions}
                          sourceOptions={sourceOptions}
                        />
                        <AttendanceColumnHeader
                          columnKey="punchOut"
                          label={t('attendance.table.punchOut')}
                          align="center"
                          popoverAlign="left"
                          sort={sortState}
                          onToggleSort={handleToggleSort}
                          filters={colFilters}
                          onUpdateFilters={setColFilters}
                          isOpen={openFilterCol === 'punchOut'}
                          onOpenChange={setOpenFilterCol}
                          departmentOptions={departmentOptions}
                          shiftOptions={shiftOptions}
                          statusOptions={statusOptions}
                          multiplierOptions={multiplierOptions}
                          sourceOptions={sourceOptions}
                        />
                        <AttendanceColumnHeader
                          columnKey="workingHours"
                          label={t('attendance.table.workingHours')}
                          align="center"
                          popoverAlign="right"
                          sort={sortState}
                          onToggleSort={handleToggleSort}
                          filters={colFilters}
                          onUpdateFilters={setColFilters}
                          isOpen={openFilterCol === 'workingHours'}
                          onOpenChange={setOpenFilterCol}
                          departmentOptions={departmentOptions}
                          shiftOptions={shiftOptions}
                          statusOptions={statusOptions}
                          multiplierOptions={multiplierOptions}
                          sourceOptions={sourceOptions}
                        />
                        <AttendanceColumnHeader
                          columnKey="breakHours"
                          label={t('attendance.table.breakHours')}
                          align="center"
                          popoverAlign="right"
                          sort={sortState}
                          onToggleSort={handleToggleSort}
                          filters={colFilters}
                          onUpdateFilters={setColFilters}
                          isOpen={openFilterCol === 'breakHours'}
                          onOpenChange={setOpenFilterCol}
                          departmentOptions={departmentOptions}
                          shiftOptions={shiftOptions}
                          statusOptions={statusOptions}
                          multiplierOptions={multiplierOptions}
                          sourceOptions={sourceOptions}
                        />
                        <AttendanceColumnHeader
                          columnKey="attendance"
                          label={t('attendance.table.attendance')}
                          align="center"
                          popoverAlign="right"
                          sort={sortState}
                          onToggleSort={handleToggleSort}
                          filters={colFilters}
                          onUpdateFilters={setColFilters}
                          isOpen={openFilterCol === 'attendance'}
                          onOpenChange={setOpenFilterCol}
                          departmentOptions={departmentOptions}
                          shiftOptions={shiftOptions}
                          statusOptions={statusOptions}
                          multiplierOptions={multiplierOptions}
                          sourceOptions={sourceOptions}
                        />
                        <AttendanceColumnHeader
                          columnKey="source"
                          label={t('attendance.table.source')}
                          align="right"
                          popoverAlign="right"
                          sort={sortState}
                          onToggleSort={handleToggleSort}
                          filters={colFilters}
                          onUpdateFilters={setColFilters}
                          isOpen={openFilterCol === 'source'}
                          onOpenChange={setOpenFilterCol}
                          departmentOptions={departmentOptions}
                          shiftOptions={shiftOptions}
                          statusOptions={statusOptions}
                          multiplierOptions={multiplierOptions}
                          sourceOptions={sourceOptions}
                        />
                        {isAdmin && (
                          <th scope="col" className="py-2.5 px-3 text-right">
                            {t('people.attendance.actionsCol')}
                          </th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {filteredRows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={tableColSpan}
                            className="py-14 text-center text-xs text-stone-400"
                          >
                            <div>{t('attendance.messages.notReported', { date: businessDate })}</div>
                            {hasAnyActiveFilter && (
                              <button
                                type="button"
                                onClick={handleClearAllFilters}
                                className="mt-2 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 font-semibold text-[11px] cursor-pointer hover:bg-amber-100"
                              >
                                <RotateCcw className="h-3 w-3" />
                                {t('people.attendance.tableFilters.clearAllFilters')}
                              </button>
                            )}
                          </td>
                        </tr>
                      ) : (
                        filteredRows.map((r) => {
                        const isOverridden = Boolean(r.is_admin_override);
                        const isExpandedOriginal = expandedOriginalId === r.employee_id;
                        const shiftDisplay =
                          locale === 'hi'
                            ? r.shift_name_hi || r.shift_name
                            : r.shift_name;

                        return (
                          <React.Fragment key={r.employee_id}>
                            <tr
                              data-kbd-row="true"
                              tabIndex={0}
                              aria-expanded={isOverridden ? isExpandedOriginal : undefined}
                              onKeyDown={(e) =>
                                handleInteractiveRowKeyDown(
                                  e,
                                  isOverridden
                                    ? () =>
                                        setExpandedOriginalId(
                                          isExpandedOriginal ? null : r.employee_id
                                        )
                                    : undefined
                                )
                              }
                              className="hover:bg-stone-50/80 transition-colors"
                            >
                              <td className="py-2.5 px-3 font-mono font-bold text-stone-700 whitespace-nowrap">
                                {r.petpooja_emp_id ? `#${r.petpooja_emp_id}` : '—'}
                              </td>
                              <td className="py-2.5 px-3 font-semibold text-stone-900">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span>{r.name}</span>
                                  {isOverridden && (
                                    <button
                                      type="button"
                                      aria-expanded={isExpandedOriginal}
                                      onClick={() =>
                                        setExpandedOriginalId(
                                          isExpandedOriginal ? null : r.employee_id
                                        )
                                      }
                                      title={t('people.attendance.inspectOriginal')}
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold hover:bg-amber-200 cursor-pointer"
                                    >
                                      <span>{t('people.attendance.editedByAdmin')}</span>
                                      {isExpandedOriginal ? (
                                        <ChevronUp className="h-2.5 w-2.5" />
                                      ) : (
                                        <ChevronDown className="h-2.5 w-2.5" />
                                      )}
                                    </button>
                                  )}
                                  {r.punch_summary && r.punch_summary.issueCodes.map((code) => (
                                    <span
                                      key={code}
                                      className="inline-flex items-center px-1.5 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 text-[10px] font-semibold"
                                    >
                                      {t(`people.attendance.issueBadges.${code}`)}
                                    </span>
                                  ))}
                                </div>
                                <div className="flex flex-wrap items-center gap-2 mt-0.5">
                                  {r.employee_code && (
                                    <span className="text-[10px] text-stone-400 font-mono font-normal">
                                      {r.employee_code}
                                    </span>
                                  )}
                                  {r.punch_summary && (r.punch_summary.activeCount > 0 || r.punch_summary.ignoredCount > 0) && (
                                    <span className="text-[10px] text-stone-500 font-normal">
                                      {r.punch_summary.ignoredCount > 0
                                        ? t('people.attendance.punchesSummaryIgnored', {
                                            active: r.punch_summary.activeCount,
                                            ignored: r.punch_summary.ignoredCount,
                                          })
                                        : t('people.attendance.punchesSummary', {
                                            active: r.punch_summary.activeCount,
                                          })}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-stone-600">
                                <div>
                                  {getLocalizedMasterName(r.department, locale) ||
                                    t('people.employees.unassigned')}
                                </div>
                                <span className="text-[11px] text-stone-400">
                                  {getLocalizedMasterName(r.role, locale) ||
                                    r.designation ||
                                    t('people.employees.staff')}
                                </span>
                              </td>
                              <td className="py-2.5 px-3">
                                {shiftDisplay ? (
                                  <div className="space-y-0.5">
                                    <div className="font-medium text-stone-800 whitespace-nowrap">
                                      {shiftDisplay}
                                      {r.scheduled_start_time && (
                                        <span className="text-[10px] text-stone-400 font-mono ml-1">
                                          ({String(r.scheduled_start_time).slice(0, 5)})
                                        </span>
                                      )}
                                    </div>
                                    <div>{renderDeltaBadge(r.arrival_delta_minutes)}</div>
                                  </div>
                                ) : (
                                  <span className="text-[11px] text-stone-400">
                                    {t('people.attendance.noShiftLabel')}
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-center whitespace-nowrap">
                                {renderStatusBadge(r.status, r.shift_multiplier)}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono text-stone-700 text-[11px] whitespace-nowrap">
                                {r.punch_in || '—'}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono text-stone-700 text-[11px] whitespace-nowrap">
                                {r.punch_out || '—'}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono font-medium text-stone-800 text-[11px] whitespace-nowrap">
                                {r.working_hours || '—'}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono text-stone-500 text-[11px] whitespace-nowrap">
                                {r.break_hours || '—'}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono font-bold text-stone-900 text-xs">
                                {Number(r.shift_multiplier || 0).toFixed(1)}
                              </td>
                              <td className="py-2.5 px-3 text-right">
                                <span
                                  className={`text-[10px] font-medium px-2 py-0.5 rounded border whitespace-nowrap ${
                                    r.source_display_mode === 'biometric_adjusted'
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : r.source_display_mode === 'admin_manual'
                                      ? 'bg-sky-50 text-sky-800 border-sky-200'
                                      : r.source_display_mode === 'petpooja_biometric'
                                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                      : isOverridden
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : 'bg-stone-100 text-stone-500 border-stone-200'
                                  }`}
                                >
                                  {r.source_display_mode === 'biometric_adjusted'
                                    ? t('people.attendance.sourceBiometricAdjusted')
                                    : r.source_display_mode === 'admin_manual'
                                    ? t('people.attendance.sourceAdminManual')
                                    : r.source_display_mode === 'petpooja_biometric'
                                    ? t('people.attendance.sourceBiometric')
                                    : isOverridden
                                    ? t('people.attendance.sourceManualOverride')
                                    : r.source === 'petpooja_biometric'
                                    ? t('people.attendance.sourceBiometric')
                                    : r.source === 'unrecorded'
                                    ? t('people.attendance.sourceUnrecorded')
                                    : t('people.attendance.sourceLegacyManual')}
                                </span>
                              </td>
                              {isAdmin && (
                                <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => setOverrideRow(r)}
                                    className="h-7 px-2 text-[11px] gap-1"
                                  >
                                    <Edit2 className="h-3 w-3" />
                                    {t('people.attendance.reconcileBtn')}
                                  </Button>
                                </td>
                              )}
                            </tr>

                            {isOverridden && isExpandedOriginal && (
                              <tr className="bg-amber-50/40">
                                <td colSpan={tableColSpan} className="px-4 py-3">
                                  <div className="rounded-xl border border-amber-200 bg-white p-3 space-y-2 text-[11px]">
                                    <div className="font-bold text-amber-900 flex items-center gap-1.5">
                                      <History className="h-3.5 w-3.5 text-amber-700" />
                                      {t('people.attendance.originalAttendoValues')}
                                    </div>
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                      <div>
                                        <span className="text-stone-400 block">
                                          {t('people.attendance.origStatus')}
                                        </span>
                                        <span className="font-semibold text-stone-800">
                                          {r.original_status || '—'}
                                        </span>
                                      </div>
                                      <div>
                                        <span className="text-stone-400 block">
                                          {t('people.attendance.origPunchIn')}
                                        </span>
                                        <span className="font-mono text-stone-800">
                                          {r.original_punch_in || '—'}
                                        </span>
                                      </div>
                                      <div>
                                        <span className="text-stone-400 block">
                                          {t('people.attendance.origPunchOut')}
                                        </span>
                                        <span className="font-mono text-stone-800">
                                          {r.original_punch_out || '—'}
                                        </span>
                                      </div>
                                      <div>
                                        <span className="text-stone-400 block">
                                          {t('people.attendance.origHours')}
                                        </span>
                                        <span className="font-mono text-stone-800">
                                          {r.original_working_hours || '—'}
                                        </span>
                                      </div>
                                    </div>
                                    {(r.override_reason || r.overridden_at) && (
                                      <div className="pt-2 border-t border-stone-100 flex flex-wrap gap-x-6 gap-y-1 text-stone-600">
                                        {r.override_reason && (
                                          <span>
                                            <strong>{t('people.attendance.overrideReasonLabel')}:</strong>{' '}
                                            {r.override_reason}
                                          </span>
                                        )}
                                        {r.overridden_at && (
                                          <span>
                                            <strong>{t('people.attendance.overriddenAtLabel')}:</strong>{' '}
                                            {new Date(r.overridden_at).toLocaleString()}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* TAB 2: SHIFT & TIMING MONITORING */}
      {activeView === 'monitoring' && (
        <div role="tabpanel" className="space-y-5">
          {/* Zero Pay Impact Banner */}
          <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3.5 text-xs text-sky-900 flex items-start gap-2.5">
            <Info className="h-4 w-4 text-sky-600 shrink-0 mt-0.5" />
            <span>{t('people.attendance.shiftMonitoring.monitoringOnlyBanner')}</span>
          </div>

          <Card className="border-stone-200 shadow-xs">
            <CardHeader className="pb-3 border-b border-stone-100">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-base font-bold text-stone-900">
                    {t('people.attendance.shiftMonitoring.title')}
                  </CardTitle>
                  <CardDescription className="text-xs text-stone-500">
                    {t('people.attendance.shiftMonitoring.subtitle')}
                  </CardDescription>
                </div>

                {/* Date Range & Search */}
                <div className="flex flex-wrap items-end gap-2 text-xs">
                  <div className="w-36">
                    <span className="block text-[11px] font-semibold text-stone-600 mb-1">
                      {t('people.attendance.shiftMonitoring.fromDate')}
                    </span>
                    <DatePicker
                      value={monFromDate}
                      onChange={(val) => setMonFromDate(val)}
                      clearable={false}
                      triggerClassName="h-8 text-xs"
                    />
                  </div>
                  <div className="w-36">
                    <span className="block text-[11px] font-semibold text-stone-600 mb-1">
                      {t('people.attendance.shiftMonitoring.toDate')}
                    </span>
                    <DatePicker
                      value={monToDate}
                      onChange={(val) => setMonToDate(val)}
                      clearable={false}
                      triggerClassName="h-8 text-xs"
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="amber"
                    onClick={loadShiftMonitoring}
                    disabled={monLoading}
                    className="h-8 text-xs"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 mr-1 ${monLoading ? 'animate-spin' : ''}`} />
                    {t('people.attendance.shiftMonitoring.apply')}
                  </Button>
                  <div className="relative w-full sm:w-52">
                    <Search className="h-3.5 w-3.5 text-stone-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={monSearch}
                      onChange={(e) => setMonSearch(e.target.value)}
                      placeholder={t('people.attendance.shiftMonitoring.searchPlaceholder')}
                      className="w-full h-8 rounded-lg border border-stone-300 pl-8 pr-3 text-xs text-stone-900 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                </div>
              </div>
            </CardHeader>

            {/* Monitoring KPI Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 p-4 bg-stone-50/50 border-b border-stone-100">
              <div className="bg-white p-3 rounded-xl border border-stone-200 shadow-2xs">
                <span className="text-[11px] font-medium text-stone-500 block">
                  {t('people.attendance.shiftMonitoring.kpi.avgDelta')}
                </span>
                <div className="mt-1">{renderDeltaBadge(monSummary.avgDelta)}</div>
              </div>
              <div className="bg-white p-3 rounded-xl border border-emerald-200 shadow-2xs">
                <span className="text-[11px] font-medium text-emerald-700 block">
                  {t('people.attendance.shiftMonitoring.kpi.earlyArrivals')}
                </span>
                <span className="text-lg font-bold text-emerald-800">{monSummary.early}</span>
              </div>
              <div className="bg-white p-3 rounded-xl border border-amber-200 shadow-2xs">
                <span className="text-[11px] font-medium text-amber-700 block">
                  {t('people.attendance.shiftMonitoring.kpi.lateArrivals')}
                </span>
                <span className="text-lg font-bold text-amber-800">{monSummary.late}</span>
              </div>
              <div className="bg-white p-3 rounded-xl border border-stone-200 shadow-2xs">
                <span className="text-[11px] font-medium text-stone-600 block">
                  {t('people.attendance.shiftMonitoring.kpi.onTime')}
                </span>
                <span className="text-lg font-bold text-stone-800">{monSummary.onTime}</span>
              </div>
              <div className="bg-white p-3 rounded-xl border border-purple-200 shadow-2xs col-span-2 sm:col-span-1">
                <span className="text-[11px] font-medium text-purple-700 block">
                  {t('people.attendance.shiftMonitoring.kpi.trackedRecords')}
                </span>
                <span className="text-lg font-bold text-purple-900 font-mono">
                  {monSummary.tracked}
                </span>
              </div>
            </div>

            <CardContent className="p-0">
              {monLoading ? (
                <div className="py-16 text-center text-xs text-stone-400 flex items-center justify-center gap-2">
                  <RefreshCw className="h-4 w-4 animate-spin text-amber-600" />
                  {t('people.attendance.shiftMonitoring.loading')}
                </div>
              ) : filteredMonRows.length === 0 ? (
                <div className="py-16 text-center text-xs text-stone-400">
                  {t('people.attendance.shiftMonitoring.noRecords')}
                </div>
              ) : (
                <div
                  tabIndex={0}
                  role="region"
                  aria-label={t('people.attendance.shiftMonitoring.title')}
                  className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                >
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-stone-200 text-stone-500 font-semibold bg-stone-50/50">
                        <th scope="col" className="py-2.5 px-3">
                          {t('people.attendance.shiftMonitoring.table.employee')}
                        </th>
                        <th scope="col" className="py-2.5 px-3">
                          {t('people.attendance.shiftMonitoring.table.assignedShift')}
                        </th>
                        <th scope="col" className="py-2.5 px-3 text-center">
                          {t('people.attendance.shiftMonitoring.table.scheduledStart')}
                        </th>
                        <th scope="col" className="py-2.5 px-3 text-center">
                          {t('people.attendance.shiftMonitoring.table.trackedDays')}
                        </th>
                        <th scope="col" className="py-2.5 px-3 text-center">
                          {t('people.attendance.shiftMonitoring.table.early')}
                        </th>
                        <th scope="col" className="py-2.5 px-3 text-center">
                          {t('people.attendance.shiftMonitoring.table.late')}
                        </th>
                        <th scope="col" className="py-2.5 px-3 text-center">
                          {t('people.attendance.shiftMonitoring.table.onTime')}
                        </th>
                        <th scope="col" className="py-2.5 px-3 text-center">
                          {t('people.attendance.shiftMonitoring.table.avgDelta')}
                        </th>
                        <th scope="col" className="py-2.5 px-3 text-right">
                          {t('people.attendance.shiftMonitoring.table.history')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {filteredMonRows.map((m) => {
                        const empLabel = m.employee_name || m.name || '—';
                        const deptLabel =
                          locale === 'hi'
                            ? m.department_name_hi || m.department_name
                            : m.department_name;
                        const shiftLabel =
                          locale === 'hi'
                            ? m.shift_name_hi || m.shift_name
                            : m.shift_name;
                        const isOpen = expandedMonEmpId === m.employee_id;
                        const dailyList = m.daily_logs || m.history || m.logs || [];

                        return (
                          <React.Fragment key={m.employee_id}>
                            <tr
                              data-kbd-row="true"
                              tabIndex={0}
                              aria-expanded={isOpen}
                              onKeyDown={(e) =>
                                handleInteractiveRowKeyDown(e, () =>
                                  setExpandedMonEmpId(isOpen ? null : m.employee_id)
                                )
                              }
                              className="hover:bg-stone-50/80 transition-colors"
                            >
                              <td className="py-2.5 px-3 font-semibold text-stone-900">
                                <div className="flex items-center gap-1.5">
                                  <span>{empLabel}</span>
                                  {m.petpooja_emp_id && (
                                    <span className="font-mono text-[10px] text-stone-500">
                                      #{m.petpooja_emp_id}
                                    </span>
                                  )}
                                </div>
                                {deptLabel && (
                                  <span className="text-[11px] text-stone-400 font-normal block">
                                    {deptLabel}
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3">
                                {shiftLabel ? (
                                  <span className="font-medium text-stone-800">{shiftLabel}</span>
                                ) : (
                                  <span className="text-stone-400">
                                    {t('people.attendance.shiftMonitoring.noShiftAssigned')}
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono text-stone-700">
                                {m.scheduled_start_time
                                  ? String(m.scheduled_start_time).slice(0, 5)
                                  : '—'}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono font-bold text-stone-800">
                                {m.days_tracked}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono text-emerald-700 font-semibold">
                                {m.early_count}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono text-amber-700 font-semibold">
                                {m.late_count}
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono text-stone-700">
                                {m.on_time_count}
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                {renderDeltaBadge(m.avg_delta_minutes)}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  aria-expanded={isOpen}
                                  onClick={() =>
                                    setExpandedMonEmpId(isOpen ? null : m.employee_id)
                                  }
                                  className="h-7 px-2 text-[11px] gap-1"
                                >
                                  {isOpen
                                    ? t('people.attendance.shiftMonitoring.hideHistory')
                                    : t('people.attendance.shiftMonitoring.viewHistory')}
                                  {isOpen ? (
                                    <ChevronUp className="h-3 w-3" />
                                  ) : (
                                    <ChevronDown className="h-3 w-3" />
                                  )}
                                </Button>
                              </td>
                            </tr>

                            {isOpen && (
                              <tr className="bg-stone-50/70">
                                <td colSpan={9} className="p-3 sm:px-6">
                                  {dailyList.length === 0 ? (
                                    <div className="text-center py-4 text-[11px] text-stone-400">
                                      {t('people.attendance.shiftMonitoring.noLogRows')}
                                    </div>
                                  ) : (
                                    <div className="overflow-x-auto rounded-xl border border-stone-200 bg-white">
                                      <table className="w-full text-left text-[11px]">
                                        <thead className="bg-stone-50 border-b border-stone-200 text-stone-500">
                                          <tr>
                                            <th scope="col" className="py-2 px-3">
                                              {t('people.attendance.shiftMonitoring.dailyLog.date')}
                                            </th>
                                            <th scope="col" className="py-2 px-3 text-center">
                                              {t('people.attendance.shiftMonitoring.dailyLog.status')}
                                            </th>
                                            <th scope="col" className="py-2 px-3 text-center">
                                              {t('people.attendance.shiftMonitoring.dailyLog.scheduled')}
                                            </th>
                                            <th scope="col" className="py-2 px-3 text-center">
                                              {t('people.attendance.shiftMonitoring.dailyLog.punchIn')}
                                            </th>
                                            <th scope="col" className="py-2 px-3 text-center">
                                              {t('people.attendance.shiftMonitoring.dailyLog.punchOut')}
                                            </th>
                                            <th scope="col" className="py-2 px-3 text-center">
                                              {t('people.attendance.shiftMonitoring.dailyLog.delta')}
                                            </th>
                                          </tr>
                                        </thead>
                                        <tbody className="divide-y divide-stone-100">
                                          {dailyList.map((dl) => (
                                            <tr key={dl.business_date}>
                                              <td className="py-1.5 px-3 font-mono font-semibold text-stone-800 whitespace-nowrap">
                                                {dl.business_date}
                                                {dl.is_admin_override && (
                                                  <span className="ml-1.5 text-[10px] px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 font-sans">
                                                    {t('people.attendance.shiftMonitoring.dailyLog.adminEdited')}
                                                  </span>
                                                )}
                                              </td>
                                              <td className="py-1.5 px-3 text-center">
                                                {renderStatusBadge(dl.status, dl.shift_multiplier)}
                                              </td>
                                              <td className="py-1.5 px-3 text-center font-mono text-stone-600">
                                                {dl.scheduled_start_time
                                                  ? String(dl.scheduled_start_time).slice(0, 5)
                                                  : m.scheduled_start_time
                                                  ? String(m.scheduled_start_time).slice(0, 5)
                                                  : '—'}
                                              </td>
                                              <td className="py-1.5 px-3 text-center font-mono text-stone-800">
                                                {dl.punch_in || '—'}
                                              </td>
                                              <td className="py-1.5 px-3 text-center font-mono text-stone-800">
                                                {dl.punch_out || '—'}
                                              </td>
                                              <td className="py-1.5 px-3 text-center">
                                                {renderDeltaBadge(dl.arrival_delta_minutes)}
                                              </td>
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    </div>
                                  )}
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Admin 3-Day Punch Reconciliation Workbench Modal */}
      <PunchReconciliationModal
        isOpen={Boolean(overrideRow)}
        onClose={() => setOverrideRow(null)}
        businessDate={businessDate}
        row={overrideRow}
        onSaved={(info) => {
          if (info?.closedMonthsSkipped && info.closedMonthsSkipped.length > 0) {
            setMessage({
              type: 'warning',
              text: t('people.attendance.reconcile.closedMonthWarning', {
                months: info.closedMonthsSkipped.join(', '),
              }),
            });
          } else {
            setMessage({
              type: 'success',
              text: t('people.attendance.reconcile.savedBanner', {
                count: info?.updatedDates?.length || 1,
              }),
            });
          }
          loadDailyAttendance();
        }}
      />

      {/* Admin Shift Configuration & Assignment Drawer */}
      <ShiftConfigDrawer
        isOpen={shiftDrawerOpen}
        onClose={() => setShiftDrawerOpen(false)}
        onUpdated={() => {
          loadDailyAttendance();
          if (activeView === 'monitoring') loadShiftMonitoring();
        }}
      />
    </div>
  );
}
