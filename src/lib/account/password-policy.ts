export const MIN_PASSWORD_LENGTH = 6;

export type PasswordValidationErrorCode =
  | 'currentRequired'
  | 'newRequired'
  | 'newTooShort'
  | 'confirmRequired'
  | 'mismatch'
  | 'sameAsCurrent';

export interface PasswordChangeInput {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export interface PasswordChangeValidationResult {
  valid: boolean;
  errors: Partial<Record<'currentPassword' | 'newPassword' | 'confirmPassword', PasswordValidationErrorCode>>;
  firstErrorCode: PasswordValidationErrorCode | null;
}

/**
 * Matches existing Ghoomar Yatra password policy (src/app/api/admin/users/route.ts: min 6 chars)
 * plus safe self-service confirmation & non-reuse checks.
 */
export function validatePasswordChange(input: PasswordChangeInput): PasswordChangeValidationResult {
  const currentPassword = typeof input.currentPassword === 'string' ? input.currentPassword : '';
  const newPassword = typeof input.newPassword === 'string' ? input.newPassword : '';
  const confirmPassword = typeof input.confirmPassword === 'string' ? input.confirmPassword : '';

  const errors: PasswordChangeValidationResult['errors'] = {};
  let firstErrorCode: PasswordValidationErrorCode | null = null;

  const setError = (
    field: 'currentPassword' | 'newPassword' | 'confirmPassword',
    code: PasswordValidationErrorCode
  ) => {
    if (!errors[field]) {
      errors[field] = code;
      if (!firstErrorCode) firstErrorCode = code;
    }
  };

  if (!currentPassword.trim()) {
    setError('currentPassword', 'currentRequired');
  }

  if (!newPassword.trim()) {
    setError('newPassword', 'newRequired');
  } else if (newPassword.trim().length < MIN_PASSWORD_LENGTH) {
    setError('newPassword', 'newTooShort');
  } else if (currentPassword.trim() && newPassword.trim() === currentPassword.trim()) {
    setError('newPassword', 'sameAsCurrent');
  }

  if (!confirmPassword.trim()) {
    setError('confirmPassword', 'confirmRequired');
  } else if (newPassword.trim() && confirmPassword.trim() !== newPassword.trim()) {
    setError('confirmPassword', 'mismatch');
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    firstErrorCode,
  };
}
