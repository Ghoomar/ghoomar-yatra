/**
 * 1-Click Monospace WhatsApp Report Formatters for Ghoomar Yatra Management.
 * Uses strictly Arabic numerals (0-9) and dynamic Petpooja activity categories.
 */

export interface WhatsappActivityLine {
  name: string;
  taxable: number;
  gross?: number;
}

export interface WhatsappDueLine {
  partyName: string;
  amount: number;
}

export interface WhatsappSaleReportInput {
  businessDate: string; // YYYY-MM-DD
  status: 'open' | 'counted' | 'provisional' | 'final';
  unresolvedPaytmCount: number;
  unresolvedPaytmAmount: number;
  petpoojaModeMismatch: number;
  // Dine-In / Meal slots (auto-hides ₹0 lines)
  breakfast?: number;
  lunch?: number;
  dinner?: number;
  lateNight?: number;
  takeAway?: number;
  discount: number;
  netSale: number;
  taxableSale: number;
  // Dynamic Petpooja outdoor activities (e.g. Snacks Stall -> Cold Drink & Ice Cream)
  activities: WhatsappActivityLine[];
  // Adjustments
  gst: number;
  roundOff: number;
  grossSale: number;
  // Authoritative Gross MTD sums (Restaurant MTD + Sum(Activities MTD) === Grand MTD)
  restaurantMtdGross: number;
  activityMtdGrossByName: Record<string, number>;
  grandMtdGross: number;
  // Payments (simple management lines)
  cash: number;
  upi: number;
  card: number;
  lancho: number;
  dues: WhatsappDueLine[];
  // Discounts & Entry
  discountDetails?: Array<{ label: string; amount: number }>;
  dineInPax: number;
  // Optional Closing & Fees footer
  includeClosingFooter?: boolean;
  paytmMdrTotal?: number;
  digitalTipsPaid?: number;
  closingCashAfterTips?: number | null;
  overShort?: number | null;
  isProvisionalVariance?: boolean;
}

export interface WhatsappCashbookInput {
  businessDate: string;
  status: 'open' | 'counted' | 'provisional' | 'final';
  openingFloat: number;
  cashSales: number;
  isEstimatedCashSales?: boolean;
  cashInItems: Array<{ label: string; amount: number }>;
  cashOutItems: Array<{ label: string; amount: number }>;
  digitalTipsPaid: number;
  cashTipsHeldPaid: number;
  borrowedChangeReturned: number;
  safeDrop: number;
  closingCashAfterTips: number | null;
  overShort: number | null;
  unresolvedPaytmCount: number;
  unresolvedPaytmAmount: number;
}

const MONTHS_FULL = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
];

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

