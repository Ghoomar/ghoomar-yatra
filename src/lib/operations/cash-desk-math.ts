/**
 * Pure Reconciliation Engine, Purchase Float Math & Smart Paytm Suggestions
 * for Ghoomar Yatra Stage 2 Daily Closing & Cash Desk.
 * Zero DB dependencies — fully unit-testable in Node & PGlite suites.
 */

export interface CashDenominations {
  '500': number;
  '200': number;
  '100': number;
  '50': number;
  '20': number;
  '10': number;
  coins: number;
}

export interface WaiterTipRowInput {
  id: string;
  employee_id: string;
  amount: number;
  entry_kind: 'DigitalTip' | 'CashTipKept' | 'CashTipHeld' | 'BorrowedChange';
  payout_status: 'pending' | 'paid' | 'deferred' | 'not_applicable';
  paid_amount?: number;
  deferred_amount?: number;
}

export interface CashDrawerEntryInput {
  id?: string;
  closing_phase: 'shift' | 'closing_payout';
  entry_type: string;
  direction: 'in' | 'out';
  amount: number;
  approval_status: 'auto_approved' | 'pending_approval' | 'approved' | 'rejected';
}

export interface PaytmAllocationSummaryInput {
  alloc_bill_payment: number;
  alloc_same_day_reversal: number;
  alloc_digital_tip: number;
  alloc_booking_advance: number;
  alloc_due_collection: number;
  alloc_prior_day_refund: number;
  alloc_advance_refund: number;
  paytm_card_for_bills?: number;
  unresolved_paytm_count: number;
  unresolved_paytm_amount: number;
  unresolved_operating_acquiring?: number;
}

export interface CashDeskReconciliationInput {
  businessDate: string;
  paytmStrictCutoverDate?: string;
  varianceTolerance?: number;
  openingFloat: number;
  ppGrossSales: number;
  ppDueNew: number;
  ppLanchoOnline: number;
  ppUpi: number;
  ppCard: number;
  priorAdvancesAppliedToday: number;
  paytm: PaytmAllocationSummaryInput;
  waiterTips: WaiterTipRowInput[];
  drawerEntries: CashDrawerEntryInput[];
  blindCountSubmitted: boolean;
  countedCashBeforeTips: number | null;
  untaggedDueBillsCount: number;
  varianceNote: string | null;
}

