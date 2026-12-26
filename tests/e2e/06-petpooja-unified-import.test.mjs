import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { loadTsModule } from './helpers/ts-loader.mjs';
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

test('(a) Multi-day row splitting by 02:30 AM IST rollover for ORDERS_MASTER, ITEM_ORDER_DETAILS, and KOT_ITEMWISE without stray boundary batches', () => {
  const { parsePetpoojaBufferMultiDay, groupParseResultByBusinessDate } = loadTsModule(
    'src/lib/petpooja/parser.ts'
  );

  // 1. ORDERS_MASTER spanning 3 days with boundary end at 2099-01-13 02:30:00
  const omBuf = buildOrdersMasterXlsx({
    dateHeader: '2099-01-10 02:30:00 to 2099-01-13 02:30:00',
    rows: [
      { invoiceNo: 'MD-OM-1', date: '2099-01-10 21:00:00', netSales: 500, grandTotal: 525 },
      { invoiceNo: 'MD-OM-2', date: '2099-01-11 01:45:00', netSales: 300, grandTotal: 315 }, // -> 2099-01-10
      { invoiceNo: 'MD-OM-3', date: '2099-01-11 02:30:00', netSales: 700, grandTotal: 735 }, // -> 2099-01-11
      { invoiceNo: 'MD-OM-4', date: '2099-01-12 22:00:00', netSales: 400, grandTotal: 420 }, // -> 2099-01-12
      { invoiceNo: 'MD-OM-5', date: '2099-01-13 02:29:59', netSales: 200, grandTotal: 210 }, // -> 2099-01-12
    ],
  });

  const omParsed = parsePetpoojaBufferMultiDay(omBuf, 'multiday-orders.xlsx');
  assert.equal(omParsed.reportType, 'ORDERS_MASTER');
  assert.equal(omParsed.isMultiDay, true);
  assert.deepEqual(omParsed.businessDates, ['2099-01-10', '2099-01-11', '2099-01-12']);

  const omGroups = groupParseResultByBusinessDate(omParsed);
  assert.deepEqual(
    omGroups.map((g) => ({ d: g.businessDate, n: g.recordCount, net: g.totalNetSales })),
    [
      { d: '2099-01-10', n: 2, net: 800 },
      { d: '2099-01-11', n: 1, net: 700 },
      { d: '2099-01-12', n: 2, net: 600 },
    ]
  );

  // 2. ITEM_ORDER_DETAILS spanning 3 days with Date + time-only Timestamp and full Timestamp
  const itemBuf = buildItemOrderDetailsXlsx({
    dateHeader: '2099-01-10 02:30:00 to 2099-01-13 02:30:00',
    rows: [
      { timestamp: '2099-01-10 20:15:00', invoiceNo: 'IT-1', subTotal: 200, finalTotal: 210 },
      { date: '2099-01-11', timestamp: '01:30:00', invoiceNo: 'IT-2', subTotal: 150, finalTotal: 157.5 }, // -> 2099-01-10
      { timestamp: '2099-01-11 13:00:00', invoiceNo: 'IT-3', subTotal: 400, finalTotal: 420 }, // -> 2099-01-11
      { timestamp: '2099-01-12 21:00:00', invoiceNo: 'IT-4', subTotal: 300, finalTotal: 315, status: 'Cancelled' }, // -> 2099-01-12 (0 net)
      { timestamp: '2099-01-13 02:15:00', invoiceNo: 'IT-5', subTotal: 250, finalTotal: 262.5 }, // -> 2099-01-12
    ],
  });

  const itemParsed = parsePetpoojaBufferMultiDay(itemBuf, 'multiday-items.xlsx');
  assert.equal(itemParsed.reportType, 'ITEM_ORDER_DETAILS');
  assert.deepEqual(itemParsed.businessDates, ['2099-01-10', '2099-01-11', '2099-01-12']);

  const itemGroups = groupParseResultByBusinessDate(itemParsed);
  assert.deepEqual(
    itemGroups.map((g) => ({ d: g.businessDate, n: g.recordCount, net: g.totalNetSales })),
    [
      { d: '2099-01-10', n: 2, net: 350 },
      { d: '2099-01-11', n: 1, net: 400 },
      { d: '2099-01-12', n: 2, net: 250 },
    ]
  );

  // 3. KOT_ITEMWISE spanning 2 days with end boundary 2099-01-12 02:30:00 and duplicate lines
  const kotBuf = buildKotItemwiseXlsx({
    dateHeader: '2099-01-10 02:30:00 to 2099-01-12 02:30:00',
    rows: [
      { kotId: 101, itemName: 'Roti', qty: 2, price: 30, punchTime: '2099-01-10 21:00:00' },
      { kotId: 102, itemName: 'Chaas', qty: 1, price: 60, punchTime: '2099-01-11 02:29:59' }, // -> 2099-01-10
      { kotId: 103, itemName: 'Roti', qty: 1, price: 30, punchTime: '2099-01-11 02:30:00' }, // -> 2099-01-11
      { kotId: 103, itemName: 'Roti', qty: 2, price: 30, punchTime: '2099-01-11 02:30:00' }, // duplicate key on 2099-01-11
    ],
  });

  const kotParsed = parsePetpoojaBufferMultiDay(kotBuf, 'multiday-kot.xlsx');
  assert.equal(kotParsed.reportType, 'KOT_ITEMWISE');
  assert.deepEqual(kotParsed.businessDates, ['2099-01-10', '2099-01-11']);

  const kotGroups = groupParseResultByBusinessDate(kotParsed);
  assert.equal(kotGroups.length, 2, 'Export ending at 2099-01-12 02:30:00 must NOT create stray 2099-01-12 batch');
  assert.deepEqual(
    kotGroups[1].data.map((r) => r.line_index),
    [0, 1]
  );
});

