import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { canViewCosting, hasPermission } from '@/lib/rbac';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function getMonthBounds(month: string): { start: string; end: string } {
  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    start: `${month}-01`,
    end: `${month}-${String(lastDay).padStart(2, '0')}`,
  };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await resolveFinanceCallerAuth(request);
    if (!auth || !auth.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const allowed =
      auth.isAdmin ||
      hasPermission(auth.roleName, auth.permissionCodes, 'inventory.count') ||
      hasPermission(auth.roleName, auth.permissionCodes, 'inventory.stock') ||
      hasPermission(auth.roleName, auth.permissionCodes, 'finance.purchases') ||
      hasPermission(auth.roleName, auth.permissionCodes, 'reports.view');

    if (!allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { id: itemId } = await params;
    if (!itemId || !UUID_RE.test(itemId)) {
      return NextResponse.json({ error: 'Valid item ID is required' }, { status: 400 });
    }

    const month = request.nextUrl.searchParams.get('month') || '';
    if (!MONTH_RE.test(month)) {
      return NextResponse.json({ error: 'Valid month parameter (YYYY-MM) is required' }, { status: 400 });
    }

    const { start, end } = getMonthBounds(month);
    const hasCostAccess = canViewCosting(auth.roleName, auth.permissionCodes);
    const admin = createAdminClient();

    const [{ data: itemRow, error: itemErr }, { data: rawLines, error: linesErr }] = await Promise.all([
      admin
        .from('inventory_items')
        .select('id, name, name_hi, item_code, unit:units!inventory_items_unit_id_fkey(id, symbol, symbol_hi)')
        .eq('id', itemId)
        .maybeSingle(),
      admin
        .from('purchase_lines')
        .select(`
          id,
          purchase_id,
          quantity,
          rate,
          total_amount,
          brand_name_snapshot,
          pack_unit_snapshot,
          pack_quantity,
          pack_rate,
          conversion_factor_snapshot,
          purchase:purchase_headers!inner(
            id,
            purchase_number,
            invoice_number,
            purchase_date,
            business_date,
            status,
            vendor:vendors(id, name, name_hi)
          )
        `)
        .eq('item_id', itemId),
    ]);

    if (itemErr) throw itemErr;
    if (!itemRow) {
      return NextResponse.json({ error: 'Inventory item not found' }, { status: 404 });
    }
    if (linesErr) throw linesErr;

    const unitObj = Array.isArray(itemRow.unit) ? itemRow.unit[0] : itemRow.unit;

    const matchingLines = (rawLines || [])
      .map((line: any) => {
        const ph = Array.isArray(line.purchase) ? line.purchase[0] : line.purchase;
        if (!ph) return null;
        const status = (ph.status || 'approved').toLowerCase();
        if (status === 'cancelled' || status === 'draft') return null;

        const effectiveDate = String(ph.purchase_date || ph.business_date || '').slice(0, 10);
        if (!effectiveDate || effectiveDate < start || effectiveDate > end) return null;

        const vendor = Array.isArray(ph.vendor) ? ph.vendor[0] : ph.vendor;
        const qty = Number(line.quantity) || 0;
        const rate = Number(line.rate) || 0;
        const totalAmount = Number(line.total_amount) || 0;

        return {
          id: line.id,
          purchase_id: ph.id,
          purchase_date: effectiveDate,
          purchase_number: ph.purchase_number || null,
          invoice_number: ph.invoice_number || null,
          vendor_id: vendor?.id || null,
          vendor_name: vendor?.name || '—',
          vendor_name_hi: vendor?.name_hi || null,
          quantity: qty,
          rate: hasCostAccess ? rate : null,
          total_amount: hasCostAccess ? totalAmount : null,
          brand_name_snapshot: line.brand_name_snapshot || null,
          pack_unit_snapshot: line.pack_unit_snapshot || null,
          pack_quantity: line.pack_quantity != null ? Number(line.pack_quantity) : null,
          pack_rate: hasCostAccess && line.pack_rate != null ? Number(line.pack_rate) : null,
          conversion_factor_snapshot: line.conversion_factor_snapshot != null ? Number(line.conversion_factor_snapshot) : null,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => a.purchase_date.localeCompare(b.purchase_date) || (a.purchase_number || '').localeCompare(b.purchase_number || ''));

    const totalQuantity = Math.round(matchingLines.reduce((s, l) => s + l.quantity, 0) * 1000) / 1000;
    const totalAmount = hasCostAccess
      ? Math.round(matchingLines.reduce((s, l) => s + (l.total_amount || 0), 0) * 100) / 100
      : null;

    return NextResponse.json({
      success: true,
      month,
      item_id: itemId,
      base_unit_symbol: unitObj?.symbol || '',
      base_unit_symbol_hi: unitObj?.symbol_hi || null,
      lines: matchingLines,
      total_quantity: totalQuantity,
      total_amount: totalAmount,
      has_cost_access: hasCostAccess,
    });
  } catch (err: unknown) {
    console.error('GET /api/inventory/[id]/monthly-purchases error:', err);
    const message = err instanceof Error ? err.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
