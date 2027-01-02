import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminCaller, writeAdminAuditLog } from '@/lib/admin/verify-admin-caller';
import { suggestHindiName } from '@/lib/i18n/suggest-hindi';

export async function GET(request: NextRequest) {
  const check = await verifyAdminCaller(request);
  if (!check.authorized) return NextResponse.json({ error: check.error }, { status: check.status });
  const { adminClient } = check;

  const [{ data: categories, error }, { data: exps }, { data: drawer }] = await Promise.all([
    adminClient.from('expense_categories').select('*').order('display_order', { ascending: true }).order('name', { ascending: true }),
    adminClient.from('expenses').select('category_id'),
    adminClient.from('daily_cash_drawer_entries').select('expense_category_id').not('expense_category_id', 'is', null),
  ]);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const usageMap = new Map<string, number>();
  for (const e of exps || []) {
    if (e.category_id) usageMap.set(e.category_id, (usageMap.get(e.category_id) || 0) + 1);
  }
  for (const d of drawer || []) {
    if (d.expense_category_id) usageMap.set(d.expense_category_id, (usageMap.get(d.expense_category_id) || 0) + 1);
  }

  return NextResponse.json({
    categories: (categories || []).map((c: any) => ({
      ...c,
      usageCount: usageMap.get(c.id) || 0,
    })),
  });
}

export async function POST(request: NextRequest) {
  const check = await verifyAdminCaller(request);
  if (!check.authorized) return NextResponse.json({ error: check.error }, { status: check.status });
  const { adminClient, caller } = check;

  try {
    const body = await request.json();
    const name = String(body?.name || '').trim();
    if (!name) return NextResponse.json({ error: 'Category name is required.' }, { status: 400 });

    const { data: existing } = await adminClient
      .from('expense_categories')
      .select('id, name')
      .ilike('name', name)
      .maybeSingle();
    if (existing) {
      return NextResponse.json({ error: `Category "${existing.name}" already exists.` }, { status: 409 });
    }

    const rawHi = String(body?.name_hi || '').trim();
    const name_hi = rawHi || suggestHindiName(name, 'expense_category').suggestion || name;
    const display_order = Number.isFinite(Number(body?.display_order)) ? Number(body.display_order) : 50;

    const { data: created, error } = await adminClient
      .from('expense_categories')
      .insert({ name, name_hi, display_order, is_active: true })
      .select('*')
      .single();

    if (error) {
      const status = error.code === '23505' ? 409 : 400;
      return NextResponse.json({ error: error.message }, { status });
    }

    await writeAdminAuditLog(adminClient, {
      userId: caller.id,
      action: 'CREATE',
      entityType: 'expense_categories',
      entityId: created.id,
      newValues: created,
    });

    return NextResponse.json({ category: { ...created, usageCount: 0 } }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to create category.' }, { status: 500 });
  }
}