test('(b) EXECUTIVE_SUMMARY strictly enforces single-day export while allowing D 02:30:00 to D+1 02:30:00', () => {
  const { parsePetpoojaBufferMultiDay } = loadTsModule('src/lib/petpooja/parser.ts');

  const multiExec1 = buildExecutiveSummaryXlsx({ periodText: '2099-01-10 to 2099-01-12' });
  assert.throws(
    () => parsePetpoojaBufferMultiDay(multiExec1, 'exec-multi.xlsx'),
    /MULTI_DAY_EXECUTIVE_SUMMARY_UNSUPPORTED/
  );

  const multiExec2 = buildExecutiveSummaryXlsx({
    periodText: '2099-01-10 02:30:00 to 2099-01-12 02:30:00',
  });
  assert.throws(
    () => parsePetpoojaBufferMultiDay(multiExec2, 'exec-multi-ts.xlsx'),
    /MULTI_DAY_EXECUTIVE_SUMMARY_UNSUPPORTED/
  );

  const singleExec = buildExecutiveSummaryXlsx({
    periodText: '2099-01-10 02:30:00 to 2099-01-11 02:30:00',
    netSales: 8400,
  });
  const parsed = parsePetpoojaBufferMultiDay(singleExec, 'exec-single.xlsx');
  assert.equal(parsed.reportType, 'EXECUTIVE_SUMMARY');
  assert.equal(parsed.businessDate, '2099-01-10');
  assert.equal(parsed.totalNetSales, 8400);
});

test('(c) Multi-day Attendance splitting & overlapping-date missing_only vs overwrite conflict partitioning', () => {
  const {
    parsePetpoojaAttendanceMultiDayBuffer,
    groupAttendanceResultByBusinessDate,
  } = loadTsModule('src/lib/petpooja/attendance-parser.ts');
  const { partitionDatesByExisting } = loadTsModule('src/lib/sales/petpooja-completeness.ts');

  const attBuf = buildAttendoMasterXlsx({
    rows: [
      { employeeId: 16, employeeName: 'Sumit', date: '29-11-2026', status: 'FD' },
      { employeeId: 26, employeeName: 'Ajay', date: '29-11-2026', status: 'HD' },
      { employeeId: 16, employeeName: 'Sumit', date: '30-11-2026', status: 'FD' },
      { employeeId: 26, employeeName: 'Ajay', date: '30-11-2026', status: 'Absent' },
      { employeeId: 16, employeeName: 'Sumit', date: '01-12-2026', status: 'FD' },
    ],
  });

  const parsed = parsePetpoojaAttendanceMultiDayBuffer(attBuf, 'att-multiday.xlsx');
  assert.equal(parsed.isMultiDay, true);
  assert.deepEqual(parsed.businessDates, ['2026-11-29', '2026-11-30', '2026-12-01']);

  const groups = groupAttendanceResultByBusinessDate(parsed);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].fdCount, 1);
  assert.equal(groups[0].hdCount, 1);
  assert.equal(groups[1].absentCount, 1);
  assert.equal(groups[2].recordCount, 1);

  // Overlapping conflict check: 2026-11-29 already exists, 2026-11-30 & 2026-12-01 are missing
  const conflict = partitionDatesByExisting(parsed.businessDates, ['2026-11-29']);
  assert.deepEqual(conflict.existingDates, ['2026-11-29']);
  assert.deepEqual(conflict.missingDates, ['2026-11-30', '2026-12-01']);

  // Duplicate same employee on the SAME date must still fail cleanly
  const dupSameDay = buildAttendoMasterXlsx({
    rows: [
      { employeeId: 16, employeeName: 'Sumit', date: '29-11-2026', status: 'FD' },
      { employeeId: 16, employeeName: 'Sumit', date: '29-11-2026', status: 'HD' },
    ],
  });
  assert.throws(
    () => parsePetpoojaAttendanceMultiDayBuffer(dupSameDay, 'att-dup.xlsx'),
    /Duplicate record for Employee ID 16/
  );
});