export interface CashDeskReconciliationResult {
  netCollectibleToday: number;
  netDigitalForTodayBills: number;
  loggedDigitalTips: number;
  loggedCashTipsKept: number;
  loggedCashTipsHeld: number;
  loggedBorrowedChange: number;
  totalTipIncome: number; // Strictly excludes BorrowedChange!
  tipAllocationGap: number;
  digitalTipsPayableCap: number;
  shiftCashIn: number;
  shiftCashOut: number;
  closingPayoutOut: number;
  rejectedExpenseRecoveryTotal: number;
  pendingApprovalTotal: number;
  pendingApprovalCount: number;
  // Separated Final vs Provisional reconciliation
  finalDigitalSales: number | null;
  finalCashSales: number | null;
  finalExpectedCash: number | null;
  finalOverShort: number | null;
  provisionalDigitalEstimate: number;
  provisionalEstimatedCashSales: number;
  provisionalExpectedCash: number;
  provisionalOverShort: number | null;
  closingCashAfterTips: number | null;
  // Layer 2 mode accuracy warning
  petpoojaModeMismatch: number;
  cardMismatch: number;
  // Finalization gate
  canFinalize: boolean;
  finalizeBlockers: string[];
  isStrictCutoverActive: boolean;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function sumDenominations(d: Partial<CashDenominations>): number {
  const n500 = Math.max(0, Math.floor(Number(d['500']) || 0));
  const n200 = Math.max(0, Math.floor(Number(d['200']) || 0));
  const n100 = Math.max(0, Math.floor(Number(d['100']) || 0));
  const n50 = Math.max(0, Math.floor(Number(d['50']) || 0));
  const n20 = Math.max(0, Math.floor(Number(d['20']) || 0));
  const n10 = Math.max(0, Math.floor(Number(d['10']) || 0));
  const coins = Math.max(0, round2(Number(d.coins) || 0));
  return round2(n500 * 500 + n200 * 200 + n100 * 100 + n50 * 50 + n20 * 20 + n10 * 10 + coins);
}

export function computeCashDeskReconciliation(
  input: CashDeskReconciliationInput
): CashDeskReconciliationResult {
  const cutover = input.paytmStrictCutoverDate || '2026-12-29';
  const isStrictCutoverActive = input.businessDate >= cutover;
  const varianceTolerance = input.varianceTolerance ?? 50;

  // 1. Accrual Collectible Base (subtracts ALL prior advances applied today — Cash OR UPI)
  const netCollectibleToday = round2(
    input.ppGrossSales -
      input.ppDueNew -
      input.ppLanchoOnline -
      input.priorAdvancesAppliedToday
  );

  // 2. Paytm Allocations for business_date
  const netDigitalForTodayBills = round2(
    input.paytm.alloc_bill_payment - input.paytm.alloc_same_day_reversal
  );

  // 3. Waiter Tips vs. Borrowed Change (strict separation!)
  let loggedDigitalTips = 0;
  let loggedCashTipsKept = 0;
  let loggedCashTipsHeld = 0;
  let loggedBorrowedChange = 0;

  for (const t of input.waiterTips) {
    const amt = Number(t.amount) || 0;
    if (t.entry_kind === 'DigitalTip') loggedDigitalTips += amt;
    else if (t.entry_kind === 'CashTipKept') loggedCashTipsKept += amt;
    else if (t.entry_kind === 'CashTipHeld') loggedCashTipsHeld += amt;
    else if (t.entry_kind === 'BorrowedChange') loggedBorrowedChange += amt;
  }

  loggedDigitalTips = round2(loggedDigitalTips);
  loggedCashTipsKept = round2(loggedCashTipsKept);
  loggedCashTipsHeld = round2(loggedCashTipsHeld);
  loggedBorrowedChange = round2(loggedBorrowedChange);
  const totalTipIncome = round2(loggedDigitalTips + loggedCashTipsKept + loggedCashTipsHeld);
  const tipAllocationGap = round2(loggedDigitalTips - input.paytm.alloc_digital_tip);

  // Hard cap digital tips payable at verified Paytm allocation when reconciled
  const digitalTipsPayableCap = round2(Math.max(0, input.paytm.alloc_digital_tip));

  // 4. Single-Ledger Phase Sums (ZERO double-counting!)
  let shiftCashIn = 0;
  let shiftCashOut = 0;
  let closingPayoutOut = 0;
  let rejectedExpenseRecoveryTotal = 0;
  let pendingApprovalTotal = 0;
  let pendingApprovalCount = 0;

  for (const e of input.drawerEntries) {
    const amt = Number(e.amount) || 0;
    if (e.entry_type === 'expense' && e.approval_status === 'rejected') {
      rejectedExpenseRecoveryTotal += amt;
      continue;
    }
    if (e.approval_status === 'pending_approval') {
      pendingApprovalTotal += amt;
      pendingApprovalCount += 1;
    }
    if (e.closing_phase === 'shift') {
      if (e.direction === 'in') shiftCashIn += amt;
      else shiftCashOut += amt;
    } else if (e.closing_phase === 'closing_payout' && e.direction === 'out') {
      closingPayoutOut += amt;
    }
  }

  shiftCashIn = round2(shiftCashIn);
  shiftCashOut = round2(shiftCashOut);
  closingPayoutOut = round2(closingPayoutOut);
  rejectedExpenseRecoveryTotal = round2(rejectedExpenseRecoveryTotal);
  pendingApprovalTotal = round2(pendingApprovalTotal);

  const unresolvedCount = Math.max(0, Math.floor(Number(input.paytm.unresolved_paytm_count) || 0));
  const unresolvedOpAcq =
    input.paytm.unresolved_operating_acquiring !== undefined
      ? Number(input.paytm.unresolved_operating_acquiring) || 0
      : Number(input.paytm.unresolved_paytm_amount) || 0;

  // 5. Strict Separation of Final vs Provisional
  const hasCount = input.blindCountSubmitted && input.countedCashBeforeTips !== null;
  const counted = hasCount ? round2(Number(input.countedCashBeforeTips)) : null;

  let finalDigitalSales: number | null = null;
  let finalCashSales: number | null = null;
  let finalExpectedCash: number | null = null;
  let finalOverShort: number | null = null;

  let provisionalDigitalEstimate = 0;
  let provisionalEstimatedCashSales = 0;
  let provisionalExpectedCash = 0;
  let provisionalOverShort: number | null = null;

  if (unresolvedCount === 0) {
    finalDigitalSales = netDigitalForTodayBills;
    finalCashSales = round2(netCollectibleToday - finalDigitalSales);
    finalExpectedCash = round2(input.openingFloat + finalCashSales + shiftCashIn - shiftCashOut);
    finalOverShort = counted !== null ? round2(counted - finalExpectedCash) : null;

    provisionalDigitalEstimate = finalDigitalSales;
    provisionalEstimatedCashSales = finalCashSales;
    provisionalExpectedCash = finalExpectedCash;
    provisionalOverShort = finalOverShort;
  } else {
    // Retains `- Math.max(0, tipAllocationGap)` so fake tips surface immediately as provisional shortage!
    provisionalDigitalEstimate = round2(
      netDigitalForTodayBills + unresolvedOpAcq - Math.max(0, tipAllocationGap)
    );
    provisionalEstimatedCashSales = round2(netCollectibleToday - provisionalDigitalEstimate);
    provisionalExpectedCash = round2(
      input.openingFloat + provisionalEstimatedCashSales + shiftCashIn - shiftCashOut
    );
    provisionalOverShort = counted !== null ? round2(counted - provisionalExpectedCash) : null;
  }

  // 6. Post-payout closing float (= tomorrow's opening float)
  const closingCashAfterTips = counted !== null ? round2(counted - closingPayoutOut) : null;

  // 7. Layer 2 Mode Accuracy Warning
  const effectiveDigital = finalDigitalSales ?? provisionalDigitalEstimate;
  const petpoojaModeMismatch = round2(effectiveDigital - (input.ppUpi + input.ppCard));
  const cardMismatch = round2((input.paytm.paytm_card_for_bills ?? 0) - input.ppCard);

  // 8. Strict Finalization Gate
  const finalizeBlockers: string[] = [];
  if (!hasCount) {
    finalizeBlockers.push('blind_count_missing');
  }
  if (isStrictCutoverActive) {
    if (unresolvedCount > 0 || Math.abs(input.paytm.unresolved_paytm_amount) > 0.009) {
      finalizeBlockers.push('unresolved_paytm');
    }
    if (Math.abs(tipAllocationGap) >= 0.01) {
      finalizeBlockers.push('tip_allocation_gap');
    }
  }
  if (input.untaggedDueBillsCount > 0) {
    finalizeBlockers.push('untagged_due_bills');
  }
  if (
    finalOverShort !== null &&
    Math.abs(finalOverShort) > varianceTolerance &&
    !String(input.varianceNote || '').trim()
  ) {
    finalizeBlockers.push('variance_note_required');
  }

  return {
    netCollectibleToday,
    netDigitalForTodayBills,
    loggedDigitalTips,
    loggedCashTipsKept,
    loggedCashTipsHeld,
    loggedBorrowedChange,
    totalTipIncome,
    tipAllocationGap,
    digitalTipsPayableCap,
    shiftCashIn,
    shiftCashOut,
    closingPayoutOut,
    rejectedExpenseRecoveryTotal,
    pendingApprovalTotal,
    pendingApprovalCount,
    finalDigitalSales,
    finalCashSales,
    finalExpectedCash,
    finalOverShort,
    provisionalDigitalEstimate,
    provisionalEstimatedCashSales,
    provisionalExpectedCash,
    provisionalOverShort,
    closingCashAfterTips,
    petpoojaModeMismatch,
    cardMismatch,
    canFinalize: finalizeBlockers.length === 0,
    finalizeBlockers,
    isStrictCutoverActive,
  };
}

export interface PurchaseFloatState {
  issuedAmount: number;
  cashReturned: number;
  linkedBillsTotal: number;
  reimbursedOverspend: number;
  unaccountedAmount: number;
  overspendDue: number;
  status: 'open' | 'awaiting_bills' | 'cleared' | 'overspend_due';
}

export function computePurchaseFloatState(input: {
  issuedAmount: number;
  cashReturned: number;
  linkedBillsTotal: number;
  reimbursedOverspend: number;
}): PurchaseFloatState {
  const issued = round2(input.issuedAmount);
  const returned = round2(input.cashReturned);
  const bills = round2(input.linkedBillsTotal);
  const reimbursed = round2(input.reimbursedOverspend);

  if (returned > issued + 0.001) {
    throw new Error('CASH_RETURNED_EXCEEDS_ISSUED');
  }
  const maxOverspend = Math.max(0, round2(bills + returned - issued));
  if (reimbursed > maxOverspend + 0.001) {
    throw new Error('REIMBURSEMENT_EXCEEDS_OVERSPEND');
  }

  const unaccountedAmount = round2(Math.max(0, issued - bills - returned));
  const overspendDue = round2(Math.max(0, maxOverspend - reimbursed));

  let status: PurchaseFloatState['status'] = 'open';
  if (Math.abs(issued + reimbursed - (bills + returned)) < 0.009) {
    status = 'cleared';
  } else if (overspendDue > 0) {
    status = 'overspend_due';
  } else if (bills > 0 || returned > 0) {
    status = 'awaiting_bills';
  }

  return {
    issuedAmount: issued,
    cashReturned: returned,
    linkedBillsTotal: bills,
    reimbursedOverspend: reimbursed,
    unaccountedAmount,
    overspendDue,
    status,
  };
}

export interface SuggestPaytmTxnInput {
  id: string;
  transaction_id: string;
  transaction_type: 'ACQUIRING' | 'REFUND' | 'REVERSAL';
  transaction_at: string;
  pos_id: string;
  amount: number;
}

export interface SuggestOrderInput {
  id: string;
  invoice_no: string;
  order_timestamp: string;
  grand_total: number;
  status: string;
}

export interface PaytmSmartSuggestion {
  kind: 'bill_plus_tip' | 'multi_scan_burst' | 'likely_advance_or_due';
  paytmTransactionIds: string[];
  invoiceNo?: string;
  salesOrderId?: string;
  billAmount?: number;
  tipAmount?: number;
  label: string;
  allocations: Array<{
    paytm_transaction_id: string;
    allocation_type: 'bill_payment' | 'digital_tip';
    amount: number;
    invoice_no?: string;
    sales_order_id?: string;
  }>;
}

/**
 * Generates conservative 1-tap allocation suggestions for unresolved Paytm transactions.
 */
export function suggestPaytmAllocations(
  unresolvedTxns: SuggestPaytmTxnInput[],
  dayOrders: SuggestOrderInput[],
  loggedTipsTotal: number = 0
): PaytmSmartSuggestion[] {
  const suggestions: PaytmSmartSuggestion[] = [];
  const usedTxnIds = new Set<string>();
  const validOrders = dayOrders.filter((o) => !o.status || o.status === 'Success');
  const acquirings = unresolvedTxns
    .filter((t) => t.transaction_type === 'ACQUIRING' && t.amount > 0)
    .sort((a, b) => Date.parse(a.transaction_at) - Date.parse(b.transaction_at));

  // 1. Multi-scan burst: 2-3 scans within 3 minutes summing to a Petpooja bill (±₹1)
  for (let i = 0; i < acquirings.length; i++) {
    if (usedTxnIds.has(acquirings[i].id)) continue;
    const t0Ms = Date.parse(acquirings[i].transaction_at);
    const burst = [acquirings[i]];
    for (let j = i + 1; j < acquirings.length && burst.length < 3; j++) {
      if (usedTxnIds.has(acquirings[j].id)) continue;
      if (Date.parse(acquirings[j].transaction_at) - t0Ms <= 3 * 60 * 1000) {
        burst.push(acquirings[j]);
      }
    }
    if (burst.length >= 2) {
      const burstSum = round2(burst.reduce((s, x) => s + Number(x.amount), 0));
      const matched = validOrders.filter((o) => {
        const ordMs = Date.parse(o.order_timestamp);
        if (Math.abs(ordMs - t0Ms) > 45 * 60 * 1000) return false;
        return Math.abs(Number(o.grand_total) - burstSum) <= 1.01;
      });
      if (matched.length === 1) {
        const ord = matched[0];
        burst.forEach((b) => usedTxnIds.add(b.id));
        suggestions.push({
          kind: 'multi_scan_burst',
          paytmTransactionIds: burst.map((b) => b.id),
          invoiceNo: ord.invoice_no,
          salesOrderId: ord.id,
          billAmount: burstSum,
          label: `Link ${burst.length} Scans → Bill #${ord.invoice_no}`,
          allocations: burst.map((b) => ({
            paytm_transaction_id: b.id,
            allocation_type: 'bill_payment',
            amount: round2(Number(b.amount)),
            invoice_no: ord.invoice_no,
            sales_order_id: ord.id,
          })),
        });
      }
    }
  }

  // 2. Single-row Bill + Tip split (exceeds unique ±45 min bill by ₹1..₹500)
  for (const t of acquirings) {
    if (usedTxnIds.has(t.id)) continue;
    const tMs = Date.parse(t.transaction_at);
    const txnAmt = round2(Number(t.amount));
    const candidates = validOrders.filter((o) => {
      const ordMs = Date.parse(o.order_timestamp);
      if (Math.abs(ordMs - tMs) > 45 * 60 * 1000) return false;
      const diff = round2(txnAmt - Number(o.grand_total));
      return diff >= 1 && diff <= 500;
    });

    if (candidates.length === 1) {
      const ord = candidates[0];
      const billAmt = round2(Number(ord.grand_total));
      const tipAmt = round2(txnAmt - billAmt);
      if (loggedTipsTotal === 0 || tipAmt <= loggedTipsTotal + 500) {
        usedTxnIds.add(t.id);
        suggestions.push({
          kind: 'bill_plus_tip',
          paytmTransactionIds: [t.id],
          invoiceNo: ord.invoice_no,
          salesOrderId: ord.id,
          billAmount: billAmt,
          tipAmount: tipAmt,
          label: `Confirm Split: ₹${billAmt} Bill #${ord.invoice_no} + ₹${tipAmt} Digital Tip`,
          allocations: [
            {
              paytm_transaction_id: t.id,
              allocation_type: 'bill_payment',
              amount: billAmt,
              invoice_no: ord.invoice_no,
              sales_order_id: ord.id,
            },
            {
              paytm_transaction_id: t.id,
              allocation_type: 'digital_tip',
              amount: tipAmt,
              invoice_no: ord.invoice_no,
              sales_order_id: ord.id,
            },
          ],
        });
        continue;
      }
    }

    // 3. Round multiple of ₹500 (>= ₹1,000) on main QR with no matching bill -> Likely Advance or Old Due
    const isMainQr = t.pos_id === 'Yatra' || t.pos_id === 'POS28631083039';
    if (isMainQr && txnAmt >= 1000 && Math.abs(txnAmt % 500) < 0.01) {
      const anyNearMatch = validOrders.some(
        (o) => Math.abs(Number(o.grand_total) - txnAmt) <= 5
      );
      if (!anyNearMatch) {
        suggestions.push({
          kind: 'likely_advance_or_due',
          paytmTransactionIds: [t.id],
          label: `Likely Advance or Old Due (₹${txnAmt}) — Review`,
          allocations: [],
        });
      }
    }
  }

  return suggestions;
}
