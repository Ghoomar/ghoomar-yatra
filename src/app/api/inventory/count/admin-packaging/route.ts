import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminCaller } from '@/lib/admin/verify-admin-caller';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function fetchActivePacksWithUsage(admin: any, itemId: string) {
  const { data: packs, error } = await admin
    .from('item_packaging_units')
    .select('id,inventory_item_id,brand_name,pack_unit_name,pack_unit_id,pack_size_in_base_units,is_default,is_active')
    .eq('inventory_item_id', itemId)
    .eq('is_active', true)
    .order('is_default', { ascending: false })
    .order('created_at', { ascending: true });

  if (error) throw error;

  const ids = (packs || []).map((p: any) => p.id);
  const usageMap: Record<string, number> = {};
  if (ids.length > 0) {
    const { data: refs } = await admin
      .from('purchase_lines')
      .select('packaging_unit_id')
      .in('packaging_unit_id', ids);
    for (const r of refs || []) {
      const k = r.packaging_unit_id as string | null;
      if (k) usageMap[k] = (usageMap[k] || 0) + 1;
    }
  }

  return (packs || []).map((p: any) => ({
    ...p,
    usage_count: usageMap[p.id] || 0,
  }));
}

export async function GET(request: NextRequest) {
  try {
    const auth = await verifyAdminCaller(request);
    if (!auth.authorized) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const itemId = request.nextUrl.searchParams.get('itemId') || '';
    if (!UUID_RE.test(itemId)) {
      return NextResponse.json({ error: 'Valid itemId is required.' }, { status: 400 });
    }
    const packagingUnits = await fetchActivePacksWithUsage(auth.adminClient, itemId);
    return NextResponse.json({ success: true, packagingUnits });
  } catch (err: unknown) {
    console.error('GET /api/inventory/count/admin-packaging error:', err);
    const message = err instanceof Error ? err.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await verifyAdminCaller(request);
    if (!auth.authorized) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
    }

    const action = typeof body.action === 'string' ? body.action : '';
    const itemId = typeof body.itemId === 'string' ? body.itemId : '';
    const packagingId =
      typeof body.packagingId === 'string' && UUID_RE.test(body.packagingId) ? body.packagingId : null;

    if (!['add', 'update', 'delete'].includes(action)) {
      return NextResponse.json({ error: 'Invalid action.' }, { status: 400 });
    }
    if (!UUID_RE.test(itemId)) {
      return NextResponse.json({ error: 'Valid itemId is required.' }, { status: 400 });
    }
    if ((action === 'update' || action === 'delete') && !packagingId) {
      return NextResponse.json({ error: 'Valid packagingId is required.' }, { status: 400 });
    }

    const payload: Record<string, unknown> = {};
    if (typeof body.pack_unit_name === 'string') payload.pack_unit_name = body.pack_unit_name.trim();
    if ('pack_unit_id' in body) {
      payload.pack_unit_id =
        typeof body.pack_unit_id === 'string' && UUID_RE.test(body.pack_unit_id) ? body.pack_unit_id : null;
    }
    if (body.pack_size_in_base_units !== undefined && body.pack_size_in_base_units !== null && body.pack_size_in_base_units !== '') {
      const sz = Number(body.pack_size_in_base_units);
      if (!Number.isFinite(sz) || sz <= 0) {
        return NextResponse.json({ error: 'Pack size must be greater than 0.', error_code: 'PACK_SIZE_INVALID' }, { status: 400 });
      }
      payload.pack_size_in_base_units = sz;
    }
    if (typeof body.brand_name === 'string') payload.brand_name = body.brand_name.trim();
    if ('is_default' in body) payload.is_default = Boolean(body.is_default);

    const { data, error } = await auth.adminClient.rpc('fn_admin_manage_packaging_unit', {
      p_action: action,
      p_item_id: itemId,
      p_packaging_id: packagingId,
      p_payload: payload,
      p_actor_id: auth.caller.id,
    });

    if (error) {
      const msg = error.message || 'Failed to update packaging unit.';
      const codes = ['DUPLICATE_PACKAGING_UNIT', 'PACKAGING_IN_USE_CANNOT_RESIZE', 'PACK_NAME_REQUIRED', 'PACK_SIZE_INVALID', 'PACKAGING_NOT_FOUND'];
      const errorCode = codes.find((c) => msg.includes(c));
      return NextResponse.json(
        { error: msg, ...(errorCode ? { error_code: errorCode } : {}) },
        { status: errorCode === 'DUPLICATE_PACKAGING_UNIT' || errorCode === 'PACKAGING_IN_USE_CANNOT_RESIZE' ? 409 : 400 }
      );
    }

    const packagingUnits = await fetchActivePacksWithUsage(auth.adminClient, itemId);

    return NextResponse.json({
      success: true,
      mode: (data as any)?.mode || action,
      packagingId: (data as any)?.packagingId || packagingId,
      referencedPurchaseLines: (data as any)?.referencedPurchaseLines ?? 0,
      packagingUnits,
    });
  } catch (err: unknown) {
    console.error('POST /api/inventory/count/admin-packaging error:', err);
    const message = err instanceof Error ? err.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
