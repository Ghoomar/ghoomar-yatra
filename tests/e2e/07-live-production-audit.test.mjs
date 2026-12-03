import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { WORKSPACE_ROOT } from './helpers/env.mjs';
import { createPgPool } from './helpers/auth.mjs';
import { MANUAL_EDIT_PROTECTED_ID, countSyntheticResidue } from './helpers/fixtures.mjs';

test('Tier 4 Audit 1 (F1): Storage Quick Wins — 12 Dropped Indexes Absent, 5 New Composite Indexes Present, Zero raw_metadata on Phase 2 Tables', async () => {
  const pool = createPgPool();
  try {
    const { rows: idxRows } = await pool.query(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`
    );
    const existing = new Set(idxRows.map((r) => r.indexname));

    const droppedIndexes = [
      'idx_bill_class_order',
      'idx_pos_menu_items_name',
      'idx_forecast_snapshots_date',
      'idx_combos_thalis_menu_item',
      'idx_employees_petpooja_emp_id',
      'idx_gate_device_auth_device_id',
      'idx_inventory_locations_code',
      'idx_item_loc_stock_item',
      'idx_salary_periods_employee',
      'idx_dept_inv_cat_dept',
      'idx_inv_aliases_item',
      'idx_sales_order_items_hour',
    ];
    for (const idx of droppedIndexes) {
      assert.equal(existing.has(idx), false, `Quick-win dropped index still present: ${idx}`);
    }

    const requiredComposite = [
      'idx_sales_order_items_date_invoice',
      'idx_visitor_counter_events_business_date',
      'idx_sales_orders_date_timestamp_desc',
      'idx_attendance_petpooja_emp_date',
      'idx_salary_payments_emp_date_created',
    ];
    for (const idx of requiredComposite) {
      assert.equal(existing.has(idx), true, `Missing required composite index: ${idx}`);
    }

    const phase2Tables = [
      'sales_kot_items',
      'sales_multiday_import_batches',
      'sales_complimentary_orders',
      'sales_discounted_orders',
      'sales_due_payments',
      'sales_order_print_counts',
      'sales_order_item_audits',
      'attendance_override_logs',
      'employee_employment_history',
      'employee_salary_payment_allocations',
    ];
    const { rows: rawMetaCols } = await pool.query(
      `SELECT table_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
         AND column_name = 'raw_metadata'`,
      [phase2Tables]
    );
    assert.deepEqual(rawMetaCols, [], `Phase 2 tables must not contain raw_metadata JSONB: ${JSON.stringify(rawMetaCols)}`);
  } finally {
    await pool.end();
  }
});

test('Tier 4 Audit 2 (F4, F11, F12): Sep-Oct PDF Reconciliation (₹5,34,803), Rinku 7 Contractor Rows, Advances & Exemptions', async () => {
  const pool = createPgPool();
  try {
    const { rows: periodTotals } = await pool.query(`
      WITH period_agg AS (
        SELECT
          salary_month,
          ROUND(SUM(net_earned_salary))::int AS gross,
          ROUND(SUM(paid_amount))::int AS period_paid,
          ROUND(SUM(pending_balance))::int AS period_pending
        FROM public.employee_salary_periods
        WHERE salary_month IN ('2026-09', '2026-10')
        GROUP BY salary_month
      ),
      payment_agg AS (
        SELECT
          salary_month,
          ROUND(SUM(amount))::int AS cash_paid
        FROM public.employee_salary_payments
        WHERE salary_month IN ('2026-09', '2026-10')
        GROUP BY salary_month
      )
      SELECT
        p.salary_month,
        p.gross,
        COALESCE(pay.cash_paid, 0)::int AS paid,
        (p.gross - COALESCE(pay.cash_paid, 0))::int AS pending,
        p.period_paid,
        p.period_pending
      FROM period_agg p
      LEFT JOIN payment_agg pay ON pay.salary_month = p.salary_month
      ORDER BY p.salary_month
    `);

    const sep = periodTotals.find((r) => r.salary_month === '2026-09');
    const oct = periodTotals.find((r) => r.salary_month === '2026-10');
    assert.ok(sep, '2026-09 salary periods missing');
    assert.ok(oct, '2026-10 salary periods missing');
    assert.equal(sep.gross, 1374465, `Sep gross mismatch: ${sep.gross}`);
    assert.equal(sep.paid, 1334132, `Sep paid mismatch: ${sep.paid}`);
    assert.equal(sep.pending, 40333, `Sep pending mismatch: ${sep.pending}`);
    assert.equal(oct.gross, 1139387, `Oct gross mismatch: ${oct.gross}`);
    assert.equal(oct.paid, 644917, `Oct paid mismatch: ${oct.paid}`);
    assert.equal(oct.pending, 494470, `Oct pending mismatch: ${oct.pending}`);
    assert.equal(sep.pending + oct.pending, 534803, 'Overall Sep+Oct pending balance must equal ₹5,34,803');
    // Verify FIFO carry-forward invariant: Oct period_paid (636919) + Oct advances (998 + 7000 = 7998) = Oct cash_paid (644917)
    assert.equal(oct.period_paid + 7998, 644917, `Oct FIFO period_paid + advances mismatch: ${oct.period_paid}`);

    // Rinku 7 contractor lines
    const { rows: rinkuRows } = await pool.query(`
      SELECT COUNT(*)::int AS cnt
      FROM public.employee_salary_periods p
      JOIN public.employees e ON e.id = p.employee_id
      WHERE p.is_contractor_aggregate = true
        AND e.is_attendance_exempt = true
    `);
    assert.ok(rinkuRows[0].cnt >= 7, `Expected >= 7 Rinku contractor aggregate periods, got ${rinkuRows[0].cnt}`);

    // Brampal (-998) & Afsar Ali (-7000) Sep-Oct advance carry-forwards (earned - cash_paid)
    const { rows: advRows } = await pool.query(`
      WITH sep_oct_net AS (
        SELECT employee_id, SUM(net_earned_salary) AS net_amt
        FROM public.employee_salary_periods
        WHERE salary_month IN ('2026-09', '2026-10')
        GROUP BY employee_id
      ),
      sep_oct_pay AS (
        SELECT employee_id, SUM(amount) AS paid_amt
        FROM public.employee_salary_payments
        WHERE salary_month IN ('2026-09', '2026-10')
        GROUP BY employee_id
      )
      SELECT
        e.petpooja_emp_id,
        LOWER(e.name) AS name,
        ROUND(COALESCE(n.net_amt, 0) - COALESCE(pay.paid_amt, 0))::int AS bal
      FROM public.employees e
      LEFT JOIN sep_oct_net n ON n.employee_id = e.id
      LEFT JOIN sep_oct_pay pay ON pay.employee_id = e.id
      WHERE e.petpooja_emp_id IN (55, 68)
         OR LOWER(e.name) LIKE '%brampal%'
         OR LOWER(e.name) LIKE '%bhrampal%'
         OR LOWER(e.name) LIKE '%afsar%'
    `);
    assert.ok(advRows.some((r) => r.bal === -998), `Brampal -998 advance missing: ${JSON.stringify(advRows)}`);
    assert.ok(advRows.some((r) => r.bal === -7000), `Afsar Ali -7000 advance missing: ${JSON.stringify(advRows)}`);

    // Master salaries & 4 permanent attendance exemptions
    const { rows: masterSalaries } = await pool.query(`
      SELECT petpooja_emp_id, monthly_salary::float, is_attendance_exempt
      FROM public.employees
      WHERE petpooja_emp_id IN (1, 2, 3, 4, 23, 55)
      ORDER BY petpooja_emp_id
    `);
    const byPid = new Map(masterSalaries.map((r) => [Number(r.petpooja_emp_id), r]));
    assert.equal(byPid.get(55)?.monthly_salary, 12000, 'petpooja_emp_id=55 monthly_salary must be 12000');
    assert.equal(byPid.get(23)?.monthly_salary, 18000, 'petpooja_emp_id=23 monthly_salary must be 18000');
    for (const pid of [1, 2, 3, 4]) {
      assert.equal(byPid.get(pid)?.is_attendance_exempt, true, `petpooja_emp_id=${pid} must be attendance exempt`);
    }

    const { rows: exemptViolations } = await pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM public.attendance a JOIN public.employees e ON e.id = a.employee_id WHERE e.petpooja_emp_id IN (1,2,3,4)) AS att_cnt,
        (SELECT COUNT(*)::int FROM public.employee_salary_periods p JOIN public.employees e ON e.id = p.employee_id WHERE e.petpooja_emp_id IN (1,2,3,4)) AS sal_cnt
    `);
    assert.equal(exemptViolations[0].att_cnt, 0, 'Exempt IDs 1..4 must have 0 attendance rows');
    assert.equal(exemptViolations[0].sal_cnt, 0, 'Exempt IDs 1..4 must have 0 salary period rows');
  } finally {
    await pool.end();
  }
});

