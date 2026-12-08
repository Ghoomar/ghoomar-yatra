'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { DatePicker } from '@/components/ui/DatePicker';
import { createClient } from '@/lib/supabase/client';
import { formatINR, getTodayBusinessDate } from '@/lib/utils';
import { logAuditAction } from '@/lib/audit-logger';
import {
  EmployeeSalarySummaryRow,
  SalaryPaymentMethod,
  SalaryPaymentType,
} from '@/lib/types/database';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { handleTabListKeyDown } from '@/hooks/useListKeyboardNav';
import {
  X,
  Wallet,
  Shirt,
  Banknote,
  RefreshCw,
  CheckCircle,
  AlertCircle,
  Phone,
  UserCheck,
  CreditCard,
  History,
  Lock,
  Edit2,
  Trash2,
  AlertTriangle,
  Info,
  Clock,
  FileCheck2,
  Landmark,
  PhoneCall,
} from 'lucide-react';

interface StaffLedgerDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  employeeId: string | null;
  onUpdated?: () => void;
}

interface EmploymentHistoryItem {
  id: string;
  employee_id: string;
  event_type: 'joined' | 'left' | 'rejoined' | 'status_change';
  effective_date: string;
  previous_status?: string | null;
  new_status?: string | null;
  notes?: string | null;
  created_at?: string;
}

interface PaymentAllocation {
  id?: string;
  salary_period_id: string;
  salary_month?: string;
  allocated_amount: number;
}

interface PayoutItem {
  id: string;
  employee_id: string;
  salary_period_id?: string | null;
  salary_month?: string | null;
  payment_date: string;
  amount: number;
  payment_method?: SalaryPaymentMethod;
  payment_mode?: SalaryPaymentMethod;
  reference_number?: string | null;
  reference_no?: string | null;
  payment_type?: SalaryPaymentType;
  notes?: string | null;
  unallocated_advance?: number;
  allocations?: PaymentAllocation[];
}

