'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { formatINR } from '@/lib/utils';
import { SalesImportBatch } from '@/lib/types/sales';
import { useI18n } from '@/lib/i18n/context';
import { useAppRole } from '@/components/layout/AppShell';
import {
  UploadCloud,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  RefreshCw,
  X,
  History,
  Trash2,
  ChevronDown,
  ChevronUp,
  Plus,
  FileDiff,
  Fingerprint,
  CreditCard,
} from 'lucide-react';
import { MonthlyReportCalendar } from '@/components/sales/MonthlyReportCalendar';
import { MultidayDiffReviewCard } from '@/components/sales/MultidayImportPanel';
import { UnmappedStaffModal } from '@/components/people/UnmappedStaffModal';
import { useModalKeyboard, getActiveOverlayCount } from '@/lib/keyboard/modal-stack';
import { shouldHandleImportQueueKey } from '@/lib/keyboard/import-queue-keys';
import { localizeErrorMessage } from '@/lib/i18n/error-message';
import {
  detectPetpoojaFileType,
  DetectedPetpoojaReportType,
  DetectedUploadRouteCategory,
} from '@/lib/petpooja/client-detect';
import { formatShortCalendarDate } from '@/lib/sales/petpooja-completeness';
import type { MultidayDiffPreview } from '@/lib/sales/multiday-diff';
import {
  shouldAutoApplyMultidayPreview,
  buildMultidayAutoApplyPayload,
  sortPendingImportsByDependency,
  type DateOverlapDiffEntry,
  type ImportConflictMode,
} from '@/lib/sales/smart-import-diff';

interface SalesImportSectionProps {
  onImportSuccess?: () => void;
}

type QueueItemStatus =
  | 'queued'
  | 'importing'
  | 'imported'
  | 'up_to_date'
  | 'diff_detected'
  | 'skipped'
  | 'diff_ready'
  | 'applied'
  | 'conflict'
  | 'unmapped'
  | 'permission_denied'
  | 'error';

interface QueueConflictInfo {
  isMultiDayConflict: boolean;
  existingDates: string[];
  missingDates: string[];
  totalDates: number;
  existingBatch?: any;
  expectedRevision?: number;
  message?: string;
}

interface QueuedImportItem {
  id: string;
  file: File;
  detecting: boolean;
  detectedType: DetectedPetpoojaReportType;
  category: DetectedUploadRouteCategory;
  status: QueueItemStatus;
  statusBadgeText?: string;
  detailText?: string;
  importedDates?: string[];
  preservedDates?: string[];
  diffDates?: DateOverlapDiffEntry[];
  conflict?: QueueConflictInfo;
  diffPreview?: MultidayDiffPreview;
  unmappedEmployees?: any[];
}

function formatDateRangeShort(dates: string[], locale: 'en' | 'hi'): string {
  if (!dates || dates.length === 0) return '';
  const sorted = [...dates].sort();
  if (sorted.length === 1) return formatShortCalendarDate(sorted[0], locale);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const [, m1, d1] = first.split('-');
  const [, m2] = last.split('-');
  if (m1 === m2 && locale === 'en') {
    return `${Number(d1)}–${formatShortCalendarDate(last, locale)}`;
  }
  return `${formatShortCalendarDate(first, locale)} – ${formatShortCalendarDate(last, locale)}`;
}

