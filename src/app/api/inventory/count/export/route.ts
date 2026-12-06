import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { generateClosingExcelExport } from '@/lib/inventory/closing-export-loader';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export async function GET(request: NextRequest) {
  try {
    const auth = await resolveFinanceCallerAuth(request);
    if (!auth || !auth.user) {
      return NextResponse.json({ error: 'Unauthorized. Please log in.' }, { status: 401 });
    }

    const allowed =
      auth.isAdmin ||
      hasPermission(auth.roleName, auth.permissionCodes, 'inventory.count') ||
      hasPermission(auth.roleName, auth.permissionCodes, 'inventory.stock') ||
      hasPermission(auth.roleName, auth.permissionCodes, 'reports.view') ||
      hasPermission(auth.roleName, auth.permissionCodes, 'finance.profitability') ||
      hasPermission(auth.roleName, auth.permissionCodes, 'admin.manage');

    if (!allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const searchParams = request.nextUrl.searchParams;
    const countId = searchParams.get('countId');
    const month = searchParams.get('month');

    if (countId && !UUID_RE.test(countId)) {
      return NextResponse.json({ error: 'Invalid countId' }, { status: 400 });
    }
    if (month && !MONTH_RE.test(month)) {
      return NextResponse.json({ error: 'Invalid month (expected YYYY-MM)' }, { status: 400 });
    }
    if (!countId && !month) {
      return NextResponse.json({ error: 'month or countId is required' }, { status: 400 });
    }

    const admin = createAdminClient();
    const { buffer, filename } = await generateClosingExcelExport(admin, {
      month,
      countId,
    });

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err: unknown) {
    console.error('GET /api/inventory/count/export error:', err);
    const message = err instanceof Error ? err.message : 'Failed to generate Excel export';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
