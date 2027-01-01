import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { normalizeInlineBrandName } from '@/lib/inventory/inline-brand';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  try {
    const auth = await resolveFinanceCallerAuth(request);
    if (!auth || !auth.user) {
      return NextResponse.json({ error: 'Unauthorized. Please log in.' }, { status: 401 });
    }

    const canEdit =
      auth.roleName !== 'Gate Staff' &&
      (auth.isAdmin ||
        hasPermission(auth.roleName, auth.permissionCodes, 'inventory.count') ||
        hasPermission(auth.roleName, auth.permissionCodes, 'inventory.items'));

    if (!canEdit) {
      return NextResponse.json(
        { error: 'Forbidden: Inventory count edit permission required.' },
        { status: 403 }
      );
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
    }

    const action = typeof body.action === 'string' ? body.action : '';
    const admin = createAdminClient();

    if (action === 'rebrand') {
      const itemId = typeof body.itemId === 'string' ? body.itemId : '';
      const rawBrand = typeof body.brandName === 'string' ? body.brandName : '';
      const preserveExact = Boolean(body.preserveExact);

      if (!UUID_RE.test(itemId)) {
        return NextResponse.json({ error: 'Valid itemId is required.' }, { status: 400 });
      }
      const brandName = normalizeInlineBrandName(rawBrand, { preserveExact });
      if (!brandName) {
        return NextResponse.json({ error: 'Brand name is required.' }, { status: 400 });
      }

      const { data, error } = await admin.rpc('fn_rebrand_inventory_item_inline', {
        p_item_id: itemId,
        p_new_brand: brandName,
        p_actor_id: auth.user.id,
      });

      if (error) {
        return NextResponse.json({ error: error.message || 'Failed to update brand.' }, { status: 400 });
      }

      if (data?.status === 'existing_sibling') {
        return NextResponse.json({ success: true, ...data });
      }

      const { data: updatedItem } = await admin
        .from('inventory_items')
        .select('id,name,name_hi,item_code,unit_id,group_id,brand_name,variant_name,secondary_unit_id,conversion_factor,current_weighted_average_cost,fallback_wac')
        .eq('id', itemId)
        .maybeSingle();

      return NextResponse.json({ success: true, ...data, item: updatedItem });
    }

    if (action === 'create_sibling') {
      const sourceItemId = typeof body.sourceItemId === 'string' ? body.sourceItemId : '';
      const rawBrand = typeof body.brandName === 'string' ? body.brandName : '';
      const preserveExact = Boolean(body.preserveExact);
      const locationId =
        typeof body.locationId === 'string' && UUID_RE.test(body.locationId) ? body.locationId : null;
      const activeCountId =
        typeof body.activeCountId === 'string' && UUID_RE.test(body.activeCountId) ? body.activeCountId : null;

      if (!UUID_RE.test(sourceItemId)) {
        return NextResponse.json({ error: 'Valid sourceItemId is required.' }, { status: 400 });
      }

      const brandName = normalizeInlineBrandName(rawBrand, { preserveExact });
      if (!brandName) {
        return NextResponse.json({ error: 'Brand name is required.' }, { status: 400 });
      }
      if (brandName.toLowerCase() === 'generic') {
        return NextResponse.json({ error: 'New sibling brand cannot be Generic.', error_code: 'INVALID_BRAND_GENERIC' }, { status: 400 });
      }

      let initialWac: number | null = null;
      if (body.initialWac !== undefined && body.initialWac !== null && body.initialWac !== '') {
        const parsed = Number(body.initialWac);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed >= 100_000_000) {
          return NextResponse.json({ error: 'Initial cost must be a non-negative number.' }, { status: 400 });
        }
        initialWac = parsed;
      }

      const { data, error } = await admin.rpc('fn_create_sibling_brand_item_atomic', {
        p_source_item_id: sourceItemId,
        p_new_brand: brandName,
        p_location_id: locationId,
        p_initial_wac: initialWac,
        p_active_count_id: activeCountId,
        p_actor_id: auth.user.id,
      });

      if (error) {
        return NextResponse.json({ error: error.message || 'Failed to create sibling brand.' }, { status: 400 });
      }

      const targetItemId = data?.itemId as string | undefined;
      if (!targetItemId) {
        return NextResponse.json({ error: 'Unexpected RPC response.' }, { status: 500 });
      }

      const [itemRes, packsRes, sourceRes] = await Promise.all([
        admin
          .from('inventory_items')
          .select('id,name,name_hi,item_code,unit_id,group_id,brand_name,variant_name,secondary_unit_id,conversion_factor,current_weighted_average_cost,fallback_wac')
          .eq('id', targetItemId)
          .maybeSingle(),
        admin
          .from('item_packaging_units')
          .select('id,inventory_item_id,pack_unit_name,pack_unit_id,pack_size_in_base_units')
          .eq('inventory_item_id', targetItemId)
          .eq('is_active', true),
        admin
          .from('inventory_items')
          .select('id,group_id')
          .eq('id', sourceItemId)
          .maybeSingle(),
      ]);

      return NextResponse.json({
        success: true,
        ...data,
        item: itemRes.data || null,
        packs: packsRes.data || [],
        sourceGroupId: sourceRes.data?.group_id || data?.groupId || null,
      });
    }

    if (action === 'set_fallback_wac') {
      const itemId = typeof body.itemId === 'string' ? body.itemId : '';
      const locationId =
        typeof body.locationId === 'string' && UUID_RE.test(body.locationId) ? body.locationId : null;
      const wac = Number(body.wac);

      if (!UUID_RE.test(itemId)) {
        return NextResponse.json({ error: 'Valid itemId is required.' }, { status: 400 });
      }
      if (!Number.isFinite(wac) || wac <= 0 || wac >= 100_000_000) {
        return NextResponse.json({ error: 'Cost rate must be greater than 0.' }, { status: 400 });
      }

      const { data, error } = await admin.rpc('fn_set_item_opening_wac_for_count', {
        p_item_id: itemId,
        p_wac: wac,
        p_location_id: locationId,
        p_actor_id: auth.user.id,
      });

      if (error) {
        return NextResponse.json({ error: error.message || 'Failed to save fallback cost.' }, { status: 400 });
      }

      return NextResponse.json({ success: true, ...data });
    }

    return NextResponse.json({ error: 'Invalid action.' }, { status: 400 });
  } catch (err: unknown) {
    console.error('POST /api/inventory/count/inline-brand error:', err);
    const message = err instanceof Error ? err.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
