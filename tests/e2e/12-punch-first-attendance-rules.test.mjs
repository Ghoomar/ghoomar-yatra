import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { loadTsModule } from './helpers/ts-loader.mjs';

function mkPunch(id, empId, effDate, istIso, status = 'active') {
  return {
    id,
    employee_id: empId,
    origin_type: 'biometric',
    original_punch_at: istIso,
    original_business_date: effDate,
    original_seq: 0,
    effective_punch_at: istIso,
    effective_business_date: effDate,
    punch_status: status,
    is_time_edited: false,
    is_date_reassigned: false,
  };
}

test('(1) Standard (12h) & Cultural (6h) threshold boundaries with 20m grace + overtime safety invariant', () => {
  const {
    DEFAULT_ATTENDANCE_RULE_PROFILES,
    evaluatePayableTierFromMinutes,
    resolveRuleProfileForEmployee,
    validatePolicyBundle,
    DEFAULT_ATTENDANCE_POLICY_BUNDLE,
  } = loadTsModule('src/lib/attendance/payable-rules.ts');

  const std = resolveRuleProfileForEmployee({ departmentName: 'Service & Beverage' }, DEFAULT_ATTENDANCE_RULE_PROFILES);
  const cul = resolveRuleProfileForEmployee({ departmentName: 'Performances & Activities' }, DEFAULT_ATTENDANCE_RULE_PROFILES);
  assert.equal(std.code, 'standard_12h');
  assert.equal(cul.code, 'cultural_6h');

  // Standard 12h with 20m grace
  // 3h 39m (219m) -> Absent; 3h 40m (220m) -> HD
  assert.deepEqual(evaluatePayableTierFromMinutes(219, std, 20), {
    status: 'Absent',
    shiftMultiplier: 0,
    overtimeFlag: null,
    overtimeReviewStatus: null,
  });
  assert.deepEqual(evaluatePayableTierFromMinutes(220, std, 20), {
    status: 'HD',
    shiftMultiplier: 0.5,
    overtimeFlag: null,
    overtimeReviewStatus: null,
  });

  // 8h 39m (519m) -> HD; 8h 40m (520m) -> FD (1P)
  assert.equal(evaluatePayableTierFromMinutes(519, std, 20).status, 'HD');
  assert.equal(evaluatePayableTierFromMinutes(520, std, 20).status, 'FD');
  assert.equal(evaluatePayableTierFromMinutes(520, std, 20).shiftMultiplier, 1.0);
  assert.equal(evaluatePayableTierFromMinutes(520, std, 20).overtimeFlag, null);

  // 13h 39m (819m) -> 1P no flag; 13h 40m (820m) -> 1P + POTENTIAL_1_5P (NEVER auto-approved!)
  assert.equal(evaluatePayableTierFromMinutes(819, std, 20).overtimeFlag, null);
  const ot15 = evaluatePayableTierFromMinutes(820, std, 20);
  assert.equal(ot15.status, 'FD');
  assert.equal(ot15.shiftMultiplier, 1.0, '1.5P must NEVER auto-approve');
  assert.equal(ot15.overtimeFlag, 'POTENTIAL_1_5P');
  assert.equal(ot15.overtimeReviewStatus, 'pending');

  // 18h 39m (1119m) -> 1P + POTENTIAL_1_5P; 18h 40m (1120m) -> 1P + POTENTIAL_2P (NEVER auto-approved!)
  assert.equal(evaluatePayableTierFromMinutes(1119, std, 20).overtimeFlag, 'POTENTIAL_1_5P');
  const ot20 = evaluatePayableTierFromMinutes(1120, std, 20);
  assert.equal(ot20.status, 'FD');
  assert.equal(ot20.shiftMultiplier, 1.0, '2P must NEVER auto-approve');
  assert.equal(ot20.overtimeFlag, 'POTENTIAL_2P');
  assert.equal(ot20.overtimeReviewStatus, 'pending');

  // Cultural 6h with 20m grace
  // 2h 09m (129m) -> Absent; 2h 10m (130m) -> HD
  assert.equal(evaluatePayableTierFromMinutes(129, cul, 20).status, 'Absent');
  assert.equal(evaluatePayableTierFromMinutes(130, cul, 20).status, 'HD');
  // 4h 39m (279m) -> HD; 4h 40m (280m) -> 1P
  assert.equal(evaluatePayableTierFromMinutes(279, cul, 20).status, 'HD');
  assert.equal(evaluatePayableTierFromMinutes(280, cul, 20).status, 'FD');
  assert.equal(evaluatePayableTierFromMinutes(280, cul, 20).overtimeFlag, null);
  // 8h 09m (489m) -> 1P no flag; 8h 10m (490m) -> 1P + POTENTIAL_1_5P
  assert.equal(evaluatePayableTierFromMinutes(489, cul, 20).overtimeFlag, null);
  assert.equal(evaluatePayableTierFromMinutes(490, cul, 20).overtimeFlag, 'POTENTIAL_1_5P');
  assert.equal(evaluatePayableTierFromMinutes(490, cul, 20).shiftMultiplier, 1.0);
  // 11h 10m (670m) -> 1P + POTENTIAL_2P
  assert.equal(evaluatePayableTierFromMinutes(670, cul, 20).overtimeFlag, 'POTENTIAL_2P');
  assert.equal(evaluatePayableTierFromMinutes(670, cul, 20).shiftMultiplier, 1.0);

  // Validation rejects inverted thresholds
  assert.equal(validatePolicyBundle(DEFAULT_ATTENDANCE_POLICY_BUNDLE).valid, true);
  const bad = {
    settings: DEFAULT_ATTENDANCE_POLICY_BUNDLE.settings,
    profiles: [
      { ...std, half_day_min_minutes: 600, full_day_min_minutes: 540 },
    ],
  };
  assert.equal(validatePolicyBundle(bad).valid, false);
});

