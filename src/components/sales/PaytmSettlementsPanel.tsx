'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { useI18n } from '@/lib/i18n/context';
import { formatINR, getTodayBusinessDate } from '@/lib/utils';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import {
  CreditCard,
  Landmark,
  RefreshCw,
  Clock,
  AlertCircle,
  CheckCircle2,
  Plus,
  Trash2,
  X,
  Wallet,
  Split,
  ReceiptText,
} from 'lucide-react';

interface PaytmPosMasterItem {
  pos_id: string;
  display_name_en: string;
  display_name_hi: string | null;
  default_channel: string;
  auto_classify_purpose: string | null;
}

interface PaytmSummary {
  txnCount: number;
  acquiringGross: number;
  refundGross: number;
  netTxnValue: number;
  totalCommission: number;
  totalGstOnFee: number;
  totalFee: number;
  effectiveFeePercent: number;
  expectedNetPayable: number;
  settledAmountOnTxns: number;
  totalBankSettledInRange: number;
  unsettledCount: number;
  unsettledAmount: number;
  unresolvedTxnCount: number;
  unresolvedTxnAmount: number;
}

interface PaytmModeBreakdown {
  payment_mode: string;
  mode_group: string;
  count: number;
  gross_amount: number;
  commission: number;
  gst_on_fee: number;
  total_fee: number;
  expected_net: number;
  effective_fee_percent: number;
  schemes: Record<string, { count: number; amount: number; total_fee: number }>;
}

interface PaytmUtrBatch {
  payout_date: string;
  utr_no: string;
  payout_id: string;
  entry_count: number;
  total_settled: number;
  latest_settled_at: string;
}

interface UnassignedAdvance {
  id: string;
  received_date: string;
  amount: number;
  payer_vpa: string | null;
  payment_mode: string;
  assignment_status: string;
  lifecycle_status: string;
  paytm_transaction_id: string | null;
  paytm_txn_ref: string | null;
  notes: string | null;
}

interface PaytmAllocation {
  id?: string;
  amount: number;
  allocation_type: AllocationType;
  invoice_no?: string | null;
  booking_advance_id?: string | null;
  notes?: string | null;
  match_source?: string;
}

interface PaytmTransactionRow {
  id: string;
  transaction_id: string;
  transaction_type: 'ACQUIRING' | 'REFUND' | 'REVERSAL';
  business_date: string;
  transaction_at: string;
  pos_id: string;
  payment_mode: string;
  mode_group: string;
  card_scheme: string | null;
  issuing_bank: string | null;
  card_last4: string | null;
  customer_vpa: string | null;
  amount: number;
  commission: number;
  gst_on_fee: number;
  total_fee: number;
  expected_net_amount: number;
  settled_amount: number;
  settled_at: string | null;
  is_settled: boolean;
  allocation_status: 'unresolved' | 'partially_allocated' | 'resolved';
  unallocated_amount: number;
  allocations: PaytmAllocation[];
}

type AllocationType =
  | 'bill_payment'
  | 'digital_tip'
  | 'booking_advance'
  | 'due_collection'
  | 'same_day_reversal'
  | 'prior_day_refund'
  | 'advance_refund'
  | 'non_operating';

interface AllocationDraftRow {
  key: string;
  allocation_type: AllocationType;
  amount: string;
  invoice_no: string;
  notes: string;
}

const ALLOCATION_TYPES: AllocationType[] = [
  'bill_payment',
  'digital_tip',
  'booking_advance',
  'due_collection',
  'same_day_reversal',
  'prior_day_refund',
  'advance_refund',
  'non_operating',
];

function shiftIsoDate(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function formatTimeIst(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZone: 'Asia/Kolkata',
    });
  } catch {
    return '';
  }
}

