export type AttendanceColumnKey =
  | 'petpoojaId'
  | 'staffMember'
  | 'deptRole'
  | 'shiftTiming'
  | 'status'
  | 'punchIn'
  | 'punchOut'
  | 'workingHours'
  | 'breakHours'
  | 'attendance'
  | 'source';

export type SortDirection = 'asc' | 'desc';

export interface AttendanceSortState {
  key: AttendanceColumnKey;
  dir: SortDirection;
}

export type PresenceFilterMode = 'all' | 'has' | 'missing';
export type WorkingHoursBucket = 'all' | 'ge8' | '4to8' | 'lt4' | 'missing';
export type BreakHoursBucket = 'all' | 'has' | 'none' | 'gt2';
export type StaffFlagMode = 'all' | 'issues' | 'overridden';
export type TimingBucket = 'early' | 'ontime' | 'late' | 'none';

export interface AttendanceColumnFilters {
  petpoojaIdQuery: string;
  petpoojaIdMode: PresenceFilterMode;
  staffQuery: string;
  staffFlag: StaffFlagMode;
  departments: string[];
  shifts: string[];
  timingBuckets: TimingBucket[];
  statuses: string[];
  punchInMode: PresenceFilterMode;
  punchOutMode: PresenceFilterMode;
  workingHoursBucket: WorkingHoursBucket;
  breakHoursBucket: BreakHoursBucket;
  multipliers: string[];
  sources: string[];
}

export function createEmptyAttendanceColumnFilters(): AttendanceColumnFilters {
  return {
    petpoojaIdQuery: '',
    petpoojaIdMode: 'all',
    staffQuery: '',
    staffFlag: 'all',
    departments: [],
    shifts: [],
    timingBuckets: [],
    statuses: [],
    punchInMode: 'all',
    punchOutMode: 'all',
    workingHoursBucket: 'all',
    breakHoursBucket: 'all',
    multipliers: [],
    sources: [],
  };
}

export interface FilterableAttendanceRow {
  employee_id: string;
  name: string;
  employee_code?: string | null;
  petpooja_emp_id?: number | string | null;
  status: string;
  shift_multiplier: number;
  punch_in?: string | null;
  punch_out?: string | null;
  working_hours?: string | null;
  break_hours?: string | null;
  source?: string | null;
  source_display_mode?: string | null;
  is_admin_override?: boolean | null;
  department?: any;
  role?: any;
  designation?: string | null;
  shift_name?: string | null;
  shift_name_hi?: string | null;
  arrival_delta_minutes?: number | null;
  punch_summary?: {
    issueCount?: number;
  } | null;
}

export function parseTimeToMinutes(raw?: string | null): number | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s || s === '—' || s === '-') return null;

  const ampmMatch = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
  if (ampmMatch) {
    let hh = Number(ampmMatch[1]);
    const mm = Number(ampmMatch[2]);
    const mer = ampmMatch[3].toUpperCase();
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
    if (mer === 'AM' && hh === 12) hh = 0;
    else if (mer === 'PM' && hh < 12) hh += 12;
    return hh * 60 + mm;
  }

  const h24Match = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (h24Match) {
    const hh = Number(h24Match[1]);
    const mm = Number(h24Match[2]);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
    return hh * 60 + mm;
  }

  return null;
}

export function parseDurationToMinutes(raw?: string | null): number | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s || s === '—' || s === '-') return null;

  // Format: "8h 30m", "8h", "45m"
  const hmMatch = s.match(/^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+(?:\.\d+)?)\s*m)?$/i);
  if (hmMatch && (hmMatch[1] || hmMatch[2])) {
    const h = Number(hmMatch[1] || 0);
    const m = Number(hmMatch[2] || 0);
    if (Number.isFinite(h) && Number.isFinite(m)) {
      return Math.round(h * 60 + m);
    }
  }

  // Format: "08:30" or "8:30:00"
  const colonMatch = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (colonMatch) {
    return Number(colonMatch[1]) * 60 + Number(colonMatch[2]);
  }

  const num = Number(s);
  return Number.isFinite(num) ? Math.round(num * 60) : null;
}

export function normalizeAttendanceStatusBucket(
  status?: string | null,
  shiftMultiplier?: number | null
): '2P' | 'FD' | 'HD' | 'Absent' | 'Weekly Off' | 'Leave' {
  const st = String(status || '').trim();
  if (st === '2P' || ((st === 'FD' || st === 'Present') && Number(shiftMultiplier) >= 2)) {
    return '2P';
  }
  if (st === 'FD' || st === 'Present') return 'FD';
  if (st === 'HD' || st === 'Half Day') return 'HD';
  if (st === 'Weekly Off') return 'Weekly Off';
  if (st === 'Leave') return 'Leave';
  return 'Absent';
}