test('(2) Staggered 4-punch split shift sums net working + break accurately -> 1P', () => {
  const {
    DEFAULT_ATTENDANCE_RULE_PROFILES,
    evaluateDayPayableFromPunches,
  } = loadTsModule('src/lib/attendance/payable-rules.ts');
  const std = DEFAULT_ATTENDANCE_RULE_PROFILES[0];

  // 9:00 AM – 1:00 PM (4h) + 4:00 PM – 12:00 AM (8h) => 12h 0m net, 3h 0m break => 1P
  const punches = [
    mkPunch('p1', 'e1', '2026-12-17', '2026-12-17T09:00:00+05:30'),
    mkPunch('p2', 'e1', '2026-12-17', '2026-12-17T13:00:00+05:30'),
    mkPunch('p3', 'e1', '2026-12-17', '2026-12-17T16:00:00+05:30'),
    mkPunch('p4', 'e1', '2026-12-18', '2026-12-18T00:00:00+05:30'),
  ];

  const res = evaluateDayPayableFromPunches({
    businessDate: '2026-12-17',
    referenceDate: '2026-12-20',
    dayPunches: punches,
    profile: std,
    graceMinutes: 20,
  });
  assert.equal(res.attendanceState, 'complete');
  assert.equal(res.netWorkingMinutes, 720);
  assert.equal(res.breakMinutes, 180);
  assert.equal(res.workingHoursFormatted, '12h 0m');
  assert.equal(res.breakHoursFormatted, '3h 0m');
  assert.equal(res.status, 'FD');
  assert.equal(res.shiftMultiplier, 1.0);
  assert.equal(res.overtimeFlag, null);
});

