import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { parseMultidayBuffer } from '@/lib/petpooja/multiday-parser';
import { buildMultidayDiffPreview } from '@/lib/sales/multiday-diff';
import { MultidayReportType } from '@/lib/types/sales';

const ALLOWED_MULTIDAY_TYPES = new Set<MultidayReportType>([
  'COMPLIMENTARY_ORDERS',
  'DISCOUNTED_ORDERS',
  'DUE_PAYMENTS',
  'ORDER_PRINT_COUNTS',
  'ORDER_AUDIT_ITEMWISE',
]);

export async function POST(request: NextRequest) {
  try {
    const auth = await resolveFinanceCallerAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized. Please log in.' }, { status: 401 });
    }

    const canImport =
      auth.isAdmin || hasPermission(auth.roleName, auth.permissionCodes, 'finance.sales');
    if (!canImport) {
      return NextResponse.json(
        { error: 'Forbidden: finance.sales permission required.' },
        { status: 403 }
      );
    }

    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const explicitTypeRaw = formData.get('reportType');
    const explicitType =
      typeof explicitTypeRaw === 'string' &&
      ALLOWED_MULTIDAY_TYPES.has(explicitTypeRaw as MultidayReportType)
        ? (explicitTypeRaw as MultidayReportType)
        : undefined;

    if (!file) {
      return NextResponse.json({ error: 'No file uploaded.' }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    let parsed;
    try {
      parsed = parseMultidayBuffer(buffer, file.name, explicitType);
    } catch (parseErr: any) {
      return NextResponse.json(
        { error: parseErr.message || 'Failed to parse multi-day report.' },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const preview = await buildMultidayDiffPreview(admin, parsed);

    return NextResponse.json({
      success: true,
      coverageConfirmable:
        preview.summary.newCount === 0 && preview.summary.changedCount === 0,
      ...preview,
    });
  } catch (err: any) {
    console.error('POST /api/finance/sales/multiday-import/preview error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to generate multi-day import preview.' },
      { status: 500 }
    );
  }
}
