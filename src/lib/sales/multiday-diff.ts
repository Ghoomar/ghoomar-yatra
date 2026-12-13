import { SupabaseClient } from '@supabase/supabase-js';
import { MultidayReportType } from '@/lib/types/sales';
import {
  AnyMultidayRow,
  MultidayParseResult,
  ParsedComplimentaryOrder,
  ParsedDiscountedOrder,
  ParsedDuePayment,
  ParsedOrderItemAudit,
  ParsedOrderPrintCount,
  getMultidayNaturalKey,
} from '@/lib/petpooja/multiday-parser';
import { normalizeTimestampToIsoUtc } from '@/lib/petpooja/business-date';

export interface FieldDiff {
  field: string;
  before: unknown;
  after: unknown;
}

export interface PreviewNewRecord {
  key: string;
  naturalKey: string;
  row: AnyMultidayRow;
  matchedOrderId: string | null;
}

export interface PreviewChangedRecord {
  key: string;
  naturalKey: string;
  existingId: string;
  row: AnyMultidayRow;
  matchedOrderId: string | null;
  diffs: FieldDiff[];
}

export interface PreviewUnchangedRecord {
  key: string;
  naturalKey: string;
}

export interface MultidayDiffPreview {
  reportType: MultidayReportType;
  fileName: string;
  fileChecksum: string;
  dateFrom: string;
  dateTo: string;
  summary: {
    totalParsed: number;
    newCount: number;
    changedCount: number;
    unchangedCount: number;
  };
  newRecords: PreviewNewRecord[];
  changedRecords: PreviewChangedRecord[];
  unchangedRecords: PreviewUnchangedRecord[];
}

export interface MultidayApplyInput {
  reportType: MultidayReportType;
  fileName: string;
  fileChecksum: string;
  dateFrom: string;
  dateTo: string;
  totalParsed: number;
  unchangedCount: number;
  selectedNewKeys: string[];
  selectedChangedKeys: string[];
  newRecords: PreviewNewRecord[];
  changedRecords: PreviewChangedRecord[];
  confirmCoverageOnly?: boolean;
}

export interface MultidayApplyResult {
  success: boolean;
  batch: any;
  insertedCount: number;
  updatedCount: number;
  unchangedCount: number;
  coveredThroughDate?: string;
}

const TABLE_BY_REPORT_TYPE: Record<MultidayReportType, string> = {
  COMPLIMENTARY_ORDERS: 'sales_complimentary_orders',
  DISCOUNTED_ORDERS: 'sales_discounted_orders',
  DUE_PAYMENTS: 'sales_due_payments',
  ORDER_PRINT_COUNTS: 'sales_order_print_counts',
  ORDER_AUDIT_ITEMWISE: 'sales_order_item_audits',
};

const COMPARE_FIELDS: Record<
  MultidayReportType,
  Array<{ field: string; kind: 'string' | 'number' | 'date' | 'timestamp' | 'string_array' | 'uuid' }>