export function normalizeAttendanceSourceBucket(row: {
  source_display_mode?: string | null;
  is_admin_override?: boolean | null;
  source?: string | null;
}):
  | 'biometric_adjusted'
  | 'admin_manual'
  | 'petpooja_biometric'
  | 'unrecorded'
  | 'legacy_manual' {
  if (row.source_display_mode === 'biometric_adjusted') return 'biometric_adjusted';
  if (row.source_display_mode === 'admin_manual') return 'admin_manual';
  if (row.source_display_mode === 'petpooja_biometric') return 'petpooja_biometric';
  if (row.is_admin_override) return 'biometric_adjusted';
  if (row.source === 'petpooja_biometric') return 'petpooja_biometric';
  if (row.source === 'unrecorded') return 'unrecorded';
  return 'legacy_manual';
}

export function getRowTimingBucket(deltaMinutes?: number | null): TimingBucket {
  if (deltaMinutes === null || deltaMinutes === undefined || Number.isNaN(Number(deltaMinutes))) {
    return 'none';
  }
  const mins = Math.round(Number(deltaMinutes));
  if (mins < 0) return 'early';
  if (mins > 0) return 'late';
  return 'ontime';
}

export function isColumnFilterActive(
  filters: AttendanceColumnFilters,
  col: AttendanceColumnKey
): boolean {
  switch (col) {
    case 'petpoojaId':
      return Boolean(filters.petpoojaIdQuery.trim()) || filters.petpoojaIdMode !== 'all';
    case 'staffMember':
      return Boolean(filters.staffQuery.trim()) || filters.staffFlag !== 'all';
    case 'deptRole':
      return filters.departments.length > 0;
    case 'shiftTiming':
      return filters.shifts.length > 0 || filters.timingBuckets.length > 0;
    case 'status':
      return filters.statuses.length > 0;
    case 'punchIn':
      return filters.punchInMode !== 'all';
    case 'punchOut':
      return filters.punchOutMode !== 'all';
    case 'workingHours':
      return filters.workingHoursBucket !== 'all';
    case 'breakHours':
      return filters.breakHoursBucket !== 'all';
    case 'attendance':
      return filters.multipliers.length > 0;
    case 'source':
      return filters.sources.length > 0;
  }
}

export function countActiveColumnFilters(filters: AttendanceColumnFilters): number {
  const keys: AttendanceColumnKey[] = [
    'petpoojaId',
    'staffMember',
    'deptRole',
    'shiftTiming',
    'status',
    'punchIn',
    'punchOut',
    'workingHours',
    'breakHours',
    'attendance',
    'source',
  ];
  return keys.filter((k) => isColumnFilterActive(filters, k)).length;
}

const STATUS_SORT_ORDER: Record<string, number> = {
  '2P': 5,
  FD: 4,
  HD: 3,
  'Weekly Off': 2,
  Leave: 1,
  Absent: 0,
};

function compareNullableNumbers(
  a: number | null,
  b: number | null,
  dir: SortDirection
): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return dir === 'asc' ? a - b : b - a;
}

function compareNullableStrings(
  a: string | null | undefined,
  b: string | null | undefined,
  dir: SortDirection
): number {
  const sa = (a || '').trim();
  const sb = (b || '').trim();
  if (!sa && !sb) return 0;
  if (!sa) return 1;
  if (!sb) return -1;
  return dir === 'asc' ? sa.localeCompare(sb) : sb.localeCompare(sa);
}

