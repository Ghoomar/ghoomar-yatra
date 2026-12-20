import {
  addCalendarDaysIso,
  formatIsoToIstTime12h,
} from '@/lib/petpooja/attendance-parser';
import {
  evaluatePayableTierFromMinutes,
  type AttendanceRuleProfile,
} from '@/lib/attendance/payable-rules';

export type PunchOriginType = 'biometric' | 'admin_manual';
export type PunchEventStatus = 'active' | 'ignored_duplicate' | 'deleted';

export interface PunchEventRecord {
  id: string;
  employee_id: string;
  petpooja_emp_id?: number | null;
  batch_id?: string | null;
  origin_type: PunchOriginType;
  original_punch_at: string;
  original_business_date: string;
  original_seq: number;
  effective_punch_at: string;
  effective_business_date: string;
  punch_status: PunchEventStatus;
  is_time_edited: boolean;
  is_date_reassigned: boolean;
  modified_by?: string | null;
  modified_at?: string | null;
  modification_reason?: string | null;
}

export type AttendanceIssueCode =
  | 'DOUBLE_PUNCH'
  | 'ODD_PUNCH'
  | 'ON_SHIFT'
  | 'OVERNIGHT_SPLIT'
  | 'LONG_BREAK'
  | 'EXTENDED_DOUBLE_SHIFT'
  | 'POTENTIAL_1_5P'
  | 'POTENTIAL_2P'
  | 'MASTER_MISMATCH';

export interface AttendanceIssue {
  code: AttendanceIssueCode;
  severity: 'warning' | 'info' | 'critical';
  punchIds?: string[];
  suggestedMove?: {
    punchId: string;
    fromDate: string;
    toDate: string;
    punchTime12h: string;
  };
  suggestedIgnoreIds?: string[];
  details?: Record<string, string | number | boolean | null>;
}

export interface ComputedShiftMetrics {
  activeCount: number;
  ignoredCount: number;
  deletedCount: number;
  firstPunchAt: string | null;
  lastPunchAt: string | null;
  firstPunch12h: string | null;
  lastPunch12h: string | null;
  workingMinutes: number;
  breakMinutes: number;
  maxBreakMinutes: number;
  spanMinutes: number;
  workingHoursFormatted: string;
  breakHoursFormatted: string;
  isOddPunchCount: boolean;
  suggestedStatus: 'FD' | 'HD' | 'Absent';
  suggestedMultiplier: number;
  suggestedOvertimeFlag?: 'POTENTIAL_1_5P' | 'POTENTIAL_2P' | null;
}

export interface DiscrepancyEvaluation {
  issues: AttendanceIssue[];
  issueCodes: AttendanceIssueCode[];
  issueCount: number;
  hasDoublePunch: boolean;
  hasOddPunch: boolean;
  hasOnShift: boolean;
  hasOvernightSplit: boolean;
  hasLongBreak: boolean;
  hasExtendedShift: boolean;
  hasPotential15p: boolean;
  hasPotential2p: boolean;
  hasMasterMismatch: boolean;
  metrics: ComputedShiftMetrics;
}

export interface NightShiftStreakMove {
  punchId: string;
  fromDate: string;
  toDate: string;
  punchTime12h: string;
  effectivePunchAt: string;
  reason: string;
}

export interface MasterAttendanceLike {
  status?: string | null;
  shift_multiplier?: number | null;
  working_hours?: string | null;
  is_admin_override?: boolean | null;
  ignore_break_gap?: boolean | null;
  overtime_flag?: string | null;
  overtime_review_status?: string | null;
  attendance_state?: string | null;
}

