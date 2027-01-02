import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminCaller } from '@/lib/admin/verify-admin-caller';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  try {
    const auth = await verifyAdminCaller(request);
    if (!auth.authorized) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const countId = request.nextUrl.searchParams.get('countId') || '';
    if (!UUID_RE.test(countId)) {
      return NextResponse.json({ error: 'Valid countId is required.' }, { status: 400 });
    }

    const { data, error } = await auth.adminClient.rpc('fn_admin_get_count_active_balances', {
      p_count_id: countId,
    });

    if (error) {
      const msg = error.message || 'Failed to load active balances.';
      const status = msg.includes('count_missing') ? 404 : 400;
      return NextResponse.json({ error: msg }, { status });
    }

    const payload = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
    return NextResponse.json({
      success: true,
      balances: (payload.balances as Record<string, unknown>) || {},
      closing_date: payload.closing_date ?? null,
      measured_on: payload.measured_on ?? null,
      has_post_closing_gap: Boolean(payload.has_post_closing_gap),
    });
  } catch (err: unknown) {
    console.error('GET /api/inventory/count/admin-balances error:', err);
    const message = err instanceof Error ? err.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