test('(d) Cross-month Catch-Up Strip ("Start From Date") & 5/5 Unified Calendar evaluation', () => {
  const {
    UNIFIED_DAILY_REPORTS,
    evaluateUnifiedDailyReportStatus,
    computeCatchUpStatus,
    computeMonthlyCalendarKpis,
    formatShortCalendarDate,
  } = loadTsModule('src/lib/sales/petpooja-completeness.ts');

  assert.equal(UNIFIED_DAILY_REPORTS.length, 5);
  assert.ok(UNIFIED_DAILY_REPORTS.includes('ATTENDANCE'));

  const evalPartial = evaluateUnifiedDailyReportStatus(
    '2026-12-08',
    ['ORDERS_MASTER'],
    '2026-12-12'
  );
  assert.equal(evalPartial.requiredCount, 5);
  assert.equal(evalPartial.importedCount, 1);
  assert.equal(evalPartial.isComplete, false);
  assert.equal(evalPartial.reports.ATTENDANCE.status, 'pending');

  const evalComplete = evaluateUnifiedDailyReportStatus(
    '2026-11-28',
    ['ITEM_ORDER_DETAILS', 'ORDERS_MASTER', 'EXECUTIVE_SUMMARY', 'KOT_ITEMWISE', 'ATTENDANCE'],
    '2026-12-12'
  );
  assert.equal(evalComplete.importedCount, 5);
  assert.equal(evalComplete.isComplete, true);

  // Simulate cross-month operational history on 2026-12-12
  const makeDateRange = (start, end) => {
    const out = [];
    let cur = start;
    while (cur <= end) {
      out.push(cur);
      const [y, m, d] = cur.split('-').map(Number);
      cur = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
    }
    return out;
  };

  const catchUp = computeCatchUpStatus(
    {
      ITEM_ORDER_DETAILS: makeDateRange('2026-11-20', '2026-12-07'),
      ORDERS_MASTER: makeDateRange('2026-11-20', '2026-12-11'),
      EXECUTIVE_SUMMARY: makeDateRange('2026-11-20', '2026-12-07'),
      KOT_ITEMWISE: makeDateRange('2026-11-20', '2026-12-07'),
      ATTENDANCE: makeDateRange('2026-11-01', '2026-11-28'),
    },
    '2026-12-12'
  );

  const byKey = Object.fromEntries(catchUp.map((c) => [c.key, c]));
  assert.equal(byKey.ITEM_ORDER_DETAILS.earliestMissingDate, '2026-12-08');
  assert.equal(byKey.ITEM_ORDER_DETAILS.missingCount, 4);
  assert.equal(byKey.ORDERS_MASTER.isUpToDate, true);
  assert.equal(byKey.ORDERS_MASTER.upToDateThrough, '2026-12-11');
  assert.equal(byKey.EXECUTIVE_SUMMARY.earliestMissingDate, '2026-12-08');
  assert.equal(byKey.EXECUTIVE_SUMMARY.isSingleDayOnly, true);
  assert.equal(byKey.KOT_ITEMWISE.earliestMissingDate, '2026-12-08');
  assert.equal(byKey.ATTENDANCE.earliestMissingDate, '2026-11-29');
  assert.equal(byKey.ATTENDANCE.missingCount, 13);

  assert.equal(formatShortCalendarDate('2026-12-08', 'en'), '8 Dec');
  assert.equal(formatShortCalendarDate('2026-11-29', 'en'), '29 Nov');
  assert.equal(formatShortCalendarDate('2026-11-29', 'hi'), '29 नव');

  // Monthly KPI denominator excludes incomplete today (0 imports on 13 Dec -> 12 expected days, 32/60)
  const decDaysNoToday = Array.from({ length: 31 }, (_, i) => {
    const dayNum = i + 1;
    const dateStr = `2026-12-${String(dayNum).padStart(2, '0')}`;
    const isToday = dateStr === '2026-12-13';
    const isFuture = dateStr > '2026-12-13';
    const importedCount = dayNum <= 8 ? 4 : dayNum <= 12 ? 0 : 0; // 8 * 4 = 32 reports
    return {
      dateStr,
      isToday,
      isFuture,
      isComplete: importedCount === 5,
      importedCount,
    };
  });
  const kpiUnfinishedToday = computeMonthlyCalendarKpis(decDaysNoToday, 5);
  assert.equal(kpiUnfinishedToday.expectedDaysCount, 12);
  assert.equal(kpiUnfinishedToday.totalExpectedReports, 60);
  assert.equal(kpiUnfinishedToday.totalImportedReports, 32);
  assert.equal(kpiUnfinishedToday.totalCompleteDays, 0);
  assert.ok(kpiUnfinishedToday.totalImportedReports <= kpiUnfinishedToday.totalExpectedReports);

  // If today already has partial/complete imports, today is included so imported <= expected always holds
  const decDaysWithTodayImports = decDaysNoToday.map((d) =>
    d.isToday ? { ...d, importedCount: 2 } : d
  );
  const kpiWithTodayImports = computeMonthlyCalendarKpis(decDaysWithTodayImports, 5);
  assert.equal(kpiWithTodayImports.expectedDaysCount, 13);
  assert.equal(kpiWithTodayImports.totalExpectedReports, 65);
  assert.equal(kpiWithTodayImports.totalImportedReports, 34);
  assert.ok(kpiWithTodayImports.totalImportedReports <= kpiWithTodayImports.totalExpectedReports);

  // Past full month (30 days in Nov, 28 days complete 5/5 + 2 days 4/5 -> 148/150, 28/30)
  const novDays = Array.from({ length: 30 }, (_, i) => {
    const dayNum = i + 1;
    const importedCount = dayNum <= 28 ? 5 : 4;
    return {
      dateStr: `2026-11-${String(dayNum).padStart(2, '0')}`,
      isToday: false,
      isFuture: false,
      isComplete: importedCount === 5,
      importedCount,
    };
  });
  const novKpis = computeMonthlyCalendarKpis(novDays, 5);
  assert.equal(novKpis.expectedDaysCount, 30);
  assert.equal(novKpis.totalExpectedReports, 150);
  assert.equal(novKpis.totalImportedReports, 148);
  assert.equal(novKpis.totalCompleteDays, 28);
});

