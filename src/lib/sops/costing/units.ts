/**
 * Unit conversion & dimensional compatibility engine.
 * Supports mass (kg, g, mg, chutki=0.36g), volume (L, ml), count (pcs, serving), and packaging containers.
 */

export type Dimension = 'MASS' | 'VOLUME' | 'COUNT' | 'CONTAINER' | 'UNKNOWN';

export const UNIT_ALIASES: Record<string, string> = {
  // Mass
  'g': 'g',
  'gm': 'g',
  'gms': 'g',
  'gram': 'g',
  'grams': 'g',
  'ग्राम': 'g',
  't': 't', 'tonne': 't', 'tonnes': 't', 'mt': 't', 'टन': 't',
  'ग्रा': 'g', 'किग्रा': 'kg', 'मिग्रा': 'mg', 'ली': 'l',
  'kg': 'kg',
  'kgs': 'kg',
  'kilo': 'kg',
  'kilogram': 'kg',
  'kilograms': 'kg',
  'किलो': 'kg',
  'किलोग्राम': 'kg',
  'mg': 'mg',
  'milligram': 'mg',
  'मिलीग्राम': 'mg',
  'chutki': 'chutki',
  'pinch': 'chutki',
  'चुटकी': 'chutki',

  // Volume
  'ml': 'ml',
  'millilitre': 'ml',
  'milliliter': 'ml',
  'मिली': 'ml',
  'मिलीलीटर': 'ml',
  'l': 'l',
  'ltr': 'l',
  'litre': 'l',
  'liter': 'l',
  'लीटर': 'l',

  // Count
  'pcs': 'pcs',
  'pc': 'pcs',
  'piece': 'pcs',
  'pieces': 'pcs',
  'unit': 'pcs',
  'serving': 'pcs',
  'portion': 'pcs',
  'पीस': 'pcs',
  'dozen': 'dozen',
  'dozens': 'dozen',
  'doz': 'dozen',
  'दर्जन': 'dozen',

  // Containers
  'btl': 'btl',
  'bottle': 'btl',
  'bottles': 'btl',
  'बोतल': 'btl',
  'pkt': 'pkt',
  'pkts': 'pkt',
  'packet': 'pkt',
  'packets': 'pkt',
  'पैकेट': 'pkt',
  'box': 'box',
  'boxes': 'box',
  'डिब्बा': 'box',
  'tin': 'tin',
  'tins': 'tin',
  'can': 'can',
  'cans': 'can',
  'कैन': 'can',
  'bag': 'bag',
  'bags': 'bag',
  'बोरी': 'bag',
  'jar': 'jar',
  'jars': 'jar',
};

// Mass factors in grams
const MASS_TO_GRAM: Record<string, number> = {
  'mg': 0.001,
  'g': 1.0,
  'kg': 1000.0,
  't': 1000000,
  'chutki': 0.36, // Standard 0.36g per pinch/chutki
};

// Volume factors in ml
const VOLUME_TO_ML: Record<string, number> = {
  'ml': 1.0,
  'l': 1000.0,
};

// Count factors in pieces
const COUNT_TO_PCS: Record<string, number> = {
  'pcs': 1.0,
  'dozen': 12.0,
};

export function normalizeUnit(unit: string | null | undefined): string {
  if (!unit) return '';
  const clean = unit.trim().toLowerCase();
  return UNIT_ALIASES[clean] || clean;
}

// Physical verified specifications for Moong Papad
export const PAPAD_PHYSICAL_SPECS = {
  MASS_PER_PIECE_GRAMS: 400 / 28, // 14.285714285714286... (Display: 14.286g)
  DISPLAY_MASS_PER_PIECE: '14.286g',
  PIECES_PER_PACKET: 28,
  GRAMS_PER_PACKET: 400,
  PIECES_PER_KG: 70,
  PACKETS_PER_KG: 2.5,
  REFERENCE_RATE_PER_KG: 240,
  REFERENCE_RATE_PER_PACKET: 96,
  REFERENCE_RATE_PER_PIECE: 240 / 70, // 3.4285714285714284...
};

export function getUnitDimension(unit: string): Dimension {
  const norm = normalizeUnit(unit);
  if (norm in MASS_TO_GRAM) return 'MASS';
  if (norm in VOLUME_TO_ML) return 'VOLUME';
  if (['pcs', 'serving', 'portion', 'dozen'].includes(norm)) return 'COUNT';
  if (['btl', 'pkt', 'box', 'tin', 'can', 'bag', 'jar'].includes(norm)) return 'CONTAINER';
  return 'UNKNOWN';
}