export function StaffLedgerDrawer({
  isOpen,
  onClose,
  employeeId,
  onUpdated,
}: StaffLedgerDrawerProps) {
  const { t, locale } = useI18n();
  const supabase = createClient();

  const [activeTab, setActiveTab] = useState<'financial' | 'history' | 'uniform'>('financial');

  useModalKeyboard(isOpen, onClose);
  const [employee, setEmployee] = useState<any | null>(null);
  const [salaryPeriods, setSalaryPeriods] = useState<EmployeeSalarySummaryRow[]>([]);
  const [payments, setPayments] = useState<PayoutItem[]>([]);
  const [history, setHistory] = useState<EmploymentHistoryItem[]>([]);
  const [financialSummary, setFinancialSummary] = useState<{
    totalEarned: number;
    totalPaid: number;
    totalBalance: number;
    pendingClearance: boolean;
  } | null>(null);
  const [uniformItems, setUniformItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // FIFO Payout Modal State (lump-sum, no single month required)
  const [showFifoPayoutModal, setShowFifoPayoutModal] = useState(false);
  const [payoutAmount, setPayoutAmount] = useState<string>('');
  const [payoutDate, setPayoutDate] = useState<string>(getTodayBusinessDate());
  const [payoutType, setPayoutType] = useState<SalaryPaymentType>('Salary Payment');
  const [payoutMethod, setPayoutMethod] = useState<SalaryPaymentMethod>('Bank Transfer');
  const [payoutRef, setPayoutRef] = useState<string>('');
  const [payoutNotes, setPayoutNotes] = useState<string>('');
  const [savingPayout, setSavingPayout] = useState(false);

  // Inline Edit Payment State
  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null);
  const [editPayAmount, setEditPayAmount] = useState<string>('');
  const [editPayDate, setEditPayDate] = useState<string>('');
  const [editPayMethod, setEditPayMethod] = useState<SalaryPaymentMethod>('Bank Transfer');
  const [editPayType, setEditPayType] = useState<SalaryPaymentType>('Salary Payment');
  const [editPayRef, setEditPayRef] = useState<string>('');
  const [editPayNotes, setEditPayNotes] = useState<string>('');
  const [busyPaymentId, setBusyPaymentId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!employeeId) return;
    setLoading(true);
    setMessage(null);

    try {
      // 1. Employee profile + history + financialSummary from API
      const empRes = await fetch(`/api/people/employees?id=${encodeURIComponent(employeeId)}`, {
        cache: 'no-store',
      });
      const empData = await empRes.json();
      if (!empRes.ok) {
        throw new Error(empData.error || empData.message || t('people.drawer.loadLedgerFailed'));
      }
      const emp = empData.employee || empData;
      setEmployee(emp);
      setHistory(Array.isArray(empData.history) ? empData.history : []);
      setFinancialSummary(empData.financialSummary || null);

      // 2. Salary periods across all months for this employee
      const [periodsRes, payRes, uRes] = await Promise.all([
        fetch(`/api/people/salary/periods?employee_id=${encodeURIComponent(employeeId)}`, {
          cache: 'no-store',
        }),
        fetch(`/api/people/salary/payments?employee_id=${encodeURIComponent(employeeId)}`, {
          cache: 'no-store',
        }),
        supabase
          .from('employee_uniform_issues')
          .select(`
            id, business_date, notes, created_at,
            items:employee_uniform_issue_items(
              id, quantity, status, item_id, uniform_item_id, returned_at, notes,
              item:inventory_items!employee_uniform_issue_items_item_id_fkey(name, name_hi, item_code, current_stock, current_weighted_average_cost)
            )
          `)
          .eq('employee_id', employeeId)
          .order('business_date', { ascending: false }),
      ]);

      let loadedPeriods: EmployeeSalarySummaryRow[] = [];
      if (periodsRes.ok) {
        const pData = await periodsRes.json();
        loadedPeriods = Array.isArray(pData.rows) ? pData.rows : [];
      }
      // Fallback: if periods API filtered to a single month when month wasn't passed, also fetch full summary view directly
      if (loadedPeriods.length <= 1) {
        const { data: viewPeriods } = await supabase
          .from('employee_salary_summary')
          .select('*')
          .eq('employee_id', employeeId)
          .order('salary_month', { ascending: false });
        if (Array.isArray(viewPeriods) && viewPeriods.length >= loadedPeriods.length) {
          loadedPeriods = viewPeriods as EmployeeSalarySummaryRow[];
        }
      }
      setSalaryPeriods(loadedPeriods);

      if (payRes.ok) {
        const payData = await payRes.json();
        setPayments(Array.isArray(payData.payments) ? payData.payments : []);
      }

      const flatUniforms: any[] = [];
      (uRes.data || []).forEach((iss: any) => {
        (iss.items || []).forEach((it: any) => {
          flatUniforms.push({
            ...it,
            issue_date: iss.business_date,
            issue_notes: iss.notes,
          });
        });
      });
      setUniformItems(flatUniforms);
    } catch (err: any) {
      console.error(err);
      setMessage({ type: 'error', text: err.message || t('people.drawer.loadLedgerFailed') });
    } finally {
      setLoading(false);
    }
  }, [employeeId, supabase, t]);

  useEffect(() => {
    if (isOpen && employeeId) {
      loadData();
    }
  }, [isOpen, employeeId, loadData]);

  const handleReturnUniformItem = async (issueItemId: string, itemId: string | null, qty: number) => {
    try {
      setLoading(true);
      const today = getTodayBusinessDate();

      const { error: updErr } = await supabase
        .from('employee_uniform_issue_items')
        .update({
          status: 'Returned',
          returned_at: new Date().toISOString(),
        })
        .eq('id', issueItemId);

      if (updErr) throw updErr;

      if (itemId) {
        const { data: centralLoc } = await supabase
          .from('inventory_locations')
          .select('id')
          .eq('code', 'STORE')
          .eq('is_active', true)
          .maybeSingle();

        if (centralLoc) {
          await supabase.from('stock_movements').insert({
            business_date: today,
            movement_type: 'return',
            item_id: itemId,
            destination_location_id: centralLoc.id,
            quantity: qty,
            notes: `Uniform return from ${employee?.name || 'employee'}`,
            created_at: new Date().toISOString(),
          });
        }
      }

      await logAuditAction({
        action: 'UPDATE',
        entityType: 'Uniform Return',
        entityId: issueItemId,
        newValues: { employee_id: employeeId, item_id: itemId, quantity: qty },
      });

      setMessage({ type: 'success', text: t('people.drawer.returnLoggedSuccess') });
      await loadData();
      onUpdated?.();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || t('people.drawer.returnLoggedFailed') });
    } finally {
      setLoading(false);
    }
  };

  // Compute overall FIFO position from financialSummary or periods+payments
  const totalEarnedAll =
    financialSummary?.totalEarned ??
    salaryPeriods.reduce((sum, p) => sum + Number(p.net_earned_salary || 0), 0);
  const totalPaidAll =
    financialSummary?.totalPaid ??
    payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
  const unallocatedAdvanceTotal = payments.reduce(
    (sum, p) => sum + Number(p.unallocated_advance || 0),
    0
  );
  const totalPendingAcrossMonths = salaryPeriods.reduce(
    (sum, p) => sum + Number(p.pending_balance ?? p.pending_salary_balance ?? 0),
    0
  );
  const overallBalance =
    financialSummary?.totalBalance ??
    Math.round((totalPendingAcrossMonths - unallocatedAdvanceTotal) * 100) / 100;

  const isPendingClearance =
    Boolean(financialSummary?.pendingClearance) ||
    (Boolean(employee) && employee.employment_status !== 'Active' && overallBalance > 0);

  // Chronological (oldest first) unpaid periods for FIFO preview
  const unpaidPeriodsChronological = [...salaryPeriods]
    .filter((p) => Number(p.pending_balance ?? p.pending_salary_balance ?? 0) > 0)
    .sort((a, b) => a.salary_month.localeCompare(b.salary_month));

  const computeFifoPreview = (amountVal: number) => {
    let remaining = Math.max(0, amountVal);
    const items: { month: string; pending: number; allocated: number }[] = [];
    for (const p of unpaidPeriodsChronological) {
      if (remaining <= 0) break;
      const owed = Math.max(0, Number(p.pending_balance ?? p.pending_salary_balance ?? 0));
      if (owed <= 0) continue;
      const alloc = Math.min(remaining, owed);
      items.push({ month: p.salary_month, pending: owed, allocated: alloc });
      remaining = Math.round((remaining - alloc) * 100) / 100;
    }
    return { items, advanceCarry: remaining };
  };

  const openFifoPayoutModal = () => {
    setPayoutAmount(overallBalance > 0 ? String(overallBalance) : '');
    setPayoutDate(getTodayBusinessDate());
    setPayoutType('Salary Payment');
    setPayoutMethod('Bank Transfer');
    setPayoutRef('');
    setPayoutNotes('');
    setShowFifoPayoutModal(true);
  };

  const handleSubmitFifoPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    const numAmt = Number(payoutAmount);
    if (!employeeId || !numAmt || numAmt <= 0) {
      setMessage({ type: 'error', text: t('people.financials.fifoModal.errorAmount') });
      return;
    }

    setSavingPayout(true);
    setMessage(null);
    try {
      const res = await fetch('/api/people/salary/payments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employee_id: employeeId,
          amount: numAmt,
          payment_date: payoutDate,
          payment_mode: payoutMethod,
          payment_method: payoutMethod,
          payment_type: payoutType,
          reference_no: payoutRef.trim() || null,
          reference_number: payoutRef.trim() || null,
          notes: payoutNotes.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Failed to record payout');

      setShowFifoPayoutModal(false);
      setMessage({ type: 'success', text: t('people.financials.fifoModal.success') });
      await loadData();
      onUpdated?.();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSavingPayout(false);
    }
  };

  const startEditPayment = (p: PayoutItem) => {
    setEditingPaymentId(p.id);
    setEditPayAmount(String(p.amount));
    setEditPayDate(p.payment_date);
    setEditPayMethod((p.payment_mode || p.payment_method || 'Bank Transfer') as SalaryPaymentMethod);
    setEditPayType((p.payment_type || 'Salary Payment') as SalaryPaymentType);
    setEditPayRef(p.reference_no || p.reference_number || '');
    setEditPayNotes(p.notes || '');
  };

  const handleSaveEditPayment = async (paymentId: string) => {
    const numAmt = Number(editPayAmount);
    if (!numAmt || numAmt <= 0) {
      setMessage({ type: 'error', text: t('people.financials.fifoModal.errorAmount') });
      return;
    }

    setBusyPaymentId(paymentId);
    setMessage(null);
    try {
      const res = await fetch('/api/people/salary/payments', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: paymentId,
          amount: numAmt,
          payment_date: editPayDate,
          payment_mode: editPayMethod,
          payment_method: editPayMethod,
          payment_type: editPayType,
          reference_no: editPayRef.trim() || null,
          reference_number: editPayRef.trim() || null,
          notes: editPayNotes.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Failed to update payout');

      setEditingPaymentId(null);
      setMessage({ type: 'success', text: t('people.drawer.paymentUpdated') });
      await loadData();
      onUpdated?.();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setBusyPaymentId(null);
    }
  };

  const handleDeletePayment = async (p: PayoutItem) => {
    if (!confirm(t('people.drawer.confirmDeletePayment', { amount: formatINR(p.amount) }))) {
      return;
    }

    setBusyPaymentId(p.id);
    setMessage(null);
    try {
      const res = await fetch(`/api/people/salary/payments?id=${encodeURIComponent(p.id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: p.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.message || 'Failed to delete payout');

      setMessage({ type: 'success', text: t('people.drawer.paymentDeleted') });
      await loadData();
      onUpdated?.();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setBusyPaymentId(null);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (showFifoPayoutModal) {
          setShowFifoPayoutModal(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, showFifoPayoutModal, onClose]);

  if (!isOpen) return null;

  const totalIssuedUniforms = uniformItems
    .filter((u) => u.status === 'Issued')
    .reduce((sum, u) => sum + Number(u.quantity || 0), 0);

  const preview = computeFifoPreview(Number(payoutAmount) || 0);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs transition-opacity"
      role="dialog"
      aria-modal="true"
      aria-labelledby="staff-ledger-title"
    >
      <div className="w-full max-w-2xl bg-white h-full flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="p-4 border-b border-stone-200 bg-stone-50 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 bg-amber-100 text-amber-800 rounded-lg shrink-0">
              <UserCheck className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 id="staff-ledger-title" className="text-base font-bold text-stone-900 truncate">
                  {employee?.name || t('people.drawer.staffMemberFallback')}
                </h2>
                {employee?.employee_code && (
                  <span className="font-mono text-xs font-bold text-amber-800 bg-amber-100/80 px-2 py-0.5 rounded">
                    {employee.employee_code}
                  </span>
                )}
                {employee?.employment_status && (
                  <Badge
                    variant={employee.employment_status === 'Active' ? 'success' : 'default'}
                    className="text-[10px]"
                  >
                    {t(`people.employees.statuses.${employee.employment_status}`)}
                  </Badge>
                )}
                {isPendingClearance && (
                  <Badge className="text-[10px] bg-rose-100 text-rose-800 border border-rose-300 font-bold">
                    {t('people.employees.pendingClearance')}
                  </Badge>
                )}
              </div>
              <div className="text-[11px] text-stone-500 flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-0.5">
                <span>
                  {getLocalizedMasterName(employee?.department, locale) ||
                    t('people.drawer.generalStaff')}
                </span>
                {employee?.team && <span>• {getLocalizedMasterName(employee.team, locale)}</span>}
                {employee?.role && <span>• {getLocalizedMasterName(employee.role, locale)}</span>}
                {employee?.contractor_name && (
                  <span>
                    • {t('people.drawer.contractorPrefix', { name: employee.contractor_name })}
                  </span>
                )}
                {employee?.phone && (
                  <span className="flex items-center gap-1">
                    <Phone className="h-3 w-3" /> {employee.phone}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="outline"
              size="sm"
              onClick={loadData}
              title={t('people.drawer.refresh')}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </Button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('people.drawer.close')}
              className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200/60"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Tab Selector */}
        <div
          role="tablist"
          aria-label={t('people.drawer.title')}
          onKeyDown={(e) =>
            handleTabListKeyDown(
              e,
              ['financial', 'history', 'uniform'] as const,
              activeTab,
              setActiveTab
            )
          }
          className="flex border-b border-stone-200 bg-white px-4 overflow-x-auto scrollbar-none"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'financial'}
            onClick={() => setActiveTab('financial')}
            className={`py-3 px-3 text-xs font-bold border-b-2 flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
              activeTab === 'financial'
                ? 'border-amber-600 text-amber-700'
                : 'border-transparent text-stone-500 hover:text-stone-700'
            }`}
          >
            <Wallet className="h-4 w-4" />
            <span>{t('people.drawer.financialTab')}</span>
            {overallBalance > 0 && (
              <span className="bg-amber-100 text-amber-800 text-[10px] font-bold px-1.5 py-0.2 rounded-full">
                {formatINR(overallBalance)}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'history'}
            onClick={() => setActiveTab('history')}
            className={`py-3 px-3 text-xs font-bold border-b-2 flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
              activeTab === 'history'
                ? 'border-amber-600 text-amber-700'
                : 'border-transparent text-stone-500 hover:text-stone-700'
            }`}
          >
            <History className="h-4 w-4" />
            <span>{t('people.drawer.historyTab')}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'uniform'}
            onClick={() => setActiveTab('uniform')}
            className={`py-3 px-3 text-xs font-bold border-b-2 flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
              activeTab === 'uniform'
                ? 'border-amber-600 text-amber-700'
                : 'border-transparent text-stone-500 hover:text-stone-700'
            }`}
          >
            <Shirt className="h-4 w-4" />
            <span>{t('people.drawer.uniformTab')}</span>
            {totalIssuedUniforms > 0 && (
              <span className="bg-amber-100 text-amber-800 text-[10px] font-bold px-1.5 py-0.2 rounded-full">
                {totalIssuedUniforms}
              </span>
            )}
          </button>
        </div>

        {/* Alert message */}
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
              <CheckCircle className="h-4 w-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
            )}
            <span>{message.text}</span>
          </div>
        )}

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* TAB 1: SALARY PAYABLE LEDGER (FIFO) */}
          {activeTab === 'financial' && (
            <div className="space-y-5">
              {/* Pending Clearance Alert */}
              {isPendingClearance && (
                <div className="rounded-xl border border-rose-300 bg-rose-50 p-3.5 flex items-start gap-2.5 text-xs">
                  <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold text-rose-900">
                      {t('people.drawer.pendingClearanceBanner', {
                        amount: formatINR(overallBalance),
                      })}
                    </div>
                    <p className="text-rose-700 mt-0.5">
                      {t('people.drawer.pendingClearanceDesc', {
                        status: t(`people.employees.statuses.${employee?.employment_status || 'Inactive'}`),
                      })}
                    </p>
                  </div>
                </div>
              )}

              {/* Advance Credit Alert */}
              {overallBalance < 0 && (
                <div className="rounded-xl border border-sky-200 bg-sky-50 p-3.5 flex items-start gap-2.5 text-xs">
                  <Info className="h-4 w-4 text-sky-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold text-sky-900">
                      {t('people.drawer.advanceCreditBanner', {
                        amount: formatINR(Math.abs(overallBalance)),
                      })}
                    </div>
                    <p className="text-sky-700 mt-0.5">{t('people.drawer.advanceCreditDesc')}</p>
                  </div>
                </div>
              )}

              {/* Overall FIFO Payroll Position Card */}
              <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
                      {t('people.drawer.overallSummary')}
                    </span>
                    <p className="text-[11px] text-stone-600 mt-0.5">
                      {t('people.drawer.fifoAutoNote')}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    onClick={openFifoPayoutModal}
                    className="bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shrink-0"
                  >
                    <Banknote className="h-3.5 w-3.5 mr-1.5" />
                    {t('people.drawer.recordPayoutFifo')}
                  </Button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-amber-200/70 text-xs">
                  <div>
                    <span className="text-stone-500 block">{t('people.drawer.totalEarnedAll')}</span>
                    <span className="font-semibold text-stone-900">{formatINR(totalEarnedAll)}</span>
                  </div>
                  <div>
                    <span className="text-stone-500 block">{t('people.drawer.totalPaidAll')}</span>
                    <span className="font-semibold text-emerald-700">{formatINR(totalPaidAll)}</span>
                  </div>
                  <div>
                    <span className="text-stone-500 block">{t('people.drawer.overallBalanceAll')}</span>
                    <span
                      className={`font-extrabold ${
                        overallBalance > 0
                          ? 'text-amber-800'
                          : overallBalance < 0
                          ? 'text-sky-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {formatINR(overallBalance)}
                    </span>
                  </div>
                  <div>
                    <span className="text-stone-500 block">{t('people.drawer.unallocatedAdvance')}</span>
                    <span className="font-semibold text-sky-700">
                      {formatINR(unallocatedAdvanceTotal)}
                    </span>
                  </div>
                </div>
              </div>

              {/* SECTION: Salary Disbursements with FIFO Allocations & Edit/Delete */}
              <div className="space-y-2">
                <h3 className="text-xs font-bold text-stone-800 uppercase tracking-wider flex items-center gap-1.5">
                  <CreditCard className="h-4 w-4 text-stone-500" />
                  {t('people.drawer.disbursementsCount', { count: payments.length })}
                </h3>

                {payments.length === 0 ? (
                  <div className="text-center py-6 text-xs text-stone-400 border border-dashed border-stone-200 rounded-xl">
                    {t('people.drawer.noPaymentRecords')}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {payments.map((p) => {
                      const isEditing = editingPaymentId === p.id;
                      const isBusy = busyPaymentId === p.id;
                      const modeVal = (p.payment_mode || p.payment_method || 'Bank Transfer') as string;
                      const typeVal = (p.payment_type || 'Salary Payment') as string;
                      const refVal = p.reference_no || p.reference_number;

                      if (isEditing) {
                        return (
                          <div
                            key={p.id}
                            className="border border-amber-300 bg-amber-50/30 rounded-xl p-3 space-y-2.5 text-xs"
                          >
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <div>
                                <label className="block text-[11px] font-semibold text-stone-700 mb-1">
                                  {t('people.drawer.table.amount')}
                                </label>
                                <input
                                  type="number"
                                  min="0.01"
                                  step="0.01"
                                  value={editPayAmount}
                                  onChange={(e) => setEditPayAmount(e.target.value)}
                                  className="w-full rounded-md border border-stone-300 px-2 py-1.5 font-semibold"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-stone-700 mb-1">
                                  {t('people.drawer.table.date')}
                                </label>
                                <DatePicker
                                  value={editPayDate}
                                  onChange={(val) => setEditPayDate(val)}
                                  clearable={false}
                                  className="w-full"
                                  triggerClassName="w-full rounded-md border border-stone-300 p-0.5 text-xs"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-stone-700 mb-1">
                                  {t('people.drawer.table.method')}
                                </label>
                                <select
                                  value={editPayMethod}
                                  onChange={(e) =>
                                    setEditPayMethod(e.target.value as SalaryPaymentMethod)
                                  }
                                  className="w-full rounded-md border border-stone-300 px-2 py-1.5"
                                >
                                  <option value="Bank Transfer">
                                    {t('people.drawer.paymentMethods.Bank Transfer')}
                                  </option>
                                  <option value="UPI">{t('people.drawer.paymentMethods.UPI')}</option>
                                  <option value="Cash">{t('people.drawer.paymentMethods.Cash')}</option>
                                  <option value="Cheque">
                                    {t('people.drawer.paymentMethods.Cheque')}
                                  </option>
                                </select>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <div>
                                <label className="block text-[11px] font-semibold text-stone-700 mb-1">
                                  {t('people.drawer.table.type')}
                                </label>
                                <select
                                  value={editPayType}
                                  onChange={(e) =>
                                    setEditPayType(e.target.value as SalaryPaymentType)
                                  }
                                  className="w-full rounded-md border border-stone-300 px-2 py-1.5"
                                >
                                  <option value="Salary Payment">
                                    {t('people.drawer.paymentTypes.Salary Payment')}
                                  </option>
                                  <option value="Advance Salary">
                                    {t('people.drawer.paymentTypes.Advance Salary')}
                                  </option>
                                  <option value="Settlement">
                                    {t('people.drawer.paymentTypes.Settlement')}
                                  </option>
                                </select>
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-stone-700 mb-1">
                                  {t('people.drawer.table.ref')}
                                </label>
                                <input
                                  type="text"
                                  value={editPayRef}
                                  onChange={(e) => setEditPayRef(e.target.value)}
                                  className="w-full rounded-md border border-stone-300 px-2 py-1.5"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-stone-700 mb-1">
                                  {t('people.financials.fifoModal.notes')}
                                </label>
                                <input
                                  type="text"
                                  value={editPayNotes}
                                  onChange={(e) => setEditPayNotes(e.target.value)}
                                  className="w-full rounded-md border border-stone-300 px-2 py-1.5"
                                />
                              </div>
                            </div>

                            <div className="flex justify-end gap-2 pt-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={isBusy}
                                onClick={() => setEditingPaymentId(null)}
                                className="h-7 text-xs"
                              >
                                {t('people.drawer.cancelEdit')}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                disabled={isBusy}
                                onClick={() => handleSaveEditPayment(p.id)}
                                className="h-7 text-xs bg-amber-600 hover:bg-amber-700 text-white"
                              >
                                {t('people.drawer.savePayment')}
                              </Button>
                            </div>
                          </div>
                        );
                      }

                      return (
                        <div
                          key={p.id}
                          className="border border-stone-200 rounded-xl p-3 bg-white hover:border-stone-300 transition text-xs space-y-2"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-bold text-stone-900">
                                  {p.payment_date}
                                </span>
                                <span className="text-[11px] font-medium text-stone-700 bg-stone-100 px-2 py-0.5 rounded">
                                  {t(`people.drawer.paymentTypes.${typeVal}` as any) || typeVal}
                                </span>
                                <span className="text-[11px] text-stone-500">
                                  {t(`people.drawer.paymentMethods.${modeVal}` as any) || modeVal}
                                </span>
                              </div>
                              {(refVal || p.notes) && (
                                <div className="text-[11px] text-stone-500 mt-1">
                                  {refVal && <span className="font-mono mr-2">{refVal}</span>}
                                  {p.notes && <span>{p.notes}</span>}
                                </div>
                              )}
                            </div>

                            <div className="flex items-center gap-2">
                              <span className="text-sm font-bold text-emerald-700">
                                {formatINR(p.amount)}
                              </span>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => startEditPayment(p)}
                                className="p-1 rounded border border-stone-200 text-stone-600 hover:text-amber-700 hover:border-amber-300"
                                title={t('people.drawer.editPayment')}
                              >
                                <Edit2 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDeletePayment(p)}
                                className="p-1 rounded border border-stone-200 text-stone-600 hover:text-rose-700 hover:border-rose-300"
                                title={t('people.drawer.deletePayment')}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          {/* FIFO Allocations per Payout */}
                          {((p.allocations && p.allocations.length > 0) ||
                            Number(p.unallocated_advance || 0) > 0) && (
                            <div className="pt-2 border-t border-stone-100 flex flex-wrap items-center gap-1.5 text-[11px]">
                              <span className="font-semibold text-stone-500">
                                {t('people.drawer.allocationsLabel')}
                              </span>
                              {(p.allocations || []).map((alloc, idx) => (
                                <span
                                  key={`${p.id}-alloc-${idx}`}
                                  className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-mono"
                                >
                                  {alloc.salary_month || '—'}: {formatINR(alloc.allocated_amount)}
                                </span>
                              ))}
                              {Number(p.unallocated_advance || 0) > 0 && (
                                <span className="px-2 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 font-mono font-semibold">
                                  {t('people.drawer.advanceCarryLabel')}{' '}
                                  {formatINR(Number(p.unallocated_advance))}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* SECTION: Monthly Salary Periods (Independent Monthly Payables) */}
              <div className="space-y-2">
                <h3 className="text-xs font-bold text-stone-800 uppercase tracking-wider flex items-center gap-1.5">
                  <History className="h-4 w-4 text-stone-500" />
                  {t('people.drawer.periodsHistoryCount', { count: salaryPeriods.length })}
                </h3>

                {salaryPeriods.length === 0 ? (
                  <div className="text-center py-6 text-xs text-stone-400 border border-dashed border-stone-200 rounded-xl">
                    {t('people.drawer.noPeriodsYet')}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {salaryPeriods.map((p: any) => {
                      const periodPaid = Number(p.paid_amount ?? p.total_salary_given ?? 0);
                      const periodPending = Number(
                        p.pending_balance ?? p.pending_salary_balance ?? 0
                      );
                      const payStatus =
                        p.payment_status ||
                        (periodPending <= 0
                          ? 'Cleared'
                          : periodPaid > 0
                          ? 'Partial'
                          : 'Pending');

                      return (
                        <div
                          key={p.period_id || p.id}
                          className="border border-stone-200 rounded-xl p-3 bg-white hover:border-stone-300 transition text-xs space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-stone-900 font-mono">
                                {p.salary_month}
                              </span>
                              <Badge
                                variant={p.period_status === 'closed' || p.status === 'closed' ? 'default' : 'outline'}
                                className="text-[10px]"
                              >
                                {p.period_status === 'closed' || p.status === 'closed' ? (
                                  <span className="flex items-center gap-1">
                                    <Lock className="h-2.5 w-2.5" /> {t('people.drawer.closedBadge')}
                                  </span>
                                ) : (
                                  t('people.drawer.draftBadge')
                                )}
                              </Badge>
                              <Badge
                                variant="outline"
                                className={`text-[10px] ${
                                  payStatus === 'Cleared'
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : payStatus === 'Partial'
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : payStatus === 'Overpaid / Advance'
                                    ? 'bg-sky-50 text-sky-800 border-sky-200'
                                    : 'bg-rose-50 text-rose-700 border-rose-200'
                                }`}
                              >
                                {t(`people.financials.paymentStatuses.${payStatus}` as any) || payStatus}
                              </Badge>
                              <span className="text-stone-500">
                                {t('people.drawer.payDaysLabel', { days: p.pay_days })}
                              </span>
                            </div>
                            <div className="text-right">
                              <span className="text-[11px] text-stone-500 mr-1">
                                {t('people.drawer.pendingLabel')}
                              </span>
                              <span
                                className={`font-bold ${
                                  periodPending > 0 ? 'text-amber-800' : 'text-emerald-700'
                                }`}
                              >
                                {formatINR(periodPending)}
                              </span>
                            </div>
                          </div>

                          <div className="grid grid-cols-3 gap-2 pt-1.5 border-t border-stone-100 text-[11px]">
                            <div>
                              <span className="text-stone-400 block">
                                {t('people.drawer.table.grossSalary')}
                              </span>
                              <span className="text-stone-700 font-medium">
                                {formatINR(p.gross_earned_salary)}
                              </span>
                            </div>
                            <div>
                              <span className="text-stone-400 block">
                                {t('people.drawer.table.netEarned')}
                              </span>
                              <span className="text-stone-900 font-semibold">
                                {formatINR(p.net_earned_salary)}
                              </span>
                            </div>
                            <div>
                              <span className="text-stone-400 block">
                                {t('people.drawer.table.paid')}
                              </span>
                              <span className="text-emerald-700 font-semibold">
                                {formatINR(periodPaid)}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: EMPLOYMENT LIFECYCLE & COMPLETE R5 PROFILE */}
          {activeTab === 'history' && (
            <div className="space-y-5 text-xs">
              {/* Employment Lifecycle Timeline */}
              <div className="space-y-2">
                <h3 className="text-xs font-bold text-stone-800 uppercase tracking-wider flex items-center gap-1.5">
                  <History className="h-4 w-4 text-amber-600" />
                  {t('people.drawer.employmentHistory')}
                </h3>

                {history.length === 0 ? (
                  <div className="text-center py-6 text-xs text-stone-400 border border-dashed border-stone-200 rounded-xl">
                    {t('people.drawer.noEmploymentHistory')}
                  </div>
                ) : (
                  <div className="space-y-2 border-l-2 border-amber-200 pl-4 ml-2">
                    {history.map((ev) => (
                      <div
                        key={ev.id}
                        className="relative rounded-xl border border-stone-200 bg-white p-3 space-y-1"
                      >
                        <span className="absolute -left-[23px] top-4 h-3 w-3 rounded-full bg-amber-500 border-2 border-white" />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-stone-900">
                            {t(`people.drawer.historyEvents.${ev.event_type}` as any) || ev.event_type}
                          </span>
                          <span className="text-[11px] font-mono text-stone-500">
                            {t('people.drawer.effectiveDate', { date: ev.effective_date })}
                          </span>
                        </div>
                        {(ev.previous_status || ev.new_status) && (
                          <div className="text-[11px] text-stone-600">
                            {ev.previous_status
                              ? `${t(`people.employees.statuses.${ev.previous_status}` as any)} → `
                              : ''}
                            {ev.new_status
                              ? t(`people.employees.statuses.${ev.new_status}` as any)
                              : ''}
                          </div>
                        )}
                        {ev.notes && <p className="text-[11px] text-stone-500">{ev.notes}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Profile & Shift Details */}
              <div className="rounded-xl border border-stone-200 bg-stone-50/50 p-3.5 space-y-2.5">
                <h4 className="font-bold text-stone-800 flex items-center gap-1.5">
                  <Clock className="h-4 w-4 text-stone-500" />
                  {t('people.drawer.profileSummary')}
                </h4>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <span className="text-stone-400 block">{t('people.drawer.joiningDateLabel')}</span>
                    <span className="font-mono font-semibold text-stone-800">
                      {employee?.joining_date || t('people.drawer.noDetails')}
                    </span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">{t('people.drawer.lastWorkingDate')}</span>
                    <span className="font-mono font-semibold text-stone-800">
                      {employee?.leaving_date || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">{t('people.drawer.shiftAssigned')}</span>
                    <span className="font-semibold text-stone-800">
                      {employee?.assigned_shift
                        ? `${getLocalizedMasterName(employee.assigned_shift, locale)} (${String(
                            employee.assigned_shift.start_time
                          ).slice(0, 5)}–${String(employee.assigned_shift.end_time).slice(0, 5)})`
                        : t('people.employees.noShift')}
                    </span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">{t('people.modal.employmentType')}</span>
                    <span className="font-semibold text-stone-800">
                      {employee?.employment_type
                        ? t(`people.employees.employmentTypes.${employee.employment_type}` as any)
                        : t('people.drawer.noDetails')}
                    </span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">{t('people.modal.email')}</span>
                    <span className="text-stone-800">
                      {employee?.email || t('people.drawer.noDetails')}
                    </span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">{t('people.modal.dateOfBirth')}</span>
                    <span className="font-mono text-stone-800">
                      {employee?.date_of_birth || t('people.drawer.noDetails')}
                    </span>
                  </div>
                </div>
                {employee?.permanent_address && (
                  <div className="text-[11px] pt-1 border-t border-stone-200/70">
                    <span className="text-stone-400 block">{t('people.modal.permanentAddress')}</span>
                    <span className="text-stone-800">{employee.permanent_address}</span>
                  </div>
                )}
              </div>

              {/* Bank Info */}
              <div className="rounded-xl border border-stone-200 bg-white p-3.5 space-y-2">
                <h4 className="font-bold text-stone-800 flex items-center gap-1.5">
                  <Landmark className="h-4 w-4 text-stone-500" />
                  {t('people.drawer.bankInfo')}
                </h4>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <span className="text-stone-400 block">{t('people.modal.bankName')}</span>
                    <span className="text-stone-800">
                      {employee?.bank_details?.bank_name || t('people.drawer.noDetails')}
                    </span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">{t('people.modal.bankBranch')}</span>
                    <span className="text-stone-800">
                      {employee?.bank_details?.bank_branch || t('people.drawer.noDetails')}
                    </span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">{t('people.modal.accountNumber')}</span>
                    <span className="font-mono text-stone-800">
                      {employee?.bank_details?.account_number || t('people.drawer.noDetails')}
                    </span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">{t('people.modal.ifscCode')}</span>
                    <span className="font-mono text-stone-800">
                      {employee?.bank_details?.ifsc_code || t('people.drawer.noDetails')}
                    </span>
                  </div>
                </div>
              </div>

              {/* Emergency & Reference */}
              <div className="rounded-xl border border-stone-200 bg-white p-3.5 space-y-2">
                <h4 className="font-bold text-stone-800 flex items-center gap-1.5">
                  <PhoneCall className="h-4 w-4 text-stone-500" />
                  {t('people.drawer.emergencyInfo')}
                </h4>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <span className="text-stone-400 block">{t('people.modal.emergencyName')}</span>
                    <span className="text-stone-800">
                      {employee?.emergency_contact_name || t('people.drawer.noDetails')}
                      {employee?.emergency_contact_relation
                        ? ` (${employee.emergency_contact_relation})`
                        : ''}
                    </span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">{t('people.modal.emergencyMobile')}</span>
                    <span className="font-mono text-stone-800">
                      {employee?.emergency_mobile || t('people.drawer.noDetails')}
                    </span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">{t('people.modal.referenceName')}</span>
                    <span className="text-stone-800">
                      {employee?.reference_name || t('people.drawer.noDetails')}
                    </span>
                  </div>
                  <div>
                    <span className="text-stone-400 block">{t('people.modal.referenceNumber')}</span>
                    <span className="font-mono text-stone-800">
                      {employee?.reference_number || t('people.drawer.noDetails')}
                    </span>
                  </div>
                </div>
              </div>

              {/* Documents Checklist */}
              <div className="rounded-xl border border-stone-200 bg-white p-3.5 space-y-2">
                <h4 className="font-bold text-stone-800 flex items-center gap-1.5">
                  <FileCheck2 className="h-4 w-4 text-stone-500" />
                  {t('people.drawer.documentsStatus')}
                </h4>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  {[
                    { label: t('people.modal.aadhaarUploaded'), ok: Boolean(employee?.aadhaar_uploaded) },
                    { label: t('people.modal.photoUploaded'), ok: Boolean(employee?.photo_uploaded) },
                    { label: t('people.modal.panUploaded'), ok: Boolean(employee?.pan_uploaded) },
                    { label: t('people.modal.fingerprintAdded'), ok: Boolean(employee?.fingerprint_added) },
                  ].map((d, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between p-2 rounded-lg border border-stone-100 bg-stone-50"
                    >
                      <span className="text-stone-700">{d.label}</span>
                      <Badge
                        variant="outline"
                        className={
                          d.ok
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px]'
                            : 'bg-stone-100 text-stone-500 border-stone-200 text-[10px]'
                        }
                      >
                        {d.ok ? t('people.modal.verified') : t('people.modal.pending')}
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: UNIFORM CUSTODY & EXIT CLEARANCE */}
          {activeTab === 'uniform' && (
            <div className="space-y-4">
              <div className="p-3 bg-stone-50 rounded-xl border border-stone-200 flex items-center justify-between text-xs">
                <div>
                  <span className="text-stone-500 block text-[11px]">
                    {t('people.drawer.totalPiecesCustody')}
                  </span>
                  <span className="text-base font-bold text-stone-900 mt-0.5 block">
                    {t('people.drawer.itemsLabel', { count: totalIssuedUniforms })}
                  </span>
                </div>
                <Badge variant={totalIssuedUniforms === 0 ? 'success' : 'default'}>
                  {totalIssuedUniforms === 0
                    ? t('people.drawer.clearForExit')
                    : t('people.drawer.pendingReturn')}
                </Badge>
              </div>

              {uniformItems.length === 0 ? (
                <div className="text-center py-8 text-xs text-stone-400 border border-dashed border-stone-200 rounded-xl">
                  {t('people.drawer.noUniformRecords')}
                </div>
              ) : (
                <div className="space-y-2">
                  {uniformItems.map((u) => (
                    <div
                      key={u.id}
                      className="p-3 bg-white border border-stone-200 rounded-xl flex items-center justify-between text-xs"
                    >
                      <div>
                        <span className="font-semibold text-stone-900">
                          {getLocalizedMasterName(u.item, locale) ||
                            t('people.drawer.uniformItemFallback')}
                        </span>
                        <div className="text-[11px] text-stone-500 mt-0.5">
                          {t('people.drawer.issuedQty', {
                            date: u.issue_date,
                            qty: u.quantity,
                          })}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge
                          variant={u.status === 'Issued' ? 'warning' : 'outline'}
                          className="text-[10px]"
                        >
                          {u.status === 'Issued'
                            ? t('people.drawer.issuedStatus')
                            : t('people.drawer.returnedStatus')}
                        </Badge>
                        {u.status === 'Issued' && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleReturnUniformItem(u.id, u.item_id, u.quantity)}
                            className="text-xs h-7"
                          >
                            {t('people.drawer.returnAction')}
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* FIFO Payout Modal inside Drawer */}
      {showFifoPayoutModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-stone-900/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl border border-stone-200 overflow-hidden flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between border-b border-stone-100 px-5 py-4 bg-stone-50">
              <div>
                <h3 className="text-base font-bold text-stone-900">
                  {t('people.financials.fifoModal.title')}
                </h3>
                <p className="text-xs text-stone-500">{employee?.name}</p>
              </div>
              <button
                type="button"
                onClick={() => setShowFifoPayoutModal(false)}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitFifoPayout} className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-stone-700 mb-1">
                    {t('people.financials.fifoModal.date')}
                  </label>
                  <DatePicker
                    required
                    value={payoutDate}
                    onChange={(val) => setPayoutDate(val)}
                    clearable={false}
                    className="w-full"
                    triggerClassName="w-full rounded-lg border border-stone-300 p-0.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-stone-700 mb-1">
                    {t('people.financials.fifoModal.amount')}
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={payoutAmount}
                    onChange={(e) => setPayoutAmount(e.target.value)}
                    className="w-full rounded-lg border border-stone-300 px-3 py-2 font-bold text-stone-900 focus:border-amber-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-stone-700 mb-1">
                    {t('people.financials.fifoModal.paymentType')}
                  </label>
                  <select
                    value={payoutType}
                    onChange={(e) => setPayoutType(e.target.value as SalaryPaymentType)}
                    className="w-full rounded-lg border border-stone-300 px-3 py-2"
                  >
                    <option value="Salary Payment">
                      {t('people.drawer.paymentTypes.Salary Payment')}
                    </option>
                    <option value="Advance Salary">
                      {t('people.drawer.paymentTypes.Advance Salary')}
                    </option>
                    <option value="Settlement">
                      {t('people.drawer.paymentTypes.Settlement')}
                    </option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-stone-700 mb-1">
                    {t('people.financials.fifoModal.paymentMethod')}
                  </label>
                  <select
                    value={payoutMethod}
                    onChange={(e) => setPayoutMethod(e.target.value as SalaryPaymentMethod)}
                    className="w-full rounded-lg border border-stone-300 px-3 py-2"
                  >
                    <option value="Bank Transfer">
                      {t('people.drawer.paymentMethods.Bank Transfer')}
                    </option>
                    <option value="UPI">{t('people.drawer.paymentMethods.UPI')}</option>
                    <option value="Cash">{t('people.drawer.paymentMethods.Cash')}</option>
                    <option value="Cheque">{t('people.drawer.paymentMethods.Cheque')}</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-stone-700 mb-1">
                  {t('people.financials.fifoModal.referenceNo')}
                </label>
                <input
                  type="text"
                  value={payoutRef}
                  onChange={(e) => setPayoutRef(e.target.value)}
                  placeholder={t('people.financials.fifoModal.referencePlaceholder')}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2"
                />
              </div>

              <div>
                <label className="block font-semibold text-stone-700 mb-1">
                  {t('people.financials.fifoModal.notes')}
                </label>
                <textarea
                  rows={2}
                  value={payoutNotes}
                  onChange={(e) => setPayoutNotes(e.target.value)}
                  placeholder={t('people.financials.fifoModal.notesPlaceholder')}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2"
                />
              </div>

              {/* Automatic FIFO Allocation Preview */}
              <div className="rounded-xl border border-stone-200 bg-stone-50 p-3 space-y-2">
                <div className="font-bold text-stone-800">
                  {t('people.financials.fifoModal.previewTitle')}
                </div>
                {Number(payoutAmount) <= 0 ? (
                  <p className="text-[11px] text-stone-500">
                    {t('people.financials.fifoModal.enterAmountHint')}
                  </p>
                ) : preview.items.length === 0 ? (
                  <p className="text-[11px] text-sky-700">
                    {t('people.financials.fifoModal.noUnpaidMonths')}
                  </p>
                ) : (
                  <div className="space-y-1">
                    {preview.items.map((it) => (
                      <div key={it.month} className="flex justify-between text-[11px]">
                        <span className="font-mono text-stone-700">{it.month}</span>
                        <span className="font-semibold text-emerald-700">
                          {formatINR(it.allocated)}
                        </span>
                      </div>
                    ))}
                    {preview.advanceCarry > 0 && (
                      <div className="flex justify-between text-[11px] pt-1 border-t border-stone-200 font-semibold text-sky-700">
                        <span>{t('people.financials.fifoModal.previewAdvance')}</span>
                        <span>{formatINR(preview.advanceCarry)}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-stone-100">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowFifoPayoutModal(false)}
                  disabled={savingPayout}
                >
                  {t('people.financials.fifoModal.cancel')}
                </Button>
                <Button
                  type="submit"
                  disabled={savingPayout || Number(payoutAmount) <= 0}
                  className="bg-amber-600 hover:bg-amber-700 text-white font-semibold"
                >
                  {savingPayout
                    ? t('people.financials.fifoModal.submitting')
                    : Number(payoutAmount) > 0
                    ? t('people.financials.fifoModal.submit', {
                        amount: formatINR(Number(payoutAmount)),
                      })
                    : t('people.financials.fifoModal.submitEmpty')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
