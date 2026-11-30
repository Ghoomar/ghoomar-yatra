import { convertDirectQuantity, normalizeUnit, standardFactor, type ExplicitConversion } from '@/lib/sops/costing/units';
import { getLocalizedMasterSymbol } from '@/lib/i18n/master-data';
import type { Locale } from '@/locales';

export interface CountUnit { id: string; symbol: string; symbol_hi?: string | null }
export interface CountSku {
  id: string; name: string; name_hi?: string | null; item_code: string; unit_id: string;
  group_id: string | null; brand_name?: string | null; variant_name?: string | null;
  secondary_unit_id: string | null; conversion_factor: number | null;
}
export interface CountPack {
  id: string; inventory_item_id: string; pack_unit_name: string;
  pack_unit_id: string | null; pack_size_in_base_units: number;
}

export function countUnits(item: CountSku, units: CountUnit[], packs: CountPack[], conversions: ExplicitConversion[], locale: Locale) {
  const base = units.find(unit => unit.id === item.unit_id);
  if (!base) return [];
  const label = (unit: CountUnit) => getLocalizedMasterSymbol(unit, locale);
  const choices = [{ id: base.id, label: label(base), factor: 1 }];
  for (const unit of units) {
    if (unit.id === base.id) continue;
    const configured = conversions.some(rule => rule.is_verified !== false &&
      (rule.inventory_item_id === item.id || (!rule.inventory_item_id && item.group_id && rule.ingredient_group_id === item.group_id)) &&
      [normalizeUnit(rule.from_unit), normalizeUnit(rule.to_unit)].includes(normalizeUnit(unit.symbol)));
    const factor = unit.id === item.secondary_unit_id && Number(item.conversion_factor) > 0
      ? Number(item.conversion_factor)
      : configured ? convertDirectQuantity(1, unit.symbol, base.symbol, {
        inventoryItemId: item.id, ingredientGroupId: item.group_id, conversions,
      }).converted : standardFactor(unit.symbol, base.symbol);
    if (factor && factor > 0) choices.push({ id: unit.id, label: label(unit), factor });
  }
  for (const pack of packs.filter(pack => pack.inventory_item_id === item.id)) {
    const factor = Number(pack.pack_size_in_base_units);
    if (factor <= 0 || !Number.isFinite(factor)) continue;
    const unit = units.find(unit => unit.id === pack.pack_unit_id);
    const name = unit ? label(unit) : pack.pack_unit_name;
    choices.push({ id: pack.id, label: name + ' (' + factor + ' ' + label(base) + ')', factor });
  }
  return choices;
}
