import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveCashDeskAuth } from '@/lib/operations/cash-desk-auth';

export async function POST(request: NextRequest) {
  try {
    const auth = await resolveCashDeskAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!auth.canWriteCashDesk) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const body = await request.json();
    // Security guardrail: NEVER honor client-supplied approved_by / approval_status!
    const safePayload = {
      business_date: body?.business_date,
      entry_type: body?.entry_type,
      amount: Number(body?.amount) || 0,
      category_label: body?.category_label || null,
      description: body?.description || '',
      recipient_name: body?.recipient_name || null,
      expense_category_id: body?.expense_category_id || null,
      vendor_id: body?.vendor_id || null,
      employee_id: body?.employee_id || null,
      salary_payment_type: body?.salary_payment_type || null,
      purchase_float_id: body?.purchase_float_id || null,
      due_receivable_id: body?.due_receivable_id || null,
      event_date: body?.event_date || null,
      guest_phone: body?.guest_phone || null,
      notes: body?.notes || null,
    };

    if (!safePayload.business_date || !safePayload.entry_type || safePayload.amount <= 0) {
      return NextResponse.json({ error: 'Valid date, type, and positive amount are required.' }, { status: 400 });
    }

    const db = createAdminClient();
    const { data, error } = await db.rpc('fn_create_cash_drawer_entry_atomic', {
      p_payload: safePayload,
      p_user_id: auth.user.id,
    });

    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json(data);
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to save cash drawer entry.' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await resolveCashDeskAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!auth.canWriteCashDesk) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const id = request.nextUrl.searchParams.get('id') || '';
    if (!id) return NextResponse.json({ error: 'id is required.' }, { status: 400 });

    const db = createAdminClient();
    const { data: entry } = await db
      .from('daily_cash_drawer_entries')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (!entry) return NextResponse.json({ error: 'Entry not found.' }, { status: 404 });
    if (entry.waiter_tip_id) {
      return NextResponse.json({ error: 'Remove waiter tip entries from the Waiter Tip grid.' }, { status: 400 });
    }
    if (!auth.isAdmin && entry.approval_status === 'approved') {
      return NextResponse.json({ error: 'Only Admin can remove an approved entry.' }, { status: 403 });
    }

    // Delete linked canonical row cleanly where safe
    if (entry.expense_id) {
      await db.from('expenses').delete().eq('id', entry.expense_id);
    }
    if (entry.vendor_payment_record_id) {
      await db.from('vendor_payments').delete().eq('id', entry.vendor_payment_record_id);
    }
    if (entry.salary_payment_id) {
      await db.from('employee_salary_payments').delete().eq('id', entry.salary_payment_id);
    }

    const { error } = await db.from('daily_cash_drawer_entries').delete().eq('id', id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ deleted: true, id });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to delete entry.' }, { status: 500 });
  }
}
