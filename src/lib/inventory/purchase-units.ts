import { normalizeUnit, standardFactor } from '@/lib/sops/costing/units';
import { getLocalizedMasterName, getLocalizedMasterSymbol } from '@/lib/i18n/master-data';
import { formatSmartQty } from '@/lib/units/display-format';
import type { Locale } from '@/locales';

export interface UnitMasterRow {
  id: string;
  name: string;
  name_hi?: string | null;
  symbol: string;
  symbol_hi?: string | null;
  is_active?: boolean;
}

export interface PackagingUnitRow {
  id: string;
  inventory_item_id?: string;
  item_id?: string;
  brand_name?: string | null;
  pack_unit_id?: string | null;
  pack_unit_name: string;
  pack_size_in_base_units: number;
  parent_packaging_unit_id?: string | null;
  units_per_parent?: number | null;
  vendor_id?: string | null;
  default_purchase_rate?: number | null;
  is_default?: boolean;
  is_active?: boolean;
}

export interface CustomUnitConversionRow {
  id?: string;
  inventory_item_id?: string | null;
  ingredient_group_id?: string | null;
  from_unit: string;
  to_unit: string;
  multiplier: number | string;
  notes?: string | null;
}

export interface PurchaseUnitItemInput {
  id: string;
  group_id?: string | null;
  unit_id?: string | null;
  secondary_unit_id?: string | null;
  conversion_factor?: number | null;
  default_purchase_unit_key?: string | null;
  brand_name?: string | null;
  unit?: Partial<UnitMasterRow> | null;
  sec_unit?: Partial<UnitMasterRow> | null;
}

export interface ResolvedPurchaseUnit {
  key: string;
  kind: 'base' | 'standard' | 'packaging' | 'legacy_secondary' | 'converted';
  tier: 'primary' | 'base';
  unitId: string | null;
  packagingUnitId: string | null;
  parentPackagingUnitId: string | null;
  unitsPerParent: number | null;
  label: string;
  shortSymbol: string;
  factorToBase: number;
  isDefault: boolean;
  isNested: boolean;
  nestingFormula: string | null;
  brandName: string | null;
  defaultRate: number | null;
}

export interface ResolvedPurchaseUnitResult {
  options: ResolvedPurchaseUnit[];
  defaultOption: ResolvedPurchaseUnit | null;
  selectionMode: 'configured' | 'auto_learn' | 'ask';
}

export interface CrossDimensionMeasureOption {
  symbol: string;
  label: string;
  factorToBase: number | null;
  isCrossDimension: boolean;
  requiresDensityPrompt: boolean;
}

export const PACKAGING_CONTAINER_PRESETS = [
  'Box',
  'Packet',
  'Bottle',
  'Sachet',
  'Tin',
  'Can',
  'Bag',
  'Jar',
  'Carton',
  'Crate',
] as const;

const PACK_CONTAINER_HI_MAP: Record<string, string> = {
  box: 'बॉक्स',
  boxes: 'बॉक्स',
  packet: 'पैकेट',
  packets: 'पैकेट',
  pkt: 'पैकेट',
  pkts: 'पैकेट',
  bottle: 'बोतल',
  bottles: 'बोतल',
  btl: 'बोतल',
  sachet: 'पाउच',
  sachets: 'पाउच',
  pouch: 'पाउच',
  tin: 'टिन',
  tins: 'टिन',
  can: 'कैन',
  cans: 'कैन',
  bag: 'बोरी',
  bags: 'बोरी',
  jar: 'जार',
  jars: 'जार',
  carton: 'कार्टन',
  cartons: 'कार्टन',
  crate: 'क्रेट',
  crates: 'क्रेट',
  drum: 'ड्रम',
  tub: 'टब',
  dozen: 'दर्जन',
  pcs: 'पीस',
  pc: 'पीस',
  piece: 'पीस',
  pieces: 'पीस',
  kg: 'किग्रा',
  g: 'ग्राम',
  gm: 'ग्राम',
  ml: 'मिली',
  l: 'ली',
  ltr: 'ली',
  liter: 'लीटर',
  litre: 'लीटर',
  unit: 'यूनिट',
};

