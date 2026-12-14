export interface MeterValidationInput {
  enteredReading: number;
  priorReading: number | null;
  priorTimestamp: string | null;
  proposedTimestamp: string;
  multiplier: number;
  isResetChecked: boolean;
  optionalFieldsExpanded: boolean;
  historicalDailyKvahAvg: number | null;
  unit: string;
}

export type MeterValidationErrorCode =
  | 'INVALID_NUMBER'
  | 'LOWER_WITHOUT_RESET'
  | 'ABNORMALLY_HIGH';

export type MeterValidationResult =
  | {
      valid: true;
      deltaConsumption: number;
    }
  | {
      valid: false;
      code: MeterValidationErrorCode;
      meta: {
        enteredReading?: number;
        priorReading?: number;
        unit: string;
        proposedKvah?: number;
        expectedKvah?: number;
        maxAllowedKvah?: number;
        elapsedDays?: number;
        ratio?: number;
      };
    };

export const HIGH_USAGE_MULTIPLIER_THRESHOLD = 3;
export const DEFAULT_DAILY_KVAH_FALLBACK = 650;
export const DEFAULT_UNMULTIPLIED_DAILY_FALLBACK = 25;

/**
 * Computes average daily kVAh consumption from historical non-reset readings.
 * Returns null if no positive-consumption historical dates are available.
 */
export function computeHistoricalDailyKvahAvg(
  readings: Array<{
    business_date?: string | null;
    delta_consumption?: number | string | null;
    is_reset?: boolean | null;
  }>
): number | null {
  if (!Array.isArray(readings) || readings.length === 0) return null;

  const byDate = new Map<string, number>();
  for (const r of readings) {
    if (r?.is_reset) continue;
    const dateKey = String(r?.business_date || '').trim();
    const delta = Number(r?.delta_consumption ?? 0);
    if (!dateKey || !Number.isFinite(delta) || delta <= 0) continue;
    byDate.set(dateKey, (byDate.get(dateKey) || 0) + delta);
  }

  const dailyTotals = Array.from(byDate.values()).filter((v) => v > 0);
  if (dailyTotals.length === 0) return null;

  const total = dailyTotals.reduce((acc, v) => acc + v, 0);
  return total / dailyTotals.length;
}

/**
 * Pure submit-time validation for Electricity Meter Readings.
 * Intentionally invoked ONLY on explicit Save Reading submission so typing is never interrupted.
 */
export function validateMeterReadingSubmission(
  input: MeterValidationInput
): MeterValidationResult {
  const {
    enteredReading,
    priorReading,
    priorTimestamp,
    proposedTimestamp,
    multiplier,
    isResetChecked,
    optionalFieldsExpanded,
    historicalDailyKvahAvg,
    unit,
  } = input;

  if (!Number.isFinite(enteredReading) || enteredReading <= 0) {
    return {
      valid: false,
      code: 'INVALID_NUMBER',
      meta: { unit },
    };
  }

  const hasPrior = priorReading !== null && Number.isFinite(priorReading);

  // Lower than previous reading requires explicitly expanded optional fields + Meter Replaced / Rolled Over checked
  if (hasPrior && enteredReading < priorReading) {
    if (!(optionalFieldsExpanded && isResetChecked)) {
      return {
        valid: false,
        code: 'LOWER_WITHOUT_RESET',
        meta: {
          enteredReading,
          priorReading,
          unit,
        },
      };
    }
    return { valid: true, deltaConsumption: 0 };
  }

  if (isResetChecked) {
    return { valid: true, deltaConsumption: 0 };
  }

  const safeMultiplier = Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;

  if (!hasPrior) {
    return { valid: true, deltaConsumption: 0 };
  }

  const rawDiff = enteredReading - priorReading;
  const proposedKvah = rawDiff * safeMultiplier;

  let elapsedDays = 1;
  if (priorTimestamp && proposedTimestamp) {
    const prevMs = new Date(priorTimestamp).getTime();
    const currMs = new Date(proposedTimestamp).getTime();
    if (Number.isFinite(prevMs) && Number.isFinite(currMs) && currMs > prevMs) {
      elapsedDays = Math.max(1, (currMs - prevMs) / (24 * 60 * 60 * 1000));
    }
  }

  const baselineDailyKvah =
    historicalDailyKvahAvg !== null &&
    Number.isFinite(historicalDailyKvahAvg) &&
    historicalDailyKvahAvg > 0
      ? historicalDailyKvahAvg
      : safeMultiplier > 1
      ? DEFAULT_DAILY_KVAH_FALLBACK
      : DEFAULT_UNMULTIPLIED_DAILY_FALLBACK;

  const expectedKvah = baselineDailyKvah * elapsedDays;
  const maxAllowedKvah = expectedKvah * HIGH_USAGE_MULTIPLIER_THRESHOLD;

  if (proposedKvah > maxAllowedKvah) {
    return {
      valid: false,
      code: 'ABNORMALLY_HIGH',
      meta: {
        enteredReading,
        priorReading,
        unit,
        proposedKvah,
        expectedKvah,
        maxAllowedKvah,
        elapsedDays,
        ratio: expectedKvah > 0 ? proposedKvah / expectedKvah : 0,
      },
    };
  }

  return {
    valid: true,
    deltaConsumption: proposedKvah,
  };
}
