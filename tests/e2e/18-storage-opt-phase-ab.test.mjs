import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const ROOT = process.cwd();
const MIGRATION_PATH = path.join(ROOT, 'supabase/migrations/20270101164500_storage_opt_phase_ab.sql');

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function buildMinimalSchema() {
  return `
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;

    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT '00000000-0000-0000-0000-000000000001'::uuid;
    $$;

    CREATE TABLE public.marketing_requests (
      actor_id uuid NOT NULL,
      request_id uuid NOT NULL,
      action text NOT NULL,
      payload jsonb NOT NULL,
      result jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (actor_id, request_id)
    );

    CREATE TABLE public.sales_import_batches (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      report_type text NOT NULL,
      business_date date NOT NULL,
      file_name text NOT NULL,
      file_checksum text,
      record_count int NOT NULL,
      total_net_sales numeric NOT NULL,
      total_gross_sales numeric NOT NULL,
      raw_metadata jsonb,
      imported_by uuid,
      revision bigint NOT NULL DEFAULT 1
    );

    CREATE TABLE public.sales_import_revisions (
      business_date date NOT NULL,
      revision bigint NOT NULL,
      batch_id uuid,
      checksum text,
      action text,
      actor_id uuid
    );

    CREATE TABLE public.sales_orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      batch_id uuid REFERENCES public.sales_import_batches(id) ON DELETE CASCADE,
      business_date date NOT NULL,
      invoice_no text NOT NULL,
      order_timestamp timestamptz NOT NULL,
      hour_of_day int,
      biller text,
      kot_numbers text,
      payment_type text,
      order_type text,
      status text NOT NULL,
      area text,
      captain_name text,
      customer_name text,
      customer_phone text,
      covers_pax int NOT NULL,
      gross_amount numeric,
      discount_amount numeric,
      net_sales numeric NOT NULL,
      tax_amount numeric,
      round_off numeric,
      waived_off numeric,
      grand_total numeric,
      tip_amount numeric,
      cancel_reason text,
      sub_order_type text,
      UNIQUE (business_date, invoice_no)
    );

    CREATE TABLE public.audit_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid,
      action text,
      entity_type text,
      entity_id text,
      old_values jsonb,
      new_values jsonb
    );

    CREATE FUNCTION public.marketing_assert(text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END; $$;
    CREATE FUNCTION public.marketing_lock() RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END; $$;
    CREATE FUNCTION public.marketing_reconcile(text, date[]) RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END; $$;
    CREATE FUNCTION public.marketing_money_json(v jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$ SELECT v; $$;

    CREATE TABLE public.purchase_lines (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), item_id uuid, purchase_id uuid);
    CREATE INDEX purchase_lines_item_invoice_idx ON public.purchase_lines (item_id, purchase_id);
    CREATE INDEX idx_purchase_lines_item_purchase ON public.purchase_lines (item_id, purchase_id);

    CREATE TABLE public.sales_kot_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), business_date date, kot_id text);
    CREATE INDEX idx_sales_kot_items_date_kot ON public.sales_kot_items (business_date, kot_id);

    CREATE INDEX idx_sales_orders_date ON public.sales_orders (business_date);

    CREATE TABLE public.paytm_settlement_allocations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), paytm_txn_id uuid);
    CREATE INDEX idx_paytm_settlement_txn_id ON public.paytm_settlement_allocations (paytm_txn_id);

    CREATE TABLE public.attendance (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), petpooja_emp_id text, attendance_date date);
    CREATE INDEX idx_attendance_petpooja_emp_id ON public.attendance (petpooja_emp_id);

    CREATE TABLE public.sales_order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      business_date date,
      invoice_no text,
      payment_type text,
      captain_name text,
      category text,
      order_type text,
      parent_category text
    );
    CREATE INDEX idx_sales_order_items_captain ON public.sales_order_items (captain_name);
    CREATE INDEX idx_sales_order_items_category ON public.sales_order_items (category);
    CREATE INDEX idx_sales_order_items_order_type ON public.sales_order_items (order_type);
    CREATE INDEX idx_sales_order_items_parent_cat ON public.sales_order_items (parent_category);
    CREATE INDEX idx_sales_order_items_invoice ON public.sales_order_items (invoice_no);
    CREATE INDEX idx_sales_order_items_payment ON public.sales_order_items (payment_type);

    CREATE TABLE public.vehicle_counter_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      taxi_visit_id uuid,
      CONSTRAINT vehicle_counter_events_taxi_visit_id_key UNIQUE (taxi_visit_id)
    );

    CREATE TABLE public.sales_forecast_snapshots (
      id uuid PRIMARY KEY,
      business_date date,
      snapshot_source text
    );
  `;
}

