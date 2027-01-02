import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { normalizeSearchTokens } from '@/lib/inventory/search';
import { formatProperNoun } from '@/lib/text/title-case';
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

const GENERIC_BRANDS = new Set(['generic', 'सामान्य', 'standard', 'none', '']);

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
  const formattedCanonical = formatProperNoun(canonicalName);
  const brandLabel = rawBrand && (!isGenericBrand || options?.includeGenericBrand) ? formatProperNoun(rawBrand) : null;

  let variantLabel: string | null = null;
  if (rawVariant) {
    const vLower = rawVariant.toLowerCase();
    if (
      vLower !== formattedCanonical.toLowerCase() &&
      vLower !== rawName.toLowerCase() &&
      vLower !== rawBrand.toLowerCase() &&
      !GENERIC_BRANDS.has(vLower)
    ) {
      variantLabel = formatProperNoun(rawVariant);
    }
  }

  const subtitle = [includeCode ? sku : null, brandLabel, variantLabel]
    .filter(Boolean)
    .join(' · ');

  return {
    canonicalName: formattedCanonical,
    brandLabel,
    variantLabel,
    sku,
    subtitle,
  };
}

export interface AliasMatchResult {
  matchedAliases: string[];
  primaryMatchedAlias: string | null;
  aliasOnlyMatch: boolean;
}

const GENERIC_BARE_ALIAS_TOKENS = new Set([
  'chilli', 'chili', 'chilly', 'chily', 'mirch', 'mirchi', 'मिर्च', 'मिर्ची',
  'tomato', 'tamatar', 'टमाटर',
  'patta', 'पत्ता', 'gobhi', 'गोभी',
]);

function normalizeAliasSpelling(text: string): string {
  return text
    .toLowerCase()
    .replace(/\b(chilly|chily|chili)\b/g, 'chilli');
}

function isBareGenericAlias(alias: string): boolean {
  const trimmed = alias.trim().toLowerCase();
  if (!trimmed || trimmed.length <= 1) return true;
  const words = trimmed.split(/\s+/).filter(Boolean);
  return words.length === 1 && GENERIC_BARE_ALIAS_TOKENS.has(words[0]);
}

/**
 * Finds descriptive aliases matching the search query for an item or logical group (including its variants).
 * Excludes bare generic tokens (e.g. "chilly", "mirch") and canonical duplicates, and marks `aliasOnlyMatch = true`
 * when the canonical name alone does not match the search tokens.
 */