export interface PackagingUnitSpec {
  packUnit: string;
  packSize: number; // in base units
}

export interface ExplicitConversion {
  id?: string;
  inventory_item_id?: string | null;
  ingredient_group_id?: string | null;
  formulation_id?: string | null;
  serving_configuration_id?: string | null;
  from_unit: string;
  to_unit: string;
  multiplier: number;
  is_verified?: boolean;
}

export interface UnitConversionOptions {
  inventoryItemId?: string | null;
  ingredientGroupId?: string | null;
  conversions?: ExplicitConversion[];
  outputConversions?: ExplicitConversion[];
  pieceWeightGrams?: number;       // Grams per count piece (e.g. 14.285714... for 400g/28pcs)
  conversionFactor?: number;       // Secondary to base unit multiplier (e.g. 14.285714... for pcs<->g)
  secondaryUnit?: string;          // Symbol of secondary unit (e.g. 'g')
  baseUnit?: string;               // Symbol of base unit (e.g. 'pcs')
  packagingUnits?: PackagingUnitSpec[]; // e.g. [{ packUnit: 'pkt', packSize: 28 }, { packUnit: 'kg', packSize: 70 }]
  itemName?: string;               // Optional label for error diagnostics ONLY (never for logic branching)
}

export interface CentralUnit {
  id?: string;
  name: string;
  name_hi?: string | null;
  symbol: string;
  symbol_hi?: string | null;
  is_active?: boolean;
}

export interface UnitOption {
  value: string;
  label: string;
  dimension?: Dimension;
}

export const DEFAULT_VERIFIED_CONVERSIONS: ExplicitConversion[] = [
  // Cheese Slice (item-specific: DAI-013)
  {
    inventory_item_id: 'bc94f42d-9e29-4a5f-a592-be1788dab983',
    from_unit: 'pcs',
    to_unit: 'g',
    multiplier: 20.0,
    is_verified: true,
  },
  // Toned Milk (group-specific: GRP-DAI-009)
  {
    ingredient_group_id: 'bc902c10-7abc-4695-8b37-1894a5c944a7',
    from_unit: 'ml',
    to_unit: 'g',
    multiplier: 1.0,
    is_verified: true,
  },
  {
    ingredient_group_id: 'bc902c10-7abc-4695-8b37-1894a5c944a7',
    from_unit: 'l',
    to_unit: 'g',
    multiplier: 1000.0,
    is_verified: true,
  },
  // Club Soda (group-specific: GRP-BEV-007)
  {
    ingredient_group_id: '2d2aef09-2a32-42d3-99fe-f57340f3b82a',
    from_unit: 'ml',
    to_unit: 'g',
    multiplier: 1.0,
    is_verified: true,
  },
];

