import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const ROOT = process.cwd();
const MIG_PATH = path.join(ROOT, 'supabase/migrations/20270102231500_allow_new_items_in_open_count_draft.sql');
const BASE_MIG_PATH = path.join(ROOT, 'supabase/migrations/20270102180000_post_closing_count_rollback_and_hk_pnl.sql');

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function buildMinimalSchema() {
  return `
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;

    CREATE TABLE public.test_ctx (is_adm boolean NOT NULL DEFAULT true);
    INSERT INTO public.test_ctx (is_adm) VALUES (true);

    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT '00000000-0000-0000-0000-000000000001'::uuid;
    $$;
    CREATE FUNCTION public.has_permission(text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true; $$;
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT is_adm FROM public.test_ctx LIMIT 1; $$;
    CREATE FUNCTION public.record_inventory_count_verification(uuid[], timestamptz) RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END; $$;
    CREATE FUNCTION public.month_end_standard_factor(text, text) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$ SELECT NULL::numeric; $$;
    CREATE FUNCTION public.sync_logical_group_last_valid_wac(uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END; $$;

    CREATE TABLE public.units (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), symbol text NOT NULL, symbol_hi text);
    CREATE TABLE public.inventory_categories (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, name_hi text, default_accounting_classification text DEFAULT 'Others');
    CREATE TABLE public.inventory_locations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, is_active boolean NOT NULL DEFAULT true);
    CREATE TABLE public.inventory_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      item_code text UNIQUE,
      name text NOT NULL,
      name_hi text,
      unit_id uuid REFERENCES public.units(id),
      category_id uuid REFERENCES public.inventory_categories(id),
      group_id uuid,
      inventory_class text NOT NULL DEFAULT 'Food Raw Material',
      accounting_classification text NOT NULL DEFAULT 'Grocery',
      closing_unit_scale numeric NOT NULL DEFAULT 1,
      current_stock numeric DEFAULT 0,
      current_weighted_average_cost numeric DEFAULT 0,
      fallback_wac numeric DEFAULT NULL,
      is_costed boolean NOT NULL DEFAULT false,
      is_active boolean NOT NULL DEFAULT true,
      last_counted_at timestamptz,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.item_packaging_units (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      inventory_item_id uuid NOT NULL,
      pack_unit_name text NOT NULL,
      pack_size_in_base_units numeric NOT NULL,
      is_active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE public.item_location_stocks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id uuid NOT NULL REFERENCES public.inventory_items(id),
      location_id uuid NOT NULL REFERENCES public.inventory_locations(id),
      quantity numeric NOT NULL DEFAULT 0 CHECK (quantity >= 0),
      updated_at timestamptz DEFAULT now(),
      UNIQUE (item_id, location_id)
    );
    CREATE TABLE public.purchase_headers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      purchase_date date,
      business_date date,
      net_amount numeric DEFAULT 0,
      conveyance_amount numeric DEFAULT 0,
      status text DEFAULT 'approved'
    );
    CREATE TABLE public.purchase_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      purchase_id uuid REFERENCES public.purchase_headers(id),
      item_id uuid REFERENCES public.inventory_items(id),
      quantity numeric NOT NULL,
      rate numeric NOT NULL,
      total_amount numeric NOT NULL
    );
    CREATE TABLE public.stock_movements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id uuid NOT NULL,
      business_date date NOT NULL,
      movement_type text NOT NULL,
      quantity numeric NOT NULL,
      unit_cost numeric NOT NULL DEFAULT 0,
      source_location_id uuid,
      destination_location_id uuid,
      purpose text,
      reference_id uuid,
      reference_type text,
      created_by uuid,
      created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.inventory_counts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      business_date date NOT NULL,
      count_type text,
      status text DEFAULT 'draft',
      approved_by uuid,
      approved_at timestamptz,
      created_by uuid,
      closing_period date,
      closing_location uuid,
      closing_class text,
      closing_scope jsonb,
      closing_totals jsonb,
      closing_requests uuid[] DEFAULT '{}',
      closing_saved_at timestamptz,
      closing_snapshot jsonb,
      closing_measured_on date,
      created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.inventory_count_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      count_id uuid NOT NULL,
      item_id uuid NOT NULL,
      expected_quantity numeric NOT NULL,
      physical_quantity numeric NOT NULL,
      variance_quantity numeric NOT NULL,
      variance_value numeric NOT NULL
    );
    CREATE TABLE public.audit_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid,
      action text NOT NULL,
      entity_type text NOT NULL,
      entity_id text,
      old_values jsonb,
      new_values jsonb,
      created_at timestamptz DEFAULT now()
    );

    CREATE VIEW public.inventory_current_position AS
      SELECT id AS item_id, unit_id, is_active, inventory_class FROM public.inventory_items;
    CREATE VIEW public.month_end_consumption AS
      SELECT NULL::uuid AS count_id, ''::text AS name, ''::text AS sku;

    CREATE FUNCTION public.month_end_unit_factor(sku uuid, choice uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
      SELECT CASE WHEN choice = (SELECT unit_id FROM public.inventory_items WHERE id = sku) THEN 1::numeric ELSE NULL END;
    $$;
    CREATE FUNCTION public.month_end_movements(loc uuid, first_day date, last_day date)
    RETURNS TABLE(item_id uuid, change numeric) LANGUAGE sql STABLE AS $$
      SELECT m.item_id, sum(m.quantity) FROM public.stock_movements m WHERE m.business_date BETWEEN first_day AND last_day GROUP BY m.item_id;
    $$;
    CREATE FUNCTION public.execute_inventory_transaction(
      p_item_id uuid, p_business_date date, p_movement_type text, p_quantity numeric,
      p_unit_cost numeric, p_destination_location_id uuid, p_purpose text,
      p_reference_id uuid, p_reference_type text, p_created_by uuid
    ) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, purpose, reference_id, reference_type, created_by)
      VALUES (p_item_id, p_business_date, p_movement_type, p_quantity, p_unit_cost, p_destination_location_id, p_purpose, p_reference_id, p_reference_type, p_created_by);
      INSERT INTO public.item_location_stocks (item_id, location_id, quantity)
      VALUES (p_item_id, p_destination_location_id, GREATEST(0, p_quantity))
      ON CONFLICT (item_id, location_id) DO UPDATE SET quantity = GREATEST(0, public.item_location_stocks.quantity + p_quantity);
    END;
    $$;
    CREATE FUNCTION public.recalculate_item_wac(p_item_id uuid) RETURNS numeric LANGUAGE plpgsql AS $$
    DECLARE
      v_fb numeric := NULL;
      v_tot numeric := 0;
    BEGIN
      SELECT fallback_wac INTO v_fb FROM public.inventory_items WHERE id = p_item_id;
      SELECT COALESCE(SUM(quantity),0) INTO v_tot FROM public.item_location_stocks WHERE item_id=p_item_id;
      IF v_fb IS NOT NULL AND v_fb > 0 THEN
        UPDATE public.inventory_items SET current_stock=v_tot, current_weighted_average_cost=v_fb, is_costed=true WHERE id=p_item_id;
        RETURN v_fb;
      END IF;
      UPDATE public.inventory_items SET current_stock=v_tot WHERE id=p_item_id;
      RETURN 0;
    END;
    $$;
  `;
}

