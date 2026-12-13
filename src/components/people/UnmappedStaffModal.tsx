'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Button } from '@/components/ui/Button';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { EmployeeModal } from '@/components/people/EmployeeModal';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { formatProperNoun } from '@/lib/text/title-case';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import {
  buildUnmappedEmployeePrefill,
  resolveUnmappedProgress,
  type UnmappedPetpoojaStaff,
  type UnmappedStaffResolution,
  type EmployeeModalPrefill,
} from '@/lib/people/role-hierarchy';
import type { Department, Team, EmployeeRole } from '@/lib/types/database';
import {
  AlertCircle,
  CheckCircle2,
  Link2,
  RefreshCw,
  UserPlus,
  X,
} from 'lucide-react';

interface UnmappedStaffModalProps {
  isOpen: boolean;
  onClose: () => void;
  fileName?: string;
  unmapped: UnmappedPetpoojaStaff[];
  onRetryImport: () => Promise<void> | void;
  retrying?: boolean;
}

export function UnmappedStaffModal({
  isOpen,
  onClose,
  fileName,
  unmapped,
  onRetryImport,
  retrying = false,
}: UnmappedStaffModalProps) {
  const { t, locale } = useI18n();

  const [employees, setEmployees] = useState<any[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [roles, setRoles] = useState<EmployeeRole[]>([]);
  const [shifts, setShifts] = useState<any[]>([]);
  const [loadingMaster, setLoadingMaster] = useState(false);
  const [noEmpPerm, setNoEmpPerm] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [resolvedMap, setResolvedMap] = useState<Record<number, UnmappedStaffResolution>>({});
  const [linkingEmpId, setLinkingEmpId] = useState<number | null>(null);
  const [selectedExistingId, setSelectedExistingId] = useState<string>('');
  const [savingLink, setSavingLink] = useState(false);

  const [addTarget, setAddTarget] = useState<{
    petpoojaEmpId: number;
    prefill: EmployeeModalPrefill;
  } | null>(null);

  const proceedBtnRef = useRef<HTMLButtonElement>(null);

  useModalKeyboard(isOpen, () => {
    if (!retrying && !savingLink) onClose();
  });

  const loadEmployeesMaster = useCallback(async () => {
    setLoadingMaster(true);
    setErrorMsg(null);
    setNoEmpPerm(false);
    try {
      const res = await fetch('/api/people/employees', { cache: 'no-store' });
      if (res.status === 403) {
        setNoEmpPerm(true);
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load staff master');
      }
      const empList: any[] = data.employees || [];
      setEmployees(empList);
      setDepartments(data.departments || []);
      setTeams(data.teams || []);
      setRoles(data.roles || []);
      setShifts(data.shifts || []);

      // Detect any IDs already mapped in DB
      setResolvedMap((prev) => {
        const next = { ...prev };
        for (const u of unmapped) {
          if (next[u.petpoojaEmpId]) continue;
          const existing = empList.find(
            (e) => e.petpooja_emp_id !== null && Number(e.petpooja_emp_id) === Number(u.petpoojaEmpId)
          );
          if (existing) {
            next[u.petpoojaEmpId] = {
              employeeId: existing.id,
              employeeName: existing.name,
              petpoojaEmpId: Number(u.petpoojaEmpId),
              mode: 'linked',
            };
          }
        }
        return next;
      });
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load employee list.');
    } finally {
      setLoadingMaster(false);
    }
  }, [unmapped]);

  useEffect(() => {
    if (!isOpen) {
      setLinkingEmpId(null);
      setSelectedExistingId('');
      setAddTarget(null);
      setErrorMsg(null);
      return;
    }
    setResolvedMap({});
    loadEmployeesMaster();
  }, [isOpen, loadEmployeesMaster]);

  const progress = resolveUnmappedProgress(unmapped, resolvedMap);

  useEffect(() => {
    if (isOpen && progress.allResolved && !addTarget) {
      window.requestAnimationFrame(() => {
        proceedBtnRef.current?.focus();
      });
    }
  }, [isOpen, progress.allResolved, addTarget]);

  const handleOpenQuickAdd = (u: UnmappedPetpoojaStaff) => {
    setErrorMsg(null);
    setLinkingEmpId(null);
    const prefill = buildUnmappedEmployeePrefill(u, roles, teams, departments);
    setAddTarget({
      petpoojaEmpId: Number(u.petpoojaEmpId),
      prefill,
    });
  };

  const handleConfirmLinkExisting = async (u: UnmappedPetpoojaStaff) => {
    if (!selectedExistingId) return;
    setSavingLink(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/people/employees', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: selectedExistingId,
          petpooja_emp_id: Number(u.petpoojaEmpId),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || data.message || 'Failed to link employee');
      }
      const emp = data.employee;
      setResolvedMap((prev) => ({
        ...prev,
        [u.petpoojaEmpId]: {
          employeeId: emp?.id || selectedExistingId,
          employeeName: emp?.name || formatProperNoun(u.employeeName),
          petpoojaEmpId: Number(u.petpoojaEmpId),
          mode: 'linked',
        },
      }));
      if (emp) {
        setEmployees((prev) => prev.map((e) => (e.id === emp.id ? emp : e)));
      }
      setLinkingEmpId(null);
      setSelectedExistingId('');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to assign Petpooja ID.');
    } finally {
      setSavingLink(false);
    }
  };

  if (!isOpen) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-3 sm:p-4 backdrop-blur-sm"
        role="dialog"
        aria-modal="true"
        aria-labelledby="unmapped-staff-modal-title"
      >
        <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-rose-200 overflow-hidden flex flex-col max-h-[90vh]">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-stone-100 px-4 sm:px-6 py-4 bg-rose-50 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertCircle className="h-5 w-5 text-rose-600 shrink-0" />
              <div className="min-w-0">
                <h3 id="unmapped-staff-modal-title" className="text-base font-bold text-rose-950 truncate">
                  {t('attendance.import.unmappedTitle')}
                </h3>
                {fileName && (
                  <p className="text-[11px] font-mono text-rose-800/80 truncate" title={fileName}>
                    {fileName}
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span
                className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${
                  progress.allResolved
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                    : 'bg-white text-rose-800 border-rose-200'
                }`}
              >
                {t('attendance.import.resolvedProgress', {
                  resolved: progress.resolvedCount,
                  total: progress.totalCount,
                })}
              </span>
              <button
                type="button"
                onClick={onClose}
                disabled={retrying}
                aria-label={t('attendance.import.cancel')}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Body */}
          <div className="p-4 sm:p-6 space-y-4 overflow-y-auto overscroll-contain flex-1">
            <p className="text-xs text-stone-700 leading-relaxed">
              {t('attendance.import.unmappedDesc')}
            </p>

            {noEmpPerm && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 font-medium">
                {t('attendance.import.noEmpPermNotice')}
              </div>
            )}

            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
                <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                <span className="break-words">{errorMsg}</span>
              </div>
            )}

            {loadingMaster ? (
              <div className="py-8 text-center text-xs text-stone-500 flex items-center justify-center gap-2">
                <RefreshCw className="h-4 w-4 animate-spin text-amber-600" />
                <span>{t('attendance.import.uploading')}</span>
              </div>
            ) : (
              <div className="border border-stone-200 rounded-xl divide-y divide-stone-100 overflow-hidden">
                {unmapped.map((u) => {
                  const resolved = resolvedMap[u.petpoojaEmpId];
                  const isLinking = linkingEmpId === u.petpoojaEmpId;
                  const cleanDisplayName = formatProperNoun(u.employeeName || '') || u.employeeName;

                  return (
                    <div
                      key={u.petpoojaEmpId}
                      className={`p-3 space-y-2.5 transition-colors ${
                        resolved ? 'bg-emerald-50/40' : 'hover:bg-rose-50/30'
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        <div className="min-w-0 flex items-start gap-2.5">
                          <span
                            className={`px-2 py-0.5 rounded-md font-mono text-xs font-bold shrink-0 ${
                              resolved
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-rose-100 text-rose-700'
                            }`}
                          >
                            #{u.petpoojaEmpId}
                          </span>
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-stone-900 break-words">
                              {cleanDisplayName}
                              {cleanDisplayName !== u.employeeName && (
                                <span className="ml-1.5 text-[10px] font-normal text-stone-400">
                                  ({u.employeeName})
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-stone-500 mt-0.5">
                              {[u.department, u.designation].filter(Boolean).join(' • ') || '—'}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {resolved ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 border border-emerald-200 text-[11px] font-bold">
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                              <span>
                                {resolved.mode === 'added'
                                  ? t('attendance.import.addedAndMapped', { name: resolved.employeeName })
                                  : t('attendance.import.linkedAndMapped', { name: resolved.employeeName })}
                              </span>
                            </span>
                          ) : (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                disabled={noEmpPerm || retrying}
                                onClick={() => handleOpenQuickAdd(u)}
                                className="h-8 px-2.5 text-[11px] bg-amber-600 hover:bg-amber-700 text-white font-semibold gap-1"
                              >
                                <UserPlus className="h-3.5 w-3.5" />
                                <span>{t('attendance.import.addEmployeeAction')}</span>
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={noEmpPerm || retrying}
                                onClick={() => {
                                  setErrorMsg(null);
                                  if (isLinking) {
                                    setLinkingEmpId(null);
                                    setSelectedExistingId('');
                                  } else {
                                    setLinkingEmpId(u.petpoojaEmpId);
                                    setSelectedExistingId('');
                                  }
                                }}
                                className="h-8 px-2.5 text-[11px] border-stone-300 text-stone-700 gap-1"
                              >
                                <Link2 className="h-3.5 w-3.5" />
                                <span>{t('attendance.import.linkExistingAction')}</span>
                              </Button>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Inline Link Existing Employee Picker */}
                      {!resolved && isLinking && (
                        <div className="rounded-xl bg-stone-50 border border-stone-200 p-2.5 flex flex-col sm:flex-row sm:items-center gap-2">
                          <div className="flex-1 min-w-0">
                            <SearchableSelect
                              value={selectedExistingId}
                              onChange={(val) => setSelectedExistingId(String(val || ''))}
                              size="sm"
                              searchable
                              placeholder={t('attendance.import.selectExistingEmployee')}
                              aria-label={t('attendance.import.selectExistingEmployee')}
                              options={employees.map((e) => {
                                const deptLabel = e.department
                                  ? getLocalizedMasterName(e.department, locale)
                                  : '';
                                const idTag =
                                  e.petpooja_emp_id !== null && e.petpooja_emp_id !== undefined
                                    ? ` · #${e.petpooja_emp_id}`
                                    : '';
                                return {
                                  value: e.id,
                                  label: e.name,
                                  subLabel: [e.employee_code, deptLabel].filter(Boolean).join(' · ') + idTag,
                                  employee_code: e.employee_code,
                                };
                              })}
                            />
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <Button
                              type="button"
                              size="sm"
                              disabled={!selectedExistingId || savingLink}
                              onClick={() => handleConfirmLinkExisting(u)}
                              className="h-8 px-3 text-[11px] bg-emerald-700 hover:bg-emerald-800 text-white font-semibold"
                            >
                              {savingLink
                                ? t('attendance.import.linking')
                                : t('attendance.import.confirmLink', { id: u.petpoojaEmpId })}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={savingLink}
                              onClick={() => {
                                setLinkingEmpId(null);
                                setSelectedExistingId('');
                              }}
                              className="h-8 px-2 text-[11px]"
                            >
                              {t('attendance.import.cancel')}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Footer */}
            <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-stone-100">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={retrying}
                onClick={onClose}
              >
                {t('attendance.import.cancel')}
              </Button>
              <button
                ref={proceedBtnRef}
                type="button"
                disabled={retrying}
                onClick={() => onRetryImport()}
                className={`inline-flex items-center justify-center rounded-lg px-3 py-1.5 text-xs font-semibold gap-1.5 transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                  progress.allResolved
                    ? 'bg-emerald-700 hover:bg-emerald-800 text-white shadow-xs'
                    : 'bg-amber-600 hover:bg-amber-700 text-white'
                }`}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${retrying ? 'animate-spin' : ''}`} />
                <span>
                  {retrying
                    ? t('attendance.import.retrying')
                    : progress.allResolved
                    ? t('attendance.import.proceedImportAction')
                    : t('attendance.import.tryAgainAction')}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Stacked Quick-Add Employee Modal */}
      {addTarget && (
        <EmployeeModal
          isOpen={Boolean(addTarget)}
          onClose={() => setAddTarget(null)}
          prefill={addTarget.prefill}
          departments={departments}
          teams={teams}
          roles={roles}
          shifts={shifts}
          onSaved={(savedEmp) => {
            const pId = addTarget.petpoojaEmpId;
            setResolvedMap((prev) => ({
              ...prev,
              [pId]: {
                employeeId: savedEmp?.id || 'created',
                employeeName: savedEmp?.name || addTarget.prefill.name,
                petpoojaEmpId: pId,
                mode: 'added',
              },
            }));
            if (savedEmp) {
              setEmployees((prev) => [...prev, savedEmp]);
            }
            setAddTarget(null);
          }}
        />
      )}
    </>
  );
}
