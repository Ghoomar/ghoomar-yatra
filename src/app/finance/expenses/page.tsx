'use client';

import React, { Suspense, useState, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { DatePicker } from '@/components/ui/DatePicker';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { Badge } from '@/components/ui/Badge';
import { createClient } from '@/lib/supabase/client';
import { formatINR, getTodayBusinessDate } from '@/lib/utils';
import { logAuditAction } from '@/lib/audit-logger';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { IndianRupee, RefreshCw, CheckCircle, AlertCircle } from 'lucide-react';

interface ExpenseItem {
  id: string;
  business_date: string;
  expense_date: string;
  category_id: string;
  category_name?: string;
  category_name_hi?: string;
  description: string;
  amount: number;
  payment_method_name?: string;
  paid_to?: string;
  approved_by?: string;
  approval_status?: 'auto_approved' | 'pending_approval' | 'approved' | 'rejected';
  cash_drawer_entry_id?: string | null;
  approved_by_id?: string | null;
  approver?: { full_name: string; role?: { name: string; name_hi?: string | null } } | null;
  notes?: string;
  created_at: string;
}

export default function ExpensesPage() {
  return (
    <Suspense fallback={null}>
      <ExpensesPageContent />
    </Suspense>
  );
}

function ExpensesPageContent() {
  const supabase = createClient();
  const router = useRouter();
  const searchParams = useSearchParams();
  const descriptionInputRef = useRef<HTMLInputElement>(null);
  const { t, locale } = useI18n();
  const [businessDate, setBusinessDate] = useState(getTodayBusinessDate());
  const [expenses, setExpenses] = useState<ExpenseItem[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<any[]>([]);
  const [isGmOrAdmin, setIsGmOrAdmin] = useState(false);
  const [selfExpenseLimit, setSelfExpenseLimit] = useState(1000);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [categoryId, setCategoryId] = useState('');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState<number>(0);
  const [paymentMethodId, setPaymentMethodId] = useState('');
  const [paidTo, setPaidTo] = useState('');
  const [notes, setNotes] = useState('');

  const actionParam = searchParams.get('action');
  useEffect(() => {
    if (actionParam === 'new' && !loading) {
      descriptionInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      descriptionInputRef.current?.focus();
      const params = new URLSearchParams(window.location.search);
      params.delete('action');
      const qs = params.toString();
      router.replace(qs ? `/finance/expenses?${qs}` : '/finance/expenses', { scroll: false });
    }
  }, [actionParam, loading, router]);

  const loadData = async () => {
    setLoading(true);
    try {
      const [{ data: catData }, { data: pmData }, { data: limitRow }, meRes] = await Promise.all([
        supabase
          .from('expense_categories')
          .select('id, name, name_hi, display_order')
          .eq('is_active', true)
          .order('display_order', { ascending: true })
          .order('name', { ascending: true }),
        supabase.from('payment_methods').select('*').order('name'),
        supabase.from('system_settings').select('value').eq('key', 'cashier_self_expense_limit').maybeSingle(),
        supabase.auth.getUser(),
      ]);

      if (limitRow?.value != null) {
        setSelfExpenseLimit(Number(limitRow.value) || 1000);
      }
      if (meRes.data?.user) {
        const { data: prof } = await supabase
          .from('profiles')
          .select('role:roles(name)')
          .eq('id', meRes.data.user.id)
          .maybeSingle();
        const roleObj = Array.isArray(prof?.role) ? prof?.role[0] : (prof?.role as any);
        setIsGmOrAdmin(['Admin', 'General Manager', 'Owner'].includes(roleObj?.name || ''));
      }

      const { data: expData } = await supabase
        .from('expenses')
        .select(`
          *,
          category:expense_categories(name, name_hi),
          payment_method:payment_methods(name),
          approver:profiles!expenses_approved_by_id_fkey(full_name, role:roles(name, name_hi))
        `)
        .eq('business_date', businessDate)
        .order('created_at', { ascending: false });

      setCategories(catData || []);
      setPaymentMethods(pmData || []);
      setExpenses(
        (expData || []).map((e: any) => ({
          ...e,
          category_name: e.category?.name,
          category_name_hi: e.category?.name_hi,
          payment_method_name: e.payment_method?.name,
        }))
      );
    } catch (err: any) {
      console.error(err);
      setMessage({ type: 'error', text: t('finance.expenses.expenseLogFailed') });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [businessDate]);

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!categoryId || amount <= 0 || !description) {
      alert(locale === 'hi' ? 'कैटेगरी, विवरण और सही रकम भरें।' : 'Pick a category, enter a description, and add an amount.');
      return;
    }
    setSaving(true);
    setMessage(null);

    try {
      const selectedPm = paymentMethods.find((pm) => pm.id === paymentMethodId);
      const isCash = !selectedPm || String(selectedPm.name || '').toLowerCase() === 'cash';

      if (isCash) {
        // Sync Cash expenses through the single-ledger Cash Desk RPC (real self-limit + approval status)
        const res = await fetch('/api/operations/cash-desk/entries', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            business_date: businessDate,
            entry_type: 'expense',
            amount,
            description,
            recipient_name: paidTo || null,
            expense_category_id: categoryId,
            notes: notes || null,
          }),
        });
        const out = await res.json();
        if (!res.ok) throw new Error(out.error || t('finance.expenses.expenseLogFailed'));
      } else {
        const approvalStatus = amount > selfExpenseLimit ? 'pending_approval' : 'auto_approved';
        const { data: expRecord, error } = await supabase
          .from('expenses')
          .insert({
            business_date: businessDate,
            expense_date: businessDate,
            category_id: categoryId,
            description,
            amount,
            payment_method_id: paymentMethodId || null,
            paid_to: paidTo,
            approved_by: approvalStatus === 'auto_approved' ? 'Self (Within Limit)' : null,
            approval_status: approvalStatus,
            notes,
          })
          .select()
          .single();

        if (error) throw error;

        await logAuditAction({
          action: 'CREATE',
          entityType: 'expenses',
          entityId: expRecord?.id,
          newValues: {
            business_date: businessDate,
            amount,
            description,
            approval_status: approvalStatus,
          },
        });
      }

      setMessage({
        type: 'success',
        text: t('finance.expenses.expenseLoggedSuccess', { amount: formatINR(amount) }),
      });
      setDescription('');
      setAmount(0);
      setPaidTo('');
      setNotes('');
      loadData();
    } catch (err: any) {
      console.error(err);
      setMessage({ type: 'error', text: err.message || t('finance.expenses.expenseLogFailed') });
    } finally {
      setSaving(false);
    }
  };

  const handleApprovalDecision = async (exp: ExpenseItem, decision: 'approved' | 'rejected') => {
    try {
      const res = await fetch('/api/operations/cash-desk/approvals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          expense_id: exp.id,
          drawer_entry_id: exp.cash_drawer_entry_id || undefined,
          decision,
        }),
      });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || 'Approval failed');
      await loadData();
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Approval failed' });
    }
  };

  const totalDayExpenses = expenses
    .filter((e) => e.approval_status !== 'rejected')
    .reduce((acc, e) => acc + (Number(e.amount) || 0), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-stone-900 flex items-center gap-2">
            <IndianRupee className="h-6 w-6 text-amber-600" />
            {t('finance.expenses.title')}
          </h1>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5 bg-white border border-stone-200 rounded-lg px-2.5 py-1 shadow-2xs text-xs font-medium">
            <span className="text-stone-500">{t('finance.expenses.dateLabel')}</span>
            <DatePicker
              value={businessDate}
              onChange={(val) => setBusinessDate(val)}
              clearable={false}
              triggerClassName="border-0 shadow-none bg-transparent p-0 font-semibold text-stone-900"
            />
          </div>
          <Button variant="outline" size="sm" onClick={loadData} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {message && (
        <div
          className={`p-3 rounded-lg text-xs font-medium flex items-center gap-2 ${
            message.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
              : 'bg-rose-50 text-rose-800 border border-rose-200'
          }`}
        >
          {message.type === 'success' ? <CheckCircle className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
          {message.text}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <CardDescription>{t('finance.expenses.todayExpenses')}</CardDescription>
          <div className="text-2xl font-bold text-rose-600 mt-1">
            {formatINR(totalDayExpenses)}
          </div>
        </Card>

        <Card>
          <CardDescription>{t('finance.expenses.vouchers')}</CardDescription>
          <div className="text-2xl font-bold text-stone-900 mt-1">{expenses.length}</div>
        </Card>

        <Card>
          <CardDescription>{t('finance.expenses.approval')}</CardDescription>
          <div className="text-base font-semibold text-stone-800 mt-1">
            {t('finance.expenses.approvalNotice')}
          </div>
          <div className="text-[11px] text-stone-500 mt-1">
            {t('finance.expenses.approvalSub')}
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle>{t('finance.expenses.addExpense')}</CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <form onSubmit={handleAddExpense} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-stone-700 mb-1">
                  {t('finance.expenses.category')}
                </label>
                <SearchableSelect
                  value={categoryId}
                  onChange={(val) => setCategoryId(String(val || ''))}
                  required
                  placeholder={t('finance.expenses.selectCategory')}
                  aria-label={t('finance.expenses.category')}
                  options={categories.map((c) => ({
                    value: c.id,
                    label: getLocalizedMasterName(c, locale),
                  }))}
                />
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">
                  {t('finance.expenses.description')}
                </label>
                <input
                  ref={descriptionInputRef}
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t('finance.expenses.descPlaceholder')}
                  required
                  className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">
                  {t('finance.expenses.amount')}
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={amount || ''}
                  onChange={(e) => setAmount(parseFloat(e.target.value) || 0)}
                  placeholder="0.00"
                  required
                  className="w-full rounded-md border border-stone-300 p-2 text-stone-900 font-bold text-sm focus:outline-none focus:border-amber-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-stone-700 mb-1">
                    {t('finance.expenses.paidVia')}
                  </label>
                  <SearchableSelect
                    value={paymentMethodId}
                    onChange={(val) => setPaymentMethodId(String(val || ''))}
                    allowClear
                    searchable={false}
                    placeholder={t('finance.expenses.select')}
                    aria-label={t('finance.expenses.paidVia')}
                    options={paymentMethods.map((pm) => ({
                      value: pm.id,
                      label: pm.name,
                    }))}
                  />
                </div>
                <div>
                  <label className="block font-medium text-stone-700 mb-1">
                    {t('finance.expenses.paidTo')}
                  </label>
                  <input
                    type="text"
                    value={paidTo}
                    onChange={(e) => setPaidTo(e.target.value)}
                    placeholder={t('finance.expenses.paidToPlaceholder')}
                    className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-2 text-[11px] text-amber-900">
                {amount > selfExpenseLimit
                  ? t('operations.cashDesk.drawer.overLimitNotice', { limit: formatINR(selfExpenseLimit) })
                  : t('finance.expenses.approvalSub')}
              </div>

              <Button type="submit" variant="amber" disabled={saving} className="w-full mt-2">
                {saving ? t('finance.expenses.recording') : t('finance.expenses.recordExpense')}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>{t('finance.expenses.registerTitle')}</CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            {expenses.length === 0 ? (
              <div className="py-12 text-center text-stone-400 text-xs">
                {t('finance.expenses.noExpenses', { date: businessDate })}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-stone-200 text-stone-500 font-semibold">
                      <th className="py-2 px-2">{t('finance.expenses.colCategory')}</th>
                      <th className="py-2 px-2">{t('finance.expenses.colDescription')}</th>
                      <th className="py-2 px-2">{t('finance.expenses.colPaidTo')}</th>
                      <th className="py-2 px-2">{t('finance.expenses.colApprovedBy')}</th>
                      <th className="py-2 px-2 text-right">{t('finance.expenses.colAmount')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {expenses.map((e) => (
                      <tr key={e.id} className="hover:bg-stone-50/80 transition-colors">
                        <td className="py-2.5 px-2 font-medium text-stone-800">
                          <Badge variant="outline">
                            {locale === 'hi' && e.category_name_hi ? e.category_name_hi : e.category_name || 'General'}
                          </Badge>
                        </td>
                        <td className="py-2.5 px-2 text-stone-900 font-medium">{e.description}</td>
                        <td className="py-2.5 px-2 text-stone-600">{e.paid_to || '—'}</td>
                        <td className="py-2.5 px-2 text-stone-600">
                          {e.approval_status === 'pending_approval' ? (
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge variant="warning" className="text-[10px]">
                                {t('operations.cashDesk.drawer.pendingApproval')}
                              </Badge>
                              {isGmOrAdmin && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleApprovalDecision(e, 'approved')}
                                    className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-semibold cursor-pointer"
                                  >
                                    {t('operations.cashDesk.drawer.approve')}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleApprovalDecision(e, 'rejected')}
                                    className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-semibold cursor-pointer"
                                  >
                                    {t('operations.cashDesk.drawer.reject')}
                                  </button>
                                </>
                              )}
                            </div>
                          ) : e.approval_status === 'rejected' ? (
                            <Badge variant="danger" className="text-[10px]">
                              {t('operations.cashDesk.drawer.rejected')}
                            </Badge>
                          ) : (
                            <div className="font-medium text-stone-900">
                              {e.approver?.full_name || e.approved_by || 'Self (Within Limit)'}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-2 text-right font-bold text-rose-600">
                          {formatINR(Number(e.amount))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
