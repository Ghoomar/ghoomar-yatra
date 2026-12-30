/**
 * Authoritative 02:30 AM IST Business-Date Rollover & Timestamp Helpers
 *
 * Ghoomar Yatra's Petpooja business day runs from 02:30:00 IST to 02:29:59 IST
 * the following calendar day. Any timestamp whose IST clock time is strictly
 * before 02:30:00 belongs to the previous calendar day's business_date.
 */

const IST_OFFSET_MS = 330 * 60 * 1000;
const ROLLOVER_MINUTES = 2 * 60 + 30; // 150 minutes = 02:30 AM

const MONTHS_SHORT: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

export interface ParsedPetpoojaTimestamp {
  isoUtc: string;
  istIso: string;
  istDate: string;
  businessDate: string;
  istMinutesOfDay: number;
  hasTime: boolean;
}

export function subtractCalendarDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - days));
  return dt.toISOString().slice(0, 10);
}

export function addCalendarDays(isoDate: string, days: number): string {
  return subtractCalendarDays(isoDate, -days);
}

/**
 * Converts an Excel serial date number (1900 date system) into IST calendar parts.
 */
function excelSerialToIstParts(serial: number): {
  dateStr: string;
  hour: number;
  minute: number;
  second: number;
  hasTime: boolean;
} {
  const wholeDays = Math.floor(serial);
  const fraction = serial - wholeDays;
  // Excel epoch 1899-12-30 UTC
  const utcDate = new Date(Date.UTC(1899, 11, 30 + wholeDays));
  const dateStr = utcDate.toISOString().slice(0, 10);
  const totalSeconds = Math.round(fraction * 86400);
  const hour = Math.floor(totalSeconds / 3600) % 24;
  const minute = Math.floor((totalSeconds % 3600) / 60);
  const second = totalSeconds % 60;
  return {
    dateStr,
    hour,
    minute,
    second,
    hasTime: fraction > 0,
  };
}

/**
 * Extracts a YYYY-MM-DD calendar date from common Petpooja date formats
 * (YYYY-MM-DD, DD-MM-YYYY, DD/MM/YYYY, DD MMM YYYY, or Excel serial).
 */
export function parsePetpoojaDateOnly(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 80000) {
    return excelSerialToIstParts(raw).dateStr;
  }
  const clean = String(raw).trim();
  if (!clean) return '';

  if (/^\d{5}(\.\d+)?$/.test(clean)) {
    const num = Number(clean);
    if (num > 20000 && num < 80000) {
      return excelSerialToIstParts(num).dateStr;
    }
  }

  const isoMatch = clean.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  const textMatch = clean.match(/(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})/);
  if (textMatch) {
    const day = textMatch[1].padStart(2, '0');
    const mon = MONTHS_SHORT[textMatch[2].slice(0, 3).toLowerCase()];
    if (mon) {
      return `${textMatch[3]}-${mon}-${day}`;
    }
  }

  const dmyMatch = clean.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const day = dmyMatch[1].padStart(2, '0');
    const mon = dmyMatch[2].padStart(2, '0');
    return `${dmyMatch[3]}-${mon}-${day}`;
  }

  return '';
}

/**
 * Parses a Petpooja timestamp (assumed IST if no timezone offset is present)
 * and resolves its business_date using the 02:30 AM IST rollover rule.
 */
