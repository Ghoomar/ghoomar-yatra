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

export type SalesOverlapReportType =
  | 'ORDERS_MASTER'
  | 'ITEM_ORDER_DETAILS'
  | 'KOT_ITEMWISE'
  | 'EXECUTIVE_SUMMARY'
  | 'ATTENDANCE_MASTER';

export interface DateOverlapDiffEntry {
  date: string;
  reportType?: SalesOverlapReportType;
  storedSummary: DateSummaryMetrics;
  incomingSummary: DateSummaryMetrics;
  addedCount?: number;
  changedCount?: number;
  removedCount?: number;
  isPartialSubset?: boolean;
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

function normStr(val: unknown): string {
  return String(val ?? '').trim().toLowerCase();
}

function normPunchMinute(val: unknown): string {
  if (val === null || val === undefined || val === '') return '';
  const str = String(val).trim();
  const ms = Date.parse(str);
  if (Number.isFinite(ms)) {
    return new Date(ms).toISOString().slice(0, 16); // YYYY-MM-DDTHH:MM UTC
  }
  return str.slice(0, 16);
}

function computeMultisetDiff<T>(
  incoming: T[],
  stored: T[],
  fullKeyFn: (row: T) => string,
  pairKeyFn: (row: T) => string
): { addedCount: number; changedCount: number; removedCount: number } {
  const storedPool = new Map<string, T[]>();
  for (const row of stored) {
    const k = fullKeyFn(row);
    const arr = storedPool.get(k);
    if (arr) arr.push(row);
    else storedPool.set(k, [row]);
  }

  const unmatchedIncoming: T[] = [];
  for (const row of incoming) {
    const k = fullKeyFn(row);
    const arr = storedPool.get(k);
    if (arr && arr.length > 0) {
      arr.pop();
    } else {
      unmatchedIncoming.push(row);
    }
  }

  const unmatchedStored: T[] = [];
  for (const arr of storedPool.values()) {
    for (const row of arr) unmatchedStored.push(row);
  }

  // Pair strictly when a stable pairing key has exactly 1 unmatched incoming and 1 unmatched stored row
  // so addedCount, changedCount, and removedCount stay mutually exclusive with zero double-counting.
  const incByPair = new Map<string, T[]>();
  for (const row of unmatchedIncoming) {
    const pk = pairKeyFn(row);
    const arr = incByPair.get(pk);
    if (arr) arr.push(row);
    else incByPair.set(pk, [row]);
  }

  const stoByPair = new Map<string, T[]>();
  for (const row of unmatchedStored) {
    const pk = pairKeyFn(row);
    const arr = stoByPair.get(pk);
    if (arr) arr.push(row);
    else stoByPair.set(pk, [row]);
  }

  let changedCount = 0;
  let addedCount = 0;
  let removedCount = 0;

  const allPairKeys = new Set<string>([...incByPair.keys(), ...stoByPair.keys()]);
  for (const pk of allPairKeys) {
    const incArr = incByPair.get(pk) || [];
    const stoArr = stoByPair.get(pk) || [];
    if (pk && incArr.length === 1 && stoArr.length === 1) {
      changedCount += 1;
    } else {
      addedCount += incArr.length;
      removedCount += stoArr.length;
    }
  }

  return { addedCount, changedCount, removedCount };
}

function classifyDiffReason(
  storedCount: number,
  incomingCount: number,
  storedNet: number,
  incomingNet: number,
  addedCount: number,
  changedCount: number,
  removedCount: number,
  fallbackKind: 'net_sales_changed' | 'records_differ'
): DateOverlapDiffEntry['reason'] {
  if (incomingCount !== storedCount || (addedCount !== removedCount)) {
    return 'record_count_changed';
  }
  if (!closeMoney(storedNet, incomingNet) && fallbackKind === 'net_sales_changed') {
    return 'net_sales_changed';
  }
  if (changedCount > 0 || addedCount > 0 || removedCount > 0) {
    return fallbackKind;
  }
  return fallbackKind;
}

/**
 * Classifies overlapping ORDERS_MASTER dates strictly row-by-row by normalized invoice_no
 * (no early recordCount + totalNetSales skip). Partial-day subsets are flagged (removedCount > 0).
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
    const incomingRows = Array.isArray(g.data) ? g.data : [];
    const batchCount = batch.record_count != null ? Number(batch.record_count) : null;
    const storedCount = storedRows.length > 0 ? storedRows.length : (batchCount ?? 0);
    const storedNet =
      storedRows.length > 0
        ? round2(storedRows.reduce((s, r) => s + (Number(r.net_sales) || 0), 0))
        : Number(batch.total_net_sales ?? 0);
    const expectedRevision =
      revisionByDate?.get(g.businessDate) ?? (batch.revision != null ? Number(batch.revision) : undefined);

    // Fallback only if neither stored nor incoming row payloads exist
    if (storedRows.length === 0 && incomingRows.length === 0) {
      if (batchCount !== null && g.recordCount === batchCount && closeMoney(g.totalNetSales, storedNet)) {
        preservedDates.push(g.businessDate);
      } else {
        diffDates.push({
          date: g.businessDate,
          reportType: 'ORDERS_MASTER',
          storedSummary: { recordCount: storedCount, netSales: round2(storedNet) },
          incomingSummary: { recordCount: g.recordCount, netSales: round2(g.totalNetSales) },
          addedCount: Math.max(0, g.recordCount - storedCount),
          changedCount: 0,
          removedCount: Math.max(0, storedCount - g.recordCount),
          isPartialSubset: g.recordCount < storedCount,
          reason: g.recordCount !== storedCount ? 'record_count_changed' : 'net_sales_changed',
          expectedRevision,
        });
      }
      continue;
    }

    const storedByInv = new Map<string, any>();
    for (const r of storedRows) {
      const inv = String(r.invoice_no || '').trim();
      if (inv) storedByInv.set(inv, r);
    }

    const incomingByInv = new Map<string, any>();
    for (const r of incomingRows) {
      const inv = String(r.invoice_no || '').trim();
      if (inv) incomingByInv.set(inv, r);
    }

    let addedCount = 0;
    let changedCount = 0;
    let removedCount = 0;

    for (const [inv, inc] of incomingByInv.entries()) {
      const st = storedByInv.get(inv);
      if (!st) {
        addedCount += 1;
        continue;
      }

      const incStatus = String(inc.status || 'Success').trim();
      const stStatus = String(st.status || 'Success').trim();
      const incNet = round2(Number(inc.net_sales) || 0);
      const stNet = round2(Number(st.net_sales) || 0);
      const incGrand = round2(Number(inc.grand_total) || 0);
      const stGrand = round2(Number(st.grand_total) || 0);
      const incOrderType = normStr(inc.order_type);
      const stOrderType = normStr(st.order_type);
      const incPayment = normStr(inc.payment_type ?? inc.payment_mode);
      const stPayment = normStr(st.payment_type ?? st.payment_mode);

      const isChanged =
        incStatus !== stStatus ||
        !closeMoney(incNet, stNet) ||
        !closeMoney(incGrand, stGrand) ||
        incOrderType !== stOrderType ||
        incPayment !== stPayment;

      if (isChanged) changedCount += 1;
    }

    for (const inv of storedByInv.keys()) {
      if (!incomingByInv.has(inv)) removedCount += 1;
    }

    if (addedCount === 0 && changedCount === 0 && removedCount === 0) {
      preservedDates.push(g.businessDate);
      continue;
    }

    const isPartialSubset = addedCount === 0 && changedCount === 0 && removedCount > 0;
    diffDates.push({
      date: g.businessDate,
      reportType: 'ORDERS_MASTER',
      storedSummary: { recordCount: storedCount, netSales: round2(storedNet) },
      incomingSummary: { recordCount: incomingRows.length || g.recordCount, netSales: round2(g.totalNetSales) },
      addedCount,
      changedCount,
      removedCount,
      isPartialSubset,
      reason: classifyDiffReason(
        storedCount,
        incomingRows.length || g.recordCount,
        storedNet,
        g.totalNetSales,
        addedCount,
        changedCount,
        removedCount,
        'net_sales_changed'
      ),
      expectedRevision,
    });
  }

  return { preservedDates, diffDates };
}

/**
 * Classifies overlapping ITEM_ORDER_DETAILS dates strictly by row multiset comparison
 * (no early recordCount + totalNetSales skip). Partial-day subsets are flagged (removedCount > 0).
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
    const incomingRows = Array.isArray(g.data) ? g.data : [];
    const batchCount = batch.record_count != null ? Number(batch.record_count) : null;
    const storedCount = storedRows.length > 0 ? storedRows.length : (batchCount ?? 0);
    const storedNet =
      storedRows.length > 0
        ? round2(
            storedRows.reduce(
              (s, r) => s + (!r.status || r.status === 'Success' ? Number(r.net_sales) || 0 : 0),
              0
            )
          )
        : Number(batch.total_net_sales ?? 0);

    if (storedRows.length === 0 && incomingRows.length === 0) {
      if (batchCount !== null && g.recordCount === batchCount && closeMoney(g.totalNetSales, storedNet)) {
        preservedDates.push(g.businessDate);
      } else {
        diffDates.push({
          date: g.businessDate,
          reportType: 'ITEM_ORDER_DETAILS',
          storedSummary: { recordCount: storedCount, netSales: round2(storedNet) },
          incomingSummary: { recordCount: g.recordCount, netSales: round2(g.totalNetSales) },
          addedCount: Math.max(0, g.recordCount - storedCount),
          changedCount: 0,
          removedCount: Math.max(0, storedCount - g.recordCount),
          isPartialSubset: g.recordCount < storedCount,
          reason: g.recordCount !== storedCount ? 'record_count_changed' : 'net_sales_changed',
        });
      }
      continue;
    }

    const fullKey = (r: any) =>
      [
        String(r.invoice_no || '').trim(),
        normStr(r.item_name),
        round2(Number(r.quantity) || 0).toFixed(2),
        String(r.status || 'Success').trim(),
        round2(Number(r.subtotal ?? r.sub_total ?? 0)).toFixed(2),
        round2(Number(r.final_total ?? 0)).toFixed(2),
      ].join('__');

    const pairKey = (r: any) => `${String(r.invoice_no || '').trim()}__${normStr(r.item_name)}`;

    const { addedCount, changedCount, removedCount } = computeMultisetDiff(
      incomingRows,
      storedRows,
      fullKey,
      pairKey
    );

    if (addedCount === 0 && changedCount === 0 && removedCount === 0) {
      preservedDates.push(g.businessDate);
      continue;
    }

    const isPartialSubset = addedCount === 0 && changedCount === 0 && removedCount > 0;
    diffDates.push({
      date: g.businessDate,
      reportType: 'ITEM_ORDER_DETAILS',
      storedSummary: { recordCount: storedCount, netSales: round2(storedNet) },
      incomingSummary: { recordCount: incomingRows.length || g.recordCount, netSales: round2(g.totalNetSales) },
      addedCount,
      changedCount,
      removedCount,
      isPartialSubset,
      reason: classifyDiffReason(
        storedCount,
        incomingRows.length || g.recordCount,
        storedNet,
        g.totalNetSales,
        addedCount,
        changedCount,
        removedCount,
        'net_sales_changed'
      ),
    });
  }

  return { preservedDates, diffDates };
}

/**
 * Classifies overlapping KOT_ITEMWISE dates strictly by row multiset comparison including
 * price, punch_time (minute precision), and prep_time_mins. Partial-day subsets are flagged.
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
    const incomingRows = Array.isArray(g.data) ? g.data : [];
    const batchCount = batch.record_count != null ? Number(batch.record_count) : null;
    const storedCount = storedRows.length > 0 ? storedRows.length : (batchCount ?? 0);
    const storedNet =
      storedRows.length > 0
        ? round2(storedRows.reduce((s, r) => s + Number(r.qty || 1) * Number(r.price || 0), 0))
        : Number(batch.total_net_sales ?? 0);

    if (storedRows.length === 0 && incomingRows.length === 0) {
      if (batchCount !== null && g.recordCount === batchCount && closeMoney(g.totalNetSales, storedNet)) {
        preservedDates.push(g.businessDate);
      } else {
        diffDates.push({
          date: g.businessDate,
          reportType: 'KOT_ITEMWISE',
          storedSummary: { recordCount: storedCount, netSales: round2(storedNet) },
          incomingSummary: { recordCount: g.recordCount, netSales: round2(g.totalNetSales) },
          addedCount: Math.max(0, g.recordCount - storedCount),
          changedCount: 0,
          removedCount: Math.max(0, storedCount - g.recordCount),
          isPartialSubset: g.recordCount < storedCount,
          reason: g.recordCount !== storedCount ? 'record_count_changed' : 'records_differ',
        });
      }
      continue;
    }

    const fullKey = (r: any) =>
      [
        String(r.kot_id || '').trim(),
        normStr(r.item_name),
        round2(Number(r.qty ?? 1)).toFixed(2),
        r.item_status === 'Cancelled' ? 'Cancelled' : 'Success',
        round2(Number(r.price ?? 0)).toFixed(2),
        normPunchMinute(r.punch_time),
        r.prep_time_mins === null || r.prep_time_mins === undefined || r.prep_time_mins === ''
          ? ''
          : round2(Number(r.prep_time_mins)).toFixed(2),
      ].join('__');

    const pairKey = (r: any) => `${String(r.kot_id || '').trim()}__${normStr(r.item_name)}`;

    const { addedCount, changedCount, removedCount } = computeMultisetDiff(
      incomingRows,
      storedRows,
      fullKey,
      pairKey
    );

    if (addedCount === 0 && changedCount === 0 && removedCount === 0) {
      preservedDates.push(g.businessDate);
      continue;
    }

    const isPartialSubset = addedCount === 0 && changedCount === 0 && removedCount > 0;
    diffDates.push({
      date: g.businessDate,
      reportType: 'KOT_ITEMWISE',
      storedSummary: { recordCount: storedCount, netSales: round2(storedNet) },
      incomingSummary: { recordCount: incomingRows.length || g.recordCount, netSales: round2(g.totalNetSales) },
      addedCount,
      changedCount,
      removedCount,
      isPartialSubset,
      reason: classifyDiffReason(
        storedCount,
        incomingRows.length || g.recordCount,
        storedNet,
        g.totalNetSales,
        addedCount,
        changedCount,
        removedCount,
        'records_differ'
      ),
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
