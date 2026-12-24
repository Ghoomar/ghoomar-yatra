import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = process.cwd();

function loadLocales(locale) {
  const dir = path.join(ROOT, 'src', 'locales', locale);
  const out = {};
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    const ns = file.replace(/\.json$/, '');
    out[ns] = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  }
  return out;
}

function getKey(dict, dotPath) {
  return dotPath.split('.').reduce((acc, part) => (acc && acc[part] !== undefined ? acc[part] : undefined), dict);
}

function collectAppRoutes() {
  const appDir = path.join(ROOT, 'src', 'app');
  const routes = new Set();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'api') continue;
        walk(full);
      } else if (entry.name === 'page.tsx') {
        const rel = path.relative(appDir, dir).replace(/\\/g, '/');
        routes.add(rel ? `/${rel}` : '/');
      }
    }
  };
  walk(appDir);
  return routes;
}

const cpSource = fs.readFileSync(path.join(ROOT, 'src', 'components', 'navigation', 'CommandPalette.tsx'), 'utf8');
const appShellSource = fs.readFileSync(path.join(ROOT, 'src', 'components', 'layout', 'AppShell.tsx'), 'utf8');
const sopsMenuSource = fs.readFileSync(path.join(ROOT, 'src', 'app', 'sops', 'menu', 'page.tsx'), 'utf8');

test('CommandPalette i18n keys exist verbatim in both EN and HI locales', () => {
  const en = loadLocales('en');
  const hi = loadLocales('hi');

  const keyRegexes = [
    /(?:titleKey|sectionKey):\s*'([^']+)'/g,
    /safeTranslate\(\s*t\s*,\s*'([^']+)'/g,
    /\bt\(\s*'([^']+)'/g,
    /'(navigation\.sections\.[^']+)'/g,
    /'(common\.keyboard\.[^']+)'/g,
  ];

  const keys = new Set();
  for (const rx of keyRegexes) {
    for (const m of cpSource.matchAll(rx)) {
      keys.add(m[1]);
    }
  }

  assert.ok(keys.size >= 40, `Expected at least 40 CommandPalette locale keys, found ${keys.size}`);
  assert.ok(!keys.has('purchases.bills.addNew'), 'Broken key purchases.bills.addNew must not exist');

  const missingEn = [];
  const missingHi = [];
  const devDigits = [];
  const missingLiteral = [];

  for (const k of keys) {
    const ev = getKey(en, k);
    const hv = getKey(hi, k);
    if (typeof ev !== 'string' || !ev.trim()) missingEn.push(k);
    if (typeof hv !== 'string' || !hv.trim()) missingHi.push(k);
    if (typeof ev === 'string' && ev.includes('[MISSING:')) missingLiteral.push(`en:${k}`);
    if (typeof hv === 'string' && hv.includes('[MISSING:')) missingLiteral.push(`hi:${k}`);
    if (typeof hv === 'string' && /[०-९]/.test(hv)) devDigits.push(`hi:${k}=${hv}`);
  }

  assert.deepEqual(missingEn, [], `Missing EN keys: ${missingEn.join(', ')}`);
  assert.deepEqual(missingHi, [], `Missing HI keys: ${missingHi.join(', ')}`);
  assert.deepEqual(missingLiteral, [], `Found [MISSING:] literals: ${missingLiteral.join(', ')}`);
  assert.deepEqual(devDigits, [], `Found Devanagari digits in HI keys: ${devDigits.join(', ')}`);
});

test('CommandPalette has zero Devanagari numerals and guards safeTranslate against [MISSING:', () => {
  assert.ok(!/[०-९]/.test(cpSource), 'CommandPalette.tsx must contain only Arabic numerals (0-9)');
  assert.ok(cpSource.includes("val.startsWith('[MISSING:')"), 'safeTranslate must suppress [MISSING: ...] strings');
  assert.ok(cpSource.includes("purchases.bills.recordBill"), 'Add Purchase Bill must use purchases.bills.recordBill');
  assert.ok(!cpSource.includes("purchases.bills.addNew"), 'Stale purchases.bills.addNew must be removed');
});

test('Every CommandPalette href maps to a real src/app/**/page.tsx route', () => {
  const routes = collectAppRoutes();
  const hrefs = [...cpSource.matchAll(/href:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(hrefs.length >= 35, `Expected at least 35 hrefs in CommandPalette, found ${hrefs.length}`);

  const invalid = [];
  for (const href of hrefs) {
    const pathname = href.split('?')[0];
    if (!routes.has(pathname)) invalid.push(href);
  }
  assert.deepEqual(invalid, [], `Invalid CommandPalette routes: ${invalid.join(', ')}`);
});

test('CommandPalette preserves Gate Staff isolation, real edit permissions, and fixed menu-master link', () => {
  assert.ok(
    appShellSource.includes('{!isGateStaffOnGate && <CommandPalette />}'),
    'AppShell must unmount CommandPalette for Gate Staff on /operations/gate'
  );
  assert.ok(cpSource.includes("actualRole === 'Gate Staff'"), 'CommandPalette must guard Gate Staff personal items');
  assert.ok(cpSource.includes("permission: 'finance.purchases.edit'"), 'Add Purchase Bill must check finance.purchases.edit');
  assert.ok(cpSource.includes("permission: 'finance.payments.edit'"), 'Record Payment must check finance.payments.edit');
  assert.ok(cpSource.includes("permission: 'finance.vendors.edit'"), 'Add Vendor must check finance.vendors.edit');
  assert.ok(
    sopsMenuSource.includes('href="/admin?tab=menu_master"'),
    'sops/menu/page.tsx must link to /admin?tab=menu_master'
  );
  assert.ok(
    !sopsMenuSource.includes('href="/admin/menu-master"'),
    'Broken /admin/menu-master link must not remain in sops/menu/page.tsx'
  );
});