test('(3) Midday On Shift vs past-day Odd Punch + Master Mismatch suppression on punch-first days', () => {
  const {
    DEFAULT_ATTENDANCE_RULE_PROFILES,
    evaluateDayPayableFromPunches,
  } = loadTsModule('src/lib/attendance/payable-rules.ts');
  const { evaluateEmployeeDayDiscrepancies } = loadTsModule('src/lib/attendance/punch-reconciliation.ts');
  const std = DEFAULT_ATTENDANCE_RULE_PROFILES[0];

  // Today (2026-12-20) single punch -> on_shift (NOT Absent error / NOT ODD_PUNCH)
  const todaySingle = [mkPunch('p1', 'e1', '2026-12-20', '2026-12-20T09:31:00+05:30')];
  const middayRes = evaluateDayPayableFromPunches({
    businessDate: '2026-12-20',
    referenceDate: '2026-12-20',
    dayPunches: todaySingle,
    profile: std,
    graceMinutes: 20,
  });
  assert.equal(middayRes.attendanceState, 'on_shift');
  assert.equal(middayRes.shiftMultiplier, 0);

  const middayDisc = evaluateEmployeeDayDiscrepancies({
    targetDate: '2026-12-20',
    referenceDate: '2026-12-20',
    punchesByDate: { '2026-12-20': todaySingle },
    profile: std,
    graceMinutes: 20,
    suppressMasterMismatch: true,
  });
  assert.equal(middayDisc.hasOnShift, true);
  assert.equal(middayDisc.hasOddPunch, false);
  assert.equal(middayDisc.hasMasterMismatch, false);

  // Past day (2026-12-18) single punch -> odd_punch stays flagged
  const pastSingle = [mkPunch('p2', 'e1', '2026-12-18', '2026-12-18T09:31:00+05:30')];
  const pastRes = evaluateDayPayableFromPunches({
    businessDate: '2026-12-18',
    referenceDate: '2026-12-20',
    dayPunches: pastSingle,
    profile: std,
    graceMinutes: 20,
  });
  assert.equal(pastRes.attendanceState, 'odd_punch');
  assert.equal(pastRes.shiftMultiplier, 0);

  const pastDisc = evaluateEmployeeDayDiscrepancies({
    targetDate: '2026-12-18',
    referenceDate: '2026-12-20',
    punchesByDate: { '2026-12-18': pastSingle },
    profile: std,
    graceMinutes: 20,
    suppressMasterMismatch: true,
  });
  assert.equal(pastDisc.hasOddPunch, true);
  assert.equal(pastDisc.hasOnShift, false);

  // Master Mismatch suppressed on punch-first days even when masterRecord disagrees
  const paired10h = [
    mkPunch('a', 'e1', '2026-12-17', '2026-12-17T09:00:00+05:30'),
    mkPunch('b', 'e1', '2026-12-17', '2026-12-17T19:00:00+05:30'),
  ];
  const supDisc = evaluateEmployeeDayDiscrepancies({
    targetDate: '2026-12-17',
    referenceDate: '2026-12-20',
    punchesByDate: { '2026-12-17': paired10h },
    masterRecord: { status: 'Absent', is_admin_override: false },
    profile: std,
    graceMinutes: 20,
    suppressMasterMismatch: true,
  });
  assert.equal(supDisc.hasMasterMismatch, false);

  // 15h 06m shift -> POTENTIAL_1_5P flagged
  const long15h = [
    mkPunch('c', 'e1', '2026-12-17', '2026-12-17T09:01:00+05:30'),
    mkPunch('d', 'e1', '2026-12-17', '2026-12-18T00:07:00+05:30'),
  ];
  const otDisc = evaluateEmployeeDayDiscrepancies({
    targetDate: '2026-12-17',
    referenceDate: '2026-12-20',
    punchesByDate: { '2026-12-17': long15h },
    masterRecord: { status: 'FD', is_admin_override: false },
    profile: std,
    graceMinutes: 20,
    suppressMasterMismatch: true,
  });
  assert.equal(otDisc.hasPotential15p, true);
  assert.equal(otDisc.hasPotential2p, false);
});

