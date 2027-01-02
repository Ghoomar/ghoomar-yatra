import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminCaller } from '@/lib/admin/verify-admin-caller';
import { normalizeInlineBrandName } from '@/lib/inventory/inline-brand';
import { isValidAccountingClassification } from '@/lib/inventory/classifications';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

    const itemId = typeof body.itemId === 'string' ? body.itemId : '';
    const countId =
      typeof body.countId === 'string' && UUID_RE.test(body.countId) ? body.countId : null;

    if (!UUID_RE.test(itemId)) {
      return NextResponse.json({ error: 'Valid itemId is required.' }, { status: 400 });
    }

    const payload: Record<string, unknown> = {};
    if (typeof body.name === 'string') payload.name = body.name.trim();
    if ('name_hi' in body) payload.name_hi = typeof body.name_hi === 'string' ? body.name_hi.trim() : null;
    if (typeof body.brand_name === 'string') {
      const normalized = normalizeInlineBrandName(body.brand_name, {
        preserveExact: Boolean(body.preserveExact),
      });
      payload.brand_name = normalized || 'Generic';
    }
    if (typeof body.inventory_class === 'string' && body.inventory_class.trim()) {
      payload.inventory_class = body.inventory_class.trim();
    }
    if ('category_id' in body) {
      if (typeof body.category_id === 'string' && UUID_RE.test(body.category_id)) {
        payload.category_id = body.category_id;
      } else {
        payload.category_id = null;
      }
    }
    if (typeof body.accounting_classification === 'string' && body.accounting_classification.trim()) {
      const cls = body.accounting_classification.trim();
      if (!isValidAccountingClassification(cls)) {
        return NextResponse.json(
          { error: 'Invalid accounting classification.', error_code: 'INVALID_CLASSIFICATION' },
          { status: 400 }
        );
      }
      payload.accounting_classification = cls;
    }
    if ('group_id' in body) {
      if (typeof body.group_id === 'string' && UUID_RE.test(body.group_id)) {
        payload.group_id = body.group_id;
      } else {
        payload.group_id = null;
      }
    }
    if (typeof body.new_group_name === 'string' && body.new_group_name.trim()) {
      payload.new_group_name = body.new_group_name.trim();
    }
    if (typeof body.unit_id === 'string' && UUID_RE.test(body.unit_id)) {
      payload.unit_id = body.unit_id;
    }

    const admin = auth.adminClient;
    const { data, error } = await admin.rpc('fn_admin_update_item_inline_in_count', {
      p_item_id: itemId,
      p_count_id: countId,
      p_payload: payload,
      p_actor_id: auth.caller.id,
    });

    if (error) {
      const msg = error.message || 'Failed to update item.';
      if (msg.includes('EXISTING_SIBLING_BRAND:')) {
        const parts = msg.split('EXISTING_SIBLING_BRAND:')[1].split(':');
        return NextResponse.json(
          {
            error: msg,
            error_code: 'EXISTING_SIBLING_BRAND',
            existingItemId: parts[0] || '',
            existingItemCode: parts[1] || '',
            existingBrandName: parts.slice(2).join(':') || '',
          },
          { status: 409 }
        );
      }
      const codes = ['UNIT_LOCKED_HAS_HISTORY', 'ITEM_COUNTED_CLEAR_FIRST', 'INVALID_CLASSIFICATION', 'INVALID_INVENTORY_CLASS', 'UNIT_NOT_FOUND'];
      const errorCode = codes.find((c) => msg.includes(c));
      return NextResponse.json(
        { error: msg, ...(errorCode ? { error_code: errorCode } : {}) },
        { status: errorCode === 'UNIT_LOCKED_HAS_HISTORY' || errorCode === 'ITEM_COUNTED_CLEAR_FIRST' ? 409 : 400 }
      );
    }

    const [itemRes, packsRes, groupsRes] = await Promise.all([
      admin
        .from('inventory_items')
        .select('id,name,name_hi,item_code,unit_id,group_id,brand_name,variant_name,category_id,inventory_class,accounting_classification,secondary_unit_id,conversion_factor,current_weighted_average_cost,fallback_wac')
        .eq('id', itemId)
        .maybeSingle(),
      admin
        .from('item_packaging_units')
        .select('id,inventory_item_id,brand_name,pack_unit_name,pack_unit_id,pack_size_in_base_units,is_default,is_active')
        .eq('inventory_item_id', itemId)
        .eq('is_active', true)
        .order('is_default', { ascending: false })
        .order('created_at', { ascending: true }),
      admin
        .from('logical_ingredient_groups')
        .select('id,name,name_hi,group_code')
        .eq('is_active', true)
        .order('name'),
    ]);

    return NextResponse.json({
      success: true,
      item: itemRes.data || (data as any)?.item || null,
      updatedScope: (data as any)?.updatedScope ?? null,
      deactivatedPackagingCount: (data as any)?.deactivatedPackagingCount ?? 0,
      packagingUnits: packsRes.data || [],
      ingredientGroups: groupsRes.data || [],
    });
  } catch (err: unknown) {
    console.error('POST /api/inventory/count/admin-item-edit error:', err);
    const message = err instanceof Error ? err.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
