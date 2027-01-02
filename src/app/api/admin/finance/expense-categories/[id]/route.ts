import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminCaller, writeAdminAuditLog } from '@/lib/admin/verify-admin-caller';
import { suggestHindiName } from '@/lib/i18n/suggest-hindi';

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const check = await verifyAdminCaller(request);
  if (!check.authorized) return NextResponse.json({ error: check.error }, { status: check.status });
  const { adminClient, caller } = check;
  const { id } = await context.params;

  try {
    const body = await request.json();
    const { data: existing } = await adminClient
      .from('expense_categories')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (!existing) return NextResponse.json({ error: 'Category not found.' }, { status: 404 });

    const patch: Record<string, any> = {};
    if (body?.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return NextResponse.json({ error: 'Name cannot be empty.' }, { status: 400 });
      if (name.toLowerCase() !== String(existing.name).trim().toLowerCase()) {
        const { data: dup } = await adminClient
          .from('expense_categories')
          .select('id, name')
          .ilike('name', name)
          .neq('id', id)
          .maybeSingle();
        if (dup) {
          return NextResponse.json({ error: `Category "${dup.name}" already exists.` }, { status: 409 });
        }
      }
      patch.name = name;
    }
    if (body?.name_hi !== undefined) {
      const rawHi = String(body.name_hi || '').trim();
      patch.name_hi = rawHi || suggestHindiName(patch.name || existing.name, 'expense_category').suggestion || null;
    }
    if (body?.display_order !== undefined && Number.isFinite(Number(body.display_order))) {
      patch.display_order = Math.floor(Number(body.display_order));
    }
    if (typeof body?.is_active === 'boolean') {
      patch.is_active = body.is_active;
    }

    const { data: updated, error } = await adminClient
      .from('expense_categories')
      .update(patch)
      .eq('id', id)
      .select('*')
      .single();

    if (error) {
      const status = error.code === '23505' ? 409 : 400;
      return NextResponse.json({ error: error.message }, { status });
    }

    // Sync renamed category_label on cash drawer entries
    if (patch.name && patch.name !== existing.name) {
      await adminClient
        .from('daily_cash_drawer_entries')
        .update({ category_label: patch.name })
        .eq('expense_category_id', id);
    }

    await writeAdminAuditLog(adminClient, {
      userId: caller.id,
      action: 'UPDATE',
      entityType: 'expense_categories',
      entityId: id,
      oldValues: existing,
      newValues: updated,
    });

    return NextResponse.json({ category: updated });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to update category.' }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const check = await verifyAdminCaller(request);
  if (!check.authorized) return NextResponse.json({ error: check.error }, { status: check.status });
  const { adminClient, caller } = check;
  const { id } = await context.params;

  let mergeIntoId: string | null = request.nextUrl.searchParams.get('mergeInto') || null;
  if (!mergeIntoId) {
    try {
      const body = await request.json();
      if (body?.mergeIntoId) mergeIntoId = String(body.mergeIntoId).trim();
    } catch {
      // No body on DELETE is fine
    }
  }

  const { data, error } = await adminClient.rpc('fn_merge_or_delete_expense_category_atomic', {
    p_source_id: id,
    p_target_id: mergeIntoId,
    p_actor_id: caller.id,
    p_caller_is_admin: true,
  });

  if (error) {
    const status = error.message?.includes('CATEGORY_IN_USE') ? 409 : 400;
    return NextResponse.json({ error: error.message }, { status });
  }

  await writeAdminAuditLog(adminClient, {
    userId: caller.id,
    action: mergeIntoId ? 'MERGE_DELETE' : 'DELETE',
    entityType: 'expense_categories',
    entityId: id,
    newValues: data,
  });

  return NextResponse.json(data);
}
