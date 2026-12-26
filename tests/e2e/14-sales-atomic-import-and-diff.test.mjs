import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  classifyOrdersOverlap,
  classifyItemOrderDetailsOverlap,
  classifyKotOverlap,
  MAX_DIFF_SAMPLE_ROWS,
  sortPendingImportsByDependency,
} from '../../src/lib/sales/smart-import-diff.ts';

const ROOT = process.cwd();
const MIGRATION_PATH = path.join(
  ROOT,
  'supabase',
  'migrations',
  '20261226150000_atomic_sales_item_kot_import.sql'
);
const migrationSql = fs.readFileSync(MIGRATION_PATH, 'utf8');

test('ORDERS_MASTER row-level diff detects ₹0 missing bill, edits, balanced swaps, partial subsets, and identical days without double counting', () => {
  const stored = [
    { invoice_no: '101', status: 'Success', net_sales: 500, grand_total: 525, order_type: 'Dine In', payment_type: 'Cash' },
    { invoice_no: '102', status: 'Success', net_sales: 300, grand_total: 315, order_type: 'Take Away', payment_type: 'UPI' },
  ];
  const existingBatches = new Map([
    ['2026-12-13', { record_count: 2, total_net_sales: 800, revision: 3 }],
  ]);

  // 1. 1 strictly missing ₹0 bill
  const missingZero = classifyOrdersOverlap(
    [{ businessDate: '2026-12-13', recordCount: 3, totalNetSales: 800, data: [...stored, { invoice_no: '103', status: 'Success', net_sales: 0, grand_total: 0, order_type: 'Dine In', payment_type: 'Cash' }] }],
    existingBatches,
    new Map([['2026-12-13', stored]]),
    new Map([['2026-12-13', 3]])
  );
  assert.deepEqual(missingZero.preservedDates, []);
  assert.equal(missingZero.diffDates[0].addedCount, 1);
  assert.equal(missingZero.diffDates[0].changedCount, 0);
  assert.equal(missingZero.diffDates[0].removedCount, 0);
  assert.equal(missingZero.diffDates[0].isPartialSubset, false);

  // 2. 1 edited existing invoice (payment_type changed) -> changedCount: 1, added: 0, removed: 0
  const edited = classifyOrdersOverlap(
    [{
      businessDate: '2026-12-13',
      recordCount: 2,
      totalNetSales: 800,
      data: [
        stored[0],
        { ...stored[1], payment_type: 'Card' },
      ],
    }],
    existingBatches,
    new Map([['2026-12-13', stored]])
  );
  assert.equal(edited.diffDates.length, 1);
  assert.equal(edited.diffDates[0].addedCount, 0);
  assert.equal(edited.diffDates[0].changedCount, 1);
  assert.equal(edited.diffDates[0].removedCount, 0);

  // 3. Balanced swap (same count + same net total, different invoice_no)
  const swap = classifyOrdersOverlap(
    [{
      businessDate: '2026-12-13',
      recordCount: 2,
      totalNetSales: 800,
      data: [
        stored[0],
        { invoice_no: '999', status: 'Success', net_sales: 300, grand_total: 315, order_type: 'Take Away', payment_type: 'UPI' },
      ],
    }],
    existingBatches,
    new Map([['2026-12-13', stored]])
  );
  assert.equal(swap.diffDates.length, 1);
  assert.equal(swap.diffDates[0].addedCount, 1);
  assert.equal(swap.diffDates[0].changedCount, 0);
  assert.equal(swap.diffDates[0].removedCount, 1);

  // 4. Partial-day subset -> flagged with removedCount > 0
  const partial = classifyOrdersOverlap(
    [{ businessDate: '2026-12-13', recordCount: 1, totalNetSales: 500, data: [stored[0]] }],
    existingBatches,
    new Map([['2026-12-13', stored]])
  );
  assert.deepEqual(partial.preservedDates, []);
  assert.equal(partial.diffDates[0].addedCount, 0);
  assert.equal(partial.diffDates[0].changedCount, 0);
  assert.equal(partial.diffDates[0].removedCount, 1);
  assert.equal(partial.diffDates[0].isPartialSubset, true);

  // 5. Identical day -> preserved
  const identical = classifyOrdersOverlap(
    [{ businessDate: '2026-12-13', recordCount: 2, totalNetSales: 800, data: [...stored] }],
    existingBatches,
    new Map([['2026-12-13', stored]])
  );
  assert.deepEqual(identical.preservedDates, ['2026-12-13']);
  assert.equal(identical.diffDates.length, 0);

  // 6. Sample row diff arrays & exact 25-row cap
  const manyIncoming = [
    ...stored,
    ...Array.from({ length: 30 }, (_, i) => ({
      invoice_no: `2${String(i).padStart(2, '0')}`,
      status: 'Success',
      net_sales: 100,
      grand_total: 105,
      order_type: 'Dine In',
      payment_type: 'UPI',
      order_timestamp: '2026-12-13T14:30:00Z',
    })),
  ];
  const capped = classifyOrdersOverlap(
    [{ businessDate: '2026-12-13', recordCount: manyIncoming.length, totalNetSales: 3800, data: manyIncoming }],
    existingBatches,
    new Map([['2026-12-13', stored]])
  );
  assert.equal(capped.diffDates[0].sampleRows.length, MAX_DIFF_SAMPLE_ROWS);
  assert.equal(capped.diffDates[0].remainingDiffRows, 5);
  assert.equal(capped.diffDates[0].sampleRows[0].kind, 'added');
  assert.equal(capped.diffDates[0].sampleRows[0].ref, '#200');
  assert.equal(capped.diffDates[0].sampleRows[0].time, '20:00');
  assert.equal(capped.diffDates[0].netDelta, 3000);
});

