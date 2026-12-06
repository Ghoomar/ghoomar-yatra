/**
 * Shared Indian 10-digit mobile number normalization, input sanitization, and validation.
 * Handles pasted numbers containing +91 / 91 prefixes and optional leading 0.
 */

export function normalizeIndianPhone(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (!trimmed) return '';

  const hasPlus91 = /^\+91[\s\-()]*/.test(trimmed);
  const has0091 = /^0091[\s\-()]*/.test(trimmed);
  let digits = trimmed.replace(/\D/g, '');

  if (hasPlus91 && digits.startsWith('91')) {
    digits = digits.slice(2);
    if (digits.length === 11 && digits.startsWith('0')) {
      digits = digits.slice(1);
    }
  } else if (has0091 && digits.startsWith('0091')) {
    digits = digits.slice(4);
    if (digits.length === 11 && digits.startsWith('0')) {
      digits = digits.slice(1);
    }
  } else if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 13 && digits.startsWith('910')) {
    digits = digits.slice(3);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }

  return digits;
}

/**
 * Sanitizes live user input / paste into a strict max-10-digit numeric string.
 */
export function sanitizePhoneInput(raw: string | null | undefined): string {
  return normalizeIndianPhone(raw).slice(0, 10);
}

/**
 * Validates strictly 10 digits (min 10, max 10) after recognized Indian prefix normalization.
 * Allows empty string only when required is false.
 */
export function isValidIndianPhone(
  raw: string | null | undefined,
  options?: { required?: boolean }
): boolean {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return !options?.required;
  }
  const normalized = normalizeIndianPhone(trimmed);
  return /^\d{10}$/.test(normalized);
}

export function getPhoneValidationMessage(locale: 'en' | 'hi' = 'en'): string {
  return locale === 'hi'
    ? 'कृपया ठीक 10 अंकों का वैध मोबाइल नंबर दर्ज करें।'
    : 'Please enter a valid 10-digit mobile number.';
}
