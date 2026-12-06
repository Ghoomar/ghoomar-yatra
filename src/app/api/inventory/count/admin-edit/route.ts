import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  try {
    const auth = await resolveFinanceCallerAuth(request);
    if (!auth || !auth.user) {
      return NextResponse.json({ error: 'Unauthorized. Please log in.' }, { status: 401 });
    }

    // Strict Admin-only authorization (never allowed for non-Admin roles)
    if (auth.roleName !== 'Admin') {
      return NextResponse.json(
        { error: 'Forbidden: Only Admin users can edit finalized month-end closing counts.' },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }

    const { count_id, item_id, quantity, unit_id } = body as Record<string, unknown>;
    if (
      typeof count_id !== 'string' ||
      !UUID_RE.test(count_id) ||
      typeof item_id !== 'string' ||
      !UUID_RE.test(item_id) ||
      typeof unit_id !== 'string' ||
      !UUID_RE.test(unit_id)
    ) {
      return NextResponse.json({ error: 'Valid count_id, item_id, and unit_id are required.' }, { status: 400 });
    }

    const numQty = typeof quantity === 'number' ? quantity : Number(quantity);
    if (!Number.isFinite(numQty) || numQty < 0 || numQty >= 1_000_000_000) {
      return NextResponse.json({ error: 'Valid non-negative quantity is required.' }, { status: 400 });
    }

    const admin = createAdminClient();
    const { data, error } = await admin.rpc('admin_edit_finalized_month_end_count', {
      p_count_id: count_id,
      p_item_id: item_id,
      p_quantity: numQty,
      p_unit_id: unit_id,
      p_admin_user_id: auth.user.id,
    });

    if (error) {
      const msg = error.message || '';
      if (msg.includes('admin_edit_forbidden')) {
        return NextResponse.json({ error: 'Forbidden: Admin role required.', error_code: 'forbidden' }, { status: 403 });
      }
      const knownCodes = ['later_movements', 'quantity', 'not_finalized', 'scope', 'missing'];
      const matchedCode = knownCodes.find((c) => msg.includes(`count_${c}`));
      return NextResponse.json(
        {
          error: msg || 'Failed to update closing count.',
          ...(matchedCode ? { error_code: matchedCode } : {}),
        },
        { status: 400 }
      );
    }

    return NextResponse.json({ success: true, result: data });
  } catch (err: unknown) {
    console.error('POST /api/inventory/count/admin-edit error:', err);
    const message = err instanceof Error ? err.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
