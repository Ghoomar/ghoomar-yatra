import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { createAdminClient } from '@/lib/supabase/admin';
import { fetchAllRows } from '@/lib/salary-engine';

const VALID_METHODS = new Set(['Bank Transfer', 'Cash', 'UPI', 'Cheque']);
const VALID_TYPES = new Set(['Salary Payment', 'Advance Salary', 'Settlement']);

async function computeFifoPreview(admin: any, employeeId: string, amount: number) {
  const periods = await fetchAllRows<any>(() =>
    admin
      .from('employee_salary_periods')
      .select('id, salary_month, net_earned_salary, paid_amount, pending_balance, payment_status')
      .eq('employee_id', employeeId)
      .order('salary_month', { ascending: true })
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
  );

  let remaining = Math.max(0, Math.round(amount * 100) / 100);
  const allocations: Array<{
    salary_period_id: string;
    salary_month: string;
    pending_before: number;
    allocated_amount: number;
    pending_after: number;
  }> = [];

  for (const p of periods || []) {
    if (remaining <= 0) break;
    const owed = Math.max(0, Math.round(Number(p.pending_balance ?? 0) * 100) / 100);
    if (owed <= 0) continue;
    const alloc = Math.round(Math.min(remaining, owed) * 100) / 100;
    if (alloc > 0) {
      allocations.push({
        salary_period_id: p.id,
        salary_month: p.salary_month,
        pending_before: owed,
        allocated_amount: alloc,
        pending_after: Math.round((owed - alloc) * 100) / 100,
      });
      remaining = Math.round((remaining - alloc) * 100) / 100;
    }
  }

  return {
    employee_id: employeeId,
    amount,
    allocations,
    unallocated_advance: remaining,
  };
}

