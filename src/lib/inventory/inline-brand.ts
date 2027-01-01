import { formatProperNoun } from '@/lib/text/title-case';

const BRAND_ACRONYMS = new Set(['MDH', 'ITC', 'MTR', 'DS', 'HP', 'LG', 'RO', 'UV', 'SS', 'MS', 'LPG', 'PVC', 'LED', 'USB', 'UHT', 'BBQ', 'UT']);

/**
 * Normalizes a brand name entered inside Month-End Stock Count while preserving:
 * - exact casing when selected directly from autocomplete
 * - short ALL-CAPS acronyms (MDH, ITC, MTR, DS, etc.)
 * - 'Loose' and 'Generic' canonical labels
 */
export function normalizeInlineBrandName(
  raw: string,
  options?: { preserveExact?: boolean; existingBrands?: string[] }
): string {
  const collapsed = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!collapsed) return '';

  const lower = collapsed.toLowerCase();
  if (lower === 'loose') return 'Loose';
  if (lower === 'generic') return 'Generic';

  // Exact autocomplete match preserves canonical casing verbatim
  if (options?.preserveExact) {
    return collapsed;
  }
  if (options?.existingBrands?.length) {
    const matched = options.existingBrands.find((b) => b.trim().toLowerCase() === lower);
    if (matched) return matched.trim();
  }

  // Format each word via formatProperNoun, preserving short uppercase brand acronyms (e.g. DS)
  return formatProperNoun(collapsed)
    .split(' ')
    .map((tok) => {
      const m = tok.match(/^([("'\[{]*)(.+?)([)"'\]}.,:;!?]*)$/);
      if (!m) return tok;
      const [, lead, core, tail] = m;
      if (BRAND_ACRONYMS.has(core.toUpperCase())) {
        return `${lead}${core.toUpperCase()}${tail}`;
      }
      return tok;
    })
    .join(' ');
}

export function isGenericOrEmptyBrand(brandName: string | null | undefined): boolean {
  const trimmed = String(brandName || '').trim().toLowerCase();
  return !trimmed || trimmed === 'generic' || trimmed === 'सामान्य';
}
