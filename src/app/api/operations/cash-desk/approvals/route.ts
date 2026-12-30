import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveCashDeskAuth } from '@/lib/operations/cash-desk-auth';

export async function POST(request: NextRequest) {
  try {
    const auth = await resolveCashDeskAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!auth.isGmOrAdmin) {
      return NextResponse.json(
        { error: 'Forbidden: Only General Manager, Owner, or Admin can approve expenses.' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const drawerEntryId = String(body?.drawer_entry_id || '').trim();
    const expenseId = String(body?.expense_id || '').trim();
    const decision = String(body?.decision || '').trim();
    const note = String(body?.approval_note || '').trim() || null;

    if (!['approved', 'rejected'].includes(decision) || (!drawerEntryId && !expenseId)) {
      return NextResponse.json({ error: 'Invalid approval request.' }, { status: 400 });
    }

    const db = createAdminClient();
    const nowIso = new Date().toISOString();

    let resolvedExpenseId = expenseId || null;
    if (drawerEntryId) {
      const { data: entry } = await db
        .from('daily_cash_drawer_entries')
        .update({
          approval_status: decision,
          approved_by_user_id: auth.user.id,
          approved_at: nowIso,
          approval_note: note,
        })
        .eq('id', drawerEntryId)
        .select('id, expense_id')
        .maybeSingle();
      if (entry?.expense_id) resolvedExpenseId = entry.expense_id;
    }

    if (resolvedExpenseId) {
      await db
        .from('expenses')
        .update({
          approval_status: decision,
          approved_by_user_id: auth.user.id,
          approved_at: nowIso,
          approved_by: auth.roleName || 'Management',
        })
        .eq('id', resolvedExpenseId);
    }

    return NextResponse.json({
      success: true,
      decision,
      drawer_entry_id: drawerEntryId || null,
      expense_id: resolvedExpenseId,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to update approval.' }, { status: 500 });
  }
}
