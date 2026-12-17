import type { MultidayDiffPreview, MultidayApplyInput } from '@/lib/sales/multiday-diff';

export type ImportConflictMode = 'smart' | 'fail' | 'missing_only' | 'overwrite';

export interface DateSummaryMetrics {
  recordCount: number;
  netSales?: number;
  fdCount?: number;
  hdCount?: number;
  absentCount?: number;
  changedEmployeeCount?: number;
}

export interface DateOverlapDiffEntry {
  date: string;
  storedSummary: DateSummaryMetrics;
  incomingSummary: DateSummaryMetrics;
  reason: 'record_count_changed' | 'net_sales_changed' | 'records_differ' | 'status_changed';
  expectedRevision?: number;
}

export interface OverlapClassificationResult {
  preservedDates: string[];
  diffDates: DateOverlapDiffEntry[];
}

export interface IncomingDateGroup<T = any> {
  businessDate: string;
  recordCount: number;
  totalNetSales: number;
  totalGrossSales?: number;
  data: T[];
}

function round2(val: number): number {
  return Math.round((Number(val) || 0) * 100) / 100;
}

function closeMoney(a: number, b: number): boolean {
  return Math.abs(round2(a) - round2(b)) < 0.05;
}

function buildMultiset(keys: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const k of keys) {
    map.set(k, (map.get(k) || 0) + 1);
  }
  return map;
}

function isMultisetSubset(incomingKeys: string[], storedKeys: string[]): boolean {
  if (incomingKeys.length === 0 || incomingKeys.length > storedKeys.length) return false;
  const available = buildMultiset(storedKeys);
  for (const k of incomingKeys) {
    const cur = available.get(k) || 0;
    if (cur <= 0) return false;
    available.set(k, cur - 1);
  }
  return true;
}

/**
 * Parses an optional target_dates FormData field (JSON array or comma-separated YYYY-MM-DD strings)
 * so partial re-uploads / 1-click "Update differing dates" touch ONLY those selected dates.
 */
export function parseTargetDatesField(raw: FormDataEntryValue | null): Set<string> | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let list: string[] = [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        list = parsed.map((x) => String(x || '').slice(0, 10));
      }
    } catch {
      list = [];
    }
  } else {
    list = trimmed.split(',').map((s) => s.trim().slice(0, 10));
  }

  const valid = list.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  return valid.length > 0 ? new Set(valid) : null;
}

/**
 * Classifies overlapping ORDERS_MASTER dates into silent preserved dates (identical or harmless
 * spillover subset already present in DB) vs. genuinely differing dates needing explicit confirmation.
 */
export function classifyOrdersOverlap(
  incomingGroups: IncomingDateGroup[],
  existingByDate: Map<string, any>,
  storedOrdersByDate: Map<string, any[]>,
  revisionByDate?: Map<string, number>
): OverlapClassificationResult {
  const preservedDates: string[] = [];
  const diffDates: DateOverlapDiffEntry[] = [];

  for (const g of incomingGroups) {
    const batch = existingByDate.get(g.businessDate);
    if (!batch) continue;

    const storedRows = storedOrdersByDate.get(g.businessDate) || [];
    const batchCount = batch.record_count != null ? Number(batch.record_count) : null;
    const storedCount = storedRows.length > 0 ? storedRows.length : (batchCount ?? 0);
    const storedNet =
      batch.total_net_sales != null
        ? Number(batch.total_net_sales)
        : round2(storedRows.reduce((s, r) => s + (Number(r.net_sales) || 0), 0));
    const expectedRevision =
      revisionByDate?.get(g.businessDate) ?? (batch.revision != null ? Number(batch.revision) : undefined);

    // 1. Exact match against recorded import batch (preserves manually edited bills like #8228)
    if (
      batchCount !== null &&
      g.recordCount === batchCount &&
      closeMoney(g.totalNetSales, storedNet)
    ) {
      preservedDates.push(g.businessDate);
      continue;
    }

    // 2. Harmless spillover / strict matching subset already stored in DB
    if (g.recordCount > 0 && g.recordCount < storedCount && storedRows.length > 0) {
      const storedByInv = new Map<string, any>();
      for (const r of storedRows) {
        const inv = String(r.invoice_no || '').trim();
        if (inv) storedByInv.set(inv, r);
      }

      const allMatchSubset = g.data.every((inc: any) => {
        const inv = String(inc.invoice_no || '').trim();
        if (!inv) return false;
        const st = storedByInv.get(inv);
        if (!st) return false;
        if (inc.status && st.status && String(inc.status) !== String(st.status)) return false;
        return true;
      });

      if (allMatchSubset) {
        preservedDates.push(g.businessDate);
        continue;
      }
    }

    // 3. Row count & net sales match stored orders rows directly
    if (
      storedRows.length > 0 &&
      g.recordCount === storedRows.length &&
      closeMoney(
        g.totalNetSales,
        storedRows.reduce((s, r) => s + (Number(r.net_sales) || 0), 0)
      )
    ) {
      preservedDates.push(g.businessDate);
      continue;
    }

    diffDates.push({
      date: g.businessDate,
      storedSummary: {
        recordCount: storedCount,
        netSales: round2(storedNet),
      },
      incomingSummary: {
        recordCount: g.recordCount,
        netSales: round2(g.totalNetSales),
      },
      reason: g.recordCount !== storedCount ? 'record_count_changed' : 'net_sales_changed',
      expectedRevision,
    });
  }

  return { preservedDates, diffDates };
}

