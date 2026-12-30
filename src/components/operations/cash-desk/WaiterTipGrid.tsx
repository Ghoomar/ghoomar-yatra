'use client';

import React, { useState, useMemo } from 'react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { formatINR } from '@/lib/utils';
import { Sparkles, Plus, X, Clock, ArrowRightLeft } from 'lucide-react';

type EntryKind = 'DigitalTip' | 'CashTipKept' | 'CashTipHeld' | 'BorrowedChange';

interface WaiterTipGridProps {
  businessDate: string;
  serviceStaff: any[];
  waiterTips: any[];
  deferredTipsPrior: any[];
  softAbsentWaiterIds: string[];
  disabled?: boolean;
  onRefresh: () => Promise<void>;
}

const ENTRY_KINDS: EntryKind[] = [
  'DigitalTip',
  'CashTipKept',
  'CashTipHeld',
  'BorrowedChange',
];

export function WaiterTipGrid({
  businessDate,
  serviceStaff,
  waiterTips,
  deferredTipsPrior,
  softAbsentWaiterIds,
  disabled = false,
  onRefresh,
}: WaiterTipGridProps) {
  const { t, locale } = useI18n();
  const [selectedEmpId, setSelectedEmpId] = useState<string>('');
  const [entryKind, setEntryKind] = useState<EntryKind>('DigitalTip');
  const [amount, setAmount] = useState('');
  const [billNo, setBillNo] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payingDeferredId, setPayingDeferredId] = useState<string | null>(null);

  const absentSet = useMemo(() => new Set(softAbsentWaiterIds), [softAbsentWaiterIds]);

  const staffOptions = useMemo(
    () =>
      serviceStaff.map((e) => ({
        value: e.id,
        label: getLocalizedMasterName(e, locale),
        subLabel: absentSet.has(e.id) ? t('operations.cashDesk.tips.softAbsent') : undefined,
      })),
    [serviceStaff, locale, absentSet, t]
  );

  const tipsByEmp = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const row of waiterTips) {
      const list = map.get(row.employee_id) || [];
      list.push(row);
      map.set(row.employee_id, list);
    }
    return map;
  }, [waiterTips]);

  const totalTipIncome = waiterTips
    .filter((r) => r.entry_kind !== 'BorrowedChange')
    .reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const totalBorrowedChange = waiterTips
    .filter((r) => r.entry_kind === 'BorrowedChange')
    .reduce((s, r) => s + (Number(r.amount) || 0), 0);

  const handleAdd = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const numAmt = Number(amount);
    if (!selectedEmpId || !(numAmt > 0)) {
      setError(t('operations.cashDesk.tips.validationError'));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/operations/cash-desk/tips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          business_date: businessDate,
          employee_id: selectedEmpId,
          amount: numAmt,
          entry_kind: entryKind,
          bill_no: billNo.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('operations.cashDesk.tips.saveFailed'));
      setAmount('');
      setBillNo('');
      await onRefresh();
    } catch (err: any) {
      setError(err?.message || t('operations.cashDesk.tips.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await fetch(`/api/operations/cash-desk/tips?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('operations.cashDesk.tips.saveFailed'));
      await onRefresh();
    } catch (err: any) {
      setError(err?.message || t('operations.cashDesk.tips.saveFailed'));
    }
  };

  const handlePayDeferred = async (tipId: string) => {
    setPayingDeferredId(tipId);
    setError(null);
    try {
      const res = await fetch('/api/operations/cash-desk/tips', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          tip_id: tipId,
          payout_business_date: businessDate,
          action: 'pay_deferred_in_shift',
          waiter_confirmed: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('operations.cashDesk.tips.saveFailed'));
      await onRefresh();
    } catch (err: any) {
      setError(err?.message || t('operations.cashDesk.tips.saveFailed'));
    } finally {
      setPayingDeferredId(null);
    }
  };

  return (
    <Card className="border-stone-200 min-w-0">
      <CardHeader className="pb-2.5 border-b border-stone-100">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-sm font-bold text-stone-900 flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-amber-600" />
            {t('operations.cashDesk.tips.title')}
          </CardTitle>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <Badge variant="success" className="font-mono">
              {t('operations.cashDesk.tips.tipsEarned', { amount: formatINR(totalTipIncome) })}
            </Badge>
            {totalBorrowedChange > 0 && (
              <Badge variant="outline" className="font-mono text-stone-700">
                <ArrowRightLeft className="h-3 w-3 mr-1" />
                {t('operations.cashDesk.tips.borrowedTotal', { amount: formatINR(totalBorrowedChange) })}
              </Badge>
            )}
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-3.5 space-y-3">
        {/* Prior-Day Deferred Tips Strip */}
        {deferredTipsPrior.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-2.5 space-y-2">
            <div className="text-[11px] font-bold text-amber-900 flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5" />
              {t('operations.cashDesk.tips.deferredTitle', { count: deferredTipsPrior.length })}
            </div>
            <div className="space-y-1.5">
              {deferredTipsPrior.map((d) => (
                <div
                  key={d.id}
                  className="flex flex-wrap items-center justify-between gap-2 bg-white/80 rounded-lg px-2.5 py-1.5 text-xs border border-amber-200/60"
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-stone-900">
                      {d.employee ? getLocalizedMasterName(d.employee, locale) : '—'}
                    </span>
                    <span className="ml-1.5 text-[11px] text-stone-500">
                      {d.business_date} · {formatINR(d.deferred_amount || d.amount)}
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    disabled={disabled || payingDeferredId === d.id}
                    onClick={() => handlePayDeferred(d.id)}
                    className="h-6 px-2 text-[10px] bg-amber-600 hover:bg-amber-700 text-white font-semibold"
                  >
                    {t('operations.cashDesk.tips.payDeferredToday')}
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 4-Mode Selector Pills */}
        <div className="flex flex-wrap gap-1.5">
          {ENTRY_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              onClick={() => setEntryKind(kind)}
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer ${
                entryKind === kind
                  ? kind === 'BorrowedChange'
                    ? 'bg-slate-800 text-white border-slate-800'
                    : 'bg-amber-600 text-white border-amber-600'
                  : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
              }`}
            >
              {t(`operations.cashDesk.tips.kinds.${kind}`)}
              {kind === 'BorrowedChange' && (
                <span className="ml-1 opacity-80 text-[9px]">
                  ({t('operations.cashDesk.tips.notATip')})
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Quick Entry Row */}
        <form onSubmit={handleAdd} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <div className="sm:col-span-5 min-w-0">
            <SearchableSelect
              options={staffOptions}
              value={selectedEmpId}
              onChange={(val) => setSelectedEmpId(String(val || ''))}
              placeholder={t('operations.cashDesk.tips.selectStaff')}
              size="sm"
              aria-label={t('operations.cashDesk.tips.selectStaff')}
            />
          </div>
          <div className="sm:col-span-3">
            <input
              type="number"
              min="1"
              step="1"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="₹ 0"
              disabled={disabled || saving}
              className="w-full px-2.5 py-1.5 rounded-lg border border-stone-300 text-xs font-mono font-bold text-stone-900"
            />
          </div>
          <div className="sm:col-span-2">
            <input
              type="text"
              value={billNo}
              onChange={(e) => setBillNo(e.target.value)}
              placeholder={t('operations.cashDesk.tips.billPlaceholder')}
              disabled={disabled || saving}
              className="w-full px-2 py-1.5 rounded-lg border border-stone-200 text-xs text-stone-800"
            />
          </div>
          <div className="sm:col-span-2">
            <Button
              type="submit"
              size="sm"
              disabled={disabled || saving}
              className="w-full h-8 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold gap-1"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('operations.cashDesk.tips.addBtn')}
            </Button>
          </div>
        </form>

        {error && (
          <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
            {error}
          </div>
        )}

        {/* Per-Waiter Chip Grid */}
        <div className="space-y-2 max-h-64 overflow-y-auto pr-0.5">
          {waiterTips.length === 0 ? (
            <div className="py-5 text-center text-xs text-stone-400">
              {t('operations.cashDesk.tips.empty')}
            </div>
          ) : (
            Array.from(tipsByEmp.entries()).map(([empId, rows]) => {
              const empObj = rows[0]?.employee || serviceStaff.find((s) => s.id === empId);
              const tipSum = rows
                .filter((r) => r.entry_kind !== 'BorrowedChange')
                .reduce((s, r) => s + (Number(r.amount) || 0), 0);
              const changeSum = rows
                .filter((r) => r.entry_kind === 'BorrowedChange')
                .reduce((s, r) => s + (Number(r.amount) || 0), 0);
              return (
                <div
                  key={empId}
                  className="p-2.5 rounded-xl border border-stone-200 bg-stone-50/50 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-stone-900">
                        {empObj ? getLocalizedMasterName(empObj, locale) : empId}
                      </span>
                      {absentSet.has(empId) && (
                        <Badge variant="warning" className="text-[9px] px-1.5 py-0">
                          {t('operations.cashDesk.tips.softAbsent')}
                        </Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-2 font-mono text-[11px]">
                      {tipSum > 0 && (
                        <span className="font-bold text-emerald-700">{formatINR(tipSum)}</span>
                      )}
                      {changeSum > 0 && (
                        <span className="font-semibold text-slate-600">
                          {t('operations.cashDesk.tips.changeShort')}: {formatINR(changeSum)}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {rows.map((r) => (
                      <span
                        key={r.id}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          r.entry_kind === 'BorrowedChange'
                            ? 'bg-slate-100 text-slate-700 border-slate-300'
                            : r.entry_kind === 'CashTipHeld'
                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                            : r.entry_kind === 'CashTipKept'
                            ? 'bg-stone-100 text-stone-700 border-stone-200'
                            : 'bg-sky-50 text-sky-800 border-sky-200'
                        }`}
                      >
                        <span>+{formatINR(r.amount)}</span>
                        <span className="opacity-75">
                          {t(`operations.cashDesk.tips.shortKinds.${r.entry_kind}`)}
                        </span>
                        {r.bill_no && <span className="font-mono opacity-60">#{r.bill_no}</span>}
                        {r.payout_status === 'paid' && <span className="text-emerald-700">✓</span>}
                        {r.payout_status === 'deferred' && <span className="text-amber-700">→</span>}
                        {!disabled && r.payout_status !== 'paid' && (
                          <button
                            type="button"
                            onClick={() => handleDelete(r.id)}
                            className="hover:text-rose-600 cursor-pointer"
                            aria-label={t('operations.cashDesk.tips.removeTip')}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </CardContent>
    </Card>
  );
}
