import test from 'node:test';
import assert from 'node:assert/strict';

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

function pickBusinessDateFn(mod) {
  const fn =
    mod.getPetpoojaBusinessDate ||
    mod.resolvePetpoojaBusinessDate ||
    mod.derivePetpoojaBusinessDate ||
    mod.computePetpoojaBusinessDate ||
    mod.getBusinessDateFromTimestamp ||
    mod.default;
  assert.equal(typeof fn, 'function', 'business-date.ts must export a business-date resolution function');
  return fn;
}

function pickMultidayParserFn(mod) {
  const fn =
    mod.parseMultidayPetpoojaBuffer ||
    mod.parsePetpoojaMultidayBuffer ||
    mod.parseMultidayReportBuffer ||
    mod.default;
  assert.equal(typeof fn, 'function', 'multiday-parser.ts must export a buffer parser function');
  return fn;
}

test('F5/F6 (business-date.ts): 02:30:00 IST rollover maps <02:30 to D-1 and >=02:30 to D', () => {
  const mod = loadTsModule('src/lib/petpooja/business-date.ts');
  const toBizDate = pickBusinessDateFn(mod);

  assert.equal(toBizDate('2099-01-11 00:00:00'), '2099-01-10');
  assert.equal(toBizDate('2099-01-11 01:45:00'), '2099-01-10');
  assert.equal(toBizDate('2099-01-11 02:29:59'), '2099-01-10');
  assert.equal(toBizDate('2099-01-11 02:30:00'), '2099-01-11');
  assert.equal(toBizDate('2099-01-11 23:59:59'), '2099-01-11');
  assert.equal(toBizDate('2099-01-10T20:59:59Z'), '2099-01-10'); // 02:29:59 IST
  assert.equal(toBizDate('2099-01-10T21:00:00Z'), '2099-01-11'); // 02:30:00 IST
});

test('F2/F5 (parser.ts): Orders Master extracts tip_amount, cancel_reason, sub_order_type and preserves raw order_type', () => {
  const { parsePetpoojaBuffer } = loadTsModule('src/lib/petpooja/parser.ts');
  const buf = buildOrdersMasterXlsx({
    businessDate: '2099-01-10',
    rows: [
      {
        invoiceNo: 'TEST-E2E-OM-1',
        date: '2099-01-10 21:15:00',
        kotNo: '101,102',
        paymentType: 'UPI',
        orderType: 'Delivery(Parcel)',
        subOrderType: 'Snacks Stall',
        status: 'Success',
        tipAmount: 150.5,
        cancelReason: '',
        netSales: 500,
        grandTotal: 675.5,
      },
      {
        invoiceNo: 'TEST-E2E-OM-2',
        date: '2099-01-10 22:00:00',
        kotNo: '103',
        paymentType: 'Cash',
        orderType: 'Dine In',
        subOrderType: 'Dine In',
        status: 'Cancelled',
        tipAmount: 0,
        cancelReason: 'Guest left early',
        netSales: 0,
        grandTotal: 0,
      },
    ],
  });

  const parsed = parsePetpoojaBuffer(buf, 'TEST-E2E-orders-master.xlsx');
  assert.equal(parsed.reportType, 'ORDERS_MASTER');
  assert.equal(parsed.businessDate, '2099-01-10');
  assert.equal(parsed.data.length, 2);

  const row1 = parsed.data[0];
  assert.equal(row1.order_type, 'Delivery(Parcel)', 'Raw order_type must be preserved verbatim (AGENTS.md)');
  assert.equal(row1.sub_order_type, 'Snacks Stall');
  assert.equal(Number(row1.tip_amount), 150.5);
  assert.equal(row1.cancel_reason ?? null, null);

  const row2 = parsed.data[1];
  assert.equal(Number(row2.tip_amount), 0);
  assert.equal(row2.cancel_reason, 'Guest left early');
  assert.equal(row2.sub_order_type, 'Dine In');
});

