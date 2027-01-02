'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { DatePicker } from '@/components/ui/DatePicker';
import { Badge } from '@/components/ui/Badge';
import { createClient } from '@/lib/supabase/client';
import { formatINR } from '@/lib/utils';
import { getCurrentBusinessDateIST, subtractCalendarDays, addCalendarDays } from '@/lib/petpooja/business-date';
import { useI18n } from '@/lib/i18n/context';
import { WaiterTipGrid } from '@/components/operations/cash-desk/WaiterTipGrid';
import { CashDrawerSection } from '@/components/operations/cash-desk/CashDrawerSection';
import { MidnightClosingSection } from '@/components/operations/cash-desk/MidnightClosingSection';
import { CashDeskWhatsappModal } from '@/components/operations/cash-desk/CashDeskWhatsappModal';
import {
  formatWhatsappSaleReport,
  formatWhatsappCashbookSummary,
} from '@/lib/operations/whatsapp-report';
import { fetchGateVehicleEvents } from '@/lib/gate/vehicle-events';
import { classifyVehicle } from '@/lib/marketing/domain';
import {
  Wallet,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Car,
  ClipboardList,
  Clock,
  Lock,
  AlertTriangle,
  Save,
  CheckCircle2,
} from 'lucide-react';

export default function DailyOperationsCashDeskPage() {
  const supabase = createClient();
  const { t } = useI18n();

  const [businessDate, setBusinessDate] = useState<string>(() => getCurrentBusinessDateIST('02:30'));
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // WhatsApp Modal
  const [waOpen, setWaOpen] = useState(false);
  const [waTab, setWaTab] = useState<'sale' | 'cashbook'>('sale');
  const [includeClosingFooter, setIncludeClosingFooter] = useState(true);

  // Collapsible secondary sections below the fold
  const [showGateAndNotes, setShowGateAndNotes] = useState(false);
  const [gateSummary, setGateSummary] = useState<{ cars: number; bikes: number; total: number } | null>(null);
  const [shiftNotes, setShiftNotes] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [notesSaved, setNotesSaved] = useState(false);

  const loadCashDesk = useCallback(async (targetDate: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/operations/cash-desk?date=${encodeURIComponent(targetDate)}`, {
        credentials: 'include',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || t('operations.cashDesk.loadError'));
      setData(json);
    } catch (err: any) {
      setError(err?.message || t('operations.cashDesk.loadError'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    loadCashDesk(businessDate);
  }, [businessDate, loadCashDesk]);

  // Lazy-load Gate Traffic & Shift Notes only when expanded
  useEffect(() => {
    if (!showGateAndNotes) return;
    let active = true;
    (async () => {
      const [evRes, notesRes] = await Promise.all([
        fetchGateVehicleEvents(supabase, businessDate, businessDate),
        supabase
          .from('daily_operational_notes')
          .select('operational_notes')
          .eq('business_date', businessDate)
          .maybeSingle(),
      ]);
      if (!active) return;
      let cars = 0;
      let bikes = 0;
      let other = 0;
      for (const ev of evRes.data || []) {
        const inc = Number((ev as any).increment) || 1;
        const g = classifyVehicle(ev as any);
        if (g === 'cars') cars += inc;
        else if (g === 'bikes') bikes += inc;
        else other += inc;
      }
      setGateSummary({ cars, bikes, total: cars + bikes + other });
      setShiftNotes(notesRes.data?.operational_notes || '');
    })();
    return () => {
      active = false;
    };
  }, [showGateAndNotes, businessDate, supabase]);

  const handleSaveNotes = async () => {
    setSavingNotes(true);
    setNotesSaved(false);
    try {
      await supabase
        .from('daily_operational_notes')
        .upsert(
          { business_date: businessDate, operational_notes: shiftNotes, updated_at: new Date().toISOString() },
          { onConflict: 'business_date' }
        );
      setNotesSaved(true);
    } finally {
      setSavingNotes(false);
    }
  };

  const saleReportText = useMemo(() => {
    if (!data) return '';
    const s = data.sales || {};
    const r = data.reconciliation || {};
    const p = data.paytm || {};
    const c = data.closing;
    const dueLines = (data.dueReceivablesToday || []).map((d: any) => ({
      partyName: d.party_name,
      amount: Number(d.original_amount) || 0,
    }));
    if (dueLines.length === 0 && (data.untaggedDueOrders || []).length > 0) {
      for (const o of data.untaggedDueOrders) {
        dueLines.push({ partyName: o.customer_name || `#${o.invoice_no}`, amount: Number(o.grand_total) || 0 });
      }
    }
    const isFinal = c?.status === 'final';
    return formatWhatsappSaleReport({
      businessDate: data.businessDate,
      status: c?.status || 'open',
      unresolvedPaytmCount: p.unresolvedCount || 0,
      unresolvedPaytmAmount: p.unresolvedAmount || 0,
      petpoojaModeMismatch: r.petpoojaModeMismatch || 0,
      breakfast: s.breakfast || 0,
      lunch: s.lunch || 0,
      dinner: s.dinner || 0,
      lateNight: s.lateNight || 0,
      takeAway: s.takeAway || 0,
      discount: s.ppDiscount || 0,
      netSale: s.ppNetSales || 0,
      taxableSale: s.taxableSale || 0,
      activities: s.activities || [],
      gst: s.ppGst || 0,
      roundOff: s.ppRoundOff || 0,
      grossSale: s.ppGrossSales || 0,
      restaurantMtdGross: s.restaurantMtdGross || 0,
      activityMtdGrossByName: s.activityMtdGrossByName || {},
      grandMtdGross: s.grandMtdGross || 0,
      cash: isFinal ? (r.finalCashSales ?? s.ppCash ?? 0) : (s.ppCash || 0),
      upi: s.ppUpi || 0,
      card: s.ppCard || 0,
      lancho: s.ppLanchoOnline || 0,
      dues: dueLines,
      dineInPax: s.dineInPax || 0,
      includeClosingFooter,
      paytmMdrTotal: p.totalFee || 0,
      digitalTipsPaid: (data.drawerEntries || [])
        .filter((e: any) => e.entry_type === 'digital_tip_payout')
        .reduce((sum: number, e: any) => sum + (Number(e.amount) || 0), 0),
      closingCashAfterTips: r.closingCashAfterTips,
      overShort: r.finalOverShort ?? r.provisionalOverShort,
      isProvisionalVariance: r.finalOverShort === null,
    });
  }, [data, includeClosingFooter]);

  const cashbookText = useMemo(() => {
    if (!data) return '';
    const r = data.reconciliation || {};
    const p = data.paytm || {};
    const c = data.closing;
    const entries = (data.drawerEntries || []).filter((e: any) => e.approval_status !== 'rejected');
    const sumType = (tName: string) =>
      entries
        .filter((e: any) => e.entry_type === tName)
        .reduce((sum: number, e: any) => sum + (Number(e.amount) || 0), 0);

    return formatWhatsappCashbookSummary({
      businessDate: data.businessDate,
      status: c?.status || 'open',
      openingFloat: data.effectiveOpeningFloat || 0,
      cashSales: r.finalCashSales ?? r.provisionalEstimatedCashSales ?? 0,
      isEstimatedCashSales: r.finalCashSales === null,
      cashInItems: entries
        .filter((e: any) => e.closing_phase === 'shift' && e.direction === 'in')
        .map((e: any) => ({ label: e.description, amount: Number(e.amount) || 0 })),
      cashOutItems: entries
        .filter((e: any) => e.closing_phase === 'shift' && e.direction === 'out')
        .map((e: any) => ({ label: e.description, amount: Number(e.amount) || 0 })),
      digitalTipsPaid: sumType('digital_tip_payout'),
      cashTipsHeldPaid: sumType('cash_tip_held_payout'),
      borrowedChangeReturned: sumType('borrowed_change_return'),
      safeDrop: sumType('safe_drop'),
      closingCashAfterTips: r.closingCashAfterTips,
      overShort: r.finalOverShort ?? r.provisionalOverShort,
      unresolvedPaytmCount: p.unresolvedCount || 0,
      unresolvedPaytmAmount: p.unresolvedAmount || 0,
    });
  }, [data]);

  const status = data?.closing?.status || 'open';
  const isFinal = status === 'final';
  const isLateNightToday = data?.isLateNightWindow && businessDate === data?.defaultBusinessDate;

  return (
    <div className="space-y-4 min-w-0">
      {/* Top Date & Status Strip */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white border border-stone-200 rounded-2xl p-3.5 shadow-2xs">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-stone-900 flex items-center gap-2">
              <Wallet className="h-5 w-5 text-amber-600" />
              {t('operations.cashDesk.title')}
            </h1>
            <Badge
              variant={
                status === 'final'
                  ? 'success'
                  : status === 'provisional'
                  ? 'warning'
                  : status === 'counted'
                  ? 'info'
                  : 'outline'
              }
              className="gap-1"
            >
              {status === 'final' && <Lock className="h-3 w-3" />}
              {t(`operations.cashDesk.statuses.${status}`)}
            </Badge>
            {isLateNightToday && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-900">
                <Clock className="h-3 w-3" />
                {t('operations.cashDesk.lateNightBanner', { date: businessDate })}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-stone-500">
            <span>
              {t('operations.cashDesk.openingFloat')}:{' '}
              <strong className="font-mono text-stone-900">
                {formatINR(data?.effectiveOpeningFloat ?? 0)}
              </strong>
            </span>
            {(data?.pendingApprovals?.length ?? 0) > 0 && (
              <Badge variant="warning" className="text-[10px]">
                <AlertTriangle className="h-3 w-3 mr-0.5" />
                {t('operations.cashDesk.pendingApprovalsBadge', {
                  count: data.pendingApprovals.length,
                })}
              </Badge>
            )}
            {(data?.openFloats?.length ?? 0) > 0 && (
              <Badge variant="outline" className="text-[10px]">
                {t('operations.cashDesk.drawer.openFloatsTitle', { count: data.openFloats.length })}
              </Badge>
            )}
            {(data?.heldAdvances?.length ?? 0) > 0 && (
              <Badge variant="outline" className="text-[10px]">
                {t('operations.cashDesk.drawer.heldAdvancesTitle', { count: data.heldAdvances.length })}
              </Badge>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setBusinessDate((d) => subtractCalendarDays(d, 1))}
            className="h-8 px-2"
            aria-label={t('common.datePicker.prevDay') || 'Previous day'}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div className="flex items-center bg-stone-50 border border-stone-200 rounded-lg px-2 py-1 text-xs">
            <DatePicker
              value={businessDate}
              onChange={(val) => setBusinessDate(val)}
              clearable={false}
              triggerClassName="border-0 shadow-none bg-transparent p-0 font-semibold text-stone-900"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setBusinessDate((d) => addCalendarDays(d, 1))}
            className="h-8 px-2"
            aria-label={t('common.datePicker.nextDay') || 'Next day'}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setBusinessDate(getCurrentBusinessDateIST('02:30'))}
            className="h-8 px-2.5 text-xs"
          >
            {t('operations.cashDesk.todayBtn')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => loadCashDesk(businessDate)}
            disabled={loading}
            className="h-8 px-2"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="py-16 text-center text-xs text-stone-400 flex items-center justify-center gap-2">
          <RefreshCw className="h-4 w-4 animate-spin text-amber-600" />
          {t('operations.cashDesk.loading')}
        </div>
      ) : data ? (
        <>
          {/* Section A — During the Shift */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <WaiterTipGrid
              businessDate={businessDate}
              serviceStaff={data.master?.serviceStaff || []}
              waiterTips={data.waiterTips || []}
              deferredTipsPrior={data.deferredTipsPrior || []}
              softAbsentWaiterIds={data.softAbsentWaiterIds || []}
              disabled={isFinal}
              onRefresh={() => loadCashDesk(businessDate)}
            />
            <CashDrawerSection
              businessDate={businessDate}
              drawerEntries={data.drawerEntries || []}
              openFloats={data.openFloats || []}
              heldAdvances={data.heldAdvances || []}
              openDues={data.openDues || []}
              expenseCategories={data.master?.expenseCategories || []}
              vendors={data.master?.vendors || []}
              allEmployees={data.master?.allEmployees || []}
              cashierSelfExpenseLimit={data.settings?.cashierSelfExpenseLimit ?? 1000}
              isGmOrAdmin={Boolean(data.auth?.isGmOrAdmin)}
              disabled={isFinal}
              onRefresh={() => loadCashDesk(businessDate)}
            />
          </div>

          {/* Section B — Midnight Closing (4-Step Guided Checklist) */}
          <MidnightClosingSection
            data={data}
            onRefresh={() => loadCashDesk(businessDate)}
            onOpenWhatsapp={(tab) => {
              setWaTab(tab);
              setWaOpen(true);
            }}
          />

          {/* Compact Collapsible Gate Traffic & Shift Notes Below the Fold */}
          <Card className="border-stone-200">
            <CardHeader className="p-3">
              <button
                type="button"
                onClick={() => setShowGateAndNotes((v) => !v)}
                className="w-full flex items-center justify-between text-xs font-bold text-stone-700 cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <ClipboardList className="h-4 w-4 text-stone-500" />
                  {t('operations.cashDesk.secondaryTitle')}
                </span>
                {showGateAndNotes ? (
                  <ChevronUp className="h-4 w-4 text-stone-400" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-stone-400" />
                )}
              </button>
            </CardHeader>
            {showGateAndNotes && (
              <CardContent className="p-3.5 pt-0 space-y-3 border-t border-stone-100 text-xs">
                <div className="flex flex-wrap items-center gap-4 pt-2">
                  <span className="flex items-center gap-1.5 text-stone-700">
                    <Car className="h-4 w-4 text-amber-600" />
                    Cars: <strong>{gateSummary?.cars ?? '—'}</strong>
                  </span>
                  <span className="text-stone-700">
                    Bikes: <strong>{gateSummary?.bikes ?? '—'}</strong>
                  </span>
                  <span className="text-stone-500">
                    Total: <strong>{gateSummary?.total ?? '—'}</strong>
                  </span>
                </div>
                <div className="space-y-2">
                  <textarea
                    rows={3}
                    value={shiftNotes}
                    onChange={(e) => setShiftNotes(e.target.value)}
                    placeholder={t('operations.cashDesk.shiftNotesPlaceholder')}
                    className="w-full rounded-lg border border-stone-200 p-2.5 text-xs text-stone-800"
                  />
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={savingNotes}
                      onClick={handleSaveNotes}
                      className="gap-1.5 h-7 text-xs"
                    >
                      <Save className="h-3 w-3" />
                      {t('operations.cashDesk.saveNotes')}
                    </Button>
                    {notesSaved && (
                      <span className="text-emerald-700 inline-flex items-center gap-1 text-[11px]">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Saved
                      </span>
                    )}
                  </div>
                </div>
              </CardContent>
            )}
          </Card>

          <CashDeskWhatsappModal
            isOpen={waOpen}
            onClose={() => setWaOpen(false)}
            saleReportText={saleReportText}
            cashbookText={cashbookText}
            includeClosingFooter={includeClosingFooter}
            onToggleClosingFooter={setIncludeClosingFooter}
            initialTab={waTab}
          />
        </>
      ) : null}
    </div>
  );
}
