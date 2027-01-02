import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { getTodayBusinessDate } from '@/lib/utils';
import {
  buildRolling7DayDates,
  computeMonthlyPurchaseAnalytics,
  type MonthlyPurchaseHeaderInput,
  type PurchaseLineClassificationInput,
} from '@/lib/purchases/monthly-analytics';

export const dynamic = 'force-dynamic';

/**
 * GET /api/finance/purchases/analytics
 * Returns current-month summary (Total Purchase, Total Paid, Outstanding),
 * rolling 7-day stacked expenditure across 12 accounting classifications,
 * and descending vendor purchase ranking for the current IST month.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await resolveFinanceCallerAuth(request);
    if (!auth || !auth.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const todayIst = getTodayBusinessDate();
    const monthStart = `${todayIst.slice(0, 7)}-01`;
    const rollingDates = buildRolling7DayDates(todayIst);
    const sevenDayStart = rollingDates[0];
    const earliestDate = sevenDayStart < monthStart ? sevenDayStart : monthStart;

    const admin = createAdminClient();

    // Batch 1: Non-cancelled headers covering both current month and rolling 7 days,
    // plus payments recorded in the current month.
    const [{ data: headersData, error: headersErr }, { data: monthPaymentsData, error: payErr }] =
      await Promise.all([
        admin
          .from('purchase_headers')
          .select(
            `
            id,
            vendor_id,
            purchase_date,
            total_amount,
            net_amount,
            status,
            vendor:vendors(id, name, name_hi, vendor_code)
          `
          )
          .neq('status', 'cancelled')
          .neq('status', 'draft')
          .gte('purchase_date', earliestDate)
          .lte('purchase_date', todayIst),
        admin
          .from('vendor_payments')
          .select('amount')
          .gte('payment_date', monthStart)
          .lte('payment_date', todayIst),
      ]);

    if (headersErr) throw headersErr;
    if (payErr) throw payErr;

    const rawHeaders = (headersData || []) as any[];
    const monthIds: string[] = [];
    const sevenDayIds: string[] = [];

    for (const h of rawHeaders) {
      const pd = String(h.purchase_date || '').slice(0, 10);
      if (pd >= monthStart && pd <= todayIst) {
        monthIds.push(h.id);
      }
      if (pd >= sevenDayStart && pd <= todayIst) {
        sevenDayIds.push(h.id);
      }
    }

    // Batch 2: Allocations for current-month invoices + purchase lines for 7-day invoices
    const [allocRes, linesRes] = await Promise.all([
      monthIds.length > 0
        ? admin
            .from('vendor_payment_allocations')
            .select('purchase_id, amount_allocated')
            .in('purchase_id', monthIds)
        : Promise.resolve({ data: [], error: null }),
      sevenDayIds.length > 0
        ? admin
            .from('purchase_lines')
            .select(
              `
              purchase_id,
              total_amount,
              item:inventory_items(accounting_classification)
            `
            )
            .in('purchase_id', sevenDayIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (allocRes.error) throw allocRes.error;
    if (linesRes.error) throw linesRes.error;

    const allocatedByPurchase = new Map<string, number>();
    for (const a of (allocRes.data || []) as any[]) {
      allocatedByPurchase.set(
        a.purchase_id,
        (allocatedByPurchase.get(a.purchase_id) || 0) + (Number(a.amount_allocated) || 0)
      );
    }

    const mappedHeaders: MonthlyPurchaseHeaderInput[] = rawHeaders.map((h) => {
      const vendor = Array.isArray(h.vendor) ? h.vendor[0] : h.vendor;
      return {
        id: h.id,
        vendor_id: h.vendor_id,
        vendor_name: vendor?.name || null,
        vendor_name_hi: vendor?.name_hi || null,
        vendor_code: vendor?.vendor_code || null,
        purchase_date: String(h.purchase_date || '').slice(0, 10),
        total_amount: h.total_amount,
        net_amount: h.net_amount,
        allocated_amount: allocatedByPurchase.get(h.id) || 0,
      };
    });

    const monthHeaders = mappedHeaders.filter(
      (h) => h.purchase_date >= monthStart && h.purchase_date <= todayIst
    );
    const sevenDayHeaders = mappedHeaders.filter(
      (h) => h.purchase_date >= sevenDayStart && h.purchase_date <= todayIst
    );

    const sevenDayLines: PurchaseLineClassificationInput[] = ((linesRes.data || []) as any[]).map(
      (ln) => {
        const item = Array.isArray(ln.item) ? ln.item[0] : ln.item;
        return {
          purchase_id: ln.purchase_id,
          total_amount: ln.total_amount,
          accounting_classification: item?.accounting_classification || null,
        };
      }
    );

    const paymentsRecordedInMonth = ((monthPaymentsData || []) as any[]).reduce(
      (sum, row) => sum + (Number(row.amount) || 0),
      0
    );

    const analytics = computeMonthlyPurchaseAnalytics({
      todayIst,
      monthHeaders,
      sevenDayHeaders,
      sevenDayLines,
      paymentsRecordedInMonth,
    });

    return NextResponse.json({
      success: true,
      analytics,
    });
  } catch (err: any) {
    console.error('Error computing monthly purchase analytics:', err);
    return NextResponse.json(
      { error: err?.message || 'Failed to compute monthly purchase analytics' },
      { status: 500 }
    );
  }
}
