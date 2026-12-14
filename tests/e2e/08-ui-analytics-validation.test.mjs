import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PURCHASE_CLASSIFICATIONS,
  computeMonthlyPurchaseAnalytics,
  normalizePurchaseClassification,
} from '../../src/lib/purchases/monthly-analytics.ts';
import {
  computeHistoricalDailyKvahAvg,
  validateMeterReadingSubmission,
} from '../../src/lib/utilities/meter-validation.ts';
import {
  countActiveColumnFilters,
  createEmptyAttendanceColumnFilters,
  filterAndSortAttendanceRows,
  parseDurationToMinutes,
  parseTimeToMinutes,
} from '../../src/lib/attendance/table-filters.ts';

test('Monthly purchase analytics computes summary, 7-day 8-classification trend, and descending vendor ranking', () => {
  const analytics = computeMonthlyPurchaseAnalytics({
    todayIst: '2026-12-14',
    monthHeaders: [
      {
        id: 'p1',
        vendor_id: 'v1',
        vendor_name: 'Sardarji Dairy',
        vendor_name_hi: 'सरदारजी डेयरी',
        vendor_code: 'V-01',
        purchase_date: '2026-12-02',
        total_amount: 5000,
        net_amount: 5000,
        allocated_amount: 2000,
      },
      {
        id: 'p2',
        vendor_id: 'v2',
        vendor_name: 'Sabzi Mandi',
        vendor_code: 'V-02',
        purchase_date: '2026-12-10',
        total_amount: 10000,
        net_amount: 10200, // Includes 200 conveyance
        allocated_amount: 0,
      },
      {
        id: 'p3',
        vendor_id: 'v1',
        vendor_name: 'Sardarji Dairy',
        vendor_code: 'V-01',
        purchase_date: '2026-12-14',
        total_amount: 3000,
        net_amount: 3000,
        allocated_amount: 3000,
      },
    ],
    sevenDayHeaders: [
      {
        id: 'p2',
        vendor_id: 'v2',
        vendor_name: 'Sabzi Mandi',
        purchase_date: '2026-12-10',
        total_amount: 10000,
        net_amount: 10200,
      },
      {
        id: 'p3',
        vendor_id: 'v1',
        vendor_name: 'Sardarji Dairy',
        purchase_date: '2026-12-14',
        total_amount: 3000,
        net_amount: 3000,
      },
    ],
    sevenDayLines: [
      { purchase_id: 'p2', total_amount: 7500, accounting_classification: 'Mandi' },
      { purchase_id: 'p2', total_amount: 2500, accounting_classification: 'UnexpectedLegacy' },
      { purchase_id: 'p3', total_amount: 3000, accounting_classification: 'Dairy' },
    ],
    paymentsRecordedInMonth: 5000,
  });

  assert.equal(analytics.summary.monthKey, '2026-12');
  assert.equal(analytics.summary.totalPurchase, 18200);
  assert.equal(analytics.summary.totalPaid, 5000);
  assert.equal(analytics.summary.outstanding, 13200);
  assert.equal(analytics.summary.invoiceCount, 3);

  // Rolling 7 days ending 2026-12-14 => 2026-12-08 .. 2026-12-14
  assert.equal(analytics.sevenDayTrend.length, 7);
  assert.equal(analytics.sevenDayTrend[0].date, '2026-12-08');
  assert.equal(analytics.sevenDayTrend[6].date, '2026-12-14');
  assert.equal(analytics.sevenDayTotal, 13200);

  const dec10 = analytics.sevenDayTrend.find((d) => d.date === '2026-12-10');
  assert.ok(dec10);
  // 200 conveyance distributed proportionally: 7500 * 1.02 = 7650 (Mandi), 2500 * 1.02 = 2550 (Other)
  assert.equal(dec10.byClassification.Mandi, 7650);
  assert.equal(dec10.byClassification.Other, 2550);
  assert.equal(dec10.total, 10200);

  for (const cls of PURCHASE_CLASSIFICATIONS) {
    assert.ok(cls in dec10.byClassification);
  }
  assert.equal(normalizePurchaseClassification(null), 'Other');
  assert.equal(normalizePurchaseClassification('mineral water'), 'Mineral Water');

  // Vendor ranking sorted descending by totalPurchase
  assert.equal(analytics.vendorRanking.length, 2);
  assert.equal(analytics.vendorRanking[0].vendorName, 'Sabzi Mandi');
  assert.equal(analytics.vendorRanking[0].totalPurchase, 10200);
  assert.equal(analytics.vendorRanking[1].vendorName, 'Sardarji Dairy');
  assert.equal(analytics.vendorRanking[1].totalPurchase, 8000);
});

