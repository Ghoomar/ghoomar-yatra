import { formatProperNoun } from '@/lib/text/title-case';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import type { Department, Team, EmployeeRole } from '@/lib/types/database';

export interface RoleOptionWithHierarchy extends EmployeeRole {
  departmentId: string;
  departmentName: string;
  teamName: string;
  hierarchySubLabel: string;
}

export interface UnmappedPetpoojaStaff {
  petpoojaEmpId: number;
  employeeName: string;
  department?: string;
  designation?: string;
  status?: string;
}

export interface UnmappedStaffResolution {
  employeeId: string;
  employeeName: string;
  petpoojaEmpId: number;
  mode: 'added' | 'linked';
}

export interface EmployeeModalPrefill {
  name: string;
  petpooja_emp_id: number;
  department_id?: string;
  team_id?: string;
  role_id?: string;
  designation?: string;
}

export function resolveHierarchyForRole(
  roleId: string | null | undefined,
  roles: readonly EmployeeRole[],
  teams: readonly Team[],
  departments: readonly Department[]
): {
  role: EmployeeRole | null;
  team: Team | null;
  department: Department | null;
  teamId: string;
  departmentId: string;
} {
  if (!roleId) {
    return { role: null, team: null, department: null, teamId: '', departmentId: '' };
  }
  const role = roles.find((r) => r.id === roleId) || null;
  if (!role) {
    return { role: null, team: null, department: null, teamId: '', departmentId: '' };
  }
  const team = teams.find((t) => t.id === role.team_id) || null;
  const department = team ? departments.find((d) => d.id === team.department_id) || null : null;
  return {
    role,
    team,
    department,
    teamId: team?.id || role.team_id || '',
    departmentId: department?.id || team?.department_id || '',
  };
}

export function resolveHierarchyForTeam(
  teamId: string | null | undefined,
  teams: readonly Team[],
  departments: readonly Department[]
): {
  team: Team | null;
  department: Department | null;
  departmentId: string;
} {
  if (!teamId) {
    return { team: null, department: null, departmentId: '' };
  }
  const team = teams.find((t) => t.id === teamId) || null;
  if (!team) {
    return { team: null, department: null, departmentId: '' };
  }
  const department = departments.find((d) => d.id === team.department_id) || null;
  return {
    team,
    department,
    departmentId: department?.id || team.department_id || '',
  };
}

export function buildEnrichedRoleOptions(
  roles: readonly EmployeeRole[],
  teams: readonly Team[],
  departments: readonly Department[],
  locale: 'en' | 'hi' = 'en',
  filters?: { departmentId?: string; teamId?: string; selectedRoleId?: string }
): RoleOptionWithHierarchy[] {
  const teamMap = new Map(teams.map((t) => [t.id, t]));
  const deptMap = new Map(departments.map((d) => [d.id, d]));

  return roles
    .filter((r) => {
      const isSelected = filters?.selectedRoleId && r.id === filters.selectedRoleId;
      if (!r.is_active && !isSelected) return false;
      if (filters?.teamId) return r.team_id === filters.teamId;
      if (filters?.departmentId) {
        const tm = teamMap.get(r.team_id);
        return tm?.department_id === filters.departmentId;
      }
      return true;
    })
    .map((r) => {
      const tm = teamMap.get(r.team_id);
      const dept = tm ? deptMap.get(tm.department_id) : undefined;
      const departmentName = dept ? getLocalizedMasterName(dept, locale) : '';
      const teamName = tm ? getLocalizedMasterName(tm, locale) : '';
      const hierarchySubLabel =
        departmentName && teamName
          ? `${departmentName} · ${teamName}`
          : departmentName || teamName;
      return {
        ...r,
        departmentId: dept?.id || tm?.department_id || '',
        departmentName,
        teamName,
        hierarchySubLabel,
      };
    });
}

function tokenizeLower(text: string | undefined | null): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function scoreTextMatch(queryRaw: string, candidateRaw: string): number {
  const q = queryRaw.trim().toLowerCase();
  const c = candidateRaw.trim().toLowerCase();
  if (!q || !c) return 0;
  if (q === c) return 100;
  if (c.includes(q) || q.includes(c)) return 70;
  const qTokens = tokenizeLower(q);
  const cTokens = new Set(tokenizeLower(c));
  if (qTokens.length === 0 || cTokens.size === 0) return 0;
  let hits = 0;
  for (const tok of qTokens) {
    if (tok.length >= 2 && cTokens.has(tok)) hits += 1;
  }
  if (hits === 0) return 0;
  return Math.round((hits / Math.max(qTokens.length, cTokens.size)) * 55);
}

