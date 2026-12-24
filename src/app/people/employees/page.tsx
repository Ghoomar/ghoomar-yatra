'use client';

import React, { Suspense, useState, useEffect, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { formatINR } from '@/lib/utils';
import { EmployeeModal } from '@/components/people/EmployeeModal';
import { OrgHierarchyModal } from '@/components/admin/OrgHierarchyModal';
import { StaffLedgerDrawer } from '@/components/people/StaffLedgerDrawer';
import {
  Users,
  Plus,
  RefreshCw,
  Network,
  Edit2,
  AlertCircle,
  CheckCircle,
  BookOpen,
  Clock,
  ShieldAlert,
  AlertTriangle,
} from 'lucide-react';
import { EmploymentStatus } from '@/lib/types/database';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { handleInteractiveRowKeyDown } from '@/hooks/useListKeyboardNav';

interface EmployeeRow {
  id: string;
  petpooja_emp_id?: number | null;
  employee_code?: string | null;
  name: string;
  name_hi?: string | null;
  phone?: string | null;
  email?: string | null;
  gender?: string | null;
  date_of_birth?: string | null;
  permanent_address?: string | null;
  department_id?: string | null;
  team_id?: string | null;
  role_id?: string | null;
  designation?: string | null;
  employment_type?: string | null;
  assigned_shift_id?: string | null;
  assigned_shift?: { id: string; name: string; name_hi?: string | null; start_time: string; end_time: string } | null;
  department?: { id?: string; name: string; name_hi?: string | null } | null;
  team?: { id?: string; name: string; name_hi?: string | null } | null;
  role?: { id?: string; name: string; name_hi?: string | null } | null;
  department_name?: string;
  team_name?: string;
  role_name?: string;
  joining_date: string;
  leaving_date?: string | null;
  employment_status: EmploymentStatus;
  monthly_salary: number;
  allotted_weekly_off?: number | null;
  contractor_name?: string | null;
  bank_details?: any;
  is_attendance_exempt?: boolean;
  is_contractor_aggregate?: boolean;
  total_balance?: number;
  pending_clearance?: boolean;
  emergency_contact_name?: string | null;
  emergency_mobile?: string | null;
  emergency_contact_relation?: string | null;
  emergency_contact_address?: string | null;
  reference_name?: string | null;
  reference_number?: string | null;
  aadhaar_uploaded?: boolean;
  photo_uploaded?: boolean;
  pan_uploaded?: boolean;
  fingerprint_added?: boolean;
}

const ALL_STATUSES: EmploymentStatus[] = [
  'Active',
  'Inactive',
  'Left',
  'On Leave',
  'Resigned',
  'Terminated',
];

export default function EmployeesPage() {
  return (
    <Suspense fallback={null}>
      <EmployeesPageContent />
    </Suspense>
  );
}

function EmployeesPageContent() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [teams, setTeams] = useState<any[]>([]);
  const [roles, setRoles] = useState<any[]>([]);
  const [shifts, setShifts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [selectedDept, setSelectedDept] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | EmploymentStatus>('ALL');
  const [pendingClearanceOnly, setPendingClearanceOnly] = useState(false);

  // Modals
  const [employeeModalOpen, setEmployeeModalOpen] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<any | null>(null);
  const [orgHierarchyModalOpen, setOrgHierarchyModalOpen] = useState(false);
  const [drawerEmpId, setDrawerEmpId] = useState<string | null>(null);

  const actionParam = searchParams.get('action');
  useEffect(() => {
    if (actionParam === 'new' && !loading) {
      setEditingEmployee(null);
      setEmployeeModalOpen(true);
      const params = new URLSearchParams(window.location.search);
      params.delete('action');
      const qs = params.toString();
      router.replace(qs ? `/people/employees?${qs}` : '/people/employees', { scroll: false });
    }
  }, [actionParam, loading, router]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/people/employees', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || data.message || 'Failed to load employees');
      }

      setDepartments(data.departments || []);
      setTeams(data.teams || []);
      setRoles(data.roles || []);
      setShifts(data.shifts || []);
      setEmployees(
        (data.employees || []).map((e: any) => ({
          ...e,
          department_name: getLocalizedMasterName(e.department, locale),
          team_name: getLocalizedMasterName(e.team, locale),
          role_name: getLocalizedMasterName(e.role, locale),
        }))
      );
    } catch (err: any) {
      console.error('Error loading employees:', err);
      setMessage({ type: 'error', text: t('people.employees.loadFailed', { error: err.message || '' }) });
    } finally {
      setLoading(false);
    }
  }, [locale, t]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleUpdateStatus = async (employeeId: string, nextStatus: EmploymentStatus) => {
    setUpdatingId(employeeId);
    try {
      const res = await fetch('/api/people/employees', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: employeeId,
          employment_status: nextStatus,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || data.message || 'Failed to update status');
      }

      const statusLabel = t(`people.employees.statuses.${nextStatus}`);
      setMessage({
        type: 'success',
        text: t('people.employees.statusUpdated', { status: statusLabel }),
      });
      await loadData();
    } catch (err: any) {
      setMessage({
        type: 'error',
        text: t('people.employees.updateStatusFailed', { error: err.message || '' }),
      });
    } finally {
      setUpdatingId(null);
    }
  };

  const filteredEmployees = employees.filter((e) => {
    const matchesDept = selectedDept === 'ALL' || e.department_id === selectedDept;
    const matchesStatus = statusFilter === 'ALL' || e.employment_status === statusFilter;
    const isPendingClearance =
      Boolean(e.pending_clearance) ||
      (e.employment_status !== 'Active' && Number(e.total_balance || 0) > 0);
    const matchesClearance = !pendingClearanceOnly || isPendingClearance;
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      e.name?.toLowerCase().includes(q) ||
      e.name_hi?.toLowerCase().includes(q) ||
      e.employee_code?.toLowerCase().includes(q) ||
      e.phone?.includes(q) ||
      (e.petpooja_emp_id !== null && e.petpooja_emp_id !== undefined && String(e.petpooja_emp_id).includes(q)) ||
      e.designation?.toLowerCase().includes(q);
    return matchesDept && matchesStatus && matchesClearance && matchesSearch;
  });

  const activeEmployees = employees.filter((e) => e.employment_status === 'Active');
  const inactiveEmployees = employees.filter((e) => e.employment_status !== 'Active');
  const pendingClearanceStaff = employees.filter(
    (e) =>
      Boolean(e.pending_clearance) ||
      (e.employment_status !== 'Active' && Number(e.total_balance || 0) > 0)
  );
  const totalMonthlyPayroll = activeEmployees
    .filter((e) => !e.is_attendance_exempt)
    .reduce((sum, e) => sum + (Number(e.monthly_salary) || 0), 0);

  return (
    <div className="space-y-6 max-w-full overflow-hidden">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-stone-900 flex items-center gap-2">
            <Users className="h-6 w-6 text-amber-600 shrink-0" />
            <span>{t('people.employees.title')}</span>
          </h1>
          <p className="text-xs text-stone-500 mt-0.5">{t('people.employees.subtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setEditingEmployee(null);
              setEmployeeModalOpen(true);
            }}
            className="gap-1.5 bg-amber-600 hover:bg-amber-700 text-white"
          >
            <Plus className="h-4 w-4" /> {t('people.employees.addEmployee')}
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setOrgHierarchyModalOpen(true)}
            className="gap-1.5"
          >
            <Network className="h-4 w-4 text-stone-500" /> {t('people.employees.orgHierarchy')}
          </Button>

          <Button variant="outline" size="sm" onClick={loadData} title={t('people.employees.refresh')}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {message && (
        <div
          role="status"
          aria-live="polite"
          className={`p-3 rounded-lg text-xs font-medium flex items-center gap-2 ${
            message.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
              : 'bg-rose-50 text-rose-800 border border-rose-200'
          }`}
        >
          {message.type === 'success' ? (
            <CheckCircle className="h-4 w-4 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0" />
          )}
          <span>{message.text}</span>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="pb-1">
            <CardDescription>{t('people.employees.kpi.employees')}</CardDescription>
            <div className="text-2xl font-bold text-stone-900 mt-1">
              {activeEmployees.length}{' '}
              {inactiveEmployees.length > 0 && (
                <span className="text-xs font-normal text-stone-400">
                  {t('people.employees.kpi.inactive', { count: inactiveEmployees.length })}
                </span>
              )}
            </div>
          </CardHeader>
          <CardContent className="pt-0 text-[11px] text-stone-500">
            {t('people.employees.kpi.departmentsRoles', {
              departments: departments.length,
              roles: roles.length,
            })}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>{t('people.employees.kpi.payroll')}</CardDescription>
            <div className="text-2xl font-bold text-amber-600 mt-1">
              {formatINR(totalMonthlyPayroll)}
            </div>
          </CardHeader>
          <CardContent className="pt-0 text-[11px] text-stone-500">
            {t('people.employees.kpi.dailyCost', { cost: formatINR(totalMonthlyPayroll / 30) })}
          </CardContent>
        </Card>

        <Card className={pendingClearanceStaff.length > 0 ? 'border-rose-200 bg-rose-50/40' : ''}>
          <CardHeader className="pb-1">
            <CardDescription className={pendingClearanceStaff.length > 0 ? 'text-rose-700 font-semibold' : ''}>
              {t('people.employees.kpi.pendingClearance')}
            </CardDescription>
            <div className={`text-2xl font-bold mt-1 ${pendingClearanceStaff.length > 0 ? 'text-rose-700' : 'text-stone-900'}`}>
              {pendingClearanceStaff.length}
            </div>
          </CardHeader>
          <CardContent className="pt-0 text-[11px] text-stone-500">
            {t('people.employees.kpi.pendingClearanceDesc', { count: pendingClearanceStaff.length })}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-1">
            <CardDescription>{t('people.employees.kpi.hierarchy')}</CardDescription>
            <div className="text-base font-semibold text-stone-800 mt-1">
              {t('people.employees.kpi.hierarchyFlow')}
            </div>
          </CardHeader>
          <CardContent className="pt-0 text-[11px] text-stone-500">
            {t('people.employees.kpi.hierarchyDesc')}
          </CardContent>
        </Card>
      </div>

      {/* Filter and Search Bar */}
      <div className="flex flex-col gap-3 bg-white p-3 border border-stone-200 rounded-xl text-xs shadow-xs">
        <div className="flex items-center gap-2 w-full overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setSelectedDept('ALL')}
            className={`px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer shrink-0 ${
              selectedDept === 'ALL'
                ? 'bg-amber-600 text-white shadow-xs'
                : 'bg-stone-100 text-stone-700 hover:bg-stone-200'
            }`}
          >
            {t('people.employees.allDepartments')}
          </button>
          {departments.map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => setSelectedDept(d.id)}
              className={`px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer shrink-0 ${
                selectedDept === d.id
                  ? 'bg-amber-600 text-white shadow-xs'
                  : 'bg-stone-100 text-stone-700 hover:bg-stone-200'
              }`}
            >
              {getLocalizedMasterName(d, locale)}
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 w-full">
          {/* Status Filter */}
          <div className="flex items-center gap-1 bg-stone-100 p-0.5 rounded-lg border border-stone-200 overflow-x-auto max-w-full scrollbar-none">
            {(['ALL', ...ALL_STATUSES] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-white text-stone-900 shadow-xs'
                    : 'text-stone-500 hover:text-stone-800'
                }`}
              >
                {st === 'ALL'
                  ? t('people.employees.allStatuses')
                  : t(`people.employees.statuses.${st}`)}
              </button>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <button
              type="button"
              onClick={() => setPendingClearanceOnly(!pendingClearanceOnly)}
              className={`px-3 py-1.5 rounded-lg font-semibold border transition-colors cursor-pointer whitespace-nowrap flex items-center justify-center gap-1.5 ${
                pendingClearanceOnly
                  ? 'bg-rose-100 border-rose-300 text-rose-800'
                  : 'bg-white border-stone-200 text-stone-600 hover:bg-stone-50'
              }`}
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              {t('people.employees.pendingClearanceOnly')}
            </button>

            <input
              type="search"
              role="searchbox"
              name="yatra-filter-query"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              data-lpignore="true"
              data-1p-ignore="true"
              data-bwignore="true"
              data-form-type="other"
              placeholder={t('people.employees.searchPlaceholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full sm:w-56 rounded-lg border border-stone-300 p-2 text-stone-900 text-xs focus:outline-none focus:border-amber-500"
            />
          </div>
        </div>
      </div>

      {/* Employees Table */}
      <Card>
        <CardHeader>
          <CardTitle>{t('people.employees.staffCount', { count: filteredEmployees.length })}</CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          {loading ? (
            <div className="py-12 text-center text-stone-400 text-xs flex items-center justify-center gap-2">
              <RefreshCw className="h-4 w-4 animate-spin text-amber-600" /> {t('people.employees.loading')}
            </div>
          ) : filteredEmployees.length === 0 ? (
            <div className="py-12 text-center text-stone-400 text-xs">
              {t('people.employees.noEmployeesFound')}
            </div>
          ) : (
            <div
              tabIndex={0}
              role="region"
              aria-label={t('people.employees.title')}
              className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 rounded-lg"
            >
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-stone-200 text-stone-500 font-semibold bg-stone-50/50">
                    <th scope="col" className="py-2.5 px-3">{t('people.employees.table.code')}</th>
                    <th scope="col" className="py-2.5 px-3">{t('people.employees.table.petpoojaId')}</th>
                    <th scope="col" className="py-2.5 px-3">{t('people.employees.table.name')}</th>
                    <th scope="col" className="py-2.5 px-3">{t('people.employees.table.department')}</th>
                    <th scope="col" className="py-2.5 px-3">{t('people.employees.table.shift')}</th>
                    <th scope="col" className="py-2.5 px-3">{t('people.employees.table.phone')}</th>
                    <th scope="col" className="py-2.5 px-3 text-right">{t('people.employees.table.salary')}</th>
                    <th scope="col" className="py-2.5 px-3 text-center">{t('people.employees.table.clearance')}</th>
                    <th scope="col" className="py-2.5 px-3 text-center">{t('people.employees.table.status')}</th>
                    <th scope="col" className="py-2.5 px-3 text-right">{t('people.employees.table.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {filteredEmployees.map((e) => {
                    const isActive = e.employment_status === 'Active';
                    const balance = Number(e.total_balance || 0);
                    const isPendingClearance =
                      Boolean(e.pending_clearance) || (!isActive && balance > 0);
                    const shiftObj =
                      e.assigned_shift ||
                      shifts.find((sh) => sh.id === e.assigned_shift_id) ||
                      null;

                    return (
                      <tr
                        key={e.id}
                        data-kbd-row="true"
                        tabIndex={0}
                        onKeyDown={(ev) => handleInteractiveRowKeyDown(ev, () => setDrawerEmpId(e.id))}
                        className={`hover:bg-stone-50/80 transition-colors ${
                          !isActive ? 'bg-stone-50/40' : ''
                        }`}
                      >
                        <td className="py-3 px-3 font-mono text-stone-500 font-medium whitespace-nowrap">
                          {e.employee_code || '—'}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {e.petpooja_emp_id ? (
                            <div
                              className="flex items-center gap-1.5"
                              title={`${t('people.modal.petpoojaId')}: ${e.petpooja_emp_id}`}
                            >
                              <span className="font-mono text-xs font-bold text-stone-900 bg-stone-100 px-2 py-0.5 rounded border border-stone-200">
                                #{e.petpooja_emp_id}
                              </span>
                              <span
                                className="h-2 w-2 rounded-full bg-emerald-500"
                                title={t('people.employees.connected')}
                              />
                            </div>
                          ) : (
                            <span className="text-[10px] text-stone-400 bg-stone-50 px-2 py-0.5 rounded border border-stone-200">
                              {t('people.employees.notConnected')}
                            </span>
                          )}
                        </td>
                        <td
                          className="py-3 px-3 font-medium text-stone-900 cursor-pointer hover:text-amber-700"
                          onClick={() => setDrawerEmpId(e.id)}
                          title={t('people.employees.viewStaffLedger')}
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="hover:underline font-semibold">{getLocalizedMasterName(e, locale)}</span>
                            {e.is_attendance_exempt && (
                              <Badge
                                variant="outline"
                                className="text-[10px] py-0 px-1.5 bg-amber-50 text-amber-800 border-amber-200"
                              >
                                <ShieldAlert className="h-2.5 w-2.5 mr-0.5" />
                                {t('people.employees.exemptBadge')}
                              </Badge>
                            )}
                            {isPendingClearance && (
                              <Badge
                                variant="danger"
                                className="text-[10px] py-0 px-1.5 bg-rose-100 text-rose-800 border border-rose-300 font-bold"
                              >
                                {t('people.employees.pendingClearance')}
                              </Badge>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                            {e.designation && (
                              <span className="text-[11px] text-stone-500">{e.designation}</span>
                            )}
                            {e.contractor_name && (
                              <span className="text-[10px] text-purple-700 bg-purple-50 border border-purple-200 px-1.5 py-0.2 rounded font-normal">
                                {t('people.employees.contractor', { name: e.contractor_name })}
                              </span>
                            )}
                            {!isActive && e.leaving_date && (
                              <span className="text-[10px] text-stone-500 font-mono">
                                {t('people.employees.lastWorkingDate', { date: e.leaving_date })}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-stone-700">
                          <div>{e.department_name || t('people.employees.unassigned')}</div>
                          <div className="text-[11px] text-stone-400">
                            {e.role_name || t('people.employees.staff')}
                            {e.team_name ? ` • ${e.team_name}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {shiftObj ? (
                            <div className="text-[11px]">
                              <span className="font-medium text-stone-800 flex items-center gap-1">
                                <Clock className="h-3 w-3 text-amber-600 shrink-0" />
                                {getLocalizedMasterName(shiftObj, locale)}
                              </span>
                              <span className="text-[10px] text-stone-400 font-mono">
                                {String(shiftObj.start_time).slice(0, 5)}–{String(shiftObj.end_time).slice(0, 5)}
                              </span>
                            </div>
                          ) : (
                            <span className="text-[11px] text-stone-400">{t('people.employees.noShift')}</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-stone-600 whitespace-nowrap">{e.phone || '—'}</td>
                        <td className="py-3 px-3 text-right font-medium text-stone-900 whitespace-nowrap">
                          <div>{formatINR(Number(e.monthly_salary))}</div>
                          <span className="text-[10px] text-stone-400 font-normal">
                            {t('people.employees.weeklyOff', { count: e.allotted_weekly_off ?? 4 })}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          {isPendingClearance ? (
                            <div className="inline-flex flex-col items-center">
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300">
                                {t('people.employees.pendingClearance')}
                              </span>
                              <span className="text-[11px] font-bold text-rose-700 mt-0.5">
                                {t('people.employees.balanceAmount', { amount: formatINR(balance) })}
                              </span>
                            </div>
                          ) : balance > 0 ? (
                            <span className="text-[11px] font-semibold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                              {t('people.employees.balanceAmount', { amount: formatINR(balance) })}
                            </span>
                          ) : balance < 0 ? (
                            <span className="text-[11px] font-semibold text-sky-800 bg-sky-50 px-2 py-0.5 rounded border border-sky-200">
                              {t('people.employees.advanceBadge', { amount: formatINR(Math.abs(balance)) })}
                            </span>
                          ) : (
                            <span className="text-[11px] text-stone-400">—</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-center">
                          <SearchableSelect
                            value={e.employment_status}
                            disabled={updatingId === e.id}
                            onChange={(val) => handleUpdateStatus(e.id, val as EmploymentStatus)}
                            searchable={false}
                            size="xs"
                            className="w-auto inline-block"
                            aria-label={`${e.name}: ${t('people.employees.changeStatus')}`}
                            title={t('people.employees.changeStatus')}
                            triggerClassName={`rounded-full font-semibold px-2.5 min-h-[34px] sm:min-h-[26px] ${
                              e.employment_status === 'Active'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                                : e.employment_status === 'On Leave'
                                ? 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                                : e.employment_status === 'Inactive' ||
                                  e.employment_status === 'Left' ||
                                  e.employment_status === 'Resigned'
                                ? 'bg-stone-100 text-stone-700 border-stone-300 hover:bg-stone-200'
                                : 'bg-rose-50 text-rose-800 border-rose-300 hover:bg-rose-100'
                            }`}
                            options={ALL_STATUSES.map((st) => ({
                              value: st,
                              label: t(`people.employees.statuses.${st}`),
                            }))}
                          />
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setDrawerEmpId(e.id)}
                              className="h-7 px-2 text-stone-700 hover:text-amber-700 gap-1 text-xs"
                              title={t('people.drawer.title')}
                            >
                              <BookOpen className="h-3.5 w-3.5" /> {t('people.employees.table.viewLedger')}
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setEditingEmployee(e);
                                setEmployeeModalOpen(true);
                              }}
                              className="h-7 px-2 text-stone-600 hover:text-stone-900 gap-1 text-xs"
                              title={t('people.employees.table.edit')}
                            >
                              <Edit2 className="h-3.5 w-3.5" /> {t('people.employees.table.edit')}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Employee Modal (Add & Edit) */}
      <EmployeeModal
        isOpen={employeeModalOpen}
        onClose={() => {
          setEmployeeModalOpen(false);
          setEditingEmployee(null);
        }}
        employee={editingEmployee}
        departments={departments}
        teams={teams}
        roles={roles}
        shifts={shifts}
        onSaved={() => {
          setEmployeeModalOpen(false);
          setEditingEmployee(null);
          loadData();
        }}
      />

      {/* Org Hierarchy Modal */}
      <OrgHierarchyModal
        isOpen={orgHierarchyModalOpen}
        onClose={() => setOrgHierarchyModalOpen(false)}
        onUpdated={loadData}
      />

      {/* Staff Ledger Drawer */}
      <StaffLedgerDrawer
        isOpen={Boolean(drawerEmpId)}
        employeeId={drawerEmpId}
        onClose={() => setDrawerEmpId(null)}
        onUpdated={loadData}
      />
    </div>
  );
}
