import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const ROOT = process.cwd();
const MIG_PATH = path.join(ROOT, 'supabase/migrations/20270102180000_post_closing_count_rollback_and_hk_pnl.sql');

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
    CREATE TABLE public.sales_orders (business_date date, status text, gross_amount numeric, discount_amount numeric, net_sales numeric, tax_amount numeric, grand_total numeric, covers_pax int, area text, order_type text, payment_type text);
    CREATE TABLE public.sales_complimentary_orders (business_date date, taxable_amount numeric, grand_total numeric);
    CREATE TABLE public.payment_methods (is_active boolean, name text, commission_percent numeric);
    CREATE TABLE public.taxi_visits (business_date date, voided_at timestamptz, actual_amount numeric, eligible_amount numeric);
    CREATE TABLE public.employee_salary_periods (salary_month text, net_payable numeric, total_payable numeric, base_payable numeric, total_salary_payable numeric);
    CREATE TABLE public.expenses (business_date date, expense_date date, category_id uuid, amount numeric);
    CREATE TABLE public.expense_categories (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, name_hi text);
    CREATE TABLE public.generator_logs (business_date date, diesel_cost numeric, fuel_cost numeric, estimated_cost numeric);
    CREATE TABLE public.lpg_consumption_logs (business_date date, total_cost numeric, cylinder_cost numeric);
    CREATE TABLE public.electricity_bills (bill_month text, billing_period_start date, billing_period_end date, total_amount numeric, operational_bill_cost numeric);
    CREATE TABLE public.daily_electricity_allocations (business_date date, operational_cost numeric);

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
      m RECORD;
      v_rs numeric := 0;
      v_rw numeric := 0;
      v_ic boolean := false;
      v_hp boolean := false;
      v_ho boolean := false;
      v_fb numeric := NULL;
      v_tot numeric := 0;
    BEGIN
      SELECT fallback_wac INTO v_fb FROM public.inventory_items WHERE id = p_item_id;
      FOR m IN
        SELECT sm.* FROM public.stock_movements sm
        LEFT JOIN public.purchase_headers ph ON (sm.reference_type='purchase_header' AND sm.reference_id=ph.id)
        WHERE sm.item_id=p_item_id AND COALESCE(ph.status,'approved') NOT IN ('cancelled','draft') AND COALESCE(sm.reference_type,'')<>'purchase_cancellation'
        ORDER BY sm.business_date ASC, CASE WHEN sm.movement_type IN ('count_adjustment','physical_count_adjustment') THEN 1 ELSE 0 END ASC, sm.created_at ASC, sm.id ASC
      LOOP
        IF m.movement_type IN ('purchase','opening') THEN
          IF m.quantity > 0 THEN
            IF v_rs > 0 AND v_ic THEN v_rw := ROUND(((v_rs*v_rw)+(m.quantity*m.unit_cost))/(v_rs+m.quantity),6); ELSE v_rw := ROUND(m.unit_cost,6); END IF;
            v_rs := v_rs + m.quantity; v_ic := true;
            IF m.movement_type='purchase' THEN v_hp := true; ELSE v_ho := true; END IF;
          END IF;
        ELSIF m.movement_type IN ('issue','consumption_issue','sale','consumption','wastage','spoilage','breakage','loss','adjustment_dec','return') THEN
          v_rs := GREATEST(0, v_rs - ABS(m.quantity));
        ELSIF m.movement_type IN ('count_adjustment','physical_count_adjustment') THEN
          v_rs := GREATEST(0, v_rs + m.quantity);
        END IF;
      END LOOP;
      SELECT COALESCE(SUM(quantity),0) INTO v_tot FROM public.item_location_stocks WHERE item_id=p_item_id;
      IF NOT (v_hp OR v_ho) THEN
        IF v_fb IS NOT NULL AND v_fb > 0 THEN v_rw := v_fb; v_ic := true; ELSE v_rw := 0; v_ic := false; END IF;
      END IF;
      UPDATE public.inventory_items SET current_stock=v_tot, current_weighted_average_cost=v_rw, is_costed=v_ic WHERE id=p_item_id;
      RETURN v_rw;
    END;
    $$;
  `;
}

test('PGlite: double-run idempotency, lockdown, rollback proofs, period-end WAC, stamp invalidation, fallback WAC, and gap boundaries', async () => {
  const db = new PGlite();
  try {
    await db.exec(buildMinimalSchema());
    const sql = fs.readFileSync(MIG_PATH, 'utf8');
    // Only run sections 1-5 in minimal PGlite (section 6 tested separately or against full schema)
    const sec15 = sql.split('-- 6. Housekeeping P&L')[0];
    await db.exec(sec15);
    await db.exec(sec15);

    // 1. Verify RPC lockdown
    const privs = await db.query(`
      SELECT p.proname, p.prosecdef,
             has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
             has_function_privilege('service_role', p.oid, 'EXECUTE') AS sr_exec
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname IN ('fn_admin_get_count_active_balances','fn_set_item_opening_wac_for_count','month_end_count')
      ORDER BY p.proname
    `);
    assert.equal(privs.rows.length, 3);
    for (const r of privs.rows) {
      if (r.proname === 'month_end_count') {
        assert.equal(r.prosecdef, false, 'month_end_count must remain SECURITY INVOKER');
      } else {
        assert.equal(r.anon_exec, false);
        assert.equal(r.auth_exec, false);
        assert.equal(r.sr_exec, true);
      }
    }

    const kg = (await db.query(`INSERT INTO public.units (symbol) VALUES ('kg') RETURNING id`)).rows[0].id;
    const ltr = (await db.query(`INSERT INTO public.units (symbol) VALUES ('L') RETURNING id`)).rows[0].id;
    const pkt = (await db.query(`INSERT INTO public.units (symbol) VALUES ('pkt') RETURNING id`)).rows[0].id;
    const loc = (await db.query(`INSERT INTO public.inventory_locations (name) VALUES ('Central Store') RETURNING id`)).rows[0].id;
    const cat = (await db.query(`INSERT INTO public.inventory_categories (name) VALUES ('Grocery') RETURNING id`)).rows[0].id;

    // Seed items
    const oil = (await db.query(`INSERT INTO public.inventory_items (item_code, name, unit_id, category_id, current_weighted_average_cost, is_costed) VALUES ('OIL-001','Bulk Oil',$1,$2,180,true) RETURNING id`, [kg, cat])).rows[0].id;
    const milk = (await db.query(`INSERT INTO public.inventory_items (item_code, name, unit_id, category_id, current_weighted_average_cost, is_costed) VALUES ('MLK-001','Daily Milk',$1,$2,60,true) RETURNING id`, [ltr, cat])).rows[0].id;
    const janOnly = (await db.query(`INSERT INTO public.inventory_items (item_code, name, unit_id, category_id, current_weighted_average_cost, is_costed) VALUES ('NEW-001','Jan Only Item',$1,$2,100,true) RETURNING id`, [pkt, cat])).rows[0].id;
    const zeroDec = (await db.query(`INSERT INTO public.inventory_items (item_code, name, unit_id, category_id, current_weighted_average_cost, is_costed) VALUES ('ZRO-001','Zero Dec Item',$1,$2,180,true) RETURNING id`, [pkt, cat])).rows[0].id;
    const futureIssue = (await db.query(`INSERT INTO public.inventory_items (item_code, name, unit_id, category_id, current_weighted_average_cost, is_costed) VALUES ('ISS-001','Issue Mode Item',$1,$2,50,true) RETURNING id`, [ltr, cat])).rows[0].id;

    // Oil: Nov 30 opening 40@140, Dec purchase 200@140, Jan 1 purchase 60@180, Jan 2 purchase 5@200 (excluded!), cancelled Jan 1 purchase 10@999 (excluded!)
    await db.query(`INSERT INTO public.purchase_headers (id, purchase_date, status) VALUES ('10000000-0000-0000-0000-000000000001','2026-12-10','approved')`);
    await db.query(`INSERT INTO public.purchase_headers (id, purchase_date, status) VALUES ('10000000-0000-0000-0000-000000000002','2027-01-01','approved')`);
    await db.query(`INSERT INTO public.purchase_headers (id, purchase_date, status) VALUES ('10000000-0000-0000-0000-000000000003','2027-01-02','approved')`);
    await db.query(`INSERT INTO public.purchase_headers (id, purchase_date, status) VALUES ('10000000-0000-0000-0000-000000000004','2027-01-01','cancelled')`);

    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_type) VALUES ($1,'2026-11-30','opening',40,140,$2,'opening')`, [oil, loc]);
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_id, reference_type) VALUES ($1,'2026-12-10','purchase',200,140,$2,'10000000-0000-0000-0000-000000000001','purchase_header')`, [oil, loc]);
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_id, reference_type) VALUES ($1,'2027-01-01','purchase',60,180,$2,'10000000-0000-0000-0000-000000000002','purchase_header')`, [oil, loc]);
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_id, reference_type) VALUES ($1,'2027-01-02','purchase',5,200,$2,'10000000-0000-0000-0000-000000000003','purchase_header')`, [oil, loc]);
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_id, reference_type) VALUES ($1,'2027-01-01','purchase',10,999,$2,'10000000-0000-0000-0000-000000000004','purchase_header')`, [oil, loc]);
    await db.query(`INSERT INTO public.item_location_stocks (item_id, location_id, quantity) VALUES ($1,$2,300)`, [oil, loc]);

    // Milk: Nov 30 opening 5, Dec purchase 600, Jan 1 purchase 20
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_type) VALUES ($1,'2026-11-30','opening',5,60,$2,'opening')`, [milk, loc]);
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_id, reference_type) VALUES ($1,'2026-12-10','purchase',600,60,$2,'10000000-0000-0000-0000-000000000001','purchase_header')`, [milk, loc]);
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_id, reference_type) VALUES ($1,'2027-01-01','purchase',20,60,$2,'10000000-0000-0000-0000-000000000002','purchase_header')`, [milk, loc]);
    await db.query(`INSERT INTO public.item_location_stocks (item_id, location_id, quantity) VALUES ($1,$2,625)`, [milk, loc]);

    // Jan Only item: 8 pkt purchased ONLY on 2027-01-01
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_id, reference_type) VALUES ($1,'2027-01-01','purchase',8,100,$2,'10000000-0000-0000-0000-000000000002','purchase_header')`, [janOnly, loc]);
    await db.query(`INSERT INTO public.item_location_stocks (item_id, location_id, quantity) VALUES ($1,$2,8)`, [janOnly, loc]);

    // Zero Dec Item: 0 Dec purchases, Jan 1 purchase 6 @ 180
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_id, reference_type) VALUES ($1,'2027-01-01','purchase',6,180,$2,'10000000-0000-0000-0000-000000000002','purchase_header')`, [zeroDec, loc]);
    await db.query(`INSERT INTO public.item_location_stocks (item_id, location_id, quantity) VALUES ($1,$2,6)`, [zeroDec, loc]);

    // Future Issue Mode: opening 5, Jan 1 purchase 20 + Jan 1 issue 21 (delta = -1)
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_type) VALUES ($1,'2026-11-30','opening',5,50,$2,'opening')`, [futureIssue, loc]);
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, destination_location_id, reference_id, reference_type) VALUES ($1,'2027-01-01','purchase',20,50,$2,'10000000-0000-0000-0000-000000000002','purchase_header')`, [futureIssue, loc]);
    await db.query(`INSERT INTO public.stock_movements (item_id, business_date, movement_type, quantity, unit_cost, source_location_id, reference_type) VALUES ($1,'2027-01-01','consumption_issue',21,50,$2,'issue')`, [futureIssue, loc]);
    await db.query(`INSERT INTO public.item_location_stocks (item_id, location_id, quantity) VALUES ($1,$2,4)`, [futureIssue, loc]);

    // Start draft with closing_measured_on = 2027-01-01 (NO gap!)
    const startRes = (await db.query(`SELECT public.month_end_count('start', $1::jsonb) AS res`, [
      JSON.stringify({ date: '2026-12-31', measured: '2027-01-01', location: loc, class: 'CONSUMABLES' }),
    ])).rows[0].res;
    const countId = startRes.id;

    // Enter shelf counts
    await db.query(`SELECT public.month_end_count('add', $1::jsonb)`, [JSON.stringify({ id: countId, request: '20000000-0000-0000-0000-000000000001', item: oil, quantity: '83', unit: kg, factor: '1' })]);
    await db.query(`SELECT public.month_end_count('add', $1::jsonb)`, [JSON.stringify({ id: countId, request: '20000000-0000-0000-0000-000000000002', item: milk, quantity: '4', unit: ltr, factor: '1' })]);
    await db.query(`SELECT public.month_end_count('add', $1::jsonb)`, [JSON.stringify({ id: countId, request: '20000000-0000-0000-0000-000000000003', item: janOnly, quantity: '8', unit: pkt, factor: '1' })]);
    await db.query(`SELECT public.month_end_count('add', $1::jsonb)`, [JSON.stringify({ id: countId, request: '20000000-0000-0000-0000-000000000004', item: zeroDec, quantity: '10', unit: pkt, factor: '1' })]);
    await db.query(`SELECT public.month_end_count('add', $1::jsonb)`, [JSON.stringify({ id: countId, request: '20000000-0000-0000-0000-000000000005', item: futureIssue, quantity: '4', unit: ltr, factor: '1' })]);

    // No gap on 2027-01-01
    const balNoGap = (await db.query(`SELECT public.fn_admin_get_count_active_balances($1) AS res`, [countId])).rows[0].res;
    assert.equal(balNoGap.has_post_closing_gap, false);
    assert.equal(Number(balNoGap.balances[oil].post_closing_delta), 0);

    // Non-Admin blocked on set_measured_on and set_rollback_mode
    await db.exec(`UPDATE public.test_ctx SET is_adm = false`);
    await assert.rejects(() => db.query(`SELECT public.month_end_count('set_measured_on', $1::jsonb)`, [JSON.stringify({ id: countId, measured: '2027-01-02' })]), /count_forbidden/);
    await assert.rejects(() => db.query(`SELECT public.month_end_count('set_rollback_mode', $1::jsonb)`, [JSON.stringify({ id: countId, item: milk, mode: 'keep_measured' })]), /count_forbidden/);
    await db.exec(`UPDATE public.test_ctx SET is_adm = true`);

    // Invalid date < 2026-12-31 rejected
    await assert.rejects(() => db.query(`SELECT public.month_end_count('set_measured_on', $1::jsonb)`, [JSON.stringify({ id: countId, measured: '2026-12-30' })]), /count_measured_date/);

    // Admin updates Count date to 2027-01-02 -> has_gap flips true!
    const updDate = (await db.query(`SELECT public.month_end_count('set_measured_on', $1::jsonb) AS res`, [JSON.stringify({ id: countId, measured: '2027-01-02' })])).rows[0].res;
    assert.equal(updDate.measured, '2027-01-02');

    // fn_admin_get_count_active_balances verifies gap delta & period-end WAC
    const balGap = (await db.query(`SELECT public.fn_admin_get_count_active_balances($1) AS res`, [countId])).rows[0].res;
    assert.equal(balGap.has_post_closing_gap, true);
    assert.equal(Number(balGap.balances[oil].post_closing_purchases), 60, 'Excludes Jan 2 & cancelled Jan 1');
    assert.equal(Number(balGap.balances[oil].effective_wac), 140, 'Uses Dec 31 WAC 140, NOT Jan 1 180');
    assert.equal(Number(balGap.balances[zeroDec].effective_wac), 0, 'No Dec purchases -> 0 effective_wac');
    assert.equal(Number(balGap.balances[futureIssue].post_closing_delta), -1);

    // zeroDec accepts fallback_wac = 150 WITHOUT failing and WITHOUT overwriting live current_weighted_average_cost = 180
    const fbRes = (await db.query(`SELECT public.fn_set_item_opening_wac_for_count($1, 150, $2, $3) AS res`, [zeroDec, loc, '00000000-0000-0000-0000-000000000001'])).rows[0].res;
    assert.equal(Number(fbRes.newWac), 150);
    const zRow = (await db.query(`SELECT current_weighted_average_cost::numeric AS cw, fallback_wac::numeric AS fw FROM public.inventory_items WHERE id = $1`, [zeroDec])).rows[0];
    assert.equal(Number(zRow.cw), 180);
    assert.equal(Number(zRow.fw), 150);

    // Review -> verify Oil (23 kg @ 140), Milk clamped (0 L), JanOnly (0 pkt, NOT in zero_cost_counted!), IssueMode (5 L)
    const rev1 = (await db.query(`SELECT public.month_end_count('review', $1::jsonb) AS res`, [JSON.stringify({ id: countId })])).rows[0].res;
    assert.equal(rev1.rollback_summary.has_gap, true);
    assert.equal(rev1.rollback_summary.clamped_count, 1);
    assert.equal(rev1.zero_cost_counted.some(z => z.id === janOnly), false, 'JanOnly effective_physical=0 must NOT warn');

    const oilRev = rev1.rollback_summary.items.find(i => i.id === oil);
    const milkRev = rev1.rollback_summary.items.find(i => i.id === milk);
    const issRev = rev1.rollback_summary.items.find(i => i.id === futureIssue);
    assert.equal(Number(oilRev.effective_physical), 23);
    assert.equal(Number(milkRev.effective_physical), 0);
    assert.equal(milkRev.rollback_clamped, true);
    assert.equal(Number(issRev.effective_physical), 5);

    // Admin overrides Milk -> keep_measured (4 L) -> live review updates closing_value, adjusted_count, total_delta_value & stamp!
    await db.query(`SELECT public.month_end_count('set_rollback_mode', $1::jsonb)`, [JSON.stringify({ id: countId, item: milk, mode: 'keep_measured' })]);
    const rev2 = (await db.query(`SELECT public.month_end_count('review', $1::jsonb) AS res`, [JSON.stringify({ id: countId })])).rows[0].res;
    assert.notEqual(rev2.stamp, rev1.stamp);
    assert.equal(Number(rev2.closing_value) - Number(rev1.closing_value), 240, '4 L * ₹60 added back');
    assert.equal(rev2.rollback_summary.adjusted_count, rev1.rollback_summary.adjusted_count - 1);

    // Stale stamp rejected
    await assert.rejects(
      () => db.query(`SELECT public.month_end_count('submit', $1::jsonb)`, [JSON.stringify({ id: countId, version: 5, request: '20000000-0000-0000-0000-000000000009', stamp: rev1.stamp, acknowledge_zero: true })]),
      /count_changed/
    );

    // Submit with fresh stamp -> verify delta-based live stock & Dec-only closing_snapshot WAC!
    const sub = (await db.query(`SELECT public.month_end_count('submit', $1::jsonb) AS res`, [JSON.stringify({ id: countId, version: 5, request: '20000000-0000-0000-0000-000000000010', stamp: rev2.stamp, acknowledge_zero: true })])).rows[0].res;
    assert.equal(sub.status, 'approved');

    const snap = (await db.query(`SELECT closing_snapshot FROM public.inventory_counts WHERE id = $1`, [countId])).rows[0].closing_snapshot;
    const oilSnap = snap.find(s => s.item_id === oil);
    const milkSnap = snap.find(s => s.item_id === milk);
    const zSnap = snap.find(s => s.item_id === zeroDec);
    assert.equal(Number(oilSnap.physical), 23);
    assert.equal(Number(oilSnap.measured_physical), 83);
    assert.equal(Number(oilSnap.wac_cost), 140, 'Snapshot keeps Dec 31 WAC 140');
    assert.equal(Number(milkSnap.physical), 4, 'Kept override persisted');
    assert.equal(Number(zSnap.physical), 4);
    assert.equal(Number(zSnap.wac_cost), 150, 'Fallback WAC preserved on snapshot');

    // Live item_location_stocks.quantity for Oil MUST be 83 (300 - 217 delta), NOT overwritten to 23!
    const oilLiveStock = (await db.query(`SELECT quantity::numeric AS q FROM public.item_location_stocks WHERE item_id = $1 AND location_id = $2`, [oil, loc])).rows[0].q;
    assert.equal(Number(oilLiveStock), 83);
    // Live item_location_stocks.quantity for Future Issue MUST be 4!
    const issLiveStock = (await db.query(`SELECT quantity::numeric AS q FROM public.item_location_stocks WHERE item_id = $1 AND location_id = $2`, [futureIssue, loc])).rows[0].q;
    assert.equal(Number(issLiveStock), 4);
  } finally {
    await db.close();
  }
});

test('Static UI/API/i18n/safeupdate contracts & Housekeeping P&L check', () => {
  const sql = fs.readFileSync(MIG_PATH, 'utf8').replace(/--.*$/gm, '');
  assert.match(sql, /v_hk_net_expense\s*:=\s*CASE/i);
  assert.match(sql, /coalesce\(v_hk_net_expense,\s*v_housekeeping_purchases,\s*0\)/i);
  for (const stmt of sql.match(/\bUPDATE\s+(?:public\.)?\w+\s+SET\b[\s\S]*?;/gi) || []) {
    assert.match(stmt, /\bWHERE\b/i, `UPDATE missing WHERE: ${stmt.slice(0, 80)}`);
  }
  for (const stmt of sql.match(/\bDELETE\s+FROM\s+(?:public\.)?\w+[\s\S]*?;/gi) || []) {
    assert.match(stmt, /\bWHERE\b/i, `DELETE missing WHERE: ${stmt.slice(0, 80)}`);
  }

  const ui = readText('src/components/inventory/MonthEndCount.tsx');
  assert.doesNotMatch(ui, /<select\b/i);
  assert.match(ui, /isAdmin\s*&&\s*!editingMeasuredDate/);
  assert.match(ui, /isAdmin\s*&&\s*review\.rollback_summary\?\.has_gap/);
  assert.match(ui, /inlineMissingCostAlert/);

  const enInv = JSON.parse(readText('src/locales/en/inventory.json')).closing;
  const hiInv = JSON.parse(readText('src/locales/hi/inventory.json')).closing;
  const newKeys = [
    'countDateLabel','changeCountDate','saveCountDate','countDateUpdated',
    'countDateEarlierWarning','countDateGapInfo','inlineMissingCostAlert',
    'inlineRateSaveBtn','inlineRateCaption','inlineClosingPreview',
    'gapPurchaseBadge','rollbackPreview','rollbackClampedPreview',
    'countedEffectiveSub','countedKeptSub','reviewRollbackTitle',
    'reviewRollbackDelta','reviewRollbackClampedTitle','reviewRollbackSubtract',
    'reviewRollbackKeep','reviewRollbackAutoTitle','reviewRollbackRow',
    'reviewRollbackNoItems',
  ];
  for (const k of newKeys) {
    assert.ok(enInv[k], `Missing EN key ${k}`);
    assert.ok(hiInv[k], `Missing HI key ${k}`);
    assert.doesNotMatch(enInv[k], /\b(1\s*Jan|31\s*Dec|2\s*Jan)\b/i, `Hardcoded date in EN key ${k}`);
    assert.doesNotMatch(hiInv[k], /[\u0966-\u096F]/, `Devanagari digit in HI key ${k}`);
  }
});
