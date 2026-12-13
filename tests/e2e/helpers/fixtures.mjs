import assert from 'node:assert/strict';

export const MANUAL_EDIT_PROTECTED_ID = '5b5162d6-2192-4f5d-88c1-15499bcd8fc4';

async function getExistingTablesSet(pool) {
  const res = await pool.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
  `);
  return new Set(res.rows.map((r) => r.table_name));
}

async function getTableColumnsSet(pool, tableName) {
  const res = await pool.query(
    `
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = $1
    `,
    [tableName]
  );
  return new Set(res.rows.map((r) => r.column_name));
}

/**
 * Captures a read-only baseline snapshot of protected production records and non-synthetic counts:
 * - public.sales_bill_manual_edits (id = 5b5162d6-2192-4f5d-88c1-15499bcd8fc4, 2026-11-25 #8228)
 * - Non-synthetic row counts for sales_orders, sales_kot_items (if exists), attendance, employee_salary_periods (2026-09, 2026-10, 2026-11)
 */
export async function captureLiveBaselineSnapshot(pool) {
  const tables = await getExistingTablesSet(pool);

  let manualEdit8228 = null;
  if (tables.has('sales_bill_manual_edits')) {
    const res = await pool.query(
      `
      SELECT
        id::text,
        sales_order_id::text,
        business_date::text,
        invoice_no,
        override_covers_pax,
        override_order_type,
        override_area,
        override_payment_type,
        override_customer_name,
        override_customer_phone,
        override_status,
        override_notes,
        reason,
        is_active,
        reverted_at::text
      FROM public.sales_bill_manual_edits
      WHERE id = $1
      `,
      [MANUAL_EDIT_PROTECTED_ID]
    );
    manualEdit8228 = res.rows[0] || null;
  }

  const counts = {
    sales_orders: null,
    sales_kot_items: null,
    attendance: null,
    employee_salary_periods_sep_oct_nov: null,
    employees: null,
  };

  if (tables.has('sales_orders')) {
    const r = await pool.query(`
      SELECT count(*)::int AS cnt
      FROM public.sales_orders
      WHERE business_date < DATE '2099-01-01'
        AND invoice_no NOT LIKE 'TEST-E2E-%'
    `);
    counts.sales_orders = r.rows[0].cnt;
  }

  if (tables.has('sales_kot_items')) {
    const r = await pool.query(`
      SELECT count(*)::int AS cnt
      FROM public.sales_kot_items
      WHERE business_date < DATE '2099-01-01'
        AND COALESCE(item_name, '') NOT LIKE 'TEST-E2E-%'
    `);
    counts.sales_kot_items = r.rows[0].cnt;
  }

  if (tables.has('attendance')) {
    const cols = await getTableColumnsSet(pool, 'attendance');
    const empFilter = cols.has('petpooja_emp_id')
      ? 'AND (petpooja_emp_id IS NULL OR petpooja_emp_id < 990000)'
      : '';
    const r = await pool.query(`
      SELECT count(*)::int AS cnt
      FROM public.attendance
      WHERE business_date < DATE '2099-01-01'
        ${empFilter}
    `);
    counts.attendance = r.rows[0].cnt;
  }

  if (tables.has('employees')) {
    const empCols = await getTableColumnsSet(pool, 'employees');
    const conds = ["COALESCE(name, '') NOT LIKE 'TEST-E2E-%'"];
    if (empCols.has('petpooja_emp_id')) {
      conds.push('(petpooja_emp_id IS NULL OR petpooja_emp_id < 990000)');
    }
    if (empCols.has('employee_code')) {
      conds.push("COALESCE(employee_code, '') NOT LIKE 'TEST-E2E-%'");
    }
    const r = await pool.query(`
      SELECT count(*)::int AS cnt
      FROM public.employees
      WHERE ${conds.join(' AND ')}
    `);
    counts.employees = r.rows[0].cnt;
  }

  if (tables.has('employee_salary_periods') && tables.has('employees')) {
    const empCols = await getTableColumnsSet(pool, 'employees');
    const synthConds = ["COALESCE(e.name, '') NOT LIKE 'TEST-E2E-%'"];
    if (empCols.has('petpooja_emp_id')) {
      synthConds.push('(e.petpooja_emp_id IS NULL OR e.petpooja_emp_id < 990000)');
    }
    if (empCols.has('employee_code')) {
      synthConds.push("COALESCE(e.employee_code, '') NOT LIKE 'TEST-E2E-%'");
    }
    const r = await pool.query(`
      SELECT count(*)::int AS cnt
      FROM public.employee_salary_periods p
      JOIN public.employees e ON e.id = p.employee_id
      WHERE p.salary_month IN ('2026-09', '2026-10', '2026-11')
        AND ${synthConds.join(' AND ')}
    `);
    counts.employee_salary_periods_sep_oct_nov = r.rows[0].cnt;
  }

  return {
    capturedAt: new Date().toISOString(),
    manualEdit8228,
    counts,
  };
}

/**
 * Asserts that protected #8228 manual edit and all non-synthetic production counts remain immutable.
 */
export async function assertBaselineSnapshotIntact(pool, before) {
  assert.ok(before, 'Baseline snapshot must exist');
  const after = await captureLiveBaselineSnapshot(pool);

  assert.ok(before.manualEdit8228, `Protected manual edit ${MANUAL_EDIT_PROTECTED_ID} must exist before test`);
  assert.ok(after.manualEdit8228, `Protected manual edit ${MANUAL_EDIT_PROTECTED_ID} must exist after test`);
  assert.equal(after.manualEdit8228.is_active, true, 'Protected #8228 manual edit must remain active');
  assert.equal(after.manualEdit8228.invoice_no, '8228');
  assert.equal(after.manualEdit8228.business_date, '2026-11-25');
  assert.deepEqual(
    after.manualEdit8228,
    before.manualEdit8228,
    'Protected sales_bill_manual_edits row (#8228) was mutated!'
  );

  assert.deepEqual(
    after.counts,
    before.counts,
    `Non-synthetic production row counts changed! Before=${JSON.stringify(before.counts)}, After=${JSON.stringify(after.counts)}`
  );

  return after;
}

/**
 * Read-only scan for any leftover synthetic TEST-E2E-* / 2099-* / petpooja_emp_id >= 990000 residue.
 */
export async function countSyntheticResidue(pool) {
  const tables = await getExistingTablesSet(pool);
  const residue = {};

  async function countIfTable(tableName, whereSql) {
    if (!tables.has(tableName)) return;
    const res = await pool.query(`SELECT count(*)::int AS cnt FROM public.${tableName} WHERE ${whereSql}`);
    if (res.rows[0].cnt > 0) {
      residue[tableName] = res.rows[0].cnt;
    }
  }

  await countIfTable('sales_orders', "business_date >= DATE '2099-01-01' OR invoice_no LIKE 'TEST-E2E-%'");
  await countIfTable('sales_order_items', "business_date >= DATE '2099-01-01' OR invoice_no LIKE 'TEST-E2E-%'");
  await countIfTable('sales_kot_items', "business_date >= DATE '2099-01-01' OR item_name LIKE 'TEST-E2E-%'");
  await countIfTable('sales_import_batches', "business_date >= DATE '2099-01-01' OR file_name LIKE 'TEST-E2E-%'");
  await countIfTable('sales_import_revisions', "business_date >= DATE '2099-01-01'");
  await countIfTable('sales_multiday_import_batches', "file_name LIKE 'TEST-E2E-%' OR date_from >= DATE '2099-01-01'");
  await countIfTable('sales_complimentary_orders', "business_date >= DATE '2099-01-01' OR order_no LIKE 'TEST-E2E-%'");
  await countIfTable('sales_discounted_orders', "business_date >= DATE '2099-01-01' OR order_no LIKE 'TEST-E2E-%'");
  await countIfTable('sales_due_payments', "business_date >= DATE '2099-01-01' OR invoice_no LIKE 'TEST-E2E-%'");
  await countIfTable('sales_order_print_counts', "business_date >= DATE '2099-01-01' OR invoice_no LIKE 'TEST-E2E-%'");
  await countIfTable('sales_order_item_audits', "business_date >= DATE '2099-01-01' OR invoice_no LIKE 'TEST-E2E-%'");
  await countIfTable(
    'sales_bill_manual_edits',
    "(business_date >= DATE '2099-01-01' OR invoice_no LIKE 'TEST-E2E-%' OR reason LIKE 'TEST-E2E-%') AND id <> '5b5162d6-2192-4f5d-88c1-15499bcd8fc4'"
  );
  await countIfTable('attendance', "business_date >= DATE '2099-01-01' OR COALESCE(petpooja_emp_id, 0) >= 990000");
  await countIfTable('attendance_import_batches', "business_date >= DATE '2099-01-01' OR file_name LIKE 'TEST-E2E-%'");
  await countIfTable('employee_salary_periods', "salary_month >= '2099-01'");
  await countIfTable('employee_salary_payments', "payment_date >= DATE '2099-01-01' OR COALESCE(salary_month, '') >= '2099-01'");
  await countIfTable('employee_employment_history', "effective_date >= DATE '2099-01-01'");

  if (tables.has('employees')) {
    const cols = await getTableColumnsSet(pool, 'employees');
    const empWhere = ["name LIKE 'TEST-E2E-%'"];
    if (cols.has('petpooja_emp_id')) empWhere.push('petpooja_emp_id >= 990000');
    if (cols.has('employee_code')) empWhere.push("employee_code LIKE 'TEST-E2E-%'");
    await countIfTable('employees', empWhere.join(' OR '));
  }

  if (tables.has('shifts')) {
    await countIfTable('shifts', "name LIKE 'TEST-E2E-%'");
  }

  return residue;
}

/**
 * Reverse-FK cleanup of all synthetic test data safely checking table/column existence via information_schema first.
 * Protected #8228 row and real historical data are strictly untouched.
 */
export async function cleanupSyntheticFixtures(pool) {
  const tables = await getExistingTablesSet(pool);
  const deleted = {};

  async function safeDelete(tableName, whereSql, params = []) {
    if (!tables.has(tableName)) return 0;
    const res = await pool.query(`DELETE FROM public.${tableName} WHERE ${whereSql}`, params);
    if (res.rowCount > 0) {
      deleted[tableName] = (deleted[tableName] || 0) + res.rowCount;
    }
    return res.rowCount;
  }

  // Resolve synthetic employee IDs first
  let syntheticEmployeeIds = [];
  if (tables.has('employees')) {
    const empCols = await getTableColumnsSet(pool, 'employees');
    const conds = ["name LIKE 'TEST-E2E-%'"];
    if (empCols.has('petpooja_emp_id')) conds.push('petpooja_emp_id >= 990000');
    if (empCols.has('employee_code')) conds.push("employee_code LIKE 'TEST-E2E-%'");
    const empRes = await pool.query(`SELECT id::text FROM public.employees WHERE ${conds.join(' OR ')}`);
    syntheticEmployeeIds = empRes.rows.map((r) => r.id);
  }

  // 1. Multi-day sales child tables first
  for (const tbl of [
    'sales_order_item_audits',
    'sales_order_print_counts',
    'sales_due_payments',
    'sales_discounted_orders',
    'sales_complimentary_orders',
  ]) {
    if (!tables.has(tbl)) continue;
    const cols = await getTableColumnsSet(pool, tbl);
    const conds = [];
    if (cols.has('business_date')) conds.push("business_date >= DATE '2099-01-01'");
    if (cols.has('invoice_no')) conds.push("invoice_no LIKE 'TEST-E2E-%'");
    if (cols.has('order_no')) conds.push("order_no LIKE 'TEST-E2E-%'");
    if (cols.has('reason')) conds.push("reason LIKE 'TEST-E2E-%'");
    if (cols.has('batch_id') && tables.has('sales_multiday_import_batches')) {
      conds.push("batch_id IN (SELECT id FROM public.sales_multiday_import_batches WHERE file_name LIKE 'TEST-E2E-%' OR date_from >= DATE '2099-01-01')");
    }
    if (conds.length > 0) {
      await safeDelete(tbl, conds.join(' OR '));
    }
  }

  if (tables.has('sales_multiday_import_batches')) {
    await safeDelete('sales_multiday_import_batches', "file_name LIKE 'TEST-E2E-%' OR date_from >= DATE '2099-01-01'");
  }

  if (tables.has('sales_multiday_coverage')) {
    await safeDelete('sales_multiday_coverage', "covered_through_date >= DATE '2099-01-01'");
  }

  // 2. Daily sales child tables
  await safeDelete(
    'sales_bill_manual_edits',
    "(business_date >= DATE '2099-01-01' OR invoice_no LIKE 'TEST-E2E-%' OR reason LIKE 'TEST-E2E-%') AND id <> $1",
    [MANUAL_EDIT_PROTECTED_ID]
  );

  if (tables.has('sales_kot_items')) {
    await safeDelete('sales_kot_items', "business_date >= DATE '2099-01-01' OR item_name LIKE 'TEST-E2E-%'");
  }
  await safeDelete('sales_order_items', "business_date >= DATE '2099-01-01' OR invoice_no LIKE 'TEST-E2E-%'");
  await safeDelete('sales_hourly_items', "business_date >= DATE '2099-01-01'");
  await safeDelete('sales_orders', "business_date >= DATE '2099-01-01' OR invoice_no LIKE 'TEST-E2E-%'");
  await safeDelete('sales_import_batches', "business_date >= DATE '2099-01-01' OR file_name LIKE 'TEST-E2E-%'");

  if (tables.has('sales_import_revisions')) {
    const { rows: revCntRows } = await pool.query(
      `SELECT count(*)::int AS cnt FROM public.sales_import_revisions WHERE business_date >= DATE '2099-01-01'`
    );
    if (revCntRows[0].cnt > 0) {
      const { rows: trigRows } = await pool.query(`
        SELECT 1
        FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname = 'sales_import_revisions'
          AND t.tgname = 'revisions_immutable'
          AND t.tgenabled <> 'D'
      `);
      if (trigRows.length > 0 && typeof pool.connect === 'function') {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query('ALTER TABLE public.sales_import_revisions DISABLE TRIGGER revisions_immutable');
          const delRes = await client.query(
            `DELETE FROM public.sales_import_revisions WHERE business_date >= DATE '2099-01-01'`
          );
          await client.query('ALTER TABLE public.sales_import_revisions ENABLE TRIGGER revisions_immutable');
          await client.query('COMMIT');
          if (delRes.rowCount > 0) {
            deleted.sales_import_revisions = (deleted.sales_import_revisions || 0) + delRes.rowCount;
          }
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      } else {
        await safeDelete('sales_import_revisions', "business_date >= DATE '2099-01-01'");
      }
    }
  }

  // 3. Payroll & Attendance child tables (reverse FK)
  if (tables.has('employee_salary_payment_allocations')) {
    const cols = await getTableColumnsSet(pool, 'employee_salary_payment_allocations');
    const allocConds = [];
    if (tables.has('employee_salary_periods')) {
      allocConds.push(
        `salary_period_id IN (SELECT id FROM public.employee_salary_periods WHERE salary_month >= '2099-01' OR employee_id = ANY($1::uuid[]))`
      );
    }
    if (tables.has('employee_salary_payments')) {
      const payCols = await getTableColumnsSet(pool, 'employee_salary_payments');
      const payMonthCond = payCols.has('salary_month') ? "OR COALESCE(salary_month, '') >= '2099-01' " : '';
      allocConds.push(
        `payment_id IN (SELECT id FROM public.employee_salary_payments WHERE payment_date >= DATE '2099-01-01' ${payMonthCond}OR employee_id = ANY($1::uuid[]))`
      );
    }
    if (cols.has('employee_id')) {
      allocConds.push('employee_id = ANY($1::uuid[])');
    }
    if (allocConds.length > 0) {
      await safeDelete('employee_salary_payment_allocations', allocConds.join(' OR '), [syntheticEmployeeIds]);
    }
  }

  if (tables.has('employee_salary_payments')) {
    const payCols = await getTableColumnsSet(pool, 'employee_salary_payments');
    const payMonthCond = payCols.has('salary_month') ? "OR COALESCE(salary_month, '') >= '2099-01' " : '';
    await safeDelete(
      'employee_salary_payments',
      `payment_date >= DATE '2099-01-01' ${payMonthCond}OR employee_id = ANY($1::uuid[])`,
      [syntheticEmployeeIds]
    );
  }

  if (tables.has('employee_salary_periods')) {
    await safeDelete(
      'employee_salary_periods',
      "salary_month >= '2099-01' OR employee_id = ANY($1::uuid[])",
      [syntheticEmployeeIds]
    );
  }

  if (tables.has('attendance_override_logs')) {
    const conds = ["COALESCE(reason, '') LIKE 'TEST-E2E-%'"];
    const params = [];
    if (syntheticEmployeeIds.length > 0) {
      params.push(syntheticEmployeeIds);
      conds.push(`employee_id = ANY($${params.length}::uuid[])`);
    }
    const cols = await getTableColumnsSet(pool, 'attendance_override_logs');
    if (cols.has('business_date')) {
      conds.push("business_date >= DATE '2099-01-01'");
    }
    await safeDelete('attendance_override_logs', conds.join(' OR '), params);
  }

  if (tables.has('attendance')) {
    const cols = await getTableColumnsSet(pool, 'attendance');
    const conds = ["business_date >= DATE '2099-01-01'"];
    const params = [];
    if (cols.has('petpooja_emp_id')) {
      conds.push('petpooja_emp_id >= 990000');
    }
    if (syntheticEmployeeIds.length > 0) {
      params.push(syntheticEmployeeIds);
      conds.push(`employee_id = ANY($${params.length}::uuid[])`);
    }
    await safeDelete('attendance', conds.join(' OR '), params);
  }

  if (tables.has('attendance_import_batches')) {
    await safeDelete('attendance_import_batches', "business_date >= DATE '2099-01-01' OR file_name LIKE 'TEST-E2E-%'");
  }

  if (tables.has('employee_employment_history')) {
    await safeDelete(
      'employee_employment_history',
      "effective_date >= DATE '2099-01-01' OR employee_id = ANY($1::uuid[])",
      [syntheticEmployeeIds]
    );
  }

  if (tables.has('employees') && syntheticEmployeeIds.length > 0) {
    await safeDelete('employees', 'id = ANY($1::uuid[])', [syntheticEmployeeIds]);
  }

  if (tables.has('shifts')) {
    await safeDelete('shifts', "name LIKE 'TEST-E2E-%'");
  }

  return deleted;
}
