import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { WORKSPACE_ROOT } from './helpers/env.mjs';

const MIGRATIONS_DIR = path.join(WORKSPACE_ROOT, 'supabase/migrations');
const readMigration = (name) => fs.readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8');

function extractFunction(sql, signaturePrefix, endMarker = '$function$;') {
  const escaped = signaturePrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+${escaped}`, 'i');
  const match = re.exec(sql);
  if (!match) throw new Error(`Function ${signaturePrefix} not found`);
  const idx = match.index;
  const endIdx = sql.indexOf(endMarker, idx);
  if (endIdx < 0) throw new Error(`End marker ${endMarker} not found for ${signaturePrefix}`);
  return sql.slice(idx, endIdx + endMarker.length);
}

async function createPgliteInventoryFixture() {
  const db = new PGlite();
  const adminUserId = randomUUID();
  const adminRoleId = randomUUID();
  const locStoreId = 'a89335e9-01b4-4edd-bee5-a894053d798d';
  const locBarId = randomUUID();
  const unitKgId = randomUUID();
  const unitGId = randomUUID();
  const unitLId = randomUUID();
  const unitMlId = randomUUID();
  const unitPktId = randomUUID();
  const unitPcsId = randomUUID();
  const catVegId = randomUUID();

  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;

    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
    LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;

    CREATE OR REPLACE FUNCTION public.has_permission(p_code text) RETURNS boolean
    LANGUAGE sql STABLE AS $$ SELECT true $$;

    CREATE TABLE public.roles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL UNIQUE
    );

    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      role_id uuid REFERENCES public.roles(id),
      is_active boolean NOT NULL DEFAULT true
    );

    CREATE TABLE public.units (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      symbol text NOT NULL,
      is_active boolean DEFAULT true
    );

    CREATE TABLE public.inventory_locations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      code text,
      name text NOT NULL,
      is_active boolean DEFAULT true
    );

    CREATE TABLE public.inventory_categories (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      name_hi text,
      inventory_class text
    );

    CREATE TABLE public.logical_ingredient_groups (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      group_code text NOT NULL,
      name text NOT NULL,
      name_hi text,
      category_id uuid REFERENCES public.inventory_categories(id),
      inventory_class text NOT NULL DEFAULT 'Food Raw Material',
      base_unit_id uuid NOT NULL REFERENCES public.units(id),
      is_active boolean NOT NULL DEFAULT true,
      last_valid_wac numeric DEFAULT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.inventory_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      item_code text,
      name text NOT NULL,
      name_hi text,
      category_id uuid REFERENCES public.inventory_categories(id),
      inventory_class text NOT NULL DEFAULT 'Food Raw Material',
      unit_id uuid REFERENCES public.units(id),
      secondary_unit_id uuid REFERENCES public.units(id),
      conversion_factor numeric DEFAULT 1,
      group_id uuid REFERENCES public.logical_ingredient_groups(id),
      current_stock numeric DEFAULT 0,
      current_weighted_average_cost numeric DEFAULT 0,
      is_costed boolean NOT NULL DEFAULT false,
      is_active boolean DEFAULT true,
      last_counted_at timestamptz,
      closing_unit_scale numeric NOT NULL DEFAULT 1,
      default_purchase_unit_key text,
      updated_at timestamptz DEFAULT now()
    );

    CREATE TABLE public.item_packaging_units (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      inventory_item_id uuid NOT NULL REFERENCES public.inventory_items(id),
      pack_unit_name text NOT NULL,
      pack_size_in_base_units numeric NOT NULL,
      is_default boolean DEFAULT false,
      is_active boolean DEFAULT true,
      updated_at timestamptz DEFAULT now()
    );

    CREATE TABLE public.yatra_ingredient_unit_conversions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      inventory_item_id uuid,
      ingredient_group_id uuid,
      from_unit text NOT NULL,
      to_unit text NOT NULL,
      multiplier numeric NOT NULL,
      is_verified boolean NOT NULL DEFAULT false,
      verified_at timestamptz
    );

    CREATE TABLE public.item_location_stocks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id uuid NOT NULL REFERENCES public.inventory_items(id),
      location_id uuid NOT NULL REFERENCES public.inventory_locations(id),
      quantity numeric NOT NULL DEFAULT 0 CHECK (quantity >= 0),
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      UNIQUE (item_id, location_id)
    );

    CREATE TABLE public.vendors (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      vendor_code text,
      name text NOT NULL,
      is_active boolean DEFAULT true
    );

    CREATE TABLE public.vendor_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      vendor_id uuid NOT NULL REFERENCES public.vendors(id),
      inventory_item_id uuid NOT NULL REFERENCES public.inventory_items(id),
      last_purchase_rate numeric,
      last_purchase_date date,
      is_preferred boolean DEFAULT false,
      UNIQUE (vendor_id, inventory_item_id)
    );

    CREATE TABLE public.purchase_headers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      purchase_number text NOT NULL UNIQUE,
      vendor_id uuid NOT NULL REFERENCES public.vendors(id),
      purchase_date date NOT NULL,
      business_date date NOT NULL,
      invoice_number text,
      total_amount numeric NOT NULL DEFAULT 0,
      discount_amount numeric DEFAULT 0,
      tax_amount numeric DEFAULT 0,
      net_amount numeric NOT NULL DEFAULT 0,
      conveyance_amount numeric NOT NULL DEFAULT 0,
      notes text,
      status text DEFAULT 'approved',
      cancelled_at timestamptz,
      cancelled_reason text,
      created_by uuid,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );

    CREATE TABLE public.purchase_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      purchase_id uuid NOT NULL REFERENCES public.purchase_headers(id) ON DELETE CASCADE,
      item_id uuid NOT NULL REFERENCES public.inventory_items(id),
      unit_id uuid REFERENCES public.units(id),
      quantity numeric NOT NULL,
      rate numeric NOT NULL,
      total_amount numeric NOT NULL,
      packaging_unit_id uuid,
      brand_name_snapshot text,
      pack_unit_snapshot text,
      pack_quantity numeric,
      pack_rate numeric,
      conversion_factor_snapshot numeric,
      sort_order integer NOT NULL DEFAULT 0
    );

    CREATE TABLE public.vendor_payment_allocations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      purchase_id uuid NOT NULL REFERENCES public.purchase_headers(id),
      amount_allocated numeric NOT NULL DEFAULT 0
    );

    CREATE TABLE public.purchase_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      status text NOT NULL DEFAULT 'approved',
      updated_at timestamptz DEFAULT now()
    );

    CREATE TABLE public.purchase_request_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      request_id uuid REFERENCES public.purchase_requests(id),
      item_id uuid,
      approval_status text,
      converted_purchase_id uuid,
      updated_at timestamptz DEFAULT now()
    );

    CREATE TABLE public.stock_movements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      business_date date NOT NULL,
      movement_date timestamptz NOT NULL DEFAULT now(),
      item_id uuid NOT NULL REFERENCES public.inventory_items(id),
      group_id uuid,
      movement_type text NOT NULL,
      quantity numeric NOT NULL,
      unit_cost numeric NOT NULL DEFAULT 0,
      total_value numeric NOT NULL DEFAULT 0,
      department_id uuid,
      responsible_person_id uuid,
      purpose text,
      reference_id uuid,
      reference_type text,
      notes text,
      created_by uuid,
      created_at timestamptz DEFAULT now(),
      source_location_id uuid,
      destination_location_id uuid
    );

    CREATE TABLE public.inventory_counts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      business_date date NOT NULL,
      count_type text DEFAULT 'Month-End Physical Verification',
      status text DEFAULT 'draft',
      approved_by uuid,
      approved_at timestamptz,
      notes text,
      created_by uuid,
      created_at timestamptz DEFAULT now(),
      closing_period date,
      closing_location uuid,
      closing_class text,
      closing_scope jsonb,
      closing_totals jsonb,
      closing_requests uuid[],
      closing_saved_at timestamptz,
      closing_snapshot jsonb,
      closing_measured_on date
    );

    CREATE UNIQUE INDEX inventory_month_end_scope ON public.inventory_counts
      (closing_period, closing_location, closing_class) NULLS NOT DISTINCT
      WHERE closing_period IS NOT NULL;

    CREATE TABLE public.inventory_count_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      count_id uuid NOT NULL REFERENCES public.inventory_counts(id) ON DELETE CASCADE,
      item_id uuid NOT NULL REFERENCES public.inventory_items(id),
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
    SELECT
      i.id AS item_id,
      i.item_code,
      i.name,
      i.unit_id,
      i.inventory_class,
      i.is_active,
      COALESCE(SUM(
        CASE
          WHEN sm.movement_type IN ('opening','purchase','return','adjustment_inc') THEN sm.quantity
          WHEN sm.movement_type IN ('count_adjustment','physical_count_adjustment') THEN sm.quantity
          WHEN sm.movement_type IN ('issue','sale','consumption','staff_food','wastage','spoilage','breakage','loss','adjustment_dec') THEN -sm.quantity
          ELSE 0
        END
      ), 0) AS current_quantity,
      i.current_weighted_average_cost AS wac_cost
    FROM public.inventory_items i
    LEFT JOIN public.stock_movements sm ON sm.item_id = i.id
    GROUP BY i.id, i.item_code, i.name, i.unit_id, i.inventory_class, i.is_active, i.current_weighted_average_cost;

    CREATE VIEW public.purchase_invoice_index AS
    SELECT ph.id, ph.purchase_number, ph.vendor_id, v.name AS vendor_name, ph.purchase_date,
           ph.invoice_number, ph.net_amount, ph.status
    FROM public.purchase_headers ph
    JOIN public.vendors v ON v.id = ph.vendor_id;

    CREATE OR REPLACE FUNCTION public.fn_get_unit_conversion_factor(p_from uuid, p_to uuid, p_item uuid DEFAULT NULL)
    RETURNS numeric LANGUAGE sql STABLE AS $$
      SELECT CASE
        WHEN p_from = p_to THEN 1.0
        ELSE COALESCE((
          SELECT CASE
            WHEN lower(f.symbol) = 'g' AND lower(t.symbol) = 'kg' THEN 0.001
            WHEN lower(f.symbol) = 'kg' AND lower(t.symbol) = 'g' THEN 1000.0
            WHEN lower(f.symbol) = 'ml' AND lower(t.symbol) = 'l' THEN 0.001
            WHEN lower(f.symbol) = 'l' AND lower(t.symbol) = 'ml' THEN 1000.0
            ELSE 1.0
          END
          FROM public.units f, public.units t
          WHERE f.id = p_from AND t.id = p_to
        ), 1.0)
      END
    $$;
  `);

  // Load prerequisite functions from existing migrations
  const wacSql = readMigration('20261116142000_wac_uncosted_opening_stock.sql');
  await db.exec(extractFunction(wacSql, 'public.execute_inventory_transaction', '$function$;'));

  const brandSql = readMigration('20261031120000_checkpoint2_1_hardening.sql');
  await db.exec(extractFunction(brandSql, 'public.sync_logical_group_last_valid_wac', '$$;'));
  await db.exec(extractFunction(brandSql, 'public.trg_fn_sync_logical_group_wac_deferred', 'SET search_path = public, pg_temp;'));
  await db.exec(`
    CREATE CONSTRAINT TRIGGER trg_sync_logical_group_wac_deferred
    AFTER INSERT OR UPDATE OF current_stock, current_weighted_average_cost, is_costed, group_id, is_active OR DELETE
    ON public.inventory_items
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION public.trg_fn_sync_logical_group_wac_deferred();
  `);

  const recVerSql = readMigration('20261124000000_phase1_inventory_abc_par_and_purchase_requests.sql');
  await db.exec(extractFunction(recVerSql, 'public.record_inventory_count_verification', '$$;'));

  const monthEndConsSql = readMigration('20261130120922_month_end_consumption.sql');
  await db.exec(extractFunction(monthEndConsSql, 'public.month_end_movements', '$$;'));
  await db.exec(extractFunction(monthEndConsSql, 'public.month_end_balances', '$$;'));
  await db.exec(extractFunction(monthEndConsSql, 'public.month_end_standard_factor', '$$;'));

  const closingFixSql = readMigration('20261206180000_fix_closing_edit_units_and_valuation.sql');
  await db.exec(extractFunction(closingFixSql, 'public.month_end_unit_factor', '$$;'));

  const saveBillSql = readMigration('20261130074347_purchase_catalogue_and_freight.sql');
  await db.exec(extractFunction(saveBillSql, 'public.save_purchase_bill', '$$;'));

  // Seed roles, admin user, units, locations, categories
  await db.query(`INSERT INTO public.roles (id, name) VALUES ($1, 'Admin')`, [adminRoleId]);
  await db.query(`INSERT INTO public.profiles (id, role_id, is_active) VALUES ($1, $2, true)`, [adminUserId, adminRoleId]);
  await db.query(
    `INSERT INTO public.units (id, name, symbol) VALUES
      ($1, 'Kilogram', 'kg'),
      ($2, 'Gram', 'g'),
      ($3, 'Litre', 'L'),
      ($4, 'Millilitre', 'ml'),
      ($5, 'Packet', 'pkt'),
      ($6, 'Pieces', 'pcs')`,
    [unitKgId, unitGId, unitLId, unitMlId, unitPktId, unitPcsId]
  );
  await db.query(
    `INSERT INTO public.inventory_locations (id, code, name, is_active) VALUES
      ($1, 'STORE', 'Central Store Room', true),
      ($2, 'BAR', 'Beverage Counter', true)`,
    [locStoreId, locBarId]
  );
  await db.query(`INSERT INTO public.inventory_categories (id, name, name_hi) VALUES ($1, 'Vegetables', 'सब्ज़ियाँ')`, [catVegId]);

  return {
    db,
    adminUserId,
    locStoreId,
    locBarId,
    unitKgId,
    unitGId,
    unitLId,
    unitMlId,
    unitPktId,
    unitPcsId,
    catVegId,
  };
}