test('(4) Housekeeping contractor daily cap: <= 2026-12-20 uncapped, >= 2026-12-21 caps 10 full-days & 16 half-days to 8.0', () => {
  const { computeHousekeepingCapSummary } = loadTsModule('src/lib/attendance/payable-rules.ts');

  const records = [];
  // 2026-12-20: 10 full days => uncapped (10.0 payable)
  for (let i = 0; i < 10; i++) {
    records.push({ business_date: '2026-12-20', shift_multiplier: 1.0, department_name: 'Housekeeping' });
  }
  // 2026-12-21: 10 full days => capped at 8.0
  for (let i = 0; i < 10; i++) {
    records.push({ business_date: '2026-12-21', shift_multiplier: 1.0, department_name: 'Housekeeping' });
  }
  // 2026-12-22: 16 half-days (= 8.0) => within cap (8.0)
  for (let i = 0; i < 16; i++) {
    records.push({ business_date: '2026-12-22', shift_multiplier: 0.5, department_name: 'Housekeeping' });
  }
  // 2026-12-23: 18 half-days (= 9.0) => capped at 8.0
  for (let i = 0; i < 18; i++) {
    records.push({ business_date: '2026-12-23', shift_multiplier: 0.5, department_name: 'Housekeeping' });
  }
  // Non-housekeeping staff ignored
  records.push({ business_date: '2026-12-21', shift_multiplier: 1.0, department_name: 'Kitchen & Production' });

  const sum = computeHousekeepingCapSummary({
    records,
    settings: {
      housekeeping_cap_enabled: true,
      housekeeping_daily_payable_cap: 8.0,
      housekeeping_cap_effective_from: '2026-12-21',
    },
  });

  assert.equal(sum.totalActualDays, 37.0);
  assert.equal(sum.totalPayableDays, 34.0); // 10 + 8 + 8 + 8
  assert.equal(sum.totalCappedDays, 3.0);
  assert.equal(sum.cappedDayCount, 2);

  const d20 = sum.days.find((d) => d.date === '2026-12-20');
  assert.equal(d20.isCapActive, false);
  assert.equal(d20.actualDays, 10.0);
  assert.equal(d20.payableDays, 10.0);

  const d21 = sum.days.find((d) => d.date === '2026-12-21');
  assert.equal(d21.isCapped, true);
  assert.equal(d21.actualDays, 10.0);
  assert.equal(d21.payableDays, 8.0);

  const d22 = sum.days.find((d) => d.date === '2026-12-22');
  assert.equal(d22.isCapped, false);
  assert.equal(d22.actualDays, 8.0);
  assert.equal(d22.payableDays, 8.0);
});

