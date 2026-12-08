import { normalizeUnit } from '@/lib/sops/costing/units';
import { formatSmartQty, formatSmartRate } from '@/lib/units/display-format';
import { formatINR } from '@/lib/utils';
import type { Locale } from '@/locales';
import type { ResolvedPurchaseUnit } from '@/lib/inventory/purchase-units';

export type AnomalySeverity = 'none' | 'normal' | 'notable' | 'extreme';

export type AnomalyConfusionType =
  | 'none'
  | 'pack_rate_entered_as_unit'
  | 'small_base_instead_of_bulk'
  | 'bulk_instead_of_small_base'
  | 'rate_spike_or_drop';

export interface PriceStatsSummary {
  medianBaseRate: number | null;
  lastBaseRate: number | null;
  lastDate?: string | null;
  sampleCount: number;
}

export interface SuggestedUnitSwitch {
  optionKey: string;
  targetSymbol: string;
  targetLabel: string;
  factorToBase: number;
}

export interface PurchaseLineAnomalyResult {
  severity: AnomalySeverity;
  confusionType: AnomalyConfusionType;
  normalizedBaseRate: number;
  displayBulkUnit: string;
  displayBulkMultiplier: number;
  displayBulkRate: number;
  referenceBaseRate: number | null;
  referenceBulkRate: number | null;
  ratio: number | null;
  pctDelta: number | null;
  bulkRateDelta: number | null;
  driftTolerancePct: number;
  equivBulkText: string | null;
  comparisonPillText: string | null;
  warningMessage: string | null;
  suggestedUnitSwitch: SuggestedUnitSwitch | null;
}

export function getCanonicalBulkDisplay(
  baseSymbol: string,
  baseSymbolHi?: string | null
): { unit: string; unitHi: string | null; multiplier: number } {
  const c = normalizeUnit(baseSymbol);
  if (c === 'g') return { unit: 'kg', unitHi: 'किग्रा', multiplier: 1000 };
  if (c === 'mg') return { unit: 'kg', unitHi: 'किग्रा', multiplier: 1000000 };
  if (c === 'ml') return { unit: 'L', unitHi: 'ली', multiplier: 1000 };
  return { unit: baseSymbol || 'unit', unitHi: baseSymbolHi || null, multiplier: 1 };
}

export function isMandiItem(item: {
  accounting_classification?: string | null;
  category?: { name?: string | null } | null;
  category_name?: string | null;
}): boolean {
  if (!item) return false;
  if ((item.accounting_classification || '').toLowerCase() === 'mandi') return true;
  const catName = item.category?.name || item.category_name || '';
  return /veg|fruit|mandi|sabzi/i.test(catName);
}