export function findMatchedAliases(
  target: {
    id?: string;
    item_id?: string;
    group_id?: string | null;
    name?: string | null;
    name_hi?: string | null;
    item_code?: string | null;
    variants?: Array<{ id: string; name?: string | null; name_hi?: string | null; item_code?: string | null; brand_name?: string | null }>;
  },
  query: string,
  aliasesMap: Record<string, string[]> = {}
): AliasMatchResult {
  const q = query.trim();
  if (!q) return { matchedAliases: [], primaryMatchedAlias: null, aliasOnlyMatch: false };

  const rawTokens = q.toLowerCase().split(/\s+/).filter(Boolean);
  const normQuery = normalizeAliasSpelling(q);
  const normSpellingTokens = normQuery.split(/\s+/).filter(Boolean);
  const normTokens = normalizeSearchTokens(q);
  if (rawTokens.length === 0) return { matchedAliases: [], primaryMatchedAlias: null, aliasOnlyMatch: false };

  const canonicalExactNames = new Set(
    [
      target.name,
      target.name_hi,
      ...(target.variants || []).flatMap((v) => [v.name, v.name_hi]),
    ]
      .filter((s): s is string => Boolean(s && s.trim()))
      .map((s) => s.trim().toLowerCase())
  );

  const idKey = target.id || target.item_id;
  const candidateAliases = new Set<string>();
  const addAliases = (list?: string[]) => {
    if (!list) return;
    for (const a of list) {
      const trimmed = a?.trim();
      if (!trimmed) continue;
      if (isBareGenericAlias(trimmed)) continue;
      if (canonicalExactNames.has(trimmed.toLowerCase())) continue;
      candidateAliases.add(trimmed);
    }
  };

  if (idKey) addAliases(aliasesMap[idKey]);
  if (target.group_id) addAliases(aliasesMap[target.group_id]);
  if (target.variants) {
    for (const v of target.variants) {
      addAliases(aliasesMap[v.id]);
    }
  }

  const scoredAliases: Array<{ alias: string; score: number }> = [];
  for (const alias of candidateAliases) {
    const lower = alias.toLowerCase();
    const normAlias = normalizeAliasSpelling(alias);

    const hasAllRaw = rawTokens.every((tok) => lower.includes(tok));
    const hasSomeRaw = rawTokens.some((tok) => lower.includes(tok));
    const hasAllNorm = normSpellingTokens.every((tok) => normAlias.includes(tok));
    const hasSomeNorm = normSpellingTokens.some((tok) => normAlias.includes(tok));

    if (!hasSomeRaw && !hasSomeNorm) continue;

    let score = 0;
    if (lower.includes(q.toLowerCase())) score += 80;
    else if (normAlias.includes(normQuery)) score += 65;
    if (hasAllRaw) score += 60;
    else if (hasAllNorm) score += 45;
    if (/\s/.test(alias)) score += 25;
    if (lower.startsWith(rawTokens[0])) score += 15;
    if (/\b(?:ph|bh|kh|gh|th|dh|chh)/i.test(lower)) score += 2;
    score -= Math.min(alias.length, 60) * 0.1;

    scoredAliases.push({ alias, score });
  }

  scoredAliases.sort((a, b) => b.score - a.score || a.alias.length - b.alias.length);
  const matchedAliases = scoredAliases.map((s) => s.alias);

  const canonicalText = [
    target.name || '',
    target.name_hi || '',
    target.item_code || '',
    ...(target.variants || []).map((v) => `${v.name || ''} ${v.name_hi || ''} ${v.item_code || ''} ${v.brand_name || ''}`),
  ]
    .join(' ')
    .toLowerCase();

  const normCanonicalText = normalizeAliasSpelling(canonicalText);
  const nonFamilyNormTokens = normTokens.filter((tok) => !tok.startsWith('__'));
  const canonicalMatchesAll =
    (normSpellingTokens.length > 0 && normSpellingTokens.every((tok) => normCanonicalText.includes(tok))) ||
    (nonFamilyNormTokens.length > 0 && nonFamilyNormTokens.every((tok) => canonicalText.includes(tok)));

  const primaryMatchedAlias = matchedAliases.length > 0 ? matchedAliases[0] : null;

  return {
    matchedAliases,
    primaryMatchedAlias,
    aliasOnlyMatch: Boolean(primaryMatchedAlias) && !canonicalMatchesAll,
  };
}

export interface ResolvedSearchDisplay {
  primaryName: string;
  canonicalSubtitle: string | null;
  secondaryAliases: string[];
  isAliasPromoted: boolean;
  aliasMatch: AliasMatchResult;
}

export function resolveInventorySearchDisplay(
  target: {
    id?: string;
    item_id?: string;
    group_id?: string | null;
    name?: string | null;
    name_hi?: string | null;
    item_code?: string | null;
    variants?: Array<{ id: string; name?: string | null; name_hi?: string | null; item_code?: string | null; brand_name?: string | null }>;
  },
  canonicalDisplayName: string,
  query: string,
  aliasesMap: Record<string, string[]> = {}
): ResolvedSearchDisplay {
  const aliasMatch = findMatchedAliases(target, query, aliasesMap);
  const promoteAlias = Boolean(aliasMatch.aliasOnlyMatch && aliasMatch.primaryMatchedAlias);
  const safeCanonical = formatProperNoun(canonicalDisplayName);

  if (promoteAlias && aliasMatch.primaryMatchedAlias) {
    return {
      primaryName: formatProperNoun(aliasMatch.primaryMatchedAlias),
      canonicalSubtitle: safeCanonical,
      secondaryAliases: aliasMatch.matchedAliases.slice(1, 3).map((a) => formatProperNoun(a)),
      isAliasPromoted: true,
      aliasMatch,
    };
  }

  return {
    primaryName: safeCanonical,
    canonicalSubtitle: null,
    secondaryAliases: aliasMatch.aliasOnlyMatch ? aliasMatch.matchedAliases.slice(0, 2).map((a) => formatProperNoun(a)) : [],
    isAliasPromoted: false,
    aliasMatch,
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
  const rawTokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  const expanded = new Set<string>(rawTokens);
  for (const tok of rawTokens) {
    if (tok === 'chilly' || tok === 'chily' || tok === 'chili' || tok === 'chilli') {
      expanded.add('chilli');
      expanded.add('chili');
      expanded.add('chilly');
      expanded.add('chily');
    }
  }
  const tokens = Array.from(expanded);
  if (!text || tokens.length === 0) return [{ text, highlight: false }];

  const escaped = tokens
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const parts = text.split(regex);

  return parts
    .filter((p) => p.length > 0)
    .map((part) => ({
      text: part,
      highlight: tokens.some((tok) => part.toLowerCase() === tok),
    }));
}