test('(5) PGlite PG 17: double-run idempotency, auto-heal midday On Shift, OT flag-only, Admin 1.5P/2P approval, pre-Dec & override immutability', async () => {
  const mig03 = fs.readFileSync('tests/e2e/03-pglite-migrations.test.mjs', 'utf8');
  const ddlMatch = mig03.match(/const PREREQUISITE_BASE_DDL = `([\s\S]*?)`;/);
  assert.ok(ddlMatch, 'PREREQUISITE_BASE_DDL found');

  const db = new PGlite();
  try {
    await db.exec(ddlMatch[1]);
    // Ensure departments and shifts exist (PREREQUISITE_BASE_DDL may omit departments)
    await db.exec(`
      CREATE TABLE IF NOT EXISTS public.departments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL UNIQUE,
        name_hi TEXT
      );
      ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS department_id UUID REFERENCES public.departments(id);
    `);
    await db.exec(fs.readFileSync('supabase/migrations/20261129102000_people_attendance_shifts_fifo_rls.sql', 'utf8'));
    await db.exec(fs.readFileSync('supabase/migrations/20261214000000_biometric_punch_ledger.sql', 'utf8'));

    const rulesSql = fs.readFileSync('supabase/migrations/20261221000000_punch_first_attendance_rules.sql', 'utf8');
    await db.exec(rulesSql);
    await db.exec(rulesSql); // Double-run idempotency check!

    // Verify Housekeeping shifts seeded exactly once
    const hkShifts = await db.query(`SELECT COUNT(*)::int AS c FROM public.shifts WHERE name LIKE 'Housekeeping %'`);
    assert.equal(hkShifts.rows[0].c, 4);

    // Verify policy settings & rule profiles seeded
    const settingsRow = await db.query(`SELECT grace_minutes, housekeeping_daily_payable_cap::float8, housekeeping_cap_effective_from::text FROM public.attendance_policy_settings WHERE id = 1`);
    assert.equal(settingsRow.rows[0].grace_minutes, 20);
    assert.equal(settingsRow.rows[0].housekeeping_daily_payable_cap, 8.0);
    assert.equal(settingsRow.rows[0].housekeeping_cap_effective_from, '2026-12-21');

    // Seed departments, Admin, staff
    const adminId = '11111111-1111-1111-1111-111111111111';
    const stdDeptId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const culDeptId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const empStd = '22222222-2222-2222-2222-222222222222';
    const empCul = '33333333-3333-3333-3333-333333333333';
    const empOv = '44444444-4444-4444-4444-444444444444';

    await db.exec(`
      INSERT INTO auth.users(id, email) VALUES ('${adminId}', 'admin@yatra.test');
      INSERT INTO public.profiles(id, role_id, is_active)
      SELECT '${adminId}', id, true FROM public.roles WHERE name = 'Admin';
      INSERT INTO public.departments(id, name) VALUES
        ('${stdDeptId}', 'Service & Beverage'),
        ('${culDeptId}', 'Performances & Activities');
      INSERT INTO public.employees(id, petpooja_emp_id, name, department_id, employment_status) VALUES
        ('${empStd}', 7, 'Amit Test', '${stdDeptId}', 'Active'),
        ('${empCul}', 64, 'Cultural Test', '${culDeptId}', 'Active'),
        ('${empOv}', 56, 'Override Test', '${stdDeptId}', 'Active');

      -- Pre-December closed row (must NEVER be touched!)
      INSERT INTO public.attendance(employee_id, business_date, status, shift_multiplier, source)
      VALUES ('${empStd}', '2026-11-15', 'HD', 0.5, 'petpooja_biometric');

      -- Stale midday Absent rows on 17 Dec + Admin override on 16 Dec
      INSERT INTO public.attendance(employee_id, business_date, status, shift_multiplier, source, is_admin_override, override_reason)
      VALUES
        ('${empStd}', '2026-12-17', 'Absent', 0.0, 'petpooja_biometric', false, NULL),
        ('${empOv}', '2026-12-16', 'FD', 1.0, 'petpooja_biometric', true, 'Missing punch');
    `);

    // Import punches:
    // - empStd 17 Dec: 09:07 AM -> 06:48 PM (9h 41m -> 1P)
    // - empStd 18 Dec: 09:00 AM -> 00:06 AM next day (15h 06m -> 1P + POTENTIAL_1_5P)
    // - empStd 19 Dec: 09:00 AM (1 punch past day -> odd_punch)
    // - empStd 20 Dec: 09:31 AM (1 punch today -> on_shift)
    // - empCul 17 Dec: 05:00 PM -> 09:40 PM (4h 40m -> 1P under 6h cultural rule with 20m grace!)
    // - empOv 16 Dec: 11:54 AM (overridden row — MUST stay FD 1.0!)
    const batch1 = {
      file_name: 'Daily_1.xlsx',
      file_checksum: 'chk-a',
      date_from: '2026-12-16',
      date_to: '2026-12-20',
      covered_dates: ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20'],
      imported_by: adminId,
    };
    const punches1 = [
      { employee_id: empStd, petpooja_emp_id: 7, original_punch_at: '2026-12-17T09:07:00+05:30', original_business_date: '2026-12-17', original_seq: 0, effective_punch_at: '2026-12-17T09:07:00+05:30', effective_business_date: '2026-12-17' },
      { employee_id: empStd, petpooja_emp_id: 7, original_punch_at: '2026-12-17T18:48:00+05:30', original_business_date: '2026-12-17', original_seq: 0, effective_punch_at: '2026-12-17T18:48:00+05:30', effective_business_date: '2026-12-17' },
      { employee_id: empStd, petpooja_emp_id: 7, original_punch_at: '2026-12-18T09:00:00+05:30', original_business_date: '2026-12-18', original_seq: 0, effective_punch_at: '2026-12-18T09:00:00+05:30', effective_business_date: '2026-12-18' },
      { employee_id: empStd, petpooja_emp_id: 7, original_punch_at: '2026-12-19T00:06:00+05:30', original_business_date: '2026-12-18', original_seq: 0, effective_punch_at: '2026-12-19T00:06:00+05:30', effective_business_date: '2026-12-18' },
      { employee_id: empStd, petpooja_emp_id: 7, original_punch_at: '2026-12-19T09:00:00+05:30', original_business_date: '2026-12-19', original_seq: 0, effective_punch_at: '2026-12-19T09:00:00+05:30', effective_business_date: '2026-12-19' },
      { employee_id: empStd, petpooja_emp_id: 7, original_punch_at: '2026-12-20T09:31:00+05:30', original_business_date: '2026-12-20', original_seq: 0, effective_punch_at: '2026-12-20T09:31:00+05:30', effective_business_date: '2026-12-20' },
      { employee_id: empCul, petpooja_emp_id: 64, original_punch_at: '2026-12-17T17:00:00+05:30', original_business_date: '2026-12-17', original_seq: 0, effective_punch_at: '2026-12-17T17:00:00+05:30', effective_business_date: '2026-12-17' },
      { employee_id: empCul, petpooja_emp_id: 64, original_punch_at: '2026-12-17T21:40:00+05:30', original_business_date: '2026-12-17', original_seq: 0, effective_punch_at: '2026-12-17T21:40:00+05:30', effective_business_date: '2026-12-17' },
      { employee_id: empOv, petpooja_emp_id: 56, original_punch_at: '2026-12-16T11:54:00+05:30', original_business_date: '2026-12-16', original_seq: 0, effective_punch_at: '2026-12-16T11:54:00+05:30', effective_business_date: '2026-12-16' },
    ];
    await db.query(`SELECT public.fn_import_daily_punch_report_atomic($1::jsonb, $2::jsonb)`, [
      JSON.stringify(batch1),
      JSON.stringify(punches1),
    ]);

    // Try recalculating November (must be skipped completely!)
    const novRes = await db.query(`SELECT public.fn_recalculate_punch_first_attendance('2026-11-01', '2026-11-30', '2026-12-20', $1::uuid) AS res`, [adminId]);
    assert.equal(novRes.rows[0].res.skipped_pre_december, true);

    // Recalculate December 2026
    await db.query(`SELECT public.fn_recalculate_punch_first_attendance('2026-12-01', '2026-12-20', '2026-12-20', $1::uuid)`, [adminId]);

    const qRow = async (emp, dt) => {
      const r = await db.query(`SELECT status, shift_multiplier::float8 AS mult, attendance_state, overtime_flag, overtime_review_status, is_admin_override FROM public.attendance WHERE employee_id = $1 AND business_date = $2`, [emp, dt]);
      return r.rows[0];
    };

    // Pre-Dec untouched
    const novRow = await qRow(empStd, '2026-11-15');
    assert.equal(novRow.status, 'HD');
    assert.equal(novRow.mult, 0.5);

    // 17 Dec healed to 1P
    const dec17Std = await qRow(empStd, '2026-12-17');
    assert.equal(dec17Std.status, 'FD');
    assert.equal(dec17Std.mult, 1.0);
    assert.equal(dec17Std.overtime_flag, null);

    // 18 Dec 15h 06m -> 1P + POTENTIAL_1_5P (NEVER auto-approved)
    const dec18Std = await qRow(empStd, '2026-12-18');
    assert.equal(dec18Std.status, 'FD');
    assert.equal(dec18Std.mult, 1.0);
    assert.equal(dec18Std.overtime_flag, 'POTENTIAL_1_5P');
    assert.equal(dec18Std.overtime_review_status, 'pending');

    // 19 Dec odd punch stays odd_punch
    const dec19Std = await qRow(empStd, '2026-12-19');
    assert.equal(dec19Std.attendance_state, 'odd_punch');
    assert.equal(dec19Std.mult, 0);

    // 20 Dec single punch shows on_shift
    const dec20Std = await qRow(empStd, '2026-12-20');
    assert.equal(dec20Std.attendance_state, 'on_shift');
    assert.equal(dec20Std.mult, 0);

    // Cultural 4h 40m -> 1P!
    const dec17Cul = await qRow(empCul, '2026-12-17');
    assert.equal(dec17Cul.status, 'FD');
    assert.equal(dec17Cul.mult, 1.0);

    // Manual override on 16 Dec untouched!
    const dec16Ov = await qRow(empOv, '2026-12-16');
    assert.equal(dec16Ov.status, 'FD');
    assert.equal(dec16Ov.mult, 1.0);
    assert.equal(dec16Ov.is_admin_override, true);

    // Second import adds evening punch-out for 20 Dec -> auto-heals On Shift to 1P!
    const batch2 = { ...batch1, file_name: 'Daily_2.xlsx', file_checksum: 'chk-b', date_from: '2026-12-20', date_to: '2026-12-20', covered_dates: ['2026-12-20'] };
    const punches2 = [
      { employee_id: empStd, petpooja_emp_id: 7, original_punch_at: '2026-12-20T21:31:00+05:30', original_business_date: '2026-12-20', original_seq: 0, effective_punch_at: '2026-12-20T21:31:00+05:30', effective_business_date: '2026-12-20' },
    ];
    await db.query(`SELECT public.fn_import_daily_punch_report_atomic($1::jsonb, $2::jsonb)`, [
      JSON.stringify(batch2),
      JSON.stringify(punches2),
    ]);
    await db.query(`SELECT public.fn_recalculate_punch_first_attendance('2026-12-20', '2026-12-20', '2026-12-20', $1::uuid)`, [adminId]);
    const dec20Healed = await qRow(empStd, '2026-12-20');
    assert.equal(dec20Healed.attendance_state, 'complete');
    assert.equal(dec20Healed.status, 'FD');
    assert.equal(dec20Healed.mult, 1.0);

    // Admin approves 1.5P on 18 Dec -> locks row and sets approved_1_5p
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${adminId}', false);`);
    await db.query(
      `SELECT public.fn_reconcile_employee_punches_atomic($1::uuid, $2::uuid, '[]'::jsonb, $3::jsonb, 'Approved 1.5P overtime')`,
      [
        empStd,
        adminId,
        JSON.stringify([{
          business_date: '2026-12-18',
          status: '1.5P',
          shift_multiplier: 1.5,
          punch_in: '09:00 AM',
          punch_out: '12:06 AM',
          working_hours: '15h 6m',
          break_hours: '0h 0m',
        }]),
      ]
    );

    // Subsequent recalculation MUST NOT revert Admin's 1.5P approval!
    await db.query(`SELECT public.fn_recalculate_punch_first_attendance('2026-12-18', '2026-12-18', '2026-12-20', $1::uuid)`, [adminId]);
    const dec18After = await qRow(empStd, '2026-12-18');
    assert.equal(dec18After.status, '1.5P');
    assert.equal(dec18After.mult, 1.5);
    assert.equal(dec18After.overtime_review_status, 'approved_1_5p');
    assert.equal(dec18After.is_admin_override, true);

    // Admin can revise a decided OT row (approved_1_5p -> kept_1p) when explicit overtime_review_status is passed
    await db.query(
      `SELECT public.fn_reconcile_employee_punches_atomic($1::uuid, $2::uuid, '[]'::jsonb, $3::jsonb, 'Revised to Keep 1P')`,
      [
        empStd,
        adminId,
        JSON.stringify([{
          business_date: '2026-12-18',
          status: 'FD',
          shift_multiplier: 1.0,
          overtime_flag: 'POTENTIAL_1_5P',
          overtime_review_status: 'kept_1p',
          punch_in: '09:00 AM',
          punch_out: '12:06 AM',
          working_hours: '15h 6m',
          break_hours: '0h 0m',
        }]),
      ]
    );
    const dec18Revised = await qRow(empStd, '2026-12-18');
    assert.equal(dec18Revised.status, 'FD');
    assert.equal(dec18Revised.mult, 1.0);
    assert.equal(dec18Revised.overtime_review_status, 'kept_1p');
    assert.equal(dec18Revised.is_admin_override, true);
  } finally {
    await db.close();
  }
});

