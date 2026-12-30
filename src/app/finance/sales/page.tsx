'use client';

import React, { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/lib/i18n/context';
import { getTodayBusinessDate } from '@/lib/utils';
import {
  Receipt,
  TrendingUp,
  RefreshCw,
  Sparkles,
  History,
  UploadCloud,
  ShieldAlert,
  CreditCard,
} from 'lucide-react';
import { SalesImportSection } from '@/components/sales/SalesImportSection';
import { SalesForecastView } from '@/components/sales/SalesForecastView';
import { ForecastHistoryView } from '@/components/sales/ForecastHistoryView';
import { CrossReportInsightsPanel } from '@/components/sales/CrossReportInsightsPanel';
import { PaytmSettlementsPanel } from '@/components/sales/PaytmSettlementsPanel';
import { handleTabListKeyDown } from '@/hooks/useListKeyboardNav';

type SalesTab = 'forecast' | 'history' | 'insights' | 'paytm' | 'import';

function shiftIsoDate(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function SalesPageContent() {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const router = useRouter();

  const rawTab = searchParams.get('view') || searchParams.get('tab');
  const activeTab: SalesTab =
    rawTab === 'history'
      ? 'history'
      : rawTab === 'insights'
      ? 'insights'
      : rawTab === 'paytm'
      ? 'paytm'
      : rawTab === 'import'
      ? 'import'
      : 'forecast';

  const todayIst = getTodayBusinessDate();
  const [insightsStartDate, setInsightsStartDate] = useState<string>(() =>
    shiftIsoDate(todayIst, -30)
  );
  const [insightsEndDate, setInsightsEndDate] = useState<string>(todayIst);

  const setTab = (tab: SalesTab) => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete('view');
    params.set('tab', tab);
    router.replace(`/finance/sales?${params.toString()}`);
  };

  return (
    <div className="space-y-6">
      {/* Top Header & Navigation */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-stone-900 flex items-center gap-2">
            <Receipt className="h-6 w-6 text-amber-600" />
            {t('finance.sales.title')}
          </h1>
          <p className="text-xs sm:text-sm text-stone-500 mt-0.5">
            {t('finance.sales.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link href="/reports">
            <Button variant="outline" size="sm" className="gap-1.5 text-xs text-amber-900 border-amber-300 hover:bg-amber-50">
              <TrendingUp className="h-3.5 w-3.5 text-amber-600" />
              <span>{t('finance.sales.viewAnalyticsInReports')}</span>
            </Button>
          </Link>
        </div>
      </div>

      {/* Tabs Switcher */}
      <div
        role="tablist"
        onKeyDown={(e) =>
          handleTabListKeyDown(
            e,
            ['forecast', 'history', 'insights', 'paytm', 'import'] as const,
            activeTab,
            setTab
          )
        }
        className="flex items-center gap-1 border-b border-stone-200 overflow-x-auto"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'forecast'}
          onClick={() => setTab('forecast')}
          className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'forecast'
              ? 'border-amber-600 text-amber-800 bg-amber-50/50'
              : 'border-transparent text-stone-500 hover:text-stone-800 hover:border-stone-300'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 text-amber-600" />
          <span>{t('finance.sales.tabs.forecast') || '7-Day Dual Forecast'}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'history'}
          onClick={() => setTab('history')}
          className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'history'
              ? 'border-amber-600 text-amber-800 bg-amber-50/50'
              : 'border-transparent text-stone-500 hover:text-stone-800 hover:border-stone-300'
          }`}
        >
          <History className="h-3.5 w-3.5 text-amber-600" />
          <span>{t('finance.sales.tabs.history') || 'Forecast vs. Actuals'}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'insights'}
          onClick={() => setTab('insights')}
          className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'insights'
              ? 'border-amber-600 text-amber-800 bg-amber-50/50'
              : 'border-transparent text-stone-500 hover:text-stone-800 hover:border-stone-300'
          }`}
        >
          <ShieldAlert className="h-3.5 w-3.5 text-amber-600" />
          <span>{t('finance.sales.tabs.insights')}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'paytm'}
          onClick={() => setTab('paytm')}
          className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'paytm'
              ? 'border-amber-600 text-amber-800 bg-amber-50/50'
              : 'border-transparent text-stone-500 hover:text-stone-800 hover:border-stone-300'
          }`}
        >
          <CreditCard className="h-3.5 w-3.5 text-amber-600" />
          <span>{t('finance.sales.tabs.paytm')}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'import'}
          onClick={() => setTab('import')}
          className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'import'
              ? 'border-amber-600 text-amber-800 bg-amber-50/50'
              : 'border-transparent text-stone-500 hover:text-stone-800 hover:border-stone-300'
          }`}
        >
          <UploadCloud className="h-3.5 w-3.5 text-amber-600" />
          <span>{t('finance.sales.tabs.import') || 'Petpooja Import'}</span>
        </button>
      </div>

      {/* Active Tab View */}
      {activeTab === 'forecast' && <SalesForecastView />}
      {activeTab === 'history' && <ForecastHistoryView />}
      {activeTab === 'insights' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-stone-200 rounded-xl p-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <label className="font-semibold text-stone-600">
                {t('finance.sales.insights.fromLabel')}:
                <input
                  type="date"
                  value={insightsStartDate}
                  max={insightsEndDate}
                  onChange={(e) => setInsightsStartDate(e.target.value)}
                  className="ml-1.5 px-2 py-1 border border-stone-200 rounded-lg font-semibold text-stone-800"
                />
              </label>
              <label className="font-semibold text-stone-600">
                {t('finance.sales.insights.toLabel')}:
                <input
                  type="date"
                  value={insightsEndDate}
                  min={insightsStartDate}
                  onChange={(e) => setInsightsEndDate(e.target.value)}
                  className="ml-1.5 px-2 py-1 border border-stone-200 rounded-lg font-semibold text-stone-800"
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setInsightsStartDate(shiftIsoDate(todayIst, -6));
                  setInsightsEndDate(todayIst);
                }}
                className="px-2.5 py-1 rounded-lg border border-stone-200 bg-stone-50 hover:bg-stone-100 font-semibold text-stone-700 cursor-pointer"
              >
                {t('finance.sales.insights.preset7d')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setInsightsStartDate(`${todayIst.slice(0, 7)}-01`);
                  setInsightsEndDate(todayIst);
                }}
                className="px-2.5 py-1 rounded-lg border border-stone-200 bg-stone-50 hover:bg-stone-100 font-semibold text-stone-700 cursor-pointer"
              >
                {t('finance.sales.insights.presetMtd')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setInsightsStartDate(shiftIsoDate(todayIst, -30));
                  setInsightsEndDate(todayIst);
                }}
                className="px-2.5 py-1 rounded-lg border border-stone-200 bg-stone-50 hover:bg-stone-100 font-semibold text-stone-700 cursor-pointer"
              >
                {t('finance.sales.insights.preset30d')}
              </button>
            </div>
          </div>
          <CrossReportInsightsPanel startDate={insightsStartDate} endDate={insightsEndDate} />
        </div>
      )}
      {activeTab === 'paytm' && <PaytmSettlementsPanel />}
      {activeTab === 'import' && <SalesImportSection />}
    </div>
  );
}

export default function SalesPage() {
  const { t } = useI18n();

  return (
    <Suspense
      fallback={
        <div className="py-16 text-center text-stone-400 text-xs flex items-center justify-center gap-2">
          <RefreshCw className="h-4 w-4 animate-spin text-amber-600" />
          {t('finance.sales.loadingSalesModule')}
        </div>
      }
    >
      <SalesPageContent />
    </Suspense>
  );
}
