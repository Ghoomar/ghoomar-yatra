import * as XLSX from 'xlsx';
import { parsePetpoojaIstTimestamp, parsePetpoojaDateOnly } from '../petpooja/business-date';

export type PaytmTransactionType = 'ACQUIRING' | 'REFUND' | 'REVERSAL';
export type PaytmModeGroup = 'UPI' | 'Card';

export interface PaytmSettlementEntryInput {
  payout_id: string;
  utr_no: string;
  payout_date: string;
  settled_at: string;
  settled_amount: number;
}

export interface ParsedPaytmTransaction {
  transaction_id: string;
  transaction_type: PaytmTransactionType;
  order_id: string | null;
  reference_transaction_id: string | null;
  transaction_at: string;
  business_date: string;
  original_business_date: string | null;
  status: string;
  pos_id: string;
  request_type: string | null;
  payment_mode: string;
  mode_group: PaytmModeGroup;
  card_scheme: string | null;
  issuing_bank: string | null;
  bank_gateway: string | null;
  card_last4: string | null;
  auth_code: string | null;
  rrn: string | null;
  customer_vpa: string | null;
  fee_factor: string | null;
  additional_comments: string | null;
  amount: number;
  commission: number;
  gst_on_fee: number;
  expected_net_amount: number;
  settled_amount: number;
  settled_at: string | null;
  is_settled: boolean;
  settlementEntry: PaytmSettlementEntryInput | null;
}

export interface PaytmParseResult {
  reportType: 'PAYTM_TRANSACTIONS';
  fileName: string;
  totalRows: number;
  importedCount: number;
  skippedCount: number;
  skippedByStatus: Record<string, number>;
  businessDates: string[];
  transactions: ParsedPaytmTransaction[];
}

