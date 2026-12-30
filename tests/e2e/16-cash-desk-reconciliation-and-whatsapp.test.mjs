import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { loadTsModule } from './helpers/ts-loader.mjs';

const ROOT = process.cwd();
const STAGE1_MIG = fs.readFileSync(
  path.join(ROOT, 'supabase/migrations/20261230170000_paytm_granular_allocations_and_exec_splits.sql'),
  'utf8'
);
const STAGE2_MIG = fs.readFileSync(
  path.join(ROOT, 'supabase/migrations/20261231000000_cash_desk_tips_floats_dues_and_closing.sql'),
  'utf8'
);

const {
  computeCashDeskReconciliation,
  computePurchaseFloatState,
  sumDenominations,
  suggestPaytmAllocations,
} = loadTsModule('src/lib/operations/cash-desk-math.ts');

const {
  formatWhatsappSaleReport,
  formatWhatsappCashbookSummary,
} = loadTsModule('src/lib/operations/whatsapp-report.ts');

const { getCurrentBusinessDateIST } = loadTsModule('src/lib/petpooja/business-date.ts');

test('Scenarios 1-11: Cash Desk pure reconciliation math, deferred tips, caps, provisional separation, rollover & floats', () => {
  // 1. Full realistic day -> exact ₹0 final_over_short, zero double-counting, BorrowedChange excluded from tip income
  const s1 = computeCashDeskReconciliation({
    businessDate: '2026-12-30',
    openingFloat: 5000,
    ppGrossSales: 100000,
    ppDueNew: 5000,
    ppLanchoOnline: 3000,
    ppUpi: 40000,
    ppCard: 2000,
    priorAdvancesAppliedToday: 10000,
    paytm: {
      alloc_bill_payment: 42000,
      alloc_same_day_reversal: 0,
      alloc_digital_tip: 200,
      alloc_booking_advance: 0,
      alloc_due_collection: 0,
      alloc_prior_day_refund: 0,
      alloc_advance_refund: 0,
      unresolved_paytm_count: 0,
      unresolved_paytm_amount: 0,
    },
    waiterTips: [
      { id: 't1', employee_id: 'e1', amount: 200, entry_kind: 'DigitalTip', payout_status: 'paid', paid_amount: 200 },
      { id: 't2', employee_id: 'e1', amount: 100, entry_kind: 'CashTipKept', payout_status: 'not_applicable' },
      { id: 't3', employee_id: 'e2', amount: 150, entry_kind: 'CashTipHeld', payout_status: 'paid', paid_amount: 150 },
      { id: 't4', employee_id: 'e2', amount: 500, entry_kind: 'BorrowedChange', payout_status: 'paid', paid_amount: 500 },
    ],
    drawerEntries: [
      // shift inflows
      { closing_phase: 'shift', entry_type: 'cash_advance_in', direction: 'in', amount: 3000, approval_status: 'auto_approved' },
      { closing_phase: 'shift', entry_type: 'old_due_cash_in', direction: 'in', amount: 2000, approval_status: 'auto_approved' },
      { closing_phase: 'shift', entry_type: 'cash_tip_held_in', direction: 'in', amount: 150, approval_status: 'auto_approved' },
      { closing_phase: 'shift', entry_type: 'borrowed_change_in', direction: 'in', amount: 500, approval_status: 'auto_approved' },
      { closing_phase: 'shift', entry_type: 'purchase_float_return', direction: 'in', amount: 825, approval_status: 'auto_approved' },
      // shift outflows
      { closing_phase: 'shift', entry_type: 'purchase_float_out', direction: 'out', amount: 5000, approval_status: 'auto_approved' },
      { closing_phase: 'shift', entry_type: 'expense', direction: 'out', amount: 1475, approval_status: 'pending_approval' },
      // closing payouts
      { closing_phase: 'closing_payout', entry_type: 'digital_tip_payout', direction: 'out', amount: 200, approval_status: 'auto_approved' },
      { closing_phase: 'closing_payout', entry_type: 'cash_tip_held_payout', direction: 'out', amount: 150, approval_status: 'auto_approved' },
      { closing_phase: 'closing_payout', entry_type: 'borrowed_change_return', direction: 'out', amount: 500, approval_status: 'auto_approved' },
      { closing_phase: 'closing_payout', entry_type: 'safe_drop', direction: 'out', amount: 30000, approval_status: 'auto_approved' },
    ],
    blindCountSubmitted: true,
    // collectible = 100k - 5k - 3k - 10k = 82k; cash sales = 82k - 42k = 40k
    // expected = 5000 + 40000 + 6475 - 6475 = 45000
    countedCashBeforeTips: 45000,
    untaggedDueBillsCount: 0,
    varianceNote: null,
  });
  assert.equal(s1.finalCashSales, 40000);
  assert.equal(s1.finalExpectedCash, 45000);
  assert.equal(s1.finalOverShort, 0);
  assert.equal(s1.closingCashAfterTips, 14150);
  assert.equal(s1.totalTipIncome, 450); // excludes ₹500 BorrowedChange!
  assert.equal(s1.canFinalize, true);

  // 2. UPI-settled event bill with prior UPI advance: ₹50k - ₹10k = ₹40k = ₹40k UPI -> ₹0 cash expected
  const s2 = computeCashDeskReconciliation({
    businessDate: '2026-12-30',
    openingFloat: 1000,
    ppGrossSales: 50000,
    ppDueNew: 0,
    ppLanchoOnline: 0,
    ppUpi: 40000,
    ppCard: 0,
    priorAdvancesAppliedToday: 10000,
    paytm: {
      alloc_bill_payment: 40000,
      alloc_same_day_reversal: 0,
      alloc_digital_tip: 0,
      alloc_booking_advance: 0,
      alloc_due_collection: 0,
      alloc_prior_day_refund: 0,
      alloc_advance_refund: 0,
      unresolved_paytm_count: 0,
      unresolved_paytm_amount: 0,
    },
    waiterTips: [],
    drawerEntries: [],
    blindCountSubmitted: true,
    countedCashBeforeTips: 1000,
    untaggedDueBillsCount: 0,
    varianceNote: null,
  });
  assert.equal(s2.finalCashSales, 0);
  assert.equal(s2.finalOverShort, 0);

  // 3. Prior-day Paytm refund (₹1,000) -> zero distortion to today's sales or drawer
  const s3 = computeCashDeskReconciliation({
    businessDate: '2026-12-30',
    openingFloat: 0,
    ppGrossSales: 10000,
    ppDueNew: 0,
    ppLanchoOnline: 0,
    ppUpi: 5000,
    ppCard: 0,
    priorAdvancesAppliedToday: 0,
    paytm: {
      alloc_bill_payment: 5000,
      alloc_same_day_reversal: 0,
      alloc_digital_tip: 0,
      alloc_booking_advance: 0,
      alloc_due_collection: 0,
      alloc_prior_day_refund: 1000,
      alloc_advance_refund: 0,
      unresolved_paytm_count: 0,
      unresolved_paytm_amount: 0,
    },
    waiterTips: [],
    drawerEntries: [],
    blindCountSubmitted: true,
    countedCashBeforeTips: 5000,
    untaggedDueBillsCount: 0,
    varianceNote: null,
  });
  assert.equal(s3.finalCashSales, 5000);
  assert.equal(s3.finalOverShort, 0);

  // 4. Same-day Paytm reversal cancels cleanly to ₹0 digital sales
  const s4 = computeCashDeskReconciliation({
    businessDate: '2026-12-30',
    openingFloat: 0,
    ppGrossSales: 2000,
    ppDueNew: 0,
    ppLanchoOnline: 0,
    ppUpi: 0,
    ppCard: 0,
    priorAdvancesAppliedToday: 0,
    paytm: {
      alloc_bill_payment: 1000,
      alloc_same_day_reversal: 1000,
      alloc_digital_tip: 0,
      alloc_booking_advance: 0,
      alloc_due_collection: 0,
      alloc_prior_day_refund: 0,
      alloc_advance_refund: 0,
      unresolved_paytm_count: 0,
      unresolved_paytm_amount: 0,
    },
    waiterTips: [],
    drawerEntries: [],
    blindCountSubmitted: true,
    countedCashBeforeTips: 2000,
    untaggedDueBillsCount: 0,
    varianceNote: null,
  });
  assert.equal(s4.netDigitalForTodayBills, 0);
  assert.equal(s4.finalCashSales, 2000);

  // 5 & 6. Digital tip cap & fake tip attempt (₹700 logged vs ₹200 verified -> gap +500, canFinalize=false)
  const s6 = computeCashDeskReconciliation({
    businessDate: '2026-12-30',
    openingFloat: 0,
    ppGrossSales: 3100,
    ppDueNew: 0,
    ppLanchoOnline: 0,
    ppUpi: 3100,
    ppCard: 0,
    priorAdvancesAppliedToday: 0,
    paytm: {
      alloc_bill_payment: 3100,
      alloc_same_day_reversal: 0,
      alloc_digital_tip: 200,
      alloc_booking_advance: 0,
      alloc_due_collection: 0,
      alloc_prior_day_refund: 0,
      alloc_advance_refund: 0,
      unresolved_paytm_count: 0,
      unresolved_paytm_amount: 0,
    },
    waiterTips: [
      { id: 't1', employee_id: 'e1', amount: 700, entry_kind: 'DigitalTip', payout_status: 'pending' },
    ],
    drawerEntries: [],
    blindCountSubmitted: true,
    countedCashBeforeTips: 0,
    untaggedDueBillsCount: 0,
    varianceNote: null,
  });
  assert.equal(s6.digitalTipsPayableCap, 200);
  assert.equal(s6.tipAllocationGap, 500);
  assert.equal(s6.canFinalize, false);
  assert.ok(s6.finalizeBlockers.includes('tip_allocation_gap'));

  // 7. Fake ₹200 BorrowedChange caught immediately as -₹200 shortage
  const s7 = computeCashDeskReconciliation({
    businessDate: '2026-12-30',
    openingFloat: 1000,
    ppGrossSales: 0,
    ppDueNew: 0,
    ppLanchoOnline: 0,
    ppUpi: 0,
    ppCard: 0,
    priorAdvancesAppliedToday: 0,
    paytm: {
      alloc_bill_payment: 0,
      alloc_same_day_reversal: 0,
      alloc_digital_tip: 0,
      alloc_booking_advance: 0,
      alloc_due_collection: 0,
      alloc_prior_day_refund: 0,
      alloc_advance_refund: 0,
      unresolved_paytm_count: 0,
      unresolved_paytm_amount: 0,
    },
    waiterTips: [{ id: 'bc1', employee_id: 'e1', amount: 200, entry_kind: 'BorrowedChange', payout_status: 'pending' }],
    drawerEntries: [{ closing_phase: 'shift', entry_type: 'borrowed_change_in', direction: 'in', amount: 200, approval_status: 'auto_approved' }],
    blindCountSubmitted: true,
    countedCashBeforeTips: 1000, // fake: didn't actually put ₹200 in drawer!
    untaggedDueBillsCount: 0,
    varianceNote: 'checking',
  });
  assert.equal(s7.finalOverShort, -200);

  // 8. Provisional vs Final separation (unresolved ₹5,000 + fake ₹500 tip still shows provisional shortage!)
  const s8 = computeCashDeskReconciliation({
    businessDate: '2026-12-30',
    openingFloat: 0,
    ppGrossSales: 10000,
    ppDueNew: 0,
    ppLanchoOnline: 0,
    ppUpi: 5000,
    ppCard: 0,
    priorAdvancesAppliedToday: 0,
    paytm: {
      alloc_bill_payment: 0,
      alloc_same_day_reversal: 0,
      alloc_digital_tip: 0,
      alloc_booking_advance: 0,
      alloc_due_collection: 0,
      alloc_prior_day_refund: 0,
      alloc_advance_refund: 0,
      unresolved_paytm_count: 1,
      unresolved_paytm_amount: 5000,
      unresolved_operating_acquiring: 5000,
    },
    waiterTips: [{ id: 'fake', employee_id: 'e1', amount: 500, entry_kind: 'DigitalTip', payout_status: 'pending' }],
    drawerEntries: [],
    blindCountSubmitted: true,
    countedCashBeforeTips: 5000,
    untaggedDueBillsCount: 0,
    varianceNote: null,
  });
  assert.equal(s8.finalCashSales, null);
  assert.equal(s8.finalExpectedCash, null);
  assert.equal(s8.finalOverShort, null);
  assert.equal(s8.provisionalOverShort, -500);
  assert.equal(s8.canFinalize, false);

  // 9. Deferred tip paid next day (single subtraction, no double-count)
  const s9 = computeCashDeskReconciliation({
    businessDate: '2026-12-31',
    openingFloat: 2200, // carried ₹200 deferred tip from Dec 30
    ppGrossSales: 1000,
    ppDueNew: 0,
    ppLanchoOnline: 0,
    ppUpi: 0,
    ppCard: 0,
    priorAdvancesAppliedToday: 0,
    paytm: {
      alloc_bill_payment: 0,
      alloc_same_day_reversal: 0,
      alloc_digital_tip: 0,
      alloc_booking_advance: 0,
      alloc_due_collection: 0,
      alloc_prior_day_refund: 0,
      alloc_advance_refund: 0,
      unresolved_paytm_count: 0,
      unresolved_paytm_amount: 0,
    },
    waiterTips: [],
    drawerEntries: [
      { closing_phase: 'shift', entry_type: 'deferred_tip_payout', direction: 'out', amount: 200, approval_status: 'auto_approved' },
    ],
    blindCountSubmitted: true,
    countedCashBeforeTips: 3000,
    untaggedDueBillsCount: 0,
    varianceNote: null,
  });
  assert.equal(s9.finalExpectedCash, 3000);
  assert.equal(s9.finalOverShort, 0);
  assert.equal(s9.closingCashAfterTips, 3000); // subtracted ONCE in shift!

  // 10. Cross-midnight rollover (1:30 AM IST on 31 Dec -> 2026-12-30)
  const dec31At0130Ist = new Date('2026-12-30T20:00:00Z'); // 01:30 AM IST on 31 Dec
  assert.equal(getCurrentBusinessDateIST('02:30', dec31At0130Ist), '2026-12-30');

  // 11. Purchase Float clearing math
  assert.equal(computePurchaseFloatState({ issuedAmount: 5000, cashReturned: 0, linkedBillsTotal: 0, reimbursedOverspend: 0 }).status, 'open');
  assert.equal(computePurchaseFloatState({ issuedAmount: 5000, cashReturned: 0, linkedBillsTotal: 4175, reimbursedOverspend: 0 }).status, 'awaiting_bills');
  assert.equal(computePurchaseFloatState({ issuedAmount: 5000, cashReturned: 825, linkedBillsTotal: 4175, reimbursedOverspend: 0 }).status, 'cleared');
  const over = computePurchaseFloatState({ issuedAmount: 5000, cashReturned: 0, linkedBillsTotal: 5250, reimbursedOverspend: 0 });
  assert.equal(over.status, 'overspend_due');
  assert.equal(over.overspendDue, 250);
  assert.equal(computePurchaseFloatState({ issuedAmount: 5000, cashReturned: 0, linkedBillsTotal: 5250, reimbursedOverspend: 250 }).status, 'cleared');
  assert.throws(() => computePurchaseFloatState({ issuedAmount: 5000, cashReturned: 0, linkedBillsTotal: 5250, reimbursedOverspend: 300 }), /REIMBURSEMENT_EXCEEDS_OVERSPEND/);
  assert.throws(() => computePurchaseFloatState({ issuedAmount: 5000, cashReturned: 5100, linkedBillsTotal: 0, reimbursedOverspend: 0 }), /CASH_RETURNED_EXCEEDS_ISSUED/);

  // Smart suggestions check (bill+tip & multi-scan burst)
  const sug = suggestPaytmAllocations(
    [{ id: 'p1', transaction_id: 'T1', transaction_type: 'ACQUIRING', transaction_at: '2026-12-30T14:00:00Z', pos_id: 'Yatra', amount: 3300 }],
    [{ id: 'o1', invoice_no: '9500', order_timestamp: '2026-12-30T14:05:00Z', grand_total: 3100, status: 'Success' }],
    200
  );
  assert.equal(sug[0].kind, 'bill_plus_tip');
  assert.equal(sug[0].tipAmount, 200);
  assert.equal(sumDenominations({ '500': 2, '200': 1, '100': 3, '50': 0, '20': 0, '10': 5, coins: 25 }), 1575);
});

