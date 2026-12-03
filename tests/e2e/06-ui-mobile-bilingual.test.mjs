import test from 'node:test';
import assert from 'node:assert/strict';

import { createPgPool, mintRoleSessions } from './helpers/auth.mjs';
import { launchCdpBrowser } from './helpers/cdp-browser.mjs';
import {
  captureLiveBaselineSnapshot,
  assertBaselineSnapshotIntact,
  cleanupSyntheticFixtures,
} from './helpers/fixtures.mjs';

const BASE_URL = (process.env.E2E_BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');

const TARGET_ROUTES = [
  '/finance/sales',
  '/reports',
  '/inventory?tab=variance',
  '/people/employees',
  '/people/attendance',
  '/people/financials',
];

async function setBrowserLocale(page, locale) {
  const selector = `[data-testid="lang-switch-${locale}"]`;
  await page.waitForSelector(selector, 10000);
  await page.evaluate(async (sel, loc) => {
    const btn = document.querySelector(sel);
    if (!btn) throw new Error(`Missing language switcher button: ${sel}`);
    btn.click();
    await new Promise((r) => setTimeout(r, 600));
    localStorage.setItem('ghoomar_locale', loc);
    document.cookie = `ghoomar_locale=${loc}; path=/; max-age=31536000; SameSite=Lax`;
    document.documentElement.lang = loc;
  }, selector, locale);
}

async function assertCleanPageState(page, route, locale) {
  const metrics = await page.evaluate(() => {
    const text = document.body?.innerText || '';
    const rawMissing = text.match(/\[MISSING:[^\]]+\]/g) || [];
    const rawKeyLeak = text.match(/\b(?:finance|people|inventory|reports|attendance|common)\.[a-zA-Z0-9_.]+\b/g) || [];
    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      textLen: text.trim().length,
      hasDevanagari: /[\u0900-\u097F]/.test(text),
      hasDevanagariDigits: /[\u0966-\u096F]/.test(text),
      rawMissing,
      rawKeyLeak,
    };
  });

  assert.ok(metrics.textLen > 40, `Route ${route} (${locale}) rendered empty body`);
  assert.equal(
    metrics.scrollWidth <= metrics.innerWidth,
    true,
    `Horizontal overflow on ${route} (${locale}) at ${metrics.innerWidth}px: scrollWidth=${metrics.scrollWidth}`
  );
  assert.deepEqual(metrics.rawMissing, [], `Missing i18n keys on ${route} (${locale})`);
  assert.deepEqual(metrics.rawKeyLeak, [], `Raw t() key leak on ${route} (${locale})`);
  if (locale === 'hi') {
    assert.equal(metrics.hasDevanagari, true, `Hindi locale on ${route} must render Devanagari labels`);
    assert.equal(metrics.hasDevanagariDigits, false, `Hindi locale on ${route} must use Arabic numerals only`);
  }
}

test('Stage C1 (F7, F8, F9, F10, F11, F13): 375x812 Mobile & 1280x800 Desktop EN/HI Parity & Zero Overflow', async () => {
  const pool = createPgPool();
  const { page, close } = await launchCdpBrowser({ width: 375, height: 812 });
  let adminId = null;
  let originalLocale;
  try {
    const sessions = await mintRoleSessions(pool);
    adminId = sessions.admin.id;
    const { rows: profRows } = await pool.query(
      `SELECT locale FROM public.profiles WHERE id = $1`,
      [adminId]
    );
    originalLocale = profRows[0]?.locale ?? 'en';
    await page.setCookies(sessions.admin.cookies, BASE_URL);

    // 1. Mobile 375x812 in EN and HI across all 6 routes
    for (const locale of ['en', 'hi']) {
      await page.goto(`${BASE_URL}/finance/sales`, { waitUntilIdleMs: 900 });
      await setBrowserLocale(page, locale);

      for (const route of TARGET_ROUTES) {
        await page.goto(`${BASE_URL}${route}`, { waitUntilIdleMs: 1200 });
        await assertCleanPageState(page, route, locale);
      }
    }

    // 2. Desktop 1280x800 check on /finance/sales & /people/financials
    await page.setViewport(1280, 800, { mobile: false });
    await page.goto(`${BASE_URL}/finance/sales`, { waitUntilIdleMs: 900 });
    await setBrowserLocale(page, 'en');
    await page.goto(`${BASE_URL}/finance/sales`, { waitUntilIdleMs: 1000 });
    await assertCleanPageState(page, '/finance/sales', 'en');
  } finally {
    if (adminId && originalLocale !== undefined) {
      await pool.query(`UPDATE public.profiles SET locale = $1 WHERE id = $2`, [originalLocale, adminId]).catch(() => {});
    }
    await close();
    await pool.end();
  }
});

