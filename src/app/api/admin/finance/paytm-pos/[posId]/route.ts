import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminCaller, writeAdminAuditLog } from '@/lib/admin/verify-admin-caller';

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ posId: string }> }
) {
  const check = await verifyAdminCaller(request);
  if (!check.authorized) return NextResponse.json({ error: check.error }, { status: check.status });
  const { adminClient, caller } = check;
  const { posId } = await context.params;
  const decodedPosId = decodeURIComponent(posId);

  try {
    const body = await request.json();
    const { data: existing } = await adminClient
      .from('paytm_pos_master')
      .select('*')
      .eq('pos_id', decodedPosId)
      .maybeSingle();
    if (!existing) return NextResponse.json({ error: 'Terminal not found.' }, { status: 404 });

    const patch: Record<string, any> = {};
    if (body?.display_name_en !== undefined) patch.display_name_en = String(body.display_name_en).trim();
    if (body?.display_name_hi !== undefined) patch.display_name_hi = String(body.display_name_hi).trim();
    if (body?.default_channel !== undefined) patch.default_channel = String(body.default_channel).trim();
    if (body?.auto_classify_purpose !== undefined) {
      patch.auto_classify_purpose = String(body.auto_classify_purpose || '').trim() || null;
    }
    if (body?.strict_cutover_date !== undefined) {
      patch.strict_cutover_date = String(body.strict_cutover_date || '').trim() || null;
    }
    if (typeof body?.is_active === 'boolean') patch.is_active = body.is_active;

    const { data: updated, error } = await adminClient
      .from('paytm_pos_master')
      .update(patch)
      .eq('pos_id', decodedPosId)
      .select('*')
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    await writeAdminAuditLog(adminClient, {
      userId: caller.id,
      action: 'UPDATE',
      entityType: 'paytm_pos_master',
      entityId: decodedPosId,
      oldValues: existing,
      newValues: updated,
    });

    return NextResponse.json({ terminal: updated });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to update terminal.' }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ posId: string }> }
) {
  const check = await verifyAdminCaller(request);
  if (!check.authorized) return NextResponse.json({ error: check.error }, { status: check.status });
  const { adminClient, caller } = check;
  const { posId } = await context.params;
  const decodedPosId = decodeURIComponent(posId);

  const { count } = await adminClient
    .from('paytm_transactions')
    .select('id', { count: 'exact', head: true })
    .eq('pos_id', decodedPosId);

  if ((count || 0) > 0) {
    return NextResponse.json(
      { error: `POS_IN_USE: ${count} transaction(s) reference this terminal. Deactivate instead.` },
      { status: 409 }
    );
  }

  const { error } = await adminClient.from('paytm_pos_master').delete().eq('pos_id', decodedPosId);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });

  await writeAdminAuditLog(adminClient, {
    userId: caller.id,
    action: 'DELETE',
    entityType: 'paytm_pos_master',
    entityId: decodedPosId,
  });

  return NextResponse.json({ deleted: true, pos_id: decodedPosId });
}
