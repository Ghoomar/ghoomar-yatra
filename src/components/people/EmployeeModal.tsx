'use client';

import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/Button';
import { DatePicker } from '@/components/ui/DatePicker';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import {
  resolveHierarchyForRole,
  resolveHierarchyForTeam,
  buildEnrichedRoleOptions,
  type EmployeeModalPrefill,
} from '@/lib/people/role-hierarchy';
import { Department, Team, EmployeeRole, EmploymentStatus } from '@/lib/types/database';
import {
  X,
  User,
  AlertCircle,
  Briefcase,
  Landmark,
  PhoneCall,
  FileCheck2,
  ShieldAlert,
} from 'lucide-react';
import { OrgHierarchyModal } from '@/components/admin/OrgHierarchyModal';
import { getTodayBusinessDate } from '@/lib/utils';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { suggestHindiName } from '@/lib/i18n/suggest-hindi';
import { sanitizePhoneInput, isValidIndianPhone, getPhoneValidationMessage } from '@/lib/validation/phone';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';

interface ShiftOption {
  id: string;
  name: string;
  name_hi?: string | null;
  start_time: string;
  end_time: string;
  crosses_midnight?: boolean;
  is_active?: boolean;
}

interface EmployeeModalProps {
  isOpen: boolean;
  onClose: () => void;
  employee?: any | null;
  prefill?: Partial<EmployeeModalPrefill> | null;
  onSaved?: (emp: any) => void;
  departments?: Department[];
  teams?: Team[];
  roles?: EmployeeRole[];
  shifts?: ShiftOption[];
}

const EMPLOYMENT_STATUSES: EmploymentStatus[] = [
  'Active',
  'Inactive',
  'Left',
  'On Leave',
  'Resigned',
  'Terminated',
];

const EMPLOYMENT_TYPES = ['Full-Time', 'Part-Time', 'Contract', 'Daily'] as const;
const GENDERS = ['Male', 'Female', 'Other'] as const;

type ModalTab = 'personal' | 'employment' | 'bank' | 'emergencyRef' | 'documents';