export interface CandidateSalesOrder {
  id: string;
  invoice_no: string;
  grand_total: number | string;
  order_timestamp: string;
  status?: string | null;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * Strips leading/trailing whitespace, double quotes, and single quotes from Paytm CSV cells.
 * Example: `"'20261201110850000334328049366155916'"` -> `"20261201110850000334328049366155916"`
 */
export function stripPaytmQuotes(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  let s = String(raw).replace(/^\uFEFF/, '').trim();
  while (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
  ) {
    s = s.slice(1, -1).trim();
  }
  // Handle single leading/trailing stray quote left after CSV unquoting e.g. `'20261201...`
  s = s.replace(/^['"]+|['"]+$/g, '').trim();
  return s;
}

function parseNumeric(raw: unknown): number {
  const cleaned = stripPaytmQuotes(raw).replace(/[₹,\s]/g, '');
  if (!cleaned) return 0;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

/**
 * Minimal required header signature (case-insensitive trimmed) to detect Paytm CSVs.
 */
export function isPaytmTransactionsHeader(headers: unknown[]): boolean {
  const set = new Set(
    headers.map((h) => stripPaytmQuotes(h).toLowerCase()).filter(Boolean)
  );
  return (
    set.has('transaction_id') &&
    set.has('transaction_date') &&
    set.has('pos_id') &&
    set.has('payment_mode') &&
    set.has('amount')
  );
}

/**
 * Strictly derives mode_group from Payment_Mode (NEVER from POS_ID).
 */
export function derivePaytmModeGroup(paymentMode: string): PaytmModeGroup {
  const norm = paymentMode.trim().toUpperCase();
  return norm === 'CREDIT_CARD' || norm === 'DEBIT_CARD' ? 'Card' : 'UPI';
}

/**
 * Proper RFC-4180 CSV parser preserving 35-digit IDs verbatim as strings.
 */
export function parseCsvToRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  row.push(field);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

function normalizeTransactionType(raw: string): PaytmTransactionType | null {
  const upper = raw.trim().toUpperCase();
  if (!upper || upper === 'ACQUIRING' || upper === 'PAYMENT' || upper === 'SALE') return 'ACQUIRING';
  if (upper.includes('REFUND')) return 'REFUND';
  if (upper.includes('REVERSAL')) return 'REVERSAL';
  return null;
}

function parseRowsToPaytmResult(rows: unknown[][], fileName: string): PaytmParseResult {
  if (!rows || rows.length === 0) {
    throw new Error('The uploaded Paytm file is empty.');
  }

  let headerIdx = -1;
  for (let i = 0; i < Math.min(10, rows.length); i++) {
    if (isPaytmTransactionsHeader(rows[i])) {
      headerIdx = i;
      break;
    }
  }

  if (headerIdx === -1) {
    throw new Error(
      'Unsupported Paytm CSV format. Expected headers: Transaction_ID, Transaction_Date, POS_ID, Payment_Mode, Amount.'
    );
  }

  const headerMap = new Map<string, number>();
  rows[headerIdx].forEach((h, idx) => {
    const key = stripPaytmQuotes(h).toLowerCase();
    if (key && !headerMap.has(key)) {
      headerMap.set(key, idx);
    }
  });

  const getCell = (row: unknown[], colName: string): string => {
    const idx = headerMap.get(colName);
    if (idx === undefined || idx >= row.length) return '';
    return stripPaytmQuotes(row[idx]);
  };

  const transactions: ParsedPaytmTransaction[] = [];
  const skippedByStatus: Record<string, number> = {};
  let totalRows = 0;
  let skippedCount = 0;

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row.length === 0) continue;

    const txnId = getCell(row, 'transaction_id');
    const rawDate = getCell(row, 'transaction_date');
    if (!txnId || !rawDate) continue;

    totalRows += 1;

    const rawStatus = getCell(row, 'status') || 'SUCCESS';
    const status = rawStatus.toUpperCase();
    if (status !== 'SUCCESS') {
      skippedCount += 1;
      skippedByStatus[status] = (skippedByStatus[status] || 0) + 1;
      continue;
    }

    const rawType = getCell(row, 'transaction_type') || 'ACQUIRING';
    const txnType = normalizeTransactionType(rawType);
    if (!txnType) {
      skippedCount += 1;
      const bucket = `TYPE_${rawType.toUpperCase() || 'UNKNOWN'}`;
      skippedByStatus[bucket] = (skippedByStatus[bucket] || 0) + 1;
      continue;
    }

    let parsedTs;
    try {
      parsedTs = parsePetpoojaIstTimestamp(rawDate);
    } catch {
      skippedCount += 1;
      skippedByStatus.INVALID_DATE = (skippedByStatus.INVALID_DATE || 0) + 1;
      continue;
    }

    const posId = getCell(row, 'pos_id') || 'UNKNOWN';
    const paymentMode = (getCell(row, 'payment_mode') || 'UPI').toUpperCase();
    const modeGroup = derivePaytmModeGroup(paymentMode);

    const sign = txnType === 'ACQUIRING' ? 1 : -1;
    const absAmount = Math.abs(parseNumeric(getCell(row, 'amount')));
    const absCommission = Math.abs(parseNumeric(getCell(row, 'commission')));
    const absGst = Math.abs(parseNumeric(getCell(row, 'gst')));

    const amount = round2(sign * absAmount);
    const commission = round2(sign * absCommission);
    const gstOnFee = round2(sign * absGst);
    const expectedNetAmount = round2(amount - (commission + gstOnFee));

    const payoutId = getCell(row, 'payout_id') || null;
    const utrNo = getCell(row, 'utr_no.') || getCell(row, 'utr_no') || null;
    const rawSettledDate = getCell(row, 'settled_date');
    const rawPayoutDate = getCell(row, 'payout_date');
    const rawSettledAmt = parseNumeric(getCell(row, 'settled_amount'));

    let settledAt: string | null = null;
    let settlementEntry: PaytmSettlementEntryInput | null = null;

    if (rawSettledDate) {
      try {
        const parsedSettled = parsePetpoojaIstTimestamp(rawSettledDate);
        settledAt = parsedSettled.isoUtc;
        if (payoutId && utrNo) {
          const payoutDate =
            parsePetpoojaDateOnly(rawPayoutDate) || parsedSettled.istDate;
          settlementEntry = {
            payout_id: payoutId,
            utr_no: utrNo,
            payout_date: payoutDate,
            settled_at: settledAt,
            settled_amount: round2(sign * Math.abs(rawSettledAmt)),
          };
        }
      } catch {
        settledAt = null;
        settlementEntry = null;
      }
    }

    const isSettled = Boolean(settlementEntry && settledAt);
    const settledAmount = settlementEntry ? settlementEntry.settled_amount : 0;

    // Intentionally NEVER reads or stores UDF2 cardholder names.
    transactions.push({
      transaction_id: txnId,
      transaction_type: txnType,
      order_id: getCell(row, 'order_id') || null,
      reference_transaction_id: getCell(row, 'reference_transaction_id') || null,
      transaction_at: parsedTs.isoUtc,
      business_date: parsedTs.businessDate,
      original_business_date: null,
      status: 'SUCCESS',
      pos_id: posId,
      request_type: getCell(row, 'request_type') || null,
      payment_mode: paymentMode,
      mode_group: modeGroup,
      card_scheme: getCell(row, 'card_scheme').toUpperCase() || null,
      issuing_bank: getCell(row, 'issuing_bank').toUpperCase() || null,
      bank_gateway: getCell(row, 'bank/gateway').toUpperCase() || null,
      card_last4: getCell(row, 'credit/debit_card_last_4_digits') || null,
      auth_code: getCell(row, 'auth_code') || null,
      rrn: getCell(row, 'rrn') || null,
      customer_vpa: getCell(row, 'customer_vpa') || null,
      fee_factor: getCell(row, 'fee_factor') || null,
      additional_comments: getCell(row, 'additionalcomments') || null,
      amount,
      commission,
      gst_on_fee: gstOnFee,
      expected_net_amount: expectedNetAmount,
      settled_amount: settledAmount,
      settled_at: isSettled ? settledAt : null,
      is_settled: isSettled,
      settlementEntry,
    });
  }

  const businessDates = Array.from(
    new Set(transactions.map((t) => t.business_date))
  ).sort();

  return {
    reportType: 'PAYTM_TRANSACTIONS',
    fileName,
    totalRows,
    importedCount: transactions.length,
    skippedCount,
    skippedByStatus,
    businessDates,
    transactions,
  };
}

export function parsePaytmCsvText(csvText: string, fileName: string = 'paytm.csv'): PaytmParseResult {
  const rows = parseCsvToRows(csvText);
  return parseRowsToPaytmResult(rows, fileName);
}

export function parsePaytmBuffer(buffer: Buffer | Uint8Array, fileName: string): PaytmParseResult {
  const lowerName = fileName.toLowerCase();
  if (lowerName.endsWith('.csv') || lowerName.endsWith('.txt')) {
    const text = Buffer.from(buffer).toString('utf8');
    return parsePaytmCsvText(text, fileName);
  }

  // Fallback for .xlsx / .xls exports
  const wb = XLSX.read(buffer, { type: 'buffer', raw: false, cellDates: false });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows: unknown[][] = ws
    ? XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: false })
    : [];
  return parseRowsToPaytmResult(rows, fileName);
}