> = {
  COMPLIMENTARY_ORDERS: [
    { field: 'created_date', kind: 'date' },
    { field: 'customer_name', kind: 'string' },
    { field: 'customer_phone', kind: 'string' },
    { field: 'reason', kind: 'string' },
    { field: 'gstin', kind: 'string' },
    { field: 'order_type', kind: 'string' },
    { field: 'taxable_amount', kind: 'number' },
    { field: 'discount_amount', kind: 'number' },
    { field: 'container_charge', kind: 'number' },
    { field: 'tax_amount', kind: 'number' },
    { field: 'round_off', kind: 'number' },
    { field: 'grand_total', kind: 'number' },
    { field: 'remark', kind: 'string' },
    { field: 'sales_order_id', kind: 'uuid' },
  ],
  DISCOUNTED_ORDERS: [
    { field: 'created_date', kind: 'date' },
    { field: 'order_type', kind: 'string' },
    { field: 'biller_name', kind: 'string' },
    { field: 'customer_name', kind: 'string' },
    { field: 'customer_phone', kind: 'string' },
    { field: 'coupon', kind: 'string' },
    { field: 'discount_name', kind: 'string' },
    { field: 'reason', kind: 'string' },
    { field: 'my_amount', kind: 'number' },
    { field: 'discount_amount', kind: 'number' },
    { field: 'tax_amount', kind: 'number' },
    { field: 'round_off', kind: 'number' },
    { field: 'grand_total', kind: 'number' },
    { field: 'sales_order_id', kind: 'uuid' },
  ],
  DUE_PAYMENTS: [
    { field: 'order_timestamp', kind: 'timestamp' },
    { field: 'customer_name', kind: 'string' },
    { field: 'customer_phone', kind: 'string' },
    { field: 'settled_by', kind: 'string' },
    { field: 'total_amount', kind: 'number' },
    { field: 'received_amount', kind: 'number' },
    { field: 'remaining_amount', kind: 'number' },
    { field: 'sales_order_id', kind: 'uuid' },
  ],
  ORDER_PRINT_COUNTS: [
    { field: 'order_timestamp', kind: 'timestamp' },
    { field: 'print_count', kind: 'number' },
    { field: 'print_timings', kind: 'string_array' },
    { field: 'has_timing_burst', kind: 'string' },
    { field: 'sales_order_id', kind: 'uuid' },
  ],
  ORDER_AUDIT_ITEMWISE: [
    { field: 'created_at_pos', kind: 'timestamp' },
    { field: 'order_type', kind: 'string' },
    { field: 'payment_type', kind: 'string' },
    { field: 'customer_name', kind: 'string' },
    { field: 'customer_phone', kind: 'string' },
    { field: 'order_status', kind: 'string' },
    { field: 'by_user', kind: 'string' },
    { field: 'when_modified', kind: 'string' },
    { field: 'reason', kind: 'string' },
    { field: 'delay_after_print_mins', kind: 'number' },
    { field: 'sales_order_id', kind: 'uuid' },
  ],
};

async function fetchAllInRange<T = any>(
  supabase: SupabaseClient,
  table: string,
  selectCols: string,
  dateFrom: string,
  dateTo: string
): Promise<T[]> {
  const PAGE = 1000;
  let offset = 0;
  const out: T[] = [];
  while (true) {
    const { data, error } = await supabase
      .from(table)
      .select(selectCols)
      .gte('business_date', dateFrom)
      .lte('business_date', dateTo)
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw new Error(`Failed reading ${table}: ${error.message}`);
    if (!data || data.length === 0) break;
    out.push(...(data as T[]));
    if (data.length < PAGE) break;
    offset += PAGE;
  }
  return out;
}

function normalizeValue(
  val: unknown,
  kind: 'string' | 'number' | 'date' | 'timestamp' | 'string_array' | 'uuid'
): unknown {
  if (kind === 'number') {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
  }
  if (kind === 'timestamp') {
    if (!val) return null;
    try {
      return normalizeTimestampToIsoUtc(val);
    } catch {
      return String(val).trim();
    }
  }
  if (kind === 'date') {
    if (!val) return null;
    return String(val).trim().slice(0, 10);
  }
  if (kind === 'string_array') {
    if (!Array.isArray(val)) return '[]';
    return JSON.stringify(
      val.map((item) => {
        try {
          return normalizeTimestampToIsoUtc(item);
        } catch {
          return String(item).trim();
        }
      })
    );
  }
  if (kind === 'uuid') {
    return val ? String(val).trim().toLowerCase() : null;
  }
  // 'string' (also handles boolean cleanly via String)
  if (typeof val === 'boolean') return String(val);
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  return s.length > 0 ? s : null;
}

