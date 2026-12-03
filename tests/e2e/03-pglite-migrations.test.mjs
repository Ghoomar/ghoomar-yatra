import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

import { WORKSPACE_ROOT } from './helpers/env.mjs';

const MIGRATIONS_DIR = path.join(WORKSPACE_ROOT, 'supabase/migrations');
const BASELINE_LATEST_MIGRATION = '20261126000000_sales_bill_manual_edits_and_canonical_merge.sql';

function getPhase2MigrationFiles() {
  // Scope PGlite Phase 2 idempotency checks to Phase 2 migrations (20261129*),
  // excluding unrelated Nov 30 Purchases/Month-End Count migrations (20261130*).
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f > BASELINE_LATEST_MIGRATION && !f.startsWith('20261130'))
    .sort();
}

const PREREQUISITE_BASE_DDL = `
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA IF NOT EXISTS auth;

CREATE TABLE auth.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text
);

CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION public.update_timestamp() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TABLE public.roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE
);

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id),
  role_id uuid REFERENCES public.roles(id),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module text NOT NULL DEFAULT 'general',
  action text NOT NULL DEFAULT 'manage',
  code text NOT NULL UNIQUE,
  description text
);

CREATE TABLE public.role_permissions (
  role_id uuid REFERENCES public.roles(id) ON DELETE CASCADE,
  permission_id uuid REFERENCES public.permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE public.user_permissions (
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  permission_id uuid REFERENCES public.permissions(id) ON DELETE CASCADE,
  is_granted boolean NOT NULL DEFAULT true,
  PRIMARY KEY (user_id, permission_id)
);

INSERT INTO public.roles(name) VALUES ('Admin'), ('Storekeeper'), ('Cashier'), ('Owner'), ('General Manager');

CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    JOIN public.roles r ON r.id = p.role_id
    WHERE p.id = auth.uid() AND p.is_active = true AND r.name = 'Admin'
  );
$$;

CREATE OR REPLACE FUNCTION public.can_manage_sales_forecast() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT public.is_admin();
$$;

-- Marketing/Orders import prerequisite stubs
CREATE TABLE public.marketing_requests (
  actor_id uuid,
  request_id uuid,
  action text,
  payload jsonb,
  result jsonb,
  created_at timestamptz DEFAULT now(),
  PRIMARY KEY (actor_id, request_id)
);

CREATE TABLE public.sales_import_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_date date NOT NULL,
  revision bigint NOT NULL,
  batch_id uuid,
  checksum text,
  action text,
  actor_id uuid,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  action text,
  entity_type text,
  entity_id text,
  old_values jsonb,
  new_values jsonb,
  created_at timestamptz DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.marketing_assert(p_perm text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
CREATE OR REPLACE FUNCTION public.marketing_lock() RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
CREATE OR REPLACE FUNCTION public.marketing_reconcile(p_action text, p_days date[]) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
CREATE OR REPLACE FUNCTION public.marketing_money_json(p_val jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$ SELECT p_val; $$;

-- Sales baseline tables + legacy duplicate indexes targeted by F1
CREATE TABLE public.sales_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_type text NOT NULL,
  business_date date NOT NULL,
  file_name text NOT NULL,
  file_checksum text NOT NULL,
  record_count integer NOT NULL DEFAULT 0,
  total_net_sales numeric DEFAULT 0,
  total_gross_sales numeric DEFAULT 0,
  raw_metadata jsonb,
  imported_by uuid REFERENCES auth.users(id),
  revision bigint NOT NULL DEFAULT 0,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  CONSTRAINT unique_batch_type_date UNIQUE (business_date, report_type),
  CONSTRAINT sales_import_batches_report_type_check CHECK (
    report_type IN ('ITEM_ORDER_DETAILS', 'ORDERS_MASTER', 'EXECUTIVE_SUMMARY', 'HOURLY_ITEM_SALES', 'MENU_MASTER')
  )
);

CREATE TABLE public.sales_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid REFERENCES public.sales_import_batches(id) ON DELETE CASCADE,
  business_date date NOT NULL,
  invoice_no text NOT NULL,
  order_timestamp timestamptz NOT NULL,
  hour_of_day integer NOT NULL,
  biller text,
  kot_numbers text,
  payment_type text,
  order_type text,
  status text NOT NULL DEFAULT 'Success',
  area text,
  captain_name text,
  customer_name text,
  customer_phone text,
  covers_pax integer DEFAULT 1,
  gross_amount numeric NOT NULL DEFAULT 0,
  discount_amount numeric NOT NULL DEFAULT 0,
  net_sales numeric NOT NULL DEFAULT 0,
  tax_amount numeric NOT NULL DEFAULT 0,
  round_off numeric NOT NULL DEFAULT 0,
  waived_off numeric NOT NULL DEFAULT 0,
  grand_total numeric NOT NULL DEFAULT 0,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  UNIQUE(business_date, invoice_no)
);

CREATE TABLE public.sales_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid REFERENCES public.sales_import_batches(id) ON DELETE CASCADE,
  business_date date NOT NULL,
  invoice_no text NOT NULL,
  hour_of_day integer NOT NULL DEFAULT 12,
  item_name text NOT NULL,
  quantity numeric NOT NULL DEFAULT 1,
  net_sales numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'Success',
  created_at timestamptz DEFAULT now()
);

CREATE INDEX idx_sales_order_items_hour ON public.sales_order_items(hour_of_day);
CREATE INDEX idx_sales_order_items_date ON public.sales_order_items(business_date);

CREATE TABLE public.sales_hourly_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_date date NOT NULL,
  hour_of_day integer NOT NULL,
  item_name text NOT NULL,
  parent_category text,
  category text,
  quantity numeric NOT NULL DEFAULT 0
);

CREATE TABLE public.visitor_counter_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_date date NOT NULL,
  timestamp timestamptz NOT NULL DEFAULT now(),
  increment integer NOT NULL DEFAULT 1
);

-- People / Attendance / Payroll baseline tables
CREATE TABLE public.departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  name_hi text,
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE public.teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  department_id uuid REFERENCES public.departments(id),
  name text NOT NULL,
  name_hi text,
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE public.employee_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid REFERENCES public.teams(id),
  name text NOT NULL,
  name_hi text,
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE public.employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_code text UNIQUE,
  petpooja_emp_id integer UNIQUE,
  name text NOT NULL,
  name_hi text,
  phone text,
  contractor_name text,
  department_id uuid REFERENCES public.departments(id),
  team_id uuid REFERENCES public.teams(id),
  role_id uuid REFERENCES public.employee_roles(id),
  employment_status text NOT NULL DEFAULT 'Active' CHECK (
    employment_status IN ('Active', 'Inactive', 'Left', 'On Leave', 'Resigned', 'Terminated')
  ),
  monthly_salary numeric NOT NULL DEFAULT 0,
  joining_date date NOT NULL DEFAULT CURRENT_DATE,
  leaving_date date,
  bank_name text,
  ifsc_code text,
  bank_branch text,
  bank_account_number text,
  aadhaar_number text,
  pan_number text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Legacy duplicate index targeted by F1
CREATE INDEX idx_employees_petpooja_emp_id ON public.employees(petpooja_emp_id);

CREATE TABLE public.attendance_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_date date NOT NULL,
  file_name text NOT NULL,
  file_checksum text NOT NULL,
  record_count integer NOT NULL DEFAULT 0,
  mapped_count integer NOT NULL DEFAULT 0,
  unmapped_count integer NOT NULL DEFAULT 0,
  fd_count integer NOT NULL DEFAULT 0,
  hd_count integer NOT NULL DEFAULT 0,
  absent_count integer NOT NULL DEFAULT 0,
  report_structure text DEFAULT 'ATTENDANCE_MASTER',
  source text NOT NULL DEFAULT 'petpooja_biometric',
  imported_by uuid REFERENCES auth.users(id),
  raw_metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  business_date date NOT NULL,
  status text NOT NULL,
  shift_multiplier numeric DEFAULT 1,
  source text DEFAULT 'manual',
  petpooja_emp_id integer,
  punch_in text,
  punch_out text,
  working_hours text,
  break_hours text,
  notes text,
  marked_by uuid REFERENCES auth.users(id),
  import_batch_id uuid REFERENCES public.attendance_import_batches(id) ON DELETE SET NULL,
  raw_metadata jsonb,
  penalty_amount numeric DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(employee_id, business_date)
);

CREATE TABLE public.employee_salary_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  salary_month text NOT NULL,
  monthly_salary numeric NOT NULL DEFAULT 0,
  days_in_month integer NOT NULL DEFAULT 30,
  present_days numeric NOT NULL DEFAULT 0,
  allotted_weekly_off numeric,
  pay_days numeric NOT NULL DEFAULT 0,
  per_day_salary numeric NOT NULL DEFAULT 0,
  gross_earned_salary numeric NOT NULL DEFAULT 0,
  attendance_penalties numeric NOT NULL DEFAULT 0,
  manual_deductions numeric NOT NULL DEFAULT 0,
  total_deductions numeric NOT NULL DEFAULT 0,
  net_earned_salary numeric NOT NULL DEFAULT 0,
  previous_pending_salary numeric NOT NULL DEFAULT 0,
  total_salary_due numeric NOT NULL DEFAULT 0,
  closing_pending_salary numeric,
  status text NOT NULL DEFAULT 'draft',
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(employee_id, salary_month)
);

CREATE INDEX idx_salary_periods_employee ON public.employee_salary_periods(employee_id);

CREATE TABLE public.employee_salary_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  salary_period_id uuid REFERENCES public.employee_salary_periods(id) ON DELETE SET NULL,
  salary_month text NOT NULL DEFAULT '2099-01',
  amount numeric NOT NULL,
  payment_date date NOT NULL DEFAULT CURRENT_DATE,
  payment_mode text DEFAULT 'Cash',
  notes text,
  recorded_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.employee_financial_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE
);

CREATE TABLE public.employee_uniform_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE
);

CREATE TABLE public.employee_uniform_issue_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_id uuid REFERENCES public.employee_uniform_issues(id) ON DELETE CASCADE
);

CREATE TABLE public.tips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_date date NOT NULL
);
`;

