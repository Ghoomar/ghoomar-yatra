'use client';

import React, { useState, useEffect } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { DatePicker } from '@/components/ui/DatePicker';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { createClient } from '@/lib/supabase/client';
import { formatINR, getTodayBusinessDate } from '@/lib/utils';
import { Sparkles, RefreshCw, CheckCircle, AlertCircle } from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';

export default function TipsPage() {
  const supabase = createClient();
  const { t, locale } = useI18n();
  const [businessDate, setBusinessDate] = useState(getTodayBusinessDate());
  const [tips, setTips] = useState<any[]>([]);
  const [employees, setEmployees] = useState<any[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Form
  const [employeeId, setEmployeeId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [amount, setAmount] = useState<number>(0);
  const [source, setSource] = useState('Dining Guest Tip');
  const [notes, setNotes] = useState('');

  const loadData = async () => {
    setLoading(true);
    try {
      const [{ data: tipData }, { data: waiterTipData }] = await Promise.all([
        supabase
          .from('tips')
          .select('*, employee:employees(name, name_hi), department:departments(name, name_hi)')
          .eq('business_date', businessDate)
          .order('created_at', { ascending: false }),
        // Strictly filter is_tip_income = true so BorrowedChange is NEVER counted as waiter tip income!
        supabase
          .from('daily_waiter_tips')
          .select('id, amount, entry_kind, bill_no, notes, is_tip_income, created_at, employee:employees(name, name_hi)')
          .eq('business_date', businessDate)
          .eq('is_tip_income', true)
          .order('created_at', { ascending: false }),
      ]);

      const { data: empData } = await supabase
        .from('employees')
        .select('id, name, name_hi')
        .eq('employment_status', 'Active')
        .order('name');
      const { data: deptData } = await supabase
        .from('departments')
        .select('id, name, name_hi')
        .eq('is_active', true)
        .order('name');

      const mergedTips = [
        ...(tipData || []),
        ...(waiterTipData || []).map((wt: any) => ({
          ...wt,
          source: wt.entry_kind + (wt.bill_no ? ` #${wt.bill_no}` : ''),
        })),
      ];
      setTips(mergedTips);
      setEmployees(empData || []);
      setDepartments(deptData || []);
    } catch (err: any) {
      console.error(err);
      setMessage({ type: 'error', text: t('people.tips.tipFailed', { error: err.message || '' }) });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [businessDate, locale]);

  const handleAddTip = async (e: React.FormEvent) => {
    e.preventDefault();
    if (amount <= 0) {
      alert(t('people.tips.validAmount'));
      return;
    }
    setSaving(true);
    setMessage(null);

    try {
      const { error } = await supabase.from('tips').insert({
        business_date: businessDate,
        employee_id: employeeId || null,
        department_id: departmentId || null,
        amount,
        source,
        notes,
      });

      if (error) throw error;

      setMessage({ type: 'success', text: t('people.tips.tipLogged', { amount: formatINR(amount) }) });
      setAmount(0);
      setNotes('');
      loadData();
    } catch (err: any) {
      console.error(err);
      setMessage({ type: 'error', text: t('people.tips.tipFailed', { error: err.message || '' }) });
    } finally {
      setSaving(false);
    }
  };

  const totalDayTips = tips.reduce((sum, t) => sum + (Number(t.amount) || 0), 0);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-stone-900 flex items-center gap-2">
            <Sparkles className="h-6 w-6 text-amber-600" />
            {t('people.tips.title')}
          </h1>
          <p className="text-sm text-stone-500">
            {t('people.tips.subtitle')}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5 bg-white border border-stone-200 rounded-lg px-2.5 py-1 shadow-2xs text-xs font-medium">
            <span className="text-stone-500">{t('people.tips.date')}</span>
            <DatePicker
              value={businessDate}
              onChange={(val) => setBusinessDate(val)}
              clearable={false}
              triggerClassName="border-0 shadow-none bg-transparent p-0 font-semibold text-stone-900"
            />
          </div>
          <Button variant="outline" size="sm" onClick={loadData}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {message && (
        <div className={`p-3 rounded-lg text-xs font-medium flex items-center gap-2 ${message.type === 'success' ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'}`}>
          {message.type === 'success' ? <CheckCircle className="h-4 w-4" /> : <AlertCircle className="h-4 w-4" />}
          {message.text}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Card>
          <CardDescription>{t('people.tips.kpiToday')}</CardDescription>
          <div className="text-2xl font-bold text-emerald-600 mt-1">
            {formatINR(totalDayTips)}
          </div>
          <div className="text-[11px] text-stone-500 mt-1">{t('people.tips.kpiDistributedDesc')}</div>
        </Card>

        <Card>
          <CardDescription>{t('people.tips.kpiCount', { count: tips.length })}</CardDescription>
          <div className="text-2xl font-bold text-stone-900 mt-1">{tips.length}</div>
          <div className="text-[11px] text-stone-500 mt-1">{t('people.tips.recordedFor', { date: businessDate })}</div>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Form */}
        <Card className="lg:col-span-1">
          <CardHeader>
            <CardTitle>{t('people.tips.logTipReceipt')}</CardTitle>
            <CardDescription>{t('people.tips.logTipDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            <form onSubmit={handleAddTip} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('people.tips.staffMember')}</label>
                <SearchableSelect
                  value={employeeId}
                  onChange={(val) => setEmployeeId(String(val || ''))}
                  allowClear
                  placeholder={t('people.tips.sharedPool')}
                  aria-label={t('people.tips.staffMember')}
                  options={[
                    { value: '', label: t('people.tips.sharedPool') },
                    ...employees.map((e) => ({ value: e.id, label: e.name })),
                  ]}
                />
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('people.tips.department')}</label>
                <SearchableSelect
                  value={departmentId}
                  onChange={(val) => setDepartmentId(String(val || ''))}
                  allowClear
                  placeholder={t('people.tips.selectDepartment')}
                  aria-label={t('people.tips.department')}
                  options={[
                    { value: '', label: t('people.tips.selectDepartment') },
                    ...departments.map((d) => ({ value: d.id, label: getLocalizedMasterName(d, locale) })),
                  ]}
                />
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('people.tips.amount')}</label>
                <input
                  type="number"
                  step="10"
                  value={amount || ''}
                  onChange={(e) => setAmount(parseFloat(e.target.value) || 0)}
                  placeholder="0.00"
                  required
                  className="w-full rounded-md border border-stone-300 p-2 text-stone-900 font-bold text-sm focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('people.tips.source')}</label>
                <input
                  type="text"
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                  placeholder={t('people.tips.sourcePlaceholder')}
                  className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none"
                />
              </div>

              <Button type="submit" variant="amber" disabled={saving} className="w-full mt-2">
                {saving ? t('people.tips.saving') : t('people.tips.addTip')}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* Table */}
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>{t('people.tips.tipsRegister', { date: businessDate })}</CardTitle>
            <CardDescription>{t('people.tips.itemizedDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            {tips.length === 0 ? (
              <div className="py-12 text-center text-stone-400 text-xs">
                {t('people.tips.noEntries', { date: businessDate })}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-stone-200 text-stone-500 font-semibold">
                      <th className="py-2 px-3">{t('people.tips.table.recipient')}</th>
                      <th className="py-2 px-3">{t('people.tips.table.source')}</th>
                      <th className="py-2 px-3 text-right">{t('people.tips.table.amount')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {tips.map((tItem) => (
                      <tr key={tItem.id} className="hover:bg-stone-50/80 transition-colors">
                        <td className="py-2.5 px-3 font-semibold text-stone-900">
                          {tItem.employee ? getLocalizedMasterName(tItem.employee, locale) : (tItem.department ? getLocalizedMasterName(tItem.department, locale) : t('people.tips.generalPool'))}
                        </td>
                        <td className="py-2.5 px-3 text-stone-600">{tItem.source || t('people.tips.defaultSource')}</td>
                        <td className="py-2.5 px-3 text-right font-bold text-emerald-700">
                          {formatINR(Number(tItem.amount))}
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
