import * as XLSX from 'xlsx';
import crypto from 'crypto';
/**
 * Parses a date string like "2026-09-18 to 2026-09-18", "18 Sep 2026 To 18 Sep 2026",
 * "18-09-2026 23:16", or "18-09-2026" into standard "YYYY-MM-DD".
 * Returns empty string if no valid date is matched. NEVER defaults to today's date.
 */
export function normalizeDateStringToIso(dateStr: any): string {
  if (dateStr === undefined || dateStr === null) return '';

  // Handle Excel date serial numbers (e.g. 46332 -> 2026-11-06)
  if (typeof dateStr === 'number' || (!isNaN(Number(dateStr)) && Number(dateStr) > 20000 && Number(dateStr) < 80000)) {
    try {
      const serial = Number(dateStr);
      const ssf = (XLSX as any).SSF;
      if (ssf && typeof ssf.parse_date_code === 'function') {
        const parsed = ssf.parse_date_code(serial);
        if (parsed && parsed.y && parsed.m && parsed.d) {
          const y = String(parsed.y);
          const m = String(parsed.m).padStart(2, '0');
          const d = String(parsed.d).padStart(2, '0');
          return `${y}-${m}-${d}`;
        }
      }
      // Math fallback
      const date = new Date(Math.round((serial - 25569) * 86400 * 1000));
      return date.toISOString().substring(0, 10);
    } catch {
      // Fall through to string patterns
    }
  }

  const clean = String(dateStr).trim();

  // Pattern: "YYYY-MM-DD to YYYY-MM-DD" or "YYYY-MM-DD"
  const isoMatch = clean.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  // Pattern: "18 Sep 2026 To 18 Sep 2026", "18 Sep 2026", "18 September 2026"
  const textMonthMatch = clean.match(/(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})/i);
  if (textMonthMatch) {
    const day = textMonthMatch[1].padStart(2, '0');
    const monStr = textMonthMatch[2].substring(0, 3).toLowerCase();
    const year = textMonthMatch[3];
    const months: Record<string, string> = {
      jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
      jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
    };
    const mon = months[monStr];
    if (mon) {
      return `${year}-${mon}-${day}`;
    }
  }

  // Pattern: "19-09-2026" or "19/09/2026" or "19-09-2026 00:21"
  const dmyMatch = clean.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const day = dmyMatch[1].padStart(2, '0');
    const mon = dmyMatch[2].padStart(2, '0');
    const year = dmyMatch[3];
    return `${year}-${mon}-${day}`;
  }

  return '';
}

export interface AttendanceRecord {
  petpoojaEmpId: number;
  employeeName: string;
  department: string;
  designation: string;
  businessDate: string; // YYYY-MM-DD
  dayOfWeek?: string;
  punchIn: string | null;
  punchOut: string | null;
  workingHours: string | null;
  breakHours: string | null;
  status: 'FD' | 'HD' | 'Absent';
  shiftMultiplier: number;
  rawRow: Record<string, any>;
}

export interface AttendanceParseResult {
  reportType: 'ATTENDANCE_MASTER';
  businessDate: string;
  businessDates?: string[];
  isMultiDay?: boolean;
  fileChecksum: string;
  fileName: string;
  recordCount: number;
  fdCount: number;
  hdCount: number;
  absentCount: number;
  records: AttendanceRecord[];
  unrecognizedStatuses: { row: number; empId: number; status: string }[];
}

export interface GroupedAttendanceDay {
  businessDate: string;
  recordCount: number;
  fdCount: number;
  hdCount: number;
  absentCount: number;
  records: AttendanceRecord[];
}

/**
 * Calculates SHA-256 checksum of uploaded buffer
 */