test('Meter reading validation checks lower-without-reset and >3x high usage strictly at submit time', () => {
  const histAvg = computeHistoricalDailyKvahAvg([
    { business_date: '2026-12-09', delta_consumption: 500, is_reset: false },
    { business_date: '2026-12-10', delta_consumption: 520, is_reset: false },
    { business_date: '2026-12-11', delta_consumption: 480, is_reset: false },
  ]);
  assert.equal(histAvg, 500);

  // 1. Lower reading blocked if optional panel collapsed even if reset flag stale
  const rLowerCollapsed = validateMeterReadingSubmission({
    enteredReading: 590,
    priorReading: 602,
    priorTimestamp: '2026-12-13T18:00:00+05:30',
    proposedTimestamp: '2026-12-14T18:00:00+05:30',
    multiplier: 40,
    isResetChecked: true,
    optionalFieldsExpanded: false,
    historicalDailyKvahAvg: histAvg,
    unit: 'kVAh',
  });
  assert.equal(rLowerCollapsed.valid, false);
  if (!rLowerCollapsed.valid) assert.equal(rLowerCollapsed.code, 'LOWER_WITHOUT_RESET');

  // 2. Lower reading passes when optional panel explicitly expanded AND Meter Replaced checked
  const rLowerAllowed = validateMeterReadingSubmission({
    enteredReading: 12,
    priorReading: 602,
    priorTimestamp: '2026-12-13T18:00:00+05:30',
    proposedTimestamp: '2026-12-14T18:00:00+05:30',
    multiplier: 40,
    isResetChecked: true,
    optionalFieldsExpanded: true,
    historicalDailyKvahAvg: histAvg,
    unit: 'kVAh',
  });
  assert.deepEqual(rLowerAllowed, { valid: true, deltaConsumption: 0 });

  // 3. Abnormally high (> 3 * 500 = 1500 kVAh for 1 day): diff 45 * 40 = 1800 kVAh -> blocked
  const rTooHigh = validateMeterReadingSubmission({
    enteredReading: 647,
    priorReading: 602,
    priorTimestamp: '2026-12-13T18:00:00+05:30',
    proposedTimestamp: '2026-12-14T18:00:00+05:30',
    multiplier: 40,
    isResetChecked: false,
    optionalFieldsExpanded: false,
    historicalDailyKvahAvg: histAvg,
    unit: 'kVAh',
  });
  assert.equal(rTooHigh.valid, false);
  if (!rTooHigh.valid) assert.equal(rTooHigh.code, 'ABNORMALLY_HIGH');

  // 4. Multi-day span (4 days elapsed -> 4 * 500 * 3 = 6000 cap): diff 50 * 40 = 2000 kVAh -> allowed
  const rMultiDayOk = validateMeterReadingSubmission({
    enteredReading: 652,
    priorReading: 602,
    priorTimestamp: '2026-12-10T18:00:00+05:30',
    proposedTimestamp: '2026-12-14T18:00:00+05:30',
    multiplier: 40,
    isResetChecked: false,
    optionalFieldsExpanded: false,
    historicalDailyKvahAvg: histAvg,
    unit: 'kVAh',
  });
  assert.deepEqual(rMultiDayOk, { valid: true, deltaConsumption: 2000 });
});

test('Attendance table column sorting and filtering handle times, durations, nulls, and multi-column filters', () => {
  assert.equal(parseTimeToMinutes('09:52 AM'), 9 * 60 + 52);
  assert.equal(parseTimeToMinutes('12:35 AM'), 35);
  assert.equal(parseTimeToMinutes('02:15 PM'), 14 * 60 + 15);
  assert.equal(parseDurationToMinutes('8h 30m'), 510);

  const sampleRows = [
    {
      employee_id: '1',
      name: 'Ramesh',
      petpooja_emp_id: 12,
      status: 'FD',
      shift_multiplier: 1,
      punch_in: '11:15 AM',
      punch_out: '08:00 PM',
      working_hours: '8h 45m',
      break_hours: '30m',
      source: 'petpooja_biometric',
      source_display_mode: 'petpooja_biometric',
      department: { name: 'Kitchen' },
      role: { name: 'Chef' },
      shift_name: 'Morning',
      arrival_delta_minutes: 15,
      punch_summary: { issueCount: 0 },
    },
    {
      employee_id: '2',
      name: 'Anita',
      petpooja_emp_id: 4,
      status: 'HD',
      shift_multiplier: 0.5,
      punch_in: '09:05 AM',
      punch_out: '01:30 PM',
      working_hours: '4h 25m',
      break_hours: null,
      source: 'petpooja_biometric',
      source_display_mode: 'biometric_adjusted',
      is_admin_override: true,
      department: { name: 'Service' },
      role: { name: 'Captain' },
      shift_name: 'Morning',
      arrival_delta_minutes: -5,
      punch_summary: { issueCount: 1 },
    },
    {
      employee_id: '3',
      name: 'Suresh',
      petpooja_emp_id: null,
      status: 'Absent',
      shift_multiplier: 0,
      punch_in: null,
      punch_out: null,
      working_hours: null,
      break_hours: null,
      source: 'unrecorded',
      source_display_mode: 'unrecorded',
      department: { name: 'Kitchen' },
      role: { name: 'Helper' },
      shift_name: null,
      arrival_delta_minutes: null,
      punch_summary: { issueCount: 0 },
    },
  ];

  // Sort by punchIn descending: nulls must stay LAST
  const sortedDesc = filterAndSortAttendanceRows(sampleRows, {
    columnFilters: createEmptyAttendanceColumnFilters(),
    sort: { key: 'punchIn', dir: 'desc' },
    getDepartmentLabel: (r) => r.department?.name || 'Unassigned',
    getRoleLabel: (r) => r.role?.name || '',
    getShiftLabel: (r) => r.shift_name || '',
    getSourceLabel: (r) => r.source || '',
  });
  assert.deepEqual(
    sortedDesc.map((r) => r.name),
    ['Ramesh', 'Anita', 'Suresh']
  );

  // Filter Kitchen + workingHours >= 8h
  const filters = createEmptyAttendanceColumnFilters();
  filters.departments = ['Kitchen'];
  filters.workingHoursBucket = 'ge8';
  assert.equal(countActiveColumnFilters(filters), 2);

  const filtered = filterAndSortAttendanceRows(sampleRows, {
    columnFilters: filters,
    sort: null,
    getDepartmentLabel: (r) => r.department?.name || 'Unassigned',
    getRoleLabel: (r) => r.role?.name || '',
    getShiftLabel: (r) => r.shift_name || '',
    getSourceLabel: (r) => r.source || '',
  });
  assert.deepEqual(
    filtered.map((r) => r.name),
    ['Ramesh']
  );
});
