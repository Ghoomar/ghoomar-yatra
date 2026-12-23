import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { createAdminClient } from '@/lib/supabase/admin';
import { getTodayBusinessDate } from '@/lib/utils';
import { fetchAllRows } from '@/lib/salary-engine';
import { isValidIndianPhone, normalizeIndianPhone } from '@/lib/validation/phone';
import { suggestHindiName } from '@/lib/i18n/suggest-hindi';

const VALID_STATUSES = new Set(['Active', 'Inactive', 'Left', 'On Leave', 'Resigned', 'Terminated']);
const EXIT_STATUSES = new Set(['Inactive', 'Left', 'Resigned', 'Terminated']);
const VALID_EMPLOYMENT_TYPES = new Set(['Full-Time', 'Part-Time', 'Contract', 'Daily']);
const VALID_GENDERS = new Set(['Male', 'Female', 'Other']);

function buildBankDetails(body: any, existingBank?: any) {
  const incomingObj =
    body.bank_details && typeof body.bank_details === 'object' ? body.bank_details : {};
  const hasAnyBankKey =
    body.bank_details !== undefined ||
    body.bank_name !== undefined ||
    body.ifsc_code !== undefined ||
    body.bank_branch !== undefined ||
    body.account_number !== undefined;

  if (!hasAnyBankKey) return undefined;

  const merged = {
    ...(existingBank && typeof existingBank === 'object' ? existingBank : {}),
    ...incomingObj,
  } as Record<string, any>;

  if (body.bank_name !== undefined) merged.bank_name = body.bank_name ? String(body.bank_name).trim() : null;
  if (body.ifsc_code !== undefined) merged.ifsc_code = body.ifsc_code ? String(body.ifsc_code).trim() : null;
  if (body.bank_branch !== undefined) merged.bank_branch = body.bank_branch ? String(body.bank_branch).trim() : null;
  if (body.account_number !== undefined)
    merged.account_number = body.account_number ? String(body.account_number).trim() : null;

  const hasValue = Object.values(merged).some((v) => v !== null && v !== undefined && String(v).trim() !== '');
  return hasValue ? merged : null;
}

