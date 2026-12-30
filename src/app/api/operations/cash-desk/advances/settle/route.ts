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
      advance_id,
      business_date,
      settlement_type,
      amount,
      invoice_no,
      sales_order_id,
      paytm_transaction_id,
      notes,
    } = body || {};

    if (!advance_id || !business_date || !settlement_type || !(Number(amount) > 0)) {
      return NextResponse.json({ error: 'advance_id, business_date, settlement_type, and positive amount are required.' }, { status: 400 });
    }

    const db = createAdminClient();
    const { data, error } = await db.rpc('fn_record_advance_settlement_atomic', {
      p_advance_id: advance_id,
      p_business_date: business_date,
      p_settlement_type: settlement_type,
      p_amount: Number(amount),
      p_invoice_no: invoice_no || null,
      p_sales_order_id: sales_order_id || null,
      p_paytm_txn_id: paytm_transaction_id || null,
      p_notes: notes || null,
      p_user_id: auth.user.id,
    });

    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json(data);
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to settle advance.' }, { status: 500 });
  }
}