export function computeMedianRate(rates: number[]): number | null {
  const clean = rates.filter((r) => Number.isFinite(r) && r > 0).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 !== 0 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

/**
 * Real-time category-aware price & pack-confusion guardrail for PurchaseModal rows.
 * Implements 3-tier classification:
 *  - Normal drift: <= +/-15% standard, <= +/-30% Mandi Vegetables/Fruits
 *  - Notable change: > tolerance up to < 2.5x / > 0.4x
 *  - Extreme deviation: >= 2.5x or <= 0.4x OR multi-unit pack vs per-kg/per-pc rate confusion
 */
export function evaluatePurchaseLineAnomaly(params: {
  item: {
    accounting_classification?: string | null;
    category?: { name?: string | null } | null;
    category_name?: string | null;
  } | null | undefined;
  baseSymbol: string;
  baseSymbolHi?: string | null;
  enteredQty: number;
  enteredRate: number;
  enteredTotal: number;
  factorToBase: number;
  unitLabel: string;
  isPackOrConverted: boolean;
  stats: PriceStatsSummary;
  availableUnits?: ResolvedPurchaseUnit[];
  locale?: Locale;
}): PurchaseLineAnomalyResult {
  const locale = params.locale || 'en';
  const baseSym = params.baseSymbol || 'unit';
  const bulk = getCanonicalBulkDisplay(baseSym, params.baseSymbolHi);
  const factor = Number(params.factorToBase) > 0 ? Number(params.factorToBase) : 1;
  const qty = Number(params.enteredQty) || 0;
  const rate = Number(params.enteredRate) || 0;
  const baseQty = qty * factor;
  const total =
    Number.isFinite(params.enteredTotal) && params.enteredTotal >= 0
      ? params.enteredTotal
      : qty * rate;

  const normalizedBaseRate = baseQty > 0 ? total / baseQty : factor > 0 ? rate / factor : 0;
  const displayBulkRate = normalizedBaseRate * bulk.multiplier;

  const referenceBaseRate =
    params.stats.medianBaseRate && params.stats.medianBaseRate > 0
      ? params.stats.medianBaseRate
      : params.stats.lastBaseRate && params.stats.lastBaseRate > 0
      ? params.stats.lastBaseRate
      : null;

  const referenceBulkRate = referenceBaseRate ? referenceBaseRate * bulk.multiplier : null;
  const isMandi = isMandiItem(params.item || {});
  const driftTolerancePct = isMandi ? 30 : 15;

  // Compute sub-line normalized bulk conversion preview whenever g/ml/pack is used,
  // suppressing noisy redundant text like "100 kg = 100 kg @ ₹..."
  let equivBulkText: string | null = null;
  const isAlreadyBulkUnit =
    !params.isPackOrConverted &&
    Math.abs(factor - bulk.multiplier) <= 0.0001 &&
    normalizeUnit(params.unitLabel) === normalizeUnit(bulk.unit);

  if (baseQty > 0 && !isAlreadyBulkUnit) {
    const bulkQty = baseQty / bulk.multiplier;
    const bulkQtyRounded = Math.round(bulkQty * 1000) / 1000;
    const ratePart =
      displayBulkRate > 0
        ? ` @ ${formatINR(Math.round(displayBulkRate * 100) / 100)}/${bulk.unit}`
        : '';
    if (normalizeUnit(baseSym) !== normalizeUnit(bulk.unit) && bulk.multiplier > 1) {
      equivBulkText = `↳ ${qty} ${params.unitLabel} = ${bulkQtyRounded} ${bulk.unit}${ratePart}`;
    } else if (factor !== 1) {
      equivBulkText = `↳ ${qty} ${params.unitLabel} = ${formatSmartQty(baseQty, baseSym, locale, params.baseSymbolHi)}${ratePart}`;
    }
  } else if (baseQty > 0 && normalizedBaseRate > 0 && !isAlreadyBulkUnit) {
    equivBulkText = `↳ ${formatSmartRate(normalizedBaseRate, baseSym, locale, { unitSymbolHi: params.baseSymbolHi })}`;
  }

  if (!referenceBaseRate || normalizedBaseRate <= 0 || qty <= 0) {
    return {
      severity: 'none',
      confusionType: 'none',
      normalizedBaseRate,
      displayBulkUnit: bulk.unit,
      displayBulkMultiplier: bulk.multiplier,
      displayBulkRate,
      referenceBaseRate,
      referenceBulkRate,
      ratio: null,
      pctDelta: null,
      bulkRateDelta: null,
      driftTolerancePct,
      equivBulkText,
      comparisonPillText: null,
      warningMessage: null,
      suggestedUnitSwitch: null,
    };
  }

  const ratio = normalizedBaseRate / referenceBaseRate;
  const pctDelta = (ratio - 1) * 100;
  const absPctDelta = Math.abs(pctDelta);
  const bulkRateDelta = referenceBulkRate !== null ? displayBulkRate - referenceBulkRate : null;

  // 1. Check Pack vs. Base confusion (e.g. entering ₹152/kg rate on Packet (2.5 kg) instead of ₹380/Packet)
  let confusionType: AnomalyConfusionType = 'none';
  let suggestedUnitSwitch: SuggestedUnitSwitch | null = null;
  let warningMessage: string | null = null;

  const bulkOption = (params.availableUnits || []).find(
    (u) =>
      Math.abs(u.factorToBase - bulk.multiplier) <= 0.0001 &&
      normalizeUnit(u.shortSymbol) === normalizeUnit(bulk.unit)
  );
  const smallBaseOption = (params.availableUnits || []).find(
    (u) => u.kind === 'base' && u.factorToBase === 1
  );

  // Detect entering g rate price vs kg rate: user kept tiny base unit ('g'/'ml', factor=1)
  // and entered kg price (e.g. ₹34/g instead of ₹34/kg -> ratio ~1000x)
  if (factor === 1 && bulk.multiplier > 1 && bulkOption && ratio >= 2.5) {
    const switchedRatio = normalizedBaseRate / bulk.multiplier / referenceBaseRate;
    if (switchedRatio >= 0.45 && switchedRatio <= 2.2) {
      confusionType = 'small_base_instead_of_bulk';
      suggestedUnitSwitch = {
        optionKey: bulkOption.key,
        targetSymbol: bulk.unit,
        targetLabel: bulkOption.label,
        factorToBase: bulkOption.factorToBase,
      };
      const typedRateFmt = formatINR(Math.round(rate * 100) / 100);
      const refFmt = formatINR(Math.round((referenceBulkRate || 0) * 100) / 100);
      warningMessage =
        locale === 'hi'
          ? `${qty} ${baseSym} के लिए ${typedRateFmt}/${baseSym} (= ${formatINR(Math.round(displayBulkRate))}/${bulk.unit}) सामान्य ${refFmt}/${bulk.unit} से ${ratio.toFixed(0)}× अधिक है। क्या आपका मतलब ${qty} ${bulk.unit} था?`
          : `${typedRateFmt}/${baseSym} for ${qty} ${baseSym} (= ${formatINR(Math.round(displayBulkRate))}/${bulk.unit}) is ${ratio.toFixed(0)}× your usual ${refFmt}/${bulk.unit}. Did you mean ${qty} ${bulk.unit}?`;
    }
  }

  // Detect inverse: kg/L selected (factor=1000), but per-gram rate entered (ratio <= 0.004)
  if (!suggestedUnitSwitch && factor === bulk.multiplier && bulk.multiplier > 1 && smallBaseOption && ratio <= 0.4) {
    const switchedRatio = (normalizedBaseRate * bulk.multiplier) / referenceBaseRate;
    if (switchedRatio >= 0.45 && switchedRatio <= 2.2) {
      confusionType = 'bulk_instead_of_small_base';
      suggestedUnitSwitch = {
        optionKey: smallBaseOption.key,
        targetSymbol: baseSym,
        targetLabel: smallBaseOption.label,
        factorToBase: 1,
      };
    }
  }

  // Detect multi-unit pack confusion (e.g. FRZ-002 Packet (2.5 kg) @ ₹152 vs ₹380/Packet; RTE-013 Box (40 pcs) @ ₹7)
  if (!confusionType || confusionType === 'none') {
    if (params.isPackOrConverted && factor > bulk.multiplier && ratio <= 0.55 && referenceBulkRate) {
      const rateVsRefBulk = rate / referenceBulkRate;
      const expectedPackPrice = referenceBaseRate * factor;
      if (rateVsRefBulk >= 0.65 && rateVsRefBulk <= 1.55) {
        confusionType = 'pack_rate_entered_as_unit';
        const refFmt = formatINR(Math.round(referenceBulkRate * 100) / 100);
        const expPackFmt = formatINR(Math.round(expectedPackPrice * 100) / 100);
        const rateFmt = formatINR(Math.round(rate * 100) / 100);
        warningMessage =
          locale === 'hi'
            ? `${rateFmt} आपकी सामान्य ${refFmt}/${bulk.unit} दर जैसी लगती है, 1 ${params.unitLabel} (~${expPackFmt}) की नहीं। क्या आपने ${params.unitLabel} की जगह ${bulk.unit} में मात्रा डाली है?`
            : `${rateFmt} matches your usual ${refFmt}/${bulk.unit} rate, not 1 ${params.unitLabel} (~${expPackFmt}/${params.unitLabel}). Did you enter quantity in ${bulk.unit} instead of ${params.unitLabel}?`;

        if (bulkOption) {
          suggestedUnitSwitch = {
            optionKey: bulkOption.key,
            targetSymbol: bulk.unit,
            targetLabel: bulkOption.label,
            factorToBase: bulkOption.factorToBase,
          };
        }
      }
    }
  }

  // Determine severity tier
  let severity: AnomalySeverity = 'none';
  if (ratio >= 2.5 || ratio <= 0.4 || confusionType === 'pack_rate_entered_as_unit' || confusionType === 'small_base_instead_of_bulk') {
    severity = 'extreme';
    if (confusionType === 'none') confusionType = 'rate_spike_or_drop';
    if (!warningMessage) {
      const refFmt = formatINR(Math.round((referenceBulkRate || 0) * 100) / 100);
      const curFmt = formatINR(Math.round(displayBulkRate * 100) / 100);
      warningMessage =
        locale === 'hi'
          ? `असामान्य दर: ${curFmt}/${bulk.unit} (${ratio.toFixed(2)}× सामान्य ${refFmt}/${bulk.unit} से)`
          : `Unusual rate: ${curFmt}/${bulk.unit} (${ratio.toFixed(2)}× vs usual ${refFmt}/${bulk.unit})`;
    }
  } else if (absPctDelta > driftTolerancePct) {
    severity = 'notable';
  } else if (absPctDelta >= 1) {
    severity = 'normal';
  }

  let comparisonPillText: string | null = null;
  if (severity !== 'none' && bulkRateDelta !== null) {
    const sign = pctDelta >= 0 ? '+' : '';
    const moneySign = bulkRateDelta >= 0 ? '+' : '-';
    const absDelta = Math.abs(Math.round(bulkRateDelta * 100) / 100);
    const refWord =
      params.stats.sampleCount >= 2
        ? locale === 'hi'
          ? 'औसत से'
          : 'vs median'
        : locale === 'hi'
        ? 'पिछले से'
        : 'vs last';
    comparisonPillText = `${sign}${Math.round(pctDelta)}% (${moneySign}${formatINR(absDelta)}/${bulk.unit}) ${refWord}`;
  }

  return {
    severity,
    confusionType,
    normalizedBaseRate,
    displayBulkUnit: bulk.unit,
    displayBulkMultiplier: bulk.multiplier,
    displayBulkRate,
    referenceBaseRate,
    referenceBulkRate,
    ratio,
    pctDelta,
    bulkRateDelta,
    driftTolerancePct,
    equivBulkText,
    comparisonPillText,
    warningMessage,
    suggestedUnitSwitch,
  };
}

export interface HistoricalLineInput {
  id?: string;
  line_id?: string;
  item_id: string;
  quantity: number | string;
  rate: number | string;
  total_amount?: number | string;
  pack_quantity?: number | string | null;
  pack_rate?: number | string | null;
  pack_unit_snapshot?: string | null;
  conversion_factor_snapshot?: number | string | null;
}

export interface HistoricalLineAnomalyMeta {
  lineKey: string;
  itemId: string;
  isAnomaly: boolean;
  ratio: number;
  normalizedBaseRate: number;
  medianBaseRate: number;
  displayBulkUnit: string;
  displayBulkRate: number;
  displayMedianBulkRate: number;
  sampleCount: number;
  hintCode: 'pack_rate_entered_as_unit' | 'rate_spike' | 'rate_drop';
}

/**
 * Batch historical anomaly classifier using the verified 2.5x / 0.4x median base-unit threshold
 * (consistent across PurchaseInvoicesView, PurchaseDetails, Vendor Detail, Inventory Detail, & Closing Count).
 */
export function classifyHistoricalPurchaseAnomalies(
  lines: HistoricalLineInput[],
  itemBaseSymbolMap: Record<string, string>
): Map<string, HistoricalLineAnomalyMeta> {
  const ratesByItem = new Map<string, number[]>();
  for (const l of lines) {
    const r = Number(l.rate);
    if (!l.item_id || !Number.isFinite(r) || r <= 0) continue;
    if (!ratesByItem.has(l.item_id)) ratesByItem.set(l.item_id, []);
    ratesByItem.get(l.item_id)!.push(r);
  }

  const medianByItem = new Map<string, { median: number; count: number }>();
  for (const [itemId, arr] of ratesByItem.entries()) {
    if (arr.length < 2) continue;
    const med = computeMedianRate(arr);
    if (med && med > 0) medianByItem.set(itemId, { median: med, count: arr.length });
  }

  const result = new Map<string, HistoricalLineAnomalyMeta>();
  for (const l of lines) {
    const stat = medianByItem.get(l.item_id);
    if (!stat) continue;
    const r = Number(l.rate);
    if (!Number.isFinite(r) || r <= 0) continue;
    const ratio = r / stat.median;
    if (ratio < 2.5 && ratio > 0.4) continue;

    const baseSym = itemBaseSymbolMap[l.item_id] || 'unit';
    const bulk = getCanonicalBulkDisplay(baseSym);
    const conv = Number(l.conversion_factor_snapshot) || 1;
    const packRate = Number(l.pack_rate) || 0;
    const medBulk = stat.median * bulk.multiplier;

    let hintCode: HistoricalLineAnomalyMeta['hintCode'] = ratio >= 2.5 ? 'rate_spike' : 'rate_drop';
    if (
      ratio <= 0.5 &&
      conv > bulk.multiplier &&
      packRate > 0 &&
      packRate / medBulk >= 0.65 &&
      packRate / medBulk <= 1.55
    ) {
      hintCode = 'pack_rate_entered_as_unit';
    }

    const lineKey = String(l.line_id || l.id || '');
    if (!lineKey) continue;
    result.set(lineKey, {
      lineKey,
      itemId: l.item_id,
      isAnomaly: true,
      ratio,
      normalizedBaseRate: r,
      medianBaseRate: stat.median,
      displayBulkUnit: bulk.unit,
      displayBulkRate: r * bulk.multiplier,
      displayMedianBulkRate: medBulk,
      sampleCount: stat.count,
      hintCode,
    });
  }

  return result;
}
