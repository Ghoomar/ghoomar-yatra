import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { validatePasswordChange } from '@/lib/account/password-policy';

export const dynamic = 'force-dynamic';

function getClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  return request.headers.get('x-real-ip') || '127.0.0.1';
}

async function logSecurityEvent(payload: {
  user_id: string;
  identifier: string;
  event_type: 'password_changed' | 'password_change_failure';
  status: 'success' | 'failure';
  failure_reason?: string | null;
  ip_address: string;
  user_agent: string;
}) {
  try {
    const adminClient = createAdminClient();
    await adminClient.from('user_auth_events').insert({
      ...payload,
      failure_reason: payload.failure_reason ?? null,
      metadata: { source: 'account_page' },
    });
  } catch (err) {
    console.warn('[api/account/change-password] Non-blocking event log warning:', err instanceof Error ? err.message : err);
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const userAgent = request.headers.get('user-agent') || 'Unknown';

  try {
    const serverSupabase = await createServerSupabaseClient();
    const {
      data: { user },
      error: authErr,
    } = await serverSupabase.auth.getUser();

    // Strictly authenticate caller via server session (auth.uid() only; never accept client userId)
    if (authErr || !user || !user.email) {
      return NextResponse.json({ errorCode: 'unauthenticated', error: 'Authentication required.' }, { status: 401 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ errorCode: 'updateFailed', error: 'Invalid request body.' }, { status: 400 });
    }

    const validation = validatePasswordChange({
      currentPassword: typeof body.currentPassword === 'string' ? body.currentPassword : '',
      newPassword: typeof body.newPassword === 'string' ? body.newPassword : '',
      confirmPassword: typeof body.confirmPassword === 'string' ? body.confirmPassword : '',
    });

    if (!validation.valid) {
      return NextResponse.json(
        {
          errorCode: validation.firstErrorCode || 'updateFailed',
          fieldErrors: validation.errors,
        },
        { status: 400 }
      );
    }

    const currentPassword = body.currentPassword.trim();
    const newPassword = body.newPassword.trim();

    const supabaseUrl =
      process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://zklzzfsxibewekkvslzg.supabase.co';
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
    if (!supabaseAnonKey) {
      return NextResponse.json({ errorCode: 'updateFailed', error: 'Authentication service is unavailable.' }, { status: 500 });
    }

    // Verify currentPassword with a disposable client so the user's active SSR session is never disturbed
    const verifyClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    const { data: verifyData, error: verifyErr } = await verifyClient.auth.signInWithPassword({
      email: user.email,
      password: currentPassword,
    });

    const verifiedUser = verifyData?.user ?? null;
    const isUserMismatch = Boolean(verifiedUser && verifiedUser.id !== user.id);

    if (verifyErr || !verifiedUser || isUserMismatch) {
      const errStatus = typeof verifyErr?.status === 'number' ? verifyErr.status : 0;
      const errMsg = verifyErr?.message || '';
      const isInvalidCredentials =
        !verifyErr ||
        errStatus === 400 ||
        /invalid login credentials|invalid credentials/i.test(errMsg) ||
        isUserMismatch;

      await logSecurityEvent({
        user_id: user.id,
        identifier: user.email,
        event_type: 'password_change_failure',
        status: 'failure',
        failure_reason: isInvalidCredentials ? 'invalid_current_password' : errMsg || 'verify_unavailable',
        ip_address: ip,
        user_agent: userAgent,
      });

      if (!isInvalidCredentials) {
        return NextResponse.json(
          {
            errorCode: 'updateFailed',
            error: 'Authentication service is temporarily unavailable. Please try again.',
          },
          { status: errStatus === 429 ? 429 : 503 }
        );
      }

      return NextResponse.json(
        {
          errorCode: 'currentPasswordIncorrect',
          error: 'Current password is incorrect.',
        },
        { status: 400 }
      );
    }

    // Update password using the existing authenticated user's session
    const { error: updateErr } = await serverSupabase.auth.updateUser({
      password: newPassword,
    });

    if (updateErr) {
      await logSecurityEvent({
        user_id: user.id,
        identifier: user.email,
        event_type: 'password_change_failure',
        status: 'failure',
        failure_reason: updateErr.message || 'update_failed',
        ip_address: ip,
        user_agent: userAgent,
      });
      return NextResponse.json(
        {
          errorCode: 'updateFailed',
          error: 'Unable to update password.',
        },
        { status: 400 }
      );
    }

    await logSecurityEvent({
      user_id: user.id,
      identifier: user.email,
      event_type: 'password_changed',
      status: 'success',
      ip_address: ip,
      user_agent: userAgent,
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('[api/account/change-password] Unexpected error:', err instanceof Error ? err.message : err);
    return NextResponse.json({ errorCode: 'updateFailed', error: 'Unable to update password.' }, { status: 500 });
  }
}
