import * as XLSX from 'xlsx';
import crypto from 'crypto';
import { PetpoojaReportType } from '@/lib/types/sales';
import { normalizeItemName, resolveParentCategory } from './matcher';
import { normalizeOrderTimestamp, assertSingleReportDay } from './order-timestamp';
import { parseKotItemwiseSheetRows } from './kot-parser';
import {
  parsePetpoojaDateOnly,
  parsePetpoojaIstTimestamp,
  resolveBusinessDateFromIstTimestamp,
  subtractCalendarDays,
} from './business-date';

export interface ParseResult {
  reportType: PetpoojaReportType;
  businessDate: string;
  businessDates?: string[];
  isMultiDay?: boolean;
  fileChecksum: string;
  recordCount: number;
  totalNetSales: number;
  totalGrossSales: number;
  metadata: Record<string, any>;
  data: any[];
}

export interface ParsePetpoojaOptions {
  allowMultiDay?: boolean;
}

export interface GroupedDateBatch {
  businessDate: string;
  recordCount: number;
  totalNetSales: number;
  totalGrossSales: number;
  data: any[];
}

/**
 * Calculates SHA-256 checksum of an uploaded file buffer
 */
export function calculateFileChecksum(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Cleans string numbers containing HTML entities (like &#8377;), currency symbols, commas, or whitespace
 */
export function cleanNumericValue(val: any): number {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  if (!val) return 0;
  const cleaned = String(val)
    .replace(/&#\d+;/g, '') // decode/strip HTML entity codes like &#8377;
    .replace(/&[a-zA-Z]+;/g, '') // decode/strip named HTML entities like &nbsp;
    .replace(/[₹,$\s]/g, '') // remove currency symbol, dollar, commas, whitespace
    .trim();
  const parsed = parseFloat(cleaned);
  return isNaN(parsed) ? 0 : parsed;
}

/**
 * Parses a date string like "2026-09-18 to 2026-09-18", "18 Sep 2026 To 18 Sep 2026",
 * "18-09-2026 23:16", or "18-09-2026" into standard "YYYY-MM-DD".
 * Returns empty string if no valid date is matched. NEVER defaults to today's date.
 */
export function normalizeDateStringToIso(dateStr: string): string {
  if (!dateStr) return '';

  const clean = String(dateStr).trim();

  // Pattern: "YYYY-MM-DD to YYYY-MM-DD" or "YYYY-MM-DD"
  const isoMatch = clean.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  // Pattern: "18 Sep 2026 To 18 Sep 2026", "18 Sep 2026", "18 September 2026"
  const textMonthMatch = clean.match(/(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})/i);
  if (textMonthMatch) {
    const day = textMonthMatch[1].padStart(2, '0');
    const monStr = textMonthMatch[2].substring(0, 3).toLowerCase();
    const year = textMonthMatch[3];
    const months: Record<string, string> = {
      jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
      jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
    };
    const mon = months[monStr];
    if (mon) {
      return `${year}-${mon}-${day}`;
    }
  }

  // Pattern: "19-09-2026" or "19/09/2026" or "19-09-2026 00:21"
  const dmyMatch = clean.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const day = dmyMatch[1].padStart(2, '0');
    const mon = dmyMatch[2].padStart(2, '0');
    const year = dmyMatch[3];
    return `${year}-${mon}-${day}`;
  }

  return '';
}

/**
 * Normalizes 12-hour AM/PM string (e.g. "2:00 PM", "12:00 AM", "10:00 PM")
 * into 24-hour integer (0..23) and formatted label ("02:00 PM")
 */
export function parseHourString(hourStr: string): { hourOfDay: number; hourLabel: string } {
  const clean = hourStr.trim().toUpperCase();
  const match = clean.match(/(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?/i);

  if (!match) {
    return { hourOfDay: 12, hourLabel: '12:00 PM' };
  }

  let h = parseInt(match[1], 10);
  const m = match[2] || '00';
  const meridiem = match[3] ? match[3].toUpperCase() : 'AM';

  if (meridiem === 'PM' && h < 12) {
    h += 12;
  } else if (meridiem === 'AM' && h === 12) {
    h = 0;
  }

  const displayH = h % 12 === 0 ? 12 : h % 12;
  const displayMeridiem = h >= 12 ? 'PM' : 'AM';
  const hourLabel = `${String(displayH).padStart(2, '0')}:${m} ${displayMeridiem}`;

  return { hourOfDay: h, hourLabel };
}

/**
 * Normalizes Petpooja POS order types to canonical application types
 * (Snacks Stall, Takeaway, Dine In, Lancho).
 * Per AGENTS.md, Lancho is NEVER Snacks Stall.
 */
export function normalizeOrderType(rawType: any): string {
  const clean = String(rawType || '').trim();
  const lower = clean.toLowerCase();
  if (lower === 'lancho') {
    return 'Lancho';
  }
  if (lower === 'delivery(parcel)' || lower === 'delivery (parcel)' || lower === 'snacks stall') {
    return 'Snacks Stall';
  }
  if (lower === 'pick up' || lower === 'pickup' || lower === 'takeaway') {
    return 'Takeaway';
  }
  if (lower === 'dine in' || lower === 'dine-in') {
    return 'Dine In';
  }
  return clean || 'Dine In';
}

/**
 * Parses raw Petpooja Excel (.xlsx, .xls) or CSV buffer into structured rows
 */
export function parsePetpoojaBuffer(
  buffer: Buffer,
  fileName: string,
  options: ParsePetpoojaOptions = {}
): ParseResult {
  const allowMultiDay = Boolean(options.allowMultiDay);
  const fileChecksum = calculateFileChecksum(buffer);

  // Read workbook via SheetJS
  const workbook = XLSX.read(buffer, { type: 'buffer', raw: false, cellDates: false });

  // In multi-table HTML-based .xls files (e.g. Executive Summary), SheetJS puts each table into a separate sheet.
  // Combine rows across all sheets sequentially to preserve all tables and sections.
  const sheetRows: any[][] = [];
  for (const sheetName of workbook.SheetNames) {
    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) continue;
    const rows: any[][] = XLSX.utils.sheet_to_json(worksheet, {
      header: 1,
      defval: '',
      blankrows: false,
    });
    if (rows && rows.length > 0) {
      sheetRows.push(...rows);
    }
  }

  if (sheetRows.length === 0) {
    throw new Error('The uploaded file is empty or could not be parsed.');
  }

  // Detect report type by scanning rows
  let detectedType: PetpoojaReportType | null = null;
  let headerRowIndex = -1;

  for (let i = 0; i < Math.min(25, sheetRows.length); i++) {
    const rowText = sheetRows[i].map((c) => String(c || '').trim()).join(' ');

    if (/Item Sale Report:\s*Hourly Wise/i.test(rowText) || /Hourly Wise/i.test(rowText)) {
      detectedType = 'HOURLY_ITEM_SALES';
    } else if (/KOT Itemwise Process Time Report/i.test(rowText) || /KOT Itemwise/i.test(rowText)) {
      detectedType = 'KOT_ITEMWISE';
    } else if (/Orders:\s*Master Report/i.test(rowText) || /Orders Master/i.test(rowText)) {
      detectedType = 'ORDERS_MASTER';
    } else if (
      /Executive Sales Report Summary/i.test(rowText) ||
      /Billing \(Success\)/i.test(rowText) ||
      /Success Orders/i.test(rowText)
    ) {
      detectedType = 'EXECUTIVE_SUMMARY';
    } else if (
      /Item Report With Customer\/Order Details/i.test(rowText) ||
      /Customer\/Order Details/i.test(rowText)
    ) {
      detectedType = 'ITEM_ORDER_DETAILS';
    } else if (/Parent_Category/i.test(rowText) && /GST%/i.test(rowText)) {
      detectedType = 'MENU_MASTER';
      headerRowIndex = i;
    }
  }

  // Secondary detection via column headers if header label was not found in top rows
  if (!detectedType) {
    for (let i = 0; i < Math.min(20, sheetRows.length); i++) {
      const row = sheetRows[i].map((c) => String(c || '').trim().toLowerCase());
      if (
        row.includes('kot id') &&
        (row.includes('item name') || row.includes('item')) &&
        row.includes('punch time')
      ) {
        detectedType = 'KOT_ITEMWISE';
        headerRowIndex = i;
        break;
      }
      if (
        (row.includes('item name') || row.includes('item')) &&
        row.includes('invoice no.') &&
        (row.includes('sub total') || row.includes('price'))
      ) {
        detectedType = 'ITEM_ORDER_DETAILS';
        headerRowIndex = i;
        break;
      }
      if (row.includes('hour') && row.includes('item') && row.some((c) => c.includes('net sales'))) {
        detectedType = 'HOURLY_ITEM_SALES';
        headerRowIndex = i;
        break;
      }
      if (row.includes('invoice no.') || (row.includes('biller') && row.includes('kot no.'))) {
        detectedType = 'ORDERS_MASTER';
        headerRowIndex = i;
        break;
      }
      if (
        row.includes('billing (success)') ||
        row.includes('success orders') ||
        row.includes('executive sales report summary') ||
        row.some((c) => c.includes('executive sales') || c.includes('success orders'))
      ) {
        detectedType = 'EXECUTIVE_SUMMARY';
        break;
      }
      if (row.includes('parent_category') || (row.includes('category') && row.includes('price'))) {
        detectedType = 'MENU_MASTER';
        headerRowIndex = i;
        break;
      }
    }
  }

  if (!detectedType) {
    throw new Error(
      'Unsupported Petpooja report format. Supported formats: Hourly Item Sales, Orders Master, Executive Sales Summary, Menu Master, Item Report With Customer/Order Details, or KOT Itemwise Process Time Report.'
    );
  }

  // Delegate to specific parsers
  switch (detectedType) {
    case 'HOURLY_ITEM_SALES':
      return parseHourlyItemSalesReport(sheetRows, fileName, fileChecksum);
    case 'ORDERS_MASTER':
      return parseOrdersMasterReport(sheetRows, fileName, fileChecksum, allowMultiDay);
    case 'EXECUTIVE_SUMMARY':
      return parseExecutiveSummaryReport(sheetRows, fileName, fileChecksum);
    case 'MENU_MASTER':
      return parseMenuMasterReport(sheetRows, fileName, fileChecksum, headerRowIndex);
    case 'ITEM_ORDER_DETAILS':
      return parseItemOrderDetailsReport(sheetRows, fileName, fileChecksum);
    case 'KOT_ITEMWISE':
      return parseKotItemwiseSheetRows(sheetRows, fileName, fileChecksum);
  }
}

export function parsePetpoojaBufferMultiDay(buffer: Buffer, fileName: string): ParseResult {
  return parsePetpoojaBuffer(buffer, fileName, { allowMultiDay: true });
}

/**
 * Groups parsed row-level report data strictly by each row's resolved business_date,
 * ignoring empty date buckets so export boundary timestamps never produce stray batches.
 */
export function groupParseResultByBusinessDate(parseResult: ParseResult): GroupedDateBatch[] {
  const byDate = new Map<string, any[]>();
  for (const row of parseResult.data || []) {
    const bDate = String(row?.business_date || parseResult.businessDate || '').trim();
    if (!bDate) continue;
    const list = byDate.get(bDate);
    if (list) list.push(row);
    else byDate.set(bDate, [row]);
  }

  return Array.from(byDate.entries())
    .filter(([, rows]) => rows.length > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([businessDate, rows]) => {
      let totalNetSales = 0;
      let totalGrossSales = 0;
      if (parseResult.reportType === 'KOT_ITEMWISE') {
        for (const r of rows) {
          if (r.item_status === 'Success') {
            totalGrossSales += (Number(r.qty) || 0) * (Number(r.price) || 0);
          }
        }
        totalNetSales = totalGrossSales;
      } else if (parseResult.reportType === 'ITEM_ORDER_DETAILS') {
        for (const r of rows) {
          if (!r.status || r.status === 'Success') {
            totalNetSales += Number(r.net_sales) || 0;
            totalGrossSales += Number(r.final_total) || 0;
          }
        }
      } else if (parseResult.reportType === 'ORDERS_MASTER') {
        for (const r of rows) {
          totalNetSales += Number(r.net_sales) || 0;
          totalGrossSales += Number(r.grand_total) || 0;
        }
      } else {
        totalNetSales = parseResult.totalNetSales;
        totalGrossSales = parseResult.totalGrossSales;
      }

      return {
        businessDate,
        recordCount: rows.length,
        totalNetSales: Math.round(totalNetSales * 100) / 100,
        totalGrossSales: Math.round(totalGrossSales * 100) / 100,
        data: rows,
      };
    });
}

/**
 * 1. HOURLY ITEM SALES REPORT
 */
function parseHourlyItemSalesReport(sheetRows: any[][], fileName: string, fileChecksum: string): ParseResult {
  let businessDate = '';
  let headerIndex = -1;

  // Extract Date from rows 0..15
  for (let i = 0; i < Math.min(15, sheetRows.length); i++) {
    const row = sheetRows[i].map((c) => String(c || '').trim());
    for (let c = 0; c < row.length; c++) {
      if (/(?:period|date)\s*:/i.test(row[c])) {
        const inlineVal = row[c].replace(/^(?:period|date)\s*:\s*/i, '').trim();
        const nextCell = row[c + 1] ? String(row[c + 1]).trim() : '';
        const candidate = nextCell || inlineVal;
        if (candidate) {
          const parsed = normalizeDateStringToIso(candidate);
          if (parsed) {
            businessDate = parsed;
            break;
          }
        }
      }
    }
    if (row.map((c) => c.toLowerCase()).includes('hour') && row.map((c) => c.toLowerCase()).includes('item')) {
      headerIndex = i;
    }
    if (businessDate && headerIndex !== -1) break;
  }

  if (!businessDate) {
    throw new Error(`Unable to extract report/business date from inside Hourly Item Sales report (${fileName}).`);
  }

  if (headerIndex === -1) headerIndex = 5; // Default fallback header index

  const rawHeaders = sheetRows[headerIndex].map((h) => String(h || '').trim());
  const colIndex: Record<string, number> = {};
  rawHeaders.forEach((h, idx) => {
    const clean = h.toLowerCase();
    if (clean === 'hour') colIndex.hour = idx;
    if (clean === 'item') colIndex.item = idx;
    if (clean === 'price') colIndex.price = idx;
    if (clean === 'quantity') colIndex.quantity = idx;
    if (clean.includes('net amount')) colIndex.netAmount = idx;
    if (clean.includes('discount')) colIndex.discount = idx;
    if (clean.includes('tax')) colIndex.tax = idx;
    if (clean.includes('total sales')) colIndex.totalSales = idx;
    if (clean.includes('net sales')) colIndex.netSales = idx;
  });

  let currentHour = '12:00 AM';
  const data: any[] = [];
  let totalNetSales = 0;
  let totalGrossSales = 0;

  for (let i = headerIndex + 1; i < sheetRows.length; i++) {
    const row = sheetRows[i];
    if (!row || row.length === 0) continue;

    const firstCell = String(row[0] || '').trim();
    const itemCell = String(row[colIndex.item !== undefined ? colIndex.item : 1] || '').trim();

    // Check for summary/statistical rows
    if (['total', 'min.', 'max.', 'avg.', 'sub total'].includes(firstCell.toLowerCase())) {
      continue;
    }
    if (['total', 'sub total'].includes(itemCell.toLowerCase())) {
      continue;
    }

    // Stop if we hit trailing restaurant metadata
    if (firstCell.toLowerCase().startsWith('name:') || firstCell.toLowerCase().startsWith('restaurant name:')) {
      break;
    }

    // Update current hour if present on this line
    if (firstCell && /\d{1,2}(?::\d{2})?\s*(?:AM|PM)/i.test(firstCell)) {
      currentHour = firstCell;
    }

    if (!itemCell) continue;

    const { hourOfDay, hourLabel } = parseHourString(currentHour);

    const unitPrice = cleanNumericValue(row[colIndex.price]);
    const quantity = cleanNumericValue(row[colIndex.quantity]);
    const netAmount = cleanNumericValue(row[colIndex.netAmount]);
    const discountAmount = cleanNumericValue(row[colIndex.discount]);
    const taxAmount = cleanNumericValue(row[colIndex.tax]);
    const totalSales = cleanNumericValue(row[colIndex.totalSales]);
    const netSales = cleanNumericValue(row[colIndex.netSales]) || netAmount;

    totalNetSales += netSales;
    totalGrossSales += totalSales;

    data.push({
      business_date: businessDate,
      hour_of_day: hourOfDay,
      hour_label: hourLabel,
      item_name: itemCell,
      unit_price: unitPrice,
      quantity,
      net_amount: netAmount,
      discount_amount: discountAmount,
      tax_amount: taxAmount,
      total_sales: totalSales,
      net_sales: netSales,
    });
  }

  return {
    reportType: 'HOURLY_ITEM_SALES',
    businessDate,
    fileChecksum,
    recordCount: data.length,
    totalNetSales: Math.round(totalNetSales * 100) / 100,
    totalGrossSales: Math.round(totalGrossSales * 100) / 100,
    metadata: { fileName, hourGroupsCount: new Set(data.map((d) => d.hour_of_day)).size },
    data,
  };
}

/**
 * 2. ORDERS MASTER REPORT
 */
function parseOrdersMasterReport(
  sheetRows: any[][],
  fileName: string,
  fileChecksum: string,
  allowMultiDay: boolean = false
): ParseResult {
  let businessDate = '';
  let headerIndex = -1;

  // Scan top 15 rows for Date/Period and header row
  for (let i = 0; i < Math.min(15, sheetRows.length); i++) {
    const row = sheetRows[i].map((c) => String(c || '').trim());
    for (let c = 0; c < row.length; c++) {
      if (/(?:period|date)\s*:/i.test(row[c])) {
        const inlineVal = row[c].replace(/^(?:period|date)\s*:\s*/i, '').trim();
        const nextCell = row[c + 1] ? String(row[c + 1]).trim() : '';
        const candidate = nextCell || inlineVal;
        if (candidate) {
          if (!allowMultiDay) {
            assertSingleReportDay(candidate, normalizeDateStringToIso);
          }
          const parts = candidate.split(/\s+to\s+|\s+[–—]\s+/i).map((p) => p.trim()).filter(Boolean);
          let parsed = '';
          if (parts[0]) {
            try {
              parsed = parsePetpoojaIstTimestamp(parts[0]).businessDate;
            } catch {
              parsed = normalizeDateStringToIso(parts[0]);
            }
          }
          if (!parsed) parsed = normalizeDateStringToIso(candidate);
          if (parsed) {
            businessDate = parsed;
            break;
          }
        }
      }
    }
    if (row.map((c) => c.toLowerCase()).includes('invoice no.')) {
      headerIndex = i;
    }
    if (businessDate && headerIndex !== -1) break;
  }

  if (headerIndex === -1) {
    for (let i = 0; i < Math.min(10, sheetRows.length); i++) {
      if (sheetRows[i].some((c) => String(c).toLowerCase().includes('invoice no.'))) {
        headerIndex = i;
        break;
      }
    }
  }

  if (headerIndex === -1) {
    throw new Error('Could not find header row (Invoice No.) in Orders Master report.');
  }

  const rawHeaders = sheetRows[headerIndex].map((h) => String(h || '').trim());
  const col: Record<string, number> = {};
  rawHeaders.forEach((h, idx) => {
    const clean = h.toLowerCase().trim();
    if (clean.includes('invoice no.')) col.invoiceNo = idx;
    if (clean === 'date' || clean === 'timestamp' || (col.timestamp === undefined && (clean.includes('date') || clean.includes('timestamp')))) col.timestamp = idx;
    if (clean === 'biller') col.biller = idx;
    if (clean.includes('kot no.')) col.kotNo = idx;
    if (clean.includes('payment type')) col.paymentType = idx;
    if (clean === 'order type' || (clean.startsWith('order type') && !clean.includes('sub'))) col.orderType = idx;
    if (clean === 'status') col.status = idx;
    if (clean === 'area') col.area = idx;
    if (clean.includes('assign to') || clean.includes('captain')) col.assignTo = idx;
    if (clean === 'name' || clean === 'customer name') col.name = idx;
    if (clean === 'phone' || clean.includes('mobile')) col.phone = idx;
    if (clean.includes('covers') || clean.includes('pax') || clean.includes('persons')) col.covers = idx;
    if (clean.includes('gross amount') || clean.includes('my amount')) col.grossAmount = idx;
    if (clean.startsWith('discount')) col.discount = idx;
    if (clean.includes('net sales')) col.netSales = idx;
    if (clean.startsWith('total tax') || clean === 'total tax (₹)' || clean === 'total tax') col.totalTax = idx;
    if (clean === 'cgst' || clean === 'cgst (₹)' || (clean.startsWith('cgst') && !clean.includes('amount') && !clean.includes('-') && !clean.includes('@'))) col.cgst = idx;
    if (clean === 'sgst' || clean === 'sgst (₹)' || (clean.startsWith('sgst') && !clean.includes('amount') && !clean.includes('-') && !clean.includes('@'))) col.sgst = idx;
    if (clean.includes('round off')) col.roundOff = idx;
    if (clean.includes('waived off')) col.waivedOff = idx;
    if (clean.includes('grand total') || clean.includes('total (') || clean === 'total') col.grandTotal = idx;
    if (clean === 'tip' || clean.startsWith('tip (') || clean.includes('tip amount')) col.tipAmount = idx;
    if (clean.includes('cancel reason') || clean === 'order cancel reason') col.cancelReason = idx;
    if (clean === 'sub order type' || clean.includes('sub order type')) col.subOrderType = idx;
  });

  const hasExplicitBusinessDate = Boolean(businessDate);
  const data: any[] = [];
  let totalNetSales = 0;
  let totalGrossSales = 0;

  for (let i = headerIndex + 1; i < sheetRows.length; i++) {
    const row = sheetRows[i];
    if (!row || row.length === 0) continue;

    const invoiceNo = String(row[col.invoiceNo !== undefined ? col.invoiceNo : 0] || '').trim();
    if (!invoiceNo) continue;
    if (['total', 'grand total', 'sub total', 'min.', 'max.', 'avg.'].includes(invoiceNo.toLowerCase())) {
      continue;
    }

    const timestampStr = String(row[col.timestamp] || '').trim();
    let rowBusinessDate = '';
    if (timestampStr) {
      try {
        rowBusinessDate = resolveBusinessDateFromIstTimestamp(timestampStr);
      } catch {
        rowBusinessDate = normalizeDateStringToIso(timestampStr);
      }
    }
    if (!rowBusinessDate) {
      rowBusinessDate = businessDate;
    }
    if (!businessDate && rowBusinessDate) {
      businessDate = rowBusinessDate;
    }
    const orderTimestamp = normalizeOrderTimestamp(timestampStr);
    const istTimestamp = new Date(new Date(orderTimestamp).getTime() + 330 * 60000);

    const grossAmount = cleanNumericValue(row[col.grossAmount]);
    const discountAmount = cleanNumericValue(row[col.discount]);
    const netSales = cleanNumericValue(row[col.netSales]);
    const totalTaxVal = col.totalTax !== undefined ? cleanNumericValue(row[col.totalTax]) : 0;
    const cgstVal = col.cgst !== undefined ? cleanNumericValue(row[col.cgst]) : 0;
    const sgstVal = col.sgst !== undefined ? cleanNumericValue(row[col.sgst]) : 0;
    const gstSum = Math.round((cgstVal + sgstVal) * 100) / 100;
    const taxAmount = totalTaxVal > 0 ? totalTaxVal : gstSum;
    const roundOff = cleanNumericValue(row[col.roundOff]);
    const waivedOff = cleanNumericValue(row[col.waivedOff]);
    const grandTotal = cleanNumericValue(row[col.grandTotal]);
    const tipAmount = col.tipAmount !== undefined ? cleanNumericValue(row[col.tipAmount]) : 0;
    const cancelReason =
      col.cancelReason !== undefined ? String(row[col.cancelReason] ?? '').trim() || null : null;
    const subOrderType =
      col.subOrderType !== undefined ? String(row[col.subOrderType] ?? '').trim() || null : null;
    const covers = parseInt(String(row[col.covers] || '0').replace(/,/g, ''), 10) || 0;

    totalNetSales += netSales;
    totalGrossSales += grandTotal;

    data.push({
      business_date: rowBusinessDate,
      invoice_no: invoiceNo,
      order_timestamp: orderTimestamp,
      hour_of_day: istTimestamp.getUTCHours(),
      biller: String(row[col.biller] || '').trim() || null,
      kot_numbers: String(row[col.kotNo] || '').trim() || null,
      payment_type: String(row[col.paymentType] || 'Cash').trim(),
      order_type: String(row[col.orderType] || '').trim() || null,
      status: String(row[col.status] || 'Success').trim(),
      area: String(row[col.area] || '').trim() || null,
      captain_name: String(row[col.assignTo] || '').trim() || null,
      customer_name: String(row[col.name] || '').trim() || null,
      customer_phone: String(row[col.phone] || '').trim() || null,
      covers_pax: covers,
      gross_amount: Math.round(grossAmount * 100) / 100,
      discount_amount: Math.round(discountAmount * 100) / 100,
      net_sales: Math.round(netSales * 100) / 100,
      tax_amount: Math.round(taxAmount * 100) / 100,
      round_off: Math.round(roundOff * 100) / 100,
      waived_off: Math.round(waivedOff * 100) / 100,
      grand_total: Math.round(grandTotal * 100) / 100,
      tip_amount: Math.round(tipAmount * 100) / 100,
      cancel_reason: cancelReason,
      sub_order_type: subOrderType,
    });
  }

  const derivedDates = Array.from(
    new Set(
      data
        .map((d) => {
          try {
            return resolveBusinessDateFromIstTimestamp(d.order_timestamp);
          } catch {
            return d.business_date;
          }
        })
        .filter(Boolean)
    )
  ).sort();

  if (!businessDate && derivedDates.length > 0) {
    businessDate = derivedDates[0];
  }

  if (!businessDate) {
    throw new Error(`Unable to extract report/business date from inside Orders Master report (${fileName}).`);
  }

  if (!allowMultiDay && !hasExplicitBusinessDate && derivedDates.length > 1) {
    throw new Error('MULTI_DAY_ORDERS_UNSUPPORTED');
  }

  if (!allowMultiDay) {
    // Legacy single-day synchronization when allowMultiDay is false
    data.forEach((d) => {
      d.business_date = businessDate;
    });
  } else if (derivedDates.length > 0) {
    businessDate = derivedDates[0];
  }

  const finalDates = allowMultiDay ? derivedDates : [businessDate];

  return {
    reportType: 'ORDERS_MASTER',
    businessDate,
    businessDates: finalDates,
    isMultiDay: finalDates.length > 1,
    fileChecksum,
    recordCount: data.length,
    totalNetSales: Math.round(totalNetSales * 100) / 100,
    totalGrossSales: Math.round(totalGrossSales * 100) / 100,
    metadata: {
      fileName,
      billerCount: new Set(data.map((d) => d.biller).filter(Boolean)).size,
      businessDates: finalDates,
      isMultiDay: finalDates.length > 1,
    },
    data,
  };
}

/**
 * 3. EXECUTIVE SALES SUMMARY REPORT
 */
function parseExecutiveSummaryReport(sheetRows: any[][], fileName: string, fileChecksum: string): ParseResult {
  let businessDate = '';
  let successfulBillsCount = 0;
  let invoiceRange = '';
  let subTotal = 0;
  let discount = 0;
  let deliveryCharges = 0;
  let containerCharges = 0;
  let serviceCharges = 0;
  let cgst = 0;
  let sgst = 0;
  let roundOff = 0;
  let waivedOff = 0;
  let grandTotal = 0;
  let netSales = 0;
  let cancelledCount = 0;
  let cancelledAmount = 0;
  let complimentaryCount = 0;
  let complimentaryAmount = 0;
  let salesReturnCount = 0;
  let salesReturnAmount = 0;
  let avgPerCustomer: number | null = null;
  let avgPerBill: number | null = null;
  let ttaAvgMins: number | null = null;

  const orderTypeBreakdown: Record<string, { count: number; total: number; netSales: number }> = {};
  const paymentModeBreakdown: Record<string, number> = {};

  // 1. Scan for Period/Date across all rows
  for (let i = 0; i < sheetRows.length; i++) {
    const row = sheetRows[i].map((c) => String(c || '').trim());
    if (row.length === 0) continue;

    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      if (/(?:period|date)\s*:/i.test(cell)) {
        const inlineVal = cell.replace(/^(?:period|date)\s*:\s*/i, '').trim();
        const nextCell = row[c + 1] ? String(row[c + 1]).trim() : '';
        const candidate = nextCell || inlineVal;
        if (candidate) {
          const parts = candidate.split(/\s+to\s+|\s+[–—]\s+/i).map((p) => p.trim()).filter(Boolean);
          if (parts.length >= 2) {
            const startBiz = (() => {
              try {
                return parsePetpoojaIstTimestamp(parts[0]).businessDate;
              } catch {
                return normalizeDateStringToIso(parts[0]);
              }
            })();
            const endBiz = (() => {
              try {
                const parsedEnd = parsePetpoojaIstTimestamp(parts[parts.length - 1]);
                if (parsedEnd.hasTime && parsedEnd.istMinutesOfDay <= 150) {
                  return subtractCalendarDays(parsedEnd.istDate, 1);
                }
                return parsedEnd.businessDate;
              } catch {
                return normalizeDateStringToIso(parts[parts.length - 1]);
              }
            })();
            if (startBiz && endBiz && endBiz > startBiz) {
              throw new Error(
                `MULTI_DAY_EXECUTIVE_SUMMARY_UNSUPPORTED: Executive Sales Summary covers ${startBiz} to ${endBiz}. Executive Sales Summary rolls totals across the full range and must be exported 1 day at a time.`
              );
            }
            if (startBiz) {
              businessDate = startBiz;
              break;
            }
          }
          const parsed = normalizeDateStringToIso(candidate);
          if (parsed) {
            businessDate = parsed;
            break;
          }
        }
      }
    }
    if (businessDate) break;
  }

  if (!businessDate) {
    throw new Error(
      `Unable to extract report/business date from inside Executive Sales Summary (${fileName}). Please check that the file includes a valid "Period:" or "Date:" field.`
    );
  }

  // 2. Parse sections
  let currentSection = '';

  for (let i = 0; i < sheetRows.length; i++) {
    const row = sheetRows[i].map((c) => String(c || '').trim());
    if (row.length === 0) continue;

    const col0 = row[0].toLowerCase();
    const col1 = row[1] || '';

    // Section headers detection (supports both Excel "Billing (Success)" and HTML table "Success Orders")
    if (
      (col0.includes('billing') && col0.includes('success')) ||
      col0.includes('success order') ||
      col0.includes('success bill')
    ) {
      currentSection = 'BILLING_SUCCESS';
      continue;
    }
    if (
      (col0.includes('billing') && col0.includes('cancel')) ||
      col0.includes('cancelled order') ||
      col0.includes('canceled order')
    ) {
      currentSection = 'BILLING_CANCEL';
      continue;
    }
    if (col0.includes('order type')) {
      currentSection = 'ORDER_TYPE';
      continue;
    }
    if (col0.includes('payment mode') || col0.includes('payment type')) {
      currentSection = 'PAYMENT_MODE';
      continue;
    }
    // Stop billing or payment mode parsing when reaching subsequent sections
    if (col0.includes('complimentary')) {
      currentSection = 'COMPLIMENTARY';
      continue;
    }
    if (col0.includes('sales return')) {
      currentSection = 'SALES_RETURN';
      continue;
    }
    if (col0.includes('performance indicator')) {
      currentSection = 'PERFORMANCE_INDICATOR';
      continue;
    }
    if (
      col0.includes('virtual wallet') ||
      col0.includes('expense') ||
      col0.includes('withdrawal') ||
      col0.includes('cash top-up') ||
      col0.includes('online orders') ||
      col0.includes('advance order')
    ) {
      currentSection = 'OTHER';
      continue;
    }

    // Section parsing
    if (currentSection === 'BILLING_SUCCESS') {
      const val = cleanNumericValue(col1);
      if (col0 === 'count' || col0.startsWith('count')) successfulBillsCount = parseInt(String(col1).replace(/,/g, ''), 10) || 0;
      if (col0.includes('invoice nos') || col0.includes('invoice no')) invoiceRange = col1;
      if (col0 === 'sub total' || col0.startsWith('sub total')) subTotal = val;
      if (col0 === 'discount' || col0.startsWith('discount')) discount = val;
      if (col0.includes('delivery charge')) deliveryCharges = val;
      if (col0.includes('container charge')) containerCharges = val;
      if (col0.includes('service charge')) serviceCharges = val;
      // Sum ALL CGST and SGST slab rows (never overwrite first slab with second!)
      if (col0 === 'cgst' || col0.includes('cgst')) cgst = Math.round((cgst + val) * 100) / 100;
      if (col0 === 'sgst' || col0.includes('sgst')) sgst = Math.round((sgst + val) * 100) / 100;
      if (col0.includes('round off')) roundOff = val;
      if (col0.includes('waived off')) waivedOff = val;
      if (col0 === 'grand total' || col0.startsWith('grand total')) grandTotal = val;
      if (col0 === 'net sales' || col0.startsWith('net sales')) netSales = val;
    } else if (currentSection === 'BILLING_CANCEL') {
      if (col0 === 'count' || col0.startsWith('count')) cancelledCount = parseInt(String(col1).replace(/,/g, ''), 10) || 0;
      if (col0 === 'amount' || col0.includes('amount')) cancelledAmount = cleanNumericValue(col1);
    } else if (currentSection === 'COMPLIMENTARY') {
      if (col0 === 'count' || col0.startsWith('count')) complimentaryCount = parseInt(String(col1).replace(/,/g, ''), 10) || 0;
      if (col0 === 'amount' || col0.includes('amount')) complimentaryAmount = cleanNumericValue(col1);
    } else if (currentSection === 'SALES_RETURN') {
      if (col0 === 'count' || col0.startsWith('count')) salesReturnCount = parseInt(String(col1).replace(/,/g, ''), 10) || 0;
      if (col0 === 'amount' || col0.includes('amount')) salesReturnAmount = cleanNumericValue(col1);
    } else if (currentSection === 'PERFORMANCE_INDICATOR') {
      if (col0.includes('average per customer')) avgPerCustomer = cleanNumericValue(col1);
      if (col0.includes('average per bill')) avgPerBill = cleanNumericValue(col1);
      if (col0.includes('table turn around') || col0.includes('turn around')) {
        const cleaned = String(col1).replace(/minutes?|mins?/gi, '').trim();
        const num = cleanNumericValue(cleaned);
        ttaAvgMins = num > 0 || /0/.test(cleaned) ? num : null;
      }
    } else if (currentSection === 'ORDER_TYPE') {
      if (['', 'order', 'no record found', 'count'].includes(col0)) continue;
      const oType = row[0];
      const count = parseInt(String(row[1] || '0').replace(/,/g, ''), 10) || 0;
      const total = cleanNumericValue(row[2]);
      const oNet = cleanNumericValue(row[3]);
      if (oType) {
        orderTypeBreakdown[oType] = { count, total, netSales: oNet };
      }
    } else if (currentSection === 'PAYMENT_MODE') {
      if (['', 'payment type', 'no record found', 'total'].includes(col0) || col0.startsWith('total (')) continue;
      const pMode = row[0];
      const pTotal = cleanNumericValue(row[1]);
      if (pMode) {
        paymentModeBreakdown[pMode] = Math.round(((paymentModeBreakdown[pMode] || 0) + pTotal) * 100) / 100;
      }
    }
  }

  // Defensive fallback: if Net Sales is 0 but Sub Total was reported, compute Net Sales = Sub Total - Discount
  if (netSales === 0 && subTotal > 0) {
    netSales = Math.round((subTotal - discount) * 100) / 100;
  }

  // Derive standardized payment split columns from dynamic paymentModeBreakdown
  let paymentCash = 0;
  let paymentUpi = 0;
  let paymentCard = 0;
  let paymentDue = 0;
  let paymentLancho = 0;
  let paymentNotPaid = 0;
  let paymentOther = 0;

  for (const [rawMode, rawAmt] of Object.entries(paymentModeBreakdown)) {
    const modeLower = rawMode.trim().toLowerCase();
    const amt = Number(rawAmt) || 0;
    if (modeLower === 'cash') {
      paymentCash = Math.round((paymentCash + amt) * 100) / 100;
    } else if (modeLower.includes('lancho')) {
      paymentLancho = Math.round((paymentLancho + amt) * 100) / 100;
    } else if (modeLower.includes('not paid') || modeLower === 'unpaid') {
      paymentNotPaid = Math.round((paymentNotPaid + amt) * 100) / 100;
    } else if (modeLower.includes('due')) {
      paymentDue = Math.round((paymentDue + amt) * 100) / 100;
    } else if (modeLower.includes('upi')) {
      paymentUpi = Math.round((paymentUpi + amt) * 100) / 100;
    } else if (modeLower.includes('card')) {
      paymentCard = Math.round((paymentCard + amt) * 100) / 100;
    } else {
      paymentOther = Math.round((paymentOther + amt) * 100) / 100;
    }
  }

  const totalGst = Math.round((cgst + sgst) * 100) / 100;

  const summaryData = {
    business_date: businessDate,
    successful_bills_count: successfulBillsCount,
    invoice_range: invoiceRange,
    sub_total: subTotal,
    discount,
    delivery_charges: deliveryCharges,
    container_charges: containerCharges,
    service_charges: serviceCharges,
    cgst,
    sgst,
    total_cgst: cgst,
    total_sgst: sgst,
    total_gst: totalGst,
    total_tax: totalGst,
    round_off: roundOff,
    waived_off: waivedOff,
    grand_total: grandTotal,
    net_sales: netSales,
    cancelled_bills_count: cancelledCount,
    cancelled_amount: cancelledAmount,
    complimentary_count: complimentaryCount,
    complimentary_amount: complimentaryAmount,
    sales_return_count: salesReturnCount,
    sales_return_amount: salesReturnAmount,
    avg_per_customer: avgPerCustomer,
    avg_per_bill: avgPerBill,
    tta_avg_mins: ttaAvgMins,
    payment_cash: paymentCash,
    payment_upi: paymentUpi,
    payment_card: paymentCard,
    payment_due: paymentDue,
    payment_lancho: paymentLancho,
    payment_not_paid: paymentNotPaid,
    payment_other: paymentOther,
    payment_breakdown: paymentModeBreakdown,
    order_type_breakdown: orderTypeBreakdown,
    payment_mode_breakdown: paymentModeBreakdown,
  };

  return {
    reportType: 'EXECUTIVE_SUMMARY',
    businessDate,
    fileChecksum,
    recordCount: 1,
    totalNetSales: Math.round(netSales * 100) / 100,
    totalGrossSales: Math.round(grandTotal * 100) / 100,
    metadata: { fileName, invoiceRange, successfulBillsCount },
    data: [summaryData],
  };
}

