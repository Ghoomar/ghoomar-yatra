import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { applyMultidayDiff, MultidayApplyInput } from '@/lib/sales/multiday-diff';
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

    const body = await request.json();
    const reportType = body?.reportType as MultidayReportType;
    if (!reportType || !ALLOWED_MULTIDAY_TYPES.has(reportType)) {
      return NextResponse.json({ error: 'Invalid or missing reportType.' }, { status: 400 });
    }
    if (!body?.fileName || !body?.fileChecksum || !body?.dateFrom || !body?.dateTo) {
      return NextResponse.json(
        { error: 'Missing required batch metadata (fileName, fileChecksum, dateFrom, dateTo).' },
        { status: 400 }
      );
    }

    const newRecords = Array.isArray(body.newRecords)
      ? body.newRecords
      : Array.isArray(body.records)
        ? body.records
        : [];
    const changedRecords = Array.isArray(body.changedRecords) ? body.changedRecords : [];
    const unchangedCount = Number(body.unchangedCount ?? 0) || 0;
    const totalParsed =
      Number(body.totalParsed ?? newRecords.length + changedRecords.length + unchangedCount) || 0;

    const input: MultidayApplyInput = {
      reportType,
      fileName: String(body.fileName),
      fileChecksum: String(body.fileChecksum),
      dateFrom: String(body.dateFrom),
      dateTo: String(body.dateTo),
      totalParsed,
      unchangedCount,
      selectedNewKeys: Array.isArray(body.selectedNewKeys) ? body.selectedNewKeys : [],
      selectedChangedKeys: Array.isArray(body.selectedChangedKeys) ? body.selectedChangedKeys : [],
      newRecords,
      changedRecords,
      confirmCoverageOnly: Boolean(body.confirmCoverageOnly),
    };

    const admin = createAdminClient();
    const result = await applyMultidayDiff(admin, auth.user.id, input);

    try {
      await admin.from('audit_logs').insert({
        user_id: auth.user.id,
        action: 'CREATE',
        entity_type: 'Sales Multiday Import',
        entity_id: result.batch?.id || null,
        new_values: {
          report_type: reportType,
          date_from: input.dateFrom,
          date_to: input.dateTo,
          file_name: input.fileName,
          inserted_count: result.insertedCount,
          updated_count: result.updatedCount,
          unchanged_count: result.unchangedCount,
        },
      });
    } catch {
      // Non-blocking audit log
    }

    return NextResponse.json(result);
  } catch (err: any) {
    console.error('POST /api/finance/sales/multiday-import/apply error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to apply multi-day import changes.' },
      { status: 500 }
    );
  }
}
