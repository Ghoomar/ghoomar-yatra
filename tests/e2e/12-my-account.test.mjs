import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE_ROOT } from './helpers/env.mjs';
import { loadTsModule } from './helpers/ts-loader.mjs';

const {
  MAX_HEARTBEAT_GAP_MINUTES,
  getKolkataDateKey,
  getRecentKolkataDateKeys,
  mapToFriendlyModuleKey,
  formatEstimatedDuration,
  aggregateAccountActivity,
  aggregateDailyUsageRows,
  summarizeAdminDailyUsage,
  isFriendlyModuleKey,
  FRIENDLY_MODULE_KEYS,
} = loadTsModule('src/lib/account/activity.ts');

const {
  classifyPasskeyError,
} = loadTsModule('src/lib/auth/passkey-errors.ts');

const {
  MIN_PASSWORD_LENGTH,
  validatePasswordChange,
} = loadTsModule('src/lib/account/password-policy.ts');

function readText(relPath) {
  return fs.readFileSync(path.join(WORKSPACE_ROOT, relPath), 'utf8');
}

// ---------------------------------------------------------------------------
// 1. Telemetry Aggregation, Rolling Windows & Asia/Kolkata Bucketing
// ---------------------------------------------------------------------------

test('getKolkataDateKey aligns strictly to Asia/Kolkata calendar-day boundaries', () => {
  // 2026-12-18T18:29:59Z === 2026-12-18 23:59:59 IST
  assert.equal(getKolkataDateKey('2026-12-18T18:29:59Z'), '2026-12-18');
  // 2026-12-18T18:30:00Z === 2026-12-19 00:00:00 IST
  assert.equal(getKolkataDateKey('2026-12-18T18:30:00Z'), '2026-12-19');
  // Invalid date yields empty string
  assert.equal(getKolkataDateKey('not-a-date'), '');
});

test('getRecentKolkataDateKeys returns 7 consecutive IST date keys oldest -> newest', () => {
  const now = new Date('2026-12-19T12:00:00+05:30');
  const keys = getRecentKolkataDateKeys(now, 7);
  assert.deepEqual(keys, [
    '2026-12-13',
    '2026-12-14',
    '2026-12-15',
    '2026-12-16',
    '2026-12-17',
    '2026-12-18',
    '2026-12-19',
  ]);
});

test('aggregateAccountActivity enforces rolling 30d/7d windows, idle cap, hidden tab skip, and IST daily buckets', () => {
  assert.equal(MAX_HEARTBEAT_GAP_MINUTES, 10);
  const now = new Date('2026-12-19T12:00:00+05:30');

  const heartbeats = [
    // Outside 30d window -> ignored
    { timestamp: '2026-11-10T10:00:00+05:30', visibilityState: 'visible', route: '/dashboard' },
    { timestamp: '2026-11-10T10:05:00+05:30', visibilityState: 'visible', route: '/dashboard' },

    // Inside 30d but outside 7d (15 days ago): 5 min gap + 45 min gap (idle-capped to 10m) = 15m
    { timestamp: '2026-12-04T10:00:00+05:30', visibilityState: 'visible', route: '/inventory' },
    { timestamp: '2026-12-04T10:05:00+05:30', visibilityState: 'visible', route: '/inventory' },
    { timestamp: '2026-12-04T10:50:00+05:30', visibilityState: 'visible', route: '/inventory' },

    // Hidden interval -> skipped (prev is hidden)
    { timestamp: '2026-12-18T18:20:00Z', visibilityState: 'hidden', route: '/reports' },
    // 2026-12-18T18:25:00Z (23:55 IST on Dec 18) -> starts visible segment
    { timestamp: '2026-12-18T18:25:00Z', visibilityState: 'visible', route: '/finance/purchases' },
    // 2026-12-18T18:32:00Z (00:02 IST on Dec 19) -> 7 min credited to Dec 19 IST bucket!
    { timestamp: '2026-12-18T18:32:00Z', visibilityState: 'visible', route: '/finance/purchases' },
    // + 5 min on Dec 19
    { timestamp: '2026-12-18T18:37:00Z', visibilityState: 'visible', route: '/finance/purchases' },
  ];

  const result = aggregateAccountActivity({ now, heartbeats });

  assert.equal(result.timeSeriesAvailable, true);
  // 30d total: 5 + 10 (idle cap) + 7 + 5 = 27m
  assert.equal(result.estimatedActiveMinutes30d, 27);
  // 7d total: 7 + 5 = 12m
  assert.equal(result.estimatedActiveMinutes7d, 12);
  // IST bucket check: both Dec 19 IST pings landed on 2026-12-19, not 2026-12-18
  const dec18 = result.daily7d.find((d) => d.dateKey === '2026-12-18');
  const dec19 = result.daily7d.find((d) => d.dateKey === '2026-12-19');
  assert.equal(dec18.minutes, 0);
  assert.equal(dec19.minutes, 12);
  // Most-used module: /inventory got 15m vs /finance/purchases 12m
  assert.deepEqual(result.mostUsedModule, {
    key: 'inventory',
    labelKey: 'account.modules.inventory',
    source: 'heartbeat',
  });
});

