import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';

export async function POST(request: NextRequest) {
  try {
    const callerAuth = await resolveFinanceCallerAuth(request);
    if (!callerAuth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (
      !callerAuth.isAdmin &&
      !hasPermission(callerAuth.roleName, callerAuth.permissionCodes, 'finance.sales')
    ) {
      return NextResponse.json(
        { error: 'Forbidden: finance.sales permission required.' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const paytmTransactionId = String(body?.paytm_transaction_id || '').trim();
    const allocations = Array.isArray(body?.allocations) ? body.allocations : null;

    if (!paytmTransactionId || !allocations) {
      return NextResponse.json(
        { error: 'paytm_transaction_id and allocations array are required.' },
        { status: 400 }
      );
    }

    const db = createAdminClient();
    const sanitized = allocations.map((a: any) => ({
      amount: Number(a?.amount) || 0,
      allocation_type: String(a?.allocation_type || '').trim(),
      sales_order_id: a?.sales_order_id ? String(a.sales_order_id).trim() : null,
      invoice_no: a?.invoice_no ? String(a.invoice_no).trim() : null,
      booking_advance_id: a?.booking_advance_id ? String(a.booking_advance_id).trim() : null,
      waiter_employee_id: a?.waiter_employee_id ? String(a.waiter_employee_id).trim() : null,
      notes: a?.notes ? String(a.notes).trim() : null,
      match_source: 'manual',
    }));

    const { data, error } = await db.rpc('fn_replace_paytm_allocations_atomic', {
      p_paytm_txn_id: paytmTransactionId,
      p_allocations: sanitized,
      p_user_id: callerAuth.user.id,
    });

    if (error) {
      const msg = error.message || 'Failed to save allocations.';
      const status = msg.includes('OVER_ALLOCATED') || msg.includes('INVALID_') ? 400 : 500;
      return NextResponse.json({ error: msg }, { status });
    }

    return NextResponse.json(data);
  } catch (err: any) {
    console.error('Paytm allocations POST error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to save allocations.' }, { status: 500 });
  }
}
