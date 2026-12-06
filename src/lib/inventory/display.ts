import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { normalizeSearchTokens } from '@/lib/inventory/search';
import type { Locale } from '@/locales';

export interface InventoryDisplayInput {
  id?: string;
  item_id?: string;
  name?: string | null;
  name_hi?: string | null;
  item_code?: string | null;
  sku?: string | null;
  brand_name?: string | null;
  brand_name_snapshot?: string | null;
  variant_name?: string | null;
}

export interface FormattedInventoryItemDisplay {
  canonicalName: string;
  brandLabel: string | null;
  variantLabel: string | null;
  sku: string | null;
  subtitle: string;
}

const GENERIC_BRANDS = new Set(['generic', 'सामान्य', 'standard', 'loose', 'none', '']);

/**
 * Separates Canonical Inventory Item Name, Brand, and Variant cleanly.
 * Never duplicates brand or item name in subtitles and strips redundant " — Brand" suffixes
 * from canonical names so items display consistently across Purchases, Inventory, Pickers, and Reports.
 */
export function formatInventoryItemDisplay(
  item: InventoryDisplayInput | null | undefined,
  options?: { locale?: Locale; includeCode?: boolean; includeGenericBrand?: boolean }
): FormattedInventoryItemDisplay {
  if (!item) {
    return { canonicalName: '', brandLabel: null, variantLabel: null, sku: null, subtitle: '' };
  }

  const locale = options?.locale ?? 'en';
  const includeCode = options?.includeCode !== false;
  const rawName = (getLocalizedMasterName(item as any, locale) || item.name || '').trim();
  const rawBrand = (item.brand_name_snapshot || item.brand_name || '').trim();
  const rawVariant = (item.variant_name || '').trim();
  const sku = (item.item_code || item.sku || '').trim() || null;

  let canonicalName = rawName;
  if (rawBrand) {
    const escaped = rawBrand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const suffixPattern = new RegExp(`\\s*[—–-]\\s*${escaped}$`, 'i');
    const stripped = canonicalName.replace(suffixPattern, '').trim();
    if (stripped) {
      canonicalName = stripped;
    }
  }

  const isGenericBrand = GENERIC_BRANDS.has(rawBrand.toLowerCase());
  const brandLabel = rawBrand && (!isGenericBrand || options?.includeGenericBrand) ? rawBrand : null;

  let variantLabel: string | null = null;
  if (rawVariant) {
    const vLower = rawVariant.toLowerCase();
    if (
      vLower !== canonicalName.toLowerCase() &&
      vLower !== rawName.toLowerCase() &&
      vLower !== rawBrand.toLowerCase() &&
      !GENERIC_BRANDS.has(vLower)
    ) {
      variantLabel = rawVariant;
    }
  }

  const subtitle = [includeCode ? sku : null, brandLabel, variantLabel]
    .filter(Boolean)
    .join(' · ');

  return {
    canonicalName,
    brandLabel,
    variantLabel,
    sku,
    subtitle,
  };
}

export interface AliasMatchResult {
  matchedAliases: string[];
  aliasOnlyMatch: boolean;
}

/**
 * Finds aliases matching the search query for an item or logical group (including its variants).
 * Marks `aliasOnlyMatch = true` when the canonical name alone does not match all search tokens.
 */
export function findMatchedAliases(
  target: {
    id?: string;
    item_id?: string;
    name?: string | null;
    name_hi?: string | null;
    item_code?: string | null;
    variants?: Array<{ id: string; name?: string | null; name_hi?: string | null; item_code?: string | null; brand_name?: string | null }>;
  },
  query: string,
  aliasesMap: Record<string, string[]> = {}
): AliasMatchResult {
  const q = query.trim();
  if (!q) return { matchedAliases: [], aliasOnlyMatch: false };

  const rawTokens = q.toLowerCase().split(/\s+/).filter(Boolean);
  const normTokens = normalizeSearchTokens(q);
  if (rawTokens.length === 0) return { matchedAliases: [], aliasOnlyMatch: false };

  const idKey = target.id || target.item_id;
  const candidateAliases = new Set<string>();
  if (idKey && aliasesMap[idKey]) {
    for (const a of aliasesMap[idKey]) {
      if (a && a.trim()) candidateAliases.add(a.trim());
    }
  }
  if (target.variants) {
    for (const v of target.variants) {
      for (const a of aliasesMap[v.id] || []) {
        if (a && a.trim()) candidateAliases.add(a.trim());
      }
    }
  }

  const matchedAliases = Array.from(candidateAliases).filter((alias) => {
    const lower = alias.toLowerCase();
    return rawTokens.some((tok) => lower.includes(tok));
  });

  const canonicalText = [
    target.name || '',
    target.name_hi || '',
    target.item_code || '',
    ...(target.variants || []).map((v) => `${v.name || ''} ${v.name_hi || ''} ${v.item_code || ''} ${v.brand_name || ''}`),
  ]
    .join(' ')
    .toLowerCase();

  const canonicalMatchesAll = normTokens.every((tok) => !tok.startsWith('__') && canonicalText.includes(tok));

  return {
    matchedAliases,
    aliasOnlyMatch: matchedAliases.length > 0 && !canonicalMatchesAll,
  };
}

export interface HighlightSegment {
  text: string;
  highlight: boolean;
}

/**
 * Splits text into highlighted / normal segments for safe React rendering (no innerHTML).
 */
export function highlightMatchSegments(text: string, query: string): HighlightSegment[] {
  const tokens = Array.from(
    new Set(
      query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 2)
    )
  );
  if (!text || tokens.length === 0) return [{ text, highlight: false }];

  const escaped = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const parts = text.split(regex);

  return parts
    .filter((p) => p.length > 0)
    .map((part) => ({
      text: part,
      highlight: tokens.some((tok) => part.toLowerCase() === tok),
    }));
}
