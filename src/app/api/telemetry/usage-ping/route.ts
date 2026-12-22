import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { isFriendlyModuleKey } from '@/lib/account/activity';

export const dynamic = 'force-dynamic';

const MIN_PING_SECONDS = 5;
const MAX_PING_SECONDS = 300;

export async function POST(request: Request) {
  try {
    const serverSupabase = await createServerSupabaseClient();
    const {
      data: { user },
      error: authErr,
    } = await serverSupabase.auth.getUser();

    if (authErr || !user) {
      return NextResponse.json({ error: 'Unauthenticated' }, { status: 401 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    const moduleKey = (body as Record<string, unknown>).moduleKey;
    const rawSeconds = (body as Record<string, unknown>).seconds;

    if (!isFriendlyModuleKey(moduleKey)) {
      return NextResponse.json({ error: 'Invalid module key' }, { status: 400 });
    }

    const parsedSeconds = Math.floor(Number(rawSeconds));
    if (!Number.isFinite(parsedSeconds) || parsedSeconds < MIN_PING_SECONDS) {
      return NextResponse.json({ ok: true, skipped: true });
    }

    const clampedSeconds = Math.min(MAX_PING_SECONDS, Math.max(MIN_PING_SECONDS, parsedSeconds));

    // Strictly uses authenticated user's session (auth.uid() inside SECURITY DEFINER RPC)
    // Ignores any client-supplied user_id or usage_date.
    const { error: rpcErr } = await serverSupabase.rpc('increment_user_daily_usage', {
      p_module_key: moduleKey,
      p_seconds: clampedSeconds,
    });

    if (rpcErr) {
      return NextResponse.json({ ok: false, error: 'Failed to record usage' }, { status: 500 });
    }

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false, error: 'Unexpected error' }, { status: 500 });
  }
}