test('WhatsApp formatters keep monospace structure, zero-line hiding, Gross MTD invariant, and provisional banner', () => {
  const txt = formatWhatsappSaleReport({
    businessDate: '2026-12-30',
    status: 'provisional',
    unresolvedPaytmCount: 2,
    unresolvedPaytmAmount: 3400,
    petpoojaModeMismatch: 250,
    breakfast: 0,
    lunch: 15000,
    dinner: 45000,
    lateNight: 0,
    takeAway: 5000,
    discount: 0,
    netSale: 65000,
    taxableSale: 60000,
    activities: [{ name: 'Cold Drink & Ice Cream', taxable: 5000 }],
    gst: 3250,
    roundOff: -0.5,
    grossSale: 68250,
    restaurantMtdGross: 1200000,
    activityMtdGrossByName: { 'Cold Drink & Ice Cream': 80000 },
    grandMtdGross: 1280000,
    cash: 30000,
    upi: 30000,
    card: 5000,
    lancho: 1737,
    dues: [{ partyName: 'Narendra ji/son', amount: 1513 }],
    dineInPax: 185,
    includeClosingFooter: true,
    paytmMdrTotal: 140,
    digitalTipsPaid: 200,
    closingCashAfterTips: 14000,
    overShort: 0,
    isProvisionalVariance: true,
  });

  assert.ok(txt.includes('*SALE REPORT*'));
  assert.ok(txt.includes('Provisional — 2 Paytm txn(s)'));
  assert.ok(!txt.includes('Breakfast')); // zero-line hidden
  assert.ok(txt.includes('Due Payment:  1,513 (Narendra ji/son)'));
  assert.ok(txt.includes('*Grand MTD:     12,80,000*')); // 12,00,000 + 80,000
  assert.equal(/[०-९]/.test(txt), false);

  const cb = formatWhatsappCashbookSummary({
    businessDate: '2026-12-30',
    status: 'final',
    openingFloat: 5000,
    cashSales: 30000,
    cashInItems: [{ label: 'Owner top-up', amount: 2000 }],
    cashOutItems: [{ label: 'Mandi', amount: 4000 }],
    digitalTipsPaid: 200,
    cashTipsHeldPaid: 100,
    borrowedChangeReturned: 500,
    safeDrop: 20000,
    closingCashAfterTips: 12200,
    overShort: 0,
    unresolvedPaytmCount: 0,
    unresolvedPaytmAmount: 0,
  });
  assert.ok(cb.includes('*CASHBOOK SUMMARY*'));
  assert.ok(cb.includes('Change Return:  500'));
});

