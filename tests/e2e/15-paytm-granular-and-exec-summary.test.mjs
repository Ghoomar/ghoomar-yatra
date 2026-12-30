import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { loadTsModule } from './helpers/ts-loader.mjs';

const ROOT = process.cwd();
const MIGRATION_PATH = path.join(
  ROOT,
  'supabase',
  'migrations',
  '20261230170000_paytm_granular_allocations_and_exec_splits.sql'
);
const migrationSql = fs.readFileSync(MIGRATION_PATH, 'utf8');

const { parsePetpoojaBuffer } = loadTsModule('src/lib/petpooja/parser.ts');
const {
  parsePaytmCsvText,
  isPaytmTransactionsHeader,
  derivePaytmModeGroup,
  stripPaytmQuotes,
  findUniqueExactBillMatch,
} = loadTsModule('src/lib/paytm/parser.ts');

test('Executive Summary parser sums multi-slab CGST/SGST and captures payment/order splits & performance indicators', () => {
  const htmlXls = `
    <html><body><table>
      <tr><td colspan="4">Executive Sales Summary</td></tr>
      <tr><td>Date:</td><td>28-12-2026</td></tr>
      <tr><td colspan="4">Success Orders</td></tr>
      <tr><td>Count</td><td>39</td></tr>
      <tr><td>Invoice Nos.</td><td>8001-8039</td></tr>
      <tr><td>Sub Total</td><td>73,830.69</td></tr>
      <tr><td>Discount</td><td>0.00</td></tr>
      <tr><td>CGST</td><td>1,844.12</td></tr>
      <tr><td>CGST</td><td>1.67</td></tr>
      <tr><td>SGST</td><td>1,844.12</td></tr>
      <tr><td>SGST</td><td>1.67</td></tr>
      <tr><td>Round Off</td><td>-7.27</td></tr>
      <tr><td>Grand Total</td><td>77,515.00</td></tr>
      <tr><td>Net Sales</td><td>73,830.69</td></tr>
      <tr><td colspan="4">Cancelled Orders</td></tr>
      <tr><td>Count</td><td>0</td></tr>
      <tr><td>Amount</td><td>0.00</td></tr>
      <tr><td colspan="4">Complimentary Orders</td></tr>
      <tr><td>Count</td><td>3</td></tr>
      <tr><td>Amount</td><td>833.00</td></tr>
      <tr><td colspan="4">Sales Return</td></tr>
      <tr><td>Count</td><td>0</td></tr>
      <tr><td>Amount</td><td>0.00</td></tr>
      <tr><td colspan="4">Performance Indicators</td></tr>
      <tr><td>Average Per Customer</td><td>341.48</td></tr>
      <tr><td>Average Per Bill</td><td>1,987.56</td></tr>
      <tr><td>Table Turn Around Time</td><td>35.29 minutes</td></tr>
      <tr><td colspan="4">Order Types</td></tr>
      <tr><td>Order</td><td>Count</td><td>Total</td><td>Net Sales</td></tr>
      <tr><td>Dine In</td><td>32</td><td>75,876.00</td><td>72,270.55</td></tr>
      <tr><td>Takeaway</td><td>7</td><td>1,639.00</td><td>1,560.14</td></tr>
      <tr><td>Snacks Stall</td><td>0</td><td>0.00</td><td>0.00</td></tr>
      <tr><td colspan="4">Payment Modes</td></tr>
      <tr><td>Payment Type</td><td>Total</td></tr>
      <tr><td>Cash</td><td>51,859.00</td></tr>
      <tr><td>UPI</td><td>20,518.00</td></tr>
      <tr><td>Card</td><td>4,184.00</td></tr>
      <tr><td>Due Payment</td><td>954.00</td></tr>
      <tr><td>Not Paid</td><td>0.00</td></tr>
      <tr><td>Lancho</td><td>0.00</td></tr>
    </table></body></html>
  `;

  const parsed = parsePetpoojaBuffer(Buffer.from(htmlXls, 'utf8'), 'exec_2026_12_28.xls');
  assert.equal(parsed.reportType, 'EXECUTIVE_SUMMARY');
  assert.equal(parsed.businessDate, '2026-12-28');
  const row = parsed.data[0];

  assert.equal(row.total_cgst, 1845.79);
  assert.equal(row.total_sgst, 1845.79);
  assert.equal(row.total_gst, 3691.58);
  assert.equal(row.total_tax, 3691.58);
  assert.equal(row.grand_total, 77515);
  assert.equal(row.net_sales, 73830.69);
  assert.equal(row.complimentary_count, 3);
  assert.equal(row.complimentary_amount, 833);
  assert.equal(row.sales_return_count, 0);
  assert.equal(row.avg_per_customer, 341.48);
  assert.equal(row.avg_per_bill, 1987.56);
  assert.equal(row.tta_avg_mins, 35.29);
  assert.equal(row.payment_cash, 51859);
  assert.equal(row.payment_upi, 20518);
  assert.equal(row.payment_card, 4184);
  assert.equal(row.payment_due, 954);
  assert.equal(row.payment_not_paid, 0);
  assert.equal(row.payment_lancho, 0);
  assert.equal(row.order_type_breakdown['Dine In'].count, 32);
  assert.equal(row.order_type_breakdown['Takeaway'].netSales, 1560.14);

  // Second multi-slab case (3,074.66 / 3,464.96 style)
  const htmlXls2 = `
    <html><body><table>
      <tr><td>Date:</td><td>29-12-2026</td></tr>
      <tr><td>Success Orders</td></tr>
      <tr><td>CGST</td><td>3,074.66</td></tr>
      <tr><td>CGST</td><td>390.30</td></tr>
      <tr><td>SGST</td><td>3,074.66</td></tr>
      <tr><td>SGST</td><td>390.30</td></tr>
      <tr><td>Net Sales</td><td>125,000.00</td></tr>
      <tr><td>Grand Total</td><td>131,929.92</td></tr>
    </table></body></html>
  `;
  const parsed2 = parsePetpoojaBuffer(Buffer.from(htmlXls2, 'utf8'), 'exec_2026_12_29.xls');
  assert.equal(parsed2.data[0].total_cgst, 3464.96);
  assert.equal(parsed2.data[0].total_sgst, 3464.96);
  assert.equal(parsed2.data[0].total_gst, 6929.92);
});

