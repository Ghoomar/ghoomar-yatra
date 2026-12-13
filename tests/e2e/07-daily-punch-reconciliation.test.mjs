import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';

import { loadTsModule } from './helpers/ts-loader.mjs';
import { buildAttendoMasterXlsx } from './helpers/xlsx-builders.mjs';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');

function buildDailyPunchReportXlsx({ dates, rows }) {
  const header = [
    'Employee ID',
    'Employee Name',
    'Department',
    'Designation',
    ...dates.map((d) => `${d.dmy} \n ${d.dayName || 'Monday'}`),
  ];
  const aoa = [header];
  for (const r of rows) {
    aoa.push([
      r.empId,
      r.name,
      r.department || 'Kitchen',
      r.designation || 'Helper',
      ...dates.map((d) => (r.cells && r.cells[d.iso]) ?? ''),
    ]);
  }
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  XLSX.utils.book_append_sheet(wb, ws, 'Daily Punch Report');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

test('(a) Daily Punch Report parser handles dynamic multi-day columns, suffix cleanup, intra-cell overnight rollover, and identical-minute seq', () => {
  const { parseDailyPunchReportBuffer } = loadTsModule('src/lib/petpooja/attendance-parser.ts');

  const buf = buildDailyPunchReportXlsx({
    dates: [
      { iso: '2026-12-10', dmy: '10-12-2026', dayName: 'Thursday' },
      { iso: '2026-12-11', dmy: '11-12-2026', dayName: 'Friday' },
      { iso: '2026-12-12', dmy: '12-12-2026', dayName: 'Saturday' },
    ],
    rows: [
      {
        empId: 101,
        name: 'Uday Kumar Sharma  (Inactive)',
        cells: {
          '2026-12-10': '02:42 PM\n01:17 AM', // overnight rollover inside cell -> 01:17 AM on 2026-12-11, orig_date 2026-12-10
        },
      },
      {
        empId: 100,
        name: 'Vishal  ',
        cells: {
          '2026-12-12': '08:26 AM\n08:26 AM\n08:30 AM\n06:30 PM', // identical minute seq=0,1
        },
      },
      {
        empId: 112,
        name: 'No Punch Staff (Left)',
        cells: {}, // zero punches across entire export
      },
    ],
  });

  const parsed = parseDailyPunchReportBuffer(buf, 'Daily_Punch_Report.xlsx');
  assert.equal(parsed.reportType, 'DAILY_PUNCH_REPORT');
  assert.equal(parsed.dateFrom, '2026-12-10');
  assert.equal(parsed.dateTo, '2026-12-12');
  assert.deepEqual(parsed.coveredDates, ['2026-12-10', '2026-12-11', '2026-12-12']);
  assert.equal(parsed.employeeCount, 3);
  assert.equal(parsed.nonZeroEmployeeCount, 2);
  assert.equal(parsed.totalPunchCount, 6);

  const emp101 = parsed.punches.filter((p) => p.petpoojaEmpId === 101);
  assert.equal(emp101.length, 2);
  assert.equal(emp101[0].employeeName, 'Uday Kumar Sharma');
  assert.equal(emp101[0].originalBusinessDate, '2026-12-10');
  assert.equal(emp101[0].originalPunchAt, '2026-12-10T14:42:00+05:30');
  assert.equal(emp101[1].originalBusinessDate, '2026-12-10');
  assert.equal(emp101[1].originalPunchAt, '2026-12-11T01:17:00+05:30');

  const emp100 = parsed.punches.filter((p) => p.petpoojaEmpId === 100);
  assert.deepEqual(
    emp100.map((p) => p.originalSeq),
    [0, 1, 0, 0]
  );

  const emp112Summary = parsed.employeeSummaries.find((s) => s.petpoojaEmpId === 112);
  assert.equal(emp112Summary?.employeeName, 'No Punch Staff');
  assert.equal(emp112Summary?.punchCount, 0);
});

test('(b) client-detect distinguishes DAILY_PUNCH_REPORT from ATTENDANCE_MASTER cleanly', () => {
  const { detectPetpoojaBufferType } = loadTsModule('src/lib/petpooja/client-detect.ts');

  const punchBuf = buildDailyPunchReportXlsx({
    dates: [{ iso: '2026-12-12', dmy: '12-12-2026', dayName: 'Saturday' }],
    rows: [{ empId: 100, name: 'Vishal', cells: { '2026-12-12': '08:26 AM\n06:30 PM' } }],
  });
  const masterBuf = buildAttendoMasterXlsx({
    rows: [{ employeeId: 100, employeeName: 'Vishal', date: '12-12-2026', status: 'FD' }],
  });

  assert.deepEqual(detectPetpoojaBufferType(new Uint8Array(punchBuf)), {
    reportType: 'DAILY_PUNCH_REPORT',
    category: 'attendance',
  });
  assert.deepEqual(detectPetpoojaBufferType(new Uint8Array(masterBuf)), {
    reportType: 'ATTENDANCE_MASTER',
    category: 'attendance',
  });
});

test('(c) Discrepancy Engine flags double punches, odd/spillover punches, overnight splits, 7-day night streaks, 24h double shifts, and master mismatches', () => {
  const {
    evaluateEmployeeDayDiscrepancies,
    computeShiftMetricsFromPunches,
    detectSevenDayNightShiftStreak,
  } = loadTsModule('src/lib/attendance/punch-reconciliation.ts');

  const mkPunch = (id, empDate, istIso, status = 'active') => ({
    id,
    employee_id: 'emp-1',
    origin_type: 'biometric',
    original_punch_at: istIso,
    original_business_date: empDate,
    original_seq: 0,
    effective_punch_at: istIso,
    effective_business_date: empDate,
    punch_status: status,
    is_time_edited: false,
    is_date_reassigned: false,
  });

  // 1. Double punch (08:26, 08:29, 08:30 AM) + Master Mismatch (Absent with 10h work)
  const doubleRes = evaluateEmployeeDayDiscrepancies({
    targetDate: '2026-12-12',
    punchesByDate: {
      '2026-12-12': [
        mkPunch('p1', '2026-12-12', '2026-12-12T08:26:00+05:30'),
        mkPunch('p2', '2026-12-12', '2026-12-12T08:29:00+05:30'),
        mkPunch('p3', '2026-12-12', '2026-12-12T08:30:00+05:30'),
        mkPunch('p4', '2026-12-12', '2026-12-12T18:30:00+05:30'),
      ],
    },
    masterRecord: { status: 'Absent', is_admin_override: false },
  });
  assert.equal(doubleRes.hasDoublePunch, true);
  assert.deepEqual(doubleRes.issues.find((i) => i.code === 'DOUBLE_PUNCH')?.suggestedIgnoreIds, ['p2', 'p3']);
  assert.equal(doubleRes.hasMasterMismatch, true);

  // 2. Odd punch + next-morning 12:22 AM spillover (Afsar Ali style)
  const oddRes = evaluateEmployeeDayDiscrepancies({
    targetDate: '2026-12-12',
    punchesByDate: {
      '2026-12-12': [
        mkPunch('a1', '2026-12-12', '2026-12-12T09:52:00+05:30'),
        mkPunch('a2', '2026-12-12', '2026-12-12T14:57:00+05:30'),
        mkPunch('a3', '2026-12-12', '2026-12-12T17:15:00+05:30'),
      ],
      '2026-12-13': [
        mkPunch('a4', '2026-12-13', '2026-12-13T00:22:00+05:30'),
        mkPunch('a5', '2026-12-13', '2026-12-13T16:48:00+05:30'),
      ],
    },
  });
  assert.equal(oddRes.hasOddPunch, true);
  assert.equal(oddRes.hasOvernightSplit, true);
  assert.equal(oddRes.issues.find((i) => i.code === 'ODD_PUNCH')?.suggestedMove?.punchId, 'a4');
  assert.equal(oddRes.issues.find((i) => i.code === 'ODD_PUNCH')?.suggestedMove?.toDate, '2026-12-12');

  // 3. 7-day inverted night shift streak (7 PM yesterday -> 7 AM AM punch stuck on next morning)
  const streakMap = {
    '2026-12-09': [mkPunch('n1', '2026-12-09', '2026-12-09T19:30:00+05:30')],
    '2026-12-10': [
      mkPunch('n2', '2026-12-10', '2026-12-10T07:59:00+05:30'),
      mkPunch('n3', '2026-12-10', '2026-12-10T19:56:00+05:30'),
    ],
    '2026-12-11': [
      mkPunch('n4', '2026-12-11', '2026-12-11T07:49:00+05:30'),
      mkPunch('n5', '2026-12-11', '2026-12-11T19:59:00+05:30'),
    ],
    '2026-12-12': [mkPunch('n6', '2026-12-12', '2026-12-12T08:26:00+05:30')],
  };
  const streakMoves = detectSevenDayNightShiftStreak(streakMap, '2026-12-12', 6);
  assert.deepEqual(
    streakMoves.map((m) => ({ id: m.punchId, to: m.toDate })),
    [
      { id: 'n2', to: '2026-12-09' },
      { id: 'n4', to: '2026-12-10' },
      { id: 'n6', to: '2026-12-11' },
    ]
  );

  // 4. 24h Extended Double Shift (7 PM -> 7 AM -> 7:05 AM -> 7 PM) -> LONG_BREAK + EXTENDED_DOUBLE_SHIFT, then continuous override
  const dblShiftPunches = [
    mkPunch('d1', '2026-12-10', '2026-12-10T19:00:00+05:30'),
    mkPunch('d2', '2026-12-10', '2026-12-10T23:00:00+05:30'),
    mkPunch('d3', '2026-12-10', '2026-12-11T11:00:00+05:30'), // 12h break gap
    mkPunch('d4', '2026-12-10', '2026-12-11T19:00:00+05:30'),
  ];
  const evalDbl = evaluateEmployeeDayDiscrepancies({
    targetDate: '2026-12-10',
    punchesByDate: { '2026-12-10': dblShiftPunches },
  });
  assert.equal(evalDbl.hasLongBreak, true);
  assert.equal(evalDbl.hasExtendedShift, true);

  const continuousMetrics = computeShiftMetricsFromPunches(dblShiftPunches, { ignoreBreakGap: true });
  assert.equal(continuousMetrics.workingHoursFormatted, '24h 0m');
  assert.equal(continuousMetrics.breakHoursFormatted, '0h 0m');
  assert.equal(continuousMetrics.suggestedMultiplier, 2.0);
});

test('(d) Daily Punch Report Catch-Up tracks covered dates without modifying 5/5 daily calendar completeness', () => {
  const { computePunchReportCatchUp } = loadTsModule('src/lib/sales/petpooja-completeness.ts');

  const gap = computePunchReportCatchUp(['2026-12-01', '2026-12-02'], '2026-12-10');
  assert.equal(gap.isUpToDate, false);
  assert.equal(gap.earliestMissingDate, '2026-12-03');
  assert.equal(gap.missingCount, 7);

  const full = computePunchReportCatchUp(
    ['2026-12-07', '2026-12-08', '2026-12-09'],
    '2026-12-10'
  );
  assert.equal(full.isUpToDate, true);
  assert.equal(full.upToDateThrough, '2026-12-09');
  assert.equal(full.missingCount, 0);
});

test('(e) PGlite PG 17: double-run idempotency, Admin-only RBAC, Move-Date vs Edit-Time invariant, and re-import immutability', async () => {
  const mig03 = fs.readFileSync('tests/e2e/03-pglite-migrations.test.mjs', 'utf8');
  const ddlMatch = mig03.match(/const PREREQUISITE_BASE_DDL = `([\s\S]*?)`;/);
  assert.ok(ddlMatch, 'PREREQUISITE_BASE_DDL found');

  const db = new PGlite();
  try {
    await db.exec(ddlMatch[1]);
    await db.exec(fs.readFileSync('supabase/migrations/20261129102000_people_attendance_shifts_fifo_rls.sql', 'utf8'));
    const ledgerSql = fs.readFileSync('supabase/migrations/20261214000000_biometric_punch_ledger.sql', 'utf8');
    await db.exec(ledgerSql);
    await db.exec(ledgerSql); // Idempotent second execution

    const adminId = '11111111-1111-1111-1111-111111111111';
    const storeId = '33333333-3333-3333-3333-333333333333';
    const empId = '22222222-2222-2222-2222-222222222222';
    await db.exec(`
      INSERT INTO auth.users(id, email) VALUES ('${adminId}', 'admin@yatra.test'), ('${storeId}', 'store@yatra.test');
      INSERT INTO public.profiles(id, role_id, is_active)
      SELECT '${adminId}', id, true FROM public.roles WHERE name = 'Admin';
      INSERT INTO public.profiles(id, role_id, is_active)
      SELECT '${storeId}', id, true FROM public.roles WHERE name = 'Storekeeper';
      INSERT INTO public.employees(id, petpooja_emp_id, name, employment_status)
      VALUES ('${empId}', 118, 'Ramesh Test', 'Active');
    `);

    const batchJson = JSON.stringify({
      file_name: 'Daily_Punch.xlsx',
      file_checksum: 'chk-1',
      date_from: '2026-12-05',
      date_to: '2026-12-06',
      covered_dates: ['2026-12-05', '2026-12-06'],
      imported_by: adminId,
    });
    const punchesJson = JSON.stringify([
      {
        employee_id: empId,
        petpooja_emp_id: 118,
        original_punch_at: '2026-12-05T19:41:00+05:30',
        original_business_date: '2026-12-05',
        original_seq: 0,
        effective_punch_at: '2026-12-05T19:41:00+05:30',
        effective_business_date: '2026-12-05',
      },
      {
        employee_id: empId,
        petpooja_emp_id: 118,
        original_punch_at: '2026-12-06T06:56:00+05:30',
        original_business_date: '2026-12-06',
        original_seq: 0,
        effective_punch_at: '2026-12-06T06:56:00+05:30',
        effective_business_date: '2026-12-06',
      },
    ]);

    const imp1 = await db.query(`SELECT public.fn_import_daily_punch_report_atomic($1::jsonb, $2::jsonb) AS res`, [
      batchJson,
      punchesJson,
    ]);
    assert.equal(imp1.rows[0].res.inserted_count, 2);

    const punchRows = await db.query(`SELECT id, original_punch_at FROM public.attendance_punch_events ORDER BY original_business_date`);
    const morningId = punchRows.rows[1].id;

    // Non-Admin caller must be rejected when auth.uid() is set to Storekeeper
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${storeId}', false);`);
    await assert.rejects(
      async () => {
        await db.query(
          `SELECT public.fn_reconcile_employee_punches_atomic($1::uuid, $2::uuid, $3::jsonb, $4::jsonb, $5::text)`,
          [empId, storeId, '[]', '[]', 'Attempt by non-admin']
        );
      },
      /FORBIDDEN/
    );

    // Switch to Admin and reconcile: move 06:56 AM to 2026-12-05 + add manual punch + ignore_break_gap = true
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${adminId}', false);`);
    const recRes = await db.query(
      `SELECT public.fn_reconcile_employee_punches_atomic($1::uuid, $2::uuid, $3::jsonb, $4::jsonb, $5::text) AS res`,
      [
        empId,
        adminId,
        JSON.stringify([
          { type: 'move_date', punch_id: morningId, effective_business_date: '2026-12-05' },
          { type: 'manual_add', effective_punch_at: '2026-12-06T07:00:00+05:30', effective_business_date: '2026-12-05' },
        ]),
        JSON.stringify([
          {
            business_date: '2026-12-05',
            status: 'FD',
            shift_multiplier: 2.0,
            punch_in: '07:41 PM',
            punch_out: '07:00 AM',
            working_hours: '11h 19m',
            break_hours: '0h 0m',
            ignore_break_gap: true,
          },
        ]),
        'Overnight double shift',
      ]
    );
    assert.equal(recRes.rows[0].res.mutated_punches, 2);

    // Overlapping re-import must NOT resurrect or overwrite Admin moves/ignores
    const imp2 = await db.query(`SELECT public.fn_import_daily_punch_report_atomic($1::jsonb, $2::jsonb) AS res`, [
      batchJson,
      punchesJson,
    ]);
    assert.equal(imp2.rows[0].res.inserted_count, 0);
    assert.equal(imp2.rows[0].res.skipped_existing_count, 2);

    const moved = await db.query(
      `SELECT original_business_date::text, effective_business_date::text, (original_punch_at = effective_punch_at) AS same_ts, is_date_reassigned
       FROM public.attendance_punch_events WHERE id = $1`,
      [morningId]
    );
    assert.equal(moved.rows[0].original_business_date, '2026-12-06');
    assert.equal(moved.rows[0].effective_business_date, '2026-12-05');
    assert.equal(moved.rows[0].same_ts, true, 'Move-date must NEVER alter physical punch timestamp');
    assert.equal(moved.rows[0].is_date_reassigned, true);

    const attRow = await db.query(
      `SELECT status, shift_multiplier::float8, is_admin_override, ignore_break_gap FROM public.attendance WHERE employee_id = $1 AND business_date = '2026-12-05'`,
      [empId]
    );
    assert.equal(attRow.rows[0].status, 'FD');
    assert.equal(attRow.rows[0].shift_multiplier, 2);
    assert.equal(attRow.rows[0].is_admin_override, true);
    assert.equal(attRow.rows[0].ignore_break_gap, true);

    const logCount = await db.query(`SELECT COUNT(*)::int AS c FROM public.attendance_punch_audit_log WHERE employee_id = $1`, [empId]);
    assert.equal(logCount.rows[0].c, 2);
  } finally {
    await db.close();
  }
});
