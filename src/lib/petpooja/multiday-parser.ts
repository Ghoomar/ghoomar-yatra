import * as XLSX from 'xlsx';
import crypto from 'crypto';
import { MultidayReportType } from '@/lib/types/sales';
import {
  parsePetpoojaDateOnly,
  parsePetpoojaIstTimestamp,
} from './business-date';

export interface ParsedComplimentaryOrder {
  business_date: string;
  order_no: string;
  created_date: string;
  customer_name: string | null;
  customer_phone: string | null;
  reason: string | null;
  gstin: string | null;
  order_type: string | null;
  taxable_amount: number;
  discount_amount: number;
  container_charge: number;
  tax_amount: number;
  round_off: number;
  grand_total: number;
  remark: string | null;
}

export interface ParsedDiscountedOrder {
  business_date: string;
  order_no: string;
  created_date: string;
  order_type: string | null;
  biller_name: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  coupon: string | null;
  discount_name: string | null;
  reason: string | null;
  my_amount: number;
  discount_amount: number;
  tax_amount: number;
  round_off: number;
  grand_total: number;
}

export interface ParsedDuePayment {
  business_date: string;
  invoice_no: string;
  order_timestamp: string;
  customer_name: string | null;
  customer_phone: string | null;
  settled_by: string | null;
  total_amount: number;
  received_amount: number;
  remaining_amount: number;
}

export interface ParsedOrderPrintCount {
  business_date: string;
  invoice_no: string;
  order_timestamp: string;
  print_count: number;
  print_timings: string[];
  has_timing_burst: boolean;
}

export interface ParsedOrderItemAudit {
  business_date: string;
  invoice_no: string;
  created_at_pos: string;
  order_type: string | null;
  payment_type: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  order_status: string | null;
  item_name: string;
  item_modified_at: string;
  by_user: string | null;
  old_value: string;
  new_value: string;
  item_status: string;
  when_modified: string;
  reason: string | null;
  delay_after_print_mins?: number | null;
}

export type AnyMultidayRow =
  | ParsedComplimentaryOrder
  | ParsedDiscountedOrder
  | ParsedDuePayment
  | ParsedOrderPrintCount
  | ParsedOrderItemAudit;

export interface MultidayParseResult<T extends AnyMultidayRow = AnyMultidayRow> {
  reportType: MultidayReportType;
  fileName: string;
  fileChecksum: string;
  dateFrom: string;
  dateTo: string;
  recordCount: number;
  rows: T[];
}

