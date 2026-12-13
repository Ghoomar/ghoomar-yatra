'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { DatePicker } from '@/components/ui/DatePicker';
import { Badge } from '@/components/ui/Badge';
import {
  UploadCloud,
  FileSpreadsheet,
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
  Plus,
} from 'lucide-react';
import { getTodayBusinessDate } from '@/lib/utils';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { AttendanceImportBatch } from '@/lib/types/database';
import { useAppRole } from '@/components/layout/AppShell';
import { PunchReconciliationModal } from '@/components/people/PunchReconciliationModal';
import type { AttendanceRowForOverride } from '@/components/people/AttendanceOverrideModal';
import { ShiftConfigDrawer } from '@/components/people/ShiftConfigDrawer';
import { UnmappedStaffModal } from '@/components/people/UnmappedStaffModal';
import { useModalKeyboard, getActiveOverlayCount } from '@/lib/keyboard/modal-stack';
import { shouldHandleImportQueueKey } from '@/lib/keyboard/import-queue-keys';
import { handleTabListKeyDown, handleInteractiveRowKeyDown } from '@/hooks/useListKeyboardNav';
import {
  formatShortCalendarDate,
  type CatchUpReportStatus,
  type PunchReportCatchUpStatus,
} from '@/lib/sales/petpooja-completeness';
import { localizeErrorMessage } from '@/lib/i18n/error-message';
import {
  detectPetpoojaFileType,
  type DetectedPetpoojaReportType,
} from '@/lib/petpooja/client-detect';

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
  const [showHistory, setShowHistory] = useState<boolean>(false);
  const [historyBatches, setHistoryBatches] = useState<AttendanceImportBatch[]>([]);
  const [punchBatches, setPunchBatches] = useState<any[]>([]);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);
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

  // Multi-file Upload Queue states
  type AttQueueStatus = 'queued' | 'importing' | 'imported' | 'skipped' | 'conflict' | 'unmapped' | 'error';
  interface AttQueuedItem {
    id: string;
    file: File;
    detectedType?: DetectedPetpoojaReportType;
    status: AttQueueStatus;
    badgeText?: string;
    detailText?: string;
    conflict?: {
      isMultiDayConflict: boolean;
      existingDates: string[];
      missingDates: string[];
      totalDates: number;
      message?: string;
    };
    unmapped?: any[];
  }

  const [attQueue, setAttQueue] = useState<AttQueuedItem[]>([]);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [uploading, setUploading] = useState<boolean>(false);
  const [attCatchUp, setAttCatchUp] = useState<CatchUpReportStatus | null>(null);
  const [punchCatchUp, setPunchCatchUp] = useState<PunchReportCatchUpStatus | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const queueContainerRef = useRef<HTMLDivElement>(null);

  // Modals
  const [unmappedModal, setUnmappedModal] = useState<{
    isOpen: boolean;
    itemId: string | null;
    fileName: string;
    unmapped: any[];
    message: string;
  }>({ isOpen: false, itemId: null, fileName: '', unmapped: [], message: '' });

  const loadAttendanceCatchUp = useCallback(async () => {
    try {
      const month = getTodayBusinessDate().slice(0, 7);
      const res = await fetch(`/api/finance/sales/import/status?month=${encodeURIComponent(month)}`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      const attItem = Array.isArray(data.catchUp)
        ? data.catchUp.find((c: CatchUpReportStatus) => c.key === 'ATTENDANCE') || null
        : null;
      setAttCatchUp(attItem);
      setPunchCatchUp(data.punchCatchUp || null);
    } catch {
      // Non-blocking catch-up helper
    }
  }, []);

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

  // 2. Fetch import history batches
  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const res = await fetch('/api/people/attendance/import?limit=50', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok) {
        setHistoryBatches(data.batches || []);
        setPunchBatches(data.punchBatches || []);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  // 3. Fetch shift monitoring report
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
    loadAttendanceCatchUp();
  }, [loadAttendanceCatchUp]);

  useEffect(() => {
    if (showHistory) {
      loadHistory();
    }
  }, [showHistory, loadHistory]);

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

  const shortLocale = locale === 'hi' ? 'hi' : 'en';

  const formatDateRangeShort = useCallback(
    (dates: string[]): string => {
      if (!dates || dates.length === 0) return '';
      const sorted = [...dates].sort();
      if (sorted.length === 1) return formatShortCalendarDate(sorted[0], shortLocale);
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const [, m1, d1] = first.split('-');
      const [, m2] = last.split('-');
      if (m1 === m2 && shortLocale === 'en') {
        return `${Number(d1)}–${formatShortCalendarDate(last, shortLocale)}`;
      }
      return `${formatShortCalendarDate(first, shortLocale)} – ${formatShortCalendarDate(last, shortLocale)}`;
    },
    [shortLocale]
  );

  const enqueueAttendanceFiles = useCallback(async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList).filter((f) => /\.(xlsx|xls|csv)$/i.test(f.name));
    if (incoming.length === 0) return;
    setMessage(null);
    const items: AttQueuedItem[] = incoming.map((f) => ({
      id: crypto.randomUUID(),
      file: f,
      status: 'queued' as const,
    }));
    setAttQueue((prev) => [...prev, ...items]);
    window.requestAnimationFrame(() => {
      queueContainerRef.current?.focus({ preventScroll: true });
    });

    await Promise.all(
      items.map(async (qItem) => {
        const det = await detectPetpoojaFileType(qItem.file);
        const isValidAtt = det.category === 'attendance';
        setAttQueue((prev) =>
          prev.map((x) => {
            if (x.id !== qItem.id) return x;
            if (!isValidAtt && det.reportType !== 'UNKNOWN') {
              return {
                ...x,
                detectedType: det.reportType,
                status: 'error',
                badgeText: t('finance.sales.import.queue.statuses.error'),
                detailText: t('attendance.import.nonAttendanceRejected'),
              };
            }
            return {
              ...x,
              detectedType: det.reportType,
            };
          })
        );
      })
    );
  }, [t]);

  // Drag & drop handlers
  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      enqueueAttendanceFiles(e.dataTransfer.files);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      enqueueAttendanceFiles(e.target.files);
    }
    e.target.value = '';
  };

  const clearQueue = useCallback(() => {
    if (uploading) return;
    setAttQueue([]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [uploading]);

  const updateAttItem = useCallback((id: string, patch: Partial<AttQueuedItem>) => {
    setAttQueue((prev) => prev.map((q) => (q.id === id ? { ...q, ...patch } : q)));
  }, []);

  // Upload execution for one queued attendance file
  const executeQueueItem = useCallback(
    async (
      item: AttQueuedItem,
      conflictMode: 'fail' | 'missing_only' | 'overwrite' = 'fail'
    ): Promise<string | null> => {
      updateAttItem(item.id, { status: 'importing', detailText: undefined, conflict: undefined });

      const formData = new FormData();
      formData.append('file', item.file);
      if (conflictMode !== 'fail') {
        formData.append('conflict_mode', conflictMode);
        if (conflictMode === 'overwrite') formData.append('overwrite', 'true');
      }

      try {
        const res = await fetch('/api/people/attendance/import', {
          method: 'POST',
          body: formData,
        });
        const data = await res.json();

        if (res.status === 409 && data.isDuplicate) {
          const existingDates =
            data.existingDates ||
            (data.existingBatch?.business_date
              ? [String(data.existingBatch.business_date).slice(0, 10)]
              : []);
          const missingDates = data.missingDates || [];
          updateAttItem(item.id, {
            status: 'conflict',
            badgeText: t('finance.sales.import.queue.statuses.conflict'),
            conflict: {
              isMultiDayConflict: Boolean(data.isMultiDayConflict),
              existingDates,
              missingDates,
              totalDates: data.totalDates || existingDates.length + missingDates.length || 1,
              message: data.message,
            },
          });
          return null;
        }

        if (res.status === 422 && data.error === 'UNMAPPED_EMPLOYEES') {
          updateAttItem(item.id, {
            status: 'unmapped',
            badgeText: t('finance.sales.import.queue.statuses.unmapped'),
            unmapped: data.unmapped || [],
            detailText: data.message,
          });
          setUnmappedModal({
            isOpen: true,
            itemId: item.id,
            fileName: item.file.name,
            unmapped: data.unmapped || [],
            message: data.message,
          });
          return null;
        }

        if (!res.ok) {
          throw new Error(data.error || data.message || 'Import failed.');
        }

        if (data.skippedAll) {
          updateAttItem(item.id, {
            status: 'skipped',
            badgeText: t('finance.sales.import.queue.statuses.skippedAll'),
          });
          return null;
        }

        const dates: string[] =
          data.importedDates || (data.businessDate ? [data.businessDate] : []);
        const rangeText = formatDateRangeShort(dates);
        const isPunchReport = data.reportType === 'DAILY_PUNCH_REPORT';

        updateAttItem(item.id, {
          status: 'imported',
          badgeText:
            dates.length > 1
              ? t('finance.sales.import.queue.statuses.importedMulti', {
                  days: dates.length,
                  range: rangeText,
                })
              : t('finance.sales.import.queue.statuses.importedSingle', {
                  date: rangeText || data.businessDate,
                }),
          detailText: isPunchReport
            ? t('attendance.import.punchImportedSummary', {
                inserted: data.insertedCount ?? 0,
                skipped: data.skippedExistingCount ?? 0,
              })
            : t('finance.sales.import.recordsCount', {
                count: data.mappedCount ?? data.recordCount ?? 0,
              }),
        });

        return dates[dates.length - 1] || data.businessDate || null;
      } catch (err: any) {
        updateAttItem(item.id, {
          status: 'error',
          badgeText: t('finance.sales.import.queue.statuses.error'),
          detailText: localizeErrorMessage(err, t, 'errors.generic'),
        });
        return null;
      }
    },
    [formatDateRangeShort, t, updateAttItem]
  );

  const startQueueUpload = useCallback(async () => {
    const readyItems = attQueue.filter((q) => q.status === 'queued');
    if (readyItems.length === 0 || uploading) return;
    setUploading(true);
    setMessage(null);
    let lastImportedDate: string | null = null;
    try {
      for (const item of readyItems) {
        const d = await executeQueueItem(item, 'fail');
        if (d) lastImportedDate = d;
      }
      if (lastImportedDate) {
        loadAttendanceCatchUp();
        if (showHistory) loadHistory();
        if (lastImportedDate !== businessDate) {
          setBusinessDate(lastImportedDate);
        } else {
          await loadDailyAttendance();
        }
      }
    } finally {
      setUploading(false);
    }
  }, [
    attQueue,
    uploading,
    executeQueueItem,
    loadAttendanceCatchUp,
    showHistory,
    loadHistory,
    businessDate,
    loadDailyAttendance,
  ]);

  const handleRetryUnmappedItem = useCallback(
    async (item: AttQueuedItem) => {
      setUploading(true);
      try {
        const d = await executeQueueItem(item, 'fail');
        if (d) {
          setUnmappedModal({ isOpen: false, itemId: null, fileName: '', unmapped: [], message: '' });
          loadAttendanceCatchUp();
          if (showHistory) loadHistory();
          if (d !== businessDate) {
            setBusinessDate(d);
          } else {
            await loadDailyAttendance();
          }
        }
      } finally {
        setUploading(false);
      }
    },
    [executeQueueItem, loadAttendanceCatchUp, showHistory, loadHistory, businessDate, loadDailyAttendance]
  );

  const handleResolveAttConflict = async (
    item: AttQueuedItem,
    mode: 'missing_only' | 'overwrite' | 'skip'
  ) => {
    if (mode === 'skip') {
      updateAttItem(item.id, {
        status: 'skipped',
        conflict: undefined,
        badgeText: t('finance.sales.import.queue.statuses.skippedAll'),
      });
      return;
    }
    setUploading(true);
    try {
      const d = await executeQueueItem(item, mode);
      if (d) {
        loadAttendanceCatchUp();
        if (showHistory) loadHistory();
        if (d !== businessDate) {
          setBusinessDate(d);
        } else {
          await loadDailyAttendance();
        }
      }
    } finally {
      setUploading(false);
    }
  };

  // Keyboard-first upload (Enter) and queue clear (Escape)
  const attReadyCount = attQueue.filter((q) => q.status === 'queued').length;
  useEffect(() => {
    if (activeView !== 'daily' || attQueue.length === 0) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const action = shouldHandleImportQueueKey(e, {
        hasStagedFiles: attQueue.length > 0,
        hasReadyFiles: attReadyCount > 0,
        isBusy: uploading,
        activeOverlayCount: getActiveOverlayCount(),
      });
      if (action === 'upload') {
        e.preventDefault();
        startQueueUpload();
      } else if (action === 'clear') {
        e.preventDefault();
        clearQueue();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeView, attQueue.length, attReadyCount, uploading, startQueueUpload, clearQueue]);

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

  // Filtered rows for daily review
  const filteredRows = rows.filter((r) => {
    const deptName = getLocalizedMasterName(r.department, locale).toLowerCase();
    const q = searchQuery.toLowerCase();
    const matchesSearch =
      !q ||
      r.name.toLowerCase().includes(q) ||
      (r.employee_code && r.employee_code.toLowerCase().includes(q)) ||
      deptName.includes(q) ||
      (r.petpooja_emp_id && String(r.petpooja_emp_id).includes(q));

    if (statusFilter === 'ALL') return matchesSearch;
    if (statusFilter === 'ATTENTION') return matchesSearch && Number(r.punch_summary?.issueCount || 0) > 0;
    if (statusFilter === 'FD') return matchesSearch && (r.status === 'FD' || r.status === 'Present' || r.status === '2P');
    if (statusFilter === 'HD') return matchesSearch && (r.status === 'HD' || r.status === 'Half Day');
    if (statusFilter === 'Absent') {
      return (
        matchesSearch &&
        (r.status === 'Absent' || r.status === 'Weekly Off' || r.status === 'Leave')
      );
    }
    return matchesSearch;
  });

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
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowHistory(!showHistory)}
                className="flex items-center gap-1.5 text-xs text-stone-700 border-stone-300"
              >
                <History className="h-3.5 w-3.5 text-stone-500" />
                {showHistory ? t('attendance.import.hideHistory') : t('attendance.import.viewHistory')}
              </Button>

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
          {/* SECTION 1: Petpooja Biometric File Import */}
          <Card className="border-stone-200 shadow-xs">
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <UploadCloud className="h-5 w-5 text-amber-600 shrink-0" />
                  <div>
                    <CardTitle className="text-base text-stone-900">
                      {t('attendance.import.title')}
                    </CardTitle>
                    <CardDescription className="text-xs text-stone-500">
                      {t('attendance.import.subtitle')}
                    </CardDescription>
                  </div>
                </div>
                <span className="text-[11px] font-mono font-medium text-stone-500 bg-stone-100 px-2 py-0.5 rounded border border-stone-200">
                  .xlsx, .xls, .csv
                </span>
              </div>
            </CardHeader>
            <CardContent className="pt-0 space-y-3">
              {/* Concise Attendance Catch-Up Strips */}
              {(attCatchUp || punchCatchUp) && (
                <div className="flex flex-wrap items-center gap-2">
                  {attCatchUp && (
                    attCatchUp.isUpToDate ? (
                      <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800">
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        <span>
                          {t('attendance.import.catchUpUpToDate', {
                            date: formatShortCalendarDate(attCatchUp.upToDateThrough, shortLocale),
                          })}
                        </span>
                      </div>
                    ) : attCatchUp.earliestMissingDate ? (
                      <button
                        type="button"
                        onClick={() => attCatchUp.earliestMissingDate && setBusinessDate(attCatchUp.earliestMissingDate)}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 text-xs font-semibold text-rose-900 cursor-pointer transition-colors"
                      >
                        <span className="h-2 w-2 rounded-full bg-rose-500 shrink-0" />
                        <span>
                          {attCatchUp.missingCount === 1
                            ? t('attendance.import.catchUpSingle', {
                                date: formatShortCalendarDate(attCatchUp.earliestMissingDate, shortLocale),
                              })
                            : t('attendance.import.catchUpFrom', {
                                date: formatShortCalendarDate(attCatchUp.earliestMissingDate, shortLocale),
                                count: attCatchUp.missingCount,
                              })}
                        </span>
                      </button>
                    ) : null
                  )}

                  {punchCatchUp && (
                    punchCatchUp.isUpToDate ? (
                      <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800">
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        <span>
                          {t('attendance.import.punchCatchUpUpToDate', {
                            date: formatShortCalendarDate(punchCatchUp.upToDateThrough, shortLocale),
                          })}
                        </span>
                      </div>
                    ) : punchCatchUp.earliestMissingDate ? (
                      <button
                        type="button"
                        onClick={() =>
                          punchCatchUp.earliestMissingDate && setBusinessDate(punchCatchUp.earliestMissingDate)
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200 text-xs font-semibold text-amber-900 cursor-pointer transition-colors"
                      >
                        <Clock className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                        <span>
                          {punchCatchUp.missingCount === 1
                            ? t('attendance.import.punchCatchUpSingle', {
                                date: formatShortCalendarDate(punchCatchUp.earliestMissingDate, shortLocale),
                              })
                            : t('attendance.import.punchCatchUpFrom', {
                                date: formatShortCalendarDate(punchCatchUp.earliestMissingDate, shortLocale),
                                count: punchCatchUp.missingCount,
                              })}
                        </span>
                      </button>
                    ) : null
                  )}
                </div>
              )}

              <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileChange}
                accept=".xlsx,.xls,.csv"
                multiple
                className="hidden"
                id="attendance-file-input"
              />

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setIsDragging(false);
                  }
                }}
                onDrop={handleFileDrop}
                onClick={() => fileInputRef.current?.click()}
                className={`border-2 border-dashed rounded-xl text-center cursor-pointer transition-all ${
                  attQueue.length > 0 ? 'p-4' : 'p-6'
                } ${
                  isDragging
                    ? 'border-amber-500 bg-amber-50/40'
                    : 'border-stone-300 hover:border-amber-400 bg-stone-50/50 hover:bg-stone-50'
                }`}
              >
                <div className="flex flex-col items-center justify-center gap-2">
                  <div className="h-10 w-10 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center">
                    <FileSpreadsheet className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-stone-800">
                      {t('attendance.import.dropzoneText')}
                    </p>
                    <p className="text-[11px] text-stone-400 mt-0.5">
                      {t('attendance.import.dropzoneHint')}
                    </p>
                  </div>
                </div>
              </div>

              {/* Staged Multi-File Attendance Queue */}
              {attQueue.length > 0 && (
                <div
                  ref={queueContainerRef}
                  tabIndex={-1}
                  className="rounded-xl border border-stone-200 bg-white overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                >
                  <div className="px-3.5 py-2 bg-stone-50 border-b border-stone-200 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-stone-900">
                        {t('attendance.import.queueTitle', { count: attQueue.length })}
                      </span>
                      {attReadyCount > 0 && !uploading && (
                        <span className="hidden sm:inline text-[11px] text-stone-500">
                          • {t('attendance.import.readyHint')}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={uploading}
                        className="h-7 px-2.5 text-[11px] gap-1"
                      >
                        <Plus className="h-3 w-3" />
                        <span>{t('attendance.import.addMore').replace(/^\+\s*/, '')}</span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={clearQueue}
                        disabled={uploading}
                        className="h-7 px-2.5 text-[11px]"
                      >
                        <span>{t('attendance.import.cancel')}</span>
                        <kbd className="hidden sm:inline-block ml-1.5 px-1 rounded bg-stone-100 border border-stone-200 text-[9px] font-mono text-stone-500">
                          {t('attendance.import.escHint')}
                        </kbd>
                      </Button>
                    </div>
                  </div>

                  <div className="divide-y divide-stone-100">
                    {attQueue.map((item) => (
                      <div key={item.id} className="p-3 space-y-2 hover:bg-stone-50/40">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="h-8 w-8 rounded-lg bg-indigo-50 text-indigo-700 flex items-center justify-center shrink-0">
                              <Fingerprint className="h-4 w-4" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-bold text-stone-900 truncate max-w-[240px] sm:max-w-sm" title={item.file.name}>
                                  {item.file.name}
                                </span>
                                {item.detectedType && item.detectedType !== 'UNKNOWN' && (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-50 text-indigo-800 border border-indigo-200">
                                    {item.detectedType === 'DAILY_PUNCH_REPORT'
                                      ? t('attendance.import.detectedPunchBadge')
                                      : t('attendance.import.detectedMasterBadge')}
                                  </span>
                                )}
                                <span className="text-[11px] font-mono text-stone-400">
                                  {(item.file.size / 1024).toFixed(1)} KB
                                </span>
                              </div>
                              {item.detailText && (
                                <p className={`text-[11px] mt-0.5 break-words ${item.status === 'error' || item.status === 'unmapped' ? 'text-rose-700 font-medium' : 'text-stone-500'}`}>
                                  {item.detailText}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                            {item.status === 'queued' && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-stone-100 text-stone-600 border border-stone-200">
                                {t('finance.sales.import.queue.statuses.queued')}
                              </span>
                            )}
                            {item.status === 'importing' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                                <RefreshCw className="h-3 w-3 animate-spin" />
                                {t('finance.sales.import.queue.statuses.importing')}
                              </span>
                            )}
                            {item.status === 'imported' && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                <CheckCircle2 className="h-3 w-3" />
                                {item.badgeText}
                              </span>
                            )}
                            {item.status === 'skipped' && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-stone-100 text-stone-600 border border-stone-200">
                                {item.badgeText}
                              </span>
                            )}
                            {item.status === 'conflict' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                                <AlertTriangle className="h-3 w-3" />
                                {item.badgeText}
                              </span>
                            )}
                            {(item.status === 'error' || item.status === 'unmapped') && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                                <AlertCircle className="h-3 w-3" />
                                {item.badgeText}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => setAttQueue((prev) => prev.filter((q) => q.id !== item.id))}
                              disabled={uploading}
                              aria-label={t('finance.sales.import.queue.removeFile')}
                              className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100 disabled:opacity-40 cursor-pointer"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {item.status === 'conflict' && item.conflict && (
                          <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                            <span className="text-amber-950 font-medium">
                              {item.conflict.missingDates.length > 0
                                ? t('finance.sales.import.queue.conflictSummary', {
                                    existing: item.conflict.existingDates.length,
                                    missing: item.conflict.missingDates.length,
                                  })
                                : t('finance.sales.import.queue.conflictAllExist', {
                                    existing: item.conflict.existingDates.length,
                                  })}
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              {item.conflict.missingDates.length > 0 && (
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={uploading}
                                  onClick={() => handleResolveAttConflict(item, 'missing_only')}
                                  className="h-7 px-2.5 text-[11px] bg-emerald-700 hover:bg-emerald-800 text-white font-semibold"
                                >
                                  {t('finance.sales.import.queue.importMissingOnly', {
                                    count: item.conflict.missingDates.length,
                                  })}
                                </Button>
                              )}
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={uploading}
                                onClick={() => handleResolveAttConflict(item, 'overwrite')}
                                className="h-7 px-2.5 text-[11px] border-amber-400 bg-white text-amber-900 hover:bg-amber-100 font-semibold"
                              >
                                {item.conflict.totalDates > 1
                                  ? t('finance.sales.import.queue.overwriteAllDates', {
                                      count: item.conflict.totalDates,
                                    })
                                  : t('attendance.import.overwriteConfirm')}
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={uploading}
                                onClick={() => handleResolveAttConflict(item, 'skip')}
                                className="h-7 px-2 text-[11px] text-stone-600"
                              >
                                {t('finance.sales.import.queue.skipFile')}
                              </Button>
                            </div>
                          </div>
                        )}

                        {item.status === 'unmapped' && item.unmapped && (
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={uploading}
                              onClick={() =>
                                setUnmappedModal({
                                  isOpen: true,
                                  itemId: item.id,
                                  fileName: item.file.name,
                                  unmapped: item.unmapped || [],
                                  message: item.detailText || '',
                                })
                              }
                              className="h-7 px-2.5 text-[11px] border-rose-300 text-rose-800 hover:bg-rose-50"
                            >
                              {t('finance.sales.import.queue.viewUnmapped', {
                                count: item.unmapped.length,
                              })}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={uploading}
                              onClick={() => handleRetryUnmappedItem(item)}
                              className="h-7 px-2.5 text-[11px] bg-amber-600 hover:bg-amber-700 text-white font-semibold gap-1"
                            >
                              <RefreshCw className={`h-3 w-3 ${uploading ? 'animate-spin' : ''}`} />
                              <span>{t('attendance.import.tryAgainAction')}</span>
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {attReadyCount > 0 && (
                    <div className="px-3.5 py-2.5 bg-stone-50/80 border-t border-stone-200 flex justify-end">
                      <Button
                        type="button"
                        size="sm"
                        data-import-upload-cta="true"
                        onClick={startQueueUpload}
                        disabled={uploading}
                        className="bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold gap-2"
                      >
                        {uploading ? (
                          <>
                            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                            <span>{t('attendance.import.uploading')}</span>
                          </>
                        ) : (
                          <>
                            <UploadCloud className="h-3.5 w-3.5" />
                            <span>
                              {attReadyCount === 1
                                ? t('attendance.import.uploadSingle')
                                : t('attendance.import.uploadPlural', { count: attReadyCount })}
                            </span>
                            <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded bg-amber-800/40 border border-amber-400/40 text-[10px] font-mono text-amber-50">
                              {t('attendance.import.enterHint')}
                            </kbd>
                          </>
                        )}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {/* SECTION 2: Import History Section (Collapsible) */}
          {showHistory && (
            <Card className="border-stone-200 shadow-xs">
              <CardHeader className="pb-3 border-b border-stone-100">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <History className="h-4 w-4 text-stone-600" />
                    <CardTitle className="text-sm font-bold text-stone-900">
                      {t('attendance.import.history.title')}
                    </CardTitle>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={loadHistory}
                    disabled={loadingHistory}
                    className="h-7 text-[11px]"
                  >
                    <RefreshCw className={`h-3 w-3 mr-1 ${loadingHistory ? 'animate-spin' : ''}`} />
                    {t('people.attendance.refresh')}
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="pt-3">
                {loadingHistory ? (
                  <div className="py-8 text-center text-xs text-stone-400">
                    {t('people.attendance.loadingHistory')}
                  </div>
                ) : historyBatches.length === 0 ? (
                  <div className="py-8 text-center text-xs text-stone-400">
                    {t('people.attendance.noImportHistory')}
                  </div>
                ) : (
                  <div
                    tabIndex={0}
                    role="region"
                    aria-label={t('attendance.import.history.title')}
                    className="overflow-x-auto"
                  >
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-stone-200 text-stone-500 font-semibold bg-stone-50/50">
                          <th scope="col" className="py-2 px-3">{t('attendance.import.history.date')}</th>
                          <th scope="col" className="py-2 px-3">{t('attendance.import.history.fileName')}</th>
                          <th scope="col" className="py-2 px-3 text-center">{t('attendance.import.history.records')}</th>
                          <th scope="col" className="py-2 px-3 text-center">{t('attendance.import.history.breakdown')}</th>
                          <th scope="col" className="py-2 px-3">{t('attendance.import.history.importedAt')}</th>
                          <th scope="col" className="py-2 px-3 font-mono">{t('attendance.import.history.checksum')}</th>
                          <th scope="col" className="py-2 px-3 text-right">{t('people.attendance.historyAction')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {historyBatches.map((b) => (
                          <tr key={b.id} className="hover:bg-stone-50/80">
                            <td className="py-2 px-3 font-bold text-stone-900 whitespace-nowrap">
                              {b.business_date ? String(b.business_date).substring(0, 10) : '—'}
                            </td>
                            <td className="py-2 px-3 text-stone-700">{b.file_name}</td>
                            <td className="py-2 px-3 text-center font-semibold text-stone-800">{b.record_count}</td>
                            <td className="py-2 px-3 text-center whitespace-nowrap">
                              <span className="text-emerald-700 font-semibold">{b.fd_count} FD</span>
                              {' / '}
                              <span className="text-amber-700 font-semibold">{b.hd_count} HD</span>
                              {' / '}
                              <span className="text-rose-700 font-semibold">{b.absent_count} Abs</span>
                            </td>
                            <td className="py-2 px-3 text-stone-500 text-[11px] whitespace-nowrap">
                              {new Date(b.created_at).toLocaleString()}
                            </td>
                            <td className="py-2 px-3 font-mono text-[10px] text-stone-400">
                              {b.file_checksum.substring(0, 12)}...
                            </td>
                            <td className="py-2 px-3 text-right whitespace-nowrap">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  const dStr = b.business_date
                                    ? String(b.business_date).substring(0, 10)
                                    : '';
                                  if (dStr) setBusinessDate(dStr);
                                }}
                                className="h-6 px-2 text-[10px]"
                              >
                                {t('people.attendance.viewDay')}
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {punchBatches.length > 0 && (
                  <div className="pt-4 mt-4 border-t border-stone-200 space-y-2">
                    <div className="text-xs font-bold text-stone-800 flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 text-amber-600" />
                      <span>{t('attendance.import.detectedPunchBadge')}</span>
                    </div>
                    <div className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-stone-50/40">
                      {punchBatches.slice(0, 15).map((pb) => (
                        <div key={pb.id} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <span className="font-mono font-bold text-stone-900">
                              {String(pb.date_from).slice(0, 10)} → {String(pb.date_to).slice(0, 10)}
                            </span>
                            <span className="ml-2 text-stone-600">{pb.file_name}</span>
                          </div>
                          <div className="text-[11px] font-mono text-stone-600">
                            {t('attendance.import.punchImportedSummary', {
                              inserted: pb.inserted_count ?? 0,
                              skipped: pb.skipped_existing_count ?? 0,
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* SECTION 3: Daily Attendance Review & Admin Override */}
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
              {loading ? (
                <div className="py-16 text-center text-xs text-stone-400 flex items-center justify-center gap-2">
                  <RefreshCw className="h-4 w-4 animate-spin text-amber-600" />
                  {t('people.attendance.loadingDaily')}
                </div>
              ) : filteredRows.length === 0 ? (
                <div className="py-16 text-center text-xs text-stone-400">
                  {t('attendance.messages.notReported', { date: businessDate })}
                </div>
              ) : (
                <div
                  tabIndex={0}
                  role="region"
                  aria-label={t('people.attendance.reviewTitle', { date: businessDate })}
                  className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                >
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-stone-200 text-stone-500 font-semibold bg-stone-50/50">
                        <th scope="col" className="py-2.5 px-3">{t('attendance.table.petpoojaId')}</th>
                        <th scope="col" className="py-2.5 px-3">{t('attendance.table.staffMember')}</th>
                        <th scope="col" className="py-2.5 px-3">{t('attendance.table.deptRole')}</th>
                        <th scope="col" className="py-2.5 px-3">{t('people.attendance.shiftCol')}</th>
                        <th scope="col" className="py-2.5 px-3 text-center">{t('attendance.table.status')}</th>
                        <th scope="col" className="py-2.5 px-3 text-center">{t('attendance.table.punchIn')}</th>
                        <th scope="col" className="py-2.5 px-3 text-center">{t('attendance.table.punchOut')}</th>
                        <th scope="col" className="py-2.5 px-3 text-center">{t('attendance.table.workingHours')}</th>
                        <th scope="col" className="py-2.5 px-3 text-center">{t('attendance.table.breakHours')}</th>
                        <th scope="col" className="py-2.5 px-3 text-center">{t('attendance.table.attendance')}</th>
                        <th scope="col" className="py-2.5 px-3 text-right">{t('attendance.table.source')}</th>
                        {isAdmin && (
                          <th scope="col" className="py-2.5 px-3 text-right">
                            {t('people.attendance.actionsCol')}
                          </th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {filteredRows.map((r) => {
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
                      })}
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

      {/* MODAL 2: Unmapped Employees Quick-Add, Link & Retry Modal */}
      <UnmappedStaffModal
        isOpen={unmappedModal.isOpen}
        onClose={() =>
          setUnmappedModal({ isOpen: false, itemId: null, fileName: '', unmapped: [], message: '' })
        }
        fileName={unmappedModal.fileName}
        unmapped={unmappedModal.unmapped}
        retrying={uploading}
        onRetryImport={async () => {
          const target = attQueue.find((q) => q.id === unmappedModal.itemId);
          if (!target) {
            setUnmappedModal({ isOpen: false, itemId: null, fileName: '', unmapped: [], message: '' });
            return;
          }
          await handleRetryUnmappedItem(target);
        }}
      />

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
