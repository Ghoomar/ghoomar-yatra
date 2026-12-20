import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  parsePetpoojaAttendanceMultiDayBuffer,
  groupAttendanceResultByBusinessDate,
  parseDailyPunchReportBuffer,
} from '@/lib/petpooja/attendance-parser';
import { detectPetpoojaBufferType } from '@/lib/petpooja/client-detect';
import {
  partitionDatesByExisting,
  computePunchReportCatchUp,
} from '@/lib/sales/petpooja-completeness';
import { getTodayBusinessDate } from '@/lib/utils';
import { syncMonthAttendanceToPeriods } from '@/lib/salary-engine';
import {
  classifyAttendanceOverlap,
  parseTargetDatesField,
  type ImportConflictMode,
  type DateOverlapDiffEntry,
} from '@/lib/sales/smart-import-diff';

export async function GET(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.attendance') &&
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.employees')
    ) {
      return NextResponse.json({ error: 'Forbidden: attendance permission required.' }, { status: 403 });
    }

    const admin = createAdminClient();
    const url = new URL(request.url);
    const searchParams = request.nextUrl ? request.nextUrl.searchParams : url.searchParams;
    const limit = parseInt(searchParams.get('limit') || '50', 10);
    const month = searchParams.get('month');
    const businessDate = searchParams.get('business_date') || searchParams.get('date');

    let query = admin
      .from('attendance_import_batches')
      .select('*')
      .order('business_date', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit);

    if (businessDate) {
      query = query.eq('business_date', businessDate);
    } else if (month) {
      const startOfMonth = `${month}-01`;
      const endOfMonth = `${month}-31`;
      query = query.gte('business_date', startOfMonth).lte('business_date', endOfMonth);
    }

    const [{ data: batches, error }, { data: punchBatches }, { data: allPunchCovRows }] = await Promise.all([
      query,
      admin
        .from('attendance_punch_batches')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(limit),
      admin
        .from('attendance_punch_batches')
        .select('covered_dates')
        .order('date_to', { ascending: false })
        .limit(200),
    ]);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const coveredDatesAll: string[] = [];
    for (const pb of allPunchCovRows || []) {
      if (Array.isArray(pb.covered_dates)) {
        for (const d of pb.covered_dates) coveredDatesAll.push(String(d).slice(0, 10));
      }
    }
    const punchCatchUp = computePunchReportCatchUp(coveredDatesAll, getTodayBusinessDate());

    return NextResponse.json({
      batches: batches || [],
      punchBatches: punchBatches || [],
      punchCatchUp,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to fetch attendance import history.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!hasPermission(caller.roleName, caller.permissionCodes, 'people.attendance')) {
      return NextResponse.json({ error: 'Forbidden: people.attendance permission required.' }, { status: 403 });
    }

    const admin = createAdminClient();
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const overwriteStr = formData.get('overwrite');
    const overwrite = overwriteStr === 'true' || overwriteStr === '1';
    const conflictModeRaw = String(formData.get('conflict_mode') || '').trim();
    const targetDatesSet = parseTargetDatesField(formData.get('target_dates'));
    const conflictMode: ImportConflictMode = overwrite
      ? 'overwrite'
      : conflictModeRaw === 'missing_only' ||
        conflictModeRaw === 'overwrite' ||
        conflictModeRaw === 'fail' ||
        conflictModeRaw === 'smart'
      ? conflictModeRaw
      : 'smart';

    if (!file) {
      return NextResponse.json({ error: 'No file uploaded.' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // 0. Check if file is an Attendo Daily Punch Report matrix (branches BEFORE Attendance Master 409 check)
    const detected = detectPetpoojaBufferType(new Uint8Array(arrayBuffer));
    if (detected.reportType === 'DAILY_PUNCH_REPORT') {
      let parsedPunch;
      try {
        parsedPunch = parseDailyPunchReportBuffer(buffer, file.name);
      } catch (parseErr: any) {
        return NextResponse.json({ error: parseErr.message || 'Failed to parse Daily Punch Report.' }, { status: 400 });
      }

      const { data: employees, error: empErr } = await admin
        .from('employees')
        .select('id, petpooja_emp_id, name, employment_status, is_attendance_exempt, is_contractor_aggregate')
        .not('petpooja_emp_id', 'is', null);

      if (empErr) {
        return NextResponse.json({ error: `Failed to load employee master mappings: ${empErr.message}` }, { status: 500 });
      }

      const empMap = new Map<number, any>();
      (employees || []).forEach((e) => {
        if (e.petpooja_emp_id !== null && e.petpooja_emp_id !== undefined) {
          empMap.set(Number(e.petpooja_emp_id), e);
        }
      });

      // Guardrail #2: Ignore rows with 0 parsed punches across all columns before unmapped check
      const unmappedEmployees: any[] = [];
      let skippedZeroPunchUnmappedCount = 0;
      for (const summary of parsedPunch.employeeSummaries) {
        if (!empMap.has(summary.petpoojaEmpId)) {
          if (summary.punchCount === 0) {
            skippedZeroPunchUnmappedCount += 1;
            continue;
          }
          unmappedEmployees.push({
            petpoojaEmpId: summary.petpoojaEmpId,
            employeeName: summary.employeeName,
            department: summary.department,
            designation: summary.designation,
          });
        }
      }

      if (unmappedEmployees.length > 0) {
        return NextResponse.json(
          {
            error: 'UNMAPPED_EMPLOYEES',
            message: `${unmappedEmployees.length} employees with punches in the Daily Punch Report are not mapped in Yatra.`,
            unmappedCount: unmappedEmployees.length,
            mappedCount: parsedPunch.nonZeroEmployeeCount - unmappedEmployees.length,
            totalCount: parsedPunch.nonZeroEmployeeCount,
            unmapped: unmappedEmployees,
          },
          { status: 422 }
        );
      }

      const mappedPunches: any[] = [];
      const mappedEmployeeIds = new Set<string>();
      for (const p of parsedPunch.punches) {
        const emp = empMap.get(p.petpoojaEmpId);
        if (!emp || emp.is_attendance_exempt || emp.is_contractor_aggregate) continue;
        mappedEmployeeIds.add(emp.id);
        mappedPunches.push({
          employee_id: emp.id,
          petpooja_emp_id: p.petpoojaEmpId,
          original_punch_at: p.originalPunchAt,
          original_business_date: p.originalBusinessDate,
          original_seq: p.originalSeq,
          effective_punch_at: p.effectivePunchAt,
          effective_business_date: p.effectiveBusinessDate,
        });
      }

      const { data: rpcRes, error: rpcErr } = await admin.rpc('fn_import_daily_punch_report_atomic', {
        p_batch: {
          file_name: file.name,
          file_checksum: parsedPunch.fileChecksum,
          date_from: parsedPunch.dateFrom,
          date_to: parsedPunch.dateTo,
          covered_dates: parsedPunch.coveredDates,
          employee_count: mappedEmployeeIds.size,
          imported_by: caller.user.id,
        },
        p_punches: mappedPunches,
      });

      if (rpcErr || !rpcRes?.success) {
        return NextResponse.json(
          { error: `Daily Punch Report import failed: ${rpcErr?.message || 'unexpected response'}` },
          { status: 500 }
        );
      }

      // Automatically recalculate untouched non-overridden attendance rows for imported Dec+ dates
      // (heals midday 'On Shift' rows as soon as evening punch-out arrives; never touches pre-Dec or Admin overrides).
      let recalculation: any = null;
      let recalculationError: string | null = null;
      const salarySyncResults: any[] = [];
      const decDates = parsedPunch.coveredDates.filter((d) => d >= '2026-12-01').sort();
      if (decDates.length > 0) {
        const { data: recalcRes, error: recalcErr } = await admin.rpc('fn_recalculate_punch_first_attendance', {
          p_from: decDates[0],
          p_to: decDates[decDates.length - 1],
          p_reference_date: getTodayBusinessDate(),
          p_actor_id: caller.user.id,
        });
        if (recalcErr) {
          recalculationError = recalcErr.message || 'Recalculation RPC failed';
          console.error('Daily punch import auto-recalc failed:', recalcErr);
        } else {
          recalculation = recalcRes || null;
        }

        const monthsToSync = Array.from(new Set(decDates.map((d) => d.slice(0, 7)))).sort();
        for (const m of monthsToSync) {
          const syncRes = await syncMonthAttendanceToPeriods(admin, m);
          salarySyncResults.push({ month: m, ...syncRes });
        }
      }

      return NextResponse.json({
        success: true,
        reportType: 'DAILY_PUNCH_REPORT',
        isMultiDay: parsedPunch.coveredDates.length > 1,
        businessDate: parsedPunch.dateTo,
        dateFrom: parsedPunch.dateFrom,
        dateTo: parsedPunch.dateTo,
        coveredDates: parsedPunch.coveredDates,
        importedDates: parsedPunch.coveredDates,
        fileChecksum: parsedPunch.fileChecksum,
        employeeCount: mappedEmployeeIds.size,
        mappedCount: mappedPunches.length,
        recordCount: mappedPunches.length,
        totalPunches: mappedPunches.length,
        insertedCount: Number(rpcRes.inserted_count || 0),
        skippedExistingCount: Number(rpcRes.skipped_existing_count || 0),
        skippedZeroPunchUnmappedCount,
        recalculation,
        recalculationError,
        salarySync: salarySyncResults.length === 1 ? salarySyncResults[0] : salarySyncResults,
        batch: rpcRes.batch || null,
        message: `Imported ${rpcRes.inserted_count || 0} new punches (${rpcRes.skipped_existing_count || 0} existing preserved) across ${parsedPunch.coveredDates.length} day(s).`,
      });
    }

    // 1. Parse buffer using Petpooja attendance parser (supports both single-day and multi-day exports)
    let parseResult;
    try {
      parseResult = parsePetpoojaAttendanceMultiDayBuffer(buffer, file.name);
    } catch (parseErr: any) {
      return NextResponse.json({ error: parseErr.message || 'Failed to parse attendance file.' }, { status: 400 });
    }

    const { fileChecksum, records } = parseResult;
    const dateGroups = groupAttendanceResultByBusinessDate(parseResult);
    const allDates = dateGroups.map((g) => g.businessDate);
    if (allDates.length === 0) {
      return NextResponse.json({ error: 'No valid attendance dates found in file.' }, { status: 400 });
    }
    const isMultiDay = allDates.length > 1;

    // 2. Employee mapping resolution (deterministic by petpooja_emp_id ONLY)
    const { data: employees, error: empErr } = await admin
      .from('employees')
      .select('id, petpooja_emp_id, name, employment_status, is_attendance_exempt, is_contractor_aggregate')
      .not('petpooja_emp_id', 'is', null);

    if (empErr) {
      return NextResponse.json({ error: `Failed to load employee master mappings: ${empErr.message}` }, { status: 500 });
    }

    const empMap = new Map<number, any>();
    (employees || []).forEach((e) => {
      if (e.petpooja_emp_id !== null && e.petpooja_emp_id !== undefined) {
        empMap.set(Number(e.petpooja_emp_id), e);
      }
    });

    // Validate all records across all dates BEFORE writing any date
    const unmappedByEmpId = new Map<number, any>();
    let skippedExemptCount = 0;
    const nonActiveEmpIds = new Set<string>();
    const mappedByDate = new Map<
      string,
      { rows: any[]; fdCount: number; hdCount: number; absentCount: number }
    >();

    for (const g of dateGroups) {
      const dayRows: any[] = [];
      let fdCount = 0;
      let hdCount = 0;
      let absentCount = 0;

      for (const rec of g.records) {
        const matchedEmp = empMap.get(rec.petpoojaEmpId);
        if (!matchedEmp) {
          if (!unmappedByEmpId.has(rec.petpoojaEmpId)) {
            unmappedByEmpId.set(rec.petpoojaEmpId, {
              petpoojaEmpId: rec.petpoojaEmpId,
              employeeName: rec.employeeName,
              department: rec.department,
              designation: rec.designation,
              status: rec.status,
            });
          }
          continue;
        }

        // Skip permanent attendance-exempt owners/GM (IDs 1..4) and contractor aggregate lines
        if (matchedEmp.is_attendance_exempt || matchedEmp.is_contractor_aggregate) {
          skippedExemptCount++;
          continue;
        }

        if (rec.status === 'FD') fdCount++;
        else if (rec.status === 'HD') hdCount++;
        else absentCount++;

        if (matchedEmp.employment_status !== 'Active' && (rec.status === 'FD' || rec.status === 'HD')) {
          nonActiveEmpIds.add(matchedEmp.id);
        }

        dayRows.push({
          employee_id: matchedEmp.id,
          business_date: g.businessDate,
          status: rec.status,
          shift_multiplier: rec.shiftMultiplier,
          source: 'petpooja_biometric',
          petpooja_emp_id: rec.petpoojaEmpId,
          punch_in: rec.punchIn,
          punch_out: rec.punchOut,
          working_hours: rec.workingHours,
          break_hours: rec.breakHours,
          notes: `Petpooja biometric import (${file.name})`,
          marked_by: caller.user.id,
        });
      }

      mappedByDate.set(g.businessDate, { rows: dayRows, fdCount, hdCount, absentCount });
    }

    const unmappedEmployees = Array.from(unmappedByEmpId.values());

    // Fail atomically if any non-exempt/unknown employee is unmapped
    if (unmappedEmployees.length > 0) {
      const totalMapped = Array.from(mappedByDate.values()).reduce((s, d) => s + d.rows.length, 0);
      return NextResponse.json(
        {
          error: 'UNMAPPED_EMPLOYEES',
          message: `${unmappedEmployees.length} employees in the file are not mapped in Yatra. All Petpooja employee IDs must be assigned to Yatra employees in People -> Employees before importing biometric attendance.`,
          unmappedCount: unmappedEmployees.length,
          mappedCount: totalMapped,
          totalCount: records.length,
          unmapped: unmappedEmployees,
        },
        { status: 422 }
      );
    }

    // 3. Single batched duplicate check across all dates in the file
    const { data: existingBatches } = await admin
      .from('attendance_import_batches')
      .select('*')
      .in('business_date', allDates)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });

    const existingByDate = new Map<string, any>();
    for (const b of existingBatches || []) {
      const d = String(b.business_date || '').slice(0, 10);
      if (d && !existingByDate.has(d)) {
        existingByDate.set(d, b);
      }
    }

    const { existingDates, missingDates } = partitionDatesByExisting(allDates, existingByDate.keys());

    if (existingDates.length > 0 && conflictMode === 'fail') {
      if (!isMultiDay) {
        const existingBatch = existingByDate.get(existingDates[0]) || null;
        return NextResponse.json(
          {
            isDuplicate: true,
            isMultiDayConflict: false,
            totalDates: 1,
            existingDates,
            missingDates,
            message: `Attendance for ${existingDates[0]} was already imported (${existingBatch?.file_name || 'previous batch'} on ${new Date(
              existingBatch?.created_at || Date.now()
            ).toLocaleDateString()}). Set overwrite=true to safely update this date's biometric attendance.`,
            existingBatch,
          },
          { status: 409 }
        );
      }

      return NextResponse.json(
        {
          isDuplicate: true,
          isMultiDayConflict: true,
          totalDates: allDates.length,
          existingDates,
          missingDates,
          existingBatches: Array.from(existingByDate.values()),
          existingBatch: existingByDate.get(existingDates[0]) || null,
          message: `Biometric attendance overlaps ${existingDates.length} already-imported date(s) (${existingDates.join(', ')}).`,
        },
        { status: 409 }
      );
    }

    let preservedDates: string[] = [];
    let diffDates: DateOverlapDiffEntry[] = [];

    if (conflictMode === 'smart' && existingDates.length > 0) {
      const { data: storedAtt } = await admin
        .from('attendance')
        .select('employee_id, business_date, status, shift_multiplier, is_admin_override')
        .in('business_date', existingDates);

      const storedAttByDate = new Map<string, any[]>();
      for (const row of storedAtt || []) {
        const d = String(row.business_date || '').slice(0, 10);
        if (!d) continue;
        const list = storedAttByDate.get(d) || [];
        list.push(row);
        storedAttByDate.set(d, list);
      }

      const overlap = classifyAttendanceOverlap(
        existingDates,
        mappedByDate,
        storedAttByDate,
        existingByDate
      );
      preservedDates = overlap.preservedDates;
      diffDates = overlap.diffDates;
    } else if (conflictMode === 'missing_only') {
      preservedDates = existingDates;
    }

    const targetDates =
      conflictMode === 'missing_only' || conflictMode === 'smart'
        ? missingDates
        : targetDatesSet
        ? allDates.filter((d) => targetDatesSet.has(d))
        : allDates;

    if (targetDates.length === 0) {
      const isUpToDate = diffDates.length === 0;
      return NextResponse.json({
        success: true,
        skippedAll: isUpToDate,
        upToDate: isUpToDate,
        hasDiffs: diffDates.length > 0,
        isMultiDay,
        businessDate: allDates[0],
        importedDates: [],
        skippedDates: preservedDates,
        preservedDates,
        diffDates,
        fileChecksum,
        recordCount: 0,
        mappedCount: 0,
        skippedExemptCount,
        fdCount: 0,
        hdCount: 0,
        absentCount: 0,
        batches: [],
        message:
          diffDates.length > 0
            ? `${diffDates.length} attendance date(s) differ from saved data.`
            : `All ${preservedDates.length} attendance date(s) in ${file.name} are already up to date.`,
      });
    }

    // 4. Atomic per-date import RPC (protects is_admin_override=true rows, skips exempt, sets shift deltas)
    const createdBatches: any[] = [];
    let totalMapped = 0;
    let totalFd = 0;
    let totalHd = 0;
    let totalAbsent = 0;
    const monthsToSync = new Set<string>();

    for (const d of targetDates) {
      const dayBucket = mappedByDate.get(d)!;
      const batchPayload = {
        business_date: d,
        file_name: file.name,
        file_checksum: fileChecksum,
        record_count: dayBucket.rows.length,
        mapped_count: dayBucket.rows.length,
        unmapped_count: 0,
        fd_count: dayBucket.fdCount,
        hd_count: dayBucket.hdCount,
        absent_count: dayBucket.absentCount,
        report_structure: 'ATTENDANCE_MASTER',
        source: 'petpooja_biometric',
        imported_by: caller.user.id,
      };

      const { data: rpcData, error: rpcErr } = await admin.rpc('fn_import_biometric_attendance_atomic', {
        p_batch: batchPayload,
        p_records: dayBucket.rows,
        p_overwrite: conflictMode === 'overwrite',
      });

      if (rpcErr) {
        return NextResponse.json(
          { error: `Biometric attendance import failed for ${d}: ${rpcErr.message}` },
          { status: 500 }
        );
      }
      if (!rpcData?.success) {
        return NextResponse.json(
          { error: `Biometric attendance import failed for ${d}: unexpected database function response.` },
          { status: 500 }
        );
      }

      if (rpcData.batch) createdBatches.push(rpcData.batch);
      totalMapped += dayBucket.rows.length;
      totalFd += dayBucket.fdCount;
      totalHd += dayBucket.hdCount;
      totalAbsent += dayBucket.absentCount;
      monthsToSync.add(d.slice(0, 7));
    }

    // 5. Guardrail 2: ensure leaving_date is synced for any non-Active staff who worked
    for (const empId of nonActiveEmpIds) {
      await admin.rpc('fn_sync_employee_leaving_date', { p_employee_id: empId });
    }

    // 6. Recalculate affected payroll periods + FIFO once per affected month
    const salarySyncResults: any[] = [];
    for (const salaryMonth of Array.from(monthsToSync).sort()) {
      const syncRes = await syncMonthAttendanceToPeriods(admin, salaryMonth);
      salarySyncResults.push({ month: salaryMonth, ...syncRes });
    }

    const skippedDates =
      conflictMode === 'missing_only' || conflictMode === 'smart' ? preservedDates : [];

    return NextResponse.json({
      success: true,
      isMultiDay,
      businessDate: targetDates[0],
      importedDates: targetDates,
      skippedDates,
      preservedDates,
      diffDates,
      upToDate: false,
      hasDiffs: diffDates.length > 0,
      fileChecksum,
      recordCount: totalMapped,
      mappedCount: totalMapped,
      skippedExemptCount,
      fdCount: totalFd,
      hdCount: totalHd,
      absentCount: totalAbsent,
      batch: createdBatches[0] || null,
      batches: createdBatches,
      salarySync: salarySyncResults.length === 1 ? salarySyncResults[0] : salarySyncResults,
      message: `Successfully imported biometric attendance across ${targetDates.length} day(s) (${totalMapped} staff records).`,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Internal server error importing attendance.' }, { status: 500 });
  }
}