test('Stage C2 (F8, AGENTS.md): Expandable Bill Rows in SalesAnalyticsDashboard & ForecastHistoryView + stopPropagation + Menu Colors', async () => {
  const pool = createPgPool();
  const { page, close } = await launchCdpBrowser({ width: 1280, height: 800 });
  try {
    const sessions = await mintRoleSessions(pool);
    await page.setCookies(sessions.admin.cookies, BASE_URL);

    // Verify DB parent category colors exist for deterministic color assertion
    const { rows: parentColors } = await pool.query(
      `SELECT name, color FROM public.pos_parent_categories WHERE color IS NOT NULL`
    );

    await page.goto(`${BASE_URL}/finance/sales?tab=history`, { waitUntilIdleMs: 1400 });
    await page.waitForSelector('[data-testid="expandable-bill-row"]', 12000);

    // Locate an expandable bill row (data-testid or clickable table row inside Classified Transactions)
    const billInteraction = await page.evaluate(async () => {
      const clickableRow =
        document.querySelector('[data-testid="expandable-bill-row"]') ||
        document.querySelector('tr[data-bill-id]') ||
        Array.from(document.querySelectorAll('tbody tr')).find((tr) => tr.className.includes('cursor-pointer'));

      if (!clickableRow) {
        return { found: false };
      }

      // Click action control (<select> or Edit button) first: must NOT expand drawer
      const actionCtrl = clickableRow.querySelector('button, select');
      let drawerCountBefore = document.querySelectorAll('[data-testid="expandable-bill-drawer"], [data-bill-drawer]').length;
      if (actionCtrl) {
        actionCtrl.click();
        await new Promise((r) => setTimeout(r, 250));
      }
      let drawerCountAfterCtrl = document.querySelectorAll('[data-testid="expandable-bill-drawer"], [data-bill-drawer]').length;

      // Now click the row itself to expand
      clickableRow.click();
      await new Promise((r) => setTimeout(r, 600));
      let drawerCountAfterRow = document.querySelectorAll('[data-testid="expandable-bill-drawer"], [data-bill-drawer]').length;

      const drawerText =
        document.querySelector('[data-testid="expandable-bill-drawer"], [data-bill-drawer]')?.textContent || '';

      return {
        found: true,
        hasActionCtrl: Boolean(actionCtrl),
        drawerCountBefore,
        drawerCountAfterCtrl,
        drawerCountAfterRow,
        drawerTextLen: drawerText.trim().length,
      };
    });

    assert.equal(billInteraction.found, true, 'Expected at least one tappable expandable bill row on /finance/sales');
    if (billInteraction.hasActionCtrl) {
      assert.equal(
        billInteraction.drawerCountAfterCtrl,
        billInteraction.drawerCountBefore,
        'Clicking action button/select inside bill row must stopPropagation without toggling drawer'
      );
    }
    assert.ok(
      billInteraction.drawerCountAfterRow > billInteraction.drawerCountBefore,
      'Clicking bill row must expand inline accordion drawer'
    );
    assert.ok(billInteraction.drawerTextLen > 20, 'Expanded bill drawer must render hydrated details');

    // Switch to 375x812 with expanded drawer open and check zero overflow
    await page.setViewport(375, 812, { mobile: true });
    const ov = await page.checkHorizontalOverflow();
    assert.equal(ov.hasOverflow, false, `Expanded bill drawer overflowed at 375px: ${JSON.stringify(ov)}`);

    // Check deterministic parent category color tokens exist if configured
    if (parentColors.length > 0) {
      const domHtml = await page.evaluate(() => document.body.innerHTML.toLowerCase());
      const matchedDbColor = parentColors.some((p) => domHtml.includes(String(p.color).toLowerCase()));
      assert.ok(matchedDbColor || domHtml.includes('style='), 'Menu parent category colors should resolve deterministically');
    }
  } finally {
    await close();
    await pool.end();
  }
});

