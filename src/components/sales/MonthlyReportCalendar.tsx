'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useI18n } from '@/lib/i18n/context';
import { getTodayBusinessDate, formatINR } from '@/lib/utils';
import { SalesImportBatch } from '@/lib/types/sales';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Check,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  X,
  FileSpreadsheet,
  Clock,
} from 'lucide-react';
import {
  DAILY_REPORT_CONFIG,
  DailyReportTypeKey,
  ReportStatus,
  UNIFIED_DAILY_REPORT_CONFIG,
  UnifiedDailyReportType,
  CatchUpReportStatus,
  MultidayAuditCatchUpStatus,
  PunchReportCatchUpStatus,
  evaluateUnifiedDailyReportStatus,
  computeMonthlyCalendarKpis,
  formatShortCalendarDate,
} from '@/lib/sales/petpooja-completeness';

export { DAILY_REPORT_CONFIG, UNIFIED_DAILY_REPORT_CONFIG };
export type { DailyReportTypeKey, UnifiedDailyReportType, ReportStatus };

export interface BatchSummaryForDay {
  id: string;
  file_name: string;
  record_count: number;
  total_net_sales?: number;
}

export interface DayReportStatus {
  key: UnifiedDailyReportType;
  labelKey: string;
  fullTitleKey: string;
  status: ReportStatus;
  batch?: BatchSummaryForDay;
}

export interface DayCalendarData {
  dayNumber: number;
  dateStr: string;
  isToday: boolean;
  isFuture: boolean;
  isComplete: boolean;
  importedCount: number;
  reports: DayReportStatus[];
}

interface MonthlyReportCalendarProps {
  refreshKey?: number;
  onSelectDateToUpload?: (dateStr: string) => void;
}

