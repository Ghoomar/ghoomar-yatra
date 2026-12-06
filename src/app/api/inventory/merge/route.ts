import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  try {
    const auth = await resolveFinanceCallerAuth(request);
    if (!auth || !auth.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const allowed =
      auth.isAdmin ||
      hasPermission(auth.roleName, auth.permissionCodes, 'inventory.stock') ||
      hasPermission(auth.roleName, auth.permissionCodes, 'admin.manage');

    if (!allowed) {
      return NextResponse.json({ error: 'Forbidden: Inventory management permission required.' }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }
    const { source_item_id, target_item_id } = body as Record<string, unknown>;

    if (
      typeof source_item_id !== 'string' ||
      !UUID_RE.test(source_item_id) ||
      typeof target_item_id !== 'string' ||
      !UUID_RE.test(target_item_id)
    ) {
      return NextResponse.json(
        { error: 'Valid source_item_id and target_item_id are required' },
        { status: 400 }
      );
    }

    if (source_item_id === target_item_id) {
      return NextResponse.json(
        { error: 'Source and target items cannot be the same item' },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data, error } = await admin.rpc('merge_inventory_items', {
      p_source_item_id: source_item_id,
      p_target_item_id: target_item_id,
      p_performed_by: auth.user.id,
    });

    if (error) {
      console.error('RPC merge_inventory_items error:', error);
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ success: true, result: data });
  } catch (err: any) {
    console.error('API POST /api/inventory/merge error:', err);
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
  }
}
