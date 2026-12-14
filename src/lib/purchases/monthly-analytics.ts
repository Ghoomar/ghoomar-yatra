export const PURCHASE_CLASSIFICATIONS = [
  'Dairy',
  'Mandi',
  'Grocery',
  'Housekeeping',
  'Mineral Water',
  'Gas',
  'Koyla',
  'Other',
] as const;

export type PurchaseClassification = (typeof PURCHASE_CLASSIFICATIONS)[number];

export interface MonthlyPurchaseHeaderInput {
  id: string;
  vendor_id: string | null;
  vendor_name: string | null;
  vendor_name_hi?: string | null;
  vendor_code?: string | null;
  purchase_date: string;
  total_amount: number | string | null;
  net_amount: number | string | null;
  allocated_amount?: number | string | null;
}

export interface PurchaseLineClassificationInput {
  purchase_id: string;
  total_amount: number | string | null;
  accounting_classification?: string | null;
}

export interface MonthlyPurchaseSummary {
  monthKey: string;
  totalPurchase: number;
  totalPaid: number;
  outstanding: number;
  invoiceCount: number;
  paymentsRecordedInMonth: number;
}

export interface DailyClassificationPoint {
  date: string;
  total: number;
  byClassification: Record<PurchaseClassification, number>;
}

export interface VendorPurchaseRank {
  vendorId: string;
  vendorName: string;
  vendorNameHi: string | null;
  vendorCode: string | null;
  invoiceCount: number;
  totalPurchase: number;
  totalPaid: number;
  outstanding: number;
  sharePct: number;
}

export interface MonthlyPurchaseAnalytics {
  summary: MonthlyPurchaseSummary;
  sevenDayTrend: DailyClassificationPoint[];
  sevenDayTotal: number;
  vendorRanking: VendorPurchaseRank[];
}

const CLASSIFICATION_LOOKUP = new Map<string, PurchaseClassification>(
  PURCHASE_CLASSIFICATIONS.map((c) => [c.toLowerCase(), c])
);

