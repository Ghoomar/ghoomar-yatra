import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { createAdminClient } from '@/lib/supabase/admin';

export async function POST(request: NextRequest) {
  const caller = await resolveFinanceCallerAuth(request);
  if (!caller) return NextResponse.json({}, { status: 401 });
  const bill = await request.json().catch(() => null);
  if (!bill || typeof bill.create !== 'boolean') {
    return NextResponse.json({}, { status: 400 });
  }
  if (!(bill.create ? caller.canManagePurchases : caller.canEditPurchases)) {
    return NextResponse.json({}, { status: 403 });
  }
  if (!Array.isArray(bill.lines) || !bill.lines.length || !bill.lines.every((line: Record<string, unknown>) =>
    line && line.item_id && line.unit_id && Number.isFinite(line.quantity) && Number(line.quantity) > 0 &&
    Number.isFinite(line.rate) && Number(line.rate) >= 0 && Number.isFinite(line.total_amount) && Number(line.total_amount) >= 0
  )) return NextResponse.json({}, { status: 400 });
  const orderedLines = bill.lines.map((line: Record<string, unknown>, idx: number) => ({
    ...line,
    sort_order: Number.isInteger(line.sort_order) ? line.sort_order : idx,
  }));
  const { data, error } = await createAdminClient().rpc('save_purchase_bill', {
    p_id: bill.id, p_new: bill.create === true, p_vendor: bill.vendor_id, p_date: bill.date,
    p_bill: bill.reference, p_notes: bill.notes, p_lines: orderedLines, p_freight: bill.conveyance,
    p_actor: caller.user.id, p_ack: bill.acknowledged || [],
  });
  return NextResponse.json(error ? { error: error.message } : data, { status: error ? 400 : 200 });
}
