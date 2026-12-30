'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/lib/i18n/context';
import { SlidersHorizontal, Save, CheckCircle2, AlertCircle, RefreshCw } from 'lucide-react';

export function CashDeskRulesManager() {
  const { t } = useI18n();
  const [rolloverTime, setRolloverTime] = useState('02:30');
  const [cutoverDate, setCutoverDate] = useState('2026-12-29');
  const [selfExpenseLimit, setSelfExpenseLimit] = useState('1000');
  const [varianceTolerance, setVarianceTolerance] = useState('50');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/finance/cash-desk-rules', { credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load rules');
      if (data.rules) {
        setRolloverTime(data.rules.business_day_rollover_time);
        setCutoverDate(data.rules.paytm_strict_cutover_date);
        setSelfExpenseLimit(String(data.rules.cashier_self_expense_limit));
        setVarianceTolerance(String(data.rules.cash_variance_tolerance));
      }
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to load rules' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      const res = await fetch('/api/admin/finance/cash-desk-rules', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          business_day_rollover_time: rolloverTime,
          paytm_strict_cutover_date: cutoverDate,
          cashier_self_expense_limit: Number(selfExpenseLimit),
          cash_variance_tolerance: Number(varianceTolerance),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save');
      setBanner({ type: 'success', text: t('adminSettings.cashDeskRules.saved') });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to save' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="border-stone-200">
      <CardHeader className="flex flex-row items-center justify-between pb-3 border-b border-stone-100">
        <div>
          <CardTitle className="text-base font-bold text-stone-900 flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-amber-600" />
            {t('adminSettings.cashDeskRules.title')}
          </CardTitle>
          <CardDescription className="text-xs text-stone-500">
            {t('adminSettings.cashDeskRules.subtitle')}
          </CardDescription>
        </div>
        <Button variant="outline" size="sm" onClick={load} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </CardHeader>

      <CardContent className="p-4">
        <form onSubmit={handleSave} className="space-y-4 text-xs">
          {banner && (
            <div
              className={`p-2.5 rounded-xl text-xs font-medium flex items-center gap-2 border ${
                banner.type === 'success'
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-rose-50 text-rose-800 border-rose-200'
              }`}
            >
              {banner.type === 'success' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
              <span>{banner.text}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-3.5 rounded-xl border border-stone-200 bg-stone-50/50 space-y-1.5">
              <label className="block font-bold text-stone-900">
                {t('adminSettings.cashDeskRules.rolloverLabel')}
              </label>
              <input
                type="text"
                pattern="\d{2}:\d{2}"
                value={rolloverTime}
                onChange={(e) => setRolloverTime(e.target.value)}
                placeholder="02:30"
                className="w-32 px-3 py-2 rounded-lg border border-stone-300 bg-white font-mono font-bold text-stone-900"
              />
              <p className="text-[11px] text-stone-500">
                {t('adminSettings.cashDeskRules.rolloverHelp')}
              </p>
            </div>

            <div className="p-3.5 rounded-xl border border-stone-200 bg-stone-50/50 space-y-1.5">
              <label className="block font-bold text-stone-900">
                {t('adminSettings.cashDeskRules.cutoverLabel')}
              </label>
              <input
                type="date"
                value={cutoverDate}
                onChange={(e) => setCutoverDate(e.target.value)}
                className="w-44 px-3 py-2 rounded-lg border border-stone-300 bg-white font-mono font-bold text-stone-900"
              />
              <p className="text-[11px] text-stone-500">
                {t('adminSettings.cashDeskRules.cutoverHelp')}
              </p>
            </div>

            <div className="p-3.5 rounded-xl border border-stone-200 bg-stone-50/50 space-y-1.5">
              <label className="block font-bold text-stone-900">
                {t('adminSettings.cashDeskRules.selfLimitLabel')}
              </label>
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-stone-500">₹</span>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={selfExpenseLimit}
                  onChange={(e) => setSelfExpenseLimit(e.target.value)}
                  className="w-32 px-3 py-2 rounded-lg border border-stone-300 bg-white font-mono font-bold text-stone-900"
                />
              </div>
              <p className="text-[11px] text-stone-500">
                {t('adminSettings.cashDeskRules.selfLimitHelp')}
              </p>
            </div>

            <div className="p-3.5 rounded-xl border border-stone-200 bg-stone-50/50 space-y-1.5">
              <label className="block font-bold text-stone-900">
                {t('adminSettings.cashDeskRules.toleranceLabel')}
              </label>
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-stone-500">±₹</span>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={varianceTolerance}
                  onChange={(e) => setVarianceTolerance(e.target.value)}
                  className="w-32 px-3 py-2 rounded-lg border border-stone-300 bg-white font-mono font-bold text-stone-900"
                />
              </div>
              <p className="text-[11px] text-stone-500">
                {t('adminSettings.cashDeskRules.toleranceHelp')}
              </p>
            </div>
          </div>

          <div className="flex justify-end">
            <Button type="submit" variant="amber" size="sm" disabled={saving} className="gap-1.5">
              <Save className="h-3.5 w-3.5" />
              {saving ? t('common.actions.saving') : t('common.actions.save')}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