test('Paytm CSV parser handles minimal headers, slim exports, 35-digit quoted IDs, 7 modes, mode_group rule, 02:30 rollover, unsettled rows, UDF2 exclusion, refunds, and unique bill match', () => {
  assert.equal(isPaytmTransactionsHeader(['Transaction_ID', 'Transaction_Date', 'POS_ID', 'Payment_Mode', 'Amount']), true);
  assert.equal(isPaytmTransactionsHeader(['Invoice No', 'Date', 'Total']), false);

  assert.equal(stripPaytmQuotes("'20261201111212800110168792364512345'"), '20261201111212800110168792364512345');
  // mode_group comes strictly from Payment_Mode, never POS_ID
  assert.equal(derivePaytmModeGroup('UPI'), 'UPI');
  assert.equal(derivePaytmModeGroup('UPI_CREDIT_CARD'), 'UPI');
  assert.equal(derivePaytmModeGroup('UPI_CREDITLINE'), 'UPI');
  assert.equal(derivePaytmModeGroup('UPI_LITE'), 'UPI');
  assert.equal(derivePaytmModeGroup('UPI_PPIWALLET'), 'UPI');
  assert.equal(derivePaytmModeGroup('CREDIT_CARD'), 'Card');
  assert.equal(derivePaytmModeGroup('DEBIT_CARD'), 'Card');

  const csvFull = [
    'Transaction_ID,Transaction_Type,Transaction_Date,Status,POS_ID,Request_Type,Payment_Mode,Card_Scheme,Issuing_Bank,Amount,Commission,GST,Settled_Amount,Settled_Date,Payout_ID,UTR_No.,Customer_VPA,Reference_Transaction_ID,UDF2',
    // 01:03 AM IST rolls over to 2026-11-30; POS 27399500 + UPI must be mode_group='UPI'
    "'20261201111212800110168792364512345',ACQUIRING,2026-12-01 01:03:17,SUCCESS,'27399500',DYNAMIC_QR,UPI,,,500.00,0.00,0.00,500.00,2026-12-02 09:00:00,PAYOUT1,UTR001,guest@upi,,SECRET CARDHOLDER",
    // Credit card VISA with MDR + GST
    "'20261229111212800110168792364599999',ACQUIRING,2026-12-29 19:30:00,SUCCESS,'27399500',EDC,CREDIT_CARD,VISA,HDFC,3300.00,59.40,10.69,3229.91,2026-12-30 08:00:00,PAYOUT2,UTR002,,,ANOTHER NAME",
    // Unsettled same-day row
    "'20261230111212800110168792364500001',ACQUIRING,2026-12-30 14:10:00,SUCCESS,'Yatra',QR,UPI_CREDITLINE,,,1000.00,15.00,2.70,0.00,,,,buyer@paytm,,",
    // Refund row (signed negative amount)
    "'20261230111212800110168792364500002',REFUND,2026-12-30 15:00:00,SUCCESS,'Yatra',REFUND,UPI,,,200.00,0.00,0.00,0.00,,,,guest@upi,'20261201111212800110168792364512345',",
    // Non-SUCCESS row must be skipped
    "'20261230111212800110168792364500003',ACQUIRING,2026-12-30 15:10:00,FAILURE,'Yatra',QR,UPI,,,400.00,0.00,0.00,0.00,,,,,,",
  ].join('\n');

  const res = parsePaytmCsvText(csvFull, 'paytm_dec.csv');
  assert.equal(res.totalRows, 5);
  assert.equal(res.skippedByStatus.FAILURE, 1);
  assert.equal(res.transactions.length, 4);

  const t1 = res.transactions[0];
  assert.equal(t1.transaction_id, '20261201111212800110168792364512345');
  assert.equal(t1.business_date, '2026-11-30');
  assert.equal(t1.pos_id, '27399500');
  assert.equal(t1.mode_group, 'UPI');
  assert.equal(t1.is_settled, true);
  assert.equal('udf2' in t1, false);
  assert.equal(JSON.stringify(res).includes('SECRET CARDHOLDER'), false);

  const t2 = res.transactions[1];
  assert.equal(t2.mode_group, 'Card');
  assert.equal(t2.card_scheme, 'VISA');
  assert.equal(t2.issuing_bank, 'HDFC');
  assert.equal(t2.expected_net_amount, 3229.91);

  const t3 = res.transactions[2];
  assert.equal(t3.payment_mode, 'UPI_CREDITLINE');
  assert.equal(t3.settled_at, null);
  assert.equal(t3.is_settled, false);
  assert.equal(t3.settled_amount, 0);
  assert.equal(t3.expected_net_amount, 982.3);

  const t4 = res.transactions[3];
  assert.equal(t4.transaction_type, 'REFUND');
  assert.equal(t4.amount, -200);
  assert.equal(t4.reference_transaction_id, '20261201111212800110168792364512345');

  // Slim export missing optional columns
  const csvSlim = [
    'Transaction_ID,Transaction_Date,POS_ID,Payment_Mode,Amount',
    'TXN_SLIM_1,2026-12-29 12:00:00,Advance,UPI,5000',
  ].join('\n');
  const slimRes = parsePaytmCsvText(csvSlim, 'slim.csv');
  assert.equal(slimRes.transactions.length, 1);
  assert.equal(slimRes.transactions[0].pos_id, 'Advance');
  assert.equal(slimRes.transactions[0].amount, 5000);
  assert.equal(slimRes.transactions[0].is_settled, false);
  assert.equal(slimRes.transactions[0].settled_at, null);

  // Unique exact bill match (±₹1, ±45 min)
  const candidates = [
    { id: 'o1', invoice_no: '8010', business_date: '2026-12-29', order_timestamp: '2026-12-29T14:00:00Z', grand_total: 1000, status: 'Success' },
    { id: 'o2', invoice_no: '8011', business_date: '2026-12-29', order_timestamp: '2026-12-29T14:05:00Z', grand_total: 1000, status: 'Success' },
  ];
  assert.equal(
    findUniqueExactBillMatch({ transaction_type: 'ACQUIRING', amount: 1000, transaction_at: '2026-12-29T14:02:00Z' }, [candidates[0]])?.invoice_no,
    '8010'
  );
  // Ambiguous tie returns null
  assert.equal(
    findUniqueExactBillMatch({ transaction_type: 'ACQUIRING', amount: 1000, transaction_at: '2026-12-29T14:02:00Z' }, candidates),
    null
  );
});

