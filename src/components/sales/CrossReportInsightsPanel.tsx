'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/lib/i18n/context';
import { formatINR } from '@/lib/utils';
import { formatSmartQty } from '@/lib/units/display-format';
import {
  Ban,
  ShieldAlert,
  Wallet,
  Users,
  RefreshCw,
  AlertTriangle,
  Printer,
  Clock,
  CheckCircle2,
} from 'lucide-react';

export interface CancelledKotDishLeakage {
  raw_item_name: string;
  canonical_item_name: string;
  canonical_item_name_hi?: string | null;
  cancelled_qty: number;
  menu_value: number;
  kot_count: number;
  servers: string[];
  servers_hi?: string[];
  is_bom_mapped: boolean;
}

export interface CancelledKotRawMaterialImpact {
  item_id: string;
  item_code: string;
  item_name: string;
  item_name_hi?: string | null;
  unit_symbol: string;
  wasted_qty: number;
  estimated_cost?: number;
}

export interface CancelledKotLeakageSummary {
  total_cancelled_lines: number;
  total_cancelled_qty: number;
  total_menu_value: number;
  total_estimated_bom_cost?: number;
  dishes: CancelledKotDishLeakage[];
  raw_materials: CancelledKotRawMaterialImpact[];
}

export interface CrossReportInsightsResponse {
  success: true;
  dateRange: { start: string; end: string };
  cancelledKotLeakage: CancelledKotLeakageSummary;
  revenueLeakageAudit: {
    complimentary: {
      count: number;
      totalValue: number;
      blankReasonCount: number;
      byReason: Array<{ reason: string; count: number; totalValue: number }>;
    };
    discounts: {
      count: number;
      totalDiscount: number;
      blankReasonCount: number;
      byReason: Array<{ reason: string; count: number; totalDiscount: number }>;
      byBiller: Array<{
        biller: string;
        biller_hi?: string | null;
        count: number;
        totalDiscount: number;
        blankReasonCount: number;
      }>;
    };
    reprints: {
      totalReprintedBills: number;
      highReprintBillsCount: number;
      editedReprintsCount: number;
      pureReprintsCount: number;
      timingBurstCount: number;
      highReprintBills: Array<{
        business_date: string;
        invoice_no: string;
        print_count: number;
        has_timing_burst: boolean;
        is_edited_reprint: boolean;
        payment_type: string | null;
        biller: string | null;
        grand_total: number | null;
      }>;
    };
    itemAudits: {
      totalCount: number;
      afterPrintCount: number;
      afterSettleCount: number;
      cashPostPrintDeletionsCount: number;
      highRiskEvents: Array<{
        id: string;
        business_date: string;
        invoice_no: string;
        item_name: string;
        item_name_hi?: string | null;
        item_status: string;
        when_modified: string;
        payment_type: string | null;
        by_user: string | null;
        by_user_hi?: string | null;
        old_value: string;
        new_value: string;
        reason: string | null;
        delay_after_print_mins: number | null;
        item_modified_at: string;
        priority_tier: 'critical_after_settle_or_cash_delete' | 'after_print_edit' | 'other';
      }>;
    };
  };
  dues: {
    totalBillsWithDues: number;
    totalRemainingAmount: number;
    agingBuckets: {
      '0-15d': { count: number; amount: number };
      '16-30d': { count: number; amount: number };
      '30d+': { count: number; amount: number };
    };
    rows: Array<{
      id: string;
      business_date: string;
      invoice_no: string;
      customer_name: string | null;
      customer_phone: string | null;
      settled_by: string | null;
      settled_by_hi?: string | null;
      total_amount: number;
      received_amount: number;
      remaining_amount: number;
      age_days: number;
      bucket: '0-15d' | '16-30d' | '30d+';
      sales_order_id: string | null;
    }>;
  };
  staffingProductivity: {
    activeStaffDaysCount: number;
    totalAttendancePayrollCost: number;
    totalNetSales: number;
    laborCostPctOfSales: number | null;
    avgServiceCoversPerStaff: number | null;
    avgTurnaroundMins: number | null;
    dailyRows: Array<{
      business_date: string;
      active_staff_count: number;
      service_staff_count: number;
      kitchen_staff_count: number;
      daily_labor_cost: number;
      net_sales: number;
      labor_cost_pct: number | null;
      dine_in_covers: number;
      covers_per_service_staff: number | null;
      avg_turnaround_mins: number | null;
    }>;
    absentCaptainAlerts: Array<{
      business_date: string;
      captain_name: string;
      captain_name_hi?: string | null;
      employee_id: string;
      attendance_status: string;
      bill_count: number;
      invoice_nos: string[];
      total_net_sales: number;
    }>;
  };
}

interface CrossReportInsightsPanelProps {
  startDate: string;
  endDate: string;
  titleOverride?: string;
  subtitleOverride?: string;
}