test('(6) Daily Punch Report satisfies ATT completeness in 5/5 Unified Calendar', () => {
  const { evaluateUnifiedDailyReportStatus, computeCatchUpStatus } = loadTsModule('src/lib/sales/petpooja-completeness.ts');

  const evalDay = evaluateUnifiedDailyReportStatus(
    '2026-12-19',
    ['ITEM_ORDER_DETAILS', 'ORDERS_MASTER', 'EXECUTIVE_SUMMARY', 'KOT_ITEMWISE', 'ATTENDANCE'],
    '2026-12-20'
  );
  assert.equal(evalDay.isComplete, true);
  assert.equal(evalDay.importedCount, 5);

  const catchUp = computeCatchUpStatus(
    {
      ITEM_ORDER_DETAILS: ['2026-12-18', '2026-12-19'],
      ORDERS_MASTER: ['2026-12-18', '2026-12-19'],
      EXECUTIVE_SUMMARY: ['2026-12-18', '2026-12-19'],
      KOT_ITEMWISE: ['2026-12-18', '2026-12-19'],
      ATTENDANCE: ['2026-12-18', '2026-12-19'],
    },
    '2026-12-20'
  );
  assert.equal(catchUp.find((c) => c.key === 'ATTENDANCE')?.isUpToDate, true);
});