export function PaytmSettlementsPanel() {
  const { t, locale } = useI18n();
  const todayIst = getTodayBusinessDate();

  const [startDate, setStartDate] = useState<string>(() => shiftIsoDate(todayIst, -6));
  const [endDate, setEndDate] = useState<string>(todayIst);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [modeFilter, setModeFilter] = useState<string>('all');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [posMaster, setPosMaster] = useState<PaytmPosMasterItem[]>([]);
  const [summary, setSummary] = useState<PaytmSummary | null>(null);
  const [modeBreakdown, setModeBreakdown] = useState<PaytmModeBreakdown[]>([]);
  const [utrBatches, setUtrBatches] = useState<PaytmUtrBatch[]>([]);
  const [unassignedAdvances, setUnassignedAdvances] = useState<UnassignedAdvance[]>([]);
  const [transactions, setTransactions] = useState<PaytmTransactionRow[]>([]);

  // Allocation / Split Drawer state
  const [activeTxn, setActiveTxn] = useState<PaytmTransactionRow | null>(null);
  const [draftRows, setDraftRows] = useState<AllocationDraftRow[]>([]);
  const [savingAlloc, setSavingAlloc] = useState(false);
  const [allocError, setAllocError] = useState<string | null>(null);

  useModalKeyboard(Boolean(activeTxn), () => {
    if (!savingAlloc) setActiveTxn(null);
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        startDate,
        endDate,
        allocationStatus: statusFilter,
        paymentMode: modeFilter,
      });
      const res = await fetch(`/api/finance/paytm/transactions?${params.toString()}`, {
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || t('finance.sales.paytm.loadError'));
      }
      setPosMaster(data.posMaster || []);
      setSummary(data.summary || null);
      setModeBreakdown(data.modeBreakdown || []);
      setUtrBatches(data.utrBatches || []);
      setUnassignedAdvances(data.unassignedAdvances || []);
      setTransactions(data.transactions || []);
    } catch (err: any) {
      setError(err?.message || t('finance.sales.paytm.loadError'));
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, statusFilter, modeFilter, t]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const posLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of posMaster) {
      map.set(p.pos_id, locale === 'hi' && p.display_name_hi ? p.display_name_hi : p.display_name_en);
    }
    return map;
  }, [posMaster, locale]);

  const statusOptions = useMemo(
    () => [
      { value: 'all', label: t('finance.sales.paytm.filters.allStatuses') },
      { value: 'unresolved', label: t('finance.sales.paytm.statuses.unresolved') },
      { value: 'partially_allocated', label: t('finance.sales.paytm.statuses.partially_allocated') },
      { value: 'resolved', label: t('finance.sales.paytm.statuses.resolved') },
    ],
    [t]
  );

  const modeOptions = useMemo(() => {
    const opts = [{ value: 'all', label: t('finance.sales.paytm.filters.allModes') }];
    const seen = new Set<string>();
    for (const m of modeBreakdown) {
      if (!seen.has(m.payment_mode)) {
        seen.add(m.payment_mode);
        opts.push({ value: m.payment_mode, label: m.payment_mode });
      }
    }
    return opts;
  }, [modeBreakdown, t]);

  const allocationTypeOptions = useMemo(
    () =>
      ALLOCATION_TYPES.map((type) => ({
        value: type,
        label: t(`finance.sales.paytm.allocationTypes.${type}`),
      })),
    [t]
  );

  const openAllocationDrawer = (txn: PaytmTransactionRow) => {
    setAllocError(null);
    setActiveTxn(txn);
    const absAmount = Math.abs(Number(txn.amount) || 0);
    if (txn.allocations && txn.allocations.length > 0) {
      setDraftRows(
        txn.allocations.map((a, idx) => ({
          key: `${a.id || 'row'}-${idx}`,
          allocation_type: a.allocation_type,
          amount: String(round2(Number(a.amount) || 0)),
          invoice_no: a.invoice_no || '',
          notes: a.notes || '',
        }))
      );
    } else {
      const defaultType: AllocationType =
        txn.transaction_type === 'REFUND'
          ? 'prior_day_refund'
          : txn.transaction_type === 'REVERSAL'
          ? 'same_day_reversal'
          : 'bill_payment';
      setDraftRows([
        {
          key: crypto.randomUUID(),
          allocation_type: defaultType,
          amount: String(round2(absAmount)),
          invoice_no: '',
          notes: '',
        },
      ]);
    }
  };

  const addDraftRow = () => {
    if (!activeTxn) return;
    const targetAbs = Math.abs(Number(activeTxn.amount) || 0);
    const allocated = draftRows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
    const remaining = Math.max(0, round2(targetAbs - allocated));
    setDraftRows((prev) => [
      ...prev,
      {
        key: crypto.randomUUID(),
        allocation_type: remaining > 0 ? 'digital_tip' : 'bill_payment',
        amount: remaining > 0 ? String(remaining) : '',
        invoice_no: '',
        notes: '',
      },
    ]);
  };

  const removeDraftRow = (key: string) => {
    setDraftRows((prev) => prev.filter((r) => r.key !== key));
  };

  const updateDraftRow = (key: string, patch: Partial<AllocationDraftRow>) => {
    setDraftRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  const targetAbsAmount = activeTxn ? Math.abs(Number(activeTxn.amount) || 0) : 0;
  const allocatedTotal = round2(draftRows.reduce((s, r) => s + (Number(r.amount) || 0), 0));
  const remainingUnallocated = round2(targetAbsAmount - allocatedTotal);
  const isOverAllocated = remainingUnallocated < -0.005;

  const saveAllocations = async () => {
    if (!activeTxn) return;
    if (isOverAllocated) {
      setAllocError(t('finance.sales.paytm.drawer.overAllocatedError'));
      return;
    }
    const validRows = draftRows
      .map((r) => ({
        allocation_type: r.allocation_type,
        amount: round2(Number(r.amount) || 0),
        invoice_no: r.invoice_no.trim() || null,
        notes: r.notes.trim() || null,
      }))
      .filter((r) => r.amount > 0);

    setSavingAlloc(true);
    setAllocError(null);
    try {
      const res = await fetch('/api/finance/paytm/allocations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          paytm_transaction_id: activeTxn.id,
          allocations: validRows,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || t('finance.sales.paytm.drawer.saveFailed'));
      }
      setActiveTxn(null);
      await loadData();
    } catch (err: any) {
      setAllocError(err?.message || t('finance.sales.paytm.drawer.saveFailed'));
    } finally {
      setSavingAlloc(false);
    }
  };

  return (
    <div className="space-y-5 min-w-0">
      {/* Filter Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white border border-stone-200 rounded-xl p-3 text-xs">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <label className="font-semibold text-stone-600 flex items-center gap-1.5">
            <span>{t('finance.sales.insights.fromLabel')}:</span>
            <input
              type="date"
              value={startDate}
              max={endDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="px-2 py-1 border border-stone-200 rounded-lg font-semibold text-stone-800 bg-white"
            />
          </label>
          <label className="font-semibold text-stone-600 flex items-center gap-1.5">
            <span>{t('finance.sales.insights.toLabel')}:</span>
            <input
              type="date"
              value={endDate}
              min={startDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="px-2 py-1 border border-stone-200 rounded-lg font-semibold text-stone-800 bg-white"
            />
          </label>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setStartDate(shiftIsoDate(todayIst, -6));
                setEndDate(todayIst);
              }}
              className="px-2.5 py-1 rounded-lg border border-stone-200 bg-stone-50 hover:bg-stone-100 font-semibold text-stone-700 cursor-pointer"
            >
              {t('finance.sales.insights.preset7d')}
            </button>
            <button
              type="button"
              onClick={() => {
                setStartDate(`${todayIst.slice(0, 7)}-01`);
                setEndDate(todayIst);
              }}
              className="px-2.5 py-1 rounded-lg border border-stone-200 bg-stone-50 hover:bg-stone-100 font-semibold text-stone-700 cursor-pointer"
            >
              {t('finance.sales.insights.presetMtd')}
            </button>
            <button
              type="button"
              onClick={() => {
                setStartDate(shiftIsoDate(todayIst, -29));
                setEndDate(todayIst);
              }}
              className="px-2.5 py-1 rounded-lg border border-stone-200 bg-stone-50 hover:bg-stone-100 font-semibold text-stone-700 cursor-pointer"
            >
              {t('finance.sales.insights.preset30d')}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="w-40 min-w-0">
            <SearchableSelect
              options={statusOptions}
              value={statusFilter}
              onChange={(val) => setStatusFilter(val || 'all')}
              searchable={false}
              size="sm"
              aria-label={t('finance.sales.paytm.filters.allStatuses')}
            />
          </div>
          <div className="w-40 min-w-0">
            <SearchableSelect
              options={modeOptions}
              value={modeFilter}
              onChange={(val) => setModeFilter(val || 'all')}
              searchable={modeOptions.length >= 6}
              size="sm"
              aria-label={t('finance.sales.paytm.filters.allModes')}
            />
          </div>
          <Button variant="outline" size="sm" onClick={loadData} disabled={loading} className="h-8 px-2.5">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* 3 Distinct KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="border-stone-200">
          <CardContent className="p-4 space-y-1">
            <div className="flex items-center justify-between text-xs font-medium text-stone-500">
              <span>{t('finance.sales.paytm.kpis.netTxnValue')}</span>
              <CreditCard className="h-4 w-4 text-sky-600" />
            </div>
            <div className="text-2xl font-black text-stone-900 font-mono">
              {loading && !summary ? '—' : formatINR(summary?.netTxnValue ?? 0)}
            </div>
            <div className="text-[11px] text-stone-500 flex flex-wrap gap-x-2">
              <span>{t('finance.sales.paytm.kpis.txnCount', { count: summary?.txnCount ?? 0 })}</span>
              {(summary?.refundGross ?? 0) !== 0 && (
                <span className="text-rose-600 font-medium">
                  {t('finance.sales.paytm.kpis.refunds', { amount: formatINR(Math.abs(summary?.refundGross ?? 0)) })}
                </span>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="border-stone-200">
          <CardContent className="p-4 space-y-1">
            <div className="flex items-center justify-between text-xs font-medium text-stone-500">
              <span>{t('finance.sales.paytm.kpis.expectedNetPayable')}</span>
              <Wallet className="h-4 w-4 text-amber-600" />
            </div>
            <div className="text-2xl font-black text-stone-900 font-mono">
              {loading && !summary ? '—' : formatINR(summary?.expectedNetPayable ?? 0)}
            </div>
            <div className="text-[11px] text-stone-500 flex flex-wrap gap-x-2">
              <span>
                {t('finance.sales.paytm.kpis.feesBreakdown', {
                  fee: formatINR(summary?.totalFee ?? 0),
                  percent: summary?.effectiveFeePercent ?? 0,
                })}
              </span>
              {(summary?.unresolvedTxnCount ?? 0) > 0 && (
                <span className="text-amber-700 font-semibold">
                  {t('finance.sales.paytm.kpis.unresolvedCount', { count: summary?.unresolvedTxnCount ?? 0 })}
                </span>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="border-stone-200">
          <CardContent className="p-4 space-y-1">
            <div className="flex items-center justify-between text-xs font-medium text-stone-500">
              <span>{t('finance.sales.paytm.kpis.bankSettled')}</span>
              <Landmark className="h-4 w-4 text-emerald-600" />
            </div>
            <div className="text-2xl font-black text-emerald-700 font-mono">
              {loading && !summary ? '—' : formatINR(summary?.totalBankSettledInRange ?? 0)}
            </div>
            <div className="text-[11px] text-stone-500 flex flex-wrap gap-x-2">
              <span>{t('finance.sales.paytm.kpis.utrBatchCount', { count: utrBatches.length })}</span>
              {(summary?.unsettledCount ?? 0) > 0 && (
                <span className="text-amber-700 font-medium inline-flex items-center gap-0.5">
                  <Clock className="h-3 w-3" />
                  {t('finance.sales.paytm.kpis.pendingSettlement', {
                    count: summary?.unsettledCount ?? 0,
                    amount: formatINR(summary?.unsettledAmount ?? 0),
                  })}
                </span>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Mode Breakdown + UTR Batches */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <Card className="lg:col-span-7 border-stone-200 overflow-hidden min-w-0">
          <CardHeader className="pb-2.5 border-b border-stone-100">
            <CardTitle className="text-sm font-bold text-stone-900">
              {t('finance.sales.paytm.modes.title')}
            </CardTitle>
            <CardDescription className="text-xs text-stone-500">
              {t('finance.sales.paytm.modes.subtitle')}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {modeBreakdown.length === 0 ? (
              <div className="p-8 text-center text-xs text-stone-400">
                {loading ? t('finance.sales.paytm.loading') : t('finance.sales.paytm.empty')}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-stone-50 border-b border-stone-200 text-stone-600 font-semibold">
                    <tr>
                      <th className="p-2.5">{t('finance.sales.paytm.modes.colMode')}</th>
                      <th className="p-2.5 text-center">{t('finance.sales.paytm.modes.colCount')}</th>
                      <th className="p-2.5 text-right">{t('finance.sales.paytm.modes.colGross')}</th>
                      <th className="p-2.5 text-right">{t('finance.sales.paytm.modes.colMdr')}</th>
                      <th className="p-2.5 text-right">{t('finance.sales.paytm.modes.colGst')}</th>
                      <th className="p-2.5 text-right">{t('finance.sales.paytm.modes.colFeePct')}</th>
                      <th className="p-2.5 text-right">{t('finance.sales.paytm.modes.colNet')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {modeBreakdown.map((m) => {
                      const schemeKeys = Object.keys(m.schemes).filter((k) => k !== 'STANDARD');
                      return (
                        <tr key={m.payment_mode} className="hover:bg-stone-50/50">
                          <td className="p-2.5">
                            <div className="font-semibold text-stone-900">{m.payment_mode}</div>
                            {schemeKeys.length > 0 && (
                              <div className="flex flex-wrap gap-1 mt-0.5">
                                {schemeKeys.map((sk) => (
                                  <span
                                    key={sk}
                                    className="text-[10px] px-1.5 py-0.2 rounded bg-stone-100 text-stone-600 font-mono"
                                  >
                                    {sk}: {m.schemes[sk].count}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="p-2.5 text-center font-mono text-stone-700">{m.count}</td>
                          <td className="p-2.5 text-right font-mono font-medium text-stone-900 whitespace-nowrap">
                            {formatINR(m.gross_amount)}
                          </td>
                          <td className="p-2.5 text-right font-mono text-rose-600 whitespace-nowrap">
                            {formatINR(m.commission)}
                          </td>
                          <td className="p-2.5 text-right font-mono text-rose-500 whitespace-nowrap">
                            {formatINR(m.gst_on_fee)}
                          </td>
                          <td className="p-2.5 text-right font-mono text-stone-600 whitespace-nowrap">
                            {m.effective_fee_percent.toFixed(2)}%
                          </td>
                          <td className="p-2.5 text-right font-mono font-bold text-emerald-700 whitespace-nowrap">
                            {formatINR(m.expected_net)}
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

        <Card className="lg:col-span-5 border-stone-200 overflow-hidden min-w-0">
          <CardHeader className="pb-2.5 border-b border-stone-100">
            <CardTitle className="text-sm font-bold text-stone-900 flex items-center gap-2">
              <Landmark className="h-4 w-4 text-emerald-600" />
              {t('finance.sales.paytm.utr.title')}
            </CardTitle>
            <CardDescription className="text-xs text-stone-500">
              {t('finance.sales.paytm.utr.subtitle')}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {utrBatches.length === 0 ? (
              <div className="p-8 text-center text-xs text-stone-400">
                {loading ? t('finance.sales.paytm.loading') : t('finance.sales.paytm.utr.empty')}
              </div>
            ) : (
              <div className="overflow-x-auto max-h-72 overflow-y-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-stone-50 border-b border-stone-200 text-stone-600 font-semibold sticky top-0">
                    <tr>
                      <th className="p-2.5">{t('finance.sales.paytm.utr.colDate')}</th>
                      <th className="p-2.5">{t('finance.sales.paytm.utr.colUtr')}</th>
                      <th className="p-2.5 text-center">{t('finance.sales.paytm.utr.colEntries')}</th>
                      <th className="p-2.5 text-right">{t('finance.sales.paytm.utr.colAmount')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {utrBatches.map((u) => (
                      <tr key={`${u.payout_date}-${u.utr_no}-${u.payout_id}`} className="hover:bg-stone-50/50">
                        <td className="p-2.5 font-medium text-stone-800 whitespace-nowrap">
                          {u.payout_date}
                        </td>
                        <td className="p-2.5 min-w-0">
                          <div className="font-mono text-[11px] font-semibold text-stone-900 truncate max-w-[140px]" title={u.utr_no}>
                            {u.utr_no}
                          </div>
                          <div className="font-mono text-[10px] text-stone-400 truncate max-w-[140px]" title={u.payout_id}>
                            {u.payout_id}
                          </div>
                        </td>
                        <td className="p-2.5 text-center font-mono text-stone-600">{u.entry_count}</td>
                        <td className="p-2.5 text-right font-mono font-bold text-emerald-700 whitespace-nowrap">
                          {formatINR(u.total_settled)}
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

      {/* Compact Read-Only Unassigned Advances Queue */}
      {unassignedAdvances.length > 0 && (
        <Card className="border-amber-200 bg-amber-50/30 overflow-hidden">
          <CardHeader className="pb-2 border-b border-amber-200/60">
            <CardTitle className="text-sm font-bold text-amber-950 flex items-center justify-between gap-2">
              <span>{t('finance.sales.paytm.advances.title', { count: unassignedAdvances.length })}</span>
              <Badge variant="warning" className="text-[10px]">
                {t('finance.sales.paytm.advances.badgeUnassigned')}
              </Badge>
            </CardTitle>
            <CardDescription className="text-xs text-amber-900/75">
              {t('finance.sales.paytm.advances.subtitle')}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto max-h-56 overflow-y-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-amber-50 border-b border-amber-200/60 text-amber-900 font-semibold sticky top-0">
                  <tr>
                    <th className="p-2.5">{t('finance.sales.paytm.advances.colDate')}</th>
                    <th className="p-2.5">{t('finance.sales.paytm.advances.colPayer')}</th>
                    <th className="p-2.5">{t('finance.sales.paytm.advances.colRef')}</th>
                    <th className="p-2.5 text-right">{t('finance.sales.paytm.advances.colAmount')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-amber-100">
                  {unassignedAdvances.map((adv) => (
                    <tr key={adv.id} className="bg-white/70">
                      <td className="p-2.5 font-medium text-stone-800 whitespace-nowrap">
                        {adv.received_date}
                      </td>
                      <td className="p-2.5 font-mono text-[11px] text-stone-700 break-all">
                        {adv.payer_vpa || '—'}
                      </td>
                      <td className="p-2.5 font-mono text-[11px] text-stone-500">
                        {adv.paytm_txn_ref || '—'}
                      </td>
                      <td className="p-2.5 text-right font-mono font-bold text-stone-900 whitespace-nowrap">
                        {formatINR(adv.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Transactions List */}
      <Card className="border-stone-200 overflow-hidden">
        <CardHeader className="pb-2.5 border-b border-stone-100">
          <CardTitle className="text-sm font-bold text-stone-900 flex items-center gap-2">
            <ReceiptText className="h-4 w-4 text-sky-600" />
            {t('finance.sales.paytm.txns.title', { count: transactions.length })}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {transactions.length === 0 ? (
            <div className="p-10 text-center text-xs text-stone-400">
              {loading ? t('finance.sales.paytm.loading') : t('finance.sales.paytm.empty')}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-stone-50 border-b border-stone-200 text-stone-600 font-semibold">
                  <tr>
                    <th className="p-2.5">{t('finance.sales.paytm.txns.colDateTime')}</th>
                    <th className="p-2.5">{t('finance.sales.paytm.txns.colTerminal')}</th>
                    <th className="p-2.5">{t('finance.sales.paytm.txns.colMode')}</th>
                    <th className="p-2.5 text-right">{t('finance.sales.paytm.txns.colAmount')}</th>
                    <th className="p-2.5 text-right">{t('finance.sales.paytm.txns.colFee')}</th>
                    <th className="p-2.5 text-center">{t('finance.sales.paytm.txns.colSettlement')}</th>
                    <th className="p-2.5 text-center">{t('finance.sales.paytm.txns.colAllocation')}</th>
                    <th className="p-2.5 text-right">{t('finance.sales.paytm.txns.colAction')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {transactions.slice(0, 200).map((txn) => (
                    <tr key={txn.id} className="hover:bg-stone-50/50">
                      <td className="p-2.5 whitespace-nowrap">
                        <div className="font-semibold text-stone-900">{txn.business_date}</div>
                        <div className="text-[10px] text-stone-400 font-mono">
                          {formatTimeIst(txn.transaction_at)}
                        </div>
                      </td>
                      <td className="p-2.5">
                        <div className="font-medium text-stone-800">
                          {posLabelMap.get(txn.pos_id) || txn.pos_id}
                        </div>
                        <div className="text-[10px] text-stone-400 font-mono truncate max-w-[140px]" title={txn.transaction_id}>
                          {txn.transaction_id.slice(-10)}
                        </div>
                      </td>
                      <td className="p-2.5">
                        <div className="font-medium text-stone-800 flex items-center gap-1">
                          <span>{txn.payment_mode}</span>
                          {txn.transaction_type !== 'ACQUIRING' && (
                            <Badge variant="danger" className="text-[9px] px-1 py-0">
                              {txn.transaction_type}
                            </Badge>
                          )}
                        </div>
                        <div className="text-[10px] text-stone-400 font-mono truncate max-w-[160px]">
                          {[txn.card_scheme, txn.issuing_bank, txn.customer_vpa].filter(Boolean).join(' · ') || '—'}
                        </div>
                      </td>
                      <td
                        className={`p-2.5 text-right font-mono font-bold whitespace-nowrap ${
                          Number(txn.amount) < 0 ? 'text-rose-600' : 'text-stone-900'
                        }`}
                      >
                        {formatINR(txn.amount)}
                      </td>
                      <td className="p-2.5 text-right font-mono text-stone-600 whitespace-nowrap">
                        {formatINR(txn.total_fee)}
                      </td>
                      <td className="p-2.5 text-center whitespace-nowrap">
                        {txn.is_settled ? (
                          <Badge variant="success" className="text-[10px]">
                            {t('finance.sales.paytm.statuses.settled')}
                          </Badge>
                        ) : (
                          <Badge variant="warning" className="text-[10px]">
                            {t('finance.sales.paytm.statuses.unsettled')}
                          </Badge>
                        )}
                      </td>
                      <td className="p-2.5 text-center whitespace-nowrap">
                        {txn.allocation_status === 'resolved' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <CheckCircle2 className="h-3 w-3" />
                            {t('finance.sales.paytm.statuses.resolved')}
                          </span>
                        ) : txn.allocation_status === 'partially_allocated' ? (
                          <Badge variant="warning" className="text-[10px]">
                            {t('finance.sales.paytm.statuses.partially_allocated')}
                          </Badge>
                        ) : (
                          <Badge variant="danger" className="text-[10px]">
                            {t('finance.sales.paytm.statuses.unresolved')}
                          </Badge>
                        )}
                      </td>
                      <td className="p-2.5 text-right whitespace-nowrap">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => openAllocationDrawer(txn)}
                          className="h-7 px-2 text-[11px] gap-1"
                        >
                          <Split className="h-3 w-3" />
                          <span>{t('finance.sales.paytm.txns.allocateBtn')}</span>
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {transactions.length > 200 && (
                <div className="p-2.5 text-center text-[11px] text-stone-500 bg-stone-50 border-t border-stone-100">
                  {t('finance.sales.paytm.txns.truncatedNotice', { total: transactions.length })}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Allocation / Split Drawer Modal */}
      {activeTxn && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-stone-900/60 p-0 sm:p-4 backdrop-blur-sm"
        >
          <div className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl bg-white shadow-2xl border border-stone-200 overflow-hidden max-h-[92vh] flex flex-col">
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-stone-100 bg-stone-50">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-stone-900 flex items-center gap-2">
                  <Split className="h-4 w-4 text-amber-600" />
                  {t('finance.sales.paytm.drawer.title')}
                </h3>
                <p className="text-[11px] text-stone-500 font-mono truncate">
                  {activeTxn.business_date} · {activeTxn.payment_mode} · {formatINR(targetAbsAmount)}
                </p>
              </div>
              <button
                type="button"
                disabled={savingAlloc}
                onClick={() => setActiveTxn(null)}
                className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200/50 cursor-pointer"
                aria-label={t('finance.sales.import.close')}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-3.5 overflow-y-auto flex-1">
              {allocError && (
                <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{allocError}</span>
                </div>
              )}

              <div className="grid grid-cols-3 gap-2 text-center text-xs bg-stone-50 border border-stone-200 rounded-xl p-2.5">
                <div>
                  <div className="text-[10px] text-stone-500">{t('finance.sales.paytm.drawer.txnAmount')}</div>
                  <div className="font-mono font-bold text-stone-900">{formatINR(targetAbsAmount)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-stone-500">{t('finance.sales.paytm.drawer.allocated')}</div>
                  <div className="font-mono font-bold text-emerald-700">{formatINR(allocatedTotal)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-stone-500">{t('finance.sales.paytm.drawer.remaining')}</div>
                  <div
                    className={`font-mono font-bold ${
                      isOverAllocated
                        ? 'text-rose-700'
                        : Math.abs(remainingUnallocated) < 0.01
                        ? 'text-emerald-700'
                        : 'text-amber-700'
                    }`}
                  >
                    {formatINR(remainingUnallocated)}
                  </div>
                </div>
              </div>

              <div className="space-y-2.5">
                {draftRows.map((row) => (
                  <div
                    key={row.key}
                    className="p-3 rounded-xl border border-stone-200 bg-white space-y-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="flex-1 min-w-0">
                        <SearchableSelect
                          options={allocationTypeOptions}
                          value={row.allocation_type}
                          onChange={(val) =>
                            updateDraftRow(row.key, {
                              allocation_type: (val || 'bill_payment') as AllocationType,
                            })
                          }
                          searchable={false}
                          size="sm"
                        />
                      </div>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={row.amount}
                        onChange={(e) => updateDraftRow(row.key, { amount: e.target.value })}
                        placeholder="0.00"
                        className="w-28 shrink-0 px-2.5 py-1.5 rounded-lg border border-stone-200 text-xs font-mono font-semibold text-right text-stone-900"
                      />
                      <button
                        type="button"
                        onClick={() => removeDraftRow(row.key)}
                        className="p-1.5 rounded-lg text-stone-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer shrink-0"
                        aria-label={t('finance.sales.paytm.drawer.removeRow')}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={row.invoice_no}
                        onChange={(e) => updateDraftRow(row.key, { invoice_no: e.target.value })}
                        placeholder={t('finance.sales.paytm.drawer.invoicePlaceholder')}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-stone-200 text-xs text-stone-800"
                      />
                      <input
                        type="text"
                        value={row.notes}
                        onChange={(e) => updateDraftRow(row.key, { notes: e.target.value })}
                        placeholder={t('finance.sales.paytm.drawer.notesPlaceholder')}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-stone-200 text-xs text-stone-800"
                      />
                    </div>
                  </div>
                ))}
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addDraftRow}
                className="w-full gap-1.5 text-xs"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t('finance.sales.paytm.drawer.addSplitRow')}</span>
              </Button>
            </div>

            <div className="px-4 sm:px-5 py-3 border-t border-stone-100 bg-stone-50 flex items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={savingAlloc}
                onClick={() => setActiveTxn(null)}
              >
                {t('finance.sales.import.duplicateModal.cancel')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={savingAlloc || isOverAllocated}
                onClick={saveAllocations}
                className="bg-amber-600 hover:bg-amber-700 text-white font-semibold"
              >
                {savingAlloc
                  ? t('finance.sales.paytm.drawer.saving')
                  : t('finance.sales.paytm.drawer.saveAction')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
