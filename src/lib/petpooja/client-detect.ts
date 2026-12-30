import * as XLSX from 'xlsx';
import type { MultidayReportType, PetpoojaReportType } from '@/lib/types/sales';

export type DetectedPetpoojaReportType =
  | PetpoojaReportType
  | MultidayReportType
  | 'ATTENDANCE_MASTER'
  | 'DAILY_PUNCH_REPORT'
  | 'PAYTM_TRANSACTIONS'
  | 'UNKNOWN';

export type DetectedUploadRouteCategory =
  | 'sales'
  | 'attendance'
  | 'multiday'
  | 'menu'
  | 'paytm'
  | 'unknown';

export interface ClientFileDetection {
  reportType: DetectedPetpoojaReportType;
  category: DetectedUploadRouteCategory;
}

export function getUploadCategoryForReportType(
  reportType: DetectedPetpoojaReportType
): DetectedUploadRouteCategory {
  switch (reportType) {
    case 'PAYTM_TRANSACTIONS':
      return 'paytm';
    case 'ATTENDANCE_MASTER':
    case 'DAILY_PUNCH_REPORT':
      return 'attendance';
    case 'COMPLIMENTARY_ORDERS':
    case 'DISCOUNTED_ORDERS':
    case 'DUE_PAYMENTS':
    case 'ORDER_PRINT_COUNTS':
    case 'ORDER_AUDIT_ITEMWISE':
      return 'multiday';
    case 'MENU_MASTER':
      return 'menu';
    case 'ITEM_ORDER_DETAILS':
    case 'ORDERS_MASTER':
    case 'EXECUTIVE_SUMMARY':
    case 'KOT_ITEMWISE':
    case 'HOURLY_ITEM_SALES':
      return 'sales';
    default:
      return 'unknown';
  }
}

