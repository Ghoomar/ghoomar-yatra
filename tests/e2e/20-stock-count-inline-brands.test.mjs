import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { loadTsModule } from './helpers/ts-loader.mjs';

const { normalizeInlineBrandName, isGenericOrEmptyBrand } = loadTsModule('src/lib/inventory/inline-brand.ts');

const ROOT = process.cwd();
const MIGRATION_PATH = path.join(ROOT, 'supabase/migrations/20270101180000_stock_count_inline_brand_tools.sql');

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
    CREATE FUNCTION public.has_permission(text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true; $$;
    CREATE FUNCTION public.record_inventory_count_verification(uuid[], timestamptz) RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END; $$;
    CREATE FUNCTION public.month_end_standard_factor(text, text) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$ SELECT NULL::numeric; $$;

    CREATE TABLE public.units (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      symbol text NOT NULL,
      symbol_hi text
    );
    CREATE TABLE public.inventory_categories (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      name_hi text
    );
    CREATE TABLE public.inventory_locations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      is_active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE public.logical_ingredient_groups (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      group_code text NOT NULL UNIQUE,
      name text NOT NULL UNIQUE,
      name_hi text,
      category_id uuid,
      inventory_class text NOT NULL,
      base_unit_id uuid NOT NULL,
      abc_risk text,
      is_active boolean NOT NULL DEFAULT true,
      last_valid_wac numeric,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.inventory_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      item_code text UNIQUE,
      name text NOT NULL,
      name_hi text,
      name_hi_is_custom boolean DEFAULT false,
      group_id uuid,
      brand_name text,
      variant_name text,
      category_id uuid,
      inventory_class text NOT NULL DEFAULT 'Food Raw Material',
      accounting_classification text NOT NULL DEFAULT 'Grocery',
      unit_id uuid REFERENCES public.units(id),
      secondary_unit_id uuid,
      conversion_factor numeric DEFAULT 1,
      closing_unit_scale numeric NOT NULL DEFAULT 1,
      default_purchase_unit_key text,
      replenishment_frequency text DEFAULT 'As Required',
      storage_type text DEFAULT 'Ambient',
      abc_class text NOT NULL DEFAULT 'routine_monitoring',
      abc_risk text,
      minimum_stock numeric DEFAULT 0,
      preferred_stock numeric DEFAULT 0,
      current_stock numeric DEFAULT 0,
      current_weighted_average_cost numeric DEFAULT 0,
      is_costed boolean NOT NULL DEFAULT false,
      is_active boolean DEFAULT true,
      last_counted_at timestamptz,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.item_packaging_units (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      inventory_item_id uuid NOT NULL REFERENCES public.inventory_items(id),
      brand_name text NOT NULL,
      pack_unit_id uuid,
      pack_unit_name text NOT NULL,
      pack_size_in_base_units numeric NOT NULL CHECK (pack_size_in_base_units > 0),
      is_default boolean NOT NULL DEFAULT false,
      is_active boolean NOT NULL DEFAULT true,
      parent_packaging_unit_id uuid,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.item_location_stocks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id uuid NOT NULL REFERENCES public.inventory_items(id),
      location_id uuid NOT NULL REFERENCES public.inventory_locations(id),
      quantity numeric NOT NULL DEFAULT 0 CHECK (quantity >= 0),
      UNIQUE (item_id, location_id)
    );
    CREATE TABLE public.purchase_headers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      purchase_date date,
      business_date date,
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
      SELECT CASE
        WHEN choice = (SELECT unit_id FROM public.inventory_items WHERE id = sku) THEN 1::numeric
        ELSE (SELECT pack_size_in_base_units FROM public.item_packaging_units WHERE id = choice AND inventory_item_id = sku AND is_active)
      END;
    $$;
    CREATE FUNCTION public.month_end_movements(loc uuid, first_day date, last_day date)
    RETURNS TABLE(item_id uuid, change numeric) LANGUAGE sql STABLE AS $$
      SELECT m.item_id, sum(m.quantity) FROM public.stock_movements m
      WHERE m.business_date BETWEEN first_day AND last_day
      GROUP BY m.item_id;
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
      ON CONFLICT (item_id, location_id) DO UPDATE SET quantity = public.item_location_stocks.quantity + p_quantity;
    END;
    $$;
  `;
}

test('PGlite: double-run idempotency, RPC execute lockdown, rebrand, sibling creation, fallback WAC, and end-to-end 2026-12 closing valuation', async () => {
  const db = new PGlite();
  try {
    await db.exec(buildMinimalSchema());
    const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
    // Double-run idempotency
    await db.exec(sql);
    await db.exec(sql);

    // 1. Verify RPC execute lockdown
    const privs = await db.query(`
      SELECT
        p.proname,
        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
        has_function_privilege('service_role', p.oid, 'EXECUTE') AS sr_exec
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN (
          'fn_rebrand_inventory_item_inline',
          'fn_create_sibling_brand_item_atomic',
          'fn_set_item_opening_wac_for_count'
        )
      ORDER BY p.proname
    `);
    assert.equal(privs.rows.length, 3);
    for (const r of privs.rows) {
      assert.equal(r.anon_exec, false, `${r.proname} must not be executable by anon`);
      assert.equal(r.auth_exec, false, `${r.proname} must not be executable by authenticated`);
      assert.equal(r.sr_exec, true, `${r.proname} must be executable by service_role`);
    }

    // Seed unit, location, category, Kitchen King Masala (NULL brand, ₹800 WAC), Zero-cost item
    const uRes = await db.query(`INSERT INTO public.units (symbol) VALUES ('pkt') RETURNING id`);
    const pktId = uRes.rows[0].id;
    const lRes = await db.query(`INSERT INTO public.inventory_locations (name) VALUES ('Central Store Room') RETURNING id`);
    const locId = lRes.rows[0].id;
    const cRes = await db.query(`INSERT INTO public.inventory_categories (name) VALUES ('Spices') RETURNING id`);
    const catId = cRes.rows[0].id;

    const kkmRes = await db.query(`
      INSERT INTO public.inventory_items (item_code, name, brand_name, unit_id, category_id, current_stock, current_weighted_average_cost, is_costed, is_active)
      VALUES ('SPM-010', 'Kitchen King Masala', NULL, $1, $2, 5, 800, true, true) RETURNING id
    `, [pktId, catId]);
    const kkmId = kkmRes.rows[0].id;

    const zeroRes = await db.query(`
      INSERT INTO public.inventory_items (item_code, name, brand_name, unit_id, category_id, current_stock, current_weighted_average_cost, is_costed, is_active)
      VALUES ('MIS-099', 'Unpriced Spice', 'Generic', $1, $2, 2, 0, false, true) RETURNING id
    `, [pktId, catId]);
    const zeroId = zeroRes.rows[0].id;

    // Packaging unit on Kitchen King Masala
    await db.query(`
      INSERT INTO public.item_packaging_units (inventory_item_id, brand_name, pack_unit_name, pack_size_in_base_units, is_default)
      VALUES ($1, 'Generic', 'box', 10, true)
    `, [kkmId]);

    // Real Nov opening (4 @ 800 = 3200) and Dec purchase (1 @ 800 = 800)
    await db.query(`INSERT INTO public.purchase_headers (id, purchase_date, business_date, status) VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '2026-12-10', '2026-12-10', 'approved')`);
    await db.query(`INSERT INTO public.purchase_lines (purchase_id, item_id, quantity, rate, total_amount) VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', $1, 1, 800, 800)`, [kkmId]);
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_type) VALUES ($1, '2026-11-30', 'opening', 4, 800, $2, 'opening')`, [kkmId, locId]);
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_id, reference_type) VALUES ($1, '2026-12-10', 'purchase', 1, 800, $2, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'purchase_header')`, [kkmId, locId]);
    await db.query(`INSERT INTO public.item_location_stocks (item_id, location_id, quantity) VALUES ($1, $2, 5)`, [kkmId, locId]);

    // Start open 2026-12 draft (measured 2027-01-01)
    const startRes = await db.query(`SELECT public.month_end_count('start', $1::jsonb) AS res`, [
      JSON.stringify({ date: '2026-12-31', measured: '2027-01-01', location: locId, class: 'CONSUMABLES' }),
    ]);
    const countId = startRes.rows[0].res.id;

    // 2. Test Loose + Undo back to 'Generic' (since original brand_name was NULL)
    const looseRes = await db.query(`SELECT public.fn_rebrand_inventory_item_inline($1, 'Loose', $2) AS res`, [kkmId, '00000000-0000-0000-0000-000000000001']);
    assert.equal(looseRes.rows[0].res.status, 'rebranded');
    assert.equal(looseRes.rows[0].res.newBrand, 'Loose');
    const undoRes = await db.query(`SELECT public.fn_rebrand_inventory_item_inline($1, 'Generic', $2) AS res`, [kkmId, '00000000-0000-0000-0000-000000000001']);
    assert.equal(undoRes.rows[0].res.status, 'rebranded');
    assert.equal(undoRes.rows[0].res.newBrand, 'Generic');

    // Rebrand Kitchen King Masala -> MDH (preserves id, item_code, WAC)
    const mdhRes = await db.query(`SELECT public.fn_rebrand_inventory_item_inline($1, 'MDH', $2) AS res`, [kkmId, '00000000-0000-0000-0000-000000000001']);
    assert.equal(mdhRes.rows[0].res.status, 'rebranded');
    assert.equal(mdhRes.rows[0].res.newBrand, 'MDH');

    // 3. Reject 'Generic' as new sibling
    await assert.rejects(
      () => db.query(`SELECT public.fn_create_sibling_brand_item_atomic($1, 'Generic', $2, 750, $3, $4)`, [kkmId, locId, countId, '00000000-0000-0000-0000-000000000001']),
      /INVALID_BRAND_GENERIC/
    );

    // 4. Create sibling Victory (custom WAC ₹750) and Goldiee (inherited WAC ₹800)
    const vicRes = await db.query(`SELECT public.fn_create_sibling_brand_item_atomic($1, 'Victory', $2, 750, $3, $4) AS res`, [kkmId, locId, countId, '00000000-0000-0000-0000-000000000001']);
    assert.equal(vicRes.rows[0].res.status, 'created');
    assert.equal(vicRes.rows[0].res.inheritedWac, 750);
    assert.equal(vicRes.rows[0].res.clonedPackagingCount, 1);
    assert.equal(vicRes.rows[0].res.scopeSynced, true);
    const vicId = vicRes.rows[0].res.itemId;

    const goldRes = await db.query(`SELECT public.fn_create_sibling_brand_item_atomic($1, 'Goldiee', $2, NULL, $3, $4) AS res`, [kkmId, locId, countId, '00000000-0000-0000-0000-000000000001']);
    assert.equal(goldRes.rows[0].res.status, 'created');
    assert.equal(goldRes.rows[0].res.groupId, vicRes.rows[0].res.groupId);
    assert.equal(goldRes.rows[0].res.inheritedWac, 800);
    assert.notEqual(goldRes.rows[0].res.itemCode, vicRes.rows[0].res.itemCode);

    // Duplicate sibling call returns existing_sibling without creating new row
    const dupRes = await db.query(`SELECT public.fn_create_sibling_brand_item_atomic($1, 'victory', $2, 500, $3, $4) AS res`, [kkmId, locId, countId, '00000000-0000-0000-0000-000000000001']);
    assert.equal(dupRes.rows[0].res.status, 'existing_sibling');
    assert.equal(dupRes.rows[0].res.itemId, vicId);

    // Rebrand collision guard returns existing_sibling without modifying
    const collideRes = await db.query(`SELECT public.fn_rebrand_inventory_item_inline($1, 'Victory', $2) AS res`, [kkmId, '00000000-0000-0000-0000-000000000001']);
    assert.equal(collideRes.rows[0].res.status, 'existing_sibling');
    assert.equal(collideRes.rows[0].res.existingItemId, vicId);

    // 5. Fallback WAC guard on zero-cost item never alters purchase_lines / stock_movements
    const plBefore = await db.query(`SELECT count(*)::int AS cnt FROM public.purchase_lines`);
    const smBefore = await db.query(`SELECT count(*)::int AS cnt FROM public.stock_movements`);
    const setWacRes = await db.query(`SELECT public.fn_set_item_opening_wac_for_count($1, 120, $2, $3) AS res`, [zeroId, locId, '00000000-0000-0000-0000-000000000001']);
    assert.equal(setWacRes.rows[0].res.newWac, 120);
    await assert.rejects(
      () => db.query(`SELECT public.fn_set_item_opening_wac_for_count($1, 200, $2, $3)`, [kkmId, locId, '00000000-0000-0000-0000-000000000001']),
      /ITEM_ALREADY_COSTED/
    );
    const plAfter = await db.query(`SELECT count(*)::int AS cnt FROM public.purchase_lines`);
    const smAfter = await db.query(`SELECT count(*)::int AS cnt FROM public.stock_movements`);
    assert.equal(plAfter.rows[0].cnt, plBefore.rows[0].cnt);
    assert.equal(smAfter.rows[0].cnt, smBefore.rows[0].cnt);

    // 6. Enter counts: MDH = 3 pkt, Victory = 2 pkt (Goldiee & Unpriced omitted = 0)
    await db.query(`SELECT public.month_end_count('add', $1::jsonb)`, [
      JSON.stringify({ id: countId, request: '11111111-1111-1111-1111-111111111111', item: kkmId, quantity: '3', unit: pktId, factor: '1' }),
    ]);
    await db.query(`SELECT public.month_end_count('add', $1::jsonb)`, [
      JSON.stringify({ id: countId, request: '22222222-2222-2222-2222-222222222222', item: vicId, quantity: '2', unit: pktId, factor: '1' }),
    ]);

    // 7. Review -> verify closing_value = 3*800 + 2*750 = 3900
    const revRes = await db.query(`SELECT public.month_end_count('review', $1::jsonb) AS res`, [
      JSON.stringify({ id: countId }),
    ]);
    assert.equal(Number(revRes.rows[0].res.closing_value), 3900);
    assert.equal(revRes.rows[0].res.zero_cost_counted.length, 0);

    // 8. Submit/Approve -> runs recalculate_item_wac and MUST preserve Victory's ₹750 WAC!
    const subRes = await db.query(`SELECT public.month_end_count('submit', $1::jsonb) AS res`, [
      JSON.stringify({ id: countId, version: 2, request: '33333333-3333-3333-3333-333333333333', stamp: revRes.rows[0].res.stamp, acknowledge_zero: true }),
    ]);
    assert.equal(subRes.rows[0].res.status, 'approved');

    const snapRow = await db.query(`SELECT closing_snapshot FROM public.inventory_counts WHERE id = $1`, [countId]);
    const snap = snapRow.rows[0].closing_snapshot;
    const mdhSnap = snap.find(s => s.item_id === kkmId);
    const vicSnap = snap.find(s => s.item_id === vicId);
    assert.ok(mdhSnap, 'MDH must be in closing_snapshot');
    assert.ok(vicSnap, 'Victory must be in closing_snapshot');
    assert.equal(Number(vicSnap.expected), 0);
    assert.equal(Number(vicSnap.physical), 2);
    assert.equal(Number(vicSnap.wac_cost), 750, 'Victory wac_cost must NOT be wiped to 0 by recalculate_item_wac!');
    assert.equal(Number(mdhSnap.wac_cost), 800);

    // Food Cost = Opening (3200) + Purchases (800) - Closing (3900) = 100
    const totalClosingVal = snap.reduce((acc, s) => acc + Number(s.physical) * Number(s.wac_cost), 0);
    assert.equal(totalClosingVal, 3900);
    assert.equal(3200 + 800 - totalClosingVal, 100);

    // 9. Verify audit_logs used new_values (never details)
    const logs = await db.query(`SELECT action, entity_type, new_values FROM public.audit_logs`);
    assert.ok(logs.rows.length >= 4);
  } finally {
    await db.close();
  }
});

