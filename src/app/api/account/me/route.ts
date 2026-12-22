import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { aggregateAccountActivity, aggregateDailyUsageRows, getRecentKolkataDateKeys } from '@/lib/account/activity';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const authHeader = request.headers.get('authorization');
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;

    const serverSupabase = await createServerSupabaseClient();
    const {
      data: { user },
      error: authErr,
    } = await serverSupabase.auth.getUser(bearerToken);

    if (authErr || !user) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }

    // Strictly scoped to the authenticated auth.uid() — never accepts client-supplied userId
    const { data: profile, error: profErr } = await serverSupabase
      .from('profiles')
      .select('id, full_name, email, phone, locale, is_active, role:roles(id, name, name_hi)')
      .eq('id', user.id)
      .maybeSingle();

    if (profErr) {
      return NextResponse.json({ error: 'Failed to load account profile.' }, { status: 500 });
    }

    if (!profile || profile.is_active === false) {
      return NextResponse.json({ error: 'Account is inactive or unavailable.' }, { status: 403 });
    }

    const roleRelation = Array.isArray(profile.role) ? profile.role[0] ?? null : profile.role ?? null;

    // Gate Staff are locked to /operations/gate and must not access /account or usage stats
    if (roleRelation?.name === 'Gate Staff') {
      return NextResponse.json({ error: 'Access restricted for Gate Staff.' }, { status: 403 });
    }

    const now = new Date();
    const recent30Keys = getRecentKolkataDateKeys(now, 30);
    const oldestUsageDate = recent30Keys[0];
    const todayUsageDate = recent30Keys[recent30Keys.length - 1];

    // 1. Prefer real daily aggregated usage rows (RLS + explicit eq('user_id', user.id))
    let usageRows: Array<{ usage_date: string; module_key: string; active_seconds: number }> = [];
    if (oldestUsageDate && todayUsageDate) {
      try {
        const { data: fetchedUsage } = await serverSupabase
          .from('user_daily_usage')
          .select('usage_date, module_key, active_seconds')
          .eq('user_id', user.id)
          .gte('usage_date', oldestUsageDate)
          .lte('usage_date', todayUsageDate);

        if (Array.isArray(fetchedUsage)) {
          usageRows = fetchedUsage;
        }
      } catch {
        usageRows = [];
      }
    }

    const usageActivity = aggregateDailyUsageRows(usageRows, now);

    let activity = usageActivity;
    if (!usageActivity.timeSeriesAvailable) {
      const thirtyDaysAgoIso = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();

      // Fallback only when no user_daily_usage rows exist yet: derive friendly module label from user's own audit_logs
      let auditActions: Array<{ entityType: string; createdAt: string }> = [];
      try {
        const adminClient = createAdminClient();
        const { data: auditRows } = await adminClient
          .from('audit_logs')
          .select('entity_type, created_at')
          .eq('user_id', user.id)
          .gte('created_at', thirtyDaysAgoIso)
          .order('created_at', { ascending: false })
          .limit(500);

        if (Array.isArray(auditRows)) {
          auditActions = auditRows
            .filter((row) => typeof row.entity_type === 'string' && typeof row.created_at === 'string')
            .map((row) => ({
              entityType: row.entity_type,
              createdAt: row.created_at,
            }));
        }
      } catch {
        auditActions = [];
      }

      activity = aggregateAccountActivity({
        now,
        heartbeats: [],
        auditActions,
      });
    }

    return NextResponse.json({
      profile: {
        id: profile.id,
        full_name: profile.full_name,
        email: profile.email || user.email || null,
        phone: profile.phone || null,
        locale: profile.locale === 'hi' ? 'hi' : 'en',
        role: roleRelation
          ? {
              id: roleRelation.id,
              name: roleRelation.name,
              name_hi: roleRelation.name_hi ?? null,
            }
          : null,
      },
      activity,
    });
  } catch (err) {
    console.error('[api/account/me] Unexpected error:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Unable to load account details.' }, { status: 500 });
  }
}