test('(e) Enter-to-upload & Escape-to-clear keyboard guard respects IME, text inputs, non-CTA buttons, and open modals', () => {
  const { shouldHandleImportQueueKey } = loadTsModule('src/lib/keyboard/import-queue-keys.ts');

  const divTarget = { tagName: 'DIV', isContentEditable: false };
  const ctaButton = {
    tagName: 'BUTTON',
    getAttribute: (name) => (name === 'data-import-upload-cta' ? 'true' : null),
  };
  const otherButton = {
    tagName: 'BUTTON',
    getAttribute: () => null,
  };
  const textInput = { tagName: 'INPUT', type: 'text', isContentEditable: false };
  const textarea = { tagName: 'TEXTAREA', isContentEditable: false };

  const baseState = {
    hasStagedFiles: true,
    hasReadyFiles: true,
    isBusy: false,
    activeOverlayCount: 0,
    hasPendingDiffApply: false,
  };

  assert.equal(shouldHandleImportQueueKey({ key: 'Enter', target: divTarget }, baseState), 'upload');
  assert.equal(shouldHandleImportQueueKey({ key: 'Enter', target: ctaButton }, baseState), 'upload');
  assert.equal(shouldHandleImportQueueKey({ key: 'Escape', target: divTarget }, baseState), 'clear');

  // Blocked inside IME composition
  assert.equal(
    shouldHandleImportQueueKey({ key: 'Enter', isComposing: true, keyCode: 229, target: divTarget }, baseState),
    null
  );

  // Blocked when a modal overlay is open
  assert.equal(
    shouldHandleImportQueueKey({ key: 'Enter', target: divTarget }, { ...baseState, activeOverlayCount: 1 }),
    null
  );
  assert.equal(
    shouldHandleImportQueueKey({ key: 'Escape', target: divTarget }, { ...baseState, activeOverlayCount: 1 }),
    null
  );

  // Blocked inside inputs/textareas and non-CTA buttons
  assert.equal(shouldHandleImportQueueKey({ key: 'Enter', target: textInput }, baseState), null);
  assert.equal(shouldHandleImportQueueKey({ key: 'Enter', target: textarea }, baseState), null);
  assert.equal(shouldHandleImportQueueKey({ key: 'Enter', target: otherButton }, baseState), null);

  // Blocked when modifiers pressed or busy
  assert.equal(shouldHandleImportQueueKey({ key: 'Enter', ctrlKey: true, target: divTarget }, baseState), null);
  assert.equal(
    shouldHandleImportQueueKey({ key: 'Enter', target: divTarget }, { ...baseState, isBusy: true }),
    null
  );

  // Falls back to apply_diff when no queued uploads remain but a diff preview is open
  assert.equal(
    shouldHandleImportQueueKey(
      { key: 'Enter', target: divTarget },
      { ...baseState, hasReadyFiles: false, hasPendingDiffApply: true }
    ),
    'apply_diff'
  );
});

test('(f) Client-side instant file type auto-detection identifies all Petpooja & Attendance schemas', () => {
  const { detectPetpoojaBufferType } = loadTsModule('src/lib/petpooja/client-detect.ts');

  const cases = [
    [buildOrdersMasterXlsx({ rows: [{ invoiceNo: '1' }] }), 'ORDERS_MASTER', 'sales'],
    [buildKotItemwiseXlsx({ rows: [{ kotId: 1 }] }), 'KOT_ITEMWISE', 'sales'],
    [buildItemOrderDetailsXlsx({ dateHeader: '2099-01-10', rows: [{ invoiceNo: '1' }] }), 'ITEM_ORDER_DETAILS', 'sales'],
    [buildExecutiveSummaryXlsx({ periodText: '2099-01-10 to 2099-01-10' }), 'EXECUTIVE_SUMMARY', 'sales'],
    [buildAttendoMasterXlsx({ rows: [{ employeeId: 16, employeeName: 'Sumit' }] }), 'ATTENDANCE_MASTER', 'attendance'],
    [buildComplimentaryOrdersXlsx({ rows: [{ orderNo: 'C1' }] }), 'COMPLIMENTARY_ORDERS', 'multiday'],
    [buildDiscountedOrdersXlsx({ rows: [{ orderNo: 'D1' }] }), 'DISCOUNTED_ORDERS', 'multiday'],
    [buildDuePaymentXlsx({ rows: [{ invoiceNo: 'DUE1' }] }), 'DUE_PAYMENTS', 'multiday'],
    [buildOrderPrintCountXlsx({ rows: [{ invoiceNo: 'PR1' }] }), 'ORDER_PRINT_COUNTS', 'multiday'],
    [buildOrderAuditXlsx({ rows: [{ invoiceNo: 'AU1' }] }), 'ORDER_AUDIT_ITEMWISE', 'multiday'],
  ];

  for (const [buf, expectedType, expectedCat] of cases) {
    const res = detectPetpoojaBufferType(new Uint8Array(buf));
    assert.equal(res.reportType, expectedType, `Expected ${expectedType}, got ${res.reportType}`);
    assert.equal(res.category, expectedCat);
  }
});