test('sortPendingImportsByDependency enforces ORDERS -> ITEM -> KOT -> MULTIDAY -> EXECUTIVE order', () => {
  const input = [
    { id: 'exec', detectedType: 'EXECUTIVE_SUMMARY', category: 'sales' },
    { id: 'audit', detectedType: 'DISCOUNTED_ORDERS', category: 'multiday' },
    { id: 'kot', detectedType: 'KOT_ITEMWISE', category: 'sales' },
    { id: 'item', detectedType: 'ITEM_ORDER_DETAILS', category: 'sales' },
    { id: 'orders', detectedType: 'ORDERS_MASTER', category: 'sales' },
  ];
  const sorted = sortPendingImportsByDependency(input).map((x) => x.id);
  assert.deepEqual(sorted, ['orders', 'item', 'kot', 'audit', 'exec']);
});

test('sampleRows includes edited changeSummary for ORDERS_MASTER, ITEM_ORDER_DETAILS, and KOT_ITEMWISE', () => {
  const oRes = classifyOrdersOverlap(
    [{
      businessDate: '2026-12-13',
      recordCount: 1,
      totalNetSales: 500,
      data: [{ invoice_no: '101', status: 'Cancelled', net_sales: 500, grand_total: 525, order_type: 'Dine In', payment_type: 'Cash' }],
    }],
    new Map([['2026-12-13', { record_count: 1, total_net_sales: 500 }]]),
    new Map([['2026-12-13', [{ invoice_no: '101', status: 'Success', net_sales: 500, grand_total: 525, order_type: 'Dine In', payment_type: 'Cash' }]]])
  );
  assert.equal(oRes.diffDates[0].sampleRows[0].kind, 'edited');
  assert.match(oRes.diffDates[0].sampleRows[0].changeSummary, /Success → Cancelled/);

  const iRes = classifyItemOrderDetailsOverlap(
    [{
      businessDate: '2026-12-13',
      recordCount: 1,
      totalNetSales: 140,
      data: [{ invoice_no: '101', item_name: 'Lassi', quantity: 1, status: 'Success', subtotal: 140, net_sales: 140, final_total: 140 }],
    }],
    new Map([['2026-12-13', { record_count: 1, total_net_sales: 120 }]]),
    new Map([['2026-12-13', [{ invoice_no: '101', item_name: 'Lassi', quantity: 1, status: 'Success', subtotal: 120, net_sales: 120, final_total: 120 }]]])
  );
  assert.equal(iRes.diffDates[0].sampleRows[0].kind, 'edited');
  assert.match(iRes.diffDates[0].sampleRows[0].changeSummary, /₹120 → ₹140/);

  const kRes = classifyKotOverlap(
    [{
      businessDate: '2026-12-13',
      recordCount: 1,
      totalNetSales: 114,
      data: [{ kot_id: 'K-9', item_name: 'Chai', qty: 2, item_status: 'Success', price: 57, punch_time: '2026-12-13T12:00:00Z', prep_time_mins: 5 }],
    }],
    new Map([['2026-12-13', { record_count: 0, total_net_sales: 0 }]]),
    new Map([['2026-12-13', []]])
  );
  assert.equal(kRes.diffDates[0].sampleRows[0].kind, 'added');
  assert.equal(kRes.diffDates[0].sampleRows[0].ref, 'KOT K-9');
  assert.equal(kRes.diffDates[0].sampleRows[0].amount, 114);
  assert.equal(kRes.diffDates[0].netDelta, 114);
});

