import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminCaller, writeAdminAuditLog } from '@/lib/admin/verify-admin-caller';
import { suggestHindiName } from '@/lib/i18n/suggest-hindi';

export async function GET(request: NextRequest) {
  const check = await verifyAdminCaller(request);
  if (!check.authorized) return NextResponse.json({ error: check.error }, { status: check.status });
  const { adminClient } = check;

  const [{ data: rows, error }, { data: txns }] = await Promise.all([
    adminClient.from('paytm_pos_master').select('*').order('pos_id', { ascending: true }),
    adminClient.from('paytm_transactions').select('pos_id'),
  ]);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const countMap = new Map<string, number>();
  for (const t of txns || []) {
    countMap.set(t.pos_id, (countMap.get(t.pos_id) || 0) + 1);
  }

  return NextResponse.json({
    terminals: (rows || []).map((r: any) => ({
      ...r,
      txnCount: countMap.get(r.pos_id) || 0,
    })),
  });
}

export async function POST(request: NextRequest) {
  const check = await verifyAdminCaller(request);
  if (!check.authorized) return NextResponse.json({ error: check.error }, { status: check.status });
  const { adminClient, caller } = check;

  try {
    const body = await request.json();
    const pos_id = String(body?.pos_id || '').trim();
    const display_name_en = String(body?.display_name_en || '').trim();
    const default_channel = String(body?.default_channel || '').trim() || 'restaurant_upi';

    if (!pos_id || !display_name_en) {
      return NextResponse.json({ error: 'POS ID and English name are required.' }, { status: 400 });
    }

    const display_name_hi =
      String(body?.display_name_hi || '').trim() ||
      suggestHindiName(display_name_en, 'general').suggestion ||
      display_name_en;
    const auto_classify_purpose = String(body?.auto_classify_purpose || '').trim() || null;
    const strict_cutover_date = String(body?.strict_cutover_date || '').trim() || null;

    const { data: created, error } = await adminClient
      .from('paytm_pos_master')
      .insert({
        pos_id,
        display_name_en,
        display_name_hi,
        default_channel,
        auto_classify_purpose,
        strict_cutover_date,
        is_active: body?.is_active !== false,
      })
      .select('*')
      .single();

    if (error) {
      const status = error.code === '23505' ? 409 : 400;
      return NextResponse.json({ error: error.message }, { status });
    }

    await writeAdminAuditLog(adminClient, {
      userId: caller.id,
      action: 'CREATE',
      entityType: 'paytm_pos_master',
      entityId: pos_id,
      newValues: created,
    });

    return NextResponse.json({ terminal: { ...created, txnCount: 0 } }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to add terminal.' }, { status: 500 });
  }
}
