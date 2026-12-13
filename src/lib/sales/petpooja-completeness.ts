import { getTodayBusinessDate } from '@/lib/utils';

/**
 * Authoritative Canonical List of the 4 Petpooja Daily Sales Report Types.
 * HOURLY_ITEM_SALES has been streamlined out (derived on-the-fly from ITEM_ORDER_DETAILS).
 * MENU_MASTER is master configuration data and is NOT part of daily sales completeness.
 */
export const REQUIRED_PETPOOJA_DAILY_REPORTS = [
  'ITEM_ORDER_DETAILS',
  'ORDERS_MASTER',
  'EXECUTIVE_SUMMARY',
  'KOT_ITEMWISE',
] as const;

export type PetpoojaDailyReportType = (typeof REQUIRED_PETPOOJA_DAILY_REPORTS)[number];
export type DailyReportTypeKey = PetpoojaDailyReportType;

export type PetpoojaDayStatus = 'uploaded' | 'dueToday' | 'overdue' | 'upcoming';
export type PetpoojaReportItemStatus = 'imported' | 'pending' | 'future';
export type ReportStatus = PetpoojaReportItemStatus;

export interface PetpoojaReportConfigItem {
  key: PetpoojaDailyReportType;
  labelKey: string;
  fullTitleKey: string;
}

export const DAILY_REPORT_CONFIG: readonly PetpoojaReportConfigItem[] = [
  {
    key: 'ITEM_ORDER_DETAILS',
    labelKey: 'shortReportLabels.details',
    fullTitleKey: 'reportTypes.itemOrderDetails',
  },
  {
    key: 'ORDERS_MASTER',
    labelKey: 'shortReportLabels.orders',
    fullTitleKey: 'reportTypes.ordersMaster',
  },
  {
    key: 'EXECUTIVE_SUMMARY',
    labelKey: 'shortReportLabels.executive',
    fullTitleKey: 'reportTypes.executiveSummary',
  },
  {
    key: 'KOT_ITEMWISE',
    labelKey: 'shortReportLabels.kot',
    fullTitleKey: 'reportTypes.kotItemwise',
  },
] as const;

export function getPetpoojaReportFullTitleKey(key: PetpoojaDailyReportType): string {
  const cfg = DAILY_REPORT_CONFIG.find((c) => c.key === key);
  return cfg ? `finance.sales.import.${cfg.fullTitleKey}` : key;
}

export function getPetpoojaReportShortLabelKey(key: PetpoojaDailyReportType): string {
  const cfg = DAILY_REPORT_CONFIG.find((c) => c.key === key);
  return cfg ? `finance.sales.import.${cfg.labelKey}` : key;
}

export interface PetpoojaReportItemEvaluation {
  key: PetpoojaDailyReportType;
  isImported: boolean;
  status: PetpoojaReportItemStatus;
}

export interface PetpoojaDayEvaluation {
  /** The Petpooja business/report date D (format: YYYY-MM-DD) */
  reportDate: string;
  /** The upload due date D + 1 (format: YYYY-MM-DD) */
  dueDate: string;
  /** The reference evaluation date, defaults to today's business date */
  referenceDate: string;
  /** Total daily reports required for completeness (always 4) */
  requiredCount: 4;
  /** Count of distinct required daily reports present (0 to 4) */
  importedCount: number;
  /** Whether all 4 required daily reports are present */
  isComplete: boolean;
  /** Whether the report date is in the future relative to the reference date */
  isFuture: boolean;
  /** Whether the reference date is before the upload due date (not yet due) */
  isBeforeDue: boolean;
  /** Whether the reference date is exactly the upload due date (D + 1) */
  isDueToday: boolean;
  /** Whether the report has become due (referenceDate >= dueDate while incomplete) */
  isDue: boolean;
  /** Whether the report is overdue (referenceDate > dueDate while incomplete) */
  isOverdue: boolean;
  /** Missing required report types */
  missingReportTypes: PetpoojaDailyReportType[];
  /** Present required report types */
  presentReportTypes: PetpoojaDailyReportType[];
  /** Overall daily completeness status: uploaded | dueToday | overdue | upcoming */
  status: PetpoojaDayStatus;
  /** Individual report item evaluations */
  reports: Record<PetpoojaDailyReportType, PetpoojaReportItemEvaluation>;
}