export function CrossReportInsightsPanel({
  startDate,
  endDate,
  titleOverride,
  subtitleOverride,
}: CrossReportInsightsPanelProps) {
  const { t, locale } = useI18n();
  const [data, setData] = useState<CrossReportInsightsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const formatItemStatus = (rawStatus: string) => {
    const lower = rawStatus.trim().toLowerCase();
    if (lower === 'deleted') return t('finance.sales.insights.itemStatus.deleted');
    if (lower === 'modified') return t('finance.sales.insights.itemStatus.modified');
    return rawStatus;
  };

  const formatWhenModified = (rawWhen: string) => {
    const lower = rawWhen.trim().toLowerCase();
    if (lower.includes('settle')) return t('finance.sales.insights.whenModified.afterSettle');
    if (lower.includes('print')) return t('finance.sales.insights.whenModified.afterPrint');
    return rawWhen;
  };

  const formatPaymentMode = (rawPayment: string) => {
    const lower = rawPayment.trim().toLowerCase();
    if (lower === 'cash') return t('finance.sales.insights.paymentModes.cash');
    if (lower === 'card') return t('finance.sales.insights.paymentModes.card');
    if (lower === 'upi') return t('finance.sales.insights.paymentModes.upi');
    if (lower === 'part payment') return t('finance.sales.insights.paymentModes.partPayment');
    if (lower === 'due payment') return t('finance.sales.insights.paymentModes.duePayment');
    if (lower === 'not paid') return t('finance.sales.insights.paymentModes.notPaid');
    if (lower === 'online') return t('finance.sales.insights.paymentModes.online');
    return rawPayment;
  };

  const formatBucketShort = (bucket: '0-15d' | '16-30d' | '30d+') => {
    if (bucket === '0-15d') return t('finance.sales.insights.bucketShort0to15');
    if (bucket === '16-30d') return t('finance.sales.insights.bucketShort16to30');
    return t('finance.sales.insights.bucketShort30plus');
  };

  const loadInsights = useCallback(async () => {
    if (!startDate || !endDate) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/finance/sales/insights?start_date=${encodeURIComponent(startDate)}&end_date=${encodeURIComponent(endDate)}`,
        { credentials: 'include' }
      );
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || t('finance.sales.insights.loadError'));
      }
      setData(json as CrossReportInsightsResponse);
    } catch (err: any) {
      setError(err?.message || t('finance.sales.insights.loadError'));
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, t]);

  useEffect(() => {
    loadInsights();
  }, [loadInsights]);

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 bg-white border border-stone-200 rounded-2xl p-4 shadow-2xs">
        <div className="min-w-0">
          <h3 className="text-base font-bold text-stone-900 break-words">
            {titleOverride || t('finance.sales.insights.title')}
          </h3>
          <p className="text-xs text-stone-500 mt-0.5 break-words">
            {subtitleOverride ||
              t('finance.sales.insights.subtitle', { start: startDate, end: endDate })}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={loadInsights}
          disabled={loading}
          className="h-8 text-xs shrink-0 self-start sm:self-center cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          {t('finance.sales.insights.refresh')}
        </Button>
      </div>

      {loading ? (
        <div className="py-12 flex flex-col items-center justify-center gap-2 text-stone-400 bg-white border border-stone-200 rounded-2xl">
          <RefreshCw className="h-5 w-5 animate-spin text-amber-600" />
          <p className="text-xs text-center px-4">{t('finance.sales.insights.loading')}</p>
        </div>
      ) : error ? (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 flex items-center justify-between gap-3 text-xs text-rose-800">
          <span>{error}</span>
          <Button variant="outline" size="sm" onClick={loadInsights}>
            {t('finance.sales.insights.refresh')}
          </Button>
        </div>
      ) : data ? (
        <div className="space-y-4">
          {/* 1. CANCELLED KOT KITCHEN LEAKAGE */}
          <Card className="border-stone-200 shadow-xs overflow-hidden">
            <CardHeader className="pb-3 border-b border-stone-100 bg-rose-50/30">
              <CardTitle className="text-sm font-bold text-stone-900 flex items-center gap-2">
                <Ban className="h-4 w-4 text-rose-600 shrink-0" />
                <span>{t('finance.sales.insights.kotLeakageTitle')}</span>
              </CardTitle>
              <CardDescription className="text-xs text-stone-500">
                {t('finance.sales.insights.kotLeakageSubtitle')}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-4 space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200">
                  <div className="text-[10px] font-semibold uppercase text-stone-500">
                    {t('finance.sales.insights.cancelledLines')}
                  </div>
                  <div className="text-lg font-extrabold text-stone-900 mt-0.5">
                    {data.cancelledKotLeakage.total_cancelled_lines}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200">
                  <div className="text-[10px] font-semibold uppercase text-stone-500">
                    {t('finance.sales.insights.cancelledQty')}
                  </div>
                  <div className="text-lg font-extrabold text-stone-900 mt-0.5">
                    {data.cancelledKotLeakage.total_cancelled_qty}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-rose-50/70 border border-rose-200">
                  <div className="text-[10px] font-semibold uppercase text-rose-700">
                    {t('finance.sales.insights.menuValue')}
                  </div>
                  <div className="text-lg font-extrabold text-rose-900 mt-0.5">
                    {formatINR(data.cancelledKotLeakage.total_menu_value)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200">
                  <div className="text-[10px] font-semibold uppercase text-amber-800">
                    {t('finance.sales.insights.bomCost')}
                  </div>
                  <div className="text-lg font-extrabold text-amber-900 mt-0.5">
                    {data.cancelledKotLeakage.total_estimated_bom_cost != null
                      ? formatINR(data.cancelledKotLeakage.total_estimated_bom_cost)
                      : '—'}
                  </div>
                </div>
              </div>

              {data.cancelledKotLeakage.dishes.length === 0 ? (
                <div className="text-xs text-stone-400 text-center py-3">
                  {t('finance.sales.insights.noCancelledKots')}
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                  <div className="overflow-x-auto border border-stone-200 rounded-xl">
                    <table className="w-full text-left text-[11px] border-collapse">
                      <thead className="bg-stone-50 text-stone-500 border-b border-stone-200 font-semibold">
                        <tr>
                          <th className="py-2 px-3">{t('inventory.variance.dishCol')}</th>
                          <th className="py-2 px-3 text-center">{t('finance.sales.analytics.tables.colQty')}</th>
                          <th className="py-2 px-3 text-right">{t('finance.sales.insights.menuValue')}</th>
                          <th className="py-2 px-3">{t('inventory.variance.serversCol')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {data.cancelledKotLeakage.dishes.slice(0, 12).map((d) => (
                          <tr key={d.raw_item_name} className="hover:bg-stone-50/50">
                            <td className="py-2 px-3 font-semibold text-stone-900">
                              <div>
                                {locale === 'hi' && d.canonical_item_name_hi
                                  ? d.canonical_item_name_hi
                                  : d.canonical_item_name || d.raw_item_name}
                              </div>
                              <span
                                className={`inline-block text-[9px] px-1.5 py-0.2 rounded font-medium ${
                                  d.is_bom_mapped
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : 'bg-stone-100 text-stone-500'
                                }`}
                              >
                                {d.is_bom_mapped
                                  ? t('inventory.variance.bomMapped')
                                  : t('inventory.variance.bomUnmapped')}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-center font-bold text-rose-700">
                              {d.cancelled_qty}
                            </td>
                            <td className="py-2 px-3 text-right font-mono font-bold text-stone-900">
                              {formatINR(d.menu_value)}
                            </td>
                            <td className="py-2 px-3 text-stone-600">
                              {d.servers.length > 0
                                ? (locale === 'hi' && d.servers_hi?.length ? d.servers_hi : d.servers).join(', ')
                                : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {data.cancelledKotLeakage.raw_materials.length > 0 && (
                    <div className="overflow-x-auto border border-stone-200 rounded-xl">
                      <table className="w-full text-left text-[11px] border-collapse">
                        <thead className="bg-stone-50 text-stone-500 border-b border-stone-200 font-semibold">
                          <tr>
                            <th className="py-2 px-3">{t('inventory.variance.rawMaterialImpact')}</th>
                            <th className="py-2 px-3 text-right">{t('inventory.variance.wastedQtyCol')}</th>
                            <th className="py-2 px-3 text-right">{t('finance.sales.insights.bomCost')}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100">
                          {data.cancelledKotLeakage.raw_materials.slice(0, 12).map((rm) => (
                            <tr key={rm.item_id} className="hover:bg-stone-50/50">
                              <td className="py-2 px-3 font-semibold text-stone-900">
                                {locale === 'hi' && rm.item_name_hi ? rm.item_name_hi : rm.item_name}
                                <span className="ml-1 text-[10px] font-mono text-stone-400">
                                  ({rm.item_code})
                                </span>
                              </td>
                              <td className="py-2 px-3 text-right font-mono font-bold text-rose-700">
                                {formatSmartQty(rm.wasted_qty, rm.unit_symbol, locale)}
                              </td>
                              <td className="py-2 px-3 text-right font-mono font-bold text-stone-900">
                                {rm.estimated_cost != null ? formatINR(rm.estimated_cost) : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {/* 2. REVENUE LEAKAGE & POS AUDIT */}
          <Card className="border-stone-200 shadow-xs overflow-hidden">
            <CardHeader className="pb-3 border-b border-stone-100 bg-amber-50/30">
              <CardTitle className="text-sm font-bold text-stone-900 flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0" />
                <span>{t('finance.sales.insights.revenueAuditTitle')}</span>
              </CardTitle>
              <CardDescription className="text-xs text-stone-500">
                {t('finance.sales.insights.revenueAuditSubtitle')}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-4 space-y-4">
              {/* Audit KPI Summary Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {/* Complimentary */}
                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200 space-y-1">
                  <div className="text-[10px] font-bold uppercase text-stone-500">
                    {t('finance.sales.insights.compBills')}
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-lg font-extrabold text-stone-900">
                      {data.revenueLeakageAudit.complimentary.count}
                    </span>
                    <span className="text-xs font-bold text-stone-700">
                      {formatINR(data.revenueLeakageAudit.complimentary.totalValue)}
                    </span>
                  </div>
                  {data.revenueLeakageAudit.complimentary.blankReasonCount > 0 && (
                    <span className="inline-block px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-bold">
                      {t('finance.sales.insights.blankReasonsAlert', {
                        count: data.revenueLeakageAudit.complimentary.blankReasonCount,
                      })}
                    </span>
                  )}
                </div>

                {/* Discounts */}
                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200 space-y-1">
                  <div className="text-[10px] font-bold uppercase text-stone-500">
                    {t('finance.sales.insights.discountedBills')}
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-lg font-extrabold text-stone-900">
                      {data.revenueLeakageAudit.discounts.count}
                    </span>
                    <span className="text-xs font-bold text-amber-800">
                      {formatINR(data.revenueLeakageAudit.discounts.totalDiscount)}
                    </span>
                  </div>
                  {data.revenueLeakageAudit.discounts.blankReasonCount > 0 && (
                    <span className="inline-block px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-bold">
                      {t('finance.sales.insights.blankReasonsAlert', {
                        count: data.revenueLeakageAudit.discounts.blankReasonCount,
                      })}
                    </span>
                  )}
                </div>

                {/* Reprints */}
                <div className="p-3 rounded-xl bg-purple-50/40 border border-purple-200 space-y-1">
                  <div className="text-[10px] font-bold uppercase text-purple-800">
                    {t('finance.sales.insights.reprintedBills')}
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-lg font-extrabold text-purple-950">
                      {data.revenueLeakageAudit.reprints.totalReprintedBills}
                    </span>
                    <span className="text-[10px] font-bold text-purple-800">
                      {t('finance.sales.insights.highReprintsBadge', {
                        count: data.revenueLeakageAudit.reprints.highReprintBillsCount,
                      })}
                    </span>
                  </div>
                  <div className="text-[10px] text-purple-800 font-medium">
                    {t('finance.sales.insights.editedVsPureReprints', {
                      edited: data.revenueLeakageAudit.reprints.editedReprintsCount,
                      pure: data.revenueLeakageAudit.reprints.pureReprintsCount,
                      bursts: data.revenueLeakageAudit.reprints.timingBurstCount,
                    })}
                  </div>
                </div>

                {/* Item Audits */}
                <div className="p-3 rounded-xl bg-rose-50/50 border border-rose-200 space-y-1">
                  <div className="text-[10px] font-bold uppercase text-rose-800">
                    {t('finance.sales.insights.itemAudits')}
                  </div>
                  <div className="text-lg font-extrabold text-rose-950">
                    {data.revenueLeakageAudit.itemAudits.totalCount}
                  </div>
                  <div className="flex flex-wrap gap-1 text-[10px]">
                    <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 font-bold">
                      {t('finance.sales.insights.afterSettleCount', {
                        count: data.revenueLeakageAudit.itemAudits.afterSettleCount,
                      })}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold">
                      {t('finance.sales.insights.afterPrintCount', {
                        count: data.revenueLeakageAudit.itemAudits.afterPrintCount,
                      })}
                    </span>
                  </div>
                  {data.revenueLeakageAudit.itemAudits.cashPostPrintDeletionsCount > 0 && (
                    <div className="text-[10px] font-bold text-rose-700">
                      {t('finance.sales.insights.cashDeleteCount', {
                        count: data.revenueLeakageAudit.itemAudits.cashPostPrintDeletionsCount,
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* High-Risk Item Audits (After Settle & Cash Post-Print Deletions pinned first) */}
              {data.revenueLeakageAudit.itemAudits.highRiskEvents.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold text-stone-900">
                    {t('finance.sales.insights.highRiskEventsTitle')}
                  </h4>
                  <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                    {data.revenueLeakageAudit.itemAudits.highRiskEvents.slice(0, 25).map((ev) => {
                      const isCritical =
                        ev.priority_tier === 'critical_after_settle_or_cash_delete';
                      return (
                        <div
                          key={ev.id}
                          className={`p-2.5 rounded-xl border text-xs ${
                            isCritical
                              ? 'bg-rose-50/70 border-rose-300'
                              : 'bg-amber-50/50 border-amber-200'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                  isCritical
                                    ? 'bg-rose-600 text-white'
                                    : 'bg-amber-100 text-amber-900'
                                }`}
                              >
                                {isCritical
                                  ? t('finance.sales.insights.criticalTierBadge')
                                  : t('finance.sales.insights.afterPrintTierBadge')}
                              </span>
                              <span className="font-mono font-bold text-stone-900">
                                #{ev.invoice_no}
                              </span>
                              <span className="text-stone-500 font-mono text-[10px]">
                                {ev.business_date}
                              </span>
                              {ev.payment_type && (
                                <Badge variant="outline" className="text-[9px] bg-white">
                                  {formatPaymentMode(ev.payment_type)}
                                </Badge>
                              )}
                            </div>
                            <span className="font-mono font-bold text-stone-900">
                              {ev.old_value} &rarr; {ev.new_value}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-stone-700">
                            <span className="font-semibold text-stone-900">
                              {locale === 'hi' && ev.item_name_hi ? ev.item_name_hi : ev.item_name} ({formatItemStatus(ev.item_status)} · {formatWhenModified(ev.when_modified)})
                            </span>
                            {ev.delay_after_print_mins != null && (
                              <span className="font-semibold text-rose-700">
                                +{Math.round(ev.delay_after_print_mins)}m
                              </span>
                            )}
                            {ev.by_user && (
                              <span>
                                {t('finance.sales.billDrawer.byUser', {
                                  user: locale === 'hi' && ev.by_user_hi ? ev.by_user_hi : ev.by_user,
                                })}
                              </span>
                            )}
                            {ev.reason && (
                              <span className="text-stone-600">
                                {t('finance.sales.billDrawer.auditReason', {
                                  reason: ev.reason,
                                })}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Biller Concentration, 3+ Reprints & Reasons */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {data.revenueLeakageAudit.discounts.byBiller.length > 0 && (
                  <div className="border border-stone-200 rounded-xl overflow-hidden">
                    <div className="px-3 py-2 bg-stone-50 border-b border-stone-200 text-xs font-bold text-stone-800">
                      {t('finance.sales.insights.billerConcentrationTitle')}
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[11px] border-collapse">
                        <thead className="bg-stone-50/50 text-stone-500 border-b border-stone-100">
                          <tr>
                            <th className="py-1.5 px-3">{t('finance.sales.billDrawer.billerLabel')}</th>
                            <th className="py-1.5 px-3 text-center">{t('finance.sales.analytics.tables.colBillCount')}</th>
                            <th className="py-1.5 px-3 text-right">{t('finance.sales.analytics.tables.colDiscounts')}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100">
                          {data.revenueLeakageAudit.discounts.byBiller.slice(0, 8).map((b) => (
                            <tr key={b.biller}>
                              <td className="py-1.5 px-3 font-semibold text-stone-900">
                                {locale === 'hi' && b.biller_hi ? b.biller_hi : b.biller}
                                {b.blankReasonCount > 0 && (
                                  <span className="ml-1.5 text-[9px] text-rose-700 font-bold">
                                    ({t('finance.sales.insights.blankReasonsAlert', { count: b.blankReasonCount })})
                                  </span>
                                )}
                              </td>
                              <td className="py-1.5 px-3 text-center">{b.count}</td>
                              <td className="py-1.5 px-3 text-right font-mono font-bold text-amber-800">
                                {formatINR(b.totalDiscount)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {data.revenueLeakageAudit.reprints.highReprintBills.length > 0 && (
                  <div className="border border-stone-200 rounded-xl overflow-hidden">
                    <div className="px-3 py-2 bg-stone-50 border-b border-stone-200 text-xs font-bold text-stone-800 flex items-center gap-1.5">
                      <Printer className="h-3.5 w-3.5 text-purple-600" />
                      {t('finance.sales.insights.reprintWatchlistTitle')}
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[11px] border-collapse">
                        <thead className="bg-stone-50/50 text-stone-500 border-b border-stone-100">
                          <tr>
                            <th className="py-1.5 px-3">{t('finance.sales.insights.colInvoice')}</th>
                            <th className="py-1.5 px-3">{t('finance.sales.insights.colDate')}</th>
                            <th className="py-1.5 px-3 text-center">{t('finance.sales.insights.colPrints')}</th>
                            <th className="py-1.5 px-3">{t('common.status')}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100">
                          {data.revenueLeakageAudit.reprints.highReprintBills.slice(0, 10).map((rb) => (
                            <tr key={`${rb.business_date}-${rb.invoice_no}`}>
                              <td className="py-1.5 px-3 font-mono font-bold text-stone-900">
                                #{rb.invoice_no}
                              </td>
                              <td className="py-1.5 px-3 font-mono text-stone-500">
                                {rb.business_date}
                              </td>
                              <td className="py-1.5 px-3 text-center font-bold text-purple-900">
                                {rb.print_count}
                              </td>
                              <td className="py-1.5 px-3">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                    rb.is_edited_reprint
                                      ? 'bg-rose-100 text-rose-800'
                                      : 'bg-stone-100 text-stone-700'
                                  }`}
                                >
                                  {rb.is_edited_reprint
                                    ? t('finance.sales.insights.editedReprintTag')
                                    : t('finance.sales.insights.pureReprintTag')}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
              {/* Comp & Discount Reasons Breakdown */}
              {(data.revenueLeakageAudit.complimentary.byReason.length > 0 ||
                data.revenueLeakageAudit.discounts.byReason.length > 0) && (
                <div className="border border-stone-200 rounded-xl overflow-hidden">
                  <div className="px-3 py-2 bg-stone-50 border-b border-stone-200 text-xs font-bold text-stone-800">
                    {t('finance.sales.insights.reasonBreakdownTitle')}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-stone-100 text-[11px]">
                    {data.revenueLeakageAudit.complimentary.byReason.length > 0 && (
                      <div className="p-3 space-y-1.5">
                        <div className="text-[10px] font-bold uppercase text-stone-500">
                          {t('finance.sales.insights.compBills')}
                        </div>
                        <div className="space-y-1">
                          {data.revenueLeakageAudit.complimentary.byReason.slice(0, 8).map((r) => (
                            <div key={r.reason} className="flex items-center justify-between gap-2">
                              <span
                                className={`truncate ${
                                  !r.reason || r.reason === '(Blank)' || r.reason === 'Unspecified'
                                    ? 'text-rose-700 font-bold'
                                    : 'text-stone-800 font-medium'
                                }`}
                              >
                                {!r.reason || r.reason === '(Blank)' || r.reason === 'Unspecified'
                                  ? t('finance.sales.insights.blankReasonLabel')
                                  : r.reason}
                              </span>
                              <span className="font-mono text-stone-700 shrink-0">
                                {r.count} · {formatINR(r.totalValue)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {data.revenueLeakageAudit.discounts.byReason.length > 0 && (
                      <div className="p-3 space-y-1.5">
                        <div className="text-[10px] font-bold uppercase text-stone-500">
                          {t('finance.sales.insights.discountedBills')}
                        </div>
                        <div className="space-y-1">
                          {data.revenueLeakageAudit.discounts.byReason.slice(0, 8).map((r) => (
                            <div key={r.reason} className="flex items-center justify-between gap-2">
                              <span
                                className={`truncate ${
                                  !r.reason || r.reason === '(Blank)' || r.reason === 'Unspecified'
                                    ? 'text-rose-700 font-bold'
                                    : 'text-stone-800 font-medium'
                                }`}
                              >
                                {!r.reason || r.reason === '(Blank)' || r.reason === 'Unspecified'
                                  ? t('finance.sales.insights.blankReasonLabel')
                                  : r.reason}
                              </span>
                              <span className="font-mono text-amber-800 shrink-0">
                                {r.count} · {formatINR(r.totalDiscount)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {data.revenueLeakageAudit.complimentary.count === 0 &&
                data.revenueLeakageAudit.discounts.count === 0 &&
                data.revenueLeakageAudit.reprints.totalReprintedBills === 0 &&
                data.revenueLeakageAudit.itemAudits.totalCount === 0 && (
                  <div className="text-xs text-stone-400 text-center py-2">
                    {t('finance.sales.insights.noAuditEvents')}
                  </div>
                )}
            </CardContent>
          </Card>

          {/* 3. LIVE CUSTOMER CREDIT / DUES LEDGER */}
          <Card className="border-stone-200 shadow-xs overflow-hidden">
            <CardHeader className="pb-3 border-b border-stone-100 bg-orange-50/30">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <CardTitle className="text-sm font-bold text-stone-900 flex items-center gap-2">
                    <Wallet className="h-4 w-4 text-orange-600 shrink-0" />
                    <span>{t('finance.sales.insights.duesLedgerTitle')}</span>
                  </CardTitle>
                  <CardDescription className="text-xs text-stone-500">
                    {t('finance.sales.insights.duesLedgerSubtitle')}
                  </CardDescription>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <Badge variant="outline" className="bg-white">
                    {t('finance.sales.insights.totalDueBills', {
                      count: data.dues.totalBillsWithDues,
                    })}
                  </Badge>
                  <Badge className="bg-orange-100 text-orange-900 border-orange-200 font-bold">
                    {formatINR(data.dues.totalRemainingAmount)}
                  </Badge>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-4 space-y-3">
              {/* 3 Aging Buckets */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {(['0-15d', '16-30d', '30d+'] as const).map((bucketKey) => {
                  const b = data.dues.agingBuckets[bucketKey];
                  const label =
                    bucketKey === '0-15d'
                      ? t('finance.sales.insights.bucket0to15')
                      : bucketKey === '16-30d'
                      ? t('finance.sales.insights.bucket16to30')
                      : t('finance.sales.insights.bucket30plus');
                  const tone =
                    bucketKey === '30d+'
                      ? 'bg-rose-50 border-rose-200 text-rose-900'
                      : bucketKey === '16-30d'
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-stone-50 border-stone-200 text-stone-900';

                  return (
                    <div key={bucketKey} className={`p-3 rounded-xl border ${tone}`}>
                      <div className="flex items-center justify-between text-[11px] font-bold">
                        <span>{label}</span>
                        <span>
                          {t('finance.sales.insights.bucketCount', { count: b.count })}
                        </span>
                      </div>
                      <div className="text-lg font-extrabold mt-1">{formatINR(b.amount)}</div>
                    </div>
                  );
                })}
              </div>

              {data.dues.rows.length === 0 ? (
                <div className="text-xs text-stone-400 text-center py-3">
                  {t('finance.sales.insights.noDues')}
                </div>
              ) : (
                <div className="overflow-x-auto border border-stone-200 rounded-xl">
                  <table className="w-full text-left text-[11px] border-collapse">
                    <thead className="bg-stone-50 text-stone-500 border-b border-stone-200 font-semibold">
                      <tr>
                        <th className="py-2 px-3">{t('finance.sales.insights.colInvoice')}</th>
                        <th className="py-2 px-3">{t('finance.sales.insights.colDate')}</th>
                        <th className="py-2 px-3">{t('finance.sales.insights.colCustomer')}</th>
                        <th className="py-2 px-3">{t('finance.sales.insights.colSettledBy')}</th>
                        <th className="py-2 px-3 text-right">{t('finance.sales.insights.colTotal')}</th>
                        <th className="py-2 px-3 text-right">{t('finance.sales.insights.colReceived')}</th>
                        <th className="py-2 px-3 text-right">{t('finance.sales.insights.colRemaining')}</th>
                        <th className="py-2 px-3 text-center">{t('finance.sales.insights.colAge')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {data.dues.rows.slice(0, 25).map((row) => (
                        <tr key={row.id} className="hover:bg-stone-50/50">
                          <td className="py-2 px-3 font-mono font-bold text-stone-900">
                            #{row.invoice_no}
                          </td>
                          <td className="py-2 px-3 font-mono text-stone-500 whitespace-nowrap">
                            {row.business_date}
                          </td>
                          <td className="py-2 px-3">
                            <div className="font-semibold text-stone-900">
                              {row.customer_name || '—'}
                            </div>
                            {row.customer_phone && (
                              <div className="text-[10px] font-mono text-stone-400">
                                {row.customer_phone}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-3 text-stone-600">
                            {row.settled_by
                              ? locale === 'hi' && row.settled_by_hi
                                ? row.settled_by_hi
                                : row.settled_by
                              : '—'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-stone-600">
                            {formatINR(row.total_amount)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-emerald-700">
                            {formatINR(row.received_amount)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold text-orange-800">
                            {formatINR(row.remaining_amount)}
                          </td>
                          <td className="py-2 px-3 text-center">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold whitespace-nowrap ${
                                row.bucket === '30d+'
                                  ? 'bg-rose-100 text-rose-800'
                                  : row.bucket === '16-30d'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-stone-100 text-stone-700'
                              }`}
                            >
                              {t('finance.sales.insights.ageBadge', {
                                days: row.age_days,
                                bucket: formatBucketShort(row.bucket),
                              })}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          {/* 4. STAFFING & LABOR PRODUCTIVITY */}
          <Card className="border-stone-200 shadow-xs overflow-hidden">
            <CardHeader className="pb-3 border-b border-stone-100 bg-emerald-50/30">
              <CardTitle className="text-sm font-bold text-stone-900 flex items-center gap-2">
                <Users className="h-4 w-4 text-emerald-700 shrink-0" />
                <span>{t('finance.sales.insights.staffingTitle')}</span>
              </CardTitle>
              <CardDescription className="text-xs text-stone-500">
                {t('finance.sales.insights.staffingSubtitle')}
              </CardDescription>
            </CardHeader>
            <CardContent className="p-4 space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200">
                  <div className="text-[10px] font-semibold uppercase text-stone-500">
                    {t('finance.sales.insights.activeStaffDays')}
                  </div>
                  <div className="text-lg font-extrabold text-stone-900 mt-0.5">
                    {data.staffingProductivity.activeStaffDaysCount}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200">
                  <div className="text-[10px] font-semibold uppercase text-stone-500">
                    {t('finance.sales.insights.attendancePayroll')}
                  </div>
                  <div className="text-lg font-extrabold text-stone-900 mt-0.5">
                    {formatINR(data.staffingProductivity.totalAttendancePayrollCost)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200">
                  <div className="text-[10px] font-semibold uppercase text-amber-800">
                    {t('finance.sales.insights.laborPctSales')}
                  </div>
                  <div className="text-lg font-extrabold text-amber-950 mt-0.5">
                    {data.staffingProductivity.laborCostPctOfSales != null
                      ? `${data.staffingProductivity.laborCostPctOfSales.toFixed(1)}%`
                      : '—'}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200">
                  <div className="text-[10px] font-semibold uppercase text-stone-500">
                    {t('finance.sales.insights.coversPerService')}
                  </div>
                  <div className="text-lg font-extrabold text-stone-900 mt-0.5">
                    {data.staffingProductivity.avgServiceCoversPerStaff != null
                      ? data.staffingProductivity.avgServiceCoversPerStaff.toFixed(1)
                      : '—'}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-stone-50 border border-stone-200 col-span-2 sm:col-span-1">
                  <div className="text-[10px] font-semibold uppercase text-stone-500">
                    {t('finance.sales.insights.avgTurnaround')}
                  </div>
                  <div className="text-lg font-extrabold text-stone-900 mt-0.5">
                    {data.staffingProductivity.avgTurnaroundMins != null
                      ? `${Math.round(data.staffingProductivity.avgTurnaroundMins)}m`
                      : '—'}
                  </div>
                </div>
              </div>

              {/* Absent-Captain Billing Alerts */}
              {data.staffingProductivity.absentCaptainAlerts.length > 0 && (
                <div className="rounded-xl border border-rose-300 bg-rose-50/70 p-3 space-y-2">
                  <div className="text-xs font-bold text-rose-900 flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
                    {t('finance.sales.insights.absentCaptainAlertsTitle', {
                      count: data.staffingProductivity.absentCaptainAlerts.length,
                    })}
                  </div>
                  <div className="space-y-1.5">
                    {data.staffingProductivity.absentCaptainAlerts.map((alert) => (
                      <div
                        key={`${alert.business_date}-${alert.employee_id}`}
                        className="px-2.5 py-2 rounded-lg bg-white border border-rose-200 text-xs text-rose-950"
                      >
                        <div>
                          {t('finance.sales.insights.absentCaptainAlertDesc', {
                            captain: locale === 'hi' && alert.captain_name_hi ? alert.captain_name_hi : alert.captain_name,
                            status:
                              locale === 'hi'
                                ? ({
                                    absent: 'गैर-हाज़िर',
                                    a: 'गैर-हाज़िर',
                                    'half day': 'आधा दिन',
                                    hd: 'आधा दिन',
                                    wo: 'छुट्टी',
                                    off: 'छुट्टी',
                                    'week off': 'छुट्टी',
                                    leave: 'छुट्टी',
                                    present: 'हाज़िर',
                                    fd: 'हाज़िर',
                                    p: 'हाज़िर',
                                  }[String(alert.attendance_status || '').trim().toLowerCase()] ||
                                    alert.attendance_status)
                                : alert.attendance_status,
                            bills: alert.bill_count,
                            sales: formatINR(alert.total_net_sales),
                            date: alert.business_date,
                          })}
                        </div>
                        {alert.invoice_nos.length > 0 && (
                          <div className="text-[10px] font-mono text-stone-500 mt-0.5 break-all">
                            {alert.invoice_nos.map((n) => `#${n}`).join(', ')}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {data.staffingProductivity.dailyRows.length === 0 ? (
                <div className="text-xs text-stone-400 text-center py-3">
                  {t('finance.sales.insights.noStaffingData')}
                </div>
              ) : (
                <div className="overflow-x-auto border border-stone-200 rounded-xl">
                  <table className="w-full text-left text-[11px] border-collapse">
                    <thead className="bg-stone-50 text-stone-500 border-b border-stone-200 font-semibold">
                      <tr>
                        <th className="py-2 px-3">{t('finance.sales.insights.colDate')}</th>
                        <th className="py-2 px-3 text-center">{t('finance.sales.insights.colActiveStaff')}</th>
                        <th className="py-2 px-3 text-center">{t('finance.sales.insights.colSvcKitchen')}</th>
                        <th className="py-2 px-3 text-right">{t('finance.sales.insights.colLaborCost')}</th>
                        <th className="py-2 px-3 text-right">{t('finance.sales.insights.colNetSales')}</th>
                        <th className="py-2 px-3 text-right">{t('finance.sales.insights.colLaborPct')}</th>
                        <th className="py-2 px-3 text-center">{t('finance.sales.insights.colCovers')}</th>
                        <th className="py-2 px-3 text-center">{t('finance.sales.insights.colCoversPerStaff')}</th>
                        <th className="py-2 px-3 text-center">{t('finance.sales.insights.colTurnaround')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {data.staffingProductivity.dailyRows.map((row) => (
                        <tr key={row.business_date} className="hover:bg-stone-50/50">
                          <td className="py-2 px-3 font-mono font-semibold text-stone-900 whitespace-nowrap">
                            {row.business_date}
                          </td>
                          <td className="py-2 px-3 text-center font-bold text-stone-800">
                            {row.active_staff_count}
                          </td>
                          <td className="py-2 px-3 text-center text-stone-600 font-mono">
                            {row.service_staff_count} / {row.kitchen_staff_count}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-stone-800">
                            {formatINR(row.daily_labor_cost)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold text-stone-900">
                            {formatINR(row.net_sales)}
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold text-amber-800">
                            {row.labor_cost_pct != null ? `${row.labor_cost_pct.toFixed(1)}%` : '—'}
                          </td>
                          <td className="py-2 px-3 text-center font-mono text-stone-700">
                            {row.dine_in_covers}
                          </td>
                          <td className="py-2 px-3 text-center font-mono text-stone-700">
                            {row.covers_per_service_staff != null
                              ? row.covers_per_service_staff.toFixed(1)
                              : '—'}
                          </td>
                          <td className="py-2 px-3 text-center font-mono text-stone-700">
                            {row.avg_turnaround_mins != null
                              ? `${Math.round(row.avg_turnaround_mins)}m`
                              : '—'}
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
      ) : null}
    </div>
  );
}
