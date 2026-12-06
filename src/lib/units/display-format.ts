import { normalizeUnit } from '@/lib/sops/costing/units';
import { formatINR } from '@/lib/utils';

export interface DisplayUnitConversion {
  value: number;
  unit: string;
  normalizedUnit: string;
  factor: number; // multiplier from base unit to display unit (1000 when g->kg or ml->L, else 1)
  wasScaled: boolean;
}

const DISPLAY_UNIT_LABELS: Record<string, { en: string; hi: string }> = {
  g: { en: 'g', hi: 'ग्राम' },
  kg: { en: 'kg', hi: 'किग्रा' },
  ml: { en: 'ml', hi: 'मिली' },
  l: { en: 'L', hi: 'ली' },
  pcs: { en: 'pcs', hi: 'पीस' },
};

const qtyFormatter = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 3,
});

function resolveDisplayUnitLabel(
  normUnit: string,
  originalSymbol: string,
  locale: 'en' | 'hi' = 'en',
  originalSymbolHi?: string | null,
  wasScaled = false
): string {
  if (!normUnit && !originalSymbol) return '';
  if (locale === 'hi') {
    if (!wasScaled && originalSymbolHi) return originalSymbolHi;
    return DISPLAY_UNIT_LABELS[normUnit]?.hi || originalSymbolHi || originalSymbol;
  }
  return DISPLAY_UNIT_LABELS[normUnit]?.en || originalSymbol;
}

/**
 * Presentation-only automatic unit scaling:
 * - g / gm -> kg when |qty| >= 1000
 * - ml -> L when |qty| >= 1000
 * Never alters database base units or underlying calculations.
 */
export function convertForDisplay(
  qty: number | null | undefined,
  unitSymbol: string | null | undefined
): DisplayUnitConversion {
  const num = Number(qty);
  const rawUnit = (unitSymbol || '').trim();
  const norm = normalizeUnit(rawUnit);

  if (!Number.isFinite(num)) {
    return {
      value: 0,
      unit: DISPLAY_UNIT_LABELS[norm]?.en || rawUnit,
      normalizedUnit: norm,
      factor: 1,
      wasScaled: false,
    };
  }

  if (norm === 'g' && Math.abs(num) >= 1000) {
    return {
      value: num / 1000,
      unit: 'kg',
      normalizedUnit: 'kg',
      factor: 1000,
      wasScaled: true,
    };
  }

  if (norm === 'ml' && Math.abs(num) >= 1000) {
    return {
      value: num / 1000,
      unit: 'L',
      normalizedUnit: 'l',
      factor: 1000,
      wasScaled: true,
    };
  }

  return {
    value: num,
    unit: DISPLAY_UNIT_LABELS[norm]?.en || rawUnit,
    normalizedUnit: norm,
    factor: 1,
    wasScaled: false,
  };
}

/**
 * Formats a quantity cleanly with smart g->kg / ml->L scaling and trimmed trailing zeros.
 * Example: 270500 g -> "270.5 kg", 14000 g -> "14 kg", 600 g -> "600 g", 607000 ml -> "607 L".
 */
export function formatSmartQty(
  qty: number | null | undefined,
  unitSymbol: string | null | undefined,
  locale: 'en' | 'hi' = 'en',
  unitSymbolHi?: string | null
): string {
  if (qty === null || qty === undefined || !Number.isFinite(Number(qty))) return '—';
  const conv = convertForDisplay(qty, unitSymbol);
  const rounded = Math.round(conv.value * 1000) / 1000;
  const formattedNum = qtyFormatter.format(Object.is(rounded, -0) ? 0 : rounded);
  const unitLabel = resolveDisplayUnitLabel(
    conv.normalizedUnit,
    conv.unit || (unitSymbol || '').trim(),
    locale,
    unitSymbolHi,
    conv.wasScaled
  );
  return unitLabel ? `${formattedNum} ${unitLabel}` : formattedNum;
}

export interface FormatSmartRateOptions {
  /** Base-unit quantity of the row; scales rate only if that row's qty scales (or if 0 with scaleBaseSubUnit). */
  forQty?: number | null;
  /** When true (default), standalone g/ml base rates scale to /kg and /L. Set false to keep /g or /ml when <1000g. */
  scaleBaseSubUnit?: boolean;
  unitSymbolHi?: string | null;
}

/**
 * Formats a unit rate cleanly to max 2 decimals and scales g->kg / ml->L ONLY when
 * its denominator corresponds to g/ml (never scaling /pcs, /pkt, /btl, etc.).
 */
export function formatSmartRate(
  rate: number | null | undefined,
  unitSymbol: string | null | undefined,
  locale: 'en' | 'hi' = 'en',
  options?: FormatSmartRateOptions
): string {
  if (rate === null || rate === undefined || !Number.isFinite(Number(rate))) return '—';
  const numRate = Number(rate);
  const rawUnit = (unitSymbol || '').trim();
  const norm = normalizeUnit(rawUnit);
  const scaleBaseSubUnit = options?.scaleBaseSubUnit !== false;

  let factor = 1;
  let displayNorm = norm;
  let displayUnit = DISPLAY_UNIT_LABELS[norm]?.en || rawUnit;
  let wasScaled = false;

  if (options?.forQty !== undefined && options.forQty !== null) {
    const conv = convertForDisplay(options.forQty, rawUnit);
    if (conv.wasScaled) {
      factor = conv.factor;
      displayNorm = conv.normalizedUnit;
      displayUnit = conv.unit;
      wasScaled = true;
    } else if (
      scaleBaseSubUnit &&
      Number(options.forQty) === 0 &&
      (norm === 'g' || norm === 'ml')
    ) {
      factor = 1000;
      displayNorm = norm === 'g' ? 'kg' : 'l';
      displayUnit = norm === 'g' ? 'kg' : 'L';
      wasScaled = true;
    }
  } else if (scaleBaseSubUnit && (norm === 'g' || norm === 'ml')) {
    factor = 1000;
    displayNorm = norm === 'g' ? 'kg' : 'l';
    displayUnit = norm === 'g' ? 'kg' : 'L';
    wasScaled = true;
  }

  const scaledRate = Math.round(numRate * factor * 100) / 100;
  const priceStr = formatINR(Object.is(scaledRate, -0) ? 0 : scaledRate);
  const unitLabel = resolveDisplayUnitLabel(
    displayNorm,
    displayUnit,
    locale,
    options?.unitSymbolHi,
    wasScaled
  );

  return unitLabel ? `${priceStr}/${unitLabel}` : priceStr;
}