/**
 * Calculates due date for a Petpooja report date D (due on D + 1).
 */
export function getPetpoojaDueDate(reportDate: string): string {
  const [y, m, d] = reportDate.split('-').map(Number);
  const dObj = new Date(Date.UTC(y, m - 1, d + 1));
  const year = dObj.getUTCFullYear();
  const month = String(dObj.getUTCMonth() + 1).padStart(2, '0');
  const day = String(dObj.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Converts an operational business date O to its corresponding Petpooja report date (O - 1).
 */
export function getPreviousPetpoojaReportDate(operationalDate: string): string {
  const [y, m, d] = operationalDate.split('-').map(Number);
  const dObj = new Date(Date.UTC(y, m - 1, d - 1));
  const year = dObj.getUTCFullYear();
  const month = String(dObj.getUTCMonth() + 1).padStart(2, '0');
  const day = String(dObj.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Single Authoritative Business Rule Helper for evaluating Petpooja daily report completeness.
 *
 * @param reportDate The Petpooja business/report date D (e.g. '2026-09-30')
 * @param importedReportTypes Iterable of report types imported for reportDate
 * @param referenceDate The reference date (e.g. current business date), defaults to getTodayBusinessDate()
 */
export function evaluatePetpoojaReportStatus(
  reportDate: string,
  importedReportTypes: Iterable<string>,
  referenceDate: string = getTodayBusinessDate()
): PetpoojaDayEvaluation {
  const dueDate = getPetpoojaDueDate(reportDate);
  const isFuture = reportDate > referenceDate;

  const importedSet = new Set(importedReportTypes);
  const presentReportTypes: PetpoojaDailyReportType[] = [];
  const missingReportTypes: PetpoojaDailyReportType[] = [];
  const reportsRecord = {} as Record<PetpoojaDailyReportType, PetpoojaReportItemEvaluation>;

  REQUIRED_PETPOOJA_DAILY_REPORTS.forEach((typeKey) => {
    const isImported = importedSet.has(typeKey);
    if (isImported) {
      presentReportTypes.push(typeKey);
    } else {
      missingReportTypes.push(typeKey);
    }

    let itemStatus: PetpoojaReportItemStatus = 'pending';
    if (isFuture) {
      itemStatus = 'future';
    } else if (isImported) {
      itemStatus = 'imported';
    } else {
      itemStatus = 'pending';
    }

    reportsRecord[typeKey] = {
      key: typeKey,
      isImported,
      status: itemStatus,
    };
  });

  const importedCount = presentReportTypes.length;
  const isComplete = importedCount === REQUIRED_PETPOOJA_DAILY_REPORTS.length;

  const isDueToday = !isFuture && !isComplete && referenceDate === dueDate;
  const isBeforeDue = !isComplete && referenceDate < dueDate;
  const isOverdue = !isFuture && !isComplete && referenceDate > dueDate;
  const isDue = isDueToday || isOverdue;

  let status: PetpoojaDayStatus = 'upcoming';
  if (isComplete) {
    status = 'uploaded';
  } else if (isFuture || isBeforeDue) {
    status = 'upcoming';
  } else if (isDueToday) {
    status = 'dueToday';
  } else {
    // isOverdue
    status = 'overdue';
  }

  return {
    reportDate,
    dueDate,
    referenceDate,
    requiredCount: 4,
    importedCount,
    isComplete,
    isFuture,
    isBeforeDue,
    isDueToday,
    isDue,
    isOverdue,
    missingReportTypes,
    presentReportTypes,
    status,
    reports: reportsRecord,
  };
}

// ============================================================================
// UNIFIED 5/5 DAILY REPORT COMPLETENESS (4 SALES REPORTS + BIOMETRIC ATTENDANCE)
// ============================================================================

export const UNIFIED_DAILY_REPORTS = [
  'ITEM_ORDER_DETAILS',
  'ORDERS_MASTER',
  'EXECUTIVE_SUMMARY',
  'KOT_ITEMWISE',
  'ATTENDANCE',
] as const;

export type UnifiedDailyReportType = (typeof UNIFIED_DAILY_REPORTS)[number];

export interface UnifiedReportConfigItem {
  key: UnifiedDailyReportType;
  pillLabelKey: string;
  fullTitleKey: string;
  isSingleDayOnly?: boolean;
}

export const UNIFIED_DAILY_REPORT_CONFIG: readonly UnifiedReportConfigItem[] = [
  {
    key: 'ITEM_ORDER_DETAILS',
    pillLabelKey: 'shortPills.items',
    fullTitleKey: 'modalReportTitles.itemOrderDetails',
  },
  {
    key: 'ORDERS_MASTER',
    pillLabelKey: 'shortPills.orders',
    fullTitleKey: 'modalReportTitles.ordersMaster',
  },
  {
    key: 'EXECUTIVE_SUMMARY',
    pillLabelKey: 'shortPills.exec',
    fullTitleKey: 'modalReportTitles.executiveSummary',
    isSingleDayOnly: true,
  },
  {
    key: 'KOT_ITEMWISE',
    pillLabelKey: 'shortPills.kot',
    fullTitleKey: 'modalReportTitles.kotItemwise',
  },
  {
    key: 'ATTENDANCE',
    pillLabelKey: 'shortPills.att',
    fullTitleKey: 'modalReportTitles.attendance',
  },
] as const;

export interface UnifiedReportItemEvaluation {
  key: UnifiedDailyReportType;
  isImported: boolean;
  status: PetpoojaReportItemStatus;
}

export interface UnifiedDayEvaluation {
  reportDate: string;
  dueDate: string;
  referenceDate: string;
  requiredCount: 5;
  importedCount: number;
  isComplete: boolean;
  isFuture: boolean;
  missingReportTypes: UnifiedDailyReportType[];
  presentReportTypes: UnifiedDailyReportType[];
  reports: Record<UnifiedDailyReportType, UnifiedReportItemEvaluation>;
}

export function evaluateUnifiedDailyReportStatus(
  reportDate: string,
  importedReportTypes: Iterable<string>,
  referenceDate: string = getTodayBusinessDate()
): UnifiedDayEvaluation {
  const dueDate = getPetpoojaDueDate(reportDate);
  const isFuture = reportDate > referenceDate;
  const importedSet = new Set(importedReportTypes);

  const presentReportTypes: UnifiedDailyReportType[] = [];
  const missingReportTypes: UnifiedDailyReportType[] = [];
  const reports = {} as Record<UnifiedDailyReportType, UnifiedReportItemEvaluation>;

  for (const typeKey of UNIFIED_DAILY_REPORTS) {
    const isImported = importedSet.has(typeKey);
    if (isImported) presentReportTypes.push(typeKey);
    else missingReportTypes.push(typeKey);

    reports[typeKey] = {
      key: typeKey,
      isImported,
      status: isFuture ? 'future' : isImported ? 'imported' : 'pending',
    };
  }

  const importedCount = presentReportTypes.length;
  return {
    reportDate,
    dueDate,
    referenceDate,
    requiredCount: 5,
    importedCount,
    isComplete: importedCount === UNIFIED_DAILY_REPORTS.length,
    isFuture,
    missingReportTypes,
    presentReportTypes,
    reports,
  };
}

function shiftIsoDateUtc(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export interface CatchUpReportStatus {
  key: UnifiedDailyReportType;
  pillLabelKey: string;
  fullTitleKey: string;
  isSingleDayOnly: boolean;
  earliestMissingDate: string | null;
  missingCount: number;
  latestImportedDate: string | null;
  minImportedDate: string | null;
  upToDateThrough: string | null;
  isUpToDate: boolean;
}

/**
 * Computes the earliest missing date ("Start From Date") and pending day count
 * for each of the 5 daily reports from its active operational start date through yesterday (today - 1).
 * Handles cross-month gaps cleanly (e.g., Attendance missing from 29 Nov while Sales is missing from 8 Dec).
 */
export function computeCatchUpStatus(
  importedDatesByReport: Partial<Record<UnifiedDailyReportType, Iterable<string>>>,
  todayStr: string = getTodayBusinessDate(),
  maxLookbackDays: number = 180
): CatchUpReportStatus[] {
  const yesterday = shiftIsoDateUtc(todayStr, -1);
  const lookbackFloor = shiftIsoDateUtc(yesterday, -Math.max(1, maxLookbackDays));

  const normalizedByType = new Map<UnifiedDailyReportType, { set: Set<string>; sorted: string[]; past: string[] }>();
  let globalMinPastDate: string | null = null;

  for (const cfg of UNIFIED_DAILY_REPORT_CONFIG) {
    const raw = importedDatesByReport[cfg.key] || [];
    const set = new Set<string>();
    for (const d of raw) {
      if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
        set.add(d);
      }
    }
    const sorted = Array.from(set).sort();
    const past = sorted.filter((d) => d <= yesterday);
    if (past.length > 0) {
      if (!globalMinPastDate || past[0] < globalMinPastDate) {
        globalMinPastDate = past[0];
      }
    }
    normalizedByType.set(cfg.key, { set, sorted, past });
  }

  return UNIFIED_DAILY_REPORT_CONFIG.map((cfg) => {
    const entry = normalizedByType.get(cfg.key)!;
    const minImportedDate = entry.past[0] || null;
    const latestImportedDate = entry.sorted[entry.sorted.length - 1] || null;

    const rawStart = minImportedDate || globalMinPastDate || `${yesterday.slice(0, 7)}-01`;
    const scanStart = rawStart < lookbackFloor ? lookbackFloor : rawStart;

    let earliestMissingDate: string | null = null;
    let missingCount = 0;

    if (scanStart <= yesterday) {
      let cur = scanStart;
      while (cur <= yesterday) {
        if (!entry.set.has(cur)) {
          if (!earliestMissingDate) earliestMissingDate = cur;
          missingCount += 1;
        }
        cur = shiftIsoDateUtc(cur, 1);
      }
    }

    const isUpToDate = missingCount === 0;
    return {
      key: cfg.key,
      pillLabelKey: cfg.pillLabelKey,
      fullTitleKey: cfg.fullTitleKey,
      isSingleDayOnly: Boolean(cfg.isSingleDayOnly),
      earliestMissingDate,
      missingCount,
      latestImportedDate,
      minImportedDate,
      upToDateThrough: isUpToDate ? (latestImportedDate || yesterday) : null,
      isUpToDate,
    };
  });
}

/**
 * Formats YYYY-MM-DD into a clean human-readable short date like "8 Dec" or "29 Nov"
 * using Arabic numerals in both EN and HI.
 */
export function formatShortCalendarDate(isoDate: string | null | undefined, locale: 'en' | 'hi' = 'en'): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '';
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (locale === 'hi') {
    const monthsHi = ['जन', 'फर', 'मार्च', 'अप्रै', 'मई', 'जून', 'जुल', 'अग', 'सित', 'अक्टू', 'नव', 'दिस'];
    return `${d} ${monthsHi[m - 1] || ''}`.trim();
  }
  return dt.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

export interface MonthlyCalendarStatsDay {
  dateStr: string;
  isToday: boolean;
  isFuture: boolean;
  isComplete: boolean;
  importedCount: number;
}

export interface MonthlyCalendarKpiSummary {
  totalImportedReports: number;
  totalExpectedReports: number;
  totalCompleteDays: number;
  expectedDaysCount: number;
}

/**
 * Computes monthly header KPIs aligned with the Catch-Up Strip ("through yesterday"):
 * - Completed past days (dateStr < todayStr) always count toward expectedDays.
 * - Today (dateStr === todayStr) ONLY counts toward expectedDays/completedDays once today has
 *   at least one imported report (so an unfinished current day never inflates missing totals
 *   while imported <= expectedReports always holds).
 * - Future days are excluded unless they unexpectedly carry imported batches.
 */
export function computeMonthlyCalendarKpis(
  days: readonly MonthlyCalendarStatsDay[],
  reportsPerDay: number = UNIFIED_DAILY_REPORT_CONFIG.length
): MonthlyCalendarKpiSummary {
  let totalImportedReports = 0;
  let totalCompleteDays = 0;
  let expectedDaysCount = 0;

  for (const day of days) {
    const imported = Math.max(0, day.importedCount);
    const shouldCountExpected = !day.isFuture && (!day.isToday || imported > 0 || day.isComplete);
    const hasUnexpectedFutureImports = day.isFuture && imported > 0;

    if (shouldCountExpected || hasUnexpectedFutureImports) {
      expectedDaysCount += 1;
      totalImportedReports += imported;
      if (day.isComplete) {
        totalCompleteDays += 1;
      }
    }
  }

  return {
    totalImportedReports,
    totalExpectedReports: expectedDaysCount * reportsPerDay,
    totalCompleteDays,
    expectedDaysCount,
  };
}

export const MULTIDAY_AUDIT_REPORTS = [
  'COMPLIMENTARY_ORDERS',
  'DISCOUNTED_ORDERS',
  'DUE_PAYMENTS',
  'ORDER_PRINT_COUNTS',
  'ORDER_AUDIT_ITEMWISE',
] as const;

export type MultidayAuditReportKey = (typeof MULTIDAY_AUDIT_REPORTS)[number];

export interface MultidayAuditConfigItem {
  key: MultidayAuditReportKey;
  labelKey: string;
}

export const MULTIDAY_AUDIT_REPORT_CONFIG: readonly MultidayAuditConfigItem[] = [
  { key: 'COMPLIMENTARY_ORDERS', labelKey: 'auditShortPills.complimentary' },
  { key: 'DISCOUNTED_ORDERS', labelKey: 'auditShortPills.discounted' },
  { key: 'DUE_PAYMENTS', labelKey: 'auditShortPills.duePayments' },
  { key: 'ORDER_PRINT_COUNTS', labelKey: 'auditShortPills.printCounts' },
  { key: 'ORDER_AUDIT_ITEMWISE', labelKey: 'auditShortPills.itemAudit' },
] as const;

export interface MultidayAuditCatchUpStatus {
  key: MultidayAuditReportKey;
  labelKey: string;
  coveredThroughDate: string | null;
  earliestMissingDate: string | null;
  missingCount: number;
  upToDateThrough: string | null;
  isUpToDate: boolean;
}

function diffIsoDaysInclusiveUtc(startIso: string, endIso: string): number {
  if (startIso > endIso) return 0;
  const t1 = Date.parse(`${startIso}T00:00:00Z`);
  const t2 = Date.parse(`${endIso}T00:00:00Z`);
  return Math.floor((t2 - t1) / 86400000) + 1;
}

/**
 * Computes Catch-Up Start From Date & pending day count for the 5 Multi-Day Audit Reports
 * using persisted covered_through_date values compared through yesterday (todayStr - 1).
 * Quiet zero-row date ranges marked covered advance covered_through_date without false gaps.
 */
export function computeMultidayAuditCatchUp(
  coveredThroughByType: Partial<Record<MultidayAuditReportKey, string | null | undefined>>,
  todayStr: string = getTodayBusinessDate(),
  fallbackStartDate?: string | null
): MultidayAuditCatchUpStatus[] {
  const yesterday = shiftIsoDateUtc(todayStr, -1);
  const defaultStart =
    fallbackStartDate && /^\d{4}-\d{2}-\d{2}$/.test(fallbackStartDate) && fallbackStartDate <= yesterday
      ? fallbackStartDate
      : `${yesterday.slice(0, 7)}-01`;

  return MULTIDAY_AUDIT_REPORT_CONFIG.map((cfg) => {
    const rawCovered = coveredThroughByType[cfg.key];
    const coveredThroughDate =
      rawCovered && /^\d{4}-\d{2}-\d{2}$/.test(String(rawCovered).slice(0, 10))
        ? String(rawCovered).slice(0, 10)
        : null;

    if (coveredThroughDate && coveredThroughDate >= yesterday) {
      return {
        key: cfg.key,
        labelKey: cfg.labelKey,
        coveredThroughDate,
        earliestMissingDate: null,
        missingCount: 0,
        upToDateThrough: coveredThroughDate,
        isUpToDate: true,
      };
    }

    const earliestMissingDate = coveredThroughDate
      ? shiftIsoDateUtc(coveredThroughDate, 1)
      : defaultStart;
    const missingCount = diffIsoDaysInclusiveUtc(earliestMissingDate, yesterday);

    return {
      key: cfg.key,
      labelKey: cfg.labelKey,
      coveredThroughDate,
      earliestMissingDate: missingCount > 0 ? earliestMissingDate : null,
      missingCount,
      upToDateThrough: null,
      isUpToDate: missingCount === 0,
    };
  });
}

export function partitionDatesByExisting(
  targetDates: readonly string[],
  existingDates: Iterable<string>
): { existingDates: string[]; missingDates: string[] } {
  const existingSet = new Set(existingDates);
  const existing: string[] = [];
  const missing: string[] = [];
  for (const d of targetDates) {
    if (existingSet.has(d)) existing.push(d);
    else missing.push(d);
  }
  return { existingDates: existing, missingDates: missing };
}

export interface PunchReportCatchUpStatus {
  earliestMissingDate: string | null;
  missingCount: number;
  latestCoveredDate: string | null;
  upToDateThrough: string | null;
  isUpToDate: boolean;
  coveredDaysCount: number;
}

/**
 * Computes Catch-Up Start From Date & pending day count for Attendo's Daily Punch Report
 * without affecting the 5/5 daily sales + attendance calendar contract.
 */
export function computePunchReportCatchUp(
  coveredDates: Iterable<string>,
  todayStr: string = getTodayBusinessDate(),
  fallbackStartDate?: string | null,
  maxLookbackDays: number = 180
): PunchReportCatchUpStatus {
  const yesterday = shiftIsoDateUtc(todayStr, -1);
  const lookbackFloor = shiftIsoDateUtc(yesterday, -Math.max(1, maxLookbackDays));

  const pastDates = new Set<string>();
  let latestCoveredDate: string | null = null;
  let minCoveredPast: string | null = null;

  for (const raw of coveredDates) {
    const d = String(raw || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    if (!latestCoveredDate || d > latestCoveredDate) latestCoveredDate = d;
    if (d <= yesterday) {
      pastDates.add(d);
      if (!minCoveredPast || d < minCoveredPast) minCoveredPast = d;
    }
  }

  let startFloor =
    minCoveredPast ||
    (fallbackStartDate && /^\d{4}-\d{2}-\d{2}$/.test(fallbackStartDate) && fallbackStartDate <= yesterday
      ? fallbackStartDate
      : `${yesterday.slice(0, 7)}-01`);

  if (startFloor < lookbackFloor) startFloor = lookbackFloor;
  if (startFloor > yesterday) {
    return {
      earliestMissingDate: null,
      missingCount: 0,
      latestCoveredDate,
      upToDateThrough: latestCoveredDate,
      isUpToDate: true,
      coveredDaysCount: pastDates.size,
    };
  }

  let earliestMissingDate: string | null = null;
  let missingCount = 0;
  let cur = startFloor;
  while (cur <= yesterday) {
    if (!pastDates.has(cur)) {
      if (!earliestMissingDate) earliestMissingDate = cur;
      missingCount += 1;
    }
    cur = shiftIsoDateUtc(cur, 1);
  }

  return {
    earliestMissingDate,
    missingCount,
    latestCoveredDate,
    upToDateThrough: missingCount === 0 ? latestCoveredDate || yesterday : null,
    isUpToDate: missingCount === 0,
    coveredDaysCount: pastDates.size,
  };
}

