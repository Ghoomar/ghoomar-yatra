export type PasskeyErrorCode =
  | 'unsupported'
  | 'disabled'
  | 'cancelled'
  | 'originMismatch'
  | 'challengeExpired'
  | 'alreadyRegistered'
  | 'ineligible'
  | 'generic';

export function isPasskeySupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential === 'function' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.credentials)
  );
}

/**
 * Classifies Supabase Auth / WebAuthn errors into safe, user-friendly codes
 * without leaking internal stack traces or backend details.
 */
export function classifyPasskeyError(err: unknown): PasskeyErrorCode {
  if (!err || typeof err !== 'object') return 'generic';

  const maybeErr = err as { name?: string; message?: string; code?: string };
  const name = String(maybeErr.name || '').toLowerCase();
  const code = String(maybeErr.code || '').toLowerCase();
  const msg = String(maybeErr.message || '').toLowerCase();

  if (
    name === 'notallowederror' ||
    name === 'aborterror' ||
    msg.includes('canceled') ||
    msg.includes('cancelled') ||
    msg.includes('aborted') ||
    msg.includes('timed out')
  ) {
    return 'cancelled';
  }

  if (
    name === 'securityerror' ||
    msg.includes('relying party') ||
    msg.includes('rp id') ||
    msg.includes('origin') ||
    msg.includes('insecure')
  ) {
    return 'originMismatch';
  }

  if (name === 'invalidstateerror' || msg.includes('already registered')) {
    return 'alreadyRegistered';
  }

  if (
    msg.includes('challenge') &&
    (msg.includes('expired') || msg.includes('invalid') || msg.includes('not found'))
  ) {
    return 'challengeExpired';
  }

  if (
    code.includes('passkey_disabled') ||
    code.includes('passkeys_disabled') ||
    code.includes('webauthn_disabled') ||
    (msg.includes('passkey') && (msg.includes('disabled') || msg.includes('not enabled'))) ||
    (msg.includes('webauthn') && (msg.includes('disabled') || msg.includes('not enabled'))) ||
    msg.includes('feature is disabled')
  ) {
    return 'disabled';
  }

  if (
    code.includes('email_not_confirmed') ||
    code.includes('phone_not_confirmed') ||
    code.includes('user_banned') ||
    msg.includes('confirm') ||
    msg.includes('anonymous') ||
    msg.includes('not eligible') ||
    msg.includes('banned')
  ) {
    return 'ineligible';
  }

  if (name === 'notsupportederror' || msg.includes('not supported') || msg.includes('webauthn')) {
    return 'unsupported';
  }

  return 'generic';
}
