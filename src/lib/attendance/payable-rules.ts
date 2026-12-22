import {
  formatIsoToIstTime12h,
} from '@/lib/petpooja/attendance-parser';

export type AttendanceRuleProfileCode = 'standard_12h' | 'cultural_6h' | string;

export interface AttendancePolicySettings {
  grace_minutes: number;
  housekeeping_cap_enabled: boolean;
  housekeeping_daily_payable_cap: number;
  housekeeping_cap_effective_from: string; // YYYY-MM-DD
}

export interface AttendanceRuleProfile {
  code: AttendanceRuleProfileCode;
  label: string;
  label_hi?: string | null;
  default_shift_start: string; // HH:mm:ss or HH:mm
  default_shift_end: string;
  shift_hours: number;
  half_day_min_minutes: number;
  full_day_min_minutes: number;
  overtime_1_5p_min_minutes: number;
  overtime_2p_min_minutes: number;
  department_names: string[];
  department_ids?: string[];
  display_order?: number;
}

export interface AttendancePolicyBundle {
  settings: AttendancePolicySettings;
  profiles: AttendanceRuleProfile[];
}

export type OvertimeFlag = 'POTENTIAL_1_5P' | 'POTENTIAL_2P' | null;
export type OvertimeReviewStatus = 'pending' | 'approved_1_5p' | 'approved_2p' | 'kept_1p' | null;
export type AttendanceDerivedState = 'complete' | 'on_shift' | 'odd_punch' | 'no_punch';

export interface EffectiveThresholds {
  halfDayMin: number;
  fullDayMin: number;
  overtime15pMin: number;
  overtime2pMin: number;
}

export interface PayableTierEvaluation {
  status: 'Absent' | 'HD' | 'FD';
  shiftMultiplier: 0 | 0.5 | 1.0;
  overtimeFlag: OvertimeFlag;
  overtimeReviewStatus: OvertimeReviewStatus;
}

export interface PunchLike {
  id: string;
  effective_punch_at: string;
  punch_status: 'active' | 'ignored_duplicate' | 'deleted' | string;
}

export interface PayableDayEvaluation {
  status: 'Absent' | 'HD' | 'FD';
  shiftMultiplier: 0 | 0.5 | 1.0;
  attendanceState: AttendanceDerivedState;
  overtimeFlag: OvertimeFlag;
  overtimeReviewStatus: OvertimeReviewStatus;
  profileCode: string;
  activeCount: number;
  isOddPunchCount: boolean;
  firstPunchAt: string | null;
  lastPunchAt: string | null;
  firstPunch12h: string | null;
  lastPunch12h: string | null;
  netWorkingMinutes: number;
  breakMinutes: number;
  maxBreakMinutes: number;
  spanMinutes: number;
  workingHoursFormatted: string;
  breakHoursFormatted: string;
}

export interface HousekeepingDailyCapRow {
  date: string;
  workerCount: number;
  actualDays: number;
  payableDays: number;
  cappedDays: number;
  isCapActive: boolean;
  isCapped: boolean;
}

export interface HousekeepingCapSummary {
  capEnabled: boolean;
  effectiveFrom: string;
  dailyCap: number;
  totalActualDays: number;
  totalPayableDays: number;
  totalCappedDays: number;
  cappedDayCount: number;
  days: HousekeepingDailyCapRow[];
}

export const PUNCH_FIRST_CUTOVER_DATE = '2026-12-01';

export const DEFAULT_ATTENDANCE_POLICY_SETTINGS: AttendancePolicySettings = {
  grace_minutes: 20,
  housekeeping_cap_enabled: true,
  housekeeping_daily_payable_cap: 8.0,
  housekeeping_cap_effective_from: '2026-12-21',
};

export const DEFAULT_ATTENDANCE_RULE_PROFILES: AttendanceRuleProfile[] = [
  {
    code: 'standard_12h',
    label: 'Standard (12-Hour Shift)',
    label_hi: 'स्टैंडर्ड (12 घंटे शिफ्ट)',
    default_shift_start: '12:00:00',
    default_shift_end: '00:00:00',
    shift_hours: 12,
    half_day_min_minutes: 240, // 4h -> 3h 40m with 20m grace
    full_day_min_minutes: 540, // 9h -> 8h 40m with 20m grace
    overtime_1_5p_min_minutes: 840, // 14h -> 13h 40m with 20m grace
    overtime_2p_min_minutes: 1140, // 19h -> 18h 40m with 20m grace
    department_names: [
      'Accounts & Admin',
      'Housekeeping',
      'Kitchen & Production',
      'Security',
      'Service & Beverage',
      'Stores & Inventory',
    ],
    department_ids: [],
    display_order: 1,
  },
  {
    code: 'cultural_6h',
    label: 'Cultural (6-Hour Shift)',
    label_hi: 'कल्चरल (6 घंटे शिफ्ट)',
    default_shift_start: '17:00:00',
    default_shift_end: '23:00:00',
    shift_hours: 6,
    half_day_min_minutes: 150, // 2.5h -> 2h 10m with 20m grace
    full_day_min_minutes: 300, // 5h -> 4h 40m with 20m grace
    overtime_1_5p_min_minutes: 510, // 8.5h -> 8h 10m with 20m grace
    overtime_2p_min_minutes: 690, // 11.5h -> 11h 10m with 20m grace
    department_names: ['Performances & Activities'],
    department_ids: [],
    display_order: 2,
  },
];