export function areUnitsCompatible(
  unitA: string,
  unitB: string,
  options?: UnitConversionOptions
): boolean {
  const normA = normalizeUnit(unitA);
  const normB = normalizeUnit(unitB);
  if (normA === normB) return true;

  const dimA = getUnitDimension(normA);
  const dimB = getUnitDimension(normB);

  const activeConversions = options?.conversions && options.conversions.length > 0
    ? [...options.conversions, ...DEFAULT_VERIFIED_CONVERSIONS]
    : DEFAULT_VERIFIED_CONVERSIONS;

  // Tier 1: Item-specific conversion from yatra_ingredient_unit_conversions
  if (options?.inventoryItemId) {
    const match = activeConversions.find(c =>
      c.inventory_item_id === options.inventoryItemId &&
      c.is_verified !== false &&
      ((normalizeUnit(c.from_unit) === normA && normalizeUnit(c.to_unit) === normB) ||
       (normalizeUnit(c.from_unit) === normB && normalizeUnit(c.to_unit) === normA))
    );
    if (match) return true;
  }

  // Tier 2: Group-level conversion from yatra_ingredient_unit_conversions
  if (options?.ingredientGroupId) {
    const match = activeConversions.find(c =>
      c.ingredient_group_id === options.ingredientGroupId &&
      c.is_verified !== false &&
      ((normalizeUnit(c.from_unit) === normA && normalizeUnit(c.to_unit) === normB) ||
       (normalizeUnit(c.from_unit) === normB && normalizeUnit(c.to_unit) === normA))
    );
    if (match) return true;
  }

  // Tier 3: Verified output conversion or metadata packaging / piece weight
  if (options?.outputConversions && options.outputConversions.length > 0) {
    const match = options.outputConversions.find(c =>
      c.is_verified !== false &&
      ((normalizeUnit(c.from_unit) === normA && normalizeUnit(c.to_unit) === normB) ||
       (normalizeUnit(c.from_unit) === normB && normalizeUnit(c.to_unit) === normA))
    );
    if (match) return true;
  }

  // Resolve piece weight for Mass <-> Count compatibility
  const pieceWeight = options?.pieceWeightGrams || (
    options?.conversionFactor && (
      (options.baseUnit && normalizeUnit(options.baseUnit) === 'pcs' && (!options.secondaryUnit || normalizeUnit(options.secondaryUnit) === 'g')) ||
      (!options.baseUnit && (normA === 'pcs' || normB === 'pcs') && (dimA === 'MASS' || dimB === 'MASS'))
    ) ? options.conversionFactor : undefined
  );

  if (pieceWeight && pieceWeight > 0) {
    if ((dimA === 'MASS' && dimB === 'COUNT') || (dimA === 'COUNT' && dimB === 'MASS')) return true;
  }

  // Metadata-driven Packaging compatibility
  if (options?.packagingUnits && options.packagingUnits.length > 0) {
    const hasPackA = options.packagingUnits.some(p => normalizeUnit(p.packUnit) === normA);
    const hasPackB = options.packagingUnits.some(p => normalizeUnit(p.packUnit) === normB);
    if (hasPackA || hasPackB) {
      if (hasPackA && (normB === 'pcs' || (pieceWeight && dimB === 'MASS'))) return true;
      if (hasPackB && (normA === 'pcs' || (pieceWeight && dimA === 'MASS'))) return true;
      if (hasPackA && hasPackB) return true;
    }
  }

  // Tier 4: Base dimensional conversion (same standard dimension: MASS, VOLUME, or COUNT)
  // Cross-dimensional conversion without explicit conversion (Tiers 1-3) is strictly disallowed
  if (dimA !== 'UNKNOWN' && dimA !== 'CONTAINER' && dimA === dimB) return true;

  return false;
}

/**
 * Converts a quantity from one unit to another using 4-tier conversion precedence.
 * Precedence:
 * 1. Item-specific conversion (yatra_ingredient_unit_conversions where inventory_item_id is set)
 * 2. Group-level conversion (yatra_ingredient_unit_conversions where ingredient_group_id is set)
 * 3. Verified output conversion or metadata packaging / piece weight
 * 4. Standard dimensional base conversion (MASS: kg/g/mg/chutki, VOLUME: l/ml, COUNT: pcs)
 */
