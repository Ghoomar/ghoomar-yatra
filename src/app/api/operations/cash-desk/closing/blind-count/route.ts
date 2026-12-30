import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveCashDeskAuth } from '@/lib/operations/cash-desk-auth';

export async function POST(request: NextRequest) {
  try {
    const auth = await resolveCashDeskAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!auth.canWriteCashDesk) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const body = await request.json();
    const {
      business_date,
      denominations,
      counted_cash,
      outdoor_handover_memo,
      recount_reason,
      opening_float_override,
      opening_override_reason,
    } = body || {};

    if (!business_date || !denominations || typeof denominations !== 'object') {
      return NextResponse.json({ error: 'business_date and denominations are required.' }, { status: 400 });
    }

    // Strict server-side check: non-Admin can never override opening float
    const hasOverride = opening_float_override !== undefined && opening_float_override !== null && opening_float_override !== '';
    if (hasOverride && !auth.isAdmin) {
      return NextResponse.json(
        { error: 'OPENING_FLOAT_OVERRIDE_FORBIDDEN: Only Admin can override the carried opening float.' },
        { status: 403 }
      );
    }

    const db = createAdminClient();
    const { data, error } = await db.rpc('fn_submit_blind_cash_count_atomic', {
      p_business_date: business_date,
      p_denominations: denominations,
      p_counted_cash: counted_cash !== undefined && counted_cash !== null ? Number(counted_cash) : null,
      p_outdoor_memo: outdoor_handover_memo !== undefined && outdoor_handover_memo !== null && outdoor_handover_memo !== '' ? Number(outdoor_handover_memo) : null,
      p_recount_reason: recount_reason || null,
      p_opening_float_override: hasOverride ? Number(opening_float_override) : null,
      p_opening_override_reason: opening_override_reason || null,
      p_user_id: auth.user.id,
      p_caller_is_admin: auth.isAdmin,
    });

    if (error) {
      const status = error.message?.includes('FORBIDDEN') ? 403 : 400;
      return NextResponse.json({ error: error.message }, { status });
    }
    return NextResponse.json(data);
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to submit blind count.' }, { status: 500 });
  }
}
