import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveCashDeskAuth } from '@/lib/operations/cash-desk-auth';

export async function POST(request: NextRequest) {
  try {
    const auth = await resolveCashDeskAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!auth.canWriteCashDesk) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const body = await request.json();
    const { business_date, employee_id, amount, entry_kind, bill_no, notes } = body || {};
    if (!business_date || !employee_id || !(Number(amount) > 0)) {
      return NextResponse.json({ error: 'Valid date, staff member, and positive amount are required.' }, { status: 400 });
    }

    const db = createAdminClient();
    const { data, error } = await db.rpc('fn_record_waiter_tip_atomic', {
      p_business_date: business_date,
      p_employee_id: employee_id,
      p_amount: Number(amount),
      p_entry_kind: entry_kind || 'DigitalTip',
      p_bill_no: bill_no || null,
      p_notes: notes || null,
      p_user_id: auth.user.id,
    });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json(data);
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to record tip.' }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const auth = await resolveCashDeskAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!auth.canWriteCashDesk) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const body = await request.json();
    const {
      tip_id,
      payout_business_date,
      action,
      waiter_confirmed,
      unverified_flag,
      unverified_reason,
    } = body || {};

    if (!tip_id || !payout_business_date || !action) {
      return NextResponse.json({ error: 'tip_id, payout_business_date, and action are required.' }, { status: 400 });
    }

    const db = createAdminClient();

    // Enforce verified digital-tip cap server-side before closing payout
    if (action === 'pay_at_closing') {
      const { data: tip } = await db
        .from('daily_waiter_tips')
        .select('*')
        .eq('id', tip_id)
        .maybeSingle();
      if (!tip) return NextResponse.json({ error: 'Tip not found.' }, { status: 404 });

      if (tip.entry_kind === 'DigitalTip') {
        const [{ data: dayPaytm }, { data: paidDayTips }] = await Promise.all([
          db.from('paytm_transactions').select('id, allocation_status').eq('business_date', tip.business_date),
          db
            .from('daily_waiter_tips')
            .select('paid_amount')
            .eq('business_date', tip.business_date)
            .eq('entry_kind', 'DigitalTip')
            .eq('payout_status', 'paid'),
        ]);
        const txnIds = (dayPaytm || []).map((t: any) => t.id);
        const unresolvedCount = (dayPaytm || []).filter((t: any) => t.allocation_status !== 'resolved').length;
        const allocsRes =
          txnIds.length > 0
            ? await db
                .from('paytm_transaction_allocations')
                .select('amount')
                .in('paytm_transaction_id', txnIds)
                .eq('allocation_type', 'digital_tip')
            : { data: [] };

        const verifiedCap = (allocsRes.data || []).reduce((s: number, a: any) => s + (Number(a.amount) || 0), 0);
        const alreadyPaid = (paidDayTips || []).reduce((s: number, t: any) => s + (Number(t.paid_amount) || 0), 0);
        const requestedTotal = alreadyPaid + Number(tip.amount);

        if (requestedTotal > verifiedCap + 0.01) {
          if (unresolvedCount === 0 && !auth.isGmOrAdmin) {
            return NextResponse.json(
              {
                error: `DIGITAL_TIP_CAP_EXCEEDED: Verified Paytm tip allocation is ₹${verifiedCap.toFixed(2)}.`,
              },
              { status: 400 }
            );
          }
          if (!String(unverified_reason || '').trim()) {
            return NextResponse.json(
              {
                error: 'UNVERIFIED_PAYOUT_REASON_REQUIRED: Tip exceeds verified Paytm allocations.',
              },
              { status: 400 }
            );
          }
        }
      }
    }

    const { data, error } = await db.rpc('fn_settle_waiter_tip_payout_atomic', {
      p_tip_id: tip_id,
      p_payout_business_date: payout_business_date,
      p_action: action,
      p_waiter_confirmed: Boolean(waiter_confirmed),
      p_unverified_flag: Boolean(unverified_flag),
      p_unverified_reason: unverified_reason || null,
      p_user_id: auth.user.id,
    });

    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json(data);
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to settle tip.' }, { status: 500 });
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
    const { data: tip } = await db
      .from('daily_waiter_tips')
      .select('id, payout_status')
      .eq('id', id)
      .maybeSingle();
    if (!tip) return NextResponse.json({ error: 'Tip not found.' }, { status: 404 });
    if (tip.payout_status === 'paid' && !auth.isAdmin) {
      return NextResponse.json({ error: 'Cannot delete a paid tip. Ask an Admin.' }, { status: 403 });
    }

    // Cascade deletes linked drawer entries cleanly
    const { error } = await db.from('daily_waiter_tips').delete().eq('id', id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ deleted: true, id });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to delete tip.' }, { status: 500 });
  }
}