test('PGlite: newly created in-scope items sync into open 2026-12 draft, count 24 can, accept inline ₹0 WAC, and approve cleanly', async () => {
  const db = new PGlite();
  try {
    await db.exec(buildMinimalSchema());
    const baseSec15 = fs.readFileSync(BASE_MIG_PATH, 'utf8').split('-- 6. Housekeeping P&L')[0];
    await db.exec(baseSec15);

    const migSql = fs.readFileSync(MIG_PATH, 'utf8');
    // Double-run idempotency
    await db.exec(migSql);
    await db.exec(migSql);

    // Verify SECURITY INVOKER & grants preserved
    const privs = await db.query(`
      SELECT p.proname, p.prosecdef,
             has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
             has_function_privilege('service_role', p.oid, 'EXECUTE') AS sr_exec
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname IN ('month_end_count','fn_admin_get_count_active_balances','fn_set_item_opening_wac_for_count')
      ORDER BY p.proname
    `);
    assert.equal(privs.rows.length, 3);
    for (const r of privs.rows) {
      if (r.proname === 'month_end_count') {
        assert.equal(r.prosecdef, false, 'month_end_count must remain SECURITY INVOKER');
        assert.equal(r.anon_exec, false);
        assert.equal(r.auth_exec, true);
        assert.equal(r.sr_exec, true);
      } else {
        assert.equal(r.anon_exec, false);
        assert.equal(r.auth_exec, false);
        assert.equal(r.sr_exec, true);
      }
    }

    const can = (await db.query(`INSERT INTO public.units (symbol, symbol_hi) VALUES ('can','कैन') RETURNING id`)).rows[0].id;
    const pcs = (await db.query(`INSERT INTO public.units (symbol, symbol_hi) VALUES ('pcs','पीस') RETURNING id`)).rows[0].id;
    const loc = (await db.query(`INSERT INTO public.inventory_locations (name) VALUES ('Central Store Room') RETURNING id`)).rows[0].id;
    const cat = (await db.query(`INSERT INTO public.inventory_categories (name) VALUES ('Beverages') RETURNING id`)).rows[0].id;

    // Existing items before draft opens
    const soda = (await db.query(`
      INSERT INTO public.inventory_items (item_code, name, unit_id, category_id, inventory_class, current_weighted_average_cost, is_costed)
      VALUES ('BEV-007','Club Soda',$1,$2,'Food Raw Material',20,true) RETURNING id
    `, [can, cat])).rows[0].id;
    const kulhad = (await db.query(`
      INSERT INTO public.inventory_items (item_code, name, unit_id, category_id, inventory_class, current_weighted_average_cost, is_costed)
      VALUES ('DIS-013','Kulhad',$1,$2,'Non-Food Consumable',5,true) RETURNING id
    `, [pcs, cat])).rows[0].id;

    // Start 2026-12 CONSUMABLES draft
    const started = (await db.query(`SELECT public.month_end_count('start', $1::jsonb) AS res`, [
      JSON.stringify({ date: '2026-12-31', measured: '2027-01-02', location: loc, class: 'CONSUMABLES' }),
    ])).rows[0].res;
    const countId = started.id;
    assert.equal(Object.keys(started.scope).length, 2);

    // Count both existing items
    await db.query(`SELECT public.month_end_count('add', $1::jsonb)`, [
      JSON.stringify({ id: countId, request: '10000000-0000-0000-0000-000000000001', item: soda, quantity: '10', unit: can, factor: '1' }),
    ]);
    await db.query(`SELECT public.month_end_count('add', $1::jsonb)`, [
      JSON.stringify({ id: countId, request: '10000000-0000-0000-0000-000000000002', item: kulhad, quantity: '280', unit: pcs, factor: '1' }),
    ]);

    // NOW create new items AFTER the draft opened:
    // 1. 7 Up (BEV-017, Food Raw Material, uncosted ₹0)
    const sevenUp = (await db.query(`
      INSERT INTO public.inventory_items (item_code, name, name_hi, unit_id, category_id, inventory_class, current_weighted_average_cost, is_costed)
      VALUES ('BEV-017','7 Up','7 अप',$1,$2,'Food Raw Material',0,false) RETURNING id
    `, [can, cat])).rows[0].id;
    // 2. Non-Food Consumable with NULL group_id (must also appear!)
    const newPaper = (await db.query(`
      INSERT INTO public.inventory_items (item_code, name, unit_id, category_id, group_id, inventory_class, current_weighted_average_cost, is_costed)
      VALUES ('STN-099','Bill Roll',$1,$2,NULL,'Non-Food Consumable',0,false) RETURNING id
    `, [pcs, cat])).rows[0].id;
    // 3. Direct-add item (never passed through 'get' first!)
    const directItem = (await db.query(`
      INSERT INTO public.inventory_items (item_code, name, unit_id, category_id, inventory_class, current_weighted_average_cost, is_costed)
      VALUES ('BEV-018','Mirinda',$1,$2,'Food Raw Material',30,true) RETURNING id
    `, [can, cat])).rows[0].id;
    // 4. Out-of-scope Physical Asset (must NOT appear!)
    const asset = (await db.query(`
      INSERT INTO public.inventory_items (item_code, name, unit_id, category_id, inventory_class, current_weighted_average_cost, is_costed)
      VALUES ('AST-099','Table',$1,$2,'Physical Asset',1000,true) RETURNING id
    `, [pcs, cat])).rows[0].id;
    // 5. Inactive consumable (must NOT appear!)
    const inactive = (await db.query(`
      INSERT INTO public.inventory_items (item_code, name, unit_id, category_id, inventory_class, is_active, current_weighted_average_cost, is_costed)
      VALUES ('BEV-099','Old Soda',$1,$2,'Food Raw Material',false,10,true) RETURNING id
    `, [can, cat])).rows[0].id;

    // Direct add Mirinda BEFORE calling 'get' -> must auto-sync and succeed!
    const directAdd = (await db.query(`SELECT public.month_end_count('add', $1::jsonb) AS res`, [
      JSON.stringify({ id: countId, request: '10000000-0000-0000-0000-000000000003', item: directItem, quantity: '6', unit: can, factor: '1' }),
    ])).rows[0].res;
    assert.equal(directAdd.totals[directItem], '6');
    assert.equal(directAdd.totals[soda], '10', 'Existing Club Soda count preserved');
    assert.equal(directAdd.totals[kulhad], '280', 'Existing Kulhad count preserved');
    assert.ok(sevenUp in directAdd.scope, '7 Up auto-synced into closing_scope');
    assert.ok(newPaper in directAdd.scope, 'NULL-group Non-Food Consumable auto-synced');
    assert.equal(asset in directAdd.scope, false, 'Physical Asset excluded');
    assert.equal(inactive in directAdd.scope, false, 'Inactive item excluded');
    assert.equal(directAdd.version, 3, 'Scope sync must not inflate version');

    // Resume via 'get' keeps everything intact and leaves version = 3
    const got = (await db.query(`SELECT public.month_end_count('get', $1::jsonb) AS res`, [
      JSON.stringify({ id: countId }),
    ])).rows[0].res;
    assert.equal(got.version, 3);
    assert.ok(sevenUp in got.scope);

    // Count 24 can of 7 Up (BEV-017)
    const after7up = (await db.query(`SELECT public.month_end_count('add', $1::jsonb) AS res`, [
      JSON.stringify({ id: countId, request: '10000000-0000-0000-0000-000000000004', item: sevenUp, quantity: '24', unit: can, factor: '1' }),
    ])).rows[0].res;
    assert.equal(after7up.totals[sevenUp], '24');

    // Admin active balances include 7 Up with effective_wac = 0
    const bals = (await db.query(`SELECT public.fn_admin_get_count_active_balances($1) AS res`, [countId])).rows[0].res;
    assert.ok(sevenUp in bals.balances, 'fn_admin_get_count_active_balances includes 7 Up');
    assert.equal(Number(bals.balances[sevenUp].effective_wac), 0);

    // Review flags 7 Up in zero_cost_counted (24 can @ ₹0)
    const rev1 = (await db.query(`SELECT public.month_end_count('review', $1::jsonb) AS res`, [
      JSON.stringify({ id: countId }),
    ])).rows[0].res;
    const zc7 = rev1.zero_cost_counted.find(z => z.id === sevenUp);
    assert.ok(zc7, '7 Up appears in zero_cost_counted warning');
    assert.equal(Number(zc7.physical), 24);

    // Admin enters inline rate ₹35/can via fn_set_item_opening_wac_for_count
    const rateRes = (await db.query(`SELECT public.fn_set_item_opening_wac_for_count($1, 35, $2, $3) AS res`, [
      sevenUp, loc, '00000000-0000-0000-0000-000000000001',
    ])).rows[0].res;
    assert.equal(Number(rateRes.newWac), 35);

    // Re-review: zero_cost_counted cleared, closing_value increased by 24 * 35 = 840
    const rev2 = (await db.query(`SELECT public.month_end_count('review', $1::jsonb) AS res`, [
      JSON.stringify({ id: countId }),
    ])).rows[0].res;
    assert.equal(rev2.zero_cost_counted.some(z => z.id === sevenUp), false);
    assert.equal(Number(rev2.closing_value) - Number(rev1.closing_value), 840);

    // Approve count and verify snapshot contains 7 Up (24 can @ ₹35) and existing counts intact
    const sub = (await db.query(`SELECT public.month_end_count('submit', $1::jsonb) AS res`, [
      JSON.stringify({ id: countId, version: 4, request: '10000000-0000-0000-0000-000000000005', stamp: rev2.stamp, acknowledge_zero: true }),
    ])).rows[0].res;
    assert.equal(sub.status, 'approved');

    const snap = (await db.query(`SELECT closing_snapshot FROM public.inventory_counts WHERE id = $1`, [countId])).rows[0].closing_snapshot;
    const sevenSnap = snap.find(s => s.item_id === sevenUp);
    assert.ok(sevenSnap);
    assert.equal(Number(sevenSnap.expected), 0);
    assert.equal(Number(sevenSnap.physical), 24);
    assert.equal(Number(sevenSnap.wac_cost), 35);
    assert.equal(Number(snap.find(s => s.item_id === soda).physical), 10);
    assert.equal(Number(snap.find(s => s.item_id === kulhad).physical), 280);
  } finally {
    await db.close();
  }
});