export function formatDurationHoursMinutes(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${h}h ${m}m`;
}

/**
 * Returns minutes since 00:00 in Asia/Kolkata (IST) for any ISO timestamp.
 */
export function getIstMinutesOfDay(iso: string): number {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 0;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const hh = parseInt(parts.find((p) => p.type === 'hour')?.value || '0', 10) % 24;
  const mm = parseInt(parts.find((p) => p.type === 'minute')?.value || '0', 10);
  return hh * 60 + mm;
}

export function sortPunchesChronologically<T extends { effective_punch_at: string; id: string }>(
  punches: readonly T[]
): T[] {
  return [...punches].sort((a, b) => {
    const tA = Date.parse(a.effective_punch_at);
    const tB = Date.parse(b.effective_punch_at);
    if (tA !== tB) return tA - tB;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Computes real-time First Punch, Last Punch, Net Working Hours, Break Hours, and Status suggestion
 * from a single business day's punch list.
 */
export function computeShiftMetricsFromPunches(
  dayPunches: readonly PunchEventRecord[],
  options?: {
    ignoreBreakGap?: boolean;
    profile?: AttendanceRuleProfile | null;
    graceMinutes?: number;
  }
): ComputedShiftMetrics {
  const active = sortPunchesChronologically(
    dayPunches.filter((p) => p.punch_status === 'active')
  );
  const ignoredCount = dayPunches.filter((p) => p.punch_status === 'ignored_duplicate').length;
  const deletedCount = dayPunches.filter((p) => p.punch_status === 'deleted').length;

  if (active.length === 0) {
    return {
      activeCount: 0,
      ignoredCount,
      deletedCount,
      firstPunchAt: null,
      lastPunchAt: null,
      firstPunch12h: null,
      lastPunch12h: null,
      workingMinutes: 0,
      breakMinutes: 0,
      maxBreakMinutes: 0,
      spanMinutes: 0,
      workingHoursFormatted: '0h 0m',
      breakHoursFormatted: '0h 0m',
      isOddPunchCount: false,
      suggestedStatus: 'Absent',
      suggestedMultiplier: 0,
    };
  }

  const first = active[0];
  const last = active[active.length - 1];
  const firstMs = Date.parse(first.effective_punch_at);
  const lastMs = Date.parse(last.effective_punch_at);
  const spanMinutes = Math.max(0, Math.round((lastMs - firstMs) / 60000));

  let workingMinutes = 0;
  let breakMinutes = 0;
  let maxBreakMinutes = 0;

  if (options?.ignoreBreakGap && active.length >= 2) {
    workingMinutes = spanMinutes;
    breakMinutes = 0;
    maxBreakMinutes = 0;
  } else {
    const pairCount = Math.floor(active.length / 2);
    for (let i = 0; i < pairCount; i++) {
      const pIn = Date.parse(active[i * 2].effective_punch_at);
      const pOut = Date.parse(active[i * 2 + 1].effective_punch_at);
      workingMinutes += Math.max(0, Math.round((pOut - pIn) / 60000));

      if (i > 0) {
        const prevOut = Date.parse(active[i * 2 - 1].effective_punch_at);
        const gap = Math.max(0, Math.round((pIn - prevOut) / 60000));
        breakMinutes += gap;
        if (gap > maxBreakMinutes) maxBreakMinutes = gap;
      }
    }
  }

  const isOddPunchCount = active.length % 2 === 1;
  let suggestedStatus: 'FD' | 'HD' | 'Absent' = 'Absent';
  let suggestedMultiplier = 0.0;
  let suggestedOvertimeFlag: 'POTENTIAL_1_5P' | 'POTENTIAL_2P' | null = null;

  if (options?.profile) {
    // Punch-first configurable rules mode:
    // - Odd punches remain 0.0 (Pending Out / Needs Reconciliation) — never guess from spanMinutes.
    // - 1.5P / 2P are NEVER auto-approved; always capped at FD (1.0) + review flag.
    if (!isOddPunchCount || options.ignoreBreakGap) {
      const tier = evaluatePayableTierFromMinutes(
        workingMinutes,
        options.profile,
        options.graceMinutes ?? 20
      );
      suggestedStatus = tier.status;
      suggestedMultiplier = tier.shiftMultiplier;
      suggestedOvertimeFlag = tier.overtimeFlag;
    }
  } else {
    const evalMinutes = workingMinutes > 0 ? workingMinutes : spanMinutes;
    if (evalMinutes >= 1080 && (active.length >= 2 || options?.ignoreBreakGap)) {
      suggestedStatus = 'FD';
      suggestedMultiplier = 2.0;
    } else if (evalMinutes >= 420) {
      suggestedStatus = 'FD';
      suggestedMultiplier = 1.0;
    } else if (evalMinutes >= 180) {
      suggestedStatus = 'HD';
      suggestedMultiplier = 0.5;
    }
  }

  return {
    activeCount: active.length,
    ignoredCount,
    deletedCount,
    firstPunchAt: first.effective_punch_at,
    lastPunchAt: active.length >= 2 ? last.effective_punch_at : null,
    firstPunch12h: formatIsoToIstTime12h(first.effective_punch_at) || null,
    lastPunch12h: active.length >= 2 ? formatIsoToIstTime12h(last.effective_punch_at) || null : null,
    workingMinutes,
    breakMinutes,
    maxBreakMinutes,
    spanMinutes,
    workingHoursFormatted: formatDurationHoursMinutes(workingMinutes),
    breakHoursFormatted: formatDurationHoursMinutes(breakMinutes),
    isOddPunchCount,
    suggestedStatus,
    suggestedMultiplier,
    suggestedOvertimeFlag,
  };
}

/**
 * Pure Attendance Discrepancy Engine operating over [D-1, D, D+1] punches + Master attendance record.
 * Never depends on employees.assigned_shift_id (works directly from punch timestamps).
 */
export function evaluateEmployeeDayDiscrepancies(params: {
  targetDate: string;
  punchesByDate: Record<string, readonly PunchEventRecord[]>;
  masterRecord?: MasterAttendanceLike | null;
  referenceDate?: string;
  profile?: AttendanceRuleProfile | null;
  graceMinutes?: number;
  suppressMasterMismatch?: boolean;
}): DiscrepancyEvaluation {
  const {
    targetDate,
    punchesByDate,
    masterRecord,
    referenceDate,
    profile,
    graceMinutes = 20,
    suppressMasterMismatch = false,
  } = params;
  const prevDate = addCalendarDaysIso(targetDate, -1);
  const nextDate = addCalendarDaysIso(targetDate, 1);

  const dayPunches = punchesByDate[targetDate] || [];
  const prevPunches = punchesByDate[prevDate] || [];
  const nextPunches = punchesByDate[nextDate] || [];

  const ignoreGap = Boolean(masterRecord?.ignore_break_gap);
  const metrics = computeShiftMetricsFromPunches(dayPunches, {
    ignoreBreakGap: ignoreGap,
    profile,
    graceMinutes,
  });

  const activeDay = sortPunchesChronologically(dayPunches.filter((p) => p.punch_status === 'active'));
  const activePrev = sortPunchesChronologically(prevPunches.filter((p) => p.punch_status === 'active'));
  const activeNext = sortPunchesChronologically(nextPunches.filter((p) => p.punch_status === 'active'));

  const issues: AttendanceIssue[] = [];

  // 1. Double / Rapid Punches (<= 10 minutes apart on targetDate)
  const rapidDupIds: string[] = [];
  for (let i = 1; i < activeDay.length; i++) {
    const diffMs = Date.parse(activeDay[i].effective_punch_at) - Date.parse(activeDay[i - 1].effective_punch_at);
    if (diffMs >= 0 && diffMs <= 10 * 60 * 1000) {
      rapidDupIds.push(activeDay[i].id);
    }
  }
  if (rapidDupIds.length > 0) {
    issues.push({
      code: 'DOUBLE_PUNCH',
      severity: 'warning',
      punchIds: rapidDupIds,
      suggestedIgnoreIds: rapidDupIds,
      details: { count: rapidDupIds.length },
    });
  }

  // 2. Odd / Missing Punches (1, 3, 5... active punches)
  // On today / unfinished business day (targetDate >= referenceDate), surface as ON_SHIFT
  // instead of a false completed-day ODD_PUNCH / Absent error.
  const isUnfinishedBusinessDay = Boolean(referenceDate) && targetDate >= String(referenceDate);
  let spilloverMove: AttendanceIssue['suggestedMove'] | undefined;
  if (activeDay.length % 2 === 1) {
    if (isUnfinishedBusinessDay) {
      issues.push({
        code: 'ON_SHIFT',
        severity: 'info',
        punchIds: [activeDay[activeDay.length - 1].id],
        details: {
          activeCount: activeDay.length,
          firstPunch12h: metrics.firstPunch12h,
        },
      });
    } else {
      const lastDayPunch = activeDay[activeDay.length - 1];
      const lastDayMs = Date.parse(lastDayPunch.effective_punch_at);

      // Check D+1 first punch in 00:00..09:30 IST window within 18h of D's last punch
      const nextMorning = activeNext.find((np) => {
        const mins = getIstMinutesOfDay(np.effective_punch_at);
        const diffHrs = (Date.parse(np.effective_punch_at) - lastDayMs) / 3600000;
        return mins <= 9 * 60 + 30 && diffHrs > 0 && diffHrs <= 18;
      });

      if (nextMorning) {
        spilloverMove = {
          punchId: nextMorning.id,
          fromDate: nextDate,
          toDate: targetDate,
          punchTime12h: formatIsoToIstTime12h(nextMorning.effective_punch_at),
        };
      } else {
        // Or if D's FIRST punch is early morning <= 10:00 AM and D-1 had an evening punch (>= 17:00) or odd count
        const firstDayPunch = activeDay[0];
        const firstMins = getIstMinutesOfDay(firstDayPunch.effective_punch_at);
        const prevEvening = activePrev.length > 0 ? activePrev[activePrev.length - 1] : null;
        if (
          firstMins <= 10 * 60 &&
          prevEvening &&
          getIstMinutesOfDay(prevEvening.effective_punch_at) >= 17 * 60 &&
          (Date.parse(firstDayPunch.effective_punch_at) - Date.parse(prevEvening.effective_punch_at)) / 3600000 <= 18
        ) {
          spilloverMove = {
            punchId: firstDayPunch.id,
            fromDate: targetDate,
            toDate: prevDate,
            punchTime12h: formatIsoToIstTime12h(firstDayPunch.effective_punch_at),
          };
        }
      }

      issues.push({
        code: 'ODD_PUNCH',
        severity: 'warning',
        punchIds: [activeDay[activeDay.length - 1].id],
        suggestedMove: spilloverMove,
        details: { activeCount: activeDay.length },
      });
    }
  }

  // 3. Overnight Shift Split / Inversion
  // Case A: D ends with evening punch (>= 17:00) & unpaired/single OR odd + D+1 starts <= 10:00 AM
  // Case B: D has inverted pair [AM <= 10:00, PM >= 17:00] on consecutive night shift (D-1 has PM >= 17:00 or D's span >= 9h with AM followed by PM >= 17:00 where D+1 has AM <= 10:00)
  let overnightSplitMove: AttendanceIssue['suggestedMove'] | undefined;
  const firstDayMins = activeDay.length > 0 ? getIstMinutesOfDay(activeDay[0].effective_punch_at) : -1;
  const lastDayMins = activeDay.length > 0 ? getIstMinutesOfDay(activeDay[activeDay.length - 1].effective_punch_at) : -1;

  if (spilloverMove) {
    overnightSplitMove = spilloverMove;
  } else if (activeDay.length === 2 && firstDayMins <= 10 * 60 && lastDayMins >= 17 * 60) {
    // Check if D-1 ended with evening punch OR D+1 has morning punch <= 10:00 AM (inverted night shift streak)
    const prevEndsEvening =
      activePrev.length > 0 && getIstMinutesOfDay(activePrev[activePrev.length - 1].effective_punch_at) >= 17 * 60;
    const nextHasMorning =
      activeNext.length > 0 && getIstMinutesOfDay(activeNext[0].effective_punch_at) <= 10 * 60;
    if (prevEndsEvening || nextHasMorning) {
      overnightSplitMove = {
        punchId: activeDay[0].id,
        fromDate: targetDate,
        toDate: prevDate,
        punchTime12h: formatIsoToIstTime12h(activeDay[0].effective_punch_at),
      };
    }
  }

  if (overnightSplitMove) {
    issues.push({
      code: 'OVERNIGHT_SPLIT',
      severity: 'info',
      suggestedMove: overnightSplitMove,
    });
  }

  // 4A. Abnormal Break (> 4 hours = 240 min)
  if (!ignoreGap && metrics.maxBreakMinutes > 240) {
    issues.push({
      code: 'LONG_BREAK',
      severity: 'warning',
      details: { breakMinutes: metrics.maxBreakMinutes },
    });
  }

  // 4B. Extended / Double Shift (>= 18 hours = 1080 min span)
  if (metrics.spanMinutes >= 1080 && (activeDay.length >= 2 || ignoreGap)) {
    issues.push({
      code: 'EXTENDED_DOUBLE_SHIFT',
      severity: 'info',
      details: { spanMinutes: metrics.spanMinutes },
    });
  }

  // 4C. Overtime Review Flags (Potential 1.5P / Potential 2P — NEVER auto-approved)
  const otAlreadyDecided =
    masterRecord?.overtime_review_status === 'approved_1_5p' ||
    masterRecord?.overtime_review_status === 'approved_2p' ||
    masterRecord?.overtime_review_status === 'kept_1p';

  if (profile && !otAlreadyDecided && !masterRecord?.is_admin_override && activeDay.length >= 2 && activeDay.length % 2 === 0) {
    const tier = evaluatePayableTierFromMinutes(metrics.workingMinutes, profile, graceMinutes);
    if (tier.overtimeFlag === 'POTENTIAL_1_5P') {
      issues.push({
        code: 'POTENTIAL_1_5P',
        severity: 'warning',
        details: { workingMinutes: metrics.workingMinutes, profileCode: profile.code },
      });
    } else if (tier.overtimeFlag === 'POTENTIAL_2P') {
      issues.push({
        code: 'POTENTIAL_2P',
        severity: 'warning',
        details: { workingMinutes: metrics.workingMinutes, profileCode: profile.code },
      });
    }
  } else if (
    !otAlreadyDecided &&
    !masterRecord?.is_admin_override &&
    (masterRecord?.overtime_flag === 'POTENTIAL_1_5P' || masterRecord?.overtime_flag === 'POTENTIAL_2P')
  ) {
    issues.push({
      code: masterRecord.overtime_flag,
      severity: 'warning',
      details: { workingMinutes: metrics.workingMinutes },
    });
  }

  // 5. Punch vs Attendance Master discrepancy (suppressed on punch-first days where Master is retired)
  if (!suppressMasterMismatch && masterRecord && !masterRecord.is_admin_override && masterRecord.status) {
    const ms = masterRecord.status;
    const pairedHoursMins = metrics.workingMinutes;
    const isPaired = activeDay.length >= 2 && activeDay.length % 2 === 0;
    const contradicts =
      (ms === 'Absent' && isPaired && pairedHoursMins >= 240) ||
      ((ms === 'HD' || ms === 'Half Day') && isPaired && pairedHoursMins >= 420) ||
      ((ms === 'FD' || ms === 'Present') &&
        ((activeDay.length === 0 && dayPunches.length === 0) ||
          (isPaired && pairedHoursMins < 240 && !overnightSplitMove)));

    if (contradicts) {
      issues.push({
        code: 'MASTER_MISMATCH',
        severity: 'warning',
        details: {
          masterStatus: ms,
          computedStatus: metrics.suggestedStatus,
          workingMinutes: pairedHoursMins,
        },
      });
    }
  }

  const issueCodes = Array.from(new Set(issues.map((i) => i.code)));
  return {
    issues,
    issueCodes,
    issueCount: issueCodes.length,
    hasDoublePunch: issueCodes.includes('DOUBLE_PUNCH'),
    hasOddPunch: issueCodes.includes('ODD_PUNCH'),
    hasOnShift: issueCodes.includes('ON_SHIFT'),
    hasOvernightSplit: issueCodes.includes('OVERNIGHT_SPLIT'),
    hasLongBreak: issueCodes.includes('LONG_BREAK'),
    hasExtendedShift: issueCodes.includes('EXTENDED_DOUBLE_SHIFT'),
    hasPotential15p: issueCodes.includes('POTENTIAL_1_5P'),
    hasPotential2p: issueCodes.includes('POTENTIAL_2P'),
    hasMasterMismatch: issueCodes.includes('MASTER_MISMATCH'),
    metrics,
  };
}

/**
 * Scans up to 7 days [anchorDate-6 .. anchorDate+1] to detect multi-day inverted night shifts
 * (e.g. AM clock-out landing on D_k instead of D_{k-1}) and returns staged move actions
 * for one-click preview inside the 7-Day Night Shift Helper.
 */
export function detectSevenDayNightShiftStreak(
  punchesByDate: Record<string, readonly PunchEventRecord[]>,
  anchorDate: string,
  lookbackDays: number = 6
): NightShiftStreakMove[] {
  const dates: string[] = [];
  for (let offset = -lookbackDays; offset <= 1; offset++) {
    dates.push(addCalendarDaysIso(anchorDate, offset));
  }

  const moves: NightShiftStreakMove[] = [];
  const movedIds = new Set<string>();

  for (let i = 1; i < dates.length; i++) {
    const prevDate = dates[i - 1];
    const currDate = dates[i];

    const prevActive = sortPunchesChronologically(
      (punchesByDate[prevDate] || []).filter((p) => p.punch_status === 'active' && !movedIds.has(p.id))
    );
    const currActive = sortPunchesChronologically(
      (punchesByDate[currDate] || []).filter((p) => p.punch_status === 'active' && !movedIds.has(p.id))
    );

    if (prevActive.length === 0 || currActive.length === 0) continue;

    const prevLast = prevActive[prevActive.length - 1];
    const prevLastMins = getIstMinutesOfDay(prevLast.effective_punch_at);
    const currFirst = currActive[0];
    const currFirstMins = getIstMinutesOfDay(currFirst.effective_punch_at);
    const diffHours =
      (Date.parse(currFirst.effective_punch_at) - Date.parse(prevLast.effective_punch_at)) / 3600000;

    // Prev date has an evening IN (>= 17:00 IST) that needs an OUT, OR currDate is an inverted [AM <= 10:00, PM >= 17:00]
    const prevNeedsNightOut = prevLastMins >= 17 * 60 && (prevActive.length === 1 || prevActive.length % 2 === 1);
    const currIsInvertedNight =
      currActive.length >= 2 &&
      currFirstMins <= 10 * 60 &&
      getIstMinutesOfDay(currActive[currActive.length - 1].effective_punch_at) >= 17 * 60;

    if (currFirstMins <= 10 * 60 && diffHours > 0 && diffHours <= 18 && (prevNeedsNightOut || currIsInvertedNight)) {
      movedIds.add(currFirst.id);
      moves.push({
        punchId: currFirst.id,
        fromDate: currDate,
        toDate: prevDate,
        punchTime12h: formatIsoToIstTime12h(currFirst.effective_punch_at),
        effectivePunchAt: currFirst.effective_punch_at,
        reason: `Night shift clock-out moved from ${currDate} to ${prevDate}`,
      });
    }
  }

  return moves;
}
