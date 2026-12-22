export const MAX_HEARTBEAT_GAP_MINUTES = 10;
export const KOLKATA_TIMEZONE = 'Asia/Kolkata';

export interface HeartbeatSample {
  timestamp: string | Date;
  visibilityState?: string | null;
  route?: string | null;
}

export interface AuditModuleSample {
  entityType: string;
  createdAt: string | Date;
}

export interface DailyActivityBucket {
  /** YYYY-MM-DD in Asia/Kolkata */
  dateKey: string;
  /** Short localized weekday or day number */
  dayNumber: string;
  minutes: number;
}

export type FriendlyModuleKey =
  | 'dashboard'
  | 'operations'
  | 'sales'
  | 'gate'
  | 'purchases'
  | 'expenses'
  | 'utilities'
  | 'profitability'
  | 'inventory'
  | 'sops'
  | 'people'
  | 'uniforms'
  | 'reports'
  | 'marketing'
  | 'settings';

export const FRIENDLY_MODULE_KEYS: readonly FriendlyModuleKey[] = [
  'dashboard',
  'operations',
  'sales',
  'gate',
  'purchases',
  'expenses',
  'utilities',
  'profitability',
  'inventory',
  'sops',
  'people',
  'uniforms',
  'reports',
  'marketing',
  'settings',
] as const;

const FRIENDLY_MODULE_KEY_SET = new Set<string>(FRIENDLY_MODULE_KEYS);

export function isFriendlyModuleKey(value: unknown): value is FriendlyModuleKey {
  return typeof value === 'string' && FRIENDLY_MODULE_KEY_SET.has(value);
}

export interface DailyUsageRow {
  /** YYYY-MM-DD in Asia/Kolkata */
  usage_date: string;
  module_key: string;
  active_seconds: number;
}

export interface AdminModuleUsageBreakdown {
  module_key: FriendlyModuleKey;
  seconds: number;
  share_pct: number;
}

export interface AdminDailyUsageEntry {
  usage_date: string;
  total_seconds: number;
  modules: Array<{ module_key: FriendlyModuleKey; seconds: number }>;
}

export interface AdminUsageSummary {
  total_seconds_7d: number;
  total_seconds_30d: number;
  total_seconds_all: number;
  selected_range_seconds: number;
  active_days_in_range: number;
  most_used_module: { key: FriendlyModuleKey; seconds: number; share_pct: number } | null;
  modules: AdminModuleUsageBreakdown[];
  daily_history: AdminDailyUsageEntry[];
}

export interface MostUsedModuleSummary {
  key: FriendlyModuleKey;
  labelKey: `account.modules.${FriendlyModuleKey}`;
  source: 'heartbeat' | 'workspace_actions';
}

export interface ActivitySummaryResult {
  timeSeriesAvailable: boolean;
  estimatedActiveMinutes30d: number | null;
  estimatedActiveMinutes7d: number | null;
  daily7d: DailyActivityBucket[] | null;
  mostUsedModule: MostUsedModuleSummary | null;
  trackingNoteKey: string;
}

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Formats a Date into an Asia/Kolkata calendar-day key: YYYY-MM-DD.
 * Uses en-CA locale with explicit Asia/Kolkata timezone and Arabic numerals.
 */
export function getKolkataDateKey(input: string | Date): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: KOLKATA_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * Returns the last `count` Asia/Kolkata calendar day keys ordered oldest -> newest.
 */