export function convertDirectQuantity(
  qty: number,
  fromUnit: string,
  toUnit: string,
  options?: UnitConversionOptions
): { possible: boolean; converted?: number; error?: string } {
  const normFrom = normalizeUnit(fromUnit);
  const normTo = normalizeUnit(toUnit);

  if (normFrom === normTo) {
    return { possible: true, converted: qty };
  }

  const dimFrom = getUnitDimension(normFrom);
  const dimTo = getUnitDimension(normTo);

  const activeConversions = options?.conversions && options.conversions.length > 0
    ? [...options.conversions, ...DEFAULT_VERIFIED_CONVERSIONS]
    : DEFAULT_VERIFIED_CONVERSIONS;

  // Helper to bridge intermediate unit conversion to target unit
  const tryApplyConversion = (c: ExplicitConversion, from: string, to: string, amount: number) => {
    const cFrom = normalizeUnit(c.from_unit);
    const cTo = normalizeUnit(c.to_unit);
    const mult = Number(c.multiplier || (c as any).conversion_factor);
    if (!mult || mult <= 0) return null;

    // Direct match
    if (cFrom === from && cTo === to) {
      return { possible: true, converted: amount * mult };
    }
    if (cTo === from && cFrom === to) {
      return { possible: true, converted: amount / mult };
    }

    // Forward bridge: from matches cFrom, cTo can convert to to
    if (cFrom === from && areUnitsCompatible(cTo, to)) {
      const intermediate = amount * mult;
      return convertDirectQuantity(intermediate, cTo, to, { ...options, inventoryItemId: undefined, ingredientGroupId: undefined, outputConversions: undefined });
    }

    // Inverse bridge: from matches cTo, cFrom can convert to to
    if (cTo === from && areUnitsCompatible(cFrom, to)) {
      const intermediate = amount / mult;
      return convertDirectQuantity(intermediate, cFrom, to, { ...options, inventoryItemId: undefined, ingredientGroupId: undefined, outputConversions: undefined });
    }

    // Target bridge: to matches cTo, from can convert to cFrom
    if (cTo === to && areUnitsCompatible(from, cFrom)) {
      const step1 = convertDirectQuantity(amount, from, cFrom, { ...options, inventoryItemId: undefined, ingredientGroupId: undefined, outputConversions: undefined });
      if (step1.possible && step1.converted !== undefined) {
        return { possible: true, converted: step1.converted * mult };
      }
    }

    // Target inverse bridge: to matches cFrom, from can convert to cTo
    if (cFrom === to && areUnitsCompatible(from, cTo)) {
      const step1 = convertDirectQuantity(amount, from, cTo, { ...options, inventoryItemId: undefined, ingredientGroupId: undefined, outputConversions: undefined });
      if (step1.possible && step1.converted !== undefined) {
        return { possible: true, converted: step1.converted / mult };
      }
    }

    return null;
  };

  // Tier 1: Item-specific conversion from yatra_ingredient_unit_conversions
  if (options?.inventoryItemId) {
    const relevant = activeConversions.filter(c =>
      c.inventory_item_id === options.inventoryItemId &&
      c.is_verified !== false
    );
    for (const c of relevant) {
      const res = tryApplyConversion(c, normFrom, normTo, qty);
      if (res && res.possible) return res;
    }
  }

  // Tier 2: Group-level conversion from yatra_ingredient_unit_conversions
  if (options?.ingredientGroupId) {
    const relevant = activeConversions.filter(c =>
      c.ingredient_group_id === options.ingredientGroupId &&
      c.is_verified !== false
    );
    for (const c of relevant) {
      const res = tryApplyConversion(c, normFrom, normTo, qty);
      if (res && res.possible) return res;
    }
  }

  // Tier 3: Verified output conversion from yatra_recipe_formulation_output_conversions
  if (options?.outputConversions && options.outputConversions.length > 0) {
    const relevant = options.outputConversions.filter(c => c.is_verified !== false);
    for (const c of relevant) {
      const res = tryApplyConversion(c, normFrom, normTo, qty);
      if (res && res.possible) return res;
    }
  }

  // Resolve piece weight for Mass <-> Count conversions
  const pieceWeight = options?.pieceWeightGrams || (
    options?.conversionFactor && (
      (options.baseUnit && normalizeUnit(options.baseUnit) === 'pcs' && (!options.secondaryUnit || normalizeUnit(options.secondaryUnit) === 'g')) ||
      (!options.baseUnit && (normFrom === 'pcs' || normTo === 'pcs') && (dimFrom === 'MASS' || dimTo === 'MASS'))
    ) ? options.conversionFactor : undefined
  );

  // Metadata-driven Packaging unit conversions
  if (options?.packagingUnits && options.packagingUnits.length > 0) {
    const packFrom = options.packagingUnits.find(p => normalizeUnit(p.packUnit) === normFrom);
    const packTo = options.packagingUnits.find(p => normalizeUnit(p.packUnit) === normTo);

    // a) From packaging unit to count (base units)
    if (packFrom && normTo === 'pcs') {
      return { possible: true, converted: qty * packFrom.packSize };
    }
    // b) From count (base units) to packaging unit
    if (packTo && normFrom === 'pcs') {
      return { possible: true, converted: qty / packTo.packSize };
    }
    // c) From packaging unit to mass (e.g. pkt -> g or kg)
    if (packFrom && dimTo === 'MASS' && pieceWeight && pieceWeight > 0) {
      const totalGrams = qty * packFrom.packSize * pieceWeight;
      return { possible: true, converted: totalGrams / MASS_TO_GRAM[normTo] };
    }
    // d) From mass to packaging unit (e.g. kg or g -> pkt)
    if (packTo && dimFrom === 'MASS' && pieceWeight && pieceWeight > 0) {
      const fromInGrams = qty * MASS_TO_GRAM[normFrom];
      const totalPieces = fromInGrams / pieceWeight;
      return { possible: true, converted: totalPieces / packTo.packSize };
    }
    // e) Between two packaging units (e.g. kg pack to pkt pack)
    if (packFrom && packTo) {
      const pieces = qty * packFrom.packSize;
      return { possible: true, converted: pieces / packTo.packSize };
    }
  }

  // Metadata-driven Mass <-> Count conversion
  if ((dimFrom === 'MASS' && dimTo === 'COUNT') || (dimFrom === 'COUNT' && dimTo === 'MASS')) {
    if (pieceWeight && pieceWeight > 0) {
      if (dimFrom === 'MASS' && dimTo === 'COUNT') {
        const fromInGrams = qty * MASS_TO_GRAM[normFrom];
        const converted = fromInGrams / pieceWeight;
        return { possible: true, converted };
      } else {
        const grams = qty * pieceWeight;
        const converted = grams / MASS_TO_GRAM[normTo];
        return { possible: true, converted };
      }
    }
    return {
      possible: false,
      error: `Cannot convert between mass ('${fromUnit}') and count ('${toUnit}') without configured piece weight (conversion_factor).`,
    };
  }

  // Tier 4: Base dimensional conversions
  // Incompatible dimensions check
  if (dimFrom !== dimTo) {
    return {
      possible: false,
      error: `Cannot convert across different dimensions (${dimFrom} to ${dimTo}): '${fromUnit}' and '${toUnit}'.`,
    };
  }

  // Intra-dimension MASS conversion
  if (dimFrom === 'MASS') {
    const fromInGrams = qty * MASS_TO_GRAM[normFrom];
    const converted = fromInGrams / MASS_TO_GRAM[normTo];
    return { possible: true, converted };
  }

  // Intra-dimension VOLUME conversion
  if (dimFrom === 'VOLUME') {
    const fromInMl = qty * VOLUME_TO_ML[normFrom];
    const converted = fromInMl / VOLUME_TO_ML[normTo];
    return { possible: true, converted };
  }

  // Intra-dimension COUNT conversion
  if (dimFrom === 'COUNT') {
    const fromInPcs = qty * (COUNT_TO_PCS[normFrom] || 1);
    const converted = fromInPcs / (COUNT_TO_PCS[normTo] || 1);
    return { possible: true, converted };
  }

  return {
    possible: false,
    error: `Incompatible container units without packaging conversion: '${fromUnit}' and '${toUnit}'.`,
  };
}

