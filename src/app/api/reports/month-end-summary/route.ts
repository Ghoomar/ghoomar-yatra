import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';

function getLatestCompletedMonthIST(): string {
  const now = new Date();
  const istOffset = 5.5 * 60 * 60 * 1000;
  const ist = new Date(now.getTime() + istOffset);
  // Step back to previous month
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth(); // 0-indexed (0 = Jan)
  const prev = new Date(Date.UTC(year, month - 1, 1));
  return `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`;
}

export async function GET(request: NextRequest) {
  try {
    const auth = await resolveFinanceCallerAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Please sign in to view this report.' }, { status: 401 });
    }

    const hasReportPermission =
      auth.isAdmin ||
      auth.permissionCodes.includes('reports.view') ||
      auth.permissionCodes.includes('finance.profitability') ||
      auth.permissionCodes.includes('sops.costing.view') ||
      auth.permissionCodes.includes('admin.manage');

    if (!hasReportPermission) {
      return NextResponse.json(
        { error: 'You do not have permission to view reports.' },
        { status: 403 }
      );
    }

    const requestedMonth = request.nextUrl.searchParams.get('month');
    const month =
      requestedMonth && /^\d{4}-\d{2}$/.test(requestedMonth)
        ? requestedMonth
        : getLatestCompletedMonthIST();

    const admin = createAdminClient();
    const { data, error } = await admin.rpc('get_month_end_summary', { p_month: month });
    if (error) {
      console.error('get_month_end_summary RPC error:', error);
      return NextResponse.json({ error: error.message || 'Could not load month-end summary.' }, { status: 500 });
    }

    return NextResponse.json({ success: true, summary: data });
  } catch (err: unknown) {
    console.error('Month-end summary error:', err);
    const message = err instanceof Error ? err.message : 'Could not load month-end summary.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