test('aggregateAccountActivity returns honest empty state when time-series heartbeats are insufficient', () => {
  const now = new Date('2026-12-19T12:00:00+05:30');

  const completelyEmpty = aggregateAccountActivity({ now, heartbeats: [], auditActions: [] });
  assert.equal(completelyEmpty.timeSeriesAvailable, false);
  assert.equal(completelyEmpty.estimatedActiveMinutes30d, null);
  assert.equal(completelyEmpty.estimatedActiveMinutes7d, null);
  assert.equal(completelyEmpty.daily7d, null);
  assert.equal(completelyEmpty.mostUsedModule, null);

  // Single heartbeat is not enough to compute a duration
  const singlePing = aggregateAccountActivity({
    now,
    heartbeats: [{ timestamp: '2026-12-19T10:00:00+05:30', visibilityState: 'visible', route: '/dashboard' }],
    auditActions: [
      { entityType: 'profiles', createdAt: '2026-12-19T09:00:00+05:30' }, // internal, ignored
      { entityType: 'sales_import_batches', createdAt: '2026-12-18T09:00:00+05:30' },
      { entityType: 'sales_orders', createdAt: '2026-12-17T09:00:00+05:30' },
      { entityType: 'inventory_items', createdAt: '2026-12-16T09:00:00+05:30' },
      { entityType: 'inventory_items', createdAt: '2026-11-01T09:00:00+05:30' }, // outside 30d window
    ],
  });
  assert.equal(singlePing.timeSeriesAvailable, false);
  assert.equal(singlePing.estimatedActiveMinutes30d, null);
  assert.deepEqual(singlePing.mostUsedModule, {
    key: 'sales',
    labelKey: 'account.modules.sales',
    source: 'workspace_actions',
  });
});

test('mapToFriendlyModuleKey maps routes & entities cleanly and excludes internal metadata', () => {
  assert.equal(mapToFriendlyModuleKey('/operations/gate'), 'gate');
  assert.equal(mapToFriendlyModuleKey('/finance/purchases'), 'purchases');
  assert.equal(mapToFriendlyModuleKey('/finance/vendors'), 'purchases');
  assert.equal(mapToFriendlyModuleKey('/inventory/issues'), 'inventory');
  assert.equal(mapToFriendlyModuleKey('/sops/recipes'), 'sops');
  assert.equal(mapToFriendlyModuleKey('Store Issue'), 'inventory');
  assert.equal(mapToFriendlyModuleKey('Physical Count Verification'), 'inventory');
  assert.equal(mapToFriendlyModuleKey('Salary Payment'), 'people');
  assert.equal(mapToFriendlyModuleKey('vehicle_counter_event'), 'gate');
  assert.equal(mapToFriendlyModuleKey('profiles'), null);
  assert.equal(mapToFriendlyModuleKey('role_permissions'), null);
  assert.equal(mapToFriendlyModuleKey('/account'), null);
});

test('formatEstimatedDuration always emits Arabic numerals (0-9) in EN and HI', () => {
  assert.equal(formatEstimatedDuration(null, 'en'), '—');
  assert.equal(formatEstimatedDuration(42, 'en'), '42m');
  assert.equal(formatEstimatedDuration(120, 'en'), '2h');
  assert.equal(formatEstimatedDuration(195, 'en'), '3h 15m');
  assert.equal(formatEstimatedDuration(195, 'hi'), '3 घं. 15 मि.');
  assert.ok(!/[०-९]/.test(formatEstimatedDuration(1234, 'hi')));
});

// ---------------------------------------------------------------------------
// 2. Password Change Policy Validation
// ---------------------------------------------------------------------------

