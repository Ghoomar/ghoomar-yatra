export const ACCOUNTING_CLASSIFICATIONS = [
  'Dairy',
  'Mandi',
  'Grocery',
  'Beverages',
  'Ice Cream',
  'Packaging & Disposables',
  'Fuel',
  'Housekeeping',
  'Decor & Events',
  'Administrative',
  'Camel',
  'Others',
] as const;

export type AccountingClassification = (typeof ACCOUNTING_CLASSIFICATIONS)[number];

export type ClassificationBucketKey =
  | 'dairy'
  | 'mandi'
  | 'grocery'
  | 'beverages'
  | 'ice_cream'
  | 'packaging_disposables'
  | 'fuel'
  | 'housekeeping'
  | 'decor_events'
  | 'administrative'
  | 'camel'
  | 'others';

export interface ClassificationMeta {
  value: AccountingClassification;
  bucketKey: ClassificationBucketKey;
  i18nKey: string;
  color: string;
  stroke: string;
  badgeBg: string;
  group: 'food' | 'fb_other' | 'ops' | 'other';
}

export const CLASSIFICATION_META: Record<AccountingClassification, ClassificationMeta> = {
  Dairy: {
    value: 'Dairy',
    bucketKey: 'dairy',
    i18nKey: 'Dairy',
    color: '#d97706',
    stroke: '#b45309',
    badgeBg: 'bg-amber-600',
    group: 'food',
  },
  Mandi: {
    value: 'Mandi',
    bucketKey: 'mandi',
    i18nKey: 'Mandi',
    color: '#16a34a',
    stroke: '#15803d',
    badgeBg: 'bg-green-600',
    group: 'food',
  },
  Grocery: {
    value: 'Grocery',
    bucketKey: 'grocery',
    i18nKey: 'Grocery',
    color: '#ea580c',
    stroke: '#c2410c',
    badgeBg: 'bg-orange-600',
    group: 'food',
  },
  Beverages: {
    value: 'Beverages',
    bucketKey: 'beverages',
    i18nKey: 'Beverages',
    color: '#06b6d4',
    stroke: '#0e7490',
    badgeBg: 'bg-cyan-600',
    group: 'fb_other',
  },
  'Ice Cream': {
    value: 'Ice Cream',
    bucketKey: 'ice_cream',
    i18nKey: 'Ice Cream',
    color: '#ec4899',
    stroke: '#be185d',
    badgeBg: 'bg-pink-500',
    group: 'fb_other',
  },
  'Packaging & Disposables': {
    value: 'Packaging & Disposables',
    bucketKey: 'packaging_disposables',
    i18nKey: 'Packaging & Disposables',
    color: '#6366f1',
    stroke: '#4338ca',
    badgeBg: 'bg-indigo-500',
    group: 'ops',
  },
  Fuel: {
    value: 'Fuel',
    bucketKey: 'fuel',
    i18nKey: 'Fuel',
    color: '#dc2626',
    stroke: '#b91c1c',
    badgeBg: 'bg-red-600',
    group: 'ops',
  },
  Housekeeping: {
    value: 'Housekeeping',
    bucketKey: 'housekeeping',
    i18nKey: 'Housekeeping',
    color: '#0284c7',
    stroke: '#0369a1',
    badgeBg: 'bg-sky-600',
    group: 'ops',
  },
  'Decor & Events': {
    value: 'Decor & Events',
    bucketKey: 'decor_events',
    i18nKey: 'Decor & Events',
    color: '#a855f7',
    stroke: '#7e22ce',
    badgeBg: 'bg-purple-500',
    group: 'ops',
  },
  Administrative: {
    value: 'Administrative',
    bucketKey: 'administrative',
    i18nKey: 'Administrative',
    color: '#64748b',
    stroke: '#475569',
    badgeBg: 'bg-slate-500',
    group: 'other',
  },
  Camel: {
    value: 'Camel',
    bucketKey: 'camel',
    i18nKey: 'Camel',
    color: '#92400e',
    stroke: '#78350f',
    badgeBg: 'bg-amber-800',
    group: 'other',
  },
  Others: {
    value: 'Others',
    bucketKey: 'others',
    i18nKey: 'Others',
    color: '#8b5cf6',
    stroke: '#6d28d9',
    badgeBg: 'bg-violet-500',
    group: 'other',
  },
};

const CANONICAL_LOOKUP = new Map<string, AccountingClassification>(
  ACCOUNTING_CLASSIFICATIONS.map((c) => [c.toLowerCase(), c])
);

const LEGACY_ALIASES: Record<string, AccountingClassification> = {
  gas: 'Fuel',
  koyla: 'Fuel',
  lpg: 'Fuel',
  coal: 'Fuel',
  diesel: 'Fuel',
  petrol: 'Fuel',
  'mineral water': 'Beverages',
  water: 'Beverages',
  other: 'Others',
  others: 'Others',
  packaging: 'Packaging & Disposables',
  disposables: 'Packaging & Disposables',
  'packaging & disposables': 'Packaging & Disposables',
  'ice cream': 'Ice Cream',
  'decor & events': 'Decor & Events',
  decor: 'Decor & Events',
  stationery: 'Administrative',
  admin: 'Administrative',
  administrative: 'Administrative',
  camel: 'Camel',
};

/**
 * Defensively normalizes any current or legacy accounting classification label
 * into one of the 12 canonical MIS classifications.
 */
export function normalizeClassification(
  raw: string | null | undefined
): AccountingClassification {
  const key = String(raw ?? '').trim().toLowerCase();
  if (!key) return 'Others';
  return CANONICAL_LOOKUP.get(key) ?? LEGACY_ALIASES[key] ?? 'Others';
}

export function classificationToBucketKey(
  raw: string | null | undefined
): ClassificationBucketKey {
  return CLASSIFICATION_META[normalizeClassification(raw)].bucketKey;
}

export function getClassificationLabel(
  raw: string | null | undefined,
  t: (key: string, params?: Record<string, string | number>) => string
): string {
  const cls = normalizeClassification(raw);
  return t(`inventory.modal.classifications.${cls}`) || cls;
}

export function isValidAccountingClassification(
  raw: string | null | undefined
): raw is AccountingClassification {
  if (!raw) return false;
  return ACCOUNTING_CLASSIFICATIONS.includes(raw as AccountingClassification);
}
