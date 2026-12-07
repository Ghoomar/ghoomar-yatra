export interface SearchableInventoryItem {
  id: string;
  item_code?: string;
  name: string;
  name_hi?: string | null;
  group_id?: string | null;
  brand_name?: string | null;
  variant_name?: string | null;
  search_family?: string | null;
  [key: string]: any;
}

export interface LogicalIngredientGroup {
  id: string;
  group_code: string;
  name: string;
  name_hi?: string | null;
  category_id?: string | null;
  inventory_class: string;
  base_unit_id: string;
  base_unit?: { symbol: string; symbol_hi?: string | null; name: string; name_hi?: string | null };
  category?: { id: string; name: string; name_hi?: string | null; inventory_class: string };
  abc_risk?: string | null;
  search_family?: string | null;
  is_active?: boolean;
  variants?: SearchableInventoryItem[];
  [key: string]: any;
}

export const CHILLI_SPELLING_TOKENS = new Set(['chilli', 'chili', 'chilly', 'chily']);
export const CHILLI_FAMILY_TOKENS = CHILLI_SPELLING_TOKENS;
export const CANONICAL_CHILLI_TOKEN = '__chilli_family__';

export const MIRCH_FAMILY_TOKENS = new Set(['mirch', 'mirchi', 'मिर्च', 'मिर्ची']);
export const CANONICAL_MIRCH_TOKEN = '__mirch_family__';

export const TOMATO_FAMILY_TOKENS = new Set(['tomato', 'tomatoes', 'tamatar', 'टमाटर']);
export const CANONICAL_TOMATO_TOKEN = '__tomato_family__';

/**
 * Normalizes query tokens, keeping English chilli spelling variants decoupled from Hindi mirch/mirchi
 * so searching "mirch" never pulls unrelated English burger patties/sauces, while preserving spelling tolerance.
 */
export function normalizeSearchTokens(query: string): string[] {
  const q = query?.trim().toLowerCase();
  if (!q) return [];

  const rawTokens = q.split(/\s+/).filter(Boolean);
  return rawTokens.map((token) => {
    if (CHILLI_SPELLING_TOKENS.has(token)) {
      return CANONICAL_CHILLI_TOKEN;
    }
    if (MIRCH_FAMILY_TOKENS.has(token)) {
      return CANONICAL_MIRCH_TOKEN;
    }
    if (TOMATO_FAMILY_TOKENS.has(token)) {
      return CANONICAL_TOMATO_TOKEN;
    }
    return token;
  });
}

/**
 * Generates composite searchable text for an item, enriching it with controlled family tokens
 * without conflating Hindi "mirch" searches with English "Chilli" prepared items.
 */