export const DEFAULT_ATTENDANCE_POLICY_BUNDLE: AttendancePolicyBundle = {
  settings: DEFAULT_ATTENDANCE_POLICY_SETTINGS,
  profiles: DEFAULT_ATTENDANCE_RULE_PROFILES,
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function formatMinutesCompact(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${h}h ${m}m`;
}

export function isHousekeepingDepartment(departmentName: string | null | undefined): boolean {
  return Boolean(departmentName && departmentName.toLowerCase().includes('housekeeping'));
}

export function normalizePolicySettings(
  raw?: Partial<AttendancePolicySettings> | null
): AttendancePolicySettings {
  return {
    grace_minutes:
      raw?.grace_minutes !== undefined && raw?.grace_minutes !== null && Number.isFinite(Number(raw.grace_minutes))
        ? Math.max(0, Math.min(120, Math.round(Number(raw.grace_minutes))))
        : DEFAULT_ATTENDANCE_POLICY_SETTINGS.grace_minutes,
    housekeeping_cap_enabled:
      raw?.housekeeping_cap_enabled !== undefined
        ? Boolean(raw.housekeeping_cap_enabled)
        : DEFAULT_ATTENDANCE_POLICY_SETTINGS.housekeeping_cap_enabled,
    housekeeping_daily_payable_cap:
      raw?.housekeeping_daily_payable_cap !== undefined &&
      raw?.housekeeping_daily_payable_cap !== null &&
      Number.isFinite(Number(raw.housekeeping_daily_payable_cap))
        ? round2(Math.max(0.5, Number(raw.housekeeping_daily_payable_cap)))
        : DEFAULT_ATTENDANCE_POLICY_SETTINGS.housekeeping_daily_payable_cap,
    housekeeping_cap_effective_from:
      raw?.housekeeping_cap_effective_from && /^\d{4}-\d{2}-\d{2}$/.test(String(raw.housekeeping_cap_effective_from).slice(0, 10))
        ? String(raw.housekeeping_cap_effective_from).slice(0, 10)
        : DEFAULT_ATTENDANCE_POLICY_SETTINGS.housekeeping_cap_effective_from,
  };
}

export function validatePolicyBundle(bundle: AttendancePolicyBundle): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  const g = Number(bundle.settings?.grace_minutes);
  if (!Number.isFinite(g) || g < 0 || g > 120) {
    errors.push('Grace period must be between 0 and 120 minutes.');
  }

  const cap = Number(bundle.settings?.housekeeping_daily_payable_cap);
  if (!Number.isFinite(cap) || cap <= 0 || cap > 100) {
    errors.push('Housekeeping daily payable cap must be between 0.5 and 100 days.');
  }

  const effDate = String(bundle.settings?.housekeeping_cap_effective_from || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effDate)) {
    errors.push('Housekeeping cap effective date must be YYYY-MM-DD.');
  }

  if (!Array.isArray(bundle.profiles) || bundle.profiles.length === 0) {
    errors.push('At least one attendance rule profile is required.');
  } else {
    for (const p of bundle.profiles) {
      const hd = Number(p.half_day_min_minutes);
      const fd = Number(p.full_day_min_minutes);
      const ot15 = Number(p.overtime_1_5p_min_minutes);
      const ot20 = Number(p.overtime_2p_min_minutes);
      if (![hd, fd, ot15, ot20].every((v) => Number.isFinite(v) && v > 0)) {
        errors.push(`Profile "${p.label || p.code}": all hour thresholds must be positive.`);
        continue;
      }
      if (!(hd < fd && fd < ot15 && ot15 < ot20)) {
        errors.push(
          `Profile "${p.label || p.code}": thresholds must strictly increase (Half Day < Full Day < 1.5P Flag < 2P Flag).`
        );
      }
      if (hd <= g) {
        errors.push(
          `Profile "${p.label || p.code}": Half Day threshold must exceed the ${g}m grace period.`
        );
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

export function getEffectiveThresholds(
  profile: AttendanceRuleProfile,
  graceMinutes: number
): EffectiveThresholds {
  const g = Math.max(0, Math.round(graceMinutes || 0));
  return {
    halfDayMin: Math.max(0, Math.round(profile.half_day_min_minutes) - g),
    fullDayMin: Math.max(0, Math.round(profile.full_day_min_minutes) - g),
    overtime15pMin: Math.max(0, Math.round(profile.overtime_1_5p_min_minutes) - g),
    overtime2pMin: Math.max(0, Math.round(profile.overtime_2p_min_minutes) - g),
  };
}

export function resolveRuleProfileForEmployee(
  params: {
    departmentId?: string | null;
    departmentName?: string | null;
  },
  profiles: readonly AttendanceRuleProfile[] = DEFAULT_ATTENDANCE_RULE_PROFILES
): AttendanceRuleProfile {
  const list = profiles && profiles.length > 0 ? profiles : DEFAULT_ATTENDANCE_RULE_PROFILES;
  const deptId = params.departmentId ? String(params.departmentId).trim() : '';
  const deptName = params.departmentName ? String(params.departmentName).trim().toLowerCase() : '';

  if (deptId) {
    const byId = list.find((p) => Array.isArray(p.department_ids) && p.department_ids.includes(deptId));
    if (byId) return byId;
  }

  if (deptName) {
    const byName = list.find(
      (p) =>
        Array.isArray(p.department_names) &&
        p.department_names.some((n) => String(n || '').trim().toLowerCase() === deptName)
    );
    if (byName) return byName;

    // Sensible keyword fallback for Cultural / Performances departments
    if (deptName.includes('cultural') || deptName.includes('performance')) {
      const cultural = list.find((p) => p.code === 'cultural_6h');
      if (cultural) return cultural;
    }
  }

  return list.find((p) => p.code === 'standard_12h') || list[0];
}

/**
 * Evaluates payable status & overtime review flag from net working minutes.
 * CRITICAL SAFETY INVARIANT: 1.5P and 2P are NEVER auto-approved — they always
 * return status='FD' (1.0) with overtimeFlag='POTENTIAL_1_5P' or 'POTENTIAL_2P'
 * and overtimeReviewStatus='pending'.
 */
export function evaluatePayableTierFromMinutes(
  netWorkingMinutes: number,
  profile: AttendanceRuleProfile,
  graceMinutes: number
): PayableTierEvaluation {
  const eff = getEffectiveThresholds(profile, graceMinutes);
  const mins = Math.max(0, Math.round(netWorkingMinutes));

  if (mins < eff.halfDayMin) {
    return { status: 'Absent', shiftMultiplier: 0, overtimeFlag: null, overtimeReviewStatus: null };
  }
  if (mins < eff.fullDayMin) {
    return { status: 'HD', shiftMultiplier: 0.5, overtimeFlag: null, overtimeReviewStatus: null };
  }
  if (mins < eff.overtime15pMin) {
    return { status: 'FD', shiftMultiplier: 1.0, overtimeFlag: null, overtimeReviewStatus: null };
  }
  if (mins < eff.overtime2pMin) {
    return {
      status: 'FD',
      shiftMultiplier: 1.0,
      overtimeFlag: 'POTENTIAL_1_5P',
      overtimeReviewStatus: 'pending',
    };
  }
  return {
    status: 'FD',
    shiftMultiplier: 1.0,
    overtimeFlag: 'POTENTIAL_2P',
    overtimeReviewStatus: 'pending',
  };
}

/**
 * SQL-consistent punch pairing & payable-day evaluator for a single employee business date.
 * - Even active punches (2, 4, 6...) pair chronologically (in_1->out_1) + (in_2->out_2) + ...
 * - Odd active punches (1, 3, 5...) on today/unfinished day (businessDate >= referenceDate)
 *   return attendanceState='on_shift' (Pending Out) so they auto-heal when punch-out arrives.
 * - Odd active punches on completed past days (businessDate < referenceDate) stay flagged
 *   as attendanceState='odd_punch' (0.0 payable until Admin reconciles).
 */
export function evaluateDayPayableFromPunches(params: {
  businessDate: string;
  referenceDate: string;
  dayPunches: readonly PunchLike[];
  profile: AttendanceRuleProfile;
  graceMinutes: number;
  ignoreBreakGap?: boolean;
}): PayableDayEvaluation {
  const { businessDate, referenceDate, dayPunches, profile, graceMinutes, ignoreBreakGap } = params;

  const active = [...dayPunches]
    .filter((p) => p.punch_status === 'active')
    .sort((a, b) => {
      const tA = Date.parse(a.effective_punch_at);
      const tB = Date.parse(b.effective_punch_at);
      if (tA !== tB) return tA - tB;
      return String(a.id).localeCompare(String(b.id));
    });

  if (active.length === 0) {
    return {
      status: 'Absent',
      shiftMultiplier: 0,
      attendanceState: 'no_punch',
      overtimeFlag: null,
      overtimeReviewStatus: null,
      profileCode: profile.code,
      activeCount: 0,
      isOddPunchCount: false,
      firstPunchAt: null,
      lastPunchAt: null,
      firstPunch12h: null,
      lastPunch12h: null,
      netWorkingMinutes: 0,
      breakMinutes: 0,
      maxBreakMinutes: 0,
      spanMinutes: 0,
      workingHoursFormatted: '0h 0m',
      breakHoursFormatted: '0h 0m',
    };
  }

  const first = active[0];
  const last = active[active.length - 1];
  const firstMs = Date.parse(first.effective_punch_at);
  const lastMs = Date.parse(last.effective_punch_at);
  const spanMinutes = Math.max(0, Math.round((lastMs - firstMs) / 60000));

  let netWorkingMinutes = 0;
  let breakMinutes = 0;
  let maxBreakMinutes = 0;

  if (ignoreBreakGap && active.length >= 2) {
    netWorkingMinutes = spanMinutes;
  } else {
    const pairCount = Math.floor(active.length / 2);
    for (let i = 0; i < pairCount; i++) {
      const pIn = Date.parse(active[i * 2].effective_punch_at);
      const pOut = Date.parse(active[i * 2 + 1].effective_punch_at);
      netWorkingMinutes += Math.max(0, Math.round((pOut - pIn) / 60000));
      if (i > 0) {
        const prevOut = Date.parse(active[i * 2 - 1].effective_punch_at);
        const gap = Math.max(0, Math.round((pIn - prevOut) / 60000));
        breakMinutes += gap;
        if (gap > maxBreakMinutes) maxBreakMinutes = gap;
      }
    }
  }

  const firstPunch12h = formatIsoToIstTime12h(first.effective_punch_at) || null;
  const isOddPunchCount = active.length % 2 === 1;

  if (isOddPunchCount) {
    const isUnfinishedDay = Boolean(referenceDate) && businessDate >= referenceDate;
    return {
      status: 'Absent',
      shiftMultiplier: 0,
      attendanceState: isUnfinishedDay ? 'on_shift' : 'odd_punch',
      overtimeFlag: null,
      overtimeReviewStatus: null,
      profileCode: profile.code,
      activeCount: active.length,
      isOddPunchCount: true,
      firstPunchAt: first.effective_punch_at,
      lastPunchAt: !isUnfinishedDay && active.length >= 3 ? last.effective_punch_at : null,
      firstPunch12h,
      lastPunch12h:
        !isUnfinishedDay && active.length >= 3
          ? formatIsoToIstTime12h(last.effective_punch_at) || null
          : null,
      netWorkingMinutes,
      breakMinutes,
      maxBreakMinutes,
      spanMinutes,
      workingHoursFormatted: formatMinutesCompact(netWorkingMinutes),
      breakHoursFormatted: formatMinutesCompact(breakMinutes),
    };
  }

  const tier = evaluatePayableTierFromMinutes(netWorkingMinutes, profile, graceMinutes);
  return {
    ...tier,
    attendanceState: 'complete',
    profileCode: profile.code,
    activeCount: active.length,
    isOddPunchCount: false,
    firstPunchAt: first.effective_punch_at,
    lastPunchAt: last.effective_punch_at,
    firstPunch12h,
    lastPunch12h: formatIsoToIstTime12h(last.effective_punch_at) || null,
    netWorkingMinutes,
    breakMinutes,
    maxBreakMinutes,
    spanMinutes,
    workingHoursFormatted: formatMinutesCompact(netWorkingMinutes),
    breakHoursFormatted: formatMinutesCompact(breakMinutes),
  };
}

/**
 * Computes Housekeeping Contractor daily payable cap summary:
 * - Individual worker attendance rows stay truthful (P / HD / A).
 * - For dates < effectiveFrom (e.g., <= 2026-12-20): payableDays = actualDays (uncapped).
 * - For dates >= effectiveFrom (e.g., >= 2026-12-21): payableDays = MIN(actualDays, dailyCap).
 * - Monthly total payable = sum of daily payableDays.
 */
export function computeHousekeepingCapSummary(params: {
  records: ReadonlyArray<{
    business_date: string;
    shift_multiplier: number;
    department_name?: string | null;
    is_housekeeping?: boolean;
  }>;
  settings?: Partial<AttendancePolicySettings> | null;
}): HousekeepingCapSummary {
  const settings = normalizePolicySettings(params.settings);
  const byDate = new Map<string, { actual: number; workers: number }>();

  for (const r of params.records) {
    const isHk =
      r.is_housekeeping !== undefined
        ? r.is_housekeeping
        : isHousekeepingDepartment(r.department_name);
    if (!isHk) continue;

    const d = String(r.business_date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;

    const mult = Number(r.shift_multiplier ?? 0);
    const cur = byDate.get(d) || { actual: 0, workers: 0 };
    cur.actual += Number.isFinite(mult) && mult > 0 ? mult : 0;
    if (mult > 0) cur.workers += 1;
    byDate.set(d, cur);
  }

  const days: HousekeepingDailyCapRow[] = [];
  let totalActualDays = 0;
  let totalPayableDays = 0;
  let totalCappedDays = 0;
  let cappedDayCount = 0;

  const sortedDates = Array.from(byDate.keys()).sort();
  for (const date of sortedDates) {
    const bucket = byDate.get(date)!;
    const actualDays = round2(bucket.actual);
    const isCapActive =
      settings.housekeeping_cap_enabled && date >= settings.housekeeping_cap_effective_from;
    const payableDays = isCapActive
      ? round2(Math.min(actualDays, settings.housekeeping_daily_payable_cap))
      : actualDays;
    const cappedDays = round2(Math.max(0, actualDays - payableDays));
    const isCapped = isCapActive && actualDays > settings.housekeeping_daily_payable_cap;

    totalActualDays = round2(totalActualDays + actualDays);
    totalPayableDays = round2(totalPayableDays + payableDays);
    totalCappedDays = round2(totalCappedDays + cappedDays);
    if (isCapped) cappedDayCount += 1;

    days.push({
      date,
      workerCount: bucket.workers,
      actualDays,
      payableDays,
      cappedDays,
      isCapActive,
      isCapped,
    });
  }

  return {
    capEnabled: settings.housekeeping_cap_enabled,
    effectiveFrom: settings.housekeeping_cap_effective_from,
    dailyCap: settings.housekeeping_daily_payable_cap,
    totalActualDays,
    totalPayableDays,
    totalCappedDays,
    cappedDayCount,
    days,
  };
}

/**
 * Helper to fetch live policy bundle from Supabase, falling back cleanly to defaults
 * if migration has not run yet or rows are absent.
 */
export async function loadAttendancePolicyBundle(admin: any): Promise<AttendancePolicyBundle> {
  try {
    const [settingsRes, profilesRes] = await Promise.all([
      admin.from('attendance_policy_settings').select('*').eq('id', 1).maybeSingle(),
      admin.from('attendance_rule_profiles').select('*').order('display_order', { ascending: true }),
    ]);

    const settings = settingsRes?.data
      ? normalizePolicySettings(settingsRes.data)
      : DEFAULT_ATTENDANCE_POLICY_SETTINGS;

    const profiles: AttendanceRuleProfile[] =
      Array.isArray(profilesRes?.data) && profilesRes.data.length > 0
        ? profilesRes.data.map((p: any) => ({
            code: String(p.code),
            label: String(p.label || p.code),
            label_hi: p.label_hi || null,
            default_shift_start: String(p.default_shift_start || '12:00:00'),
            default_shift_end: String(p.default_shift_end || '00:00:00'),
            shift_hours: Number(p.shift_hours ?? 12),
            half_day_min_minutes: Number(p.half_day_min_minutes ?? 240),
            full_day_min_minutes: Number(p.full_day_min_minutes ?? 540),
            overtime_1_5p_min_minutes: Number(p.overtime_1_5p_min_minutes ?? 840),
            overtime_2p_min_minutes: Number(p.overtime_2p_min_minutes ?? 1140),
            department_names: Array.isArray(p.department_names) ? p.department_names : [],
            department_ids: Array.isArray(p.department_ids) ? p.department_ids : [],
            display_order: Number(p.display_order ?? 0),
          }))
        : DEFAULT_ATTENDANCE_RULE_PROFILES;

    return { settings, profiles };
  } catch {
    return DEFAULT_ATTENDANCE_POLICY_BUNDLE;
  }
}