/**
 * Classifies overlapping ITEM_ORDER_DETAILS dates into preserved vs. differing.
 */
export function classifyItemOrderDetailsOverlap(
  incomingGroups: IncomingDateGroup[],
  existingByDate: Map<string, any>,
  storedItemsByDate: Map<string, any[]>
): OverlapClassificationResult {
  const preservedDates: string[] = [];
  const diffDates: DateOverlapDiffEntry[] = [];

  for (const g of incomingGroups) {
    const batch = existingByDate.get(g.businessDate);
    if (!batch) continue;

    const storedRows = storedItemsByDate.get(g.businessDate) || [];
    const batchCount = batch.record_count != null ? Number(batch.record_count) : null;
    const storedCount = storedRows.length > 0 ? storedRows.length : (batchCount ?? 0);
    const storedNet =
      batch.total_net_sales != null
        ? Number(batch.total_net_sales)
        : round2(
            storedRows.reduce(
              (s, r) => s + (!r.status || r.status === 'Success' ? Number(r.net_sales) || 0 : 0),
              0
            )
          );

    if (
      batchCount !== null &&
      g.recordCount === batchCount &&
      closeMoney(g.totalNetSales, storedNet)
    ) {
      preservedDates.push(g.businessDate);
      continue;
    }

    if (g.recordCount > 0 && g.recordCount <= storedCount && storedRows.length > 0) {
      const toKey = (r: any) =>
        `${String(r.invoice_no || '').trim()}__${String(r.item_name || '').trim().toLowerCase()}__${round2(
          Number(r.quantity) || 0
        )}__${String(r.status || 'Success').trim()}`;

      if (isMultisetSubset(g.data.map(toKey), storedRows.map(toKey))) {
        preservedDates.push(g.businessDate);
        continue;
      }
    }

    diffDates.push({
      date: g.businessDate,
      storedSummary: {
        recordCount: storedCount,
        netSales: round2(storedNet),
      },
      incomingSummary: {
        recordCount: g.recordCount,
        netSales: round2(g.totalNetSales),
      },
      reason: g.recordCount !== storedCount ? 'record_count_changed' : 'net_sales_changed',
    });
  }

  return { preservedDates, diffDates };
}

/**
 * Classifies overlapping KOT_ITEMWISE dates into preserved vs. differing.
 */
