import test from 'node:test';
import assert from 'node:assert/strict';

import { createPgPool, createAnonSupabase, mintRoleSessions } from './helpers/auth.mjs';
import {
  captureLiveBaselineSnapshot,
  assertBaselineSnapshotIntact,
  cleanupSyntheticFixtures,
} from './helpers/fixtures.mjs';
import { buildAttendoMasterXlsx } from './helpers/xlsx-builders.mjs';

const BASE_URL = (process.env.E2E_BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function apiJson(endpoint, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function uploadAttendo(buffer, fileName, headers, overwrite = 'true') {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: XLSX_MIME }), fileName);
  form.append('overwrite', overwrite);
  const res = await fetch(`${BASE_URL}/api/people/attendance/import`, {
    method: 'POST',
    headers,
    body: form,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test('F4 (RBAC & RLS): Unauthenticated 401, Non-Admin 403, and Anon RLS Blocking', async () => {
  const pool = createPgPool();
  let snap = null;
  try {
    await cleanupSyntheticFixtures(pool);
    snap = await captureLiveBaselineSnapshot(pool);
    const sessions = await mintRoleSessions(pool);
    const nonAdminHdrs = sessions.nonAdmin.authHeaders;

    const adminEndpoints = [
      { path: '/api/people/attendance/override', method: 'POST', body: { reason: 'x' } },
      { path: '/api/people/shifts', method: 'POST', body: { name: 'TEST-E2E-Shift' } },
      { path: '/api/people/employees', method: 'POST', body: { name: 'TEST-E2E-NoAuth' } },
      { path: '/api/people/salary/payments', method: 'POST', body: { amount: 100 } },
    ];

    for (const ep of adminEndpoints) {
      const unauth = await apiJson(ep.path, { method: ep.method, body: ep.body });
      assert.equal(unauth.status, 401, `Expected 401 unauthenticated on ${ep.method} ${ep.path}, got ${unauth.status}`);

      const forbidden = await apiJson(ep.path, { method: ep.method, headers: nonAdminHdrs, body: ep.body });
      assert.equal(
        forbidden.status,
        403,
        `Expected 403 for non-Admin (${sessions.nonAdmin.roleName}) on ${ep.method} ${ep.path}, got ${forbidden.status}`
      );
    }

    // Anon Supabase client must not read employees / salary tables
    const anon = createAnonSupabase();
    for (const tbl of ['employees', 'employee_salary_periods', 'employee_salary_payments']) {
      const { data, error } = await anon.from(tbl).select('id').limit(1);
      assert.ok(error || (Array.isArray(data) && data.length === 0), `Anon read must be blocked on ${tbl}`);
    }
  } finally {
    await cleanupSyntheticFixtures(pool);
    if (snap) {
      await assertBaselineSnapshotIntact(pool, snap);
    }
    await pool.end();
  }
});

test('F9 (Attendance & Shifts): ID-First Matching, 4 Exemptions, Admin Override + Re-Import Protection, & Zero-Penalty Shifts', async () => {
  const pool = createPgPool();
  let snap = null;
  try {
    await cleanupSyntheticFixtures(pool);
    snap = await captureLiveBaselineSnapshot(pool);
    const sessions = await mintRoleSessions(pool);
    const adminHdrs = sessions.admin.authHeaders;

    // 1. Create synthetic shifts (Day + Overnight PM->AM)
    const dayShiftRes = await apiJson('/api/people/shifts', {
      method: 'POST',
      headers: adminHdrs,
      body: { name: 'TEST-E2E-Day', start_time: '10:00:00', end_time: '19:00:00', crosses_midnight: false, grace_minutes: 15 },
    });
    assert.ok([200, 201].includes(dayShiftRes.status), `Day shift create failed: ${JSON.stringify(dayShiftRes.json)}`);
    const dayShiftId = dayShiftRes.json.shift?.id || dayShiftRes.json.data?.id || dayShiftRes.json.id;

    const nightShiftRes = await apiJson('/api/people/shifts', {
      method: 'POST',
      headers: adminHdrs,
      body: { name: 'TEST-E2E-Night', start_time: '19:00:00', end_time: '01:00:00', crosses_midnight: true, grace_minutes: 15 },
    });
    assert.ok([200, 201].includes(nightShiftRes.status), `Night shift create failed: ${JSON.stringify(nightShiftRes.json)}`);
    const nightShiftId = nightShiftRes.json.shift?.id || nightShiftRes.json.data?.id || nightShiftRes.json.id;

    // 2. Create 4 synthetic employees with colliding names on distinct petpooja_emp_id >= 990001
    const empDefs = [
      { code: 'TEST-E2E-990001', pid: 990001, name: 'TEST-E2E-Sumit', shift: dayShiftId },
      { code: 'TEST-E2E-990002', pid: 990002, name: 'TEST-E2E-Sumit', shift: nightShiftId },
      { code: 'TEST-E2E-990003', pid: 990003, name: 'TEST-E2E-Uday Kumar Sharma', shift: dayShiftId },
      { code: 'TEST-E2E-990004', pid: 990004, name: 'TEST-E2E-Uday Kumar Sharma', shift: dayShiftId },
    ];
    const empIds = {};
    for (const def of empDefs) {
      const er = await apiJson('/api/people/employees', {
        method: 'POST',
        headers: adminHdrs,
        body: {
          employee_code: def.code,
          petpooja_emp_id: def.pid,
          name: def.name,
          monthly_salary: 15000,
          employment_status: 'Active',
          assigned_shift_id: def.shift,
        },
      });
      assert.ok([200, 201].includes(er.status), `Employee create failed: ${JSON.stringify(er.json)}`);
      empIds[def.pid] = er.json.employee?.id || er.json.data?.id || er.json.id;
    }

    // 3. Import Attendo with colliding names, trailing space, (Inactive)/(Left), 180m late, & Exempt ID #1
    const attBuf = buildAttendoMasterXlsx({
      rows: [
        { employeeId: 990001, employeeName: 'TEST-E2E-Sumit ', date: '10-01-2099', punchIn: '01:00 PM', punchOut: '10:00 PM', workingHours: '9h 0m', status: 'FD' },
        { employeeId: 990002, employeeName: 'TEST-E2E-Sumit', date: '10-01-2099', punchIn: '08:00 PM', punchOut: '01:30 AM', workingHours: '5h 30m', status: 'FD' },
        { employeeId: 990003, employeeName: 'TEST-E2E-Uday Kumar Sharma (Inactive)', date: '10-01-2099', punchIn: '-', punchOut: '-', workingHours: '-', status: 'Absent' },
        { employeeId: 990004, employeeName: 'TEST-E2E-Uday Kumar Sharma (Left)', date: '10-01-2099', punchIn: '10:00 AM', punchOut: '09:00 PM', workingHours: '11h 0m', status: 'FD' },
        { employeeId: 1, employeeName: 'Nihaar Tyagi', date: '10-01-2099', punchIn: '11:00 AM', punchOut: '02:00 PM', workingHours: '3h 0m', status: 'FD' },
      ],
    });
    const impRes = await uploadAttendo(attBuf, 'TEST-E2E-attendo-2099-01-10.xlsx', adminHdrs, 'true');
    assert.equal(impRes.status, 200, `Attendo import failed: ${JSON.stringify(impRes.json)}`);

    // Exempt ID 1 must have 0 attendance rows on 2099-01-10
    const { rows: exemptAtt } = await pool.query(
      `SELECT count(*)::int AS cnt FROM public.attendance WHERE business_date = DATE '2099-01-10' AND petpooja_emp_id = 1`
    );
    assert.equal(exemptAtt[0].cnt, 0, 'Exempt employee ID 1 must never receive attendance rows');

    // Sync 2099-01 payroll & assert ZERO salary deductions / status downgrades despite 180m late
    const syncRes = await apiJson('/api/people/salary/periods', {
      method: 'POST',
      headers: adminHdrs,
      body: { action: 'sync', salary_month: '2099-01' },
    });
    assert.equal(syncRes.status, 200);

    const { rows: [p990001] } = await pool.query(
      `SELECT present_days::float, attendance_penalties::float, net_earned_salary::float
       FROM public.employee_salary_periods WHERE employee_id = $1 AND salary_month = '2099-01'`,
      [empIds[990001]]
    );
    assert.equal(p990001.present_days, 1, '180m late FD must NOT be downgraded');
    assert.equal(p990001.attendance_penalties, 0, 'Shift lateness must produce ZERO salary deduction');

    // Shift monitoring endpoint reports signed arrival delta without exempt staff
    const monRes = await apiJson('/api/people/attendance/shift-monitoring?start_date=2099-01-10&end_date=2099-01-10', {
      headers: adminHdrs,
    });
    assert.equal(monRes.status, 200, `Shift monitoring failed: ${JSON.stringify(monRes.json)}`);
    const monBody = JSON.stringify(monRes.json);
    assert.ok(monBody.includes('180'), 'Shift monitoring must surface +180m arrival delta');
    assert.ok(monBody.includes('60'), 'PM->AM shift must surface +60m arrival delta');

    // 4. Admin Override Absent -> FD on 990003 & verify original_* + log + instant salary recalc
    const ovRes = await apiJson('/api/people/attendance/override', {
      method: 'POST',
      headers: adminHdrs,
      body: {
        employee_id: empIds[990003],
        business_date: '2099-01-10',
        status: 'FD',
        punch_in: '10:05 AM',
        punch_out: '07:05 PM',
        reason: 'TEST-E2E-biometric-missed',
      },
    });
    assert.equal(ovRes.status, 200, `Override failed: ${JSON.stringify(ovRes.json)}`);

    const { rows: [att990003] } = await pool.query(
      `SELECT status, is_admin_override, original_status FROM public.attendance WHERE employee_id = $1 AND business_date = DATE '2099-01-10'`,
      [empIds[990003]]
    );
    assert.equal(att990003.status, 'FD');
    assert.equal(att990003.is_admin_override, true);
    assert.equal(att990003.original_status, 'Absent');

    const { rows: logs } = await pool.query(
      `SELECT old_status, new_status FROM public.attendance_override_logs WHERE employee_id = $1 AND business_date = DATE '2099-01-10'`,
      [empIds[990003]]
    );
    assert.equal(logs.length, 1);
    assert.equal(logs[0].new_status, 'FD');

    const { rows: [p990003] } = await pool.query(
      `SELECT present_days::float FROM public.employee_salary_periods WHERE employee_id = $1 AND salary_month = '2099-01'`,
      [empIds[990003]]
    );
    assert.equal(p990003.present_days, 1, 'Monthly salary period must recalculate immediately after Admin override');

    // Re-import Attendo with overwrite=true must NOT clobber is_admin_override=true
    const reImp = await uploadAttendo(attBuf, 'TEST-E2E-attendo-2099-01-10-reimport.xlsx', adminHdrs, 'true');
    assert.equal(reImp.status, 200);
    const { rows: [attAfterReimp] } = await pool.query(
      `SELECT status, is_admin_override FROM public.attendance WHERE employee_id = $1 AND business_date = DATE '2099-01-10'`,
      [empIds[990003]]
    );
    assert.equal(attAfterReimp.status, 'FD');
    assert.equal(attAfterReimp.is_admin_override, true);
  } finally {
    await cleanupSyntheticFixtures(pool);
    if (snap) {
      await assertBaselineSnapshotIntact(pool, snap);
    }
    await pool.end();
  }
});

test('F10 (Employee Master Lifecycle): Full R5 Fields, Auto leaving_date, Pending Clearance & Re-Join on Same ID', async () => {
  const pool = createPgPool();
  let snap = null;
  try {
    await cleanupSyntheticFixtures(pool);
    snap = await captureLiveBaselineSnapshot(pool);
    const sessions = await mintRoleSessions(pool);
    const adminHdrs = sessions.admin.authHeaders;

    const createRes = await apiJson('/api/people/employees', {
      method: 'POST',
      headers: adminHdrs,
      body: {
        employee_code: 'TEST-E2E-990005',
        petpooja_emp_id: 990005,
        name: 'TEST-E2E-Lifecycle',
        mobile: '9811111111',
        email: 'test-e2e@example.com',
        gender: 'Male',
        date_of_birth: '1995-05-10',
        permanent_address: 'TEST-E2E Jaipur',
        designation: 'Steward',
        employment_type: 'Full-Time',
        monthly_salary: 15000,
        employment_status: 'Active',
        bank_name: 'SBI',
        ifsc_code: 'SBIN0000001',
        bank_branch: 'Pitampura',
        account_number: '1234567890',
        emergency_mobile: '9822222222',
        emergency_contact_name: 'TEST-E2E Kin',
        emergency_contact_relation: 'Brother',
        emergency_contact_address: 'TEST-E2E Delhi',
        reference_name: 'TEST-E2E Ref',
        reference_number: '9833333333',
        aadhaar_uploaded: true,
        photo_uploaded: true,
        pan_uploaded: false,
        fingerprint_added: true,
      },
    });
    assert.ok([200, 201].includes(createRes.status), `R5 employee create failed: ${JSON.stringify(createRes.json)}`);
    const empId = createRes.json.employee?.id || createRes.json.data?.id || createRes.json.id;

    // Seed FD on 2099-01-10 and Absent on 2099-01-11, then sync payroll (pending_balance > 0)
    await pool.query(
      `INSERT INTO public.attendance (employee_id, business_date, status, shift_multiplier, source, petpooja_emp_id)
       VALUES ($1, DATE '2099-01-10', 'FD', 1.0, 'petpooja_biometric', 990005),
              ($1, DATE '2099-01-11', 'Absent', 0.0, 'petpooja_biometric', 990005)`,
      [empId]
    );
    await apiJson('/api/people/salary/periods', {
      method: 'POST',
      headers: adminHdrs,
      body: { action: 'sync', salary_month: '2099-01' },
    });

    // Mark Left -> leaving_date must become 2099-01-10 (ignoring Absent on 2099-01-11), balance intact
    const leaveRes = await apiJson('/api/people/employees', {
      method: 'PATCH',
      headers: adminHdrs,
      body: { id: empId, employment_status: 'Left' },
    });
    assert.equal(leaveRes.status, 200, `Mark Left failed: ${JSON.stringify(leaveRes.json)}`);

    const { rows: [leftRow] } = await pool.query(
      `SELECT employment_status, leaving_date::text, bank_details->>'bank_branch' AS bank_branch FROM public.employees WHERE id = $1`,
      [empId]
    );
    assert.equal(leftRow.employment_status, 'Left');
    assert.equal(leftRow.leaving_date, '2099-01-10', 'leaving_date must use latest FD/HD and ignore Absent');
    assert.equal(leftRow.bank_branch, 'Pitampura');

    const { rows: [periodAfterLeft] } = await pool.query(
      `SELECT pending_balance::float FROM public.employee_salary_periods WHERE employee_id = $1 AND salary_month = '2099-01'`,
      [empId]
    );
    assert.ok(periodAfterLeft.pending_balance > 0, 'Marking Left must preserve unpaid salary balance');

    // Re-join on SAME employee record
    const rejoinRes = await apiJson('/api/people/employees', {
      method: 'PATCH',
      headers: adminHdrs,
      body: { id: empId, employment_status: 'Active' },
    });
    assert.equal(rejoinRes.status, 200);

    const { rows: [rejoinedRow] } = await pool.query(
      `SELECT employment_status, leaving_date FROM public.employees WHERE id = $1`,
      [empId]
    );
    assert.equal(rejoinedRow.employment_status, 'Active');
    assert.equal(rejoinedRow.leaving_date, null, 'Re-joining must clear leaving_date on same employee record');

    const { rows: hist } = await pool.query(
      `SELECT event_type FROM public.employee_employment_history WHERE employee_id = $1 ORDER BY created_at ASC`,
      [empId]
    );
    assert.ok(hist.some((h) => h.event_type === 'left'));
    assert.ok(hist.some((h) => h.event_type === 'rejoined'));
  } finally {
    await cleanupSyntheticFixtures(pool);
    if (snap) {
      await assertBaselineSnapshotIntact(pool, snap);
    }
    await pool.end();
  }
});

test('F11 (Multi-Month FIFO Payroll): Oldest-First Allocation, Advance Carry, PATCH/DELETE Recalc & Summary Range', async () => {
  const pool = createPgPool();
  let snap = null;
  try {
    await cleanupSyntheticFixtures(pool);
    snap = await captureLiveBaselineSnapshot(pool);
    const sessions = await mintRoleSessions(pool);
    const adminHdrs = sessions.admin.authHeaders;

    const { rows: [emp] } = await pool.query(
      `INSERT INTO public.employees (name, employee_code, petpooja_emp_id, employment_status, monthly_salary)
       VALUES ('TEST-E2E-FIFO', 'TEST-E2E-990006', 990006, 'Active', 10000)
       RETURNING id::text`
    );

    // Seed 2 periods: 2099-01 (net 5000) and 2099-02 (net 8000)
    await pool.query(
      `INSERT INTO public.employee_salary_periods (
         employee_id, salary_month, monthly_salary, days_in_month, present_days, pay_days, per_day_salary,
         gross_earned_salary, net_earned_salary, total_salary_due, pending_balance, payment_status, status
       ) VALUES
       ($1, '2099-01', 10000, 31, 15.5, 15.5, 322.58, 5000, 5000, 5000, 5000, 'Pending', 'draft'),
       ($1, '2099-02', 10000, 28, 22.4, 22.4, 357.14, 8000, 8000, 8000, 8000, 'Pending', 'draft')`,
      [emp.id]
    );

    // Pay 3000 -> 2099-01 Partial
    const p1 = await apiJson('/api/people/salary/payments', {
      method: 'POST',
      headers: adminHdrs,
      body: { employee_id: emp.id, payment_date: '2099-02-05', amount: 3000, payment_method: 'Bank Transfer' },
    });
    assert.ok([200, 201].includes(p1.status));

    // Pay 4000 -> 2099-01 Cleared, 2099-02 Partial (2000 paid)
    const p2 = await apiJson('/api/people/salary/payments', {
      method: 'POST',
      headers: adminHdrs,
      body: { employee_id: emp.id, payment_date: '2099-02-10', amount: 4000, payment_method: 'Cash' },
    });
    assert.ok([200, 201].includes(p2.status));

    // Pay 10000 -> 2099-02 Cleared, unallocated_advance = 4000
    const p3 = await apiJson('/api/people/salary/payments', {
      method: 'POST',
      headers: adminHdrs,
      body: { employee_id: emp.id, payment_date: '2099-02-15', amount: 10000, payment_method: 'UPI' },
    });
    assert.ok([200, 201].includes(p3.status));
    const p1Id = p1.json.payment?.id;
    const p3Id = p3.json.payment?.id;

    const { rows: per1 } = await pool.query(
      `SELECT salary_month, paid_amount::float, pending_balance::float, payment_status
       FROM public.employee_salary_periods WHERE employee_id = $1 ORDER BY salary_month`,
      [emp.id]
    );
    assert.equal(per1[0].payment_status, 'Cleared');
    assert.equal(per1[1].paid_amount, 8000);
    assert.equal(per1[1].payment_status, 'Overpaid / Advance');

    const { rows: [pay3Row] } = await pool.query(
      `SELECT unallocated_advance::float FROM public.employee_salary_payments WHERE id = $1`,
      [p3Id]
    );
    assert.equal(pay3Row.unallocated_advance, 4000);

    // PATCH p3 amount 10000 -> 6000 => exact clearance (unallocated_advance = 0)
    const patchRes = await apiJson('/api/people/salary/payments', {
      method: 'PATCH',
      headers: adminHdrs,
      body: { id: p3Id, amount: 6000 },
    });
    assert.equal(patchRes.status, 200, `PATCH payment failed: ${JSON.stringify(patchRes.json)}`);

    // DELETE earliest p1 (3000) => FIFO rolls p2+p3 backward atomically (total paid = 10000 across 13000 owed -> 2099-01 Cleared, 2099-02 Partial 5000)
    const delRes = await apiJson(`/api/people/salary/payments?id=${p1Id}`, {
      method: 'DELETE',
      headers: adminHdrs,
    });
    assert.equal(delRes.status, 200, `DELETE payment failed: ${JSON.stringify(delRes.json)}`);

    const { rows: perAfterDel } = await pool.query(
      `SELECT salary_month, paid_amount::float, pending_balance::float, payment_status
       FROM public.employee_salary_periods WHERE employee_id = $1 ORDER BY salary_month`,
      [emp.id]
    );
    assert.equal(perAfterDel[0].paid_amount, 5000);
    assert.equal(perAfterDel[0].payment_status, 'Cleared');
    assert.equal(perAfterDel[1].paid_amount, 5000);
    assert.equal(perAfterDel[1].pending_balance, 3000);
    assert.equal(perAfterDel[1].payment_status, 'Partial');

    // Summary range endpoint & From > To validation
    const sumOk = await apiJson('/api/people/salary/summary?from_month=2099-01&to_month=2099-02', {
      headers: adminHdrs,
    });
    assert.equal(sumOk.status, 200);
    const sumBad = await apiJson('/api/people/salary/summary?from_month=2099-02&to_month=2099-01', {
      headers: adminHdrs,
    });
    assert.equal(sumBad.status, 400, 'From Month > To Month must return 400 validation error');
  } finally {
    await cleanupSyntheticFixtures(pool);
    if (snap) {
      await assertBaselineSnapshotIntact(pool, snap);
    }
    await pool.end();
  }
});
