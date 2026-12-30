import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminCaller, writeAdminAuditLog } from '@/lib/admin/verify-admin-caller';
import { validateCashDeskRules } from '@/lib/admin/settings-config';

const RULE_KEYS = [
  'business_day_rollover_time',
  'paytm_strict_cutover_date',
  'cashier_self_expense_limit',
  'cash_variance_tolerance',
] as const;

export async function GET(request: NextRequest) {
  const check = await verifyAdminCaller(request);
  if (!check.authorized) return NextResponse.json({ error: check.error }, { status: check.status });
  const { adminClient } = check;

  const { data: rows, error } = await adminClient
    .from('system_settings')
    .select('key, value, description, updated_at')
    .in('key', [...RULE_KEYS]);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const map = new Map<string, any>();
  for (const r of rows || []) map.set(r.key, r.value);

  return NextResponse.json({
    rules: {
      business_day_rollover_time: String(map.get('business_day_rollover_time') ?? '02:30').replace(/^"|"$/g, ''),
      paytm_strict_cutover_date: String(map.get('paytm_strict_cutover_date') ?? '2026-12-29').replace(/^"|"$/g, ''),
      cashier_self_expense_limit: Number(map.get('cashier_self_expense_limit') ?? 1000),
      cash_variance_tolerance: Number(map.get('cash_variance_tolerance') ?? 50),
    },
  });
}

export async function PATCH(request: NextRequest) {
  const check = await verifyAdminCaller(request);
  if (!check.authorized) return NextResponse.json({ error: check.error }, { status: check.status });
  const { adminClient, caller } = check;

  try {
    const body = await request.json();
    const validation = validateCashDeskRules(body || {});
    if (!validation.valid || !validation.normalized) {
      return NextResponse.json({ error: validation.error || 'Invalid settings.' }, { status: 400 });
    }
    const n = validation.normalized;
    const nowIso = new Date().toISOString();

    const upserts = [
      { key: 'business_day_rollover_time', value: n.business_day_rollover_time, updated_at: nowIso },
      { key: 'paytm_strict_cutover_date', value: n.paytm_strict_cutover_date, updated_at: nowIso },
      { key: 'cashier_self_expense_limit', value: n.cashier_self_expense_limit, updated_at: nowIso },
      { key: 'cash_variance_tolerance', value: n.cash_variance_tolerance, updated_at: nowIso },
    ];

    const { error } = await adminClient
      .from('system_settings')
      .upsert(upserts, { onConflict: 'key' });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    await writeAdminAuditLog(adminClient, {
      userId: caller.id,
      action: 'UPDATE',
      entityType: 'system_settings',
      entityId: 'cash_desk_rules',
      newValues: n,
    });

    return NextResponse.json({ rules: n });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to save rules.' }, { status: 500 });
  }
}
