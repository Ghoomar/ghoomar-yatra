import { SupabaseClient } from '@supabase/supabase-js';
import {
  computeCancelledKotLeakage,
  CancelledKotLeakageSummary,
} from '@/lib/inventory/variance';
import { getOrderBusinessUnit } from '@/lib/sales/business-units';
import { BillIndicators } from '@/lib/types/sales';
import { loadCanonicalMenuLookup, resolveCanonicalMenuItem } from '@/lib/sales/canonical-menu';
import { buildPersonHindiLookup, resolveLocalizedPersonName } from '@/lib/i18n/master-data';
import { suggestHindiName } from '@/lib/i18n/suggest-hindi';

export interface CrossReportInsightsResponse {
  success: true;
  dateRange: { start: string; end: string };
  cancelledKotLeakage: CancelledKotLeakageSummary;
  revenueLeakageAudit: {
    complimentary: {
      count: number;
      totalValue: number;
      blankReasonCount: number;
      byReason: Array<{ reason: string; count: number; totalValue: number }>;
    };
    discounts: {
      count: number;
      totalDiscount: number;
      blankReasonCount: number;
      byReason: Array<{ reason: string; count: number; totalDiscount: number }>;
      byBiller: Array<{
        biller: string;
        biller_hi?: string | null;
        count: number;
        totalDiscount: number;
        blankReasonCount: number;
      }>;
    };
    reprints: {
      totalReprintedBills: number;
      highReprintBillsCount: number;
      editedReprintsCount: number;
      pureReprintsCount: number;
      timingBurstCount: number;
      highReprintBills: Array<{
        business_date: string;
        invoice_no: string;
        print_count: number;
        has_timing_burst: boolean;
        is_edited_reprint: boolean;
        payment_type: string | null;
        biller: string | null;
        biller_hi?: string | null;
        grand_total: number | null;
      }>;
    };
    itemAudits: {
      totalCount: number;
      afterPrintCount: number;
      afterSettleCount: number;
      cashPostPrintDeletionsCount: number;
      highRiskEvents: Array<{
        id: string;
        business_date: string;
        invoice_no: string;
        item_name: string;
        item_name_hi?: string | null;
        item_status: string;
        when_modified: string;
        payment_type: string | null;
        by_user: string | null;
        by_user_hi?: string | null;
        old_value: string;
        new_value: string;
        reason: string | null;
        delay_after_print_mins: number | null;
        item_modified_at: string;
        priority_tier: 'critical_after_settle_or_cash_delete' | 'after_print_edit' | 'other';
      }>;
    };
  };
  dues: {
    totalBillsWithDues: number;
    totalRemainingAmount: number;
    agingBuckets: {
      '0-15d': { count: number; amount: number };
      '16-30d': { count: number; amount: number };
      '30d+': { count: number; amount: number };
    };
    rows: Array<{
      id: string;
      business_date: string;
      invoice_no: string;
      customer_name: string | null;
      customer_phone: string | null;
      settled_by: string | null;
      settled_by_hi?: string | null;
      total_amount: number;
      received_amount: number;
      remaining_amount: number;
      age_days: number;
      bucket: '0-15d' | '16-30d' | '30d+';
      sales_order_id: string | null;
    }>;
  };
  staffingProductivity: {
    activeStaffDaysCount: number;
    totalAttendancePayrollCost: number;
    totalNetSales: number;
    laborCostPctOfSales: number | null;
    avgServiceCoversPerStaff: number | null;
    avgTurnaroundMins: number | null;
    dailyRows: Array<{
      business_date: string;
      active_staff_count: number;
      service_staff_count: number;
      kitchen_staff_count: number;
      daily_labor_cost: number;
      net_sales: number;
      labor_cost_pct: number | null;
      dine_in_covers: number;
      covers_per_service_staff: number | null;
      avg_turnaround_mins: number | null;
    }>;
    absentCaptainAlerts: Array<{
      business_date: string;
      captain_name: string;
      captain_name_hi?: string | null;
      employee_id: string;
      attendance_status: string;
      bill_count: number;
      invoice_nos: string[];
      total_net_sales: number;
    }>;
  };
}