/**
 * Conservative 1-to-1 bill match for ACQUIRING transactions:
 * Returns a sales order ONLY when strictly 1 Success order matches amount (±₹1)
 * and timestamp (±45 minutes). Otherwise returns null (leaves unresolved).
 */
export function findUniqueExactBillMatch(
  txn: { transaction_at: string; amount: number; transaction_type: PaytmTransactionType },
  dayOrders: CandidateSalesOrder[],
  toleranceRs: number = 1,
  windowMinutes: number = 45
): CandidateSalesOrder | null {
  if (txn.transaction_type !== 'ACQUIRING') return null;
  const txnAmt = Math.abs(Number(txn.amount) || 0);
  const txnMs = Date.parse(txn.transaction_at);
  if (!Number.isFinite(txnMs) || txnAmt <= 0) return null;

  const maxDiffMs = windowMinutes * 60 * 1000;
  const matches = dayOrders.filter((o) => {
    if (o.status && o.status !== 'Success') return false;
    const grand = Number(o.grand_total) || 0;
    if (Math.abs(grand - txnAmt) > toleranceRs + 0.001) return false;
    const ordMs = Date.parse(o.order_timestamp);
    if (!Number.isFinite(ordMs)) return false;
    return Math.abs(ordMs - txnMs) <= maxDiffMs;
  });

  return matches.length === 1 ? matches[0] : null;
}