export function parsePetpoojaIstTimestamp(raw: unknown): ParsedPetpoojaTimestamp {
  if (raw === null || raw === undefined) {
    throw new Error('EMPTY_PETPOOJA_TIMESTAMP');
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 80000) {
    const p = excelSerialToIstParts(raw);
    const hh = String(p.hour).padStart(2, '0');
    const mm = String(p.minute).padStart(2, '0');
    const ss = String(p.second).padStart(2, '0');
    const istIso = `${p.dateStr}T${hh}:${mm}:${ss}+05:30`;
    const isoUtc = new Date(istIso).toISOString();
    const mins = p.hour * 60 + p.minute;
    const businessDate = p.hasTime && mins < ROLLOVER_MINUTES ? subtractCalendarDays(p.dateStr, 1) : p.dateStr;
    return {
      isoUtc,
      istIso,
      istDate: p.dateStr,
      businessDate,
      istMinutesOfDay: mins,
      hasTime: p.hasTime,
    };
  }

  const value = String(raw).trim();
  if (!value) {
    throw new Error('EMPTY_PETPOOJA_TIMESTAMP');
  }

  // Numeric string Excel serial
  if (/^\d{5}(\.\d+)?$/.test(value)) {
    const num = Number(value);
    if (num > 20000 && num < 80000) {
      return parsePetpoojaIstTimestamp(num);
    }
  }

  // Already has explicit offset or Z
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) {
    const instant = new Date(value);
    if (!Number.isFinite(instant.getTime())) {
      throw new Error(`INVALID_PETPOOJA_TIMESTAMP: ${value}`);
    }
    const ist = new Date(instant.getTime() + IST_OFFSET_MS);
    const istDate = ist.toISOString().slice(0, 10);
    const hour = ist.getUTCHours();
    const minute = ist.getUTCMinutes();
    const second = ist.getUTCSeconds();
    const mins = hour * 60 + minute;
    const businessDate = mins < ROLLOVER_MINUTES ? subtractCalendarDays(istDate, 1) : istDate;
    const istIso = `${istDate}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}+05:30`;
    return {
      isoUtc: instant.toISOString(),
      istIso,
      istDate,
      businessDate,
      istMinutesOfDay: mins,
      hasTime: true,
    };
  }

  const datePart = parsePetpoojaDateOnly(value);
  if (!datePart) {
    throw new Error(`INVALID_PETPOOJA_TIMESTAMP: ${value}`);
  }

  const timeMatch = value.match(/(?:\s|T)(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
  if (!timeMatch) {
    // Date-only (e.g. "28 Nov 2026"): no rollover because no post-midnight clock time exists
    const istIso = `${datePart}T00:00:00+05:30`;
    return {
      isoUtc: new Date(istIso).toISOString(),
      istIso,
      istDate: datePart,
      businessDate: datePart,
      istMinutesOfDay: 0,
      hasTime: false,
    };
  }

  let hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3] || 0);
  if (timeMatch[4]) {
    if (hour < 1 || hour > 12) {
      throw new Error(`INVALID_PETPOOJA_TIMESTAMP: ${value}`);
    }
    hour = (hour % 12) + (timeMatch[4].toUpperCase() === 'PM' ? 12 : 0);
  }
  if (hour > 23 || minute > 59 || second > 59) {
    throw new Error(`INVALID_PETPOOJA_TIMESTAMP: ${value}`);
  }

  const [y, m, d] = datePart.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.toISOString().slice(0, 10) !== datePart) {
    throw new Error(`INVALID_PETPOOJA_TIMESTAMP: ${value}`);
  }

  const istIso = `${datePart}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}+05:30`;
  const instant = new Date(istIso);
  if (!Number.isFinite(instant.getTime())) {
    throw new Error(`INVALID_PETPOOJA_TIMESTAMP: ${value}`);
  }

  const mins = hour * 60 + minute;
  const businessDate = mins < ROLLOVER_MINUTES ? subtractCalendarDays(datePart, 1) : datePart;

  return {
    isoUtc: instant.toISOString(),
    istIso,
    istDate: datePart,
    businessDate,
    istMinutesOfDay: mins,
    hasTime: true,
  };
}

/**
 * Resolves Petpooja business_date from an instant or timestamp string using 02:30 AM IST rollover.
 */
export function resolveBusinessDateFromIstTimestamp(raw: unknown): string {
  return parsePetpoojaIstTimestamp(raw).businessDate;
}

/**
 * Normalizes any DB or parsed timestamp string to canonical UTC ISO-8601 (.toISOString())
 * for deterministic equality comparison in diff/audit engines.
 */
export function normalizeTimestampToIsoUtc(raw: unknown): string {
  if (!raw) return '';
  const str = String(raw).trim();
  if (!str) return '';
  const d = new Date(str);
  if (Number.isFinite(d.getTime())) {
    return d.toISOString();
  }
  return parsePetpoojaIstTimestamp(str).isoUtc;
}

export const getPetpoojaBusinessDate = resolveBusinessDateFromIstTimestamp;

/**
 * Parses an HH:MM rollover string into minutes since midnight (default 02:30 = 150).
 */
function parseRolloverMinutes(rolloverTimeHHMM: string = '02:30'): number {
  const m = String(rolloverTimeHHMM || '02:30').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return ROLLOVER_MINUTES;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return ROLLOVER_MINUTES;
  return h * 60 + min;
}

/**
 * Returns the active restaurant business date in IST using the configurable rollover time
 * (default 02:30 AM IST — e.g. 2026-12-31 01:30 AM IST resolves to 2026-12-30).
 */
export function getCurrentBusinessDateIST(
  rolloverTimeHHMM: string = '02:30',
  now: Date = new Date()
): string {
  const rolloverMins = parseRolloverMinutes(rolloverTimeHHMM);
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const istDate = istNow.toISOString().slice(0, 10);
  const minsOfDay = istNow.getUTCHours() * 60 + istNow.getUTCMinutes();
  return minsOfDay < rolloverMins ? subtractCalendarDays(istDate, 1) : istDate;
}

/**
 * True when current IST clock time is between 00:00 and the rollover boundary (e.g., 02:30 AM).
 */
export function isLateNightRolloverWindowIST(
  rolloverTimeHHMM: string = '02:30',
  now: Date = new Date()
): boolean {
  const rolloverMins = parseRolloverMinutes(rolloverTimeHHMM);
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const minsOfDay = istNow.getUTCHours() * 60 + istNow.getUTCMinutes();
  return minsOfDay < rolloverMins;
}