/**
 * 4. MENU MASTER EXPORT
 */
function parseMenuMasterReport(sheetRows: any[][], fileName: string, fileChecksum: string, headerIndex: number): ParseResult {
  const actualHeaderIndex = headerIndex >= 0 ? headerIndex : 0;
  const rawHeaders = sheetRows[actualHeaderIndex].map((h) => String(h || '').trim().toLowerCase());

  const col: Record<string, number> = {};
  rawHeaders.forEach((h, idx) => {
    if (h.includes('parent_category') || h === 'parent category') col.parentCategory = idx;
    if (h === 'category' || h.includes('sub_category')) col.category = idx;
    if (h === 'item' || h === 'item name' || h.includes('item_name')) col.name = idx;
    if (h === 'price' || h.includes('rate')) col.price = idx;
    if (h.includes('gst%') || h.includes('gst_percent') || h.includes('tax%')) col.gstPercent = idx;
    if (h.includes('description')) col.description = idx;
    if (h.includes('item_type') || h === 'type') col.itemType = idx;
  });

  const data: any[] = [];

  for (let i = actualHeaderIndex + 1; i < sheetRows.length; i++) {
    const row = sheetRows[i];
    if (!row || row.length === 0) continue;

    const name = String(row[col.name !== undefined ? col.name : 2] || '').trim();
    if (!name) continue;

    const category = col.category !== undefined ? String(row[col.category] || '').trim() : 'General';
    const rawParent = col.parentCategory !== undefined ? String(row[col.parentCategory] || '').trim() : '';
    const parentCategory = resolveParentCategory(category, rawParent);
    const normalizedName = normalizeItemName(name);
    const price = cleanNumericValue(row[col.price !== undefined ? col.price : 3]);
    const gstPercent = cleanNumericValue(row[col.gstPercent !== undefined ? col.gstPercent : 4]);
    const description = col.description !== undefined ? String(row[col.description] || '').trim() : null;
    const itemType = col.itemType !== undefined ? String(row[col.itemType] || '').trim() : null;

    data.push({
      name,
      normalized_name: normalizedName,
      parent_category: parentCategory || 'Uncategorized',
      category: category || 'General',
      price,
      gst_percent: gstPercent,
      description: description || null,
      item_type: itemType || null,
      is_active: true,
      updated_at: new Date().toISOString(),
    });
  }

  return {
    reportType: 'MENU_MASTER',
    businessDate: '',
    fileChecksum,
    recordCount: data.length,
    totalNetSales: 0,
    totalGrossSales: 0,
    metadata: { fileName },
    data,
  };
}

