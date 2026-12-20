import { NextRequest, NextResponse } from 'next/server';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { createAdminClient } from '@/lib/supabase/admin';
import { getTodayBusinessDate } from '@/lib/utils';
import {
  loadAttendancePolicyBundle,
  validatePolicyBundle,
  type AttendancePolicyBundle,
} from '@/lib/attendance/payable-rules';
import { syncMonthAttendanceToPeriods } from '@/lib/salary-engine';
import { getDaysInMonth, isValidYearMonth } from '@/lib/people/attendance-matrix';

export async function GET(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (
      !caller.isAdmin &&
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.attendance') &&
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.employees') &&
      !hasPermission(caller.roleName, caller.permissionCodes, 'people.financials')
    ) {
      return NextResponse.json({ error: 'Forbidden: attendance permission required.' }, { status: 403 });
    }

    const admin = createAdminClient();
    const [bundle, deptRes] = await Promise.all([
      loadAttendancePolicyBundle(admin),
      admin.from('departments').select('id, name, name_hi').order('name', { ascending: true }),
    ]);

    return NextResponse.json({
      settings: bundle.settings,
      profiles: bundle.profiles,
      departments: deptRes.data || [],
      isAdmin: caller.isAdmin,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'Failed to load attendance rules.' },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!caller.isAdmin) {
      return NextResponse.json(
        { error: 'Forbidden: strictly Admin role is required to update attendance rules.' },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || !body.settings || !Array.isArray(body.profiles)) {
      return NextResponse.json(
        { error: 'Invalid payload: settings and profiles are required.' },
        { status: 400 }
      );
    }

    const bundle: AttendancePolicyBundle = {
      settings: {
        grace_minutes: Math.round(Number(body.settings.grace_minutes)),
        housekeeping_cap_enabled: Boolean(body.settings.housekeeping_cap_enabled),
        housekeeping_daily_payable_cap: Number(body.settings.housekeeping_daily_payable_cap),
        housekeeping_cap_effective_from: String(body.settings.housekeeping_cap_effective_from || '').slice(0, 10),
      },
      profiles: body.profiles.map((p: any, idx: number) => ({
        code: String(p.code || '').trim(),
        label: String(p.label || p.code || '').trim(),
        label_hi: p.label_hi ? String(p.label_hi).trim() : null,
        default_shift_start: String(p.default_shift_start || '12:00:00').trim(),
        default_shift_end: String(p.default_shift_end || '00:00:00').trim(),
        shift_hours: Number(p.shift_hours ?? 12),
        half_day_min_minutes: Math.round(Number(p.half_day_min_minutes)),
        full_day_min_minutes: Math.round(Number(p.full_day_min_minutes)),
        overtime_1_5p_min_minutes: Math.round(Number(p.overtime_1_5p_min_minutes)),
        overtime_2p_min_minutes: Math.round(Number(p.overtime_2p_min_minutes)),
        department_names: Array.isArray(p.department_names)
          ? p.department_names.map((n: any) => String(n).trim()).filter(Boolean)
          : [],
        department_ids: Array.isArray(p.department_ids)
          ? p.department_ids.map((id: any) => String(id).trim()).filter(Boolean)
          : [],
        display_order: Number(p.display_order ?? idx + 1),
      })),
    };

    const validation = validatePolicyBundle(bundle);
    if (!validation.valid) {
      return NextResponse.json(
        { error: validation.errors.join(' '), validationErrors: validation.errors },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const nowIso = new Date().toISOString();

    const { error: settingsErr } = await admin.from('attendance_policy_settings').upsert(
      {
        id: 1,
        grace_minutes: bundle.settings.grace_minutes,
        housekeeping_cap_enabled: bundle.settings.housekeeping_cap_enabled,
        housekeeping_daily_payable_cap: bundle.settings.housekeeping_daily_payable_cap,
        housekeeping_cap_effective_from: bundle.settings.housekeeping_cap_effective_from,
        updated_by: caller.user.id,
        updated_at: nowIso,
      },
      { onConflict: 'id' }
    );

    if (settingsErr) {
      return NextResponse.json({ error: settingsErr.message }, { status: 500 });
    }

    // Resolve department_names from department_ids when IDs are supplied, and
    // enforce disjoint department ownership across profiles (non-standard profiles take precedence
    // if a direct API caller sends duplicates, preventing standard_12h from shadowing cultural_6h).
    const { data: allDepts } = await admin.from('departments').select('id, name');
    const deptNameById = new Map<string, string>();
    const deptIdByLowerName = new Map<string, string>();
    for (const d of allDepts || []) {
      deptNameById.set(d.id, d.name);
      deptIdByLowerName.set(String(d.name).trim().toLowerCase(), d.id);
    }

    const claimedDeptIds = new Set<string>();
    const claimedDeptNames = new Set<string>();
    const resolvedProfiles = bundle.profiles
      .filter((p) => Boolean(p.code))
      .map((p) => {
        let deptIds = p.department_ids || [];
        let deptNames = p.department_names || [];
        if (deptIds.length > 0) {
          deptNames = deptIds.map((id) => deptNameById.get(id) || '').filter(Boolean);
        } else if (deptNames.length > 0) {
          deptIds = deptNames
            .map((n) => deptIdByLowerName.get(n.toLowerCase()) || '')
            .filter(Boolean);
        }
        return { ...p, department_ids: deptIds, department_names: deptNames };
      });

    // Claim specialized profiles first (reverse display_order) so cultural_6h wins over standard_12h
    for (const p of [...resolvedProfiles].sort(
      (a, b) => Number(b.display_order ?? 1) - Number(a.display_order ?? 1)
    )) {
      const uniqueIds: string[] = [];
      const uniqueNames: string[] = [];
      for (const id of p.department_ids) {
        if (claimedDeptIds.has(id)) continue;
        claimedDeptIds.add(id);
        uniqueIds.push(id);
        const mappedName = deptNameById.get(id);
        if (mappedName) claimedDeptNames.add(mappedName.toLowerCase());
      }
      for (const n of p.department_names) {
        const lower = n.toLowerCase();
        if (claimedDeptNames.has(lower)) continue;
        claimedDeptNames.add(lower);
        uniqueNames.push(n);
      }
      p.department_ids = uniqueIds;
      p.department_names =
        uniqueIds.length > 0
          ? uniqueIds.map((id) => deptNameById.get(id) || '').filter(Boolean)
          : uniqueNames;
    }

    for (const p of resolvedProfiles) {
      const { error: profErr } = await admin.from('attendance_rule_profiles').upsert(
        {
          code: p.code,
          label: p.label,
          label_hi: p.label_hi || null,
          default_shift_start: p.default_shift_start.length === 5 ? `${p.default_shift_start}:00` : p.default_shift_start,
          default_shift_end: p.default_shift_end.length === 5 ? `${p.default_shift_end}:00` : p.default_shift_end,
          shift_hours: p.shift_hours,
          half_day_min_minutes: p.half_day_min_minutes,
          full_day_min_minutes: p.full_day_min_minutes,
          overtime_1_5p_min_minutes: p.overtime_1_5p_min_minutes,
          overtime_2p_min_minutes: p.overtime_2p_min_minutes,
          department_names: p.department_names,
          department_ids: p.department_ids,
          display_order: p.display_order ?? 1,
          updated_by: caller.user.id,
          updated_at: nowIso,
        },
        { onConflict: 'code' }
      );
      if (profErr) {
        return NextResponse.json({ error: profErr.message }, { status: 500 });
      }
    }

    const updatedBundle = await loadAttendancePolicyBundle(admin);
    return NextResponse.json({
      success: true,
      settings: updatedBundle.settings,
      profiles: updatedBundle.profiles,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'Failed to save attendance rules.' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const caller = await resolveFinanceCallerAuth(request);
    if (!caller) {
      return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
    }
    if (!caller.isAdmin) {
      return NextResponse.json(
        { error: 'Forbidden: strictly Admin role is required to recalculate attendance.' },
        { status: 403 }
      );
    }

    const body = await request.json().catch(() => null);
    const today = getTodayBusinessDate();
    const rawMonth = typeof body?.month === 'string' ? body.month.trim() : today.slice(0, 7);
    if (!isValidYearMonth(rawMonth)) {
      return NextResponse.json({ error: 'Valid month (YYYY-MM) is required.' }, { status: 400 });
    }

    // Hard historical guardrail: never recalculate pre-December 2026
    if (rawMonth < '2026-12') {
      return NextResponse.json(
        { error: 'Pre-December historical months are protected and cannot be recalculated.' },
        { status: 400 }
      );
    }

    const startDate = `${rawMonth}-01`;
    const endDate = `${rawMonth}-${String(getDaysInMonth(rawMonth)).padStart(2, '0')}`;
    const admin = createAdminClient();

    const { data: rpcRes, error: rpcErr } = await admin.rpc('fn_recalculate_punch_first_attendance', {
      p_from: startDate,
      p_to: endDate,
      p_reference_date: today,
      p_actor_id: caller.user.id,
    });

    if (rpcErr || !rpcRes?.success) {
      return NextResponse.json(
        { error: rpcErr?.message || 'Recalculation failed.' },
        { status: 500 }
      );
    }

    const salarySync = await syncMonthAttendanceToPeriods(admin, rawMonth);

    return NextResponse.json({
      success: true,
      month: rawMonth,
      recalculation: rpcRes,
      salarySync,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'Failed to recalculate attendance.' },
      { status: 500 }
    );
  }
}
