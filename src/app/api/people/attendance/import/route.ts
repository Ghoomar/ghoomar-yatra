import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { createAdminClient } from '@/lib/supabase/admin';
import { parsePetpoojaAttendanceBuffer } from '@/lib/petpooja/attendance-parser';
import { syncMonthAttendanceToPeriods } from '@/lib/salary-engine';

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

    const { data: batches, error } = await query;
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ batches: batches || [] });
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

    if (!file) {
      return NextResponse.json({ error: 'No file uploaded.' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // 1. Parse buffer using Petpooja attendance parser (validates single-day & statuses)
    let parseResult;
    try {
      parseResult = parsePetpoojaAttendanceBuffer(buffer, file.name);
    } catch (parseErr: any) {
      return NextResponse.json({ error: parseErr.message || 'Failed to parse attendance file.' }, { status: 400 });
    }

    const { businessDate, fileChecksum, records } = parseResult;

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

    const unmappedEmployees: any[] = [];
    const mappedRows: any[] = [];
    let skippedExemptCount = 0;
    let fdCount = 0;
    let hdCount = 0;
    let absentCount = 0;
    const nonActiveEmpIds = new Set<string>();

    for (const rec of records) {
      const matchedEmp = empMap.get(rec.petpoojaEmpId);
      if (!matchedEmp) {
        unmappedEmployees.push({
          petpoojaEmpId: rec.petpoojaEmpId,
          employeeName: rec.employeeName,
          department: rec.department,
          designation: rec.designation,
          status: rec.status,
        });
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

      mappedRows.push({
        employee_id: matchedEmp.id,
        business_date: businessDate,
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

    // Fail atomically if any non-exempt/unknown employee is unmapped
    if (unmappedEmployees.length > 0) {
      return NextResponse.json(
        {
          error: 'UNMAPPED_EMPLOYEES',
          message: `${unmappedEmployees.length} employees in the file are not mapped in Yatra. All Petpooja employee IDs must be assigned to Yatra employees in People -> Employees before importing biometric attendance.`,
          unmappedCount: unmappedEmployees.length,
          mappedCount: mappedRows.length,
          totalCount: records.length,
          unmapped: unmappedEmployees,
        },
        { status: 422 }
      );
    }

    // 3. Atomic import RPC (protects is_admin_override=true rows, skips exempt, sets shift deltas, omits raw_metadata)
    const batchPayload = {
      business_date: businessDate,
      file_name: file.name,
      file_checksum: fileChecksum,
      record_count: mappedRows.length,
      mapped_count: mappedRows.length,
      unmapped_count: 0,
      fd_count: fdCount,
      hd_count: hdCount,
      absent_count: absentCount,
      report_structure: 'ATTENDANCE_MASTER',
      source: 'petpooja_biometric',
      imported_by: caller.user.id,
    };

    const { data: rpcData, error: rpcErr } = await admin.rpc('fn_import_biometric_attendance_atomic', {
      p_batch: batchPayload,
      p_records: mappedRows,
      p_overwrite: overwrite,
    });

    if (rpcErr) {
      if (rpcErr.message?.includes('DUPLICATE_IMPORT')) {
        const { data: existingBatches } = await admin
          .from('attendance_import_batches')
          .select('*')
          .eq('business_date', businessDate)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .limit(1);

        const existingBatch = existingBatches && existingBatches.length > 0 ? existingBatches[0] : null;

        return NextResponse.json(
          {
            isDuplicate: true,
            message: `Attendance for ${businessDate} was already imported (${existingBatch?.file_name || 'previous batch'} on ${new Date(
              existingBatch?.created_at || Date.now()
            ).toLocaleDateString()}). Set overwrite=true to safely update this date's biometric attendance.`,
            existingBatch,
          },
          { status: 409 }
        );
      }

      return NextResponse.json(
        { error: `Biometric attendance import failed: ${rpcErr.message}` },
        { status: 500 }
      );
    }

    if (!rpcData?.success) {
      return NextResponse.json(
        { error: 'Biometric attendance import failed: unexpected database function response.' },
        { status: 500 }
      );
    }

    // 4. Guardrail 2: ensure leaving_date is synced for any non-Active staff who worked
    for (const empId of nonActiveEmpIds) {
      await admin.rpc('fn_sync_employee_leaving_date', { p_employee_id: empId });
    }

    // 5. Recalculate affected payroll periods + FIFO for the month
    const salaryMonth = businessDate.slice(0, 7);
    const salarySync = await syncMonthAttendanceToPeriods(admin, salaryMonth);

    return NextResponse.json({
      success: true,
      businessDate,
      fileChecksum,
      recordCount: mappedRows.length,
      mappedCount: mappedRows.length,
      skippedExemptCount,
      fdCount,
      hdCount,
      absentCount,
      batch: rpcData.batch,
      salarySync,
      message: `Successfully imported biometric attendance for ${businessDate} (${mappedRows.length} staff records).`,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Internal server error importing attendance.' }, { status: 500 });
  }
}