/**
 * Checks whether a proposed unit is compatible with an ingredient's base unit.
 */
export function isUnitCompatibleWithIngredient(
  proposedUnit: string,
  baseUnitSymbol: string | null | undefined,
  options?: UnitConversionOptions
): boolean {
  if (!proposedUnit || !baseUnitSymbol) return false;
  return areUnitsCompatible(proposedUnit, baseUnitSymbol, options);
}

/**
 * Derives dynamic, context-sensitive unit options for an ingredient.
 * Derives strictly from active central units in public.units and conversion engine capabilities.
 */
export function getCompatibleUnitOptions(
  baseUnitSymbol: string | null | undefined,
  centralUnits?: CentralUnit[],
  options?: UnitConversionOptions,
  locale: 'en' | 'hi' = 'en'
): UnitOption[] {
  const normBase = normalizeUnit(baseUnitSymbol);
  const baseDim = normBase ? getUnitDimension(normBase) : 'UNKNOWN';

  const seenSymbols = new Set<string>();
  const results: UnitOption[] = [];

  const addOption = (value: string, label: string, dimension?: Dimension) => {
    const norm = normalizeUnit(value);
    if (!seenSymbols.has(norm)) {
      seenSymbols.add(norm);
      results.push({ value, label, dimension });
    }
  };

  // If central units master list is supplied, filter active and compatible
  if (centralUnits && centralUnits.length > 0) {
    const activeUnits = centralUnits.filter(u => u.is_active !== false);

    for (const u of activeUnits) {
      if (!normBase || areUnitsCompatible(u.symbol, normBase, options)) {
        const displaySymbol = u.symbol === 'kg' ? 'Kg' : (locale === 'hi' && u.symbol_hi ? u.symbol_hi : u.symbol);
        const displayName = locale === 'hi' && u.name_hi ? u.name_hi : u.name;
        const label = `${displaySymbol} (${displayName})`;
        addOption(u.symbol, label, getUnitDimension(u.symbol));
      }
    }
  } else {
    // Fallback: derive from engine dimensions if central master is omitted
    if (baseDim === 'MASS' || !normBase) {
      addOption('kg', locale === 'hi' ? 'Kg (किलोग्राम)' : 'Kg (Kilogram)', 'MASS');
      addOption('g', locale === 'hi' ? 'g (ग्राम)' : 'g (Gram)', 'MASS');
      addOption('mg', locale === 'hi' ? 'mg (मिलीग्राम)' : 'mg (Milligram)', 'MASS');
    }
    if (baseDim === 'VOLUME' || !normBase) {
      addOption('L', locale === 'hi' ? 'L (लीटर)' : 'L (Liter)', 'VOLUME');
      addOption('ml', locale === 'hi' ? 'ml (मिलीलीटर)' : 'ml (Milliliter)', 'VOLUME');
    }
    if (baseDim === 'COUNT' || !normBase) {
      addOption('pcs', locale === 'hi' ? 'pcs (पीस)' : 'pcs (Pieces)', 'COUNT');
    }
  }

  // Explicit verified conversions for item or group
  if (options?.conversions && options.conversions.length > 0) {
    for (const c of options.conversions) {
      if (c.is_verified !== false) {
        if (options.inventoryItemId && c.inventory_item_id === options.inventoryItemId) {
          addOption(c.from_unit, c.from_unit, getUnitDimension(c.from_unit));
          addOption(c.to_unit, c.to_unit, getUnitDimension(c.to_unit));
        } else if (options.ingredientGroupId && c.ingredient_group_id === options.ingredientGroupId) {
          addOption(c.from_unit, c.from_unit, getUnitDimension(c.from_unit));
          addOption(c.to_unit, c.to_unit, getUnitDimension(c.to_unit));
        }
      }
    }
  }

  // Engine special culinary unit: chutki (pinch = 0.36g) for mass-compatible items
  if (baseDim === 'MASS' || (normBase && areUnitsCompatible('chutki', normBase, options))) {
    const chutkiLabel = locale === 'hi' ? 'चुटकी (chutki ~0.36g)' : 'chutki (Pinch ~0.36g)';
    addOption('chutki', chutkiLabel, 'MASS');
  }

  // Packaging units from item metadata
  if (options?.packagingUnits && options.packagingUnits.length > 0) {
    for (const pkg of options.packagingUnits) {
      if (areUnitsCompatible(pkg.packUnit, normBase || 'pcs', options)) {
        addOption(pkg.packUnit, `${pkg.packUnit} (${pkg.packSize} ${normBase || 'base'})`, 'CONTAINER');
      }
    }
  }

  return results;
}