test('Static contracts: safeupdate, MonthEndCount dynamic scope & pagination, EN/HI keys', () => {
  const sql = fs.readFileSync(MIG_PATH, 'utf8').replace(/--.*$/gm, '');
  for (const stmt of sql.match(/\bUPDATE\s+(?:public\.)?\w+\s+SET\b[\s\S]*?;/gi) || []) {
    assert.match(stmt, /\bWHERE\b/i, `UPDATE missing WHERE: ${stmt.slice(0, 80)}`);
  }
  for (const stmt of sql.match(/\bDELETE\s+FROM\s+(?:public\.)?\w+[\s\S]*?;/gi) || []) {
    assert.match(stmt, /\bWHERE\b/i, `DELETE missing WHERE: ${stmt.slice(0, 80)}`);
  }

  const ui = readText('src/components/inventory/MonthEndCount.tsx');
  assert.match(ui, /function isItemInDraftClass/);
  assert.match(ui, /async function fetchAllRows/);
  assert.match(ui, /const effectiveScope = useMemo/);
  assert.match(ui, /i\.id in effectiveScope/);
  assert.match(ui, /emptyAction=\{picker !== 'all'/);
  assert.match(ui, /setPicker\('all'\)/);
  assert.doesNotMatch(ui, /<select\b/i);

  const en = JSON.parse(readText('src/locales/en/inventory.json')).closing;
  const hi = JSON.parse(readText('src/locales/hi/inventory.json')).closing;
  for (const k of ['searchAllItemsHint', 'searchAllItemsBtn']) {
    assert.ok(en[k], `Missing EN key ${k}`);
    assert.ok(hi[k], `Missing HI key ${k}`);
    assert.doesNotMatch(hi[k], /[\u0966-\u096F]/, `Devanagari digit in HI key ${k}`);
  }
});