export function getRecentKolkataDateKeys(now: Date, count: number = 7): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();

  // Step backward in UTC days relative to now in IST midday anchor to avoid DST/midnight edge cases
  const todayKey = getKolkataDateKey(now);
  if (!todayKey) return keys;
  const [y, m, d] = todayKey.split('-').map(Number);
  const anchorUtc = Date.UTC(y, m - 1, d, 12, 0, 0);

  for (let i = count - 1; i >= 0; i--) {
    const dt = new Date(anchorUtc - i * MS_PER_DAY);
    const key = getKolkataDateKey(dt);
    if (key && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

/**
 * Maps a raw URL path or audit_logs.entity_type to a friendly localized module key.
 * Returns null for account/profile/system-internal entities that shouldn't represent a workspace module.
 */
export function mapToFriendlyModuleKey(rawValue: string | null | undefined): FriendlyModuleKey | null {
  if (!rawValue || typeof rawValue !== 'string') return null;
  const normalized = rawValue.trim().toLowerCase();
  if (!normalized) return null;

  // Exclude internal auth/account metadata entities
  if (
    normalized === 'profiles' ||
    normalized === 'roles' ||
    normalized === 'role_permissions' ||
    normalized === 'user_devices' ||
    normalized === 'user_auth_events' ||
    normalized === '/account' ||
    normalized === '/login'
  ) {
    return null;
  }

  // Route pathname mappings
  if (normalized.startsWith('/dashboard') || normalized === '/') return 'dashboard';
  if (normalized.startsWith('/operations/gate')) return 'gate';
  if (normalized.startsWith('/operations/marketing')) return 'marketing';
  if (normalized.startsWith('/operations')) return 'operations';
  if (normalized.startsWith('/finance/sales')) return 'sales';
  if (normalized.startsWith('/finance/purchases') || normalized.startsWith('/finance/vendors')) return 'purchases';
  if (normalized.startsWith('/finance/expenses')) return 'expenses';
  if (normalized.startsWith('/finance/utilities')) return 'utilities';
  if (normalized.startsWith('/finance/profitability')) return 'profitability';
  if (normalized.startsWith('/inventory')) return 'inventory';
  if (normalized.startsWith('/sops')) return 'sops';
  if (normalized.startsWith('/people')) return 'people';
  if (normalized.startsWith('/uniforms')) return 'uniforms';
  if (normalized.startsWith('/reports')) return 'reports';
  if (normalized.startsWith('/admin') || normalized.startsWith('/settings')) return 'settings';

  // audit_logs.entity_type mappings
  if (
    normalized.includes('inventory') ||
    normalized.includes('stock') ||
    normalized.includes('store issue') ||
    normalized.includes('physical count') ||
    normalized.includes('location transfer') ||
    normalized.includes('consumption')
  ) {
    return 'inventory';
  }
  if (normalized.includes('sales') || normalized.includes('petpooja')) {
    return 'sales';
  }
  if (
    normalized.includes('vehicle') ||
    normalized.includes('visitor') ||
    normalized.includes('gate')
  ) {
    return 'gate';
  }
  if (normalized.includes('purchase') || normalized.includes('vendor')) {
    return 'purchases';
  }
  if (normalized.includes('expense')) {
    return 'expenses';
  }
  if (
    normalized.includes('meter') ||
    normalized.includes('electricity') ||
    normalized.includes('diesel') ||
    normalized.includes('lpg') ||
    normalized.includes('generator')
  ) {
    return 'utilities';
  }
  if (normalized.includes('financial') || normalized.includes('profit') || normalized.includes('closing')) {
    return 'profitability';
  }
  if (
    normalized.includes('salary') ||
    normalized.includes('employee') ||
    normalized.includes('attendance') ||
    normalized.includes('tip') ||
    normalized.includes('punch')
  ) {
    return 'people';
  }
  if (normalized.includes('uniform')) {
    return 'uniforms';
  }
  if (normalized.includes('menu') || normalized.includes('recipe') || normalized.includes('combo')) {
    return 'sops';
  }
  if (normalized.includes('marketing') || normalized.includes('driver') || normalized.includes('taxi')) {
    return 'marketing';
  }
  if (normalized.includes('activit') || normalized.includes('stage') || normalized.includes('operational')) {
    return 'operations';
  }

  return null;
}

/**
 * Formats duration in minutes cleanly with Arabic numerals only (e.g., "42m", "3h 15m", "18h").
 */
export function formatEstimatedDuration(minutes: number | null, locale: 'en' | 'hi' = 'en'): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes < 0) return '—';
  const rounded = Math.round(minutes);
  const hrs = Math.floor(rounded / 60);
  const mins = rounded % 60;

  if (locale === 'hi') {
    if (hrs === 0) return `${mins} मि.`;
    if (mins === 0) return `${hrs} घं.`;
    return `${hrs} घं. ${mins} मि.`;
  }

  if (hrs === 0) return `${mins}m`;
  if (mins === 0) return `${hrs}h`;
  return `${hrs}h ${mins}m`;
}