test('PGlite (PG 17): Double-run idempotency of Migrations A & B + full closing-aware purchase & WAC scenarios', async (t) => {
  const ctx = await createPgliteInventoryFixture();
  const { db, adminUserId, locStoreId, locBarId, unitKgId, unitGId, unitPktId, unitPcsId, catVegId } = ctx;
  t.after(() => db.close());

  const migASql = readMigration('20261214120000_closing_aware_purchase_and_wac_fixes.sql');
  const migBSql = readMigration('20261214121000_repair_nov30_post_closing_drift.sql');

  // 1. Execute Migration A twice & Migration B twice (idempotency before seed)
  await db.exec(migASql);
  await db.exec(migASql);
  await db.exec(migBSql);
  await db.exec(migBSql);

  const vendorId = randomUUID();
  const vendor2Id = randomUUID();
  await db.query(`INSERT INTO public.vendors (id, vendor_code, name) VALUES ($1, 'V-01', 'Mandi Vendor'), ($2, 'V-02', 'Bakery Vendor')`, [vendorId, vendor2Id]);

  // -------------------------------------------------------------------------
  // Scenario A: Big Aloo (VEG-005) Closing-Aware Edit, Create & Cancel + Vendor Memory + Group WAC
  // -------------------------------------------------------------------------
  const alooGroupId = randomUUID();
  const alooId = randomUUID();
  await db.query(
    `INSERT INTO public.logical_ingredient_groups (id, group_code, name, category_id, base_unit_id)
     VALUES ($1, 'GRP-ALOO', 'Potato', $2, $3)`,
    [alooGroupId, catVegId, unitKgId]
  );
  await db.query(
    `INSERT INTO public.inventory_items (id, item_code, name, category_id, unit_id, group_id, current_stock, current_weighted_average_cost, is_costed)
     VALUES ($1, 'VEG-005', 'Big Aloo', $2, $3, $4, 0, 0, false)`,
    [alooId, catVegId, unitKgId, alooGroupId]
  );

  // Nov purchases: 50 + 50 + 51 + 5 + 2750 = 2906 kg, total ₹2,580 (first 4 = ₹1,930, 5th = ₹650)
  const novBills = [
    { id: randomUUID(), date: '2026-11-05', qty: 50, total: 600 },
    { id: randomUUID(), date: '2026-11-10', qty: 50, total: 600 },
    { id: randomUUID(), date: '2026-11-18', qty: 51, total: 650 },
    { id: randomUUID(), date: '2026-11-24', qty: 5, total: 80 },
    { id: randomUUID(), date: '2026-11-30', qty: 2750, total: 650 }, // PO with 2750 kg mistake
  ];
  for (const b of novBills) {
    await db.query(
      `SELECT public.save_purchase_bill($1, true, $2, $3::date, $4, null, $5::jsonb, 0, $6, '{}'::uuid[])`,
      [
        b.id,
        vendorId,
        b.date,
        'BILL-' + b.date,
        JSON.stringify([{ item_id: alooId, unit_id: unitKgId, quantity: b.qty, rate: Number((b.total / b.qty).toFixed(6)), total_amount: b.total }]),
        adminUserId,
      ]
    );
  }

  // Finalize Nov 30 closing count (physical = 40 kg, expected = 2906 kg, variance = -2866 kg)
  const novCountId = randomUUID();
  const novScope = { [alooId]: unitKgId };
  const novSnapshot = [
    {
      item_id: alooId,
      sku: 'VEG-005',
      name: 'Big Aloo',
      symbol: 'kg',
      unit_id: unitKgId,
      scale: 1,
      opening: 0,
      expected: 2906,
      ledger_expected: 2906,
      physical: 40,
      entered: true,
      wac_cost: Number((2580 / 2906).toFixed(6)),
    },
  ];
  await db.query(
    `INSERT INTO public.inventory_counts (id, business_date, status, approved_at, closing_period, closing_location, closing_class, closing_scope, closing_totals, closing_snapshot)
     VALUES ($1, '2026-11-30', 'approved', '2026-12-05T10:25:00Z', '2026-11-01', $2, 'CONSUMABLES', $3::jsonb, $4::jsonb, $5::jsonb)`,
    [novCountId, locStoreId, JSON.stringify(novScope), JSON.stringify({ [alooId]: '40' }), JSON.stringify(novSnapshot)]
  );
  await db.query(
    `INSERT INTO public.inventory_count_items (count_id, item_id, expected_quantity, physical_quantity, variance_quantity, variance_value)
     VALUES ($1, $2, 2906, 40, -2866, -2544.31)`,
    [novCountId, alooId]
  );
  await db.query(
    `SELECT public.execute_inventory_transaction($1, '2026-11-30', 'count_adjustment', -2866, 0.887818, NULL, $2, NULL, NULL, 'Monthly Physical Verification', $3, 'inventory_counts', NULL, $4)`,
    [alooId, locStoreId, novCountId, adminUserId]
  );

  // Dec 3 purchase: 50 kg @ ₹12/kg = ₹600 -> live stock = 40 + 50 = 90 kg
  const decAlooBillId = randomUUID();
  await db.query(
    `SELECT public.save_purchase_bill($1, true, $2, '2026-12-03'::date, 'DEC-01', null, $3::jsonb, 0, $4, '{}'::uuid[])`,
    [
      decAlooBillId,
      vendorId,
      JSON.stringify([{ item_id: alooId, unit_id: unitKgId, quantity: 50, rate: 12, total_amount: 600 }]),
      adminUserId,
    ]
  );

  let alooLoc = (await db.query(`SELECT quantity FROM public.item_location_stocks WHERE item_id = $1 AND location_id = $2`, [alooId, locStoreId])).rows[0];
  assert.equal(Number(alooLoc.quantity), 90, 'Pre-edit live stock must be 90 kg');

  // Edit 5th Nov bill (dated 2026-11-30): 2750 kg -> 55 kg (₹650)
  await db.query(
    `SELECT public.edit_purchase_invoice($1, $2, '2026-11-30'::date, 'BILL-2026-11-30', 'Corrected Bag to kg', $3::jsonb, $4)`,
    [
      novBills[4].id,
      vendorId,
      JSON.stringify([{ item_id: alooId, unit_id: unitKgId, quantity: 55, rate: Number((650 / 55).toFixed(6)), total_amount: 650 }]),
      adminUserId,
    ]
  );

  alooLoc = (await db.query(`SELECT quantity FROM public.item_location_stocks WHERE item_id = $1 AND location_id = $2`, [alooId, locStoreId])).rows[0];
  assert.equal(Number(alooLoc.quantity), 90, 'Live stock MUST stay 90 kg after pre-closing edit');

  const alooIci = (await db.query(`SELECT expected_quantity, physical_quantity, variance_quantity FROM public.inventory_count_items WHERE count_id = $1 AND item_id = $2`, [novCountId, alooId])).rows[0];
  assert.equal(Number(alooIci.expected_quantity), 211, 'Nov expected must update to 211 kg');
  assert.equal(Number(alooIci.physical_quantity), 40, 'Nov physical must remain 40 kg');
  assert.equal(Number(alooIci.variance_quantity), -171, 'Nov variance must update to -171 kg');

  const alooCountAdj = (await db.query(`SELECT quantity FROM public.stock_movements WHERE reference_id = $1 AND item_id = $2 AND movement_type = 'count_adjustment'`, [novCountId, alooId])).rows[0];
  assert.equal(Number(alooCountAdj.quantity), -171, 'Nov count_adjustment must update to -171 kg');

  const alooItem = (await db.query(`SELECT current_stock, current_weighted_average_cost FROM public.inventory_items WHERE id = $1`, [alooId])).rows[0];
  assert.equal(Number(alooItem.current_stock), 90);
  const wacAfterEdit = Number(alooItem.current_weighted_average_cost);
  assert.ok(Math.abs(wacAfterEdit - 12.101106) < 0.002, `WAC should be ~₹12.101/kg, got ${wacAfterEdit}`);

  const alooGroup = (await db.query(`SELECT last_valid_wac FROM public.logical_ingredient_groups WHERE id = $1`, [alooGroupId])).rows[0];
  assert.ok(Math.abs(Number(alooGroup.last_valid_wac) - wacAfterEdit) < 0.0001, 'logical_ingredient_groups.last_valid_wac must sync');

  const alooSnap = (await db.query(`SELECT closing_snapshot FROM public.inventory_counts WHERE id = $1`, [novCountId])).rows[0].closing_snapshot[0];
  assert.equal(Number(alooSnap.expected), 211);
  assert.equal(Number(alooSnap.ledger_expected), 211);
  assert.equal(Number(alooSnap.physical), 40);
  assert.ok(Math.abs(Number(alooSnap.wac_cost) - wacAfterEdit) < 0.0001);

  const vendorMem = (await db.query(`SELECT last_purchase_rate, last_purchase_date::text FROM public.vendor_items WHERE vendor_id = $1 AND inventory_item_id = $2`, [vendorId, alooId])).rows[0];
  assert.equal(vendorMem.last_purchase_date, '2026-12-03', 'Newer Dec 3 vendor_items.last_purchase_date must NOT be overwritten by Nov 30 edit');
  assert.equal(Number(vendorMem.last_purchase_rate), 12, 'Newer Dec 3 vendor_items.last_purchase_rate must stay ₹12/kg');

  // Backdated pre-closing purchase CREATION reconciles against Nov closing without altering Dec live stock (90 kg)
  const backdatedNovId = randomUUID();
  await db.query(
    `SELECT public.save_purchase_bill($1, true, $2, '2026-11-28'::date, 'BACK-NOV', null, $3::jsonb, 0, $4, '{}'::uuid[])`,
    [
      backdatedNovId,
      vendorId,
      JSON.stringify([{ item_id: alooId, unit_id: unitKgId, quantity: 10, rate: 10, total_amount: 100 }]),
      adminUserId,
    ]
  );
  alooLoc = (await db.query(`SELECT quantity FROM public.item_location_stocks WHERE item_id = $1 AND location_id = $2`, [alooId, locStoreId])).rows[0];
  assert.equal(Number(alooLoc.quantity), 90, 'Backdated Nov creation must NOT change post-closing live stock');
  const alooIciAfterBackdate = (await db.query(`SELECT expected_quantity, variance_quantity FROM public.inventory_count_items WHERE count_id = $1 AND item_id = $2`, [novCountId, alooId])).rows[0];
  assert.equal(Number(alooIciAfterBackdate.expected_quantity), 221);
  assert.equal(Number(alooIciAfterBackdate.variance_quantity), -181);

  // Cancelling that backdated Nov bill restores expected=211, variance=-171, live stock stays 90 kg, Dec vendor memory preserved
  await db.query(`SELECT public.cancel_purchase_invoice($1, 'Wrong bill', $2)`, [backdatedNovId, adminUserId]);
  alooLoc = (await db.query(`SELECT quantity FROM public.item_location_stocks WHERE item_id = $1 AND location_id = $2`, [alooId, locStoreId])).rows[0];
  assert.equal(Number(alooLoc.quantity), 90, 'Historical Nov cancellation must NOT change post-closing live stock');
  const alooIciAfterCancel = (await db.query(`SELECT expected_quantity, variance_quantity FROM public.inventory_count_items WHERE count_id = $1 AND item_id = $2`, [novCountId, alooId])).rows[0];
  assert.equal(Number(alooIciAfterCancel.expected_quantity), 211);
  assert.equal(Number(alooIciAfterCancel.variance_quantity), -171);

  const vendorMemAfterCancel = (await db.query(`SELECT last_purchase_rate, last_purchase_date::text FROM public.vendor_items WHERE vendor_id = $1 AND inventory_item_id = $2`, [vendorId, alooId])).rows[0];
  assert.equal(vendorMemAfterCancel.last_purchase_date, '2026-12-03');
  assert.equal(Number(vendorMemAfterCancel.last_purchase_rate), 12);

  // -------------------------------------------------------------------------
  // Scenario B: Same-day Nov 30 WAC ordering & admin_edit_finalized_month_end_count WAC trigger
  // -------------------------------------------------------------------------
  // Even though novBills[4] (2026-11-30) was edited AFTER novCountId (2026-11-30 count_adjustment) was created,
  // recalculate_item_wac processed novBills[4] BEFORE Nov 30 count_adjustment (which yielded ~12.101106).
  // Now test admin_edit_finalized_month_end_count changing physical 40 kg -> 50 kg -> WAC must update!
  await db.query(
    `SELECT public.admin_edit_finalized_month_end_count($1, $2, 50, $3, $4)`,
    [novCountId, alooId, unitKgId, adminUserId]
  );
  const wacAfterAdminEdit = Number((await db.query(`SELECT current_weighted_average_cost FROM public.inventory_items WHERE id = $1`, [alooId])).rows[0].current_weighted_average_cost);
  // With 50 kg @ 12.227488 + 50 kg @ 12 = 12.113744
  assert.ok(Math.abs(wacAfterAdminEdit - 12.113744) < 0.002, `admin_edit_finalized_month_end_count must trigger WAC recalc (~12.1137), got ${wacAfterAdminEdit}`);
  // Restore physical back to 40 kg for clean state
  await db.query(
    `SELECT public.admin_edit_finalized_month_end_count($1, $2, 40, $3, $4)`,
    [novCountId, alooId, unitKgId, adminUserId]
  );

  // -------------------------------------------------------------------------
  // Scenario C: Date-crossing edits, location-mismatch edit, and Case B negative-stock rejection
  // -------------------------------------------------------------------------
  // C1. Post-closing negative-stock rejection (Case B): try to edit Dec 3 bill (50 kg) down to 5 kg? No, live stock is 90 kg,
  //     so simulate an item with 10 kg purchased Dec 3, 6 kg issued Dec 4 (4 kg live), then try to edit 10->2 or cancel!
  const caseBItemId = randomUUID();
  await db.query(
    `INSERT INTO public.inventory_items (id, item_code, name, category_id, unit_id, current_stock, current_weighted_average_cost, is_costed)
     VALUES ($1, 'TEST-CASEB', 'Case B Flour', $2, $3, 0, 0, false)`,
    [caseBItemId, catVegId, unitGId]
  );
  const decCaseBBillId = randomUUID();
  await db.query(
    `SELECT public.save_purchase_bill($1, true, $2, '2026-12-03'::date, 'CB-1', null, $3::jsonb, 0, $4, '{}'::uuid[])`,
    [
      decCaseBBillId,
      vendorId,
      JSON.stringify([{ item_id: caseBItemId, unit_id: unitGId, quantity: 10000, rate: 0.05, total_amount: 500 }]),
      adminUserId,
    ]
  );
  await db.query(
    `SELECT public.execute_inventory_transaction($1, '2026-12-04', 'issue', 6000, 0.05, $2, NULL, NULL, NULL, 'Issue', NULL, NULL, NULL, $3)`,
    [caseBItemId, locStoreId, adminUserId]
  );
  await assert.rejects(
    db.query(
      `SELECT public.edit_purchase_invoice($1, $2, '2026-12-03'::date, 'CB-1', null, $3::jsonb, $4)`,
      [decCaseBBillId, vendorId, JSON.stringify([{ item_id: caseBItemId, unit_id: unitGId, quantity: 2000, rate: 0.05, total_amount: 100 }]), adminUserId]
    ),
    /Insufficient stock.*kg/i
  );
  await assert.rejects(
    db.query(`SELECT public.cancel_purchase_invoice($1, 'Reject', $2)`, [decCaseBBillId, adminUserId]),
    /Insufficient stock.*kg/i
  );

  // C2. Date-crossing edit: Pre-closing (Nov 20) -> Post-closing (Dec 05), and back Post-closing -> Pre-closing
  const crossBillId = randomUUID();
  await db.query(
    `SELECT public.save_purchase_bill($1, true, $2, '2026-11-20'::date, 'CROSS-1', null, $3::jsonb, 0, $4, '{}'::uuid[])`,
    [
      crossBillId,
      vendorId,
      JSON.stringify([{ item_id: alooId, unit_id: unitKgId, quantity: 10, rate: 11, total_amount: 110 }]),
      adminUserId,
    ]
  );
  // Now Nov expected = 221, live = 90. Move crossBill from Nov 20 -> Dec 05!
  await db.query(
    `SELECT public.edit_purchase_invoice($1, $2, '2026-12-05'::date, 'CROSS-1', null, $3::jsonb, $4)`,
    [
      crossBillId,
      vendorId,
      JSON.stringify([{ item_id: alooId, unit_id: unitKgId, quantity: 10, rate: 11, total_amount: 110 }]),
      adminUserId,
    ]
  );
  alooLoc = (await db.query(`SELECT quantity FROM public.item_location_stocks WHERE item_id = $1 AND location_id = $2`, [alooId, locStoreId])).rows[0];
  assert.equal(Number(alooLoc.quantity), 100, 'Moving pre-closing bill to post-closing must add +10 to live stock (90 -> 100)');
  const alooAfterCrossOut = (await db.query(`SELECT expected_quantity, variance_quantity FROM public.inventory_count_items WHERE count_id = $1 AND item_id = $2`, [novCountId, alooId])).rows[0];
  assert.equal(Number(alooAfterCrossOut.expected_quantity), 211, 'Nov expected must drop back to 211');
  assert.equal(Number(alooAfterCrossOut.variance_quantity), -171);

  // Move it back from Dec 05 -> Nov 20!
  await db.query(
    `SELECT public.edit_purchase_invoice($1, $2, '2026-11-20'::date, 'CROSS-1', null, $3::jsonb, $4)`,
    [
      crossBillId,
      vendorId,
      JSON.stringify([{ item_id: alooId, unit_id: unitKgId, quantity: 10, rate: 11, total_amount: 110 }]),
      adminUserId,
    ]
  );
  alooLoc = (await db.query(`SELECT quantity FROM public.item_location_stocks WHERE item_id = $1 AND location_id = $2`, [alooId, locStoreId])).rows[0];
  assert.equal(Number(alooLoc.quantity), 90, 'Moving post-closing bill back to pre-closing must remove 10 from live stock (100 -> 90)');

  // C2b. Multiple purchase RPC calls inside the SAME transaction must not collide on temp tables
  await db.query('BEGIN');
  try {
    await db.query(
      `SELECT public.edit_purchase_invoice($1, $2, '2026-11-20'::date, 'CROSS-1', null, $3::jsonb, $4)`,
      [crossBillId, vendorId, JSON.stringify([{ item_id: alooId, unit_id: unitKgId, quantity: 12, rate: 11, total_amount: 132 }]), adminUserId]
    );
    await db.query(
      `SELECT public.edit_purchase_invoice($1, $2, '2026-11-20'::date, 'CROSS-1', null, $3::jsonb, $4)`,
      [crossBillId, vendorId, JSON.stringify([{ item_id: alooId, unit_id: unitKgId, quantity: 10, rate: 11, total_amount: 110 }]), adminUserId]
    );
    await db.query(`SELECT public.cancel_purchase_invoice($1, 'Cleanup crossBill in same tx', $2)`, [crossBillId, adminUserId]);
    await db.query(`SELECT public.delete_purchase_invoice($1, $2)`, [crossBillId, adminUserId]);
    await db.query('COMMIT');
  } catch (e) {
    await db.query('ROLLBACK');
    throw e;
  }

  // C3. Location-mismatch movement edit: old movement at locBarId (uncovered by Store closing), edited to locStoreId (covered by Nov closing)
  const locMisBillId = randomUUID();
  await db.query(
    `INSERT INTO public.purchase_headers (id, purchase_number, vendor_id, purchase_date, business_date, total_amount, net_amount, status)
     VALUES ($1, 'PO-LOCMIS', $2, '2026-11-15', '2026-11-15', 100, 100, 'approved')`,
    [locMisBillId, vendorId]
  );
  await db.query(
    `INSERT INTO public.purchase_lines (purchase_id, item_id, unit_id, quantity, rate, total_amount) VALUES ($1, $2, $3, 5, 20, 100)`,
    [locMisBillId, alooId, unitKgId]
  );
  await db.query(
    `SELECT public.execute_inventory_transaction($1, '2026-11-15', 'purchase', 5, 20, NULL, $2, NULL, NULL, 'Bar Receipt', $3, 'purchase_header', NULL, $4)`,
    [alooId, locBarId, locMisBillId, adminUserId]
  );
  // Edit PO-LOCMIS: moves destination to STORE (covered by Nov closing), removes from BAR (uncovered)
  await db.query(
    `SELECT public.edit_purchase_invoice($1, $2, '2026-11-15'::date, 'LOC-MIS', null, $3::jsonb, $4)`,
    [locMisBillId, vendorId, JSON.stringify([{ item_id: alooId, unit_id: unitKgId, quantity: 5, rate: 20, total_amount: 100 }]), adminUserId]
  );
  const barQty = Number((await db.query(`SELECT quantity FROM public.item_location_stocks WHERE item_id = $1 AND location_id = $2`, [alooId, locBarId])).rows[0].quantity);
  const storeQty = Number((await db.query(`SELECT quantity FROM public.item_location_stocks WHERE item_id = $1 AND location_id = $2`, [alooId, locStoreId])).rows[0].quantity);
  assert.equal(barQty, 0, 'Uncovered old location (BAR) must deduct 5 -> 0');
  assert.equal(storeQty, 90, 'Covered new location (STORE) live stock must remain 90');

  // -------------------------------------------------------------------------
  // Scenario D: White Bread (BAK-003) stale draft bug in month_end_count
  // -------------------------------------------------------------------------
  const breadId = randomUUID();
  await db.query(
    `INSERT INTO public.inventory_items (id, item_code, name, category_id, unit_id, current_stock, current_weighted_average_cost, is_costed)
     VALUES ($1, 'BAK-003', 'White Bread', $2, $3, 0, 0, false)`,
    [breadId, catVegId, unitPktId]
  );
  // Initial Nov 1 purchase: 4 pkt @ ₹75
  await db.query(
    `SELECT public.save_purchase_bill($1, true, $2, '2026-11-01'::date, 'BRD-1', null, $3::jsonb, 0, $4, '{}'::uuid[])`,
    [randomUUID(), vendor2Id, JSON.stringify([{ item_id: breadId, unit_id: unitPktId, quantity: 4, rate: 75, total_amount: 300 }]), adminUserId]
  );
  // Start Dec month-end draft for 2026-12? Wait: use locBarId for Nov 2026 count (since locStoreId already has novCountId for 2026-11!)
  // Wait: let's test on 2026-11 at locBarId!
  const rpc = async (action, args) => (await db.query('SELECT public.month_end_count($1, $2) AS res', [action, JSON.stringify(args)])).rows[0].res;
  // Seed initial 4 pkt at locBarId for breadId
  await db.query(`DELETE FROM public.stock_movements WHERE item_id = $1`, [breadId]);
  await db.query(`DELETE FROM public.item_location_stocks WHERE item_id = $1`, [breadId]);
  await db.query(
    `SELECT public.execute_inventory_transaction($1, '2026-11-01', 'purchase', 4, 75, NULL, $2, NULL, NULL, 'Initial Nov Bread', NULL, NULL, NULL, $3)`,
    [breadId, locBarId, adminUserId]
  );
  const draft = await rpc('start', { date: '2026-11-30', location: locBarId, class: 'CONSUMABLES' });
  await rpc('add', { id: draft.id, item: breadId, quantity: '0', factor: '1', request: randomUUID() });
  const staleReview = await rpc('review', { id: draft.id });

  // Late Nov +10 pkt added BEFORE approval (and Dec +3 pkt added!)
  await db.query(
    `SELECT public.execute_inventory_transaction($1, '2026-11-16', 'purchase', 10, 80, NULL, $2, NULL, NULL, 'Backdated Nov Bread', NULL, NULL, NULL, $3)`,
    [breadId, locBarId, adminUserId]
  );
  await db.query(
    `SELECT public.execute_inventory_transaction($1, '2026-12-03', 'purchase', 3, 85, NULL, $2, NULL, NULL, 'Dec Bread', NULL, NULL, NULL, $3)`,
    [breadId, locBarId, adminUserId]
  );
  // Stale stamp must be rejected!
  await assert.rejects(
    rpc('submit', { id: draft.id, stamp: staleReview.stamp, version: (await rpc('get', { id: draft.id })).version, request: randomUUID(), acknowledge_zero: true }),
    /count_changed/
  );
  // Fresh review sees live expected = 14 (4 + 10), excludes Dec +3!
  const freshReview = await rpc('review', { id: draft.id });
  await rpc('submit', { id: draft.id, stamp: freshReview.stamp, version: (await rpc('get', { id: draft.id })).version, request: randomUUID(), acknowledge_zero: true });

  const breadIci = (await db.query(`SELECT expected_quantity, physical_quantity, variance_quantity FROM public.inventory_count_items WHERE count_id = $1 AND item_id = $2`, [draft.id, breadId])).rows[0];
  assert.equal(Number(breadIci.expected_quantity), 14, 'Finalized expected must be 14 (4 + 10)');
  assert.equal(Number(breadIci.physical_quantity), 0, 'Storekeeper physical 0 preserved');
  assert.equal(Number(breadIci.variance_quantity), -14, 'Variance must be -14');
  const breadLoc = (await db.query(`SELECT quantity FROM public.item_location_stocks WHERE item_id = $1 AND location_id = $2`, [breadId, locBarId])).rows[0];
  assert.equal(Number(breadLoc.quantity), 3, 'Live stock after Dec +3 must be 3 pkt');

  // -------------------------------------------------------------------------
  // Scenario E: Migration B PGlite Repair (Protected 4 + Uncounted 2 + Multi-Archetype Drift)
  // -------------------------------------------------------------------------
  const repairCountId = 'fa0a8b56-7073-43f1-849e-c69a33fdca0f';
  // Replace novCountId with the canonical repairCountId on a fresh set of archetype items
  await db.query(`DELETE FROM public.inventory_counts WHERE id = $1`, [novCountId]);

  const dfs008Id = randomUUID(); // Peanut (protected physical = 600)
  const spm039Id = randomUUID(); // Pav Bhaji Masala (protected physical = 600)
  const dfs004Id = randomUUID(); // Kaju Tukada (protected physical = 250)
  const dfs001Id = randomUUID(); // Badam (protected physical = 400)
  const dis002Id = randomUUID(); // Scaled snapshot (scale=1, closing_unit_scale=50)
  const zeroId = randomUUID();   // Zero-stock item
  const multiLineId = randomUUID(); // Multi-line same item PO
  const uncounted1Id = randomUUID(); // ITM-438832-519
  const uncounted2Id = randomUUID(); // ITM-TIN-127223-534

  for (const [id, code, name, scale] of [
    [dfs008Id, 'DFS-008', 'Peanut', 1],
    [spm039Id, 'SPM-039', 'Pav Bhaji Masala', 1],
    [dfs004Id, 'DFS-004', 'Kaju Tukada (2 pcs)', 1],
    [dfs001Id, 'DFS-001', 'Badam', 1],
    [dis002Id, 'DIS-002', '7" Disposable Plates', 50],
    [zeroId, 'ZERO-001', 'Zero Item', 1],
    [multiLineId, 'ML-001', 'Multi Line Spice', 1],
    [uncounted1Id, 'ITM-438832-519', 'Vegetable Sauce', 1],
    [uncounted2Id, 'ITM-TIN-127223-534', 'Button Mushroom — Golden Crown', 1],
  ]) {
    await db.query(
      `INSERT INTO public.inventory_items (id, item_code, name, category_id, unit_id, closing_unit_scale, current_stock, current_weighted_average_cost, is_costed)
       VALUES ($1, $2, $3, $4, $5, $6, 0, 0, false)`,
      [id, code, name, catVegId, id === dis002Id ? unitPcsId : unitGId, scale]
    );
  }

  // Movements for DFS-008: Nov purchase 2000g, Dec purchase 2000g, physical=600g -> drifted live stock=4600g, stored expected=0
  const poDfs8Nov = randomUUID();
  await db.query(`INSERT INTO public.purchase_headers (id, purchase_number, vendor_id, purchase_date, business_date, total_amount, net_amount, status) VALUES ($1, 'PO-D8-N', $2, '2026-11-16', '2026-11-16', 350, 350, 'approved')`, [poDfs8Nov, vendorId]);
  await db.query(`INSERT INTO public.stock_movements (business_date, item_id, movement_type, quantity, unit_cost, total_value, destination_location_id, reference_id, reference_type) VALUES ('2026-11-16', $1, 'purchase', 2000, 0.175, 350, $2, $3, 'purchase_header')`, [dfs008Id, locStoreId, poDfs8Nov]);
  const poDfs8Dec = randomUUID();
  await db.query(`INSERT INTO public.purchase_headers (id, purchase_number, vendor_id, purchase_date, business_date, total_amount, net_amount, status) VALUES ($1, 'PO-D8-D', $2, '2026-12-03', '2026-12-03', 350, 350, 'approved')`, [poDfs8Dec, vendorId]);
  await db.query(`INSERT INTO public.stock_movements (business_date, item_id, movement_type, quantity, unit_cost, total_value, destination_location_id, reference_id, reference_type) VALUES ('2026-12-03', $1, 'purchase', 2000, 0.175, 350, $2, $3, 'purchase_header')`, [dfs008Id, locStoreId, poDfs8Dec]);
  await db.query(`INSERT INTO public.item_location_stocks (item_id, location_id, quantity) VALUES ($1, $2, 4600)`, [dfs008Id, locStoreId]);

  // Movements for DIS-002 (scaled): 4000 pcs purchase in Nov, physical=400 pcs, stale live=400
  const poDis = randomUUID();
  await db.query(`INSERT INTO public.purchase_headers (id, purchase_number, vendor_id, purchase_date, business_date, total_amount, net_amount, status) VALUES ($1, 'PO-DIS', $2, '2026-11-10', '2026-11-10', 8000, 8000, 'approved')`, [poDis, vendorId]);
  await db.query(`INSERT INTO public.stock_movements (business_date, item_id, movement_type, quantity, unit_cost, total_value, destination_location_id, reference_id, reference_type) VALUES ('2026-11-10', $1, 'purchase', 4000, 2, 8000, $2, $3, 'purchase_header')`, [dis002Id, locStoreId, poDis]);
  await db.query(`INSERT INTO public.item_location_stocks (item_id, location_id, quantity) VALUES ($1, $2, 400)`, [dis002Id, locStoreId]);

  // Multi-line same item PO (2 lines in same PO totaling 1500g) + duplicate count_adjustment rows
  const poMulti = randomUUID();
  await db.query(`INSERT INTO public.purchase_headers (id, purchase_number, vendor_id, purchase_date, business_date, total_amount, net_amount, status) VALUES ($1, 'PO-ML', $2, '2026-11-30', '2026-11-30', 300, 300, 'approved')`, [poMulti, vendorId]);
  await db.query(`INSERT INTO public.purchase_lines (purchase_id, item_id, unit_id, quantity, rate, total_amount) VALUES ($1, $2, $3, 1000, 0.2, 200), ($1, $2, $3, 500, 0.2, 100)`, [poMulti, multiLineId, unitGId]);
  await db.query(`INSERT INTO public.stock_movements (business_date, item_id, movement_type, quantity, unit_cost, total_value, destination_location_id, reference_id, reference_type) VALUES ('2026-11-30', $1, 'purchase', 1000, 0.2, 200, $2, $3, 'purchase_header'), ('2026-11-30', $1, 'purchase', 500, 0.2, 100, $2, $3, 'purchase_header')`, [multiLineId, locStoreId, poMulti]);
  await db.query(`INSERT INTO public.item_location_stocks (item_id, location_id, quantity) VALUES ($1, $2, 1800)`, [multiLineId, locStoreId]);

  // Uncounted items: untouched stock
  await db.query(`INSERT INTO public.item_location_stocks (item_id, location_id, quantity) VALUES ($1, $2, 1000), ($3, $2, 15600)`, [uncounted1Id, locStoreId, uncounted2Id]);

  // Seed repair count fa0a8b56-7073-43f1-849e-c69a33fdca0f
  const repairSnap = [
    { item_id: dfs008Id, sku: 'DFS-008', scale: 1, expected: 0, ledger_expected: 0, physical: 600, wac_cost: 0, custom_keep: 'preserved' },
    { item_id: spm039Id, sku: 'SPM-039', scale: 1, expected: 0, ledger_expected: 0, physical: 600, wac_cost: 0 },
    { item_id: dfs004Id, sku: 'DFS-004', scale: 1, expected: 0, ledger_expected: 0, physical: 250, wac_cost: 0 },
    { item_id: dfs001Id, sku: 'DFS-001', scale: 1, expected: 0, ledger_expected: 0, physical: 400, wac_cost: 0 },
    { item_id: dis002Id, sku: 'DIS-002', scale: 1, expected: 80, ledger_expected: 80, physical: 8, wac_cost: 100 },
    { item_id: zeroId, sku: 'ZERO-001', scale: 1, expected: 0, ledger_expected: 0, physical: 0, wac_cost: 0 },
    { item_id: multiLineId, sku: 'ML-001', scale: 1, expected: 0, ledger_expected: 0, physical: 300, wac_cost: 0 },
  ];
  await db.query(
    `INSERT INTO public.inventory_counts (id, business_date, status, approved_at, closing_period, closing_location, closing_class, closing_scope, closing_totals, closing_snapshot)
     VALUES ($1, '2026-11-30', 'approved', '2026-12-05T10:25:00Z', '2026-11-01', $2, 'CONSUMABLES', '{}'::jsonb, '{}'::jsonb, $3::jsonb)`,
    [repairCountId, locStoreId, JSON.stringify(repairSnap)]
  );
  await db.query(
    `INSERT INTO public.inventory_count_items (count_id, item_id, expected_quantity, physical_quantity, variance_quantity, variance_value) VALUES
      ($1, $2, 0, 600, 600, 0),
      ($1, $3, 0, 600, 600, 0),
      ($1, $4, 0, 250, 250, 0),
      ($1, $5, 0, 400, 400, 0),
      ($1, $6, 4000, 400, -3600, -7200),
      ($1, $7, 0, 0, 0, 0),
      ($1, $8, 0, 300, 300, 0)`,
    [repairCountId, dfs008Id, spm039Id, dfs004Id, dfs001Id, dis002Id, zeroId, multiLineId]
  );
  // Seed duplicate count_adjustments on multiLineId
  await db.query(
    `INSERT INTO public.stock_movements (business_date, item_id, movement_type, quantity, unit_cost, total_value, destination_location_id, reference_id, reference_type) VALUES
      ('2026-11-30', $1, 'count_adjustment', 150, 0, 0, $2, $3, 'inventory_counts'),
      ('2026-11-30', $1, 'count_adjustment', 150, 0, 0, $2, $3, 'inventory_counts')`,
    [multiLineId, locStoreId, repairCountId]
  );

  // Execute Migration B (Repair)
  await db.exec(migBSql);

  // Verify DFS-008 repaired & physical preserved
  const dfs8After = (await db.query(`SELECT expected_quantity, physical_quantity, variance_quantity FROM public.inventory_count_items WHERE count_id = $1 AND item_id = $2`, [repairCountId, dfs008Id])).rows[0];
  assert.equal(Number(dfs8After.physical_quantity), 600, 'DFS-008 protected physical count 600 preserved');
  assert.equal(Number(dfs8After.expected_quantity), 2000);
  assert.equal(Number(dfs8After.variance_quantity), -1400);
  const dfs8Loc = Number((await db.query(`SELECT quantity FROM public.item_location_stocks WHERE item_id = $1 AND location_id = $2`, [dfs008Id, locStoreId])).rows[0].quantity);
  assert.equal(dfs8Loc, 2600, 'DFS-008 live stock repaired from 4600 -> 2600');

  // Verify protected physical counts for SPM-039, DFS-004, DFS-001
  const protectedPhys = (await db.query(`SELECT ii.item_code, ici.physical_quantity FROM public.inventory_count_items ici JOIN public.inventory_items ii ON ii.id = ici.item_id WHERE ici.count_id = $1 AND ii.item_code IN ('DFS-008','SPM-039','DFS-004','DFS-001') ORDER BY ii.item_code`, [repairCountId])).rows;
  assert.deepEqual(
    protectedPhys.map((r) => [r.item_code, Number(r.physical_quantity)]),
    [['DFS-001', 400], ['DFS-004', 250], ['DFS-008', 600], ['SPM-039', 600]]
  );

  // Verify DIS-002 snapshot scale preserved (expected=80, wac_cost=100)
  const repairedSnap = (await db.query(`SELECT closing_snapshot FROM public.inventory_counts WHERE id = $1`, [repairCountId])).rows[0].closing_snapshot;
  const disSnap = repairedSnap.find((x) => x.sku === 'DIS-002');
  assert.equal(Number(disSnap.expected), 80);
  assert.equal(Number(disSnap.wac_cost), 100);
  const dfs8Snap = repairedSnap.find((x) => x.sku === 'DFS-008');
  assert.equal(dfs8Snap.custom_keep, 'preserved', 'Unrelated JSON keys in closing_snapshot must be preserved');

  // Verify duplicate count_adjustment removed on multiLineId
  const mlMovs = (await db.query(`SELECT quantity FROM public.stock_movements WHERE reference_id = $1 AND item_id = $2 AND movement_type = 'count_adjustment'`, [repairCountId, multiLineId])).rows;
  assert.equal(mlMovs.length, 1);
  assert.equal(Number(mlMovs[0].quantity), -1200);

  // Verify uncounted items untouched
  const uncLocs = (await db.query(`SELECT ii.item_code, ils.quantity FROM public.item_location_stocks ils JOIN public.inventory_items ii ON ii.id = ils.item_id WHERE ii.id IN ($1, $2) ORDER BY ii.item_code`, [uncounted1Id, uncounted2Id])).rows;
  assert.deepEqual(uncLocs.map((r) => [r.item_code, Number(r.quantity)]), [['ITM-438832-519', 1000], ['ITM-TIN-127223-534', 15600]]);

  // Second run of Migration B must be a pure no-op (no new audit_logs)
  const auditCountBefore = Number((await db.query(`SELECT COUNT(*) AS c FROM public.audit_logs`)).rows[0].c);
  await db.exec(migBSql);
  const auditCountAfter = Number((await db.query(`SELECT COUNT(*) AS c FROM public.audit_logs`)).rows[0].c);
  assert.equal(auditCountAfter, auditCountBefore, 'Second execution of Migration B must be a 100% no-op');
});