function getDbNaturalKey(reportType: MultidayReportType, dbRow: any): string {
  switch (reportType) {
    case 'COMPLIMENTARY_ORDERS':
      return `${String(dbRow.business_date).slice(0, 10)}|${String(dbRow.order_no || '').trim()}`;
    case 'DISCOUNTED_ORDERS':
      return `${String(dbRow.business_date).slice(0, 10)}|${String(dbRow.order_no || '').trim()}`;
    case 'DUE_PAYMENTS':
      return `${String(dbRow.business_date).slice(0, 10)}|${String(dbRow.invoice_no || '').trim()}`;
    case 'ORDER_PRINT_COUNTS':
      return `${String(dbRow.business_date).slice(0, 10)}|${String(dbRow.invoice_no || '').trim()}`;
    case 'ORDER_AUDIT_ITEMWISE':
      return [
        String(dbRow.business_date).slice(0, 10),
        String(dbRow.invoice_no || '').trim(),
        String(dbRow.item_name || '').trim(),
        normalizeTimestampToIsoUtc(dbRow.item_modified_at),
        String(dbRow.item_status || '').trim(),
        String(dbRow.old_value ?? '').trim(),
        String(dbRow.new_value ?? '').trim(),
      ].join('|');
  }
}

export function computeMultidayDiff(
  reportType: MultidayReportType,
  incomingRows: AnyMultidayRow[],
  existingRows: any[],
  orderMap: Map<string, { id: string; order_timestamp: string }> = new Map(),
  firstPrintMap: Map<string, string> = new Map()
): {
  totalParsed: number;
  newRecords: PreviewNewRecord[];
  changedRecords: PreviewChangedRecord[];
  unchangedRecords: PreviewUnchangedRecord[];
} {
  const existingByKey = new Map<string, any>();
  for (const dbRow of existingRows || []) {
    existingByKey.set(getDbNaturalKey(reportType, dbRow), dbRow);
  }

  // Deduplicate within uploaded file by natural key (last wins)
  const dedupedByKey = new Map<string, AnyMultidayRow>();
  for (const row of incomingRows || []) {
    dedupedByKey.set(getMultidayNaturalKey(reportType, row), row);
  }

  const newRecords: PreviewNewRecord[] = [];
  const changedRecords: PreviewChangedRecord[] = [];
  const unchangedRecords: PreviewUnchangedRecord[] = [];

  for (const [key, rawRow] of dedupedByKey.entries()) {
    const row = { ...rawRow } as any;
    const invoiceKey =
      reportType === 'COMPLIMENTARY_ORDERS' || reportType === 'DISCOUNTED_ORDERS'
        ? `${row.business_date}|${String(row.order_no || '').trim()}`
        : `${row.business_date}|${String(row.invoice_no || '').trim()}`;

    const matchedOrder = orderMap.get(invoiceKey) || null;
    const matchedOrderId = matchedOrder?.id || null;

    // Compute delay_after_print_mins for ORDER_AUDIT_ITEMWISE
    if (reportType === 'ORDER_AUDIT_ITEMWISE') {
      const auditRow = row as ParsedOrderItemAudit;
      const refTime = firstPrintMap.get(invoiceKey) || matchedOrder?.order_timestamp || null;
      if (refTime) {
        const refMs = new Date(refTime).getTime();
        const modMs = new Date(auditRow.item_modified_at).getTime();
        if (Number.isFinite(refMs) && Number.isFinite(modMs)) {
          row.delay_after_print_mins = Math.round(((modMs - refMs) / 60000) * 100) / 100;
        } else {
          row.delay_after_print_mins = null;
        }
      } else {
        row.delay_after_print_mins = null;
      }
    }

    const existing = existingByKey.get(key);
    if (!existing) {
      newRecords.push({
        key,
        naturalKey: key,
        row,
        matchedOrderId,
      });
      continue;
    }

    const diffs: FieldDiff[] = [];
    const candidateWithOrder = { ...row, sales_order_id: matchedOrderId };

    for (const spec of COMPARE_FIELDS[reportType]) {
      const beforeNorm = normalizeValue(existing[spec.field], spec.kind);
      const afterNorm = normalizeValue(candidateWithOrder[spec.field], spec.kind);

      // For delay_after_print_mins, keep 0 vs null cleanly compared
      if (beforeNorm !== afterNorm) {
        diffs.push({
          field: spec.field,
          before: existing[spec.field] ?? null,
          after: candidateWithOrder[spec.field] ?? null,
        });
      }
    }

    if (diffs.length === 0) {
      unchangedRecords.push({ key, naturalKey: key });
    } else {
      changedRecords.push({
        key,
        naturalKey: key,
        existingId: existing.id,
        row,
        matchedOrderId,
        diffs,
      });
    }
  }

  return {
    totalParsed: dedupedByKey.size,
    newRecords,
    changedRecords,
    unchangedRecords,
  };
}