/**
 * Aggregates real time-series heartbeat samples into rolling 30d/7d estimates,
 * idle-capped gaps, Asia/Kolkata daily buckets, and optional most-used module.
 *
 * When `heartbeats` is empty/unavailable (as in the current live schema where
 * `user_devices` is upserted in place), returns an honest empty state for active
 * time and daily bars rather than fabricating hours.
 */
export function aggregateAccountActivity(input: {
  now?: Date;
  heartbeats?: HeartbeatSample[] | null;
  auditActions?: AuditModuleSample[] | null;
  maxGapMinutes?: number;
}): ActivitySummaryResult {
  const now = input.now ?? new Date();
  const maxGapMinutes = input.maxGapMinutes ?? MAX_HEARTBEAT_GAP_MINUTES;
  const window30Start = now.getTime() - 30 * MS_PER_DAY;
  const window7Start = now.getTime() - 7 * MS_PER_DAY;
  const nowMs = now.getTime();

  // Optional fallback for most-used module strictly from the user's own 30d workspace actions
  const computeMostUsedFromAudit = (): MostUsedModuleSummary | null => {
    const actions = input.auditActions;
    if (!actions || actions.length === 0) return null;
    const counts = new Map<FriendlyModuleKey, number>();
    for (const act of actions) {
      const ts = new Date(act.createdAt).getTime();
      if (Number.isNaN(ts) || ts < window30Start || ts > nowMs) continue;
      const modKey = mapToFriendlyModuleKey(act.entityType);
      if (!modKey) continue;
      counts.set(modKey, (counts.get(modKey) ?? 0) + 1);
    }
    let bestKey: FriendlyModuleKey | null = null;
    let bestCount = 0;
    for (const [k, count] of counts.entries()) {
      if (count > bestCount || (count === bestCount && bestKey !== null && k < bestKey)) {
        bestKey = k;
        bestCount = count;
      }
    }
    if (!bestKey) return null;
    return {
      key: bestKey,
      labelKey: `account.modules.${bestKey}`,
      source: 'workspace_actions',
    };
  };

  const validHeartbeats = (input.heartbeats ?? [])
    .map((hb) => ({
      ms: new Date(hb.timestamp).getTime(),
      visible: hb.visibilityState !== 'hidden',
      route: hb.route ?? null,
    }))
    .filter((hb) => !Number.isNaN(hb.ms) && hb.ms >= window30Start && hb.ms <= nowMs)
    .sort((a, b) => a.ms - b.ms);

  if (validHeartbeats.length < 2) {
    const auditModule = computeMostUsedFromAudit();
    return {
      timeSeriesAvailable: false,
      estimatedActiveMinutes30d: null,
      estimatedActiveMinutes7d: null,
      daily7d: null,
      mostUsedModule: auditModule,
      trackingNoteKey: auditModule
        ? 'account.activity.emptyWithModuleNote'
        : 'account.activity.emptyDescription',
    };
  }

  let minutes30d = 0;
  let minutes7d = 0;
  const recentKeys = getRecentKolkataDateKeys(now, 7);
  const dailyMinutesMap = new Map<string, number>();
  for (const key of recentKeys) {
    dailyMinutesMap.set(key, 0);
  }

  const moduleMinutes = new Map<FriendlyModuleKey, number>();

  for (let i = 1; i < validHeartbeats.length; i++) {
    const prev = validHeartbeats[i - 1];
    const curr = validHeartbeats[i];
    if (!prev.visible) continue;

    const rawGapMinutes = (curr.ms - prev.ms) / MS_PER_MINUTE;
    if (rawGapMinutes <= 0) continue;

    // A delayed "hidden" event after a long gap marks an already-ended session, not active time.
    if (!curr.visible && rawGapMinutes > maxGapMinutes) continue;

    // Idle-cap: if the gap exceeds the heartbeat threshold, only credit up to maxGapMinutes
    const creditedMinutes = Math.min(rawGapMinutes, maxGapMinutes);
    minutes30d += creditedMinutes;

    const in7d = curr.ms >= window7Start;
    if (in7d) {
      minutes7d += creditedMinutes;
      const dayKey = getKolkataDateKey(new Date(curr.ms));
      if (dailyMinutesMap.has(dayKey)) {
        dailyMinutesMap.set(dayKey, (dailyMinutesMap.get(dayKey) ?? 0) + creditedMinutes);
      }
    }

    const modKey = mapToFriendlyModuleKey(prev.route ?? curr.route);
    if (modKey) {
      moduleMinutes.set(modKey, (moduleMinutes.get(modKey) ?? 0) + creditedMinutes);
    }
  }

  let topModule: MostUsedModuleSummary | null = null;
  let topMinutes = 0;
  for (const [k, mins] of moduleMinutes.entries()) {
    if (mins > topMinutes || (mins === topMinutes && topModule !== null && k < topModule.key)) {
      topModule = {
        key: k,
        labelKey: `account.modules.${k}`,
        source: 'heartbeat',
      };
      topMinutes = mins;
    }
  }

  if (!topModule) {
    topModule = computeMostUsedFromAudit();
  }

  const daily7d: DailyActivityBucket[] = recentKeys.map((dateKey) => ({
    dateKey,
    dayNumber: dateKey.slice(8, 10).replace(/^0/, ''),
    minutes: Math.round(dailyMinutesMap.get(dateKey) ?? 0),
  }));

  return {
    timeSeriesAvailable: true,
    estimatedActiveMinutes30d: Math.round(minutes30d),
    estimatedActiveMinutes7d: Math.round(minutes7d),
    daily7d,
    mostUsedModule: topModule,
    trackingNoteKey: 'account.activity.estimatedTooltip',
  };
}