/**
 * Localizes a container preset name for display only (canonical English value stays in DB).
 */
export function localizePackContainerLabel(
  label: string | null | undefined,
  locale: Locale = 'en'
): string {
  const raw = (label || '').trim();
  if (!raw || locale !== 'hi') return raw;
  return PACK_CONTAINER_HI_MAP[raw.toLowerCase()] || raw;
}

/**
 * Localizes pack container names and unit abbreviations inside a display string (e.g. "Box (100 pkt)" -> "बॉक्स (100 पैकेट)").
 * Never modifies stored database values.
 */
export function localizePackagingText(
  text: string | null | undefined,
  locale: Locale = 'en'
): string {
  const raw = (text || '').trim();
  if (!raw || locale !== 'hi') return raw;
  return raw.replace(/\b(Boxes|Box|Packets|Packet|Pkts|Pkt|Bottles|Bottle|Btl|Sachets|Sachet|Pouch|Tins|Tin|Cans|Can|Bags|Bag|Jars|Jar|Cartons|Carton|Crates|Crate|Drum|Tub|Dozen|Pieces|Piece|Pcs|Pc|Liters|Litres|Liter|Litre|Ltr|Kg|Gm|Ml|Unit)\b/gi, (m) => {
    return PACK_CONTAINER_HI_MAP[m.toLowerCase()] || m;
  });
}

/**
 * Returns the exact deterministic conversion factor between two standard units
 * (1 `fromSymbol` = factor `toSymbol`), or null if they are not a standard pair.
 */
export function getStandardConversionFactor(
  fromSymbol: string | null | undefined,
  toSymbol: string | null | undefined
): number | null {
  const a = normalizeUnit(fromSymbol);
  const b = normalizeUnit(toSymbol);
  if (!a || !b) return null;
  if (a === b) return 1;
  const f = standardFactor(a, b);
  return f !== undefined && Number.isFinite(f) && f > 0 ? f : null;
}

export function isStandardUnitPair(
  fromSymbol: string | null | undefined,
  toSymbol: string | null | undefined
): boolean {
  return getStandardConversionFactor(fromSymbol, toSymbol) !== null;
}

export function getUnitDimensionSimple(symbol: string | null | undefined): 'mass' | 'volume' | 'count' {
  const c = normalizeUnit(symbol);
  if (['kg', 'g', 'mg', 't'].includes(c)) return 'mass';
  if (['l', 'ml'].includes(c)) return 'volume';
  return 'count';
}

/**
 * Raw metric sub-units (g, ml, mg) should be tucked into a secondary "Small / Base Unit"
 * group in purchase unit selectors so staff select kg, L, or configured packs first.
 */
export function isSmallMetricBaseUnit(symbol: string | null | undefined): boolean {
  const c = normalizeUnit(symbol);
  return c === 'g' || c === 'ml' || c === 'mg';
}

/**
 * Prevents duplicate size text such as "Liter (920 g) (920 g)" or "Bottle (1 kg) (1 kg)"
 * when displaying packaging options next to their base equivalent.
 */
export function formatPackagingOptionLabel(
  packUnitName: string,
  packSizeInBaseUnits: number,
  baseSymbol: string,
  locale: Locale = 'en',
  baseSymbolHi?: string | null
): string {
  const cleanName = (packUnitName || '').trim();
  if (!cleanName) return cleanName;
  const localizedName = localizePackagingText(cleanName, locale);
  const size = Number(packSizeInBaseUnits);
  if (!Number.isFinite(size) || size <= 0) return localizedName;

  const formattedBase = formatSmartQty(size, baseSymbol, locale, baseSymbolHi);
  const formattedEn = formatSmartQty(size, baseSymbol, 'en');

  // If the name already includes the size (or already has a trailing quantity parens like "(920 g)" or "(15 L)"),
  // don't append a redundant "(920 g)".
  const lowerName = cleanName.toLowerCase();
  if (
    lowerName.includes(formattedBase.toLowerCase()) ||
    lowerName.includes(formattedEn.toLowerCase()) ||
    /\(\s*[\d.,]+\s*[^)]+\)\s*$/i.test(cleanName)
  ) {
    return localizedName;
  }

  return `${localizedName} (${formattedBase})`;
}

