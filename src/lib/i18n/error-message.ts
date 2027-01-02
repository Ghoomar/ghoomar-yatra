export type TranslateFn = (key: string, params?: Record<string, string | number>) => string;

const ERROR_PATTERN_MAP: Array<[RegExp, string]> = [
  [/unauthorized|not authenticated|jwt|session expired/i, 'errors.unauthorized'],
  [/forbidden|insufficient permission|admin permission|permission denied|not allowed/i, 'errors.forbidden'],
  [/not found|does not exist|no rows/i, 'errors.notFound'],
  [/failed to fetch|network\s?error|networkerror|err_network|fetch failed|load failed/i, 'errors.networkError'],
  [/timed out|timeout|aborterror/i, 'errors.timeout'],
  [/duplicate|23505|already exists|unique_/i, 'errors.duplicate'],
  [/conflict|409/i, 'errors.conflict'],
  [/delete_protected|referenced elsewhere|foreign key|23503/i, 'errors.deleteProtected'],
  [/validation|invalid/i, 'errors.validationFailed'],
  [/conversion exceeds (?:stored )?precision|numeric field overflow/i, 'errors.conversionPrecision'],
  [/stock or base unit changed|base unit already changed/i, 'errors.conflict'],
  [/override failed/i, 'errors.overrideFailed'],
];

/**
 * Translates raw backend / network / SQL errors into natural bilingual UI messages
 * so English server strings never bleed into Hindi alerts.
 */
export function localizeErrorMessage(
  errOrMsg: unknown,
  t: TranslateFn,
  fallbackKey = 'errors.generic'
): string {
  const raw =
    errOrMsg instanceof Error
      ? errOrMsg.message
      : typeof errOrMsg === 'string'
      ? errOrMsg
      : '';
  const trimmed = raw.trim();

  if (!trimmed) {
    return t(fallbackKey);
  }

  for (const [pattern, i18nKey] of ERROR_PATTERN_MAP) {
    if (pattern.test(trimmed)) {
      return t(i18nKey);
    }
  }

  // Already contains Devanagari (localized server/domain message)
  if (/[\u0900-\u097F]/.test(trimmed)) {
    return trimmed;
  }

  // Check if fallbackKey exists and return localized message instead of raw English server jargon
  const localizedFallback = t(fallbackKey);
  if (localizedFallback && localizedFallback !== fallbackKey && /[\u0900-\u097F]/.test(localizedFallback)) {
    return localizedFallback;
  }

  return trimmed;
}
