/**
 * Proper-noun Title-Case normalization for Inventory Items, Brands, Groups, and Aliases.
 * Preserves known uppercase acronyms, lowercase measurement units, non-Latin scripts
 * (e.g. Hindi Devanagari), and natural mid-phrase English connectors.
 */

const UPPERCASE_ACRONYMS = new Set([
  'MDH',
  'LPG',
  'POS',
  'GST',
  'UPPCL',
  'UHT',
  'BBQ',
  'UT',
  'UPI',
  'PAN',
  'IFSC',
  'SKU',
  'PAX',
  'APC',
  'KOT',
  'BOM',
  'F&B',
  'HK',
  'AC',
  'PVC',
  'LED',
  'USB',
  'RTO',
  'RO',
  'UV',
  'CCTV',
  'XL',
  'XXL',
  'MTR',
  'ITC',
  'B2B',
  'MRP',
  'FIFO',
  'WAC',
  'SOP',
  'P&L',
  'MIS',
  'FOC',
  'SS',
  'MS',
  'HSD',
  'WS',
  'LOC',
  'MOX',
  'AT',
]);

const LOWERCASE_UNITS = new Set([
  'g',
  'gm',
  'gms',
  'kg',
  'kgs',
  'mg',
  'ml',
  'ltr',
  'ltrs',
  'pcs',
  'pc',
  'pkt',
  'pkts',
  'btl',
  'btls',
  'mm',
  'cm',
  'in',
  'ft',
  'oz',
  'lb',
  'lbs',
  'nos',
  'doz',
  'dz',
]);

const LOWERCASE_CONNECTORS = new Set([
  'of',
  'and',
  'for',
  'with',
  'in',
  'on',
  'to',
  'by',
  'or',
  'the',
  'a',
  'an',
  'per',
  'from',
  'at',
  'into',
  'x',
]);

const NON_LATIN_RE = /[^\u0000-\u024F]/;

function formatSingleWord(core: string, isPhraseStart: boolean, prevWasNumber: boolean): string {
  if (!core) return core;
  if (NON_LATIN_RE.test(core)) return core;

  // Preserve intentional CamelCase / PascalCase brand names like InkTank, McCain, PayTM
  if (/[a-z][A-Z]/.test(core) && !/^[a-z]/.test(core)) {
    return core;
  }

  const upper = core.toUpperCase();
  if (UPPERCASE_ACRONYMS.has(upper)) {
    return upper;
  }

  const lower = core.toLowerCase();

  // Standalone 'L' / 'l' following a number or unit context -> 'L' (litre)
  if (lower === 'l' && prevWasNumber) {
    return 'L';
  }

  // Measurement units (keep 'in' lowercase only after a number, e.g. '6 in', otherwise connector rule applies)
  if (LOWERCASE_UNITS.has(lower)) {
    if (lower === 'in' && isPhraseStart) return 'In';
    return lower;
  }

  // Numeric + attached unit like '1l', '500g', '750ml', '6"', '7"'
  const numUnitMatch = core.match(/^(\d+(?:\.\d+)?)(mg|gm|gms|g|kg|kgs|ml|ltr|ltrs|l|pcs|pc|pkt|pkts|btl|btls|mm|cm|in|ft|oz|lb|x)$/i);
  if (numUnitMatch) {
    const uLower = numUnitMatch[2].toLowerCase();
    return `${numUnitMatch[1]}${uLower === 'l' ? 'L' : uLower}`;
  }

  // Mid-phrase connectors (unless first word in phrase/segment)
  if (!isPhraseStart && LOWERCASE_CONNECTORS.has(lower)) {
    return lower;
  }

  // Hyphenated tokens (e.g., 'L-fold' -> 'L-Fold', 'non-food' -> 'Non-Food', 'ready-to-eat' -> 'Ready-to-Eat')
  if (core.includes('-') && !/^\d+-\d+$/.test(core)) {
    const parts = core.split('-');
    return parts
      .map((part, idx) => {
        if (!part) return part;
        const pLower = part.toLowerCase();
        const pUpper = part.toUpperCase();
        if (UPPERCASE_ACRONYMS.has(pUpper)) return pUpper;
        if (idx === 0 && pLower === 'l') return 'L';
        if (idx > 0 && LOWERCASE_CONNECTORS.has(pLower)) return pLower;
        return formatSingleWord(part, idx === 0 && isPhraseStart, false);
      })
      .join('-');
  }

  // Standard Proper Noun capitalization
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * Formats an inventory item name, brand name, group name, or alias into clean Title Case
 * while preserving acronyms, measurement units, connectors, and non-Latin scripts.
 */
export function formatProperNoun(input: string | null | undefined): string {
  if (!input) return '';
  const collapsed = String(input).trim().replace(/\s+/g, ' ');
  if (!collapsed) return '';

  const tokens = collapsed.split(' ');
  let prevWasNumber = false;
  let nextIsPhraseStart = true;

  const formatted = tokens.map((rawToken) => {
    // Pure punctuation separators reset phrase start ('—', '-', '/', '&', ':')
    if (/^[—–\-/:&]+$/.test(rawToken)) {
      nextIsPhraseStart = true;
      prevWasNumber = false;
      return rawToken;
    }

    // Separate leading and trailing punctuation (quotes, parens, commas)
    const match = rawToken.match(/^([("'\[{]*)(.+?)([)"'\]}.,:;!?]*)$/);
    if (!match) {
      prevWasNumber = false;
      nextIsPhraseStart = false;
      return rawToken;
    }

    const [, lead, core, tail] = match;
    const isStart = nextIsPhraseStart || lead.includes('(') || lead.includes('"');

    let resultCore: string;
    if (core.includes('/') && !NON_LATIN_RE.test(core)) {
      // Slash-separated compounds e.g. 'Coal/Koyla', 'g/kg'
      resultCore = core
        .split('/')
        .map((seg, i) => formatSingleWord(seg, i === 0 ? isStart : true, false))
        .join('/');
    } else {
      resultCore = formatSingleWord(core, isStart, prevWasNumber);
    }

    prevWasNumber = /^\d+(?:\.\d+)?$/.test(core);
    nextIsPhraseStart = /[/:—–]$/.test(tail);

    return `${lead}${resultCore}${tail}`;
  });

  return formatted.join(' ');
}

export const toProperDisplayCase = formatProperNoun;
