import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminCaller, writeAdminAuditLog } from '@/lib/admin/verify-admin-caller';

export async function PATCH(request: NextRequest) {
  const check = await verifyAdminCaller(request);
  if (!check.authorized) return NextResponse.json({ error: check.error }, { status: check.status });
  const { adminClient, caller } = check;

  try {
    const body = await request.json();
    const id = String(body?.id || '').trim();
    const target_value = Number(body?.target_value);
    const notes = body?.notes !== undefined ? String(body.notes || '').trim() || null : undefined;

    if (!id || !Number.isFinite(target_value) || target_value < 0) {
      return NextResponse.json({ error: 'Valid target id and non-negative value required.' }, { status: 400 });
    }

    const { data: existing } = await adminClient
      .from('financial_targets')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (!existing) return NextResponse.json({ error: 'Target not found.' }, { status: 404 });

    const patch: Record<string, any> = {
      target_value: Math.round(target_value * 100) / 100,
      updated_at: new Date().toISOString(),
    };
    if (notes !== undefined) patch.notes = notes;

    const { data: updated, error } = await adminClient
      .from('financial_targets')
      .update(patch)
      .eq('id', id)
      .select('*')
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    await writeAdminAuditLog(adminClient, {
      userId: caller.id,
      action: 'UPDATE',
      entityType: 'financial_targets',
      entityId: id,
      oldValues: existing,
      newValues: updated,
    });

    return NextResponse.json({ target: updated });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to update target.' }, { status: 500 });
  }
}
