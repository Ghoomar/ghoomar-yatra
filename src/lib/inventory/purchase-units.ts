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

export interface PurchaseUnitItemInput {
  id: string;
  unit_id?: string | null;
  secondary_unit_id?: string | null;
  conversion_factor?: number | null;
  brand_name?: string | null;
  unit?: Partial<UnitMasterRow> | null;
  sec_unit?: Partial<UnitMasterRow> | null;
}

export interface ResolvedPurchaseUnit {
  key: string;
  kind: 'base' | 'standard' | 'packaging' | 'legacy_secondary';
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
 * Single Source of Truth for all valid purchase units for an inventory item:
 * 1. Base unit (1:1)
 * 2. Automatic standard metric companions (kg <-> g, L <-> ml, dozen <-> pcs)
 * 3. All active item_packaging_units (direct and nested)
 * 4. Compatibility fallback for custom secondary_unit_id if not yet synced
 */
export function getItemPurchaseUnits(
  item: PurchaseUnitItemInput | null | undefined,
  units: UnitMasterRow[],
  packagingUnits: PackagingUnitRow[],
  locale: Locale = 'en'
): ResolvedPurchaseUnit[] {
  if (!item) return [];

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

  if (!baseUnit) return [];

  const baseCanon = normalizeUnit(baseUnit.symbol);
  const baseSymDisp = getLocalizedMasterSymbol(baseUnit as any, locale) || baseUnit.symbol;
  const results: ResolvedPurchaseUnit[] = [];

  // 1. Base unit
  results.push({
    key: `base:${baseUnit.id}`,
    kind: 'base',
    unitId: baseUnit.id,
    packagingUnitId: null,
    parentPackagingUnitId: null,
    unitsPerParent: null,
    label: baseSymDisp,
    shortSymbol: baseSymDisp,
    factorToBase: 1,
    isDefault: false,
    isNested: false,
    nestingFormula: null,
    brandName: null,
    defaultRate: null,
  });

  // 2. Automatic standard companion units (kg <-> g, L <-> ml, dozen <-> pcs)
  const preferredCompanions: Record<string, string[]> = {
    g: ['kg'],
    kg: ['g'],
    mg: ['g', 'kg'],
    ml: ['l'],
    l: ['ml'],
    pcs: ['dozen'],
    dozen: ['pcs'],
  };

  const targets = preferredCompanions[baseCanon] || [];
  for (const targetNorm of targets) {
    const matchedUnit = units.find((u) => normalizeUnit(u.symbol) === targetNorm && u.is_active !== false);
    const factor = getStandardConversionFactor(targetNorm, baseCanon);
    if (!factor || factor <= 0) continue;

    // Include DB-backed standard unit, or virtual dozen when base is pcs
    if (matchedUnit) {
      const sym = getLocalizedMasterSymbol(matchedUnit as any, locale) || matchedUnit.symbol;
      const name = getLocalizedMasterName(matchedUnit as any, locale) || matchedUnit.name;
      results.push({
        key: `std:${matchedUnit.id}`,
        kind: 'standard',
        unitId: matchedUnit.id,
        packagingUnitId: null,
        parentPackagingUnitId: null,
        unitsPerParent: null,
        label: `${name} (${sym})`,
        shortSymbol: matchedUnit.symbol,
        factorToBase: factor,
        isDefault: false,
        isNested: false,
        nestingFormula: `1 ${matchedUnit.symbol} = ${formatSmartQty(factor, baseUnit.symbol, locale, baseUnit.symbol_hi)}`,
        brandName: null,
        defaultRate: null,
      });
    } else if (targetNorm === 'dozen') {
      results.push({
        key: 'std:dozen',
        kind: 'standard',
        unitId: null,
        packagingUnitId: null,
        parentPackagingUnitId: null,
        unitsPerParent: null,
        label: locale === 'hi' ? 'दर्जन (12 पीस)' : 'Dozen (12 pcs)',
        shortSymbol: 'dozen',
        factorToBase: 12,
        isDefault: false,
        isNested: false,
        nestingFormula: `1 dozen = ${formatSmartQty(12, baseUnit.symbol, locale, baseUnit.symbol_hi)}`,
        brandName: null,
        defaultRate: null,
      });
    }
  }

  // 3. Active item_packaging_units (direct & nested)
  const itemPacks = packagingUnits.filter(
    (p) => (p.inventory_item_id || p.item_id) === item.id && p.is_active !== false
  );
  const tree = resolvePackagingTree(itemPacks);

  const sortedPacks = [...itemPacks].sort((a, b) => {
    if (Boolean(a.is_default) !== Boolean(b.is_default)) return a.is_default ? -1 : 1;
    return (a.pack_unit_name || '').localeCompare(b.pack_unit_name || '');
  });

  for (const pkg of sortedPacks) {
    const meta = tree.get(pkg.id);
    const factor = meta?.effectiveSize || Number(pkg.pack_size_in_base_units) || 0;
    if (factor <= 0) continue;

    // Skip packaging entries that merely duplicate an already-listed standard unit (e.g. 'kg' 1000g)
    const pkgNorm = normalizeUnit(pkg.pack_unit_name);
    if (
      results.some(
        (r) =>
          (r.kind === 'base' || r.kind === 'standard') &&
          normalizeUnit(r.shortSymbol) === pkgNorm &&
          Math.abs(r.factorToBase - factor) <= 0.0001
      )
    ) {
      continue;
    }

    const nestingFormula =
      meta?.isNested && meta.parentPack && meta.unitsPerParent
        ? `${meta.unitsPerParent} × ${meta.parentPack.pack_unit_name} = ${formatSmartQty(
            factor,
            baseUnit.symbol,
            locale,
            baseUnit.symbol_hi
          )}`
        : `1 ${pkg.pack_unit_name} = ${formatSmartQty(factor, baseUnit.symbol, locale, baseUnit.symbol_hi)}`;

    results.push({
      key: `pkg:${pkg.id}`,
      kind: 'packaging',
      unitId: pkg.pack_unit_id || null,
      packagingUnitId: pkg.id,
      parentPackagingUnitId: pkg.parent_packaging_unit_id || null,
      unitsPerParent: pkg.units_per_parent ? Number(pkg.units_per_parent) : null,
      label: pkg.pack_unit_name,
      shortSymbol: pkg.pack_unit_name,
      factorToBase: factor,
      isDefault: Boolean(pkg.is_default),
      isNested: Boolean(meta?.isNested),
      nestingFormula,
      brandName: pkg.brand_name || null,
      defaultRate: pkg.default_purchase_rate != null ? Number(pkg.default_purchase_rate) : null,
    });
  }

  // 4. Compatibility fallback for custom secondary_unit_id not yet in item_packaging_units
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

    if (secUnit && !isStandardUnitPair(secUnit.symbol, baseUnit.symbol)) {
      const factor = Number(item.conversion_factor);
      const alreadyCovered = results.some(
        (r) =>
          r.kind === 'packaging' &&
          ((r.unitId && r.unitId === secUnit.id) || Math.abs(r.factorToBase - factor) <= 0.001)
      );
      if (!alreadyCovered) {
        const secName = getLocalizedMasterName(secUnit as any, locale) || secUnit.name || secUnit.symbol;
        const formattedLabel = `${secName} (${formatSmartQty(factor, baseUnit.symbol, locale, baseUnit.symbol_hi)})`;
        results.push({
          key: `legacy:${secUnit.id}`,
          kind: 'legacy_secondary',
          unitId: secUnit.id,
          packagingUnitId: null,
          parentPackagingUnitId: null,
          unitsPerParent: null,
          label: formattedLabel,
          shortSymbol: formattedLabel,
          factorToBase: factor,
          isDefault: !results.some((r) => r.isDefault),
          isNested: false,
          nestingFormula: `1 ${secName} = ${formatSmartQty(factor, baseUnit.symbol, locale, baseUnit.symbol_hi)}`,
          brandName: item.brand_name || null,
          defaultRate: null,
        });
      }
    }
  }

  return results;
}