export async function buildMultidayDiffPreview(
  supabase: SupabaseClient,
  parsed: MultidayParseResult
): Promise<MultidayDiffPreview> {
  const { reportType, fileName, fileChecksum, dateFrom, dateTo, rows } = parsed;
  const table = TABLE_BY_REPORT_TYPE[reportType];

  // Fetch existing rows + sales_orders in range (+ print counts for audit delay computation)
  const [existingRows, orderRows, printCountRows] = await Promise.all([
    fetchAllInRange<any>(supabase, table, '*', dateFrom, dateTo),
    fetchAllInRange<{ id: string; business_date: string; invoice_no: string; order_timestamp: string }>(
      supabase,
      'sales_orders',
      'id, business_date, invoice_no, order_timestamp',
      dateFrom,
      dateTo
    ),
    reportType === 'ORDER_AUDIT_ITEMWISE'
      ? fetchAllInRange<{
          business_date: string;
          invoice_no: string;
          order_timestamp: string;
          print_timings: string[];
        }>(
          supabase,
          'sales_order_print_counts',
          'business_date, invoice_no, order_timestamp, print_timings',
          dateFrom,
          dateTo
        )
      : Promise.resolve([]),
  ]);

  const orderMap = new Map<string, { id: string; order_timestamp: string }>();
  for (const o of orderRows) {
    orderMap.set(`${String(o.business_date).slice(0, 10)}|${String(o.invoice_no || '').trim()}`, {
      id: o.id,
      order_timestamp: o.order_timestamp,
    });
  }

  const firstPrintMap = new Map<string, string>();
  for (const pc of printCountRows) {
    const key = `${String(pc.business_date).slice(0, 10)}|${String(pc.invoice_no || '').trim()}`;
    const firstTiming =
      Array.isArray(pc.print_timings) && pc.print_timings.length > 0
        ? pc.print_timings[0]
        : pc.order_timestamp;
    if (firstTiming) {
      firstPrintMap.set(key, firstTiming);
    }
  }

  const { totalParsed, newRecords, changedRecords, unchangedRecords } = computeMultidayDiff(
    reportType,
    rows,
    existingRows,
    orderMap,
    firstPrintMap
  );

  return {
    reportType,
    fileName,
    fileChecksum,
    dateFrom,
    dateTo,
    summary: {
      totalParsed,
      newCount: newRecords.length,
      changedCount: changedRecords.length,
      unchangedCount: unchangedRecords.length,
    },
    newRecords,
    changedRecords,
    unchangedRecords,
  };
}