test('Migration is pg-safeupdate compliant, idempotent on double-run, and supports split UTRs, unassigned advances, and multi-allocations', async () => {
  // Static pg-safeupdate check: every UPDATE/DELETE must have WHERE
  const statements = migrationSql.split(';').map((s) => s.trim()).filter(Boolean);
  for (const stmt of statements) {
    const clean = stmt.replace(/--[^\n]*/g, '');
    if (/\bUPDATE\s+(public\.)?[a-z_]+\s+SET\b/i.test(clean) && !/\bWHERE\b/i.test(clean)) {
      assert.fail(`Unqualified UPDATE found in migration:\n${clean.slice(0, 200)}`);
    }
    if (/\bDELETE\s+FROM\s+(public\.)?[a-z_]+/i.test(clean) && !/\bWHERE\b/i.test(clean)) {
      assert.fail(`Unqualified DELETE found in migration:\n${clean.slice(0, 200)}`);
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
      CREATE OR REPLACE FUNCTION public.is_admin() RETURNS BOOLEAN LANGUAGE sql AS $$ SELECT true $$;
      CREATE OR REPLACE FUNCTION public.has_permission(p TEXT) RETURNS BOOLEAN LANGUAGE sql AS $$ SELECT true $$;
      CREATE TABLE public.sales_executive_summaries (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        business_date DATE UNIQUE NOT NULL,
        net_sales NUMERIC(12,2) DEFAULT 0,
        grand_total NUMERIC(12,2) DEFAULT 0
      );
    `);

    // Double-run idempotency
    await db.exec(migrationSql);
    await db.exec(migrationSql);

    // 1. Insert acquiring transaction of ₹3,300
    const txnRes = await db.query(`
      INSERT INTO public.paytm_transactions (
        transaction_id, transaction_type, transaction_at, business_date, status,
        pos_id, channel_bucket, payment_mode, mode_group, amount, commission, gst_on_fee,
        expected_net_amount, unallocated_amount, allocation_status
      ) VALUES (
        'TXN_SPLIT_3300', 'ACQUIRING', '2026-12-29T13:00:00Z', '2026-12-29', 'SUCCESS',
        '27399500', 'card_machine', 'CREDIT_CARD', 'Card', 3300.00, 59.40, 10.69,
        3229.91, 3300.00, 'unresolved'
      ) RETURNING id
    `);
    const txnId = txnRes.rows[0].id;

    // 2. Multi-allocation split: ₹3,100 bill_payment + ₹200 digital_tip -> resolved
    const allocRes = await db.query(
      `SELECT public.fn_replace_paytm_allocations_atomic($1, $2::jsonb, NULL) AS res`,
      [
        txnId,
        JSON.stringify([
          { amount: 3100, allocation_type: 'bill_payment', invoice_no: '8015', match_source: 'manual' },
          { amount: 200, allocation_type: 'digital_tip', notes: 'Waiter tip', match_source: 'manual' },
        ]),
      ]
    );
    assert.equal(allocRes.rows[0].res.allocation_status, 'resolved');
    assert.equal(Number(allocRes.rows[0].res.unallocated_amount), 0);

    // Over-allocation (> ₹3,300) must reject with OVER_ALLOCATED
    await assert.rejects(
      () =>
        db.query(
          `SELECT public.fn_replace_paytm_allocations_atomic($1, $2::jsonb, NULL)`,
          [txnId, JSON.stringify([{ amount: 3400, allocation_type: 'bill_payment' }])]
        ),
      /OVER_ALLOCATED/
    );

    // 3. Split UTR settlement refresh across 2 distinct UTR batches
    await db.query(
      `INSERT INTO public.paytm_settlement_entries (paytm_transaction_id, payout_id, utr_no, payout_date, settled_at, settled_amount)
       VALUES
         ($1, 'P1', 'UTR_A', '2026-12-30', '2026-12-30T06:00:00Z', 2000.00),
         ($1, 'P2', 'UTR_B', '2026-12-31', '2026-12-31T08:30:00Z', 1229.91)`,
      [txnId]
    );
    await db.query(`SELECT public.fn_sync_paytm_settlement_summary(ARRAY[$1]::uuid[])`, [txnId]);

    const afterSettle = await db.query(
      `SELECT settled_amount, is_settled, settled_at, allocation_status FROM public.paytm_transactions WHERE id = $1`,
      [txnId]
    );
    assert.equal(Number(afterSettle.rows[0].settled_amount), 3229.91);
    assert.equal(afterSettle.rows[0].is_settled, true);
    assert.equal(afterSettle.rows[0].allocation_status, 'resolved');

    // 4. Unassigned Advance QR flow
    const advTxn = await db.query(`
      INSERT INTO public.paytm_transactions (
        transaction_id, transaction_type, transaction_at, business_date, status,
        pos_id, channel_bucket, payment_mode, mode_group, customer_vpa, amount, commission, gst_on_fee,
        expected_net_amount, unallocated_amount, allocation_status
      ) VALUES (
        'TXN_ADV_5000', 'ACQUIRING', '2026-12-29T10:00:00Z', '2026-12-29', 'SUCCESS',
        'Advance', 'advance', 'UPI', 'UPI', 'party@okicici', 5000.00, 0, 0,
        5000.00, 5000.00, 'unresolved'
      ) RETURNING id
    `);
    const advTxnId = advTxn.rows[0].id;
    const advRow = await db.query(
      `INSERT INTO public.booking_advances (received_date, amount, payment_mode, paytm_transaction_id, payer_vpa)
       VALUES ('2026-12-29', 5000.00, 'UPI', $1, 'party@okicici')
       RETURNING id, guest_name, customer_id, booking_id, assignment_status, lifecycle_status, payer_vpa`,
      [advTxnId]
    );
    assert.equal(advRow.rows[0].guest_name, null);
    assert.equal(advRow.rows[0].customer_id, null);
    assert.equal(advRow.rows[0].booking_id, null);
    assert.equal(advRow.rows[0].assignment_status, 'unassigned');
    assert.equal(advRow.rows[0].lifecycle_status, 'held');
    assert.equal(advRow.rows[0].payer_vpa, 'party@okicici');

    await db.query(
      `SELECT public.fn_replace_paytm_allocations_atomic($1, $2::jsonb, NULL)`,
      [
        advTxnId,
        JSON.stringify([
          {
            amount: 5000,
            allocation_type: 'booking_advance',
            booking_advance_id: advRow.rows[0].id,
            match_source: 'auto_pos_rule',
          },
        ]),
      ]
    );
    const advAfter = await db.query(
      `SELECT allocation_status, unallocated_amount FROM public.paytm_transactions WHERE id = $1`,
      [advTxnId]
    );
    assert.equal(advAfter.rows[0].allocation_status, 'resolved');
    assert.equal(Number(advAfter.rows[0].unallocated_amount), 0);
  } finally {
    await db.close();
  }
});

test('Static UI contracts: zero native <select> in PaytmSettlementsPanel and zero Devanagari digits in new HI keys', () => {
  const panelSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'components', 'sales', 'PaytmSettlementsPanel.tsx'),
    'utf8'
  );
  assert.equal(/<select[\s>]/i.test(panelSrc), false, 'PaytmSettlementsPanel must not use native <select>');

  const hiFinance = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'src', 'locales', 'hi', 'finance.json'), 'utf8')
  );
  const serializedPaytmHi = JSON.stringify({
    paytm: hiFinance.sales.paytm,
    tab: hiFinance.sales.tabs.paytm,
    summary: hiFinance.sales.import.queue.paytmSummary,
    type: hiFinance.sales.import.queue.detectedTypes.PAYTM_TRANSACTIONS,
    fee: hiFinance.profitability.paytmGatewayFees,
  });
  assert.equal(/[०-९]/.test(serializedPaytmHi), false, 'Hindi Paytm strings must use Arabic digits 0-9 only');
});