export function calculateFileChecksum(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Clean cell text
 */
function cleanText(val: any): string {
  if (val === undefined || val === null) return '';
  return String(val).trim();
}

/**
 * Strips trailing Petpooja status suffixes like "(Inactive)", "(Left)",
 * "(Resigned)", "(Terminated)" and normalizes whitespace.
 */
export function stripEmployeeStatusSuffix(name: string | null | undefined): string {
  if (!name) return '';
  return String(name)
    .replace(/\s*\((?:inactive|left|resigned|terminated)\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export const normalizeAttendoEmployeeName = stripEmployeeStatusSuffix;
export const stripAttendoStatusSuffix = stripEmployeeStatusSuffix;
export const cleanEmployeeName = stripEmployeeStatusSuffix;

/**
 * Computes signed arrival delta in minutes (negative = early, positive = late; monitoring only).
 * Mirrors PostgreSQL fn_compute_arrival_delta_minutes including 00:MM AM and PM->AM midnight wrap.
 */
export function computeArrivalDeltaMinutes(
  punchIn: string | null | undefined,
  shiftStartTime: string | null | undefined
): number | null {
  if (!punchIn || !shiftStartTime) return null;
  const cleanPunch = String(punchIn).trim();
  if (!cleanPunch || cleanPunch === '-') return null;

  let punchMins: number | null = null;
  const ampmMatch = cleanPunch.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i);
  if (ampmMatch) {
    let h = parseInt(ampmMatch[1], 10);
    const m = parseInt(ampmMatch[2], 10);
    const mer = ampmMatch[4].toUpperCase();
    if (h < 0 || h > 12 || m < 0 || m > 59) return null;
    if (mer === 'AM') {
      if (h === 12 || h === 0) h = 0;
    } else {
      if (h < 12) h += 12;
    }
    punchMins = h * 60 + m;
  } else {
    const h24Match = cleanPunch.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!h24Match) return null;
    const h = parseInt(h24Match[1], 10);
    const m = parseInt(h24Match[2], 10);
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    punchMins = h * 60 + m;
  }

  const shiftMatch = String(shiftStartTime).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!shiftMatch) return null;
  const sh = parseInt(shiftMatch[1], 10);
  const sm = parseInt(shiftMatch[2], 10);
  if (sh < 0 || sh > 23 || sm < 0 || sm > 59) return null;
  const shiftMins = sh * 60 + sm;

  let diff = punchMins - shiftMins;
  if (diff < -720) diff += 1440;
  else if (diff > 720) diff -= 1440;

  return diff;
}

/**
 * Parse Petpooja Attendance Excel/CSV buffer
 */
export function parsePetpoojaAttendanceBuffer(
  buffer: Buffer,
  fileName: string,
  options: { allowMultiDay?: boolean } = {}
): AttendanceParseResult {
  const allowMultiDay = Boolean(options.allowMultiDay);
  const fileChecksum = calculateFileChecksum(buffer);

  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', raw: false, cellDates: false });
  } catch (err: any) {
    throw new Error(`Invalid or unreadable spreadsheet file: ${err.message}`);
  }

  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    throw new Error('Uploaded workbook has no sheets.');
  }

  // Find the relevant attendance sheet
  let targetSheet: XLSX.WorkSheet | null = null;
  let targetSheetName = '';

  for (const name of workbook.SheetNames) {
    if (/attendance/i.test(name)) {
      targetSheet = workbook.Sheets[name];
      targetSheetName = name;
      break;
    }
  }

  // Fallback to first sheet
  if (!targetSheet) {
    targetSheetName = workbook.SheetNames[0];
    targetSheet = workbook.Sheets[targetSheetName];
  }

  if (!targetSheet) {
    throw new Error('Could not find a valid sheet in workbook.');
  }

  const rawRows: any[][] = XLSX.utils.sheet_to_json(targetSheet, {
    header: 1,
    defval: '',
    blankrows: false,
  });

  if (!rawRows || rawRows.length === 0) {
    throw new Error(`The attendance sheet "${targetSheetName}" is empty.`);
  }

  // Detect header row
  let headerIndex = -1;
  let colMap: {
    empId?: number;
    name?: number;
    dept?: number;
    desig?: number;
    date?: number;
    day?: number;
    punchIn?: number;
    punchOut?: number;
    workingHours?: number;
    breakHours?: number;
    status?: number;
  } = {};

  for (let r = 0; r < Math.min(15, rawRows.length); r++) {
    const row = rawRows[r].map((c) => cleanText(c).toLowerCase());

    const empIdIdx = row.findIndex((c) => /employee\s*(?:id|code|no)/i.test(c));
    const nameIdx = row.findIndex((c) => /employee\s*name/i.test(c) || /^name$/i.test(c));
    const dateIdx = row.findIndex((c) => /^date$/i.test(c) || /attendance\s*date/i.test(c));
    const statusIdx = row.findIndex((c) => /^status$/i.test(c));

    if (empIdIdx !== -1 && (dateIdx !== -1 || row.some((c) => /punch/i.test(c)))) {
      headerIndex = r;
      colMap.empId = empIdIdx;
      colMap.name = nameIdx !== -1 ? nameIdx : undefined;
      colMap.date = dateIdx !== -1 ? dateIdx : undefined;
      colMap.status = statusIdx !== -1 ? statusIdx : undefined;

      colMap.dept = row.findIndex((c) => /department/i.test(c));
      if (colMap.dept === -1) colMap.dept = undefined;

      colMap.desig = row.findIndex((c) => /designation/i.test(c));
      if (colMap.desig === -1) colMap.desig = undefined;

      colMap.day = row.findIndex((c) => /^day$/i.test(c));
      if (colMap.day === -1) colMap.day = undefined;

      colMap.punchIn = row.findIndex((c) => /punch\s*in/i.test(c) || /first\s*punch/i.test(c));
      if (colMap.punchIn === -1) colMap.punchIn = undefined;

      colMap.punchOut = row.findIndex((c) => /punch\s*out/i.test(c) || /last\s*punch/i.test(c));
      if (colMap.punchOut === -1) colMap.punchOut = undefined;

      colMap.workingHours = row.findIndex((c) => /working\s*hours/i.test(c) || /work\s*hours/i.test(c));
      if (colMap.workingHours === -1) colMap.workingHours = undefined;

      colMap.breakHours = row.findIndex((c) => /break/i.test(c));
      if (colMap.breakHours === -1) colMap.breakHours = undefined;

      break;
    }
  }

  if (headerIndex === -1 || colMap.empId === undefined) {
    throw new Error(
      `Unrecognized attendance report structure. Could not detect Petpooja attendance header row with "Employee ID". Found headers: [${(
        rawRows[0] || []
      )
        .map(cleanText)
        .join(', ')}]`
    );
  }

  if (colMap.date === undefined) {
    throw new Error(
      `Missing required "Date" column in attendance report. Detected columns: [${rawRows[headerIndex]
        .map(cleanText)
        .join(', ')}]`
    );
  }

  if (colMap.status === undefined) {
    throw new Error(
      `Missing required "Status" column in attendance report. Detected columns: [${rawRows[headerIndex]
        .map(cleanText)
        .join(', ')}]`
    );
  }

  // 1. Pre-scan all rows for attendance dates to validate single-day contract first
  const distinctDates = new Set<string>();
  for (let r = headerIndex + 1; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!row || row.length === 0) continue;
    const rawEmpId = cleanText(row[colMap.empId]);
    if (!rawEmpId) continue;
    const rawDate = row[colMap.date];
    const isoDate = normalizeDateStringToIso(rawDate);
    // console.log('DEBUG row:', r, 'colMap.date:', colMap.date, 'rawDate:', rawDate, 'isoDate:', isoDate);
    if (isoDate) {
      distinctDates.add(isoDate);
    }
  }

  if (distinctDates.size === 0) {
    throw new Error('Unable to identify any valid attendance dates in the file.');
  }

  if (!allowMultiDay && distinctDates.size > 1) {
    const dateList = Array.from(distinctDates).sort();
    throw new Error(
      `Multi-day attendance file rejected. Each import file must represent exactly ONE attendance date, but found ${
        distinctDates.size
      } dates (${dateList.slice(0, 3).join(', ')} ... ${dateList[dateList.length - 1]}). Please upload daily single-date exports.`
    );
  }

  const businessDates = Array.from(distinctDates).sort();
  const businessDate = businessDates[0];
  const seenEmpDateKeys = new Set<string>();
  const records: AttendanceRecord[] = [];
  const unrecognizedStatuses: { row: number; empId: number; status: string }[] = [];

  let fdCount = 0;
  let hdCount = 0;
  let absentCount = 0;

  for (let r = headerIndex + 1; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!row || row.length === 0) continue;

    const rawEmpId = cleanText(row[colMap.empId]);
    if (!rawEmpId) continue; // Skip trailing empty rows

    const empId = parseInt(rawEmpId, 10);
    if (isNaN(empId)) {
      throw new Error(`Row ${r + 1}: Invalid non-numeric Petpooja Employee ID "${rawEmpId}".`);
    }

    const rawDate = row[colMap.date];
    const isoDate = normalizeDateStringToIso(rawDate);
    if (!isoDate) {
      throw new Error(`Row ${r + 1}: Unable to parse attendance date "${rawDate}".`);
    }
    distinctDates.add(isoDate);

    const empDateKey = `${isoDate}|${empId}`;
    if (seenEmpDateKeys.has(empDateKey)) {
      throw new Error(`Duplicate record for Employee ID ${empId} on ${isoDate} detected in the same attendance file at row ${r + 1}.`);
    }
    seenEmpDateKeys.add(empDateKey);

    const rawName = colMap.name !== undefined ? cleanText(row[colMap.name]) : '';
    const name = stripEmployeeStatusSuffix(rawName);
    const dept = colMap.dept !== undefined ? cleanText(row[colMap.dept]) : '';
    const desig = colMap.desig !== undefined ? cleanText(row[colMap.desig]) : '';
    const dayOfWeek = colMap.day !== undefined ? cleanText(row[colMap.day]) : '';

    const rawPunchIn = colMap.punchIn !== undefined ? cleanText(row[colMap.punchIn]) : '';
    const rawPunchOut = colMap.punchOut !== undefined ? cleanText(row[colMap.punchOut]) : '';
    const rawWorkingHours = colMap.workingHours !== undefined ? cleanText(row[colMap.workingHours]) : '';
    const rawBreak = colMap.breakHours !== undefined ? cleanText(row[colMap.breakHours]) : '';

    const punchIn = rawPunchIn && rawPunchIn !== '-' ? rawPunchIn : null;
    const punchOut = rawPunchOut && rawPunchOut !== '-' ? rawPunchOut : null;
    const workingHours = rawWorkingHours && rawWorkingHours !== '-' ? rawWorkingHours : null;
    const breakHours = rawBreak && rawBreak !== '-' ? rawBreak : null;

    const rawStatus = cleanText(row[colMap.status]);
    let shiftMultiplier = 0.0;
    let status: 'FD' | 'HD' | 'Absent';

    if (rawStatus === 'FD' || rawStatus === 'P' || rawStatus === 'Present') {
      status = 'FD';
      shiftMultiplier = 1.0;
      fdCount++;
    } else if (rawStatus === 'HD' || rawStatus === 'Half Day') {
      status = 'HD';
      shiftMultiplier = 0.5;
      hdCount++;
    } else if (rawStatus === 'Absent' || rawStatus === 'A') {
      status = 'Absent';
      shiftMultiplier = 0.0;
      absentCount++;
    } else {
      unrecognizedStatuses.push({ row: r + 1, empId, status: rawStatus });
      status = 'Absent';
      shiftMultiplier = 0.0;
      absentCount++;
    }

    records.push({
      petpoojaEmpId: empId,
      employeeName: name,
      department: dept,
      designation: desig,
      businessDate: isoDate,
      dayOfWeek: dayOfWeek || undefined,
      punchIn,
      punchOut,
      workingHours,
      breakHours,
      status,
      shiftMultiplier,
      rawRow: {
        rawEmpId,
        rawName,
        rawDept: dept,
        rawDesig: desig,
        rawDate,
        rawStatus,
        rawPunchIn,
        rawPunchOut,
        rawWorkingHours,
        rawBreak,
      },
    });
  }

  if (records.length === 0) {
    throw new Error('No valid employee attendance records found in the file.');
  }


  if (unrecognizedStatuses.length > 0) {
    const samples = unrecognizedStatuses.slice(0, 5).map((u) => `Row ${u.row} (ID ${u.empId}): "${u.status}"`).join(', ');
    throw new Error(
      `Rejected file due to ${unrecognizedStatuses.length} unrecognized attendance statuses: ${samples}. Only FD, HD, and Absent are supported.`
    );
  }

  const sortedDates = Array.from(distinctDates).filter(Boolean).sort();

  return {
    reportType: 'ATTENDANCE_MASTER',
    businessDate: sortedDates[0] || businessDate,
    businessDates: sortedDates,
    isMultiDay: sortedDates.length > 1,
    fileChecksum,
    fileName,
    recordCount: records.length,
    fdCount,
    hdCount,
    absentCount,
    records,
    unrecognizedStatuses,
  };
}