test('F2/F5 (parser.ts): KOT Itemwise parses 11 columns, 02:30 rollover, duplicate line_index, and Cancelled edge cases', () => {
  const { parsePetpoojaBuffer } = loadTsModule('src/lib/petpooja/parser.ts');
  const buf = buildKotItemwiseXlsx({
    businessDate: '2099-01-10',
    rows: [
      {
        kotId: 501,
        orderType: 'Dine In',
        tableNo: 7,
        serverName: 'Ajay',
        itemName: 'Tandoori Roti',
        qty: 2,
        price: 30,
        itemStatus: 'Success',
        punchTime: '2099-01-11 02:29:59',
        preparedTime: '2099-01-11 02:38:00',
        prepTimeMins: 8.02,
      },
      {
        kotId: 501,
        orderType: 'Dine In',
        tableNo: 7,
        serverName: 'Ajay',
        itemName: 'Tandoori Roti',
        qty: 1,
        price: 30,
        itemStatus: 'Success',
        punchTime: '2099-01-11 02:29:59',
        preparedTime: '2099-01-11 02:38:00',
        prepTimeMins: 8.02,
      },
      {
        kotId: 502,
        orderType: 'Dine In',
        tableNo: 4,
        serverName: 'Sumit',
        itemName: 'Paneer Tikka',
        qty: 1,
        price: 320,
        itemStatus: 'Cancelled',
        punchTime: '2099-01-10 21:10:00',
        preparedTime: '',
        prepTimeMins: -2,
      },
    ],
  });

  const parsed = parsePetpoojaBuffer(buf, 'TEST-E2E-kot.xlsx');
  assert.equal(parsed.reportType, 'KOT_ITEMWISE');
  assert.equal(parsed.businessDate, '2099-01-10');
  assert.equal(parsed.data.length, 3, 'Duplicate identical KOT lines must NOT be collapsed or dropped');

  const lineIndices = parsed.data
    .filter((r) => String(r.kot_id) === '501' && r.item_name === 'Tandoori Roti')
    .map((r) => r.line_index);
  assert.deepEqual(lineIndices, [0, 1], 'Duplicate KOT lines must receive deterministic line_index 0, 1');
  assert.equal(parsed.data[0].business_date, '2099-01-10', '02:29:59 punch must stay on 2099-01-10');

  const cancelled = parsed.data.find((r) => r.item_status === 'Cancelled');
  assert.ok(cancelled, 'Cancelled KOT row must be preserved');
  assert.equal(Number.isNaN(cancelled.prep_time_mins ?? 0), false, 'prep_time_mins must never be NaN');
});

test('F5 (petpooja-completeness.ts): enforces requiredCount === 4 including KOT_ITEMWISE', () => {
  const comp = loadTsModule('src/lib/sales/petpooja-completeness.ts');

  assert.equal(comp.REQUIRED_PETPOOJA_DAILY_REPORTS.length, 4);
  assert.ok(comp.REQUIRED_PETPOOJA_DAILY_REPORTS.includes('KOT_ITEMWISE'));

  const partial = comp.evaluatePetpoojaReportStatus(
    '2099-01-10',
    ['ITEM_ORDER_DETAILS', 'ORDERS_MASTER', 'EXECUTIVE_SUMMARY'],
    '2099-01-12'
  );
  assert.equal(partial.requiredCount, 4);
  assert.equal(partial.importedCount, 3);
  assert.equal(partial.isComplete, false);
  assert.ok(partial.missingReportTypes.includes('KOT_ITEMWISE'));
  assert.notEqual(partial.status, 'uploaded');

  const complete = comp.evaluatePetpoojaReportStatus(
    '2099-01-10',
    ['ITEM_ORDER_DETAILS', 'ORDERS_MASTER', 'EXECUTIVE_SUMMARY', 'KOT_ITEMWISE'],
    '2099-01-12'
  );
  assert.equal(complete.requiredCount, 4);
  assert.equal(complete.importedCount, 4);
  assert.equal(complete.isComplete, true);
  assert.equal(complete.status, 'uploaded');
});