test('(g) Multi-day Audit Catch-Up computes gaps cleanly and honors zero-row coverage confirmation', () => {
  const { computeMultidayAuditCatchUp } = loadTsModule('src/lib/sales/petpooja-completeness.ts');

  const result = computeMultidayAuditCatchUp(
    {
      COMPLIMENTARY_ORDERS: '2026-11-28',
      DISCOUNTED_ORDERS: '2026-11-27',
      DUE_PAYMENTS: '2026-12-12', // zero-row coverage marked up to yesterday (today = 2026-12-13)
      ORDER_PRINT_COUNTS: '2026-12-13', // even covering today -> up to date
      ORDER_AUDIT_ITEMWISE: null,
    },
    '2026-12-13',
    '2026-11-01'
  );

  const byKey = Object.fromEntries(result.map((r) => [r.key, r]));

  assert.equal(byKey.COMPLIMENTARY_ORDERS.isUpToDate, false);
  assert.equal(byKey.COMPLIMENTARY_ORDERS.earliestMissingDate, '2026-11-29');
  assert.equal(byKey.COMPLIMENTARY_ORDERS.missingCount, 14); // Nov 29..30 (2) + Dec 1..12 (12) = 14

  assert.equal(byKey.DISCOUNTED_ORDERS.isUpToDate, false);
  assert.equal(byKey.DISCOUNTED_ORDERS.earliestMissingDate, '2026-11-28');
  assert.equal(byKey.DISCOUNTED_ORDERS.missingCount, 15);

  assert.equal(byKey.DUE_PAYMENTS.isUpToDate, true);
  assert.equal(byKey.DUE_PAYMENTS.earliestMissingDate, null);
  assert.equal(byKey.DUE_PAYMENTS.missingCount, 0);
  assert.equal(byKey.DUE_PAYMENTS.upToDateThrough, '2026-12-12');

  assert.equal(byKey.ORDER_PRINT_COUNTS.isUpToDate, true);
  assert.equal(byKey.ORDER_PRINT_COUNTS.upToDateThrough, '2026-12-13');

  assert.equal(byKey.ORDER_AUDIT_ITEMWISE.isUpToDate, false);
  assert.equal(byKey.ORDER_AUDIT_ITEMWISE.earliestMissingDate, '2026-11-01');
  assert.equal(byKey.ORDER_AUDIT_ITEMWISE.missingCount, 42); // Nov 1..30 (30) + Dec 1..12 (12)
});

test('(h) Employee role hierarchy auto-selects Team & Department and disambiguates duplicate role names', () => {
  const {
    resolveHierarchyForRole,
    resolveHierarchyForTeam,
    buildEnrichedRoleOptions,
  } = loadTsModule('src/lib/people/role-hierarchy.ts');

  const departments = [
    { id: 'd-kit', name: 'Kitchen & Production', name_hi: 'रसोई और उत्पादन', is_active: true },
    { id: 'd-foh', name: 'Front of House', name_hi: 'फ्रंट ऑफ़ हाउस', is_active: true },
  ];
  const teams = [
    { id: 't-snacks', department_id: 'd-kit', name: 'Snacks & Chaat Section', name_hi: 'स्नैक्स व चाट सेक्शन', is_active: true },
    { id: 't-cont', department_id: 'd-kit', name: 'Continental', name_hi: 'कॉन्टिनेंटल', is_active: true },
    { id: 't-north', department_id: 'd-kit', name: 'North Indian Kitchen', name_hi: 'उत्तर भारतीय रसोई', is_active: true },
    { id: 't-floor', department_id: 'd-foh', name: 'Floor Service', name_hi: 'फ्लोर सर्विस', is_active: true },
  ];
  const roles = [
    { id: 'r-paan', team_id: 't-snacks', name: 'Paan & Barf Gola', name_hi: 'पान और बर्फ़ गोला', is_active: true },
    { id: 'r-chef-cont', team_id: 't-cont', name: 'Chef', name_hi: 'शेफ', is_active: true },
    { id: 'r-chef-north', team_id: 't-north', name: 'Chef', name_hi: 'शेफ', is_active: true },
    { id: 'r-steward', team_id: 't-floor', name: 'Steward', name_hi: 'स्टूवर्ड', is_active: true },
  ];

  // Selecting Role resolves parent Team + Department immediately
  const resolvedRole = resolveHierarchyForRole('r-paan', roles, teams, departments);
  assert.equal(resolvedRole.teamId, 't-snacks');
  assert.equal(resolvedRole.departmentId, 'd-kit');
  assert.equal(resolvedRole.team?.name, 'Snacks & Chaat Section');
  assert.equal(resolvedRole.department?.name, 'Kitchen & Production');

  // Selecting Team resolves parent Department
  const resolvedTeam = resolveHierarchyForTeam('t-floor', teams, departments);
  assert.equal(resolvedTeam.departmentId, 'd-foh');

  // Enriched role options carry Department · Team sub-labels to distinguish identical names
  const allOptions = buildEnrichedRoleOptions(roles, teams, departments, 'en');
  const chefCont = allOptions.find((o) => o.id === 'r-chef-cont');
  const chefNorth = allOptions.find((o) => o.id === 'r-chef-north');
  assert.equal(chefCont?.hierarchySubLabel, 'Kitchen & Production · Continental');
  assert.equal(chefNorth?.hierarchySubLabel, 'Kitchen & Production · North Indian Kitchen');

  // Filtering by Department hides non-matching roles
  const kitOnly = buildEnrichedRoleOptions(roles, teams, departments, 'en', { departmentId: 'd-kit' });
  assert.equal(kitOnly.length, 3);
  assert.ok(!kitOnly.some((o) => o.id === 'r-steward'));
});