test('Stage 1 migration is idempotent (double-run), trims marketing_requests, preserves retry replay, swaps partial index, and deletes exact 4 test rows', async () => {
  const db = new PGlite();
  try {
    await db.exec(buildMinimalSchema());

    // Seed historical marketing_requests row with bulky orders array
    await db.exec(`
      INSERT INTO public.marketing_requests (actor_id, request_id, action, payload, result)
      VALUES (
        '00000000-0000-0000-0000-000000000001',
        '11111111-1111-1111-1111-111111111111',
        'orders_import',
        jsonb_build_object(
          'action', 'REPLACE',
          'business_date', '2026-12-01',
          'file_name', 'orders.xlsx',
          'checksum', 'abc123',
          'expected_revision', 0,
          'overwrite', false,
          'orders', jsonb_build_array(jsonb_build_object('invoice_no', 'INV-1', 'net_sales', 100))
        ),
        '{"success": true, "revision": 1}'::jsonb
      );
    `);

    // Seed the exact 4 target 2099-* rows + 1 real row
    await db.exec(`
      INSERT INTO public.sales_forecast_snapshots (id, business_date, snapshot_source) VALUES
        ('d0d133e2-1a2a-4ae6-bddb-2fd8dbe758a5', '2099-01-10', 'live_freeze'),
        ('93193932-0430-4155-88bc-5e009795b07e', '2099-01-11', 'live_freeze'),
        ('997acf4f-508e-43ee-ab2b-7decfadca7e6', '2099-01-12', 'live_freeze'),
        ('a1de19a0-f09f-4045-a158-0bbb79c3bccf', '2099-01-15', 'live_freeze'),
        ('22222222-2222-2222-2222-222222222222', '2026-12-01', 'live_freeze');
    `);

    const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
    // Double-run idempotency
    await db.exec(sql);
    await db.exec(sql);

    // 1. Historical payload trimmed & result preserved
    const mrRes = await db.query(`SELECT payload, result FROM public.marketing_requests WHERE request_id = '11111111-1111-1111-1111-111111111111'`);
    assert.equal('orders' in mrRes.rows[0].payload, false, 'orders array must be removed');
    assert.equal(mrRes.rows[0].payload.record_count, 1);
    assert.equal(mrRes.rows[0].payload.checksum, 'abc123');
    assert.deepEqual(mrRes.rows[0].result, { success: true, revision: 1 });

    // 2. Retry replay via marketing_orders_import succeeds identically on trimmed row
    const replay = await db.query(
      `SELECT public.marketing_orders_import($1::uuid, $2::jsonb) AS res`,
      [
        '11111111-1111-1111-1111-111111111111',
        JSON.stringify({
          action: 'REPLACE',
          business_date: '2026-12-01',
          file_name: 'orders.xlsx',
          checksum: 'abc123',
          expected_revision: 0,
          overwrite: false,
          orders: [{ invoice_no: 'INV-1', net_sales: 100 }],
        }),
      ]
    );
    assert.deepEqual(replay.rows[0].res, { success: true, revision: 1 });

    // 3. New call stores compact summary without orders array
    const newCall = await db.query(
      `SELECT public.marketing_orders_import($1::uuid, $2::jsonb) AS res`,
      [
        '33333333-3333-3333-3333-333333333333',
        JSON.stringify({
          action: 'REPLACE',
          business_date: '2026-12-02',
          file_name: 'orders2.xlsx',
          checksum: 'xyz789',
          expected_revision: 0,
          overwrite: false,
          orders: [
            {
              business_date: '2026-12-02',
              invoice_no: 'INV-200',
              order_timestamp: '2026-12-02T12:00:00Z',
              hour_of_day: 17,
              status: 'Success',
              net_sales: 250,
              grand_total: 262.5,
              covers_pax: 2,
            },
          ],
        }),
      ]
    );
    assert.equal(newCall.rows[0].res.success, true);
    const storedNew = await db.query(`SELECT payload FROM public.marketing_requests WHERE request_id = '33333333-3333-3333-3333-333333333333'`);
    assert.equal('orders' in storedNew.rows[0].payload, false, 'new RPC call must not store orders array');
    assert.equal(storedNew.rows[0].payload.record_count, 1);

    // 4. Dropped indexes gone; retained indexes intact
    const idxs = await db.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`);
    const names = new Set(idxs.rows.map((r) => r.indexname));
    for (const dropped of [
      'purchase_lines_item_invoice_idx',
      'idx_sales_kot_items_date_kot',
      'idx_sales_orders_date',
      'idx_paytm_settlement_txn_id',
      'idx_attendance_petpooja_emp_id',
      'idx_sales_order_items_captain',
      'idx_sales_order_items_category',
      'idx_sales_order_items_order_type',
      'idx_sales_order_items_parent_cat',
    ]) {
      assert.equal(names.has(dropped), false, `${dropped} should be dropped`);
    }
    assert.equal(names.has('idx_sales_order_items_invoice'), true, 'idx_sales_order_items_invoice must remain');
    assert.equal(names.has('idx_sales_order_items_payment'), true, 'idx_sales_order_items_payment must remain');
    assert.equal(names.has('uq_vehicle_counter_events_taxi_visit_id_not_null'), true);

    // 5. Partial unique index allows multiple NULLs and rejects duplicate non-NULL
    await db.exec(`
      INSERT INTO public.vehicle_counter_events (taxi_visit_id) VALUES (NULL), (NULL);
      INSERT INTO public.vehicle_counter_events (taxi_visit_id) VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
    `);
    await assert.rejects(
      () => db.exec(`INSERT INTO public.vehicle_counter_events (taxi_visit_id) VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');`),
      /duplicate key/i
    );

    // 6. Only exact 4 test rows deleted; real row preserved
    const sfs = await db.query(`SELECT id::text AS id FROM public.sales_forecast_snapshots`);
    assert.deepEqual(sfs.rows.map((r) => r.id), ['22222222-2222-2222-2222-222222222222']);
  } finally {
    await db.close();
  }
});

