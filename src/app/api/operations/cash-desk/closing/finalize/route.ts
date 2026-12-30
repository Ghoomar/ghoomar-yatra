import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveCashDeskAuth } from '@/lib/operations/cash-desk-auth';
import { computeCashDeskReconciliation } from '@/lib/operations/cash-desk-math';
import { isLanchoOrder } from '@/lib/sales/business-units';

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export async function POST(request: NextRequest) {
  try {
    const auth = await resolveCashDeskAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!auth.canWriteCashDesk) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const body = await request.json();
    const { business_date, action, variance_note, reopen_reason } = body || {};
    if (!business_date || !['provisional', 'finalize', 'reopen'].includes(action)) {
      return NextResponse.json({ error: 'Valid business_date and action required.' }, { status: 400 });
    }

    const db = createAdminClient();
    const { data: closing } = await db
      .from('daily_cash_closings')
      .select('*')
      .eq('business_date', business_date)
      .maybeSingle();

    if (action === 'reopen') {
      if (!auth.isAdmin) {
        return NextResponse.json({ error: 'Forbidden: Only Admin can reopen a finalized day.' }, { status: 403 });
      }
      if (!String(reopen_reason || '').trim()) {
        return NextResponse.json({ error: 'REOPEN_REASON_REQUIRED' }, { status: 400 });
      }
      if (!closing) {
        return NextResponse.json({ error: 'Closing record not found.' }, { status: 404 });
      }
      const nextHistory = [
        ...(Array.isArray(closing.reopen_history) ? closing.reopen_history : []),
        {
          previous_status: closing.status,
          reason: String(reopen_reason).trim(),
          reopened_by: auth.user.id,
          reopened_at: new Date().toISOString(),
        },
      ];
      const { error } = await db
        .from('daily_cash_closings')
        .update({
          status: 'provisional',
          reopen_history: nextHistory,
          updated_at: new Date().toISOString(),
        })
        .eq('business_date', business_date);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ success: true, status: 'provisional' });
    }

    // Recompute authoritative reconciliation server-side before saving provisional/final
    const [
      settingsRes,
      priorRes,
      execRes,
      ordersRes,
      paytmRes,
      tipsRes,
      entriesRes,
      advSettleRes,
      dueTaggedRes,
    ] = await Promise.all([
      db.from('system_settings').select('key, value'),
      db
        .from('daily_cash_closings')
        .select('closing_cash_after_tips')
        .lt('business_date', business_date)
        .not('closing_cash_after_tips', 'is', null)
        .order('business_date', { ascending: false })
        .limit(1)
        .maybeSingle(),
      db.from('sales_executive_summaries').select('*').eq('business_date', business_date).maybeSingle(),
      db.from('sales_orders').select('invoice_no, payment_type, order_type, area, customer_phone, status, grand_total').eq('business_date', business_date),
      db.from('paytm_transactions').select('*').eq('business_date', business_date),
      db.from('daily_waiter_tips').select('*').eq('business_date', business_date),
      db.from('daily_cash_drawer_entries').select('*').eq('business_date', business_date),
      db.from('booking_advance_settlements').select('settlement_type, amount').eq('business_date', business_date),
      db.from('due_receivables').select('invoice_no').eq('original_business_date', business_date),
    ]);

    const settingsMap = new Map<string, any>();
    for (const r of settingsRes.data || []) settingsMap.set(r.key, r.value);
    const cutover = String(settingsMap.get('paytm_strict_cutover_date') || '2026-12-29').replace(/^"|"$/g, '');
    const tolerance = Number(settingsMap.get('cash_variance_tolerance') ?? 50) || 50;

    const paytmTxns = paytmRes.data || [];
    const txnIds = paytmTxns.map((t: any) => t.id);
    const allocsRes =
      txnIds.length > 0
        ? await db.from('paytm_transaction_allocations').select('*').in('paytm_transaction_id', txnIds)
        : { data: [] };

    let allocBill = 0, allocRev = 0, allocTip = 0, allocAdv = 0, allocDue = 0, allocPriorRef = 0, allocAdvRef = 0;
    for (const a of allocsRes.data || []) {
      const amt = Number(a.amount) || 0;
      if (a.allocation_type === 'bill_payment') allocBill += amt;
      else if (a.allocation_type === 'same_day_reversal') allocRev += amt;
      else if (a.allocation_type === 'digital_tip') allocTip += amt;
      else if (a.allocation_type === 'booking_advance') allocAdv += amt;
      else if (a.allocation_type === 'due_collection') allocDue += amt;
      else if (a.allocation_type === 'prior_day_refund') allocPriorRef += amt;
      else if (a.allocation_type === 'advance_refund') allocAdvRef += amt;
    }

    let paytmNetTxn = 0, paytmExpectedNet = 0, paytmMdr = 0, unresolvedCount = 0, unresolvedAmt = 0, unresolvedOpAcq = 0;
    for (const t of paytmTxns) {
      paytmNetTxn += Number(t.amount) || 0;
      paytmExpectedNet += Number(t.expected_net_amount) || 0;
      paytmMdr += (Number(t.commission) || 0) + (Number(t.gst_on_fee) || 0);
      if (t.allocation_status !== 'resolved') {
        unresolvedCount += 1;
        unresolvedAmt += Number(t.unallocated_amount) || 0;
        if (t.transaction_type === 'ACQUIRING') unresolvedOpAcq += Number(t.unallocated_amount) || 0;
      }
    }

    const dayOrders = (ordersRes.data || []).filter((o: any) => o.status === 'Success');
    const dueOrders = dayOrders.filter((o: any) => !isLanchoOrder(o) && String(o.payment_type || '').toLowerCase().includes('due'));
    const taggedSet = new Set((dueTaggedRes.data || []).map((d: any) => d.invoice_no));
    const untaggedDueCount = dueOrders.filter((o: any) => !taggedSet.has(o.invoice_no)).length;

    const exec = execRes.data;
    const ppGross = Number(exec?.grand_total ?? dayOrders.reduce((s: number, o: any) => s + (Number(o.grand_total) || 0), 0));
    const ppDue = Number(exec?.payment_due ?? dueOrders.reduce((s: number, o: any) => s + (Number(o.grand_total) || 0), 0));
    const ppLancho = Number(exec?.payment_lancho ?? dayOrders.filter((o: any) => isLanchoOrder(o)).reduce((s: number, o: any) => s + (Number(o.grand_total) || 0), 0));
    const ppUpi = Number(exec?.payment_upi ?? 0);
    const ppCard = Number(exec?.payment_card ?? 0);

    const priorAdvApplied = (advSettleRes.data || [])
      .filter((s: any) => s.settlement_type === 'applied_to_bill')
      .reduce((s: number, x: any) => s + (Number(x.amount) || 0), 0);

    const openingFloat = closing
      ? round2(Number(closing.opening_float ?? priorRes.data?.closing_cash_after_tips ?? 0))
      : round2(Number(priorRes.data?.closing_cash_after_tips ?? 0));

    const effectiveVarianceNote = variance_note !== undefined ? String(variance_note || '').trim() : (closing?.variance_note || '');

    const recon = computeCashDeskReconciliation({
      businessDate: business_date,
      paytmStrictCutoverDate: cutover,
      varianceTolerance: tolerance,
      openingFloat,
      ppGrossSales: ppGross,
      ppDueNew: ppDue,
      ppLanchoOnline: ppLancho,
      ppUpi,
      ppCard,
      priorAdvancesAppliedToday: priorAdvApplied,
      paytm: {
        alloc_bill_payment: round2(allocBill),
        alloc_same_day_reversal: round2(allocRev),
        alloc_digital_tip: round2(allocTip),
        alloc_booking_advance: round2(allocAdv),
        alloc_due_collection: round2(allocDue),
        alloc_prior_day_refund: round2(allocPriorRef),
        alloc_advance_refund: round2(allocAdvRef),
        unresolved_paytm_count: unresolvedCount,
        unresolved_paytm_amount: round2(unresolvedAmt),
        unresolved_operating_acquiring: round2(unresolvedOpAcq),
      },
      waiterTips: tipsRes.data || [],
      drawerEntries: entriesRes.data || [],
      blindCountSubmitted: Boolean(closing?.blind_count_submitted_at),
      countedCashBeforeTips: closing?.counted_cash_before_tips != null ? Number(closing.counted_cash_before_tips) : null,
      untaggedDueBillsCount: untaggedDueCount,
      varianceNote: effectiveVarianceNote || null,
    });

    if (action === 'finalize' && !recon.canFinalize) {
      return NextResponse.json(
        { error: 'FINALIZATION_GATE_BLOCKED', blockers: recon.finalizeBlockers },
        { status: 400 }
      );
    }

    const entries = entriesRes.data || [];
    const sumType = (t: string) => round2(entries.filter((e: any) => e.entry_type === t).reduce((s: number, e: any) => s + (Number(e.amount) || 0), 0));
    const deferredTotal = round2(
      (tipsRes.data || [])
        .filter((t: any) => t.payout_status === 'deferred')
        .reduce((s: number, t: any) => s + (Number(t.deferred_amount || t.amount) || 0), 0)
    );

    const nowIso = new Date().toISOString();
    const targetStatus = action === 'finalize' ? 'final' : 'provisional';

    const upsertRow = {
      business_date,
      opening_float: openingFloat,
      provisional_estimated_cash_sales: recon.provisionalEstimatedCashSales,
      provisional_expected_cash: recon.provisionalExpectedCash,
      provisional_over_short: recon.provisionalOverShort,
      final_cash_sales: recon.finalCashSales,
      final_expected_cash: recon.finalExpectedCash,
      final_over_short: recon.finalOverShort,
      variance_note: effectiveVarianceNote || null,
      digital_tips_paid: sumType('digital_tip_payout'),
      cash_tips_held_paid: sumType('cash_tip_held_payout'),
      borrowed_change_returned: sumType('borrowed_change_return'),
      deferred_tips_total: deferredTotal,
      safe_drop: sumType('safe_drop'),
      closing_cash_after_tips: recon.closingCashAfterTips,
      paytm_net_txn_value: round2(paytmNetTxn),
      paytm_expected_net_payable: round2(paytmExpectedNet),
      paytm_mdr_total: round2(paytmMdr),
      petpooja_mode_mismatch: recon.petpoojaModeMismatch,
      unresolved_paytm_count: unresolvedCount,
      unresolved_paytm_amount: round2(unresolvedAmt),
      tip_allocation_gap: recon.tipAllocationGap,
      status: targetStatus,
      closed_by: auth.user.id,
      closed_at: nowIso,
      finalized_by: targetStatus === 'final' ? auth.user.id : null,
      finalized_at: targetStatus === 'final' ? nowIso : null,
      updated_at: nowIso,
    };

    const { error } = await db
      .from('daily_cash_closings')
      .upsert(upsertRow, { onConflict: 'business_date' });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({
      success: true,
      status: targetStatus,
      reconciliation: recon,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to finalize closing.' }, { status: 500 });
  }
}