/**
 * Aggregates compact daily usage rows from `public.user_daily_usage` (Asia/Kolkata dates)
 * into rolling 30d/7d estimated active time, daily7d bars, and most-used module.
 */
export function aggregateDailyUsageRows(
  rows: DailyUsageRow[] | null | undefined,
  now: Date = new Date()
): ActivitySummaryResult {
  const keys30 = getRecentKolkataDateKeys(now, 30);
  const keys7 = getRecentKolkataDateKeys(now, 7);
  const set30 = new Set(keys30);
  const set7 = new Set(keys7);

  const dailySeconds7 = new Map<string, number>();
  for (const k of keys7) dailySeconds7.set(k, 0);

  let totalSeconds30 = 0;
  let totalSeconds7 = 0;
  const moduleSeconds30 = new Map<FriendlyModuleKey, number>();

  for (const row of rows ?? []) {
    if (!row || typeof row.usage_date !== 'string') continue;
    if (!isFriendlyModuleKey(row.module_key)) continue;
    const secs = Number(row.active_seconds);
    if (!Number.isFinite(secs) || secs <= 0) continue;

    if (set30.has(row.usage_date)) {
      totalSeconds30 += secs;
      moduleSeconds30.set(row.module_key, (moduleSeconds30.get(row.module_key) ?? 0) + secs);
    }
    if (set7.has(row.usage_date)) {
      totalSeconds7 += secs;
      dailySeconds7.set(row.usage_date, (dailySeconds7.get(row.usage_date) ?? 0) + secs);
    }
  }

  if (totalSeconds30 <= 0) {
    return {
      timeSeriesAvailable: false,
      estimatedActiveMinutes30d: null,
      estimatedActiveMinutes7d: null,
      daily7d: null,
      mostUsedModule: null,
      trackingNoteKey: 'account.activity.emptyDescription',
    };
  }

  let topModule: MostUsedModuleSummary | null = null;
  let topSeconds = 0;
  for (const [key, secs] of moduleSeconds30.entries()) {
    if (secs > topSeconds || (secs === topSeconds && topModule !== null && key < topModule.key)) {
      topModule = {
        key,
        labelKey: `account.modules.${key}`,
        source: 'heartbeat',
      };
      topSeconds = secs;
    }
  }

  const daily7d: DailyActivityBucket[] = keys7.map((dateKey) => ({
    dateKey,
    dayNumber: dateKey.slice(8, 10).replace(/^0/, ''),
    minutes: Math.round((dailySeconds7.get(dateKey) ?? 0) / 60),
  }));

  return {
    timeSeriesAvailable: true,
    estimatedActiveMinutes30d: Math.round(totalSeconds30 / 60),
    estimatedActiveMinutes7d: Math.round(totalSeconds7 / 60),
    daily7d,
    mostUsedModule: topModule,
    trackingNoteKey: 'account.activity.estimatedTooltip',
  };
}