/**
 * Resolves how many base units equal 1 `measureSymbol`, bridging:
 * 1. Standard metric pairs (g <-> kg <-> mg, L <-> ml, dozen <-> pcs)
 * 2. The item's custom conversions (yatra_ingredient_unit_conversions - item-level first, then group-level)
 *    including inverse conversions and metric prefix scaling (e.g., 1 L = 920 g -> 1 ml = 0.92 g)
 * 3. Item's secondary_unit_id conversion_factor fallback
 */
export function resolveConversionFactorToBase(
  measureSymbol: string | null | undefined,
  item: PurchaseUnitItemInput | null | undefined,
  units: UnitMasterRow[],
  customConversions: CustomUnitConversionRow[] = []
): number | null {
  if (!item || !measureSymbol) return null;
  const baseUnit =
    units.find((u) => u.id === item.unit_id) ||
    (item.unit?.symbol ? { symbol: item.unit.symbol } : null);
  const baseSym = baseUnit?.symbol;
  if (!baseSym) return null;

  const fromCanon = normalizeUnit(measureSymbol);
  const baseCanon = normalizeUnit(baseSym);
  if (!fromCanon || !baseCanon) return null;
  if (fromCanon === baseCanon) return 1;

  // 1. Standard same-dimension conversion
  const std = getStandardConversionFactor(fromCanon, baseCanon);
  if (std !== null) return std;

  // 2. yatra_ingredient_unit_conversions (prefer item-specific over group-level)
  const relevant = customConversions
    .filter(
      (c) =>
        (c.inventory_item_id && c.inventory_item_id === item.id) ||
        (!c.inventory_item_id && item.group_id && c.ingredient_group_id === item.group_id)
    )
    .sort((a, b) => (a.inventory_item_id ? 0 : 1) - (b.inventory_item_id ? 0 : 1));

  for (const conv of relevant) {
    const cFrom = normalizeUnit(conv.from_unit);
    const cTo = normalizeUnit(conv.to_unit);
    const mult = Number(conv.multiplier);
    if (!cFrom || !cTo || !Number.isFinite(mult) || mult <= 0) continue;

    // Direct bridge: fromCanon -> cFrom (standard) * mult * cTo -> baseCanon (standard)
    const f1 = getStandardConversionFactor(fromCanon, cFrom);
    const f2 = getStandardConversionFactor(cTo, baseCanon);
    if (f1 !== null && f2 !== null) {
      return Math.round(f1 * mult * f2 * 1e6) / 1e6;
    }

    // Inverse bridge: fromCanon -> cTo (standard) / mult * cFrom -> baseCanon (standard)
    const r1 = getStandardConversionFactor(fromCanon, cTo);
    const r2 = getStandardConversionFactor(cFrom, baseCanon);
    if (r1 !== null && r2 !== null) {
      return Math.round((r1 / mult) * r2 * 1e6) / 1e6;
    }
  }

  // 3. Item secondary_unit_id + conversion_factor fallback
  if (item.secondary_unit_id && item.secondary_unit_id !== item.unit_id && Number(item.conversion_factor) > 0) {
    const secUnit =
      units.find((u) => u.id === item.secondary_unit_id) ||
      (item.sec_unit?.symbol ? { symbol: item.sec_unit.symbol } : null);
    if (secUnit?.symbol) {
      const secCanon = normalizeUnit(secUnit.symbol);
      const scaleFrom = getStandardConversionFactor(fromCanon, secCanon);
      if (scaleFrom !== null) {
        return Math.round(scaleFrom * Number(item.conversion_factor) * 1e6) / 1e6;
      }
    }
  }

  return null;
}

