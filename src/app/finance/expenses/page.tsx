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
  const [approvers, setApprovers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [categoryId, setCategoryId] = useState('');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState<number>(0);
  const [paymentMethodId, setPaymentMethodId] = useState('');
  const [paidTo, setPaidTo] = useState('');
  const [approvedById, setApprovedById] = useState('');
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
      const [{ data: catData }, { data: pmData }, { data: profData }] = await Promise.all([
        supabase.from('expense_categories').select('id, name, name_hi, display_order').order('display_order'),
        supabase.from('payment_methods').select('*').order('name'),
        supabase
          .from('profiles')
          .select('id, full_name, email, role:roles(name, name_hi)')
          .eq('is_active', true)
          .order('full_name'),
      ]);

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
      setApprovers(profData || []);
      if (profData && profData.length > 0 && !approvedById) {
        setApprovedById(profData[0].id);
      }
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
      const selectedApprover = approvers.find((a) => a.id === approvedById);
      const approverName = selectedApprover?.full_name || 'Management';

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
          approved_by_id: approvedById || null,
          approved_by: approverName,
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
          approved_by: approverName,
          approved_by_id: approvedById,
        },
      });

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

  const totalDayExpenses = expenses.reduce((acc, e) => acc + (Number(e.amount) || 0), 0);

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

              <div>
                <label className="block font-medium text-stone-700 mb-1">
                  {t('finance.expenses.approvedBy')}
                </label>
                <SearchableSelect
                  value={approvedById}
                  onChange={(val) => setApprovedById(String(val || ''))}
                  required
                  placeholder={t('finance.expenses.selectApprover')}
                  aria-label={t('finance.expenses.approvedBy')}
                  options={approvers.map((a) => ({
                    value: a.id,
                    label: a.full_name,
                    subLabel: getLocalizedMasterName(a.role, locale) || (locale === 'hi' ? 'स्टाफ' : 'Staff'),
                  }))}
                />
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
                          <div className="font-medium text-stone-900">
                            {e.approver?.full_name || e.approved_by || '—'}
                          </div>
                          {e.approver?.role?.name && (
                            <div className="text-[10px] text-stone-400">
                              {getLocalizedMasterName(e.approver.role, locale) || e.approver.role.name}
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