test('ITEM_ORDER_DETAILS row-level diff catches ₹0 missing items, balanced swaps, edits, and identical days', () => {
  const stored = [
    { invoice_no: '101', item_name: 'Dal Tadka', quantity: 1, status: 'Success', subtotal: 200, net_sales: 200, final_total: 210 },
    { invoice_no: '102', item_name: 'Roti', quantity: 2, status: 'Success', subtotal: 100, net_sales: 100, final_total: 105 },
  ];
  const batches = new Map([['2026-12-13', { record_count: 2, total_net_sales: 300 }]]);

  // 1. Missing ₹0 complimentary/water item
  const missingZero = classifyItemOrderDetailsOverlap(
    [{
      businessDate: '2026-12-13',
      recordCount: 3,
      totalNetSales: 300,
      data: [...stored, { invoice_no: '103', item_name: 'Water', quantity: 1, status: 'Success', subtotal: 0, net_sales: 0, final_total: 0 }],
    }],
    batches,
    new Map([['2026-12-13', stored]])
  );
  assert.equal(missingZero.diffDates.length, 1);
  assert.equal(missingZero.diffDates[0].addedCount, 1);
  assert.equal(missingZero.diffDates[0].changedCount, 0);
  assert.equal(missingZero.diffDates[0].removedCount, 0);

  // 2. Balanced swap (same count + same total, different item)
  const swap = classifyItemOrderDetailsOverlap(
    [{
      businessDate: '2026-12-13',
      recordCount: 2,
      totalNetSales: 300,
      data: [
        stored[0],
        { invoice_no: '102', item_name: 'Naan', quantity: 2, status: 'Success', subtotal: 100, net_sales: 100, final_total: 105 },
      ],
    }],
    batches,
    new Map([['2026-12-13', stored]])
  );
  assert.equal(swap.diffDates.length, 1);
  assert.equal(swap.diffDates[0].addedCount, 1);
  assert.equal(swap.diffDates[0].changedCount, 0);
  assert.equal(swap.diffDates[0].removedCount, 1);

  // 3. Single-line rate edit on same (invoice_no, item_name) -> changedCount: 1, added: 0, removed: 0
  const edited = classifyItemOrderDetailsOverlap(
    [{
      businessDate: '2026-12-13',
      recordCount: 2,
      totalNetSales: 300,
      data: [
        { ...stored[0], subtotal: 220, final_total: 231 },
        stored[1],
      ],
    }],
    batches,
    new Map([['2026-12-13', stored]])
  );
  assert.equal(edited.diffDates[0].addedCount, 0);
  assert.equal(edited.diffDates[0].changedCount, 1);
  assert.equal(edited.diffDates[0].removedCount, 0);

  // 4. Identical -> preserved
  const identical = classifyItemOrderDetailsOverlap(
    [{ businessDate: '2026-12-13', recordCount: 2, totalNetSales: 300, data: [...stored] }],
    batches,
    new Map([['2026-12-13', stored]])
  );
  assert.deepEqual(identical.preservedDates, ['2026-12-13']);
  assert.equal(identical.diffDates.length, 0);
});