test('Stage 1 count guard aborts when partial (1..3) target test rows exist', async () => {
  const db = new PGlite();
  try {
    await db.exec(buildMinimalSchema());
    await db.exec(`
      INSERT INTO public.sales_forecast_snapshots (id, business_date, snapshot_source) VALUES
        ('d0d133e2-1a2a-4ae6-bddb-2fd8dbe758a5', '2099-01-10', 'live_freeze'),
        ('93193932-0430-4155-88bc-5e009795b07e', '2099-01-11', 'live_freeze');
    `);
    const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
    await assert.rejects(() => db.exec(sql), /Unexpected count of target sales_forecast_snapshots test rows: found 2/i);
  } finally {
    await db.close();
  }
});

test('Stage 1 static checks: pg-safeupdate compliance, zero audit_logs.details, zero duplicate payment_breakdown writes', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
  // Every UPDATE / DELETE statement in the migration must contain a WHERE clause
  const updateMatches = sql.match(/\bUPDATE\s+(?:public\.)?\w+\s+SET\b[\s\S]*?;/gi) || [];
  assert.ok(updateMatches.length >= 1, 'Expected at least one UPDATE statement');
  for (const stmt of updateMatches) {
    assert.match(stmt, /\bWHERE\b/i, `UPDATE missing WHERE clause: ${stmt.slice(0, 80)}`);
  }
  const deleteMatches = sql.match(/\bDELETE\s+FROM\s+(?:public\.)?\w+[\s\S]*?;/gi) || [];
  assert.ok(deleteMatches.length >= 1, 'Expected at least one DELETE statement');
  for (const stmt of deleteMatches) {
    assert.match(stmt, /\bWHERE\b/i, `DELETE missing WHERE clause: ${stmt.slice(0, 80)}`);
  }

  const routeFiles = [
    'src/app/api/finance/sales/import/route.ts',
    'src/app/api/finance/paytm/import/route.ts',
    'src/app/api/finance/sales/multiday-import/apply/route.ts',
    'src/app/api/people/salary/payments/route.ts',
    'src/app/api/people/salary/periods/route.ts',
  ];
  for (const f of routeFiles) {
    const src = readText(f);
    assert.doesNotMatch(src, /from\('audit_logs'\)[\s\S]{0,400}\bdetails\s*:/, `${f} must not write audit_logs.details`);
  }

  assert.doesNotMatch(readText('src/lib/petpooja/parser.ts'), /\bpayment_breakdown\s*:/);
  assert.doesNotMatch(readText('src/app/api/finance/sales/import/route.ts'), /\bpayment_breakdown\s*:/);
});