/**
 * Summarizes daily usage rows for Admin Intelligence across 7d, 30d, and All Time.
 */
export function summarizeAdminDailyUsage(
  rows: DailyUsageRow[] | null | undefined,
  timeRange: '7d' | '30d' | 'all' = '30d',
  now: Date = new Date()
): AdminUsageSummary {
  const set7 = new Set(getRecentKolkataDateKeys(now, 7));
  const set30 = new Set(getRecentKolkataDateKeys(now, 30));

  let total7 = 0;
  let total30 = 0;
  let totalAll = 0;
  let selectedTotal = 0;

  const moduleTotals = new Map<FriendlyModuleKey, number>();
  const byDate = new Map<string, Map<FriendlyModuleKey, number>>();

  for (const row of rows ?? []) {
    if (!row || typeof row.usage_date !== 'string') continue;
    if (!isFriendlyModuleKey(row.module_key)) continue;
    const secs = Number(row.active_seconds);
    if (!Number.isFinite(secs) || secs <= 0) continue;

    totalAll += secs;
    if (set30.has(row.usage_date)) total30 += secs;
    if (set7.has(row.usage_date)) total7 += secs;

    const inSelectedRange =
      timeRange === 'all' ||
      (timeRange === '7d' && set7.has(row.usage_date)) ||
      (timeRange === '30d' && set30.has(row.usage_date));

    if (!inSelectedRange) continue;

    selectedTotal += secs;
    moduleTotals.set(row.module_key, (moduleTotals.get(row.module_key) ?? 0) + secs);

    let dayMap = byDate.get(row.usage_date);
    if (!dayMap) {
      dayMap = new Map<FriendlyModuleKey, number>();
      byDate.set(row.usage_date, dayMap);
    }
    dayMap.set(row.module_key, (dayMap.get(row.module_key) ?? 0) + secs);
  }

  const modules: AdminModuleUsageBreakdown[] = Array.from(moduleTotals.entries())
    .map(([module_key, seconds]) => ({
      module_key,
      seconds: Math.round(seconds),
      share_pct: selectedTotal > 0 ? Math.round((seconds / selectedTotal) * 100) : 0,
    }))
    .sort((a, b) => b.seconds - a.seconds || a.module_key.localeCompare(b.module_key));

  const mostUsed = modules[0]
    ? { key: modules[0].module_key, seconds: modules[0].seconds, share_pct: modules[0].share_pct }
    : null;

  const daily_history: AdminDailyUsageEntry[] = Array.from(byDate.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([usage_date, dayMap]) => {
      const mods = Array.from(dayMap.entries())
        .map(([module_key, seconds]) => ({ module_key, seconds: Math.round(seconds) }))
        .sort((a, b) => b.seconds - a.seconds || a.module_key.localeCompare(b.module_key));
      const total_seconds = mods.reduce((sum, m) => sum + m.seconds, 0);
      return { usage_date, total_seconds, modules: mods };
    });

  return {
    total_seconds_7d: Math.round(total7),
    total_seconds_30d: Math.round(total30),
    total_seconds_all: Math.round(totalAll),
    selected_range_seconds: Math.round(selectedTotal),
    active_days_in_range: daily_history.length,
    most_used_module: mostUsed,
    modules,
    daily_history,
  };
}