test('KOT_ITEMWISE row-level diff catches price, punch_time, and prep_time_mins edits and preserves identical days', () => {
  const stored = [
    { kot_id: 'K-1', item_name: 'Tea', qty: 2, item_status: 'Success', price: 40, punch_time: '2026-12-13T10:05:12.000Z', prep_time_mins: 6 },
    { kot_id: 'K-2', item_name: 'Samosa', qty: 1, item_status: 'Success', price: 30, punch_time: '2026-12-13T10:15:00.000Z', prep_time_mins: 8 },
  ];
  const batches = new Map([['2026-12-13', { record_count: 2, total_net_sales: 110 }]]);

  // 1. Price changed (same count & item)
  const priceEdit = classifyKotOverlap(
    [{
      businessDate: '2026-12-13',
      recordCount: 2,
      totalNetSales: 110,
      data: [{ ...stored[0], price: 50 }, stored[1]],
    }],
    batches,
    new Map([['2026-12-13', stored]])
  );
  assert.equal(priceEdit.diffDates.length, 1);
  assert.equal(priceEdit.diffDates[0].changedCount, 1);
  assert.equal(priceEdit.diffDates[0].addedCount, 0);
  assert.equal(priceEdit.diffDates[0].removedCount, 0);

  // 2. punch_time minute changed
  const punchEdit = classifyKotOverlap(
    [{
      businessDate: '2026-12-13',
      recordCount: 2,
      totalNetSales: 110,
      data: [{ ...stored[0], punch_time: '2026-12-13T10:08:00.000Z' }, stored[1]],
    }],
    batches,
    new Map([['2026-12-13', stored]])
  );
  assert.equal(punchEdit.diffDates.length, 1);
  assert.equal(punchEdit.diffDates[0].changedCount, 1);

  // 3. prep_time_mins changed
  const prepEdit = classifyKotOverlap(
    [{
      businessDate: '2026-12-13',
      recordCount: 2,
      totalNetSales: 110,
      data: [{ ...stored[0], prep_time_mins: 12 }, stored[1]],
    }],
    batches,
    new Map([['2026-12-13', stored]])
  );
  assert.equal(prepEdit.diffDates.length, 1);
  assert.equal(prepEdit.diffDates[0].changedCount, 1);

  // 4. Identical (even with different seconds on punch_time -> minute precision match)
  const identical = classifyKotOverlap(
    [{
      businessDate: '2026-12-13',
      recordCount: 2,
      totalNetSales: 110,
      data: [{ ...stored[0], punch_time: '2026-12-13T10:05:59.000Z' }, stored[1]],
    }],
    batches,
    new Map([['2026-12-13', stored]])
  );
  assert.deepEqual(identical.preservedDates, ['2026-12-13']);
  assert.equal(identical.diffDates.length, 0);
});