test('Job E UI & API contract: All anomaly/median pills are accessible clickable buttons with EN/HI aria-label and URL hydration', () => {
  const filesToCheck = [
    'src/components/purchases/PurchaseDetails.tsx',
    'src/components/purchases/PurchaseInvoicesView.tsx',
    'src/components/inventory/MonthEndCount.tsx',
    'src/app/finance/vendors/[id]/page.tsx',
    'src/app/inventory/[id]/page.tsx',
  ];

  for (const rel of filesToCheck) {
    const content = fs.readFileSync(path.join(WORKSPACE_ROOT, rel), 'utf8');
    assert.ok(content.includes("t('purchases.invoices.viewItemHistory')"), `${rel} must use EN/HI i18n viewItemHistory label`);
    assert.ok(content.includes('e.stopPropagation()'), `${rel} anomaly pill must call e.stopPropagation()`);
  }

  const invView = fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/components/purchases/PurchaseInvoicesView.tsx'), 'utf8');
  assert.ok(invView.includes('initialItemId'), 'PurchaseInvoicesView must support initialItemId hydration');
  assert.ok(invView.includes('setAnomaliesOnly(false)'), 'openItemHistory must turn off Anomalies Only');
  assert.ok(invView.includes('scrollIntoView'), 'PurchaseInvoicesView must smoothly scroll to Item Purchase History card');
  assert.ok(invView.includes('onClearItemIdUrl'), 'PurchaseInvoicesView must clear itemId from URL on Reset');

  const purchasesPage = fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/app/finance/purchases/page.tsx'), 'utf8');
  assert.ok(purchasesPage.includes("searchParams.get('itemId')"), 'purchases/page.tsx must read itemId search param');
  assert.ok(purchasesPage.includes("params.delete('itemId')"), 'purchases/page.tsx must delete itemId on Reset');

  const enPur = JSON.parse(fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/locales/en/purchases.json'), 'utf8'));
  const hiPur = JSON.parse(fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/locales/hi/purchases.json'), 'utf8'));
  assert.ok(enPur.invoices.viewItemHistory, 'EN viewItemHistory translation required');
  assert.ok(hiPur.invoices.viewItemHistory, 'HI viewItemHistory translation required');
});

function assertZeroUnqualifiedWrites(sql, label) {
  const stripped = sql
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/'(?:''|[^'])*'/g, "''");

  for (const rawStmt of stripped.split(';')) {
    const stmt = rawStmt.trim();
    if (!stmt) continue;
    // Ignore ON CONFLICT ... DO UPDATE SET (subclause of INSERT) and FOR UPDATE clauses
    if (/^\s*INSERT\b/i.test(stmt)) continue;
    const m = stmt.match(/^(?:[\s\S]*?\bBEGIN\b[\s\S]*?)?\b(UPDATE\s+[a-zA-Z0-9_."]+(?:\s+[a-zA-Z_][a-zA-Z0-9_]*)?\s+SET\b[\s\S]*|DELETE\s+FROM\s+[a-zA-Z0-9_."]+[\s\S]*)$/i);
    if (!m) continue;
    const tail = m[1];
    if (!/\bWHERE\b/i.test(tail)) {
      assert.fail(`${label} contains unqualified UPDATE/DELETE without WHERE: ${tail.replace(/\s+/g, ' ').slice(0, 180)}`);
    }
  }
}

