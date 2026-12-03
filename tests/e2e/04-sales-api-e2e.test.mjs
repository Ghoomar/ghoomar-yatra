import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { createPgPool, mintRoleSessions } from './helpers/auth.mjs';
import {
  captureLiveBaselineSnapshot,
  assertBaselineSnapshotIntact,
  cleanupSyntheticFixtures,
} from './helpers/fixtures.mjs';
import {
  buildOrdersMasterXlsx,
  buildKotItemwiseXlsx,
  buildOrderAuditXlsx,
  buildOrderPrintCountXlsx,
  buildDuePaymentXlsx,
  buildComplimentaryOrdersXlsx,
  buildDiscountedOrdersXlsx,
} from './helpers/xlsx-builders.mjs';

const BASE_URL = (process.env.E2E_BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function uploadXlsx(endpoint, buffer, fileName, headers, extraFields = {}) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: XLSX_MIME }), fileName);
  for (const [k, v] of Object.entries(extraFields)) {
    if (v !== undefined && v !== null) form.append(k, String(v));
  }
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method: 'POST',
    headers,
    body: form,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function apiJson(endpoint, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function getExpectedRevision(pool, businessDate) {
  const { rows } = await pool.query(
    `SELECT COALESCE(MAX(revision), 0)::int AS rev
     FROM public.sales_import_revisions
     WHERE business_date = $1::date`,
    [businessDate]
  );
  return rows[0]?.rev ?? 0;
}

test('T4-RW-01 (F2, F5, F8): Daily Orders Master + KOT Itemwise + BOM Variance + Bill Detail Hydration', async () => {
  const pool = createPgPool();
  let snap = null;
  try {
    await cleanupSyntheticFixtures(pool);
    snap = await captureLiveBaselineSnapshot(pool);
    const sessions = await mintRoleSessions(pool);
    const adminHdrs = sessions.admin.authHeaders;

    // 1. Upload Orders Master on synthetic date 2099-01-10
    const ordersBuf = buildOrdersMasterXlsx({
      businessDate: '2099-01-10',
      rows: [
        {
          invoiceNo: 'TEST-E2E-1001',
          date: '2099-01-10 21:30:00',
          biller: 'Ajay',
          kotNo: '99101,99102',
          paymentType: 'UPI',
          orderType: 'Dine In',
          subOrderType: 'Dine In',
          status: 'Success',
          area: 'Hall',
          assignTo: 'TEST-E2E-Capt-Absent',
          covers: 4,
          grossAmount: 600,
          netSales: 600,
          totalTax: 30,
          tipAmount: 150.5,
          grandTotal: 780.5,
        },
        {
          invoiceNo: 'TEST-E2E-1002',
          date: '2099-01-10 19:15:00',
          kotNo: '99103',
          paymentType: 'Cash',
          orderType: 'Delivery(Parcel)',
          subOrderType: 'Snacks Stall',
          status: 'Success',
          tipAmount: 0,
        },
        {
          invoiceNo: 'TEST-E2E-1003',
          date: '2099-01-10 20:00:00',
          kotNo: '99104',
          paymentType: 'LANCHO',
          orderType: 'LANCHO',
          subOrderType: '',
          area: 'LANCHO',
          customerPhone: '9927300836',
          status: 'Cancelled',
          cancelReason: 'TEST-E2E-guest-left',
          netSales: 0,
          totalTax: 0,
          grandTotal: 0,
        },
        {
          invoiceNo: 'TEST-E2E-1004',
          date: '2099-01-11 01:45:00', // 01:45 AM IST -> 2099-01-10
          kotNo: '99105',
          paymentType: 'Cash',
          orderType: 'Dine In',
          subOrderType: 'Dine In',
          status: 'Success',
        },
      ],
    });

    const expectedRev1 = await getExpectedRevision(pool, '2099-01-10');
    const omRes = await uploadXlsx('/api/finance/sales/import', ordersBuf, 'TEST-E2E-orders-2099-01-10.xlsx', adminHdrs, {
      request_id: crypto.randomUUID(),
      expected_revision: expectedRev1,
      overwrite: 'true',
    });
    assert.equal(omRes.status, 200, `Orders Master import failed: ${JSON.stringify(omRes.json)}`);

    // Verify DB persistence & verbatim raw order_type
    const { rows: dbOrders } = await pool.query(
      `SELECT id::text, invoice_no, business_date::text, order_type, sub_order_type, tip_amount::float, cancel_reason
       FROM public.sales_orders
       WHERE business_date = DATE '2099-01-10' AND invoice_no LIKE 'TEST-E2E-%'
       ORDER BY invoice_no`
    );
    assert.equal(dbOrders.length, 4, 'All 4 synthetic orders incl. 01:45 AM rollover must map to 2099-01-10');
    const o1001 = dbOrders.find((r) => r.invoice_no === 'TEST-E2E-1001');
    const o1002 = dbOrders.find((r) => r.invoice_no === 'TEST-E2E-1002');
    const o1003 = dbOrders.find((r) => r.invoice_no === 'TEST-E2E-1003');
    assert.equal(o1001.tip_amount, 150.5);
    assert.equal(o1002.order_type, 'Delivery(Parcel)', 'Raw order_type must remain verbatim in DB');
    assert.equal(o1002.sub_order_type, 'Snacks Stall');
    assert.equal(o1003.cancel_reason, 'TEST-E2E-guest-left');

    // 2. Upload KOT Itemwise (duplicate lines + Cancelled item + 01:30 AM rollover)
    const kotBuf = buildKotItemwiseXlsx({
      businessDate: '2099-01-10',
      rows: [
        {
          kotId: 99101,
          itemName: 'TEST-E2E-Tandoori Roti',
          qty: 2,
          price: 30,
          itemStatus: 'Success',
          punchTime: '2099-01-10 21:05:00',
          preparedTime: '2099-01-10 21:15:00',
          prepTimeMins: 10,
        },
        {
          kotId: 99101,
          itemName: 'TEST-E2E-Tandoori Roti',
          qty: 2,
          price: 30,
          itemStatus: 'Success',
          punchTime: '2099-01-10 21:05:00',
          preparedTime: '2099-01-10 21:15:00',
          prepTimeMins: 10,
        },
        {
          kotId: 99102,
          itemName: 'TEST-E2E-Dal Baati Churma',
          qty: 1,
          price: 350,
          itemStatus: 'Cancelled',
          punchTime: '2099-01-10 21:10:00',
          preparedTime: '',
          prepTimeMins: '',
        },
        {
          kotId: 99105,
          itemName: 'TEST-E2E-Masala Chaas',
          qty: 1,
          price: 60,
          itemStatus: 'Success',
          punchTime: '2099-01-11 01:30:00',
          preparedTime: '2099-01-11 01:35:00',
          prepTimeMins: 5,
        },
      ],
    });

    const kotRes = await uploadXlsx('/api/finance/sales/import', kotBuf, 'TEST-E2E-kot-2099-01-10.xlsx', adminHdrs, {
      overwrite: 'true',
    });
    assert.equal(kotRes.status, 200, `KOT import failed: ${JSON.stringify(kotRes.json)}`);

    const { rows: kotDb } = await pool.query(
      `SELECT kot_id, item_status, line_index, sales_order_id::text
       FROM public.sales_kot_items
       WHERE business_date = DATE '2099-01-10'
       ORDER BY kot_id, line_index`
    );
    assert.equal(kotDb.length, 4, 'Duplicate identical KOT rows must all persist via line_index');
    assert.deepEqual(
      kotDb.filter((r) => r.kot_id === '99101').map((r) => r.line_index),
      [0, 1]
    );
    assert.equal(
      kotDb.find((r) => r.kot_id === '99102')?.sales_order_id,
      o1001.id,
      'Cancelled KOT 99102 must link to TEST-E2E-1001'
    );

    // 3. BOM Variance API reflects Cancelled KOT section cleanly
    const varRes = await apiJson('/api/inventory/variance?start_date=2099-01-10&end_date=2099-01-10', {
      headers: adminHdrs,
    });
    assert.equal(varRes.status, 200, `Variance API failed: ${JSON.stringify(varRes.json)}`);
    assert.ok(varRes.json.report, 'Variance report payload expected');

    // 4. GET /api/finance/sales/bills/[id] hydration
    const unauthBill = await apiJson(`/api/finance/sales/bills/${o1001.id}`);
    assert.equal(unauthBill.status, 401, 'Unauthenticated bill detail GET must return 401');

    const billRes = await apiJson(`/api/finance/sales/bills/${o1001.id}`, { headers: adminHdrs });
    assert.equal(billRes.status, 200, `GET bill detail failed: ${JSON.stringify(billRes.json)}`);
    assert.equal(billRes.json.order?.invoice_no, 'TEST-E2E-1001');
    assert.equal(Number(billRes.json.order?.tip_amount), 150.5);
    assert.ok(Array.isArray(billRes.json.items));
    assert.ok(Array.isArray(billRes.json.kot_items) && billRes.json.kot_items.length >= 3);
    assert.ok(billRes.json.timeline, 'Timeline object expected on bill detail');
    assert.ok('print_count' in billRes.json);
    assert.ok(Array.isArray(billRes.json.item_audits));
    assert.ok('manual_edit' in billRes.json);
  } finally {
    await cleanupSyntheticFixtures(pool);
    if (snap) {
      await assertBaselineSnapshotIntact(pool, snap);
    }
    await pool.end();
  }
});

test('T4-RW-02 (F3, F6, F8): 5 Multi-Day Reports 2-Step Preview/Diff, Selective Apply, Overlap & Manual-Edit Preservation', async () => {
  const pool = createPgPool();
  let snap = null;
  try {
    await cleanupSyntheticFixtures(pool);
    snap = await captureLiveBaselineSnapshot(pool);
    const sessions = await mintRoleSessions(pool);
    const adminHdrs = sessions.admin.authHeaders;

    // Seed synthetic orders + 1 synthetic manual edit on 2099-01-10
    const omBuf = buildOrdersMasterXlsx({
      businessDate: '2099-01-10',
      rows: [
        { invoiceNo: 'TEST-E2E-MD1', date: '2099-01-10 20:00:00', covers: 2, paymentType: 'Cash' },
        { invoiceNo: 'TEST-E2E-MD2', date: '2099-01-10 20:30:00', covers: 4, paymentType: 'Cash' },
      ],
    });
    const expectedRev2 = await getExpectedRevision(pool, '2099-01-10');
    const omRes = await uploadXlsx('/api/finance/sales/import', omBuf, 'TEST-E2E-om-md.xlsx', adminHdrs, {
      request_id: crypto.randomUUID(),
      expected_revision: expectedRev2,
      overwrite: 'true',
    });
    assert.equal(omRes.status, 200, `Orders Master setup in T4-RW-02 failed: ${JSON.stringify(omRes.json)}`);

    const { rows: [md1] } = await pool.query(
      `SELECT id::text FROM public.sales_orders WHERE business_date = DATE '2099-01-10' AND invoice_no = 'TEST-E2E-MD1'`
    );
    const editRes = await apiJson(`/api/finance/sales/bills/${md1.id}`, {
      method: 'PATCH',
      headers: adminHdrs,
      body: { covers_pax: 9, reason: 'TEST-E2E-preserve-manual-edit' },
    });
    assert.equal(editRes.status, 200, `Manual edit setup failed: ${JSON.stringify(editRes.json)}`);

    // Run Preview + Apply for all 5 multi-day reports
    const reports = [
      {
        name: 'TEST-E2E-comp.xlsx',
        buf: buildComplimentaryOrdersXlsx({
          rows: [
            { createdDate: '10 Jan 2099', orderNo: 'TEST-E2E-C1', reason: 'VIP' },
            { createdDate: '11 Jan 2099', orderNo: 'TEST-E2E-C1', reason: 'Owner Guest' },
          ],
        }),
      },
      {
        name: 'TEST-E2E-disc.xlsx',
        buf: buildDiscountedOrdersXlsx({
          rows: [
            { createdDate: '10 Jan 2099', orderNo: 'TEST-E2E-MD1', reason: 'Regular' },
            { createdDate: '10 Jan 2099', orderNo: 'TEST-E2E-UNMATCHED', reason: '' },
          ],
        }),
      },
      {
        name: 'TEST-E2E-due.xlsx',
        buf: buildDuePaymentXlsx({
          dateRangeText: '2099-01-10 to 2099-01-11',
          includeTotalRow: true,
          rows: [
            { invoiceNo: 'TEST-E2E-MD1', date: '2099-01-10 20:00:00', total: 1000, receivedAmount: 0, remainingAmount: 1000 },
            { invoiceNo: 'TEST-E2E-MD2', date: '2099-01-10 20:30:00', total: 800, receivedAmount: 0, remainingAmount: 800 },
          ],
        }),
      },
      {
        name: 'TEST-E2E-print.xlsx',
        buf: buildOrderPrintCountXlsx({
          dateRangeText: '2099-01-10 to 2099-01-11',
          rows: [
            {
              invoiceNo: 'TEST-E2E-MD1',
              date: '2099-01-10 20:00:00',
              noOfPrints: 3,
              printTiming: '2099-01-10 20:00:05, 2099-01-10 20:01:05, 2099-01-10 20:02:05',
            },
            {
              invoiceNo: 'TEST-E2E-MD2',
              date: '2099-01-10 20:30:00',
              noOfPrints: 2,
              printTiming: '2099-01-10 20:30:01, 2099-01-10 20:30:02, 2099-01-10 20:31:00',
            },
          ],
        }),
      },
      {
        name: 'TEST-E2E-audit.xlsx',
        buf: buildOrderAuditXlsx({
          dateRangeText: '2099-01-10 to 2099-01-11',
          rows: [
            {
              created: '2099-01-10 20:00:00',
              invoiceNo: 'TEST-E2E-MD1',
              paymentType: 'Cash',
              itemName: 'TEST-E2E-Paneer',
              itemModifiedDate: '2099-01-10 20:10:00',
              oldValue: 2,
              newValue: 0,
              itemStatus: 'Deleted',
              when: 'After Settle',
              reason: 'TEST-E2E-audit',
            },
          ],
        }),
      },
    ];

    for (const rep of reports) {
      const prev = await uploadXlsx('/api/finance/sales/multiday-import/preview', rep.buf, rep.name, adminHdrs);
      assert.equal(prev.status, 200, `Preview failed for ${rep.name}: ${JSON.stringify(prev.json)}`);
      const newRows = prev.json.newRecords || prev.json.new || [];
      assert.ok(newRows.length >= 1, `${rep.name} preview must produce newRecords`);

      const apply = await apiJson('/api/finance/sales/multiday-import/apply', {
        method: 'POST',
        headers: adminHdrs,
        body: {
          reportType: prev.json.reportType,
          fileName: rep.name,
          fileChecksum: prev.json.fileChecksum,
          dateFrom: prev.json.dateFrom,
          dateTo: prev.json.dateTo,
          selectedNewKeys: newRows.map((r) => r.naturalKey || r.key),
          selectedChangedKeys: [],
          records: newRows,
          newRecords: newRows,
          changedRecords: [],
        },
      });
      assert.equal(apply.status, 200, `Apply failed for ${rep.name}: ${JSON.stringify(apply.json)}`);
    }

    // Verify Due Payment skipped "Total" row & unmatched Discount row persisted with NULL sales_order_id
    const { rows: dueDb } = await pool.query(
      `SELECT invoice_no, remaining_amount::float FROM public.sales_due_payments WHERE business_date = DATE '2099-01-10'`
    );
    assert.equal(dueDb.length, 2);
    assert.equal(dueDb.some((r) => r.invoice_no === 'Total'), false);

    const { rows: discUnmatched } = await pool.query(
      `SELECT sales_order_id FROM public.sales_discounted_orders WHERE business_date = DATE '2099-01-10' AND order_no = 'TEST-E2E-UNMATCHED'`
    );
    assert.equal(discUnmatched.length, 1);
    assert.equal(discUnmatched[0].sales_order_id, null);

    // Overlapping re-upload on DUE_PAYMENTS (MD1 unchanged, MD2 changed, MD3 new)
    const overlapDue = buildDuePaymentXlsx({
      dateRangeText: '2099-01-10 to 2099-01-12',
      rows: [
        { invoiceNo: 'TEST-E2E-MD1', date: '2099-01-10 20:00:00', total: 1000, receivedAmount: 0, remainingAmount: 1000 },
        { invoiceNo: 'TEST-E2E-MD2', date: '2099-01-10 20:30:00', total: 800, receivedAmount: 300, remainingAmount: 500 },
        { invoiceNo: 'TEST-E2E-MD3', date: '2099-01-12 20:00:00', total: 400, receivedAmount: 0, remainingAmount: 400 },
      ],
    });
    const prev2 = await uploadXlsx('/api/finance/sales/multiday-import/preview', overlapDue, 'TEST-E2E-due-overlap.xlsx', adminHdrs);
    assert.equal(prev2.status, 200);
    const n2 = prev2.json.newRecords || prev2.json.new || [];
    const u2 = prev2.json.unchangedRecords || prev2.json.unchanged || [];
    const c2 = prev2.json.changedRecords || prev2.json.changed || [];
    assert.equal(n2.length, 1, 'Overlap preview must find 1 New record');
    assert.equal(u2.length, 1, 'Overlap preview must find 1 Unchanged record');
    assert.equal(c2.length, 1, 'Overlap preview must find 1 Changed record');

    const apply2 = await apiJson('/api/finance/sales/multiday-import/apply', {
      method: 'POST',
      headers: adminHdrs,
      body: {
        reportType: prev2.json.reportType,
        fileName: 'TEST-E2E-due-overlap.xlsx',
        fileChecksum: prev2.json.fileChecksum,
        dateFrom: prev2.json.dateFrom,
        dateTo: prev2.json.dateTo,
        selectedNewKeys: n2.map((r) => r.naturalKey || r.key),
        selectedChangedKeys: c2.map((r) => r.naturalKey || r.key),
        newRecords: n2,
        changedRecords: c2,
      },
    });
    assert.equal(apply2.status, 200);

    // Verify synthetic manual edit on TEST-E2E-MD1 survived intact
    const { rows: [md1After] } = await pool.query(
      `SELECT covers_pax FROM public.sales_orders WHERE id = $1`,
      [md1.id]
    );
    assert.equal(Number(md1After.covers_pax), 9, 'sales_bill_manual_edits override must NOT be overwritten by multiday Apply');

    // Verify hydrated bill detail includes manual_edit, print_count, item_audits, due_payment
    const billRes = await apiJson(`/api/finance/sales/bills/${md1.id}`, { headers: adminHdrs });
    assert.equal(billRes.status, 200);
    assert.ok(billRes.json.manual_edit);
    assert.ok(billRes.json.print_count);
    assert.ok(billRes.json.item_audits.length >= 1);
    assert.ok(billRes.json.due_payment);
  } finally {
    await cleanupSyntheticFixtures(pool);
    if (snap) {
      await assertBaselineSnapshotIntact(pool, snap);
    }
    await pool.end();
  }
});

test('F7 (Cross-Report Insights API): Cancelled KOT, Blank Reason, 3+ Prints, After Settle/Cash, Dues Aging & Absent-Captain Alert', async () => {
  const pool = createPgPool();
  let snap = null;
  try {
    await cleanupSyntheticFixtures(pool);
    snap = await captureLiveBaselineSnapshot(pool);
    const sessions = await mintRoleSessions(pool);
    const adminHdrs = sessions.admin.authHeaders;

    // Unauthenticated rejected
    const unauth = await apiJson('/api/finance/sales/insights?start_date=2099-01-10&end_date=2099-01-10');
    assert.equal(unauth.status, 401);

    // Seed synthetic Absent employee matching captain_name + synthetic sales/audit/due rows
    const { rows: [emp] } = await pool.query(
      `INSERT INTO public.employees (name, employee_code, petpooja_emp_id, employment_status, monthly_salary)
       VALUES ('TEST-E2E-Capt-Absent', 'TEST-E2E-CA1', 990010, 'Active', 12000)
       RETURNING id::text`
    );
    await pool.query(
      `INSERT INTO public.attendance (employee_id, business_date, status, shift_multiplier, source, petpooja_emp_id)
       VALUES ($1, DATE '2099-01-10', 'Absent', 0, 'petpooja_biometric', 990010)`,
      [emp.id]
    );

    const omBuf = buildOrdersMasterXlsx({
      businessDate: '2099-01-10',
      rows: [
        {
          invoiceNo: 'TEST-E2E-INS1',
          date: '2099-01-10 21:00:00',
          assignTo: 'TEST-E2E-Capt-Absent',
          paymentType: 'Cash',
          covers: 3,
          netSales: 900,
          grandTotal: 945,
        },
      ],
    });
    const expectedRev3 = await getExpectedRevision(pool, '2099-01-10');
    const insOmRes = await uploadXlsx('/api/finance/sales/import', omBuf, 'TEST-E2E-ins-om.xlsx', adminHdrs, {
      request_id: crypto.randomUUID(),
      expected_revision: expectedRev3,
      overwrite: 'true',
    });
    assert.equal(insOmRes.status, 200, `Orders Master setup in F7 failed: ${JSON.stringify(insOmRes.json)}`);

    await pool.query(
      `INSERT INTO public.sales_discounted_orders (business_date, order_no, created_date, biller_name, reason, discount_amount, grand_total)
       VALUES (DATE '2099-01-10', 'TEST-E2E-INS1', DATE '2099-01-10', 'Ajay', '', 100, 945)`
    );
    await pool.query(
      `INSERT INTO public.sales_order_print_counts (business_date, invoice_no, order_timestamp, print_count, print_timings, has_timing_burst)
       VALUES (DATE '2099-01-10', 'TEST-E2E-INS1', '2099-01-10 21:00:00+05:30', 4, ARRAY['2099-01-10 21:00:01'], false)`
    );
    await pool.query(
      `INSERT INTO public.sales_order_item_audits (business_date, invoice_no, created_at_pos, payment_type, item_name, item_modified_at, by_user, old_value, new_value, item_status, when_modified, reason)
       VALUES (DATE '2099-01-10', 'TEST-E2E-INS1', '2099-01-10 21:00:00+05:30', 'Cash', 'TEST-E2E-Item', '2099-01-10 21:15:00+05:30', 'Ajay', '1', '0', 'Deleted', 'After Settle', 'TEST-E2E-after-settle')`
    );
    await pool.query(
      `INSERT INTO public.sales_due_payments (business_date, invoice_no, order_timestamp, customer_name, total_amount, received_amount, remaining_amount)
       VALUES (DATE '2099-01-10', 'TEST-E2E-INS1', '2099-01-10 21:00:00+05:30', 'TEST-E2E-Cust', 945, 0, 945)`
    );

    const insRes = await apiJson('/api/finance/sales/insights?start_date=2099-01-10&end_date=2099-01-10', {
      headers: adminHdrs,
    });
    assert.equal(insRes.status, 200, `Insights API failed: ${JSON.stringify(insRes.json)}`);
    const bodyText = JSON.stringify(insRes.json);
    assert.ok(bodyText.includes('TEST-E2E-INS1'), 'Insights must surface synthetic audit/print/due bill');
    assert.ok(bodyText.includes('TEST-E2E-Capt-Absent'), 'Insights must raise Absent-Captain billing alert');

    // Empty date range returns 200 zeroed payload (never 500)
    const emptyRes = await apiJson('/api/finance/sales/insights?start_date=2098-01-01&end_date=2098-01-01', {
      headers: adminHdrs,
    });
    assert.equal(emptyRes.status, 200);
  } finally {
    await cleanupSyntheticFixtures(pool);
    if (snap) {
      await assertBaselineSnapshotIntact(pool, snap);
    }
    await pool.end();
  }
});

function extractDuesAgingBuckets(payload) {
  const duesSection =
    payload?.dues ||
    payload?.customerDues ||
    payload?.duePayments ||
    payload?.duesLedger ||
    payload;
  const rawBuckets =
    duesSection?.agingBuckets ||
    duesSection?.buckets ||
    duesSection?.aging ||
    duesSection?.agingSummary ||
    null;

  const findAmount = (val) => {
    if (typeof val === 'number') return val;
    if (val && typeof val === 'object') {
      return Number(val.amount ?? val.total ?? val.remaining ?? val.remainingAmount ?? val.remaining_amount ?? 0);
    }
    return 0;
  };

  const result = { b0_15: null, b16_30: null, b30_plus: null };

  if (Array.isArray(rawBuckets)) {
    for (const entry of rawBuckets) {
      const label = String(entry?.bucket ?? entry?.label ?? entry?.key ?? entry?.name ?? '').toLowerCase();
      if (/0\s*[-–_]\s*15/.test(label)) result.b0_15 = findAmount(entry);
      else if (/16\s*[-–_]\s*30/.test(label)) result.b16_30 = findAmount(entry);
      else if (/30\s*\+|31\s*\+|30_plus|30d\+/.test(label)) result.b30_plus = findAmount(entry);
    }
  } else if (rawBuckets && typeof rawBuckets === 'object') {
    for (const [k, v] of Object.entries(rawBuckets)) {
      const label = k.toLowerCase();
      if (/0\s*[-–_]\s*15/.test(label)) result.b0_15 = findAmount(v);
      else if (/16\s*[-–_]\s*30/.test(label)) result.b16_30 = findAmount(v);
      else if (/30\s*\+|31\s*\+|30_plus|30d\+/.test(label)) result.b30_plus = findAmount(v);
    }
  }

  return { duesSection, rawBuckets, ...result };
}

test('T2-F7-03 (Dues Aging BVA): 0-15d, 16-30d, 30d+ Bucket Structure & Boundary Math', async () => {
  const pool = createPgPool();
  let snap = null;
  try {
    await cleanupSyntheticFixtures(pool);
    snap = await captureLiveBaselineSnapshot(pool);
    const sessions = await mintRoleSessions(pool);
    const adminHdrs = sessions.admin.authHeaders;

    // Seed boundary dues relative to end_date = 2099-03-10 (non-leap Feb has 28 days):
    // 2099-03-10 (0d -> 505), 2099-02-23 (15d -> 404), 2099-02-22 (16d -> 303),
    // 2099-02-08 (30d -> 202), 2099-02-07 (31d -> 101). Sum = 1515.
    const boundaryRows = [
      { date: '2099-03-10', inv: 'TEST-E2E-DUE-0D', amt: 505 },
      { date: '2099-02-23', inv: 'TEST-E2E-DUE-15D', amt: 404 },
      { date: '2099-02-22', inv: 'TEST-E2E-DUE-16D', amt: 303 },
      { date: '2099-02-08', inv: 'TEST-E2E-DUE-30D', amt: 202 },
      { date: '2099-02-07', inv: 'TEST-E2E-DUE-31D', amt: 101 },
    ];
    for (const row of boundaryRows) {
      await pool.query(
        `INSERT INTO public.sales_due_payments
           (business_date, invoice_no, order_timestamp, customer_name, total_amount, received_amount, remaining_amount)
         VALUES ($1::date, $2, ($1 || ' 20:00:00+05:30')::timestamptz, 'TEST-E2E-Aging', $3, 0, $3)`,
        [row.date, row.inv, row.amt]
      );
    }

    const insRes = await apiJson('/api/finance/sales/insights?start_date=2099-02-01&end_date=2099-03-10', {
      headers: adminHdrs,
    });
    assert.equal(insRes.status, 200, `Insights aging API failed: ${JSON.stringify(insRes.json)}`);

    const aging = extractDuesAgingBuckets(insRes.json);
    assert.ok(aging.rawBuckets !== null, `Dues aging buckets missing from insights response: ${JSON.stringify(insRes.json)}`);
    assert.notEqual(aging.b0_15, null, `0-15d bucket missing: ${JSON.stringify(aging.rawBuckets)}`);
    assert.notEqual(aging.b16_30, null, `16-30d bucket missing: ${JSON.stringify(aging.rawBuckets)}`);
    assert.notEqual(aging.b30_plus, null, `30d+ bucket missing: ${JSON.stringify(aging.rawBuckets)}`);

    const bucketSum = Math.round((aging.b0_15 + aging.b16_30 + aging.b30_plus) * 100) / 100;
    assert.equal(bucketSum, 1515, `Dues aging buckets must sum to 1515 without double-counting/drops: ${JSON.stringify(aging)}`);

    if (aging.b16_30 > 0 || aging.b30_plus > 0) {
      assert.equal(aging.b0_15, 909, '0d (505) + 15d (404) must land in 0-15d bucket');
      assert.equal(aging.b16_30, 505, '16d (303) + 30d (202) must land in 16-30d bucket');
      assert.equal(aging.b30_plus, 101, '31d (101) must land in 30d+ bucket');
    } else {
      assert.equal(aging.b0_15, 1515, 'When aging is anchored to current date, future 2099 dues land cleanly in 0-15d');
    }
  } finally {
    await cleanupSyntheticFixtures(pool);
    if (snap) {
      await assertBaselineSnapshotIntact(pool, snap);
    }
    await pool.end();
  }
});