test('(i) Unmapped staff prefill normalizes names via Title Case, infers hierarchy, and tracks live resolution progress', () => {
  const { buildUnmappedEmployeePrefill, resolveUnmappedProgress } = loadTsModule(
    'src/lib/people/role-hierarchy.ts'
  );

  const departments = [
    { id: 'd-kit', name: 'Kitchen & Production', is_active: true },
  ];
  const teams = [
    { id: 't-snacks', department_id: 'd-kit', name: 'Snacks & Chaat Section', is_active: true },
    { id: 't-north', department_id: 'd-kit', name: 'North Indian Kitchen', is_active: true },
  ];
  const roles = [
    { id: 'r-paan', team_id: 't-snacks', name: 'Paan & Barf Gola', is_active: true },
    { id: 'r-chef-north', team_id: 't-north', name: 'Chef', is_active: true },
  ];

  const prefill = buildUnmappedEmployeePrefill(
    {
      petpoojaEmpId: 42,
      employeeName: 'mahandar singh',
      department: 'Snacks',
      designation: 'Paan & Barf Gola',
    },
    roles,
    teams,
    departments
  );

  assert.equal(prefill.name, 'Mahandar Singh');
  assert.equal(prefill.petpooja_emp_id, 42);
  assert.equal(prefill.role_id, 'r-paan');
  assert.equal(prefill.team_id, 't-snacks');
  assert.equal(prefill.department_id, 'd-kit');

  const unmapped = [
    { petpoojaEmpId: 42, employeeName: 'mahandar singh' },
    { petpoojaEmpId: 43, employeeName: 'raju kumar' },
  ];

  const partial = resolveUnmappedProgress(unmapped, {
    42: { employeeId: 'e-42', employeeName: 'Mahandar Singh', petpoojaEmpId: 42, mode: 'added' },
  });
  assert.equal(partial.resolvedCount, 1);
  assert.equal(partial.pendingCount, 1);
  assert.equal(partial.allResolved, false);

  const full = resolveUnmappedProgress(unmapped, {
    42: { employeeId: 'e-42', employeeName: 'Mahandar Singh', petpoojaEmpId: 42, mode: 'added' },
    43: { employeeId: 'e-43', employeeName: 'Raju Kumar', petpoojaEmpId: 43, mode: 'linked' },
  });
  assert.equal(full.resolvedCount, 2);
  assert.equal(full.pendingCount, 0);
  assert.equal(full.allResolved, true);
});