/** Same-dimension measurements only. Containers require an item-specific factor. */
export function standardFactor(from: string, to: string): number | undefined {
  const a = normalizeUnit(from), b = normalizeUnit(to);
  if (a === 'chutki' || b === 'chutki') return undefined;
  for (const factors of [MASS_TO_GRAM, VOLUME_TO_ML, COUNT_TO_PCS]) {
    if (factors[a] && factors[b]) return factors[a] / factors[b];
  }
}

const quantityNumber = new Intl.NumberFormat('en-IN', { maximumSignificantDigits: 15 });
const quantitySymbols: Record<string, [string, string]> = {
  g: ['g', 'ग्रा'], kg: ['kg', 'किग्रा'], t: ['t', 'टन'], ml: ['ml', 'मिली'],
  l: ['L', 'ली'], mg: ['mg', 'मिग्रा'], pcs: ['pcs', 'पीस'],
};

export function formatQuantity(value: number, symbol = '', locale = 'en'): string {
  if (!Number.isFinite(value)) return '—';
  let unit = normalizeUnit(symbol);
  let amount = value;
  const next: Record<string, string> = { mg: 'g', g: 'kg', kg: 't', ml: 'l' };
  while (Math.abs(amount) >= 1000 && next[unit]) {
    amount /= 1000;
    unit = next[unit];
  }
  const label = quantitySymbols[unit]?.[locale === 'hi' ? 1 : 0] ?? symbol;
  return [quantityNumber.format(amount), label].filter(Boolean).join(' ');
}

export function normalizedQuantity(value: number, symbol: string): number {
  return value * (standardFactor(symbol, 'g') ?? standardFactor(symbol, 'ml') ?? 1);
}

export function formatUnitRate(value: number, symbol: string): string {
  return '₹' + quantityNumber.format(value) + (symbol ? '/' + symbol : '');
}