export function filterAndSortAttendanceRows<T extends FilterableAttendanceRow>(
  rows: T[],
  options: {
    searchQuery?: string;
    quickStatusFilter?: 'ALL' | 'ATTENTION' | 'FD' | 'HD' | 'Absent';
    columnFilters: AttendanceColumnFilters;
    sort: AttendanceSortState | null;
    getDepartmentLabel: (row: T) => string;
    getRoleLabel: (row: T) => string;
    getShiftLabel: (row: T) => string;
    getSourceLabel: (row: T) => string;
  }
): T[] {
  const {
    searchQuery = '',
    quickStatusFilter = 'ALL',
    columnFilters,
    sort,
    getDepartmentLabel,
    getRoleLabel,
    getShiftLabel,
    getSourceLabel,
  } = options;

  const q = searchQuery.trim().toLowerCase();
  const idQ = columnFilters.petpoojaIdQuery.trim().toLowerCase();
  const staffQ = columnFilters.staffQuery.trim().toLowerCase();

  const filtered = rows.filter((r) => {
    const deptLabel = getDepartmentLabel(r);
    const roleLabel = getRoleLabel(r);
    const shiftLabel = getShiftLabel(r);

    // 1. Global quick search
    if (q) {
      const hit =
        r.name.toLowerCase().includes(q) ||
        Boolean(r.employee_code && r.employee_code.toLowerCase().includes(q)) ||
        deptLabel.toLowerCase().includes(q) ||
        Boolean(r.petpooja_emp_id && String(r.petpooja_emp_id).includes(q));
      if (!hit) return false;
    }

    // 2. Quick status pills
    if (quickStatusFilter === 'ATTENTION' && Number(r.punch_summary?.issueCount || 0) <= 0) {
      return false;
    }
    if (
      quickStatusFilter === 'FD' &&
      !(r.status === 'FD' || r.status === 'Present' || r.status === '2P')
    ) {
      return false;
    }
    if (quickStatusFilter === 'HD' && !(r.status === 'HD' || r.status === 'Half Day')) {
      return false;
    }
    if (
      quickStatusFilter === 'Absent' &&
      !(r.status === 'Absent' || r.status === 'Weekly Off' || r.status === 'Leave')
    ) {
      return false;
    }

    // 3. Column-header filters
    const rawId = r.petpooja_emp_id !== null && r.petpooja_emp_id !== undefined && String(r.petpooja_emp_id).trim() !== ''
      ? String(r.petpooja_emp_id).trim()
      : '';
    if (columnFilters.petpoojaIdMode === 'has' && !rawId) return false;
    if (columnFilters.petpoojaIdMode === 'missing' && rawId) return false;
    if (idQ && !rawId.toLowerCase().includes(idQ) && !`#${rawId}`.toLowerCase().includes(idQ)) {
      return false;
    }

    if (staffQ) {
      const hitStaff =
        r.name.toLowerCase().includes(staffQ) ||
        Boolean(r.employee_code && r.employee_code.toLowerCase().includes(staffQ));
      if (!hitStaff) return false;
    }
    if (columnFilters.staffFlag === 'issues' && Number(r.punch_summary?.issueCount || 0) <= 0) {
      return false;
    }
    if (columnFilters.staffFlag === 'overridden' && !r.is_admin_override) {
      return false;
    }

    if (columnFilters.departments.length > 0 && !columnFilters.departments.includes(deptLabel)) {
      return false;
    }

    if (columnFilters.shifts.length > 0) {
      const key = shiftLabel || '__NONE__';
      if (!columnFilters.shifts.includes(key)) return false;
    }

    if (columnFilters.timingBuckets.length > 0) {
      const bucket = getRowTimingBucket(r.arrival_delta_minutes);
      if (!columnFilters.timingBuckets.includes(bucket)) return false;
    }

    if (columnFilters.statuses.length > 0) {
      const stBucket = normalizeAttendanceStatusBucket(r.status, r.shift_multiplier);
      if (!columnFilters.statuses.includes(stBucket)) return false;
    }

    const pIn = parseTimeToMinutes(r.punch_in);
    if (columnFilters.punchInMode === 'has' && pIn === null) return false;
    if (columnFilters.punchInMode === 'missing' && pIn !== null) return false;

    const pOut = parseTimeToMinutes(r.punch_out);
    if (columnFilters.punchOutMode === 'has' && pOut === null) return false;
    if (columnFilters.punchOutMode === 'missing' && pOut !== null) return false;

    if (columnFilters.workingHoursBucket !== 'all') {
      const workMins = parseDurationToMinutes(r.working_hours);
      if (columnFilters.workingHoursBucket === 'missing' && workMins !== null) return false;
      if (columnFilters.workingHoursBucket === 'ge8' && (workMins === null || workMins < 480)) return false;
      if (
        columnFilters.workingHoursBucket === '4to8' &&
        (workMins === null || workMins < 240 || workMins >= 480)
      ) {
        return false;
      }
      if (columnFilters.workingHoursBucket === 'lt4' && (workMins === null || workMins >= 240)) {
        return false;
      }
    }

    if (columnFilters.breakHoursBucket !== 'all') {
      const brkMins = parseDurationToMinutes(r.break_hours);
      if (columnFilters.breakHoursBucket === 'has' && (brkMins === null || brkMins <= 0)) {
        return false;
      }
      if (columnFilters.breakHoursBucket === 'none' && brkMins !== null && brkMins > 0) {
        return false;
      }
      if (columnFilters.breakHoursBucket === 'gt2' && (brkMins === null || brkMins <= 120)) {
        return false;
      }
    }

    if (columnFilters.multipliers.length > 0) {
      const multStr = Number(r.shift_multiplier || 0).toFixed(1);
      if (!columnFilters.multipliers.includes(multStr)) return false;
    }

    if (columnFilters.sources.length > 0) {
      const srcBucket = normalizeAttendanceSourceBucket(r);
      if (!columnFilters.sources.includes(srcBucket)) return false;
    }

    // Keep unused ref happy in strict mode
    void roleLabel;
    return true;
  });

  if (!sort) return filtered;

  return [...filtered].sort((a, b) => {
    const dir = sort.dir;
    switch (sort.key) {
      case 'petpoojaId': {
        const na = a.petpooja_emp_id !== null && a.petpooja_emp_id !== undefined && String(a.petpooja_emp_id).trim() !== '' ? Number(a.petpooja_emp_id) : null;
        const nb = b.petpooja_emp_id !== null && b.petpooja_emp_id !== undefined && String(b.petpooja_emp_id).trim() !== '' ? Number(b.petpooja_emp_id) : null;
        const c = compareNullableNumbers(
          na !== null && Number.isFinite(na) ? na : null,
          nb !== null && Number.isFinite(nb) ? nb : null,
          dir
        );
        return c || a.name.localeCompare(b.name);
      }
      case 'staffMember':
        return compareNullableStrings(a.name, b.name, dir);
      case 'deptRole': {
        const da = `${getDepartmentLabel(a)} ${getRoleLabel(a)}`.trim();
        const db = `${getDepartmentLabel(b)} ${getRoleLabel(b)}`.trim();
        return compareNullableStrings(da, db, dir) || a.name.localeCompare(b.name);
      }
      case 'shiftTiming': {
        const c = compareNullableStrings(getShiftLabel(a) || null, getShiftLabel(b) || null, dir);
        if (c !== 0) return c;
        const da = a.arrival_delta_minutes ?? null;
        const db = b.arrival_delta_minutes ?? null;
        return (
          compareNullableNumbers(
            da !== null && Number.isFinite(Number(da)) ? Number(da) : null,
            db !== null && Number.isFinite(Number(db)) ? Number(db) : null,
            dir
          ) || a.name.localeCompare(b.name)
        );
      }
      case 'status': {
        const sa = STATUS_SORT_ORDER[normalizeAttendanceStatusBucket(a.status, a.shift_multiplier)] ?? -1;
        const sb = STATUS_SORT_ORDER[normalizeAttendanceStatusBucket(b.status, b.shift_multiplier)] ?? -1;
        return (dir === 'asc' ? sa - sb : sb - sa) || a.name.localeCompare(b.name);
      }
      case 'punchIn':
        return (
          compareNullableNumbers(parseTimeToMinutes(a.punch_in), parseTimeToMinutes(b.punch_in), dir) ||
          a.name.localeCompare(b.name)
        );
      case 'punchOut':
        return (
          compareNullableNumbers(parseTimeToMinutes(a.punch_out), parseTimeToMinutes(b.punch_out), dir) ||
          a.name.localeCompare(b.name)
        );
      case 'workingHours':
        return (
          compareNullableNumbers(
            parseDurationToMinutes(a.working_hours),
            parseDurationToMinutes(b.working_hours),
            dir
          ) || a.name.localeCompare(b.name)
        );
      case 'breakHours':
        return (
          compareNullableNumbers(
            parseDurationToMinutes(a.break_hours),
            parseDurationToMinutes(b.break_hours),
            dir
          ) || a.name.localeCompare(b.name)
        );
      case 'attendance': {
        const ma = Number(a.shift_multiplier || 0);
        const mb = Number(b.shift_multiplier || 0);
        return (dir === 'asc' ? ma - mb : mb - ma) || a.name.localeCompare(b.name);
      }
      case 'source':
        return (
          compareNullableStrings(getSourceLabel(a), getSourceLabel(b), dir) ||
          a.name.localeCompare(b.name)
        );
    }
  });
}
