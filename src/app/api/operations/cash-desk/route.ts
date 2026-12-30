import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveCashDeskAuth } from '@/lib/operations/cash-desk-auth';
import { getCurrentBusinessDateIST, isLateNightRolloverWindowIST } from '@/lib/petpooja/business-date';
import {
  computeCashDeskReconciliation,
  suggestPaytmAllocations,
} from '@/lib/operations/cash-desk-math';
import { isLanchoOrder, isSnacksStallOrder, isTakeawayOrder } from '@/lib/sales/business-units';

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function getIstHourFromTimestamp(iso: string): number {
  try {
    const dt = new Date(iso);
    const istMs = dt.getTime() + 330 * 60 * 1000;
    return new Date(istMs).getUTCHours();
  } catch {
    return 12;
  }
}

export async function GET(request: NextRequest) {
  try {
    const auth = await resolveCashDeskAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!auth.canViewCashDesk) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const db = createAdminClient();

    // Load configurable system settings
    const { data: settingsRows } = await db
      .from('system_settings')
      .select('key, value');
    const settingsMap = new Map<string, any>();
    for (const r of settingsRows || []) {
      settingsMap.set(r.key, r.value);
    }

    const rolloverTime = String(settingsMap.get('business_day_rollover_time') || '02:30').replace(/^"|"$/g, '');
    const paytmStrictCutoverDate = String(settingsMap.get('paytm_strict_cutover_date') || '2026-12-29').replace(/^"|"$/g, '');
    const cashierSelfExpenseLimit = Number(settingsMap.get('cashier_self_expense_limit') ?? 1000) || 1000;
    const cashVarianceTolerance = Number(settingsMap.get('cash_variance_tolerance') ?? 50) || 50;

    const defaultBizDate = getCurrentBusinessDateIST(rolloverTime);
    const requestedDate = request.nextUrl.searchParams.get('date') || '';
    const businessDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) ? requestedDate : defaultBizDate;
    const isLateNightWindow = isLateNightRolloverWindowIST(rolloverTime);
    const monthStart = `${businessDate.slice(0, 7)}-01`;

    // Parallel authoritative reads
    const [
      closingRes,
      priorClosingRes,
      execSummaryRes,
      dayOrdersRes,
      mtdOrdersRes,
      mtdExecRes,
      paytmTxnsRes,
      paytmSettleRes,
      waiterTipsRes,
      deferredTipsRes,
      drawerEntriesRes,
      openFloatsRes,
      heldAdvancesRes,
      advSettlementsTodayRes,
      dueReceivablesTodayRes,
      openDuesRes,
      pendingApprovalsRes,
      employeesRes,
      vendorsRes,
      expCatsRes,
      attendanceTodayRes,
      posMasterRes,
    ] = await Promise.all([
      db.from('daily_cash_closings').select('*').eq('business_date', businessDate).maybeSingle(),
      db
        .from('daily_cash_closings')
        .select('business_date, closing_cash_after_tips')
        .lt('business_date', businessDate)
        .not('closing_cash_after_tips', 'is', null)
        .order('business_date', { ascending: false })
        .limit(1)
        .maybeSingle(),
      db.from('sales_executive_summaries').select('*').eq('business_date', businessDate).maybeSingle(),
      db
        .from('sales_orders')
        .select('id, invoice_no, order_timestamp, hour_of_day, payment_type, order_type, area, status, captain_name, customer_name, customer_phone, covers_pax, gross_amount, discount_amount, net_sales, tax_amount, round_off, grand_total')
        .eq('business_date', businessDate),
      db
        .from('sales_orders')
        .select('business_date, order_type, area, payment_type, customer_phone, status, grand_total')
        .gte('business_date', monthStart)
        .lte('business_date', businessDate)
        .eq('status', 'Success'),
      db
        .from('sales_executive_summaries')
        .select('business_date, grand_total, order_type_breakdown')
        .gte('business_date', monthStart)
        .lte('business_date', businessDate),
      db.from('paytm_transactions').select('*').eq('business_date', businessDate).order('transaction_at', { ascending: true }),
      db
        .from('paytm_settlement_entries')
        .select('id, paytm_transaction_id, payout_id, utr_no, payout_date, settled_amount')
        .eq('payout_date', businessDate),
      db
        .from('daily_waiter_tips')
        .select('*, employee:employees(id, name, name_hi, role_id)')
        .eq('business_date', businessDate)
        .order('created_at', { ascending: true }),
      db
        .from('daily_waiter_tips')
        .select('*, employee:employees(id, name, name_hi)')
        .eq('payout_status', 'deferred')
        .lt('business_date', businessDate)
        .order('business_date', { ascending: true }),
      db
        .from('daily_cash_drawer_entries')
        .select('*')
        .eq('business_date', businessDate)
        .order('created_at', { ascending: true }),
      db
        .from('purchase_floats')
        .select('*')
        .neq('status', 'cleared')
        .order('issued_date', { ascending: false })
        .limit(50),
      db
        .from('booking_advances')
        .select('*')
        .in('lifecycle_status', ['held', 'partially_settled'])
        .order('received_date', { ascending: false })
        .limit(100),
      db
        .from('booking_advance_settlements')
        .select('*')
        .eq('business_date', businessDate),
      db
        .from('due_receivables')
        .select('*')
        .eq('original_business_date', businessDate),
      db
        .from('due_receivables')
        .select('*')
        .in('status', ['open', 'partially_settled'])
        .order('original_business_date', { ascending: false })
        .limit(50),
      db
        .from('daily_cash_drawer_entries')
        .select('*')
        .eq('approval_status', 'pending_approval')
        .order('business_date', { ascending: false })
        .limit(50),
      db
        .from('employees')
        .select('id, name, name_hi, department_id, team_id, role_id, employment_status, department:departments(name), role:employee_roles(name)')
        .eq('employment_status', 'Active')
        .order('name'),
      db
        .from('vendors')
        .select('id, name, name_hi, supplier_categories')
        .eq('is_active', true)
        .order('name'),
      db
        .from('expense_categories')
        .select('id, name, name_hi, display_order')
        .eq('is_active', true)
        .order('display_order', { ascending: true })
        .order('name', { ascending: true }),
      db
        .from('attendance')
        .select('employee_id, status')
        .eq('business_date', businessDate),
      db.from('paytm_pos_master').select('*'),
    ]);

    const dayOrders = (dayOrdersRes.data || []).filter((o: any) => o.status === 'Success');
    const execSummary = execSummaryRes.data;
    const paytmTxns = paytmTxnsRes.data || [];
    const paytmTxnIds = paytmTxns.map((t: any) => t.id);

    const allocsRes =
      paytmTxnIds.length > 0
        ? await db
            .from('paytm_transaction_allocations')
            .select('*')
            .in('paytm_transaction_id', paytmTxnIds)
        : { data: [] };
    const allocs = allocsRes.data || [];

    const allocsByTxn = new Map<string, any[]>();
    for (const a of allocs) {
      const list = allocsByTxn.get(a.paytm_transaction_id) || [];
      list.push(a);
      allocsByTxn.set(a.paytm_transaction_id, list);
    }

    // Aggregate Paytm allocations & 3 distinct figures
    let allocBillPayment = 0;
    let allocSameDayReversal = 0;
    let allocDigitalTip = 0;
    let allocBookingAdvance = 0;
    let allocDueCollection = 0;
    let allocPriorDayRefund = 0;
    let allocAdvanceRefund = 0;
    let paytmCardForBills = 0;

    const txnMap = new Map<string, any>();
    for (const t of paytmTxns) txnMap.set(t.id, t);

    for (const a of allocs) {
      const amt = Number(a.amount) || 0;
      const txn = txnMap.get(a.paytm_transaction_id);
      if (a.allocation_type === 'bill_payment') {
        allocBillPayment += amt;
        if (txn?.mode_group === 'Card') paytmCardForBills += amt;
      } else if (a.allocation_type === 'same_day_reversal') {
        allocSameDayReversal += amt;
        if (txn?.mode_group === 'Card') paytmCardForBills -= amt;
      } else if (a.allocation_type === 'digital_tip') allocDigitalTip += amt;
      else if (a.allocation_type === 'booking_advance') allocBookingAdvance += amt;
      else if (a.allocation_type === 'due_collection') allocDueCollection += amt;
      else if (a.allocation_type === 'prior_day_refund') allocPriorDayRefund += amt;
      else if (a.allocation_type === 'advance_refund') allocAdvanceRefund += amt;
    }

    let paytmNetTxnValue = 0;
    let paytmExpectedNetPayable = 0;
    let paytmMdrTotal = 0;
    let paytmGstOnFeeTotal = 0;
    let unresolvedPaytmCount = 0;
    let unresolvedPaytmAmount = 0;
    let unresolvedOpAcquiring = 0;

    const modeMap = new Map<string, { payment_mode: string; mode_group: string; count: number; gross: number; commission: number; gst: number; fee: number; expected_net: number; schemes: Record<string, number> }>();
    const unresolvedTxns: any[] = [];

    for (const t of paytmTxns) {
      const amt = Number(t.amount) || 0;
      const comm = Number(t.commission) || 0;
      const gst = Number(t.gst_on_fee) || 0;
      const expNet = Number(t.expected_net_amount) || 0;
      paytmNetTxnValue += amt;
      paytmExpectedNetPayable += expNet;
      paytmMdrTotal += comm;
      paytmGstOnFeeTotal += gst;

      if (t.allocation_status !== 'resolved') {
        unresolvedPaytmCount += 1;
        unresolvedPaytmAmount += Number(t.unallocated_amount) || 0;
        if (t.transaction_type === 'ACQUIRING') {
          unresolvedOpAcquiring += Number(t.unallocated_amount) || 0;
        }
        unresolvedTxns.push({
          ...t,
          allocations: allocsByTxn.get(t.id) || [],
        });
      }

      const modeKey = String(t.payment_mode || 'UPI');
      let grp = modeMap.get(modeKey);
      if (!grp) {
        grp = { payment_mode: modeKey, mode_group: t.mode_group || 'UPI', count: 0, gross: 0, commission: 0, gst: 0, fee: 0, expected_net: 0, schemes: {} };
        modeMap.set(modeKey, grp);
      }
      grp.count += 1;
      grp.gross = round2(grp.gross + amt);
      grp.commission = round2(grp.commission + comm);
      grp.gst = round2(grp.gst + gst);
      grp.fee = round2(grp.fee + comm + gst);
      grp.expected_net = round2(grp.expected_net + expNet);
      const sch = t.card_scheme || 'STANDARD';
      grp.schemes[sch] = (grp.schemes[sch] || 0) + 1;
    }

    const totalBankSettledToday = round2(
      (paytmSettleRes.data || []).reduce((s: number, se: any) => s + (Number(se.settled_amount) || 0), 0)
    );

    // Petpooja Daily Sales & Dynamic Meal Slots / Activities
    let ppGrossSales = Number(execSummary?.grand_total ?? 0);
    let ppNetSales = Number(execSummary?.net_sales ?? 0);
    let ppDiscount = Number(execSummary?.discount ?? 0);
    let ppGst = Number(execSummary?.total_gst ?? execSummary?.total_tax ?? 0);
    let ppRoundOff = Number(execSummary?.round_off ?? 0);
    let ppCash = Number(execSummary?.payment_cash ?? 0);
    let ppUpi = Number(execSummary?.payment_upi ?? 0);
    let ppCard = Number(execSummary?.payment_card ?? 0);
    let ppDueNew = Number(execSummary?.payment_due ?? 0);
    let ppLanchoOnline = Number(execSummary?.payment_lancho ?? 0);

    let breakfast = 0;
    let lunch = 0;
    let dinner = 0;
    let lateNight = 0;
    let takeAway = 0;
    let dineInPax = 0;
    const activityMap = new Map<string, { name: string; taxable: number; gross: number }>();

    const dueOrders: any[] = [];
    const captainBillsSet = new Set<string>();

    if (dayOrders.length > 0) {
      let ordGrossSum = 0;
      let ordNetSum = 0;
      let ordDiscSum = 0;
      let ordTaxSum = 0;
      let ordRoundSum = 0;
      let ordCash = 0;
      let ordUpi = 0;
      let ordCard = 0;
      let ordDue = 0;
      let ordLancho = 0;

      for (const o of dayOrders) {
        const gt = Number(o.grand_total) || 0;
        const net = Number(o.net_sales) || 0;
        const disc = Number(o.discount_amount) || 0;
        const tax = Number(o.tax_amount) || 0;
        const ro = Number(o.round_off) || 0;
        ordGrossSum += gt;
        ordNetSum += net;
        ordDiscSum += disc;
        ordTaxSum += tax;
        ordRoundSum += ro;

        if (o.captain_name) captainBillsSet.add(String(o.captain_name).trim().toLowerCase());

        const ptLower = String(o.payment_type || '').toLowerCase();
        if (isLanchoOrder(o)) {
          ordLancho += gt;
        } else if (ptLower.includes('due')) {
          ordDue += gt;
          dueOrders.push(o);
        } else if (ptLower.includes('upi')) {
          ordUpi += gt;
        } else if (ptLower.includes('card')) {
          ordCard += gt;
        } else if (ptLower.includes('cash')) {
          ordCash += gt;
        }

        if (isSnacksStallOrder(o)) {
          const name = 'Cold Drink & Ice Cream';
          const prev = activityMap.get(name) || { name, taxable: 0, gross: 0 };
          prev.taxable = round2(prev.taxable + net);
          prev.gross = round2(prev.gross + gt);
          activityMap.set(name, prev);
        } else if (isTakeawayOrder(o)) {
          takeAway += net;
        } else if (!isLanchoOrder(o)) {
          dineInPax += Number(o.covers_pax) || 0;
          const hr = getIstHourFromTimestamp(o.order_timestamp);
          if (hr >= 6 && hr < 12) breakfast += net;
          else if (hr >= 12 && hr < 17) lunch += net;
          else if (hr >= 17 && hr < 24) dinner += net;
          else lateNight += net;
        }
      }

      if (!execSummary) {
        ppGrossSales = round2(ordGrossSum);
        ppNetSales = round2(ordNetSum);
        ppDiscount = round2(ordDiscSum);
        ppGst = round2(ordTaxSum);
        ppRoundOff = round2(ordRoundSum);
        ppCash = round2(ordCash);
        ppUpi = round2(ordUpi);
        ppCard = round2(ordCard);
        ppDueNew = round2(ordDue);
        ppLanchoOnline = round2(ordLancho);
      } else {
        if (ppDueNew === 0 && ordDue > 0) ppDueNew = round2(ordDue);
        if (ppLanchoOnline === 0 && ordLancho > 0) ppLanchoOnline = round2(ordLancho);
      }
    }

    // Authoritative Gross MTD sums (Restaurant MTD + Sum(Activities MTD) === Grand MTD)
    let restaurantMtdGross = 0;
    const activityMtdGrossByName: Record<string, number> = {};
    const mtdOrders = mtdOrdersRes.data || [];
    if (mtdOrders.length > 0) {
      for (const o of mtdOrders) {
        const gt = Number(o.grand_total) || 0;
        if (isSnacksStallOrder(o)) {
          const name = 'Cold Drink & Ice Cream';
          activityMtdGrossByName[name] = round2((activityMtdGrossByName[name] || 0) + gt);
        } else {
          restaurantMtdGross = round2(restaurantMtdGross + gt);
        }
      }
    } else if (mtdExecRes.data && mtdExecRes.data.length > 0) {
      for (const e of mtdExecRes.data) {
        restaurantMtdGross = round2(restaurantMtdGross + (Number(e.grand_total) || 0));
      }
    }
    const activityMtdSum = Object.values(activityMtdGrossByName).reduce((s, v) => s + v, 0);
    const grandMtdGross = round2(restaurantMtdGross + activityMtdSum);

    // Prior advances applied to today's event bills (Cash OR UPI)
    const priorAdvancesAppliedToday = round2(
      (advSettlementsTodayRes.data || [])
        .filter((s: any) => s.settlement_type === 'applied_to_bill')
        .reduce((sum: number, s: any) => sum + (Number(s.amount) || 0), 0)
    );

    // Tagged due bills for today
    const taggedInvoices = new Set((dueReceivablesTodayRes.data || []).map((d: any) => d.invoice_no));
    const untaggedDueOrders = dueOrders.filter((o: any) => !taggedInvoices.has(o.invoice_no));

    // Waiter tips & soft attendance flag
    const waiterTips = waiterTipsRes.data || [];
    const attendanceByEmp = new Map<string, string>();
    for (const a of attendanceTodayRes.data || []) {
      attendanceByEmp.set(a.employee_id, a.status);
    }

    const activeEmployees = employeesRes.data || [];
    const serviceStaff = activeEmployees.filter((e: any) => {
      const deptName = String(e.department?.name || '').toLowerCase();
      const roleName = String(e.role?.name || '').toLowerCase();
      return (
        deptName.includes('service') ||
        roleName.includes('waiter') ||
        roleName.includes('steward') ||
        roleName.includes('captain')
      );
    });

    const softAbsentWaiterIds: string[] = [];
    if (attendanceByEmp.size > 0) {
      for (const s of serviceStaff) {
        const att = attendanceByEmp.get(s.id);
        const empNameLower = String(s.name || '').trim().toLowerCase();
        if (att === 'A' && !captainBillsSet.has(empNameLower)) {
          softAbsentWaiterIds.push(s.id);
        }
      }
    }

    const carriedOpeningFloat = round2(Number(priorClosingRes.data?.closing_cash_after_tips ?? 0));
    const closingRow = closingRes.data;
    const effectiveOpeningFloat = closingRow
      ? round2(Number(closingRow.opening_float ?? carriedOpeningFloat))
      : carriedOpeningFloat;

    const recon = computeCashDeskReconciliation({
      businessDate,
      paytmStrictCutoverDate,
      varianceTolerance: cashVarianceTolerance,
      openingFloat: effectiveOpeningFloat,
      ppGrossSales,
      ppDueNew,
      ppLanchoOnline,
      ppUpi,
      ppCard,
      priorAdvancesAppliedToday,
      paytm: {
        alloc_bill_payment: round2(allocBillPayment),
        alloc_same_day_reversal: round2(allocSameDayReversal),
        alloc_digital_tip: round2(allocDigitalTip),
        alloc_booking_advance: round2(allocBookingAdvance),
        alloc_due_collection: round2(allocDueCollection),
        alloc_prior_day_refund: round2(allocPriorDayRefund),
        alloc_advance_refund: round2(allocAdvanceRefund),
        paytm_card_for_bills: round2(paytmCardForBills),
        unresolved_paytm_count: unresolvedPaytmCount,
        unresolved_paytm_amount: round2(unresolvedPaytmAmount),
        unresolved_operating_acquiring: round2(unresolvedOpAcquiring),
      },
      waiterTips,
      drawerEntries: drawerEntriesRes.data || [],
      blindCountSubmitted: Boolean(closingRow?.blind_count_submitted_at),
      countedCashBeforeTips:
        closingRow?.counted_cash_before_tips != null
          ? Number(closingRow.counted_cash_before_tips)
          : null,
      untaggedDueBillsCount: untaggedDueOrders.length,
      varianceNote: closingRow?.variance_note || null,
    });

    const smartSuggestions = suggestPaytmAllocations(
      unresolvedTxns,
      dayOrders,
      recon.loggedDigitalTips
    );

    const activitiesList = Array.from(activityMap.values());
    const activityTaxableSum = activitiesList.reduce((s, a) => s + a.taxable, 0);

    return NextResponse.json({
      businessDate,
      defaultBusinessDate: defaultBizDate,
      isLateNightWindow,
      rolloverTime,
      settings: {
        cashierSelfExpenseLimit,
        cashVarianceTolerance,
        paytmStrictCutoverDate,
      },
      auth: {
        userId: auth.user.id,
        roleName: auth.roleName,
        isAdmin: auth.isAdmin,
        isGmOrAdmin: auth.isGmOrAdmin,
        canWriteCashDesk: auth.canWriteCashDesk,
      },
      carriedOpeningFloat,
      effectiveOpeningFloat,
      closing: closingRow || null,
      sales: {
        hasSalesData: Boolean(execSummary || dayOrders.length > 0),
        ppGrossSales,
        ppNetSales,
        ppDiscount,
        ppGst,
        ppRoundOff,
        ppCash,
        ppUpi,
        ppCard,
        ppDueNew,
        ppLanchoOnline,
        breakfast: round2(breakfast),
        lunch: round2(lunch),
        dinner: round2(dinner),
        lateNight: round2(lateNight),
        takeAway: round2(takeAway),
        taxableSale: round2(ppNetSales - activityTaxableSum),
        activities: activitiesList,
        restaurantMtdGross,
        activityMtdGrossByName,
        grandMtdGross,
        dineInPax,
        dayOrders: dayOrders.map((o: any) => ({
          id: o.id,
          invoice_no: o.invoice_no,
          grand_total: Number(o.grand_total) || 0,
          payment_type: o.payment_type,
          customer_name: o.customer_name,
        })),
      },
      paytm: {
        posMaster: posMasterRes.data || [],
        txnCount: paytmTxns.length,
        netTxnValue: round2(paytmNetTxnValue),
        expectedNetPayable: round2(paytmExpectedNetPayable),
        totalBankSettledToday,
        mdrTotal: round2(paytmMdrTotal),
        gstOnFeeTotal: round2(paytmGstOnFeeTotal),
        totalFee: round2(paytmMdrTotal + paytmGstOnFeeTotal),
        unresolvedCount: unresolvedPaytmCount,
        unresolvedAmount: round2(unresolvedPaytmAmount),
        modeBreakdown: Array.from(modeMap.values()).sort((a, b) => Math.abs(b.gross) - Math.abs(a.gross)),
        unresolvedTxns,
        suggestions: smartSuggestions,
      },
      waiterTips,
      deferredTipsPrior: deferredTipsRes.data || [],
      softAbsentWaiterIds,
      drawerEntries: drawerEntriesRes.data || [],
      openFloats: openFloatsRes.data || [],
      heldAdvances: heldAdvancesRes.data || [],
      dueOrders,
      dueReceivablesToday: dueReceivablesTodayRes.data || [],
      untaggedDueOrders,
      openDues: openDuesRes.data || [],
      pendingApprovals: pendingApprovalsRes.data || [],
      priorAdvancesAppliedToday,
      reconciliation: recon,
      master: {
        serviceStaff: serviceStaff.length > 0 ? serviceStaff : activeEmployees,
        allEmployees: activeEmployees,
        vendors: vendorsRes.data || [],
        expenseCategories: expCatsRes.data || [],
      },
    });
  } catch (err: any) {
    console.error('Cash Desk GET error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to load Cash Desk.' }, { status: 500 });
  }
}
