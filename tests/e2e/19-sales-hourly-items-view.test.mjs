import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const ROOT = process.cwd();
const MIGRATION_PATH = path.join(ROOT, 'supabase/migrations/20270101173000_sales_hourly_items_view.sql');

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function buildMinimalSchema() {
  return `
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;

    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT '00000000-0000-0000-0000-000000000001'::uuid;
    $$;
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true; $$;
    CREATE FUNCTION public.has_permission(text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true; $$;
    CREATE FUNCTION public.normalize_pos_menu_name(v text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
      SELECT lower(btrim(regexp_replace(coalesce(v,''), '\\s+', ' ', 'g')));
    $$;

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
      imported_by uuid
    );

    CREATE TABLE public.sales_orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      business_date date NOT NULL,
      status text NOT NULL,
      net_sales numeric NOT NULL,
      grand_total numeric NOT NULL
    );

    CREATE TABLE public.sales_executive_summaries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      business_date date NOT NULL,
      net_sales numeric NOT NULL,
      grand_total numeric NOT NULL,
      successful_bills_count int NOT NULL
    );

    CREATE TABLE public.sales_order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      batch_id uuid,
      business_date date NOT NULL,
      order_timestamp timestamptz,
      hour_of_day int NOT NULL,
      invoice_no text,
      payment_type text,
      order_type text,
      area text,
      table_no text,
      server_name text,
      captain_name text,
      covers int,
      item_name text NOT NULL,
      variation text,
      parent_category text,
      category text,
      raw_group_name text,
      raw_category text,
      unit_price numeric NOT NULL DEFAULT 0,
      quantity numeric NOT NULL DEFAULT 0,
      subtotal numeric NOT NULL DEFAULT 0,
      discount_amount numeric NOT NULL DEFAULT 0,
      tax_amount numeric NOT NULL DEFAULT 0,
      net_sales numeric NOT NULL DEFAULT 0,
      final_total numeric NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'Success',
      customer_phone text,
      customer_name text,
      created_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.sales_hourly_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      batch_id uuid,
      business_date date NOT NULL,
      hour_of_day int NOT NULL,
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
      created_at timestamptz DEFAULT now()
    );

    CREATE VIEW public.distinct_sales_items AS
      SELECT btrim(item_name) AS item_name, max(unit_price) AS unit_price, sum(quantity) AS total_units_sold, sum(net_sales) AS total_net_sales
      FROM public.sales_hourly_items GROUP BY btrim(item_name);

    CREATE VIEW public.daily_sales_reconciliation AS
      SELECT business_date FROM public.sales_hourly_items;

    CREATE TABLE public.pos_menu_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      normalized_name text,
      parent_category text,
      category text,
      product_type text NOT NULL DEFAULT 'INDIVIDUAL_DISH',
      is_active boolean NOT NULL DEFAULT true,
      needs_setup boolean NOT NULL DEFAULT false,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.pos_menu_item_aliases (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      menu_item_id uuid NOT NULL,
      alias text UNIQUE NOT NULL,
      normalized_alias text
    );
    CREATE TABLE public.pos_external_item_mappings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      menu_item_id uuid NOT NULL,
      provider text,
      outlet_id text,
      external_item_id text,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.pos_open_item_mappings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      target_menu_item_id uuid NOT NULL,
      provider text,
      outlet_id text,
      normalized_description text
    );
    CREATE TABLE public.yatra_combos_thalis (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      menu_item_id uuid NOT NULL,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.yatra_menu_item_variants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      menu_item_id uuid NOT NULL,
      variant_name text,
      recipe_id uuid,
      is_default boolean DEFAULT false,
      is_active boolean DEFAULT true,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.yatra_menu_item_compositions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      menu_item_id uuid NOT NULL,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.yatra_menu_merge_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      target_menu_item_id uuid,
      source_menu_item_id uuid,
      merged_by uuid,
      source_snapshot_json jsonb
    );
  `;
}

