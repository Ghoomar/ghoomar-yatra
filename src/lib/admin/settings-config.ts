export type AdminSettingsSection =
  | 'expense-categories'
  | 'paytm-pos'
  | 'cash-desk-rules'
  | 'payment-methods'
  | 'cost-rules-targets'
  | 'menu-mapping'
  | 'activity-master'
  | 'inventory-categories'
  | 'locations'
  | 'units'
  | 'vendor-categories'
  | 'hr-hierarchy'
  | 'kitchen-teams'
  | 'rto-codes'
  | 'users'
  | 'roles-permissions'
  | 'audit-log';

export const DEFAULT_ADMIN_SECTION: AdminSettingsSection = 'expense-categories';

export const ADMIN_SECTION_SLUGS: AdminSettingsSection[] = [
  'expense-categories',
  'paytm-pos',
  'cash-desk-rules',
  'payment-methods',
  'cost-rules-targets',
  'menu-mapping',
  'activity-master',
  'inventory-categories',
  'locations',
  'units',
  'vendor-categories',
  'hr-hierarchy',
  'kitchen-teams',
  'rto-codes',
  'users',
  'roles-permissions',
  'audit-log',
];

const LEGACY_TAB_MAP: Record<string, AdminSettingsSection> = {
  menu_master: 'menu-mapping',
  menu: 'menu-mapping',
  masters: 'inventory-categories',
  cost_rules: 'cost-rules-targets',
  costs: 'cost-rules-targets',
  targets: 'cost-rules-targets',
  users: 'users',
  audit: 'audit-log',
};

export function resolveAdminSection(
  sectionParam: string | null | undefined,
  legacyTabParam?: string | null | undefined
): AdminSettingsSection {
  const s = (sectionParam || '').trim().toLowerCase() as AdminSettingsSection;
  if (ADMIN_SECTION_SLUGS.includes(s)) return s;

  const t = (legacyTabParam || '').trim().toLowerCase();
  if (t && LEGACY_TAB_MAP[t]) return LEGACY_TAB_MAP[t];

  return DEFAULT_ADMIN_SECTION;
}

export interface CashDeskRulesInput {
  business_day_rollover_time: string;
  paytm_strict_cutover_date: string;
  cashier_self_expense_limit: number | string;
  cash_variance_tolerance: number | string;
}

export interface CashDeskRulesValidationResult {
  valid: boolean;
  error?: string;
  normalized?: {
    business_day_rollover_time: string;
    paytm_strict_cutover_date: string;
    cashier_self_expense_limit: number;
    cash_variance_tolerance: number;
  };
}

export function validateCashDeskRules(
  input: Partial<CashDeskRulesInput>
): CashDeskRulesValidationResult {
  const rollover = String(input.business_day_rollover_time ?? '').trim();
  const rolloverMatch = rollover.match(/^(\d{2}):(\d{2})$/);
  if (!rolloverMatch) {
    return { valid: false, error: 'Rollover time must be HH:MM (24-hour format, e.g. 02:30).' };
  }
  const hh = Number(rolloverMatch[1]);
  const mm = Number(rolloverMatch[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return { valid: false, error: 'Rollover time hours must be 00–23 and minutes 00–59.' };
  }

  const cutover = String(input.paytm_strict_cutover_date ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cutover)) {
    return { valid: false, error: 'Paytm cutover date must be a valid YYYY-MM-DD date.' };
  }
  const [cy, cm, cd] = cutover.split('-').map(Number);
  const dt = new Date(Date.UTC(cy, cm - 1, cd));
  if (dt.toISOString().slice(0, 10) !== cutover) {
    return { valid: false, error: 'Paytm cutover date is not a valid calendar date.' };
  }

  const limitNum = Number(input.cashier_self_expense_limit);
  if (!Number.isFinite(limitNum) || limitNum < 0) {
    return { valid: false, error: 'Cashier self-expense limit must be 0 or greater.' };
  }

  const tolNum = Number(input.cash_variance_tolerance);
  if (!Number.isFinite(tolNum) || tolNum < 0) {
    return { valid: false, error: 'Cash variance tolerance must be 0 or greater.' };
  }

  return {
    valid: true,
    normalized: {
      business_day_rollover_time: rollover,
      paytm_strict_cutover_date: cutover,
      cashier_self_expense_limit: Math.round(limitNum * 100) / 100,
      cash_variance_tolerance: Math.round(tolNum * 100) / 100,
    },
  };
}

export function formatCalculationMethodLabel(method: string, locale: string): string {
  switch (method) {
    case 'percentage_of_revenue':
      return locale === 'hi' ? 'सेल का %' : '% of Revenue';
    case 'fixed_monthly':
      return locale === 'hi' ? 'मासिक फिक्स' : 'Fixed Monthly';
    case 'meter_based':
      return locale === 'hi' ? 'मीटर के अनुसार' : 'Meter-Based';
    default:
      return method
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
  }
}

export function formatTargetTypeLabel(targetType: string, locale: string): string {
  switch (targetType) {
    case 'daily_weekday':
      return locale === 'hi' ? 'दिन का लक्ष्य' : 'Weekday Target';
    case 'monthly_break_even':
      return locale === 'hi' ? 'मासिक ब्रेक-ईवन' : 'Monthly Break-Even';
    case 'break_even_health_buffer_percent':
      return locale === 'hi' ? 'ब्रेक-ईवन बफर %' : 'Break-Even Buffer %';
    default:
      return targetType
        .replace(/_/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
  }
}