export function normalizePurchaseClassification(
  raw?: string | null
): PurchaseClassification {
  const key = String(raw || '').trim().toLowerCase();
  return CLASSIFICATION_LOOKUP.get(key) ?? 'Other';
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function buildRolling7DayDates(todayIst: string): string[] {
  const dates: string[] = [];
  for (let i = -6; i <= 0; i++) {
    dates.push(shiftIsoDate(todayIst, i));
  }
  return dates;
}

function emptyClassificationBucket(): Record<PurchaseClassification, number> {
  return {
    Dairy: 0,
    Mandi: 0,
    Grocery: 0,
    Housekeeping: 0,
    'Mineral Water': 0,
    Gas: 0,
    Koyla: 0,
    Other: 0,
  };
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

/**
 * Computes current-month summary metrics, rolling 7-day stacked expenditure across
 * the 8 accounting classifications, and descending vendor ranking.
 */
export function computeMonthlyPurchaseAnalytics(params: {
  todayIst: string;
  monthHeaders: MonthlyPurchaseHeaderInput[];
  sevenDayHeaders: MonthlyPurchaseHeaderInput[];
  sevenDayLines: PurchaseLineClassificationInput[];
  paymentsRecordedInMonth?: number;
}): MonthlyPurchaseAnalytics {
  const {
    todayIst,
    monthHeaders,
    sevenDayHeaders,
    sevenDayLines,
    paymentsRecordedInMonth = 0,
  } = params;

  const monthKey = todayIst.slice(0, 7);

  let totalPurchase = 0;
  let totalPaid = 0;
  let outstanding = 0;

  const vendorMap = new Map<
    string,
    {
      vendorId: string;
      vendorName: string;
      vendorNameHi: string | null;
      vendorCode: string | null;
      invoiceCount: number;
      totalPurchase: number;
      totalPaid: number;
      outstanding: number;
    }
  >();

  for (const h of monthHeaders) {
    const net = Math.max(0, Number(h.net_amount ?? h.total_amount ?? 0) || 0);
    const rawAlloc = Math.max(0, Number(h.allocated_amount ?? 0) || 0);
    const paid = Math.min(net, rawAlloc);
    const due = Math.max(0, net - paid);

    totalPurchase += net;
    totalPaid += paid;
    outstanding += due;

    const vKey = h.vendor_id || 'walk-in';
    const existing = vendorMap.get(vKey);
    if (existing) {
      existing.invoiceCount += 1;
      existing.totalPurchase += net;
      existing.totalPaid += paid;
      existing.outstanding += due;
    } else {
      vendorMap.set(vKey, {
        vendorId: vKey,
        vendorName: (h.vendor_name || 'Walk-in / Direct').trim(),
        vendorNameHi: h.vendor_name_hi || null,
        vendorCode: h.vendor_code || null,
        invoiceCount: 1,
        totalPurchase: net,
        totalPaid: paid,
        outstanding: due,
      });
    }
  }

  totalPurchase = round2(totalPurchase);
  totalPaid = round2(totalPaid);
  outstanding = round2(outstanding);

  const vendorRanking: VendorPurchaseRank[] = Array.from(vendorMap.values())
    .sort(
      (a, b) =>
        b.totalPurchase - a.totalPurchase ||
        b.invoiceCount - a.invoiceCount ||
        a.vendorName.localeCompare(b.vendorName)
    )
    .map((v) => ({
      vendorId: v.vendorId,
      vendorName: v.vendorName,
      vendorNameHi: v.vendorNameHi,
      vendorCode: v.vendorCode,
      invoiceCount: v.invoiceCount,
      totalPurchase: round2(v.totalPurchase),
      totalPaid: round2(v.totalPaid),
      outstanding: round2(v.outstanding),
      sharePct:
        totalPurchase > 0
          ? round2((v.totalPurchase / totalPurchase) * 100)
          : 0,
    }));

  // Rolling 7-day trend across 8 accounting classifications
  const rollingDates = buildRolling7DayDates(todayIst);
  const dailyBuckets = new Map<string, Record<PurchaseClassification, number>>();
  for (const d of rollingDates) {
    dailyBuckets.set(d, emptyClassificationBucket());
  }

  const linesByPurchase = new Map<string, PurchaseLineClassificationInput[]>();
  for (const l of sevenDayLines) {
    if (!l?.purchase_id) continue;
    const arr = linesByPurchase.get(l.purchase_id);
    if (arr) arr.push(l);
    else linesByPurchase.set(l.purchase_id, [l]);
  }

  let sevenDayTotal = 0;

  for (const h of sevenDayHeaders) {
    const dateKey = String(h.purchase_date || '').slice(0, 10);
    const bucket = dailyBuckets.get(dateKey);
    if (!bucket) continue;

    const net = Math.max(0, Number(h.net_amount ?? h.total_amount ?? 0) || 0);
    const invLines = linesByPurchase.get(h.id) || [];

    if (invLines.length === 0) {
      bucket.Other += net;
      sevenDayTotal += net;
      continue;
    }

    const lineClassSums = emptyClassificationBucket();
    let lineSumTotal = 0;
    for (const ln of invLines) {
      const amt = Math.max(0, Number(ln.total_amount ?? 0) || 0);
      const cls = normalizePurchaseClassification(ln.accounting_classification);
      lineClassSums[cls] += amt;
      lineSumTotal += amt;
    }

    if (lineSumTotal <= 0) {
      bucket.Other += net;
      sevenDayTotal += net;
      continue;
    }

    // Match invoice net_amount cleanly when invoice-level freight/tax/discount exists
    const scale = net > 0 && Math.abs(net - lineSumTotal) > 0.01 ? net / lineSumTotal : 1;
    for (const cls of PURCHASE_CLASSIFICATIONS) {
      if (lineClassSums[cls] > 0) {
        const scaled = lineClassSums[cls] * scale;
        bucket[cls] += scaled;
      }
    }
    sevenDayTotal += scale === 1 ? lineSumTotal : net;
  }

  const sevenDayTrend: DailyClassificationPoint[] = rollingDates.map((date) => {
    const rawBucket = dailyBuckets.get(date)!;
    const rounded = emptyClassificationBucket();
    let dayTotal = 0;
    for (const cls of PURCHASE_CLASSIFICATIONS) {
      const v = round2(rawBucket[cls]);
      rounded[cls] = v;
      dayTotal += v;
    }
    return {
      date,
      total: round2(dayTotal),
      byClassification: rounded,
    };
  });

  return {
    summary: {
      monthKey,
      totalPurchase,
      totalPaid,
      outstanding,
      invoiceCount: monthHeaders.length,
      paymentsRecordedInMonth: round2(paymentsRecordedInMonth),
    },
    sevenDayTrend,
    sevenDayTotal: round2(sevenDayTotal),
    vendorRanking,
  };
}