/**
 * Returns selectable "Measure Unit" options when creating or editing a direct packaging unit.
 * Includes standard same-dimension units plus cross-dimension units (e.g. L/ml on Oils & Ghee,
 * kg/g on liquid Milk, pcs on Cheese Slice) indicating if density entry is required.
 */
export function getCrossDimensionMeasureOptions(
  item: PurchaseUnitItemInput | null | undefined,
  units: UnitMasterRow[],
  customConversions: CustomUnitConversionRow[] = [],
  locale: Locale = 'en'
): CrossDimensionMeasureOption[] {
  const baseUnit =
    units.find((u) => u.id === item?.unit_id) ||
    (item?.unit?.symbol ? { symbol: item.unit.symbol, symbol_hi: item.unit.symbol_hi } : null);
  const baseSym = baseUnit?.symbol || 'unit';
  const baseDim = getUnitDimensionSimple(baseSym);

  const dimSymbols =
    baseDim === 'mass'
      ? ['g', 'kg', 'mg']
      : baseDim === 'volume'
      ? ['ml', 'L']
      : [baseSym, 'pcs', 'dozen'];

  // Candidate cross-dimension symbols so users can enter "15 L Tin" on g-base Oil or "2 kg Pack" on ml-base Milk
  const crossCandidates =
    baseDim === 'mass'
      ? ['L', 'ml', 'pcs']
      : baseDim === 'volume'
      ? ['kg', 'g']
      : ['kg', 'g', 'L', 'ml'];

  const seen = new Set<string>();
  const out: CrossDimensionMeasureOption[] = [];

  for (const sym of dimSymbols) {
    const c = normalizeUnit(sym);
    if (!c || seen.has(c)) continue;
    seen.add(c);
    const factor = resolveConversionFactorToBase(sym, item, units, customConversions);
    out.push({
      symbol: sym,
      label: sym,
      factorToBase: factor,
      isCrossDimension: false,
      requiresDensityPrompt: false,
    });
  }

  for (const sym of crossCandidates) {
    const c = normalizeUnit(sym);
    if (!c || seen.has(c)) continue;
    seen.add(c);
    const factor = resolveConversionFactorToBase(sym, item, units, customConversions);
    const unitObj = units.find((u) => normalizeUnit(u.symbol) === c);
    const symDisp = unitObj ? getLocalizedMasterSymbol(unitObj as any, locale) || sym : sym;
    out.push({
      symbol: sym,
      label:
        factor !== null
          ? `${symDisp} (1 ${symDisp} = ${formatSmartQty(factor, baseSym, locale, baseUnit?.symbol_hi)})`
          : `${symDisp} (${locale === 'hi' ? 'कन्वर्जन डालें' : 'set density'})`,
      factorToBase: factor,
      isCrossDimension: true,
      requiresDensityPrompt: factor === null,
    });
  }

  return out;
}

/**
 * Resolves effective pack_size_in_base_units across direct and nested packaging definitions
 * for a single item, guarding against cycles.
 */
export function resolvePackagingTree(packs: PackagingUnitRow[]): Map<
  string,
  {
    effectiveSize: number;
    isNested: boolean;
    parentPack: PackagingUnitRow | null;
    unitsPerParent: number | null;
  }
