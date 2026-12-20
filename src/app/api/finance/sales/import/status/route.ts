import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { getTodayBusinessDate } from '@/lib/utils';
import {
  computeCatchUpStatus,
  computeMultidayAuditCatchUp,
  computePunchReportCatchUp,
} from '@/lib/sales/petpooja-completeness';

export async function GET(request: NextRequest) {
  try {
    const callerAuth = await resolveFinanceCallerAuth(request);
    if (!callerAuth) {
      const supabase = await createServerSupabaseClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        return NextResponse.json({ error: 'Unauthorized. Please log in.' }, { status: 401 });
      }
    }

    const searchParams = request.nextUrl.searchParams;
    const todayStr = getTodayBusinessDate();
    const rawMonth = searchParams.get('month');
    const month =
      rawMonth && /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : todayStr.slice(0, 7);

    const [yearStr, monthStr] = month.split('-');
    const y = parseInt(yearStr, 10);
    const m = parseInt(monthStr, 10);
    const monthStart = `${yearStr}-${monthStr}-01`;
    const lastDay = new Date(y, m, 0).getDate();
    const monthEnd = `${yearStr}-${monthStr}-${String(lastDay).padStart(2, '0')}`;

    const admin = createAdminClient();

    // Four parallel batched queries covering selected month, Catch-Up Daily (5), Audit (5), and Daily Punch coverage
    const [salesRes, attRes, multidayCovRes, punchBatchesRes] = await Promise.all([
      admin
        .from('sales_import_batches')
        .select('id, report_type, business_date, file_name, record_count, total_net_sales, total_gross_sales, created_at, revision')
        .in('report_type', [
          'ITEM_ORDER_DETAILS',
          'ORDERS_MASTER',
          'EXECUTIVE_SUMMARY',
          'KOT_ITEMWISE',
        ])
        .order('business_date', { ascending: true })
        .range(0, 4999),
      admin
        .from('attendance_import_batches')
        .select('id, business_date, file_name, record_count, mapped_count, fd_count, hd_count, absent_count, created_at')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(0, 4999),
      admin
        .from('sales_multiday_coverage')
        .select('report_type, covered_through_date'),
      admin
        .from('attendance_punch_batches')
        .select('id, file_name, date_from, date_to, covered_dates, employee_count, punch_count, inserted_count, created_at')
        .order('date_to', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(200),
    ]);

    if (salesRes.error) {
      return NextResponse.json({ error: salesRes.error.message }, { status: 500 });
    }
    if (attRes.error) {
      return NextResponse.json({ error: attRes.error.message }, { status: 500 });
    }

    const allSales = salesRes.data || [];
    const allAtt = attRes.data || [];
    const multidayCovRows = !multidayCovRes.error && Array.isArray(multidayCovRes.data) ? multidayCovRes.data : [];

    const datesByReport: {
      ITEM_ORDER_DETAILS: string[];
      ORDERS_MASTER: string[];
      EXECUTIVE_SUMMARY: string[];
      KOT_ITEMWISE: string[];
      ATTENDANCE: string[];
    } = {
      ITEM_ORDER_DETAILS: [],
      ORDERS_MASTER: [],
      EXECUTIVE_SUMMARY: [],
      KOT_ITEMWISE: [],
      ATTENDANCE: [],
    };

    const monthSalesBatches: any[] = [];
    for (const b of allSales) {
      const d = b.business_date ? String(b.business_date).slice(0, 10) : '';
      if (!d) continue;
      if (b.report_type in datesByReport) {
        datesByReport[b.report_type as keyof typeof datesByReport].push(d);
      }
      if (d >= monthStart && d <= monthEnd) {
        monthSalesBatches.push({ ...b, business_date: d });
      }
    }

    // Deduplicate attendance batches by business_date:
    // Daily Punch Report (attendance_punch_batches.covered_dates) is now the authoritative source
    // for ATT completeness in the 5/5 Unified Calendar. Legacy attendance_import_batches are kept
    // only as fallback for dates that do not yet have a Daily Punch Report batch.
    const monthAttMap = new Map<string, any>();
    const coveredPunchDates: string[] = [];
    for (const pb of punchBatchesRes.data || []) {
      const covered = Array.isArray(pb.covered_dates) ? pb.covered_dates : [];
      for (const rawD of covered) {
        const d = String(rawD || '').slice(0, 10);
        if (!d) continue;
        coveredPunchDates.push(d);
        datesByReport.ATTENDANCE.push(d);
        if (d >= monthStart && d <= monthEnd && !monthAttMap.has(d)) {
          monthAttMap.set(d, {
            id: pb.id,
            business_date: d,
            file_name: pb.file_name,
            record_count: pb.punch_count ?? pb.employee_count ?? 0,
            mapped_count: pb.employee_count ?? 0,
            source: 'daily_punch_report',
            created_at: pb.created_at,
          });
        }
      }
    }
    for (const a of allAtt) {
      const d = a.business_date ? String(a.business_date).slice(0, 10) : '';
      if (!d) continue;
      if (!datesByReport.ATTENDANCE.includes(d)) {
        datesByReport.ATTENDANCE.push(d);
      }
      if (d >= monthStart && d <= monthEnd && !monthAttMap.has(d)) {
        monthAttMap.set(d, { ...a, business_date: d, source: 'attendance_master_legacy' });
      }
    }

    const catchUp = computeCatchUpStatus(datesByReport, todayStr);

    const coveredThroughByType: Record<string, string> = {};
    for (const row of multidayCovRows) {
      if (row?.report_type && row?.covered_through_date) {
        coveredThroughByType[row.report_type] = String(row.covered_through_date).slice(0, 10);
      }
    }
    const minSalesPast =
      [...datesByReport.ITEM_ORDER_DETAILS, ...datesByReport.ORDERS_MASTER]
        .filter((d) => d < todayStr)
        .sort()[0] || null;
    const multidayCatchUp = computeMultidayAuditCatchUp(
      coveredThroughByType,
      todayStr,
      minSalesPast
    );

    const punchCatchUp = computePunchReportCatchUp(coveredPunchDates, todayStr, minSalesPast);

    return NextResponse.json({
      month,
      today: todayStr,
      monthSalesBatches,
      monthAttendanceBatches: Array.from(monthAttMap.values()),
      catchUp,
      multidayCatchUp,
      punchCatchUp,
    });
  } catch (err: any) {
    console.error('GET /api/finance/sales/import/status error:', err);
    return NextResponse.json(
      { error: err?.message || 'Failed to load Petpooja import status.' },
      { status: 500 }
    );
  }
}