test('F6 (multiday-parser.ts): parses all 5 multi-day reports accurately (Total skip, burst, C31, #3780, 7-part key & 02:30 rollover)', () => {
  const mod = loadTsModule('src/lib/petpooja/multiday-parser.ts');
  const parseMultiday = pickMultidayParserFn(mod);

  // 1. Due Payment: skips Row 7 "Total"
  const dueParsed = parseMultiday(
    buildDuePaymentXlsx({
      dateRangeText: '2099-01-10 to 2099-01-12',
      rows: [
        { invoiceNo: 'TEST-E2E-D1', date: '2099-01-11 01:15:00', total: 1000, receivedAmount: 200, remainingAmount: 800 },
        { invoiceNo: 'TEST-E2E-D2', date: '2099-01-11 02:30:00', total: 500, receivedAmount: 0, remainingAmount: 500 },
      ],
    }),
    'TEST-E2E-due.xlsx'
  );
  const dueRows = dueParsed.rows || dueParsed.data || dueParsed.records;
  assert.equal(dueRows.length, 2, 'Due Payment parser must skip Total summary row');
  assert.equal(dueRows[0].business_date, '2099-01-10', '01:15:00 must roll back to D-1');
  assert.equal(dueRows[1].business_date, '2099-01-11', '02:30:00 must stay on D');

  // 2. Order Print Count: detects timing burst
  const printParsed = parseMultiday(
    buildOrderPrintCountXlsx({
      dateRangeText: '2099-01-10 to 2099-01-12',
      rows: [
        {
          invoiceNo: 'TEST-E2E-P1',
          date: '2099-01-10 21:00:00',
          noOfPrints: 2,
          printTiming: '2099-01-10 21:00:01, 2099-01-10 21:00:05, 2099-01-10 21:01:00, 2099-01-10 21:02:00',
        },
      ],
    }),
    'TEST-E2E-print.xlsx'
  );
  const printRows = printParsed.rows || printParsed.data || printParsed.records;
  assert.equal(printRows.length, 1);
  assert.equal(printRows[0].has_timing_burst, true);

  // 3. Complimentary Orders: date-scoped (business_date, order_no) for C31
  const compParsed = parseMultiday(
    buildComplimentaryOrdersXlsx({
      rows: [
        { createdDate: '10 Jan 2099', orderNo: 'C31', reason: 'VIP' },
        { createdDate: '11 Jan 2099', orderNo: 'C31', reason: 'Staff' },
      ],
    }),
    'TEST-E2E-comp.xlsx'
  );
  const compRows = compParsed.rows || compParsed.data || compParsed.records;
  assert.equal(compRows.length, 2);
  assert.deepEqual(
    compRows.map((r) => `${r.business_date}:${r.order_no}`).sort(),
    ['2099-01-10:C31', '2099-01-11:C31']
  );

  // 4. Discounted Orders: #3780 with Lancho phone & blank reason
  const discParsed = parseMultiday(
    buildDiscountedOrdersXlsx({
      rows: [
        {
          createdDate: '28 Sep 2026',
          orderNo: '3780',
          orderType: 'Snacks Stall',
          billerName: 'Webaccept',
          customerPhone: '9927300836',
          reason: '',
        },
      ],
    }),
    'TEST-E2E-disc.xlsx'
  );
  const discRows = discParsed.rows || discParsed.data || discParsed.records;
  assert.equal(discRows.length, 1);
  assert.equal(discRows[0].order_no, '3780');
  assert.equal(discRows[0].customer_phone, '9927300836');

  // 5. Order Audit: Item Wise: 02:30 rollover + 7-part natural key fields
  const auditParsed = parseMultiday(
    buildOrderAuditXlsx({
      dateRangeText: '2099-01-10 to 2099-01-12',
      rows: [
        {
          created: '2099-01-11 00:15:00',
          invoiceNo: 'TEST-E2E-A1',
          paymentType: 'Cash',
          itemName: 'Masala Tea',
          itemModifiedDate: '2099-01-11 00:30:00',
          oldValue: 2,
          newValue: 0,
          itemStatus: 'Deleted',
          when: 'After Settle',
          reason: 'TEST-E2E-audit',
        },
      ],
    }),
    'TEST-E2E-audit.xlsx'
  );
  const auditRows = auditParsed.rows || auditParsed.data || auditParsed.records;
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].business_date, '2099-01-10');
  assert.equal(auditRows[0].when_modified || auditRows[0].when, 'After Settle');
  assert.equal(auditRows[0].item_status, 'Deleted');
});