export function parsePetpoojaAttendanceMultiDayBuffer(
  buffer: Buffer,
  fileName: string
): AttendanceParseResult {
  return parsePetpoojaAttendanceBuffer(buffer, fileName, { allowMultiDay: true });
}

export function groupAttendanceResultByBusinessDate(
  parsed: AttendanceParseResult
): GroupedAttendanceDay[] {
  const byDate = new Map<string, AttendanceRecord[]>();
  for (const rec of parsed.records || []) {
    if (!rec.businessDate) continue;
    const list = byDate.get(rec.businessDate);
    if (list) list.push(rec);
    else byDate.set(rec.businessDate, [rec]);
  }

  return Array.from(byDate.entries())
    .filter(([, recs]) => recs.length > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([businessDate, recs]) => {
      let fdCount = 0;
      let hdCount = 0;
      let absentCount = 0;
      for (const r of recs) {
        if (r.status === 'FD') fdCount++;
        else if (r.status === 'HD') hdCount++;
        else absentCount++;
      }
      return {
        businessDate,
        recordCount: recs.length,
        fdCount,
        hdCount,
        absentCount,
        records: recs,
      };
    });
}

// ============================================================================
// ATTENDO DAILY PUNCH REPORT MATRIX PARSER
// ============================================================================

export interface ParsedPunchTime {
  hours24: number;
  minutes: number;
  seconds: number;
  minutesOfDay: number;
  formatted12h: string;
}

