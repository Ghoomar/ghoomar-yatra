import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';

async function resolvePackagingCaller(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : undefined;

  let user: any = null;
  let serverSupabase: any = null;

  const testUserId =
    process.env.NODE_ENV !== 'production' && process.env.ENABLE_TEST_AUTH_OVERRIDE === 'true'
      ? request.headers.get('x-test-user-id')
      : null;

  if (testUserId) {
    user = { id: testUserId };
    serverSupabase = createAdminClient();
  } else {
    try {
      serverSupabase = await createServerSupabaseClient();
      const { data: authData, error: authErr } = await serverSupabase.auth.getUser(bearerToken);
      if (!authErr) user = authData?.user;
    } catch {
      const admin = createAdminClient();
      if (bearerToken) {
        const { data: authData } = await admin.auth.getUser(bearerToken);
        user = authData?.user;
      }
      serverSupabase = admin;
    }
  }

  let roleName: string | null = null;
  let permissionCodes: string[] = [];

  if (user) {
    const { data: profile } = await serverSupabase
      .from('profiles')
      .select('*, role:roles(id, name)')
      .eq('id', user.id)
      .maybeSingle();

    if (profile) {
      roleName = profile.role?.name || null;
      const { data: rolePerms } = await serverSupabase
        .from('role_permissions')
        .select('permissions(code)')
        .eq('role_id', profile.role_id);

      permissionCodes = (rolePerms || []).map((rp: any) => rp.permissions?.code).filter(Boolean);
    }
  }

  const isAuthorizedRole = ['Admin', 'Owner', 'General Manager', 'Accountant', 'Storekeeper'].includes(roleName || '');
  const hasAuthorizedPerm = permissionCodes.some((code) =>
    ['finance.purchases', 'inventory.stock', 'admin.manage'].includes(code)
  );

  return {
    user,
    roleName,
    authorized: Boolean(isAuthorizedRole || hasAuthorizedPerm),
    isAdminOrManager: ['Admin', 'Owner', 'General Manager'].includes(roleName || '') || permissionCodes.includes('admin.manage'),
  };
}

async function fetchItemPackagingsWithUsage(admin: ReturnType<typeof createAdminClient>, itemId: string) {
  const { data: pkgRows, error } = await admin
    .from('item_packaging_units')
    .select('*, pack_unit:units!item_packaging_units_pack_unit_id_fkey(id, symbol, symbol_hi, name, name_hi)')
    .eq('inventory_item_id', itemId)
    .order('is_active', { ascending: false })
    .order('is_default', { ascending: false })
    .order('created_at', { ascending: true });

  if (error) throw new Error(error.message);

  const ids = (pkgRows || []).map((p: any) => p.id);
  const usageMap: Record<string, number> = {};
  if (ids.length > 0) {
    const { data: lineRefs } = await admin
      .from('purchase_lines')
      .select('packaging_unit_id')
      .in('packaging_unit_id', ids);
    for (const lr of lineRefs || []) {
      const k = lr.packaging_unit_id as string | null;
      if (k) usageMap[k] = (usageMap[k] || 0) + 1;
    }
  }

  return (pkgRows || []).map((p: any) => ({
    ...p,
    usage_count: usageMap[p.id] || 0,
  }));
}

async function resolvePackSizeFromParent(
  admin: ReturnType<typeof createAdminClient>,
  itemId: string,
  parentId: string,
  unitsPerParent: number,
  selfId?: string
): Promise<number> {
  if (selfId && parentId === selfId) {
    throw new Error('A packaging unit cannot reference itself as parent');
  }
  const { data: allItemPkgs, error } = await admin
    .from('item_packaging_units')
    .select('id, inventory_item_id, parent_packaging_unit_id, units_per_parent, pack_size_in_base_units')
    .eq('inventory_item_id', itemId);

  if (error) throw new Error(error.message);

  const byId = new Map<string, any>();
  for (const r of allItemPkgs || []) byId.set(r.id, r);

  const parent = byId.get(parentId);
  if (!parent) {
    throw new Error('Parent packaging unit must belong to the same inventory item');
  }

  // Cycle check when editing an existing row
  const visited = new Set<string>(selfId ? [selfId] : []);
  let cursor: any = parent;
  let hop = 0;
  while (cursor && hop < 12) {
    if (visited.has(cursor.id)) {
      throw new Error('Circular nested packaging dependency detected');
    }
    visited.add(cursor.id);
    cursor = cursor.parent_packaging_unit_id ? byId.get(cursor.parent_packaging_unit_id) : null;
    hop += 1;
  }

  const parentSize = Number(parent.pack_size_in_base_units);
  if (!Number.isFinite(parentSize) || parentSize <= 0) {
    throw new Error('Invalid parent packaging size');
  }

  return Number((parentSize * unitsPerParent).toFixed(6));
}