export function classifyKotOverlap(
  incomingGroups: IncomingDateGroup[],
  existingByDate: Map<string, any>,
  storedKotByDate: Map<string, any[]>
): OverlapClassificationResult {
  const preservedDates: string[] = [];
  const diffDates: DateOverlapDiffEntry[] = [];

  for (const g of incomingGroups) {
    const batch = existingByDate.get(g.businessDate);
    if (!batch) continue;

    const storedRows = storedKotByDate.get(g.businessDate) || [];
    const batchCount = batch.record_count != null ? Number(batch.record_count) : null;
    const storedCount = storedRows.length > 0 ? storedRows.length : (batchCount ?? 0);
    const storedNet =
      batch.total_net_sales != null
        ? Number(batch.total_net_sales)
        : round2(storedRows.reduce((s, r) => s + Number(r.qty || 1) * Number(r.price || 0), 0));

    if (storedRows.length > 0 && g.recordCount > 0 && g.recordCount <= storedCount) {
      const toKey = (r: any) =>
        `${String(r.kot_id || '').trim()}__${String(r.item_name || '').trim().toLowerCase()}__${round2(
          Number(r.qty || 1)
        )}__${r.item_status === 'Cancelled' ? 'Cancelled' : 'Success'}`;

      if (isMultisetSubset(g.data.map(toKey), storedRows.map(toKey))) {
        preservedDates.push(g.businessDate);
        continue;
      }
    } else if (
      storedRows.length === 0 &&
      batchCount !== null &&
      g.recordCount === batchCount &&
      closeMoney(g.totalNetSales, storedNet)
    ) {
      preservedDates.push(g.businessDate);
      continue;
    }

    diffDates.push({
      date: g.businessDate,
      storedSummary: {
        recordCount: storedCount,
        netSales: round2(storedNet),
      },
      incomingSummary: {
        recordCount: g.recordCount,
        netSales: round2(g.totalNetSales),
      },
      reason: g.recordCount !== storedCount ? 'record_count_changed' : 'records_differ',
    });
  }

  return { preservedDates, diffDates };
}

/**
 * Classifies single-day EXECUTIVE_SUMMARY overlap into identical (preserved) vs. changed.
 */
export function classifyExecutiveSummaryOverlap(
  businessDate: string,
  incomingExec: {
    successful_bills_count?: number;
    cancelled_bills_count?: number;
    net_sales?: number;
    grand_total?: number;
  },
  existingBatch: any,
  storedSummaryRow: any | null
): OverlapClassificationResult {
  if (!existingBatch) {
    return { preservedDates: [], diffDates: [] };
  }

  const storedBills = Number(
    storedSummaryRow?.successful_bills_count ?? existingBatch.record_count ?? 0
  );
  const storedCancelled = Number(storedSummaryRow?.cancelled_bills_count ?? 0);
  const storedNet = Number(storedSummaryRow?.net_sales ?? existingBatch.total_net_sales ?? 0);
  const storedGrand = Number(
    storedSummaryRow?.grand_total ?? existingBatch.total_gross_sales ?? storedNet
  );

  const incomingBills = Number(incomingExec?.successful_bills_count ?? 0);
  const incomingCancelled = Number(incomingExec?.cancelled_bills_count ?? 0);
  const incomingNet = Number(incomingExec?.net_sales ?? 0);
  const incomingGrand = Number(incomingExec?.grand_total ?? incomingNet);

  const isIdentical =
    storedBills === incomingBills &&
    storedCancelled === incomingCancelled &&
    closeMoney(storedNet, incomingNet) &&
    closeMoney(storedGrand, incomingGrand);

  if (isIdentical) {
    return { preservedDates: [businessDate], diffDates: [] };
  }

  return {
    preservedDates: [],
    diffDates: [
      {
        date: businessDate,
        storedSummary: {
          recordCount: storedBills,
          netSales: round2(storedNet),
        },
        incomingSummary: {
          recordCount: incomingBills,
          netSales: round2(incomingNet),
        },
        reason: storedBills !== incomingBills ? 'record_count_changed' : 'net_sales_changed',
      },
    ],
  };
}

/**
 * Classifies overlapping ATTENDANCE_MASTER dates into preserved vs. differing,
 * strictly excluding manual/admin-overridden employee rows (is_admin_override = true).
 */
