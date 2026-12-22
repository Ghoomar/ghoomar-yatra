import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

import { WORKSPACE_ROOT, hasEnv } from './helpers/env.mjs';
import { loadTsModule } from './helpers/ts-loader.mjs';
import { createPgPool } from './helpers/auth.mjs';
import { captureLiveBaselineSnapshot, countSyntheticResidue } from './helpers/fixtures.mjs';
import {
  buildOrdersMasterXlsx,
  buildKotItemwiseXlsx,
  buildAttendoMasterXlsx,
  buildOrderAuditXlsx,
  buildOrderPrintCountXlsx,
  buildDuePaymentXlsx,
  buildComplimentaryOrdersXlsx,
  buildDiscountedOrdersXlsx,
} from './helpers/xlsx-builders.mjs';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');

const USER_UPLOADED_DIR =
  'C:/Users/nirak/.gemini/antigravity/brain/33ad74a0-4167-4483-9abc-de80754e3f39/.user_uploaded';

function flattenLeaves(obj, prefix = '') {
  const out = new Map();
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [ck, cv] of flattenLeaves(v, full)) {
        out.set(ck, cv);
      }
    } else {
      out.set(full, v);
    }
  }
  return out;
}

function extractPlaceholders(str) {
  return [...String(str).matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();
}

test('T1-F13-01: scripts/check-i18n.mjs exits 0 with 100% EN/HI parity and valid t() refs', () => {
  const res = spawnSync(process.execPath, [path.join(WORKSPACE_ROOT, 'scripts/check-i18n.mjs')], {
    cwd: WORKSPACE_ROOT,
    encoding: 'utf8',
  });
  assert.equal(
    res.status,
    0,
    `check-i18n.mjs failed with status ${res.status}:\n${res.stdout}\n${res.stderr}`
  );
});

test('T2-F13-02/03: EN/HI locale files have 100% key + placeholder parity, canonical glossary & English allowlist', () => {
  const enDir = path.join(WORKSPACE_ROOT, 'src/locales/en');
  const hiDir = path.join(WORKSPACE_ROOT, 'src/locales/hi');

  const enFiles = fs.readdirSync(enDir).filter((f) => f.endsWith('.json')).sort();
  const hiFiles = fs.readdirSync(hiDir).filter((f) => f.endsWith('.json')).sort();
  assert.deepEqual(hiFiles, enFiles, 'EN and HI must expose identical namespace JSON files');

  let combinedHi = '';
  for (const file of enFiles) {
    const enJson = JSON.parse(fs.readFileSync(path.join(enDir, file), 'utf8'));
    const hiRaw = fs.readFileSync(path.join(hiDir, file), 'utf8');
    const hiJson = JSON.parse(hiRaw);
    combinedHi += '\n' + hiRaw;

    // AGENTS.md allowlist: Arabic numerals only (no Devanagari digits ०-९)
    assert.equal(
      /[\u0966-\u096F]/.test(hiRaw),
      false,
      `${file} must use Arabic numerals (1,2,3...), never Devanagari digits`
    );

    const enLeaves = flattenLeaves(enJson);
    const hiLeaves = flattenLeaves(hiJson);
    assert.equal(hiLeaves.size, enLeaves.size, `Leaf count mismatch in ${file}`);

    for (const [key, enVal] of enLeaves) {
      assert.ok(hiLeaves.has(key), `Missing HI key ${file}:${key}`);
      const hiVal = hiLeaves.get(key);
      assert.equal(typeof hiVal, 'string', `HI value for ${file}:${key} must be string`);
      assert.ok(hiVal.trim().length > 0, `HI value for ${file}:${key} must be non-empty`);
      const enPh = extractPlaceholders(enVal);
      const hiPh = extractPlaceholders(hiVal);
      for (const p of hiPh) {
        assert.ok(
          enPh.includes(p),
          `Undeclared placeholder {${p}} in HI ${file}:${key} (EN has [${enPh.join(', ')}])`
        );
      }
    }
  }

  // Canonical Yatra Terminology Glossary (AGENTS.md §5)
  const requiredGlossaryTerms = [
    'हाज़िरी',
    'गैर-हाज़िर',
    'स्टोर',
    'स्टोरकीपर',
    'स्टॉक',
    'खरीद',
    'वेंडर',
    'गेट काउंटर',
    'आने वाले लोग',
    'फुटफॉल',
    'वाहन',
    'कार',
    'बाइक',
    'दैनिक मुनाफ़ा-नुकसान',
  ];
  for (const term of requiredGlossaryTerms) {
    assert.ok(combinedHi.includes(term), `Canonical Hindi glossary term missing in src/locales/hi: "${term}"`);
  }

  // English allowlist tokens preserved in Hindi locales (AGENTS.md §6)
  for (const token of ['₹', 'Petpooja', 'UPI', 'P&L', 'WAC']) {
    assert.ok(combinedHi.includes(token), `English allowlist token missing in src/locales/hi: "${token}"`);
  }
});

test('AGENTS.md Business Units contract: Delivery(Parcel) -> Snacks Stall, Lancho NEVER Snacks Stall', () => {
  const bu = loadTsModule('src/lib/sales/business-units.ts');

  assert.equal(bu.getOrderBusinessUnit({ order_type: 'Delivery(Parcel)' }), 'Snacks Stall');
  assert.equal(bu.getOrderBusinessUnit({ order_type: 'Delivery (Parcel)' }), 'Snacks Stall');
  assert.equal(bu.isSnacksStallOrder({ order_type: 'Delivery(Parcel)' }), true);
  assert.equal(bu.isLanchoOrder({ order_type: 'Delivery(Parcel)' }), false);

  const lanchoCases = [
    { area: 'LANCHO', order_type: 'Delivery(Parcel)' },
    { area: 'lancho', order_type: 'Snacks Stall' },
    { order_type: 'LANCHO' },
    { order_type: 'Delivery (Parcel)', payment_type: 'UPI Lancho' },
    { order_type: 'Snacks Stall', customer_phone: '9927300836' },
    { order_type: 'Dine In', customer_phone: '+91 9927300836'.slice(-10) },
  ];
  for (const c of lanchoCases) {
    assert.equal(bu.isLanchoOrder(c), true, `Expected Lancho for ${JSON.stringify(c)}`);
    assert.equal(bu.isSnacksStallOrder(c), false, `Lancho must NEVER map to Snacks Stall: ${JSON.stringify(c)}`);
    assert.equal(bu.getOrderBusinessUnit(c), 'Lancho', `Business unit must be Lancho: ${JSON.stringify(c)}`);
  }

  assert.equal(bu.getOrderBusinessUnit({ order_type: 'Pick Up' }), 'Takeaway');
  assert.equal(bu.getOrderBusinessUnit({ order_type: 'Takeaway' }), 'Takeaway');
  assert.equal(bu.getOrderBusinessUnit({ order_type: 'Dine In', area: 'Parcel' }), 'Takeaway');
  assert.equal(bu.getOrderBusinessUnit({ order_type: 'Dine In', area: 'Hall' }), 'Dine In');
});

test('Synthetic .xlsx builders round-trip all 7 Petpooja/Attendo schemas + Orders Master cleanly', () => {
  // 1. KOT Itemwise Process Time (Sheet1, Row 6 header / 0-idx 5)
  const kotBuf = buildKotItemwiseXlsx({
    businessDate: '2099-01-10',
    rows: [
      {
        kotId: 101,
        orderType: 'Dine In',
        tableNo: 7,
        serverName: 'Ajay',
        itemName: 'Dal Baati Churma',
        qty: 2,
        price: 350,
        itemStatus: 'Success',
        punchTime: '2099-01-11 02:29:59',
        preparedTime: '2099-01-11 02:45:00',
        prepTimeMins: 15.02,
      },
      {
        kotId: 102,
        orderType: 'Dine In',
        tableNo: 8,
        serverName: 'Sumit',
        itemName: 'Masala Chaas',
        qty: 1,
        price: 60,
        itemStatus: 'Cancelled',
        punchTime: '2099-01-11 02:30:00',
        preparedTime: '',
        prepTimeMins: '',
      },
    ],
  });
  const kotWb = XLSX.read(kotBuf, { type: 'buffer', raw: false, cellDates: false });
  assert.deepEqual(kotWb.SheetNames, ['Sheet1']);
  const kotRows = XLSX.utils.sheet_to_json(kotWb.Sheets.Sheet1, { header: 1, defval: '', blankrows: true });
  assert.equal(kotRows[0][0], 'Date:');
  assert.equal(kotRows[0][1], '2099-01-10 02:30:00 to 2099-01-11 02:30:00');
  assert.deepEqual(kotRows[5], [
    'KOT ID',
    'Order Type',
    'Table No',
    'Server Name',
    'Item Name',
    'Qty',
    'Price',
    'Item Status',
    'Punch Time',
    'Prepared Time',
    'Preparation Time Taken (mins)',
  ]);
  assert.equal(kotRows[6][8], '2099-01-11 02:29:59');
  assert.equal(kotRows[7][8], '2099-01-11 02:30:00');

  // 2. Attendo Attendance Master (Sheet 'Attendance-Master', Row 1 header / 0-idx 0)
  const attBuf = buildAttendoMasterXlsx({
    rows: [
      { employeeId: 89, employeeName: 'Sumit ', date: '10-01-2099', punchIn: '05:07 PM', punchOut: '11:16 PM', workingHours: '6h 9m', status: 'HD' },
      { employeeId: 26, employeeName: 'Ajay', date: '10-01-2099', punchIn: '10:00 AM', punchOut: '10:00 PM', workingHours: '12h 0m', status: 'FD' },
      { employeeId: 101, employeeName: 'Uday Kumar Sharma (Inactive)', date: '10-01-2099', punchIn: '-', punchOut: '-', workingHours: '-', status: 'Absent' },
      { employeeId: 112, employeeName: 'Uday Kumar Sharma (Left)', date: '10-01-2099', punchIn: '-', punchOut: '-', workingHours: '-', status: 'Absent' },
    ],
  });
  const attWb = XLSX.read(attBuf, { type: 'buffer', raw: false, cellDates: false });
  assert.deepEqual(attWb.SheetNames, ['Attendance-Master']);
  const attRows = XLSX.utils.sheet_to_json(attWb.Sheets['Attendance-Master'], { header: 1, defval: '', blankrows: true });
  assert.deepEqual(attRows[0], [
    'Employee ID',
    'Employee Name',
    'Department',
    'Designation',
    'Date',
    'Day',
    'Punch In',
    'Punch Out',
    'Total Working Hours',
    'Total Break',
    'Status',
  ]);
  assert.equal(attRows[1][1], 'Sumit ');
  assert.equal(attRows[1][4], '10-01-2099');
  assert.equal(attRows[3][1], 'Uday Kumar Sharma (Inactive)');

  // 3. Order Audit: Item Wise (Row 6 header / 0-idx 5)
  const auditBuf = buildOrderAuditXlsx({
    rows: [{ invoiceNo: 'TEST-E2E-1', when: 'After Settle', itemStatus: 'Deleted', oldValue: 2, newValue: 0 }],
  });
  const auditRows = XLSX.utils.sheet_to_json(
    XLSX.read(auditBuf, { type: 'buffer', raw: false }).Sheets.Sheet1,
    { header: 1, defval: '', blankrows: true }
  );
  assert.equal(auditRows[0][0], 'Date:');
  assert.equal(auditRows[5].length, 15);
  assert.equal(auditRows[5][0], 'Created');
  assert.equal(auditRows[5][13], 'When');

  // 4. Order Print Count Report (Row 6 header / 0-idx 5)
  const printBuf = buildOrderPrintCountXlsx({
    rows: [{ invoiceNo: 'TEST-E2E-1', noOfPrints: 2, printTiming: '2099-01-10 20:00:01, 2099-01-10 20:00:05, 2099-01-10 20:05:00' }],
  });
  const printRows = XLSX.utils.sheet_to_json(
    XLSX.read(printBuf, { type: 'buffer', raw: false }).Sheets.Sheet1,
    { header: 1, defval: '', blankrows: true }
  );
  assert.deepEqual(printRows[5], ['Invoice No.', 'Date', 'No. Of Prints', 'Print Timing']);

  // 5. Due Payment Report (Row 6 header / 0-idx 5, Row 7 / 0-idx 6 is "Total")
  const dueBuf = buildDuePaymentXlsx({
    rows: [{ invoiceNo: 'TEST-E2E-DUE-1', total: 1200, receivedAmount: 200, remainingAmount: 1000 }],
  });
  const dueRows = XLSX.utils.sheet_to_json(
    XLSX.read(dueBuf, { type: 'buffer', raw: false }).Sheets.Sheet1,
    { header: 1, defval: '', blankrows: true }
  );
  assert.deepEqual(dueRows[5], [
    'Invoice No.',
    'Date',
    'Customer Name',
    'Customer Phone',
    'Settled By',
    'Total',
    'Received Amount',
    'Remaining Amount',
  ]);
  assert.equal(dueRows[6][0], 'Total');
  assert.equal(Number(dueRows[6][5]), 1200);
  assert.equal(dueRows[7][0], 'TEST-E2E-DUE-1');

  // 6. Complimentary Orders Summary (NO Date: row, Row 5 header / 0-idx 4, C1..C41 across dates)
  const compBuf = buildComplimentaryOrdersXlsx({
    rows: [
      { createdDate: '10 Jan 2099', orderNo: 'C31' },
      { createdDate: '11 Jan 2099', orderNo: 'C31' },
    ],
  });
  const compRows = XLSX.utils.sheet_to_json(
    XLSX.read(compBuf, { type: 'buffer', raw: false }).Sheets.Sheet1,
    { header: 1, defval: '', blankrows: true }
  );
  assert.equal(compRows[0][0], 'Name:');
  assert.equal(compRows[4][0], 'Created Date');
  assert.equal(compRows[4][5], 'Order No.');
  assert.equal(compRows[5][5], 'C31');
  assert.equal(compRows[6][5], 'C31');

  // 7. Discounted Orders Summary (NO Date: row, Row 5 header / 0-idx 4)
  const discBuf = buildDiscountedOrdersXlsx({
    rows: [{ createdDate: '10 Jan 2099', orderNo: '3780', customerPhone: '9927300836', reason: '' }],
  });
  const discRows = XLSX.utils.sheet_to_json(
    XLSX.read(discBuf, { type: 'buffer', raw: false }).Sheets.Sheet1,
    { header: 1, defval: '', blankrows: true }
  );
  assert.equal(discRows[0][0], 'Name:');
  assert.equal(discRows[4][0], 'Created Date');
  assert.equal(discRows[4][1], 'Order No.');
  assert.equal(discRows[5][5], '9927300836');

  // 8. Orders Master (extended Phase 2 headers)
  const omBuf = buildOrdersMasterXlsx({
    businessDate: '2099-01-10',
    rows: [{ invoiceNo: 'TEST-E2E-1', orderType: 'Delivery(Parcel)', subOrderType: 'Snacks Stall', tipAmount: 50 }],
  });
  const omRows = XLSX.utils.sheet_to_json(
    XLSX.read(omBuf, { type: 'buffer', raw: false }).Sheets.Sheet1,
    { header: 1, defval: '', blankrows: true }
  );
  assert.ok(omRows[5].includes('Tip (₹)'));
  assert.ok(omRows[5].includes('Order Cancel Reason'));
  assert.ok(omRows[5].includes('Sub Order Type'));
});

test('Reference .user_uploaded/*.xlsx workbooks match exact documented schemas when present on disk', (t) => {
  if (!fs.existsSync(USER_UPLOADED_DIR)) {
    t.skip('.user_uploaded directory not present on disk');
    return;
  }

  const expected = [
    { file: 'media_1795941384484_a5093f39.xlsx', sheet: 'Sheet1', headerIdx: 5, firstCol: 'KOT ID', minDataRows: 153 },
    { file: 'media_1795941384502_2a339ac9.xlsx', sheet: 'Attendance-Master', headerIdx: 0, firstCol: 'Employee ID', minDataRows: 2104 },
    { file: 'media_1795941384499_4a0549fe.xlsx', sheet: 'Sheet1', headerIdx: 5, firstCol: 'Created', minDataRows: 134 },
    { file: 'media_1795941384499_fed50930.xlsx', sheet: 'Sheet1', headerIdx: 5, firstCol: 'Invoice No.', minDataRows: 276 },
    { file: 'media_1795941384500_ade92369.xlsx', sheet: 'Sheet1', headerIdx: 5, firstCol: 'Invoice No.', minDataRows: 66, totalAtRowIdx: 6 },
    { file: 'media_1795941384500_694aef14.xlsx', sheet: 'Sheet1', headerIdx: 4, firstCol: 'Created Date', minDataRows: 136 },
    { file: 'media_1795941384500_b7ad5ef3.xlsx', sheet: 'Sheet1', headerIdx: 4, firstCol: 'Created Date', minDataRows: 144 },
  ];

  for (const spec of expected) {
    const fullPath = path.join(USER_UPLOADED_DIR, spec.file);
    assert.ok(fs.existsSync(fullPath), `Missing reference workbook: ${spec.file}`);
    const wb = XLSX.readFile(fullPath, { raw: false, cellDates: false });
    assert.ok(wb.SheetNames.includes(spec.sheet), `${spec.file} missing sheet ${spec.sheet}`);
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[spec.sheet], { header: 1, defval: '', blankrows: true });
    assert.equal(rows[spec.headerIdx][0], spec.firstCol, `${spec.file} header mismatch at 0-idx ${spec.headerIdx}`);
    const dataRows = rows.slice(spec.headerIdx + 1).filter((r) => r.some((c) => String(c).trim() !== ''));
    assert.equal(dataRows.length, spec.minDataRows, `${spec.file} unexpected row count`);
    if (spec.totalAtRowIdx !== undefined) {
      assert.equal(rows[spec.totalAtRowIdx][0], 'Total', `${spec.file} must have Total row at 0-idx ${spec.totalAtRowIdx}`);
    }
  }
});

test('Read-only Live DB safety verification: #8228 manual edit intact and zero synthetic residue', async (t) => {
  if (!hasEnv('DATABASE_URL')) {
    t.skip('DATABASE_URL not configured in environment');
    return;
  }

  const pool = createPgPool();
  try {
    const snapshot = await captureLiveBaselineSnapshot(pool);
    assert.ok(snapshot.manualEdit8228, 'Protected sales_bill_manual_edits row (#8228) must exist');
    assert.equal(snapshot.manualEdit8228.is_active, true);
    assert.equal(snapshot.manualEdit8228.business_date, '2026-11-25');
    assert.equal(snapshot.manualEdit8228.invoice_no, '8228');

    const residue = await countSyntheticResidue(pool);
    assert.deepEqual(residue, {}, `Found leftover synthetic test residue in live DB: ${JSON.stringify(residue)}`);
  } finally {
    await pool.end();
  }
});
