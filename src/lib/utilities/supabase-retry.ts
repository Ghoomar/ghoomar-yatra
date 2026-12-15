import { localizeErrorMessage } from '@/lib/i18n/error-message';

export type UtilityTranslateFn = (
  key: string,
  params?: Record<string, string | number>
) => string;

export interface UtilityMessage {
  type: 'success' | 'error' | 'warning' | 'info';
  text: string;
}

export type SetUtilityMessage = (
  msg:
    | UtilityMessage
    | null
    | ((prev: UtilityMessage | null) => UtilityMessage | null)
) => void;

const TRANSIENT_FETCH_RE =
  /failed to fetch|fetch failed|load failed|network\s?error|networkerror|err_network|econnreset|etimedout/i;

function extractErrorText(err: unknown): string {
  if (!err) return '';
  if (typeof err === 'string') return err;
  if (err instanceof Error) return `${err.name} ${err.message}`;
  if (typeof err === 'object') {
    const obj = err as { message?: unknown; details?: unknown; hint?: unknown };
    return [obj.message, obj.details, obj.hint]
      .filter((v) => v !== undefined && v !== null)
      .map(String)
      .join(' ');
  }
  return String(err);
}

/**
 * Returns true when an error (thrown Error or PostgREST { error } payload)
 * represents a transient client-side network/fetch failure.
 */
export function isTransientFetchError(err: unknown): boolean {
  return TRANSIENT_FETCH_RE.test(extractErrorText(err));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Retries idempotent read queries once when browser/PostgREST hits a transient
 * TypeError: Failed to fetch network blip. Never masks persistent errors.
 */
export async function withTransientRetry<T extends { error?: unknown }>(
  operation: () => PromiseLike<T> | Promise<T>,
  options?: { maxRetries?: number; delayMs?: number }
): Promise<T> {
  const maxRetries = options?.maxRetries ?? 1;
  const delayMs = options?.delayMs ?? 250;

  let attempt = 0;
  while (true) {
    try {
      const result = await operation();
      if (result && result.error && isTransientFetchError(result.error) && attempt < maxRetries) {
        attempt += 1;
        await sleep(delayMs * attempt);
        continue;
      }
      return result;
    } catch (err) {
      if (isTransientFetchError(err) && attempt < maxRetries) {
        attempt += 1;
        await sleep(delayMs * attempt);
        continue;
      }
      throw err;
    }
  }
}

/**
 * Maps any Supabase / PostgREST / fetch error to a localized EN/HI message
 * so raw technical errors like "TypeError: Failed to fetch" never reach UI banners.
 */
export function formatUtilityError(
  err: unknown,
  t: UtilityTranslateFn,
  fallbackKey = 'errors.generic'
): string {
  const normalized =
    err instanceof Error
      ? err
      : typeof err === 'string'
      ? err
      : err && typeof err === 'object' && 'message' in err
      ? new Error(String((err as { message?: unknown }).message ?? ''))
      : String(err ?? '');

  return localizeErrorMessage(normalized, t, fallbackKey);
}