export function classifyAttendanceOverlap(
  existingDates: string[],
  mappedByDate: Map<
    string,
    { rows: any[]; fdCount: number; hdCount: number; absentCount: number }
  >,
  storedAttendanceByDate: Map<string, any[]>,
  existingBatchByDate: Map<string, any>
): OverlapClassificationResult {
  const preservedDates: string[] = [];
  const diffDates: DateOverlapDiffEntry[] = [];

  for (const d of existingDates) {
    const incomingBucket = mappedByDate.get(d);
    const batch = existingBatchByDate.get(d);
    if (!incomingBucket || !batch) continue;

    const storedRows = storedAttendanceByDate.get(d) || [];
    const overriddenIds = new Set<string>();
    const storedByEmp = new Map<string, any>();

    for (const r of storedRows) {
      if (r.is_admin_override) {
        overriddenIds.add(String(r.employee_id));
      } else {
        storedByEmp.set(String(r.employee_id), r);
      }
    }

    let changedEmployeeCount = 0;
    for (const inc of incomingBucket.rows) {
      const empId = String(inc.employee_id);
      if (overriddenIds.has(empId)) {
        // Intentional admin override is protected and must not trigger an overwrite diff
        continue;
      }
      const st = storedByEmp.get(empId);
      if (!st) {
        changedEmployeeCount += 1;
        continue;
      }
      const multDiff = Math.abs(
        Number(st.shift_multiplier ?? 1) - Number(inc.shift_multiplier ?? 1)
      );
      if (st.status !== inc.status || multDiff > 0.01) {
        changedEmployeeCount += 1;
      }
    }

    if (storedRows.length === 0) {
      // Fallback batch summary comparison when row snapshot wasn't available
      const sameCounts =
        Number(batch.mapped_count ?? batch.record_count ?? 0) === incomingBucket.rows.length &&
        Number(batch.fd_count ?? 0) === incomingBucket.fdCount &&
        Number(batch.hd_count ?? 0) === incomingBucket.hdCount &&
        Number(batch.absent_count ?? 0) === incomingBucket.absentCount;
      if (sameCounts) {
        preservedDates.push(d);
        continue;
      }
      changedEmployeeCount = Math.max(
        1,
        Math.abs(Number(batch.mapped_count ?? 0) - incomingBucket.rows.length)
      );
    }

    if (changedEmployeeCount === 0) {
      preservedDates.push(d);
      continue;
    }

    const storedFd =
      storedRows.length > 0
        ? storedRows.filter((r) => ['FD', 'Present', '2P'].includes(r.status)).length
        : Number(batch.fd_count ?? 0);
    const storedHd =
      storedRows.length > 0
        ? storedRows.filter((r) => ['HD', 'Half Day'].includes(r.status)).length
        : Number(batch.hd_count ?? 0);
    const storedAbs =
      storedRows.length > 0
        ? storedRows.filter((r) => ['Absent', 'Weekly Off', 'Leave'].includes(r.status)).length
        : Number(batch.absent_count ?? 0);

    diffDates.push({
      date: d,
      storedSummary: {
        recordCount: storedRows.length > 0 ? storedRows.length : Number(batch.mapped_count ?? batch.record_count ?? 0),
        fdCount: storedFd,
        hdCount: storedHd,
        absentCount: storedAbs,
      },
      incomingSummary: {
        recordCount: incomingBucket.rows.length,
        fdCount: incomingBucket.fdCount,
        hdCount: incomingBucket.hdCount,
        absentCount: incomingBucket.absentCount,
        changedEmployeeCount,
      },
      reason: 'status_changed',
    });
  }

  return { preservedDates, diffDates };
}

/**
 * Multi-Day Audit Reports auto-apply immediately when zero changed rows exist
 * (either inserting net-new rows or confirming up-to-date range coverage).
 */
export function shouldAutoApplyMultidayPreview(preview: MultidayDiffPreview): boolean {
  return Number(preview?.summary?.changedCount ?? 0) === 0;
}

export function buildMultidayAutoApplyPayload(preview: MultidayDiffPreview): MultidayApplyInput {
  const newKeys = (preview.newRecords || []).map((r) => r.key || r.naturalKey);
  return {
    reportType: preview.reportType,
    fileName: preview.fileName,
    fileChecksum: preview.fileChecksum,
    dateFrom: preview.dateFrom,
    dateTo: preview.dateTo,
    totalParsed: preview.summary.totalParsed,
    unchangedCount: preview.summary.unchangedCount,
    selectedNewKeys: newKeys,
    selectedChangedKeys: [],
    newRecords: preview.newRecords || [],
    changedRecords: preview.changedRecords || [],
    confirmCoverageOnly: newKeys.length === 0,
  };
}