/**
 * 5. ITEM REPORT WITH CUSTOMER/ORDER DETAILS
 */
function parseItemOrderDetailsReport(
  sheetRows: any[][],
  fileName: string,
  fileChecksum: string
): ParseResult {
  let headerBusinessDate = '';
  let headerIndex = -1;

  // Scan top 15 rows for Date/Period and header row
  for (let i = 0; i < Math.min(15, sheetRows.length); i++) {
    const row = sheetRows[i].map((c) => String(c || '').trim());
    for (let c = 0; c < row.length; c++) {
      if (/(?:period|date)\s*:/i.test(row[c])) {
        const inlineVal = row[c].replace(/^(?:period|date)\s*:\s*/i, '').trim();
        const nextCell = row[c + 1] ? String(row[c + 1]).trim() : '';
        const candidate = nextCell || inlineVal;
        if (candidate) {
          const parts = candidate.split(/\s+to\s+|\s+[–—]\s+/i).map((p) => p.trim()).filter(Boolean);
          let parsed = '';
          if (parts[0]) {
            try {
              parsed = parsePetpoojaIstTimestamp(parts[0]).businessDate;
            } catch {
              parsed = normalizeDateStringToIso(parts[0]);
            }
          }
          if (!parsed) parsed = normalizeDateStringToIso(candidate);
          if (parsed) {
            headerBusinessDate = parsed;
            break;
          }
        }
      }
    }
    if (
      row.map((c) => c.toLowerCase()).includes('invoice no.') &&
      row.map((c) => c.toLowerCase()).includes('item name')
    ) {
      headerIndex = i;
    }
    if (headerBusinessDate && headerIndex !== -1) break;
  }

  if (headerIndex === -1) {
    for (let i = 0; i < Math.min(15, sheetRows.length); i++) {
      const lower = sheetRows[i].map((c) => String(c || '').trim().toLowerCase());
      if (lower.includes('invoice no.') && (lower.includes('item name') || lower.includes('item'))) {
        headerIndex = i;
        break;
      }
    }
  }

  if (headerIndex === -1) {
    throw new Error('Could not find header row (Invoice No. & Item Name) in Item Report With Customer/Order Details.');
  }

  const rawHeaders = sheetRows[headerIndex].map((h) => String(h || '').trim());
  const col: Record<string, number> = {};

  rawHeaders.forEach((h, idx) => {
    const clean = h.toLowerCase().trim();
    if (clean === 'date') col.date = idx;
    if (clean === 'timestamp') col.timestamp = idx;
    if (clean.includes('invoice no.')) col.invoiceNo = idx;
    if (clean.includes('payment type')) col.paymentType = idx;
    if (clean === 'order type' || (clean.startsWith('order type') && !clean.includes('sub'))) col.orderType = idx;
    if (clean === 'area') col.area = idx;
    if (clean === 'item name' || clean === 'item') col.itemName = idx;
    if (clean === 'price') col.price = idx;
    if (clean.startsWith('qty')) col.qty = idx;
    if (clean.includes('sub total')) col.subTotal = idx;
    if (clean.startsWith('discount')) col.discount = idx;
    if (clean === 'tax' || clean.includes('total tax')) col.tax = idx;
    if (clean.includes('final total') || clean.includes('grand total')) col.finalTotal = idx;
    if (clean === 'status') col.status = idx;
    if (clean.includes('table no')) col.tableNo = idx;
    if (clean.includes('server name') || clean === 'biller') col.serverName = idx;
    if (clean.includes('covers') || clean.includes('pax')) col.covers = idx;
    if (clean === 'variation') col.variation = idx;
    if (clean === 'category') col.category = idx;
    if (clean.includes('group name')) col.groupName = idx;
    if (clean === 'phone' || clean.includes('mobile')) col.phone = idx;
    if (clean === 'name' || clean === 'customer name') col.name = idx;
    if (clean.includes('assign to') || clean.includes('captain')) col.assignTo = idx;
  });

  const data: any[] = [];
  let totalNetSales = 0;
  let totalGrossSales = 0;

  for (let i = headerIndex + 1; i < sheetRows.length; i++) {
    const row = sheetRows[i];
    if (!row || row.length === 0) continue;

    const invoiceNo = String(row[col.invoiceNo !== undefined ? col.invoiceNo : 2] || '').trim();
    const itemName = String(row[col.itemName !== undefined ? col.itemName : 6] || '').trim();

    if (!invoiceNo || !itemName) continue;
    if (['total', 'grand total', 'sub total', 'min.', 'max.', 'avg.'].includes(invoiceNo.toLowerCase())) {
      continue;
    }

    const rawDateCell = col.date !== undefined ? String(row[col.date] || '').trim() : '';
    const rawTsCell = col.timestamp !== undefined ? String(row[col.timestamp] || '').trim() : '';
    let combinedTs = '';
    if (rawTsCell && parsePetpoojaDateOnly(rawTsCell)) {
      combinedTs = rawTsCell;
    } else if (rawDateCell && rawTsCell && /\d{1,2}:\d{2}/.test(rawTsCell)) {
      const dp = parsePetpoojaDateOnly(rawDateCell);
      combinedTs = dp ? `${dp} ${rawTsCell}` : rawDateCell;
    } else {
      combinedTs = rawTsCell || rawDateCell;
    }

    let rowBusinessDate = '';
    let hourOfDay = 12;
    let normalizedTs: string | null = rawTsCell || rawDateCell || null;

    if (combinedTs) {
      try {
        const parsedTs = parsePetpoojaIstTimestamp(combinedTs);
        rowBusinessDate = parsedTs.businessDate;
        hourOfDay = parsedTs.hasTime ? Math.floor(parsedTs.istMinutesOfDay / 60) : 12;
        normalizedTs = parsedTs.hasTime ? parsedTs.istIso : (rawTsCell || rawDateCell || null);
      } catch {
        rowBusinessDate = normalizeDateStringToIso(combinedTs);
        const timeMatch = combinedTs.match(/(\d{1,2}):(\d{2})/);
        if (timeMatch) {
          hourOfDay = parseInt(timeMatch[1], 10);
        }
      }
    }
    if (!rowBusinessDate) {
      rowBusinessDate = headerBusinessDate;
    }

    const unitPrice = cleanNumericValue(row[col.price]);
    const quantity = cleanNumericValue(row[col.qty]) || 1;
    const subtotal = cleanNumericValue(row[col.subTotal]);
    const discountAmount = cleanNumericValue(row[col.discount]);
    const taxAmount = cleanNumericValue(row[col.tax]);
    const finalTotal = cleanNumericValue(row[col.finalTotal]);
    const netSales = Math.round((subtotal - discountAmount) * 100) / 100;

    const status = String(row[col.status !== undefined ? col.status : 13] || 'Success').trim();
    const paymentType = String(row[col.paymentType !== undefined ? col.paymentType : 3] || 'Cash').trim();
    const orderType = String(row[col.orderType !== undefined ? col.orderType : 4] || 'Dine In').trim();
    const area = col.area !== undefined ? String(row[col.area] || '').trim() || null : null;
    const tableNo = col.tableNo !== undefined ? String(row[col.tableNo] || '').trim() || null : null;
    const serverName = col.serverName !== undefined ? String(row[col.serverName] || '').trim() || null : null;
    const assignTo = col.assignTo !== undefined ? String(row[col.assignTo] || '').trim() || null : null;
    const captainName = assignTo || serverName || null;
    const covers = col.covers !== undefined ? parseInt(String(row[col.covers] || '1'), 10) || 1 : 1;
    const variation = col.variation !== undefined ? String(row[col.variation] || '').trim() || null : null;
    const rawCategory = col.category !== undefined ? String(row[col.category] || '').trim() || 'General' : 'General';
    const rawGroupName = col.groupName !== undefined ? String(row[col.groupName] || '').trim() || null : null;
    const phone = col.phone !== undefined ? String(row[col.phone] || '').trim() || null : null;
    const customerName = col.name !== undefined ? String(row[col.name] || '').trim() || null : null;

    if (status === 'Success') {
      totalNetSales += netSales;
      totalGrossSales += finalTotal;
    }

    data.push({
      business_date: rowBusinessDate,
      order_timestamp: normalizedTs,
      hour_of_day: hourOfDay,
      invoice_no: invoiceNo,
      payment_type: paymentType,
      order_type: orderType,
      area,
      table_no: tableNo,
      server_name: serverName,
      captain_name: captainName,
      covers,
      item_name: itemName,
      variation,
      raw_category: rawCategory,
      raw_group_name: rawGroupName,
      unit_price: Math.round(unitPrice * 100) / 100,
      quantity: Math.round(quantity * 100) / 100,
      subtotal: Math.round(subtotal * 100) / 100,
      discount_amount: Math.round(discountAmount * 100) / 100,
      tax_amount: Math.round(taxAmount * 100) / 100,
      net_sales: netSales,
      final_total: Math.round(finalTotal * 100) / 100,
      status,
      customer_phone: phone,
      customer_name: customerName,
    });
  }

  const businessDates = Array.from(new Set(data.map((d) => d.business_date).filter(Boolean))).sort();
  const businessDate = businessDates[0] || headerBusinessDate;

  if (!businessDate) {
    throw new Error(`Unable to extract report/business date from inside Item Report With Customer/Order Details (${fileName}).`);
  }

  return {
    reportType: 'ITEM_ORDER_DETAILS',
    businessDate,
    businessDates,
    isMultiDay: businessDates.length > 1,
    fileChecksum,
    recordCount: data.length,
    totalNetSales: Math.round(totalNetSales * 100) / 100,
    totalGrossSales: Math.round(totalGrossSales * 100) / 100,
    metadata: {
      fileName,
      totalRows: data.length,
      successRows: data.filter((d) => d.status === 'Success').length,
      invoicesCount: new Set(data.map((d) => d.invoice_no)).size,
      businessDates,
      isMultiDay: businessDates.length > 1,
    },
    data,
  };
}