export async function GET(request: NextRequest) {
  try {
    const caller = await resolvePackagingCaller(request);
    if (!caller.authorized) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const itemId = request.nextUrl.searchParams.get('item_id');
    if (!itemId) {
      return NextResponse.json({ error: 'item_id query param is required' }, { status: 400 });
    }
    const admin = createAdminClient();
    const packagings = await fetchItemPackagingsWithUsage(admin, itemId);
    return NextResponse.json({ packagings });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const caller = await resolvePackagingCaller(request);
    if (!caller.authorized) {
      return NextResponse.json(
        { error: 'Forbidden: Insufficient permissions to manage packaging definitions' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const {
      inventory_item_id,
      brand_name,
      pack_unit_name,
      pack_size_in_base_units,
      pack_unit_id,
      parent_packaging_unit_id,
      units_per_parent,
      vendor_id,
      is_default,
    } = body;

    if (!inventory_item_id || !brand_name?.trim() || !pack_unit_name?.trim()) {
      return NextResponse.json(
        { error: 'Missing required packaging fields: inventory_item_id, brand_name, pack_unit_name' },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    let packSize = Number(pack_size_in_base_units);
    const parentId = parent_packaging_unit_id || null;
    const perParent = units_per_parent != null && units_per_parent !== '' ? Number(units_per_parent) : null;

    if (parentId) {
      if (!perParent || !Number.isFinite(perParent) || perParent <= 0) {
        return NextResponse.json({ error: 'units_per_parent must be a positive number for nested packaging' }, { status: 400 });
      }
      packSize = await resolvePackSizeFromParent(admin, inventory_item_id, parentId, perParent);
    } else if (!Number.isFinite(packSize) || packSize <= 0) {
      return NextResponse.json(
        { error: 'pack_size_in_base_units must be a positive number' },
        { status: 400 }
      );
    }

    if (Boolean(is_default)) {
      await admin
        .from('item_packaging_units')
        .update({ is_default: false })
        .eq('inventory_item_id', inventory_item_id)
        .eq('is_default', true);
    }

    const { data, error } = await admin
      .from('item_packaging_units')
      .insert({
        inventory_item_id,
        brand_name: brand_name.trim(),
        pack_unit_name: pack_unit_name.trim(),
        pack_size_in_base_units: packSize,
        pack_unit_id: pack_unit_id || null,
        parent_packaging_unit_id: parentId,
        units_per_parent: parentId ? perParent : null,
        vendor_id: vendor_id || null,
        is_default: Boolean(is_default),
        is_active: true,
      })
      .select('*, pack_unit:units!item_packaging_units_pack_unit_id_fkey(id, symbol, symbol_hi, name, name_hi)')
      .single();

    if (error) {
      console.error('Error inserting packaging unit:', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const packagings = await fetchItemPackagingsWithUsage(admin, inventory_item_id);
    return NextResponse.json({ success: true, packaging: data, packagings }, { status: 201 });
  } catch (err: any) {
    console.error('API POST /api/inventory/packaging error:', err);
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 400 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const caller = await resolvePackagingCaller(request);
    if (!caller.authorized) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await request.json();
    const {
      id,
      pack_unit_name,
      brand_name,
      pack_size_in_base_units,
      pack_unit_id,
      parent_packaging_unit_id,
      units_per_parent,
      is_default,
      is_active,
      conversion_mode,
    } = body;

    if (!id) {
      return NextResponse.json({ error: 'Packaging id is required' }, { status: 400 });
    }

    const admin = createAdminClient();
    const { data: existing, error: fetchErr } = await admin
      .from('item_packaging_units')
      .select('*')
      .eq('id', id)
      .single();

    if (fetchErr || !existing) {
      return NextResponse.json({ error: 'Packaging unit not found' }, { status: 404 });
    }

    const itemId = existing.inventory_item_id;
    const nextParentId = parent_packaging_unit_id !== undefined ? (parent_packaging_unit_id || null) : existing.parent_packaging_unit_id;
    const nextUnitsPerParent =
      units_per_parent !== undefined
        ? (units_per_parent !== null && units_per_parent !== '' ? Number(units_per_parent) : null)
        : existing.units_per_parent;

    let nextSize = pack_size_in_base_units !== undefined ? Number(pack_size_in_base_units) : Number(existing.pack_size_in_base_units);
    if (nextParentId) {
      if (!nextUnitsPerParent || !Number.isFinite(nextUnitsPerParent) || nextUnitsPerParent <= 0) {
        return NextResponse.json({ error: 'units_per_parent must be positive for nested packaging' }, { status: 400 });
      }
      nextSize = await resolvePackSizeFromParent(admin, itemId, nextParentId, nextUnitsPerParent, id);
    } else if (!Number.isFinite(nextSize) || nextSize <= 0) {
      return NextResponse.json({ error: 'pack_size_in_base_units must be positive' }, { status: 400 });
    }

    const conversionChanged = Math.abs(nextSize - Number(existing.pack_size_in_base_units)) > 1e-6;
    if (conversionChanged && conversion_mode === 'recalculate_historical' && !caller.isAdminOrManager) {
      return NextResponse.json(
        { error: 'Only Admin / General Manager can recalculate historical purchase records' },
        { status: 403 }
      );
    }

    if (is_default === true) {
      await admin
        .from('item_packaging_units')
        .update({ is_default: false })
        .eq('inventory_item_id', itemId)
        .neq('id', id);
    }

    const nextName = pack_unit_name !== undefined ? String(pack_unit_name).trim() : existing.pack_unit_name;
    const nextBrand = brand_name !== undefined ? String(brand_name).trim() : existing.brand_name;

    if (!nextName || !nextBrand) {
      return NextResponse.json({ error: 'pack_unit_name and brand_name cannot be empty' }, { status: 400 });
    }

    const updatePayload: Record<string, any> = {
      pack_unit_name: nextName,
      brand_name: nextBrand,
      pack_size_in_base_units: nextSize,
      parent_packaging_unit_id: nextParentId,
      units_per_parent: nextParentId ? nextUnitsPerParent : null,
    };
    if (pack_unit_id !== undefined) updatePayload.pack_unit_id = pack_unit_id || null;
    if (is_default !== undefined) updatePayload.is_default = Boolean(is_default);
    if (is_active !== undefined) updatePayload.is_active = Boolean(is_active);

    const { data: updated, error: updErr } = await admin
      .from('item_packaging_units')
      .update(updatePayload)
      .eq('id', id)
      .select('*, pack_unit:units!item_packaging_units_pack_unit_id_fkey(id, symbol, symbol_hi, name, name_hi)')
      .single();

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 500 });
    }

    // Sync historical label snapshot ONLY when conversion factor did not change (name/brand rename only)
    // or when Admin explicitly chose recalculate_historical. On future_only conversion edits, leave historical snapshots intact.
    if (
      (nextName !== existing.pack_unit_name || nextBrand !== existing.brand_name) &&
      (!conversionChanged || conversion_mode === 'recalculate_historical')
    ) {
      await admin
        .from('purchase_lines')
        .update({
          pack_unit_snapshot: nextName,
          brand_name_snapshot: nextBrand,
        })
        .eq('packaging_unit_id', id);
    }

    // Keep inventory_items.conversion_factor aligned when the item's secondary_unit_id matches this packaging unit
    if (conversionChanged && existing.pack_unit_id) {
      await admin
        .from('inventory_items')
        .update({ conversion_factor: nextSize, updated_at: new Date().toISOString() })
        .eq('id', itemId)
        .eq('secondary_unit_id', existing.pack_unit_id);
    }

    let recalcResult: any = null;
    if (conversionChanged && conversion_mode === 'recalculate_historical') {
      const { data: rpcData, error: rpcErr } = await admin.rpc('recalculate_packaging_unit_history', {
        p_packaging_unit_id: id,
        p_actor_id: caller.user?.id || null,
      });
      if (rpcErr) {
        return NextResponse.json({ error: `Updated packaging unit, but historical recalculation failed: ${rpcErr.message}` }, { status: 500 });
      }
      recalcResult = rpcData;
    }

    const packagings = await fetchItemPackagingsWithUsage(admin, itemId);
    return NextResponse.json({ success: true, packaging: updated, packagings, recalcResult });
  } catch (err: any) {
    console.error('API PATCH /api/inventory/packaging error:', err);
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 400 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const caller = await resolvePackagingCaller(request);
    if (!caller.authorized) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    let id = request.nextUrl.searchParams.get('id');
    let mode = request.nextUrl.searchParams.get('mode') || 'auto';
    let remapToId = request.nextUrl.searchParams.get('remap_to_id');

    if (!id) {
      const body = await request.json().catch(() => null);
      id = body?.id || null;
      mode = body?.mode || mode;
      remapToId = body?.remap_to_id || remapToId;
    }

    if (!id) {
      return NextResponse.json({ error: 'Packaging id is required' }, { status: 400 });
    }

    const admin = createAdminClient();
    const { data: existing, error: fetchErr } = await admin
      .from('item_packaging_units')
      .select('*')
      .eq('id', id)
      .single();

    if (fetchErr || !existing) {
      return NextResponse.json({ error: 'Packaging unit not found' }, { status: 404 });
    }

    // Prevent deletion/archive if active nested child packaging units depend on this unit
    const { count: childCount } = await admin
      .from('item_packaging_units')
      .select('id', { count: 'exact', head: true })
      .eq('parent_packaging_unit_id', id)
      .eq('is_active', true);

    if ((childCount || 0) > 0) {
      return NextResponse.json(
        { error: 'Another nested packaging unit uses this unit as its parent. Update or remove the parent packaging first.' },
        { status: 409 }
      );
    }

    const { count: usageCount } = await admin
      .from('purchase_lines')
      .select('id', { count: 'exact', head: true })
      .eq('packaging_unit_id', id);

    const used = usageCount || 0;

    if (used === 0 && mode !== 'archive') {
      const { error: delErr } = await admin.from('item_packaging_units').delete().eq('id', id);
      if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });
    } else if (used > 0 && mode === 'remap' && remapToId) {
      const { data: targetPkg } = await admin
        .from('item_packaging_units')
        .select('id, inventory_item_id, pack_unit_name')
        .eq('id', remapToId)
        .single();
      if (!targetPkg || targetPkg.inventory_item_id !== existing.inventory_item_id) {
        return NextResponse.json({ error: 'Remap target packaging must belong to the same item' }, { status: 400 });
      }
      await admin
        .from('purchase_lines')
        .update({ packaging_unit_id: remapToId, pack_unit_snapshot: targetPkg.pack_unit_name })
        .eq('packaging_unit_id', id);

      const { error: delErr } = await admin.from('item_packaging_units').delete().eq('id', id);
      if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });
    } else {
      // Safe archive (keeps historical purchase_lines intact)
      const { error: archErr } = await admin
        .from('item_packaging_units')
        .update({ is_active: false, is_default: false })
        .eq('id', id);
      if (archErr) return NextResponse.json({ error: archErr.message }, { status: 500 });
    }

    const packagings = await fetchItemPackagingsWithUsage(admin, existing.inventory_item_id);
    return NextResponse.json({ success: true, usageCount: used, packagings });
  } catch (err: any) {
    console.error('API DELETE /api/inventory/packaging error:', err);
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
  }
}