export function buildSearchableText(
  item: { name: string; name_hi?: string | null; item_code?: string; search_family?: string | null },
  aliases: string[] = []
): string {
  const aliasesJoined = aliases.join(' ');
  const rawSearchable = `${item.name || ''} ${item.name_hi || ''} ${item.item_code || ''} ${aliasesJoined}`.toLowerCase();

  let enriched = rawSearchable;

  const isChilliSpelling =
    item.search_family === 'chilli' ||
    Array.from(CHILLI_SPELLING_TOKENS).some((t) => rawSearchable.includes(t));

  if (isChilliSpelling) {
    enriched = `${enriched} ${CANONICAL_CHILLI_TOKEN}`;
  }

  const isMirchMatch = Array.from(MIRCH_FAMILY_TOKENS).some((t) => rawSearchable.includes(t));
  if (isMirchMatch) {
    enriched = `${enriched} ${CANONICAL_MIRCH_TOKEN}`;
  }

  const isTomatoFamily =
    item.search_family === 'tomato' ||
    TOMATO_FAMILY_TOKENS.has(rawSearchable.trim()) ||
    Array.from(TOMATO_FAMILY_TOKENS).some((t) => rawSearchable.includes(t));

  if (isTomatoFamily) {
    enriched = `${enriched} ${CANONICAL_TOMATO_TOKEN}`;
  }

  return enriched;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scoreSearchMatch(
  rawQuery: string,
  canonicalNames: Array<string | null | undefined>,
  aliases: string[],
  searchTokens: string[]
): number {
  const qLower = rawQuery.trim().toLowerCase();
  if (!qLower) return 0;

  const rawTokens = qLower.split(/\s+/).filter(Boolean);
  const wholePhraseRe = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(qLower)}(?:$|[^\\p{L}\\p{N}])`, 'u');

  let bestScore = 0;

  for (const name of canonicalNames) {
    if (!name) continue;
    const lower = name.trim().toLowerCase();
    if (!lower) continue;
    if (lower === qLower) bestScore = Math.max(bestScore, 1000);
    else if (lower.startsWith(qLower)) bestScore = Math.max(bestScore, 800);
    else if (wholePhraseRe.test(lower)) bestScore = Math.max(bestScore, 550);
    else if (rawTokens.every((t) => lower.includes(t))) bestScore = Math.max(bestScore, 320);
  }

  for (const alias of aliases) {
    if (!alias) continue;
    const lower = alias.trim().toLowerCase();
    if (!lower) continue;
    if (lower === qLower) bestScore = Math.max(bestScore, 900);
    else if (lower.startsWith(qLower)) bestScore = Math.max(bestScore, 700);
    else if (wholePhraseRe.test(lower)) bestScore = Math.max(bestScore, 450);
    else if (rawTokens.every((t) => lower.includes(t))) bestScore = Math.max(bestScore, 240);
  }

  // Family/token partial bonus so exact token matches still outrank distant substrings
  if (bestScore === 0 && searchTokens.length > 0) {
    bestScore = 50;
  }

  return bestScore;
}

/**
 * Shared multi-lingual, alias-aware, ranked inventory search utility.
 * Inherits group-level aliases via `group_id` and deduplicates results strictly by item id.
 */
export function filterInventoryItems<T extends SearchableInventoryItem>(
  items: T[],
  query: string,
  aliasesMap: Record<string, string[]> = {}
): T[] {
  const q = query?.trim();
  if (!q) return items;

  const tokens = normalizeSearchTokens(q);
  if (tokens.length === 0) return items;

  const seenIds = new Set<string>();
  const scoredMatches: Array<{ item: T; score: number }> = [];

  for (const it of items) {
    const idKey = it.id || (it as any).item_id;
    if (idKey && seenIds.has(idKey)) continue;

    const itemAliases = idKey ? aliasesMap[idKey] || [] : [];
    const groupAliases = it.group_id ? aliasesMap[it.group_id] || [] : [];
    const combinedAliases = Array.from(new Set([...itemAliases, ...groupAliases]));

    const searchable = buildSearchableText(it, combinedAliases);

    const isMatch = tokens.every((token) => searchable.includes(token));
    if (isMatch) {
      if (idKey) seenIds.add(idKey);
      const score = scoreSearchMatch(
        q,
        [it.name, it.name_hi, it.item_code],
        combinedAliases,
        tokens
      );
      scoredMatches.push({ item: it, score });
    }
  }

  scoredMatches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (a.item.name || '').localeCompare(b.item.name || '');
  });

  return scoredMatches.map((m) => m.item);
}

/**
 * Filters and ranks Logical Ingredient Groups based on query and aliases (group + variant level).
 */
export function filterLogicalIngredientGroups<T extends LogicalIngredientGroup>(
  groups: T[],
  query: string,
  aliasesMap: Record<string, string[]> = {}
): T[] {
  const q = query?.trim();
  if (!q) return groups;

  const tokens = normalizeSearchTokens(q);
  if (tokens.length === 0) return groups;

  const seenIds = new Set<string>();
  const scoredMatches: Array<{ grp: T; score: number }> = [];

  for (const grp of groups) {
    if (seenIds.has(grp.id)) continue;

    // Collect aliases for group and all its variants
    const groupAliases = aliasesMap[grp.id] || [];
    const variantAliases = (grp.variants || []).flatMap((v) => aliasesMap[v.id] || []);
    const variantNames = (grp.variants || []).map((v) => `${v.name} ${v.name_hi || ''} ${v.brand_name || ''} ${v.variant_name || ''} ${v.item_code || ''}`).join(' ');

    const allAliases = Array.from(new Set([...groupAliases, ...variantAliases]));
    const compositeGroup = {
      name: `${grp.name} ${variantNames}`,
      name_hi: grp.name_hi,
      item_code: grp.group_code,
      search_family: grp.search_family,
    };

    const searchable = buildSearchableText(compositeGroup, allAliases);

    const isMatch = tokens.every((token) => searchable.includes(token));
    if (isMatch) {
      seenIds.add(grp.id);
      const variantLabelStrings = (grp.variants || []).flatMap((v) => [v.name, v.name_hi, v.item_code]);
      const score = scoreSearchMatch(
        q,
        [grp.name, grp.name_hi, grp.group_code, ...variantLabelStrings],
        allAliases,
        tokens
      );
      scoredMatches.push({ grp, score });
    }
  }

  scoredMatches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (a.grp.name || '').localeCompare(b.grp.name || '');
  });

  return scoredMatches.map((m) => m.grp);
}

/**
 * Returns a composite searchable string for an item and its aliases (including group aliases)
 * used by SearchableSelect components.
 */
export function getSearchableItemText(
  item: SearchableInventoryItem,
  aliasesMap: Record<string, string[]> = {}
): string {
  const idKey = item.id || (item as any).item_id;
  const itAliases = idKey ? aliasesMap[idKey] || [] : [];
  const groupAliases = item.group_id ? aliasesMap[item.group_id] || [] : [];
  const combinedAliases = Array.from(new Set([...itAliases, ...groupAliases]));
  return buildSearchableText(item, [...combinedAliases, item.brand_name || '', item.variant_name || '', item.group_name || '']);
}