export function MonthlyReportCalendar({ refreshKey = 0 }: MonthlyReportCalendarProps) {
  const { t, locale } = useI18n();
  const [todayStr, setTodayStr] = useState<string>(() => getTodayBusinessDate());

  const [currentMonth, setCurrentMonth] = useState<string>(() => {
    return getTodayBusinessDate().substring(0, 7);
  });

  const [salesBatches, setSalesBatches] = useState<SalesImportBatch[]>([]);
  const [attendanceBatches, setAttendanceBatches] = useState<any[]>([]);
  const [catchUp, setCatchUp] = useState<CatchUpReportStatus[]>([]);
  const [multidayCatchUp, setMultidayCatchUp] = useState<MultidayAuditCatchUpStatus[]>([]);
  const [punchCatchUp, setPunchCatchUp] = useState<PunchReportCatchUpStatus | null>(null);
  const [highlightedDate, setHighlightedDate] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [auditDrawerOpen, setAuditDrawerOpen] = useState<boolean>(false);
  const [selectedDay, setSelectedDay] = useState<DayCalendarData | null>(null);
  const dayTileRefs = useRef<Record<string, HTMLElement | null>>({});
  const pendingScrollDateRef = useRef<string | null>(null);

  useModalKeyboard(selectedDay !== null, () => setSelectedDay(null));

  const loadMonthStatus = useCallback(async (monthStr: string) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/finance/sales/import/status?month=${encodeURIComponent(monthStr)}`, {
        cache: 'no-store',
      });
      const data = await res.json();
      if (res.ok) {
        setSalesBatches(data.monthSalesBatches || []);
        setAttendanceBatches(data.monthAttendanceBatches || []);
        setCatchUp(data.catchUp || []);
        setMultidayCatchUp(data.multidayCatchUp || []);
        setPunchCatchUp(data.punchCatchUp || null);
        if (data.today) setTodayStr(data.today);
      }
    } catch (err) {
      console.error('Failed to load Petpooja monthly status:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMonthStatus(currentMonth);
  }, [currentMonth, refreshKey, loadMonthStatus]);

  const handlePrevMonth = () => {
    const [y, m] = currentMonth.split('-').map(Number);
    const prevDate = new Date(y, m - 2, 1);
    const prevY = prevDate.getFullYear();
    const prevM = String(prevDate.getMonth() + 1).padStart(2, '0');
    setCurrentMonth(`${prevY}-${prevM}`);
    setHighlightedDate(null);
  };

  const handleNextMonth = () => {
    const [y, m] = currentMonth.split('-').map(Number);
    const nextDate = new Date(y, m, 1);
    const nextY = nextDate.getFullYear();
    const nextM = String(nextDate.getMonth() + 1).padStart(2, '0');
    setCurrentMonth(`${nextY}-${prevPad(nextDate.getMonth() + 1)}`);
    setHighlightedDate(null);
  };

  const handleJumpToDate = (isoDate: string) => {
    const targetMonth = isoDate.slice(0, 7);
    pendingScrollDateRef.current = isoDate;
    if (targetMonth !== currentMonth) {
      setCurrentMonth(targetMonth);
    }
    setHighlightedDate(isoDate);
  };

  useEffect(() => {
    if (!highlightedDate || pendingScrollDateRef.current !== highlightedDate || loading) return;
    const el = dayTileRefs.current[highlightedDate];
    if (el) {
      pendingScrollDateRef.current = null;
      window.requestAnimationFrame(() => {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
  }, [highlightedDate, currentMonth, loading]);

  // Parse current month coordinates
  const { year, monthNumber, daysInMonth, startOffset, monthLabel } = useMemo(() => {
    const [y, m] = currentMonth.split('-').map(Number);
    const dInM = new Date(y, m, 0).getDate();
    // Monday = 0, Tuesday = 1, ..., Sunday = 6
    const firstDayJs = new Date(y, m - 1, 1).getDay();
    const offset = firstDayJs === 0 ? 6 : firstDayJs - 1;

    const dateObj = new Date(Date.UTC(y, m - 1, 1));
    const label = dateObj.toLocaleDateString(locale === 'hi' ? 'hi-IN' : 'en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });

    return {
      year: y,
      monthNumber: m,
      daysInMonth: dInM,
      startOffset: offset,
      monthLabel: label,
    };
  }, [currentMonth, locale]);

  // Index both sales batches and attendance batches by `${business_date}|${type}`
  const batchMap = useMemo(() => {
    const map = new Map<string, BatchSummaryForDay>();
    salesBatches.forEach((b) => {
      if (b.business_date && b.report_type) {
        const d = String(b.business_date).slice(0, 10);
        map.set(`${d}|${b.report_type}`, {
          id: b.id,
          file_name: b.file_name,
          record_count: b.record_count,
          total_net_sales: b.total_net_sales,
        });
      }
    });
    attendanceBatches.forEach((a) => {
      if (a.business_date) {
        const d = String(a.business_date).slice(0, 10);
        map.set(`${d}|ATTENDANCE`, {
          id: a.id,
          file_name: a.file_name,
          record_count: a.record_count ?? a.mapped_count ?? 0,
        });
      }
    });
    return map;
  }, [salesBatches, attendanceBatches]);

  // Construct 5/5 calendar days matrix + KPI totals excluding incomplete current business day
  const { days, totalImportedReports, totalExpectedReports, totalCompleteDays, expectedDaysCount } = useMemo(() => {
    const dayList: DayCalendarData[] = [];

    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${year}-${String(monthNumber).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const isToday = dateStr === todayStr;

      const importedTypes = UNIFIED_DAILY_REPORT_CONFIG
        .map((c) => c.key)
        .filter((key) => batchMap.has(`${dateStr}|${key}`));

      const evaluation = evaluateUnifiedDailyReportStatus(dateStr, importedTypes, todayStr);

      const reportStatuses: DayReportStatus[] = UNIFIED_DAILY_REPORT_CONFIG.map((cfg) => {
        const batch = batchMap.get(`${dateStr}|${cfg.key}`);
        const reportEval = evaluation.reports[cfg.key];
        return {
          key: cfg.key,
          labelKey: cfg.pillLabelKey,
          fullTitleKey: cfg.fullTitleKey,
          status: reportEval.status,
          batch,
        };
      });

      dayList.push({
        dayNumber: d,
        dateStr,
        isToday,
        isFuture: evaluation.isFuture,
        isComplete: evaluation.isComplete,
        importedCount: evaluation.importedCount,
        reports: reportStatuses,
      });
    }

    const kpis = computeMonthlyCalendarKpis(dayList, UNIFIED_DAILY_REPORT_CONFIG.length);

    return {
      days: dayList,
      ...kpis,
    };
  }, [year, monthNumber, daysInMonth, todayStr, batchMap]);

  const isMonthFullyComplete = expectedDaysCount > 0 && totalCompleteDays === expectedDaysCount;
  const isMonthPartiallyComplete = totalCompleteDays > 0 && !isMonthFullyComplete;

  const weekdays = [
    t('finance.sales.import.weekdays.mon'),
    t('finance.sales.import.weekdays.tue'),
    t('finance.sales.import.weekdays.wed'),
    t('finance.sales.import.weekdays.thu'),
    t('finance.sales.import.weekdays.fri'),
    t('finance.sales.import.weekdays.sat'),
    t('finance.sales.import.weekdays.sun'),
  ];

  const formatModalDateTitle = (isoDate: string) => {
    const [y, m, d] = isoDate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.toLocaleDateString(locale === 'hi' ? 'hi-IN' : 'en-US', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  };

  return (
    <Card className="border-stone-200 shadow-xs overflow-hidden">
      {/* 1. Header with Title & Legend */}
      <CardHeader className="pb-3 border-b border-stone-100 bg-stone-50/50">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <CardTitle className="text-base font-bold text-stone-900 flex items-center gap-2">
              <CalendarIcon className="h-5 w-5 text-amber-600" />
              {t('finance.sales.import.calendarTitle')}
            </CardTitle>
            <CardDescription className="text-xs text-stone-500 mt-0.5">
              {t('finance.sales.import.calendarSubtitle')}
            </CardDescription>
          </div>

          {/* Compact Legend */}
          <div className="flex items-center gap-3 text-xs shrink-0 flex-wrap">
            <span className="inline-flex items-center gap-1.5 text-stone-700 font-medium">
              <span className="h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-emerald-100" />
              <span>{t('finance.sales.import.legendImported')}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 text-stone-700 font-medium">
              <span className="h-2 w-2 rounded-full bg-rose-500 ring-2 ring-rose-100" />
              <span>{t('finance.sales.import.legendPending')}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 text-stone-700 font-medium">
              <span className="h-2 w-2 rounded-full bg-amber-500 ring-2 ring-amber-100" />
              <span>{t('finance.sales.import.legendToday')}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 text-stone-500 font-medium">
              <span className="h-2 w-2 rounded-full bg-stone-300" />
              <span>{t('finance.sales.import.legendNotApplicable')}</span>
            </span>
          </div>
        </div>

        {/* 2. Month Navigation & Summary Counters Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-3 mt-1 border-t border-stone-200/60">
          <div className="flex items-center justify-between sm:justify-start gap-2 w-full sm:w-auto">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handlePrevMonth}
              className="h-8 px-2 text-xs font-semibold gap-1 text-stone-700 border-stone-300 hover:bg-stone-100"
              title={t('finance.sales.import.prevMonth')}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t('finance.sales.import.prevMonth')}</span>
            </Button>

            <span className="min-w-[130px] sm:min-w-[150px] text-center font-black text-sm sm:text-base text-stone-900 capitalize tracking-tight px-2 flex items-center justify-center gap-1.5">
              <span>{monthLabel}</span>
              {loading && <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-600" />}
            </span>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleNextMonth}
              className="h-8 px-2 text-xs font-semibold gap-1 text-stone-700 border-stone-300 hover:bg-stone-100"
              title={t('finance.sales.import.nextMonth')}
            >
              <span className="hidden sm:inline">{t('finance.sales.import.nextMonth')}</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>

          <div className="flex items-center gap-2 text-xs flex-wrap">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-950 font-semibold shadow-2xs">
              <FileSpreadsheet className="h-3.5 w-3.5 text-amber-600" />
              <span>
                {t('finance.sales.import.summaryReports', {
                  imported: totalImportedReports,
                  total: totalExpectedReports,
                })}
              </span>
            </div>

            <div
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl border font-semibold shadow-2xs ${
                isMonthFullyComplete
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : isMonthPartiallyComplete
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-stone-100 border-stone-200 text-stone-700'
              }`}
            >
              <CheckCircle2
                className={`h-3.5 w-3.5 ${
                  isMonthFullyComplete
                    ? 'text-emerald-600'
                    : isMonthPartiallyComplete
                    ? 'text-amber-600'
                    : 'text-stone-500'
                }`}
              />
              <span>
                {t('finance.sales.import.summaryDays', {
                  complete: totalCompleteDays,
                  total: expectedDaysCount,
                })}
              </span>
            </div>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-3 sm:p-4 space-y-3">
        {/* 2b. Start From Date (Catch-Up 2-Row Grid: 5 Daily + 5 Multi-Day Audit Reports) */}
        {(catchUp.length > 0 || multidayCatchUp.length > 0) && (
          <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-2.5 sm:p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-stone-800">
                <Clock className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                <span>{t('finance.sales.import.catchUp.title')}</span>
              </div>
              <span className="text-[11px] text-stone-500">
                {t('finance.sales.import.catchUp.subtitle')}
              </span>
            </div>

            {/* Row 1: 5 Daily Reports */}
            {catchUp.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500">
                  {t('finance.sales.import.catchUp.dailyRowTitle')}
                </div>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
                  {catchUp.map((item, idx) => {
                    const pillLabel = t(`finance.sales.import.${item.pillLabelKey}`);
                    const shortLocale = locale === 'hi' ? 'hi' : 'en';
                    const isLastOddMobileCard = catchUp.length % 2 === 1 && idx === catchUp.length - 1;
                    const colSpanClass = isLastOddMobileCard ? 'col-span-2 md:col-span-1' : '';

                    if (item.isUpToDate) {
                      const throughLabel = formatShortCalendarDate(item.upToDateThrough, shortLocale);
                      return (
                        <div
                          key={item.key}
                          className={`${colSpanClass} rounded-xl bg-emerald-50/90 border border-emerald-200/90 px-3 py-2 flex flex-col justify-between gap-0.5 text-left`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] font-bold text-emerald-950 uppercase tracking-wide">
                              {pillLabel}
                            </span>
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                          </div>
                          <div className="text-sm font-black text-emerald-800 leading-tight">
                            {t('finance.sales.import.catchUp.upToDate')}
                          </div>
                          <div className="text-[11px] text-emerald-700/90 truncate">
                            {throughLabel
                              ? t('finance.sales.import.catchUp.throughDateCap', { date: throughLabel })
                              : '\u00A0'}
                          </div>
                        </div>
                      );
                    }

                    const startLabel = formatShortCalendarDate(item.earliestMissingDate, shortLocale);
                    const countLabel =
                      item.missingCount === 1
                        ? t('finance.sales.import.catchUp.daySingle')
                        : t('finance.sales.import.catchUp.daysCount', { count: item.missingCount });
                    const isHighlightedCard = highlightedDate === item.earliestMissingDate;

                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => item.earliestMissingDate && handleJumpToDate(item.earliestMissingDate)}
                        title={
                          startLabel
                            ? t('finance.sales.import.catchUp.jumpHint', { date: startLabel })
                            : undefined
                        }
                        className={`${colSpanClass} rounded-xl border px-3 py-2 flex flex-col justify-between gap-0.5 text-left transition-all cursor-pointer hover:shadow-xs active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                          isHighlightedCard
                            ? 'bg-amber-50 border-amber-400 text-amber-950 ring-1 ring-amber-400'
                            : 'bg-white hover:bg-rose-50/70 border-rose-200/90 text-rose-950'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[11px] font-bold text-stone-700 uppercase tracking-wide">
                            {pillLabel}
                          </span>
                          <span
                            className={`h-2 w-2 rounded-full shrink-0 ${
                              isHighlightedCard ? 'bg-amber-500' : 'bg-rose-500'
                            }`}
                          />
                        </div>
                        <div className="text-sm font-black text-rose-800 leading-tight">
                          {startLabel || '—'}
                        </div>
                        <div className="text-[11px] text-stone-500 truncate">
                          {countLabel}
                          {item.isSingleDayOnly
                            ? ` · ${t('finance.sales.import.catchUp.singleDayShort')}`
                            : ''}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Row 2: Collapsible Multi-Day Audit Reports Drawer (Collapsed by default) */}
            {multidayCatchUp.length > 0 && (() => {
              const pendingAuditCount = multidayCatchUp.filter((item) => !item.isUpToDate).length;
              return (
                <div className="pt-2 border-t border-stone-200/70">
                  <button
                    type="button"
                    aria-expanded={auditDrawerOpen}
                    aria-controls="multiday-audit-drawer"
                    onClick={() => setAuditDrawerOpen((prev) => !prev)}
                    className="w-full flex items-center justify-between gap-2 py-1 text-left rounded-lg hover:bg-stone-100/70 px-1.5 -mx-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-stone-600 truncate">
                        {t('finance.sales.import.catchUp.auditRowTitle')}
                      </span>
                      {pendingAuditCount > 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 border border-rose-200 px-2 py-0.5 text-[10px] font-bold text-rose-700 shrink-0">
                          <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
                          {t('finance.sales.import.catchUp.auditDrawerPending', { count: pendingAuditCount })}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-bold text-emerald-700 shrink-0">
                          <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                          {t('finance.sales.import.catchUp.upToDate')}
                        </span>
                      )}
                    </div>
                    <ChevronDown
                      className={`h-4 w-4 text-stone-500 shrink-0 transition-transform duration-200 ${
                        auditDrawerOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  <div
                    id="multiday-audit-drawer"
                    aria-hidden={!auditDrawerOpen}
                    className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${
                      auditDrawerOpen ? 'grid-rows-[1fr] opacity-100 mt-2' : 'grid-rows-[0fr] opacity-0'
                    }`}
                  >
                    <div className="overflow-hidden">
                      <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
                        {multidayCatchUp.map((item, idx) => {
                          const pillLabel = t(`finance.sales.import.${item.labelKey}`);
                          const shortLocale = locale === 'hi' ? 'hi' : 'en';
                          const isLastOddMobileCard =
                            multidayCatchUp.length % 2 === 1 && idx === multidayCatchUp.length - 1;
                          const colSpanClass = isLastOddMobileCard ? 'col-span-2 md:col-span-1' : '';

                          if (item.isUpToDate) {
                            const throughLabel = formatShortCalendarDate(item.upToDateThrough, shortLocale);
                            return (
                              <div
                                key={item.key}
                                className={`${colSpanClass} rounded-xl bg-emerald-50/90 border border-emerald-200/90 px-3 py-2 flex flex-col justify-between gap-0.5 text-left`}
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-[11px] font-bold text-emerald-950 truncate">
                                    {pillLabel}
                                  </span>
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                                </div>
                                <div className="text-sm font-black text-emerald-800 leading-tight">
                                  {t('finance.sales.import.catchUp.upToDate')}
                                </div>
                                <div className="text-[11px] text-emerald-700/90 truncate">
                                  {throughLabel
                                    ? t('finance.sales.import.catchUp.throughDateCap', { date: throughLabel })
                                    : '\u00A0'}
                                </div>
                              </div>
                            );
                          }

                          const startLabel = formatShortCalendarDate(item.earliestMissingDate, shortLocale);
                          const countLabel =
                            item.missingCount === 1
                              ? t('finance.sales.import.catchUp.daySingle')
                              : t('finance.sales.import.catchUp.daysCount', { count: item.missingCount });
                          const isHighlightedCard = highlightedDate === item.earliestMissingDate;

                          return (
                            <button
                              key={item.key}
                              type="button"
                              tabIndex={auditDrawerOpen ? 0 : -1}
                              onClick={() => item.earliestMissingDate && handleJumpToDate(item.earliestMissingDate)}
                              title={
                                startLabel
                                  ? t('finance.sales.import.catchUp.jumpHint', { date: startLabel })
                                  : undefined
                              }
                              className={`${colSpanClass} rounded-xl border px-3 py-2 flex flex-col justify-between gap-0.5 text-left transition-all cursor-pointer hover:shadow-xs active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                                isHighlightedCard
                                  ? 'bg-amber-50 border-amber-400 text-amber-950 ring-1 ring-amber-400'
                                  : 'bg-white hover:bg-rose-50/70 border-rose-200/90 text-rose-950'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[11px] font-bold text-stone-700 truncate">
                                  {pillLabel}
                                </span>
                                <span
                                  className={`h-2 w-2 rounded-full shrink-0 ${
                                    isHighlightedCard ? 'bg-amber-500' : 'bg-rose-500'
                                  }`}
                                />
                              </div>
                              <div className="text-sm font-black text-rose-800 leading-tight">
                                {startLabel ? t('finance.sales.import.catchUp.fromDate', { date: startLabel }) : '—'}
                              </div>
                              <div className="text-[11px] text-stone-500 truncate">
                                {countLabel}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Compact Daily Punch Report Coverage Pill */}
            {punchCatchUp && (
              <div className="pt-2 border-t border-stone-200/70 flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-stone-600">
                  <Clock className="h-3.5 w-3.5 text-amber-600" />
                  <span>{t('finance.sales.import.catchUp.punchBadgeLabel')}:</span>
                </div>
                {punchCatchUp.isUpToDate ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] font-semibold text-emerald-800">
                    <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                    <span>
                      {t('finance.sales.import.catchUp.upToDate')}
                      {punchCatchUp.upToDateThrough
                        ? ` · ${t('finance.sales.import.catchUp.throughDateCap', {
                            date: formatShortCalendarDate(
                              punchCatchUp.upToDateThrough,
                              locale === 'hi' ? 'hi' : 'en'
                            ),
                          })}`
                        : ''}
                    </span>
                  </span>
                ) : punchCatchUp.earliestMissingDate ? (
                  <button
                    type="button"
                    onClick={() =>
                      punchCatchUp.earliestMissingDate && handleJumpToDate(punchCatchUp.earliestMissingDate)
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white hover:bg-rose-50 border border-rose-200 text-[11px] font-semibold text-rose-800 cursor-pointer transition-colors"
                  >
                    <span className="h-2 w-2 rounded-full bg-rose-500 shrink-0" />
                    <span>
                      {t('finance.sales.import.catchUp.fromDate', {
                        date: formatShortCalendarDate(
                          punchCatchUp.earliestMissingDate,
                          locale === 'hi' ? 'hi' : 'en'
                        ),
                      })}{' '}
                      ·{' '}
                      {punchCatchUp.missingCount === 1
                        ? t('finance.sales.import.catchUp.daySingle')
                        : t('finance.sales.import.catchUp.daysCount', { count: punchCatchUp.missingCount })}
                    </span>
                  </button>
                ) : null}
              </div>
            )}
          </div>
        )}

        {/* Weekday Column Headers */}
        <div className="grid grid-cols-7 gap-1.5 sm:gap-2 text-center">
          {weekdays.map((wd, idx) => (
            <div
              key={idx}
              className="py-1 text-[11px] font-bold text-stone-500 uppercase tracking-wider bg-stone-100/70 rounded-lg"
            >
              {wd}
            </div>
          ))}
        </div>

        {/* DESKTOP CALENDAR GRID */}
        <div className="hidden md:grid grid-cols-7 gap-2">
          {Array.from({ length: startOffset }).map((_, idx) => (
            <div
              key={`offset-${idx}`}
              className="min-h-[112px] rounded-xl bg-stone-50/40 border border-dashed border-stone-200/50"
            />
          ))}

          {days.map((day) => {
            const isHighlighted = highlightedDate === day.dateStr;
            const isPartialDay = !day.isFuture && !day.isComplete && day.importedCount > 0;
            const isPastEmptyDay = !day.isFuture && !day.isToday && day.importedCount === 0;

            return (
              <div
                key={day.dateStr}
                ref={(el) => {
                  if (el && el.offsetParent !== null) {
                    dayTileRefs.current[day.dateStr] = el;
                  }
                }}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedDay(day)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedDay(day);
                  }
                }}
                className={`min-h-[112px] p-1.5 rounded-xl border transition-all flex flex-col justify-between cursor-pointer hover:border-amber-400 hover:shadow-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                  isHighlighted
                    ? 'border-amber-500 bg-amber-50/40 ring-2 ring-amber-400 shadow-xs'
                    : day.isToday
                    ? 'border-amber-400 bg-amber-50/20 ring-1 ring-amber-400'
                    : day.isComplete
                    ? 'border-emerald-200/80 bg-white hover:bg-emerald-50/10'
                    : day.isFuture
                    ? 'border-stone-200/50 bg-stone-50/35'
                    : 'border-stone-200 bg-white'
                }`}
              >
                {/* Day Card Header */}
                <div className={`flex items-center justify-between pb-1 ${day.isFuture ? '' : 'border-b border-stone-100'}`}>
                  <span
                    className={`text-xs font-black ${
                      day.isToday
                        ? 'text-amber-700 bg-amber-100 px-1.5 py-0.2 rounded-md font-mono'
                        : day.isFuture
                        ? 'text-stone-400'
                        : 'text-stone-900'
                    }`}
                  >
                    {day.dayNumber}
                  </span>

                  {day.isComplete ? (
                    <Badge variant="success" className="h-4 px-1.5 text-[9px] font-bold bg-emerald-100 text-emerald-800 border-0">
                      <Check className="h-2.5 w-2.5 mr-0.5" /> {UNIFIED_DAILY_REPORT_CONFIG.length}/{UNIFIED_DAILY_REPORT_CONFIG.length}
                    </Badge>
                  ) : day.isFuture ? null : (
                    <span
                      className={`inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-bold ${
                        isPartialDay
                          ? 'bg-amber-100 text-amber-800'
                          : isPastEmptyDay
                          ? 'bg-rose-100 text-rose-700'
                          : 'bg-stone-100 text-stone-600'
                      }`}
                    >
                      {day.importedCount}/{UNIFIED_DAILY_REPORT_CONFIG.length}
                    </span>
                  )}
                </div>

                {/* Quiet Empty Body on Future Dates; Uniform 2-Column Pill Grid on Active/Past Days */}
                {day.isFuture ? (
                  <div className="flex-1 flex items-center justify-center">
                    <span className="text-xs text-stone-300 font-medium select-none">—</span>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-1 pt-1.5">
                    {day.reports.map((r) => {
                      const label = t(`finance.sales.import.${r.labelKey}`);

                      if (r.status === 'imported') {
                        return (
                          <span
                            key={r.key}
                            title={`${t(`finance.sales.import.${r.fullTitleKey}`)} (${t('finance.sales.import.statusImported')})`}
                            className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[9.5px] leading-tight font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/80 whitespace-nowrap min-w-0"
                          >
                            <span className="w-2 flex items-center justify-center shrink-0">
                              <Check className="h-2 w-2 text-emerald-600" />
                            </span>
                            <span className="truncate">{label}</span>
                          </span>
                        );
                      }

                      return (
                        <span
                          key={r.key}
                          title={`${t(`finance.sales.import.${r.fullTitleKey}`)} (${t('finance.sales.import.statusMissing')})`}
                          className={`inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[9.5px] leading-tight font-medium whitespace-nowrap min-w-0 ${
                            day.isToday
                              ? 'bg-amber-50 text-amber-800 border border-amber-200/80'
                              : 'bg-rose-50 text-rose-700 border border-rose-200/80'
                          }`}
                        >
                          <span className="w-2 flex items-center justify-center shrink-0">
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                day.isToday ? 'bg-amber-500' : 'bg-rose-500'
                              }`}
                            />
                          </span>
                          <span className="truncate">{label}</span>
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* MOBILE DOT-ORDER LEGEND */}
        <div className="md:hidden text-[11px] font-medium text-stone-500 text-center bg-stone-50 border border-stone-200/80 rounded-lg py-1 px-2">
          {t('finance.sales.import.mobileDotLegend')}
        </div>

        {/* MOBILE CALENDAR GRID */}
        <div className="grid md:hidden grid-cols-7 gap-1 sm:gap-1.5">
          {Array.from({ length: startOffset }).map((_, idx) => (
            <div
              key={`offset-mobile-${idx}`}
              className="h-14 sm:h-16 rounded-xl bg-stone-50/40 border border-dashed border-stone-200/50"
            />
          ))}

          {days.map((day) => {
            const isHighlighted = highlightedDate === day.dateStr;
            const isPartialDay = !day.isFuture && !day.isComplete && day.importedCount > 0;
            const isPastEmptyDay = !day.isFuture && !day.isToday && day.importedCount === 0;

            return (
              <button
                type="button"
                key={`mobile-${day.dateStr}`}
                ref={(el) => {
                  if (el && el.offsetParent !== null) {
                    dayTileRefs.current[day.dateStr] = el;
                  }
                }}
                onClick={() => setSelectedDay(day)}
                className={`h-14 sm:h-16 p-1 rounded-xl border flex flex-col items-center justify-between transition-transform active:scale-95 touch-manipulation cursor-pointer ${
                  isHighlighted
                    ? 'border-amber-500 bg-amber-50/60 ring-2 ring-amber-400'
                    : day.isToday
                    ? 'border-amber-400 bg-amber-50/40 ring-1 ring-amber-400'
                    : day.isComplete
                    ? 'border-emerald-200 bg-emerald-50/20'
                    : day.isFuture
                    ? 'border-stone-200/50 bg-stone-50/35'
                    : 'border-stone-200 bg-white'
                }`}
              >
                <span
                  className={`text-xs font-black leading-none ${
                    day.isToday
                      ? 'text-amber-700 bg-amber-100 px-1 py-0.2 rounded font-mono'
                      : day.isFuture
                      ? 'text-stone-400'
                      : 'text-stone-900'
                  }`}
                >
                  {day.dayNumber}
                </span>

                {/* 5 Status Dots on Active/Past Days; Clean Dash on Future Dates */}
                {day.isFuture ? (
                  <span className="text-[11px] font-medium text-stone-300 leading-none py-1">—</span>
                ) : (
                  <div className="flex items-center justify-center gap-0.5 py-1">
                    {day.reports.map((r) => {
                      const dotColor =
                        r.status === 'imported'
                          ? 'bg-emerald-500'
                          : day.isToday
                          ? 'bg-amber-500'
                          : 'bg-rose-500';
                      return (
                        <span
                          key={r.key}
                          className={`h-1.5 w-1.5 rounded-full ${dotColor}`}
                          title={t(`finance.sales.import.${r.labelKey}`)}
                        />
                      );
                    })}
                  </div>
                )}

                <span
                  className={`text-[8px] sm:text-[9px] font-bold leading-none ${
                    day.isComplete
                      ? 'text-emerald-700'
                      : day.isFuture
                      ? 'text-stone-300'
                      : isPartialDay
                      ? 'text-amber-700'
                      : isPastEmptyDay
                      ? 'text-rose-700'
                      : 'text-stone-500'
                  }`}
                >
                  {day.isComplete
                    ? '✓'
                    : day.isFuture
                    ? '\u00A0'
                    : `${day.importedCount}/${UNIFIED_DAILY_REPORT_CONFIG.length}`}
                </span>
              </button>
            );
          })}
        </div>
      </CardContent>

      {/* POLISHED DAY STATUS MODAL (All 5 Reports, Clean Non-Truncated Titles) */}
      {selectedDay && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedDay(null);
          }}
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-4 sm:p-5 shadow-2xl border border-stone-200 space-y-4">
            <div className="flex items-center justify-between border-b border-stone-100 pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900">
                  {t('finance.sales.import.mobileModalTitle', {
                    date: formatModalDateTitle(selectedDay.dateStr),
                  })}
                </h3>
                <p className="text-xs text-stone-500 mt-0.5">
                  {selectedDay.isComplete
                    ? t('finance.sales.import.mobileStatusComplete')
                    : selectedDay.isFuture
                    ? t('finance.sales.import.mobileStatusFuture')
                    : t('finance.sales.import.mobileStatusIncomplete', { count: selectedDay.importedCount })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDay(null)}
                aria-label={t('finance.sales.import.close')}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-2.5">
              {selectedDay.reports.map((r) => {
                const label = t(`finance.sales.import.${r.labelKey}`);
                const fullTitle = t(`finance.sales.import.${r.fullTitleKey}`);

                return (
                  <div
                    key={r.key}
                    className={`p-3 rounded-xl border flex items-center justify-between gap-3 ${
                      r.status === 'imported'
                        ? 'bg-emerald-50/40 border-emerald-200/80 text-emerald-950'
                        : r.status === 'pending'
                        ? selectedDay.isToday
                          ? 'bg-amber-50/40 border-amber-200/80 text-amber-950'
                          : 'bg-rose-50/40 border-rose-200/80 text-rose-950'
                        : 'bg-stone-50/40 border-stone-200/60 text-stone-500'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <strong className="text-xs font-bold text-stone-900 leading-snug">
                          {fullTitle}
                        </strong>
                        <span className="text-[10px] text-stone-400 font-mono shrink-0">({label})</span>
                      </div>
                      {r.batch && (
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-0.5 text-[11px] text-stone-500">
                          <span
                            className="font-mono truncate max-w-[180px]"
                            title={r.batch.file_name}
                          >
                            {r.batch.file_name}
                          </span>
                          <span>•</span>
                          <span>
                            {t('finance.sales.import.recordsCount', { count: r.batch.record_count })}
                          </span>
                          {r.batch.total_net_sales !== undefined && r.batch.total_net_sales > 0 && (
                            <>
                              <span>•</span>
                              <span className="font-semibold text-stone-700">
                                {formatINR(r.batch.total_net_sales)}
                              </span>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="shrink-0">
                      {r.status === 'imported' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 text-xs font-bold">
                          <Check className="h-3.5 w-3.5" />
                          <span>{t('finance.sales.import.statusImported')}</span>
                        </span>
                      ) : r.status === 'pending' ? (
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold ${
                            selectedDay.isToday
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-rose-100 text-rose-800'
                          }`}
                        >
                          <AlertCircle className="h-3.5 w-3.5" />
                          <span>{t('finance.sales.import.statusMissing')}</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-stone-100 text-stone-500 text-xs font-medium">
                          <span>—</span>
                          <span>{t('finance.sales.import.statusFuture')}</span>
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="pt-2">
              <Button
                type="button"
                variant="outline"
                className="w-full text-xs font-semibold"
                onClick={() => setSelectedDay(null)}
              >
                {t('finance.sales.import.close')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

function prevPad(n: number): string {
  return String(n).padStart(2, '0');
}