function buildInsertPayload(
  reportType: MultidayReportType,
  row: AnyMultidayRow,
  batchId: string,
  matchedOrderId: string | null
): Record<string, any> {
  switch (reportType) {
    case 'COMPLIMENTARY_ORDERS': {
      const r = row as ParsedComplimentaryOrder;
      return {
        batch_id: batchId,
        business_date: r.business_date,
        order_no: r.order_no,
        created_date: r.created_date,
        customer_name: r.customer_name,
        customer_phone: r.customer_phone,
        reason: r.reason,
        gstin: r.gstin,
        order_type: r.order_type,
        taxable_amount: r.taxable_amount,
        discount_amount: r.discount_amount,
        container_charge: r.container_charge,
        tax_amount: r.tax_amount,
        round_off: r.round_off,
        grand_total: r.grand_total,
        remark: r.remark,
        sales_order_id: matchedOrderId,
      };
    }
    case 'DISCOUNTED_ORDERS': {
      const r = row as ParsedDiscountedOrder;
      return {
        batch_id: batchId,
        business_date: r.business_date,
        order_no: r.order_no,
        created_date: r.created_date,
        order_type: r.order_type,
        biller_name: r.biller_name,
        customer_name: r.customer_name,
        customer_phone: r.customer_phone,
        coupon: r.coupon,
        discount_name: r.discount_name,
        reason: r.reason,
        my_amount: r.my_amount,
        discount_amount: r.discount_amount,
        tax_amount: r.tax_amount,
        round_off: r.round_off,
        grand_total: r.grand_total,
        sales_order_id: matchedOrderId,
      };
    }
    case 'DUE_PAYMENTS': {
      const r = row as ParsedDuePayment;
      return {
        batch_id: batchId,
        business_date: r.business_date,
        invoice_no: r.invoice_no,
        order_timestamp: r.order_timestamp,
        customer_name: r.customer_name,
        customer_phone: r.customer_phone,
        settled_by: r.settled_by,
        total_amount: r.total_amount,
        received_amount: r.received_amount,
        remaining_amount: r.remaining_amount,
        sales_order_id: matchedOrderId,
      };
    }
    case 'ORDER_PRINT_COUNTS': {
      const r = row as ParsedOrderPrintCount;
      return {
        batch_id: batchId,
        business_date: r.business_date,
        invoice_no: r.invoice_no,
        order_timestamp: r.order_timestamp,
        print_count: r.print_count,
        print_timings: r.print_timings,
        has_timing_burst: r.has_timing_burst,
        sales_order_id: matchedOrderId,
      };
    }
    case 'ORDER_AUDIT_ITEMWISE': {
      const r = row as ParsedOrderItemAudit;
      return {
        batch_id: batchId,
        business_date: r.business_date,
        invoice_no: r.invoice_no,
        created_at_pos: r.created_at_pos,
        order_type: r.order_type,
        payment_type: r.payment_type,
        customer_name: r.customer_name,
        customer_phone: r.customer_phone,
        order_status: r.order_status,
        item_name: r.item_name,
        item_modified_at: r.item_modified_at,
        by_user: r.by_user,
        old_value: r.old_value,
        new_value: r.new_value,
        item_status: r.item_status,
        when_modified: r.when_modified,
        reason: r.reason,
        delay_after_print_mins: r.delay_after_print_mins ?? null,
        sales_order_id: matchedOrderId,
      };
    }
  }
}

export async function upsertMultidayCoverage(
  supabase: SupabaseClient,
  reportType: MultidayReportType,
  dateTo: string,
  batchId: string | null,
  userId: string
): Promise<string> {
  const cleanDateTo = String(dateTo || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDateTo)) {
    return cleanDateTo;
  }

  const { data: existing } = await supabase
    .from('sales_multiday_coverage')
    .select('covered_through_date')
    .eq('report_type', reportType)
    .maybeSingle();

  const existingDate = existing?.covered_through_date
    ? String(existing.covered_through_date).slice(0, 10)
    : null;
  const effectiveCovered =
    existingDate && existingDate > cleanDateTo ? existingDate : cleanDateTo;

  const { error } = await supabase
    .from('sales_multiday_coverage')
    .upsert(
      {
        report_type: reportType,
        covered_through_date: effectiveCovered,
        last_batch_id: batchId,
        updated_by: userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'report_type' }
    );

  if (error) {
    throw new Error(`Failed updating multi-day coverage for ${reportType}: ${error.message}`);
  }
  return effectiveCovered;
}