test('validatePasswordChange enforces Yatra minimum length (6), confirmation, and non-reuse', () => {
  assert.equal(MIN_PASSWORD_LENGTH, 6);

  const empty = validatePasswordChange({ currentPassword: '', newPassword: '', confirmPassword: '' });
  assert.equal(empty.valid, false);
  assert.equal(empty.errors.currentPassword, 'currentRequired');
  assert.equal(empty.errors.newPassword, 'newRequired');
  assert.equal(empty.errors.confirmPassword, 'confirmRequired');

  const short = validatePasswordChange({
    currentPassword: 'oldpassword',
    newPassword: '12345',
    confirmPassword: '12345',
  });
  assert.equal(short.valid, false);
  assert.equal(short.errors.newPassword, 'newTooShort');

  const same = validatePasswordChange({
    currentPassword: 'samepassword',
    newPassword: 'samepassword',
    confirmPassword: 'samepassword',
  });
  assert.equal(same.valid, false);
  assert.equal(same.errors.newPassword, 'sameAsCurrent');

  const mismatch = validatePasswordChange({
    currentPassword: 'oldpassword',
    newPassword: 'newpassword1',
    confirmPassword: 'newpassword2',
  });
  assert.equal(mismatch.valid, false);
  assert.equal(mismatch.errors.confirmPassword, 'mismatch');

  const ok = validatePasswordChange({
    currentPassword: 'oldpassword',
    newPassword: 'newpassword1',
    confirmPassword: 'newpassword1',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.firstErrorCode, null);
});

// ---------------------------------------------------------------------------
// 3. Static Architecture, Security & Design Guardrail Contracts
// ---------------------------------------------------------------------------

test('account API routes enforce strict auth.uid() isolation and disposable verification client', () => {
  const meRoute = readText('src/app/api/account/me/route.ts');
  const pwRoute = readText('src/app/api/account/change-password/route.ts');

  // Strict server auth session scoping; never reads client-supplied userId
  assert.match(meRoute, /serverSupabase\.auth\.getUser/);
  assert.match(meRoute, /\.eq\('id',\s*user\.id\)/);
  assert.match(meRoute, /\.eq\('user_id',\s*user\.id\)/);
  assert.ok(!/searchParams\.get\(['"]userId/i.test(meRoute));
  assert.ok(!/user_reliability_events/.test(meRoute));
  assert.ok(!/last_ip|ip_address/.test(meRoute));

  assert.match(pwRoute, /serverSupabase\.auth\.getUser/);
  assert.ok(!/body\.userId|body\.email/.test(pwRoute));
  // Disposable client with persistSession: false & autoRefreshToken: false
  assert.match(pwRoute, /persistSession:\s*false/);
  assert.match(pwRoute, /autoRefreshToken:\s*false/);
  assert.match(pwRoute, /signInWithPassword/);
  assert.match(pwRoute, /serverSupabase\.auth\.updateUser/);
});

test('account UI adheres to Yatra standards, Next.js 16 preload, reduced-motion, word-only SplitText, and zero forgot-password links', () => {
  const accountFiles = [
    'src/app/account/layout.tsx',
    'src/app/account/page.tsx',
    'src/components/account/AccountCourtyardClient.tsx',
    'src/components/account/AccountActivitySection.tsx',
    'src/components/account/AccountPreferencesSection.tsx',
    'src/components/account/PasskeysSubsection.tsx',
    'src/components/account/MotionPrimitives.tsx',
    'src/components/account/RajasthaniMotifs.tsx',
  ];

  const combined = accountFiles.map(readText).join('\n');

  // Zero native <select> elements
  assert.ok(!/<select[\s>]/i.test(combined), 'Account UI must not contain native <select> elements');
  // Next.js 16 preload prop (no deprecated priority prop on Image)
  assert.match(combined, /\bpreload\b/);
  assert.ok(!/<Image[^>]*\bpriority\b/.test(combined), 'Do not use deprecated Next.js Image priority prop');
  // No GSAP / Three.js / WebGL dependencies imported
  assert.ok(!/from\s+['"]gsap['"]|from\s+['"]three['"]|\bwebgl\b/i.test(combined));
  // No forgot password / reset email link or button (strip comments to avoid matching guard comments)
  const codeWithoutComments = combined.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.ok(!/forgot[- ]password|resetPasswordForEmail/i.test(codeWithoutComments));
  assert.ok(!/forgot[- ]password|resetPasswordForEmail/i.test(readText('src/app/login/page.tsx')));
  // Reduced motion respected in MotionPrimitives, RajasthaniMotifs, and globals.css
  assert.match(readText('src/components/account/MotionPrimitives.tsx'), /useReducedMotion/);
  assert.match(readText('src/components/account/RajasthaniMotifs.tsx'), /useReducedMotion/);
  const globalsCss = readText('src/app/globals.css');
  assert.match(globalsCss, /yatra-jaali-draw-ring/);
  assert.match(globalsCss, /\[data-jaali-quiet-zone\]::before/);
  assert.match(globalsCss, /prefers-reduced-motion:\s*reduce/);
  // Living Jaali single-canvas trail engine performance & safety contracts
  const motifsSrc = readText('src/components/account/RajasthaniMotifs.tsx');
  const motifsCode = motifsSrc.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.ok(!/data:image\//i.test(motifsCode), 'RajasthaniMotifs must not embed Base64 images');
  assert.ok(!/feGaussianBlur|<filter/i.test(motifsCode), 'RajasthaniMotifs must not use SVG filters');
  assert.ok(!/shadowBlur/i.test(motifsCode), 'LivingJaaliCanvas must not use ctx.shadowBlur');
  assert.match(motifsSrc, /buildJaaliLatticeSegments/);
  assert.match(motifsSrc, /LivingJaaliCanvas/);
  assert.match(motifsSrc, /#9C7242/);
  assert.match(motifsSrc, /#C48826/);
  assert.match(motifsSrc, /MAX_DPR = 1\.5/);
  assert.match(motifsSrc, /TARGET_FRAME_INTERVAL_MS = 32/);
  assert.match(motifsSrc, /destination-out/);
  assert.match(motifsSrc, /ResizeObserver/);
  assert.match(motifsSrc, /IntersectionObserver/);
  assert.match(motifsSrc, /visibilitychange/);
  assert.ok(!/maskImage/.test(motifsSrc), 'LivingJaaliLattice must remain clearly visible without center-erasing mask');
  // Word-only SplitText (never splits by '', no literal \u00A0 injected into textContent)
  const motionSrc = readText('src/components/account/MotionPrimitives.tsx');
  assert.match(motionSrc, /\.split\(\/\\s\+\/\)/);
  assert.ok(!/\.split\(['"]{2}\)/.test(motionSrc));
  assert.ok(!/\\u00A0/.test(motionSrc), 'SplitText must not inject non-breaking spaces into textContent');
  // Mobile hero image sizes prevent 1.5x vertical upscaling for 16:9 photo inside object-cover box
  assert.match(motionSrc, /\(max-width:\s*639px\)\s*560px/);
  // Scoped Cormorant Garamond only in /account/layout.tsx, not root layout.tsx
  assert.match(readText('src/app/account/layout.tsx'), /Cormorant_Garamond/);
  assert.ok(!/Cormorant_Garamond/.test(readText('src/app/layout.tsx')));
  // Container query breakpoint for sidebar-aware layout + exact 40/60 hero grid
  const courtyardSrc = readText('src/components/account/AccountCourtyardClient.tsx');
  assert.match(courtyardSrc, /@container\/courtyard/);
  assert.match(courtyardSrc, /@\[920px\]\/courtyard:/);
  assert.match(courtyardSrc, /@\[920px\]\/courtyard:grid-cols-\[2fr_3fr\]/);
  assert.match(courtyardSrc, /object-\[56%_18%\]/);
  assert.ok(!/bg-\[#FFFCF6\]\/92/.test(courtyardSrc), 'Mobile hero wordmark must float cleanly without white box');
  assert.match(courtyardSrc, /mx-auto pt-1/);
  assert.match(courtyardSrc, /LivingJaaliCanvas/);
  assert.match(courtyardSrc, /data-jaali-quiet-zone="footer-signature"/);
  // Activity bar chart animates transform (scaleY) and tooltip anchors safely on mobile
  const activitySrc = readText('src/components/account/AccountActivitySection.tsx');
  assert.match(activitySrc, /data-jaali-quiet-zone="activity"/);
  assert.match(activitySrc, /scaleY:\s*0/);
  assert.match(activitySrc, /normal-case tracking-normal/);
  // Preferences accordion has single Cancel toggle, aria-live status, Escape close, and error focus
  const prefsSrc = readText('src/components/account/AccountPreferencesSection.tsx');
  assert.match(prefsSrc, /data-jaali-quiet-zone="preferences-language"/);
  assert.match(prefsSrc, /data-jaali-quiet-zone="preferences-security"/);
  assert.match(prefsSrc, /aria-live="polite"/);
  assert.match(prefsSrc, /e\.key === 'Escape'/);
  assert.match(prefsSrc, /focusFirstInvalid/);
  assert.equal(
    (prefsSrc.match(/account\.security\.cancelButton/g) || []).length,
    1,
    'Expanded password panel must not show duplicate Cancel buttons'
  );
  // Password route distinguishes invalid credentials from transient auth outages
  assert.match(
    readText('src/app/api/account/change-password/route.ts'),
    /isInvalidCredentials/
  );
  // Sidebar & Security splash use unified yatra-logo-square.webp
  const sidebarSrc = readText('src/components/navigation/Sidebar.tsx');
  assert.match(sidebarSrc, /href="\/account"/);
  assert.match(sidebarSrc, /navigation\.items\.myAccount/);
  assert.match(sidebarSrc, /yatra-logo-square\.webp/);
  assert.match(readText('src/components/layout/AppShell.tsx'), /yatra-logo-square\.webp/);
  // /account uses transparent wordmark & compressed courtyard WebP
  assert.match(courtyardSrc, /yatra-wordmark\.webp/);
  assert.match(courtyardSrc, /yatra-frontyard\.webp/);
  // Truthful setLocale persistence handling
  const i18nCtxSrc = readText('src/lib/i18n/context.tsx');
  assert.match(i18nCtxSrc, /Promise<\{\s*ok:\s*boolean\s*\}>/);
  assert.match(i18nCtxSrc, /return\s*\{\s*ok:\s*false\s*\}/);
  assert.match(prefsSrc, /result\?\.ok === true/);
  assert.match(prefsSrc, /account\.preferences\.saveFailed/);
});

test('brand assets exist as ultra-light WebPs with legacy PNGs removed and everyday Hindi copy', () => {
  const specs = [
    { rel: 'public/images/yatra-wordmark.webp', maxBytes: 35 * 1024 },
    { rel: 'public/images/yatra-frontyard.webp', maxBytes: 150 * 1024 },
    { rel: 'public/images/yatra-logo-square.webp', maxBytes: 40 * 1024 },
  ];
  for (const { rel, maxBytes } of specs) {
    const full = path.join(WORKSPACE_ROOT, rel);
    assert.ok(fs.existsSync(full), `Missing asset: ${rel}`);
    const buf = fs.readFileSync(full);
    assert.ok(buf.length > 2_000, `Asset looks too small: ${rel}`);
    assert.ok(buf.length < maxBytes, `Asset exceeds ${maxBytes} bytes: ${rel} (${buf.length} bytes)`);
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF', `${rel} missing RIFF header`);
    assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP', `${rel} missing WEBP signature`);
  }
  for (const legacy of ['public/images/yatra-logo.png', 'public/images/yatra-frontyard.png']) {
    assert.ok(!fs.existsSync(path.join(WORKSPACE_ROOT, legacy)), `Legacy PNG should be removed: ${legacy}`);
  }

  const pkg = JSON.parse(readText('package.json'));
  assert.ok(pkg.dependencies.motion, 'motion dependency must be installed');
  assert.ok(!pkg.dependencies.gsap && !pkg.dependencies.three, 'No GSAP or Three.js allowed');

  const enAccount = readText('src/locales/en/account.json');
  const hiAccount = readText('src/locales/hi/account.json');
  assert.ok(!/[०-९]/.test(hiAccount), 'Hindi account dictionary must use Arabic numerals (0-9) only');
  assert.match(hiAccount, /निरख से बात करें/);
  assert.match(hiAccount, /मेरा अकाउंट/);
  assert.match(hiAccount, /आपका काम/);
  assert.match(hiAccount, /भाषा चुनें/);
  assert.ok(!/timed session heartbeats/i.test(enAccount), 'No developer jargon in English /account copy');
  assert.match(enAccount, /contact Nirakh/);
  assert.match(readText('src/locales/hi/navigation.json'), /मेरा अकाउंट/);
});

// ---------------------------------------------------------------------------
// 4. Daily Aggregated Usage Tracking, Header Removal & Passkey Contracts
// ---------------------------------------------------------------------------

test('aggregateDailyUsageRows computes IST 7d/30d rollups, most-used module, empty state, and Arabic numerals', () => {
  const now = new Date('2026-12-22T12:00:00+05:30');

  const empty = aggregateDailyUsageRows([], now);
  assert.equal(empty.timeSeriesAvailable, false);
  assert.equal(empty.estimatedActiveMinutes30d, null);
  assert.equal(empty.estimatedActiveMinutes7d, null);
  assert.equal(empty.daily7d, null);
  assert.equal(empty.mostUsedModule, null);

  const rows = [
    // Outside 30d window (Nov 22 or earlier — 30d inclusive of Dec 22 starts Nov 23)
    { usage_date: '2026-11-22', module_key: 'dashboard', active_seconds: 3600 },
    // Inside 30d, outside 7d
    { usage_date: '2026-12-01', module_key: 'inventory', active_seconds: 1800 }, // 30m
    // Inside 7d (Dec 16..Dec 22)
    { usage_date: '2026-12-16', module_key: 'sales', active_seconds: 600 }, // 10m
    { usage_date: '2026-12-22', module_key: 'sales', active_seconds: 1500 }, // 25m (today IST)
    { usage_date: '2026-12-22', module_key: 'gate', active_seconds: 300 }, // 5m
    // Unknown module ignored
    { usage_date: '2026-12-22', module_key: 'unknown_mod', active_seconds: 9999 },
  ];

  const res = aggregateDailyUsageRows(rows, now);
  assert.equal(res.timeSeriesAvailable, true);
  assert.equal(res.estimatedActiveMinutes30d, 70); // 30 + 10 + 25 + 5
  assert.equal(res.estimatedActiveMinutes7d, 40); // 10 + 25 + 5
  assert.equal(res.daily7d.length, 7);
  assert.equal(res.daily7d[0].dateKey, '2026-12-16');
  assert.equal(res.daily7d[0].minutes, 10);
  assert.equal(res.daily7d[6].dateKey, '2026-12-22');
  assert.equal(res.daily7d[6].minutes, 30);
  assert.deepEqual(res.mostUsedModule, {
    key: 'sales',
    labelKey: 'account.modules.sales',
    source: 'heartbeat',
  });
  assert.ok(!/[०-९]/.test(formatEstimatedDuration(res.estimatedActiveMinutes30d, 'hi')));
});

test('summarizeAdminDailyUsage rolls up 7d/30d/all including gate module and daily history', () => {
  const now = new Date('2026-12-22T12:00:00+05:30');
  const rows = [
    { usage_date: '2026-10-01', module_key: 'gate', active_seconds: 600 },
    { usage_date: '2026-12-05', module_key: 'gate', active_seconds: 1200 },
    { usage_date: '2026-12-21', module_key: 'gate', active_seconds: 900 },
    { usage_date: '2026-12-22', module_key: 'operations', active_seconds: 300 },
  ];

  const s30 = summarizeAdminDailyUsage(rows, '30d', now);
  assert.equal(s30.total_seconds_7d, 1200);
  assert.equal(s30.total_seconds_30d, 2400);
  assert.equal(s30.total_seconds_all, 3000);
  assert.equal(s30.selected_range_seconds, 2400);
  assert.equal(s30.active_days_in_range, 3);
  assert.equal(s30.most_used_module.key, 'gate');
  assert.equal(s30.most_used_module.seconds, 2100);
  assert.equal(s30.daily_history[0].usage_date, '2026-12-22');

  const sAll = summarizeAdminDailyUsage(rows, 'all', now);
  assert.equal(sAll.selected_range_seconds, 3000);
  assert.equal(sAll.active_days_in_range, 4);
  assert.equal(isFriendlyModuleKey('gate'), true);
  assert.ok(FRIENDLY_MODULE_KEYS.includes('gate'));
});

test('user_daily_usage migration satisfies HOT-safe, free-tier, RLS, and RPC contracts', () => {
  const sql = readText('supabase/migrations/20261222120000_user_daily_usage.sql');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.user_daily_usage/i);
  assert.match(sql, /fillfactor\s*=\s*80/i);
  assert.match(sql, /PRIMARY KEY\s*\(\s*user_id,\s*usage_date,\s*module_key\s*\)/i);
  assert.match(sql, /active_seconds\s+integer\s+NOT NULL/i);
  assert.ok(!/smallint/i.test(sql), 'active_seconds must be integer, not smallint');
  assert.ok(!/CREATE\s+INDEX/i.test(sql), 'Must not add secondary indexes (keep HOT updates safe)');
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /REVOKE ALL ON TABLE public\.user_daily_usage FROM PUBLIC,\s*anon,\s*authenticated/i);
  assert.match(sql, /GRANT SELECT ON TABLE public\.user_daily_usage TO authenticated/i);
  assert.match(sql, /USING\s*\(\s*user_id\s*=\s*auth\.uid\(\)\s*\)/i);
  assert.match(sql, /SECURITY DEFINER/i);
  assert.match(sql, /SET search_path\s*=\s*public/i);
  assert.match(sql, /p_seconds\s*<\s*1\s+OR\s+p_seconds\s*>\s*300/i);
  assert.match(sql, /'gate'/);
  assert.match(sql, /Asia\/Kolkata/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.increment_user_daily_usage\(text,\s*integer\) FROM PUBLIC,\s*anon/i);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.increment_user_daily_usage\(text,\s*integer\) TO authenticated/i);
  // Every module key in JS allowlist must exist in SQL allowlist
  for (const key of FRIENDLY_MODULE_KEYS) {
    assert.ok(sql.includes(`'${key}'`), `SQL RPC allowlist missing module key: ${key}`);
  }
});

test('usage-ping endpoint, telemetry tracker, /account/me, and Admin Intelligence enforce strict isolation', () => {
  const pingRoute = readText('src/app/api/telemetry/usage-ping/route.ts');
  assert.match(pingRoute, /serverSupabase\.auth\.getUser/);
  assert.match(pingRoute, /isFriendlyModuleKey/);
  assert.match(pingRoute, /MIN_PING_SECONDS\s*=\s*5/);
  assert.match(pingRoute, /MAX_PING_SECONDS\s*=\s*300/);
  assert.match(pingRoute, /increment_user_daily_usage/);
  assert.ok(!/createAdminClient|service_role/i.test(pingRoute), 'usage-ping must not use admin/service role');
  assert.ok(!/body\.user_id|body\.userId|body\.usage_date/i.test(pingRoute));

  const telemetry = readText('src/lib/telemetry/useUserTelemetry.ts');
  assert.match(telemetry, /ACTIVE_INTERACTION_WINDOW_MS\s*=\s*120_000/);
  assert.match(telemetry, /USAGE_FLUSH_THRESHOLD_SECONDS\s*=\s*300/);
  assert.match(telemetry, /USAGE_MAX_TICK_DELTA_SECONDS\s*=\s*5/);
  assert.match(telemetry, /\/api\/telemetry\/usage-ping/);
  assert.match(telemetry, /keepalive:\s*true/);
  assert.match(telemetry, /pagehide/);
  assert.match(telemetry, /setInterval\(sendHeartbeat,\s*300000\)/);

  const meRoute = readText('src/app/api/account/me/route.ts');
  assert.match(meRoute, /roleRelation\?\.name === 'Gate Staff'/);
  assert.match(meRoute, /status:\s*403/);
  assert.match(meRoute, /user_daily_usage/);
  assert.match(meRoute, /aggregateDailyUsageRows/);

  const intelRoute = readText('src/app/api/admin/users/[userId]/intelligence/route.ts');
  assert.match(intelRoute, /verifyAdminCaller/);
  assert.match(intelRoute, /user_daily_usage/);
  assert.match(intelRoute, /summarizeAdminDailyUsage/);

  const intelPage = readText('src/app/admin/users/[userId]/page.tsx');
  assert.match(intelPage, /activeTab === 'usage'/);
  assert.match(intelPage, /people\.intelligence\.tabs\.usage/);
  assert.ok(!/<select[\s>]/i.test(intelPage), 'Admin Intelligence must not use native <select>');
});

test('global header is removed, Admin role preview moved to Sidebar, Gate Staff stays isolated, and Passkeys are opted in', () => {
  assert.ok(!fs.existsSync(path.join(WORKSPACE_ROOT, 'src/components/navigation/Header.tsx')), 'Header.tsx should be removed');

  const appShell = readText('src/components/layout/AppShell.tsx');
  assert.ok(!/navigation\/Header|<Header\b/.test(appShell), 'AppShell must not render legacy Header');
  assert.match(appShell, /<CommandPalette\s*\/>/);
  assert.match(appShell, /MobileNavStrip/);
  assert.match(appShell, /isGateStaffOnGate/);
  assert.match(appShell, /gateTelemetryUser/);
  assert.match(appShell, /useUserTelemetry\(user \|\| gateTelemetryUser,\s*offlineGateMode && !gateTelemetryUser\)/);

  const sidebar = readText('src/components/navigation/Sidebar.tsx');
  assert.match(sidebar, /actualRole === 'Admin'/);
  assert.match(sidebar, /SearchableSelect/);
  assert.match(sidebar, /actualRole !== 'Gate Staff'/);
  assert.ok(!/<select[\s>]/i.test(sidebar), 'Sidebar must not use native <select>');

  // Stale desktop top-16 sticky offset updated
  const invoicesView = readText('src/components/purchases/PurchaseInvoicesView.tsx');
  assert.ok(!/\bsticky top-16\b/.test(invoicesView), 'PurchaseInvoicesView sticky offset must not assume removed 64px header');
  assert.match(invoicesView, /sticky top-12 lg:top-0/);

  // Passkey SDK opt-in and login post-auth parity
  const clientSrc = readText('src/lib/supabase/client.ts');
  assert.match(clientSrc, /experimental:\s*\{\s*passkey:\s*true/);

  const loginSrc = readText('src/app/login/page.tsx');
  assert.match(loginSrc, /signInWithPasskey/);
  assert.match(loginSrc, /completePostLogin/);
  assert.match(loginSrc, /profile\.is_active === false/);
  assert.match(loginSrc, /Log in with Passkey/);

  const passkeysComp = readText('src/components/account/PasskeysSubsection.tsx');
  assert.match(passkeysComp, /supabase\.auth\.passkey\.list/);
  assert.match(passkeysComp, /supabase\.auth\.registerPasskey/);
  assert.match(passkeysComp, /supabase\.auth\.passkey\.update/);
  assert.match(passkeysComp, /supabase\.auth\.passkey\.delete/);
  assert.ok(!/<select[\s>]/i.test(passkeysComp));

  assert.equal(classifyPasskeyError({ name: 'NotAllowedError' }), 'cancelled');
  assert.equal(classifyPasskeyError({ name: 'SecurityError' }), 'originMismatch');
  assert.equal(classifyPasskeyError({ code: 'passkey_disabled', message: 'Passkeys are disabled' }), 'disabled');
  assert.equal(classifyPasskeyError({ code: 'email_not_confirmed', message: 'Email not confirmed' }), 'ineligible');
  assert.match(readText('src/components/navigation/Sidebar.tsx'), /variant="dark"/);
  assert.equal(classifyPasskeyError({ name: 'InvalidStateError' }), 'alreadyRegistered');
  assert.equal(classifyPasskeyError({ message: 'Email not confirmed' }), 'ineligible');
  assert.equal(classifyPasskeyError({ message: 'challenge expired' }), 'challengeExpired');
});

test('every key returned by mapToFriendlyModuleKey matches increment_user_daily_usage SQL allowlist verbatim and window-sticky offsets clear mobile strip', () => {
  const activitySrc = readText('src/lib/account/activity.ts');
  const fnMatch = activitySrc.match(/export function mapToFriendlyModuleKey[\s\S]*?\n\}/);
  assert.ok(fnMatch, 'Could not locate mapToFriendlyModuleKey function body');
  const returnedKeys = Array.from(
    new Set(Array.from(fnMatch[0].matchAll(/return\s+'([^']+)'/g), (m) => m[1]))
  ).sort();
  assert.ok(returnedKeys.length >= 15, `Expected at least 15 module keys, found ${returnedKeys.length}`);

  const sql = readText('supabase/migrations/20261222120000_user_daily_usage.sql');
  const allowMatch = sql.match(/p_module_key\s+NOT\s+IN\s*\(([\s\S]*?)\)/i);
  assert.ok(allowMatch, 'Could not locate p_module_key NOT IN allowlist in migration');
  const sqlKeys = Array.from(
    new Set(Array.from(allowMatch[1].matchAll(/'([^']+)'/g), (m) => m[1]))
  ).sort();

  assert.deepEqual(returnedKeys, sqlKeys, 'mapToFriendlyModuleKey return values must match SQL RPC allowlist verbatim');
  assert.deepEqual(
    [...FRIENDLY_MODULE_KEYS].sort(),
    sqlKeys,
    'FRIENDLY_MODULE_KEYS constant must match SQL RPC allowlist verbatim'
  );

  // Confirm window is the scroll container (no overflow-y-auto on <main> or outer wrapper)
  const appShell = readText('src/components/layout/AppShell.tsx');
  assert.match(appShell, /<header className="lg:hidden sticky top-0 z-30 flex h-12\b/);
  assert.ok(!/<main[^>]*overflow-y-(?:auto|scroll)/.test(appShell), '<main> should not trap vertical scroll; window scrolls');
  const invoicesView = readText('src/components/purchases/PurchaseInvoicesView.tsx');
  assert.match(invoicesView, /sticky top-12 lg:top-0/);
});