test('(7) 3-Day Workbench computeShiftMetricsFromPunches honors configurable rule profiles and NEVER auto-approves 1.5P/2P', () => {
  const { computeShiftMetricsFromPunches } = loadTsModule('src/lib/attendance/punch-reconciliation.ts');
  const { DEFAULT_ATTENDANCE_RULE_PROFILES } = loadTsModule('src/lib/attendance/payable-rules.ts');
  const std = DEFAULT_ATTENDANCE_RULE_PROFILES.find((p) => p.code === 'standard_12h');
  const cul = DEFAULT_ATTENDANCE_RULE_PROFILES.find((p) => p.code === 'cultural_6h');

  const mkPunch = (id, istIso) => ({
    id,
    employee_id: 'emp-1',
    origin_type: 'biometric',
    original_punch_at: istIso,
    original_business_date: '2026-12-19',
    original_seq: 0,
    effective_punch_at: istIso,
    effective_business_date: '2026-12-19',
    punch_status: 'active',
    is_time_edited: false,
    is_date_reassigned: false,
  });

  // Standard 19h 00m MUST stay FD (1.0) + POTENTIAL_2P (never auto-approve 2.0)
  const std19h = computeShiftMetricsFromPunches(
    [mkPunch('p1', '2026-12-19T06:00:00+05:30'), mkPunch('p2', '2026-12-20T01:00:00+05:30')],
    { profile: std, graceMinutes: 20 }
  );
  assert.equal(std19h.suggestedStatus, 'FD');
  assert.equal(std19h.suggestedMultiplier, 1.0);
  assert.equal(std19h.suggestedOvertimeFlag, 'POTENTIAL_2P');

  // Standard 7h 30m MUST be HD (0.5), NOT legacy 7h -> FD (1.0)
  const std7h30m = computeShiftMetricsFromPunches(
    [mkPunch('p1', '2026-12-19T12:00:00+05:30'), mkPunch('p2', '2026-12-19T19:30:00+05:30')],
    { profile: std, graceMinutes: 20 }
  );
  assert.equal(std7h30m.suggestedStatus, 'HD');
  assert.equal(std7h30m.suggestedMultiplier, 0.5);
  assert.equal(std7h30m.suggestedOvertimeFlag, null);

  // Cultural 5h 00m MUST be FD (1.0), NOT legacy 7h -> HD (0.5)
  const cul5h = computeShiftMetricsFromPunches(
    [mkPunch('p1', '2026-12-19T17:00:00+05:30'), mkPunch('p2', '2026-12-19T22:00:00+05:30')],
    { profile: cul, graceMinutes: 20 }
  );
  assert.equal(cul5h.suggestedStatus, 'FD');
  assert.equal(cul5h.suggestedMultiplier, 1.0);
  assert.equal(cul5h.suggestedOvertimeFlag, null);

  // Cultural 8h 30m MUST be FD (1.0) + POTENTIAL_1_5P
  const cul8h30m = computeShiftMetricsFromPunches(
    [mkPunch('p1', '2026-12-19T15:00:00+05:30'), mkPunch('p2', '2026-12-19T23:30:00+05:30')],
    { profile: cul, graceMinutes: 20 }
  );
  assert.equal(cul8h30m.suggestedStatus, 'FD');
  assert.equal(cul8h30m.suggestedMultiplier, 1.0);
  assert.equal(cul8h30m.suggestedOvertimeFlag, 'POTENTIAL_1_5P');

  // Odd 3-punch sequence MUST stay 0.0 (never guess from spanMinutes)
  const odd3 = computeShiftMetricsFromPunches(
    [
      mkPunch('p1', '2026-12-19T09:00:00+05:30'),
      mkPunch('p2', '2026-12-19T13:00:00+05:30'),
      mkPunch('p3', '2026-12-19T19:00:00+05:30'),
    ],
    { profile: std, graceMinutes: 20 }
  );
  assert.equal(odd3.suggestedStatus, 'Absent');
  assert.equal(odd3.suggestedMultiplier, 0.0);
});