export async function applyMultidayDiff(
  supabase: SupabaseClient,
  userId: string,
  input: MultidayApplyInput
): Promise<MultidayApplyResult> {
  const {
    reportType,
    fileName,
    fileChecksum,
    dateFrom,
    dateTo,
    totalParsed,
    unchangedCount,
    selectedNewKeys,
    selectedChangedKeys,
    newRecords,
    changedRecords,
  } = input;

  const table = TABLE_BY_REPORT_TYPE[reportType];
  const newKeySet = new Set(selectedNewKeys || []);
  const changedKeySet = new Set(selectedChangedKeys || []);

  const effectiveNewRecords = (newRecords && newRecords.length > 0 ? newRecords : (input as any).records || []) as PreviewNewRecord[];
  const toInsert = effectiveNewRecords.filter((r) => newKeySet.has(r.key || r.naturalKey));
  const toUpdate = (changedRecords || []).filter((r) => changedKeySet.has(r.key || r.naturalKey));

  // Create batch record first
  const { data: batch, error: batchErr } = await supabase
    .from('sales_multiday_import_batches')
    .insert({
      report_type: reportType,
      date_from: dateFrom,
      date_to: dateTo,
      file_name: fileName,
      file_checksum: fileChecksum,
      total_rows_parsed: totalParsed,
      new_rows_count: toInsert.length,
      updated_rows_count: toUpdate.length,
      unchanged_rows_count: unchangedCount,
      imported_by: userId,
    })
    .select('*')
    .single();

  if (batchErr || !batch) {
    throw new Error(`Failed to create multi-day import batch: ${batchErr?.message || 'Unknown error'}`);
  }

  const insertedIds: string[] = [];
  const previousSnapshots: Array<{ id: string; prev: Record<string, any> }> = [];

  try {
    // 1. Insert selected new rows in chunks
    if (toInsert.length > 0) {
      const payloads = toInsert.map((item) =>
        buildInsertPayload(reportType, item.row, batch.id, item.matchedOrderId)
      );
      for (let i = 0; i < payloads.length; i += 200) {
        const chunk = payloads.slice(i, i + 200);
        const { data: inserted, error: insErr } = await supabase
          .from(table)
          .insert(chunk)
          .select('id');
        if (insErr) {
          throw new Error(`Failed inserting ${table} chunk: ${insErr.message}`);
        }
        for (const r of inserted || []) {
          insertedIds.push(r.id);
        }
      }
    }

    // 2. Update ONLY selected changed rows (updating only changed fields + batch_id + updated_at)
    if (toUpdate.length > 0) {
      const updateIds = toUpdate.map((u) => u.existingId);
      const { data: prevRows, error: prevErr } = await supabase
        .from(table)
        .select('*')
        .in('id', updateIds);

      if (prevErr) {
        throw new Error(`Failed snapshotting existing rows for rollback: ${prevErr.message}`);
      }
      const prevMap = new Map<string, any>((prevRows || []).map((r: any) => [r.id, r]));

      for (const item of toUpdate) {
        const prev = prevMap.get(item.existingId);
        if (!prev) continue;

        const fullCandidate = buildInsertPayload(
          reportType,
          item.row,
          batch.id,
          item.matchedOrderId
        );
        const patch: Record<string, any> = {
          batch_id: batch.id,
          updated_at: new Date().toISOString(),
        };

        for (const diff of item.diffs) {
          if (diff.field in fullCandidate) {
            patch[diff.field] = fullCandidate[diff.field];
          }
        }

        previousSnapshots.push({ id: item.existingId, prev });

        const { error: updErr } = await supabase
          .from(table)
          .update(patch)
          .eq('id', item.existingId);

        if (updErr) {
          throw new Error(`Failed updating ${table} row ${item.existingId}: ${updErr.message}`);
        }
      }
    }

    const coveredThroughDate = await upsertMultidayCoverage(
      supabase,
      reportType,
      dateTo,
      batch.id,
      userId
    );

    return {
      success: true,
      batch,
      insertedCount: toInsert.length,
      updatedCount: toUpdate.length,
      unchangedCount,
      coveredThroughDate,
    };
  } catch (err) {
    // Compensating atomic rollback on partial failure
    if (insertedIds.length > 0) {
      await supabase.from(table).delete().in('id', insertedIds);
    }
    for (const snap of previousSnapshots) {
      const { id, ...rest } = snap.prev;
      await supabase.from(table).update(rest).eq('id', id);
    }
    await supabase.from('sales_multiday_import_batches').delete().eq('id', batch.id);
    throw err;
  }
}