/**
 * Infers best-matching Department, Team, and Operational Role from raw Petpooja Dept/Desig text,
 * normalizing name and designation with formatProperNoun.
 */
export function buildUnmappedEmployeePrefill(
  unmapped: UnmappedPetpoojaStaff,
  roles: readonly EmployeeRole[],
  teams: readonly Team[],
  departments: readonly Department[]
): EmployeeModalPrefill {
  const cleanName = formatProperNoun(unmapped.employeeName || '') || String(unmapped.employeeName || '').trim();
  const rawDept = String(unmapped.department || '').trim();
  const rawDesig = String(unmapped.designation || '').trim();
  const cleanDesig = rawDesig ? formatProperNoun(rawDesig) : '';

  const teamMap = new Map(teams.map((t) => [t.id, t]));
  const deptMap = new Map(departments.map((d) => [d.id, d]));

  // 1. Score active roles against designation + department hint
  let bestRole: EmployeeRole | null = null;
  let bestRoleScore = 0;

  for (const role of roles) {
    if (!role.is_active) continue;
    const tm = teamMap.get(role.team_id);
    const dept = tm ? deptMap.get(tm.department_id) : undefined;

    const desigScore = Math.max(
      scoreTextMatch(rawDesig, role.name),
      scoreTextMatch(rawDesig, role.name_hi || '')
    );
    const ctxScore = rawDept
      ? Math.max(
          scoreTextMatch(rawDept, tm?.name || ''),
          scoreTextMatch(rawDept, dept?.name || ''),
          scoreTextMatch(rawDept, role.name)
        )
      : 0;

    // Weight designation higher; use department/team context as bonus/tiebreaker for duplicate names (e.g. Chef)
    const total = desigScore > 0 ? desigScore * 2 + ctxScore : ctxScore >= 70 ? Math.round(ctxScore * 0.5) : 0;
    if (total > bestRoleScore) {
      bestRoleScore = total;
      bestRole = role;
    }
  }

  if (bestRole && bestRoleScore >= 50) {
    const hierarchy = resolveHierarchyForRole(bestRole.id, roles, teams, departments);
    return {
      name: cleanName,
      petpooja_emp_id: Number(unmapped.petpoojaEmpId),
      department_id: hierarchy.departmentId || undefined,
      team_id: hierarchy.teamId || undefined,
      role_id: bestRole.id,
      designation: cleanDesig || bestRole.name,
    };
  }

  // 2. Fallback: match Team or Department directly
  let bestTeam: Team | null = null;
  let bestTeamScore = 0;
  for (const tm of teams) {
    if (!tm.is_active) continue;
    const s = Math.max(
      scoreTextMatch(rawDept, tm.name),
      scoreTextMatch(rawDesig, tm.name)
    );
    if (s > bestTeamScore) {
      bestTeamScore = s;
      bestTeam = tm;
    }
  }
  if (bestTeam && bestTeamScore >= 40) {
    const h = resolveHierarchyForTeam(bestTeam.id, teams, departments);
    return {
      name: cleanName,
      petpooja_emp_id: Number(unmapped.petpoojaEmpId),
      department_id: h.departmentId || undefined,
      team_id: bestTeam.id,
      designation: cleanDesig || undefined,
    };
  }

  let bestDept: Department | null = null;
  let bestDeptScore = 0;
  for (const dept of departments) {
    if (!dept.is_active) continue;
    const s = Math.max(scoreTextMatch(rawDept, dept.name), scoreTextMatch(rawDesig, dept.name));
    if (s > bestDeptScore) {
      bestDeptScore = s;
      bestDept = dept;
    }
  }

  return {
    name: cleanName,
    petpooja_emp_id: Number(unmapped.petpoojaEmpId),
    department_id: bestDept && bestDeptScore >= 40 ? bestDept.id : undefined,
    designation: cleanDesig || undefined,
  };
}

export function resolveUnmappedProgress(
  unmappedList: readonly UnmappedPetpoojaStaff[],
  resolvedMap: Record<number, UnmappedStaffResolution>
): { resolvedCount: number; totalCount: number; allResolved: boolean; pendingCount: number } {
  const totalCount = unmappedList.length;
  let resolvedCount = 0;
  for (const u of unmappedList) {
    if (resolvedMap[u.petpoojaEmpId]) resolvedCount += 1;
  }
  return {
    resolvedCount,
    totalCount,
    allResolved: totalCount > 0 && resolvedCount === totalCount,
    pendingCount: Math.max(0, totalCount - resolvedCount),
  };
}
