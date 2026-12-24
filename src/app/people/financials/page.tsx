'use client';

import React, { Suspense, useState, useEffect, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { DatePicker } from '@/components/ui/DatePicker';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { formatINR, getTodayBusinessDate } from '@/lib/utils';
import { createClient } from '@/lib/supabase/client';
import {
  EmployeeSalarySummaryRow,
  SalaryPaymentMethod,
  SalaryPaymentType,
} from '@/lib/types/database';
import { StaffLedgerDrawer } from '@/components/people/StaffLedgerDrawer';
import { MultiMonthSalarySummary } from '@/components/people/MultiMonthSalarySummary';
import { HousekeepingCapBanner } from '@/components/people/HousekeepingCapBanner';
import type { HousekeepingCapSummary } from '@/lib/attendance/payable-rules';
import {
  Wallet,
  Banknote,
  RefreshCw,
  Search,
  Filter,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
  CheckCircle2,
  Lock,
  Eye,
  SlidersHorizontal,
  X,
  CalendarRange,
  Table2,
  Info,
} from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { useAppRole } from '@/components/layout/AppShell';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { handleTabListKeyDown, handleInteractiveRowKeyDown } from '@/hooks/useListKeyboardNav';

type ExtendedSalarySummaryRow = EmployeeSalarySummaryRow;

interface EmployeeOption {
  id: string;
  name: string;
  petpooja_emp_id?: number | null;
  employee_code?: string | null;
  employment_status: string;
  is_attendance_exempt?: boolean;
  is_contractor_aggregate?: boolean;
  total_balance?: number;
}

export default function StaffFinancialsPage() {
  return (
    <Suspense fallback={null}>
      <StaffFinancialsPageContent />
    </Suspense>
  );
}

function StaffFinancialsPageContent() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const searchParams = useSearchParams();
  const viewParam = searchParams.get('view');
  const actionParam = searchParams.get('action');
  const { role } = useAppRole();
  const isAdmin = role === 'Admin';
  const supabase = createClient();

  const defaultMonth = () => getTodayBusinessDate().slice(0, 7);

  const [activeView, setActiveView] = useState<'monthly' | 'multiMonth'>(
    viewParam === 'multiMonth' ? 'multiMonth' : 'monthly'
  );

  useEffect(() => {
    if (viewParam === 'monthly' || viewParam === 'multiMonth') {
      setActiveView(viewParam);
    }
  }, [viewParam]);
  const [salaryMonth, setSalaryMonth] = useState(defaultMonth);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const [rows, setRows] = useState<ExtendedSalarySummaryRow[]>([]);
  const [housekeepingCap, setHousekeepingCap] = useState<HousekeepingCapSummary | null>(null);
  const [summary, setSummary] = useState<{
    totalDue: number;
    totalGiven: number;
    pendingBalance: number;
    netEarned: number;
    totalDeductions: number;
    staffCount: number;
  }>({
    totalDue: 0,
    totalGiven: 0,
    pendingBalance: 0,
    netEarned: 0,
    totalDeductions: 0,
    staffCount: 0,
  });

  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterPendingOnly, setFilterPendingOnly] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Drawer & Edit Period Modal
  const [drawerEmployeeId, setDrawerEmployeeId] = useState<string | null>(null);
  const [editingPeriod, setEditingPeriod] = useState<ExtendedSalarySummaryRow | null>(null);
  const [editDeductions, setEditDeductions] = useState<number>(0);
  const [editWeeklyOff, setEditWeeklyOff] = useState<number | null>(null);
  const [editNotes, setEditNotes] = useState<string>('');
  const [savingEdit, setSavingEdit] = useState(false);

  // FIFO Payout Modal State
  const [fifoModalOpen, setFifoModalOpen] = useState(false);
  const [employeeOptions, setEmployeeOptions] = useState<EmployeeOption[]>([]);
  const [fifoEmployeeId, setFifoEmployeeId] = useState<string>('');
  const [fifoEmployeePeriods, setFifoEmployeePeriods] = useState<ExtendedSalarySummaryRow[]>([]);
  const [fifoEmployeeOverallBalance, setFifoEmployeeOverallBalance] = useState<number>(0);
  const [loadingFifoPeriods, setLoadingFifoPeriods] = useState(false);
  const [payoutDate, setPayoutDate] = useState<string>(() => getTodayBusinessDate());
  const [payoutAmount, setPayoutAmount] = useState<string>('');
  const [payoutType, setPayoutType] = useState<SalaryPaymentType>('Salary Payment');
  const [payoutMethod, setPayoutMethod] = useState<SalaryPaymentMethod>('Bank Transfer');
  const [payoutRef, setPayoutRef] = useState<string>('');
  const [payoutNotes, setPayoutNotes] = useState<string>('');
  const [savingPayout, setSavingPayout] = useState(false);
  const [payoutError, setPayoutError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/people/salary/periods?salary_month=${encodeURIComponent(salaryMonth)}`, {
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load salary data.');

      setRows(data.rows || []);
      setHousekeepingCap(data.housekeepingCap || null);
      setSummary(
        data.summary || {
          totalDue: 0,
          totalGiven: 0,
          pendingBalance: 0,
          netEarned: 0,
          totalDeductions: 0,
          staffCount: 0,
        }
      );
    } catch (err: any) {
      console.error(err);
      setMessage({
        type: 'error',
        text: t('people.financials.loadFailed', { error: err.message || '' }),
      });
    } finally {
      setLoading(false);
    }
  }, [salaryMonth, t]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Load employee list for FIFO modal selector when needed
  const ensureEmployeeOptionsLoaded = useCallback(async () => {
    try {
      const res = await fetch('/api/people/employees', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && Array.isArray(data.employees)) {
        setEmployeeOptions(
          data.employees.filter((e: EmployeeOption) => !e.is_attendance_exempt)
        );
      }
    } catch (err) {
      console.error('Failed to load employee options:', err);
    }
  }, []);

  const loadEmployeeFifoPeriods = useCallback(
    async (empId: string) => {
      if (!empId) {
        setFifoEmployeePeriods([]);
        setFifoEmployeeOverallBalance(0);
        return;
      }
      setLoadingFifoPeriods(true);
      try {
        const [empRes, perRes] = await Promise.all([
          fetch(`/api/people/employees?id=${encodeURIComponent(empId)}`, { cache: 'no-store' }),
          fetch(`/api/people/salary/periods?employee_id=${encodeURIComponent(empId)}`, {
            cache: 'no-store',
          }),
        ]);

        let periods: ExtendedSalarySummaryRow[] = [];
        if (perRes.ok) {
          const perData = await perRes.json();
          periods = Array.isArray(perData.rows) ? perData.rows : [];
        }
        if (periods.length <= 1) {
          const { data: viewRows } = await supabase
            .from('employee_salary_summary')
            .select('*')
            .eq('employee_id', empId)
            .order('salary_month', { ascending: true });
          if (Array.isArray(viewRows) && viewRows.length >= periods.length) {
            periods = viewRows as ExtendedSalarySummaryRow[];
          }
        }
        setFifoEmployeePeriods(periods);

        let overall = 0;
        if (empRes.ok) {
          const empData = await empRes.json();
          if (empData.financialSummary?.totalBalance !== undefined) {
            overall = Number(empData.financialSummary.totalBalance);
          } else {
            overall = periods.reduce(
              (sum, p) => sum + Number(p.pending_balance ?? p.pending_salary_balance ?? 0),
              0
            );
          }
        } else {
          overall = periods.reduce(
            (sum, p) => sum + Number(p.pending_balance ?? p.pending_salary_balance ?? 0),
            0
          );
        }

        const roundedOverall = Math.round(overall * 100) / 100;
        setFifoEmployeeOverallBalance(roundedOverall);
        setPayoutAmount(roundedOverall > 0 ? String(roundedOverall) : '');
      } catch (err) {
        console.error('Failed to load employee FIFO periods:', err);
      } finally {
        setLoadingFifoPeriods(false);
      }
    },
    [supabase]
  );

  const openFifoPayoutModal = async (preselectedRow?: ExtendedSalarySummaryRow | null) => {
    setPayoutError(null);
    setPayoutDate(getTodayBusinessDate());
    setPayoutType('Salary Payment');
    setPayoutMethod('Bank Transfer');
    setPayoutRef('');
    setPayoutNotes('');
    setFifoModalOpen(true);

    ensureEmployeeOptionsLoaded();

    if (preselectedRow?.employee_id) {
      setFifoEmployeeId(preselectedRow.employee_id);
      await loadEmployeeFifoPeriods(preselectedRow.employee_id);
    } else {
      setFifoEmployeeId('');
      setFifoEmployeePeriods([]);
      setFifoEmployeeOverallBalance(0);
      setPayoutAmount('');
    }
  };

  useModalKeyboard(fifoModalOpen, () => {
    if (!savingPayout) setFifoModalOpen(false);
  });

  useEffect(() => {
    if (actionParam === 'pay' && !loading) {
      void openFifoPayoutModal(null);
      const params = new URLSearchParams(window.location.search);
      params.delete('action');
      const qs = params.toString();
      router.replace(qs ? `/people/financials?${qs}` : '/people/financials', { scroll: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionParam, loading, router]);
  useModalKeyboard(Boolean(editingPeriod), () => {
    if (!savingEdit) setEditingPeriod(null);
  });

  const handlePrevMonth = () => {
    const [yearStr, monthStr] = salaryMonth.split('-');
    let year = parseInt(yearStr, 10);
    let month = parseInt(monthStr, 10);
    month -= 1;
    if (month < 1) {
      month = 12;
      year -= 1;
    }
    setSalaryMonth(`${year}-${String(month).padStart(2, '0')}`);
  };

  const handleNextMonth = () => {
    const [yearStr, monthStr] = salaryMonth.split('-');
    let year = parseInt(yearStr, 10);
    let month = parseInt(monthStr, 10);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    setSalaryMonth(`${year}-${String(month).padStart(2, '0')}`);
  };

  const handleSyncAttendance = async () => {
    setSyncing(true);
    setMessage(null);
    try {
      const res = await fetch('/api/people/salary/periods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync', salary_month: salaryMonth }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sync failed.');

      setMessage({ type: 'success', text: data.message || t('people.financials.syncSuccess') });
      await loadData();
      setRefreshNonce((n) => n + 1);
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || t('people.financials.syncFailed') });
    } finally {
      setSyncing(false);
    }
  };

  const handleClosePeriod = async () => {
    if (!confirm(t('people.financials.closeConfirm', { month: salaryMonth }))) {
      return;
    }
    setClosing(true);
    setMessage(null);
    try {
      const res = await fetch('/api/people/salary/periods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'close', salary_month: salaryMonth }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Close period failed.');

      setMessage({ type: 'success', text: data.message || t('people.financials.closeSuccess') });
      await loadData();
      setRefreshNonce((n) => n + 1);
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || t('people.financials.closeFailed') });
    } finally {
      setClosing(false);
    }
  };

  const handleSaveEditPeriod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPeriod) return;
    setSavingEdit(true);
    try {
      const res = await fetch('/api/people/salary/periods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update',
          period_id: editingPeriod.period_id,
          manual_deductions: editDeductions,
          allotted_weekly_off: editWeeklyOff,
          notes: editNotes,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Update failed.');

      setMessage({
        type: 'success',
        text: t('people.financials.deductionUpdated', { name: editingPeriod.employee_name }),
      });
      setEditingPeriod(null);
      await loadData();
      setRefreshNonce((n) => n + 1);
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || t('people.financials.updateFailed') });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSubmitFifoPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fifoEmployeeId) {
      setPayoutError(t('people.financials.fifoModal.errorEmployee'));
      return;
    }
    const numAmt = Number(payoutAmount);
    if (!numAmt || numAmt <= 0) {
      setPayoutError(t('people.financials.fifoModal.errorAmount'));
      return;
    }

    setSavingPayout(true);
    setPayoutError(null);
    try {
      const res = await fetch('/api/people/salary/payments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employee_id: fifoEmployeeId,
          payment_date: payoutDate,
          amount: numAmt,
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

      setFifoModalOpen(false);
      setMessage({ type: 'success', text: t('people.financials.fifoModal.success') });
      await loadData();
      setRefreshNonce((n) => n + 1);
    } catch (err: any) {
      setPayoutError(err.message || 'Failed to record payout');
    } finally {
      setSavingPayout(false);
    }
  };

  // Compute chronological FIFO preview
  const computeFifoPreview = (amountVal: number) => {
    let remaining = Math.max(0, amountVal);
    const unpaidChronological = [...fifoEmployeePeriods]
      .filter((p) => Number(p.pending_balance ?? p.pending_salary_balance ?? 0) > 0)
      .sort((a, b) => a.salary_month.localeCompare(b.salary_month));

    const items: { month: string; pending: number; allocated: number }[] = [];
    for (const p of unpaidChronological) {
      if (remaining <= 0) break;
      const owed = Math.max(0, Number(p.pending_balance ?? p.pending_salary_balance ?? 0));
      if (owed <= 0) continue;
      const alloc = Math.min(remaining, owed);
      items.push({ month: p.salary_month, pending: owed, allocated: alloc });
      remaining = Math.round((remaining - alloc) * 100) / 100;
    }
    return { items, advanceCarry: remaining };
  };

  const fifoPreview = computeFifoPreview(Number(payoutAmount) || 0);

  // Filter rows
  const filteredRows = rows.filter((r) => {
    const q = searchQuery.toLowerCase();
    const matchesSearch =
      !q ||
      r.employee_name.toLowerCase().includes(q) ||
      ((r as any).employee_name_hi || '').toLowerCase().includes(q) ||
      (r.employee_code && r.employee_code.toLowerCase().includes(q)) ||
      (r.department_name && r.department_name.toLowerCase().includes(q)) ||
      (r.contractor_name && r.contractor_name.toLowerCase().includes(q));

    const bal = Number(r.pending_balance ?? r.pending_salary_balance ?? 0);
    if (filterPendingOnly) {
      return matchesSearch && bal > 0;
    }
    return matchesSearch;
  });

  const isPeriodClosed = rows.length > 0 && rows.every((r) => r.period_status === 'closed');

  return (
    <div className="space-y-6 max-w-full overflow-x-hidden">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-stone-900 flex items-center gap-2">
            <Wallet className="h-6 w-6 text-amber-600 shrink-0" />
            <span>{t('people.financials.title')}</span>
          </h1>
          <p className="text-sm text-stone-500">{t('people.financials.subtitle')}</p>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            onClick={() => openFifoPayoutModal(null)}
            className="bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold gap-1.5"
          >
            <Banknote className="h-3.5 w-3.5" />
            {t('people.financials.recordPayout')}
          </Button>

          {activeView === 'monthly' && (
            <>
              <div className="flex items-center bg-white border border-stone-200 rounded-lg p-1 shadow-xs">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handlePrevMonth}
                  className="h-7 w-7 p-0 border-0 hover:bg-stone-100"
                  title={t('people.financials.prevMonth')}
                  aria-label={t('people.financials.prevMonth')}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <input
                  type="month"
                  value={salaryMonth}
                  onChange={(e) => setSalaryMonth(e.target.value)}
                  aria-label={t('people.financials.salaryMonth')}
                  className="px-2 text-xs font-bold text-stone-900 bg-transparent border-0 focus:outline-none cursor-pointer"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleNextMonth}
                  className="h-7 w-7 p-0 border-0 hover:bg-stone-100"
                  title={t('people.financials.nextMonth')}
                  aria-label={t('people.financials.nextMonth')}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleSyncAttendance}
                disabled={syncing || isPeriodClosed}
                className="text-xs font-semibold"
              >
                <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? t('people.financials.syncing') : t('people.financials.syncAttendance')}
              </Button>

              {!isPeriodClosed ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={handleClosePeriod}
                  disabled={closing || rows.length === 0}
                  className="bg-stone-800 hover:bg-stone-900 text-white text-xs font-semibold"
                >
                  <Lock className="h-3.5 w-3.5 mr-1.5" />
                  {closing ? t('people.financials.closing') : t('people.financials.closePeriod')}
                </Button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <Badge
                    variant="default"
                    className="py-1 px-2.5 text-xs bg-stone-100 text-stone-700 border border-stone-300"
                  >
                    <Lock className="h-3 w-3 mr-1 text-stone-500" />
                    {t('people.financials.periodClosed')}
                  </Badge>
                  {isAdmin && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={closing}
                      onClick={async () => {
                        if (!confirm(t('people.financials.reopenConfirm', { month: salaryMonth }))) {
                          return;
                        }
                        setClosing(true);
                        setMessage(null);
                        try {
                          const res = await fetch('/api/people/salary/periods', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ action: 'reopen', salary_month: salaryMonth }),
                          });
                          const data = await res.json();
                          if (!res.ok) throw new Error(data.error || 'Reopen failed.');
                          setMessage({
                            type: 'success',
                            text: t('people.financials.reopenSuccess', { month: salaryMonth }),
                          });
                          await loadData();
                          setRefreshNonce((n) => n + 1);
                        } catch (err: any) {
                          setMessage({
                            type: 'error',
                            text: err.message || t('people.financials.updateFailed'),
                          });
                        } finally {
                          setClosing(false);
                        }
                      }}
                      className="text-xs font-semibold"
                    >
                      {closing ? t('people.financials.reopening') : t('people.financials.reopenPeriod')}
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* View Switcher Tabs */}
      <div
        role="tablist"
        aria-label={t('people.financials.title')}
        onKeyDown={(e) =>
          handleTabListKeyDown(e, ['monthly', 'multiMonth'] as const, activeView, setActiveView)
        }
        className="flex items-center gap-1 border-b border-stone-200 overflow-x-auto scrollbar-none"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeView === 'monthly'}
          onClick={() => setActiveView('monthly')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 whitespace-nowrap cursor-pointer shrink-0 flex items-center gap-1.5 transition-colors ${
            activeView === 'monthly'
              ? 'border-amber-600 text-amber-800 bg-white rounded-t-lg'
              : 'border-transparent text-stone-500 hover:text-stone-800'
          }`}
        >
          <Table2 className="h-3.5 w-3.5" />
          {t('people.financials.tabs.monthlyRegister')}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeView === 'multiMonth'}
          onClick={() => setActiveView('multiMonth')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 whitespace-nowrap cursor-pointer shrink-0 flex items-center gap-1.5 transition-colors ${
            activeView === 'multiMonth'
              ? 'border-amber-600 text-amber-800 bg-white rounded-t-lg'
              : 'border-transparent text-stone-500 hover:text-stone-800'
          }`}
        >
          <CalendarRange className="h-3.5 w-3.5" />
          {t('people.financials.tabs.multiMonthSummary')}
        </button>
      </div>

      {/* Notifications */}
      {message && (
        <div
          role="status"
          aria-live="polite"
          className={`p-3 rounded-xl text-sm font-medium flex items-center justify-between gap-2 ${
            message.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
              : 'bg-rose-50 text-rose-800 border border-rose-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {message.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
            )}
            <span>{message.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setMessage(null)}
            aria-label={t('people.financials.fifoModal.cancel')}
            className="text-stone-400 hover:text-stone-600"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* VIEW 1: MONTHLY REGISTER */}
      {activeView === 'monthly' && (
        <div role="tabpanel" className="space-y-6">
          {/* Top Executive KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
            <Card className="border-stone-200 shadow-xs">
              <CardContent className="p-4">
                <span className="text-xs font-semibold text-stone-500 block uppercase tracking-wider">
                  {t('people.financials.kpi.totalDue')}
                </span>
                <div className="text-2xl font-bold text-stone-900 mt-1">
                  {formatINR(summary.totalDue)}
                </div>
                <span className="text-[11px] text-stone-500 block mt-0.5">
                  {t('people.financials.accruedFor', { count: summary.staffCount })}
                </span>
              </CardContent>
            </Card>

            <Card className="border-stone-200 shadow-xs">
              <CardContent className="p-4">
                <span className="text-xs font-semibold text-stone-500 block uppercase tracking-wider">
                  {t('people.financials.kpi.totalDisbursed')}
                </span>
                <div className="text-2xl font-bold text-emerald-700 mt-1">
                  {formatINR(summary.totalGiven)}
                </div>
                <span className="text-[11px] text-stone-500 block mt-0.5">
                  {t('people.financials.disbursedIn', { month: salaryMonth })}
                </span>
              </CardContent>
            </Card>

            <Card className="border-amber-300 bg-amber-50/40 shadow-xs">
              <CardContent className="p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-amber-800 uppercase tracking-wider">
                    {t('people.financials.kpi.pendingBalance')}
                  </span>
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-200 text-amber-900">
                    {t('people.financials.payableBadge')}
                  </span>
                </div>
                <div className="text-2xl font-extrabold text-amber-800 mt-1">
                  {formatINR(summary.pendingBalance)}
                </div>
                <span className="text-[11px] text-amber-700 block mt-0.5 font-medium">
                  {t('people.financials.outstandingDesc')}
                </span>
              </CardContent>
            </Card>

            <Card className="border-stone-200 shadow-xs">
              <CardContent className="p-4">
                <span className="text-xs font-semibold text-stone-500 block uppercase tracking-wider">
                  {t('people.financials.table.net')}
                </span>
                <div className="text-2xl font-bold text-stone-900 mt-1">
                  {formatINR(summary.netEarned)}
                </div>
                <span className="text-[11px] text-stone-500 block mt-0.5">
                  {t('people.financials.netOfDeductions', {
                    amount: formatINR(summary.totalDeductions),
                  })}
                </span>
              </CardContent>
            </Card>
          </div>

          {housekeepingCap && (
            <HousekeepingCapBanner summary={housekeepingCap} mode="monthly" />
          )}

          {/* Filter and Table Section */}
          <Card className="border-stone-200 shadow-xs">
            <CardHeader className="pb-3 border-b border-stone-100">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-center gap-2">
                  <CardTitle className="text-base font-bold text-stone-900">
                    {t('people.financials.registerTitle')}
                  </CardTitle>
                  <Badge variant="outline" className="text-xs">
                    {t('people.financials.employeeCount', { count: filteredRows.length })}
                  </Badge>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 sm:flex-initial min-w-[180px]">
                    <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-stone-400" />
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
                      placeholder={t('people.financials.searchStaff')}
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-full rounded-lg border border-stone-200 pl-8 pr-3 py-1.5 text-xs focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500 bg-stone-50/50"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => setFilterPendingOnly(!filterPendingOnly)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${
                      filterPendingOnly
                        ? 'bg-amber-100/70 border-amber-300 text-amber-900 font-semibold'
                        : 'bg-white border-stone-200 text-stone-600 hover:bg-stone-50'
                    }`}
                  >
                    <Filter className="h-3 w-3" />
                    {t('people.financials.pendingOnly')}
                  </button>
                </div>
              </div>
            </CardHeader>

            <CardContent className="p-0">
              {loading ? (
                <div className="py-16 text-center text-stone-400">
                  <RefreshCw className="h-6 w-6 animate-spin mx-auto mb-2 text-amber-500" />
                  <p className="text-sm">{t('people.financials.loading')}</p>
                </div>
              ) : filteredRows.length === 0 ? (
                <div className="py-16 text-center text-stone-400 px-4">
                  <p className="text-sm">{t('people.financials.noRecords')}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleSyncAttendance}
                    className="mt-3 text-xs"
                  >
                    {t('people.financials.syncAttendance')}
                  </Button>
                </div>
              ) : (
                <div
                  tabIndex={0}
                  role="region"
                  aria-label={t('people.financials.registerTitle')}
                  className="overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                >
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-stone-50 border-b border-stone-200 text-stone-600 font-semibold">
                      <tr>
                        <th scope="col" className="p-3">{t('people.financials.table.employee')}</th>
                        <th scope="col" className="p-3">{t('people.financials.table.deptRole')}</th>
                        <th scope="col" className="p-3 text-right">{t('people.financials.table.monthlyBase')}</th>
                        <th scope="col" className="p-3 text-center">{t('people.financials.table.days')}</th>
                        <th scope="col" className="p-3 text-right">{t('people.financials.table.net')}</th>
                        <th scope="col" className="p-3 text-right">{t('people.financials.table.prevPending')}</th>
                        <th scope="col" className="p-3 text-right font-bold text-stone-900">
                          {t('people.financials.table.totalDue')}
                        </th>
                        <th scope="col" className="p-3 text-right text-emerald-700">
                          {t('people.financials.table.paid')}
                        </th>
                        <th scope="col" className="p-3 text-right font-extrabold text-amber-800">
                          {t('people.financials.table.balance')}
                        </th>
                        <th scope="col" className="p-3 text-center">{t('people.financials.table.status')}</th>
                        <th scope="col" className="p-3 text-right">{t('people.financials.table.actions')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {filteredRows.map((r) => {
                        const paidAmt = Number(r.paid_amount ?? r.total_salary_given ?? 0);
                        const pendingBal = Number(r.pending_balance ?? r.pending_salary_balance ?? 0);
                        const isZeroPending = pendingBal === 0;
                        const isAdvance = pendingBal < 0 || r.payment_status === 'Overpaid / Advance';
                        const isPendingClearance =
                          Boolean(r.pending_clearance) ||
                          (r.employment_status !== 'Active' && pendingBal > 0);

                        return (
                          <tr
                            key={r.period_id}
                            data-kbd-row="true"
                            tabIndex={0}
                            className="hover:bg-amber-50/20 transition-colors cursor-pointer group"
                            onClick={() => {
                              if (!r.is_contractor_aggregate) {
                                setDrawerEmployeeId(r.employee_id);
                              }
                            }}
                            onKeyDown={(e) =>
                              handleInteractiveRowKeyDown(
                                e,
                                !r.is_contractor_aggregate
                                  ? () => setDrawerEmployeeId(r.employee_id)
                                  : undefined
                              )
                            }
                          >
                            <td className="p-3 font-semibold text-stone-900 whitespace-nowrap">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span>
                                  {locale === 'hi' && (r as any).employee_name_hi
                                    ? (r as any).employee_name_hi
                                    : r.employee_name}
                                </span>
                                {r.contractor_name && (
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] py-0 px-1 text-purple-700 border-purple-200 bg-purple-50"
                                  >
                                    {t('people.financials.contractor')}
                                  </Badge>
                                )}
                                {r.is_contractor_aggregate && (
                                  <Badge
                                    variant="purple"
                                    className="text-[10px] py-0 px-1"
                                  >
                                    {t('people.financials.contractorAggregate')}
                                  </Badge>
                                )}
                                {isPendingClearance && (
                                  <Badge variant="danger" className="text-[10px] py-0 px-1 font-bold">
                                    {t('people.financials.pendingClearance')}
                                  </Badge>
                                )}
                              </div>
                              {r.employee_code && (
                                <span className="font-mono text-[11px] text-stone-400 block font-normal">
                                  {r.employee_code}
                                </span>
                              )}
                            </td>

                            <td className="p-3 text-stone-600 whitespace-nowrap">
                              <span className="block">
                                {locale === 'hi'
                                  ? r.department_name_hi ||
                                    r.department_name ||
                                    t('people.employees.unassigned')
                                  : r.department_name || t('people.employees.unassigned')}
                              </span>
                              <span className="text-[11px] text-stone-400 block">
                                {locale === 'hi'
                                  ? r.role_name_hi || r.role_name || t('people.employees.staff')
                                  : r.role_name || t('people.employees.staff')}
                              </span>
                            </td>

                            <td className="p-3 text-right font-medium text-stone-700 whitespace-nowrap">
                              {formatINR(r.monthly_salary)}
                            </td>

                            <td className="p-3 text-center whitespace-nowrap">
                              <span className="font-semibold text-stone-800">{r.pay_days}</span>
                              <span className="text-[10px] text-stone-400 block">
                                {r.allotted_weekly_off !== null && r.allotted_weekly_off !== undefined
                                  ? `(${r.present_days}P + ${r.allotted_weekly_off}WO)`
                                  : `(${r.present_days}P + ? WO)`}
                              </span>
                            </td>

                            <td className="p-3 text-right font-medium text-stone-800 whitespace-nowrap">
                              {formatINR(r.net_earned_salary)}
                              {Number(r.total_deductions) > 0 && (
                                <span className="text-[10px] text-rose-600 block">
                                  -{formatINR(r.total_deductions)}
                                </span>
                              )}
                            </td>

                            <td className="p-3 text-right font-medium text-stone-600 whitespace-nowrap">
                              {formatINR(r.previous_pending_salary)}
                            </td>

                            <td className="p-3 text-right font-bold text-stone-900 whitespace-nowrap bg-stone-50/50">
                              {formatINR(r.total_salary_due)}
                            </td>

                            <td className="p-3 text-right font-semibold text-emerald-700 whitespace-nowrap">
                              {formatINR(paidAmt)}
                              {r.payments_count > 0 && (
                                <span className="text-[10px] text-stone-400 block">
                                  {t('people.financials.txnsCount', { count: r.payments_count })}
                                </span>
                              )}
                            </td>

                            <td className="p-3 text-right whitespace-nowrap">
                              <span
                                className={`inline-block px-2 py-1 rounded text-xs font-bold ${
                                  isAdvance
                                    ? 'bg-sky-50 text-sky-800 border border-sky-200'
                                    : isZeroPending
                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                    : 'bg-amber-100 text-amber-900 border border-amber-300'
                                }`}
                              >
                                {formatINR(pendingBal)}
                              </span>
                            </td>

                            <td className="p-3 text-center whitespace-nowrap">
                              <div className="flex flex-col items-center gap-1">
                                <Badge
                                  variant={r.period_status === 'closed' ? 'default' : 'outline'}
                                  className="text-[10px]"
                                >
                                  {r.period_status === 'closed' ? (
                                    <span className="flex items-center gap-1">
                                      <Lock className="h-2.5 w-2.5" /> {t('people.financials.closed')}
                                    </span>
                                  ) : (
                                    t('people.financials.draft')
                                  )}
                                </Badge>
                                {r.payment_status && (
                                  <span
                                    className={`text-[10px] font-semibold ${
                                      r.payment_status === 'Cleared'
                                        ? 'text-emerald-700'
                                        : r.payment_status === 'Overpaid / Advance'
                                        ? 'text-sky-700'
                                        : r.payment_status === 'Partial'
                                        ? 'text-amber-700'
                                        : 'text-rose-700'
                                    }`}
                                  >
                                    {t(`people.financials.paymentStatuses.${r.payment_status}` as any) ||
                                      r.payment_status}
                                  </span>
                                )}
                              </div>
                            </td>

                            <td
                              className="p-3 text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex items-center justify-end gap-1.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  onClick={() => openFifoPayoutModal(r)}
                                  className="h-7 px-2.5 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white"
                                  title={t('people.financials.fifoModal.title')}
                                >
                                  <Banknote className="h-3.5 w-3.5 mr-1" />
                                  {t('people.financials.table.pay')}
                                </Button>

                                {r.period_status === 'draft' && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                      setEditingPeriod(r);
                                      setEditDeductions(Number(r.manual_deductions) || 0);
                                      setEditWeeklyOff(
                                        r.allotted_weekly_off !== null &&
                                          r.allotted_weekly_off !== undefined
                                          ? Number(r.allotted_weekly_off)
                                          : null
                                      );
                                      setEditNotes(r.notes || '');
                                    }}
                                    className="h-7 w-7 p-0 text-stone-500 hover:text-stone-800"
                                    title={t('people.financials.table.editDeductions')}
                                    aria-label={t('people.financials.table.editDeductions')}
                                  >
                                    <SlidersHorizontal className="h-3.5 w-3.5" />
                                  </Button>
                                )}

                                {!r.is_contractor_aggregate && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setDrawerEmployeeId(r.employee_id)}
                                    className="h-7 w-7 p-0 text-stone-500 hover:text-stone-800"
                                    title={t('people.financials.table.viewLedger')}
                                    aria-label={t('people.financials.table.viewLedger')}
                                  >
                                    <Eye className="h-3.5 w-3.5" />
                                  </Button>
                                )}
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
        </div>
      )}

      {/* VIEW 2: MULTI-MONTH DEPARTMENT SUMMARY (PDF VIEW) */}
      {activeView === 'multiMonth' && (
        <div role="tabpanel">
          <MultiMonthSalarySummary
            refreshNonce={refreshNonce}
            onSelectEmployee={(empId) => setDrawerEmployeeId(empId)}
          />
        </div>
      )}

      {/* Automatic FIFO Payout Modal */}
      {fifoModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-3 sm:p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="fifo-payout-modal-title"
        >
          <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl border border-stone-200 overflow-hidden flex flex-col max-h-[92vh]">
            <div className="flex items-center justify-between border-b border-stone-100 px-5 py-4 bg-stone-50">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/15 text-amber-700 shrink-0">
                  <Banknote className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 id="fifo-payout-modal-title" className="text-base font-bold text-stone-900 truncate">
                    {t('people.financials.fifoModal.title')}
                  </h2>
                  <p className="text-[11px] text-stone-500">
                    {t('people.financials.fifoModal.subtitle')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setFifoModalOpen(false)}
                disabled={savingPayout}
                aria-label={t('people.financials.fifoModal.cancel')}
                className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form
              onSubmit={handleSubmitFifoPayout}
              className="flex-1 overflow-y-auto overscroll-contain p-5 space-y-4 text-xs"
            >
              {payoutError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl border border-rose-200 bg-rose-50 text-rose-800 flex items-center gap-2"
                >
                  <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                  <span>{payoutError}</span>
                </div>
              )}

              <div>
                <label htmlFor="fifo-emp-select" className="block font-semibold text-stone-700 mb-1">
                  {t('people.financials.fifoModal.employee')}
                </label>
                <SearchableSelect
                  id="fifo-emp-select"
                  required
                  searchable
                  value={fifoEmployeeId}
                  onChange={(val) => {
                    const nextId = String(val || '');
                    setFifoEmployeeId(nextId);
                    loadEmployeeFifoPeriods(nextId);
                  }}
                  placeholder={t('people.financials.fifoModal.selectEmployee')}
                  aria-label={t('people.financials.fifoModal.employee')}
                  options={employeeOptions.map((emp) => ({
                    value: emp.id,
                    label:
                      locale === 'hi' && (emp as any).name_hi
                        ? (emp as any).name_hi
                        : emp.name,
                    subLabel: [
                      emp.petpooja_emp_id ? `#${emp.petpooja_emp_id}` : '',
                      emp.employment_status !== 'Active'
                        ? t(`people.employees.statuses.${emp.employment_status}` as any) || emp.employment_status
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' · ') || undefined,
                  }))}
                />
              </div>

              {fifoEmployeeId && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/50 px-3.5 py-2.5 flex items-center justify-between">
                  <span className="font-semibold text-amber-900">
                    {t('people.financials.fifoModal.overallBalance')}
                  </span>
                  {loadingFifoPeriods ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-600" />
                  ) : (
                    <span
                      className={`font-extrabold text-sm ${
                        fifoEmployeeOverallBalance > 0
                          ? 'text-amber-900'
                          : fifoEmployeeOverallBalance < 0
                          ? 'text-sky-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {formatINR(fifoEmployeeOverallBalance)}
                    </span>
                  )}
                </div>
              )}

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
                  <label htmlFor="fifo-amount" className="block font-semibold text-stone-700 mb-1">
                    {t('people.financials.fifoModal.amount')}
                  </label>
                  <input
                    id="fifo-amount"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={payoutAmount}
                    onChange={(e) => setPayoutAmount(e.target.value)}
                    placeholder="0.00"
                    className="w-full rounded-lg border border-stone-300 px-3 py-2 font-bold text-stone-900 focus:border-amber-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="fifo-pay-type" className="block font-semibold text-stone-700 mb-1">
                    {t('people.financials.fifoModal.paymentType')}
                  </label>
                  <SearchableSelect
                    id="fifo-pay-type"
                    value={payoutType}
                    onChange={(val) => setPayoutType(val as SalaryPaymentType)}
                    searchable={false}
                    aria-label={t('people.financials.fifoModal.paymentType')}
                    options={[
                      { value: 'Salary Payment', label: t('people.paymentModal.types.Salary Payment') },
                      { value: 'Advance Salary', label: t('people.paymentModal.types.Advance Salary') },
                      { value: 'Settlement', label: t('people.paymentModal.types.Settlement') },
                    ]}
                  />
                </div>

                <div>
                  <label htmlFor="fifo-pay-method" className="block font-semibold text-stone-700 mb-1">
                    {t('people.financials.fifoModal.paymentMethod')}
                  </label>
                  <SearchableSelect
                    id="fifo-pay-method"
                    value={payoutMethod}
                    onChange={(val) => setPayoutMethod(val as SalaryPaymentMethod)}
                    searchable={false}
                    aria-label={t('people.financials.fifoModal.paymentMethod')}
                    options={[
                      { value: 'Bank Transfer', label: t('people.paymentModal.methods.Bank Transfer') },
                      { value: 'UPI', label: t('people.paymentModal.methods.UPI') },
                      { value: 'Cash', label: t('people.paymentModal.methods.Cash') },
                      { value: 'Cheque', label: t('people.paymentModal.methods.Cheque') },
                    ]}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="fifo-ref" className="block font-semibold text-stone-700 mb-1">
                  {t('people.financials.fifoModal.referenceNo')}
                </label>
                <input
                  id="fifo-ref"
                  type="text"
                  value={payoutRef}
                  onChange={(e) => setPayoutRef(e.target.value)}
                  placeholder={t('people.financials.fifoModal.referencePlaceholder')}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-stone-900 focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="fifo-notes" className="block font-semibold text-stone-700 mb-1">
                  {t('people.financials.fifoModal.notes')}
                </label>
                <textarea
                  id="fifo-notes"
                  rows={2}
                  value={payoutNotes}
                  onChange={(e) => setPayoutNotes(e.target.value)}
                  placeholder={t('people.financials.fifoModal.notesPlaceholder')}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-stone-900 focus:border-amber-500 focus:outline-none"
                />
              </div>

              {/* Automatic FIFO Allocation Preview */}
              <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 space-y-2">
                <div className="font-bold text-stone-800 flex items-center gap-1.5">
                  <Info className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                  <span>{t('people.financials.fifoModal.previewTitle')}</span>
                </div>
                <p className="text-[11px] text-stone-500">
                  {t('people.financials.fifoModal.previewDesc')}
                </p>

                {!fifoEmployeeId || Number(payoutAmount) <= 0 ? (
                  <p className="text-[11px] text-stone-500">
                    {t('people.financials.fifoModal.enterAmountHint')}
                  </p>
                ) : fifoPreview.items.length === 0 ? (
                  <p className="text-[11px] text-sky-700 font-medium">
                    {t('people.financials.fifoModal.noUnpaidMonths')}
                  </p>
                ) : (
                  <div className="space-y-1.5 pt-1">
                    {fifoPreview.items.map((it) => (
                      <div key={it.month} className="flex items-center justify-between text-[11px]">
                        <span className="font-mono text-stone-700">
                          {it.month}{' '}
                          <span className="text-stone-400">
                            ({t('people.financials.multiMonth.pending')}: {formatINR(it.pending)})
                          </span>
                        </span>
                        <span className="font-bold text-emerald-700">
                          {formatINR(it.allocated)}
                        </span>
                      </div>
                    ))}
                    {fifoPreview.advanceCarry > 0 && (
                      <div className="flex items-center justify-between text-[11px] pt-1.5 border-t border-stone-200 font-semibold text-sky-700">
                        <span>{t('people.financials.fifoModal.previewAdvance')}</span>
                        <span>{formatINR(fifoPreview.advanceCarry)}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-stone-100">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setFifoModalOpen(false)}
                  disabled={savingPayout}
                >
                  {t('people.financials.fifoModal.cancel')}
                </Button>
                <Button
                  type="submit"
                  disabled={savingPayout || !fifoEmployeeId || Number(payoutAmount) <= 0}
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

      {/* Staff Ledger Drawer */}
      {drawerEmployeeId && (
        <StaffLedgerDrawer
          isOpen={!!drawerEmployeeId}
          onClose={() => setDrawerEmployeeId(null)}
          employeeId={drawerEmployeeId}
          onUpdated={() => {
            loadData();
            setRefreshNonce((n) => n + 1);
          }}
        />
      )}

      {/* Edit Deductions Modal */}
      {editingPeriod && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-deductions-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-stone-200 overflow-hidden">
            <div className="flex items-center justify-between border-b border-stone-100 px-6 py-4 bg-stone-50">
              <div>
                <h3 id="edit-deductions-title" className="text-base font-bold text-stone-900">
                  {t('people.financials.editDeductionModal.title')}
                </h3>
                <p className="text-xs text-stone-500">
                  {t('people.financials.editDeductionModal.employeeSubtitle', {
                    name: editingPeriod.employee_name,
                    month: editingPeriod.salary_month,
                  })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingPeriod(null)}
                aria-label={t('people.financials.editDeductionModal.cancel')}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEditPeriod} className="p-6 space-y-4">
              <div>
                <label htmlFor="edit-ded-penalty" className="block text-xs font-semibold text-stone-700 mb-1">
                  {t('people.financials.editDeductionModal.penalty')}
                </label>
                <input
                  id="edit-ded-penalty"
                  type="number"
                  step="0.01"
                  min="0"
                  value={editDeductions}
                  onChange={(e) => setEditDeductions(Number(e.target.value))}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500 font-semibold"
                />
                <p className="text-[11px] text-stone-400 mt-1">
                  {t('people.financials.editDeductionModal.penaltyDesc')}
                </p>
              </div>

              <div>
                <label htmlFor="edit-ded-weeklyoff" className="block text-xs font-semibold text-stone-700 mb-1">
                  {t('people.financials.editDeductionModal.weeklyOff')}
                </label>
                <input
                  id="edit-ded-weeklyoff"
                  type="number"
                  step="1"
                  min="0"
                  max="31"
                  value={editWeeklyOff !== null && editWeeklyOff !== undefined ? editWeeklyOff : ''}
                  onChange={(e) => {
                    const val = e.target.value.trim();
                    setEditWeeklyOff(val === '' ? null : Number(val));
                  }}
                  placeholder={t('people.financials.editDeductionModal.weeklyOffPlaceholder')}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500 font-semibold"
                />
                <p className="text-[11px] text-stone-400 mt-1">
                  {t('people.financials.editDeductionModal.weeklyOffDesc')}
                </p>
              </div>

              <div>
                <label htmlFor="edit-ded-notes" className="block text-xs font-semibold text-stone-700 mb-1">
                  {t('people.financials.editDeductionModal.notes')}
                </label>
                <textarea
                  id="edit-ded-notes"
                  rows={3}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder={t('people.financials.editDeductionModal.notesPlaceholder')}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-stone-100">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setEditingPeriod(null)}
                  disabled={savingEdit}
                >
                  {t('people.financials.editDeductionModal.cancel')}
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={savingEdit}
                  className="bg-amber-600 hover:bg-amber-700 text-white"
                >
                  {savingEdit
                    ? t('people.financials.editDeductionModal.saving')
                    : t('people.financials.editDeductionModal.save')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