> {
  const byId = new Map<string, PackagingUnitRow>();
  for (const p of packs) {
    if (p.id && p.is_active !== false) byId.set(p.id, p);
  }

  const resolved = new Map<
    string,
    {
      effectiveSize: number;
      isNested: boolean;
      parentPack: PackagingUnitRow | null;
      unitsPerParent: number | null;
    }
  >();

  const compute = (id: string, visiting: Set<string>): number => {
    const existing = resolved.get(id);
    if (existing) return existing.effectiveSize;

    const row = byId.get(id);
    if (!row) return 0;

    if (
      row.parent_packaging_unit_id &&
      row.units_per_parent &&
      Number(row.units_per_parent) > 0 &&
      byId.has(row.parent_packaging_unit_id) &&
      !visiting.has(row.parent_packaging_unit_id)
    ) {
      visiting.add(id);
      const parentSize = compute(row.parent_packaging_unit_id, visiting);
      visiting.delete(id);
      if (parentSize > 0) {
        const eff = Math.round(Number(row.units_per_parent) * parentSize * 1e6) / 1e6;
        resolved.set(id, {
          effectiveSize: eff,
          isNested: true,
          parentPack: byId.get(row.parent_packaging_unit_id) || null,
          unitsPerParent: Number(row.units_per_parent),
        });
        return eff;
      }
    }

    const direct = Number(row.pack_size_in_base_units) || 0;
    resolved.set(id, {
      effectiveSize: direct,
      isNested: false,
      parentPack: null,
      unitsPerParent: null,
    });
    return direct;
  };

  for (const id of byId.keys()) {
    compute(id, new Set<string>());
  }

  return resolved;
}

/**
 * Full authoritative purchase unit resolver with strict default_purchase_unit_key handling:
 * - Packs & bulk metric units (kg, L, converted units) are placed in tier='primary' FIRST.
 * - Tiny metric base units (g, ml, mg) are tucked at the bottom in tier='base'.
 * - When default_purchase_unit_key is NULL ('auto_learn') or 'ask' ('ask'), defaultOption is strictly null
 *   so PurchaseModal forces an explicit selection rather than falling back to g/ml or legacy is_default.
 */