test('F6 (multiday-diff.ts): classifies New, Unchanged, and Changed (Before -> After) rows accurately', () => {
  const diffMod = loadTsModule('src/lib/sales/multiday-diff.ts');
  const diffFn =
    diffMod.computeMultidayDiff ||
    diffMod.diffMultidayRecords ||
    diffMod.buildMultidayPreviewDiff ||
    diffMod.default;
  assert.equal(typeof diffFn, 'function', 'multiday-diff.ts must export a diff computation function');

  const existing = [
    {
      business_date: '2099-01-10',
      invoice_no: 'TEST-E2E-D1',
      total_amount: 1000,
      received_amount: 0,
      remaining_amount: 1000,
    },
    {
      business_date: '2099-01-10',
      invoice_no: 'TEST-E2E-D2',
      total_amount: 500,
      received_amount: 0,
      remaining_amount: 500,
    },
  ];
  const incoming = [
    // Unchanged
    {
      business_date: '2099-01-10',
      invoice_no: 'TEST-E2E-D1',
      total_amount: 1000,
      received_amount: 0,
      remaining_amount: 1000,
    },
    // Changed
    {
      business_date: '2099-01-10',
      invoice_no: 'TEST-E2E-D2',
      total_amount: 500,
      received_amount: 200,
      remaining_amount: 300,
    },
    // New (overlapping Day 2/3)
    {
      business_date: '2099-01-11',
      invoice_no: 'TEST-E2E-D3',
      total_amount: 750,
      received_amount: 0,
      remaining_amount: 750,
    },
  ];

  const result = diffFn('DUE_PAYMENTS', incoming, existing);
  const newRows = result.newRecords || result.new || [];
  const unchangedRows = result.unchangedRecords || result.unchanged || [];
  const changedRows = result.changedRecords || result.changed || [];

  assert.equal(newRows.length, 1);
  assert.equal(unchangedRows.length, 1);
  assert.equal(changedRows.length, 1);
});

test('F5 (variance.ts): Cancelled KOT items add raw-material BOM leakage without double-counting Success KOTs', async () => {
  const dishId = '00000000-0000-4000-8000-000000000101';
  const recipeId = '00000000-0000-4000-8000-000000000201';
  const rawItemId = '00000000-0000-4000-8000-000000000301';

  const tableFixtures = {
    sales_order_items: [
      { item_name: 'Dal Baati Churma', quantity: 2, status: 'Success', business_date: '2099-01-10' },
    ],
    sales_kot_items: [
      { item_name: 'Dal Baati Churma', qty: 2, item_status: 'Success', business_date: '2099-01-10' },
      { item_name: 'Dal Baati Churma', qty: 1, item_status: 'Cancelled', business_date: '2099-01-10' },
    ],
    pos_menu_items: [
      { id: dishId, name: 'Dal Baati Churma', normalized_name: 'dal baati churma', is_active: true, recipe_id: recipeId, product_type: 'INDIVIDUAL_DISH' },
    ],
    pos_menu_item_aliases: [],
    yatra_menu_merge_logs: [],
    yatra_menu_item_variants: [
      { id: '00000000-0000-4000-8000-000000000401', menu_item_id: dishId, recipe_id: recipeId, serving_quantity: 1, serving_unit: 'pcs', is_default: true, is_active: true },
    ],
    yatra_combos_thalis: [],
    yatra_recipes: [
      { id: recipeId, name: 'Dal Baati Recipe', category: 'Main', batch_yield_quantity: 1, batch_yield_unit: 'pcs', portion_size_quantity: 1, portion_size_unit: 'pcs', is_active: true },
    ],
    yatra_recipe_ingredients: [
      { recipe_id: recipeId, ingredient_type: 'RAW_MATERIAL', ingredient_group_id: null, inventory_item_id: rawItemId, sub_recipe_id: null, quantity: 0.5, unit: 'kg' },
    ],
    yatra_ingredient_unit_conversions: [],
    inventory_items: [
      {
        id: rawItemId,
        item_code: 'ING-001',
        name: 'Toor Dal',
        is_active: true,
        is_costed: true,
        current_weighted_average_cost: 100,
        unit: { symbol: 'kg' },
        category: { name: 'Kitchen' },
      },
    ],
    consumption_issues: [],
    stock_movements: [],
    inventory_counts: [],
  };

  function makeMockQuery(tableName) {
    let rows = [...(tableFixtures[tableName] || [])];
    const q = {
      select() { return q; },
      eq(col, val) { rows = rows.filter((r) => r[col] === val); return q; },
      neq(col, val) { rows = rows.filter((r) => r[col] !== val); return q; },
      gte(col, val) { rows = rows.filter((r) => String(r[col]) >= String(val)); return q; },
      lte(col, val) { rows = rows.filter((r) => String(r[col]) <= String(val)); return q; },
      in(col, vals) { rows = rows.filter((r) => vals.includes(r[col])); return q; },
      order() { return q; },
      range(from, to) { rows = rows.slice(from, to + 1); return q; },
      then(resolve) { return Promise.resolve({ data: rows, error: null }).then(resolve); },
    };
    return q;
  }

  const mockSupabase = { from: (t) => makeMockQuery(t) };
  const { calculateInventoryVariance } = loadTsModule('src/lib/inventory/variance.ts');
  const report = await calculateInventoryVariance(mockSupabase, '2099-01-10', '2099-01-10', 'movement_based', true);

  // Must surface Cancelled KOT leakage either in report.cancelledKotLeakage / cancelled_kot_leakage or included in theoretical_consumption:
  const hasLeakagePayload =
    Boolean(report.cancelledKotLeakage || report.cancelled_kot_leakage) ||
    report.items.some((it) => it.item_id === rawItemId && it.theoretical_consumption === 1.5);

  assert.ok(
    hasLeakagePayload,
    'variance.ts must incorporate Cancelled KOT items into leakage summary or BOM demand without double-counting Success KOTs'
  );

  // If Success KOTs were double-counted, theoretical_consumption would be 2.0+ kg
  const dalItem = report.items.find((it) => it.item_id === rawItemId);
  assert.ok(dalItem, 'Toor Dal must appear in variance items');
  assert.ok(dalItem.theoretical_consumption <= 1.5, `Success KOT must not double-count BOM demand (got ${dalItem.theoretical_consumption})`);
});