test('PGlite: Stage 2 migration idempotency, safeupdate, waiter tip linkage, float constraints, blind count, advance rollback & no Fuel seed', async () => {
  // Static pg-safeupdate guard
  for (const stmt of STAGE2_MIG.split(';')) {
    const clean = stmt.replace(/--[^\n]*/g, '').trim();
    if (/\bUPDATE\s+(public\.)?[a-z_]+\s+SET\b/i.test(clean) && !/\bWHERE\b/i.test(clean)) {
      assert.fail(`Unqualified UPDATE found:\n${clean.slice(0, 180)}`);
    }
    if (/\bDELETE\s+FROM\s+(public\.)?[a-z_]+/i.test(clean) && !/\bWHERE\b/i.test(clean)) {
      assert.fail(`Unqualified DELETE found:\n${clean.slice(0, 180)}`);
    }
  }

  const db = new PGlite();
  try {
    await db.exec(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql AS $$ SELECT '00000000-0000-0000-0000-000000000001'::UUID $$;
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE TABLE public.roles (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT UNIQUE NOT NULL);
      CREATE TABLE public.profiles (id UUID PRIMARY KEY, role_id UUID REFERENCES public.roles(id), is_active BOOLEAN DEFAULT true);
      CREATE OR REPLACE FUNCTION public.is_admin() RETURNS BOOLEAN LANGUAGE sql AS $$ SELECT false $$;
      CREATE OR REPLACE FUNCTION public.has_permission(p TEXT) RETURNS BOOLEAN LANGUAGE sql AS $$ SELECT true $$;
      CREATE TABLE public.sales_executive_summaries (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), business_date DATE UNIQUE NOT NULL, net_sales NUMERIC(12,2) DEFAULT 0, grand_total NUMERIC(12,2) DEFAULT 0);
      CREATE TABLE public.employees (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL);
      CREATE TABLE public.vendors (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL);
      CREATE TABLE public.payment_methods (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT UNIQUE NOT NULL);
      CREATE TABLE public.expense_categories (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT UNIQUE NOT NULL, name_hi TEXT, display_order INT DEFAULT 0, is_active BOOLEAN DEFAULT true);
      CREATE TABLE public.expenses (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), business_date DATE, expense_date DATE, category_id UUID, description TEXT, amount NUMERIC(12,2), payment_method_id UUID, paid_to TEXT, approved_by TEXT, notes TEXT, recorded_by UUID);
      CREATE TABLE public.vendor_payments (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), payment_number TEXT, vendor_id UUID, payment_date DATE, business_date DATE, amount NUMERIC(12,2), payment_method_id UUID, notes TEXT, created_by UUID);
      CREATE TABLE public.employee_salary_payments (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), employee_id UUID, payment_date DATE, salary_month TEXT, amount NUMERIC(12,2), payment_method TEXT, payment_type TEXT, notes TEXT, recorded_by UUID);
      INSERT INTO public.payment_methods (name) VALUES ('Cash');
    `);

    await db.exec(STAGE1_MIG);
    // Double-run idempotency
    await db.exec(STAGE2_MIG);
    await db.exec(STAGE2_MIG);

    // No Fuel & Petrol category seeded
    const fuelCat = await db.query(`SELECT name FROM public.expense_categories WHERE lower(name) LIKE '%fuel%' OR lower(name) LIKE '%petrol%'`);
    assert.equal(fuelCat.rows.length, 0);

    const empRes = await db.query(`INSERT INTO public.employees (name) VALUES ('Raju') RETURNING id`);
    const empId = empRes.rows[0].id;

    // Waiter tip <-> Drawer linkage & duplicate payout prevention
    const tipRes = await db.query(
      `SELECT public.fn_record_waiter_tip_atomic('2026-12-30', $1, 500, 'BorrowedChange', NULL, 'change', NULL) AS res`,
      [empId]
    );
    assert.equal(tipRes.rows[0].res.is_tip_income, false);
    const tipId = tipRes.rows[0].res.tip_id;
    assert.ok(tipRes.rows[0].res.drawer_entry_id);

    await db.query(
      `SELECT public.fn_settle_waiter_tip_payout_atomic($1, '2026-12-30', 'pay_at_closing', true, false, NULL, NULL)`,
      [tipId]
    );
    await assert.rejects(
      () => db.query(`SELECT public.fn_settle_waiter_tip_payout_atomic($1, '2026-12-30', 'pay_at_closing', true, false, NULL, NULL)`, [tipId]),
      /TIP_ALREADY_PAID/
    );

    // Purchase float strict constraints
    const fl = await db.query(
      `INSERT INTO public.purchase_floats (issued_date, employee_id, staff_name, issued_amount, linked_bills_total)
       VALUES ('2026-12-30', $1, 'Raju', 5000, 5250) RETURNING id`,
      [empId]
    );
    const flId = fl.rows[0].id;
    await assert.rejects(
      () => db.query(`UPDATE public.purchase_floats SET reimbursed_overspend = 300 WHERE id = $1`, [flId]),
      /chk_float_reimburse_le_overspend/
    );
    await assert.rejects(
      () => db.query(`UPDATE public.purchase_floats SET cash_returned = 5100 WHERE id = $1`, [flId]),
      /chk_float_return_le_issued/
    );
    await assert.rejects(
      () => db.query(`UPDATE public.purchase_floats SET status = 'cleared' WHERE id = $1`, [flId]),
      /chk_float_cleared_exact/
    );

    // Blind count integrity: denomination mismatch, immutable original, recount reason, non-Admin float override forbidden
    await assert.rejects(
      () => db.query(`SELECT public.fn_submit_blind_cash_count_atomic('2026-12-30', '{"500":2}'::jsonb, 999, NULL, NULL, NULL, NULL, NULL, false)`),
      /DENOMINATION_SUM_MISMATCH/
    );
    await assert.rejects(
      () => db.query(`SELECT public.fn_submit_blind_cash_count_atomic('2026-12-30', '{"500":2}'::jsonb, 1000, NULL, NULL, 5000, 'seed', NULL, false)`),
      /OPENING_FLOAT_OVERRIDE_FORBIDDEN/
    );
    await db.query(`SELECT public.fn_submit_blind_cash_count_atomic('2026-12-30', '{"500":2}'::jsonb, 1000, NULL, NULL, 2000, 'Day 1 seed', NULL, true)`);
    await assert.rejects(
      () => db.query(`SELECT public.fn_submit_blind_cash_count_atomic('2026-12-30', '{"500":3}'::jsonb, 1500, NULL, NULL, NULL, NULL, NULL, false)`),
      /RECOUNT_REASON_REQUIRED/
    );
    await db.query(`SELECT public.fn_submit_blind_cash_count_atomic('2026-12-30', '{"500":3}'::jsonb, 1500, NULL, 'Missed ₹500 note', NULL, NULL, NULL, false)`);
    const closedRow = await db.query(`SELECT counted_cash_before_tips, original_blind_count, recount_history FROM public.daily_cash_closings WHERE business_date = '2026-12-30'`);
    assert.equal(Number(closedRow.rows[0].counted_cash_before_tips), 1500);
    assert.equal(Number(closedRow.rows[0].original_blind_count.counted_cash), 1000);
    assert.equal(closedRow.rows[0].recount_history.length, 1);

    // Advance settlement RPC: requires invoice_no on applied_to_bill & blocks over-settlement
    const adv = await db.query(
      `INSERT INTO public.booking_advances (received_date, amount, payment_mode, guest_name)
       VALUES ('2026-12-28', 10000, 'Cash', 'Mehta Party') RETURNING id`
    );
    const advId = adv.rows[0].id;
    await assert.rejects(
      () => db.query(`SELECT public.fn_record_advance_settlement_atomic($1, '2026-12-30', 'applied_to_bill', 5000, NULL, NULL, NULL, NULL, NULL)`, [advId]),
      /INVOICE_NO_REQUIRED/
    );
    await assert.rejects(
      () => db.query(`SELECT public.fn_record_advance_settlement_atomic($1, '2026-12-30', 'applied_to_bill', 12000, 'INV-99', NULL, NULL, NULL, NULL)`, [advId]),
      /ADVANCE_OVER_SETTLED/
    );
    const settleRes = await db.query(
      `SELECT public.fn_record_advance_settlement_atomic($1, '2026-12-30', 'cash_refund', 4000, NULL, NULL, NULL, 'Cancelled', NULL) AS res`,
      [advId]
    );
    assert.ok(settleRes.rows[0].res.drawer_entry_id);
    assert.equal(Number(settleRes.rows[0].res.amount_refunded), 4000);
  } finally {
    await db.close();
  }
});

test('Static UI contracts: zero native <select>, zero cashier approver dropdown, zero Devanagari digits in new HI keys', () => {
  const files = [
    'src/app/operations/daily/page.tsx',
    'src/app/finance/expenses/page.tsx',
    'src/components/operations/cash-desk/WaiterTipGrid.tsx',
    'src/components/operations/cash-desk/CashDrawerSection.tsx',
    'src/components/operations/cash-desk/MidnightClosingSection.tsx',
    'src/components/operations/cash-desk/CashDeskWhatsappModal.tsx',
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(/<select[\s>]/i.test(src), false, `${rel} must not use native <select>`);
    assert.equal(src.includes('selectApprover'), false, `${rel} must not render cashier approver dropdown`);
  }

  const hiOps = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/locales/hi/operations.json'), 'utf8'));
  assert.equal(/[०-९]/.test(JSON.stringify(hiOps.cashDesk)), false, 'Hindi cashDesk strings must use Arabic digits 0-9 only');
});
