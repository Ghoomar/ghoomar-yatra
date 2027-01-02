import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { WORKSPACE_ROOT } from './helpers/env.mjs';
import { loadTsModule } from './helpers/ts-loader.mjs';

const MIG_PATH = path.join(
  WORKSPACE_ROOT,
  'supabase/migrations/20270102223000_fix_rebase_vendor_items_precision.sql'
);

async function setupMinimalSchema(db) {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;

    CREATE TABLE public.units (id uuid PRIMARY KEY, symbol text NOT NULL);
    CREATE TABLE public.logical_ingredient_groups (id uuid PRIMARY KEY, base_unit_id uuid);
    CREATE TABLE public.inventory_items (
      id uuid PRIMARY KEY,
      item_code text,
      name text,
      name_hi text,
      name_hi_is_custom boolean DEFAULT false,
      category_id uuid,
      inventory_class text,
      unit_id uuid REFERENCES public.units(id),
      secondary_unit_id uuid,
      conversion_factor numeric DEFAULT 1,
      closing_unit_scale numeric DEFAULT 1,
      current_stock numeric(12,3) DEFAULT 0,
      current_weighted_average_cost numeric(16,6) DEFAULT 0,
      minimum_stock numeric(10,2) DEFAULT 0,
      preferred_stock numeric(10,2) DEFAULT 0,
      max_stock_level numeric,
      storage_type text,
      shelf_life_days integer,
      abc_class text,
      abc_risk text,
      replenishment_frequency text,
      notes text,
      is_active boolean DEFAULT true,
      group_id uuid,
      updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.stock_movements (
      id uuid PRIMARY KEY,
      item_id uuid,
      quantity numeric(12,3),
      unit_cost numeric(16,6)
    );
    CREATE TABLE public.item_location_stocks (
      id uuid PRIMARY KEY,
      item_id uuid,
      quantity numeric(15,3)
    );
    CREATE TABLE public.purchase_lines (
      id uuid PRIMARY KEY,
      item_id uuid,
      unit_id uuid,
      quantity numeric(12,3),
      conversion_factor_snapshot numeric,
      rate numeric(16,6)
    );
    CREATE TABLE public.consumption_issue_items (
      id uuid PRIMARY KEY,
      item_id uuid,
      quantity numeric(12,3),
      unit_cost numeric(12,2)
    );
    CREATE TABLE public.inventory_count_items (
      id uuid PRIMARY KEY,
      item_id uuid,
      expected_quantity numeric(12,3),
      physical_quantity numeric(12,3),
      variance_quantity numeric(12,3)
    );
    CREATE TABLE public.purchase_request_lines (
      id uuid PRIMARY KEY,
      item_id uuid,
      requested_quantity numeric,
      approved_quantity numeric,
      conversion_factor_snapshot numeric,
      stock_at_request numeric,
      min_par_snapshot numeric,
      max_par_snapshot numeric,
      estimated_unit_rate numeric
    );
    CREATE TABLE public.item_packaging_units (
      id uuid PRIMARY KEY,
      inventory_item_id uuid,
      pack_size_in_base_units numeric
    );
    CREATE TABLE public.vendor_items (
      id uuid PRIMARY KEY,
      inventory_item_id uuid,
      last_purchase_rate numeric(16,6)
    );
    CREATE TABLE public.physical_asset_status_ledger (
      id uuid PRIMARY KEY,
      item_id uuid,
      quantity numeric(10,2)
    );
    CREATE TABLE public.employee_uniform_issue_items (
      id uuid PRIMARY KEY,
      item_id uuid,
      quantity integer
    );
    CREATE TABLE public.yatra_ingredient_unit_conversions (
      id serial PRIMARY KEY,
      inventory_item_id uuid,
      from_unit text,
      to_unit text,
      multiplier numeric,
      is_verified boolean,
      verified_by uuid,
      verified_at timestamptz
    );

    CREATE OR REPLACE FUNCTION public.fn_get_unit_conversion_factor(p_from uuid, p_to uuid, p_item uuid DEFAULT NULL)
    RETURNS numeric LANGUAGE plpgsql AS $$
    DECLARE s_from text; s_to text;
    BEGIN
      SELECT lower(symbol) INTO s_from FROM public.units WHERE id = p_from;
      SELECT lower(symbol) INTO s_to FROM public.units WHERE id = p_to;
      IF s_from = s_to THEN RETURN 1; END IF;
      IF s_from = 'ml' AND s_to = 'l' THEN RETURN 0.001; END IF;
      IF s_from = 'l' AND s_to = 'ml' THEN RETURN 1000; END IF;
      RETURN NULL;
    END $$;

    INSERT INTO public.units VALUES
      ('00000000-0000-0000-0000-000000000001', 'ml'),
      ('00000000-0000-0000-0000-000000000002', 'btl'),
      ('00000000-0000-0000-0000-000000000003', 'L');
    INSERT INTO public.logical_ingredient_groups VALUES
      ('00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000001');
  `);
}

async function seedBev013(db) {
  await db.exec(`
    INSERT INTO public.inventory_items (id, item_code, name, unit_id, group_id, current_stock, current_weighted_average_cost, minimum_stock, preferred_stock)
    VALUES ('f12e398f-1517-4ca2-a0b0-2ead864b51c0', 'BEV-013', 'Sprite (For Mocktails)', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000010', 0, 0.047500, 0, 0);

    INSERT INTO public.vendor_items VALUES
      ('11111111-1111-1111-1111-111111111111', 'f12e398f-1517-4ca2-a0b0-2ead864b51c0', 0.047500);

    INSERT INTO public.purchase_lines VALUES
      ('22222222-2222-2222-2222-222222222222', 'f12e398f-1517-4ca2-a0b0-2ead864b51c0', '00000000-0000-0000-0000-000000000001', 4000.000, 1000, 0.047500);

    INSERT INTO public.stock_movements VALUES
      ('33333333-3333-3333-3333-333333333333', 'f12e398f-1517-4ca2-a0b0-2ead864b51c0', 4000.000, 0.047500),
      ('44444444-4444-4444-4444-444444444444', 'f12e398f-1517-4ca2-a0b0-2ead864b51c0', -4000.000, 0.047500);

    INSERT INTO public.inventory_count_items VALUES
      ('55555555-5555-5555-5555-555555555555', 'f12e398f-1517-4ca2-a0b0-2ead864b51c0', 4000.000, 0.000, -4000.000);
  `);
}

test('Migration 20270102223000 is pg-safeupdate compliant and double-run idempotent', async () => {
  const sql = fs.readFileSync(MIG_PATH, 'utf8');
  const noComments = sql.replace(/--[^\n]*/g, '');
  const updates = noComments.match(/update\s+[\s\S]*?;/gi) || [];
  assert.ok(updates.length >= 10, 'Expected >= 10 UPDATE statements');
  for (const u of updates) {
    assert.ok(/\bwhere\b/i.test(u), `Unqualified UPDATE found:\n${u}`);
  }
  assert.match(sql, /revoke all on function public\.rebase_inventory_item/i);
  assert.match(sql, /grant execute on function public\.rebase_inventory_item.*to service_role/i);

  const db = new PGlite();
  try {
    await setupMinimalSchema(db);
    await db.exec(sql);
    await db.exec(sql);
  } finally {
    await db.close();
  }
});

test('rebase_inventory_item succeeds with factor=1, fractional factor=1/750, and rejects true overflow atomically', async () => {
  const sql = fs.readFileSync(MIG_PATH, 'utf8');
  const itemId = 'f12e398f-1517-4ca2-a0b0-2ead864b51c0';
  const mlUnit = '00000000-0000-0000-0000-000000000001';
  const btlUnit = '00000000-0000-0000-0000-000000000002';

  // Case A: Identity factor = 1 (pure relabel, vendor_items.last_purchase_rate = 0.047500 must NOT fail)
  {
    const db = new PGlite();
    try {
      await setupMinimalSchema(db);
      await seedBev013(db);
      await db.exec(sql);

      await db.query(
        'SELECT public.rebase_inventory_item($1,$2,$3::jsonb,$4::numeric,$5,$6,$7)',
        [itemId, mlUnit, JSON.stringify({ unit_id: btlUnit }), 1, true, null, 0]
      );

      const vi = (await db.query('SELECT last_purchase_rate FROM public.vendor_items WHERE inventory_item_id = $1', [itemId])).rows[0];
      assert.equal(Number(vi.last_purchase_rate), 0.0475);
      const pl = (await db.query('SELECT unit_id, quantity, rate FROM public.purchase_lines WHERE item_id = $1', [itemId])).rows[0];
      assert.equal(pl.unit_id, btlUnit);
      assert.equal(Number(pl.quantity), 4000);
      assert.equal(Number(pl.rate), 0.0475);
    } finally {
      await db.close();
    }
  }

  // Case B: Fractional factor = 1 / 750 (ml -> 750 ml btl, rounds cleanly to column scale)
  {
    const db = new PGlite();
    try {
      await setupMinimalSchema(db);
      await seedBev013(db);
      await db.exec(sql);

      await db.query(
        'SELECT public.rebase_inventory_item($1,$2,$3::jsonb,$4::numeric,$5,$6,$7)',
        [itemId, mlUnit, JSON.stringify({ unit_id: btlUnit }), 1 / 750, true, null, 0]
      );

      const item = (await db.query('SELECT unit_id, current_weighted_average_cost FROM public.inventory_items WHERE id = $1', [itemId])).rows[0];
      assert.equal(item.unit_id, btlUnit);
      assert.equal(Number(item.current_weighted_average_cost), 35.625);

      const vi = (await db.query('SELECT last_purchase_rate FROM public.vendor_items WHERE inventory_item_id = $1', [itemId])).rows[0];
      assert.equal(Number(vi.last_purchase_rate), 35.625);

      const pl = (await db.query('SELECT quantity, rate FROM public.purchase_lines WHERE item_id = $1', [itemId])).rows[0];
      assert.equal(Number(pl.quantity), 5.333);
      assert.equal(Number(pl.rate), 35.625);
    } finally {
      await db.close();
    }
  }

  // Case C: Extreme overflow factor (1e12) safely aborts without mutating unit_id or vendor_items
  {
    const db = new PGlite();
    try {
      await setupMinimalSchema(db);
      await seedBev013(db);
      await db.exec(sql);

      await assert.rejects(
        () =>
          db.query(
            'SELECT public.rebase_inventory_item($1,$2,$3::jsonb,$4::numeric,$5,$6,$7)',
            [itemId, mlUnit, JSON.stringify({ unit_id: btlUnit }), 1e12, true, null, 0]
          ),
        /Conversion exceeds stored precision/i
      );

      const item = (await db.query('SELECT unit_id FROM public.inventory_items WHERE id = $1', [itemId])).rows[0];
      assert.equal(item.unit_id, mlUnit, 'Unit must remain unchanged after aborted rebase');
      const vi = (await db.query('SELECT last_purchase_rate FROM public.vendor_items WHERE inventory_item_id = $1', [itemId])).rows[0];
      assert.equal(Number(vi.last_purchase_rate), 0.0475, 'vendor_items must remain unchanged after abort');
    } finally {
      await db.close();
    }
  }
});

test('localizeErrorMessage translates rebase precision errors cleanly in Hindi', () => {
  const { localizeErrorMessage } = loadTsModule('src/lib/i18n/error-message.ts');
  const hiErrors = JSON.parse(fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/locales/hi/errors.json'), 'utf8'));
  const tHi = (key) => hiErrors[key.replace(/^errors\./, '')] || key;

  assert.equal(
    localizeErrorMessage('Conversion exceeds stored precision in vendor_items', tHi),
    hiErrors.conversionPrecision
  );
  assert.ok(!/[\u0966-\u096F]/.test(hiErrors.conversionPrecision));
});