function cleanNum(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? Math.round(val * 100) / 100 : 0;
  if (val === null || val === undefined) return 0;
  const cleaned = String(val)
    .replace(/&#\d+;/g, '')
    .replace(/&[a-zA-Z]+;/g, '')
    .replace(/[₹,$\s]/g, '')
    .trim();
  const parsed = parseFloat(cleaned);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
}

function cleanStr(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  return s.length > 0 ? s : null;
}

function isSummaryLabel(val: string): boolean {
  const lower = val.trim().toLowerCase();
  return (
    !lower ||
    lower === 'total' ||
    lower === 'grand total' ||
    lower === 'sub total' ||
    lower === 'subtotal' ||
    lower === 'min.' ||
    lower === 'max.' ||
    lower === 'avg.'
  );
}

export function getMultidayNaturalKey(reportType: MultidayReportType, row: AnyMultidayRow): string {
  switch (reportType) {
    case 'COMPLIMENTARY_ORDERS': {
      const r = row as ParsedComplimentaryOrder;
      return `${r.business_date}|${r.order_no.trim()}`;
    }
    case 'DISCOUNTED_ORDERS': {
      const r = row as ParsedDiscountedOrder;
      return `${r.business_date}|${r.order_no.trim()}`;
    }
    case 'DUE_PAYMENTS': {
      const r = row as ParsedDuePayment;
      return `${r.business_date}|${r.invoice_no.trim()}`;
    }
    case 'ORDER_PRINT_COUNTS': {
      const r = row as ParsedOrderPrintCount;
      return `${r.business_date}|${r.invoice_no.trim()}`;
    }
    case 'ORDER_AUDIT_ITEMWISE': {
      const r = row as ParsedOrderItemAudit;
      return [
        r.business_date,
        r.invoice_no.trim(),
        r.item_name.trim(),
        new Date(r.item_modified_at).toISOString(),
        r.item_status.trim(),
        r.old_value.trim(),
        r.new_value.trim(),
      ].join('|');
    }
  }
}

export function detectMultidayReportType(sheetRows: any[][]): MultidayReportType {
  for (let i = 0; i < Math.min(15, sheetRows.length); i++) {
    const rowText = sheetRows[i].map((c) => String(c || '').trim()).join(' ');
    if (/Complimentary Orders Summary/i.test(rowText)) return 'COMPLIMENTARY_ORDERS';
    if (/Discounted Orders Summary/i.test(rowText)) return 'DISCOUNTED_ORDERS';
    if (/Due Payment Report/i.test(rowText)) return 'DUE_PAYMENTS';
    if (/Order Print Count Report/i.test(rowText)) return 'ORDER_PRINT_COUNTS';
    if (/Order Audit:\s*Item Wise/i.test(rowText) || /Order Audit/i.test(rowText)) return 'ORDER_AUDIT_ITEMWISE';
  }

  // Fallback header scan
  for (let i = 0; i < Math.min(15, sheetRows.length); i++) {
    const lower = sheetRows[i].map((c) => String(c || '').trim().toLowerCase());
    if (lower.includes('created date') && lower.includes('order no.') && lower.includes('gstin')) {
      return 'COMPLIMENTARY_ORDERS';
    }
    if (lower.includes('created date') && lower.includes('order no.') && lower.includes('biller name')) {
      return 'DISCOUNTED_ORDERS';
    }
    if (lower.includes('invoice no.') && lower.includes('remaining amount') && lower.includes('settled by')) {
      return 'DUE_PAYMENTS';
    }
    if (lower.includes('invoice no.') && lower.includes('no. of prints') && lower.includes('print timing')) {
      return 'ORDER_PRINT_COUNTS';
    }
    if (lower.includes('invoice no.') && lower.includes('item modified date') && lower.includes('when')) {
      return 'ORDER_AUDIT_ITEMWISE';
    }
  }

  throw new Error(
    'Unsupported multi-day Petpooja report. Expected one of: Complimentary Orders Summary, Discounted Orders Summary, Due Payment Report, Order Print Count Report, or Order Audit: Item Wise.'
  );
}

function findHeaderRow(sheetRows: any[][], requiredHeaders: string[]): number {
  for (let i = 0; i < Math.min(20, sheetRows.length); i++) {
    const lower = sheetRows[i].map((c) => String(c || '').trim().toLowerCase());
    if (requiredHeaders.every((req) => lower.some((cell) => cell === req || cell.includes(req)))) {
      return i;
    }
  }
  return -1;
}

function parseComplimentaryOrders(sheetRows: any[][]): ParsedComplimentaryOrder[] {
  const headerIdx = findHeaderRow(sheetRows, ['created date', 'order no.']);
  if (headerIdx === -1) {
    throw new Error('Could not find header row in Complimentary Orders Summary.');
  }

  const col: Record<string, number> = {};
  sheetRows[headerIdx].forEach((h: unknown, idx: number) => {
    const c = String(h || '').trim().toLowerCase();
    if (c === 'created date') col.createdDate = idx;
    if (c === 'customer name') col.customerName = idx;
    if (c === 'customer phone') col.customerPhone = idx;
    if (c === 'reason') col.reason = idx;
    if (c === 'gstin') col.gstin = idx;
    if (c === 'order no.') col.orderNo = idx;
    if (c === 'order type') col.orderType = idx;
    if (c.includes('taxable amount')) col.taxableAmount = idx;
    if (c.startsWith('discount')) col.discountAmount = idx;
    if (c.includes('container charge')) col.containerCharge = idx;
    if (c === 'tax (₹)' || c === 'tax' || c.startsWith('tax (')) col.taxAmount = idx;
    if (c.includes('round off')) col.roundOff = idx;
    if (c.includes('grand total')) col.grandTotal = idx;
    if (c === 'remark') col.remark = idx;
  });

  const rows: ParsedComplimentaryOrder[] = [];
  for (let i = headerIdx + 1; i < sheetRows.length; i++) {
    const r = sheetRows[i];
    if (!r || r.length === 0) continue;
    const rawDate = r[col.createdDate ?? 0];
    const orderNo = String(r[col.orderNo ?? 5] ?? '').trim();
    if (!orderNo || isSummaryLabel(orderNo) || isSummaryLabel(String(rawDate ?? ''))) continue;

    const createdDate = parsePetpoojaDateOnly(rawDate);
    if (!createdDate) continue;

    rows.push({
      business_date: createdDate,
      order_no: orderNo,
      created_date: createdDate,
      customer_name: cleanStr(r[col.customerName]),
      customer_phone: cleanStr(r[col.customerPhone]),
      reason: cleanStr(r[col.reason]),
      gstin: cleanStr(r[col.gstin]),
      order_type: cleanStr(r[col.orderType]),
      taxable_amount: cleanNum(r[col.taxableAmount]),
      discount_amount: cleanNum(r[col.discountAmount]),
      container_charge: cleanNum(r[col.containerCharge]),
      tax_amount: cleanNum(r[col.taxAmount]),
      round_off: cleanNum(r[col.roundOff]),
      grand_total: cleanNum(r[col.grandTotal]),
      remark: cleanStr(r[col.remark]),
    });
  }
  return rows;
}

function parseDiscountedOrders(sheetRows: any[][]): ParsedDiscountedOrder[] {
  const headerIdx = findHeaderRow(sheetRows, ['created date', 'order no.', 'biller name']);
  if (headerIdx === -1) {
    throw new Error('Could not find header row in Discounted Orders Summary.');
  }

  const col: Record<string, number> = {};
  sheetRows[headerIdx].forEach((h: unknown, idx: number) => {
    const c = String(h || '').trim().toLowerCase();
    if (c === 'created date') col.createdDate = idx;
    if (c === 'order no.') col.orderNo = idx;
    if (c === 'order type') col.orderType = idx;
    if (c === 'biller name') col.billerName = idx;
    if (c === 'customer name') col.customerName = idx;
    if (c === 'customer phone') col.customerPhone = idx;
    if (c === 'coupon') col.coupon = idx;
    if (c === 'discount') col.discountName = idx;
    if (c === 'reason') col.reason = idx;
    if (c.includes('my amount')) col.myAmount = idx;
    if (c.startsWith('discount (')) col.discountAmount = idx;
    if (c === 'tax (₹)' || c === 'tax' || c.startsWith('tax (')) col.taxAmount = idx;
    if (c.includes('round off')) col.roundOff = idx;
    if (c.includes('grand total')) col.grandTotal = idx;
  });

  const rows: ParsedDiscountedOrder[] = [];
  for (let i = headerIdx + 1; i < sheetRows.length; i++) {
    const r = sheetRows[i];
    if (!r || r.length === 0) continue;
    const rawDate = r[col.createdDate ?? 0];
    const orderNo = String(r[col.orderNo ?? 1] ?? '').trim();
    if (!orderNo || isSummaryLabel(orderNo) || isSummaryLabel(String(rawDate ?? ''))) continue;

    const createdDate = parsePetpoojaDateOnly(rawDate);
    if (!createdDate) continue;

    rows.push({
      business_date: createdDate,
      order_no: orderNo,
      created_date: createdDate,
      order_type: cleanStr(r[col.orderType]),
      biller_name: cleanStr(r[col.billerName]),
      customer_name: cleanStr(r[col.customerName]),
      customer_phone: cleanStr(r[col.customerPhone]),
      coupon: cleanStr(r[col.coupon]),
      discount_name: cleanStr(r[col.discountName]),
      reason: cleanStr(r[col.reason]),
      my_amount: cleanNum(r[col.myAmount]),
      discount_amount: cleanNum(r[col.discountAmount]),
      tax_amount: cleanNum(r[col.taxAmount]),
      round_off: cleanNum(r[col.roundOff]),
      grand_total: cleanNum(r[col.grandTotal]),
    });
  }
  return rows;
}

function parseDuePayments(sheetRows: any[][]): ParsedDuePayment[] {
  const headerIdx = findHeaderRow(sheetRows, ['invoice no.', 'remaining amount']);
  if (headerIdx === -1) {
    throw new Error('Could not find header row in Due Payment Report.');
  }

  const col: Record<string, number> = {};
  sheetRows[headerIdx].forEach((h: unknown, idx: number) => {
    const c = String(h || '').trim().toLowerCase();
    if (c === 'invoice no.') col.invoiceNo = idx;
    if (c === 'date') col.date = idx;
    if (c === 'customer name') col.customerName = idx;
    if (c === 'customer phone') col.customerPhone = idx;
    if (c === 'settled by') col.settledBy = idx;
    if (c === 'total') col.totalAmount = idx;
    if (c === 'received amount') col.receivedAmount = idx;
    if (c === 'remaining amount') col.remainingAmount = idx;
  });

  const rows: ParsedDuePayment[] = [];
  for (let i = headerIdx + 1; i < sheetRows.length; i++) {
    const r = sheetRows[i];
    if (!r || r.length === 0) continue;
    const invoiceNo = String(r[col.invoiceNo ?? 0] ?? '').trim();
    // CRITICAL: Skip top "Total" summary row and any trailing total rows
    if (!invoiceNo || isSummaryLabel(invoiceNo)) continue;

    const rawDate = r[col.date ?? 1];
    if (!rawDate || String(rawDate).trim() === '') continue;

    const ts = parsePetpoojaIstTimestamp(rawDate);

    rows.push({
      business_date: ts.businessDate,
      invoice_no: invoiceNo,
      order_timestamp: ts.isoUtc,
      customer_name: cleanStr(r[col.customerName]),
      customer_phone: cleanStr(r[col.customerPhone]),
      settled_by: cleanStr(r[col.settledBy]),
      total_amount: cleanNum(r[col.totalAmount]),
      received_amount: cleanNum(r[col.receivedAmount]),
      remaining_amount: cleanNum(r[col.remainingAmount]),
    });
  }
  return rows;
}

function parseOrderPrintCounts(sheetRows: any[][]): ParsedOrderPrintCount[] {
  const headerIdx = findHeaderRow(sheetRows, ['invoice no.', 'no. of prints', 'print timing']);
  if (headerIdx === -1) {
    throw new Error('Could not find header row in Order Print Count Report.');
  }

  const col: Record<string, number> = {};
  sheetRows[headerIdx].forEach((h: unknown, idx: number) => {
    const c = String(h || '').trim().toLowerCase();
    if (c === 'invoice no.') col.invoiceNo = idx;
    if (c === 'date') col.date = idx;
    if (c.includes('no. of prints') || c === 'print count') col.printCount = idx;
    if (c.includes('print timing')) col.printTiming = idx;
  });

  const rows: ParsedOrderPrintCount[] = [];
  for (let i = headerIdx + 1; i < sheetRows.length; i++) {
    const r = sheetRows[i];
    if (!r || r.length === 0) continue;
    const invoiceNo = String(r[col.invoiceNo ?? 0] ?? '').trim();
    if (!invoiceNo || isSummaryLabel(invoiceNo)) continue;

    const rawDate = r[col.date ?? 1];
    if (!rawDate || String(rawDate).trim() === '') continue;
    const ts = parsePetpoojaIstTimestamp(rawDate);

    const printCount = Math.max(0, Math.round(cleanNum(r[col.printCount ?? 2])));
    const rawTimings = String(r[col.printTiming ?? 3] ?? '').trim();
    const printTimings: string[] = [];
    if (rawTimings) {
      for (const token of rawTimings.split(',')) {
        const t = token.trim();
        if (!t) continue;
        try {
          printTimings.push(parsePetpoojaIstTimestamp(t).isoUtc);
        } catch {
          printTimings.push(t);
        }
      }
    }

    let hasRapidBurst = false;
    for (let j = 1; j < printTimings.length; j++) {
      const t1 = new Date(printTimings[j - 1]).getTime();
      const t2 = new Date(printTimings[j]).getTime();
      if (Number.isFinite(t1) && Number.isFinite(t2) && Math.abs(t2 - t1) <= 2000) {
        hasRapidBurst = true;
        break;
      }
    }

    rows.push({
      business_date: ts.businessDate,
      invoice_no: invoiceNo,
      order_timestamp: ts.isoUtc,
      print_count: printCount,
      print_timings: printTimings,
      has_timing_burst: printTimings.length > printCount || hasRapidBurst,
    });
  }
  return rows;
}

function parseOrderAuditItemwise(sheetRows: any[][]): ParsedOrderItemAudit[] {
  const headerIdx = findHeaderRow(sheetRows, ['created', 'invoice no.', 'item modified date', 'when']);
  if (headerIdx === -1) {
    throw new Error('Could not find header row in Order Audit: Item Wise report.');
  }

  const col: Record<string, number> = {};
  sheetRows[headerIdx].forEach((h: unknown, idx: number) => {
    const c = String(h || '').trim().toLowerCase();
    if (c === 'created') col.created = idx;
    if (c === 'invoice no.') col.invoiceNo = idx;
    if (c === 'order type') col.orderType = idx;
    if (c === 'payment type') col.paymentType = idx;
    if (c === 'customer name') col.customerName = idx;
    if (c === 'customer phone') col.customerPhone = idx;
    if (c === 'status') col.orderStatus = idx;
    if (c === 'item name') col.itemName = idx;
    if (c === 'item modified date') col.itemModifiedDate = idx;
    if (c === 'by user') col.byUser = idx;
    if (c === 'old value') col.oldValue = idx;
    if (c === 'new value') col.newValue = idx;
    if (c === 'item status') col.itemStatus = idx;
    if (c === 'when') col.whenModified = idx;
    if (c === 'reason') col.reason = idx;
  });

  const rows: ParsedOrderItemAudit[] = [];
  for (let i = headerIdx + 1; i < sheetRows.length; i++) {
    const r = sheetRows[i];
    if (!r || r.length === 0) continue;

    const invoiceNo = String(r[col.invoiceNo ?? 1] ?? '').trim();
    const itemName = String(r[col.itemName ?? 7] ?? '').trim();
    if (!invoiceNo || !itemName || isSummaryLabel(invoiceNo)) continue;

    const createdTs = parsePetpoojaIstTimestamp(r[col.created ?? 0]);
    const modifiedTs = parsePetpoojaIstTimestamp(r[col.itemModifiedDate ?? 8]);

    const oldValue =
      r[col.oldValue ?? 10] === null || r[col.oldValue ?? 10] === undefined
        ? ''
        : String(r[col.oldValue ?? 10]).trim();
    const newValue =
      r[col.newValue ?? 11] === null || r[col.newValue ?? 11] === undefined
        ? ''
        : String(r[col.newValue ?? 11]).trim();

    rows.push({
      business_date: createdTs.businessDate,
      invoice_no: invoiceNo,
      created_at_pos: createdTs.isoUtc,
      order_type: cleanStr(r[col.orderType]),
      payment_type: cleanStr(r[col.paymentType]),
      customer_name: cleanStr(r[col.customerName]),
      customer_phone: cleanStr(r[col.customerPhone]),
      order_status: cleanStr(r[col.orderStatus]),
      item_name: itemName,
      item_modified_at: modifiedTs.isoUtc,
      by_user: cleanStr(r[col.byUser]),
      old_value: oldValue,
      new_value: newValue,
      item_status: String(r[col.itemStatus ?? 12] ?? '').trim() || 'Modified',
      when_modified: String(r[col.whenModified ?? 13] ?? '').trim() || 'After Print',
      reason: cleanStr(r[col.reason]),
    });
  }
  return rows;
}

export function parseMultidayBuffer(
  buffer: Buffer,
  fileName: string,
  explicitReportType?: MultidayReportType
): MultidayParseResult {
  const fileChecksum = crypto.createHash('sha256').update(buffer).digest('hex');
  const workbook = XLSX.read(buffer, { type: 'buffer', raw: false, cellDates: false });

  const sheetRows: any[][] = [];
  for (const sheetName of workbook.SheetNames) {
    const ws = workbook.Sheets[sheetName];
    if (!ws) continue;
    const rows: any[][] = XLSX.utils.sheet_to_json(ws, {
      header: 1,
      defval: '',
      blankrows: false,
    });
    if (rows.length > 0) sheetRows.push(...rows);
  }

  if (sheetRows.length === 0) {
    throw new Error('The uploaded multi-day report file is empty.');
  }

  const reportType = explicitReportType || detectMultidayReportType(sheetRows);

  let rows: AnyMultidayRow[];
  switch (reportType) {
    case 'COMPLIMENTARY_ORDERS':
      rows = parseComplimentaryOrders(sheetRows);
      break;
    case 'DISCOUNTED_ORDERS':
      rows = parseDiscountedOrders(sheetRows);
      break;
    case 'DUE_PAYMENTS':
      rows = parseDuePayments(sheetRows);
      break;
    case 'ORDER_PRINT_COUNTS':
      rows = parseOrderPrintCounts(sheetRows);
      break;
    case 'ORDER_AUDIT_ITEMWISE':
      rows = parseOrderAuditItemwise(sheetRows);
      break;
  }

  if (rows.length === 0) {
    throw new Error(`No data rows found in ${reportType} file (${fileName}).`);
  }

  const dates = rows.map((r) => r.business_date).filter(Boolean).sort();
  const dateFrom = dates[0];
  const dateTo = dates[dates.length - 1];

  return {
    reportType,
    fileName,
    fileChecksum,
    dateFrom,
    dateTo,
    recordCount: rows.length,
    rows,
  };
}

export const parseMultidayPetpoojaBuffer = parseMultidayBuffer;
