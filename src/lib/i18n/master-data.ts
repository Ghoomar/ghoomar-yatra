import { Locale } from '@/locales';
import { suggestHindiName } from '@/lib/i18n/suggest-hindi';

/**
 * Helper to retrieve localized names from controlled bilingual master data tables.
 * Safe fallback: if Hindi name is not yet specified, gracefully returns English name.
 */

export interface BilingualNamedEntity {
  name?: string | null;
  name_hi?: string | null;
}

export interface BilingualUnitEntity {
  symbol?: string | null;
  symbol_hi?: string | null;
  name?: string | null;
  name_hi?: string | null;
}

/**
 * Curated short Petpooja biller / captain / server alias map so names like
 * "Ajay (Ajay)", "Aakil", "Devi", "Nihaar", "Nirakh" resolve naturally in Hindi
 * even when POS uses a nickname or truncated first name.
 */
const POS_PERSON_ALIAS_HI: Record<string, string> = {
  aakil: 'आकिल',
  akil: 'आकिल',
  ajay: 'अजय',
  amit: 'अमित',
  'ankit singh': 'अंकित सिंह',
  ankit: 'अंकित',
  devi: 'देवी',
  ishwar: 'ईश्वर',
  jay: 'जय',
  jeevan: 'जीवन',
  mukesh: 'मुकेश',
  nihaar: 'निहार',
  nirakh: 'निरख',
  raju: 'राजू',
  shubham: 'शुभम',
  vivek: 'विवेक',
  yogesh: 'योगेश',
};

export function stripDuplicateParenAlias(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(.+?)\s*\((.+?)\)\s*$/);
  if (match && match[1].trim().toLowerCase() === match[2].trim().toLowerCase()) {
    return match[1].trim();
  }
  return trimmed;
}

export function buildPersonHindiLookup(
  employees: Array<{ name?: string | null; full_name?: string | null; name_hi?: string | null }>
): Map<string, string> {
  const map = new Map<string, string>();
  for (const e of employees) {
    const en = String(e.name || e.full_name || '').trim();
    const hi = String(e.name_hi || '').trim();
    if (!en || !hi) continue;
    const key = en.toLowerCase().replace(/\s+/g, ' ');
    if (!map.has(key)) map.set(key, hi);
    const cleaned = key.replace(/\s*\([^)]*\)\s*$/g, '').trim();
    if (cleaned && !map.has(cleaned)) map.set(cleaned, hi);
  }
  return map;
}

export function resolveLocalizedPersonName(
  rawName: string | null | undefined,
  locale: Locale = 'en',
  lookup?: Map<string, string>
): string {
  if (!rawName) return '';
  const cleaned = stripDuplicateParenAlias(rawName);
  if (locale !== 'hi') return rawName;
  if (/[\u0900-\u097F]/.test(cleaned)) return cleaned;

  const key = cleaned.toLowerCase().replace(/\s+/g, ' ');
  if (lookup?.has(key)) return lookup.get(key)!;
  if (POS_PERSON_ALIAS_HI[key]) return POS_PERSON_ALIAS_HI[key];

  // Try matching stripped base name without role suffix
  const baseKey = key.replace(/\s*\([^)]*\)\s*$/g, '').trim();
  if (lookup?.has(baseKey)) return lookup.get(baseKey)!;
  if (POS_PERSON_ALIAS_HI[baseKey]) return POS_PERSON_ALIAS_HI[baseKey];

  const suggested = suggestHindiName(cleaned, 'person').suggestion;
  return suggested && /[\u0900-\u097F]/.test(suggested) ? suggested : cleaned;
}

export function getLocalizedMasterName(
  entity: BilingualNamedEntity | BilingualNamedEntity[] | null | undefined,
  locale: Locale = 'en'
): string {
  if (!entity) return '';
  const target = Array.isArray(entity) ? entity[0] : entity;
  if (!target) return '';
  if (locale === 'hi' && target.name_hi && target.name_hi.trim() !== '') {
    return target.name_hi;
  }
  return target.name || '';
}

export function getLocalizedMasterSymbol(
  unit: BilingualUnitEntity | BilingualUnitEntity[] | null | undefined,
  locale: Locale = 'en'
): string {
  if (!unit) return '';
  const target = Array.isArray(unit) ? unit[0] : unit;
  if (!target) return '';
  if (locale === 'hi' && target.symbol_hi && target.symbol_hi.trim() !== '') {
    return target.symbol_hi;
  }
  return target.symbol || '';
}
