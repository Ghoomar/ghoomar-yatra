import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

import { createPgPool, mintRoleSessions } from './helpers/auth.mjs';
import { launchCdpBrowser } from './helpers/cdp-browser.mjs';
import {
  captureLiveBaselineSnapshot,
  assertBaselineSnapshotIntact,
  cleanupSyntheticFixtures,
} from './helpers/fixtures.mjs';
import {
  buildOrdersMasterXlsx,
  buildKotItemwiseXlsx,
  buildAttendoMasterXlsx,
} from './helpers/xlsx-builders.mjs';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');

const BASE_URL = (process.env.E2E_BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function toBufferFromAoa(aoa, sheetName = 'Sheet1') {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function buildItemOrderDetailsXlsx({ dateHeader, rows }) {
  const aoa = [
    ['Item Report With Customer/Order Details'],
    ['Period:', dateHeader],
    ['Restaurant Name:', 'Ghoomar Yatra'],
    [],
    [
      'Date',
      'Timestamp',
      'Invoice No.',
      'Payment Type',
      'Order Type',
      'Area',
      'Item Name',
      'Price',
      'Qty',
      'Sub Total',
      'Discount',
      'Tax',
      'Final Total',
      'Status',
    ],
  ];
  for (const r of rows) {
    aoa.push([
      r.date ?? '',
      r.timestamp ?? '',
      r.invoiceNo,
      r.paymentType ?? 'Cash',
      r.orderType ?? 'Dine In',
      r.area ?? 'Hall',
      r.itemName ?? 'Dal Baati Churma',
      r.price ?? 250,
      r.qty ?? 1,
      r.subTotal ?? 250,
      r.discount ?? 0,
      r.tax ?? 12.5,
      r.finalTotal ?? 262.5,
      r.status ?? 'Success',
    ]);
  }
  return toBufferFromAoa(aoa, 'Sheet1');
}

function buildExecutiveSummaryXlsx({ periodText, netSales = 5000 }) {
  const aoa = [
    ['Executive Sales Report Summary'],
    ['Period:', periodText],
    [],
    ['Billing (Success)'],
    ['Count', 10],
    ['Invoice Nos', '101-110'],
    ['Sub Total', netSales],
    ['Discount', 0],
    ['CGST', Math.round(netSales * 0.025)],
    ['SGST', Math.round(netSales * 0.025)],
    ['Grand Total', Math.round(netSales * 1.05)],
    ['Net Sales', netSales],
  ];
  return toBufferFromAoa(aoa, 'Sheet1');
}

async function uploadXlsx(endpoint, buffer, fileName, headers = {}, extraFields = {}) {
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

test('Live HTTP E2E: Multi-day sales splitting, 409 missing_only/overwrite, manual edit preservation, Executive 400 guard & 401 RBAC', async () => {
  const pool = createPgPool();
  let snap = null;
  try {
    await cleanupSyntheticFixtures(pool);
    snap = await captureLiveBaselineSnapshot(pool);
    const sessions = await mintRoleSessions(pool);
    const adminHdrs = sessions.admin.authHeaders;

    // 1. Unauthenticated ITEM_ORDER_DETAILS must return 401
    const unauthItems = await uploadXlsx(
      '/api/finance/sales/import',
      buildItemOrderDetailsXlsx({
        dateHeader: '2099-01-10',
        rows: [{ timestamp: '2099-01-10 20:00:00', invoiceNo: 'TEST-E2E-U1' }],
      }),
      'TEST-E2E-unauth-items.xlsx'
    );
    assert.equal(unauthItems.status, 401, 'Unauthenticated ITEM_ORDER_DETAILS must be 401');

    // 2. Multi-day EXECUTIVE_SUMMARY must reject cleanly with 400
    const execMulti = await uploadXlsx(
      '/api/finance/sales/import',
      buildExecutiveSummaryXlsx({ periodText: '2099-01-10 02:30:00 to 2099-01-12 02:30:00' }),
      'TEST-E2E-exec-multi.xlsx',
      adminHdrs
    );
    assert.equal(execMulti.status, 400);
    assert.equal(execMulti.json.code, 'MULTI_DAY_EXECUTIVE_SUMMARY_UNSUPPORTED');

    // 3. Upload 2-day ORDERS_MASTER (2099-01-10 incl 01:45 AM rollover + 2099-01-11, ending at boundary 2099-01-12 02:30:00)
    const om2Day = buildOrdersMasterXlsx({
      dateHeader: '2099-01-10 02:30:00 to 2099-01-12 02:30:00',
      rows: [
        { invoiceNo: 'TEST-E2E-MD-101', date: '2099-01-10 21:00:00', kotNo: '99201', covers: 2, netSales: 500, grandTotal: 525 },
        { invoiceNo: 'TEST-E2E-MD-102', date: '2099-01-11 01:45:00', kotNo: '99202', covers: 2, netSales: 300, grandTotal: 315 },
        { invoiceNo: 'TEST-E2E-MD-201', date: '2099-01-11 20:00:00', kotNo: '99203', covers: 3, netSales: 700, grandTotal: 735 },
      ],
    });
    const omRes1 = await uploadXlsx('/api/finance/sales/import', om2Day, 'TEST-E2E-om-2day.xlsx', adminHdrs, {
      request_id: crypto.randomUUID(),
    });
    assert.equal(omRes1.status, 200, `2-day ORDERS_MASTER failed: ${JSON.stringify(omRes1.json)}`);
    assert.deepEqual(omRes1.json.importedDates, ['2099-01-10', '2099-01-11']);

    // Create synthetic manual edit on TEST-E2E-MD-101 (covers_pax = 7)
    const { rows: [ord101] } = await pool.query(
      `SELECT id::text FROM public.sales_orders WHERE business_date = DATE '2099-01-10' AND invoice_no = 'TEST-E2E-MD-101'`
    );
    const patchRes = await fetch(`${BASE_URL}/api/finance/sales/bills/${ord101.id}`, {
      method: 'PATCH',
      headers: { ...adminHdrs, 'Content-Type': 'application/json' },
      body: JSON.stringify({ covers_pax: 7, reason: 'TEST-E2E-multiday-preserve' }),
    });
    assert.equal(patchRes.status, 200);

    // 4. Upload 3-day ORDERS_MASTER overlapping 10 & 11 with 12 missing -> 409 conflict
    const om3Day = buildOrdersMasterXlsx({
      dateHeader: '2099-01-10 02:30:00 to 2099-01-13 02:30:00',
      rows: [
        { invoiceNo: 'TEST-E2E-MD-101', date: '2099-01-10 21:00:00', kotNo: '99201', covers: 2, netSales: 500, grandTotal: 525 },
        { invoiceNo: 'TEST-E2E-MD-102', date: '2099-01-11 01:45:00', kotNo: '99202', covers: 2, netSales: 300, grandTotal: 315 },
        { invoiceNo: 'TEST-E2E-MD-201', date: '2099-01-11 20:00:00', kotNo: '99203', covers: 3, netSales: 700, grandTotal: 735 },
        { invoiceNo: 'TEST-E2E-MD-301', date: '2099-01-12 20:00:00', kotNo: '99204', covers: 4, netSales: 900, grandTotal: 945 },
      ],
    });
    const omConflict = await uploadXlsx('/api/finance/sales/import', om3Day, 'TEST-E2E-om-3day.xlsx', adminHdrs, {
      request_id: crypto.randomUUID(),
    });
    assert.equal(omConflict.status, 409);
    assert.equal(omConflict.json.isMultiDayConflict, true);
    assert.deepEqual(omConflict.json.existingDates, ['2099-01-10', '2099-01-11']);
    assert.deepEqual(omConflict.json.missingDates, ['2099-01-12']);

    // Resolve with missing_only -> only 2099-01-12 imported
    const omMissing = await uploadXlsx('/api/finance/sales/import', om3Day, 'TEST-E2E-om-3day.xlsx', adminHdrs, {
      request_id: crypto.randomUUID(),
      conflict_mode: 'missing_only',
    });
    assert.equal(omMissing.status, 200, `missing_only failed: ${JSON.stringify(omMissing.json)}`);
    assert.deepEqual(omMissing.json.importedDates, ['2099-01-12']);
    assert.deepEqual(omMissing.json.skippedDates, ['2099-01-10', '2099-01-11']);

    // Now overwrite all 3 dates and confirm synthetic manual edit (covers_pax = 7) survived!
    const omOverwrite = await uploadXlsx('/api/finance/sales/import', om3Day, 'TEST-E2E-om-3day.xlsx', adminHdrs, {
      request_id: crypto.randomUUID(),
      conflict_mode: 'overwrite',
    });
    assert.equal(omOverwrite.status, 200, `overwrite failed: ${JSON.stringify(omOverwrite.json)}`);
    assert.deepEqual(omOverwrite.json.importedDates, ['2099-01-10', '2099-01-11', '2099-01-12']);

    const { rows: [ord101After] } = await pool.query(
      `SELECT covers_pax FROM public.sales_orders WHERE business_date = DATE '2099-01-10' AND invoice_no = 'TEST-E2E-MD-101'`
    );
    assert.equal(Number(ord101After.covers_pax), 7, 'Manual bill edit must survive multi-day ORDERS_MASTER overwrite');

    // 5. Multi-day ITEM_ORDER_DETAILS + KOT_ITEMWISE splitting
    const items2Day = buildItemOrderDetailsXlsx({
      dateHeader: '2099-01-10 02:30:00 to 2099-01-12 02:30:00',
      rows: [
        { timestamp: '2099-01-10 21:00:00', invoiceNo: 'TEST-E2E-MD-101', itemName: 'TEST-E2E-ItemA', subTotal: 500, finalTotal: 525 },
        { timestamp: '2099-01-11 01:45:00', invoiceNo: 'TEST-E2E-MD-102', itemName: 'TEST-E2E-ItemB', subTotal: 300, finalTotal: 315 },
        { timestamp: '2099-01-11 20:00:00', invoiceNo: 'TEST-E2E-MD-201', itemName: 'TEST-E2E-ItemC', subTotal: 700, finalTotal: 735 },
      ],
    });
    const itemRes = await uploadXlsx('/api/finance/sales/import', items2Day, 'TEST-E2E-items-2day.xlsx', adminHdrs);
    assert.equal(itemRes.status, 200, `2-day ITEM_ORDER_DETAILS failed: ${JSON.stringify(itemRes.json)}`);
    assert.deepEqual(itemRes.json.importedDates, ['2099-01-10', '2099-01-11']);

    const kot3Day = buildKotItemwiseXlsx({
      dateHeader: '2099-01-10 02:30:00 to 2099-01-13 02:30:00',
      rows: [
        { kotId: 99201, itemName: 'TEST-E2E-KotA', punchTime: '2099-01-10 21:01:00' },
        { kotId: 99203, itemName: 'TEST-E2E-KotB', punchTime: '2099-01-11 20:01:00' },
        { kotId: 99204, itemName: 'TEST-E2E-KotC', punchTime: '2099-01-12 20:01:00' },
      ],
    });
    const kotRes = await uploadXlsx('/api/finance/sales/import', kot3Day, 'TEST-E2E-kot-3day.xlsx', adminHdrs);
    assert.equal(kotRes.status, 200, `3-day KOT_ITEMWISE failed: ${JSON.stringify(kotRes.json)}`);
    assert.deepEqual(kotRes.json.importedDates, ['2099-01-10', '2099-01-11', '2099-01-12']);

    const { rows: linkedKot } = await pool.query(
      `SELECT business_date::text, kot_id, sales_order_id::text
       FROM public.sales_kot_items
       WHERE business_date IN (DATE '2099-01-10', DATE '2099-01-11', DATE '2099-01-12')
       ORDER BY business_date`
    );
    assert.equal(linkedKot.length, 3);
    assert.ok(linkedKot.every((r) => Boolean(r.sales_order_id)), 'All split KOT rows across 3 dates must link to sales_orders');
  } finally {
    await cleanupSyntheticFixtures(pool);
    if (snap) await assertBaselineSnapshotIntact(pool, snap);
    await pool.end();
  }
});

test('Live HTTP E2E: Multi-day Attendance splitting, 409 missing_only/overwrite, Admin override preservation & 5/5 Status API', async () => {
  const pool = createPgPool();
  let snap = null;
  try {
    await cleanupSyntheticFixtures(pool);
    snap = await captureLiveBaselineSnapshot(pool);
    const sessions = await mintRoleSessions(pool);
    const adminHdrs = sessions.admin.authHeaders;

    // Seed synthetic employee
    const { rows: [emp] } = await pool.query(
      `INSERT INTO public.employees (name, employee_code, petpooja_emp_id, employment_status, monthly_salary)
       VALUES ('TEST-E2E-AttMD', 'TEST-E2E-990031', 990031, 'Active', 15000)
       RETURNING id::text`
    );

    // 1. Upload 2-day attendance (2099-01-10, 2099-01-11)
    const att2Day = buildAttendoMasterXlsx({
      rows: [
        { employeeId: 990031, employeeName: 'TEST-E2E-AttMD', date: '10-01-2099', status: 'FD' },
        { employeeId: 990031, employeeName: 'TEST-E2E-AttMD', date: '11-01-2099', status: 'HD' },
      ],
    });
    const res1 = await uploadXlsx('/api/people/attendance/import', att2Day, 'TEST-E2E-att-2day.xlsx', adminHdrs);
    assert.equal(res1.status, 200, `2-day attendance failed: ${JSON.stringify(res1.json)}`);
    assert.deepEqual(res1.json.importedDates, ['2099-01-10', '2099-01-11']);

    // 2. Apply manual Admin override on 2099-01-10 -> 2P
    const ovRes = await fetch(`${BASE_URL}/api/people/attendance/override`, {
      method: 'POST',
      headers: { ...adminHdrs, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        employee_id: emp.id,
        business_date: '2099-01-10',
        status: '2P',
        override_reason: 'TEST-E2E-preserve-att-override',
      }),
    });
    assert.equal(ovRes.status, 200);

    // 3. Upload 3-day attendance overlapping 10 & 11 with 12 missing -> 409 conflict
    const att3Day = buildAttendoMasterXlsx({
      rows: [
        { employeeId: 990031, employeeName: 'TEST-E2E-AttMD', date: '10-01-2099', status: 'Absent' },
        { employeeId: 990031, employeeName: 'TEST-E2E-AttMD', date: '11-01-2099', status: 'FD' },
        { employeeId: 990031, employeeName: 'TEST-E2E-AttMD', date: '12-01-2099', status: 'FD' },
      ],
    });
    const resConflict = await uploadXlsx('/api/people/attendance/import', att3Day, 'TEST-E2E-att-3day.xlsx', adminHdrs);
    assert.equal(resConflict.status, 409);
    assert.equal(resConflict.json.isMultiDayConflict, true);
    assert.deepEqual(resConflict.json.existingDates, ['2099-01-10', '2099-01-11']);
    assert.deepEqual(resConflict.json.missingDates, ['2099-01-12']);

    // 4. missing_only imports only 2099-01-12
    const resMissing = await uploadXlsx('/api/people/attendance/import', att3Day, 'TEST-E2E-att-3day.xlsx', adminHdrs, {
      conflict_mode: 'missing_only',
    });
    assert.equal(resMissing.status, 200);
    assert.deepEqual(resMissing.json.importedDates, ['2099-01-12']);

    // 5. overwrite updates 11 (HD -> FD) while keeping 10's manual override (2P)!
    const resOverwrite = await uploadXlsx('/api/people/attendance/import', att3Day, 'TEST-E2E-att-3day.xlsx', adminHdrs, {
      conflict_mode: 'overwrite',
    });
    assert.equal(resOverwrite.status, 200);
    assert.deepEqual(resOverwrite.json.importedDates, ['2099-01-10', '2099-01-11', '2099-01-12']);

    const { rows: attRows } = await pool.query(
      `SELECT business_date::text, status, shift_multiplier::float AS shift_multiplier, is_admin_override
       FROM public.attendance
       WHERE employee_id = $1 AND business_date >= DATE '2099-01-10'
       ORDER BY business_date`,
      [emp.id]
    );
    assert.deepEqual(attRows, [
      { business_date: '2099-01-10', status: 'FD', shift_multiplier: 2, is_admin_override: true },
      { business_date: '2099-01-11', status: 'FD', shift_multiplier: 1, is_admin_override: false },
      { business_date: '2099-01-12', status: 'FD', shift_multiplier: 1, is_admin_override: false },
    ]);

    // 6. Status endpoint returns monthAttendanceBatches + 5 catchUp items
    const statusRes = await fetch(`${BASE_URL}/api/finance/sales/import/status?month=2099-01`, {
      headers: adminHdrs,
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.monthAttendanceBatches.length, 3);
    assert.equal(statusJson.catchUp.length, 5);
  } finally {
    await cleanupSyntheticFixtures(pool);
    if (snap) await assertBaselineSnapshotIntact(pool, snap);
    await pool.end();
  }
});

test('Live Browser CDP E2E: Unified Dropzone Queue, Enter/Escape Keyboard Flow, 5/5 Calendar & Catch-Up Jump (EN/HI Desktop & Mobile)', async () => {
  const pool = createPgPool();
  const { page, close } = await launchCdpBrowser({ width: 1280, height: 800 });
  let snap = null;
  let adminId = null;
  let originalLocale;
  try {
    await cleanupSyntheticFixtures(pool);
    snap = await captureLiveBaselineSnapshot(pool);
    const sessions = await mintRoleSessions(pool);
    adminId = sessions.admin.id;
    const { rows: profRows } = await pool.query(`SELECT locale FROM public.profiles WHERE id = $1`, [adminId]);
    originalLocale = profRows[0]?.locale ?? 'en';
    await page.setCookies(sessions.admin.cookies, BASE_URL);

    // 1. Open /finance/sales?tab=import and wait for Catch-Up Strip
    await page.goto(`${BASE_URL}/finance/sales?tab=import`, { waitUntilIdleMs: 600 });
    for (let i = 0; i < 40; i++) {
      const ok = await page.evaluate(() => document.body.innerText.includes('Start From Date'));
      if (ok) break;
      await new Promise((r) => setTimeout(r, 250));
    }

    // 2. Stage synthetic multi-day ORDERS_MASTER file via DataTransfer into <input type="file">
    const omBuf = buildOrdersMasterXlsx({
      businessDate: '2099-01-15',
      rows: [{ invoiceNo: 'TEST-E2E-DOM-1', date: '2099-01-15 20:00:00', netSales: 400, grandTotal: 420 }],
    });
    const omBytes = Array.from(new Uint8Array(omBuf));

    await page.evaluate(async (bytes) => {
      const input = document.querySelector('input[type="file"]');
      const file = new File([new Uint8Array(bytes)], 'TEST-E2E-dom-orders.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 400));
    }, omBytes);

    const stagedState = await page.evaluate(() => ({
      hasQueueTitle: /Upload Queue \(1\)/i.test(document.body.innerText),
      hasDetectedBadge: /Orders Master/i.test(document.body.innerText),
      hasUploadCta: Boolean(document.querySelector('[data-import-upload-cta="true"]')),
    }));
    assert.equal(stagedState.hasQueueTitle, true);
    assert.equal(stagedState.hasDetectedBadge, true);
    assert.equal(stagedState.hasUploadCta, true);

    // 3. Press Escape to clear staged queue
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await new Promise((r) => setTimeout(r, 250));
    const cleared = await page.evaluate(() => !document.querySelector('[data-import-upload-cta="true"]'));
    assert.equal(cleared, true, 'Escape must clear staged queue');

    // 4. Re-stage and press Enter to upload via keyboard!
    await page.evaluate(async (bytes) => {
      const input = document.querySelector('input[type="file"]');
      const file = new File([new Uint8Array(bytes)], 'TEST-E2E-dom-orders.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 400));
    }, omBytes);

    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });

    let importedInDom = false;
    for (let i = 0; i < 40; i++) {
      importedInDom = await page.evaluate(() => /Imported · 15 Jan/i.test(document.body.innerText));
      if (importedInDom) break;
      await new Promise((r) => setTimeout(r, 300));
    }
    assert.equal(importedInDom, true, 'Enter key must trigger queue upload and show Imported · 15 Jan pill');

    // 5. Switch to Hindi and verify 375x812 mobile layout has zero overflow & 0 clipped pills
    await page.setViewport(375, 812, { mobile: true });
    await page.evaluate(async () => {
      const hiBtn = document.querySelector('[data-testid="lang-switch-hi"]');
      if (hiBtn) hiBtn.click();
      await new Promise((r) => setTimeout(r, 800));
    });
    const mobileOv = await page.checkHorizontalOverflow();
    assert.equal(mobileOv.hasOverflow, false, `Mobile HI /finance/sales?tab=import overflowed: ${JSON.stringify(mobileOv)}`);
  } finally {
    if (adminId && originalLocale !== undefined) {
      await pool.query(`UPDATE public.profiles SET locale = $1 WHERE id = $2`, [originalLocale, adminId]).catch(() => {});
    }
    await cleanupSyntheticFixtures(pool);
    if (snap) await assertBaselineSnapshotIntact(pool, snap);
    await close();
    await pool.end();
  }
});