export function formatWhatsappDateHeading(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${ordinal(d)} ${MONTHS_FULL[m - 1] || ''} | ${WEEKDAYS[dt.getUTCDay()] || ''}`;
}

function fmtAmt(n: number): string {
  return Math.round(Number(n) || 0).toLocaleString('en-IN');
}

function fmtAmtSigned(n: number): string {
  const r = Math.round(Number(n) || 0);
  if (r === 0) return '0';
  return r > 0 ? `+${r.toLocaleString('en-IN')}` : `-${Math.abs(r).toLocaleString('en-IN')}`;
}

export function formatWhatsappSaleReport(input: WhatsappSaleReportInput): string {
  const lines: string[] = [];
  lines.push('*SALE REPORT*');
  lines.push(formatWhatsappDateHeading(input.businessDate));

  // Honest status line ONLY when not final or material mode mismatch
  if (input.status !== 'final' && input.unresolvedPaytmCount > 0) {
    lines.push(
      `_Provisional — ${input.unresolvedPaytmCount} Paytm txn(s) (₹${fmtAmt(input.unresolvedPaytmAmount)}) pending review_`
    );
  } else if (input.status !== 'final') {
    lines.push(`_Status: ${input.status === 'provisional' ? 'Provisional' : input.status}_`);
  }
  if (Math.abs(input.petpoojaModeMismatch) > 10) {
    lines.push(`_Mode mismatch vs Paytm: ₹${fmtAmtSigned(input.petpoojaModeMismatch)}_`);
  }

  lines.push('');
  lines.push('*DINE-IN SALES*');
  const slots: Array<[string, number]> = [
    ['Breakfast', input.breakfast ?? 0],
    ['Lunch', input.lunch ?? 0],
    ['Dinner', input.dinner ?? 0],
    ['Late Night', input.lateNight ?? 0],
    ['Take Away', input.takeAway ?? 0],
  ];
  for (const [label, amt] of slots) {
    if (Math.abs(amt) >= 0.5) {
      lines.push(`${label.padEnd(13)} ${fmtAmt(amt)}`);
    }
  }
  if (Math.abs(input.discount) >= 0.5) {
    lines.push(`${'Discount'.padEnd(13)} -${fmtAmt(Math.abs(input.discount))}`);
  }
  lines.push(`${'Net Sale'.padEnd(13)} ${fmtAmt(input.netSale)}`);
  lines.push(`${'Taxable Sale'.padEnd(13)} ${fmtAmt(input.taxableSale)}`);

  if (input.activities.length > 0) {
    lines.push('');
    lines.push('*ACTIVITIES*');
    let actTotal = 0;
    for (const a of input.activities) {
      if (Math.abs(a.taxable) < 0.5) continue;
      actTotal += a.taxable;
      lines.push(`${a.name}: ${fmtAmt(a.taxable)}`);
    }
    lines.push(`Total Taxable: ${fmtAmt(actTotal)}`);
  }

  lines.push('');
  lines.push('*ADJUSTMENTS*');
  lines.push(`GST:          ${fmtAmt(input.gst)}`);
  if (Math.abs(input.roundOff) >= 0.01) {
    lines.push(`Round Off:    ${input.roundOff >= 0 ? '+' : '-'}${Math.abs(input.roundOff).toFixed(2)}`);
  }
  lines.push(`*Gross Sale:  ${fmtAmt(input.grossSale)}*`);

  lines.push('');
  lines.push('*TOTALS & MTD*');
  lines.push(`Restaurant MTD: ${fmtAmt(input.restaurantMtdGross)}`);
  let mtdActSum = 0;
  for (const [actName, actMtd] of Object.entries(input.activityMtdGrossByName)) {
    if (Math.abs(actMtd) < 0.5) continue;
    mtdActSum += actMtd;
    lines.push(`${actName} MTD: ${fmtAmt(actMtd)}`);
  }
  // Enforce exact invariant: Restaurant MTD + Sum(Activities MTD) === Grand MTD
  const authoritativeGrandMtd = Math.round(input.restaurantMtdGross + mtdActSum);
  lines.push(`*Grand MTD:     ${fmtAmt(authoritativeGrandMtd)}*`);

  lines.push('');
  lines.push('*PAYMENTS*');
  const dueTotal = input.dues.reduce((s, d) => s + (Number(d.amount) || 0), 0);
  const paymentTotal = input.cash + input.upi + input.card + input.lancho + dueTotal;
  lines.push(`Cash:         ${fmtAmt(input.cash)}`);
  lines.push(`UPI:          ${fmtAmt(input.upi)}`);
  if (Math.abs(input.card) >= 0.5) lines.push(`Card:         ${fmtAmt(input.card)}`);
  if (Math.abs(input.lancho) >= 0.5) lines.push(`Lancho:       ${fmtAmt(input.lancho)}`);
  if (Math.abs(dueTotal) >= 0.5) {
    const names = input.dues.map((d) => d.partyName).filter(Boolean).join(', ');
    lines.push(`Due Payment:  ${fmtAmt(dueTotal)}${names ? ` (${names})` : ''}`);
  }
  lines.push(`Total:        ${fmtAmt(paymentTotal)}`);

  const nonZeroDiscounts = (input.discountDetails || []).filter((d) => Math.abs(d.amount) >= 0.5);
  if (nonZeroDiscounts.length > 0) {
    lines.push('');
    lines.push('*DISCOUNT DETAILS*');
    for (const d of nonZeroDiscounts) {
      lines.push(`${d.label}: ${fmtAmt(d.amount)}`);
    }
  }

  lines.push('');
  lines.push('*ENTRY & GUEST DETAILS*');
  lines.push(`Dine-in PAX:  ${Math.round(input.dineInPax)}`);

  if (input.includeClosingFooter) {
    lines.push('');
    lines.push(input.status === 'final' ? '*CLOSING & FEES*' : '*CLOSING & FEES (Provisional)*');
    if ((input.paytmMdrTotal ?? 0) > 0) {
      lines.push(`Paytm MDR+GST: ${fmtAmt(input.paytmMdrTotal ?? 0)}`);
    }
    if ((input.digitalTipsPaid ?? 0) > 0) {
      lines.push(`Digital Tips:  ${fmtAmt(input.digitalTipsPaid ?? 0)}`);
    }
    if (input.closingCashAfterTips != null) {
      lines.push(`Closing Cash:  ${fmtAmt(input.closingCashAfterTips)}`);
    }
    if (input.overShort != null) {
      const label = input.isProvisionalVariance ? 'Over/Short (Est)' : 'Over/Short';
      lines.push(`${label}: ${fmtAmtSigned(input.overShort)}`);
    }
  }

  return lines.join('\n');
}

export function formatWhatsappCashbookSummary(input: WhatsappCashbookInput): string {
  const lines: string[] = [];
  lines.push('*CASHBOOK SUMMARY*');
  lines.push(formatWhatsappDateHeading(input.businessDate));
  if (input.status !== 'final') {
    lines.push(
      input.unresolvedPaytmCount > 0
        ? `_Provisional — ${input.unresolvedPaytmCount} Paytm txn(s) (₹${fmtAmt(input.unresolvedPaytmAmount)}) pending_`
        : `_Status: ${input.status}_`
    );
  }

  lines.push('');
  lines.push(`Opening Cash:   ${fmtAmt(input.openingFloat)}`);
  lines.push(
    `${input.isEstimatedCashSales ? 'Cash Sales (Est)' : 'Cash Sales'}: ${fmtAmt(input.cashSales)}`
  );

  if (input.cashInItems.length > 0) {
    lines.push('');
    lines.push('*CASH IN*');
    for (const item of input.cashInItems) {
      lines.push(`+ ${item.label}: ${fmtAmt(item.amount)}`);
    }
  }

  if (input.cashOutItems.length > 0) {
    lines.push('');
    lines.push('*CASH OUT*');
    for (const item of input.cashOutItems) {
      lines.push(`- ${item.label}: ${fmtAmt(item.amount)}`);
    }
  }

  lines.push('');
  lines.push('*WAITER PAYOUTS*');
  lines.push(`Tips Paid:      ${fmtAmt(input.digitalTipsPaid + input.cashTipsHeldPaid)}`);
  lines.push(`Change Return:  ${fmtAmt(input.borrowedChangeReturned)}`);
  if (input.safeDrop > 0) {
    lines.push(`Safe Drop:      ${fmtAmt(input.safeDrop)}`);
  }

  lines.push('');
  if (input.closingCashAfterTips != null) {
    lines.push(`*Closing Cash:  ${fmtAmt(input.closingCashAfterTips)}*`);
  }
  if (input.overShort != null) {
    lines.push(
      `${input.status === 'final' ? 'Over/Short' : 'Over/Short (Est)'}: ${fmtAmtSigned(input.overShort)}`
    );
  }

  return lines.join('\n');
}
