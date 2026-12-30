import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveCashDeskAuth } from '@/lib/operations/cash-desk-auth';

export async function POST(request: NextRequest) {
  try {
    const auth = await resolveCashDeskAuth(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!auth.canWriteCashDesk) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const body = await request.json();
    const {
      original_business_date,
      sales_order_id,
      invoice_no,
      party_type,
      employee_id,
      party_name,
      party_phone,
      original_amount,
      notes,
    } = body || {};

    if (
      !original_business_date ||
      !invoice_no ||
      !['staff', 'landlord', 'customer'].includes(party_type) ||
      !party_name ||
      !(Number(original_amount) > 0)
    ) {
      return NextResponse.json({ error: 'Invalid due bill tag fields.' }, { status: 400 });
    }

    const db = createAdminClient();
    const { data, error } = await db
      .from('due_receivables')
      .upsert(
        {
          original_business_date,
          sales_order_id: sales_order_id || null,
          invoice_no: String(invoice_no).trim(),
          party_type,
          employee_id: party_type === 'staff' ? employee_id || null : null,
          party_name: String(party_name).trim(),
          party_phone: party_phone ? String(party_phone).trim() : null,
          original_amount: Math.round(Number(original_amount) * 100) / 100,
          notes: notes ? String(notes).trim() : null,
          tagged_by: auth.user.id,
        },
        { onConflict: 'original_business_date,invoice_no' }
      )
      .select('*')
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ due_receivable: data });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to tag due bill.' }, { status: 500 });
  }
}