test('Static pg-safeupdate guard: atomic import migration has zero unqualified UPDATE/DELETE statements', () => {
  const statements = migrationSql.split(';');
  const offenders = [];
  for (const stmt of statements) {
    const clean = stmt.replace(/--.*$/gm, '').replace(/\s+/g, ' ').trim();
    if (/\bDELETE\s+FROM\b/i.test(clean) && !/\bWHERE\b/i.test(clean)) {
      offenders.push(clean.slice(0, 120));
    }
    if (/\bUPDATE\s+[a-z0-9_."]+\s+SET\b/i.test(clean) && !/\bWHERE\b/i.test(clean)) {
      offenders.push(clean.slice(0, 120));
    }
  }
  assert.deepEqual(offenders, [], `Found unqualified DELETE/UPDATE: ${offenders.join(' | ')}`);
});

test('PGlite (PG 17): double-run idempotency, atomic replace scoped to Dec 13, and mid-insert rollback', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
      CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
      CREATE OR REPLACE FUNCTION public.has_permission(p text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;

      CREATE TABLE public.sales_import_batches (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        report_type text NOT NULL,
        business_date date NOT NULL,
        file_name text NOT NULL,
        file_checksum text NOT NULL,
        record_count int4 NOT NULL DEFAULT 0,
        total_net_sales numeric DEFAULT 0,
        total_gross_sales numeric DEFAULT 0,
        raw_metadata jsonb,
        imported_by uuid,
        created_at timestamptz DEFAULT now(),
        revision int8 NOT NULL DEFAULT 0,
        UNIQUE (business_date, report_type)
      );

      CREATE TABLE public.sales_orders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        business_date date NOT NULL,
        invoice_no text NOT NULL
      );

      CREATE TABLE public.sales_order_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        batch_id uuid REFERENCES public.sales_import_batches(id) ON DELETE CASCADE,
        business_date date NOT NULL,
        order_timestamp timestamptz,
        hour_of_day int4 NOT NULL,
        invoice_no text NOT NULL,
        payment_type text,
        order_type text,
        area text,
        table_no text,
        server_name text,
        captain_name text,
        covers int4 DEFAULT 1,
        item_name text NOT NULL,
        variation text,
        parent_category text,
        category text,
        raw_group_name text,
        raw_category text,
        unit_price numeric DEFAULT 0,
        quantity numeric DEFAULT 1,
        subtotal numeric DEFAULT 0,
        discount_amount numeric DEFAULT 0,
        tax_amount numeric DEFAULT 0,
        net_sales numeric DEFAULT 0,
        final_total numeric DEFAULT 0,
        status text DEFAULT 'Success',
        customer_phone text,
        customer_name text,
        created_at timestamptz DEFAULT now()
      );

      CREATE TABLE public.sales_hourly_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        batch_id uuid REFERENCES public.sales_import_batches(id) ON DELETE CASCADE,
        business_date date NOT NULL,
        hour_of_day int4 NOT NULL,
        hour_label text NOT NULL,
        item_name text NOT NULL,
        parent_category text NOT NULL,
        category text NOT NULL,
        unit_price numeric NOT NULL DEFAULT 0,
        quantity numeric NOT NULL DEFAULT 0,
        net_amount numeric NOT NULL DEFAULT 0,
        discount_amount numeric NOT NULL DEFAULT 0,
        tax_amount numeric NOT NULL DEFAULT 0,
        total_sales numeric NOT NULL DEFAULT 0,
        net_sales numeric NOT NULL DEFAULT 0,
        created_at timestamptz DEFAULT now(),
        UNIQUE (business_date, hour_of_day, item_name)
      );

      CREATE TABLE public.sales_kot_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        batch_id uuid NOT NULL REFERENCES public.sales_import_batches(id) ON DELETE CASCADE,
        business_date date NOT NULL,
        kot_id text NOT NULL,
        order_type text,
        table_no text,
        server_name text,
        item_name text NOT NULL,
        qty numeric NOT NULL DEFAULT 1,
        price numeric NOT NULL DEFAULT 0,
        item_status text NOT NULL CHECK (item_status IN ('Success', 'Cancelled')),
        punch_time timestamptz NOT NULL,
        prepared_time timestamptz,
        prep_time_mins numeric,
        line_index int4 NOT NULL DEFAULT 0,
        sales_order_id uuid REFERENCES public.sales_orders(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (business_date, kot_id, item_name, punch_time, item_status, line_index)
      );
    `);

    // Double-run idempotency
    await db.exec(migrationSql);
    await db.exec(migrationSql);

    // Seed Dec 12, Dec 13, Dec 14 for ITEM_ORDER_DETAILS
    for (const day of ['2026-12-12', '2026-12-13', '2026-12-14']) {
      const res = await db.query(
        `SELECT public.fn_import_item_order_details_atomic($1::jsonb, $2::jsonb, $3::jsonb, false) AS out`,
        [
          JSON.stringify({ business_date: day, file_name: `${day}.xlsx`, file_checksum: 'chk1', record_count: 1, total_net_sales: 100, total_gross_sales: 105 }),
          JSON.stringify([{ hour_of_day: 12, invoice_no: `INV-${day}`, item_name: 'Old Item', quantity: 1, subtotal: 100, net_sales: 100, final_total: 105, status: 'Success' }]),
          JSON.stringify([{ hour_of_day: 12, hour_label: '12:00 PM', item_name: 'Old Item', parent_category: 'Main', category: 'Dal', unit_price: 100, quantity: 1, net_amount: 100, discount_amount: 0, tax_amount: 5, total_sales: 105, net_sales: 100 }]),
        ]
      );
      assert.equal(res.rows[0].out.success, true);
    }

    // Overwrite ONLY Dec 13 cleanly
    await db.query(
      `SELECT public.fn_import_item_order_details_atomic($1::jsonb, $2::jsonb, $3::jsonb, true) AS out`,
      [
        JSON.stringify({ business_date: '2026-12-13', file_name: 'new13.xlsx', file_checksum: 'chk2', record_count: 2, total_net_sales: 250, total_gross_sales: 262.5 }),
        JSON.stringify([
          { hour_of_day: 12, invoice_no: 'INV-13A', item_name: 'New Item A', quantity: 1, subtotal: 150, net_sales: 150, final_total: 157.5, status: 'Success' },
          { hour_of_day: 13, invoice_no: 'INV-13B', item_name: 'New Item B', quantity: 1, subtotal: 100, net_sales: 100, final_total: 105, status: 'Success' },
        ]),
        JSON.stringify([{ hour_of_day: 12, hour_label: '12:00 PM', item_name: 'New Item A', parent_category: 'Main', category: 'Dal', unit_price: 150, quantity: 1, net_amount: 150, discount_amount: 0, tax_amount: 7.5, total_sales: 157.5, net_sales: 150 }]),
      ]
    );

    const itemsAfter = await db.query(`SELECT business_date::text AS d, item_name FROM public.sales_order_items ORDER BY d, item_name`);
    assert.deepEqual(itemsAfter.rows, [
      { d: '2026-12-12', item_name: 'Old Item' },
      { d: '2026-12-13', item_name: 'New Item A' },
      { d: '2026-12-13', item_name: 'New Item B' },
      { d: '2026-12-14', item_name: 'Old Item' },
    ]);

    // Mid-insert failure rollback test (missing NOT NULL item_name on row #2)
    await assert.rejects(
      db.query(
        `SELECT public.fn_import_item_order_details_atomic($1::jsonb, $2::jsonb, '[]'::jsonb, true)`,
        [
          JSON.stringify({ business_date: '2026-12-13', file_name: 'bad.xlsx', file_checksum: 'bad', record_count: 2 }),
          JSON.stringify([
            { hour_of_day: 12, invoice_no: 'INV-BAD1', item_name: 'Valid Row 1', quantity: 1, net_sales: 50 },
            { hour_of_day: 12, invoice_no: 'INV-BAD2', quantity: 1, net_sales: 50 }, // missing item_name -> NOT NULL error
          ]),
        ]
      )
    );

    // Original Dec 13 rows + batch + hourly items MUST remain 100% intact!
    const itemsAfterRollback = await db.query(`SELECT item_name FROM public.sales_order_items WHERE business_date = '2026-12-13' ORDER BY item_name`);
    assert.deepEqual(itemsAfterRollback.rows.map((r) => r.item_name), ['New Item A', 'New Item B']);
    const hourlyAfterRollback = await db.query(`SELECT item_name FROM public.sales_hourly_items WHERE business_date = '2026-12-13'`);
    assert.deepEqual(hourlyAfterRollback.rows.map((r) => r.item_name), ['New Item A']);
    const batchAfterRollback = await db.query(`SELECT file_name FROM public.sales_import_batches WHERE business_date = '2026-12-13' AND report_type = 'ITEM_ORDER_DETAILS'`);
    assert.equal(batchAfterRollback.rows[0].file_name, 'new13.xlsx');

    // Seed & atomic overwrite + rollback for KOT_ITEMWISE
    await db.query(
      `SELECT public.fn_import_kot_itemwise_atomic($1::jsonb, $2::jsonb, false)`,
      [
        JSON.stringify({ business_date: '2026-12-13', file_name: 'kot1.xlsx', file_checksum: 'k1', record_count: 1 }),
        JSON.stringify([{ kot_id: 'K-1', item_name: 'Chai', qty: 1, price: 20, item_status: 'Success', punch_time: '2026-12-13T10:00:00Z', prep_time_mins: 5, line_index: 0 }]),
      ]
    );
    await db.query(
      `SELECT public.fn_import_kot_itemwise_atomic($1::jsonb, $2::jsonb, false)`,
      [
        JSON.stringify({ business_date: '2026-12-12', file_name: 'kot12.xlsx', file_checksum: 'k12', record_count: 1 }),
        JSON.stringify([{ kot_id: 'K-12', item_name: 'Coffee', qty: 1, price: 50, item_status: 'Success', punch_time: '2026-12-12T10:00:00Z', line_index: 0 }]),
      ]
    );

    // Mid-insert failure rollback on KOT_ITEMWISE (duplicate natural unique key on row #2)
    await assert.rejects(
      db.query(
        `SELECT public.fn_import_kot_itemwise_atomic($1::jsonb, $2::jsonb, true)`,
        [
          JSON.stringify({ business_date: '2026-12-13', file_name: 'kotbad.xlsx', file_checksum: 'kb', record_count: 2 }),
          JSON.stringify([
            { kot_id: 'K-DUP', item_name: 'Tea', qty: 1, price: 20, item_status: 'Success', punch_time: '2026-12-13T11:00:00Z', line_index: 0 },
            { kot_id: 'K-DUP', item_name: 'Tea', qty: 1, price: 20, item_status: 'Success', punch_time: '2026-12-13T11:00:00Z', line_index: 0 },
          ]),
        ]
      )
    );

    const kotAfterRollback = await db.query(`SELECT business_date::text AS d, kot_id, item_name FROM public.sales_kot_items ORDER BY d, kot_id`);
    assert.deepEqual(kotAfterRollback.rows, [
      { d: '2026-12-12', kot_id: 'K-12', item_name: 'Coffee' },
      { d: '2026-12-13', kot_id: 'K-1', item_name: 'Chai' },
    ]);
  } finally {
    await db.close();
  }
});
