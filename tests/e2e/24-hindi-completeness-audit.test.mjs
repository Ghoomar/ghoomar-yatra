import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { WORKSPACE_ROOT } from './helpers/env.mjs';

function flattenLeaves(obj, prefix = '', out = new Map()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenLeaves(v, key, out);
    } else {
      out.set(key, String(v));
    }
  }
  return out;
}

// Strict tightly-scoped allowlist for Hindi locale values that intentionally contain no Devanagari
const ALLOW_NO_DEVANAGARI_KEYS = new Set([
  'account.json:preferences.englishLabel',
  'account.json:preferences.englishGlyph',
  'common.json:language.en',
  'common.json:datePicker.manualEntryHint',
  'attendance.json:table.petpoojaId',
  'attendance.json:import.enterHint',
  'attendance.json:import.escHint',
  'finance.json:sales.import.queue.enterHint',
  'finance.json:sales.import.queue.escHint',
  'finance.json:sales.import.shortPills.kot',
  'finance.json:sales.analytics.kpis.taxesCollected',
  'finance.json:sales.paytm.modes.colMdr',
  'finance.json:sales.paytm.modes.colGst',
  'finance.json:sales.paytm.txns.colFee',
  'finance.json:sales.insights.paymentModes.upi',
  'finance.json:sales.billDrawer.kotPill',
  'finance.json:sales.billDrawer.rawPosAlias',
  'gate.json:vehicles.digitsLabel',
  'gate.json:vehicles.lettersPlaceholder',
  'gate.json:regions.UP16',
  'gate.json:regions.UP21',
  'gate.json:regions.UP22',
  'gate.json:regions.UP23',
  'gate.json:regions.DL',
  'gate.json:regions.HR',
  'gate.json:regions.UK',
  'inventory.json:closing.reviewRollbackRow',
  'inventory.json:modal.conversionFormula',
  'inventory.json:stock.table.sku',
  'inventory.json:count.table.sku',
  'inventory.json:locations.safeguards.stockTableSku',
  'inventory.json:variance.colItemCode',
  'operations.json:uniforms.skuCol',
  'people.json:employees.table.petpoojaId',
  'people.json:modal.petpoojaId',
  'people.json:attendance.monthly.mobileTotalsPill',
  'people.json:attendance.monthly.legend.oneHalf',
  'people.json:attendance.fdFilter',
  'people.json:attendance.hdFilter',
  'people.json:attendance.petpoojaIdCol',
  'people.json:drawer.paymentMethods.UPI',
  'people.json:paymentModal.methods.UPI',
  'reports.json:salesLineGraph.gstTax',
  'reports.json:monthEndSummary.itemControl.costPaxCol',
  'reports.json:monthEndSummary.weekly.paxCol',
  'reports.json:monthEndSummary.weekly.lpg',
]);