export function detectPetpoojaBufferType(buffer: ArrayBuffer | Uint8Array): ClientFileDetection {
  try {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const workbook = XLSX.read(bytes, {
      type: 'array',
      sheetRows: 25,
      raw: false,
      cellDates: false,
    });

    if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
      return { reportType: 'UNKNOWN', category: 'unknown' };
    }

    const sheetRows: any[][] = [];
    for (const sheetName of workbook.SheetNames) {
      const ws = workbook.Sheets[sheetName];
      if (!ws) continue;
      const rows: any[][] = XLSX.utils.sheet_to_json(ws, {
        header: 1,
        defval: '',
        blankrows: false,
      });
      if (rows && rows.length > 0) {
        sheetRows.push(...rows.slice(0, 25));
      }
    }

    if (sheetRows.length === 0) {
      return { reportType: 'UNKNOWN', category: 'unknown' };
    }

    // 0. Check Paytm Transactions CSV minimal header signature FIRST (case-insensitive trimmed)
    for (let i = 0; i < Math.min(5, sheetRows.length); i++) {
      const normalizedHeaders = new Set(
        sheetRows[i].map((c) =>
          String(c || '')
            .replace(/^["'\s]+|["'\s]+$/g, '')
            .toLowerCase()
        )
      );
      if (
        normalizedHeaders.has('transaction_id') &&
        normalizedHeaders.has('transaction_date') &&
        normalizedHeaders.has('pos_id') &&
        normalizedHeaders.has('payment_mode') &&
        normalizedHeaders.has('amount')
      ) {
        return { reportType: 'PAYTM_TRANSACTIONS', category: 'paytm' };
      }
    }

    // 1. Check banner/title rows first
    for (let i = 0; i < Math.min(25, sheetRows.length); i++) {
      const rowText = sheetRows[i].map((c) => String(c || '').trim()).join(' ');
      if (/Complimentary Orders Summary/i.test(rowText)) {
        return { reportType: 'COMPLIMENTARY_ORDERS', category: 'multiday' };
      }
      if (/Discounted Orders Summary/i.test(rowText)) {
        return { reportType: 'DISCOUNTED_ORDERS', category: 'multiday' };
      }
      if (/Due Payment Report/i.test(rowText)) {
        return { reportType: 'DUE_PAYMENTS', category: 'multiday' };
      }
      if (/Order Print Count Report/i.test(rowText)) {
        return { reportType: 'ORDER_PRINT_COUNTS', category: 'multiday' };
      }
      if (/Order Audit:\s*Item Wise/i.test(rowText) || /Order Audit/i.test(rowText)) {
        return { reportType: 'ORDER_AUDIT_ITEMWISE', category: 'multiday' };
      }
      if (/Item Sale Report:\s*Hourly Wise/i.test(rowText) || /Hourly Wise/i.test(rowText)) {
        return { reportType: 'HOURLY_ITEM_SALES', category: 'sales' };
      }
      if (/KOT Itemwise Process Time Report/i.test(rowText) || /KOT Itemwise/i.test(rowText)) {
        return { reportType: 'KOT_ITEMWISE', category: 'sales' };
      }
      if (/Orders:\s*Master Report/i.test(rowText) || /Orders Master/i.test(rowText)) {
        return { reportType: 'ORDERS_MASTER', category: 'sales' };
      }
      if (
        /Executive Sales Report Summary/i.test(rowText) ||
        /Billing \(Success\)/i.test(rowText) ||
        /Success Orders/i.test(rowText)
      ) {
        return { reportType: 'EXECUTIVE_SUMMARY', category: 'sales' };
      }
      if (
        /Item Report With Customer\/Order Details/i.test(rowText) ||
        /Customer\/Order Details/i.test(rowText)
      ) {
        return { reportType: 'ITEM_ORDER_DETAILS', category: 'sales' };
      }
      if (/Parent_Category/i.test(rowText) && /GST%/i.test(rowText)) {
        return { reportType: 'MENU_MASTER', category: 'menu' };
      }
    }

    // 2. Attendance sheet name or header detection (evaluate DAILY_PUNCH_REPORT BEFORE ATTENDANCE_MASTER)
    const hasDailyPunchSheet = workbook.SheetNames.some((n) => /daily\s*punch/i.test(n));
    const hasAttendanceSheet = workbook.SheetNames.some((n) => /attendance/i.test(n));
    for (let i = 0; i < Math.min(20, sheetRows.length); i++) {
      const lower = sheetRows[i].map((c) => String(c || '').trim().toLowerCase());

      // Daily Punch Report matrix: Employee ID + Employee Name + DD-MM-YYYY dynamic date columns (no ^date$/^status$ single columns)
      const hasEmpId = lower.some((c) => /employee\s*(?:id|code|no)/i.test(c));
      const hasEmpName = lower.some((c) => /employee\s*name/i.test(c) || /^name$/i.test(c));
      const hasAttDate = lower.some((c) => /^date$/i.test(c) || /attendance\s*date/i.test(c));
      const hasStatusCol = lower.some((c) => /^status$/i.test(c));
      const hasDateMatrixCols = lower.some((c) => /\b\d{1,2}[-/]\d{1,2}[-/]\d{4}\b/.test(c));
      if (hasEmpId && (hasDailyPunchSheet || (hasEmpName && hasDateMatrixCols && !hasAttDate && !hasStatusCol))) {
        return { reportType: 'DAILY_PUNCH_REPORT', category: 'attendance' };
      }

      // Attendance Master headers
      const hasPunch = lower.some((c) => /punch/i.test(c));
      if (hasEmpId && (hasAttDate || hasPunch || hasAttendanceSheet)) {
        return { reportType: 'ATTENDANCE_MASTER', category: 'attendance' };
      }

      // Multi-day audit headers
      if (lower.includes('created date') && lower.includes('order no.') && lower.includes('gstin')) {
        return { reportType: 'COMPLIMENTARY_ORDERS', category: 'multiday' };
      }
      if (lower.includes('created date') && lower.includes('order no.') && lower.includes('biller name')) {
        return { reportType: 'DISCOUNTED_ORDERS', category: 'multiday' };
      }
      if (lower.includes('invoice no.') && lower.includes('remaining amount') && lower.includes('settled by')) {
        return { reportType: 'DUE_PAYMENTS', category: 'multiday' };
      }
      if (lower.includes('invoice no.') && lower.includes('no. of prints') && lower.includes('print timing')) {
        return { reportType: 'ORDER_PRINT_COUNTS', category: 'multiday' };
      }
      if (lower.includes('invoice no.') && lower.includes('item modified date') && lower.includes('when')) {
        return { reportType: 'ORDER_AUDIT_ITEMWISE', category: 'multiday' };
      }

      // Daily sales headers
      if (
        lower.includes('kot id') &&
        (lower.includes('item name') || lower.includes('item')) &&
        lower.includes('punch time')
      ) {
        return { reportType: 'KOT_ITEMWISE', category: 'sales' };
      }
      if (
        (lower.includes('item name') || lower.includes('item')) &&
        lower.includes('invoice no.') &&
        (lower.includes('sub total') || lower.includes('price') || lower.includes('final total'))
      ) {
        return { reportType: 'ITEM_ORDER_DETAILS', category: 'sales' };
      }
      if (lower.includes('hour') && lower.includes('item') && lower.some((c) => c.includes('net sales'))) {
        return { reportType: 'HOURLY_ITEM_SALES', category: 'sales' };
      }
      if (lower.includes('invoice no.') || (lower.includes('biller') && lower.includes('kot no.'))) {
        return { reportType: 'ORDERS_MASTER', category: 'sales' };
      }
      if (
        lower.includes('billing (success)') ||
        lower.includes('success orders') ||
        lower.includes('executive sales report summary') ||
        lower.some((c) => c.includes('executive sales') || c.includes('success orders'))
      ) {
        return { reportType: 'EXECUTIVE_SUMMARY', category: 'sales' };
      }
      if (lower.includes('parent_category') || (lower.includes('category') && lower.includes('price'))) {
        return { reportType: 'MENU_MASTER', category: 'menu' };
      }
    }

    return { reportType: 'UNKNOWN', category: 'unknown' };
  } catch {
    return { reportType: 'UNKNOWN', category: 'unknown' };
  }
}

export async function detectPetpoojaFileType(file: File): Promise<ClientFileDetection> {
  try {
    const ab = await file.arrayBuffer();
    return detectPetpoojaBufferType(ab);
  } catch {
    return { reportType: 'UNKNOWN', category: 'unknown' };
  }
}