test('Static pg-safeupdate guard: follow-up migrations contain zero unqualified UPDATE/DELETE statements', () => {
  const migSafe = readMigration('20261215193000_fix_safeupdate_where_clauses.sql');
  const migMushroom = readMigration('20261215194000_merge_button_mushroom_golden_crown.sql');

  assertZeroUnqualifiedWrites(migSafe, '20261215193000_fix_safeupdate_where_clauses.sql');
  assertZeroUnqualifiedWrites(migMushroom, '20261215194000_merge_button_mushroom_golden_crown.sql');

  // Verify the 3 temp-table updates explicitly include WHERE TRUE
  assert.match(migSafe, /UPDATE tmp_edit_sides s[\s\S]*?\bWHERE TRUE;/);
  assert.match(migSafe, /UPDATE tmp_cancel_req t[\s\S]*?\bWHERE TRUE;/);
  assert.match(migSafe, /UPDATE tmp_del_loc_req t[\s\S]*?\bWHERE TRUE;/);

  // Also verify effective functions across 20261214120000 after 20261215193000 overrides
  const migA = readMigration('20261214120000_closing_aware_purchase_and_wac_fixes.sql');
  for (const fnSig of [
    'public.recalculate_item_wac',
    'public.recompute_vendor_item_memory',
    'public.reconcile_closing_count_item',
    'public.month_end_count',
    'public.admin_edit_finalized_month_end_count',
  ]) {
    const marker = fnSig.includes('month_end_count') ? '$function$;' : '$$;';
    let body;
    try {
      body = extractFunction(migA, fnSig, marker);
    } catch {
      body = extractFunction(migA, fnSig, '$function$;');
    }
    assertZeroUnqualifiedWrites(body, `20261214120000 -> ${fnSig}`);
  }
});

