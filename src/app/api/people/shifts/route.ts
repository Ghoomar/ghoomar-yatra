import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { createAdminClient } from '@/lib/supabase/admin';

export async function GET(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }

    const admin = createAdminClient();
    const { data: shifts, error } = await admin
      .from('shifts')
      .select('id, name, name_hi, start_time, end_time, crosses_midnight, grace_minutes, is_active, created_at, updated_at')
      .order('start_time', { ascending: true })
      .order('name', { ascending: true });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({
      shifts: shifts || [],
      callerRole: caller.roleName,
      isAdmin: caller.isAdmin,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to fetch shifts.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!caller.isAdmin) {
      return NextResponse.json({ error: 'Forbidden: Admin role required to manage shifts.' }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const nameHi = typeof body.name_hi === 'string' && body.name_hi.trim() ? body.name_hi.trim() : null;
    const startTime = typeof body.start_time === 'string' ? body.start_time.trim() : '';
    const endTime = typeof body.end_time === 'string' ? body.end_time.trim() : '';
    const crossesMidnight = Boolean(body.crosses_midnight);
    const graceMinutes =
      body.grace_minutes !== undefined && body.grace_minutes !== null
        ? Math.max(0, parseInt(String(body.grace_minutes), 10) || 0)
        : 0;
    const isActive = body.is_active !== false;

    if (!name || !startTime || !endTime) {
      return NextResponse.json(
        { error: 'Shift name, start_time, and end_time are required.' },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: shift, error } = await admin
      .from('shifts')
      .insert({
        name,
        name_hi: nameHi,
        start_time: startTime,
        end_time: endTime,
        crosses_midnight: crossesMidnight,
        grace_minutes: graceMinutes,
        is_active: isActive,
      })
      .select()
      .single();

    if (error) {
      const status = error.code === '23505' ? 409 : 500;
      return NextResponse.json({ error: error.message }, { status });
    }

    return NextResponse.json({ success: true, shift }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to create shift.' }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!caller.isAdmin) {
      return NextResponse.json({ error: 'Forbidden: Admin role required to update or assign shifts.' }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const admin = createAdminClient();

    // Mode 1: Bulk or individual employee shift assignment
    if (body.action === 'assign' || body.employee_ids !== undefined || body.employee_id !== undefined) {
      const targetShiftId = body.shift_id ? String(body.shift_id).trim() : null;
      const empIds: string[] = Array.isArray(body.employee_ids)
        ? body.employee_ids.map((id: any) => String(id).trim()).filter(Boolean)
        : body.employee_id
        ? [String(body.employee_id).trim()]
        : [];

      if (empIds.length === 0) {
        return NextResponse.json({ error: 'employee_ids or employee_id is required for assignment.' }, { status: 400 });
      }

      if (targetShiftId) {
        const { data: shiftExists, error: sErr } = await admin
          .from('shifts')
          .select('id')
          .eq('id', targetShiftId)
          .maybeSingle();
        if (sErr || !shiftExists) {
          return NextResponse.json({ error: 'Target shift not found.' }, { status: 404 });
        }
      }

      const { data: updatedEmps, error: updErr } = await admin
        .from('employees')
        .update({
          assigned_shift_id: targetShiftId,
          updated_at: new Date().toISOString(),
        })
        .in('id', empIds)
        .select('id');

      if (updErr) {
        return NextResponse.json({ error: updErr.message }, { status: 500 });
      }

      return NextResponse.json({
        success: true,
        updatedCount: (updatedEmps || []).length,
        shift_id: targetShiftId,
      });
    }

    // Mode 2: Update shift configuration
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!id) {
      return NextResponse.json({ error: 'Shift id is required.' }, { status: 400 });
    }

    const updatePayload: Record<string, any> = { updated_at: new Date().toISOString() };
    if (body.name !== undefined) {
      const nm = String(body.name).trim();
      if (!nm) return NextResponse.json({ error: 'Shift name cannot be empty.' }, { status: 400 });
      updatePayload.name = nm;
    }
    if (body.name_hi !== undefined) {
      updatePayload.name_hi = body.name_hi ? String(body.name_hi).trim() : null;
    }
    if (body.start_time !== undefined) {
      updatePayload.start_time = String(body.start_time).trim();
    }
    if (body.end_time !== undefined) {
      updatePayload.end_time = String(body.end_time).trim();
    }
    if (body.crosses_midnight !== undefined) {
      updatePayload.crosses_midnight = Boolean(body.crosses_midnight);
    }
    if (body.grace_minutes !== undefined) {
      updatePayload.grace_minutes = Math.max(0, parseInt(String(body.grace_minutes), 10) || 0);
    }
    if (body.is_active !== undefined) {
      updatePayload.is_active = Boolean(body.is_active);
    }

    const { data: shift, error } = await admin
      .from('shifts')
      .update(updatePayload)
      .eq('id', id)
      .select()
      .maybeSingle();

    if (error) {
      const status = error.code === '23505' ? 409 : 500;
      return NextResponse.json({ error: error.message }, { status });
    }
    if (!shift) {
      return NextResponse.json({ error: 'Shift not found.' }, { status: 404 });
    }

    return NextResponse.json({ success: true, shift });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to update shift.' }, { status: 500 });
  }
}
