'use client';

import React from 'react';
import { formatINR } from '@/lib/utils';
import { useI18n } from '@/lib/i18n/context';
import { Building2, Calendar, CheckCircle2, FileText, TrendingUp } from 'lucide-react';
import type { MonthlyPurchaseAnalytics } from '@/lib/purchases/monthly-analytics';
import { PurchaseTrendAreaChart } from './PurchaseTrendAreaChart';

interface PurchaseMonthlyHeaderProps {
  analytics: MonthlyPurchaseAnalytics | null;
  loading: boolean;
  selectedVendorId?: string;
  onSelectVendor?: (vendorId: string) => void;
}

function formatMonthHeading(monthKey: string, locale: string): string {
  if (!/^\d{4}-\d{2}$/.test(monthKey)) return monthKey;
  const [y, m] = monthKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, 15));
  return dt.toLocaleDateString(locale === 'hi' ? 'hi-IN' : 'en-IN', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  });
}

export function PurchaseMonthlyHeader({
  analytics,
  loading,
  selectedVendorId,
  onSelectVendor,
}: PurchaseMonthlyHeaderProps) {
  const { t, locale } = useI18n();

  const summary = analytics?.summary;
  const monthLabel = summary?.monthKey
    ? formatMonthHeading(summary.monthKey, locale)
    : formatMonthHeading(new Date().toISOString().slice(0, 7), locale);

  const totalPurchase = summary?.totalPurchase ?? 0;
  const totalPaid = summary?.totalPaid ?? 0;
  const outstanding = summary?.outstanding ?? 0;
  const invoiceCount = summary?.invoiceCount ?? 0;
  const paidPct =
    totalPurchase > 0 ? Math.min(100, Math.round((totalPaid / totalPurchase) * 100)) : 0;

  const sevenDayTrend = analytics?.sevenDayTrend ?? [];
  const sevenDayTotal = analytics?.sevenDayTotal ?? 0;
  const vendorRanking = analytics?.vendorRanking ?? [];

  return (
    <section
      aria-label={t('purchases.monthlyAnalytics.sectionLabel')}
      className="space-y-4"
    >
      {/* A. Current-Month Purchase Summary Bar (Month label left + Prominent 3-Metric Summary Top-Right) */}
      <div className="bg-white rounded-2xl border border-stone-200/80 shadow-xs p-3.5 sm:p-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3.5">
          {/* Current Month Context Pill (Top-Left) */}
          <div className="flex items-center justify-between lg:justify-start gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="h-9 w-9 rounded-xl bg-amber-50 border border-amber-200/80 text-amber-700 flex items-center justify-center shrink-0">
                <Calendar className="h-4.5 w-4.5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm sm:text-base font-bold text-stone-900 truncate">
                    {monthLabel}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 border border-stone-200 px-2 py-0.5 text-[10px] font-semibold text-stone-700">
                    <FileText className="h-3 w-3 text-stone-500" />
                    {t('purchases.monthlyAnalytics.invoiceCount', { count: invoiceCount })}
                  </span>
                </div>
                <p className="text-[11px] text-stone-500">
                  {t('purchases.monthlyAnalytics.monthSummarySubtitle')}
                </p>
              </div>
            </div>
          </div>

          {/* 3-Metric Summary Strip (Top-Right on Desktop, Clean 3-Up on Mobile) */}
          <div className="grid grid-cols-3 gap-2 sm:gap-3 lg:min-w-[520px] xl:min-w-[580px]">
            <div className="rounded-xl border border-stone-200/80 bg-stone-50/70 px-2.5 sm:px-3.5 py-2 min-w-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-stone-500 block truncate">
                {t('purchases.monthlyAnalytics.totalPurchase')}
              </span>
              <span className="text-sm sm:text-lg font-black font-mono text-stone-900 mt-0.5 block truncate">
                {loading && !analytics ? '—' : formatINR(totalPurchase)}
              </span>
            </div>

            <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/60 px-2.5 sm:px-3.5 py-2 min-w-0">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-800 block truncate">
                  {t('purchases.monthlyAnalytics.totalPaid')}
                </span>
                <span className="hidden sm:inline-flex items-center gap-0.5 text-[10px] font-bold text-emerald-700 shrink-0">
                  <CheckCircle2 className="h-2.5 w-2.5" />
                  {paidPct}%
                </span>
              </div>
              <span className="text-sm sm:text-lg font-black font-mono text-emerald-800 mt-0.5 block truncate">
                {loading && !analytics ? '—' : formatINR(totalPaid)}
              </span>
            </div>

            <div className="rounded-xl border border-rose-200/80 bg-rose-50/60 px-2.5 sm:px-3.5 py-2 min-w-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-rose-800 block truncate">
                {t('purchases.monthlyAnalytics.outstanding')}
              </span>
              <span className="text-sm sm:text-lg font-black font-mono text-rose-700 mt-0.5 block truncate">
                {loading && !analytics ? '—' : formatINR(outstanding)}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* B. Seven-Day Purchase Trend & C. Vendor Purchase Ranking */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 min-w-0">
          <PurchaseTrendAreaChart
            data={sevenDayTrend}
            sevenDayTotal={sevenDayTotal}
            loading={loading && !analytics}
          />
        </div>

        {/* C. Vendor Purchase Ranking */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-stone-200/80 shadow-xs p-3.5 sm:p-4 flex flex-col min-w-0">
          <div className="flex items-start justify-between gap-2 pb-2 border-b border-stone-100">
            <div className="min-w-0">
              <h3 className="text-xs sm:text-sm font-bold text-stone-900 flex items-center gap-1.5">
                <TrendingUp className="h-4 w-4 text-amber-600 shrink-0" />
                <span className="truncate">{t('purchases.monthlyAnalytics.vendorRankingTitle')}</span>
              </h3>
              <p className="text-[11px] text-stone-500">
                {t('purchases.monthlyAnalytics.vendorRankingSubtitle')}
              </p>
            </div>
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-stone-100 text-stone-700 border border-stone-200 shrink-0">
              {vendorRanking.length}
            </span>
          </div>

          {vendorRanking.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center py-10 text-center text-xs text-stone-400 gap-1.5">
              <Building2 className="h-6 w-6 text-stone-300" />
              <span>{t('purchases.monthlyAnalytics.noVendorPurchases')}</span>
            </div>
          ) : (
            <div className="mt-2.5 space-y-2 max-h-[290px] overflow-y-auto pr-0.5">
              {vendorRanking.map((v, idx) => {
                const displayName =
                  locale === 'hi' && v.vendorNameHi ? v.vendorNameHi : v.vendorName;
                const isSelected = selectedVendorId === v.vendorId;
                const invWord =
                  v.invoiceCount === 1
                    ? t('purchases.monthlyAnalytics.billSingle')
                    : t('purchases.monthlyAnalytics.billsCount', { count: v.invoiceCount });

                return (
                  <button
                    key={v.vendorId}
                    type="button"
                    onClick={() => onSelectVendor?.(v.vendorId)}
                    className={`w-full text-left rounded-xl border p-2.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                      isSelected
                        ? 'border-amber-400 bg-amber-50/90 ring-1 ring-amber-400'
                        : 'border-stone-200/80 bg-stone-50/40 hover:bg-amber-50/40 hover:border-amber-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`inline-flex items-center justify-center h-5 w-5 rounded-md text-[10px] font-black font-mono shrink-0 ${
                            idx === 0
                              ? 'bg-amber-600 text-white'
                              : idx === 1
                              ? 'bg-stone-700 text-white'
                              : idx === 2
                              ? 'bg-amber-800/80 text-white'
                              : 'bg-stone-200 text-stone-700'
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <span className="text-xs font-bold text-stone-900 truncate">
                          {displayName}
                        </span>
                      </div>
                      <span className="text-xs font-black font-mono text-stone-900 shrink-0">
                        {formatINR(v.totalPurchase)}
                      </span>
                    </div>

                    <div className="mt-1.5 flex items-center gap-2">
                      <div className="flex-1 h-1.5 rounded-full bg-stone-200/70 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-amber-500 transition-all duration-300"
                          style={{ width: `${Math.min(100, Math.max(2, v.sharePct))}%` }}
                        />
                      </div>
                      <span className="text-[10px] text-stone-500 font-medium shrink-0 tabular-nums">
                        {invWord} · {v.sharePct.toFixed(0)}%
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