function r2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function normalizeStaffName(name: string | null | undefined): string {
  return String(name || '')
    .replace(/\s*\((inactive|left)\)\s*$/i, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

async function fetchAllInDateRange<T = any>(
  supabase: SupabaseClient,
  table: string,
  selectCols: string,
  startDate: string,
  endDate: string,
  extraFilter?: (q: any) => any
): Promise<T[]> {
  const PAGE_SIZE = 1000;
  let offset = 0;
  const rows: T[] = [];
  while (true) {
    let q = supabase
      .from(table)
      .select(selectCols)
      .gte('business_date', startDate)
      .lte('business_date', endDate);
    if (extraFilter) {
      q = extraFilter(q);
    }
    const { data, error } = await q.range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    rows.push(...(data as T[]));
    if (data.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }
  return rows;
}

export async function getCrossReportInsights(
  supabase: SupabaseClient,
  startDate: string,
  endDate: string,
  canViewCosts: boolean = true
): Promise<CrossReportInsightsResponse> {
  const [
    cancelledLeakageRes,
    compRows,
    discRows,
    printRows,
    auditRows,
    dueRows,
    orderRows,
    kotRows,
    attendanceRows,
    empRes,
    profileRes,
    canonicalLookup,
  ] = await Promise.all([
    computeCancelledKotLeakage(supabase, startDate, endDate, canViewCosts),
    fetchAllInDateRange<any>(
      supabase,
      'sales_complimentary_orders',
      'id, business_date, order_no, reason, grand_total, sales_order_id',
      startDate,
      endDate
    ),
    fetchAllInDateRange<any>(
      supabase,
      'sales_discounted_orders',
      'id, business_date, order_no, biller_name, reason, discount_amount, grand_total, sales_order_id',
      startDate,
      endDate
    ),
    fetchAllInDateRange<any>(
      supabase,
      'sales_order_print_counts',
      'id, business_date, invoice_no, print_count, has_timing_burst, sales_order_id',
      startDate,
      endDate
    ),
    fetchAllInDateRange<any>(
      supabase,
      'sales_order_item_audits',
      'id, business_date, invoice_no, payment_type, item_name, item_modified_at, by_user, old_value, new_value, item_status, when_modified, reason, delay_after_print_mins, sales_order_id',
      startDate,
      endDate
    ),
    fetchAllInDateRange<any>(
      supabase,
      'sales_due_payments',
      'id, business_date, invoice_no, customer_name, customer_phone, settled_by, total_amount, received_amount, remaining_amount, sales_order_id',
      startDate,
      endDate,
      (q) => q.gt('remaining_amount', 0)
    ),
    fetchAllInDateRange<any>(
      supabase,
      'sales_orders',
      'id, business_date, invoice_no, order_timestamp, biller, kot_numbers, payment_type, order_type, area, status, captain_name, customer_phone, covers_pax, net_sales, grand_total',
      startDate,
      endDate
    ),
    fetchAllInDateRange<any>(
      supabase,
      'sales_kot_items',
      'business_date, kot_id, punch_time, sales_order_id',
      startDate,
      endDate
    ),
    fetchAllInDateRange<any>(
      supabase,
      'attendance',
      'employee_id, business_date, status, shift_multiplier',
      startDate,
      endDate
    ),
    supabase
      .from('employees')
      .select(`
        id,
        name,
        name_hi,
        monthly_salary,
        is_attendance_exempt,
        department:departments(name),
        role:employee_roles(name)
      `),
    supabase.from('profiles').select('full_name, name_hi'),
    loadCanonicalMenuLookup(supabase),
  ]);

  if (empRes.error) throw empRes.error;
  const employees = empRes.data || [];
  const personHiLookup = buildPersonHindiLookup([
    ...employees,
    ...(profileRes.data || []),
  ]);
  const resolveDishHi = (rawName: string | null | undefined): string | null => {
    if (!rawName) return null;
    return (
      resolveCanonicalMenuItem(rawName, canonicalLookup)?.name_hi ||
      suggestHindiName(rawName, 'menu_item').suggestion ||
      null
    );
  };
  const resolvePersonHi = (rawName: string | null | undefined): string | null => {
    if (!rawName) return null;
    return resolveLocalizedPersonName(rawName, 'hi', personHiLookup) || null;
  };

  // Map orders by (business_date|invoice_no) and id
  const orderByDateInv = new Map<string, any>();
  const orderById = new Map<string, any>();
  for (const o of orderRows) {
    const biz = String(o.business_date).slice(0, 10);
    orderByDateInv.set(`${biz}|${String(o.invoice_no || '').trim()}`, o);
    orderById.set(o.id, o);
  }

  // ---------------------------------------------------------------------------
  // 1. Revenue Leakage & Audit Panel
  // ---------------------------------------------------------------------------
  // 1a. Complimentary Orders
  let compTotalValue = 0;
  let compBlankReasonCount = 0;
  const compByReasonMap = new Map<string, { reason: string; count: number; totalValue: number }>();
  for (const c of compRows) {
    const val = Number(c.grand_total || 0);
    compTotalValue += val;
    const rawReason = String(c.reason || '').trim();
    if (!rawReason) compBlankReasonCount++;
    const label = rawReason || 'Unspecified';
    const cur = compByReasonMap.get(label) || { reason: label, count: 0, totalValue: 0 };
    cur.count += 1;
    cur.totalValue = r2(cur.totalValue + val);
    compByReasonMap.set(label, cur);
  }

  // 1b. Discounted Orders
  let discTotal = 0;
  let discBlankReasonCount = 0;
  const discByReasonMap = new Map<string, { reason: string; count: number; totalDiscount: number }>();
  const discByBillerMap = new Map<
    string,
    { biller: string; count: number; totalDiscount: number; blankReasonCount: number }
  >();
  for (const d of discRows) {
    const amt = Number(d.discount_amount || 0);
    discTotal += amt;
    const rawReason = String(d.reason || '').trim();
    const isBlank = !rawReason;
    if (isBlank) discBlankReasonCount++;
    const reasonLabel = rawReason || 'Unspecified';
    const rCur = discByReasonMap.get(reasonLabel) || {
      reason: reasonLabel,
      count: 0,
      totalDiscount: 0,
    };
    rCur.count += 1;
    rCur.totalDiscount = r2(rCur.totalDiscount + amt);
    discByReasonMap.set(reasonLabel, rCur);

    const biller = String(d.biller_name || '').trim() || 'Unknown';
    const bCur = discByBillerMap.get(biller) || {
      biller,
      count: 0,
      totalDiscount: 0,
      blankReasonCount: 0,
    };
    bCur.count += 1;
    bCur.totalDiscount = r2(bCur.totalDiscount + amt);
    if (isBlank) bCur.blankReasonCount += 1;
    discByBillerMap.set(biller, bCur);
  }

  // 1c. Item Audits & Priority Tiers
  const auditInvoiceKeys = new Set<string>();
  const auditOrderIds = new Set<string>();
  let afterPrintCount = 0;
  let afterSettleCount = 0;
  let cashPostPrintDeletionsCount = 0;

  const highRiskEvents = auditRows.map((a) => {
    const biz = String(a.business_date).slice(0, 10);
    const inv = String(a.invoice_no || '').trim();
    const invKey = `${biz}|${inv}`;
    auditInvoiceKeys.add(invKey);
    if (a.sales_order_id) auditOrderIds.add(a.sales_order_id);

    const matchedOrder =
      (a.sales_order_id ? orderById.get(a.sales_order_id) : null) || orderByDateInv.get(invKey);
    const effectivePaymentType = a.payment_type || matchedOrder?.payment_type || null;
    const whenMod = String(a.when_modified || '').trim();
    const itemStatus = String(a.item_status || '').trim();

    const isAfterSettle = /after\s*settle/i.test(whenMod);
    const isAfterPrint = /after\s*print/i.test(whenMod);
    const isDeleted = /deleted|cancel/i.test(itemStatus);
    const isCash = /cash/i.test(String(effectivePaymentType || ''));

    if (isAfterPrint) afterPrintCount++;
    if (isAfterSettle) afterSettleCount++;
    if (isDeleted && isCash && (isAfterPrint || isAfterSettle)) {
      cashPostPrintDeletionsCount++;
    }

    let priority_tier: 'critical_after_settle_or_cash_delete' | 'after_print_edit' | 'other' = 'other';
    if (isAfterSettle || (isDeleted && isCash && (isAfterPrint || isAfterSettle))) {
      priority_tier = 'critical_after_settle_or_cash_delete';
    } else if (isAfterPrint) {
      priority_tier = 'after_print_edit';
    }

    return {
      id: a.id,
      business_date: biz,
      invoice_no: inv,
      item_name: a.item_name,
      item_name_hi: resolveDishHi(a.item_name),
      item_status: itemStatus,
      when_modified: whenMod,
      payment_type: effectivePaymentType,
      by_user: a.by_user || null,
      by_user_hi: resolvePersonHi(a.by_user),
      old_value: a.old_value ?? '',
      new_value: a.new_value ?? '',
      reason: a.reason || null,
      delay_after_print_mins:
        a.delay_after_print_mins !== null && a.delay_after_print_mins !== undefined
          ? Number(a.delay_after_print_mins)
          : null,
      item_modified_at: a.item_modified_at,
      priority_tier,
    };
  });

  const tierRank: Record<string, number> = {
    critical_after_settle_or_cash_delete: 0,
    after_print_edit: 1,
    other: 2,
  };
  highRiskEvents.sort((a, b) => {
    const tr = tierRank[a.priority_tier] - tierRank[b.priority_tier];
    if (tr !== 0) return tr;
    const aDel = /deleted/i.test(a.item_status) ? 0 : 1;
    const bDel = /deleted/i.test(b.item_status) ? 0 : 1;
    if (aDel !== bDel) return aDel - bDel;
    const delayDiff = (b.delay_after_print_mins ?? -1) - (a.delay_after_print_mins ?? -1);
    if (delayDiff !== 0) return delayDiff;
    return String(b.item_modified_at).localeCompare(String(a.item_modified_at));
  });

  // 1d. Reprints (Edited vs Pure Reprints + 3+ reprints + timing burst)
  let totalReprintedBills = 0;
  let highReprintBillsCount = 0;
  let editedReprintsCount = 0;
  let pureReprintsCount = 0;
  let timingBurstCount = 0;
  const highReprintBills: CrossReportInsightsResponse['revenueLeakageAudit']['reprints']['highReprintBills'] = [];

  for (const pc of printRows) {
    const biz = String(pc.business_date).slice(0, 10);
    const inv = String(pc.invoice_no || '').trim();
    const invKey = `${biz}|${inv}`;
    const printCount = Number(pc.print_count || 0);
    const hasBurst = Boolean(pc.has_timing_burst);
    if (hasBurst) timingBurstCount++;

    const isReprinted = printCount >= 2 || hasBurst;
    if (!isReprinted) continue;

    totalReprintedBills++;
    const isEdited =
      auditInvoiceKeys.has(invKey) || Boolean(pc.sales_order_id && auditOrderIds.has(pc.sales_order_id));
    if (isEdited) editedReprintsCount++;
    else pureReprintsCount++;

    if (printCount >= 3) highReprintBillsCount++;

    if (printCount >= 3 || hasBurst) {
      const matchedOrder =
        (pc.sales_order_id ? orderById.get(pc.sales_order_id) : null) || orderByDateInv.get(invKey);
      highReprintBills.push({
        business_date: biz,
        invoice_no: inv,
        print_count: printCount,
        has_timing_burst: hasBurst,
        is_edited_reprint: isEdited,
        payment_type: matchedOrder?.payment_type || null,
        biller: matchedOrder?.biller || null,
        biller_hi: resolvePersonHi(matchedOrder?.biller),
        grand_total:
          matchedOrder?.grand_total !== null && matchedOrder?.grand_total !== undefined
            ? Number(matchedOrder.grand_total)
            : null,
      });
    }
  }
  highReprintBills.sort((a, b) => b.print_count - a.print_count || b.business_date.localeCompare(a.business_date));

  // ---------------------------------------------------------------------------
  // 2. Customer Dues Aging Ledger (anchored to endDate: 0-15d, 16-30d, 30d+)
  // ---------------------------------------------------------------------------
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  const agingBuckets: CrossReportInsightsResponse['dues']['agingBuckets'] = {
    '0-15d': { count: 0, amount: 0 },
    '16-30d': { count: 0, amount: 0 },
    '30d+': { count: 0, amount: 0 },
  };
  let totalRemainingAmount = 0;

  const duesOutRows = dueRows
    .map((d) => {
      const biz = String(d.business_date).slice(0, 10);
      const bizMs = Date.parse(`${biz}T00:00:00Z`);
      const ageDays = Number.isFinite(endMs) && Number.isFinite(bizMs)
        ? Math.max(0, Math.round((endMs - bizMs) / 86400000))
        : 0;
      const bucket: '0-15d' | '16-30d' | '30d+' =
        ageDays <= 15 ? '0-15d' : ageDays <= 30 ? '16-30d' : '30d+';
      const remaining = r2(Number(d.remaining_amount || 0));

      totalRemainingAmount = r2(totalRemainingAmount + remaining);
      agingBuckets[bucket].count += 1;
      agingBuckets[bucket].amount = r2(agingBuckets[bucket].amount + remaining);

      return {
        id: d.id,
        business_date: biz,
        invoice_no: String(d.invoice_no || '').trim(),
        customer_name: d.customer_name || null,
        customer_phone: d.customer_phone || null,
        settled_by: d.settled_by || null,
        settled_by_hi: resolvePersonHi(d.settled_by),
        total_amount: r2(Number(d.total_amount || 0)),
        received_amount: r2(Number(d.received_amount || 0)),
        remaining_amount: remaining,
        age_days: ageDays,
        bucket,
        sales_order_id: d.sales_order_id || null,
      };
    })
    .sort((a, b) => b.age_days - a.age_days || b.remaining_amount - a.remaining_amount);

  // ---------------------------------------------------------------------------
  // 3. Staffing & Labor Productivity (excluding is_attendance_exempt = true)
  // ---------------------------------------------------------------------------
  const empById = new Map<string, any>();
  const empByNormName = new Map<string, any>();
  for (const e of employees) {
    empById.set(e.id, e);
    if (!e.is_attendance_exempt) {
      const norm = normalizeStaffName(e.name);
      if (norm && !empByNormName.has(norm)) {
        empByNormName.set(norm, e);
      }
    }
  }

  // Group KOT punch times for turnaround calculation
  const kotsByOrderId = new Map<string, number[]>();
  const kotsByDateKot = new Map<string, number[]>();
  for (const k of kotRows) {
    const ms = new Date(k.punch_time).getTime();
    if (!Number.isFinite(ms)) continue;
    const biz = String(k.business_date).slice(0, 10);
    if (k.sales_order_id) {
      const arr = kotsByOrderId.get(k.sales_order_id) || [];
      arr.push(ms);
      kotsByOrderId.set(k.sales_order_id, arr);
    }
    const dk = `${biz}|${String(k.kot_id || '').trim()}`;
    const arr2 = kotsByDateKot.get(dk) || [];
    arr2.push(ms);
    kotsByDateKot.set(dk, arr2);
  }

  // Group orders by date & check absent captain alerts
  const attendanceByEmpDate = new Map<string, any>();
  const activeAttByDate = new Map<string, any[]>();
  for (const a of attendanceRows) {
    const emp = empById.get(a.employee_id);
    if (!emp || emp.is_attendance_exempt === true) continue;
    const biz = String(a.business_date).slice(0, 10);
    attendanceByEmpDate.set(`${a.employee_id}|${biz}`, a);
    const st = String(a.status || '');
    const mult = Number(a.shift_multiplier ?? 0);
    if (['FD', 'HD', 'Present', 'Half Day', '2P'].includes(st) || mult > 0) {
      const list = activeAttByDate.get(biz) || [];
      list.push({ ...a, emp });
      activeAttByDate.set(biz, list);
    }
  }

  const salesByDate = new Map<
    string,
    { netSales: number; dineInCovers: number; turnaroundSum: number; turnaroundCount: number }
  >();
  const absentCapMap = new Map<
    string,
    {
      business_date: string;
      captain_name: string;
      employee_id: string;
      attendance_status: string;
      bill_count: number;
      invoice_nos: string[];
      total_net_sales: number;
    }
  >();

  for (const o of orderRows) {
    const biz = String(o.business_date).slice(0, 10);
    if (o.status === 'Cancelled') continue;

    const dayStats = salesByDate.get(biz) || {
      netSales: 0,
      dineInCovers: 0,
      turnaroundSum: 0,
      turnaroundCount: 0,
    };
    const orderNet = Number(o.net_sales || 0);
    dayStats.netSales += orderNet;
    if (getOrderBusinessUnit(o) === 'Dine In') {
      dayStats.dineInCovers += Number(o.covers_pax || 0);
    }

    // Turnaround duration: First KOT Punch -> Bill Print / Settlement
    const punchTimes: number[] = [];
    const byId = kotsByOrderId.get(o.id);
    if (byId) punchTimes.push(...byId);
    if (o.kot_numbers) {
      for (const tok of String(o.kot_numbers).split(',')) {
        const k = tok.trim();
        if (!k) continue;
        const hits = kotsByDateKot.get(`${biz}|${k}`);
        if (hits) punchTimes.push(...hits);
      }
    }
    if (punchTimes.length > 0 && o.order_timestamp) {
      const firstPunch = Math.min(...punchTimes);
      const settleMs = new Date(o.order_timestamp).getTime();
      if (Number.isFinite(settleMs)) {
        const diffMins = (settleMs - firstPunch) / 60000;
        if (diffMins >= 0 && diffMins <= 720) {
          dayStats.turnaroundSum += diffMins;
          dayStats.turnaroundCount += 1;
        }
      }
    }
    salesByDate.set(biz, dayStats);

    // Absent-captain billing alert
    const rawCap = String(o.captain_name || '').trim();
    if (rawCap) {
      const emp = empByNormName.get(normalizeStaffName(rawCap));
      if (emp) {
        const att = attendanceByEmpDate.get(`${emp.id}|${biz}`);
        if (att && String(att.status) === 'Absent') {
          const alertKey = `${biz}|${emp.id}`;
          const cur = absentCapMap.get(alertKey) || {
            business_date: biz,
            captain_name: rawCap,
            employee_id: emp.id,
            attendance_status: att.status,
            bill_count: 0,
            invoice_nos: [] as string[],
            total_net_sales: 0,
          };
          cur.bill_count += 1;
          cur.invoice_nos.push(String(o.invoice_no || '').trim());
          cur.total_net_sales = r2(cur.total_net_sales + orderNet);
          absentCapMap.set(alertKey, cur);
        }
      }
    }
  }

  const allDates = Array.from(new Set([...activeAttByDate.keys(), ...salesByDate.keys()])).sort();
  let activeStaffDaysCount = 0;
  let totalAttendancePayrollCost = 0;
  let totalNetSales = 0;
  let totalDineInCovers = 0;
  let totalServiceStaffDays = 0;
  let totalTurnaroundSum = 0;
  let totalTurnaroundCount = 0;

  const dailyRows: CrossReportInsightsResponse['staffingProductivity']['dailyRows'] = [];

  for (const biz of allDates) {
    const activeAtt = activeAttByDate.get(biz) || [];
    const daySales = salesByDate.get(biz) || {
      netSales: 0,
      dineInCovers: 0,
      turnaroundSum: 0,
      turnaroundCount: 0,
    };

    const [yStr, mStr] = biz.split('-');
    const daysInMonth = new Date(Number(yStr), Number(mStr), 0).getDate() || 30;

    let serviceCount = 0;
    let kitchenCount = 0;
    let dailyLaborCost = 0;

    for (const a of activeAtt) {
      const emp = a.emp;
      const deptName = String((Array.isArray(emp.department) ? emp.department[0]?.name : emp.department?.name) || '').toLowerCase();
      const roleName = String((Array.isArray(emp.role) ? emp.role[0]?.name : emp.role?.name) || '').toLowerCase();

      if (/service/.test(deptName) || /captain|waiter|bain marie/.test(roleName)) {
        serviceCount++;
      } else if (/kitchen/.test(deptName) || /chef|maharaj|tandoor/.test(roleName)) {
        kitchenCount++;
      }

      const mult =
        Number(a.shift_multiplier) > 0
          ? Number(a.shift_multiplier)
          : a.status === 'HD' || a.status === 'Half Day'
            ? 0.5
            : 1;
      dailyLaborCost += (Number(emp.monthly_salary || 0) / daysInMonth) * mult;
    }

    const activeCount = activeAtt.length;
    const netSales = r2(daySales.netSales);
    const roundedCost = r2(dailyLaborCost);

    activeStaffDaysCount += activeCount;
    totalAttendancePayrollCost = r2(totalAttendancePayrollCost + roundedCost);
    totalNetSales = r2(totalNetSales + netSales);
    totalDineInCovers += daySales.dineInCovers;
    totalServiceStaffDays += serviceCount;
    totalTurnaroundSum += daySales.turnaroundSum;
    totalTurnaroundCount += daySales.turnaroundCount;

    dailyRows.push({
      business_date: biz,
      active_staff_count: activeCount,
      service_staff_count: serviceCount,
      kitchen_staff_count: kitchenCount,
      daily_labor_cost: roundedCost,
      net_sales: netSales,
      labor_cost_pct: netSales > 0 ? Math.round((roundedCost / netSales) * 1000) / 10 : null,
      dine_in_covers: daySales.dineInCovers,
      covers_per_service_staff:
        serviceCount > 0 ? Math.round((daySales.dineInCovers / serviceCount) * 10) / 10 : null,
      avg_turnaround_mins:
        daySales.turnaroundCount > 0
          ? Math.round((daySales.turnaroundSum / daySales.turnaroundCount) * 10) / 10
          : null,
    });
  }

  // Enrich cancelled KOT dishes, raw materials, and server names with name_hi
  const enrichedCancelledLeakage: CancelledKotLeakageSummary = {
    ...cancelledLeakageRes.summary,
    dishes: cancelledLeakageRes.summary.dishes.map((d) => ({
      ...d,
      canonical_item_name_hi: resolveDishHi(d.canonical_item_name) || resolveDishHi(d.raw_item_name),
      servers_hi: (d.servers || []).map((s) => resolvePersonHi(s) || s),
    })) as any,
    raw_materials: cancelledLeakageRes.summary.raw_materials.map((rm) => {
      const inv = cancelledLeakageRes.invItemMap?.get(rm.item_id);
      return {
        ...rm,
        item_name_hi: inv?.name_hi || null,
      };
    }) as any,
  };

  return {
    success: true,
    dateRange: { start: startDate, end: endDate },
    cancelledKotLeakage: enrichedCancelledLeakage,
    revenueLeakageAudit: {
      complimentary: {
        count: compRows.length,
        totalValue: r2(compTotalValue),
        blankReasonCount: compBlankReasonCount,
        byReason: Array.from(compByReasonMap.values()).sort((a, b) => b.totalValue - a.totalValue),
      },
      discounts: {
        count: discRows.length,
        totalDiscount: r2(discTotal),
        blankReasonCount: discBlankReasonCount,
        byReason: Array.from(discByReasonMap.values()).sort((a, b) => b.totalDiscount - a.totalDiscount),
        byBiller: Array.from(discByBillerMap.values())
          .sort((a, b) => b.totalDiscount - a.totalDiscount)
          .map((b) => ({
            ...b,
            biller_hi: resolvePersonHi(b.biller),
          })),
      },
      reprints: {
        totalReprintedBills,
        highReprintBillsCount,
        editedReprintsCount,
        pureReprintsCount,
        timingBurstCount,
        highReprintBills,
      },
      itemAudits: {
        totalCount: auditRows.length,
        afterPrintCount,
        afterSettleCount,
        cashPostPrintDeletionsCount,
        highRiskEvents,
      },
    },
    dues: {
      totalBillsWithDues: duesOutRows.length,
      totalRemainingAmount: r2(totalRemainingAmount),
      agingBuckets,
      rows: duesOutRows,
    },
    staffingProductivity: {
      activeStaffDaysCount,
      totalAttendancePayrollCost: r2(totalAttendancePayrollCost),
      totalNetSales: r2(totalNetSales),
      laborCostPctOfSales:
        totalNetSales > 0 ? Math.round((totalAttendancePayrollCost / totalNetSales) * 1000) / 10 : null,
      avgServiceCoversPerStaff:
        totalServiceStaffDays > 0
          ? Math.round((totalDineInCovers / totalServiceStaffDays) * 10) / 10
          : null,
      avgTurnaroundMins:
        totalTurnaroundCount > 0
          ? Math.round((totalTurnaroundSum / totalTurnaroundCount) * 10) / 10
          : null,
      dailyRows,
      absentCaptainAlerts: Array.from(absentCapMap.values())
        .sort((a, b) => b.total_net_sales - a.total_net_sales || b.bill_count - a.bill_count)
        .map((a) => ({
          ...a,
          captain_name_hi: resolvePersonHi(a.captain_name),
        })),
    },
  };
}

/**
 * Shared lightweight BillIndicators hydrator for /api/finance/sales/bills and /api/finance/sales/forecast/history.
 */
export async function hydrateBillIndicators(
  supabase: SupabaseClient,
  orders: Array<{
    id: string;
    business_date: string;
    invoice_no: string;
    status?: string | null;
    kot_numbers?: string | null;
    tip_amount?: number | null;
    sub_order_type?: string | null;
    cancel_reason?: string | null;
    manual_edit?: any;
  }>
): Promise<Map<string, BillIndicators>> {
  const result = new Map<string, BillIndicators>();
  if (!orders || orders.length === 0) return result;

  const dates = orders.map((o) => String(o.business_date).slice(0, 10)).filter(Boolean).sort();
  if (dates.length === 0) return result;
  const minDate = dates[0];
  const maxDate = dates[dates.length - 1];

  const [kotRows, printRows, auditRows, dueRows, compRows, discRows] = await Promise.all([
    fetchAllInDateRange<any>(
      supabase,
      'sales_kot_items',
      'id, business_date, kot_id, item_status, sales_order_id',
      minDate,
      maxDate
    ),
    fetchAllInDateRange<any>(
      supabase,
      'sales_order_print_counts',
      'business_date, invoice_no, print_count, sales_order_id',
      minDate,
      maxDate
    ),
    fetchAllInDateRange<any>(
      supabase,
      'sales_order_item_audits',
      'business_date, invoice_no, when_modified, sales_order_id',
      minDate,
      maxDate
    ),
    fetchAllInDateRange<any>(
      supabase,
      'sales_due_payments',
      'business_date, invoice_no, remaining_amount, sales_order_id',
      minDate,
      maxDate
    ),
    fetchAllInDateRange<any>(
      supabase,
      'sales_complimentary_orders',
      'business_date, order_no, sales_order_id',
      minDate,
      maxDate
    ),
    fetchAllInDateRange<any>(
      supabase,
      'sales_discounted_orders',
      'business_date, order_no, sales_order_id',
      minDate,
      maxDate
    ),
  ]);

  const kotsByOrderId = new Map<string, any[]>();
  const kotsByDateKot = new Map<string, any[]>();
  for (const k of kotRows) {
    if (k.sales_order_id) {
      const arr = kotsByOrderId.get(k.sales_order_id) || [];
      arr.push(k);
      kotsByOrderId.set(k.sales_order_id, arr);
    }
    const key = `${String(k.business_date).slice(0, 10)}|${String(k.kot_id || '').trim()}`;
    const arr2 = kotsByDateKot.get(key) || [];
    arr2.push(k);
    kotsByDateKot.set(key, arr2);
  }

  const printByOrderId = new Map<string, number>();
  const printByDateInv = new Map<string, number>();
  for (const p of printRows) {
    const cnt = Number(p.print_count || 0);
    if (p.sales_order_id) printByOrderId.set(p.sales_order_id, cnt);
    printByDateInv.set(`${String(p.business_date).slice(0, 10)}|${String(p.invoice_no || '').trim()}`, cnt);
  }

  const auditsByOrderId = new Map<string, any[]>();
  const auditsByDateInv = new Map<string, any[]>();
  for (const a of auditRows) {
    if (a.sales_order_id) {
      const arr = auditsByOrderId.get(a.sales_order_id) || [];
      arr.push(a);
      auditsByOrderId.set(a.sales_order_id, arr);
    }
    const key = `${String(a.business_date).slice(0, 10)}|${String(a.invoice_no || '').trim()}`;
    const arr2 = auditsByDateInv.get(key) || [];
    arr2.push(a);
    auditsByDateInv.set(key, arr2);
  }

  const dueByOrderId = new Map<string, number>();
  const dueByDateInv = new Map<string, number>();
  for (const d of dueRows) {
    const rem = Number(d.remaining_amount || 0);
    if (d.sales_order_id) dueByOrderId.set(d.sales_order_id, rem);
    dueByDateInv.set(`${String(d.business_date).slice(0, 10)}|${String(d.invoice_no || '').trim()}`, rem);
  }

  const compOrderIds = new Set<string>();
  const compDateInvs = new Set<string>();
  for (const c of compRows) {
    if (c.sales_order_id) compOrderIds.add(c.sales_order_id);
    compDateInvs.add(`${String(c.business_date).slice(0, 10)}|${String(c.order_no || '').trim()}`);
  }

  const discOrderIds = new Set<string>();
  const discDateInvs = new Set<string>();
  for (const d of discRows) {
    if (d.sales_order_id) discOrderIds.add(d.sales_order_id);
    discDateInvs.add(`${String(d.business_date).slice(0, 10)}|${String(d.order_no || '').trim()}`);
  }

  for (const o of orders) {
    const biz = String(o.business_date).slice(0, 10);
    const inv = String(o.invoice_no || '').trim();
    const invKey = `${biz}|${inv}`;

    const matchedKotMap = new Map<string, any>();
    for (const k of kotsByOrderId.get(o.id) || []) {
      matchedKotMap.set(k.id, k);
    }
    if (o.kot_numbers) {
      for (const tok of String(o.kot_numbers).split(',')) {
        const kid = tok.trim();
        if (!kid) continue;
        for (const k of kotsByDateKot.get(`${biz}|${kid}`) || []) {
          matchedKotMap.set(k.id, k);
        }
      }
    }
    const matchedKots = Array.from(matchedKotMap.values());
    const matchedAudits =
      auditsByOrderId.get(o.id) || auditsByDateInv.get(invKey) || [];

    result.set(o.id, {
      hasKot: matchedKots.length > 0,
      cancelledKotCount: matchedKots.filter((k) => k.item_status === 'Cancelled').length,
      printCount: printByOrderId.get(o.id) ?? printByDateInv.get(invKey) ?? 0,
      hasAfterPrintEdit: matchedAudits.some((a) => /after\s*print/i.test(String(a.when_modified || ''))),
      hasAfterSettleEdit: matchedAudits.some((a) => /after\s*settle/i.test(String(a.when_modified || ''))),
      dueRemaining: dueByOrderId.get(o.id) ?? dueByDateInv.get(invKey) ?? 0,
      isComplimentary:
        compOrderIds.has(o.id) ||
        compDateInvs.has(invKey) ||
        o.status === 'Complimentary',
      hasDiscountRecord: discOrderIds.has(o.id) || discDateInvs.has(invKey),
      hasManualEdit: Boolean(o.manual_edit),
      tipAmount: Number(o.tip_amount || 0),
      subOrderType: o.sub_order_type || null,
      cancelReason: o.cancel_reason || null,
    });
  }

  return result;
}