export function EmployeeModal({
  isOpen,
  onClose,
  employee,
  prefill,
  onSaved,
  departments: propDepartments,
  teams: propTeams,
  roles: propRoles,
  shifts: propShifts,
}: EmployeeModalProps) {
  const { t, locale } = useI18n();
  const shortLocale = locale === 'hi' ? 'hi' : 'en';
  const isEdit = Boolean(employee?.id);
  const lastAutoDesigRef = React.useRef<string>('');

  const [activeTab, setActiveTab] = useState<ModalTab>('personal');

  useModalKeyboard(isOpen, onClose);

  // Personal & Contact
  const [employeeCode, setEmployeeCode] = useState('');
  const [petpoojaEmpId, setPetpoojaEmpId] = useState('');
  const [name, setName] = useState('');
  const [nameHi, setNameHi] = useState('');
  const [isCustomHindi, setIsCustomHindi] = useState(false);
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [gender, setGender] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [permanentAddress, setPermanentAddress] = useState('');

  // Employment & Shift
  const [joiningDate, setJoiningDate] = useState(getTodayBusinessDate());
  const [leavingDate, setLeavingDate] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [teamId, setTeamId] = useState('');
  const [roleId, setRoleId] = useState('');
  const [designation, setDesignation] = useState('');
  const [employmentType, setEmploymentType] = useState<string>('Full-Time');
  const [employmentStatus, setEmploymentStatus] = useState<EmploymentStatus>('Active');
  const [salary, setSalary] = useState<number>(18000);
  const [allottedWeeklyOff, setAllottedWeeklyOff] = useState<number>(4);
  const [assignedShiftId, setAssignedShiftId] = useState('');
  const [contractorName, setContractorName] = useState('');
  const [isAttendanceExempt, setIsAttendanceExempt] = useState(false);

  // Bank Details (JSONB)
  const [bankName, setBankName] = useState('');
  const [bankIfsc, setBankIfsc] = useState('');
  const [bankBranch, setBankBranch] = useState('');
  const [bankAccount, setBankAccount] = useState('');

  // Emergency & Reference
  const [emergencyContactName, setEmergencyContactName] = useState('');
  const [emergencyMobile, setEmergencyMobile] = useState('');
  const [emergencyContactRelation, setEmergencyContactRelation] = useState('');
  const [emergencyContactAddress, setEmergencyContactAddress] = useState('');
  const [referenceName, setReferenceName] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');

  // Documents & Verification
  const [aadhaarUploaded, setAadhaarUploaded] = useState(false);
  const [photoUploaded, setPhotoUploaded] = useState(false);
  const [panUploaded, setPanUploaded] = useState(false);
  const [fingerprintAdded, setFingerprintAdded] = useState(false);

  // Lookup lists
  const [departments, setDepartments] = useState<Department[]>(propDepartments || []);
  const [teams, setTeams] = useState<Team[]>(propTeams || []);
  const [roles, setRoles] = useState<EmployeeRole[]>(propRoles || []);
  const [shifts, setShifts] = useState<ShiftOption[]>(propShifts || []);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Quick Add Org Modal
  const [orgModalOpen, setOrgModalOpen] = useState(false);
  const [orgModalTab, setOrgModalTab] = useState<'departments' | 'teams' | 'roles'>('departments');

  const computeNextEmployeeCode = (empList: any[]) => {
    let maxNum = 100;
    for (const row of empList || []) {
      if (!row?.employee_code) continue;
      const match = String(row.employee_code).match(/(\d+)/);
      if (match) {
        const num = parseInt(match[1], 10);
        if (num > maxNum) maxNum = num;
      }
    }
    return `GY-EMP-${maxNum + 1}`;
  };

  const loadMasterData = async (computeCode = false) => {
    try {
      const res = await fetch('/api/people/employees');
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.departments)) setDepartments(data.departments);
      if (Array.isArray(data.teams)) setTeams(data.teams);
      if (Array.isArray(data.roles)) setRoles(data.roles);
      if (Array.isArray(data.shifts)) {
        setShifts(data.shifts);
      } else {
        const sRes = await fetch('/api/people/shifts');
        if (sRes.ok) {
          const sData = await sRes.json();
          if (Array.isArray(sData.shifts)) setShifts(sData.shifts);
        }
      }
      if (computeCode && Array.isArray(data.employees)) {
        setEmployeeCode(computeNextEmployeeCode(data.employees));
      }
    } catch (err) {
      console.error('Failed to load master data for employee modal:', err);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setErrorMessage(null);
    setActiveTab('personal');

    if (propDepartments) setDepartments(propDepartments);
    if (propTeams) setTeams(propTeams);
    if (propRoles) setRoles(propRoles);
    if (propShifts) setShifts(propShifts);

    loadMasterData(!employee);

    if (employee) {
      setEmployeeCode(employee.employee_code || '');
      setPetpoojaEmpId(
        employee.petpooja_emp_id !== null && employee.petpooja_emp_id !== undefined
          ? String(employee.petpooja_emp_id)
          : ''
      );
      setName(employee.name || '');
      const existingHi = String(employee.name_hi || '');
      setNameHi(existingHi);
      setIsCustomHindi(Boolean(existingHi.trim()));
      setPhone(sanitizePhoneInput(employee.phone || ''));
      setEmail(employee.email || '');
      setGender(employee.gender || '');
      setDateOfBirth(employee.date_of_birth || '');
      setPermanentAddress(employee.permanent_address || '');

      setJoiningDate(employee.joining_date || getTodayBusinessDate());
      setLeavingDate(employee.leaving_date || '');
      setDepartmentId(employee.department_id || '');
      setTeamId(employee.team_id || '');
      setRoleId(employee.role_id || '');
      setDesignation(employee.designation || '');
      setEmploymentType(employee.employment_type || 'Full-Time');
      setEmploymentStatus((employee.employment_status as EmploymentStatus) || 'Active');
      setSalary(Number(employee.monthly_salary) || 0);
      setAllottedWeeklyOff(
        employee.allotted_weekly_off !== undefined && employee.allotted_weekly_off !== null
          ? Number(employee.allotted_weekly_off)
          : 4
      );
      setAssignedShiftId(employee.assigned_shift_id || '');
      setContractorName(employee.contractor_name || '');
      setIsAttendanceExempt(Boolean(employee.is_attendance_exempt));

      const bank = employee.bank_details || {};
      setBankName(bank.bank_name || '');
      setBankIfsc(bank.ifsc_code || '');
      setBankBranch(bank.bank_branch || '');
      setBankAccount(bank.account_number || '');

      setEmergencyContactName(employee.emergency_contact_name || '');
      setEmergencyMobile(sanitizePhoneInput(employee.emergency_mobile || ''));
      setEmergencyContactRelation(employee.emergency_contact_relation || '');
      setEmergencyContactAddress(employee.emergency_contact_address || '');
      setReferenceName(employee.reference_name || '');
      setReferenceNumber(sanitizePhoneInput(employee.reference_number || ''));

      setAadhaarUploaded(Boolean(employee.aadhaar_uploaded));
      setPhotoUploaded(Boolean(employee.photo_uploaded));
      setPanUploaded(Boolean(employee.pan_uploaded));
      setFingerprintAdded(Boolean(employee.fingerprint_added));
    } else {
      setEmployeeCode(`GY-EMP-${Date.now().toString().slice(-4)}`);
      setPetpoojaEmpId(
        prefill?.petpooja_emp_id !== undefined && prefill?.petpooja_emp_id !== null
          ? String(prefill.petpooja_emp_id)
          : ''
      );
      const prefillName = prefill?.name || '';
      setName(prefillName);
      setNameHi(prefillName.trim() ? suggestHindiName(prefillName.trim(), 'person').suggestion : '');
      setIsCustomHindi(false);
      setPhone('');
      setEmail('');
      setGender('');
      setDateOfBirth('');
      setPermanentAddress('');

      setJoiningDate(getTodayBusinessDate());
      setLeavingDate('');
      setDepartmentId(prefill?.department_id || '');
      setTeamId(prefill?.team_id || '');
      setRoleId(prefill?.role_id || '');
      setDesignation(prefill?.designation || '');
      lastAutoDesigRef.current = prefill?.designation || '';
      setEmploymentType('Full-Time');
      setEmploymentStatus('Active');
      setSalary(18000);
      setAllottedWeeklyOff(4);
      setAssignedShiftId('');
      setContractorName('');
      setIsAttendanceExempt(false);

      setBankName('');
      setBankIfsc('');
      setBankBranch('');
      setBankAccount('');

      setEmergencyContactName('');
      setEmergencyMobile('');
      setEmergencyContactRelation('');
      setEmergencyContactAddress('');
      setReferenceName('');
      setReferenceNumber('');

      setAadhaarUploaded(false);
      setPhotoUploaded(false);
      setPanUploaded(false);
      setFingerprintAdded(false);
    }
  }, [isOpen, employee, prefill]);

  const filteredTeams = teams.filter(
    (tm) => (tm.is_active || tm.id === teamId) && (!departmentId || tm.department_id === departmentId)
  );
  const enrichedRoles = buildEnrichedRoleOptions(roles, teams, departments, shortLocale, {
    departmentId: departmentId || undefined,
    teamId: teamId || undefined,
    selectedRoleId: roleId || undefined,
  });

  const handleDepartmentChange = (nextDeptId: string) => {
    setDepartmentId(nextDeptId);
    if (nextDeptId) {
      if (teamId) {
        const curTeam = teams.find((tm) => tm.id === teamId);
        if (curTeam && curTeam.department_id !== nextDeptId) setTeamId('');
      }
      if (roleId) {
        const curRoleH = resolveHierarchyForRole(roleId, roles, teams, departments);
        if (curRoleH.departmentId !== nextDeptId) setRoleId('');
      }
    }
  };

  const handleTeamChange = (nextTeamId: string) => {
    setTeamId(nextTeamId);
    if (nextTeamId) {
      const resolved = resolveHierarchyForTeam(nextTeamId, teams, departments);
      if (resolved.departmentId) {
        setDepartmentId(resolved.departmentId);
      }
      if (roleId) {
        const curRole = roles.find((r) => r.id === roleId);
        if (curRole && curRole.team_id !== nextTeamId) setRoleId('');
      }
    }
  };

  const handleRoleChange = (nextRoleId: string) => {
    setRoleId(nextRoleId);
    if (!nextRoleId) return;
    const resolved = resolveHierarchyForRole(nextRoleId, roles, teams, departments);
    if (resolved.teamId) setTeamId(resolved.teamId);
    if (resolved.departmentId) setDepartmentId(resolved.departmentId);
    if (resolved.role) {
      const suggestedDesig = getLocalizedMasterName(resolved.role, shortLocale);
      if (!designation.trim() || designation.trim() === lastAutoDesigRef.current) {
        setDesignation(suggestedDesig);
        lastAutoDesigRef.current = suggestedDesig;
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setActiveTab('personal');
      setErrorMessage(t('people.modal.nameRequired'));
      return;
    }
    if (!isValidIndianPhone(phone, { required: false })) {
      setActiveTab('personal');
      setErrorMessage(getPhoneValidationMessage(locale));
      return;
    }
    if (!isValidIndianPhone(emergencyMobile, { required: false }) || !isValidIndianPhone(referenceNumber, { required: false })) {
      setActiveTab('emergencyRef');
      setErrorMessage(getPhoneValidationMessage(locale));
      return;
    }

    setSaving(true);
    setErrorMessage(null);

    try {
      const hasBankDetails =
        bankAccount.trim() || bankIfsc.trim() || bankName.trim() || bankBranch.trim();

      const payload: Record<string, any> = {
        employee_code: employeeCode.trim() || null,
        petpooja_emp_id: petpoojaEmpId.trim() ? parseInt(petpoojaEmpId.trim(), 10) : null,
        name: name.trim(),
        name_hi: nameHi.trim() || suggestHindiName(name.trim(), 'person').suggestion || null,
        phone: sanitizePhoneInput(phone) || null,
        email: email.trim() || null,
        gender: gender || null,
        date_of_birth: dateOfBirth || null,
        permanent_address: permanentAddress.trim() || null,
        joining_date: joiningDate,
        department_id: departmentId || null,
        team_id: teamId || null,
        role_id: roleId || null,
        designation: designation.trim() || null,
        employment_type: employmentType || 'Full-Time',
        employment_status: employmentStatus,
        monthly_salary: Number(salary) || 0,
        allotted_weekly_off: Number(allottedWeeklyOff) || 0,
        assigned_shift_id: assignedShiftId || null,
        contractor_name: contractorName.trim() || null,
        is_attendance_exempt: isAttendanceExempt,
        bank_details: hasBankDetails
          ? {
              account_number: bankAccount.trim() || null,
              ifsc_code: bankIfsc.trim() || null,
              bank_name: bankName.trim() || null,
              bank_branch: bankBranch.trim() || null,
            }
          : null,
        emergency_contact_name: emergencyContactName.trim() || null,
        emergency_mobile: sanitizePhoneInput(emergencyMobile) || null,
        emergency_contact_relation: emergencyContactRelation.trim() || null,
        emergency_contact_address: emergencyContactAddress.trim() || null,
        reference_name: referenceName.trim() || null,
        reference_number: sanitizePhoneInput(referenceNumber) || null,
        aadhaar_uploaded: aadhaarUploaded,
        photo_uploaded: photoUploaded,
        pan_uploaded: panUploaded,
        fingerprint_added: fingerprintAdded,
      };

      const res = await fetch('/api/people/employees', {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(isEdit ? { id: employee.id, ...payload } : payload),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || data.message || 'Request failed');
      }

      if (onSaved) onSaved(data.employee || data);
      onClose();
    } catch (err: any) {
      setErrorMessage(t('people.modal.saveFailed', { error: err.message || '' }));
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen) return null;

  const tabs: { id: ModalTab; label: string; icon: React.ReactNode }[] = [
    { id: 'personal', label: t('people.modal.tabs.personal'), icon: <User className="h-3.5 w-3.5" /> },
    { id: 'employment', label: t('people.modal.tabs.employment'), icon: <Briefcase className="h-3.5 w-3.5" /> },
    { id: 'bank', label: t('people.modal.tabs.bank'), icon: <Landmark className="h-3.5 w-3.5" /> },
    { id: 'emergencyRef', label: t('people.modal.tabs.emergencyRef'), icon: <PhoneCall className="h-3.5 w-3.5" /> },
    { id: 'documents', label: t('people.modal.tabs.documents'), icon: <FileCheck2 className="h-3.5 w-3.5" /> },
  ];

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2 sm:p-4 backdrop-blur-xs overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-labelledby="employee-modal-title"
      >
        <div className="bg-white rounded-xl max-w-3xl w-full my-4 sm:my-8 shadow-2xl border border-stone-200 overflow-hidden flex flex-col max-h-[92vh]">
          {/* Header */}
          <div className="px-4 sm:px-6 py-4 border-b border-stone-200 flex items-center justify-between bg-stone-50">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="p-2 bg-amber-100 text-amber-800 rounded-lg shrink-0">
                <User className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h2 id="employee-modal-title" className="text-base font-bold text-stone-900 truncate">
                  {isEdit ? t('people.modal.editTitle', { name: employee?.name }) : t('people.modal.addTitle')}
                </h2>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('people.modal.cancel')}
              className="p-1.5 rounded-md text-stone-400 hover:text-stone-700 hover:bg-stone-200/60"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Tabs */}
          <div
            role="tablist"
            aria-label={t('people.modal.addTitle')}
            className="flex items-center gap-1 px-4 sm:px-6 pt-2 border-b border-stone-200 bg-stone-50/50 overflow-x-auto scrollbar-none"
          >
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-1.5 px-3 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
                  activeTab === tab.id
                    ? 'border-amber-600 text-amber-800 bg-white rounded-t-lg'
                    : 'border-transparent text-stone-500 hover:text-stone-800'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          {/* Form */}
          <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 space-y-4 text-xs">
            {errorMessage && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-800 flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* TAB 1: PERSONAL & CONTACT */}
            {activeTab === 'personal' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block font-medium text-stone-700 mb-1">
                      {t('people.modal.fullName')} <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => {
                        const next = e.target.value;
                        setName(next);
                        if (!isCustomHindi) {
                          setNameHi(next.trim() ? suggestHindiName(next.trim(), 'person').suggestion : '');
                        }
                      }}
                      placeholder={t('people.modal.fullNamePlaceholder')}
                      className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label className="block font-medium text-stone-700 mb-1">{t('people.modal.empCode')}</label>
                    <input
                      type="text"
                      value={employeeCode}
                      onChange={(e) => setEmployeeCode(e.target.value)}
                      placeholder={t('people.modal.empCodePlaceholder')}
                      className="w-full rounded-md border border-stone-300 bg-stone-50 p-2 font-mono text-stone-900 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block font-medium text-stone-700">
                      {locale === 'hi' ? 'हिंदी नाम' : 'Hindi Name'}
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setIsCustomHindi(false);
                        setNameHi(name.trim() ? suggestHindiName(name.trim(), 'person').suggestion : '');
                      }}
                      className="text-[11px] font-semibold text-amber-700 hover:underline cursor-pointer"
                    >
                      {locale === 'hi' ? 'सुझाव भरें' : 'Auto-fill'}
                    </button>
                  </div>
                  <input
                    type="text"
                    value={nameHi}
                    onChange={(e) => {
                      const next = e.target.value;
                      setNameHi(next);
                      setIsCustomHindi(Boolean(next.trim()));
                    }}
                    placeholder={locale === 'hi' ? 'खाली छोड़ें तो अपने-आप भर जाएगा' : 'Optional — auto-filled if blank'}
                    className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                  />
                  {isCustomHindi && (
                    <div className="flex items-center justify-between mt-1 text-[10px] text-stone-500">
                      <span>{locale === 'hi' ? 'हाथ से बदला गया' : 'Manually edited'}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setIsCustomHindi(false);
                          setNameHi(name.trim() ? suggestHindiName(name.trim(), 'person').suggestion : '');
                        }}
                        className="text-amber-700 hover:underline cursor-pointer"
                      >
                        {locale === 'hi' ? 'पुराना सुझाव लाएं' : 'Use suggestion'}
                      </button>
                    </div>
                  )}
                </div>

                {/* Petpooja Biometric Identity Bridge */}
                <div className="rounded-lg border border-stone-200 bg-stone-50/70 p-3">
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-semibold text-stone-800">
                      {t('people.modal.petpoojaId')}
                    </label>
                    {petpoojaEmpId ? (
                      <span className="text-[10px] text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full font-bold border border-emerald-200">
                        ● {t('people.employees.connected')}
                      </span>
                    ) : (
                      <span className="text-[10px] text-stone-500 bg-stone-100 px-2 py-0.5 rounded-full font-medium">
                        ○ {t('people.employees.notConnected')}
                      </span>
                    )}
                  </div>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={petpoojaEmpId}
                    onChange={(e) => setPetpoojaEmpId(e.target.value)}
                    placeholder={t('people.modal.petpoojaIdPlaceholder')}
                    className="w-full rounded-md border border-stone-300 bg-white p-2 text-xs font-mono text-stone-900 focus:outline-none focus:border-amber-500"
                  />
                  <p className="text-[11px] text-stone-500 mt-1">{t('people.modal.petpoojaIdHelp')}</p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-stone-700 mb-1">{t('people.modal.phone')}</label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      pattern="[0-9]{10}"
                      maxLength={10}
                      value={phone}
                      onChange={(e) => setPhone(sanitizePhoneInput(e.target.value))}
                      placeholder={t('people.modal.phonePlaceholder')}
                      className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label className="block font-medium text-stone-700 mb-1">{t('people.modal.email')}</label>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder={t('people.modal.emailPlaceholder')}
                      className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-stone-700 mb-1">{t('people.modal.gender')}</label>
                    <SearchableSelect
                      value={gender}
                      onChange={(val) => setGender(String(val || ''))}
                      allowClear
                      searchable={false}
                      placeholder={t('people.modal.selectGender')}
                      aria-label={t('people.modal.gender')}
                      options={GENDERS.map((g) => ({
                        value: g,
                        label: t(`people.modal.genders.${g}`),
                      }))}
                    />
                  </div>

                  <div>
                    <label className="block font-medium text-stone-700 mb-1">{t('people.modal.dateOfBirth')}</label>
                    <DatePicker
                      value={dateOfBirth}
                      onChange={(val) => setDateOfBirth(val)}
                      clearable
                      className="w-full"
                      triggerClassName="w-full rounded-md border border-stone-300 p-0.5 text-stone-900"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-medium text-stone-700 mb-1">{t('people.modal.permanentAddress')}</label>
                  <textarea
                    rows={2}
                    value={permanentAddress}
                    onChange={(e) => setPermanentAddress(e.target.value)}
                    placeholder={t('people.modal.permanentAddressPlaceholder')}
                    className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                  />
                </div>
              </div>
            )}

            {/* TAB 2: EMPLOYMENT & SHIFT */}
            {activeTab === 'employment' && (
              <div className="space-y-4">
                <div className="space-y-3">
                  <h3 className="font-semibold text-stone-800">{t('people.modal.deptAndRole')}</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="font-medium text-stone-700">{t('people.modal.department')}</label>
                        <button
                          type="button"
                          onClick={() => {
                            setOrgModalTab('departments');
                            setOrgModalOpen(true);
                          }}
                          className="text-[10px] text-amber-600 hover:text-amber-800 font-semibold"
                        >
                          {t('people.modal.quickAddDept')}
                        </button>
                      </div>
                      <SearchableSelect
                        value={departmentId}
                        onChange={(val) => handleDepartmentChange(String(val || ''))}
                        allowClear
                        placeholder={t('people.modal.selectDepartment')}
                        aria-label={t('people.modal.department')}
                        options={departments
                          .filter((d) => d.is_active || d.id === departmentId)
                          .map((d) => ({
                            value: d.id,
                            label: getLocalizedMasterName(d, locale),
                          }))}
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="font-medium text-stone-700">{t('people.modal.team')}</label>
                        <button
                          type="button"
                          onClick={() => {
                            setOrgModalTab('teams');
                            setOrgModalOpen(true);
                          }}
                          className="text-[10px] text-amber-600 hover:text-amber-800 font-semibold"
                        >
                          {t('people.modal.quickAddTeam')}
                        </button>
                      </div>
                      <SearchableSelect
                        value={teamId}
                        onChange={(val) => handleTeamChange(String(val || ''))}
                        allowClear
                        placeholder={t('people.modal.selectTeam')}
                        aria-label={t('people.modal.team')}
                        options={filteredTeams.map((tItem) => {
                          const parentDept = departments.find((d) => d.id === tItem.department_id);
                          return {
                            value: tItem.id,
                            label: getLocalizedMasterName(tItem, locale),
                            subLabel: !departmentId && parentDept ? getLocalizedMasterName(parentDept, locale) : undefined,
                          };
                        })}
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="font-medium text-stone-700">{t('people.modal.role')}</label>
                        <button
                          type="button"
                          onClick={() => {
                            setOrgModalTab('roles');
                            setOrgModalOpen(true);
                          }}
                          className="text-[10px] text-amber-600 hover:text-amber-800 font-semibold"
                        >
                          {t('people.modal.quickAddRole')}
                        </button>
                      </div>
                      <SearchableSelect
                        value={roleId}
                        onChange={(val) => handleRoleChange(String(val || ''))}
                        allowClear
                        searchable
                        placeholder={t('people.modal.selectRole')}
                        aria-label={t('people.modal.role')}
                        options={enrichedRoles.map((r) => ({
                          value: r.id,
                          label: `${getLocalizedMasterName(r, locale)}${r.can_receive_store_issues ? t('people.modal.issueReceiver') : ''}`,
                          subLabel: r.hierarchySubLabel,
                          name_hi: r.name_hi,
                        }))}
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-3 pt-2 border-t border-stone-100">
                  <h3 className="font-semibold text-stone-800">{t('people.modal.employmentAndPay')}</h3>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('people.modal.designation')}</label>
                      <input
                        type="text"
                        value={designation}
                        onChange={(e) => setDesignation(e.target.value)}
                        placeholder={t('people.modal.designationPlaceholder')}
                        className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                      />
                    </div>

                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('people.modal.employmentType')}</label>
                      <SearchableSelect
                        value={employmentType}
                        onChange={(val) => setEmploymentType(String(val || 'Full-Time'))}
                        searchable={false}
                        aria-label={t('people.modal.employmentType')}
                        options={EMPLOYMENT_TYPES.map((tp) => ({
                          value: tp,
                          label: t(`people.employees.employmentTypes.${tp}`),
                        }))}
                      />
                    </div>

                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('people.modal.employmentStatus')}</label>
                      <SearchableSelect
                        value={employmentStatus}
                        onChange={(val) => setEmploymentStatus(val as EmploymentStatus)}
                        searchable={false}
                        aria-label={t('people.modal.employmentStatus')}
                        options={EMPLOYMENT_STATUSES.map((s) => ({
                          value: s,
                          label: t(`people.employees.statuses.${s}`),
                        }))}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('people.modal.monthlySalary')}</label>
                      <input
                        type="number"
                        step="100"
                        min="0"
                        value={salary || ''}
                        onChange={(e) => setSalary(parseFloat(e.target.value) || 0)}
                        placeholder="18000"
                        className="w-full rounded-md border border-stone-300 p-2 text-stone-900 font-bold focus:outline-none focus:border-amber-500"
                      />
                    </div>

                    <div>
                      <label className="block font-medium text-stone-700 mb-1">
                        {t('people.modal.allottedWeeklyOff')}{' '}
                        <span className="text-[10px] text-stone-400 font-normal">{t('people.modal.daysPerMonth')}</span>
                      </label>
                      <input
                        type="number"
                        min="0"
                        max="10"
                        value={allottedWeeklyOff}
                        onChange={(e) => setAllottedWeeklyOff(parseInt(e.target.value, 10) || 0)}
                        placeholder="4"
                        className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                      />
                    </div>

                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('people.modal.assignedShift')}</label>
                      <SearchableSelect
                        value={assignedShiftId}
                        onChange={(val) => setAssignedShiftId(String(val || ''))}
                        allowClear
                        placeholder={t('people.modal.selectShift')}
                        aria-label={t('people.modal.assignedShift')}
                        options={shifts
                          .filter((sh) => sh.is_active !== false || sh.id === assignedShiftId)
                          .map((sh) => ({
                            value: sh.id,
                            label: getLocalizedMasterName(sh, locale),
                            subLabel: `${sh.start_time.slice(0, 5)} – ${sh.end_time.slice(0, 5)}`,
                          }))}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('people.modal.joiningDate')}</label>
                      <DatePicker
                        required
                        value={joiningDate}
                        onChange={(val) => setJoiningDate(val)}
                        clearable={false}
                        className="w-full"
                        triggerClassName="w-full rounded-md border border-stone-300 p-0.5 text-stone-900"
                      />
                    </div>

                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('people.modal.leavingDate')}</label>
                      <input
                        type="text"
                        readOnly
                        value={leavingDate || '—'}
                        className="w-full rounded-md border border-stone-200 bg-stone-50 p-2 font-mono text-stone-600"
                      />
                      <p className="text-[10px] text-stone-400 mt-1">{t('people.modal.leavingDateAutoHint')}</p>
                    </div>

                    <div>
                      <label className="block font-medium text-stone-700 mb-1">
                        {t('people.modal.contractor')}{' '}
                        <span className="text-[10px] text-stone-400 font-normal">{t('people.modal.optional')}</span>
                      </label>
                      <input
                        type="text"
                        value={contractorName}
                        onChange={(e) => setContractorName(e.target.value)}
                        placeholder={t('people.modal.contractorPlaceholder')}
                        className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                      />
                    </div>
                  </div>

                  <div className="rounded-lg border border-amber-200/80 bg-amber-50/40 p-3 flex items-start gap-2.5">
                    <input
                      id="emp-exempt-checkbox"
                      type="checkbox"
                      checked={isAttendanceExempt}
                      onChange={(e) => setIsAttendanceExempt(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-stone-300 text-amber-600 focus:ring-amber-500"
                    />
                    <label htmlFor="emp-exempt-checkbox" className="cursor-pointer">
                      <span className="font-semibold text-stone-800 flex items-center gap-1.5">
                        <ShieldAlert className="h-3.5 w-3.5 text-amber-600" />
                        {t('people.modal.isAttendanceExempt')}
                      </span>
                      <span className="block text-[11px] text-stone-500 mt-0.5">
                        {t('people.modal.exemptHint')}
                      </span>
                    </label>
                  </div>

                  {isEdit && employee?.employment_status !== 'Active' && employmentStatus === 'Active' && (
                    <div
                      role="status"
                      className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 text-[11px] text-emerald-900"
                    >
                      {t('people.modal.rejoinNotice')}
                    </div>
                  )}

                  {isEdit &&
                    employee?.employment_status === 'Active' &&
                    ['Inactive', 'Left', 'Resigned', 'Terminated'].includes(employmentStatus) && (
                      <div
                        role="status"
                        className="rounded-lg border border-rose-200 bg-rose-50/70 p-3 text-[11px] text-rose-900"
                      >
                        {t('people.modal.exitNotice')}
                      </div>
                    )}
                </div>
              </div>
            )}

            {/* TAB 3: BANK DETAILS */}
            {activeTab === 'bank' && (
              <div className="space-y-4">
                <h3 className="font-semibold text-stone-800">{t('people.modal.bankDetails')}</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-stone-700 mb-1">
                      {t('people.modal.bankName')}{' '}
                      <span className="text-stone-400 font-normal">{t('people.modal.optional')}</span>
                    </label>
                    <input
                      type="text"
                      value={bankName}
                      onChange={(e) => setBankName(e.target.value)}
                      placeholder="HDFC / SBI / ICICI"
                      className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label className="block font-medium text-stone-700 mb-1">
                      {t('people.modal.bankBranch')}{' '}
                      <span className="text-stone-400 font-normal">{t('people.modal.optional')}</span>
                    </label>
                    <input
                      type="text"
                      value={bankBranch}
                      onChange={(e) => setBankBranch(e.target.value)}
                      placeholder={t('people.modal.bankBranchPlaceholder')}
                      className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label className="block font-medium text-stone-700 mb-1">
                      {t('people.modal.accountNumber')}{' '}
                      <span className="text-stone-400 font-normal">{t('people.modal.optional')}</span>
                    </label>
                    <input
                      type="text"
                      value={bankAccount}
                      onChange={(e) => setBankAccount(e.target.value)}
                      placeholder={t('people.modal.accountNumberPlaceholder')}
                      className="w-full rounded-md border border-stone-300 p-2 text-stone-900 font-mono focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label className="block font-medium text-stone-700 mb-1">
                      {t('people.modal.ifscCode')}{' '}
                      <span className="text-stone-400 font-normal">{t('people.modal.optional')}</span>
                    </label>
                    <input
                      type="text"
                      value={bankIfsc}
                      onChange={(e) => setBankIfsc(e.target.value.toUpperCase())}
                      placeholder={t('people.modal.ifscCodePlaceholder')}
                      className="w-full rounded-md border border-stone-300 p-2 text-stone-900 font-mono uppercase focus:outline-none focus:border-amber-500"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* TAB 4: EMERGENCY & REFERENCE */}
            {activeTab === 'emergencyRef' && (
              <div className="space-y-5">
                <div className="space-y-3">
                  <h3 className="font-semibold text-stone-800">{t('people.modal.emergencyTitle')}</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('people.modal.emergencyName')}</label>
                      <input
                        type="text"
                        value={emergencyContactName}
                        onChange={(e) => setEmergencyContactName(e.target.value)}
                        placeholder={t('people.modal.emergencyNamePlaceholder')}
                        className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('people.modal.emergencyMobile')}</label>
                      <input
                        type="tel"
                        inputMode="numeric"
                        pattern="[0-9]{10}"
                        maxLength={10}
                        value={emergencyMobile}
                        onChange={(e) => setEmergencyMobile(sanitizePhoneInput(e.target.value))}
                        placeholder={t('people.modal.emergencyMobilePlaceholder')}
                        className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('people.modal.emergencyRelation')}</label>
                      <input
                        type="text"
                        value={emergencyContactRelation}
                        onChange={(e) => setEmergencyContactRelation(e.target.value)}
                        placeholder={t('people.modal.emergencyRelationPlaceholder')}
                        className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-medium text-stone-700 mb-1">{t('people.modal.emergencyAddress')}</label>
                    <textarea
                      rows={2}
                      value={emergencyContactAddress}
                      onChange={(e) => setEmergencyContactAddress(e.target.value)}
                      placeholder={t('people.modal.emergencyAddressPlaceholder')}
                      className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                </div>

                <div className="space-y-3 pt-3 border-t border-stone-100">
                  <h3 className="font-semibold text-stone-800">{t('people.modal.referenceTitle')}</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('people.modal.referenceName')}</label>
                      <input
                        type="text"
                        value={referenceName}
                        onChange={(e) => setReferenceName(e.target.value)}
                        placeholder={t('people.modal.referenceNamePlaceholder')}
                        className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('people.modal.referenceNumber')}</label>
                      <input
                        type="tel"
                        inputMode="numeric"
                        pattern="[0-9]{10}"
                        maxLength={10}
                        value={referenceNumber}
                        onChange={(e) => setReferenceNumber(sanitizePhoneInput(e.target.value))}
                        placeholder={t('people.modal.referenceNumberPlaceholder')}
                        className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 5: DOCUMENTS & VERIFICATION */}
            {activeTab === 'documents' && (
              <div className="space-y-4">
                <div>
                  <h3 className="font-semibold text-stone-800">{t('people.modal.documentsTitle')}</h3>
                  <p className="text-[11px] text-stone-500 mt-0.5">{t('people.modal.documentsSubtitle')}</p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    {
                      id: 'doc-aadhaar',
                      checked: aadhaarUploaded,
                      setChecked: setAadhaarUploaded,
                      label: t('people.modal.aadhaarUploaded'),
                    },
                    {
                      id: 'doc-photo',
                      checked: photoUploaded,
                      setChecked: setPhotoUploaded,
                      label: t('people.modal.photoUploaded'),
                    },
                    {
                      id: 'doc-pan',
                      checked: panUploaded,
                      setChecked: setPanUploaded,
                      label: t('people.modal.panUploaded'),
                    },
                    {
                      id: 'doc-fingerprint',
                      checked: fingerprintAdded,
                      setChecked: setFingerprintAdded,
                      label: t('people.modal.fingerprintAdded'),
                    },
                  ].map((doc) => (
                    <label
                      key={doc.id}
                      htmlFor={doc.id}
                      className={`flex items-center justify-between p-3.5 rounded-xl border cursor-pointer transition-colors ${
                        doc.checked
                          ? 'border-emerald-300 bg-emerald-50/50'
                          : 'border-stone-200 bg-stone-50/40 hover:bg-stone-50'
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <input
                          id={doc.id}
                          type="checkbox"
                          checked={doc.checked}
                          onChange={(e) => doc.setChecked(e.target.checked)}
                          className="h-4 w-4 rounded border-stone-300 text-amber-600 focus:ring-amber-500"
                        />
                        <span className="font-medium text-stone-800">{doc.label}</span>
                      </div>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          doc.checked
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-stone-200 text-stone-600'
                        }`}
                      >
                        {doc.checked ? t('people.modal.verified') : t('people.modal.pending')}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {/* Actions Footer */}
            <div className="flex justify-end gap-2 pt-3 border-t border-stone-200">
              <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
                {t('people.modal.cancel')}
              </Button>
              <Button type="submit" variant="amber" disabled={saving}>
                {saving
                  ? t('people.modal.saving')
                  : isEdit
                  ? t('people.modal.saveChanges')
                  : t('people.modal.save')}
              </Button>
            </div>
          </form>
        </div>
      </div>

      {/* Embedded Org Hierarchy Modal for Quick-Add */}
      <OrgHierarchyModal
        isOpen={orgModalOpen}
        onClose={() => {
          setOrgModalOpen(false);
          loadMasterData(false);
        }}
        onUpdated={() => loadMasterData(false)}
        defaultTab={orgModalTab}
      />
    </>
  );
}
