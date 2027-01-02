import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

import { loadTsModule } from './helpers/ts-loader.mjs';
import {
  ACCOUNTING_CLASSIFICATIONS,
  normalizeClassification,
} from '../../src/lib/inventory/classifications.ts';

const MIGRATION_PATH = path.resolve(
  'supabase/migrations/20270102030000_twelve_classifications_and_admin_count_tools.sql'
);
const readText = (p) => fs.readFileSync(path.resolve(p), 'utf8');

async function seedLegacyDb(db) {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;

    CREATE TABLE public.units (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      name_hi text,
      symbol text NOT NULL UNIQUE,
      symbol_hi text,
      is_active boolean NOT NULL DEFAULT true
    );

    CREATE TABLE public.inventory_categories (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL UNIQUE,
      name_hi text,
      inventory_class text NOT NULL DEFAULT 'Food Raw Material',
      default_accounting_classification text
        CONSTRAINT inventory_categories_default_acct_class_check
        CHECK (default_accounting_classification IS NULL OR default_accounting_classification IN (
          'Dairy','Mandi','Grocery','Housekeeping','Mineral Water','Gas','Koyla','Other'
        ))
    );

    CREATE TABLE public.logical_ingredient_groups (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      group_code text NOT NULL UNIQUE,
      name text NOT NULL UNIQUE,
      name_hi text,
      category_id uuid REFERENCES public.inventory_categories(id),
      inventory_class text NOT NULL DEFAULT 'Non-Food Consumable',
      base_unit_id uuid NOT NULL REFERENCES public.units(id),
      is_active boolean NOT NULL DEFAULT true
    );

    CREATE TABLE public.inventory_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      item_code text NOT NULL UNIQUE,
      name text NOT NULL,
      name_hi text,
      brand_name text DEFAULT 'Generic',
      variant_name text,
      category_id uuid REFERENCES public.inventory_categories(id),
      group_id uuid REFERENCES public.logical_ingredient_groups(id),
      inventory_class text NOT NULL DEFAULT 'Food Raw Material',
      accounting_classification text NOT NULL DEFAULT 'Other'
        CHECK (accounting_classification IS NULL OR accounting_classification IN (
          'Dairy','Mandi','Grocery','Housekeeping','Mineral Water','Gas','Koyla','Other'
        )),
      unit_id uuid NOT NULL REFERENCES public.units(id),
      secondary_unit_id uuid REFERENCES public.units(id),
      conversion_factor numeric DEFAULT 1,
      default_purchase_unit_key text
        CHECK (default_purchase_unit_key IS NULL OR default_purchase_unit_key IN ('ask','base','secondary')
          OR default_purchase_unit_key ~ '^unit:[A-Za-z0-9_]+$'
          OR default_purchase_unit_key ~ '^pkg:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
      closing_unit_scale numeric NOT NULL DEFAULT 1,
      current_weighted_average_cost numeric DEFAULT 0,
      fallback_wac numeric,
      is_active boolean NOT NULL DEFAULT true,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE OR REPLACE FUNCTION public.require_inventory_rebase()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF old.unit_id IS DISTINCT FROM new.unit_id AND old.unit_id IS NOT NULL
         AND current_setting('yatra.rebase_item', true) IS DISTINCT FROM old.id::text THEN
        RAISE EXCEPTION 'Change the base unit using the inventory conversion dialog';
      END IF;
      RETURN new;
    END $$;

    CREATE TRIGGER inventory_unit_change
      BEFORE UPDATE OF unit_id ON public.inventory_items
      FOR EACH ROW EXECUTE FUNCTION public.require_inventory_rebase();

    CREATE TABLE public.item_packaging_units (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      inventory_item_id uuid NOT NULL REFERENCES public.inventory_items(id) ON DELETE CASCADE,
      brand_name text NOT NULL DEFAULT 'Generic',
      pack_unit_id uuid REFERENCES public.units(id),
      pack_unit_name text NOT NULL,
      pack_size_in_base_units numeric NOT NULL CHECK (pack_size_in_base_units > 0),
      parent_packaging_unit_id uuid REFERENCES public.item_packaging_units(id) ON DELETE RESTRICT,
      units_per_parent numeric,
      is_default boolean NOT NULL DEFAULT false,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.inventory_locations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      is_active boolean NOT NULL DEFAULT true
    );

    CREATE TABLE public.inventory_counts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      business_date date NOT NULL,
      closing_period date,
      closing_measured_on date,
      closing_location uuid REFERENCES public.inventory_locations(id),
      closing_class text,
      status text NOT NULL DEFAULT 'draft',
      approved_at timestamptz,
      closing_scope jsonb DEFAULT '{}'::jsonb,
      closing_totals jsonb DEFAULT '{}'::jsonb,
      closing_snapshot jsonb,
      closing_saved_at timestamptz DEFAULT now()
    );

    CREATE TABLE public.inventory_count_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      count_id uuid NOT NULL REFERENCES public.inventory_counts(id) ON DELETE CASCADE,
      item_id uuid NOT NULL REFERENCES public.inventory_items(id),
      expected_quantity numeric NOT NULL DEFAULT 0,
      physical_quantity numeric NOT NULL DEFAULT 0,
      variance_quantity numeric NOT NULL DEFAULT 0,
      variance_value numeric NOT NULL DEFAULT 0
    );

    CREATE TABLE public.purchase_headers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      purchase_date date,
      business_date date NOT NULL,
      status text NOT NULL DEFAULT 'approved',
      net_amount numeric NOT NULL DEFAULT 0,
      conveyance_amount numeric NOT NULL DEFAULT 0
    );

    CREATE TABLE public.purchase_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      purchase_id uuid NOT NULL REFERENCES public.purchase_headers(id) ON DELETE CASCADE,
      item_id uuid NOT NULL REFERENCES public.inventory_items(id),
      packaging_unit_id uuid REFERENCES public.item_packaging_units(id),
      quantity numeric NOT NULL DEFAULT 0,
      total_amount numeric NOT NULL DEFAULT 0
    );

    CREATE TABLE public.stock_movements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id uuid NOT NULL REFERENCES public.inventory_items(id),
      business_date date NOT NULL,
      movement_type text NOT NULL,
      quantity numeric NOT NULL,
      unit_cost numeric DEFAULT 0,
      total_value numeric,
      source_location_id uuid,
      destination_location_id uuid,
      reference_type text,
      reference_id uuid
    );

    CREATE TABLE public.sales_orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      business_date date NOT NULL,
      status text DEFAULT 'completed',
      area text,
      order_type text,
      payment_type text,
      gross_amount numeric DEFAULT 0,
      discount_amount numeric DEFAULT 0,
      net_sales numeric DEFAULT 0,
      tax_amount numeric DEFAULT 0,
      grand_total numeric DEFAULT 0,
      covers_pax integer DEFAULT 0
    );

    CREATE TABLE public.sales_complimentary_orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      business_date date NOT NULL,
      taxable_amount numeric DEFAULT 0,
      grand_total numeric DEFAULT 0
    );

    CREATE TABLE public.sales_order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      business_date date NOT NULL,
      status text DEFAULT 'completed',
      item_name text NOT NULL,
      quantity numeric DEFAULT 0,
      net_sales numeric DEFAULT 0
    );

    CREATE TABLE public.payment_methods (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      is_active boolean DEFAULT true,
      commission_percent numeric DEFAULT 0
    );

    CREATE TABLE public.taxi_visits (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      business_date date NOT NULL,
      actual_amount numeric,
      eligible_amount numeric,
      voided_at timestamptz
    );

    CREATE TABLE public.employee_salary_periods (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      salary_year integer,
      salary_month_num integer,
      net_earned_salary numeric DEFAULT 0
    );

    CREATE TABLE public.diesel_transactions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      transaction_date date,
      business_date date,
      total_cost numeric DEFAULT 0
    );

    CREATE TABLE public.lpg_transactions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      transaction_date date,
      business_date date,
      total_cost numeric DEFAULT 0
    );

    CREATE TABLE public.electricity_bill_reconciliations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      billing_period_start date,
      billing_period_end date,
      operational_bill_cost numeric,
      current_bill_amount numeric
    );

    CREATE TABLE public.expense_categories (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      name_hi text,
      display_order integer DEFAULT 999
    );

    CREATE TABLE public.expenses (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      category_id uuid REFERENCES public.expense_categories(id),
      expense_date date,
      business_date date,
      amount numeric DEFAULT 0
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

    CREATE OR REPLACE FUNCTION public.month_end_standard_factor(source_symbol text, target_symbol text)
    RETURNS numeric LANGUAGE sql IMMUTABLE STRICT AS $$
      WITH measures(symbol, dimension, factor) AS (VALUES
        ('mg','mass',0.001::numeric),('g','mass',1),('gm','mass',1),('kg','mass',1000),
        ('ml','volume',1),('l','volume',1000),('ltr','volume',1000))
      SELECT CASE WHEN lower(trim(source_symbol))=lower(trim(target_symbol)) THEN 1 ELSE (
        SELECT a.factor/b.factor FROM measures a JOIN measures b USING (dimension)
        WHERE a.symbol=lower(trim(source_symbol)) AND b.symbol=lower(trim(target_symbol))) END
    $$;

    CREATE OR REPLACE FUNCTION public.month_end_movements(p_loc uuid, p_from date, p_to date)
    RETURNS TABLE(item_id uuid, change numeric) LANGUAGE sql STABLE AS $$
      SELECT sm.item_id, sum(sm.quantity) FROM public.stock_movements sm
      WHERE sm.business_date >= p_from AND sm.business_date <= p_to
      GROUP BY sm.item_id
    $$;
  `);

  // Units
  const units = {};
  for (const [sym, name] of [['g', 'Gram'], ['kg', 'Kilogram'], ['ml', 'Milliliter'], ['L', 'Liter'], ['btl', 'Bottle'], ['pkt', 'Packet'], ['pcs', 'Piece'], ['box', 'Box']]) {
    const r = await db.query(`INSERT INTO public.units (symbol, name) VALUES ($1, $2) RETURNING id`, [sym, name]);
    units[sym] = r.rows[0].id;
  }

  // Categories (legacy 8 values)
  const cats = {};
  for (const [name, cls] of [
    ['Dairy Products', 'Dairy'],
    ['Butter & Butter Substitute', 'Dairy'],
    ['Vegetables', 'Mandi'],
    ['Coffee & Tea', 'Grocery'],
    ['Bakery', 'Grocery'],
    ['Beverages', 'Grocery'],
    ['Ice Cream', 'Grocery'],
    ['Disposable Serveware', 'Housekeeping'],
    ['Cleaning Materials', 'Housekeeping'],
    ['Fuel', 'Other'],
    ['Decor & Events', 'Other'],
    ['Stationery', 'Other'],
    ['Camel', 'Other'],
  ]) {
    const r = await db.query(
      `INSERT INTO public.inventory_categories (name, default_accounting_classification) VALUES ($1, $2) RETURNING id`,
      [name, cls]
    );
    cats[name] = r.rows[0].id;
  }

  // Location
  const loc = (await db.query(`INSERT INTO public.inventory_locations (name) VALUES ('Main Store') RETURNING id`)).rows[0].id;

  // Items covering every rule
  const teaId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,category_id,accounting_classification,unit_id,secondary_unit_id,conversion_factor,default_purchase_unit_key) VALUES ('TEA-001','Tea',$1,'Grocery',$2,$3,1000,'secondary') RETURNING id`, [cats['Coffee & Tea'], units.g, units.kg])).rows[0].id;
  const butterId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,brand_name,category_id,accounting_classification,unit_id) VALUES ('BUT-001','Butter','Amul',$1,'Other',$2) RETURNING id`, [cats['Butter & Butter Substitute'], units.g])).rows[0].id;
  const pizzaId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,brand_name,category_id,accounting_classification,unit_id) VALUES ('BAK-001','Pizza Base','Harvest Gold',$1,'Other',$2) RETURNING id`, [cats['Bakery'], units.pcs])).rows[0].id;
  const lpgId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,category_id,accounting_classification,unit_id) VALUES ('LPG-001','Commercial LPG Cylinder',$1,'Gas',$2) RETURNING id`, [cats['Fuel'], units.pcs])).rows[0].id;
  const coalId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,category_id,accounting_classification,unit_id) VALUES ('COL-001','Coal / Koyla',$1,'Koyla',$2) RETURNING id`, [cats['Fuel'], units.kg])).rows[0].id;
  const hsdId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,category_id,accounting_classification,unit_id) VALUES ('HSD-001','High Speed Diesel (HSD)',$1,'Other',$2) RETURNING id`, [cats['Fuel'], units.L])).rows[0].id;
  const waterId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,category_id,accounting_classification,unit_id) VALUES ('WAT-001','Mineral Water 1L',$1,'Mineral Water',$2) RETURNING id`, [cats['Beverages'], units.btl])).rows[0].id;
  const bpbId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,category_id,accounting_classification,unit_id) VALUES ('DEC-012','Breakfast Packing Box',$1,'Other',$2) RETURNING id`, [cats['Decor & Events'], units.pcs])).rows[0].id;
  const balId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,category_id,accounting_classification,unit_id) VALUES ('DEC-001','Blue Balloons',$1,'Other',$2) RETURNING id`, [cats['Decor & Events'], units.pkt])).rows[0].id;
  const penId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,category_id,accounting_classification,unit_id) VALUES ('STN-001','Blue Pen',$1,'Other',$2) RETURNING id`, [cats['Stationery'], units.pcs])).rows[0].id;
  const iceId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,category_id,accounting_classification,unit_id) VALUES ('ICE-001','Vanilla Ice Cream',$1,'Grocery',$2) RETURNING id`, [cats['Ice Cream'], units.L])).rows[0].id;

  // Almizol-WS Spray: 0 history, base=ml, secondary=btl x100, ALREADY has Bottle (100 ml) pack!
  const almizolId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,brand_name,category_id,inventory_class,accounting_classification,unit_id,secondary_unit_id,conversion_factor) VALUES ('CAM-004','Almizol-WS Spray','Generic',$1,'Non-Food Consumable','Other',$2,$3,100) RETURNING id`, [cats['Camel'], units.ml, units.btl])).rows[0].id;
  const almizolPackId = (await db.query(`INSERT INTO public.item_packaging_units (inventory_item_id,brand_name,pack_unit_id,pack_unit_name,pack_size_in_base_units,is_active) VALUES ($1,'Generic',$2,'Bottle (100 ml)',100,true) RETURNING id`, [almizolId, units.btl])).rows[0].id;

  // Unconfigured legacy default: factor=1 on btl over ml -> should NOT create garbage 1 ml pack
  const garbageSecId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,category_id,accounting_classification,unit_id,secondary_unit_id,conversion_factor,default_purchase_unit_key) VALUES ('HK-999','Legacy Unconfigured Soap',$1,'Housekeeping',$2,$3,1,'secondary') RETURNING id`, [cats['Cleaning Materials'], units.ml, units.btl])).rows[0].id;

  // Genuine unmigrated legacy pack: base=pcs, secondary=box x24 -> SHOULD migrate into item_packaging_units
  const genuineSecId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,brand_name,category_id,accounting_classification,unit_id,secondary_unit_id,conversion_factor,default_purchase_unit_key) VALUES ('DIS-999','Cup Carrier','Generic',$1,'Housekeeping',$2,$3,24,'secondary') RETURNING id`, [cats['Disposable Serveware'], units.pcs, units.box])).rows[0].id;

  // Historical-only item (approved Nov count, 0 Dec balance -> has_balance=false, has_history=true)
  const histOnlyId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,category_id,accounting_classification,unit_id) VALUES ('OLD-001','Prior Month Spice',$1,'Grocery',$2) RETURNING id`, [cats['Coffee & Tea'], units.g])).rows[0].id;

  // Sibling brand group test
  const grpId = (await db.query(`INSERT INTO public.logical_ingredient_groups (group_code,name,base_unit_id) VALUES ('GRP-TEST','Test Group',$1) RETURNING id`, [units.g])).rows[0].id;
  const sibAId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,brand_name,group_id,category_id,accounting_classification,unit_id) VALUES ('SIB-A','Test Item','MDH',$1,$2,'Grocery',$3) RETURNING id`, [grpId, cats['Coffee & Tea'], units.g])).rows[0].id;
  const sibBId = (await db.query(`INSERT INTO public.inventory_items (item_code,name,brand_name,group_id,category_id,accounting_classification,unit_id) VALUES ('SIB-B','Test Item','Generic',$1,$2,'Grocery',$3) RETURNING id`, [grpId, cats['Coffee & Tea'], units.g])).rows[0].id;

  // Approved Nov closing + Draft Dec closing
  const novCntId = (await db.query(`INSERT INTO public.inventory_counts (business_date,closing_period,closing_location,status,approved_at) VALUES ('2026-11-30','2026-11-01',$1,'approved',now()) RETURNING id`, [loc])).rows[0].id;
  await db.query(`INSERT INTO public.inventory_count_items (count_id,item_id,expected_quantity,physical_quantity) VALUES ($1,$2,500,500), ($1,$3,0,0)`, [novCntId, teaId, histOnlyId]);

  const scope = {
    [teaId]: units.g,
    [almizolId]: units.ml,
    [histOnlyId]: units.g,
    [sibAId]: units.g,
  };
  const decCntId = (await db.query(`INSERT INTO public.inventory_counts (business_date,closing_period,closing_location,status,closing_scope,closing_totals) VALUES ('2026-12-31','2026-12-01',$1,'draft',$2::jsonb,'{}'::jsonb) RETURNING id`, [loc, JSON.stringify(scope)])).rows[0].id;

  // Purchases: Dec 10 purchase (200 g Tea) + Jan 1 2027 purchase (999 g Tea -> MUST be excluded from 2026-12!)
  const decPh = (await db.query(`INSERT INTO public.purchase_headers (purchase_date,business_date,status,net_amount) VALUES ('2026-12-10','2026-12-10','approved',1000) RETURNING id`)).rows[0].id;
  await db.query(`INSERT INTO public.purchase_lines (purchase_id,item_id,quantity,total_amount) VALUES ($1,$2,200,500), ($1,$3,10,200), ($1,$4,5,300)`, [decPh, teaId, waterId, lpgId]);
  await db.query(`INSERT INTO public.stock_movements (item_id,business_date,movement_type,quantity,destination_location_id,reference_type,reference_id) VALUES ($1,'2026-12-10','purchase',200,$2,'purchase_header',$3)`, [teaId, loc, decPh]);

  const janPh = (await db.query(`INSERT INTO public.purchase_headers (purchase_date,business_date,status,net_amount) VALUES ('2027-01-01','2027-01-01','approved',5000) RETURNING id`)).rows[0].id;
  await db.query(`INSERT INTO public.purchase_lines (purchase_id,item_id,quantity,total_amount) VALUES ($1,$2,999,5000)`, [janPh, teaId]);
  await db.query(`INSERT INTO public.stock_movements (item_id,business_date,movement_type,quantity,destination_location_id,reference_type,reference_id) VALUES ($1,'2027-01-01','purchase',999,$2,'purchase_header',$3)`, [teaId, loc, janPh]);

  // Sales for Mineral Water Economics test
  await db.query(`INSERT INTO public.sales_orders (business_date,status,net_sales,gross_amount,grand_total,covers_pax) VALUES ('2026-12-10','completed',10000,10500,10500,50)`);
  await db.query(`INSERT INTO public.sales_order_items (business_date,status,item_name,quantity,net_sales) VALUES ('2026-12-10','completed','Mineral Water 1L',10,400)`);

  return {
    units, cats, loc, novCntId, decCntId,
    ids: { teaId, butterId, pizzaId, lpgId, coalId, hsdId, waterId, bpbId, balId, penId, iceId, almizolId, almizolPackId, garbageSecId, genuineSecId, histOnlyId, sibAId, sibBId },
  };
}

test('PGlite migration: strict 4-step 12 classifications, secondary unit consolidation, RPC lockdown, balances, safe editing, packaging CRUD & P&L', async () => {
  const db = new PGlite();
  try {
    const { units, decCntId, ids } = await seedLegacyDb(db);
    const migrationSql = fs.readFileSync(MIGRATION_PATH, 'utf8');

    // Run twice to prove strict idempotency
    await db.exec(migrationSql);
    await db.exec(migrationSql);

    // 1. Verify 12-value CHECK constraint rejects legacy values
    for (const bad of ['Other', 'Gas', 'Koyla', 'Mineral Water']) {
      await assert.rejects(
        () => db.query(`UPDATE public.inventory_items SET accounting_classification = $1 WHERE id = $2`, [bad, ids.balId]),
        /check/i
      );
    }
    await db.query(`UPDATE public.inventory_items SET accounting_classification = 'Others' WHERE id = $1`, [ids.balId]);
    await db.query(`UPDATE public.inventory_items SET accounting_classification = 'Decor & Events' WHERE id = $1`, [ids.balId]);

    // 2. Verify backfill accuracy
    const mapRows = (await db.query(`SELECT id, accounting_classification FROM public.inventory_items`)).rows;
    const byId = Object.fromEntries(mapRows.map(r => [r.id, r.accounting_classification]));
    assert.equal(byId[ids.teaId], 'Grocery', 'Coffee & Tea must stay Grocery');
    assert.equal(byId[ids.butterId], 'Dairy', 'Butter fixed out of Other -> Dairy');
    assert.equal(byId[ids.pizzaId], 'Grocery', 'Pizza Base fixed out of Other -> Grocery');
    assert.equal(byId[ids.lpgId], 'Fuel');
    assert.equal(byId[ids.coalId], 'Fuel');
    assert.equal(byId[ids.hsdId], 'Fuel');
    assert.equal(byId[ids.waterId], 'Beverages');
    assert.equal(byId[ids.bpbId], 'Packaging & Disposables');
    assert.equal(byId[ids.balId], 'Decor & Events');
    assert.equal(byId[ids.penId], 'Administrative');
    assert.equal(byId[ids.iceId], 'Ice Cream');
    assert.equal(byId[ids.almizolId], 'Camel');

    // 3. Verify secondary_unit_id consolidation
    const secLeft = (await db.query(`SELECT count(*)::int AS n FROM public.inventory_items WHERE secondary_unit_id IS NOT NULL`)).rows[0].n;
    assert.equal(secLeft, 0);

    // Tea (g<->kg metric pair) remapped defKey 'secondary' -> 'unit:kg', zero packs created
    const teaRow = (await db.query(`SELECT default_purchase_unit_key FROM public.inventory_items WHERE id = $1`, [ids.teaId])).rows[0];
    assert.equal(teaRow.default_purchase_unit_key, 'unit:kg');
    const teaPacks = (await db.query(`SELECT count(*)::int AS n FROM public.item_packaging_units WHERE inventory_item_id = $1`, [ids.teaId])).rows[0].n;
    assert.equal(teaPacks, 0);

    // Almizol-WS Spray already had 'Bottle (100 ml)' -> ZERO duplicate inserted!
    const almPacks = (await db.query(`SELECT count(*)::int AS n FROM public.item_packaging_units WHERE inventory_item_id = $1`, [ids.almizolId])).rows[0].n;
    assert.equal(almPacks, 1);

    // Garbage 1-ml pack skipped & defKey cleared
    const garbPacks = (await db.query(`SELECT count(*)::int AS n FROM public.item_packaging_units WHERE inventory_item_id = $1`, [ids.garbageSecId])).rows[0].n;
    assert.equal(garbPacks, 0);
    const garbKey = (await db.query(`SELECT default_purchase_unit_key FROM public.inventory_items WHERE id = $1`, [ids.garbageSecId])).rows[0].default_purchase_unit_key;
    assert.equal(garbKey, null);

    // Genuine unmigrated box x24 migrated & defKey remapped to pkg:<id>
    const genPack = (await db.query(`SELECT id, pack_unit_name, pack_size_in_base_units FROM public.item_packaging_units WHERE inventory_item_id = $1`, [ids.genuineSecId])).rows;
    assert.equal(genPack.length, 1);
    assert.equal(Number(genPack[0].pack_size_in_base_units), 24);
    const genKey = (await db.query(`SELECT default_purchase_unit_key FROM public.inventory_items WHERE id = $1`, [ids.genuineSecId])).rows[0].default_purchase_unit_key;
    assert.equal(genKey, `pkg:${genPack[0].id}`);

    // 4. Verify RPC Execute Privileges Lockdown
    const privs = (await db.query(`
      SELECT proname,
             has_function_privilege('anon', oid, 'EXECUTE') AS anon_exec,
             has_function_privilege('authenticated', oid, 'EXECUTE') AS auth_exec,
             has_function_privilege('service_role', oid, 'EXECUTE') AS srv_exec
      FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace
        AND proname IN (
          'fn_admin_get_count_active_balances',
          'fn_admin_update_item_inline_in_count',
          'fn_admin_manage_packaging_unit'
        )
    `)).rows;
    assert.equal(privs.length, 3);
    for (const p of privs) {
      assert.equal(p.anon_exec, false, `${p.proname} must block anon`);
      assert.equal(p.auth_exec, false, `${p.proname} must block authenticated`);
      assert.equal(p.srv_exec, true, `${p.proname} must grant service_role`);
    }

    // 5. Verify fn_admin_get_count_active_balances (excludes 2027-01-01 purchase!)
    const balRes = (await db.query(`SELECT public.fn_admin_get_count_active_balances($1) AS b`, [decCntId])).rows[0].b.balances;
    assert.equal(Number(balRes[ids.teaId].opening), 500);
    assert.equal(Number(balRes[ids.teaId].purchased), 200, '2027-01-01 purchase of 999 MUST be excluded!');
    assert.equal(Number(balRes[ids.teaId].expected), 700);
    assert.equal(balRes[ids.teaId].has_balance, true);
    assert.equal(balRes[ids.teaId].has_history, true);

    assert.equal(balRes[ids.histOnlyId].has_balance, false);
    assert.equal(balRes[ids.histOnlyId].has_history, true, 'Prior-month item must still lock Base Unit');

    assert.equal(balRes[ids.almizolId].has_balance, false);
    assert.equal(balRes[ids.almizolId].has_history, false);

    // 6. Verify fn_admin_update_item_inline_in_count
    const actorId = '00000000-0000-0000-0000-000000000001';

    // Blocks Base Unit change on historical item
    await assert.rejects(
      () => db.query(`SELECT public.fn_admin_update_item_inline_in_count($1, $2, $3::jsonb, $4)`, [
        ids.teaId, decCntId, JSON.stringify({ unit_id: units.kg }), actorId,
      ]),
      /UNIT_LOCKED_HAS_HISTORY/
    );

    // Blocks duplicate active sibling brand in same group
    await assert.rejects(
      () => db.query(`SELECT public.fn_admin_update_item_inline_in_count($1, $2, $3::jsonb, $4)`, [
        ids.sibBId, decCntId, JSON.stringify({ brand_name: 'mdh' }), actorId,
      ]),
      /EXISTING_SIBLING_BRAND/
    );

    // Blocks Base Unit change when item already has counted value in draft
    await db.query(`UPDATE public.inventory_counts SET closing_totals = jsonb_build_object($1::text, '5') WHERE id = $2`, [ids.almizolId, decCntId]);
    await assert.rejects(
      () => db.query(`SELECT public.fn_admin_update_item_inline_in_count($1, $2, $3::jsonb, $4)`, [
        ids.almizolId, decCntId, JSON.stringify({ unit_id: units.btl }), actorId,
      ]),
      /ITEM_COUNTED_CLEAR_FIRST/
    );

    // Clear draft count -> allows changing Almizol-WS ml -> btl, deactivates old ml pack, creates new group, updates closing_scope
    await db.query(`UPDATE public.inventory_counts SET closing_totals = '{}'::jsonb WHERE id = $1`, [decCntId]);
    const editRes = (await db.query(`SELECT public.fn_admin_update_item_inline_in_count($1, $2, $3::jsonb, $4) AS r`, [
      ids.almizolId, decCntId, JSON.stringify({
        unit_id: units.btl,
        new_group_name: 'Camel Wound Spray',
        accounting_classification: 'Camel',
      }), actorId,
    ])).rows[0].r;
    assert.equal(editRes.deactivatedPackagingCount, 1);
    assert.equal(editRes.updatedScope[ids.almizolId], units.btl);

    // 7. Verify fn_admin_manage_packaging_unit
    const added = (await db.query(`SELECT public.fn_admin_manage_packaging_unit('add', $1, NULL, $2::jsonb, $3) AS r`, [
      ids.teaId, JSON.stringify({ pack_unit_name: 'jar', pack_size_in_base_units: 500, is_default: false }), actorId,
    ])).rows[0].r;
    assert.equal(added.mode, 'added');
    const jarId = added.packagingId;

    // Reject duplicate
    await assert.rejects(
      () => db.query(`SELECT public.fn_admin_manage_packaging_unit('add', $1, NULL, $2::jsonb, $3)`, [
        ids.teaId, JSON.stringify({ pack_unit_name: 'Jar', pack_size_in_base_units: 500 }), actorId,
      ]),
      /DUPLICATE_PACKAGING_UNIT/
    );

    // Hard-delete unused jar
    const delUnused = (await db.query(`SELECT public.fn_admin_manage_packaging_unit('delete', $1, $2, '{}'::jsonb, $3) AS r`, [
      ids.teaId, jarId, actorId,
    ])).rows[0].r;
    assert.equal(delUnused.mode, 'deleted');

    // Add bill-linked pack -> blocks resize & soft-deactivates on delete
    const linked = (await db.query(`SELECT public.fn_admin_manage_packaging_unit('add', $1, NULL, $2::jsonb, $3) AS r`, [
      ids.teaId, JSON.stringify({ pack_unit_name: 'pkt', pack_size_in_base_units: 250, pack_unit_id: units.btl, is_default: true }), actorId,
    ])).rows[0].r;

    // Apply additive migration 20270102040000 and verify rename clears pack_unit_id & is_default:false clears default_purchase_unit_key
    const fixSql = fs.readFileSync(path.resolve('supabase/migrations/20270102040000_fix_packaging_default_clear.sql'), 'utf8');
    await db.exec(fixSql);
    await db.exec(fixSql); // idempotent double-run
    await db.query(`SELECT public.fn_admin_manage_packaging_unit('update', $1, $2, $3::jsonb, $4)`, [
      ids.teaId, linked.packagingId, JSON.stringify({ pack_unit_name: 'pouch', is_default: false }), actorId,
    ]);
    const renamedPack = (await db.query(`SELECT pack_unit_name, pack_unit_id, is_default FROM public.item_packaging_units WHERE id = $1`, [linked.packagingId])).rows[0];
    assert.equal(renamedPack.pack_unit_name, 'pouch');
    assert.equal(renamedPack.pack_unit_id, null, 'Renaming pack_unit_name must clear stale pack_unit_id');
    assert.equal(renamedPack.is_default, false);
    const clearedDefKey = (await db.query(`SELECT default_purchase_unit_key FROM public.inventory_items WHERE id = $1`, [ids.teaId])).rows[0].default_purchase_unit_key;
    assert.equal(clearedDefKey, null, 'Unsetting is_default must clear dangling default_purchase_unit_key');

    const ph2 = (await db.query(`INSERT INTO public.purchase_headers (purchase_date,business_date,status,net_amount) VALUES ('2026-12-15','2026-12-15','approved',100) RETURNING id`)).rows[0].id;
    await db.query(`INSERT INTO public.purchase_lines (purchase_id,item_id,packaging_unit_id,quantity,total_amount) VALUES ($1,$2,$3,1,100)`, [ph2, ids.teaId, linked.packagingId]);

    await assert.rejects(
      () => db.query(`SELECT public.fn_admin_manage_packaging_unit('update', $1, $2, $3::jsonb, $4)`, [
        ids.teaId, linked.packagingId, JSON.stringify({ pack_size_in_base_units: 300 }), actorId,
      ]),
      /PACKAGING_IN_USE_CANNOT_RESIZE/
    );
    const delLinked = (await db.query(`SELECT public.fn_admin_manage_packaging_unit('delete', $1, $2, '{}'::jsonb, $3) AS r`, [
      ids.teaId, linked.packagingId, actorId,
    ])).rows[0].r;
    assert.equal(delLinked.mode, 'deactivated');

    // 8. Verify get_month_end_summary (12 buckets, zero double-counting, Mineral Water Economics intact)
    const summary = (await db.query(`SELECT public.get_month_end_summary('2026-12') AS s`)).rows[0].s;
    const sumCats = summary.purchases_by_category.reduce((acc, c) => acc + Number(c.total), 0);
    assert.equal(Math.round(sumCats * 100) / 100, Number(summary.kpis.total_purchases), 'Zero double-counting across 12 buckets');
    assert.equal(Number(summary.pnl.food_cost.grocery), 600);
    assert.equal(Number(summary.pnl.food_cost.beverages), 200);
    assert.equal(Number(summary.pnl.fuel_utilities.lpg), 300);
    assert.equal(Number(summary.mineral_water.sold_revenue), 400);
    assert.equal(Number(summary.mineral_water.purchased_value), 200);
  } finally {
    await db.close();
  }
});

test('countUnits deduplication, classifications helper, API guards, UI gating, and i18n checks', () => {
  // Classifications helper
  assert.equal(ACCOUNTING_CLASSIFICATIONS.length, 12);
  assert.equal(normalizeClassification('Gas'), 'Fuel');
  assert.equal(normalizeClassification('Koyla'), 'Fuel');
  assert.equal(normalizeClassification('Mineral Water'), 'Beverages');
  assert.equal(normalizeClassification('Other'), 'Others');
  assert.equal(normalizeClassification(null), 'Others');

  // countUnits deduplicates legacy secondary_unit_id when matching active pack exists
  const { countUnits } = loadTsModule('src/lib/inventory/count-units.ts');
  const units = [
    { id: 'u-ml', name: 'Milliliter', symbol: 'ml' },
    { id: 'u-btl', name: 'Bottle', symbol: 'btl' },
  ];
  const item = {
    id: 'i-alm', name: 'Almizol-WS Spray', item_code: 'CAM-004',
    unit_id: 'u-ml', group_id: null,
    secondary_unit_id: 'u-btl', conversion_factor: 100,
  };
  const packs = [
    { id: 'p-1', inventory_item_id: 'i-alm', pack_unit_name: 'Bottle (100 ml)', pack_unit_id: 'u-btl', pack_size_in_base_units: 100 },
  ];
  const choices = countUnits(item, units, packs, [], 'en');
  assert.equal(choices.length, 2, 'Must show ONLY ml and btl (100 ml), never duplicate btl!');
  assert.equal(choices[0].id, 'u-ml');
  assert.equal(choices[1].id, 'p-1');

  // pg-safeupdate static guard on both migrations
  for (const migPath of [
    MIGRATION_PATH,
    path.resolve('supabase/migrations/20270102040000_fix_packaging_default_clear.sql'),
  ]) {
    const sql = fs.readFileSync(migPath, 'utf8').replace(/--.*$/gm, '');
    for (const stmt of sql.match(/\bUPDATE\s+(?:public\.)?\w+\s+SET\b[\s\S]*?;/gi) || []) {
      assert.match(stmt, /\bWHERE\b/i, `UPDATE missing WHERE in ${migPath}: ${stmt.slice(0, 80)}`);
    }
    for (const stmt of sql.match(/\bDELETE\s+FROM\s+(?:public\.)?\w+[\s\S]*?;/gi) || []) {
      assert.match(stmt, /\bWHERE\b/i, `DELETE missing WHERE in ${migPath}: ${stmt.slice(0, 80)}`);
    }
  }

  // All 4 API routes enforce verifyAdminCaller
  for (const route of [
    'src/app/api/inventory/count/inline-brand/route.ts',
    'src/app/api/inventory/count/admin-balances/route.ts',
    'src/app/api/inventory/count/admin-item-edit/route.ts',
    'src/app/api/inventory/count/admin-packaging/route.ts',
  ]) {
    const src = readText(route);
    assert.match(src, /verifyAdminCaller/, `${route} must enforce verifyAdminCaller`);
  }

  // MonthEndCount.tsx checks
  const ui = readText('src/components/inventory/MonthEndCount.tsx');
  assert.doesNotMatch(ui, /<select\b/i, 'No native <select> in MonthEndCount');
  assert.doesNotMatch(ui, /genericOnlyFilter\s*\?\s*'border-amber-500/, 'Duplicate Generic only chip must be removed');
  assert.match(ui, /isAdmin && hasBalanceRemainingCount > 0/);
  assert.match(ui, /isAdmin && genericItemsInScope\.length > 0/);
  assert.match(ui, /if \(!isAdmin \|\| !draft\?\.id\)/);

  // Drawer checks
  const drawer = readText('src/components/inventory/CountInlineItemEditorDrawer.tsx');
  assert.doesNotMatch(drawer, /<select\b/i, 'No native <select> in CountInlineItemEditorDrawer');
  assert.match(drawer, /useModalKeyboard/);
  assert.match(drawer, /disabled=\{hasHistory\}/);

  // Zero Devanagari numerals in new HI keys
  const hiInv = JSON.parse(readText('src/locales/hi/inventory.json'));
  for (const val of Object.values(hiInv.closing.editor)) {
    assert.doesNotMatch(String(val), /[\u0966-\u096F]/, `Devanagari digit found in HI editor key: ${val}`);
  }
  for (const val of Object.values(hiInv.modal.classifications)) {
    assert.doesNotMatch(String(val), /[\u0966-\u096F]/, `Devanagari digit found in HI classification: ${val}`);
  }

  // MonthEndSummaryView.tsx P&L reconciliation: Beverages & Ice Cream are standalone rows outside Food Cost accordion
  const summaryView = readText('src/components/reports/MonthEndSummaryView.tsx');
  assert.match(summaryView, /openPnlGroups\.has\('beverages'\)/);
  assert.match(summaryView, /openPnlGroups\.has\('ice_cream'\)/);
  assert.match(summaryView, /data\.pnl\.food_cost\.calculated \?\? data\.pnl\.food_cost\.total_purchases/);
  assert.match(drawer, /renamed \? \{ pack_unit_id: null \} : \{\}/);
  assert.match(drawer, /currentCat\.inventory_class !== nextClass/);

  // Closing Excel Export Column 6 width fits 'Packaging & Disposables' (23 chars)
  const excelSrc = readText('src/lib/inventory/closing-excel-export.ts');
  assert.match(excelSrc, /7,\s*15,\s*34,\s*15,\s*22,\s*24,/);
});