export function resolvePurchaseUnitSelection(
  item: PurchaseUnitItemInput | null | undefined,
  units: UnitMasterRow[],
  packagingUnits: PackagingUnitRow[],
  locale: Locale = 'en',
  customConversions: CustomUnitConversionRow[] = []
): ResolvedPurchaseUnitResult {
  if (!item) return { options: [], defaultOption: null, selectionMode: 'auto_learn' };

  const baseUnit =
    units.find((u) => u.id === item.unit_id) ||
    (item.unit?.symbol
      ? {
          id: item.unit_id || 'base',
          name: item.unit.name || item.unit.symbol,
          name_hi: item.unit.name_hi,
          symbol: item.unit.symbol,
          symbol_hi: item.unit.symbol_hi,
        }
      : null);

  if (!baseUnit) return { options: [], defaultOption: null, selectionMode: 'auto_learn' };

  const baseCanon = normalizeUnit(baseUnit.symbol);
  const baseSymDisp = getLocalizedMasterSymbol(baseUnit as any, locale) || baseUnit.symbol;
  const defKey = item.default_purchase_unit_key ?? null;
  const selectionMode: 'configured' | 'auto_learn' | 'ask' =
    defKey === 'ask' ? 'ask' : defKey === null || defKey === '' ? 'auto_learn' : 'configured';

  const primaryOptions: ResolvedPurchaseUnit[] = [];
  const baseOptions: ResolvedPurchaseUnit[] = [];

  // 1. Active item_packaging_units (direct & nested) - Primary Options First!
  const itemPacks = packagingUnits.filter(
    (p) => (p.inventory_item_id || p.item_id) === item.id && p.is_active !== false
  );
  const tree = resolvePackagingTree(itemPacks);

  const sortedPacks = [...itemPacks].sort((a, b) => {
    const aIsDef = defKey === `pkg:${a.id}`;
    const bIsDef = defKey === `pkg:${b.id}`;
    if (aIsDef !== bIsDef) return aIsDef ? -1 : 1;
    if (Boolean(a.is_default) !== Boolean(b.is_default)) return a.is_default ? -1 : 1;
    const sa = tree.get(a.id)?.effectiveSize || Number(a.pack_size_in_base_units) || 0;
    const sb = tree.get(b.id)?.effectiveSize || Number(b.pack_size_in_base_units) || 0;
    if (sb !== sa) return sb - sa;
    return (a.pack_unit_name || '').localeCompare(b.pack_unit_name || '');
  });

  // 2. Standard companion & cross-dimension bulk units (kg, L, dozen, converted units)
  const preferredCompanions: Record<string, string[]> = {
    g: ['kg'],
    kg: ['g'],
    mg: ['g', 'kg'],
    ml: ['l'],
    l: ['ml'],
    pcs: ['dozen'],
    dozen: ['pcs'],
  };

  const companionTargets = new Set<string>(preferredCompanions[baseCanon] || []);
  // Add verified custom conversions for this item/group (e.g., 1 L = 920 g on Oils, 1 kg = 1000 ml on Milk)
  for (const conv of customConversions) {
    const matchesItem = conv.inventory_item_id && conv.inventory_item_id === item.id;
    const matchesGroup = !conv.inventory_item_id && item.group_id && conv.ingredient_group_id === item.group_id;
    if (!matchesItem && !matchesGroup) continue;
    const fNorm = normalizeUnit(conv.from_unit);
    const tNorm = normalizeUnit(conv.to_unit);
    if (fNorm && fNorm !== baseCanon && !isSmallMetricBaseUnit(fNorm)) companionTargets.add(fNorm);
    if (tNorm && tNorm !== baseCanon && !isSmallMetricBaseUnit(tNorm)) companionTargets.add(tNorm);
  }
  // If secondary_unit exists, ensure it's considered
  if (item.secondary_unit_id && item.secondary_unit_id !== item.unit_id) {
    const su = units.find((u) => u.id === item.secondary_unit_id) || item.sec_unit;
    if (su?.symbol) {
      const sNorm = normalizeUnit(su.symbol);
      if (sNorm && sNorm !== baseCanon) companionTargets.add(sNorm);
    }
  }
  // If default_purchase_unit_key specifies `unit:<sym>`, include it
  if (defKey && defKey.startsWith('unit:')) {
    const uNorm = normalizeUnit(defKey.slice(5));
    if (uNorm && uNorm !== baseCanon) companionTargets.add(uNorm);
  }

  const bulkCompanions: ResolvedPurchaseUnit[] = [];
  const smallCompanionBases: ResolvedPurchaseUnit[] = [];

  for (const targetNorm of companionTargets) {
    const matchedUnit = units.find((u) => normalizeUnit(u.symbol) === targetNorm && u.is_active !== false);
    const factor = resolveConversionFactorToBase(targetNorm, item, units, customConversions);
    if (!factor || factor <= 0) continue;

    if (matchedUnit) {
      const sym = getLocalizedMasterSymbol(matchedUnit as any, locale) || matchedUnit.symbol;
      const name = getLocalizedMasterName(matchedUnit as any, locale) || matchedUnit.name;
      const isSmall = isSmallMetricBaseUnit(matchedUnit.symbol);
      const isSecMatch = matchedUnit.id === item.secondary_unit_id;
      const isDefMatch =
        defKey === `unit:${matchedUnit.symbol}` ||
        defKey === `unit:${targetNorm}` ||
        (defKey === 'secondary' && isSecMatch);

      const entry: ResolvedPurchaseUnit = {
        key: `std:${matchedUnit.id}`,
        kind: getStandardConversionFactor(matchedUnit.symbol, baseUnit.symbol) ? 'standard' : 'converted',
        tier: isSmall ? 'base' : 'primary',
        unitId: matchedUnit.id,
        packagingUnitId: null,
        parentPackagingUnitId: null,
        unitsPerParent: null,
        label:
          factor !== 1
            ? `${name} (${sym}) · ${formatSmartQty(factor, baseUnit.symbol, locale, baseUnit.symbol_hi)}`
            : `${name} (${sym})`,
        shortSymbol: matchedUnit.symbol,
        factorToBase: factor,
        isDefault: Boolean(isDefMatch),
        isNested: false,
        nestingFormula: `1 ${sym} = ${formatSmartQty(factor, baseUnit.symbol, locale, baseUnit.symbol_hi)}`,
        brandName: null,
        defaultRate: null,
      };

      if (isSmall) {
        smallCompanionBases.push(entry);
      } else {
        bulkCompanions.push(entry);
      }
    } else if (targetNorm === 'dozen') {
      bulkCompanions.push({
        key: 'std:dozen',
        kind: 'standard',
        tier: 'primary',
        unitId: null,
        packagingUnitId: null,
        parentPackagingUnitId: null,
        unitsPerParent: null,
        label: locale === 'hi' ? 'दर्जन (12 पीस)' : 'Dozen (12 pcs)',
        shortSymbol: 'dozen',
        factorToBase: 12,
        isDefault: defKey === 'unit:dozen',
        isNested: false,
        nestingFormula: `1 ${locale === 'hi' ? 'दर्जन' : 'dozen'} = ${formatSmartQty(12, baseUnit.symbol, locale, baseUnit.symbol_hi)}`,
        brandName: null,
        defaultRate: null,
      });
    }
  }

  // Deduplicate exact identical packs by normalized label + factor
  const seenPackSignatures = new Set<string>();
  for (const pkg of sortedPacks) {
    const meta = tree.get(pkg.id);
    const factor = meta?.effectiveSize || Number(pkg.pack_size_in_base_units) || 0;
    if (factor <= 0) continue;

    // Skip packaging rows that are strictly redundant with a standard bulk unit (e.g. generic 'kg' row = 1000g)
    const pkgNorm = normalizeUnit(pkg.pack_unit_name);
    if (
      bulkCompanions.some(
        (b) => normalizeUnit(b.shortSymbol) === pkgNorm && Math.abs(b.factorToBase - factor) <= 0.0001
      )
    ) {
      continue;
    }

    const sig = `${(pkg.pack_unit_name || '').trim().toLowerCase()}|${factor}`;
    if (seenPackSignatures.has(sig) && defKey !== `pkg:${pkg.id}`) continue;
    seenPackSignatures.add(sig);

    const displayLabel = formatPackagingOptionLabel(
      pkg.pack_unit_name,
      factor,
      baseUnit.symbol,
      locale,
      baseUnit.symbol_hi
    );

    const nestingFormula =
      meta?.isNested && meta.parentPack && meta.unitsPerParent
        ? `${meta.unitsPerParent} × ${localizePackagingText(meta.parentPack.pack_unit_name, locale)} = ${formatSmartQty(
            factor,
            baseUnit.symbol,
            locale,
            baseUnit.symbol_hi
          )}`
        : `1 ${localizePackagingText(pkg.pack_unit_name, locale)} = ${formatSmartQty(factor, baseUnit.symbol, locale, baseUnit.symbol_hi)}`;

    primaryOptions.push({
      key: `pkg:${pkg.id}`,
      kind: 'packaging',
      tier: 'primary',
      unitId: pkg.pack_unit_id || null,
      packagingUnitId: pkg.id,
      parentPackagingUnitId: pkg.parent_packaging_unit_id || null,
      unitsPerParent: pkg.units_per_parent ? Number(pkg.units_per_parent) : null,
      label: displayLabel,
      shortSymbol: pkg.pack_unit_name,
      factorToBase: factor,
      isDefault: defKey === `pkg:${pkg.id}`,
      isNested: Boolean(meta?.isNested),
      nestingFormula,
      brandName: pkg.brand_name || null,
      defaultRate: pkg.default_purchase_rate != null ? Number(pkg.default_purchase_rate) : null,
    });
  }

  // Push bulk companions (kg, L, etc.) before demoted small base units
  primaryOptions.push(...bulkCompanions);

  // 3. Base unit option (primary if pcs/pkt/btl/kg/L; tucked into 'base' tier if g/ml/mg)
  const baseIsSmall = isSmallMetricBaseUnit(baseUnit.symbol);
  const baseEntry: ResolvedPurchaseUnit = {
    key: `base:${baseUnit.id}`,
    kind: 'base',
    tier: baseIsSmall ? 'base' : 'primary',
    unitId: baseUnit.id,
    packagingUnitId: null,
    parentPackagingUnitId: null,
    unitsPerParent: null,
    label: baseIsSmall
      ? `${baseSymDisp} (${locale === 'hi' ? 'बेस यूनिट' : 'Base unit'})`
      : baseSymDisp,
    shortSymbol: baseSymDisp,
    factorToBase: 1,
    isDefault: defKey === 'base' || defKey === `unit:${baseUnit.symbol}`,
    isNested: false,
    nestingFormula: null,
    brandName: null,
    defaultRate: null,
  };

  if (baseIsSmall) {
    baseOptions.push(baseEntry, ...smallCompanionBases);
  } else {
    primaryOptions.push(baseEntry);
    baseOptions.push(...smallCompanionBases);
  }

  // 4. Compatibility fallback for non-standard secondary_unit_id not represented above
  if (item.secondary_unit_id && item.secondary_unit_id !== item.unit_id && Number(item.conversion_factor) > 0) {
    const secUnit =
      units.find((u) => u.id === item.secondary_unit_id) ||
      (item.sec_unit?.symbol
        ? {
            id: item.secondary_unit_id,
            name: item.sec_unit.name || item.sec_unit.symbol,
            name_hi: item.sec_unit.name_hi,
            symbol: item.sec_unit.symbol,
            symbol_hi: item.sec_unit.symbol_hi,
          }
        : null);

    if (secUnit) {
      const factor = Number(item.conversion_factor);
      const alreadyCovered = [...primaryOptions, ...baseOptions].some(
        (r) =>
          (r.unitId && r.unitId === secUnit.id) ||
          (r.kind === 'packaging' && Math.abs(r.factorToBase - factor) <= 0.001)
      );
      if (!alreadyCovered) {
        const secName = getLocalizedMasterName(secUnit as any, locale) || secUnit.name || secUnit.symbol;
        const formattedLabel = `${secName} (${formatSmartQty(factor, baseUnit.symbol, locale, baseUnit.symbol_hi)})`;
        primaryOptions.push({
          key: `legacy:${secUnit.id}`,
          kind: 'legacy_secondary',
          tier: 'primary',
          unitId: secUnit.id,
          packagingUnitId: null,
          parentPackagingUnitId: null,
          unitsPerParent: null,
          label: formattedLabel,
          shortSymbol: formattedLabel,
          factorToBase: factor,
          isDefault: defKey === 'secondary',
          isNested: false,
          nestingFormula: `1 ${secName} = ${formatSmartQty(factor, baseUnit.symbol, locale, baseUnit.symbol_hi)}`,
          brandName: item.brand_name || null,
          defaultRate: null,
        });
      }
    }
  }

  const options = [...primaryOptions, ...baseOptions];

  // Strict default resolution: ONLY return a pre-selected defaultOption when selectionMode === 'configured'
  let defaultOption: ResolvedPurchaseUnit | null = null;
  if (selectionMode === 'configured' && defKey) {
    defaultOption =
      options.find((o) => o.isDefault) ||
      (defKey.startsWith('pkg:')
        ? options.find((o) => o.packagingUnitId === defKey.slice(4)) || null
        : defKey.startsWith('unit:')
        ? options.find((o) => normalizeUnit(o.shortSymbol) === normalizeUnit(defKey.slice(5))) || null
        : defKey === 'base'
        ? options.find((o) => o.kind === 'base') || null
        : defKey === 'secondary'
        ? options.find((o) => o.unitId === item.secondary_unit_id || o.kind === 'legacy_secondary') || null
        : null);
  }

  return { options, defaultOption, selectionMode };
}

/**
 * Compatibility helper returning the ordered list of purchase units.
 */
export function getItemPurchaseUnits(
  item: PurchaseUnitItemInput | null | undefined,
  units: UnitMasterRow[],
  packagingUnits: PackagingUnitRow[],
  locale: Locale = 'en',
  customConversions: CustomUnitConversionRow[] = []
): ResolvedPurchaseUnit[] {
  return resolvePurchaseUnitSelection(item, units, packagingUnits, locale, customConversions).options;
}
