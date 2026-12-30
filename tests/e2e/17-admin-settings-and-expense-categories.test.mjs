import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { loadTsModule } from './helpers/ts-loader.mjs';

const ROOT = process.cwd();
const MIG_SQL = fs.readFileSync(
  path.join(ROOT, 'supabase/migrations/20261231020000_admin_expense_categories_cleanup_and_rpc.sql'),
  'utf8'
);

const {
  resolveAdminSection,
  validateCashDeskRules,
  formatCalculationMethodLabel,
  formatTargetTypeLabel,
} = loadTsModule('src/lib/admin/settings-config.ts');

test('PGlite: hard-delete cleanup, case-insensitive unique index, safeupdate, and merge-or-delete RPC', async () => {
  // Static pg-safeupdate guard
  for (const stmt of MIG_SQL.split(';')) {
    const clean = stmt.replace(/--[^\n]*/g, '').trim();
    if (/\bUPDATE\s+(public\.)?[a-z_]+\s+SET\b/i.test(clean) && !/\bWHERE\b/i.test(clean)) {
      assert.fail(`Unqualified UPDATE found:\n${clean.slice(0, 180)}`);
    }
    if (/\bDELETE\s+FROM\s+(public\.)?[a-z_]+/i.test(clean) && !/\bWHERE\b/i.test(clean)) {
      assert.fail(`Unqualified DELETE found:\n${clean.slice(0, 180)}`);
    }
  }

  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE OR REPLACE FUNCTION public.is_admin() RETURNS BOOLEAN LANGUAGE sql AS $$ SELECT false $$;
      CREATE TABLE public.expense_categories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL UNIQUE,
        name_hi TEXT,
        display_order INT DEFAULT 0,
        is_active BOOLEAN DEFAULT true
      );
      CREATE TABLE public.expenses (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        category_id UUID REFERENCES public.expense_categories(id),
        amount NUMERIC(12,2)
      );
      CREATE TABLE public.daily_cash_drawer_entries (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        expense_category_id UUID REFERENCES public.expense_categories(id),
        category_label TEXT
      );
      INSERT INTO public.expense_categories (name, name_hi, display_order) VALUES
        ('Repairs & Maintenance', 'मरम्मत और रखरखाव', 2),
        ('Maintenance & Repairs', 'मरम्मत और रखरखाव', 21),
        ('Staff Welfare', 'स्टाफ कल्याण', 5),
        ('Staff Room Rent & Welfare', 'स्टाफ कमरा व सुविधाएं', 23),
        ('Fuel & Generator', 'ईंधन और जनरेटर', 6),
        ('Camel Care', 'ऊँट देखभाल', 20);
    `);

    // Double-run idempotency
    await db.exec(MIG_SQL);
    await db.exec(MIG_SQL);

    const remaining = await db.query(`SELECT name FROM public.expense_categories ORDER BY name`);
    const names = remaining.rows.map((r) => r.name);
    assert.deepEqual(names, ['Camel Care', 'Repairs & Maintenance', 'Staff Welfare']);

    // Case-insensitive unique index rejects duplicates
    await assert.rejects(
      () => db.query(`INSERT INTO public.expense_categories (name) VALUES ('camel care')`),
      /23505|duplicate key/
    );

    // Non-admin blocked
    const camelId = (await db.query(`SELECT id FROM public.expense_categories WHERE name='Camel Care'`)).rows[0].id;
    const repairsId = (await db.query(`SELECT id FROM public.expense_categories WHERE name='Repairs & Maintenance'`)).rows[0].id;
    await assert.rejects(
      () => db.query(`SELECT public.fn_merge_or_delete_expense_category_atomic($1, NULL, NULL, false)`, [camelId]),
      /ADMIN_REQUIRED/
    );

    // Used category rejects raw delete (CATEGORY_IN_USE)
    await db.query(`INSERT INTO public.expenses (category_id, amount) VALUES ($1, 500)`, [camelId]);
    await db.query(`INSERT INTO public.daily_cash_drawer_entries (expense_category_id, category_label) VALUES ($1, 'Camel Care')`, [camelId]);
    await assert.rejects(
      () => db.query(`SELECT public.fn_merge_or_delete_expense_category_atomic($1, NULL, NULL, true)`, [camelId]),
      /CATEGORY_IN_USE/
    );

    // Merge & delete atomically re-points expenses + drawer entries and deletes source
    const mergeRes = await db.query(
      `SELECT public.fn_merge_or_delete_expense_category_atomic($1, $2, NULL, true) AS res`,
      [camelId, repairsId]
    );
    assert.equal(mergeRes.rows[0].res.movedExpensesCount, 1);
    assert.equal(mergeRes.rows[0].res.movedDrawerEntriesCount, 1);
    const expAfter = await db.query(`SELECT category_id FROM public.expenses`);
    assert.equal(expAfter.rows[0].category_id, repairsId);
    const drawerAfter = await db.query(`SELECT expense_category_id, category_label FROM public.daily_cash_drawer_entries`);
    assert.equal(drawerAfter.rows[0].expense_category_id, repairsId);
    assert.equal(drawerAfter.rows[0].category_label, 'Repairs & Maintenance');
  } finally {
    await db.close();
  }
});

test('Cash Desk Rules validation, legacy ?tab mapping, and human-friendly labels', () => {
  assert.equal(validateCashDeskRules({
    business_day_rollover_time: '02:30',
    paytm_strict_cutover_date: '2026-12-29',
    cashier_self_expense_limit: 1000,
    cash_variance_tolerance: 50,
  }).valid, true);
  assert.equal(validateCashDeskRules({ business_day_rollover_time: '25:00', paytm_strict_cutover_date: '2026-12-29', cashier_self_expense_limit: 1000, cash_variance_tolerance: 50 }).valid, false);
  assert.equal(validateCashDeskRules({ business_day_rollover_time: '02:30', paytm_strict_cutover_date: '2026-02-30', cashier_self_expense_limit: 1000, cash_variance_tolerance: 50 }).valid, false);
  assert.equal(validateCashDeskRules({ business_day_rollover_time: '02:30', paytm_strict_cutover_date: '2026-12-29', cashier_self_expense_limit: -10, cash_variance_tolerance: 50 }).valid, false);

  assert.equal(resolveAdminSection(null, null), 'expense-categories');
  assert.equal(resolveAdminSection(null, 'menu_master'), 'menu-mapping');
  assert.equal(resolveAdminSection(null, 'masters'), 'inventory-categories');
  assert.equal(resolveAdminSection(null, 'cost_rules'), 'cost-rules-targets');
  assert.equal(resolveAdminSection(null, 'targets'), 'cost-rules-targets');
  assert.equal(resolveAdminSection(null, 'users'), 'users');
  assert.equal(resolveAdminSection(null, 'audit'), 'audit-log');
  assert.equal(resolveAdminSection('paytm-pos', 'users'), 'paytm-pos');

  assert.equal(formatCalculationMethodLabel('meter_based', 'en'), 'Meter-Based');
  assert.equal(formatCalculationMethodLabel('meter_based', 'hi'), 'मीटर के अनुसार');
  assert.equal(formatTargetTypeLabel('daily_weekday', 'en'), 'Weekday Target');
  assert.equal(formatTargetTypeLabel('monthly_break_even', 'hi'), 'मासिक ब्रेक-ईवन');
});

test('Static UI/API contracts: Admin auth, active-only pickers, no raw slugs, no missing glyphs, no native <select>, no Devanagari digits', () => {
  const apiFiles = [
    'src/app/api/admin/finance/expense-categories/route.ts',
    'src/app/api/admin/finance/expense-categories/[id]/route.ts',
    'src/app/api/admin/finance/paytm-pos/route.ts',
    'src/app/api/admin/finance/paytm-pos/[posId]/route.ts',
    'src/app/api/admin/finance/cash-desk-rules/route.ts',
    'src/app/api/admin/finance/targets/route.ts',
  ];
  for (const rel of apiFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(src.includes('verifyAdminCaller'), `${rel} must verify Admin caller`);
  }

  const cashDeskApi = fs.readFileSync(path.join(ROOT, 'src/app/api/operations/cash-desk/route.ts'), 'utf8');
  assert.ok(cashDeskApi.includes(".from('expense_categories')") && cashDeskApi.includes(".eq('is_active', true)"));
  const expPage = fs.readFileSync(path.join(ROOT, 'src/app/finance/expenses/page.tsx'), 'utf8');
  assert.ok(expPage.includes(".from('expense_categories')") && expPage.includes(".eq('is_active', true)"));

  const uiFiles = [
    'src/app/admin/page.tsx',
    'src/components/admin/settings/ExpenseCategoriesManager.tsx',
    'src/components/admin/settings/PaytmPosManager.tsx',
    'src/components/admin/settings/CashDeskRulesManager.tsx',
    'src/components/admin/settings/CostRulesTargetsPanel.tsx',
  ];
  for (const rel of uiFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(/<select[\s>]/i.test(src), false, `${rel} must not use native <select>`);
    assert.equal(src.includes('☒'), false, `${rel} must not contain broken glyph ☒`);
  }

  const costPanel = fs.readFileSync(path.join(ROOT, 'src/components/admin/settings/CostRulesTargetsPanel.tsx'), 'utf8');
  assert.ok(costPanel.includes('formatCalculationMethodLabel'));
  assert.ok(costPanel.includes('formatTargetTypeLabel'));
  assert.ok(costPanel.includes("tg.target_type !== 'break_even_health_buffer_percent'"));

  const hiAdmin = fs.readFileSync(path.join(ROOT, 'src/locales/hi/adminSettings.json'), 'utf8');
  assert.equal(/[०-९]/.test(hiAdmin), false, 'Hindi adminSettings must use Arabic digits 0-9 only');
});