test('F9 (attendance-parser.ts): ID-first matching handles colliding names, trailing spaces, (Inactive)/(Left), and multi-day/exempt flags', () => {
  const mod = loadTsModule('src/lib/petpooja/attendance-parser.ts');
  const buf = buildAttendoMasterXlsx({
    rows: [
      { employeeId: 89, employeeName: 'Sumit ', date: '10-01-2099', status: 'HD', punchIn: '05:07 PM', punchOut: '11:16 PM', workingHours: '6h 9m' },
      { employeeId: 16, employeeName: 'Sumit', date: '10-01-2099', status: 'FD', punchIn: '10:00 AM', punchOut: '10:00 PM', workingHours: '12h 0m' },
      { employeeId: 101, employeeName: 'Uday Kumar Sharma (Inactive)', date: '10-01-2099', status: 'Absent', punchIn: '-', punchOut: '-', workingHours: '-' },
      { employeeId: 112, employeeName: 'Uday Kumar Sharma (Left)', date: '10-01-2099', status: 'FD', punchIn: '10:00 AM', punchOut: '09:00 PM', workingHours: '11h 0m' },
      { employeeId: 1, employeeName: 'Nihaar Tyagi', date: '10-01-2099', status: 'FD', punchIn: '11:00 AM', punchOut: '02:00 PM', workingHours: '3h 0m' },
    ],
  });

  const parsed = mod.parsePetpoojaAttendanceBuffer(buf, 'TEST-E2E-attendo.xlsx');
  assert.equal(parsed.businessDate, '2099-01-10');
  assert.equal(parsed.records.length, 5);
  assert.deepEqual(
    parsed.records.map((r) => r.petpoojaEmpId).sort((a, b) => a - b),
    [1, 16, 89, 101, 112]
  );

  // Verify Phase 2 name normalization / suffix stripping helper exists and works cleanly
  const stripFn = mod.normalizeAttendoEmployeeName || mod.stripAttendoStatusSuffix || mod.cleanEmployeeName;
  assert.equal(typeof stripFn, 'function', 'attendance-parser.ts must export Attendo name suffix normalization helper in Phase 2');
  assert.equal(stripFn('Uday Kumar Sharma (Inactive)'), 'Uday Kumar Sharma');
  assert.equal(stripFn('Uday Kumar Sharma (Left)'), 'Uday Kumar Sharma');
  assert.equal(stripFn('Sumit '), 'Sumit');
});
