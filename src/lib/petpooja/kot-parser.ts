import * as XLSX from 'xlsx';
import crypto from 'crypto';
import {
  parsePetpoojaDateOnly,
  parsePetpoojaIstTimestamp,
} from './business-date';

export interface ParsedKotItem {
  business_date: string;
  kot_id: string;
  order_type: string | null;
  table_no: string | null;
  server_name: string | null;
  item_name: string;
  qty: number;
  price: number;
  item_status: 'Success' | 'Cancelled';
  punch_time: string;
  prepared_time: string | null;
  prep_time_mins: number | null;
  line_index: number;
}

export interface KotParseResult {
  reportType: 'KOT_ITEMWISE';
  businessDate: string;
  businessDates: string[];
  isMultiDay: boolean;
  fileChecksum: string;
  recordCount: number;
  totalNetSales: number;
  totalGrossSales: number;
  metadata: {
    fileName: string;
    uniqueKots: number;
    successCount: number;
    cancelledCount: number;
    businessDates: string[];
    isMultiDay: boolean;
  };
  data: ParsedKotItem[];
}

function cleanNum(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (val === null || val === undefined) return 0;
  const cleaned = String(val)
    .replace(/&#\d+;/g, '')
    .replace(/&[a-zA-Z]+;/g, '')
    .replace(/[₹,$\s]/g, '')
    .trim();
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function extractHeaderBusinessDate(sheetRows: any[][]): string {
  for (let i = 0; i < Math.min(12, sheetRows.length); i++) {
    const row = sheetRows[i].map((c) => String(c || '').trim());
    for (let c = 0; c < row.length; c++) {
      if (/^(?:date|period)\s*:?/i.test(row[c])) {
        const inline = row[c].replace(/^(?:date|period)\s*:\s*/i, '').trim();
        const nextCell = row[c + 1] ? String(row[c + 1]).trim() : '';
        const candidate = nextCell || inline;
        if (!candidate) continue;

        // Example: "2026-11-26 02:30:00 to 2026-11-27 02:30:00"
        const parts = candidate.split(/\s+to\s+/i).map((p) => p.trim()).filter(Boolean);
        if (parts.length >= 1) {
          const startDate = parsePetpoojaDateOnly(parts[0]);
          if (startDate) {
            // If start has time >= 02:30 (or 02:30:00), businessDate is startDate
            try {
              return parsePetpoojaIstTimestamp(parts[0]).businessDate;
            } catch {
              return startDate;
            }
          }
        }
      }
    }
  }
  return '';
}

export function parseKotItemwiseSheetRows(
  sheetRows: any[][],
  fileName: string,
  fileChecksum: string
): KotParseResult {
  if (!sheetRows || sheetRows.length === 0) {
    throw new Error('The uploaded KOT Itemwise file is empty.');
  }

  let headerIndex = -1;
  for (let i = 0; i < Math.min(20, sheetRows.length); i++) {
    const lower = sheetRows[i].map((c) => String(c || '').trim().toLowerCase());
    if (lower.includes('kot id') && (lower.includes('item name') || lower.includes('item')) && lower.includes('punch time')) {
      headerIndex = i;
      break;
    }
  }

  if (headerIndex === -1) {
    throw new Error('Could not locate KOT Itemwise header row (KOT ID, Item Name, Punch Time).');
  }

  const rawHeaders = sheetRows[headerIndex].map((h) => String(h || '').trim());
  const col: Record<string, number> = {};
  rawHeaders.forEach((h, idx) => {
    const clean = h.toLowerCase().trim();
    if (clean === 'kot id' || clean === 'kot_id') col.kotId = idx;
    if (clean === 'order type' || clean === 'order_type') col.orderType = idx;
    if (clean.includes('table no') || clean === 'table_no') col.tableNo = idx;
    if (clean.includes('server name') || clean === 'server_name') col.serverName = idx;
    if (clean === 'item name' || clean === 'item_name' || clean === 'item') col.itemName = idx;
    if (clean === 'qty' || clean === 'quantity') col.qty = idx;
    if (clean === 'price') col.price = idx;
    if (clean === 'item status' || clean === 'item_status') col.itemStatus = idx;
    if (clean === 'punch time' || clean === 'punch_time') col.punchTime = idx;
    if (clean === 'prepared time' || clean === 'prepared_time') col.preparedTime = idx;
    if (clean.includes('preparation time') || clean.includes('prep_time')) col.prepTimeMins = idx;
  });

  const headerBusinessDate = extractHeaderBusinessDate(sheetRows);

  const parsedRows: Omit<ParsedKotItem, 'line_index'>[] = [];
  const derivedDates = new Set<string>();

  for (let i = headerIndex + 1; i < sheetRows.length; i++) {
    const row = sheetRows[i];
    if (!row || row.length === 0) continue;

    const kotIdRaw = String(row[col.kotId ?? 0] ?? '').trim();
    const itemName = String(row[col.itemName ?? 4] ?? '').trim();
    if (!kotIdRaw || !itemName) continue;
    const kotIdLower = kotIdRaw.toLowerCase();
    if (
      ['total', 'grand total', 'sub total', 'min.', 'max.', 'avg.'].includes(kotIdLower) ||
      kotIdLower.startsWith('name:') ||
      kotIdLower.startsWith('restaurant')
    ) {
      continue;
    }

    const punchRaw = row[col.punchTime ?? 8];
    const punchParsed = parsePetpoojaIstTimestamp(punchRaw);
    const rowBusinessDate = punchParsed.businessDate || headerBusinessDate;
    derivedDates.add(rowBusinessDate);

    const preparedRaw = col.preparedTime !== undefined ? row[col.preparedTime] : null;
    let preparedIso: string | null = null;
    if (preparedRaw !== null && preparedRaw !== undefined && String(preparedRaw).trim() !== '') {
      try {
        preparedIso = parsePetpoojaIstTimestamp(preparedRaw).isoUtc;
      } catch {
        preparedIso = null;
      }
    }

    const rawStatus = String(row[col.itemStatus ?? 7] ?? 'Success').trim();
    const itemStatus: 'Success' | 'Cancelled' = /cancel/i.test(rawStatus) ? 'Cancelled' : 'Success';

    const qty = Math.round((cleanNum(row[col.qty ?? 5]) || 1) * 100) / 100;
    const price = Math.round(cleanNum(row[col.price ?? 6]) * 100) / 100;

    let prepTimeMins: number | null = null;
    if (col.prepTimeMins !== undefined && row[col.prepTimeMins] !== '' && row[col.prepTimeMins] !== null && row[col.prepTimeMins] !== undefined) {
      prepTimeMins = Math.round(cleanNum(row[col.prepTimeMins]) * 100) / 100;
    } else if (preparedIso) {
      const diffMins = (new Date(preparedIso).getTime() - new Date(punchParsed.isoUtc).getTime()) / 60000;
      if (Number.isFinite(diffMins) && diffMins >= 0) {
        prepTimeMins = Math.round(diffMins * 100) / 100;
      }
    }

    const orderTypeRaw = col.orderType !== undefined ? String(row[col.orderType] ?? '').trim() : '';
    const tableNoRaw = col.tableNo !== undefined ? String(row[col.tableNo] ?? '').trim() : '';
    const serverNameRaw = col.serverName !== undefined ? String(row[col.serverName] ?? '').trim() : '';

    parsedRows.push({
      business_date: rowBusinessDate,
      kot_id: kotIdRaw,
      order_type: orderTypeRaw || null,
      table_no: tableNoRaw || null,
      server_name: serverNameRaw || null,
      item_name: itemName,
      qty,
      price,
      item_status: itemStatus,
      punch_time: punchParsed.isoUtc,
      prepared_time: preparedIso,
      prep_time_mins: prepTimeMins,
    });
  }

  const businessDates = Array.from(derivedDates).filter(Boolean).sort();
  const resolvedBusinessDate = businessDates[0] || headerBusinessDate;

  if (!resolvedBusinessDate || parsedRows.length === 0) {
    throw new Error(`Unable to determine business date or rows from KOT Itemwise report (${fileName}).`);
  }

  // Guardrail 3: assign deterministic line_index within each natural key group per business_date
  // matching uq_sales_kot_items_natural: (business_date, kot_id, item_name, punch_time, item_status, line_index)
  const groupCounter = new Map<string, number>();
  const data: ParsedKotItem[] = parsedRows.map((row) => {
    const bDate = row.business_date;
    const key = `${bDate}__${row.kot_id}__${row.item_name}__${row.punch_time}__${row.item_status}`;
    const lineIndex = groupCounter.get(key) ?? 0;
    groupCounter.set(key, lineIndex + 1);
    return {
      ...row,
      business_date: bDate,
      line_index: lineIndex,
    };
  });

  const uniqueKots = new Set(data.map((d) => d.kot_id)).size;
  const successRows = data.filter((d) => d.item_status === 'Success');
  const cancelledRows = data.filter((d) => d.item_status === 'Cancelled');
  const totalGrossSales = Math.round(
    successRows.reduce((acc, r) => acc + r.qty * r.price, 0) * 100
  ) / 100;

  return {
    reportType: 'KOT_ITEMWISE',
    businessDate: resolvedBusinessDate,
    businessDates,
    isMultiDay: businessDates.length > 1,
    fileChecksum,
    recordCount: data.length,
    totalNetSales: totalGrossSales,
    totalGrossSales,
    metadata: {
      fileName,
      uniqueKots,
      successCount: successRows.length,
      cancelledCount: cancelledRows.length,
      businessDates,
      isMultiDay: businessDates.length > 1,
    },
    data,
  };
}

export function parseKotItemwiseBuffer(buffer: Buffer, fileName: string): KotParseResult {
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
  return parseKotItemwiseSheetRows(sheetRows, fileName, fileChecksum);
}