test('PGlite (PG 17): Pre-closing Item Swap (Chara -> Bhusa) + Button Mushroom consolidation idempotency', async (t) => {
  const ctx = await createPgliteInventoryFixture();
  const { db, adminUserId, locStoreId, unitKgId, unitGId, catVegId } = ctx;
  t.after(() => db.close());

  await db.query(`
    CREATE TABLE IF NOT EXISTS public.inventory_item_aliases (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id uuid NOT NULL REFERENCES public.inventory_items(id),
      group_id uuid,
      alias text NOT NULL,
      normalized_alias text NOT NULL,
      alias_type text,
      notes text,
      UNIQUE (item_id, normalized_alias)
    );
  `);

  const migASql = readMigration('20261214120000_closing_aware_purchase_and_wac_fixes.sql');
  const migSafeSql = readMigration('20261215193000_fix_safeupdate_where_clauses.sql');
  const migMushroomSql = readMigration('20261215194000_merge_button_mushroom_golden_crown.sql');

  await db.exec(migASql);
  await db.exec(migSafeSql);
  await db.exec(migSafeSql); // double-run idempotency

  const vendorId = randomUUID();
  await db.query(`INSERT INTO public.vendors (id, vendor_code, name) VALUES ($1, 'V-TEST', 'Mandi')`, [vendorId]);

  // 1. Pre-closing item swap scenario: PO on 30 Nov buying 13 kg Chara -> swapped to 13 kg Bhusa (₹200)
  const charaId = randomUUID();
  const bhusaId = randomUUID();
  await db.query(
    `INSERT INTO public.inventory_items (id, item_code, name, category_id, unit_id)
     VALUES ($1, 'CAM-001', 'Chara', $3, $4), ($2, 'CAM-002', 'Bhusa', $3, $4)`,
    [charaId, bhusaId, catVegId, unitKgId]
  );

  // Earlier open Chara purchase (20 kg @ 5 = 100) + 30 Nov bill (13 kg @ ~15.384615 = 200) + Dec Chara purchase (20 kg @ 5 = 100)
  const poCharaOld = randomUUID();
  const poSwapId = randomUUID();
  const poCharaDec = randomUUID();
  for (const bill of [
    { id: poCharaOld, date: '2026-11-20', qty: 20, total: 100 },
    { id: poSwapId, date: '2026-11-30', qty: 13, total: 200 },
    { id: poCharaDec, date: '2026-12-07', qty: 20, total: 100 },
  ]) {
    await db.query(
      `SELECT public.save_purchase_bill($1, true, $2, $3::date, null, null, $4::jsonb, 0, $5, '{}'::uuid[])`,
      [
        bill.id,
        vendorId,
        bill.date,
        JSON.stringify([{ item_id: charaId, unit_id: unitKgId, quantity: bill.qty, rate: Number((bill.total / bill.qty).toFixed(6)), total_amount: bill.total, pack_unit_snapshot: 'kg' }]),
        adminUserId,
      ]
    );
  }

  // Finalize 30 Nov closing count covering Chara (physical 25 kg)
  const novSwapCountId = randomUUID();
  await db.query(
    `INSERT INTO public.inventory_counts (id, business_date, status, closing_period, closing_location, closing_class, closing_scope, closing_totals, closing_snapshot, approved_by, approved_at)
     VALUES ($1, '2026-11-30', 'approved', '2026-11-01', $2, 'Food Raw Material', $3::jsonb, $4::jsonb, $5::jsonb, $6, now())`,
    [
      novSwapCountId,
      locStoreId,
      JSON.stringify({ [charaId]: unitKgId }),
      JSON.stringify({ [charaId]: '25' }),
      JSON.stringify([{ item_id: charaId, sku: 'CAM-001', opening: 0, expected: 33, physical: 25, scale: 1, entered: true, wac_cost: 9.090909 }]),
      adminUserId,
    ]
  );
  await db.query(
    `INSERT INTO public.inventory_count_items (count_id, item_id, expected_quantity, physical_quantity, variance_quantity, variance_value)
     VALUES ($1, $2, 33, 25, -8, -72.73)`,
    [novSwapCountId, charaId]
  );
  await db.query(
    `INSERT INTO public.stock_movements (business_date, item_id, movement_type, quantity, unit_cost, total_value, destination_location_id, reference_id, reference_type)
     VALUES ('2026-11-30', $1, 'count_adjustment', -8, 9.090909, 72.73, $2, $3, 'inventory_counts')`,
    [charaId, locStoreId, novSwapCountId]
  );
  // Set Chara live stock to 25 (closing) + 20 (Dec purchase) = 45
  await db.query(`UPDATE public.item_location_stocks SET quantity = 45 WHERE item_id = $1 AND location_id = $2`, [charaId, locStoreId]);

  // Swap 30 Nov bill: Chara 13 kg -> Bhusa 13 kg (₹200)
  await db.query(
    `SELECT public.edit_purchase_invoice($1, $2, '2026-11-30'::date, null, 'Swapped Chara to Bhusa', $3::jsonb, $4)`,
    [
      poSwapId,
      vendorId,
      JSON.stringify([{ item_id: bhusaId, quantity: 13, rate: Number((200 / 13).toFixed(6)), total_amount: 200, pack_unit_snapshot: 'kg' }]),
      adminUserId,
    ]
  );

  // Chara: live stock stays 45 kg (25 closing + 20 Dec purchase), closing expected drops 33 -> 20, variance -8 -> +5, WAC returns to 5.00
  const charaRow = (await db.query(`SELECT ils.quantity, ii.current_weighted_average_cost FROM public.item_location_stocks ils JOIN public.inventory_items ii ON ii.id = ils.item_id WHERE ii.id = $1`, [charaId])).rows[0];
  assert.equal(Number(charaRow.quantity), 45, 'Chara live stock must stay protected at 45 kg');
  assert.equal(Number(charaRow.current_weighted_average_cost), 5, 'Chara WAC must recompute cleanly to 5.00');
  const charaIci = (await db.query(`SELECT expected_quantity, physical_quantity, variance_quantity FROM public.inventory_count_items WHERE count_id = $1 AND item_id = $2`, [novSwapCountId, charaId])).rows[0];
  assert.equal(Number(charaIci.expected_quantity), 20);
  assert.equal(Number(charaIci.variance_quantity), 5);

  // Bhusa (uncovered in Nov count): live stock becomes +13 kg, WAC = 200/13 = 15.384615
  const bhusaRow = (await db.query(`SELECT ils.quantity, ii.current_weighted_average_cost FROM public.item_location_stocks ils JOIN public.inventory_items ii ON ii.id = ils.item_id WHERE ii.id = $1`, [bhusaId])).rows[0];
  assert.equal(Number(bhusaRow.quantity), 13, 'Uncovered Bhusa must gain 13 kg');
  assert.ok(Math.abs(Number(bhusaRow.current_weighted_average_cost) - 15.384615) < 0.001);

  // 2. Button Mushroom consolidation scenario (CAN-002 -> ITM-TIN-127223-534)
  const mushGroupId = randomUUID();
  const can002Id = '6865ab93-87b3-4c2e-a622-56ebcc70c5de';
  const goldenId = '5a08bb46-3a7c-470a-aabc-d468b4b5a8d3';
  const tinPkgId = randomUUID();

  await db.query(
    `INSERT INTO public.logical_ingredient_groups (id, group_code, name, category_id, base_unit_id)
     VALUES ($1, 'GRP-CAN-002', 'Button Mushroom', $2, $3)`,
    [mushGroupId, catVegId, unitGId]
  );
  await db.query(
    `INSERT INTO public.inventory_items (id, item_code, name, name_hi, category_id, unit_id, group_id, default_purchase_unit_key)
     VALUES
       ($1, 'CAN-002', 'Button Mushroom', 'बटन मशरूम', $3, $4, $5, 'unit:kg'),
       ($2, 'ITM-TIN-127223-534', 'Button Mushroom — Golden Crown', 'बटन मशरूम — गोल्डन क्राउन', $3, $4, $5, $6)`,
    [can002Id, goldenId, catVegId, unitGId, mushGroupId, `pkg:${tinPkgId}`]
  );
  await db.query(
    `INSERT INTO public.item_packaging_units (id, inventory_item_id, pack_unit_name, pack_size_in_base_units, is_default, is_active)
     VALUES ($1, $2, 'Tin (650 g)', 650, true, true)`,
    [tinPkgId, goldenId]
  );

  // Oct 31 opening + Nov purchases: 1000 g opening + 5000 g on CAN-002 + 15600 g on Golden Crown = 21600 g
  await db.query(
    `INSERT INTO public.stock_movements (business_date, item_id, group_id, movement_type, quantity, unit_cost, total_value, destination_location_id, reference_id, reference_type)
     VALUES ('2026-10-31', $1, $2, 'count_adjustment', 1000, 0, 0, $3, $4, 'inventory_counts')`,
    [can002Id, mushGroupId, locStoreId, randomUUID()]
  );
  await db.query(
    `SELECT public.save_purchase_bill($1, true, $2, '2026-11-15'::date, null, null, $3::jsonb, 0, $4, '{}'::uuid[])`,
    [randomUUID(), vendorId, JSON.stringify([{ item_id: can002Id, unit_id: unitGId, quantity: 5000, rate: 0.21, total_amount: 1050 }]), adminUserId]
  );
  await db.query(
    `SELECT public.save_purchase_bill($1, true, $2, '2026-11-12'::date, null, null, $3::jsonb, 0, $4, '{}'::uuid[])`,
    [randomUUID(), vendorId, JSON.stringify([{ item_id: goldenId, unit_id: unitGId, quantity: 15600, rate: 0.246154, total_amount: 3840 }]), adminUserId]
  );

  // Nov 30 closing recorded 8,000 g under CAN-002 only (+2,000 variance over 6,000)
  const mushCountId = randomUUID();
  await db.query(
    `INSERT INTO public.inventory_counts (id, business_date, status, closing_period, closing_location, closing_class, closing_scope, closing_totals, closing_snapshot, approved_by, approved_at)
     VALUES ($1, '2026-11-30', 'approved', '2026-11-01', $2, 'Canned Foods', $3::jsonb, $4::jsonb, $5::jsonb, $6, now())`,
    [
      mushCountId,
      locStoreId,
      JSON.stringify({ [can002Id]: unitGId }),
      JSON.stringify({ [can002Id]: '8000' }),
      JSON.stringify([{ item_id: can002Id, sku: 'CAN-002', name: 'Button Mushroom', opening: 1000, expected: 6000, physical: 8000, scale: 1, symbol: 'g', entered: true, wac_cost: 0.21 }]),
      adminUserId,
    ]
  );
  await db.query(
    `INSERT INTO public.inventory_count_items (count_id, item_id, expected_quantity, physical_quantity, variance_quantity, variance_value)
     VALUES ($1, $2, 6000, 8000, 2000, 420)`,
    [mushCountId, can002Id]
  );
  await db.query(
    `INSERT INTO public.stock_movements (business_date, item_id, group_id, movement_type, quantity, unit_cost, total_value, destination_location_id, reference_id, reference_type)
     VALUES ('2026-11-30', $1, $2, 'count_adjustment', 2000, 0.21, 420, $3, $4, 'inventory_counts')`,
    [can002Id, mushGroupId, locStoreId, mushCountId]
  );
  await db.query(`UPDATE public.item_location_stocks SET quantity = 8000 WHERE item_id = $1 AND location_id = $2`, [can002Id, locStoreId]);

  await db.exec(migMushroomSql);

  const srcAfter = (await db.query(`SELECT id FROM public.inventory_items WHERE id = $1`, [can002Id])).rows;
  assert.equal(srcAfter.length, 0, 'CAN-002 must be removed cleanly');

  const goldenAfter = (await db.query(`SELECT ii.current_stock, ii.current_weighted_average_cost, ils.quantity AS loc_qty FROM public.inventory_items ii JOIN public.item_location_stocks ils ON ils.item_id = ii.id WHERE ii.id = $1`, [goldenId])).rows[0];
  assert.equal(Number(goldenAfter.current_stock), 8000, 'Live stock after consolidation must be authoritative 8,000 g (NOT 23,600 g)');
  assert.equal(Number(goldenAfter.loc_qty), 8000);

  const goldenIci = (await db.query(`SELECT expected_quantity, physical_quantity, variance_quantity FROM public.inventory_count_items WHERE count_id = $1 AND item_id = $2`, [mushCountId, goldenId])).rows[0];
  assert.equal(Number(goldenIci.expected_quantity), 21600);
  assert.equal(Number(goldenIci.physical_quantity), 8000);
  assert.equal(Number(goldenIci.variance_quantity), -13600);

  const goldenAdj = (await db.query(`SELECT quantity FROM public.stock_movements WHERE item_id = $1 AND reference_id = $2 AND movement_type = 'count_adjustment'`, [goldenId, mushCountId])).rows;
  assert.equal(goldenAdj.length, 1);
  assert.equal(Number(goldenAdj[0].quantity), -13600);

  const auditBefore2 = Number((await db.query(`SELECT COUNT(*) AS c FROM public.audit_logs`)).rows[0].c);
  await db.exec(migMushroomSql); // 2nd run must be pure no-op
  const auditAfter2 = Number((await db.query(`SELECT COUNT(*) AS c FROM public.audit_logs`)).rows[0].c);
  assert.equal(auditAfter2, auditBefore2, 'Second run of Button Mushroom merge migration must be a no-op');
});
