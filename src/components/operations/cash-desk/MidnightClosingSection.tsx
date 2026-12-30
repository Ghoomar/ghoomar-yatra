'use client';

import React, { useState, useMemo, useEffect } from 'react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { SalesImportSection } from '@/components/sales/SalesImportSection';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { formatINR } from '@/lib/utils';
import { sumDenominations, type CashDenominations, type PaytmSmartSuggestion } from '@/lib/operations/cash-desk-math';
import {
  Lock,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Users,
  Landmark,
  Copy,
  EyeOff,
  RotateCcw,
} from 'lucide-react';

const NOTE_DENOMS: Array<keyof CashDenominations> = ['500', '200', '100', '50', '20', '10'];

interface MidnightClosingSectionProps {
  data: any;
  onRefresh: () => Promise<void>;
  onOpenWhatsapp: (tab: 'sale' | 'cashbook') => void;
}

export function MidnightClosingSection({
  data,
  onRefresh,
  onOpenWhatsapp,
}: MidnightClosingSectionProps) {
  const { t, locale } = useI18n();
  const closing = data?.closing;
  const recon = data?.reconciliation;
  const paytm = data?.paytm;
  const sales = data?.sales;
  const auth = data?.auth;
  const businessDate: string = data?.businessDate;

  const blindSubmitted = Boolean(closing?.blind_count_submitted_at);
  const isFinal = closing?.status === 'final';

  const [denoms, setDenoms] = useState<CashDenominations>({
    '500': 0,
    '200': 0,
    '100': 0,
    '50': 0,
    '20': 0,
    '10': 0,
    coins: 0,
  });
  const [outdoorMemo, setOutdoorMemo] = useState('');
  const [recountReason, setRecountReason] = useState('');
  const [varianceNote, setVarianceNote] = useState('');
  const [reopenReason, setReopenReason] = useState('');
  const [unverifiedReasons, setUnverifiedReasons] = useState<Record<string, string>>({});
  const [savingCount, setSavingCount] = useState(false);
  const [savingFinalize, setSavingFinalize] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Due tagging inline state
  const [dueTagType, setDueTagType] = useState<Record<string, 'staff' | 'landlord' | 'customer'>>({});
  const [dueTagName, setDueTagName] = useState<Record<string, string>>({});
  const [dueTagEmp, setDueTagEmp] = useState<Record<string, string>>({});
  // Advance apply inline state
  const [advInvoice, setAdvInvoice] = useState<Record<string, string>>({});

  // Hydrate denominations from server closing or localStorage draft
  useEffect(() => {
    if (closing?.denominations) {
      setDenoms({
        '500': Number(closing.denominations['500']) || 0,
        '200': Number(closing.denominations['200']) || 0,
        '100': Number(closing.denominations['100']) || 0,
        '50': Number(closing.denominations['50']) || 0,
        '20': Number(closing.denominations['20']) || 0,
        '10': Number(closing.denominations['10']) || 0,
        coins: Number(closing.denominations.coins) || 0,
      });
      setOutdoorMemo(closing.outdoor_handover_memo != null ? String(closing.outdoor_handover_memo) : '');
      setVarianceNote(closing.variance_note || '');
      return;
    }
    try {
      const saved = window.localStorage.getItem(`cash-desk-draft:${businessDate}`);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.denoms) setDenoms(parsed.denoms);
        if (parsed?.outdoorMemo) setOutdoorMemo(parsed.outdoorMemo);
      }
    } catch {
      // ignore storage errors
    }
  }, [businessDate, closing]);

  useEffect(() => {
    if (!blindSubmitted && businessDate) {
      try {
        window.localStorage.setItem(
          `cash-desk-draft:${businessDate}`,
          JSON.stringify({ denoms, outdoorMemo })
        );
      } catch {
        // ignore storage errors
      }
    }
  }, [denoms, outdoorMemo, blindSubmitted, businessDate]);

  const computedTotal = useMemo(() => sumDenominations(denoms), [denoms]);
  const empOptions = useMemo(
    () => (data?.master?.allEmployees || []).map((e: any) => ({ value: e.id, label: getLocalizedMasterName(e, locale) })),
    [data?.master?.allEmployees, locale]
  );

  const handleSubmitBlindCount = async () => {
    setSavingCount(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/operations/cash-desk/closing/blind-count', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          business_date: businessDate,
          denominations: denoms,
          counted_cash: computedTotal,
          outdoor_handover_memo: outdoorMemo.trim() ? Number(outdoorMemo) : null,
          recount_reason: blindSubmitted ? recountReason.trim() : null,
        }),
      });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || 'Failed to save blind count');
      setRecountReason('');
      setFeedback({ type: 'success', text: t('operations.cashDesk.closing.blindSaved') });
      await onRefresh();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Failed to save blind count' });
    } finally {
      setSavingCount(false);
    }
  };

  const handleConfirmSuggestion = async (s: PaytmSmartSuggestion) => {
    if (s.allocations.length === 0) return;
    setBusyId(s.paytmTransactionIds.join(','));
    setFeedback(null);
    try {
      const byTxn = new Map<string, any[]>();
      for (const a of s.allocations) {
        const list = byTxn.get(a.paytm_transaction_id) || [];
        list.push({
          amount: a.amount,
          allocation_type: a.allocation_type,
          invoice_no: a.invoice_no || null,
          sales_order_id: a.sales_order_id || null,
        });
        byTxn.set(a.paytm_transaction_id, list);
      }
      for (const [txnId, allocations] of byTxn.entries()) {
        const res = await fetch('/api/finance/paytm/allocations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ paytm_transaction_id: txnId, allocations }),
        });
        const out = await res.json();
        if (!res.ok) throw new Error(out.error || 'Allocation failed');
      }
      await onRefresh();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Allocation failed' });
    } finally {
      setBusyId(null);
    }
  };

  const handleTagDue = async (order: any) => {
    const pType = dueTagType[order.invoice_no] || 'customer';
    const empId = dueTagEmp[order.invoice_no] || '';
    const empObj = empId ? (data?.master?.allEmployees || []).find((e: any) => e.id === empId) : null;
    const partyName = pType === 'staff' && empObj ? empObj.name : (dueTagName[order.invoice_no] || order.customer_name || 'Guest');

    setBusyId(order.invoice_no);
    setFeedback(null);
    try {
      const res = await fetch('/api/operations/cash-desk/dues/tag', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          original_business_date: businessDate,
          sales_order_id: order.id,
          invoice_no: order.invoice_no,
          party_type: pType,
          employee_id: pType === 'staff' ? empId || null : null,
          party_name: partyName,
          original_amount: order.grand_total,
        }),
      });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || 'Failed to tag due');
      await onRefresh();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Failed to tag due' });
    } finally {
      setBusyId(null);
    }
  };

  const handleApplyAdvance = async (adv: any) => {
    const inv = (advInvoice[adv.id] || '').trim();
    if (!inv) {
      setFeedback({ type: 'error', text: t('operations.cashDesk.closing.invoiceRequired') });
      return;
    }
    const remaining = Math.max(0, Number(adv.amount) - Number(adv.amount_utilized || 0) - Number(adv.amount_refunded || 0));
    setBusyId(adv.id);
    setFeedback(null);
    try {
      const res = await fetch('/api/operations/cash-desk/advances/settle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          advance_id: adv.id,
          business_date: businessDate,
          settlement_type: 'applied_to_bill',
          amount: remaining,
          invoice_no: inv,
        }),
      });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || 'Failed to apply advance');
      await onRefresh();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Failed to apply advance' });
    } finally {
      setBusyId(null);
    }
  };

  const handleWaiterPayout = async (tip: any, action: 'pay_at_closing' | 'defer') => {
    setBusyId(tip.id);
    setFeedback(null);
    try {
      const reason = unverifiedReasons[tip.id] || '';
      const res = await fetch('/api/operations/cash-desk/tips', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          tip_id: tip.id,
          payout_business_date: businessDate,
          action,
          waiter_confirmed: action === 'pay_at_closing',
          unverified_flag: Boolean(reason.trim()),
          unverified_reason: reason.trim() || null,
        }),
      });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || 'Failed to update payout');
      await onRefresh();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Failed to update payout' });
    } finally {
      setBusyId(null);
    }
  };

  const handleFinalizeAction = async (action: 'provisional' | 'finalize' | 'reopen') => {
    setSavingFinalize(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/operations/cash-desk/closing/finalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          business_date: businessDate,
          action,
          variance_note: varianceNote.trim() || null,
          reopen_reason: action === 'reopen' ? reopenReason.trim() : null,
        }),
      });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || 'Failed to update closing');
      setReopenReason('');
      setFeedback({
        type: 'success',
        text:
          action === 'finalize'
            ? t('operations.cashDesk.closing.finalizedSuccess')
            : action === 'reopen'
            ? t('operations.cashDesk.closing.reopenedSuccess')
            : t('operations.cashDesk.closing.provisionalSaved'),
      });
      await onRefresh();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Failed to update closing' });
    } finally {
      setSavingFinalize(false);
    }
  };

  const payableTips = (data?.waiterTips || []).filter((r: any) => r.entry_kind !== 'CashTipKept');
  const absentSet = new Set(data?.softAbsentWaiterIds || []);

  return (
    <div className="space-y-4">
      {feedback && (
        <div
          className={`p-3 rounded-xl text-xs font-medium flex items-center gap-2 border ${
            feedback.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-rose-50 text-rose-800 border-rose-200'
          }`}
        >
          {feedback.type === 'success' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* STEP 1: Blind Physical Cash Count */}
      <Card className="border-stone-200">
        <CardHeader className="pb-2.5 border-b border-stone-100">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm font-bold text-stone-900 flex items-center gap-2">
              <EyeOff className="h-4 w-4 text-amber-600" />
              {t('operations.cashDesk.closing.step1Title')}
            </CardTitle>
            {blindSubmitted ? (
              <Badge variant="success">{t('operations.cashDesk.closing.submitted')}</Badge>
            ) : (
              <Badge variant="warning">{t('operations.cashDesk.closing.blindHiddenBadge')}</Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-3.5 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
            {NOTE_DENOMS.map((note) => (
              <label key={note} className="block space-y-1 text-xs">
                <span className="font-mono font-bold text-stone-700">₹{note}</span>
                <input
                  type="number"
                  min="0"
                  step="1"
                  disabled={isFinal}
                  value={denoms[note] || ''}
                  onChange={(e) =>
                    setDenoms((prev) => ({ ...prev, [note]: Math.max(0, Math.floor(Number(e.target.value) || 0)) }))
                  }
                  placeholder="0"
                  className="w-full px-2 py-1.5 rounded-lg border border-stone-300 font-mono text-right text-stone-900"
                />
              </label>
            ))}
            <label className="block space-y-1 text-xs">
              <span className="font-bold text-stone-700">{t('operations.cashDesk.closing.coins')}</span>
              <input
                type="number"
                min="0"
                step="0.5"
                disabled={isFinal}
                value={denoms.coins || ''}
                onChange={(e) =>
                  setDenoms((prev) => ({ ...prev, coins: Math.max(0, Number(e.target.value) || 0) }))
                }
                placeholder="0"
                className="w-full px-2 py-1.5 rounded-lg border border-stone-300 font-mono text-right text-stone-900"
              />
            </label>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-stone-600">{t('operations.cashDesk.closing.countedTotal')}:</span>
              <span className="text-lg font-black font-mono text-stone-900">{formatINR(computedTotal)}</span>
              <input
                type="number"
                step="1"
                disabled={isFinal}
                value={outdoorMemo}
                onChange={(e) => setOutdoorMemo(e.target.value)}
                placeholder={t('operations.cashDesk.closing.outdoorMemoPlaceholder')}
                className="w-48 px-2 py-1 rounded-lg border border-stone-200 text-[11px] text-stone-700"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {blindSubmitted && !isFinal && (
                <input
                  type="text"
                  value={recountReason}
                  onChange={(e) => setRecountReason(e.target.value)}
                  placeholder={t('operations.cashDesk.closing.recountReasonPlaceholder')}
                  className="w-48 px-2 py-1.5 rounded-lg border border-amber-300 text-xs text-stone-800"
                />
              )}
              {!isFinal && (
                <Button
                  type="button"
                  size="sm"
                  disabled={savingCount}
                  onClick={handleSubmitBlindCount}
                  className="bg-amber-600 hover:bg-amber-700 text-white font-semibold"
                >
                  {blindSubmitted
                    ? t('operations.cashDesk.closing.submitRecount')
                    : t('operations.cashDesk.closing.submitBlindCount')}
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* STEP 2: Imports & Exception Resolution */}
      <Card className="border-stone-200">
        <CardHeader className="pb-2.5 border-b border-stone-100">
          <CardTitle className="text-sm font-bold text-stone-900">
            {t('operations.cashDesk.closing.step2Title')}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-3.5 space-y-4">
          <SalesImportSection onImportSuccess={onRefresh} />

          {/* Smart 1-Tap Paytm Suggestions */}
          {(paytm?.suggestions || []).length > 0 && (
            <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3 space-y-2">
              <div className="text-xs font-bold text-sky-950 flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-sky-600" />
                {t('operations.cashDesk.closing.smartSuggestions')}
              </div>
              {paytm.suggestions.map((s: PaytmSmartSuggestion, idx: number) => (
                <div key={idx} className="flex flex-wrap items-center justify-between gap-2 bg-white rounded-lg p-2 border border-sky-200/70 text-xs">
                  <span className="font-medium text-stone-900">{s.label}</span>
                  {s.allocations.length > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busyId !== null}
                      onClick={() => handleConfirmSuggestion(s)}
                      className="h-7 px-2.5 text-[11px] bg-sky-700 hover:bg-sky-800 text-white font-semibold"
                    >
                      {t('operations.cashDesk.closing.confirmSplit')}
                    </Button>
                  ) : (
                    <Badge variant="warning">{t('operations.cashDesk.closing.reviewNeeded')}</Badge>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Untagged Petpooja Due Bills */}
          {(data?.untaggedDueOrders || []).length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 space-y-2">
              <div className="text-xs font-bold text-amber-950">
                {t('operations.cashDesk.closing.untaggedDues', { count: data.untaggedDueOrders.length })}
              </div>
              {data.untaggedDueOrders.map((ord: any) => {
                const pType = dueTagType[ord.invoice_no] || 'customer';
                return (
                  <div key={ord.id} className="flex flex-wrap items-center gap-2 bg-white p-2 rounded-lg border border-amber-200/60 text-xs">
                    <span className="font-mono font-bold text-stone-900">#{ord.invoice_no}</span>
                    <span className="font-mono font-semibold text-rose-700">{formatINR(ord.grand_total)}</span>
                    <div className="w-32">
                      <SearchableSelect
                        options={[
                          { value: 'customer', label: 'Customer' },
                          { value: 'staff', label: 'Staff' },
                          { value: 'landlord', label: 'Landlord' },
                        ]}
                        value={pType}
                        onChange={(v) => setDueTagType((prev) => ({ ...prev, [ord.invoice_no]: (v || 'customer') as any }))}
                        searchable={false}
                        size="xs"
                      />
                    </div>
                    {pType === 'staff' ? (
                      <div className="w-40">
                        <SearchableSelect
                          options={empOptions}
                          value={dueTagEmp[ord.invoice_no] || ''}
                          onChange={(v) => setDueTagEmp((prev) => ({ ...prev, [ord.invoice_no]: String(v || '') }))}
                          placeholder={t('operations.cashDesk.tips.selectStaff')}
                          size="xs"
                        />
                      </div>
                    ) : (
                      <input
                        type="text"
                        value={dueTagName[ord.invoice_no] ?? ord.customer_name ?? ''}
                        onChange={(e) => setDueTagName((prev) => ({ ...prev, [ord.invoice_no]: e.target.value }))}
                        placeholder="Party name"
                        className="w-36 px-2 py-1 rounded border border-stone-200 text-xs"
                      />
                    )}
                    <Button
                      type="button"
                      size="sm"
                      disabled={busyId === ord.invoice_no}
                      onClick={() => handleTagDue(ord)}
                      className="h-7 px-2.5 text-[11px] bg-amber-600 hover:bg-amber-700 text-white"
                    >
                      Tag
                    </Button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Held Advances — 1-click Apply to Today's Event */}
          {(data?.heldAdvances || []).length > 0 && (
            <div className="rounded-xl border border-stone-200 bg-stone-50 p-3 space-y-2">
              <div className="text-xs font-bold text-stone-800">
                {t('operations.cashDesk.closing.heldAdvancesApply')}
              </div>
              {data.heldAdvances.slice(0, 8).map((adv: any) => {
                const rem = Number(adv.amount) - Number(adv.amount_utilized || 0) - Number(adv.amount_refunded || 0);
                return (
                  <div key={adv.id} className="flex flex-wrap items-center justify-between gap-2 bg-white p-2 rounded-lg border border-stone-200 text-xs">
                    <div className="min-w-0">
                      <span className="font-semibold text-stone-900">{adv.guest_name || adv.payer_vpa || adv.received_date}</span>
                      <span className="ml-2 font-mono text-emerald-700 font-bold">{formatINR(rem)}</span>
                      <span className="ml-1.5 text-[10px] text-stone-400">({adv.payment_mode})</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={advInvoice[adv.id] || ''}
                        onChange={(e) => setAdvInvoice((prev) => ({ ...prev, [adv.id]: e.target.value }))}
                        placeholder="Invoice #"
                        className="w-24 px-2 py-1 rounded border border-stone-200 text-xs font-mono"
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={busyId === adv.id}
                        onClick={() => handleApplyAdvance(adv)}
                        className="h-7 px-2.5 text-[11px] bg-stone-900 hover:bg-stone-800 text-white"
                      >
                        {t('operations.cashDesk.closing.applyToEvent')}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* STEP 3: Individual Waiter Payouts */}
      <Card className="border-stone-200">
        <CardHeader className="pb-2.5 border-b border-stone-100">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm font-bold text-stone-900 flex items-center gap-2">
              <Users className="h-4 w-4 text-sky-600" />
              {t('operations.cashDesk.closing.step3Title')}
            </CardTitle>
            {Math.abs(recon?.tipAllocationGap || 0) >= 0.01 && (
              <Badge variant="danger" className="font-mono">
                {t('operations.cashDesk.closing.tipGapBadge', { gap: formatINR(recon.tipAllocationGap) })}
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {payableTips.length === 0 ? (
            <div className="p-6 text-center text-xs text-stone-400">
              {t('operations.cashDesk.closing.noPayableTips')}
            </div>
          ) : (
            <div className="divide-y divide-stone-100 text-xs">
              {payableTips.map((tip: any) => (
                <div key={tip.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-stone-900">
                        {tip.employee ? getLocalizedMasterName(tip.employee, locale) : '—'}
                      </span>
                      <Badge variant="outline" className="text-[10px]">
                        {t(`operations.cashDesk.tips.kinds.${tip.entry_kind}`)}
                      </Badge>
                      {absentSet.has(tip.employee_id) && (
                        <Badge variant="warning" className="text-[9px]">
                          {t('operations.cashDesk.tips.softAbsent')}
                        </Badge>
                      )}
                    </div>
                    {tip.entry_kind === 'DigitalTip' && tip.payout_status === 'pending' && (recon?.tipAllocationGap || 0) > 0 && (
                      <input
                        type="text"
                        value={unverifiedReasons[tip.id] || ''}
                        onChange={(e) => setUnverifiedReasons((prev) => ({ ...prev, [tip.id]: e.target.value }))}
                        placeholder={t('operations.cashDesk.closing.unverifiedReasonPlaceholder')}
                        className="mt-1.5 w-60 max-w-full px-2 py-1 rounded border border-rose-300 text-[11px]"
                      />
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono font-bold text-stone-900">{formatINR(tip.amount)}</span>
                    {tip.payout_status === 'paid' ? (
                      <Badge variant="success">{t('operations.cashDesk.closing.paidBadge')}</Badge>
                    ) : tip.payout_status === 'deferred' ? (
                      <Badge variant="warning">{t('operations.cashDesk.closing.deferredBadge')}</Badge>
                    ) : !isFinal ? (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busyId === tip.id}
                          onClick={() => handleWaiterPayout(tip, 'defer')}
                          className="h-7 px-2 text-[11px]"
                        >
                          {t('operations.cashDesk.closing.deferBtn')}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyId === tip.id}
                          onClick={() => handleWaiterPayout(tip, 'pay_at_closing')}
                          className="h-7 px-2.5 text-[11px] bg-emerald-700 hover:bg-emerald-800 text-white font-semibold"
                        >
                          {t('operations.cashDesk.closing.paidBtn')}
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* STEP 4: Management Daily Truth Card, Lock Day & 1-Click WhatsApp */}
      <Card className="border-2 border-stone-200">
        <CardHeader className="pb-2.5 border-b border-stone-100 bg-stone-50/70">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm font-bold text-stone-900 flex items-center gap-2">
              <Landmark className="h-4 w-4 text-emerald-700" />
              {t('operations.cashDesk.closing.step4Title')}
            </CardTitle>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenWhatsapp('sale')}
                className="h-7 px-2.5 text-[11px] gap-1 text-emerald-800 border-emerald-300 hover:bg-emerald-50"
              >
                <Copy className="h-3 w-3" />
                {t('operations.cashDesk.whatsapp.copySaleBtn')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenWhatsapp('cashbook')}
                className="h-7 px-2.5 text-[11px] gap-1 text-stone-700"
              >
                <Copy className="h-3 w-3" />
                {t('operations.cashDesk.whatsapp.copyCashbookBtn')}
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-4 space-y-4 text-xs">
          {/* 3 Distinct Paytm Bank Figures */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="p-3 rounded-xl border border-stone-200 bg-white">
              <div className="text-[11px] text-stone-500">{t('finance.sales.paytm.kpis.netTxnValue')}</div>
              <div className="text-lg font-black font-mono text-stone-900">{formatINR(paytm?.netTxnValue ?? 0)}</div>
            </div>
            <div className="p-3 rounded-xl border border-stone-200 bg-white">
              <div className="text-[11px] text-stone-500">{t('finance.sales.paytm.kpis.expectedNetPayable')}</div>
              <div className="text-lg font-black font-mono text-stone-900">{formatINR(paytm?.expectedNetPayable ?? 0)}</div>
              <div className="text-[10px] text-stone-500 font-mono">
                MDR+GST: {formatINR(paytm?.totalFee ?? 0)}
              </div>
            </div>
            <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50/40">
              <div className="text-[11px] text-emerald-800">{t('finance.sales.paytm.kpis.bankSettled')}</div>
              <div className="text-lg font-black font-mono text-emerald-700">{formatINR(paytm?.totalBankSettledToday ?? 0)}</div>
            </div>
          </div>

          {/* Blind Count Protected Variance Display */}
          {!blindSubmitted ? (
            <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/60 text-amber-950 font-medium flex items-center gap-2">
              <EyeOff className="h-4 w-4 text-amber-700 shrink-0" />
              <span>{t('operations.cashDesk.closing.blindLockedMessage')}</span>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="p-3 rounded-xl border border-stone-200 bg-stone-50">
                <div className="text-[10px] text-stone-500">
                  {recon?.finalCashSales !== null
                    ? t('operations.cashDesk.closing.cashSalesFinal')
                    : t('operations.cashDesk.closing.cashSalesEst')}
                </div>
                <div className="text-base font-black font-mono text-stone-900">
                  {formatINR(recon?.finalCashSales ?? recon?.provisionalEstimatedCashSales ?? 0)}
                </div>
              </div>
              <div className="p-3 rounded-xl border border-stone-200 bg-stone-50">
                <div className="text-[10px] text-stone-500">
                  {recon?.finalExpectedCash !== null
                    ? t('operations.cashDesk.closing.expectedFinal')
                    : t('operations.cashDesk.closing.expectedEst')}
                </div>
                <div className="text-base font-black font-mono text-stone-900">
                  {formatINR(recon?.finalExpectedCash ?? recon?.provisionalExpectedCash ?? 0)}
                </div>
              </div>
              <div
                className={`p-3 rounded-xl border ${
                  recon?.finalOverShort === null
                    ? 'border-amber-200 bg-amber-50/60'
                    : Math.abs(recon?.finalOverShort ?? 0) <= (data?.settings?.cashVarianceTolerance ?? 50)
                    ? 'border-emerald-200 bg-emerald-50/60'
                    : 'border-rose-200 bg-rose-50/60'
                }`}
              >
                <div className="text-[10px] text-stone-600">
                  {recon?.finalOverShort !== null
                    ? t('operations.cashDesk.closing.overShortFinal')
                    : t('operations.cashDesk.closing.overShortEst')}
                </div>
                <div className="text-base font-black font-mono text-stone-900">
                  {formatINR(recon?.finalOverShort ?? recon?.provisionalOverShort ?? 0)}
                </div>
              </div>
              <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50/60">
                <div className="text-[10px] text-emerald-800">{t('operations.cashDesk.closing.closingCash')}</div>
                <div className="text-base font-black font-mono text-emerald-800">
                  {formatINR(recon?.closingCashAfterTips ?? 0)}
                </div>
              </div>
            </div>
          )}

          {/* Mode Mismatch & Unresolved Disclosures */}
          {(paytm?.unresolvedCount ?? 0) > 0 && (
            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-950 font-medium">
              {t('operations.cashDesk.closing.unresolvedDisclosure', {
                count: paytm.unresolvedCount,
                amount: formatINR(paytm.unresolvedAmount),
              })}
            </div>
          )}
          {Math.abs(recon?.petpoojaModeMismatch ?? 0) > 10 && (
            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-950">
              {t('operations.cashDesk.closing.modeMismatchWarning', {
                amount: formatINR(recon.petpoojaModeMismatch),
              })}
            </div>
          )}

          {/* Variance Note & Actions */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
            <input
              type="text"
              disabled={isFinal}
              value={varianceNote}
              onChange={(e) => setVarianceNote(e.target.value)}
              placeholder={t('operations.cashDesk.closing.varianceNotePlaceholder')}
              className="flex-1 px-3 py-2 rounded-lg border border-stone-300 text-xs text-stone-900"
            />
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {!isFinal ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={savingFinalize}
                    onClick={() => handleFinalizeAction('provisional')}
                  >
                    {t('operations.cashDesk.closing.saveProvisional')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={savingFinalize || !recon?.canFinalize}
                    onClick={() => handleFinalizeAction('finalize')}
                    className="bg-emerald-700 hover:bg-emerald-800 text-white font-semibold gap-1.5"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    {t('operations.cashDesk.closing.finalizeLock')}
                  </Button>
                </>
              ) : auth?.isAdmin ? (
                <>
                  <input
                    type="text"
                    value={reopenReason}
                    onChange={(e) => setReopenReason(e.target.value)}
                    placeholder={t('operations.cashDesk.closing.reopenReasonPlaceholder')}
                    className="w-44 px-2 py-1.5 rounded-lg border border-stone-300 text-xs"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={savingFinalize || !reopenReason.trim()}
                    onClick={() => handleFinalizeAction('reopen')}
                    className="gap-1"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {t('operations.cashDesk.closing.reopenBtn')}
                  </Button>
                </>
              ) : (
                <Badge variant="success" className="gap-1 py-1 px-2.5">
                  <Lock className="h-3 w-3" />
                  {t('operations.cashDesk.closing.lockedBadge')}
                </Badge>
              )}
            </div>
          </div>

          {!isFinal && (recon?.finalizeBlockers || []).length > 0 && (
            <div className="text-[11px] text-stone-500">
              {t('operations.cashDesk.closing.gateBlocked')}:{' '}
              {(recon.finalizeBlockers || []).map((b: string) => t(`operations.cashDesk.closing.blockers.${b}`)).join(' · ')}
            </div>
          )}

          {/* Sales Summary Meta */}
          <div className="text-[11px] text-stone-400 pt-1 border-t border-stone-100 flex flex-wrap justify-between gap-2">
            <span>Gross: {formatINR(sales?.ppGrossSales ?? 0)} · Grand MTD: {formatINR(sales?.grandMtdGross ?? 0)}</span>
            <span>PAX: {sales?.dineInPax ?? 0}</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