export async function GET(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.financials') &&
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.employees')
    ) {
      return NextResponse.json({ error: 'Forbidden: people.financials permission required.' }, { status: 403 });
    }

    const admin = createAdminClient();
    const searchParams = request.nextUrl.searchParams;
    const employeeId = searchParams.get('employee_id');
    const salaryMonth = searchParams.get('salary_month');
    const salaryPeriodId = searchParams.get('salary_period_id');
    const previewMode = searchParams.get('preview') === 'true';

    if (previewMode) {
      const amt = Number(searchParams.get('amount') || 0);
      if (!employeeId || isNaN(amt) || amt <= 0) {
        return NextResponse.json({ error: 'Choose a staff member and enter an amount greater than 0.' }, { status: 400 });
      }
      const preview = await computeFifoPreview(admin, employeeId, amt);
      return NextResponse.json({ preview });
    }

    const data = await fetchAllRows<any>(() => {
      let query = admin
        .from('employee_salary_payments')
        .select(`
          *,
          employee:employees(id, name, name_hi, employee_code, monthly_salary),
          allocations:employee_salary_payment_allocations(
            id,
            salary_period_id,
            allocated_amount,
            period:employee_salary_periods(salary_month)
          )
        `)
        .order('payment_date', { ascending: false })
        .order('created_at', { ascending: false })
        .order('id', { ascending: true });

      if (employeeId) {
        query = query.eq('employee_id', employeeId);
      }
      if (salaryMonth) {
        query = query.eq('salary_month', salaryMonth);
      }
      if (salaryPeriodId) {
        query = query.eq('salary_period_id', salaryPeriodId);
      }

      return query;
    });

    const payments = (data || []).map((p: any) => ({
      ...p,
      payment_mode: p.payment_method,
      reference_no: p.reference_number,
      allocations: (p.allocations || []).map((a: any) => ({
        id: a.id,
        salary_period_id: a.salary_period_id,
        salary_month: a.period?.salary_month || null,
        allocated_amount: Number(a.allocated_amount),
      })),
    }));

    return NextResponse.json({ payments });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to fetch payments' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!hasPermission(caller.roleName, caller.permissionCodes, 'people.financials')) {
      return NextResponse.json({ error: 'Forbidden: people.financials permission required.' }, { status: 403 });
    }

    const admin = createAdminClient();
    const body = await request.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const employeeId = typeof body.employee_id === 'string' ? body.employee_id.trim() : '';
    const amount = Number(body.amount);
    const paymentDate = typeof body.payment_date === 'string' ? body.payment_date.trim() : '';
    const paymentMethod = String(body.payment_method ?? body.payment_mode ?? 'Bank Transfer').trim();
    const paymentType = String(body.payment_type ?? 'Salary Payment').trim();
    const rawRef = body.reference_number ?? body.reference_no;
    const referenceNumber = rawRef ? String(rawRef).trim() : null;
    const notes = body.notes ? String(body.notes).trim() : null;
    const salaryPeriodId = body.salary_period_id || null;
    const salaryMonth = body.salary_month || null;

    if (!employeeId) {
      return NextResponse.json({ error: 'Employee ID is required.' }, { status: 400 });
    }
    if (isNaN(amount) || amount <= 0) {
      return NextResponse.json({ error: 'Valid payment amount (> 0) is required.' }, { status: 400 });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
      return NextResponse.json({ error: 'Valid payment_date (YYYY-MM-DD) is required.' }, { status: 400 });
    }
    if (!VALID_METHODS.has(paymentMethod)) {
      return NextResponse.json({ error: `Invalid payment_method: ${paymentMethod}` }, { status: 400 });
    }
    if (!VALID_TYPES.has(paymentType)) {
      return NextResponse.json({ error: `Invalid payment_type: ${paymentType}` }, { status: 400 });
    }

    const paymentPayload = {
      employee_id: employeeId,
      salary_period_id: salaryPeriodId,
      salary_month: salaryMonth,
      payment_date: paymentDate,
      amount: Math.round(amount * 100) / 100,
      payment_method: paymentMethod,
      reference_number: referenceNumber,
      payment_type: paymentType,
      notes,
      recorded_by: caller.user.id,
      updated_by: caller.user.id,
    };

    const { data: newPayment, error: insertError } = await admin
      .from('employee_salary_payments')
      .insert(paymentPayload)
      .select()
      .single();

    if (insertError || !newPayment) {
      return NextResponse.json({ error: insertError?.message || 'Failed to insert payment.' }, { status: 500 });
    }

    // Run deterministic chronological FIFO allocation
    const { data: fifoResult, error: fifoErr } = await admin.rpc('fn_reallocate_employee_salary_fifo', {
      p_employee_id: employeeId,
    });

    if (fifoErr) {
      return NextResponse.json({ error: `Payment saved, but monthly balances could not refresh: ${fifoErr.message}` }, { status: 500 });
    }

    // Fetch updated payment with allocations and updated periods
    const [{ data: enrichedPayment }, updatedPeriods] = await Promise.all([
      admin
        .from('employee_salary_payments')
        .select(`
          *,
          allocations:employee_salary_payment_allocations(
            id,
            salary_period_id,
            allocated_amount,
            period:employee_salary_periods(salary_month)
          )
        `)
        .eq('id', newPayment.id)
        .single(),
      fetchAllRows<any>(() =>
        admin
          .from('employee_salary_periods')
          .select('*')
          .eq('employee_id', employeeId)
          .order('salary_month', { ascending: true })
          .order('id', { ascending: true })
      ),
    ]);

    try {
      await admin.from('audit_logs').insert({
        user_id: caller.user.id,
        action: 'SALARY_PAYMENT',
        entity_type: 'Salary Payment',
        entity_id: newPayment.id,
        new_values: enrichedPayment || newPayment,
        details: {
          employee_id: employeeId,
          amount: paymentPayload.amount,
          payment_type: paymentType,
          payment_method: paymentMethod,
          fifo: fifoResult,
        },
      });
    } catch {
      // Non-blocking audit log
    }

    return NextResponse.json(
      {
        success: true,
        payment: enrichedPayment || newPayment,
        fifo: fifoResult,
        periods: updatedPeriods || [],
      },
      { status: 201 }
    );
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to record salary payment' }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!hasPermission(caller.roleName, caller.permissionCodes, 'people.financials')) {
      return NextResponse.json({ error: 'Forbidden: people.financials permission required.' }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    if (!body || !body.id) {
      return NextResponse.json({ error: 'Payment id is required.' }, { status: 400 });
    }

    const paymentId = String(body.id).trim();
    const admin = createAdminClient();

    const { data: existing, error: exErr } = await admin
      .from('employee_salary_payments')
      .select('*')
      .eq('id', paymentId)
      .maybeSingle();

    if (exErr) {
      return NextResponse.json({ error: exErr.message }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json({ error: 'Salary payment not found.' }, { status: 404 });
    }

    const updatePayload: Record<string, any> = {
      updated_at: new Date().toISOString(),
      updated_by: caller.user.id,
    };

    if (body.amount !== undefined) {
      const amt = Number(body.amount);
      if (isNaN(amt) || amt <= 0) {
        return NextResponse.json({ error: 'Valid payment amount (> 0) is required.' }, { status: 400 });
      }
      updatePayload.amount = Math.round(amt * 100) / 100;
    }
    if (body.payment_date !== undefined) {
      const pd = String(body.payment_date).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(pd)) {
        return NextResponse.json({ error: 'Valid payment_date (YYYY-MM-DD) is required.' }, { status: 400 });
      }
      updatePayload.payment_date = pd;
    }
    if (body.payment_method !== undefined || body.payment_mode !== undefined) {
      const pm = String(body.payment_method ?? body.payment_mode).trim();
      if (!VALID_METHODS.has(pm)) {
        return NextResponse.json({ error: `Invalid payment_method: ${pm}` }, { status: 400 });
      }
      updatePayload.payment_method = pm;
    }
    if (body.payment_type !== undefined) {
      const pt = String(body.payment_type).trim();
      if (!VALID_TYPES.has(pt)) {
        return NextResponse.json({ error: `Invalid payment_type: ${pt}` }, { status: 400 });
      }
      updatePayload.payment_type = pt;
    }
    if (body.reference_number !== undefined || body.reference_no !== undefined) {
      const refVal = body.reference_number !== undefined ? body.reference_number : body.reference_no;
      updatePayload.reference_number = refVal ? String(refVal).trim() : null;
    }
    if (body.notes !== undefined) {
      updatePayload.notes = body.notes ? String(body.notes).trim() : null;
    }

    const { error: updErr } = await admin
      .from('employee_salary_payments')
      .update(updatePayload)
      .eq('id', paymentId);

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 500 });
    }

    const { data: fifoResult, error: fifoErr } = await admin.rpc('fn_reallocate_employee_salary_fifo', {
      p_employee_id: existing.employee_id,
    });
    if (fifoErr) {
      return NextResponse.json({ error: `Payment updated, but monthly balances could not refresh: ${fifoErr.message}` }, { status: 500 });
    }

    const [{ data: updatedPayment }, updatedPeriods] = await Promise.all([
      admin
        .from('employee_salary_payments')
        .select(`
          *,
          allocations:employee_salary_payment_allocations(
            id,
            salary_period_id,
            allocated_amount,
            period:employee_salary_periods(salary_month)
          )
        `)
        .eq('id', paymentId)
        .single(),
      fetchAllRows<any>(() =>
        admin
          .from('employee_salary_periods')
          .select('*')
          .eq('employee_id', existing.employee_id)
          .order('salary_month', { ascending: true })
          .order('id', { ascending: true })
      ),
    ]);

    try {
      await admin.from('audit_logs').insert({
        user_id: caller.user.id,
        action: 'UPDATE',
        entity_type: 'Salary Payment',
        entity_id: paymentId,
        old_values: existing,
        new_values: updatedPayment,
      });
    } catch {
      // Non-blocking audit log
    }

    return NextResponse.json({
      success: true,
      payment: updatedPayment,
      fifo: fifoResult,
      periods: updatedPeriods || [],
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to update salary payment' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!caller.isAdmin && !hasPermission(caller.roleName, caller.permissionCodes, 'people.financials')) {
      return NextResponse.json({ error: 'Forbidden: people.financials permission required.' }, { status: 403 });
    }

    let paymentId = request.nextUrl.searchParams.get('id') || '';
    if (!paymentId) {
      const body = await request.json().catch(() => null);
      if (body?.id) paymentId = String(body.id).trim();
    }

    if (!paymentId) {
      return NextResponse.json({ error: 'Payment id is required.' }, { status: 400 });
    }

    const admin = createAdminClient();
    const { data: existing, error: exErr } = await admin
      .from('employee_salary_payments')
      .select('*')
      .eq('id', paymentId)
      .maybeSingle();

    if (exErr) {
      return NextResponse.json({ error: exErr.message }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json({ error: 'Salary payment not found.' }, { status: 404 });
    }

    const { error: delErr } = await admin
      .from('employee_salary_payments')
      .delete()
      .eq('id', paymentId);

    if (delErr) {
      return NextResponse.json({ error: delErr.message }, { status: 500 });
    }

    const { data: fifoResult, error: fifoErr } = await admin.rpc('fn_reallocate_employee_salary_fifo', {
      p_employee_id: existing.employee_id,
    });
    if (fifoErr) {
      return NextResponse.json({ error: `Payment deleted, but monthly balances could not refresh: ${fifoErr.message}` }, { status: 500 });
    }

    const updatedPeriods = await fetchAllRows<any>(() =>
      admin
        .from('employee_salary_periods')
        .select('*')
        .eq('employee_id', existing.employee_id)
        .order('salary_month', { ascending: true })
        .order('id', { ascending: true })
    );

    try {
      await admin.from('audit_logs').insert({
        user_id: caller.user.id,
        action: 'DELETE',
        entity_type: 'Salary Payment',
        entity_id: paymentId,
        old_values: existing,
      });
    } catch {
      // Non-blocking audit log
    }

    return NextResponse.json({
      success: true,
      deletedId: paymentId,
      fifo: fifoResult,
      periods: updatedPeriods || [],
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to delete salary payment' }, { status: 500 });
  }
}