test('(j) smart automatic import overlap & diff classification helpers', () => {
  const {
    parseTargetDatesField,
    classifyOrdersOverlap,
    classifyItemOrderDetailsOverlap,
    classifyKotOverlap,
    classifyExecutiveSummaryOverlap,
    classifyAttendanceOverlap,
    shouldAutoApplyMultidayPreview,
    buildMultidayAutoApplyPayload,
  } = loadTsModule('src/lib/sales/smart-import-diff.ts');

  // 1. parseTargetDatesField
  assert.deepEqual([...parseTargetDatesField('["2026-12-16","2026-12-17"]')], ['2026-12-16', '2026-12-17']);
  assert.deepEqual([...parseTargetDatesField('2026-12-16, 2026-12-17')], ['2026-12-16', '2026-12-17']);
  assert.equal(parseTargetDatesField(''), null);
  assert.equal(parseTargetDatesField(null), null);

  // 2. ORDERS_MASTER overlap: identical, spillover subset, and partial->full diff
  const existingOrdersBatches = new Map([
    ['2026-12-14', { record_count: 3, total_net_sales: 1500, revision: 1 }],
    ['2026-12-15', { record_count: 3, total_net_sales: 2100, revision: 2 }],
    ['2026-12-16', { record_count: 40, total_net_sales: 18500, revision: 1 }],
  ]);
  const storedOrders = new Map([
    [
      '2026-12-14',
      [
        { invoice_no: '101', net_sales: 500, status: 'Success' },
        { invoice_no: '102', net_sales: 500, status: 'Success' },
        { invoice_no: '103', net_sales: 500, status: 'Success' },
      ],
    ],
    [
      '2026-12-15',
      [
        { invoice_no: '201', net_sales: 700, status: 'Success' },
        { invoice_no: '202', net_sales: 700, status: 'Success' },
        { invoice_no: '203', net_sales: 700, status: 'Success' },
      ],
    ],
    ['2026-12-16', []],
  ]);
  const ordersRev = new Map([['2026-12-16', 4]]);
  const ordersRes = classifyOrdersOverlap(
    [
      {
        businessDate: '2026-12-14',
        recordCount: 3,
        totalNetSales: 1500,
        data: [
          { invoice_no: '101', net_sales: 500, status: 'Success' },
          { invoice_no: '102', net_sales: 500, status: 'Success' },
          { invoice_no: '103', net_sales: 500, status: 'Success' },
        ],
      },
      {
        // Harmless spillover subset (e.g. 00:15 AM invoice already saved in 2026-12-15)
        businessDate: '2026-12-15',
        recordCount: 1,
        totalNetSales: 700,
        data: [{ invoice_no: '203', net_sales: 700, status: 'Success' }],
      },
      {
        // Genuine mid-day partial -> end-of-day expansion
        businessDate: '2026-12-16',
        recordCount: 95,
        totalNetSales: 44200,
        data: [],
      },
      {
        // New date not in existingBatches
        businessDate: '2026-12-17',
        recordCount: 12,
        totalNetSales: 5200,
        data: [],
      },
    ],
    existingOrdersBatches,
    storedOrders,
    ordersRev
  );
  assert.deepEqual(ordersRes.preservedDates, ['2026-12-14']);
  assert.equal(ordersRes.diffDates.length, 2);
  assert.equal(ordersRes.diffDates[0].date, '2026-12-15');
  assert.equal(ordersRes.diffDates[0].isPartialSubset, true);
  assert.equal(ordersRes.diffDates[0].removedCount, 2);
  assert.equal(ordersRes.diffDates[1].date, '2026-12-16');
  assert.equal(ordersRes.diffDates[1].storedSummary.recordCount, 40);
  assert.equal(ordersRes.diffDates[1].incomingSummary.recordCount, 95);
  assert.equal(ordersRes.diffDates[1].expectedRevision, 4);

  // 3. ITEM_ORDER_DETAILS overlap
  const itemRes = classifyItemOrderDetailsOverlap(
    [
      {
        businessDate: '2026-12-15',
        recordCount: 1,
        totalNetSales: 250,
        data: [{ invoice_no: '203', item_name: 'Dal Tadka', quantity: 1, status: 'Success' }],
      },
      {
        businessDate: '2026-12-16',
        recordCount: 15,
        totalNetSales: 4500,
        data: [],
      },
    ],
    new Map([
      ['2026-12-15', { record_count: 2, total_net_sales: 550 }],
      ['2026-12-16', { record_count: 10, total_net_sales: 3000 }],
    ]),
    new Map([
      [
        '2026-12-15',
        [
          { invoice_no: '202', item_name: 'Paneer Tikka', quantity: 1, status: 'Success' },
          { invoice_no: '203', item_name: 'Dal Tadka', quantity: 1, status: 'Success' },
        ],
      ],
      ['2026-12-16', []],
    ])
  );
  assert.deepEqual(itemRes.preservedDates, []);
  assert.equal(itemRes.diffDates.length, 2);
  assert.equal(itemRes.diffDates[0].date, '2026-12-15');
  assert.equal(itemRes.diffDates[0].isPartialSubset, true);
  assert.equal(itemRes.diffDates[0].removedCount, 1);
  assert.equal(itemRes.diffDates[1].date, '2026-12-16');

  // 4. KOT_ITEMWISE overlap
  const kotRes = classifyKotOverlap(
    [
      {
        businessDate: '2026-12-15',
        recordCount: 1,
        totalNetSales: 200,
        data: [{ kot_id: 'K-1', item_name: 'Tea', qty: 2, item_status: 'Success' }],
      },
      {
        businessDate: '2026-12-16',
        recordCount: 2,
        totalNetSales: 400,
        data: [
          { kot_id: 'K-2', item_name: 'Coffee', qty: 1, item_status: 'Cancelled' },
          { kot_id: 'K-3', item_name: 'Samosa', qty: 2, item_status: 'Success' },
        ],
      },
    ],
    new Map([
      ['2026-12-15', { record_count: 2, total_net_sales: 450 }],
      ['2026-12-16', { record_count: 2, total_net_sales: 400 }],
    ]),
    new Map([
      [
        '2026-12-15',
        [
          { kot_id: 'K-0', item_name: 'Lassi', qty: 1, item_status: 'Success' },
          { kot_id: 'K-1', item_name: 'Tea', qty: 2, item_status: 'Success' },
        ],
      ],
      [
        '2026-12-16',
        [
          { kot_id: 'K-2', item_name: 'Coffee', qty: 1, item_status: 'Success' },
          { kot_id: 'K-3', item_name: 'Samosa', qty: 2, item_status: 'Success' },
        ],
      ],
    ])
  );
  assert.deepEqual(kotRes.preservedDates, []);
  assert.equal(kotRes.diffDates.length, 2);
  assert.equal(kotRes.diffDates[0].date, '2026-12-15');
  assert.equal(kotRes.diffDates[0].isPartialSubset, true);
  assert.equal(kotRes.diffDates[0].removedCount, 1);
  assert.equal(kotRes.diffDates[1].date, '2026-12-16');

  // 5. EXECUTIVE_SUMMARY overlap
  const execSame = classifyExecutiveSummaryOverlap(
    '2026-12-15',
    { successful_bills_count: 50, cancelled_bills_count: 1, net_sales: 25000, grand_total: 26250 },
    { record_count: 1, total_net_sales: 25000 },
    { successful_bills_count: 50, cancelled_bills_count: 1, net_sales: 25000, grand_total: 26250 }
  );
  assert.deepEqual(execSame.preservedDates, ['2026-12-15']);
  assert.equal(execSame.diffDates.length, 0);

  const execDiff = classifyExecutiveSummaryOverlap(
    '2026-12-16',
    { successful_bills_count: 85, cancelled_bills_count: 2, net_sales: 41500, grand_total: 43575 },
    { record_count: 1, total_net_sales: 18500 },
    { successful_bills_count: 40, cancelled_bills_count: 1, net_sales: 18500, grand_total: 19425 }
  );
  assert.equal(execDiff.diffDates.length, 1);
  assert.equal(execDiff.diffDates[0].storedSummary.recordCount, 40);
  assert.equal(execDiff.diffDates[0].incomingSummary.recordCount, 85);

  // 6. ATTENDANCE_MASTER overlap (protected admin overrides must not trigger diffs)
  const attRes = classifyAttendanceOverlap(
    ['2026-12-14', '2026-12-15', '2026-12-16'],
    new Map([
      [
        '2026-12-14',
        {
          rows: [
            { employee_id: 'e1', status: 'FD', shift_multiplier: 1 },
            { employee_id: 'e2', status: 'Absent', shift_multiplier: 0 },
          ],
          fdCount: 1,
          hdCount: 0,
          absentCount: 1,
        },
      ],
      [
        '2026-12-15',
        {
          rows: [
            { employee_id: 'e1', status: 'Absent', shift_multiplier: 0 },
          ],
          fdCount: 0,
          hdCount: 0,
          absentCount: 1,
        },
      ],
      [
        '2026-12-16',
        {
          rows: [
            { employee_id: 'e1', status: 'FD', shift_multiplier: 1 },
            { employee_id: 'e2', status: 'FD', shift_multiplier: 1 },
          ],
          fdCount: 2,
          hdCount: 0,
          absentCount: 0,
        },
      ],
    ]),
    new Map([
      [
        '2026-12-14',
        [
          { employee_id: 'e1', status: 'FD', shift_multiplier: 1, is_admin_override: false },
          { employee_id: 'e2', status: 'Absent', shift_multiplier: 0, is_admin_override: false },
        ],
      ],
      [
        '2026-12-15',
        [
          // Admin overrode e1 to FD; file has Absent -> must be preserved silently
          { employee_id: 'e1', status: 'FD', shift_multiplier: 1, is_admin_override: true },
        ],
      ],
      [
        '2026-12-16',
        [
          { employee_id: 'e1', status: 'FD', shift_multiplier: 1, is_admin_override: false },
          { employee_id: 'e2', status: 'Absent', shift_multiplier: 0, is_admin_override: false },
        ],
      ],
    ]),
    new Map([
      ['2026-12-14', { mapped_count: 2 }],
      ['2026-12-15', { mapped_count: 1 }],
      ['2026-12-16', { mapped_count: 2 }],
    ])
  );
  assert.deepEqual(attRes.preservedDates, ['2026-12-14', '2026-12-15']);
  assert.equal(attRes.diffDates.length, 1);
  assert.equal(attRes.diffDates[0].date, '2026-12-16');
  assert.equal(attRes.diffDates[0].incomingSummary.changedEmployeeCount, 1);

  // 7. Multi-day audit auto-apply decision & payload builder
  const noChangePreview = {
    reportType: 'DISCOUNTED_ORDERS',
    fileName: 'discounted.xlsx',
    fileChecksum: 'abc',
    dateFrom: '2026-12-10',
    dateTo: '2026-12-16',
    summary: { totalParsed: 10, newCount: 3, changedCount: 0, unchangedCount: 7 },
    newRecords: [{ key: 'k1' }, { key: 'k2' }, { naturalKey: 'k3' }],
    changedRecords: [],
    unchangedRecords: [],
  };
  assert.equal(shouldAutoApplyMultidayPreview(noChangePreview), true);
  const autoPayload = buildMultidayAutoApplyPayload(noChangePreview);
  assert.deepEqual(autoPayload.selectedNewKeys, ['k1', 'k2', 'k3']);
  assert.equal(autoPayload.confirmCoverageOnly, false);

  const coverageOnlyPreview = {
    ...noChangePreview,
    summary: { totalParsed: 7, newCount: 0, changedCount: 0, unchangedCount: 7 },
    newRecords: [],
  };
  assert.equal(shouldAutoApplyMultidayPreview(coverageOnlyPreview), true);
  assert.equal(buildMultidayAutoApplyPayload(coverageOnlyPreview).confirmCoverageOnly, true);

  const manualReviewPreview = {
    ...noChangePreview,
    summary: { totalParsed: 10, newCount: 2, changedCount: 1, unchangedCount: 7 },
  };
  assert.equal(shouldAutoApplyMultidayPreview(manualReviewPreview), false);
});
