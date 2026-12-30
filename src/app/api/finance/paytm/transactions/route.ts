import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export async function GET(request: NextRequest) {
  try {
    const callerAuth = await resolveFinanceCallerAuth(request);
    if (!callerAuth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (
      !callerAuth.isAdmin &&
      !hasPermission(callerAuth.roleName, callerAuth.permissionCodes, 'finance.sales') &&
      !hasPermission(callerAuth.roleName, callerAuth.permissionCodes, 'finance.profitability')
    ) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const sp = request.nextUrl.searchParams;
    const startDate = sp.get('startDate') || '';
    const endDate = sp.get('endDate') || startDate;
    const statusFilter = sp.get('allocationStatus') || 'all';
    const modeFilter = sp.get('paymentMode') || 'all';

    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return NextResponse.json({ error: 'Invalid date range.' }, { status: 400 });
    }

    const db = createAdminClient();

    const [{ data: posMaster }, { data: txns, error: txErr }, { data: unassignedAdvances }] =
      await Promise.all([
        db.from('paytm_pos_master').select('pos_id, display_name_en, display_name_hi, default_channel, auto_classify_purpose'),
        db
          .from('paytm_transactions')
          .select('*')
          .gte('business_date', startDate)
          .lte('business_date', endDate)
          .order('transaction_at', { ascending: false }),
        db
          .from('booking_advances')
          .select('id, received_date, amount, payer_vpa, payment_mode, assignment_status, lifecycle_status, paytm_transaction_id, notes')
          .eq('assignment_status', 'unassigned')
          .order('received_date', { ascending: false })
          .limit(100),
      ]);

    if (txErr) {
      return NextResponse.json({ error: txErr.message }, { status: 500 });
    }

    const allTxns = txns || [];
    const txnIds = allTxns.map((t: any) => t.id);

    const [allocsRes, settleRes] = await Promise.all([
      txnIds.length > 0
        ? db
            .from('paytm_transaction_allocations')
            .select('*')
            .in('paytm_transaction_id', txnIds)
            .order('allocated_at', { ascending: true })
        : Promise.resolve({ data: [], error: null }),
      db
        .from('paytm_settlement_entries')
        .select('id, paytm_transaction_id, payout_id, utr_no, payout_date, settled_at, settled_amount')
        .gte('payout_date', startDate)
        .lte('payout_date', endDate)
        .order('payout_date', { ascending: false }),
    ]);

    const allocsByTxn = new Map<string, any[]>();
    for (const a of allocsRes.data || []) {
      const list = allocsByTxn.get(a.paytm_transaction_id) || [];
      list.push(a);
      allocsByTxn.set(a.paytm_transaction_id, list);
    }

    // Aggregate the 3 distinct figures
    let acquiringGross = 0;
    let refundGross = 0;
    let totalCommission = 0;
    let totalGstOnFee = 0;
    let expectedNetPayable = 0;
    let settledAmountOnTxns = 0;
    let unsettledCount = 0;
    let unsettledAmount = 0;
    let unresolvedTxnCount = 0;
    let unresolvedTxnAmount = 0;

    const modeMap = new Map<
      string,
      {
        payment_mode: string;
        mode_group: string;
        count: number;
        gross_amount: number;
        commission: number;
        gst_on_fee: number;
        total_fee: number;
        expected_net: number;
        effective_fee_percent: number;
        schemes: Record<string, { count: number; amount: number; total_fee: number }>;
      }
    >();

    for (const t of allTxns) {
      const amt = Number(t.amount) || 0;
      const comm = Number(t.commission) || 0;
      const gst = Number(t.gst_on_fee) || 0;
      const fee = comm + gst;
      const expNet = Number(t.expected_net_amount) || 0;

      if (t.transaction_type === 'ACQUIRING') acquiringGross += amt;
      else refundGross += amt;

      totalCommission += comm;
      totalGstOnFee += gst;
      expectedNetPayable += expNet;

      if (t.is_settled) settledAmountOnTxns += Number(t.settled_amount) || 0;
      else {
        unsettledCount += 1;
        unsettledAmount += expNet;
      }

      if (t.allocation_status !== 'resolved') {
        unresolvedTxnCount += 1;
        unresolvedTxnAmount += Number(t.unallocated_amount) || 0;
      }

      const modeKey = String(t.payment_mode || 'UPI');
      let m = modeMap.get(modeKey);
      if (!m) {
        m = {
          payment_mode: modeKey,
          mode_group: t.mode_group || 'UPI',
          count: 0,
          gross_amount: 0,
          commission: 0,
          gst_on_fee: 0,
          total_fee: 0,
          expected_net: 0,
          effective_fee_percent: 0,
          schemes: {},
        };
        modeMap.set(modeKey, m);
      }
      m.count += 1;
      m.gross_amount = round2(m.gross_amount + amt);
      m.commission = round2(m.commission + comm);
      m.gst_on_fee = round2(m.gst_on_fee + gst);
      m.total_fee = round2(m.total_fee + fee);
      m.expected_net = round2(m.expected_net + expNet);
      const schemeKey = t.card_scheme || 'STANDARD';
      if (!m.schemes[schemeKey]) m.schemes[schemeKey] = { count: 0, amount: 0, total_fee: 0 };
      m.schemes[schemeKey].count += 1;
      m.schemes[schemeKey].amount = round2(m.schemes[schemeKey].amount + amt);
      m.schemes[schemeKey].total_fee = round2(m.schemes[schemeKey].total_fee + fee);
    }

    const modeBreakdown = Array.from(modeMap.values())
      .map((m) => ({
        ...m,
        effective_fee_percent:
          Math.abs(m.gross_amount) > 0
            ? round2((m.total_fee / Math.abs(m.gross_amount)) * 100)
            : 0,
      }))
      .sort((a, b) => Math.abs(b.gross_amount) - Math.abs(a.gross_amount));

    // Aggregate actual bank settlements strictly from paytm_settlement_entries
    const utrMap = new Map<
      string,
      {
        payout_date: string;
        utr_no: string;
        payout_id: string;
        entry_count: number;
        total_settled: number;
        latest_settled_at: string;
      }
    >();
    let totalBankSettledInRange = 0;

    for (const se of settleRes.data || []) {
      const amt = Number(se.settled_amount) || 0;
      totalBankSettledInRange += amt;
      const key = `${se.payout_date}::${se.utr_no}::${se.payout_id}`;
      let grp = utrMap.get(key);
      if (!grp) {
        grp = {
          payout_date: se.payout_date,
          utr_no: se.utr_no,
          payout_id: se.payout_id,
          entry_count: 0,
          total_settled: 0,
          latest_settled_at: se.settled_at,
        };
        utrMap.set(key, grp);
      }
      grp.entry_count += 1;
      grp.total_settled = round2(grp.total_settled + amt);
      if (se.settled_at > grp.latest_settled_at) grp.latest_settled_at = se.settled_at;
    }

    const utrBatches = Array.from(utrMap.values()).sort((a, b) =>
      b.payout_date.localeCompare(a.payout_date)
    );

    const netTxnValue = round2(acquiringGross + refundGross);
    const totalFee = round2(totalCommission + totalGstOnFee);

    const filteredTxns = allTxns
      .filter((t: any) => {
        if (statusFilter !== 'all' && t.allocation_status !== statusFilter) return false;
        if (modeFilter !== 'all' && t.payment_mode !== modeFilter) return false;
        return true;
      })
      .map((t: any) => ({
        ...t,
        allocations: allocsByTxn.get(t.id) || [],
      }));

    // Map Paytm txn IDs to human transaction_id for unassigned advances display
    const advTxnIds = (unassignedAdvances || [])
      .map((a: any) => a.paytm_transaction_id)
      .filter(Boolean);
    const advTxnRefMap = new Map<string, string>();
    if (advTxnIds.length > 0) {
      const { data: advTxns } = await db
        .from('paytm_transactions')
        .select('id, transaction_id')
        .in('id', advTxnIds);
      for (const r of advTxns || []) {
        advTxnRefMap.set(r.id, r.transaction_id);
      }
    }

    return NextResponse.json({
      dateRange: { startDate, endDate },
      posMaster: posMaster || [],
      summary: {
        txnCount: allTxns.length,
        acquiringGross: round2(acquiringGross),
        refundGross: round2(refundGross),
        netTxnValue,
        totalCommission: round2(totalCommission),
        totalGstOnFee: round2(totalGstOnFee),
        totalFee,
        effectiveFeePercent:
          Math.abs(netTxnValue) > 0 ? round2((totalFee / Math.abs(netTxnValue)) * 100) : 0,
        expectedNetPayable: round2(expectedNetPayable),
        settledAmountOnTxns: round2(settledAmountOnTxns),
        totalBankSettledInRange: round2(totalBankSettledInRange),
        unsettledCount,
        unsettledAmount: round2(unsettledAmount),
        unresolvedTxnCount,
        unresolvedTxnAmount: round2(unresolvedTxnAmount),
      },
      modeBreakdown,
      utrBatches,
      unassignedAdvances: (unassignedAdvances || []).map((a: any) => ({
        ...a,
        paytm_txn_ref: a.paytm_transaction_id ? advTxnRefMap.get(a.paytm_transaction_id) || null : null,
      })),
      transactions: filteredTxns,
    });
  } catch (err: any) {
    console.error('Paytm GET error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to load Paytm data.' }, { status: 500 });
  }
}
