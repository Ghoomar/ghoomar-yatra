import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { canViewCosting, hasPermission } from '@/lib/rbac';
import { getCrossReportInsights } from '@/lib/sales/insights';

export async function GET(request: NextRequest) {
  try {
    const auth = await resolveFinanceCallerAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized. Please log in.' }, { status: 401 });
    }

    const allowed =
      auth.isAdmin ||
      hasPermission(auth.roleName, auth.permissionCodes, 'finance.sales') ||
      hasPermission(auth.roleName, auth.permissionCodes, 'reports.view');

    if (!allowed) {
      return NextResponse.json(
        { error: 'Forbidden: Insufficient permissions to view sales insights.' },
        { status: 403 }
      );
    }

    const searchParams = request.nextUrl.searchParams;
    const selectedDate = searchParams.get('selected_date');
    const reqStart = selectedDate || searchParams.get('start_date');
    const reqEnd = selectedDate || searchParams.get('end_date') || reqStart;

    const istToday = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const endDate =
      reqEnd && /^\d{4}-\d{2}-\d{2}$/.test(reqEnd) ? reqEnd : istToday;
    const startDate =
      reqStart && /^\d{4}-\d{2}-\d{2}$/.test(reqStart) ? reqStart : endDate;

    const admin = createAdminClient();
    const canSeeCosts = canViewCosting(auth.roleName, auth.permissionCodes);
    const payload = await getCrossReportInsights(admin, startDate, endDate, canSeeCosts);

    return NextResponse.json(payload);
  } catch (err: any) {
    console.error('GET /api/finance/sales/insights error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to load cross-report insights.' },
      { status: 500 }
    );
  }
}