test('Tier 4 Audit 3 (F3, F5, F6, F12): Historical Backfills (Attendo Nov 1-28, KOT 11-26, 5 Multi-Day Reports) & Protected Baseline', async () => {
  const pool = createPgPool();
  try {
    // 1. Attendo Nov 1-28 ONLY (Guardrail 1: Nov 29 = 0 rows) + IDs 96..117 provisioned
    const { rows: attStats } = await pool.query(`
      SELECT
        COUNT(DISTINCT business_date) FILTER (WHERE business_date BETWEEN DATE '2026-11-01' AND DATE '2026-11-28')::int AS nov_days,
        COUNT(*) FILTER (WHERE business_date = DATE '2026-11-29')::int AS nov29_cnt
      FROM public.attendance
    `);
    assert.equal(attStats[0].nov_days, 28, `Expected 28 Attendo backfill days (2026-11-01..28), got ${attStats[0].nov_days}`);
    assert.equal(attStats[0].nov29_cnt, 0, 'Guardrail 1 violation: 2026-11-29 must have 0 historical backfill rows');

    const { rows: newEmpIds } = await pool.query(`
      SELECT COUNT(DISTINCT petpooja_emp_id)::int AS cnt
      FROM public.employees
      WHERE petpooja_emp_id BETWEEN 96 AND 117
    `);
    assert.equal(newEmpIds[0].cnt, 22, 'Expected all 22 Attendo IDs 96..117 provisioned in employees');

    // 2. KOT Itemwise 2026-11-26 = 153 rows / 102 KOTs (102 linked)
    const { rows: kotStats } = await pool.query(`
      SELECT
        COUNT(*)::int AS total_rows,
        COUNT(DISTINCT kot_id)::int AS total_kots,
        COUNT(DISTINCT kot_id) FILTER (WHERE sales_order_id IS NOT NULL)::int AS linked_kots
      FROM public.sales_kot_items
      WHERE business_date = DATE '2026-11-26'
    `);
    assert.equal(kotStats[0].total_rows, 153);
    assert.equal(kotStats[0].total_kots, 102);
    assert.equal(kotStats[0].linked_kots, 102);

    // 3. Five multi-day backfill totals (2026-09-01..2026-11-28)
    const { rows: [auditStats] } = await pool.query(`
      SELECT
        COUNT(*)::int AS rows_cnt,
        COUNT(DISTINCT (business_date::text || ':' || invoice_no))::int AS bills_cnt,
        COUNT(*) FILTER (WHERE when_modified = 'After Settle')::int AS after_settle_cnt,
        COUNT(*) FILTER (WHERE payment_type = 'Cash' AND item_status = 'Deleted')::int AS cash_del_cnt
      FROM public.sales_order_item_audits
      WHERE business_date BETWEEN DATE '2026-09-01' AND DATE '2026-11-28'
    `);
    assert.equal(auditStats.rows_cnt, 134);
    assert.equal(auditStats.bills_cnt, 122);
    assert.equal(auditStats.after_settle_cnt, 9);
    assert.equal(auditStats.cash_del_cnt, 48);

    const { rows: [printStats] } = await pool.query(`
      SELECT
        COUNT(*)::int AS rows_cnt,
        COUNT(*) FILTER (WHERE print_count >= 3)::int AS ge3_cnt
      FROM public.sales_order_print_counts
      WHERE business_date BETWEEN DATE '2026-09-01' AND DATE '2026-11-28'
    `);
    assert.equal(printStats.rows_cnt, 276);
    assert.equal(printStats.ge3_cnt, 17);

    const { rows: [dueStats] } = await pool.query(`
      SELECT COUNT(*)::int AS rows_cnt, ROUND(SUM(remaining_amount))::int AS rem_sum
      FROM public.sales_due_payments
      WHERE business_date BETWEEN DATE '2026-09-01' AND DATE '2026-11-28'
    `);
    assert.equal(dueStats.rows_cnt, 65);
    assert.equal(dueStats.rem_sum, 105057);

    const { rows: [compStats] } = await pool.query(`
      SELECT COUNT(*)::int AS rows_cnt
      FROM public.sales_complimentary_orders
      WHERE business_date BETWEEN DATE '2026-09-01' AND DATE '2026-11-28'
    `);
    assert.equal(compStats.rows_cnt, 136);

    const { rows: [discStats] } = await pool.query(`
      SELECT
        COUNT(*)::int AS rows_cnt,
        COUNT(*) FILTER (WHERE NULLIF(TRIM(reason), '') IS NULL)::int AS blank_reason_cnt
      FROM public.sales_discounted_orders
      WHERE business_date BETWEEN DATE '2026-09-01' AND DATE '2026-11-28'
    `);
    assert.equal(discStats.rows_cnt, 144);
    assert.equal(discStats.blank_reason_cnt, 65);

    const { rows: row3780 } = await pool.query(`
      SELECT order_no, sales_order_id
      FROM public.sales_discounted_orders
      WHERE business_date = DATE '2026-09-28' AND order_no = '3780'
    `);
    assert.equal(row3780.length, 1);
    assert.equal(row3780[0].sales_order_id, null, '#3780 on 2026-09-28 must have sales_order_id IS NULL');

    // 4. sales_orders unchanged (9,112) & #8228 manual edit intact
    const { rows: [ordersStats] } = await pool.query(`
      SELECT COUNT(*)::int AS cnt
      FROM public.sales_orders
      WHERE business_date BETWEEN DATE '2026-09-03' AND DATE '2026-11-28'
    `);
    assert.equal(ordersStats.cnt, 9112, `sales_orders count changed: ${ordersStats.cnt}`);

    const { rows: [edit8228] } = await pool.query(
      `SELECT is_active, invoice_no, business_date::text FROM public.sales_bill_manual_edits WHERE id = $1`,
      [MANUAL_EDIT_PROTECTED_ID]
    );
    assert.ok(edit8228 && edit8228.is_active === true && edit8228.invoice_no === '8228');
  } finally {
    await pool.end();
  }
});

test('Tier 4 Audit 4 (F13): Zero Synthetic Residue, i18n Parity, tsc Clean, & Optional Live Vercel Health', async () => {
  const pool = createPgPool();
  try {
    const residue = await countSyntheticResidue(pool);
    assert.deepEqual(residue, {}, `Synthetic test residue found in live DB: ${JSON.stringify(residue)}`);
  } finally {
    await pool.end();
  }

  const i18n = spawnSync(process.execPath, [path.join(WORKSPACE_ROOT, 'scripts/check-i18n.mjs')], {
    cwd: WORKSPACE_ROOT,
    encoding: 'utf8',
  });
  assert.equal(i18n.status, 0, `check-i18n failed:\n${i18n.stdout}\n${i18n.stderr}`);

  const tsc = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['tsc', '--noEmit'],
    { cwd: WORKSPACE_ROOT, encoding: 'utf8', shell: process.platform === 'win32' }
  );
  assert.equal(tsc.status, 0, `tsc --noEmit failed:\n${tsc.stdout}\n${tsc.stderr}`);

  if (process.env.E2E_VERCEL_URL) {
    const res = await fetch(process.env.E2E_VERCEL_URL);
    assert.equal(res.status, 200, `Live Vercel URL returned ${res.status}`);
  }
});