export async function GET(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.employees') &&
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.attendance') &&
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.financials')
    ) {
      return NextResponse.json({ error: 'Forbidden: people permission required.' }, { status: 403 });
    }

    const admin = createAdminClient();
    const url = new URL(request.url);
    const searchParams = request.nextUrl ? request.nextUrl.searchParams : url.searchParams;
    const id = searchParams.get('id');
    const includeHistory = searchParams.get('include_history') === 'true';
    const includeContractors = searchParams.get('include_contractors') === 'true';

    // Single-employee detail mode (used by StaffLedgerDrawer)
    if (id) {
      const [{ data: emp, error: empErr }, history, periods, payments] =
        await Promise.all([
          admin
            .from('employees')
            .select(
              `*,
               department:departments(id, name, name_hi),
               team:teams(id, name, name_hi),
               role:employee_roles(id, name, name_hi),
               assigned_shift:shifts(id, name, name_hi, start_time, end_time, crosses_midnight, grace_minutes)`
            )
            .eq('id', id)
            .maybeSingle(),
          fetchAllRows<any>(() =>
            admin
              .from('employee_employment_history')
              .select('*')
              .eq('employee_id', id)
              .order('effective_date', { ascending: false })
              .order('created_at', { ascending: false })
              .order('id', { ascending: true })
          ),
          fetchAllRows<any>(() =>
            admin
              .from('employee_salary_periods')
              .select('id, net_earned_salary, paid_amount, pending_balance')
              .eq('employee_id', id)
              .order('id', { ascending: true })
          ),
          fetchAllRows<any>(() =>
            admin
              .from('employee_salary_payments')
              .select('id, amount, unallocated_advance')
              .eq('employee_id', id)
              .order('id', { ascending: true })
          ),
        ]);

      if (empErr) {
        return NextResponse.json({ error: empErr.message }, { status: 500 });
      }
      if (!emp) {
        return NextResponse.json({ error: 'Employee not found.' }, { status: 404 });
      }

      const totalEarned =
        Math.round((periods || []).reduce((s: number, p: any) => s + Number(p.net_earned_salary || 0), 0) * 100) /
        100;
      const sumPaymentAmounts =
        Math.round((payments || []).reduce((s: number, p: any) => s + Number(p.amount || 0), 0) * 100) / 100;
      const sumPeriodPaid =
        Math.round((periods || []).reduce((s: number, p: any) => s + Number(p.paid_amount || 0), 0) * 100) / 100;
      const totalPaid = (payments || []).length > 0 ? sumPaymentAmounts : sumPeriodPaid;

      const sumPeriodPending = (periods || []).reduce(
        (s: number, p: any) => s + Number(p.pending_balance || 0),
        0
      );
      const sumUnallocatedAdv = (payments || []).reduce(
        (s: number, p: any) => s + Number(p.unallocated_advance || 0),
        0
      );
      const totalBalance = Math.round((sumPeriodPending - sumUnallocatedAdv) * 100) / 100;
      const pendingClearance = emp.employment_status !== 'Active' && totalBalance > 0;

      return NextResponse.json({
        employee: {
          ...emp,
          total_balance: totalBalance,
          pending_clearance: pendingClearance,
        },
        history: history || [],
        financialSummary: {
          totalEarned,
          totalPaid,
          totalBalance,
          pendingClearance,
        },
      });
    }

    // Directory list mode (paginated >1,000 rows for all-time periods/payments/employees/history)
    const [
      emps,
      { data: departments },
      { data: teams },
      { data: roles },
      { data: shifts },
      allPeriods,
      allPayments,
      historyRows,
    ] = await Promise.all([
      fetchAllRows<any>(() => {
        let empQuery = admin
          .from('employees')
          .select(
            `*,
             department:departments(id, name, name_hi),
             team:teams(id, name, name_hi),
             role:employee_roles(id, name, name_hi),
             assigned_shift:shifts(id, name, name_hi, start_time, end_time, crosses_midnight, grace_minutes)`
          )
          .order('name', { ascending: true })
          .order('id', { ascending: true });

        if (!includeContractors) {
          empQuery = empQuery.eq('is_contractor_aggregate', false);
        }
        return empQuery;
      }),
      admin.from('departments').select('*').order('name'),
      admin.from('teams').select('*').order('name'),
      admin.from('employee_roles').select('*').order('name'),
      admin.from('shifts').select('*').order('start_time').order('name'),
      fetchAllRows<{ employee_id: string; pending_balance: number | string | null }>(() =>
        admin
          .from('employee_salary_periods')
          .select('employee_id, pending_balance')
          .order('id', { ascending: true })
      ),
      fetchAllRows<{ employee_id: string; unallocated_advance: number | string | null }>(() =>
        admin
          .from('employee_salary_payments')
          .select('employee_id, unallocated_advance')
          .order('id', { ascending: true })
      ),
      includeHistory
        ? fetchAllRows<any>(() =>
            admin
              .from('employee_employment_history')
              .select('*')
              .order('effective_date', { ascending: false })
              .order('created_at', { ascending: false })
              .order('id', { ascending: true })
          )
        : Promise.resolve(null),
    ]);

    const pendingByEmp = new Map<string, number>();
    for (const p of allPeriods) {
      pendingByEmp.set(p.employee_id, (pendingByEmp.get(p.employee_id) || 0) + Number(p.pending_balance || 0));
    }

    const advByEmp = new Map<string, number>();
    for (const pay of allPayments) {
      advByEmp.set(pay.employee_id, (advByEmp.get(pay.employee_id) || 0) + Number(pay.unallocated_advance || 0));
    }

    const historyByEmp = new Map<string, any[]>();
    if (Array.isArray(historyRows)) {
      for (const h of historyRows) {
        const list = historyByEmp.get(h.employee_id) || [];
        list.push(h);
        historyByEmp.set(h.employee_id, list);
      }
    }

    const enriched = (emps || []).map((e: any) => {
      const pending = pendingByEmp.get(e.id) || 0;
      const adv = advByEmp.get(e.id) || 0;
      const totalBalance = Math.round((pending - adv) * 100) / 100;
      const pendingClearance = e.employment_status !== 'Active' && totalBalance > 0;
      return {
        ...e,
        total_balance: totalBalance,
        pending_clearance: pendingClearance,
        ...(includeHistory ? { history: historyByEmp.get(e.id) || [] } : {}),
      };
    });

    return NextResponse.json({
      employees: enriched,
      departments: departments || [],
      teams: teams || [],
      roles: roles || [],
      shifts: shifts || [],
      callerRole: caller.roleName,
      isAdmin: caller.isAdmin,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to load employees.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!hasPermission(caller.roleName, caller.permissionCodes, 'people.employees')) {
      return NextResponse.json({ error: 'Forbidden: people.employees permission required.' }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return NextResponse.json({ error: 'Employee name is required.' }, { status: 400 });
    }

    const employmentStatus = body.employment_status ? String(body.employment_status).trim() : 'Active';
    if (!VALID_STATUSES.has(employmentStatus)) {
      return NextResponse.json({ error: `Invalid employment_status: ${employmentStatus}` }, { status: 400 });
    }

    const employmentType = body.employment_type ? String(body.employment_type).trim() : 'Full-Time';
    if (!VALID_EMPLOYMENT_TYPES.has(employmentType)) {
      return NextResponse.json({ error: `Invalid employment_type: ${employmentType}` }, { status: 400 });
    }

    const gender = body.gender ? String(body.gender).trim() : null;
    if (gender !== null && !VALID_GENDERS.has(gender)) {
      return NextResponse.json({ error: `Invalid gender: ${gender}` }, { status: 400 });
    }

    const rawPhone = body.phone !== undefined ? body.phone : body.mobile;
    if (!isValidIndianPhone(rawPhone != null ? String(rawPhone) : null, { required: false })) {
      return NextResponse.json({ error: 'Please enter a valid 10-digit mobile number.' }, { status: 400 });
    }
    if (!isValidIndianPhone(body.emergency_mobile != null ? String(body.emergency_mobile) : null, { required: false })) {
      return NextResponse.json({ error: 'Please enter a valid 10-digit emergency mobile number.' }, { status: 400 });
    }
    if (!isValidIndianPhone(body.reference_number != null ? String(body.reference_number) : null, { required: false })) {
      return NextResponse.json({ error: 'Please enter a valid 10-digit reference mobile number.' }, { status: 400 });
    }
    const cleanPhone = rawPhone && String(rawPhone).trim() ? normalizeIndianPhone(String(rawPhone)) : null;
    const cleanEmergencyMobile = body.emergency_mobile && String(body.emergency_mobile).trim() ? normalizeIndianPhone(String(body.emergency_mobile)) : null;
    const cleanReferenceNumber = body.reference_number && String(body.reference_number).trim() ? normalizeIndianPhone(String(body.reference_number)) : null;
    const parsedPetpoojaId =
      body.petpooja_emp_id !== undefined && body.petpooja_emp_id !== null && String(body.petpooja_emp_id).trim() !== ''
        ? parseInt(String(body.petpooja_emp_id).trim(), 10)
        : null;
    if (parsedPetpoojaId !== null && isNaN(parsedPetpoojaId)) {
      return NextResponse.json({ error: 'petpooja_emp_id must be a valid integer.' }, { status: 400 });
    }

    const bankDetails = buildBankDetails(body);

    const insertPayload: Record<string, any> = {
      employee_code: body.employee_code ? String(body.employee_code).trim() : null,
      petpooja_emp_id: parsedPetpoojaId,
      name,
      name_hi:
        typeof body.name_hi === 'string' && body.name_hi.trim()
          ? body.name_hi.trim()
          : suggestHindiName(name, 'person').suggestion || null,
      phone: cleanPhone,
      email: body.email ? String(body.email).trim() : null,
      gender,
      date_of_birth: body.date_of_birth ? String(body.date_of_birth).trim() : null,
      permanent_address: body.permanent_address ? String(body.permanent_address).trim() : null,
      joining_date: body.joining_date ? String(body.joining_date).trim() : getTodayBusinessDate(),
      leaving_date: body.leaving_date ? String(body.leaving_date).trim() : null,
      department_id: body.department_id || null,
      team_id: body.team_id || null,
      role_id: body.role_id || null,
      designation: body.designation ? String(body.designation).trim() : null,
      employment_type: employmentType,
      employment_status: employmentStatus,
      monthly_salary: Number(body.monthly_salary) || 0,
      allotted_weekly_off:
        body.allotted_weekly_off !== undefined && body.allotted_weekly_off !== null
          ? Number(body.allotted_weekly_off)
          : 4,
      assigned_shift_id: body.assigned_shift_id || null,
      contractor_name: body.contractor_name ? String(body.contractor_name).trim() : null,
      is_attendance_exempt: Boolean(body.is_attendance_exempt),
      is_contractor_aggregate: Boolean(body.is_contractor_aggregate),
      bank_details: bankDetails !== undefined ? bankDetails : null,
      emergency_mobile: cleanEmergencyMobile,
      emergency_contact_name: body.emergency_contact_name ? String(body.emergency_contact_name).trim() : null,
      emergency_contact_relation: body.emergency_contact_relation
        ? String(body.emergency_contact_relation).trim()
        : null,
      emergency_contact_address: body.emergency_contact_address
        ? String(body.emergency_contact_address).trim()
        : null,
      reference_name: body.reference_name ? String(body.reference_name).trim() : null,
      reference_number: cleanReferenceNumber,
      aadhaar_uploaded: Boolean(body.aadhaar_uploaded),
      photo_uploaded: Boolean(body.photo_uploaded),
      pan_uploaded: Boolean(body.pan_uploaded),
      fingerprint_added: Boolean(body.fingerprint_added),
    };

    const admin = createAdminClient();
    const { data: created, error } = await admin
      .from('employees')
      .insert(insertPayload)
      .select(
        `*,
         department:departments(id, name, name_hi),
         team:teams(id, name, name_hi),
         role:employee_roles(id, name, name_hi),
         assigned_shift:shifts(id, name, name_hi, start_time, end_time, crosses_midnight, grace_minutes)`
      )
      .single();

    if (error) {
      const status = error.code === '23505' ? 409 : 500;
      return NextResponse.json({ error: error.message }, { status });
    }

    return NextResponse.json({ success: true, employee: created }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to create employee.' }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!hasPermission(caller.roleName, caller.permissionCodes, 'people.employees')) {
      return NextResponse.json({ error: 'Forbidden: people.employees permission required.' }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    if (!body || !body.id) {
      return NextResponse.json({ error: 'Employee id is required.' }, { status: 400 });
    }

    const id = String(body.id).trim();
    const admin = createAdminClient();

    const { data: existing, error: exErr } = await admin
      .from('employees')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (exErr) {
      return NextResponse.json({ error: exErr.message }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json({ error: 'Employee not found.' }, { status: 404 });
    }

    const updatePayload: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };

    if (body.name !== undefined) {
      const nm = String(body.name).trim();
      if (!nm) return NextResponse.json({ error: 'Employee name cannot be empty.' }, { status: 400 });
      updatePayload.name = nm;
    }
    if (body.name_hi !== undefined) {
      const nmHi = body.name_hi ? String(body.name_hi).trim() : '';
      const fallbackName = updatePayload.name || existing.name || '';
      updatePayload.name_hi = nmHi || (fallbackName ? suggestHindiName(fallbackName, 'person').suggestion || null : null);
    } else if (updatePayload.name && (!existing.name_hi || !String(existing.name_hi).trim())) {
      updatePayload.name_hi = suggestHindiName(updatePayload.name, 'person').suggestion || null;
    }
    if (body.employee_code !== undefined) {
      updatePayload.employee_code = body.employee_code ? String(body.employee_code).trim() : null;
    }
    if (body.petpooja_emp_id !== undefined) {
      if (body.petpooja_emp_id === null || String(body.petpooja_emp_id).trim() === '') {
        updatePayload.petpooja_emp_id = null;
      } else {
        const pid = parseInt(String(body.petpooja_emp_id).trim(), 10);
        if (isNaN(pid)) return NextResponse.json({ error: 'petpooja_emp_id must be an integer.' }, { status: 400 });
        updatePayload.petpooja_emp_id = pid;
      }
    }
    if (body.phone !== undefined || body.mobile !== undefined) {
      const pVal = body.phone !== undefined ? body.phone : body.mobile;
      if (!isValidIndianPhone(pVal != null ? String(pVal) : null, { required: false })) {
        return NextResponse.json({ error: 'Please enter a valid 10-digit mobile number.' }, { status: 400 });
      }
      updatePayload.phone = pVal && String(pVal).trim() ? normalizeIndianPhone(String(pVal)) : null;
    }
    if (body.email !== undefined) updatePayload.email = body.email ? String(body.email).trim() : null;
    if (body.gender !== undefined) {
      const g = body.gender ? String(body.gender).trim() : null;
      if (g !== null && !VALID_GENDERS.has(g)) {
        return NextResponse.json({ error: `Invalid gender: ${g}` }, { status: 400 });
      }
      updatePayload.gender = g;
    }
    if (body.date_of_birth !== undefined) {
      updatePayload.date_of_birth = body.date_of_birth ? String(body.date_of_birth).trim() : null;
    }
    if (body.permanent_address !== undefined) {
      updatePayload.permanent_address = body.permanent_address ? String(body.permanent_address).trim() : null;
    }
    if (body.joining_date !== undefined && body.joining_date) {
      updatePayload.joining_date = String(body.joining_date).trim();
    }
    if (body.department_id !== undefined) updatePayload.department_id = body.department_id || null;
    if (body.team_id !== undefined) updatePayload.team_id = body.team_id || null;
    if (body.role_id !== undefined) updatePayload.role_id = body.role_id || null;
    if (body.designation !== undefined) {
      updatePayload.designation = body.designation ? String(body.designation).trim() : null;
    }
    if (body.employment_type !== undefined) {
      const et = String(body.employment_type).trim();
      if (!VALID_EMPLOYMENT_TYPES.has(et)) {
        return NextResponse.json({ error: `Invalid employment_type: ${et}` }, { status: 400 });
      }
      updatePayload.employment_type = et;
    }
    if (body.employment_status !== undefined) {
      const st = String(body.employment_status).trim();
      if (!VALID_STATUSES.has(st)) {
        return NextResponse.json({ error: `Invalid employment_status: ${st}` }, { status: 400 });
      }
      updatePayload.employment_status = st;
      // Re-joining Active clears leaving_date while preserving employee_employment_history & balances
      if (st === 'Active' && existing.employment_status !== 'Active') {
        updatePayload.leaving_date = null;
      }
    }
    if (body.leaving_date !== undefined && body.employment_status !== 'Active') {
      updatePayload.leaving_date = body.leaving_date ? String(body.leaving_date).trim() : null;
    }
    if (body.monthly_salary !== undefined) updatePayload.monthly_salary = Number(body.monthly_salary) || 0;
    if (body.allotted_weekly_off !== undefined) {
      updatePayload.allotted_weekly_off =
        body.allotted_weekly_off === null ? null : Number(body.allotted_weekly_off);
    }
    if (body.assigned_shift_id !== undefined) updatePayload.assigned_shift_id = body.assigned_shift_id || null;
    if (body.contractor_name !== undefined) {
      updatePayload.contractor_name = body.contractor_name ? String(body.contractor_name).trim() : null;
    }
    if (body.is_attendance_exempt !== undefined) {
      updatePayload.is_attendance_exempt = Boolean(body.is_attendance_exempt);
    }

    const bankDetails = buildBankDetails(body, existing.bank_details);
    if (bankDetails !== undefined) {
      updatePayload.bank_details = bankDetails;
    }

    if (body.emergency_mobile !== undefined) {
      if (!isValidIndianPhone(body.emergency_mobile != null ? String(body.emergency_mobile) : null, { required: false })) {
        return NextResponse.json({ error: 'Please enter a valid 10-digit emergency mobile number.' }, { status: 400 });
      }
      updatePayload.emergency_mobile = body.emergency_mobile && String(body.emergency_mobile).trim() ? normalizeIndianPhone(String(body.emergency_mobile)) : null;
    }
    if (body.emergency_contact_name !== undefined) {
      updatePayload.emergency_contact_name = body.emergency_contact_name
        ? String(body.emergency_contact_name).trim()
        : null;
    }
    if (body.emergency_contact_relation !== undefined) {
      updatePayload.emergency_contact_relation = body.emergency_contact_relation
        ? String(body.emergency_contact_relation).trim()
        : null;
    }
    if (body.emergency_contact_address !== undefined) {
      updatePayload.emergency_contact_address = body.emergency_contact_address
        ? String(body.emergency_contact_address).trim()
        : null;
    }
    if (body.reference_name !== undefined) {
      updatePayload.reference_name = body.reference_name ? String(body.reference_name).trim() : null;
    }
    if (body.reference_number !== undefined) {
      if (!isValidIndianPhone(body.reference_number != null ? String(body.reference_number) : null, { required: false })) {
        return NextResponse.json({ error: 'Please enter a valid 10-digit reference mobile number.' }, { status: 400 });
      }
      updatePayload.reference_number = body.reference_number && String(body.reference_number).trim() ? normalizeIndianPhone(String(body.reference_number)) : null;
    }
    if (body.aadhaar_uploaded !== undefined) updatePayload.aadhaar_uploaded = Boolean(body.aadhaar_uploaded);
    if (body.photo_uploaded !== undefined) updatePayload.photo_uploaded = Boolean(body.photo_uploaded);
    if (body.pan_uploaded !== undefined) updatePayload.pan_uploaded = Boolean(body.pan_uploaded);
    if (body.fingerprint_added !== undefined) updatePayload.fingerprint_added = Boolean(body.fingerprint_added);

    const { error: updErr } = await admin.from('employees').update(updatePayload).eq('id', id);
    if (updErr) {
      const status = updErr.code === '23505' ? 409 : 500;
      return NextResponse.json({ error: updErr.message }, { status });
    }

    // Guardrail 2: ensure leaving_date is synced from latest FD/HD on exit statuses
    const targetStatus = updatePayload.employment_status ?? existing.employment_status;
    if (EXIT_STATUSES.has(targetStatus) && body.leaving_date === undefined) {
      await admin.rpc('fn_sync_employee_leaving_date', {
        p_employee_id: id,
        p_fallback_date: getTodayBusinessDate(),
      });
    }

    const { data: updated, error: refErr } = await admin
      .from('employees')
      .select(
        `*,
         department:departments(id, name, name_hi),
         team:teams(id, name, name_hi),
         role:employee_roles(id, name, name_hi),
         assigned_shift:shifts(id, name, name_hi, start_time, end_time, crosses_midnight, grace_minutes)`
      )
      .eq('id', id)
      .single();

    if (refErr) {
      return NextResponse.json({ error: refErr.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, employee: updated });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to update employee.' }, { status: 500 });
  }
}