test('All 17 src/locales/hi/*.json files contain zero untranslated English, zero mojibake, and zero Devanagari digits', () => {
  const enDir = path.join(WORKSPACE_ROOT, 'src/locales/en');
  const hiDir = path.join(WORKSPACE_ROOT, 'src/locales/hi');
  const files = fs.readdirSync(enDir).filter((f) => f.endsWith('.json')).sort();
  assert.equal(files.length, 17, 'Expected 17 locale namespace files');

  const untranslated = [];
  for (const file of files) {
    const enRaw = fs.readFileSync(path.join(enDir, file), 'utf8');
    const hiRaw = fs.readFileSync(path.join(hiDir, file), 'utf8');
    assert.equal(/[\u0966-\u096F]/.test(hiRaw), false, `${file} contains Devanagari digits ०-९`);
    assert.equal(/(à¤|à¥|â‚¹|â†|Ã)/.test(hiRaw), false, `${file} contains mojibake`);

    const enMap = flattenLeaves(JSON.parse(enRaw));
    const hiMap = flattenLeaves(JSON.parse(hiRaw));
    assert.equal(hiMap.size, enMap.size, `Key count mismatch in ${file}`);

    for (const [k, enVal] of enMap) {
      const hiVal = hiMap.get(k);
      assert.ok(hiVal && hiVal.trim().length > 0, `Blank HI value in ${file}:${k}`);
      const id = `${file}:${k}`;
      const stripped = hiVal.replace(/\{[a-zA-Z0-9_]+\}/g, '').replace(/[₹0-9.,:+\-\/%×x#()—–!?'"·•|→←&*@\s]/g, '');
      if (stripped.length === 0) continue;

      const hasDev = /[\u0900-\u097F]/.test(hiVal);
      if (!hasDev && !ALLOW_NO_DEVANAGARI_KEYS.has(id)) {
        untranslated.push(`${id} => ${JSON.stringify(hiVal)} (EN: ${JSON.stringify(enVal)})`);
      }
    }
  }

  assert.deepEqual(untranslated, [], `Untranslated Hindi keys found:\n${untranslated.join('\n')}`);
});

test('Mixed English UI words removed from finance.json, people.json, and attendance.json', () => {
  const hiFinance = JSON.parse(fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/locales/hi/finance.json'), 'utf8'));
  const hiPeople = JSON.parse(fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/locales/hi/people.json'), 'utf8'));
  const hiAtt = JSON.parse(fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/locales/hi/attendance.json'), 'utf8'));

  assert.ok(!hiFinance.sales.import.queue.execMultiDayError.includes('Executive Summary'));
  assert.ok(!hiFinance.sales.reconciliation.noSummary.includes('Executive Summary'));
  assert.ok(!hiPeople.attendance.shiftDrawer.shiftNamePlaceholder.includes('Morning Shift'));
  assert.equal(hiAtt.import.detectedMasterBadge, 'हाज़िरी मास्टर');
});

test('Migration 20270102200000_backfill_hindi_master_names.sql is pg-safeupdate safe, idempotent, and preserves custom Devanagari', async () => {
  const migPath = path.join(WORKSPACE_ROOT, 'supabase/migrations/20270102200000_backfill_hindi_master_names.sql');
  const sql = fs.readFileSync(migPath, 'utf8');

  // Static safety checks (strip SQL comments first)
  const sqlNoComments = sql.replace(/--[^\n]*/g, '');
  assert.equal(/\[object Object\]/i.test(sqlNoComments.replace(/ILIKE '%\[object Object\]%'/gi, '')), false, 'Migration must not write [object Object]');
  assert.equal(/[\u0966-\u096F]/.test(sqlNoComments), false, 'Migration must use Arabic numerals 0-9 only');
  const updates = sql.match(/UPDATE\s+[\s\S]*?;/gi) || [];
  assert.ok(updates.length >= 5, 'Expected at least 5 UPDATE statements');
  for (const stmt of updates) {
    assert.ok(/\bWHERE\b/i.test(stmt), `Every UPDATE must have an explicit WHERE clause (pg-safeupdate):\n${stmt}`);
  }

  // PGlite double-run idempotency & custom Devanagari preservation proof
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE public.employees (id uuid PRIMARY KEY, name text, name_hi text);
      CREATE TABLE public.vendors (id uuid PRIMARY KEY, name text, name_hi text);
      CREATE TABLE public.yatra_serving_configurations (id uuid PRIMARY KEY, name text, name_hi text);
      CREATE TABLE public.expense_categories (id uuid PRIMARY KEY, name text, name_hi text);
      CREATE TABLE public.paytm_pos_master (pos_id text PRIMARY KEY, display_name_en text, display_name_hi text);

      INSERT INTO public.employees VALUES
        ('71c12d2c-be80-49fc-ada8-7bdd858c3943', 'Bobby Pal', 'Bobby Pal'),
        ('11111111-1111-1111-1111-111111111111', 'Custom Name', 'कस्टम हिंदी नाम');

      INSERT INTO public.vendors VALUES
        ('b805b15c-53a7-4f7e-bce2-b3be794343dd', 'Ateeb subji vendor', 'Ateeb subji vendor'),
        ('22222222-2222-2222-2222-222222222222', 'Sharma Traders', 'शर्मा जी');

      INSERT INTO public.yatra_serving_configurations VALUES
        ('6687b4e8-e954-4291-9db9-f2cffad763ef', '1 Piece (1 pcs)', NULL),
        ('5575f88b-95f0-459d-ac7b-b0dcd7ba986c', 'Thali (100g)', NULL);

      INSERT INTO public.expense_categories VALUES
        ('33333333-3333-3333-3333-333333333333', 'Diesel', '[object Object]'),
        ('44444444-4444-4444-4444-444444444444', 'Cleaning', 'सफाई');

      INSERT INTO public.paytm_pos_master VALUES
        ('POS-1', 'Main Counter', '{"suggestion":"मेन"}'),
        ('POS-2', 'Garden UPI', 'गार्डन UPI');
    `);

    // Run twice to prove idempotency
    await db.exec(sql);
    await db.exec(sql);

    const emp = (await db.query('SELECT id, name_hi FROM public.employees ORDER BY id')).rows;
    assert.equal(emp.find((r) => r.id === '71c12d2c-be80-49fc-ada8-7bdd858c3943').name_hi, 'बॉबी पाल');
    assert.equal(emp.find((r) => r.id === '11111111-1111-1111-1111-111111111111').name_hi, 'कस्टम हिंदी नाम');

    const vend = (await db.query('SELECT id, name_hi FROM public.vendors ORDER BY id')).rows;
    assert.equal(vend.find((r) => r.id === 'b805b15c-53a7-4f7e-bce2-b3be794343dd').name_hi, 'अतीब सब्ज़ी वेंडर');
    assert.equal(vend.find((r) => r.id === '22222222-2222-2222-2222-222222222222').name_hi, 'शर्मा जी');

    const serv = (await db.query('SELECT id, name_hi FROM public.yatra_serving_configurations ORDER BY id')).rows;
    assert.equal(serv.find((r) => r.id === '6687b4e8-e954-4291-9db9-f2cffad763ef').name_hi, '1 पीस (1 पीस)');
    assert.equal(serv.find((r) => r.id === '5575f88b-95f0-459d-ac7b-b0dcd7ba986c').name_hi, 'थाली (100 ग्रा)');

    const exp = (await db.query('SELECT id, name_hi FROM public.expense_categories ORDER BY id')).rows;
    assert.equal(exp.find((r) => r.id === '33333333-3333-3333-3333-333333333333').name_hi, null);
    assert.equal(exp.find((r) => r.id === '44444444-4444-4444-4444-444444444444').name_hi, 'सफाई');

    const pos = (await db.query('SELECT pos_id, display_name_hi FROM public.paytm_pos_master ORDER BY pos_id')).rows;
    assert.equal(pos.find((r) => r.pos_id === 'POS-1').display_name_hi, 'Main Counter');
    assert.equal(pos.find((r) => r.pos_id === 'POS-2').display_name_hi, 'गार्डन UPI');
  } finally {
    await db.close();
  }
});

test('Touched UI components use locale-aware date formatting and contain zero native <select> elements', () => {
  const checked = [
    'src/app/inventory/count/page.tsx',
    'src/app/inventory/[id]/page.tsx',
    'src/components/admin/AuditLogsViewer.tsx',
    'src/app/finance/utilities/page.tsx',
    'src/app/operations/daily/page.tsx',
    'src/app/finance/purchases/page.tsx',
    'src/app/finance/vendors/[id]/page.tsx',
    'src/app/admin/page.tsx',
    'src/components/admin/settings/PaytmPosManager.tsx',
    'src/components/admin/EditCostRuleModal.tsx',
    'src/components/admin/menu/CategoryModal.tsx',
    'src/components/admin/menu/MenuMasterView.tsx',
    'src/components/activities/ActivityMasterModal.tsx',
    'src/components/admin/LocationModal.tsx',
    'src/app/sops/menu/[id]/page.tsx',
    'src/app/sops/recipes/page.tsx',
    'src/app/sops/recipes/[id]/page.tsx',
  ];

  for (const rel of checked) {
    const src = fs.readFileSync(path.join(WORKSPACE_ROOT, rel), 'utf8');
    assert.equal(/<select\b/.test(src), false, `${rel} must not use native <select>`);
    assert.equal(/toLocaleDateString\s*\(\s*['"]en-IN['"]/.test(src), false, `${rel} must use locale-aware hi-IN-u-nu-latn date formatting`);
  }
});