export function SalesImportSection({ onImportSuccess }: SalesImportSectionProps) {
  const { t, locale } = useI18n();
  const { hasPermission } = useAppRole();
  const canImportAttendance = hasPermission('people.attendance');
  const shortLocale = locale === 'hi' ? 'hi' : 'en';

  const [queue, setQueue] = useState<QueuedImportItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessingQueue, setIsProcessingQueue] = useState(false);
  const [activeDiffItemId, setActiveDiffItemId] = useState<string | null>(null);
  const [applyingDiff, setApplyingDiff] = useState(false);
  const [expandedDiffKeys, setExpandedDiffKeys] = useState<Set<string>>(() => new Set());
  const [confirmBulkRemoval, setConfirmBulkRemoval] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ current: number; total: number } | null>(null);
  const [bannerMessage, setBannerMessage] = useState<{
    type: 'success' | 'error' | 'warning';
    text: string;
  } | null>(null);

  const [unmappedModal, setUnmappedModal] = useState<{
    isOpen: boolean;
    itemId: string | null;
    fileName: string;
    unmapped: any[];
  }>({ isOpen: false, itemId: null, fileName: '', unmapped: [] });

  const [batchToDelete, setBatchToDelete] = useState<SalesImportBatch | null>(null);
  const [deleting, setDeleting] = useState(false);

  useModalKeyboard(Boolean(batchToDelete), () => {
    if (!deleting) setBatchToDelete(null);
  });

  const [batches, setBatches] = useState<SalesImportBatch[]>([]);
  const [loadingBatches, setLoadingBatches] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [calendarRefreshKey, setCalendarRefreshKey] = useState(0);

  const deleteRetry = useRef<{ id: string; request: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const queueContainerRef = useRef<HTMLDivElement>(null);
  const diffApplyTriggerRef = useRef<(() => void) | null>(null);

  const loadBatches = useCallback(async () => {
    setLoadingBatches(true);
    try {
      const res = await fetch('/api/finance/sales/import?limit=100');
      const data = await res.json();
      if (res.ok) {
        setBatches(data.batches || []);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingBatches(false);
    }
  }, []);

  useEffect(() => {
    if (showHistory) {
      loadBatches();
    }
  }, [showHistory, loadBatches]);

  const formatReportTypeLabel = useCallback(
    (type: string) => {
      switch (type) {
        case 'HOURLY_ITEM_SALES':
          return t('finance.sales.import.reportTypes.hourlyItemSales');
        case 'ORDERS_MASTER':
          return t('finance.sales.import.reportTypes.ordersMaster');
        case 'EXECUTIVE_SUMMARY':
          return t('finance.sales.import.reportTypes.executiveSummary');
        case 'MENU_MASTER':
          return t('finance.sales.import.reportTypes.menuMaster');
        case 'ITEM_ORDER_DETAILS':
          return t('finance.sales.import.reportTypes.itemOrderDetails');
        case 'KOT_ITEMWISE':
          return t('finance.sales.import.reportTypes.kotItemwise');
        case 'ATTENDANCE_MASTER':
          return t('finance.sales.import.queue.detectedTypes.ATTENDANCE_MASTER');
        case 'DAILY_PUNCH_REPORT':
          return t('finance.sales.import.queue.detectedTypes.DAILY_PUNCH_REPORT');
        case 'COMPLIMENTARY_ORDERS':
          return t('finance.sales.import.queue.detectedTypes.COMPLIMENTARY_ORDERS');
        case 'DISCOUNTED_ORDERS':
          return t('finance.sales.import.queue.detectedTypes.DISCOUNTED_ORDERS');
        case 'DUE_PAYMENTS':
          return t('finance.sales.import.queue.detectedTypes.DUE_PAYMENTS');
        case 'ORDER_PRINT_COUNTS':
          return t('finance.sales.import.queue.detectedTypes.ORDER_PRINT_COUNTS');
        case 'ORDER_AUDIT_ITEMWISE':
          return t('finance.sales.import.queue.detectedTypes.ORDER_AUDIT_ITEMWISE');
        case 'PAYTM_TRANSACTIONS':
          return t('finance.sales.import.queue.detectedTypes.PAYTM_TRANSACTIONS');
        default:
          return t('finance.sales.import.queue.detectedTypes.UNKNOWN');
      }
    },
    [t]
  );

  const enqueueFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const incoming = Array.from(fileList).filter((f) =>
        /\.(xlsx|xls|csv)$/i.test(f.name)
      );
      if (incoming.length === 0) return;

      setBannerMessage(null);
      const newItems: QueuedImportItem[] = incoming.map((file) => ({
        id: crypto.randomUUID(),
        file,
        detecting: true,
        detectedType: 'UNKNOWN',
        category: 'unknown',
        status: 'queued',
      }));

      setQueue((prev) => [...prev, ...newItems]);

      // Focus queue container cleanly so pressing Enter starts upload immediately
      window.requestAnimationFrame(() => {
        queueContainerRef.current?.focus({ preventScroll: true });
      });

      // Instant client-side report type detection in parallel
      await Promise.all(
        newItems.map(async (item) => {
          const detected = await detectPetpoojaFileType(item.file);
          setQueue((prev) =>
            prev.map((q) => {
              if (q.id !== item.id) return q;
              const noAttPerm =
                detected.category === 'attendance' && !canImportAttendance;
              return {
                ...q,
                detecting: false,
                detectedType: detected.reportType,
                category: detected.category,
                status: noAttPerm ? 'permission_denied' : q.status,
                detailText: noAttPerm
                  ? t('finance.sales.import.queue.attendanceNoPerm')
                  : undefined,
              };
            })
          );
        })
      );
    },
    [canImportAttendance, t]
  );

  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      enqueueFiles(e.dataTransfer.files);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      enqueueFiles(e.target.files);
    }
    e.target.value = '';
  };

  const removeQueueItem = (id: string) => {
    setQueue((prev) => prev.filter((q) => q.id !== id));
    if (activeDiffItemId === id) {
      setActiveDiffItemId(null);
    }
  };

  const clearQueue = useCallback(() => {
    if (isProcessingQueue || applyingDiff) return;
    setQueue([]);
    setActiveDiffItemId(null);
    setBannerMessage(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [isProcessingQueue, applyingDiff]);

  const updateItem = useCallback((id: string, patch: Partial<QueuedImportItem>) => {
    setQueue((prev) => prev.map((q) => (q.id === id ? { ...q, ...patch } : q)));
  }, []);

  const refreshAfterSuccess = useCallback(() => {
    setCalendarRefreshKey((k) => k + 1);
    if (showHistory) {
      loadBatches();
    }
    onImportSuccess?.();
  }, [showHistory, loadBatches, onImportSuccess]);

  const processSingleItem = useCallback(
    async (
      item: QueuedImportItem,
      conflictMode: ImportConflictMode = 'smart',
      targetDates?: string[]
    ): Promise<boolean> => {
      // Ensure detection completed if user hit Enter ultra-fast
      let resolvedCategory = item.category;
      let resolvedType = item.detectedType;
      if (item.detecting || resolvedType === 'UNKNOWN') {
        const det = await detectPetpoojaFileType(item.file);
        resolvedCategory = det.category;
        resolvedType = det.reportType;
        updateItem(item.id, {
          detecting: false,
          category: resolvedCategory,
          detectedType: resolvedType,
        });
      }

      if (resolvedCategory === 'attendance' && !canImportAttendance) {
        updateItem(item.id, {
          status: 'permission_denied',
          detailText: t('finance.sales.import.queue.attendanceNoPerm'),
        });
        return false;
      }

      updateItem(item.id, { status: 'importing', detailText: undefined, conflict: undefined });

      try {
        // 0. Paytm Settlement / Transaction CSV -> /api/finance/paytm/import
        if (resolvedCategory === 'paytm') {
          const formData = new FormData();
          formData.append('file', item.file);
          const res = await fetch('/api/finance/paytm/import', {
            method: 'POST',
            body: formData,
            credentials: 'include',
          });
          const data = await res.json();
          if (!res.ok || data.error) {
            throw new Error(data.error || t('finance.sales.import.failedImport'));
          }
          const dates: string[] = Array.isArray(data.businessDates) ? data.businessDates : [];
          const rangeText = formatDateRangeShort(dates, shortLocale);
          const importedCount = Number(data.insertedCount ?? data.totalValid ?? 0);
          const updatedCount = Number(data.updatedCount ?? 0);
          const autoBillMatches = Number(data.autoBillMatches ?? 0);
          const autoAdvancesCreated = Number(data.autoAdvancesCreated ?? 0);
          const unresolvedCount = Number(data.unresolvedCount ?? 0);
          const skippedCount = Number(data.skippedCount ?? 0);
          const badgeText =
            dates.length > 1
              ? t('finance.sales.import.queue.statuses.importedMulti', {
                  days: dates.length,
                  range: rangeText,
                })
              : dates.length === 1
              ? t('finance.sales.import.queue.statuses.importedSingle', {
                  date: rangeText,
                })
              : t('finance.sales.import.queue.statuses.applied', {
                  inserted: importedCount,
                  updated: updatedCount,
                });
          updateItem(item.id, {
            status: 'imported',
            importedDates: dates,
            statusBadgeText: badgeText,
            detailText: t('finance.sales.import.queue.paytmSummary', {
              imported: importedCount + updatedCount,
              matched: autoBillMatches,
              advances: autoAdvancesCreated,
              unresolved: unresolvedCount,
              skipped: skippedCount,
            }),
          });
          return true;
        }

        // 1. Multi-Day Audit Reports -> Preview Diff (auto-apply when zero changed rows)
        if (resolvedCategory === 'multiday') {
          const formData = new FormData();
          formData.append('file', item.file);
          const res = await fetch('/api/finance/sales/multiday-import/preview', {
            method: 'POST',
            body: formData,
            credentials: 'include',
          });
          const data = await res.json();
          if (!res.ok || data.error) {
            throw new Error(data.error || t('finance.sales.multidayImport.previewFailed'));
          }
          const preview = (data.preview || data) as MultidayDiffPreview;

          if (shouldAutoApplyMultidayPreview(preview)) {
            const payload = buildMultidayAutoApplyPayload(preview);
            const applyRes = await fetch('/api/finance/sales/multiday-import/apply', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'include',
              body: JSON.stringify(payload),
            });
            const applyData = await applyRes.json();
            if (!applyRes.ok || !applyData.success) {
              throw new Error(applyData.error || t('finance.sales.multidayImport.applyFailed'));
            }
            const inserted = applyData.insertedCount ?? preview.summary.newCount;
            const unchanged = applyData.unchangedCount ?? preview.summary.unchangedCount;
            if (inserted > 0) {
              updateItem(item.id, {
                status: 'applied',
                diffDates: undefined,
                statusBadgeText: t('finance.sales.import.queue.statuses.applied', {
                  inserted,
                  updated: 0,
                }),
                detailText: t('finance.sales.import.queue.multidayAutoAppliedDetail', {
                  newCount: inserted,
                  unchangedCount: unchanged,
                }),
              });
            } else {
              updateItem(item.id, {
                status: 'up_to_date',
                diffDates: undefined,
                statusBadgeText: t('finance.sales.import.queue.statuses.upToDate'),
                detailText: t('finance.sales.import.queue.multidayUpToDateDetail', {
                  unchangedCount: unchanged,
                }),
              });
            }
            return true;
          }

          updateItem(item.id, {
            status: 'diff_ready',
            diffPreview: preview,
            statusBadgeText: t('finance.sales.import.queue.statuses.diffReady'),
            detailText: `${preview.dateFrom} – ${preview.dateTo} · +${preview.summary.newCount} / ~${preview.summary.changedCount}`,
          });
          setActiveDiffItemId((cur) => cur || item.id);
          return false;
        }

        // 2. Biometric Attendance -> /api/people/attendance/import
        if (resolvedCategory === 'attendance') {
          const formData = new FormData();
          formData.append('file', item.file);
          formData.append('conflict_mode', conflictMode);
          if (conflictMode === 'overwrite') formData.append('overwrite', 'true');
          if (targetDates && targetDates.length > 0) {
            formData.append('target_dates', JSON.stringify(targetDates));
          }
          const res = await fetch('/api/people/attendance/import', {
            method: 'POST',
            body: formData,
          });
          const data = await res.json();

          if (res.status === 409 && data.isDuplicate) {
            const existingDates = data.existingDates || (data.existingBatch?.business_date ? [String(data.existingBatch.business_date).slice(0, 10)] : []);
            const missingDates = data.missingDates || [];
            updateItem(item.id, {
              status: 'conflict',
              statusBadgeText: t('finance.sales.import.queue.statuses.conflict'),
              conflict: {
                isMultiDayConflict: Boolean(data.isMultiDayConflict),
                existingDates,
                missingDates,
                totalDates: data.totalDates || existingDates.length + missingDates.length || 1,
                existingBatch: data.existingBatch,
                message: data.message,
              },
            });
            return false;
          }

          if (res.status === 422 && data.error === 'UNMAPPED_EMPLOYEES') {
            const unmappedList = data.unmapped || [];
            updateItem(item.id, {
              status: 'unmapped',
              statusBadgeText: t('finance.sales.import.queue.statuses.unmapped'),
              unmappedEmployees: unmappedList,
              detailText: data.message,
            });
            setUnmappedModal({
              isOpen: true,
              itemId: item.id,
              fileName: item.file.name,
              unmapped: unmappedList,
            });
            return false;
          }

          if (!res.ok) {
            throw new Error(data.error || data.message || t('finance.sales.import.failedImport'));
          }

          const preserved: string[] = data.preservedDates || [];
          const diffs: DateOverlapDiffEntry[] = Array.isArray(data.diffDates) ? data.diffDates : [];
          const rawDates: string[] = data.importedDates || (data.businessDate ? [data.businessDate] : []);
          const dates =
            targetDates && targetDates.length > 0 && item.importedDates?.length
              ? Array.from(new Set([...item.importedDates, ...rawDates])).sort()
              : rawDates;

          if (diffs.length > 0) {
            const rangeText = formatDateRangeShort(dates, shortLocale);
            const parts: string[] = [];
            if (dates.length > 0) {
              parts.push(
                dates.length > 1
                  ? t('finance.sales.import.queue.statuses.importedMulti', {
                      days: dates.length,
                      range: rangeText,
                    })
                  : t('finance.sales.import.queue.statuses.importedSingle', {
                      date: rangeText || data.businessDate,
                    })
              );
            }
            if (preserved.length > 0) {
              parts.push(t('finance.sales.import.queue.preservedNote', { count: preserved.length }));
            }
            updateItem(item.id, {
              status: 'diff_detected',
              importedDates: dates,
              preservedDates: preserved,
              diffDates: diffs,
              statusBadgeText:
                diffs.length === 1
                  ? t('finance.sales.import.queue.statuses.differs', { count: 1 })
                  : t('finance.sales.import.queue.statuses.differsPlural', { count: diffs.length }),
              detailText: parts.join(' · ') || undefined,
            });
            return rawDates.length > 0;
          }

          if (data.upToDate || data.skippedAll) {
            const count = preserved.length || (data.existingDates?.length ?? 1);
            updateItem(item.id, {
              status: 'up_to_date',
              preservedDates: preserved.length > 0 ? preserved : data.existingDates,
              diffDates: undefined,
              statusBadgeText: t('finance.sales.import.queue.statuses.upToDate'),
              detailText: t('finance.sales.import.queue.upToDateDetail', { count }),
            });
            return false;
          }

          const rangeText = formatDateRangeShort(dates, shortLocale);
          const isDailyPunch = data.reportType === 'DAILY_PUNCH_REPORT';
          const baseDetail = isDailyPunch
            ? t('attendance.import.punchImportedSummary', {
                inserted: data.insertedCount ?? 0,
                skipped: data.skippedExistingCount ?? 0,
              })
            : t('finance.sales.import.recordsCount', {
                count: data.mappedCount ?? data.recordCount ?? 0,
              });
          const detailText =
            preserved.length > 0
              ? `${baseDetail} · ${t('finance.sales.import.queue.preservedNote', { count: preserved.length })}`
              : baseDetail;
          updateItem(item.id, {
            status: 'imported',
            importedDates: dates,
            preservedDates: preserved,
            diffDates: undefined,
            statusBadgeText:
              dates.length > 1
                ? t('finance.sales.import.queue.statuses.importedMulti', {
                    days: dates.length,
                    range: rangeText,
                  })
                : t('finance.sales.import.queue.statuses.importedSingle', {
                    date: rangeText || data.businessDate,
                  }),
            detailText,
          });
          return true;
        }

        // 3. Daily / Row-Level Sales & Menu Master -> /api/finance/sales/import
        const formData = new FormData();
        formData.append('file', item.file);
        formData.append('request_id', crypto.randomUUID());
        const expectedRev =
          conflictMode === 'overwrite'
            ? (item.conflict?.expectedRevision ??
                item.conflict?.existingBatch?.revision ??
                item.diffDates?.[0]?.expectedRevision ??
                0)
            : (item.conflict?.expectedRevision ?? 0);
        formData.append('expected_revision', String(expectedRev));
        formData.append('conflict_mode', conflictMode);
        if (conflictMode === 'overwrite') formData.append('overwrite', 'true');
        if (targetDates && targetDates.length > 0) {
          formData.append('target_dates', JSON.stringify(targetDates));
        }

        const res = await fetch('/api/finance/sales/import', {
          method: 'POST',
          body: formData,
        });
        const data = await res.json();

        if (res.status === 409 && (data.isDuplicate || data.code === 'REVISION_CONFLICT')) {
          const existingDates =
            data.existingDates ||
            (data.existingBatch?.business_date ? [String(data.existingBatch.business_date).slice(0, 10)] : []);
          const missingDates = data.missingDates || [];
          updateItem(item.id, {
            status: 'conflict',
            statusBadgeText: t('finance.sales.import.queue.statuses.conflict'),
            conflict: {
              isMultiDayConflict: Boolean(data.isMultiDayConflict),
              existingDates,
              missingDates,
              totalDates: data.totalDates || existingDates.length + missingDates.length || 1,
              existingBatch: data.existingBatch,
              expectedRevision: data.expectedRevision,
              message: data.code ? t(`marketing.errors.${data.code}`) : data.message,
            },
          });
          return false;
        }

        if (!res.ok) {
          if (data.code === 'MULTI_DAY_EXECUTIVE_SUMMARY_UNSUPPORTED') {
            throw new Error(t('finance.sales.import.queue.execMultiDayError'));
          }
          throw new Error(
            (data.code ? t(`marketing.errors.${data.code}`) : data.error) ||
              t('finance.sales.import.failedImport')
          );
        }

        if (data.streamlined) {
          updateItem(item.id, {
            status: 'up_to_date',
            diffDates: undefined,
            statusBadgeText: t('finance.sales.import.queue.statuses.upToDate'),
            detailText: data.message,
          });
          return false;
        }

        const preserved: string[] = data.preservedDates || [];
        const diffs: DateOverlapDiffEntry[] = Array.isArray(data.diffDates) ? data.diffDates : [];
        const rawDates: string[] =
          data.importedDates || (data.batch?.business_date ? [data.batch.business_date] : data.businessDate ? [data.businessDate] : []);
        const dates =
          targetDates && targetDates.length > 0 && item.importedDates?.length
            ? Array.from(new Set([...item.importedDates, ...rawDates])).sort()
            : rawDates;

        if (diffs.length > 0) {
          const rangeText = formatDateRangeShort(dates, shortLocale);
          const parts: string[] = [];
          if (dates.length > 0) {
            parts.push(
              dates.length > 1
                ? t('finance.sales.import.queue.statuses.importedMulti', {
                    days: dates.length,
                    range: rangeText,
                  })
                : t('finance.sales.import.queue.statuses.importedSingle', {
                    date: rangeText || data.businessDate || '—',
                  })
            );
          }
          if (preserved.length > 0) {
            parts.push(t('finance.sales.import.queue.preservedNote', { count: preserved.length }));
          }
          updateItem(item.id, {
            status: 'diff_detected',
            importedDates: dates,
            preservedDates: preserved,
            diffDates: diffs,
            statusBadgeText:
              diffs.length === 1
                ? t('finance.sales.import.queue.statuses.differs', { count: 1 })
                : t('finance.sales.import.queue.statuses.differsPlural', { count: diffs.length }),
            detailText: parts.join(' · ') || undefined,
          });
          return rawDates.length > 0;
        }

        if (data.upToDate || data.skippedAll) {
          const count = preserved.length || (data.existingDates?.length ?? 1);
          updateItem(item.id, {
            status: 'up_to_date',
            preservedDates: preserved.length > 0 ? preserved : data.existingDates,
            diffDates: undefined,
            statusBadgeText: t('finance.sales.import.queue.statuses.upToDate'),
            detailText: t('finance.sales.import.queue.upToDateDetail', { count }),
          });
          return false;
        }

        const rangeText = formatDateRangeShort(dates, shortLocale);
        const isMenu = data.reportType === 'MENU_MASTER' || data.batch?.report_type === 'MENU_MASTER';
        const baseDetail = t('finance.sales.import.recordsCount', {
          count: data.recordCount ?? data.batch?.record_count ?? 0,
        });
        const detailText =
          preserved.length > 0
            ? `${baseDetail} · ${t('finance.sales.import.queue.preservedNote', { count: preserved.length })}`
            : baseDetail;

        updateItem(item.id, {
          status: 'imported',
          importedDates: dates,
          preservedDates: preserved,
          diffDates: undefined,
          statusBadgeText: isMenu
            ? t('finance.sales.import.queue.statuses.importedSingle', {
                date: t('finance.sales.import.reportTypes.menuMaster'),
              })
            : dates.length > 1
            ? t('finance.sales.import.queue.statuses.importedMulti', {
                days: dates.length,
                range: rangeText,
              })
            : t('finance.sales.import.queue.statuses.importedSingle', {
                date: rangeText || data.businessDate || '—',
              }),
          detailText,
        });
        return true;
      } catch (err: any) {
        updateItem(item.id, {
          status: 'error',
          statusBadgeText: t('finance.sales.import.queue.statuses.error'),
          detailText: localizeErrorMessage(err, t, 'finance.sales.import.failedImport'),
        });
        return false;
      }
    },
    [canImportAttendance, shortLocale, t, updateItem]
  );

  const startQueueUpload = useCallback(async () => {
    const readyItems = queue.filter((q) => q.status === 'queued');
    if (readyItems.length === 0 || isProcessingQueue) return;

    setIsProcessingQueue(true);
    setBannerMessage(null);
    let anyImported = false;

    try {
      for (const item of readyItems) {
        const ok = await processSingleItem(item, 'smart');
        if (ok) anyImported = true;
      }
      if (anyImported) {
        refreshAfterSuccess();
      }
    } finally {
      setIsProcessingQueue(false);
    }
  }, [queue, isProcessingQueue, processSingleItem, refreshAfterSuccess]);

  const handleResolveConflict = async (
    item: QueuedImportItem,
    mode: 'missing_only' | 'overwrite' | 'skip'
  ) => {
    if (mode === 'skip') {
      updateItem(item.id, {
        status: 'skipped',
        conflict: undefined,
        statusBadgeText: t('finance.sales.import.queue.statuses.skippedAll'),
      });
      return;
    }
    setIsProcessingQueue(true);
    try {
      const ok = await processSingleItem(item, mode);
      if (ok) {
        refreshAfterSuccess();
      }
    } finally {
      setIsProcessingQueue(false);
    }
  };

  const handleRetryQueueItem = useCallback(
    async (item: QueuedImportItem) => {
      setIsProcessingQueue(true);
      try {
        const ok = await processSingleItem(item, 'smart');
        if (ok) {
          setUnmappedModal({ isOpen: false, itemId: null, fileName: '', unmapped: [] });
          refreshAfterSuccess();
        }
      } finally {
        setIsProcessingQueue(false);
      }
    },
    [processSingleItem, refreshAfterSuccess]
  );

  const handleOverwriteDiffDates = useCallback(
    async (item: QueuedImportItem) => {
      const targets = (item.diffDates || []).map((d) => d.date);
      if (targets.length === 0) return;
      setIsProcessingQueue(true);
      try {
        const ok = await processSingleItem(item, 'overwrite', targets);
        if (ok) refreshAfterSuccess();
      } finally {
        setIsProcessingQueue(false);
      }
    },
    [processSingleItem, refreshAfterSuccess]
  );

  const handleKeepSavedDiff = useCallback(
    (item: QueuedImportItem) => {
      const imported = item.importedDates || [];
      const preserved = item.preservedDates || [];
      const diffOnlyDates = (item.diffDates || []).map((d) => d.date);
      const totalPreserved = preserved.length + diffOnlyDates.length;
      if (imported.length > 0) {
        const rangeText = formatDateRangeShort(imported, shortLocale);
        updateItem(item.id, {
          status: 'imported',
          diffDates: undefined,
          preservedDates: Array.from(new Set([...preserved, ...diffOnlyDates])),
          statusBadgeText:
            imported.length > 1
              ? t('finance.sales.import.queue.statuses.importedMulti', {
                  days: imported.length,
                  range: rangeText,
                })
              : t('finance.sales.import.queue.statuses.importedSingle', {
                  date: rangeText || '—',
                }),
          detailText:
            totalPreserved > 0
              ? t('finance.sales.import.queue.preservedNote', { count: totalPreserved })
              : undefined,
        });
      } else {
        updateItem(item.id, {
          status: 'up_to_date',
          diffDates: undefined,
          preservedDates: Array.from(new Set([...preserved, ...diffOnlyDates])),
          statusBadgeText: t('finance.sales.import.queue.statuses.upToDate'),
          detailText: t('finance.sales.import.queue.upToDateDetail', {
            count: totalPreserved || 1,
          }),
        });
      }
    },
    [shortLocale, t, updateItem]
  );

  const handleOverwriteUpToDate = useCallback(
    async (item: QueuedImportItem) => {
      setIsProcessingQueue(true);
      try {
        const ok = await processSingleItem(
          item,
          'overwrite',
          item.preservedDates && item.preservedDates.length > 0 ? item.preservedDates : undefined
        );
        if (ok) refreshAfterSuccess();
      } finally {
        setIsProcessingQueue(false);
      }
    },
    [processSingleItem, refreshAfterSuccess]
  );

  const toggleDiffExpand = useCallback((key: string) => {
    setExpandedDiffKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const pendingDecisionItems = useMemo(
    () => queue.filter((q) => q.status === 'diff_detected' || q.status === 'diff_ready'),
    [queue]
  );

  const filesWithRemovalsCount = useMemo(
    () =>
      pendingDecisionItems.filter(
        (item) =>
          item.status === 'diff_detected' &&
          Array.isArray(item.diffDates) &&
          item.diffDates.some((d) => (d.removedCount ?? 0) > 0)
      ).length,
    [pendingDecisionItems]
  );

  const executeUpdateAllPending = useCallback(async () => {
    const ordered = sortPendingImportsByDependency(pendingDecisionItems);
    if (ordered.length === 0) return;
    setConfirmBulkRemoval(false);
    setIsProcessingQueue(true);
    setBulkProgress({ current: 0, total: ordered.length });
    let anySucceeded = false;

    try {
      for (let i = 0; i < ordered.length; i++) {
        const item = ordered[i];
        setBulkProgress({ current: i + 1, total: ordered.length });

        if (item.status === 'diff_detected') {
          const targets = (item.diffDates || []).map((d) => d.date);
          if (targets.length === 0) continue;
          try {
            const ok = await processSingleItem(item, 'overwrite', targets);
            if (ok) anySucceeded = true;
          } catch (err: any) {
            updateItem(item.id, {
              status: 'error',
              statusBadgeText: t('finance.sales.import.queue.statuses.error'),
              detailText: err?.message || t('finance.sales.multidayImport.applyFailed'),
            });
          }
        } else if (item.status === 'diff_ready' && item.diffPreview) {
          const preview = item.diffPreview;
          updateItem(item.id, {
            status: 'importing',
            statusBadgeText: t('finance.sales.import.queue.statuses.importing'),
          });
          try {
            const res = await fetch('/api/finance/sales/multiday-import/apply', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'include',
              body: JSON.stringify({
                reportType: preview.reportType,
                fileName: preview.fileName,
                fileChecksum: preview.fileChecksum,
                dateFrom: preview.dateFrom,
                dateTo: preview.dateTo,
                totalParsed: preview.summary.totalParsed,
                unchangedCount: preview.summary.unchangedCount,
                selectedNewKeys: (preview.newRecords || []).map((r) => r.key || r.naturalKey),
                selectedChangedKeys: (preview.changedRecords || []).map((r) => r.key || r.naturalKey),
                newRecords: preview.newRecords || [],
                changedRecords: preview.changedRecords || [],
                confirmCoverageOnly: false,
              }),
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
              throw new Error(data.error || t('finance.sales.multidayImport.applyFailed'));
            }
            const inserted = data.insertedCount ?? preview.summary.newCount;
            const updated = data.updatedCount ?? preview.summary.changedCount;
            const unchanged = data.unchangedCount ?? preview.summary.unchangedCount;
            updateItem(item.id, {
              status: 'applied',
              diffPreview: undefined,
              statusBadgeText: t('finance.sales.import.queue.statuses.applied', { inserted, updated }),
              detailText: t('finance.sales.multidayImport.applySuccess', {
                reportType: t(`finance.sales.multidayImport.types.${preview.reportType}`),
                from: preview.dateFrom,
                to: preview.dateTo,
                inserted,
                updated,
                unchanged,
              }),
            });
            anySucceeded = true;
          } catch (err: any) {
            updateItem(item.id, {
              status: 'error',
              statusBadgeText: t('finance.sales.import.queue.statuses.error'),
              detailText: err?.message || t('finance.sales.multidayImport.applyFailed'),
            });
          }
        }
      }
      if (anySucceeded) {
        setActiveDiffItemId(null);
        refreshAfterSuccess();
      }
    } finally {
      setBulkProgress(null);
      setIsProcessingQueue(false);
    }
  }, [pendingDecisionItems, processSingleItem, refreshAfterSuccess, t, updateItem]);

  const handleUpdateAllClick = useCallback(() => {
    if (filesWithRemovalsCount > 0 && !confirmBulkRemoval) {
      setConfirmBulkRemoval(true);
      return;
    }
    void executeUpdateAllPending();
  }, [confirmBulkRemoval, executeUpdateAllPending, filesWithRemovalsCount]);

  const handleKeepOldAllPending = useCallback(() => {
    setConfirmBulkRemoval(false);
    for (const item of pendingDecisionItems) {
      if (item.status === 'diff_detected') {
        handleKeepSavedDiff(item);
      } else if (item.status === 'diff_ready') {
        updateItem(item.id, {
          status: 'skipped',
          diffPreview: undefined,
          statusBadgeText: t('finance.sales.import.queue.statuses.skippedAll'),
          detailText: t('finance.sales.import.queue.keepSaved'),
        });
      }
    }
    setActiveDiffItemId(null);
  }, [handleKeepSavedDiff, pendingDecisionItems, t, updateItem]);

  const activeDiffItem = queue.find((q) => q.id === activeDiffItemId && q.diffPreview);

  const handleApplyDiff = useCallback(
    async (
      selectedNewKeys: string[],
      selectedChangedKeys: string[],
      options?: { confirmCoverageOnly?: boolean }
    ) => {
      if (!activeDiffItem?.diffPreview) return;
      const preview = activeDiffItem.diffPreview;
      setApplyingDiff(true);
      setBannerMessage(null);
      try {
        const res = await fetch('/api/finance/sales/multiday-import/apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            reportType: preview.reportType,
            fileName: preview.fileName,
            fileChecksum: preview.fileChecksum,
            dateFrom: preview.dateFrom,
            dateTo: preview.dateTo,
            totalParsed: preview.summary.totalParsed,
            unchangedCount: preview.summary.unchangedCount,
            selectedNewKeys,
            selectedChangedKeys,
            newRecords: preview.newRecords,
            changedRecords: preview.changedRecords,
            confirmCoverageOnly: Boolean(options?.confirmCoverageOnly),
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || t('finance.sales.multidayImport.applyFailed'));
        }

        const inserted = data.insertedCount ?? selectedNewKeys.length;
        const updated = data.updatedCount ?? selectedChangedKeys.length;
        const unchanged = data.unchangedCount ?? preview.summary.unchangedCount;
        const summaryText = options?.confirmCoverageOnly
          ? t('finance.sales.multidayImport.checkedSuccess', {
              reportType: t(`finance.sales.multidayImport.types.${preview.reportType}`),
              from: preview.dateFrom,
              to: preview.dateTo,
              unchanged,
            })
          : t('finance.sales.multidayImport.applySuccess', {
              reportType: t(`finance.sales.multidayImport.types.${preview.reportType}`),
              from: preview.dateFrom,
              to: preview.dateTo,
              inserted,
              updated,
              unchanged,
            });

        updateItem(activeDiffItem.id, {
          status: 'applied',
          statusBadgeText: t('finance.sales.import.queue.statuses.applied', {
            inserted,
            updated,
          }),
          detailText: summaryText,
        });

        setBannerMessage({
          type: 'success',
          text: summaryText,
        });

        // Open next diff_ready file if any, otherwise close card
        const nextDiff = queue.find(
          (q) => q.id !== activeDiffItem.id && q.status === 'diff_ready' && q.diffPreview
        );
        setActiveDiffItemId(nextDiff ? nextDiff.id : null);
        refreshAfterSuccess();
      } catch (err: any) {
        setBannerMessage({
          type: 'error',
          text: localizeErrorMessage(err, t, 'finance.sales.multidayImport.applyFailed'),
        });
      } finally {
        setApplyingDiff(false);
      }
    },
    [activeDiffItem, queue, refreshAfterSuccess, t, updateItem]
  );

  // Keyboard-first upload (Enter) and queue clear (Escape)
  const readyCount = queue.filter((q) => q.status === 'queued').length;
  useEffect(() => {
    if (queue.length === 0) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const action = shouldHandleImportQueueKey(e, {
        hasStagedFiles: queue.length > 0,
        hasReadyFiles: readyCount > 0,
        isBusy: isProcessingQueue || applyingDiff,
        activeOverlayCount: getActiveOverlayCount(),
        hasPendingDiffApply: Boolean(activeDiffItem?.diffPreview),
      });

      if (action === 'upload') {
        e.preventDefault();
        startQueueUpload();
      } else if (action === 'apply_diff') {
        e.preventDefault();
        diffApplyTriggerRef.current?.();
      } else if (action === 'clear') {
        e.preventDefault();
        clearQueue();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [queue.length, readyCount, isProcessingQueue, applyingDiff, activeDiffItem, startQueueUpload, clearQueue]);

  const handleDeleteBatch = async () => {
    if (!batchToDelete) return;
    setDeleting(true);
    try {
      if (deleteRetry.current?.id !== batchToDelete.id) {
        deleteRetry.current = { id: batchToDelete.id, request: crypto.randomUUID() };
      }
      const res = await fetch(`/api/finance/sales/import?batch_id=${batchToDelete.id}`, {
        method: 'DELETE',
        headers: {
          'Idempotency-Key': deleteRetry.current.request,
          'X-Expected-Revision': String(batchToDelete.revision ?? 0),
          'X-Report-Type': batchToDelete.report_type,
          'X-Business-Date': batchToDelete.business_date,
        },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          (data.code ? t(`marketing.errors.${data.code}`) : data.error) ||
            t('finance.sales.import.failedImport')
        );
      }

      setBannerMessage({
        type: 'success',
        text: `${formatReportTypeLabel(batchToDelete.report_type)} (${batchToDelete.business_date || ''})`,
      });
      setBatchToDelete(null);
      await loadBatches();
      setCalendarRefreshKey((k) => k + 1);
      onImportSuccess?.();
    } catch (err: any) {
      setBannerMessage({
        type: 'error',
        text: localizeErrorMessage(err, t, 'errors.deleteFailed'),
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 1. Unified Multi-File Upload Hub */}
      <Card className="border-stone-200 shadow-xs">
        <CardHeader className="pb-2.5">
          <CardTitle className="text-base font-bold text-stone-900 flex items-center gap-2">
            <UploadCloud className="h-5 w-5 text-amber-600" />
            {t('finance.sales.import.title')}
          </CardTitle>
          <CardDescription className="text-xs text-stone-500 mt-0.5">
            {t('finance.sales.import.description')}
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-3.5">
          {bannerMessage && (
            <div
              className={`p-3 rounded-xl text-xs font-medium flex items-center justify-between gap-2 ${
                bannerMessage.type === 'success'
                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  : bannerMessage.type === 'warning'
                  ? 'bg-amber-50 text-amber-800 border border-amber-200'
                  : 'bg-rose-50 text-rose-800 border border-rose-200'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {bannerMessage.type === 'success' ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                )}
                <span className="break-words">{bannerMessage.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setBannerMessage(null)}
                className="text-stone-400 hover:text-stone-600 shrink-0 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Single Multi-File Dropzone */}
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileChange}
            accept=".xlsx,.xls,.csv"
            multiple
            className="hidden"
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
            className={`border-2 border-dashed rounded-2xl text-center cursor-pointer transition-all flex flex-col items-center justify-center gap-2 ${
              queue.length > 0 ? 'py-4 px-4' : 'py-5 sm:py-6 px-4'
            } ${
              isDragging
                ? 'border-amber-500 bg-amber-50/40 scale-[0.995]'
                : 'border-stone-200 hover:border-amber-400 bg-stone-50/50 hover:bg-amber-50/20'
            }`}
          >
            <div className="h-9 w-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shadow-2xs">
              <UploadCloud className="h-4 w-4" />
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <span className="text-sm font-semibold text-stone-800">
                {t('finance.sales.import.dropPrompt')}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  fileInputRef.current?.click();
                }}
                className="h-7 px-3 text-xs font-semibold border-amber-300 bg-white text-amber-900 hover:bg-amber-50"
              >
                {t('finance.sales.import.chooseFiles')}
              </Button>
            </div>
            <p className="text-xs text-stone-500">
              {t('finance.sales.import.supportedFormats')}
            </p>
          </div>

          {/* Staged Upload Queue */}
          {queue.length > 0 && (
            <div
              ref={queueContainerRef}
              tabIndex={-1}
              className="rounded-2xl border border-stone-200 bg-white shadow-2xs overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              <div className="px-4 py-2.5 bg-stone-50 border-b border-stone-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-stone-900">
                    {t('finance.sales.import.queue.title', { count: queue.length })}
                  </span>
                  {readyCount > 0 && !isProcessingQueue && (
                    <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-stone-500">
                      • {t('finance.sales.import.queue.readyHint')}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isProcessingQueue}
                    className="h-7 px-2.5 text-[11px] gap-1"
                  >
                    <Plus className="h-3 w-3" />
                    <span>{t('finance.sales.import.queue.addMore').replace(/^\+\s*/, '')}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={clearQueue}
                    disabled={isProcessingQueue || applyingDiff}
                    className="h-7 px-2.5 text-[11px] text-stone-600"
                  >
                    <span>{t('finance.sales.import.queue.clearQueue')}</span>
                    <kbd className="hidden sm:inline-block ml-1.5 px-1 py-0.2 rounded bg-stone-100 border border-stone-200 text-[9px] font-mono text-stone-500">
                      {t('finance.sales.import.queue.escHint')}
                    </kbd>
                  </Button>
                </div>
              </div>

              {/* Bulk Decision Bar when >= 2 files await confirmation */}
              {pendingDecisionItems.length >= 2 && (
                <div
                  className={`px-3 sm:px-4 py-2.5 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
                    filesWithRemovalsCount > 0
                      ? 'bg-amber-50/90 border-amber-200 text-amber-950'
                      : 'bg-sky-50/80 border-sky-200 text-sky-950'
                  }`}
                >
                  <div className="min-w-0 font-medium space-y-0.5">
                    {bulkProgress ? (
                      <div className="flex items-center gap-2 font-semibold">
                        <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" />
                        <span>
                          {t('finance.sales.import.queue.bulkProgress', {
                            current: bulkProgress.current,
                            total: bulkProgress.total,
                          })}
                        </span>
                      </div>
                    ) : filesWithRemovalsCount > 0 ? (
                      <div className="flex items-center gap-1.5 font-semibold text-amber-900">
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                        <span>
                          {filesWithRemovalsCount === 1
                            ? t('finance.sales.import.queue.bulkRemovalWarningOne')
                            : t('finance.sales.import.queue.bulkRemovalWarningMany', {
                                count: filesWithRemovalsCount,
                              })}
                        </span>
                      </div>
                    ) : (
                      <span className="font-semibold">
                        {t('finance.sales.import.queue.updateAll', {
                          count: pendingDecisionItems.length,
                        })}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {confirmBulkRemoval && !bulkProgress ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          disabled={isProcessingQueue}
                          onClick={executeUpdateAllPending}
                          className="h-7 px-2.5 text-[11px] bg-amber-600 hover:bg-amber-700 text-white font-semibold"
                        >
                          {t('finance.sales.import.queue.confirmUpdateAll')}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isProcessingQueue}
                          onClick={() => setConfirmBulkRemoval(false)}
                          className="h-7 px-2 text-[11px] bg-white text-stone-600"
                        >
                          {t('finance.sales.import.queue.cancelBulk')}
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          disabled={isProcessingQueue}
                          onClick={handleUpdateAllClick}
                          className={`h-7 px-2.5 text-[11px] text-white font-semibold ${
                            filesWithRemovalsCount > 0
                              ? 'bg-amber-600 hover:bg-amber-700'
                              : 'bg-sky-600 hover:bg-sky-700'
                          }`}
                        >
                          {t('finance.sales.import.queue.updateAll', {
                            count: pendingDecisionItems.length,
                          })}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isProcessingQueue}
                          onClick={handleKeepOldAllPending}
                          className="h-7 px-2 text-[11px] bg-white text-stone-600"
                        >
                          {t('finance.sales.import.queue.keepOldAll')}
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              )}

              <div className="divide-y divide-stone-100">
                {queue.map((item) => {
                  const isBusyItem = item.status === 'importing';
                  return (
                    <div key={item.id} className="p-3 sm:px-4 space-y-2.5 hover:bg-stone-50/40">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                          <div
                            className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 ${
                              item.category === 'paytm'
                                ? 'bg-sky-50 text-sky-700'
                                : item.category === 'attendance'
                                ? 'bg-indigo-50 text-indigo-700'
                                : item.category === 'multiday'
                                ? 'bg-purple-50 text-purple-700'
                                : 'bg-amber-50 text-amber-700'
                            }`}
                          >
                            {item.category === 'paytm' ? (
                              <CreditCard className="h-4 w-4" />
                            ) : item.category === 'attendance' ? (
                              <Fingerprint className="h-4 w-4" />
                            ) : item.category === 'multiday' ? (
                              <FileDiff className="h-4 w-4" />
                            ) : (
                              <FileSpreadsheet className="h-4 w-4" />
                            )}
                          </div>

                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className="text-xs font-bold text-stone-900 truncate max-w-[220px] sm:max-w-[340px]"
                                title={item.file.name}
                              >
                                {item.file.name}
                              </span>
                              <span className="text-[11px] font-mono text-stone-400 shrink-0">
                                {(item.file.size / 1024).toFixed(1)} KB
                              </span>
                              <Badge
                                variant="outline"
                                className={`text-[10px] font-semibold ${
                                  item.category === 'paytm'
                                    ? 'bg-sky-50 text-sky-800 border-sky-200'
                                    : item.category === 'attendance'
                                    ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                                    : item.category === 'multiday'
                                    ? 'bg-purple-50 text-purple-800 border-purple-200'
                                    : 'bg-stone-100 text-stone-700 border-stone-200'
                                }`}
                              >
                                {item.detecting
                                  ? t('finance.sales.import.queue.detecting')
                                  : formatReportTypeLabel(item.detectedType)}
                              </Badge>
                            </div>

                            {item.detailText && (
                              <p
                                className={`text-[11px] mt-0.5 break-words ${
                                  item.status === 'error' || item.status === 'permission_denied' || item.status === 'unmapped'
                                    ? 'text-rose-700 font-medium'
                                    : 'text-stone-500'
                                }`}
                              >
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
                          {(item.status === 'imported' || item.status === 'applied') && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                              <CheckCircle2 className="h-3 w-3" />
                              {item.statusBadgeText}
                            </span>
                          )}
                          {item.status === 'up_to_date' && (
                            <div className="flex items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                <CheckCircle2 className="h-3 w-3" />
                                {item.statusBadgeText}
                              </span>
                              {item.category !== 'multiday' && item.detectedType !== 'MENU_MASTER' && (
                                <button
                                  type="button"
                                  disabled={isProcessingQueue}
                                  onClick={() => handleOverwriteUpToDate(item)}
                                  className="px-2 py-0.5 rounded-lg text-[10px] font-semibold text-stone-500 hover:text-stone-800 hover:bg-stone-100 border border-stone-200 cursor-pointer disabled:opacity-40"
                                >
                                  {t('finance.sales.import.queue.forceOverwrite')}
                                </button>
                              )}
                            </div>
                          )}
                          {item.status === 'diff_detected' && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                              <AlertTriangle className="h-3 w-3" />
                              {item.statusBadgeText}
                            </span>
                          )}
                          {item.status === 'skipped' && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-stone-100 text-stone-600 border border-stone-200">
                              {item.statusBadgeText}
                            </span>
                          )}
                          {item.status === 'diff_ready' && (
                            <button
                              type="button"
                              onClick={() => setActiveDiffItemId(item.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300 hover:bg-amber-200 cursor-pointer"
                            >
                              <AlertTriangle className="h-3 w-3" />
                              <span>{item.statusBadgeText}</span>
                              <span className="underline ml-0.5">
                                ({t('finance.sales.import.queue.viewDiff')})
                              </span>
                            </button>
                          )}
                          {item.status === 'conflict' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                              <AlertTriangle className="h-3 w-3" />
                              {item.statusBadgeText}
                            </span>
                          )}
                          {(item.status === 'error' ||
                            item.status === 'permission_denied' ||
                            item.status === 'unmapped') && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                              <AlertCircle className="h-3 w-3" />
                              {item.statusBadgeText ||
                                (item.status === 'permission_denied'
                                  ? t('finance.sales.import.queue.statuses.permissionDenied')
                                  : item.status === 'unmapped'
                                  ? t('finance.sales.import.queue.statuses.unmapped')
                                  : t('finance.sales.import.queue.statuses.error'))}
                            </span>
                          )}

                          <button
                            type="button"
                            onClick={() => removeQueueItem(item.id)}
                            disabled={isBusyItem || isProcessingQueue}
                            aria-label={t('finance.sales.import.queue.removeFile')}
                            className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100 disabled:opacity-40 cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Inline Smart Diff Notice & 1-Click Update Bar */}
                      {item.status === 'diff_detected' && item.diffDates && item.diffDates.length > 0 && (() => {
                        const allPureAdditions = item.diffDates.every(
                          (d) =>
                            (d.addedCount ?? 0) > 0 &&
                            (d.changedCount ?? 0) === 0 &&
                            (d.removedCount ?? 0) === 0
                        );
                        return (
                          <div
                            className={`rounded-xl border p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
                              allPureAdditions
                                ? 'border-sky-200 bg-sky-50/70'
                                : 'border-amber-200 bg-amber-50/70'
                            }`}
                          >
                            <div
                              className={`font-medium space-y-1.5 min-w-0 flex-1 ${
                                allPureAdditions ? 'text-sky-950' : 'text-amber-950'
                              }`}
                            >
                              {item.diffDates.slice(0, 4).map((d) => {
                                const dateLabel = formatShortCalendarDate(d.date, shortLocale);
                                const added = d.addedCount ?? 0;
                                const changed = d.changedCount ?? 0;
                                const removed = d.removedCount ?? 0;
                                const hasRowCounts =
                                  d.addedCount !== undefined ||
                                  d.changedCount !== undefined ||
                                  d.removedCount !== undefined;
                                const totalRowChanges = added + changed + removed;
                                const sampleRows = Array.isArray(d.sampleRows) ? d.sampleRows : [];
                                const expandKey = `${item.id}:${d.date}`;
                                const isExpanded = expandedDiffKeys.has(expandKey);
                                const deltaRounded =
                                  typeof d.netDelta === 'number' && Math.abs(d.netDelta) >= 0.5
                                    ? Math.round(d.netDelta)
                                    : 0;
                                const deltaSuffix =
                                  deltaRounded !== 0
                                    ? ` (${deltaRounded > 0 ? '+' : '-'}₹${Math.abs(deltaRounded).toLocaleString('en-IN')})`
                                    : '';

                                let line: string;
                                if (hasRowCounts && added > 0 && changed === 0 && removed === 0) {
                                  const rt = d.reportType || item.detectedType;
                                  if (rt === 'ORDERS_MASTER') {
                                    line = t(
                                      added === 1
                                        ? 'finance.sales.import.queue.diffMissingBillOne'
                                        : 'finance.sales.import.queue.diffMissingBillMany',
                                      { date: dateLabel, count: added }
                                    );
                                  } else if (rt === 'ITEM_ORDER_DETAILS') {
                                    line = t(
                                      added === 1
                                        ? 'finance.sales.import.queue.diffMissingItemOne'
                                        : 'finance.sales.import.queue.diffMissingItemMany',
                                      { date: dateLabel, count: added }
                                    );
                                  } else {
                                    line = t(
                                      added === 1
                                        ? 'finance.sales.import.queue.diffMissingKotOne'
                                        : 'finance.sales.import.queue.diffMissingKotMany',
                                      { date: dateLabel, count: added }
                                    );
                                  }
                                  line += deltaSuffix;
                                } else if (hasRowCounts && (added > 0 || changed > 0 || removed > 0)) {
                                  const parts: string[] = [];
                                  if (added > 0) {
                                    parts.push(t('finance.sales.import.queue.diffPartAdded', { count: added }));
                                  }
                                  if (changed > 0) {
                                    parts.push(t('finance.sales.import.queue.diffPartEdited', { count: changed }));
                                  }
                                  if (removed > 0) {
                                    parts.push(
                                      t('finance.sales.import.queue.diffPartMissingFromFile', { count: removed })
                                    );
                                  }
                                  line =
                                    t('finance.sales.import.queue.diffDateWarningLine', {
                                      date: dateLabel,
                                      parts: parts.join(', '),
                                    }) + deltaSuffix;
                                } else if (d.incomingSummary.changedEmployeeCount !== undefined) {
                                  line = t('finance.sales.import.queue.diffDateAttendanceLine', {
                                    date: dateLabel,
                                    changed: d.incomingSummary.changedEmployeeCount,
                                    stored: d.storedSummary.recordCount,
                                    incoming: d.incomingSummary.recordCount,
                                  });
                                } else if (
                                  d.storedSummary.netSales !== undefined &&
                                  d.incomingSummary.netSales !== undefined
                                ) {
                                  line = t('finance.sales.import.queue.diffDateSalesLine', {
                                    date: dateLabel,
                                    stored: d.storedSummary.recordCount,
                                    incoming: d.incomingSummary.recordCount,
                                    storedNet: Math.round(d.storedSummary.netSales).toLocaleString('en-IN'),
                                    incomingNet: Math.round(d.incomingSummary.netSales).toLocaleString('en-IN'),
                                  });
                                } else {
                                  line = t('finance.sales.import.queue.diffDateSalesCountLine', {
                                    date: dateLabel,
                                    stored: d.storedSummary.recordCount,
                                    incoming: d.incomingSummary.recordCount,
                                  });
                                }

                                return (
                                  <div key={d.date} className="space-y-1.5 min-w-0">
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                      <span className="break-words">{line}</span>
                                      {sampleRows.length > 0 && (
                                        <button
                                          type="button"
                                          onClick={() => toggleDiffExpand(expandKey)}
                                          aria-expanded={isExpanded}
                                          className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-semibold border transition-colors cursor-pointer shrink-0 ${
                                            allPureAdditions
                                              ? 'border-sky-300 bg-white text-sky-800 hover:bg-sky-100'
                                              : 'border-amber-300 bg-white text-amber-900 hover:bg-amber-100'
                                          }`}
                                        >
                                          <span>
                                            {isExpanded
                                              ? t('finance.sales.import.queue.hideChanges')
                                              : totalRowChanges === 1
                                              ? t('finance.sales.import.queue.viewOneChange')
                                              : t('finance.sales.import.queue.viewChanges', {
                                                  count: totalRowChanges || sampleRows.length,
                                                })}
                                          </span>
                                          <ChevronDown
                                            className={`h-3 w-3 transition-transform ${
                                              isExpanded ? 'rotate-180' : ''
                                            }`}
                                          />
                                        </button>
                                      )}
                                    </div>

                                    {isExpanded && sampleRows.length > 0 && (
                                      <div className="max-h-56 overflow-y-auto rounded-lg border border-stone-200 bg-white divide-y divide-stone-100 text-[11px]">
                                        {sampleRows.map((sr, sIdx) => (
                                          <div
                                            key={`${d.date}-${sIdx}-${sr.ref}`}
                                            className="px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5"
                                          >
                                            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                              <span
                                                className={`shrink-0 px-1.5 py-0.2 rounded text-[9px] font-bold ${
                                                  sr.kind === 'added'
                                                    ? 'bg-emerald-100 text-emerald-800'
                                                    : sr.kind === 'edited'
                                                    ? 'bg-amber-100 text-amber-900'
                                                    : 'bg-rose-100 text-rose-800'
                                                }`}
                                              >
                                                {sr.kind === 'added'
                                                  ? t('finance.sales.import.queue.pillNew')
                                                  : sr.kind === 'edited'
                                                  ? t('finance.sales.import.queue.pillEdited')
                                                  : t('finance.sales.import.queue.pillRemoved')}
                                              </span>
                                              <span className="font-mono font-semibold text-stone-700 shrink-0">
                                                {sr.ref}
                                              </span>
                                              {sr.time && (
                                                <span className="font-mono text-[10px] text-stone-400 shrink-0">
                                                  {sr.time}
                                                </span>
                                              )}
                                              <span className="text-stone-800 font-medium break-words">
                                                {sr.label}
                                              </span>
                                              {sr.qty !== undefined && (
                                                <span className="font-mono text-stone-500 shrink-0">
                                                  ×{sr.qty}
                                                </span>
                                              )}
                                            </div>
                                            <div className="flex items-center gap-2 shrink-0 ml-auto font-mono">
                                              {sr.changeSummary && (
                                                <span className="text-[10px] text-amber-800 font-sans">
                                                  {sr.changeSummary}
                                                </span>
                                              )}
                                              {sr.amount !== undefined && (
                                                <span className="font-semibold text-stone-900">
                                                  ₹{Math.round(sr.amount).toLocaleString('en-IN')}
                                                </span>
                                              )}
                                            </div>
                                          </div>
                                        ))}
                                        {(d.remainingDiffRows ?? 0) > 0 && (
                                          <div className="px-2.5 py-1.5 text-center text-[10px] text-stone-500 bg-stone-50">
                                            {t('finance.sales.import.queue.moreChanges', {
                                              count: d.remainingDiffRows ?? 0,
                                            })}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                              <Button
                                type="button"
                                size="sm"
                                disabled={isProcessingQueue}
                                onClick={() => handleOverwriteDiffDates(item)}
                                className={`h-7 px-2.5 text-[11px] text-white font-semibold ${
                                  allPureAdditions
                                    ? 'bg-sky-600 hover:bg-sky-700'
                                    : 'bg-amber-600 hover:bg-amber-700'
                                }`}
                              >
                                {item.diffDates.length === 1
                                  ? t('finance.sales.import.queue.updateDiffSingle', {
                                      date: formatShortCalendarDate(item.diffDates[0].date, shortLocale),
                                    })
                                  : t('finance.sales.import.queue.updateDiffPlural', {
                                      count: item.diffDates.length,
                                    })}
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={isProcessingQueue}
                                onClick={() => handleKeepSavedDiff(item)}
                                className="h-7 px-2 text-[11px] text-stone-600 bg-white"
                              >
                                {t('finance.sales.import.queue.keepSaved')}
                              </Button>
                            </div>
                          </div>
                        );
                      })()}

                      {/* Inline Conflict Resolution Action Bar */}
                      {item.status === 'conflict' && item.conflict && (
                        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                          <div className="text-amber-950 font-medium">
                            {item.conflict.missingDates.length > 0
                              ? t('finance.sales.import.queue.conflictSummary', {
                                  existing: item.conflict.existingDates.length,
                                  missing: item.conflict.missingDates.length,
                                })
                              : t('finance.sales.import.queue.conflictAllExist', {
                                  existing: item.conflict.existingDates.length,
                                })}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            {item.conflict.missingDates.length > 0 && (
                              <Button
                                type="button"
                                size="sm"
                                disabled={isProcessingQueue}
                                onClick={() => handleResolveConflict(item, 'missing_only')}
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
                              disabled={isProcessingQueue}
                              onClick={() => handleResolveConflict(item, 'overwrite')}
                              className="h-7 px-2.5 text-[11px] border-amber-400 bg-white text-amber-900 hover:bg-amber-100 font-semibold"
                            >
                              {item.conflict.totalDates > 1
                                ? t('finance.sales.import.queue.overwriteAllDates', {
                                    count: item.conflict.totalDates,
                                  })
                                : t('finance.sales.import.queue.overwriteSingle')}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isProcessingQueue}
                              onClick={() => handleResolveConflict(item, 'skip')}
                              className="h-7 px-2 text-[11px] text-stone-600"
                            >
                              {t('finance.sales.import.queue.skipFile')}
                            </Button>
                          </div>
                        </div>
                      )}

                      {/* Inline Unmapped Staff Actions */}
                      {item.status === 'unmapped' && item.unmappedEmployees && (
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isProcessingQueue}
                            onClick={() =>
                              setUnmappedModal({
                                isOpen: true,
                                itemId: item.id,
                                fileName: item.file.name,
                                unmapped: item.unmappedEmployees || [],
                              })
                            }
                            className="h-7 px-2.5 text-[11px] border-rose-300 text-rose-800 hover:bg-rose-50"
                          >
                            {t('finance.sales.import.queue.viewUnmapped', {
                              count: item.unmappedEmployees.length,
                            })}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={isProcessingQueue}
                            onClick={() => handleRetryQueueItem(item)}
                            className="h-7 px-2.5 text-[11px] bg-amber-600 hover:bg-amber-700 text-white font-semibold gap-1"
                          >
                            <RefreshCw className={`h-3 w-3 ${isProcessingQueue ? 'animate-spin' : ''}`} />
                            <span>{t('finance.sales.import.queue.tryAgain')}</span>
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Primary Queue Action Bar */}
              {readyCount > 0 && (
                <div className="px-4 py-3 bg-stone-50/80 border-t border-stone-200 flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    data-import-upload-cta="true"
                    onClick={startQueueUpload}
                    disabled={isProcessingQueue}
                    className="bg-amber-600 hover:bg-amber-700 text-white font-semibold gap-2 shadow-xs"
                  >
                    {isProcessingQueue ? (
                      <>
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                        <span>{t('finance.sales.import.queue.uploadingQueue')}</span>
                      </>
                    ) : (
                      <>
                        <UploadCloud className="h-3.5 w-3.5" />
                        <span>
                          {readyCount === 1
                            ? t('finance.sales.import.queue.uploadSingle')
                            : t('finance.sales.import.queue.uploadPlural', { count: readyCount })}
                        </span>
                        <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded bg-amber-800/40 border border-amber-400/40 text-[10px] font-mono text-amber-50">
                          {t('finance.sales.import.queue.enterHint')}
                        </kbd>
                      </>
                    )}
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Inline Multi-Day Audit Diff & Selective Apply Review Card */}
          {activeDiffItem?.diffPreview && (
            <MultidayDiffReviewCard
              preview={activeDiffItem.diffPreview}
              applying={applyingDiff}
              onApply={handleApplyDiff}
              onDismiss={() => setActiveDiffItemId(null)}
              showEnterHint={readyCount === 0}
              applyTriggerRef={diffApplyTriggerRef}
            />
          )}
        </CardContent>
      </Card>

      {/* 2. Unified 5/5 Monthly Petpooja Report Status Calendar + Catch-Up Strip */}
      <MonthlyReportCalendar refreshKey={calendarRefreshKey} />

      {/* 3. Secondary Action: View Import History */}
      <div className="flex items-center justify-between pt-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setShowHistory(!showHistory)}
          className="text-xs text-stone-600 hover:text-stone-900 border-stone-300 gap-1.5 h-8 font-medium cursor-pointer"
        >
          <History className="h-3.5 w-3.5 text-stone-500" />
          <span>{showHistory ? t('finance.sales.import.hideHistory') : t('finance.sales.import.viewHistory')}</span>
          {showHistory ? <ChevronUp className="h-3.5 w-3.5 text-stone-400" /> : <ChevronDown className="h-3.5 w-3.5 text-stone-400" />}
        </Button>
      </div>

      {/* 4. Collapsible Detailed Import History Table */}
      {showHistory && (
        <Card className="border-stone-200 shadow-xs animate-in fade-in duration-200">
          <CardHeader className="pb-3 flex flex-row items-center justify-between border-b border-stone-100">
            <div>
              <CardTitle className="text-sm font-bold text-stone-900 flex items-center gap-2">
                <History className="h-4 w-4 text-stone-500" />
                {t('finance.sales.import.historyAuditTitle')}
              </CardTitle>
              <CardDescription className="text-xs text-stone-500">
                {t('finance.sales.import.historyAuditDescription')}
              </CardDescription>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={loadBatches}
              disabled={loadingBatches}
              className="h-7 text-xs cursor-pointer"
            >
              <RefreshCw className={`h-3 w-3 mr-1 ${loadingBatches ? 'animate-spin' : ''}`} />
              {t('finance.sales.import.refresh')}
            </Button>
          </CardHeader>

          <CardContent className="p-0">
            {loadingBatches ? (
              <div className="py-12 text-center text-xs text-stone-400">
                <RefreshCw className="h-4 w-4 animate-spin mx-auto mb-2 text-amber-500" />
                {t('finance.sales.import.loadingHistory')}
              </div>
            ) : batches.length === 0 ? (
              <div className="py-12 text-center text-xs text-stone-400">
                {t('finance.sales.import.noHistory')}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-stone-50 border-b border-stone-200 text-stone-600 font-semibold">
                    <tr>
                      <th className="p-3">{t('finance.sales.import.colDate')}</th>
                      <th className="p-3">{t('finance.sales.import.colType')}</th>
                      <th className="p-3">{t('finance.sales.import.colFile')}</th>
                      <th className="p-3 text-center">{t('finance.sales.import.colRecords')}</th>
                      <th className="p-3 text-right">{t('finance.sales.import.colNetSales')}</th>
                      <th className="p-3 text-right">{t('finance.sales.import.colImportedAt')}</th>
                      <th className="p-3 text-center w-16">{t('finance.sales.import.colAction')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {batches.map((b) => (
                      <tr key={b.id} className="hover:bg-stone-50/50">
                        <td className="p-3 font-semibold text-stone-900 whitespace-nowrap">
                          {b.business_date || '—'}
                        </td>
                        <td className="p-3 whitespace-nowrap">
                          <Badge
                            variant={
                              b.report_type === 'EXECUTIVE_SUMMARY'
                                ? 'default'
                                : b.report_type === 'ORDERS_MASTER'
                                ? 'info'
                                : b.report_type === 'HOURLY_ITEM_SALES' || b.report_type === 'KOT_ITEMWISE'
                                ? 'warning'
                                : 'outline'
                            }
                            className="text-[10px]"
                          >
                            {formatReportTypeLabel(b.report_type)}
                          </Badge>
                        </td>
                        <td className="p-3 text-stone-600 font-mono text-[11px] truncate max-w-[200px]" title={b.file_name}>
                          {b.file_name}
                        </td>
                        <td className="p-3 text-center font-medium text-stone-700 whitespace-nowrap">
                          {b.record_count}
                        </td>
                        <td className="p-3 text-right font-bold text-stone-900 whitespace-nowrap">
                          {b.total_net_sales > 0 ? formatINR(b.total_net_sales) : '—'}
                        </td>
                        <td className="p-3 text-right text-stone-400 whitespace-nowrap">
                          {new Date(b.created_at).toLocaleString(locale === 'hi' ? 'hi-IN' : 'en-IN', {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>
                        <td className="p-3 text-center whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setBatchToDelete(b)}
                            className="p-1.5 rounded-lg text-stone-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                            title={t('finance.sales.import.deleteTitle')}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Unmapped Employees Quick-Add, Link & Retry Modal */}
      <UnmappedStaffModal
        isOpen={unmappedModal.isOpen}
        onClose={() =>
          setUnmappedModal({ isOpen: false, itemId: null, fileName: '', unmapped: [] })
        }
        fileName={unmappedModal.fileName}
        unmapped={unmappedModal.unmapped}
        retrying={isProcessingQueue}
        onRetryImport={async () => {
          const target = queue.find((q) => q.id === unmappedModal.itemId);
          if (!target) {
            setUnmappedModal({ isOpen: false, itemId: null, fileName: '', unmapped: [] });
            return;
          }
          await handleRetryQueueItem(target);
        }}
      />

      {/* Delete Confirmation Modal */}
      {batchToDelete && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-4 backdrop-blur-sm animate-in fade-in"
        >
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-stone-200 overflow-hidden">
            <div className="flex items-center justify-between border-b border-stone-100 px-6 py-4 bg-rose-50/60">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-rose-100 text-rose-800">
                  <Trash2 className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-stone-900">
                    {t('finance.sales.import.deleteModal.title')}
                  </h3>
                  <p className="text-xs text-stone-500">
                    {t('finance.sales.import.deleteModal.subtitle')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setBatchToDelete(null)}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200/50"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <p className="text-xs text-stone-600 leading-relaxed">
                {t('finance.sales.import.deleteModal.warning')}
              </p>

              <div className="p-3 rounded-xl bg-stone-50 border border-stone-200 text-xs space-y-1.5">
                <div className="flex justify-between items-center text-stone-500 text-[11px]">
                  <span>{t('finance.sales.import.deleteModal.reportType')}</span>
                  <span className="font-semibold text-stone-800">{formatReportTypeLabel(batchToDelete.report_type)}</span>
                </div>
                <div className="flex justify-between items-center text-stone-500 text-[11px]">
                  <span>{t('finance.sales.import.deleteModal.reportDate')}</span>
                  <span className="font-semibold text-stone-800">{batchToDelete.business_date || 'N/A'}</span>
                </div>
                <div className="flex justify-between items-center text-stone-500 text-[11px]">
                  <span>{t('finance.sales.import.deleteModal.fileName')}</span>
                  <span className="font-mono text-stone-700 truncate max-w-[220px]" title={batchToDelete.file_name}>{batchToDelete.file_name}</span>
                </div>
                <div className="flex justify-between items-center text-stone-500 text-[11px]">
                  <span>{t('finance.sales.import.deleteModal.records')}</span>
                  <span className="font-semibold text-stone-800">{batchToDelete.record_count}</span>
                </div>
                <div className="flex justify-between items-center text-stone-500 text-[11px]">
                  <span>{t('finance.sales.import.deleteModal.netSales')}</span>
                  <span className="font-bold text-stone-900">{formatINR(batchToDelete.total_net_sales)}</span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setBatchToDelete(null)}
                  disabled={deleting}
                >
                  {t('finance.sales.import.deleteModal.cancel')}
                </Button>
                <Button
                  size="sm"
                  onClick={handleDeleteBatch}
                  disabled={deleting}
                  className="bg-rose-600 hover:bg-rose-700 text-white font-semibold"
                >
                  {deleting
                    ? t('finance.sales.import.deleteModal.deleting')
                    : t('finance.sales.import.deleteModal.deleteAction')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
