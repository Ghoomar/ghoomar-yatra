'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import {
  X,
  Clock,
  Plus,
  Edit2,
  CheckCircle2,
  AlertCircle,
  Users,
  RefreshCw,
  Info,
  Moon,
  SlidersHorizontal,
  ShieldCheck,
} from 'lucide-react';
import {
  formatMinutesCompact,
  getEffectiveThresholds,
  type AttendancePolicySettings,
  type AttendanceRuleProfile,
} from '@/lib/attendance/payable-rules';
import { getTodayBusinessDate } from '@/lib/utils';

export interface ShiftItem {
  id: string;
  name: string;
  name_hi?: string | null;
  start_time: string;
  end_time: string;
  crosses_midnight: boolean;
  grace_minutes: number;
  is_active: boolean;
}

interface EmployeeSimple {
  id: string;
  name: string;
  petpooja_emp_id?: number | null;
  employee_code?: string | null;
  employment_status: string;
  is_attendance_exempt?: boolean;
  assigned_shift_id?: string | null;
  department?: { name: string; name_hi?: string | null } | null;
}

interface ShiftConfigDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onUpdated?: () => void;
  activeMonth?: string;
}

interface DepartmentOption {
  id: string;
  name: string;
  name_hi?: string | null;
}

export function ShiftConfigDrawer({ isOpen, onClose, onUpdated, activeMonth }: ShiftConfigDrawerProps) {
  const { t, locale } = useI18n();
  const [activeTab, setActiveTab] = useState<'manage' | 'assign' | 'rules'>('manage');
  const effectiveMonth = activeMonth || getTodayBusinessDate().slice(0, 7);

  useModalKeyboard(isOpen, onClose);

  const [shifts, setShifts] = useState<ShiftItem[]>([]);
  const [employees, setEmployees] = useState<EmployeeSimple[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Shift form state
  const [editingShiftId, setEditingShiftId] = useState<string | null>(null);
  const [shiftName, setShiftName] = useState('');
  const [shiftNameHi, setShiftNameHi] = useState('');
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('18:00');
  const [graceMinutes, setGraceMinutes] = useState<number>(15);
  const [crossesMidnight, setCrossesMidnight] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [savingShift, setSavingShift] = useState(false);

  // Bulk assignment state
  const [targetShiftId, setTargetShiftId] = useState<string>('');
  const [staffSearch, setStaffSearch] = useState('');
  const [selectedEmpIds, setSelectedEmpIds] = useState<string[]>([]);
  const [assigning, setAssigning] = useState(false);

  // Payable-day rules state
  const [rulesSettings, setRulesSettings] = useState<AttendancePolicySettings | null>(null);
  const [hkCapDraft, setHkCapDraft] = useState<string>('8');
  const [ruleProfiles, setRuleProfiles] = useState<AttendanceRuleProfile[]>([]);
  const [departments, setDepartments] = useState<DepartmentOption[]>([]);
  const [isAdminUser, setIsAdminUser] = useState<boolean>(false);
  const [savingRules, setSavingRules] = useState<boolean>(false);
  const [recalculating, setRecalculating] = useState<boolean>(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [shRes, empRes, rulesRes] = await Promise.all([
        fetch('/api/people/shifts', { cache: 'no-store' }),
        fetch('/api/people/employees', { cache: 'no-store' }),
        fetch('/api/people/attendance/rules', { cache: 'no-store' }),
      ]);
      const shData = await shRes.json();
      const empData = await empRes.json();
      const rulesData = rulesRes.ok ? await rulesRes.json().catch(() => null) : null;

      if (!shRes.ok) throw new Error(shData.error || 'Failed to load shifts');
      if (!empRes.ok) throw new Error(empData.error || 'Failed to load employees');

      const loadedShifts: ShiftItem[] = Array.isArray(shData.shifts) ? shData.shifts : [];
      setShifts(loadedShifts);
      setIsAdminUser(Boolean(shData.isAdmin));
      if (!targetShiftId && loadedShifts.length > 0) {
        const firstActive = loadedShifts.find((s) => s.is_active) || loadedShifts[0];
        if (firstActive) setTargetShiftId(firstActive.id);
      }

      const loadedEmps: EmployeeSimple[] = Array.isArray(empData.employees)
        ? empData.employees.filter((e: EmployeeSimple) => !e.is_attendance_exempt && e.employment_status === 'Active')
        : [];
      setEmployees(loadedEmps);

      if (rulesData && rulesData.settings && Array.isArray(rulesData.profiles)) {
        setRulesSettings(rulesData.settings);
        setHkCapDraft(String(rulesData.settings.housekeeping_daily_payable_cap ?? 8));
        setRuleProfiles(rulesData.profiles);
        setDepartments(Array.isArray(rulesData.departments) ? rulesData.departments : []);
        if (typeof rulesData.isAdmin === 'boolean') setIsAdminUser(rulesData.isAdmin);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      setMessage({
        type: 'error',
        text: t('people.attendance.shiftDrawer.loadFailed', { error: msg }),
      });
    } finally {
      setLoading(false);
    }
  }, [t, targetShiftId]);

  useEffect(() => {
    if (!isOpen) return;
    const timer = setTimeout(() => {
      setMessage(null);
      loadData();
    }, 0);
    return () => clearTimeout(timer);
  }, [isOpen, loadData]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const resetShiftForm = () => {
    setEditingShiftId(null);
    setShiftName('');
    setShiftNameHi('');
    setStartTime('09:00');
    setEndTime('18:00');
    setGraceMinutes(15);
    setCrossesMidnight(false);
    setIsActive(true);
  };

  const startEditShift = (sh: ShiftItem) => {
    setEditingShiftId(sh.id);
    setShiftName(sh.name);
    setShiftNameHi(sh.name_hi || '');
    setStartTime(String(sh.start_time).slice(0, 5));
    setEndTime(String(sh.end_time).slice(0, 5));
    setGraceMinutes(Number(sh.grace_minutes) || 0);
    setCrossesMidnight(Boolean(sh.crosses_midnight));
    setIsActive(sh.is_active !== false);
  };

  const handleSaveShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shiftName.trim() || !startTime || !endTime) {
      setMessage({ type: 'error', text: t('people.attendance.shiftDrawer.nameTimeRequired') });
      return;
    }

    setSavingShift(true);
    setMessage(null);
    try {
      const payload = {
        ...(editingShiftId ? { id: editingShiftId } : {}),
        name: shiftName.trim(),
        name_hi: shiftNameHi.trim() || null,
        start_time: startTime.length === 5 ? `${startTime}:00` : startTime,
        end_time: endTime.length === 5 ? `${endTime}:00` : endTime,
        grace_minutes: Math.max(0, Number(graceMinutes) || 0),
        crosses_midnight: crossesMidnight,
        is_active: isActive,
      };

      const res = await fetch('/api/people/shifts', {
        method: editingShiftId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Failed to save shift');

      setMessage({ type: 'success', text: t('people.attendance.shiftDrawer.savedSuccess') });
      resetShiftForm();
      await loadData();
      onUpdated?.();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      setMessage({
        type: 'error',
        text: t('people.attendance.shiftDrawer.saveFailed', { error: msg }),
      });
    } finally {
      setSavingShift(false);
    }
  };

  const filteredEmployees = employees.filter((emp) => {
    const q = staffSearch.trim().toLowerCase();
    if (!q) return true;
    const deptName = getLocalizedMasterName(emp.department, locale).toLowerCase();
    return (
      emp.name.toLowerCase().includes(q) ||
      deptName.includes(q) ||
      (emp.petpooja_emp_id && String(emp.petpooja_emp_id).includes(q)) ||
      (emp.employee_code && emp.employee_code.toLowerCase().includes(q))
    );
  });

  const toggleSelectEmp = (empId: string) => {
    setSelectedEmpIds((prev) =>
      prev.includes(empId) ? prev.filter((id) => id !== empId) : [...prev, empId]
    );
  };

  const handleAssignShift = async () => {
    if (selectedEmpIds.length === 0) return;
    setAssigning(true);
    setMessage(null);
    try {
      const res = await fetch('/api/people/shifts', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'assign',
          shift_id: targetShiftId || null,
          employee_ids: selectedEmpIds,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Failed to assign shift');

      setMessage({
        type: 'success',
        text: t('people.attendance.shiftDrawer.assignSuccess', { count: selectedEmpIds.length }),
      });
      setSelectedEmpIds([]);
      await loadData();
      onUpdated?.();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      setMessage({
        type: 'error',
        text: t('people.attendance.shiftDrawer.assignFailed', { error: msg }),
      });
    } finally {
      setAssigning(false);
    }
  };

  const updateProfileField = (
    code: string,
    field: 'half_day_min_minutes' | 'full_day_min_minutes' | 'overtime_1_5p_min_minutes' | 'overtime_2p_min_minutes',
    hoursValue: string
  ) => {
    const parsed = parseFloat(hoursValue);
    const mins = Number.isFinite(parsed) ? Math.max(0, Math.round(parsed * 60)) : 0;
    setRuleProfiles((prev) =>
      prev.map((p) => (p.code === code ? { ...p, [field]: mins } : p))
    );
  };

  const toggleDeptForProfile = (targetCode: string, dept: DepartmentOption) => {
    setRuleProfiles((prev) =>
      prev.map((p) => {
        const names = (p.department_names || []).filter(
          (n) => n.toLowerCase() !== dept.name.toLowerCase()
        );
        const ids = (p.department_ids || []).filter((id) => id !== dept.id);
        if (p.code === targetCode) {
          return {
            ...p,
            department_names: [...names, dept.name].sort(),
            department_ids: [...ids, dept.id],
          };
        }
        return { ...p, department_names: names, department_ids: ids };
      })
    );
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rulesSettings || !isAdminUser) return;
    const parsedCap = parseFloat(hkCapDraft);
    const nextSettings: AttendancePolicySettings = {
      ...rulesSettings,
      housekeeping_daily_payable_cap: Number.isFinite(parsedCap) ? parsedCap : NaN,
    };
    setSavingRules(true);
    setMessage(null);
    try {
      const res = await fetch('/api/people/attendance/rules', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: nextSettings,
          profiles: ruleProfiles,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save rules');
      if (data.settings) {
        setRulesSettings(data.settings);
        setHkCapDraft(String(data.settings.housekeeping_daily_payable_cap ?? 8));
      }
      if (Array.isArray(data.profiles)) setRuleProfiles(data.profiles);
      setMessage({ type: 'success', text: t('people.attendance.shiftDrawer.rules.savedRules') });
      onUpdated?.();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      setMessage({
        type: 'error',
        text: t('people.attendance.shiftDrawer.rules.saveRulesFailed', { error: msg }),
      });
    } finally {
      setSavingRules(false);
    }
  };

  const handleRecalculateMonth = async () => {
    if (!isAdminUser) return;
    setRecalculating(true);
    setMessage(null);
    try {
      const res = await fetch('/api/people/attendance/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month: effectiveMonth }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Recalculation failed');
      const r = data.recalculation || {};
      setMessage({
        type: 'success',
        text: t('people.attendance.shiftDrawer.rules.recalcSuccess', {
          month: effectiveMonth,
          updated: r.updated_count ?? 0,
          inserted: r.inserted_count ?? 0,
          skipped: r.skipped_override_count ?? 0,
        }),
      });
      onUpdated?.();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      setMessage({
        type: 'error',
        text: t('people.attendance.shiftDrawer.rules.recalcFailed', { error: msg }),
      });
    } finally {
      setRecalculating(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shift-drawer-title"
    >
      <div className="w-full max-w-xl bg-white h-full flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="p-4 border-b border-stone-200 bg-stone-50 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-lg bg-amber-100 text-amber-800 shrink-0">
              <Clock className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 id="shift-drawer-title" className="text-base font-bold text-stone-900 truncate">
                {t('people.attendance.shiftDrawer.title')}
              </h2>
              <p className="text-[11px] text-stone-500">
                {t('people.attendance.shiftDrawer.subtitle')}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={loadData}
              title={t('people.attendance.refresh')}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </Button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('people.attendance.close')}
              className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200/60"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div
          role="tablist"
          aria-label={t('people.attendance.shiftDrawer.title')}
          className="flex border-b border-stone-200 bg-white px-4 overflow-x-auto scrollbar-none"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'manage'}
            onClick={() => setActiveTab('manage')}
            className={`py-3 px-3 text-xs font-bold border-b-2 flex items-center gap-1.5 whitespace-nowrap cursor-pointer shrink-0 ${
              activeTab === 'manage'
                ? 'border-amber-600 text-amber-800'
                : 'border-transparent text-stone-500 hover:text-stone-700'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            {t('people.attendance.shiftDrawer.manageTab', { count: shifts.length })}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'assign'}
            onClick={() => setActiveTab('assign')}
            className={`py-3 px-3 text-xs font-bold border-b-2 flex items-center gap-1.5 whitespace-nowrap cursor-pointer shrink-0 ${
              activeTab === 'assign'
                ? 'border-amber-600 text-amber-800'
                : 'border-transparent text-stone-500 hover:text-stone-700'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            {t('people.attendance.shiftDrawer.assignTab')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'rules'}
            onClick={() => setActiveTab('rules')}
            className={`py-3 px-3 text-xs font-bold border-b-2 flex items-center gap-1.5 whitespace-nowrap cursor-pointer shrink-0 ${
              activeTab === 'rules'
                ? 'border-amber-600 text-amber-800'
                : 'border-transparent text-stone-500 hover:text-stone-700'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            {t('people.attendance.shiftDrawer.rulesTab')}
          </button>
        </div>

        {/* Status Banner */}
        {message && (
          <div
            role="status"
            aria-live="polite"
            className={`mx-4 mt-3 p-2.5 rounded-lg text-xs font-medium flex items-center gap-2 ${
              message.type === 'success'
                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                : 'bg-rose-50 text-rose-800 border border-rose-200'
            }`}
          >
            {message.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
            )}
            <span>{message.text}</span>
          </div>
        )}

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-4 text-xs">
          {/* Zero Pay Impact Notice */}
          <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3 text-[11px] text-sky-900 flex items-start gap-2">
            <Info className="h-4 w-4 text-sky-600 shrink-0 mt-0.5" />
            <span>{t('people.attendance.shiftDrawer.monitoringOnlyNote')}</span>
          </div>

          {activeTab === 'manage' && (
            <div className="space-y-4">
              {/* Create / Edit Shift Form */}
              <form
                onSubmit={handleSaveShift}
                className="rounded-xl border border-stone-200 bg-stone-50/60 p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-stone-900 flex items-center gap-1.5">
                    <Plus className="h-3.5 w-3.5 text-amber-600" />
                    {editingShiftId
                      ? t('people.attendance.shiftDrawer.editShift', { name: shiftName })
                      : t('people.attendance.shiftDrawer.createShift')}
                  </h3>
                  {editingShiftId && (
                    <button
                      type="button"
                      onClick={resetShiftForm}
                      className="text-[11px] text-stone-500 hover:text-stone-800 underline"
                    >
                      {t('people.attendance.shiftDrawer.cancelEdit')}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="shift-name-en" className="block font-medium text-stone-700 mb-1">
                      {t('people.attendance.shiftDrawer.shiftName')}
                    </label>
                    <input
                      id="shift-name-en"
                      type="text"
                      required
                      value={shiftName}
                      onChange={(e) => setShiftName(e.target.value)}
                      placeholder={t('people.attendance.shiftDrawer.shiftNamePlaceholder')}
                      className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-stone-900 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="shift-name-hi" className="block font-medium text-stone-700 mb-1">
                      {t('people.attendance.shiftDrawer.shiftNameHi')}
                    </label>
                    <input
                      id="shift-name-hi"
                      type="text"
                      value={shiftNameHi}
                      onChange={(e) => setShiftNameHi(e.target.value)}
                      placeholder={t('people.attendance.shiftDrawer.shiftNameHiPlaceholder')}
                      className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-stone-900 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="shift-start" className="block font-medium text-stone-700 mb-1">
                      {t('people.attendance.shiftDrawer.startTime')}
                    </label>
                    <input
                      id="shift-start"
                      type="time"
                      required
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 font-mono text-stone-900 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="shift-end" className="block font-medium text-stone-700 mb-1">
                      {t('people.attendance.shiftDrawer.endTime')}
                    </label>
                    <input
                      id="shift-end"
                      type="time"
                      required
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                      className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 font-mono text-stone-900 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="shift-grace" className="block font-medium text-stone-700 mb-1">
                      {t('people.attendance.shiftDrawer.graceMinutes')}
                    </label>
                    <input
                      id="shift-grace"
                      type="number"
                      min="0"
                      max="120"
                      value={graceMinutes}
                      onChange={(e) => setGraceMinutes(parseInt(e.target.value, 10) || 0)}
                      className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 font-mono text-stone-900 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-4">
                    <label htmlFor="shift-crosses-midnight" className="flex items-center gap-2 cursor-pointer">
                      <input
                        id="shift-crosses-midnight"
                        type="checkbox"
                        checked={crossesMidnight}
                        onChange={(e) => setCrossesMidnight(e.target.checked)}
                        className="h-4 w-4 rounded border-stone-300 text-amber-600 focus:ring-amber-500"
                      />
                      <span className="text-stone-700 font-medium">
                        {t('people.attendance.shiftDrawer.crossesMidnight')}
                      </span>
                    </label>

                    <label htmlFor="shift-active" className="flex items-center gap-2 cursor-pointer">
                      <input
                        id="shift-active"
                        type="checkbox"
                        checked={isActive}
                        onChange={(e) => setIsActive(e.target.checked)}
                        className="h-4 w-4 rounded border-stone-300 text-amber-600 focus:ring-amber-500"
                      />
                      <span className="text-stone-700 font-medium">
                        {t('people.attendance.shiftDrawer.isActive')}
                      </span>
                    </label>
                  </div>

                  <Button type="submit" variant="amber" size="sm" disabled={savingShift}>
                    {savingShift
                      ? t('people.attendance.shiftDrawer.saving')
                      : t('people.attendance.shiftDrawer.saveShift')}
                  </Button>
                </div>
              </form>

              {/* Shift List */}
              {shifts.length === 0 ? (
                <div className="text-center py-8 text-stone-400 border border-dashed border-stone-200 rounded-xl">
                  {t('people.attendance.shiftDrawer.noShifts')}
                </div>
              ) : (
                <div className="divide-y divide-stone-100 border border-stone-200 rounded-xl overflow-hidden bg-white">
                  {shifts.map((sh) => (
                    <div
                      key={sh.id}
                      className={`p-3 flex items-center justify-between gap-3 hover:bg-stone-50/70 ${
                        !sh.is_active ? 'opacity-60 bg-stone-50/50' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-stone-900">
                            {getLocalizedMasterName(sh, locale)}
                          </span>
                          {sh.crosses_midnight && (
                            <Badge variant="purple" className="text-[10px]">
                              <Moon className="h-2.5 w-2.5" />
                              {t('people.attendance.shiftDrawer.overnightBadge')}
                            </Badge>
                          )}
                          {!sh.is_active && (
                            <Badge variant="default" className="text-[10px]">
                              {t('people.attendance.shiftDrawer.inactiveBadge')}
                            </Badge>
                          )}
                        </div>
                        <div className="text-[11px] text-stone-500 font-mono mt-0.5 flex flex-wrap items-center gap-2">
                          <span>
                            {String(sh.start_time).slice(0, 5)} – {String(sh.end_time).slice(0, 5)}
                          </span>
                          <span className="text-stone-400">
                            • {t('people.attendance.shiftDrawer.graceBadge', { mins: sh.grace_minutes || 0 })}
                          </span>
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => startEditShift(sh)}
                        className="h-7 px-2.5 text-xs shrink-0"
                      >
                        <Edit2 className="h-3 w-3 mr-1" />
                        {t('people.attendance.editBtn')}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'assign' && (
            <div className="space-y-3">
              <div className="rounded-xl border border-stone-200 bg-stone-50/60 p-3.5 space-y-3">
                <div>
                  <h3 className="font-bold text-stone-900">
                    {t('people.attendance.shiftDrawer.assignSectionTitle')}
                  </h3>
                  <p className="text-[11px] text-stone-500">
                    {t('people.attendance.shiftDrawer.assignSectionDesc')}
                  </p>
                </div>

                <div>
                  <label htmlFor="target-shift-select" className="block font-semibold text-stone-700 mb-1">
                    {t('people.attendance.shiftDrawer.targetShift')}
                  </label>
                  <SearchableSelect
                    id="target-shift-select"
                    value={targetShiftId}
                    onChange={(val) => setTargetShiftId(String(val || ''))}
                    allowClear
                    placeholder={t('people.attendance.shiftDrawer.unassignOption')}
                    aria-label={t('people.attendance.shiftDrawer.targetShift')}
                    options={[
                      { value: '', label: t('people.attendance.shiftDrawer.unassignOption') },
                      ...shifts
                        .filter((s) => s.is_active)
                        .map((s) => ({
                          value: s.id,
                          label: getLocalizedMasterName(s, locale),
                          subLabel: `${String(s.start_time).slice(0, 5)} – ${String(s.end_time).slice(0, 5)}`,
                        })),
                    ]}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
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
                    value={staffSearch}
                    onChange={(e) => setStaffSearch(e.target.value)}
                    placeholder={t('people.attendance.shiftDrawer.searchStaff')}
                    className="flex-1 min-w-[160px] rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-stone-900 focus:border-amber-500 focus:outline-none"
                  />
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setSelectedEmpIds(filteredEmployees.map((e) => e.id))}
                      className="h-8 text-[11px]"
                    >
                      {t('people.attendance.shiftDrawer.selectAllVisible')}
                    </Button>
                    {selectedEmpIds.length > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setSelectedEmpIds([])}
                        className="h-8 text-[11px]"
                      >
                        {t('people.attendance.shiftDrawer.clearSelection', {
                          count: selectedEmpIds.length,
                        })}
                      </Button>
                    )}
                  </div>
                </div>
              </div>

              {/* Staff Checklist */}
              {filteredEmployees.length === 0 ? (
                <div className="text-center py-8 text-stone-400 border border-dashed border-stone-200 rounded-xl">
                  {t('people.attendance.shiftDrawer.noStaffFound')}
                </div>
              ) : (
                <div className="divide-y divide-stone-100 border border-stone-200 rounded-xl overflow-hidden bg-white max-h-[340px] overflow-y-auto">
                  {filteredEmployees.map((emp) => {
                    const checked = selectedEmpIds.includes(emp.id);
                    const currShift = shifts.find((s) => s.id === emp.assigned_shift_id);
                    return (
                      <label
                        key={emp.id}
                        className={`p-2.5 flex items-center justify-between gap-2 cursor-pointer hover:bg-stone-50 ${
                          checked ? 'bg-amber-50/40' : ''
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelectEmp(emp.id)}
                            className="h-4 w-4 rounded border-stone-300 text-amber-600 focus:ring-amber-500 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="font-semibold text-stone-900 truncate flex items-center gap-1.5">
                              <span>{emp.name}</span>
                              {emp.petpooja_emp_id && (
                                <span className="font-mono text-[10px] text-stone-500">
                                  #{emp.petpooja_emp_id}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-stone-400 truncate">
                              {getLocalizedMasterName(emp.department, locale) ||
                                t('people.employees.unassigned')}
                            </div>
                          </div>
                        </div>
                        <span className="text-[10px] px-2 py-0.5 rounded bg-stone-100 text-stone-600 border border-stone-200 shrink-0">
                          {currShift
                            ? getLocalizedMasterName(currShift, locale)
                            : t('people.attendance.noShiftLabel')}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}

              <div className="flex justify-end pt-1">
                <Button
                  type="button"
                  variant="amber"
                  size="sm"
                  disabled={assigning || selectedEmpIds.length === 0}
                  onClick={handleAssignShift}
                >
                  {assigning
                    ? t('people.attendance.shiftDrawer.assigning')
                    : t('people.attendance.shiftDrawer.assignButton', {
                        count: selectedEmpIds.length,
                      })}
                </Button>
              </div>
            </div>
          )}

          {activeTab === 'rules' && rulesSettings && (
            <form onSubmit={handleSaveRules} className="space-y-4">
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 space-y-1">
                <div className="font-bold text-amber-950 flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-amber-700" />
                  <span>{t('people.attendance.shiftDrawer.rules.title')}</span>
                </div>
                <p className="text-[11px] text-amber-900">
                  {t('people.attendance.shiftDrawer.rules.subtitle')}
                </p>
                <p className="text-[10px] text-amber-800 font-semibold">
                  {t('people.attendance.shiftDrawer.rules.overtimeSafetyNote')}
                </p>
              </div>

              {!isAdminUser && (
                <div className="rounded-lg border border-stone-200 bg-stone-50 p-2.5 text-[11px] text-stone-600">
                  {t('people.attendance.shiftDrawer.rules.adminOnlyNotice')}
                </div>
              )}

              {/* Global Grace Period */}
              <div className="rounded-xl border border-stone-200 bg-white p-3.5 space-y-1.5">
                <label htmlFor="rules-grace-minutes" className="block font-bold text-stone-900">
                  {t('people.attendance.shiftDrawer.rules.globalGraceLabel')}
                </label>
                <input
                  id="rules-grace-minutes"
                  type="number"
                  min={0}
                  max={120}
                  disabled={!isAdminUser}
                  value={rulesSettings.grace_minutes}
                  onChange={(e) =>
                    setRulesSettings((prev) =>
                      prev
                        ? { ...prev, grace_minutes: Math.max(0, Math.min(120, parseInt(e.target.value, 10) || 0)) }
                        : prev
                    )
                  }
                  className="w-32 rounded-lg border border-stone-300 bg-white px-3 py-1.5 font-mono text-stone-900 focus:border-amber-500 focus:outline-none disabled:bg-stone-100"
                />
                <p className="text-[11px] text-stone-500">
                  {t('people.attendance.shiftDrawer.rules.globalGraceHint')}
                </p>
              </div>

              {/* Rule Profiles (Standard 12h & Cultural 6h) */}
              {ruleProfiles.map((prof) => {
                const eff = getEffectiveThresholds(prof, rulesSettings.grace_minutes);
                const profTitle = locale === 'hi' ? prof.label_hi || prof.label : prof.label;
                return (
                  <div
                    key={prof.code}
                    className="rounded-xl border border-stone-200 bg-white p-3.5 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="font-bold text-stone-900">{profTitle}</h4>
                      <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-stone-100 text-stone-600 border border-stone-200">
                        {String(prof.default_shift_start).slice(0, 5)} – {String(prof.default_shift_end).slice(0, 5)}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      <div>
                        <label className="block text-[10px] font-semibold text-stone-600 mb-1">
                          {t('people.attendance.shiftDrawer.rules.halfDayCutoff')}
                        </label>
                        <input
                          type="number"
                          step="0.25"
                          min="0.5"
                          max="24"
                          disabled={!isAdminUser}
                          value={Number((prof.half_day_min_minutes / 60).toFixed(2))}
                          onChange={(e) => updateProfileField(prof.code, 'half_day_min_minutes', e.target.value)}
                          className="w-full rounded-lg border border-stone-300 px-2.5 py-1.5 font-mono text-stone-900 focus:border-amber-500 focus:outline-none disabled:bg-stone-100"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-stone-600 mb-1">
                          {t('people.attendance.shiftDrawer.rules.fullDayCutoff')}
                        </label>
                        <input
                          type="number"
                          step="0.25"
                          min="1"
                          max="24"
                          disabled={!isAdminUser}
                          value={Number((prof.full_day_min_minutes / 60).toFixed(2))}
                          onChange={(e) => updateProfileField(prof.code, 'full_day_min_minutes', e.target.value)}
                          className="w-full rounded-lg border border-stone-300 px-2.5 py-1.5 font-mono text-stone-900 focus:border-amber-500 focus:outline-none disabled:bg-stone-100"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-stone-600 mb-1">
                          {t('people.attendance.shiftDrawer.rules.ot15Cutoff')}
                        </label>
                        <input
                          type="number"
                          step="0.25"
                          min="1"
                          max="36"
                          disabled={!isAdminUser}
                          value={Number((prof.overtime_1_5p_min_minutes / 60).toFixed(2))}
                          onChange={(e) => updateProfileField(prof.code, 'overtime_1_5p_min_minutes', e.target.value)}
                          className="w-full rounded-lg border border-stone-300 px-2.5 py-1.5 font-mono text-stone-900 focus:border-amber-500 focus:outline-none disabled:bg-stone-100"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-stone-600 mb-1">
                          {t('people.attendance.shiftDrawer.rules.ot20Cutoff')}
                        </label>
                        <input
                          type="number"
                          step="0.25"
                          min="1"
                          max="48"
                          disabled={!isAdminUser}
                          value={Number((prof.overtime_2p_min_minutes / 60).toFixed(2))}
                          onChange={(e) => updateProfileField(prof.code, 'overtime_2p_min_minutes', e.target.value)}
                          className="w-full rounded-lg border border-stone-300 px-2.5 py-1.5 font-mono text-stone-900 focus:border-amber-500 focus:outline-none disabled:bg-stone-100"
                        />
                      </div>
                    </div>

                    <div className="rounded-lg bg-stone-50 border border-stone-200 px-2.5 py-2 text-[11px] font-medium text-stone-700">
                      {t('people.attendance.shiftDrawer.rules.livePreview', {
                        grace: rulesSettings.grace_minutes,
                        hd: formatMinutesCompact(eff.halfDayMin),
                        fd: formatMinutesCompact(eff.fullDayMin),
                        ot15: formatMinutesCompact(eff.overtime15pMin),
                        ot20: formatMinutesCompact(eff.overtime2pMin),
                      })}
                    </div>

                    {departments.length > 0 && (
                      <div className="space-y-1.5">
                        <span className="block text-[10px] font-semibold text-stone-500 uppercase tracking-wide">
                          {t('people.attendance.shiftDrawer.rules.departmentsLabel')}
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {departments.map((dept) => {
                            const mapped = (prof.department_names || []).some(
                              (n) => n.toLowerCase() === dept.name.toLowerCase()
                            );
                            return (
                              <button
                                key={dept.id}
                                type="button"
                                disabled={!isAdminUser}
                                onClick={() => toggleDeptForProfile(prof.code, dept)}
                                className={`px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer disabled:cursor-default ${
                                  mapped
                                    ? 'bg-amber-100 text-amber-950 border-amber-300'
                                    : 'bg-stone-50 text-stone-500 border-stone-200 hover:bg-stone-100'
                                }`}
                              >
                                {getLocalizedMasterName(dept, locale)}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Housekeeping Contractor Daily Cap */}
              <div className="rounded-xl border border-stone-200 bg-white p-3.5 space-y-3">
                <div>
                  <h4 className="font-bold text-stone-900">
                    {t('people.attendance.shiftDrawer.rules.housekeepingTitle')}
                  </h4>
                  <p className="text-[11px] text-stone-500">
                    {t('people.attendance.shiftDrawer.rules.housekeepingSubtitle', { cap: rulesSettings.housekeeping_daily_payable_cap })}
                  </p>
                </div>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!isAdminUser}
                    checked={rulesSettings.housekeeping_cap_enabled}
                    onChange={(e) =>
                      setRulesSettings((prev) =>
                        prev ? { ...prev, housekeeping_cap_enabled: e.target.checked } : prev
                      )
                    }
                    className="h-4 w-4 rounded border-stone-300 text-amber-600 focus:ring-amber-500"
                  />
                  <span className="font-medium text-stone-800">
                    {t('people.attendance.shiftDrawer.rules.capEnabled')}
                  </span>
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="hk-cap-value" className="block text-[11px] font-semibold text-stone-700 mb-1">
                      {t('people.attendance.shiftDrawer.rules.capValue')}
                    </label>
                    <input
                      id="hk-cap-value"
                      type="number"
                      step="0.5"
                      min="0.5"
                      max="100"
                      disabled={!isAdminUser}
                      value={hkCapDraft}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setHkCapDraft(raw);
                        const parsed = parseFloat(raw);
                        if (Number.isFinite(parsed)) {
                          setRulesSettings((prev) =>
                            prev ? { ...prev, housekeeping_daily_payable_cap: parsed } : prev
                          );
                        }
                      }}
                      className="w-full rounded-lg border border-stone-300 px-3 py-1.5 font-mono text-stone-900 focus:border-amber-500 focus:outline-none disabled:bg-stone-100"
                    />
                  </div>
                  <div>
                    <label htmlFor="hk-cap-date" className="block text-[11px] font-semibold text-stone-700 mb-1">
                      {t('people.attendance.shiftDrawer.rules.capEffectiveFrom')}
                    </label>
                    <input
                      id="hk-cap-date"
                      type="date"
                      disabled={!isAdminUser}
                      value={rulesSettings.housekeeping_cap_effective_from}
                      onChange={(e) =>
                        setRulesSettings((prev) =>
                          prev ? { ...prev, housekeeping_cap_effective_from: e.target.value } : prev
                        )
                      }
                      className="w-full rounded-lg border border-stone-300 px-3 py-1.5 font-mono text-stone-900 focus:border-amber-500 focus:outline-none disabled:bg-stone-100"
                    />
                  </div>
                </div>
              </div>

              {isAdminUser && (
                <div className="space-y-2 pt-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={recalculating || effectiveMonth < '2026-12'}
                      onClick={handleRecalculateMonth}
                    >
                      <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${recalculating ? 'animate-spin' : ''}`} />
                      {recalculating
                        ? t('people.attendance.shiftDrawer.rules.recalculating')
                        : t('people.attendance.shiftDrawer.rules.recalcButton', { month: effectiveMonth })}
                    </Button>
                    <Button type="submit" variant="amber" size="sm" disabled={savingRules}>
                      {savingRules
                        ? t('people.attendance.shiftDrawer.rules.savingRules')
                        : t('people.attendance.shiftDrawer.rules.saveRules')}
                    </Button>
                  </div>
                  <p className="text-[10px] text-stone-500">
                    {t('people.attendance.shiftDrawer.rules.recalcNote')}
                  </p>
                </div>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