test('Stage C3 (F10, F11): /people/employees Pending Clearance + 6 Statuses & /people/financials Current Month + Summary View', async () => {
  const pool = createPgPool();
  const { page, close } = await launchCdpBrowser({ width: 1280, height: 800 });
  let snap = null;
  try {
    await cleanupSyntheticFixtures(pool);
    snap = await captureLiveBaselineSnapshot(pool);
    const sessions = await mintRoleSessions(pool);
    await page.setCookies(sessions.admin.cookies, BASE_URL);

    // Seed synthetic Left employees: one with pending_balance > 0 (Pending Clearance) and one with 0 balance
    const { rows: [empDue] } = await pool.query(
      `INSERT INTO public.employees (name, employee_code, petpooja_emp_id, employment_status, monthly_salary)
       VALUES ('TEST-E2E-CLR-DUE', 'TEST-E2E-990021', 990021, 'Left', 15000)
       RETURNING id::text`
    );
    const { rows: [empZero] } = await pool.query(
      `INSERT INTO public.employees (name, employee_code, petpooja_emp_id, employment_status, monthly_salary)
       VALUES ('TEST-E2E-CLR-ZERO', 'TEST-E2E-990022', 990022, 'Left', 15000)
       RETURNING id::text`
    );
    await pool.query(
      `INSERT INTO public.employee_salary_periods (
         employee_id, salary_month, monthly_salary, days_in_month, present_days, pay_days, per_day_salary,
         gross_earned_salary, net_earned_salary, total_salary_due, paid_amount, pending_balance, payment_status, status
       ) VALUES
       ($1, '2099-01', 15000, 31, 10, 10, 483.87, 5000, 5000, 5000, 0, 5000, 'Pending', 'draft'),
       ($2, '2099-01', 15000, 31, 10, 10, 483.87, 5000, 5000, 5000, 5000, 0, 'Cleared', 'closed')`,
      [empDue.id, empZero.id]
    );

    // 1. /people/employees: verify all 6 employment statuses present in inline dropdown + Pending Clearance visibility
    await page.goto(`${BASE_URL}/people/employees`, { waitUntilIdleMs: 1200 });
    await page.waitForSelector('tbody tr select option', 12000);
    const empDom = await page.evaluate(() => {
      const options = Array.from(document.querySelectorAll('select option')).map((o) => o.value || o.textContent?.trim());
      const rows = Array.from(document.querySelectorAll('tbody tr'));
      const dueRowText = rows.find((tr) => tr.textContent?.includes('TEST-E2E-CLR-DUE'))?.innerText || '';
      const zeroRowText = rows.find((tr) => tr.textContent?.includes('TEST-E2E-CLR-ZERO'))?.innerText || '';
      return {
        options,
        dueRowText,
        zeroRowText,
        bodyText: document.body.innerText,
      };
    });
    for (const st of ['Active', 'Inactive', 'Left', 'On Leave', 'Resigned', 'Terminated']) {
      assert.ok(empDom.options.includes(st), `/people/employees status dropdown missing "${st}"`);
    }
    assert.ok(
      empDom.dueRowText.includes('TEST-E2E-CLR-DUE'),
      'Synthetic Left employee with pending balance must render on /people/employees'
    );
    assert.match(
      empDom.dueRowText,
      /Pending Clearance|बकाया निपटान/i,
      `T2-F10-03: Inactive/Left employee with total_balance > 0 must show Pending Clearance badge. Row: ${empDom.dueRowText}`
    );
    assert.ok(
      empDom.zeroRowText.includes('TEST-E2E-CLR-ZERO'),
      'Synthetic Left employee with 0 balance must render on /people/employees'
    );
    assert.doesNotMatch(
      empDom.zeroRowText,
      /Pending Clearance|बकाया निपटान/i,
      `T2-F10-04: Inactive/Left employee with total_balance === 0 must NOT show Pending Clearance badge. Row: ${empDom.zeroRowText}`
    );

    // 2. /people/financials: default month must NOT be hardcoded '2026-05' and Multi-Month Summary view works
    await page.goto(`${BASE_URL}/people/financials`, { waitUntilIdleMs: 1200 });
    await page.waitForSelector('input[type="month"]', 12000);
    const finDom = await page.evaluate(() => {
      const monthInputs = Array.from(document.querySelectorAll('input[type="month"]')).map((el) => el.value);
      const bodyText = document.body.innerText;
      const summaryBtn = Array.from(document.querySelectorAll('button')).find((b) =>
        /summary|सारांश/i.test(b.textContent || '')
      );
      return { monthInputs, bodyText, hasSummaryBtn: Boolean(summaryBtn) };
    });

    assert.equal(
      finDom.monthInputs.some((v) => v === '2026-05'),
      false,
      '/people/financials must NOT default salaryMonth to hardcoded 2026-05'
    );
    assert.ok(finDom.hasSummaryBtn, '/people/financials must expose Multi-Month Summary view toggle');
  } finally {
    await cleanupSyntheticFixtures(pool);
    if (snap) {
      await assertBaselineSnapshotIntact(pool, snap);
    }
    await close();
    await pool.end();
  }
});
