import { normalizeUnit, standardFactor, type ExplicitConversion } from '@/lib/sops/costing/units';
import { getLocalizedMasterSymbol } from '@/lib/i18n/master-data';
import type { Locale } from '@/locales';

export interface CountUnit { id: string; name?: string; symbol: string; symbol_hi?: string | null }
export interface CountSku {
  id: string; name: string; name_hi?: string | null; item_code: string; unit_id: string;
  group_id: string | null; brand_name?: string | null; variant_name?: string | null;
  category_id?: string | null; inventory_class?: string | null; accounting_classification?: string | null;
  secondary_unit_id: string | null; conversion_factor: number | null;
  current_weighted_average_cost?: number | null; fallback_wac?: number | null;
}
export interface CountPack {
  id: string; inventory_item_id: string; pack_unit_name: string;
  pack_unit_id: string | null; pack_size_in_base_units: number;
  brand_name?: string | null; is_default?: boolean; usage_count?: number;
}

export function countUnits(item: CountSku, units: CountUnit[], packs: CountPack[], conversions: ExplicitConversion[], locale: Locale) {
  const base = units.find(unit => unit.id === item.unit_id);
  if (!base) return [];
  const label = (unit: CountUnit) => getLocalizedMasterSymbol(unit, locale);
  const itemPacks = packs.filter(pack => pack.inventory_item_id === item.id && Number(pack.pack_size_in_base_units) > 0 && Number.isFinite(Number(pack.pack_size_in_base_units)));
  const choices = [{ id: base.id, label: label(base), factor: 1 }];
  for (const unit of units) {
    if (unit.id === base.id) continue;
    const from = normalizeUnit(unit.symbol);
    const to = normalizeUnit(base.symbol);
    let factor: number | null | undefined = from === to ? 1 : standardFactor(from, to);
    if (!factor) {
      // Item rules take priority over group rules, with the latest verified rule first.
      const rules = conversions.filter(rule => rule.is_verified &&
        (rule.inventory_item_id === item.id || (!rule.inventory_item_id && item.group_id && rule.ingredient_group_id === item.group_id)))
        .sort((a,b) => Number(!!b.inventory_item_id) - Number(!!a.inventory_item_id));
      for (const rule of rules) {
        const multiplier = Number(rule.multiplier);
        if (!(multiplier > 0)) continue;
        const bridge = (a: string,b: string) => normalizeUnit(a) === normalizeUnit(b) ? 1 : standardFactor(a,b);
        const direct = (bridge(from,rule.from_unit) ?? 0)*multiplier*(bridge(rule.to_unit,to) ?? 0);
        const inverse = (bridge(from,rule.to_unit) ?? 0)/multiplier*(bridge(rule.from_unit,to) ?? 0);
        if (direct || inverse) { factor = direct || inverse; break; }
      }
    }
    if (!factor && unit.id === item.secondary_unit_id && Number(item.conversion_factor) > 0) {
      const legacyFactor = Number(item.conversion_factor);
      const uName = (unit.name || '').trim().toLowerCase();
      const uSym = (unit.symbol || '').trim().toLowerCase();
      const coveredByPack = itemPacks.some(pack => {
        const pName = (pack.pack_unit_name || '').trim().toLowerCase();
        const pSize = Number(pack.pack_size_in_base_units);
        return (
          pack.pack_unit_id === unit.id ||
          pName === uSym ||
          (uName && pName === uName) ||
          (uSym && pName.startsWith(uSym + ' (')) ||
          (uName && pName.startsWith(uName + ' (')) ||
          Math.abs(pSize - legacyFactor) <= 0.0001
        );
      });
      if (!coveredByPack) {
        factor = legacyFactor;
      }
    }
    if (factor && factor > 0) choices.push({ id: unit.id, label: label(unit), factor });
  }
  for (const pack of itemPacks) {
    const factor = Number(pack.pack_size_in_base_units);
    if (factor <= 0 || !Number.isFinite(factor)) continue;
    const unit = units.find(unit => unit.id === pack.pack_unit_id);
    const name = unit ? label(unit) : pack.pack_unit_name;
    choices.push({ id: pack.id, label: name + ' (' + factor + ' ' + label(base) + ')', factor });
  }
  return choices;
}
