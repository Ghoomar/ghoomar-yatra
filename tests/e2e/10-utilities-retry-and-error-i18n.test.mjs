import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE_ROOT } from './helpers/env.mjs';
import { loadTsModule } from './helpers/ts-loader.mjs';

const {
  isTransientFetchError,
  withTransientRetry,
  formatUtilityError,
} = loadTsModule('src/lib/utilities/supabase-retry.ts');

test('withTransientRetry recovers from a single transient TypeError: Failed to fetch blip', async () => {
  let calls = 0;
  const res = await withTransientRetry(
    async () => {
      calls += 1;
      if (calls === 1) {
        return { data: null, error: { message: 'TypeError: Failed to fetch', details: 'TypeError: Failed to fetch' } };
      }
      return { data: [{ id: 'log-1' }], error: null };
    },
    { maxRetries: 1, delayMs: 1 }
  );

  assert.equal(calls, 2);
  assert.equal(res.error, null);
  assert.deepEqual(res.data, [{ id: 'log-1' }]);
});

test('withTransientRetry recovers when promise itself rejects once with TypeError: Failed to fetch', async () => {
  let calls = 0;
  const res = await withTransientRetry(
    async () => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError('Failed to fetch');
      }
      return { data: { ok: true }, error: null };
    },
    { maxRetries: 1, delayMs: 1 }
  );

  assert.equal(calls, 2);
  assert.deepEqual(res.data, { ok: true });
});

test('withTransientRetry does not retry non-transient DB errors and surfaces them directly', async () => {
  let calls = 0;
  const res = await withTransientRetry(
    async () => {
      calls += 1;
      return { data: null, error: { code: '42P01', message: 'relation "missing_table" does not exist' } };
    },
    { maxRetries: 1, delayMs: 1 }
  );

  assert.equal(calls, 1);
  assert.equal(res.error.code, '42P01');
  assert.equal(isTransientFetchError(res.error), false);
});

test('formatUtilityError translates TypeError: Failed to fetch cleanly to EN/HI localized networkError', () => {
  const enErrors = JSON.parse(fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/locales/en/errors.json'), 'utf8'));
  const hiErrors = JSON.parse(fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/locales/hi/errors.json'), 'utf8'));

  const makeT = (dict) => (key) => {
    const [, sub] = key.split('.');
    return dict[sub] || key;
  };

  const enMsg = formatUtilityError({ message: 'TypeError: Failed to fetch' }, makeT(enErrors), 'errors.loadFailed');
  const hiMsg = formatUtilityError(new TypeError('Failed to fetch'), makeT(hiErrors), 'errors.loadFailed');

  assert.equal(enMsg, enErrors.networkError);
  assert.equal(hiMsg, hiErrors.networkError);
  assert.equal(/Failed to fetch/i.test(enMsg), false);
  assert.equal(/Failed to fetch/i.test(hiMsg), false);
});

test('Utilities components route error banners through formatUtilityError and use IST +05:30 in Generator Log', () => {
  const diesel = fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/components/utilities/DieselTab.tsx'), 'utf8');
  const elec = fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/components/utilities/ElectricityTab.tsx'), 'utf8');
  const lpg = fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/components/utilities/LpgTab.tsx'), 'utf8');
  const page = fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/app/finance/utilities/page.tsx'), 'utf8');

  for (const [name, src] of [
    ['DieselTab.tsx', diesel],
    ['ElectricityTab.tsx', elec],
    ['LpgTab.tsx', lpg],
    ['utilities/page.tsx', page],
  ]) {
    assert.ok(src.includes('formatUtilityError('), `${name} must use formatUtilityError`);
    assert.ok(src.includes('withTransientRetry('), `${name} must use withTransientRetry for reads`);
    assert.equal(src.includes('text: err.message'), false, `${name} must never pass raw err.message to setMessage`);
    assert.equal(/<select\b/.test(src), false, `${name} must not use native <select>`);
  }

  assert.ok(diesel.includes('`${businessDate}T${time24}:00+05:30`'), 'Generator Log timestamp must include +05:30 IST offset');
});