test('Stage A3 (PGlite PG 17): Phase 2 SQL migrations execute idempotently and satisfy F1-F4/F9/F10/F11 invariants', async (t) => {
  const phase2Files = getPhase2MigrationFiles();
  assert.ok(
    phase2Files.length > 0,
    `No Phase 2 SQL migrations found in supabase/migrations after ${BASELINE_LATEST_MIGRATION}`
  );

  const db = new PGlite();
  t.after(() => db.close());

  const pgVer = (await db.query("SELECT current_setting('server_version_num')::int AS v")).rows[0].v;
  assert.equal(Math.floor(pgVer / 10000), 17, 'PGlite must run PostgreSQL 17');

  await db.exec(PREREQUISITE_BASE_DDL);

  // Execute Phase 2 migrations once
  for (const file of phase2Files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    await db.exec(sql);
  }

  // T1-F1-05 / T2-F1-01: Re-execute Phase 2 migrations to verify idempotency
  for (const file of phase2Files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    await db.exec(sql);
  }

  // F1: Unused/duplicate index drops & 5 composite indexes & no raw_metadata on new Phase 2 tables
  const indexesRes = await db.query(
    "SELECT tablename, indexname FROM pg_indexes WHERE schemaname = 'public'"
  );
  const idxNames = new Set(indexesRes.rows.map((r) => r.indexname));
  assert.equal(idxNames.has('idx_sales_order_items_hour'), false, 'idx_sales_order_items_hour must be dropped');
  assert.equal(idxNames.has('idx_employees_petpooja_emp_id'), false, 'idx_employees_petpooja_emp_id must be dropped');
  assert.equal(idxNames.has('idx_salary_periods_employee'), false, 'idx_salary_periods_employee must be dropped');

  for (const expectedIdx of [
    'idx_sales_order_items_date_invoice',
    'idx_visitor_counter_events_business_date',
    'idx_sales_orders_date_timestamp_desc',
    'idx_attendance_petpooja_emp_date',
    'idx_salary_payments_emp_date_created',
  ]) {
    assert.ok(idxNames.has(expectedIdx), `Missing required F1 composite index: ${expectedIdx}`);
  }

  const rawMetaCols = await db.query(`
    SELECT table_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_name = 'raw_metadata'
      AND table_name IN (
        'sales_kot_items',
        'sales_multiday_import_batches',
        'sales_complimentary_orders',
        'sales_discounted_orders',
        'sales_due_payments',
        'sales_order_print_counts',
        'sales_order_item_audits',
        'attendance_override_logs',
        'shifts'
      )
  `);
  assert.equal(rawMetaCols.rows.length, 0, 'New Phase 2 tables must NOT carry raw_metadata JSONB');

  // F2: sales_orders extended cols + sales_kot_items duplicate line_index + nullable sales_order_id + ON DELETE SET NULL
  const orderInsert = await db.query(`
    INSERT INTO public.sales_orders (
      business_date, invoice_no, order_timestamp, hour_of_day, order_type, sub_order_type, kot_numbers, tip_amount, cancel_reason
    ) VALUES (
      '2099-01-10', 'TEST-E2E-1', '2099-01-10T20:00:00+05:30', 20, 'Delivery(Parcel)', 'Snacks Stall', '501', 150.50, 'Guest note'
    ) RETURNING id
  `);
  const orderId = orderInsert.rows[0].id;

  const batchId = (
    await db.query(`
      INSERT INTO public.sales_import_batches (
        report_type, business_date, file_name, file_checksum, record_count
      ) VALUES (
        'KOT_ITEMWISE', '2099-01-10', 'TEST-E2E-kot.xlsx', 'chk-1', 3
      ) RETURNING id
    `)
  ).rows[0].id;

  await db.query(
    `
    INSERT INTO public.sales_kot_items (
      batch_id, sales_order_id, business_date, kot_id, item_name, qty, price, item_status, punch_time, line_index
    ) VALUES
      ($1, $2, '2099-01-10', '501', 'Tandoori Roti', 2, 30, 'Success', '2099-01-10T20:05:00+05:30', 0),
      ($1, $2, '2099-01-10', '501', 'Tandoori Roti', 1, 30, 'Success', '2099-01-10T20:05:00+05:30', 1),
      ($1, NULL, '2099-01-10', '999', 'Paneer Tikka', 1, 320, 'Cancelled', '2099-01-10T20:10:00+05:30', 0)
    `,
    [batchId, orderId]
  );

  // Deleting parent sales_orders sets sales_kot_items.sales_order_id = NULL
  await db.query('DELETE FROM public.sales_orders WHERE id = $1', [orderId]);
  const orphanedKot = await db.query(
    "SELECT count(*)::int AS cnt FROM public.sales_kot_items WHERE business_date = '2099-01-10' AND sales_order_id IS NULL"
  );
  assert.equal(orphanedKot.rows[0].cnt, 3);

  // F3: 5 Multi-Day tables exist & support overlapping batches, C31 across dates, 7-part audit key, nullable sales_order_id
  for (const tbl of [
    'sales_multiday_import_batches',
    'sales_complimentary_orders',
    'sales_discounted_orders',
    'sales_due_payments',
    'sales_order_print_counts',
    'sales_order_item_audits',
  ]) {
    const ex = await db.query(
      "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1",
      [tbl]
    );
    assert.equal(ex.rows.length, 1, `Missing Phase 2 table: ${tbl}`);
  }

  await db.query(`
    INSERT INTO public.sales_complimentary_orders (business_date, order_no, created_date, grand_total, sales_order_id)
    VALUES
      ('2099-01-10', 'C31', '2099-01-10', 210, NULL),
      ('2099-01-11', 'C31', '2099-01-11', 350, NULL)
  `);

  // F4/F9: Shifts seeded + arrival delta + override protection + exempt exclusion in fn_import_biometric_attendance_atomic
  const shiftCount = (await db.query('SELECT count(*)::int AS cnt FROM public.shifts')).rows[0].cnt;
  assert.ok(shiftCount >= 4, 'Default shifts must be seeded');

  const lateDelta = (
    await db.query("SELECT public.fn_compute_arrival_delta_minutes('01:15 AM', TIME '23:30:00') AS d")
  ).rows[0].d;
  assert.equal(lateDelta, 105, 'Overnight PM->AM arrival delta must wrap across midnight accurately');

  const exemptEmpId = (
    await db.query(
      "INSERT INTO public.employees (petpooja_emp_id, name, monthly_salary, employment_status, is_attendance_exempt) VALUES (1, 'Nihaar Tyagi', 0, 'Active', true) RETURNING id"
    )
  ).rows[0].id;

  const testEmpId = (
    await db.query(
      "INSERT INTO public.employees (petpooja_emp_id, name, monthly_salary, employment_status) VALUES (990001, 'TEST-E2E-Emp', 10000, 'Active') RETURNING id"
    )
  ).rows[0].id;

  await db.query(
    `
    INSERT INTO public.attendance (
      employee_id, business_date, status, shift_multiplier, source, petpooja_emp_id, is_admin_override
    ) VALUES ($1, '2099-01-10', 'FD', 1.0, 'admin_override', 990001, true)
    `,
    [testEmpId]
  );

  await db.query(
    `SELECT public.fn_import_biometric_attendance_atomic($1::jsonb, $2::jsonb, true)`,
    [
      JSON.stringify({
        business_date: '2099-01-10',
        file_name: 'TEST-E2E-attendo.xlsx',
        file_checksum: 'test-e2e-checksum',
        record_count: 2,
        mapped_count: 2,
        unmapped_count: 0,
        fd_count: 1,
        hd_count: 0,
        absent_count: 1,
      }),
      JSON.stringify([
        {
          employee_id: exemptEmpId,
          business_date: '2099-01-10',
          status: 'FD',
          shift_multiplier: 1,
          source: 'petpooja_biometric',
          petpooja_emp_id: 1,
        },
        {
          employee_id: testEmpId,
          business_date: '2099-01-10',
          status: 'Absent',
          shift_multiplier: 0,
          source: 'petpooja_biometric',
          petpooja_emp_id: 990001,
        },
      ]),
    ]
  );

  const exemptAttCount = (
    await db.query('SELECT count(*)::int AS cnt FROM public.attendance WHERE employee_id = $1', [exemptEmpId])
  ).rows[0].cnt;
  assert.equal(exemptAttCount, 0, 'Exempt employee must be skipped by fn_import_biometric_attendance_atomic');

  const postImportAtt = await db.query(
    "SELECT status, is_admin_override FROM public.attendance WHERE employee_id = $1 AND business_date = '2099-01-10'",
    [testEmpId]
  );
  assert.equal(postImportAtt.rows[0].status, 'FD', 'Re-import must NEVER overwrite Admin-overridden attendance');
  assert.equal(postImportAtt.rows[0].is_admin_override, true);

  // F10: Guardrail 2 leaving_date auto-sync (ignores Absent, uses latest FD/HD, clears on re-join)
  await db.query(
    `
    INSERT INTO public.attendance (employee_id, business_date, status, shift_multiplier, source, petpooja_emp_id)
    VALUES ($1, '2099-01-11', 'Absent', 0, 'petpooja_biometric', 990001)
    `,
    [testEmpId]
  );
  await db.query("UPDATE public.employees SET employment_status = 'Left' WHERE id = $1", [testEmpId]);
  const leftEmp = (
    await db.query('SELECT leaving_date::text FROM public.employees WHERE id = $1', [testEmpId])
  ).rows[0];
  assert.equal(leftEmp.leaving_date, '2099-01-10', 'leaving_date must use latest FD/HD and ignore Absent');

  await db.query("UPDATE public.employees SET employment_status = 'Active' WHERE id = $1", [testEmpId]);
  const rejoinedEmp = (
    await db.query('SELECT leaving_date FROM public.employees WHERE id = $1', [testEmpId])
  ).rows[0];
  assert.equal(rejoinedEmp.leaving_date, null, 'Re-joining Active must clear leaving_date');

  const histEvents = (
    await db.query(
      'SELECT event_type FROM public.employee_employment_history WHERE employee_id = $1 ORDER BY created_at ASC',
      [testEmpId]
    )
  ).rows.map((r) => r.event_type);
  assert.deepEqual(histEvents, ['joined', 'left', 'rejoined']);

  // F11: fn_reallocate_employee_salary_fifo allocates oldest unpaid month first + advance carry
  await db.query(
    `
    INSERT INTO public.employee_salary_periods (
      employee_id, salary_month, monthly_salary, days_in_month, present_days, pay_days, per_day_salary, gross_earned_salary, net_earned_salary, total_salary_due
    ) VALUES
      ($1, '2099-01', 5000, 31, 31, 31, 161.29, 5000, 5000, 5000),
      ($1, '2099-02', 8000, 28, 28, 28, 285.71, 8000, 8000, 8000)
    `,
    [testEmpId]
  );

  await db.query(
    `
    INSERT INTO public.employee_salary_payments (employee_id, amount, payment_date, payment_mode)
    VALUES
      ($1, 3000, '2099-02-05', 'Cash'),
      ($1, 4000, '2099-02-10', 'UPI'),
      ($1, 10000, '2099-02-15', 'Cash')
    `,
    [testEmpId]
  );

  await db.query('SELECT public.fn_reallocate_employee_salary_fifo($1)', [testEmpId]);

  const periodsAfterFifo = (
    await db.query(
      'SELECT salary_month, paid_amount::numeric::float8 AS paid, pending_balance::numeric::float8 AS pending, payment_status FROM public.employee_salary_periods WHERE employee_id = $1 ORDER BY salary_month',
      [testEmpId]
    )
  ).rows;
  assert.equal(periodsAfterFifo[0].paid, 5000);
  assert.equal(periodsAfterFifo[0].pending, 0);
  assert.equal(periodsAfterFifo[0].payment_status, 'Cleared');
  assert.equal(periodsAfterFifo[1].paid, 8000);
  assert.equal(periodsAfterFifo[1].pending, 0);
  assert.equal(periodsAfterFifo[1].payment_status, 'Overpaid / Advance');

  const advRes = await db.query(
    'SELECT COALESCE(SUM(unallocated_advance), 0)::numeric::float8 AS adv FROM public.employee_salary_payments WHERE employee_id = $1',
    [testEmpId]
  );
  assert.equal(advRes.rows[0].adv, 4000, 'Excess ₹4,000 above ₹13,000 total payable must record as unallocated_advance');
});