test('Acronym preservation, brand detection, and static UI/API/i18n contracts', () => {
  assert.equal(normalizeInlineBrandName('mdh'), 'MDH');
  assert.equal(normalizeInlineBrandName('itc sunbean'), 'ITC Sunbean');
  assert.equal(normalizeInlineBrandName('mtr'), 'MTR');
  assert.equal(normalizeInlineBrandName('ds'), 'DS');
  assert.equal(normalizeInlineBrandName('loose'), 'Loose');
  assert.equal(normalizeInlineBrandName('Harvest Gold', { preserveExact: true }), 'Harvest Gold');
  assert.equal(normalizeInlineBrandName('dS Spices', { preserveExact: true }), 'dS Spices');
  assert.equal(isGenericOrEmptyBrand(''), true);
  assert.equal(isGenericOrEmptyBrand(null), true);
  assert.equal(isGenericOrEmptyBrand('Generic'), true);
  assert.equal(isGenericOrEmptyBrand('Loose'), false);

  // pg-safeupdate static check (comment-stripped)
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8').replace(/--.*$/gm, '');
  for (const stmt of sql.match(/\bUPDATE\s+(?:public\.)?\w+\s+SET\b[\s\S]*?;/gi) || []) {
    assert.match(stmt, /\bWHERE\b/i, `UPDATE missing WHERE: ${stmt.slice(0, 80)}`);
  }
  for (const stmt of sql.match(/\bDELETE\s+FROM\s+(?:public\.)?\w+[\s\S]*?;/gi) || []) {
    assert.match(stmt, /\bWHERE\b/i, `DELETE missing WHERE: ${stmt.slice(0, 80)}`);
  }

  // API auth & permission guard
  const apiSrc = readText('src/app/api/inventory/count/inline-brand/route.ts');
  assert.match(apiSrc, /resolveFinanceCallerAuth/);
  assert.match(apiSrc, /Gate Staff/);
  assert.match(apiSrc, /status:\s*401/);
  assert.match(apiSrc, /status:\s*403/);
  assert.match(apiSrc, /createAdminClient/);

  // Zero native <select> in MonthEndCount.tsx
  const uiSrc = readText('src/components/inventory/MonthEndCount.tsx');
  assert.doesNotMatch(uiSrc, /<select\b/i, 'MonthEndCount must not introduce native <select>');

  // Zero Devanagari numerals in new HI keys
  const hiInv = JSON.parse(readText('src/locales/hi/inventory.json'));
  const newKeys = [
    'genericPill','setBrand','changeBrand','looseChip','addAnotherBrand','brandNameLabel',
    'brandPlaceholder','saveBrand','savingBrand','brandUpdated','markedLoose','undo',
    'rebrandReverted','existingSiblingWarn','switchToBrand','siblingExistsSwitched',
    'siblingCreated','siblingCreatedAndCounted','startingCostLabel','startingCostHint',
    'optionalInitialQty','lineClosingValue','packUnitHint','baseUnitBtn',
    'createAndSaveBrand','createAndCountBrand','genericOnlyFilter','genericListTitle',
    'genericAllDone','brandGenericForbidden','brandRequired','brandError',
    'closingStockValueLabel','zeroCostWarnTitle','zeroCostRatePlaceholder','saveRate',
    'rateSaved','rateInvalid','rateSaveError',
  ];
  for (const k of newKeys) {
    assert.ok(hiInv.closing[k], `Missing HI key inventory.closing.${k}`);
    assert.doesNotMatch(hiInv.closing[k], /[\u0966-\u096F]/, `Devanagari digit in HI key ${k}`);
  }
});