export interface ParsedPunchEvent {
  petpoojaEmpId: number;
  employeeName: string;
  department: string;
  designation: string;
  originalBusinessDate: string; // YYYY-MM-DD (Attendo matrix column date)
  originalPunchAt: string; // YYYY-MM-DDTHH:mm:ss+05:30
  originalSeq: number; // 0-based count of identical original_punch_at on same (emp, originalBusinessDate)
  effectivePunchAt: string;
  effectiveBusinessDate: string;
  punchTime12h: string;
}

export interface DailyPunchEmployeeSummary {
  petpoojaEmpId: number;
  employeeName: string;
  department: string;
  designation: string;
  punchCount: number;
}

export interface DailyPunchReportParseResult {
  reportType: 'DAILY_PUNCH_REPORT';
  fileChecksum: string;
  fileName: string;
  dateFrom: string;
  dateTo: string;
  coveredDates: string[];
  employeeCount: number;
  nonZeroEmployeeCount: number;
  totalPunchCount: number;
  employeeSummaries: DailyPunchEmployeeSummary[];
  punches: ParsedPunchEvent[];
}

export function addCalendarDaysIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function format24hTo12h(hours24: number, minutes: number): string {
  const ampm = hours24 >= 12 ? 'PM' : 'AM';
  const h12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(minutes).padStart(2, '0')} ${ampm}`;
}

/**
 * Formats an ISO timestamp or Date in Asia/Kolkata (IST) into canonical 12-hour string e.g. "07:54 AM".
 */
export function formatIsoToIstTime12h(isoOrDate: string | Date | null | undefined): string {
  if (!isoOrDate) return '';
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const hourStr = parts.find((p) => p.type === 'hour')?.value || '00';
  const minStr = parts.find((p) => p.type === 'minute')?.value || '00';
  const hours24 = parseInt(hourStr, 10) % 24;
  const minutes = parseInt(minStr, 10);
  return format24hTo12h(hours24, minutes);
}

export function formatIstIsoTimestamp(
  isoDate: string,
  hours24: number,
  minutes: number,
  seconds: number = 0
): string {
  return `${isoDate}T${String(hours24).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}+05:30`;
}

/**
 * Parses a single punch token like "09:52 AM", "12:35 AM", "14:05", "7:04 pm".
 */
export function parsePunchTimeToken(rawToken: string): ParsedPunchTime | null {
  const clean = String(rawToken || '')
    .replace(/\u00A0/g, ' ')
    .trim();
  if (!clean || clean === '-' || clean === '--') return null;

  const ampmMatch = clean.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i);
  if (ampmMatch) {
    let h = parseInt(ampmMatch[1], 10);
    const m = parseInt(ampmMatch[2], 10);
    const s = ampmMatch[3] ? parseInt(ampmMatch[3], 10) : 0;
    const period = ampmMatch[4].toUpperCase();
    if (h < 1 || h > 12 || m < 0 || m > 59 || s < 0 || s > 59) return null;
    if (period === 'AM' && h === 12) h = 0;
    else if (period === 'PM' && h < 12) h += 12;
    return {
      hours24: h,
      minutes: m,
      seconds: s,
      minutesOfDay: h * 60 + m,
      formatted12h: format24hTo12h(h, m),
    };
  }

  const h24Match = clean.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (h24Match) {
    const h = parseInt(h24Match[1], 10);
    const m = parseInt(h24Match[2], 10);
    const s = h24Match[3] ? parseInt(h24Match[3], 10) : 0;
    if (h < 0 || h > 23 || m < 0 || m > 59 || s < 0 || s > 59) return null;
    return {
      hours24: h,
      minutes: m,
      seconds: s,
      minutesOfDay: h * 60 + m,
      formatted12h: format24hTo12h(h, m),
    };
  }

  return null;
}

/**
 * Resolves chronological IST timestamps inside a single Attendo cell (e.g. "06:51 PM\n07:16 AM").
 * Whenever time-of-day drops below the previous line, advance calendar date +1 while keeping originalBusinessDate = columnDate.
 */
export function resolveIntraCellPunchTimestamps(
  cellValue: any,
  columnDateIso: string
): Array<{
  originalPunchAt: string;
  originalBusinessDate: string;
  punchTime12h: string;
}> {
  if (cellValue === undefined || cellValue === null) return [];
  const rawStr = String(cellValue).trim();
  if (!rawStr || rawStr === '-' || rawStr === '--') return [];

  const lines = rawStr
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && l !== '-' && l !== '--');

  const resolved: Array<{
    originalPunchAt: string;
    originalBusinessDate: string;
    punchTime12h: string;
  }> = [];

  let currentDate = columnDateIso;
  let lastMinutesOfDay = -1;

  for (const line of lines) {
    const parsed = parsePunchTimeToken(line);
    if (!parsed) continue;
    if (lastMinutesOfDay !== -1 && parsed.minutesOfDay < lastMinutesOfDay) {
      currentDate = addCalendarDaysIso(currentDate, 1);
    }
    lastMinutesOfDay = parsed.minutesOfDay;
    const originalPunchAt = formatIstIsoTimestamp(currentDate, parsed.hours24, parsed.minutes, parsed.seconds);
    resolved.push({
      originalPunchAt,
      originalBusinessDate: columnDateIso,
      punchTime12h: parsed.formatted12h,
    });
  }

  return resolved;
}

/**
 * Parses Attendo's Daily Punch Report matrix (.xlsx/.xls/.csv) spanning 1, 14, 30+ days.
 */
export function parseDailyPunchReportBuffer(
  buffer: Buffer,
  fileName: string
): DailyPunchReportParseResult {
  const fileChecksum = calculateFileChecksum(buffer);

  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', raw: false, cellDates: false });
  } catch (err: any) {
    throw new Error(`Invalid or unreadable spreadsheet file: ${err.message}`);
  }

  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    throw new Error('Uploaded workbook has no sheets.');
  }

  let targetSheet: XLSX.WorkSheet | null = null;
  let targetSheetName = '';

  for (const name of workbook.SheetNames) {
    if (/daily\s*punch/i.test(name)) {
      targetSheet = workbook.Sheets[name];
      targetSheetName = name;
      break;
    }
  }

  if (!targetSheet) {
    for (const name of workbook.SheetNames) {
      const ws = workbook.Sheets[name];
      if (!ws) continue;
      const preview: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: false });
      const hasMatch = preview.slice(0, 15).some((r) => {
        const lower = (r || []).map((c: any) => cleanText(c).toLowerCase());
        return (
          lower.some((c) => /employee\s*(?:id|code|no)/i.test(c)) &&
          lower.some((c) => /\b\d{1,2}[-/]\d{1,2}[-/]\d{4}\b/.test(c))
        );
      });
      if (hasMatch) {
        targetSheet = ws;
        targetSheetName = name;
        break;
      }
    }
  }

  if (!targetSheet) {
    targetSheetName = workbook.SheetNames[0];
    targetSheet = workbook.Sheets[targetSheetName];
  }

  if (!targetSheet) {
    throw new Error('Could not find Daily Punch Report sheet in workbook.');
  }

  const rawRows: any[][] = XLSX.utils.sheet_to_json(targetSheet, {
    header: 1,
    defval: '',
    blankrows: false,
  });

  if (!rawRows || rawRows.length === 0) {
    throw new Error(`The Daily Punch Report sheet "${targetSheetName}" is empty.`);
  }

  let headerIndex = -1;
  let empIdCol = -1;
  let nameCol = -1;
  let deptCol = -1;
  let desigCol = -1;
  let dateColumns: Array<{ colIndex: number; isoDate: string }> = [];

  for (let r = 0; r < Math.min(15, rawRows.length); r++) {
    const row = rawRows[r] || [];
    const lower = row.map((c) => cleanText(c).toLowerCase());
    const idIdx = lower.findIndex((c) => /employee\s*(?:id|code|no)/i.test(c));
    if (idIdx === -1) continue;

    const cols: Array<{ colIndex: number; isoDate: string }> = [];
    for (let c = 0; c < row.length; c++) {
      if (c === idIdx) continue;
      const cellStr = cleanText(row[c]);
      if (!/\b\d{1,2}[-/]\d{1,2}[-/]\d{4}\b/.test(cellStr) && !/\b\d{4}-\d{2}-\d{2}\b/.test(cellStr)) {
        continue;
      }
      const iso = normalizeDateStringToIso(cellStr);
      if (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso)) {
        cols.push({ colIndex: c, isoDate: iso });
      }
    }

    if (cols.length > 0) {
      headerIndex = r;
      empIdCol = idIdx;
      nameCol = lower.findIndex((c) => /employee\s*name/i.test(c) || /^name$/i.test(c));
      deptCol = lower.findIndex((c) => /department/i.test(c));
      desigCol = lower.findIndex((c) => /designation/i.test(c));
      dateColumns = cols;
      break;
    }
  }

  if (headerIndex === -1 || empIdCol === -1 || dateColumns.length === 0) {
    throw new Error(
      `Unrecognized Daily Punch Report structure in sheet "${targetSheetName}". Expected "Employee ID" and DD-MM-YYYY date columns.`
    );
  }

  const coveredDates = Array.from(new Set(dateColumns.map((d) => d.isoDate))).sort();
  const dateFrom = coveredDates[0];
  const dateTo = coveredDates[coveredDates.length - 1];

  const employeeSummaries: DailyPunchEmployeeSummary[] = [];
  const punches: ParsedPunchEvent[] = [];
  let nonZeroEmployeeCount = 0;
  const seenEmployees = new Set<number>();

  for (let r = headerIndex + 1; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!row || row.length === 0) continue;

    const rawEmpId = cleanText(row[empIdCol]);
    if (!rawEmpId) continue;

    const empId = parseInt(rawEmpId, 10);
    if (isNaN(empId)) {
      throw new Error(`Row ${r + 1}: Invalid non-numeric Petpooja Employee ID "${rawEmpId}".`);
    }

    const rawName = nameCol !== -1 ? cleanText(row[nameCol]) : '';
    const employeeName = stripEmployeeStatusSuffix(rawName) || `Employee #${empId}`;
    const department = deptCol !== -1 ? cleanText(row[deptCol]) : '';
    const designation = desigCol !== -1 ? cleanText(row[desigCol]) : '';

    let empPunchCount = 0;

    for (const dc of dateColumns) {
      const resolved = resolveIntraCellPunchTimestamps(row[dc.colIndex], dc.isoDate);
      if (resolved.length === 0) continue;

      // Track occurrence count per (employee, originalBusinessDate, exact originalPunchAt timestamp)
      const seqCounter = new Map<string, number>();

      for (const p of resolved) {
        const seqKey = `${p.originalBusinessDate}|${p.originalPunchAt}`;
        const seq = seqCounter.get(seqKey) ?? 0;
        seqCounter.set(seqKey, seq + 1);

        punches.push({
          petpoojaEmpId: empId,
          employeeName,
          department,
          designation,
          originalBusinessDate: p.originalBusinessDate,
          originalPunchAt: p.originalPunchAt,
          originalSeq: seq,
          effectivePunchAt: p.originalPunchAt,
          effectiveBusinessDate: p.originalBusinessDate,
          punchTime12h: p.punchTime12h,
        });
        empPunchCount += 1;
      }
    }

    if (!seenEmployees.has(empId)) {
      seenEmployees.add(empId);
      employeeSummaries.push({
        petpoojaEmpId: empId,
        employeeName,
        department,
        designation,
        punchCount: empPunchCount,
      });
      if (empPunchCount > 0) nonZeroEmployeeCount += 1;
    }
  }

  return {
    reportType: 'DAILY_PUNCH_REPORT',
    fileChecksum,
    fileName,
    dateFrom,
    dateTo,
    coveredDates,
    employeeCount: employeeSummaries.length,
    nonZeroEmployeeCount,
    totalPunchCount: punches.length,
    employeeSummaries,
    punches,
  };
}