test('Stage 2 migration converts sales_hourly_items to lossless security_invoker VIEW, preserves reclassified categories, fixes Sep 17 total_sales, and updates RPCs', async () => {
  const db = new PGlite();
  try {
    await db.exec(buildMinimalSchema());

    // Seed an Uncategorized order item whose hourly table row had a real category,
    // plus Sep 17 with total_sales = 0 in old table, plus a Cancelled item that must be excluded.
    await db.exec(`
      INSERT INTO public.sales_order_items (business_date, hour_of_day, item_name, parent_category, category, unit_price, quantity, subtotal, discount_amount, tax_amount, net_sales, final_total, status)
      VALUES
        ('2026-09-17', 21, 'Rasmalai Kulfi', 'Uncategorized', 'Uncategorized', 100, 2, 200, 10, 9.5, 190, 199.5, 'Success'),
        ('2026-09-17', 0, 'Extra Bati', 'Rajasthani', 'Rajasthani Specialities', 50, 1, 50, 0, 2.5, 50, 52.5, 'Success'),
        ('2026-09-17', 21, 'Rasmalai Kulfi', 'Uncategorized', 'Uncategorized', 100, 1, 100, 0, 5, 100, 105, 'Cancelled');

      INSERT INTO public.sales_hourly_items (business_date, hour_of_day, hour_label, item_name, parent_category, category, unit_price, quantity, net_amount, discount_amount, tax_amount, total_sales, net_sales)
      VALUES
        ('2026-09-17', 21, '09:00 PM', 'Rasmalai Kulfi', 'Indian', 'Dessert', 100, 2, 200, 10, 9.5, 0, 190),
        ('2026-09-17', 0, '12:00 AM', 'Extra Bati', 'Main Course', 'Rajasthani Specilities', 50, 1, 50, 0, 2.5, 0, 50);

      INSERT INTO public.pos_menu_items (id, name, normalized_name, parent_category, category)
      VALUES
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Masala Chai', 'masala chai', 'Beverages', 'Hot Drinks'),
        ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Tea Old', 'tea old', 'Uncategorized', 'Uncategorized');

      INSERT INTO public.sales_order_items (business_date, hour_of_day, item_name, parent_category, category, unit_price, quantity, subtotal, discount_amount, tax_amount, net_sales, final_total, status)
      VALUES ('2026-10-01', 13, 'Tea Old', 'Uncategorized', 'Uncategorized', 30, 1, 30, 0, 1.5, 30, 31.5, 'Success');
    `);

    const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
    // Double-run idempotency
    await db.exec(sql);
    await db.exec(sql);

    // 1. Verify all 3 are views with security_invoker=true
    const meta = await db.query(`
      SELECT c.relname, c.relkind, c.reloptions
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname IN ('sales_hourly_items','distinct_sales_items','daily_sales_reconciliation')
      ORDER BY c.relname
    `);
    assert.equal(meta.rows.length, 3);
    for (const r of meta.rows) {
      assert.equal(r.relkind, 'v', `${r.relname} must be a view`);
      assert.ok(r.reloptions?.includes('security_invoker=true'), `${r.relname} must be security_invoker=true`);
    }

    // 2. Backfill preserved Rasmalai Kulfi (Uncategorized -> Indian/Dessert) while NOT overwriting Extra Bati (Rajasthani/Rajasthani Specialities)
    const sep17 = await db.query(`
      SELECT item_name, hour_label, parent_category, category, quantity::numeric::text AS qty, total_sales::numeric::text AS tot, net_sales::numeric::text AS net
      FROM public.sales_hourly_items
      WHERE business_date = '2026-09-17'
      ORDER BY hour_of_day, item_name
    `);
    assert.deepEqual(sep17.rows, [
      { item_name: 'Extra Bati', hour_label: '12:00 AM', parent_category: 'Rajasthani', category: 'Rajasthani Specialities', qty: '1', tot: '52.50', net: '50.00' },
      { item_name: 'Rasmalai Kulfi', hour_label: '09:00 PM', parent_category: 'Indian', category: 'Dessert', qty: '2', tot: '199.50', net: '190.00' },
    ]);

    // 3. fn_import_item_order_details_atomic succeeds without writing to sales_hourly_items view
    const imp = await db.query(
      `SELECT public.fn_import_item_order_details_atomic($1::jsonb, $2::jsonb, $3::jsonb, true) AS res`,
      [
        JSON.stringify({ business_date: '2026-10-02', file_name: 'test.xlsx', file_checksum: 'chk', record_count: 1, total_net_sales: 100, total_gross_sales: 105 }),
        JSON.stringify([{ hour_of_day: 20, item_name: 'Poha', parent_category: 'Snacks', category: 'Hot', unit_price: 50, quantity: 2, subtotal: 100, discount_amount: 0, tax_amount: 5, net_sales: 100, final_total: 105, status: 'Success' }]),
        JSON.stringify([{ hour_of_day: 20, item_name: 'Poha' }]),
      ]
    );
    assert.equal(imp.rows[0].res.success, true);
    assert.equal(imp.rows[0].res.hourly_inserted_count, 0);
    const poha = await db.query(`SELECT hour_label, quantity::numeric::text AS qty, total_sales::numeric::text AS tot FROM public.sales_hourly_items WHERE business_date = '2026-10-02'`);
    assert.deepEqual(poha.rows, [{ hour_label: '08:00 PM', qty: '2', tot: '105.00' }]);

    // 4. fn_merge_pos_menu_items_atomic reclassifies sales_order_items (and propagates through view)
    const merge = await db.query(
      `SELECT public.fn_merge_pos_menu_items_atomic('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid, ARRAY['bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::uuid], '00000000-0000-0000-0000-000000000001'::uuid) AS res`
    );
    assert.equal(merge.rows[0].res.merged_count, 1);
    const tea = await db.query(`SELECT hour_label, parent_category, category FROM public.sales_hourly_items WHERE business_date = '2026-10-01'`);
    assert.deepEqual(tea.rows, [{ hour_label: '01:00 PM', parent_category: 'Beverages', category: 'Hot Drinks' }]);
  } finally {
    await db.close();
  }
});

test('Stage 2 static checks: zero writes to sales_hourly_items anywhere in src/', () => {
  const files = [
    'src/app/api/admin/menu/discover/route.ts',
    'src/app/api/admin/menu/items/route.ts',
    'src/app/api/admin/menu/map-to-existing/route.ts',
    'src/app/api/admin/menu/reclassify/route.ts',
    'src/app/api/finance/sales/import/route.ts',
    'src/lib/petpooja/matcher.ts',
  ];
  for (const f of files) {
    const src = readText(f);
    assert.doesNotMatch(src, /from\('sales_hourly_items'\)\s*\.\s*(insert|update|upsert|delete)/, `${f} must not write to sales_hourly_items`);
    assert.doesNotMatch(src, /from\('sales_hourly_items'\)/, `${f} should no longer touch sales_hourly_items`);
  }

  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8').replace(/--.*$/gm, '');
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
});
