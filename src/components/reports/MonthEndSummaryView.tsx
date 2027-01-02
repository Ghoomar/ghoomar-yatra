'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Printer,
  RefreshCw,
  Search,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { formatDisplayDate, formatINR, formatNumber } from '@/lib/utils';
import { formatSmartQty, formatSmartRate } from '@/lib/units/display-format';
import { handleInteractiveRowKeyDown } from '@/hooks/useListKeyboardNav';

interface PurchaseItem {
  id: string;
  name: string;
  name_hi?: string;
  sku: string;
  unit: string;
  qty: number;
  avg_rate: number;
  total: number;
  line_count: number;
}

interface PurchaseSubcategory {
  name: string;
  name_hi?: string;
  total: number;
  line_count: number;
  items: PurchaseItem[];
}

interface PurchaseCategory {
  key: string;
  total: number;
  share_pct: number;
  line_count: number;
  subcategories: PurchaseSubcategory[];
}

interface ValuationRow {
  key: string;
  opening: number | null;
  purchases: number;
  closing: number | null;
  calculated: number | null;
  actual: number | null;
  variance: number | null;
}

interface DayRow {
  date: string;
  gross_sales: number;
  net_sales: number;
  pax: number;
  apc: number | null;
  grocery: number;
  dairy: number;
  mandi: number;
  other_pur: number;
  housekeeping: number;
  lpg: number;
  coal: number;
  water: number;
  fixed_other: number;
}

interface WeekRow extends Omit<DayRow, 'date'> {
  week: number;
  start_date: string;
  end_date: string;
  days: DayRow[];
}

interface ItemConsumptionCategory {
  category: string;
  category_hi?: string;
  total_value: number;
  items: {
    item_id: string;
    name: string;
    name_hi?: string;
    sku: string;
    unit: string;
    qty: number;
    value: number;
    avg_qty_per_pax: number | null;
    avg_cost_per_pax: number | null;
  }[];
}

interface MonthEndSummaryData {
  month: string;
  start_date: string;
  end_date: string;
  kpis: {
    gross_sales: number | null;
    discounts: number | null;
    gst: number | null;
    net_sales: number | null;
    grand_total: number | null;
    foc_billing: number | null;
    food_cost_sales_basis: number | null;
    total_pax: number | null;
    apc: number | null;
    total_purchases: number;
    opening_stock: number | null;
    closing_stock: number | null;
    calculated_consumption: number | null;
    actual_consumption: number | null;
    food_cost_pct: number | null;
    actual_food_cost_pct: number | null;
    total_operating_expenses: number | null;
    fixed_costs: number | null;
    variable_costs: number;
    net_profit: number | null;
    avg_op_cost_pax: number | null;
    avg_profit_pax: number | null;
    breakeven_sales: number | null;
  };
  purchases_by_category: PurchaseCategory[];
  valuation: {
    has_opening: boolean;
    has_closing: boolean;
    rows: ValuationRow[];
  };
  mineral_water: {
    opening_qty: number | null;
    opening_value: number | null;
    purchased_qty: number;
    purchased_value: number;
    avg_purchase_rate: number | null;
    sold_qty: number | null;
    sold_revenue: number | null;
    avg_selling_price: number | null;
    closing_qty: number | null;
    closing_value: number | null;
    gross_profit: number | null;
    margin_pct: number | null;
  };
  pnl: {
    income: {
      gross_sales: number | null;
      discounts: number | null;
      gst: number | null;
      net_sales: number | null;
      foc_billing: number | null;
      food_cost_sales_basis: number | null;
      food_cost_used: number | null;
      food_cost_pct: number | null;
    };
    food_cost: {
      opening_stock: number | null;
      grocery: number;
      dairy: number;
      mandi: number;
      beverages?: number;
      beverages_cogs?: number;
      ice_cream?: number;
      ice_cream_cogs?: number;
      total_purchases: number;
      total_fb_cogs?: number;
      closing_stock: number | null;
      calculated: number | null;
      actual_issues: number | null;
    };
    fuel_utilities: {
      lpg: number;
      coal: number;
      diesel_purchases?: number;
      petrol?: number;
      diesel: number | null;
      electricity: number | null;
      mineral_water: number;
      total: number;
    };
    housekeeping: {
      opening_stock: number | null;
      purchases: number;
      closing_stock: number | null;
      net_expense: number | null;
    };
    salary_staff: {
      monthly_salaries: number | null;
      employee_count: number;
    };
    commissions: {
      driver_commission: number;
      driver_visits: number;
      lancho_commission: number;
      lancho_pct: number;
      total: number;
    };
    other_expenses: {
      other_purchases: number;
      packaging_disposables?: number;
      decor_events?: number;
      administrative?: number;
      camel?: number;
      categories: { category_id: string | null; name: string; name_hi?: string; amount: number; count: number }[];
      expenses_total: number;
    };
    total_expenses: number | null;
    net_profit: number | null;
  };
  weeks: WeekRow[];
  item_consumption: ItemConsumptionCategory[];
}

function getLatestCompletedMonthIST(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const prev = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - 1, 1));
  return `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`;
}

export default function MonthEndSummaryView() {
  const { t, locale } = useI18n();
  const tr = useCallback((k: string, p?: Record<string, string | number>) => t(`reports.monthEndSummary.${k}`, p), [t]);

  const [month, setMonth] = useState<string>(getLatestCompletedMonthIST);
  const [data, setData] = useState<MonthEndSummaryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Accordion states
  const [openPurCats, setOpenPurCats] = useState<Set<string>>(new Set());
  const [openPurSubs, setOpenPurSubs] = useState<Set<string>>(new Set());
  const [openPnlGroups, setOpenPnlGroups] = useState<Set<string>>(
    new Set(['food_cost', 'fuel_utilities', 'housekeeping', 'salary_staff', 'commissions', 'other_expenses'])
  );
  const [openWeeks, setOpenWeeks] = useState<Set<number>>(new Set());
  const [visibleWeekGroups, setVisibleWeekGroups] = useState<Set<string>>(new Set(['food', 'fuel']));
  const [showItemControl, setShowItemControl] = useState(false);
  const [itemSearch, setItemSearch] = useState('');
  const [exportingExcel, setExportingExcel] = useState(false);

  const fmtMoney = (v: number | null | undefined) => (v === null || v === undefined ? tr('noData') : formatINR(v));
  const fmtPct = (v: number | null | undefined) => (v === null || v === undefined ? tr('noData') : `${v.toFixed(1)}%`);
  const fmtNum = (v: number | null | undefined) => (v === null || v === undefined ? tr('noData') : formatNumber(v));

  const pctOfNet = (v: number | null | undefined) => {
    const net = data?.kpis.net_sales;
    if (v === null || v === undefined || !net || net <= 0) return tr('noData');
    return `${((v * 100) / net).toFixed(1)}%`;
  };

  const fetchSummary = useCallback(async (targetMonth: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/reports/month-end-summary?month=${encodeURIComponent(targetMonth)}`);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed');
      setData(json.summary);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : tr('error'));
    } finally {
      setLoading(false);
    }
  }, [tr]);

  useEffect(() => {
    fetchSummary(month);
  }, [month, fetchSummary]);

  const toggleSet = <T,>(setter: React.Dispatch<React.SetStateAction<Set<T>>>, key: NoInfer<T>) => {
    setter(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleExportExcel = async () => {
    if (!month || exportingExcel) return;
    setExportingExcel(true);
    try {
      const res = await fetch(`/api/inventory/count/export?month=${encodeURIComponent(month)}`, {
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ghoomar-yatra-closing-${month}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setError(tr('error'));
    } finally {
      setExportingExcel(false);
    }
  };

  const handleExportCsv = () => {
    if (!data) return;
    const rows: (string | number)[][] = [
      ['Ghoomar Yatra - Month-End Summary', data.month],
      [],
      ['EXECUTIVE KPIs', 'Value'],
      ['Gross Sales', data.kpis.gross_sales ?? ''],
      ['Discounts', data.kpis.discounts ?? ''],
      ['GST', data.kpis.gst ?? ''],
      ['Net Sales', data.kpis.net_sales ?? ''],
      ['FOC Billing', data.kpis.foc_billing ?? ''],
      ['Food Cost Sales Basis', data.kpis.food_cost_sales_basis ?? ''],
      ['Total PAX', data.kpis.total_pax ?? ''],
      ['APC', data.kpis.apc ?? ''],
      ['Total Purchases', data.kpis.total_purchases],
      ['Opening Stock', data.kpis.opening_stock ?? ''],
      ['Closing Stock', data.kpis.closing_stock ?? ''],
      ['Calculated Consumption', data.kpis.calculated_consumption ?? ''],
      ['Actual Store Issues', data.kpis.actual_consumption ?? ''],
      ['Total Operating Expenses', data.kpis.total_operating_expenses ?? ''],
      ['Net Profit / (Loss)', data.kpis.net_profit ?? ''],
      [],
      ['PURCHASES BY CATEGORY', 'Amount (INR)', 'Share %', 'Lines'],
      ...data.purchases_by_category.map(c => [tr(`purchases.cats.${c.key}`), c.total, `${c.share_pct}%`, c.line_count]),
    ];
    const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ghoomar-yatra-month-end-${data.month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredItemConsumption = useMemo(() => {
    if (!data?.item_consumption) return [];
    const q = itemSearch.trim().toLowerCase();
    if (!q) return data.item_consumption;
    return data.item_consumption
      .map(cat => ({
        ...cat,
        items: cat.items.filter(
          it =>
            it.name.toLowerCase().includes(q) ||
            (it.name_hi && it.name_hi.toLowerCase().includes(q)) ||
            it.sku.toLowerCase().includes(q)
        ),
      }))
      .filter(cat => cat.items.length > 0);
  }, [data?.item_consumption, itemSearch]);

  const valuationTotals = useMemo(() => {
    if (!data?.valuation?.rows) return null;
    const rows = data.valuation.rows;
    const sumOrNull = (fn: (r: ValuationRow) => number | null) => {
      const vals = rows.map(fn);
      if (vals.every(v => v === null)) return null;
      return vals.reduce<number>((acc, v) => acc + (v ?? 0), 0);
    };
    return {
      opening: sumOrNull(r => r.opening),
      purchases: rows.reduce((acc, r) => acc + r.purchases, 0),
      closing: sumOrNull(r => r.closing),
      calculated: sumOrNull(r => r.calculated),
      actual: sumOrNull(r => r.actual),
      variance: sumOrNull(r => r.variance),
    };
  }, [data?.valuation?.rows]);

  return (
    <div className="space-y-6 print:space-y-4">
      {/* Top Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-2xl border border-[#E7E2D8] bg-white p-4 shadow-xs print:hidden">
        <div>
          <h2 className="text-lg font-bold text-stone-900">{tr('title')}</h2>
          <p className="text-xs sm:text-sm text-stone-600">{tr('subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-stone-700">
            <span>{tr('monthLabel')}:</span>
            <input
              type="month"
              value={month}
              onChange={e => e.target.value && setMonth(e.target.value)}
              className="rounded-xl border border-[#E7E2D8] bg-[#FBF9F5] px-3 py-1.5 text-sm font-semibold text-stone-900"
            />
          </label>
          <Button variant="outline" size="sm" onClick={() => fetchSummary(month)} disabled={loading} className="rounded-xl border-[#E7E2D8]">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
          <Button variant="outline" size="sm" onClick={handleExportExcel} disabled={!data || exportingExcel} className="rounded-xl border-[#E7E2D8]">
            <Download className="h-4 w-4 mr-1.5" />
            {exportingExcel ? tr('exportingExcel') : tr('exportExcel')}
          </Button>
          <Button variant="outline" size="sm" onClick={handleExportCsv} disabled={!data} className="rounded-xl border-[#E7E2D8]">
            <Download className="h-4 w-4 mr-1.5" />
            {tr('exportCsv')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => window.print()} disabled={!data} className="rounded-xl border-[#E7E2D8]">
            <Printer className="h-4 w-4 mr-1.5" />
            {tr('print')}
          </Button>
        </div>
      </div>

      {loading && !data && (
        <div className="rounded-2xl border border-[#E7E2D8] bg-white p-8 text-center text-sm text-stone-600">
          {tr('loading')}
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-4 flex items-center justify-between gap-3 text-sm text-rose-900">
          <span>{error}</span>
          <Button size="sm" variant="outline" onClick={() => fetchSummary(month)}>{tr('retry')}</Button>
        </div>
      )}

      {data && (
        <>
          {/* 1. Executive Month KPI Strip */}
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <Card className="border-[#E7E2D8] bg-white">
              <CardHeader className="pb-1.5">
                <CardDescription className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                  {tr('kpis.grossSales')}
                </CardDescription>
                <CardTitle className="text-xl sm:text-2xl font-bold text-stone-900">{fmtMoney(data.kpis.gross_sales)}</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-stone-600">
                {tr('kpis.netAndGst', { net: fmtMoney(data.kpis.net_sales), gst: fmtMoney(data.kpis.gst) })}
              </CardContent>
            </Card>

            <Card className="border-[#E7E2D8] bg-white">
              <CardHeader className="pb-1.5">
                <CardDescription className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                  {tr('kpis.focAndDiscounts')}
                </CardDescription>
                <CardTitle className="text-xl sm:text-2xl font-bold text-stone-900">{fmtMoney(data.kpis.foc_billing)}</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-stone-600">
                {tr('kpis.focBasisSub', { basis: fmtMoney(data.kpis.food_cost_sales_basis), disc: fmtMoney(data.kpis.discounts) })}
              </CardContent>
            </Card>

            <Card className="border-[#E7E2D8] bg-white">
              <CardHeader className="pb-1.5">
                <CardDescription className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                  {tr('kpis.totalPax')}
                </CardDescription>
                <CardTitle className="text-xl sm:text-2xl font-bold text-stone-900">{fmtNum(data.kpis.total_pax)}</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-stone-600">
                {tr('kpis.apcSub', { apc: fmtMoney(data.kpis.apc) })}
              </CardContent>
            </Card>

            <Card className="border-[#E7E2D8] bg-white">
              <CardHeader className="pb-1.5">
                <CardDescription className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                  {tr('kpis.totalPurchases')}
                </CardDescription>
                <CardTitle className="text-xl sm:text-2xl font-bold text-stone-900">{fmtMoney(data.kpis.total_purchases)}</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-stone-600">{tr('kpis.purchasesSub')}</CardContent>
            </Card>

            <Card className="border-[#E7E2D8] bg-white">
              <CardHeader className="pb-1.5">
                <CardDescription className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                  {tr('kpis.foodCostDual')}
                </CardDescription>
                <CardTitle className="text-lg font-bold text-stone-900">
                  {tr('kpis.calcConsumption', { val: fmtMoney(data.kpis.calculated_consumption) })}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-stone-600 space-y-0.5">
                <div>{tr('kpis.actualConsumption', { val: fmtMoney(data.kpis.actual_consumption) })}</div>
                <div>{tr('kpis.foodCostPctSub', { calcPct: fmtPct(data.kpis.food_cost_pct), actPct: fmtPct(data.kpis.actual_food_cost_pct) })}</div>
              </CardContent>
            </Card>

            <Card className="border-[#E7E2D8] bg-white">
              <CardHeader className="pb-1.5">
                <CardDescription className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                  {tr('kpis.operatingExpenses')}
                </CardDescription>
                <CardTitle className="text-xl sm:text-2xl font-bold text-stone-900">{fmtMoney(data.kpis.total_operating_expenses)}</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-stone-600">
                {tr('kpis.opExSub', { var: fmtMoney(data.kpis.variable_costs), fix: fmtMoney(data.kpis.fixed_costs) })}
              </CardContent>
            </Card>

            <Card className="border-[#E7E2D8] bg-white">
              <CardHeader className="pb-1.5">
                <CardDescription className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                  {tr('kpis.netProfit')}
                </CardDescription>
                <CardTitle className={`text-xl sm:text-2xl font-bold ${(data.kpis.net_profit ?? 0) < 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                  {fmtMoney(data.kpis.net_profit)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-stone-600">
                {tr('kpis.perPaxSub', { op: fmtMoney(data.kpis.avg_op_cost_pax), prof: fmtMoney(data.kpis.avg_profit_pax) })}
              </CardContent>
            </Card>

            <Card className="border-[#E7E2D8] bg-white">
              <CardHeader className="pb-1.5">
                <CardDescription className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                  {tr('kpis.breakevenSales')}
                </CardDescription>
                <CardTitle className="text-xl sm:text-2xl font-bold text-stone-900">{fmtMoney(data.kpis.breakeven_sales)}</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-stone-600">{tr('kpis.breakevenSub')}</CardContent>
            </Card>
          </section>

          {/* 2. Store Purchases Summary by Category */}
          <Card className="border-[#E7E2D8] bg-white">
            <CardHeader>
              <CardTitle className="text-base sm:text-lg">{tr('purchases.title')}</CardTitle>
              <CardDescription>{tr('purchases.subtitle')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {data.purchases_by_category.length === 0 ? (
                <p className="text-sm text-stone-500">{tr('purchases.empty')}</p>
              ) : (
                <div className="divide-y divide-stone-200 rounded-xl border border-stone-200 overflow-hidden">
                  {data.purchases_by_category.map(cat => {
                    const isOpen = openPurCats.has(cat.key);
                    return (
                      <div key={cat.key} className="bg-white">
                        <button
                          type="button"
                          data-kbd-row="true"
                          aria-expanded={isOpen}
                          onClick={() => toggleSet(setOpenPurCats, cat.key)}
                          onKeyDown={(e) => handleInteractiveRowKeyDown(e)}
                          className="w-full flex items-center justify-between gap-2 px-3.5 py-3 text-left hover:bg-stone-50 transition-colors"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {isOpen ? <ChevronDown className="h-4 w-4 text-stone-500 shrink-0" /> : <ChevronRight className="h-4 w-4 text-stone-500 shrink-0" />}
                            <span className="font-semibold text-sm text-stone-900 truncate">{tr(`purchases.cats.${cat.key}`)}</span>
                            <span className="text-xs text-stone-500 shrink-0">({cat.line_count})</span>
                          </div>
                          <div className="flex items-center gap-3 shrink-0 text-right">
                            <span className="text-xs text-stone-500 hidden sm:inline">{cat.share_pct.toFixed(1)}%</span>
                            <span className="font-mono font-bold text-sm text-stone-900">{formatINR(cat.total)}</span>
                          </div>
                        </button>

                        {isOpen && (
                          <div className="bg-stone-50/70 border-t border-stone-200 px-3 sm:px-6 py-2 space-y-2">
                            {cat.subcategories.map(sub => {
                              const subKey = `${cat.key}:${sub.name}`;
                              const subOpen = openPurSubs.has(subKey);
                              return (
                                <div key={subKey} className="rounded-lg border border-stone-200 bg-white overflow-hidden">
                                  <button
                                    type="button"
                                    data-kbd-row="true"
                                    aria-expanded={subOpen}
                                    onClick={() => toggleSet(setOpenPurSubs, subKey)}
                                    onKeyDown={(e) => handleInteractiveRowKeyDown(e)}
                                    className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-xs sm:text-sm hover:bg-stone-50"
                                  >
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      {subOpen ? <ChevronDown className="h-3.5 w-3.5 text-stone-400 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 text-stone-400 shrink-0" />}
                                      <span className="font-medium text-stone-800 truncate">{getLocalizedMasterName(sub, locale)}</span>
                                      <span className="text-xs text-stone-400">({sub.line_count})</span>
                                    </div>
                                    <span className="font-mono font-semibold text-stone-900">{formatINR(sub.total)}</span>
                                  </button>
                                  {subOpen && (
                                    <div className="border-t border-stone-100 overflow-x-auto">
                                      <table className="w-full text-left text-xs">
                                        <thead className="bg-stone-50 text-stone-500">
                                          <tr>
                                            <th className="px-3 py-1.5 font-medium">{tr('itemControl.itemCol')}</th>
                                            <th className="px-3 py-1.5 font-medium text-right">{tr('purchases.qtyCol')}</th>
                                            <th className="px-3 py-1.5 font-medium text-right hidden sm:table-cell">{tr('purchases.avgRateCol')}</th>
                                            <th className="px-3 py-1.5 font-medium text-right">{tr('purchases.amountCol')}</th>
                                          </tr>
                                        </thead>
                                        <tbody className="divide-y divide-stone-100">
                                          {sub.items.map(it => (
                                            <tr key={it.id}>
                                              <td className="px-3 py-1.5 text-stone-800">
                                                {getLocalizedMasterName(it, locale)}
                                                <span className="ml-1.5 font-mono text-[10px] text-stone-400">{it.sku}</span>
                                              </td>
                                              <td className="px-3 py-1.5 text-right font-mono text-stone-700 whitespace-nowrap">
                                                {it.unit ? formatSmartQty(it.qty, it.unit, locale) : formatNumber(it.qty)}
                                              </td>
                                              <td className="px-3 py-1.5 text-right font-mono text-stone-600 hidden sm:table-cell whitespace-nowrap">
                                                {it.unit ? formatSmartRate(it.avg_rate, it.unit, locale, { forQty: it.qty }) : formatINR(it.avg_rate)}
                                              </td>
                                              <td className="px-3 py-1.5 text-right font-mono font-semibold text-stone-900 whitespace-nowrap">
                                                {formatINR(it.total)}
                                              </td>
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <div className="flex items-center justify-between bg-stone-100 px-3.5 py-3 font-bold text-sm text-stone-900">
                    <span>{tr('purchases.totalLabel')}</span>
                    <span className="font-mono">{formatINR(data.kpis.total_purchases)}</span>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* 3. Inventory Valuation & Dual Consumption + Mineral Water Economics */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card className="lg:col-span-2 border-[#E7E2D8] bg-white">
              <CardHeader>
                <CardTitle className="text-base sm:text-lg">{tr('valuation.title')}</CardTitle>
                <CardDescription>{tr('valuation.subtitle')}</CardDescription>
              </CardHeader>
              <CardContent>
                {/* Desktop table */}
                <div className="hidden md:block overflow-x-auto rounded-xl border border-stone-200">
                  <table className="w-full text-left text-xs sm:text-sm">
                    <thead className="bg-stone-50 text-stone-600 border-b border-stone-200">
                      <tr>
                        <th className="px-3 py-2 font-semibold">{tr('valuation.categoryCol')}</th>
                        <th className="px-3 py-2 font-semibold text-right">{tr('valuation.openingCol')}</th>
                        <th className="px-3 py-2 font-semibold text-right">{tr('valuation.purchasesCol')}</th>
                        <th className="px-3 py-2 font-semibold text-right">{tr('valuation.closingCol')}</th>
                        <th className="px-3 py-2 font-semibold text-right">{tr('valuation.calcCol')}</th>
                        <th className="px-3 py-2 font-semibold text-right">{tr('valuation.actualCol')}</th>
                        <th className="px-3 py-2 font-semibold text-right">{tr('valuation.varianceCol')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {data.valuation.rows.map(row => (
                        <tr key={row.key}>
                          <td className="px-3 py-2 font-medium text-stone-900">{tr(`valuation.buckets.${row.key}`)}</td>
                          <td className="px-3 py-2 text-right font-mono">{fmtMoney(row.opening)}</td>
                          <td className="px-3 py-2 text-right font-mono">{fmtMoney(row.purchases)}</td>
                          <td className="px-3 py-2 text-right font-mono">{fmtMoney(row.closing)}</td>
                          <td className="px-3 py-2 text-right font-mono font-semibold">{fmtMoney(row.calculated)}</td>
                          <td className="px-3 py-2 text-right font-mono">{fmtMoney(row.actual)}</td>
                          <td className="px-3 py-2 text-right font-mono">{fmtMoney(row.variance)}</td>
                        </tr>
                      ))}
                      {valuationTotals && (
                        <tr className="bg-stone-100 font-bold">
                          <td className="px-3 py-2">{tr('valuation.totalRow')}</td>
                          <td className="px-3 py-2 text-right font-mono">{fmtMoney(valuationTotals.opening)}</td>
                          <td className="px-3 py-2 text-right font-mono">{fmtMoney(valuationTotals.purchases)}</td>
                          <td className="px-3 py-2 text-right font-mono">{fmtMoney(valuationTotals.closing)}</td>
                          <td className="px-3 py-2 text-right font-mono">{fmtMoney(valuationTotals.calculated)}</td>
                          <td className="px-3 py-2 text-right font-mono">{fmtMoney(valuationTotals.actual)}</td>
                          <td className="px-3 py-2 text-right font-mono">{fmtMoney(valuationTotals.variance)}</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Mobile cards (375px clean) */}
                <div className="md:hidden space-y-2.5">
                  {data.valuation.rows.map(row => (
                    <div key={row.key} className="rounded-xl border border-stone-200 p-3 space-y-1.5 text-xs">
                      <div className="font-bold text-sm text-stone-900">{tr(`valuation.buckets.${row.key}`)}</div>
                      <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                        <span className="text-stone-500">{tr('valuation.openingCol')}:</span>
                        <span className="text-right font-mono">{fmtMoney(row.opening)}</span>
                        <span className="text-stone-500">{tr('valuation.purchasesCol')}:</span>
                        <span className="text-right font-mono">{fmtMoney(row.purchases)}</span>
                        <span className="text-stone-500">{tr('valuation.closingCol')}:</span>
                        <span className="text-right font-mono">{fmtMoney(row.closing)}</span>
                        <span className="text-stone-500">{tr('valuation.calcCol')}:</span>
                        <span className="text-right font-mono font-semibold">{fmtMoney(row.calculated)}</span>
                        <span className="text-stone-500">{tr('valuation.actualCol')}:</span>
                        <span className="text-right font-mono">{fmtMoney(row.actual)}</span>
                        <span className="text-stone-500">{tr('valuation.varianceCol')}:</span>
                        <span className="text-right font-mono">{fmtMoney(row.variance)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            {/* Mineral Water Economics Card */}
            <Card className="border-[#E7E2D8] bg-white">
              <CardHeader>
                <CardTitle className="text-base sm:text-lg">{tr('valuation.mwTitle')}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5 text-xs sm:text-sm">
                <div className="flex justify-between border-b border-stone-100 pb-2">
                  <span className="text-stone-600">{tr('valuation.mwOpening')}</span>
                  <span className="font-mono font-semibold">
                    {data.mineral_water.opening_qty !== null
                      ? `${tr('valuation.mwBottles', { qty: formatNumber(data.mineral_water.opening_qty) })} · ${fmtMoney(data.mineral_water.opening_value)}`
                      : tr('noData')}
                  </span>
                </div>
                <div className="flex justify-between border-b border-stone-100 pb-2">
                  <span className="text-stone-600">{tr('valuation.mwPurchased')}</span>
                  <span className="font-mono font-semibold text-right">
                    {tr('valuation.mwBottles', { qty: formatNumber(data.mineral_water.purchased_qty) })} · {formatINR(data.mineral_water.purchased_value)}
                    {data.mineral_water.avg_purchase_rate !== null && (
                      <span className="block text-[11px] font-normal text-stone-500">
                        {tr('valuation.mwRate', { rate: formatINR(data.mineral_water.avg_purchase_rate) })}
                      </span>
                    )}
                  </span>
                </div>
                <div className="flex justify-between border-b border-stone-100 pb-2">
                  <span className="text-stone-600">{tr('valuation.mwSold')}</span>
                  <span className="font-mono font-semibold text-right">
                    {data.mineral_water.sold_qty !== null
                      ? `${tr('valuation.mwBottles', { qty: formatNumber(data.mineral_water.sold_qty) })} · ${fmtMoney(data.mineral_water.sold_revenue)}`
                      : tr('noData')}
                    {data.mineral_water.avg_selling_price !== null && (
                      <span className="block text-[11px] font-normal text-stone-500">
                        {tr('valuation.mwRate', { rate: formatINR(data.mineral_water.avg_selling_price) })}
                      </span>
                    )}
                  </span>
                </div>
                <div className="flex justify-between border-b border-stone-100 pb-2">
                  <span className="text-stone-600">{tr('valuation.mwClosing')}</span>
                  <span className="font-mono font-semibold">
                    {data.mineral_water.closing_qty !== null
                      ? `${tr('valuation.mwBottles', { qty: formatNumber(data.mineral_water.closing_qty) })} · ${fmtMoney(data.mineral_water.closing_value)}`
                      : tr('noData')}
                  </span>
                </div>
                <div className="flex justify-between pt-1 font-bold text-emerald-800">
                  <span>{tr('valuation.mwGrossProfit')}</span>
                  <span className="font-mono">
                    {data.mineral_water.gross_profit !== null
                      ? `${fmtMoney(data.mineral_water.gross_profit)} (${fmtPct(data.mineral_water.margin_pct)})`
                      : tr('noData')}
                  </span>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* 4. Accounts Monthly P&L (Income & Expenditure Statement) */}
          <Card className="border-[#E7E2D8] bg-white">
            <CardHeader>
              <CardTitle className="text-base sm:text-lg">{tr('pnl.title')}</CardTitle>
              <CardDescription>{tr('pnl.subtitle')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* INCOME */}
                <div className="rounded-xl border border-stone-200 overflow-hidden">
                  <div className="bg-stone-100 px-3.5 py-2 font-bold text-sm text-stone-900">{tr('pnl.incomeHeading')}</div>
                  <div className="divide-y divide-stone-100 text-xs sm:text-sm">
                    <div className="flex justify-between px-3.5 py-2">
                      <span>{tr('pnl.grossSales')}</span>
                      <span className="font-mono">{fmtMoney(data.pnl.income.gross_sales)}</span>
                    </div>
                    <div className="flex justify-between px-3.5 py-2 text-stone-600">
                      <span>{tr('pnl.lessDiscounts')}</span>
                      <span className="font-mono">{fmtMoney(data.pnl.income.discounts)}</span>
                    </div>
                    <div className="flex justify-between px-3.5 py-2 text-stone-600">
                      <span>{tr('pnl.lessGst')}</span>
                      <span className="font-mono">{fmtMoney(data.pnl.income.gst)}</span>
                    </div>
                    <div className="flex justify-between px-3.5 py-2.5 bg-emerald-50/70 font-bold text-stone-900">
                      <span>{tr('pnl.netSales')}</span>
                      <span className="font-mono">{fmtMoney(data.pnl.income.net_sales)}</span>
                    </div>
                  </div>
                  <div className="border-t border-stone-200 bg-amber-50/70 p-3 text-xs text-amber-950">
                    <div className="font-semibold">{tr('pnl.focNoteTitle')}</div>
                    <div className="mt-0.5">
                      {tr('pnl.focNoteBody', {
                        net: fmtMoney(data.pnl.income.net_sales),
                        foc: fmtMoney(data.pnl.income.foc_billing),
                        basis: fmtMoney(data.pnl.income.food_cost_sales_basis),
                        fc: fmtMoney(data.pnl.income.food_cost_used),
                        pct: fmtPct(data.pnl.income.food_cost_pct),
                      })}
                    </div>
                  </div>
                </div>

                {/* EXPENDITURE */}
                <div className="rounded-xl border border-stone-200 overflow-hidden">
                  <div className="bg-stone-100 px-3.5 py-2 flex justify-between font-bold text-sm text-stone-900">
                    <span>{tr('pnl.expenditureHeading')}</span>
                    <span className="text-xs font-semibold text-stone-600">{tr('pnl.pctNetSales')}</span>
                  </div>
                  <div className="divide-y divide-stone-200 text-xs sm:text-sm">
                    {/* Food Cost */}
                    <div>
                      <button
                        type="button"
                        data-kbd-row="true"
                        aria-expanded={openPnlGroups.has('food_cost')}
                        onClick={() => toggleSet(setOpenPnlGroups, 'food_cost')}
                        onKeyDown={(e) => handleInteractiveRowKeyDown(e)}
                        className="w-full flex items-center justify-between px-3.5 py-2.5 font-semibold hover:bg-stone-50"
                      >
                        <span className="flex items-center gap-1.5">
                          {openPnlGroups.has('food_cost') ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          {tr('pnl.foodCostGroup')}
                        </span>
                        <span className="font-mono">
                          {formatINR(data.pnl.food_cost.calculated ?? data.pnl.food_cost.total_purchases)}{' '}
                          <span className="text-xs text-stone-500">({pctOfNet(data.pnl.food_cost.calculated ?? data.pnl.food_cost.total_purchases)})</span>
                        </span>
                      </button>
                      {openPnlGroups.has('food_cost') && (
                        <div className="bg-stone-50/60 px-6 py-2 space-y-1 text-xs text-stone-700">
                          <div className="flex justify-between"><span>{tr('pnl.openingStock')}</span><span className="font-mono">{fmtMoney(data.pnl.food_cost.opening_stock)}</span></div>
                          <div className="flex justify-between"><span>{tr('pnl.groceryPurchases')}</span><span className="font-mono">{formatINR(data.pnl.food_cost.grocery)}</span></div>
                          <div className="flex justify-between"><span>{tr('pnl.dairyPurchases')}</span><span className="font-mono">{formatINR(data.pnl.food_cost.dairy)}</span></div>
                          <div className="flex justify-between"><span>{tr('pnl.mandiPurchases')}</span><span className="font-mono">{formatINR(data.pnl.food_cost.mandi)}</span></div>
                          <div className="flex justify-between"><span>{tr('pnl.lessClosingStock')}</span><span className="font-mono">{fmtMoney(data.pnl.food_cost.closing_stock)}</span></div>
                          <div className="pt-1 text-[11px] text-stone-500">
                            {tr('pnl.actualIssuesNote', { val: fmtMoney(data.pnl.food_cost.actual_issues) })}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Beverages (COGS) — standalone row so collapsed P&L reconciles to Total Expenses */}
                    {(data.pnl.food_cost.beverages_cogs ?? data.pnl.food_cost.beverages ?? 0) > 0 && (() => {
                      const bevRow = data.valuation.rows.find(r => r.key === 'beverages');
                      const bevCost = data.pnl.food_cost.beverages_cogs ?? data.pnl.food_cost.beverages ?? 0;
                      return (
                        <div>
                          <button
                            type="button"
                            data-kbd-row="true"
                            aria-expanded={openPnlGroups.has('beverages')}
                            onClick={() => toggleSet(setOpenPnlGroups, 'beverages')}
                            onKeyDown={(e) => handleInteractiveRowKeyDown(e)}
                            className="w-full flex items-center justify-between px-3.5 py-2.5 font-semibold hover:bg-stone-50"
                          >
                            <span className="flex items-center gap-1.5">
                              {openPnlGroups.has('beverages') ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                              {tr('pnl.beveragesCogs')}
                            </span>
                            <span className="font-mono">
                              {formatINR(bevCost)} <span className="text-xs text-stone-500">({pctOfNet(bevCost)})</span>
                            </span>
                          </button>
                          {openPnlGroups.has('beverages') && (
                            <div className="bg-stone-50/60 px-6 py-2 space-y-1 text-xs text-stone-700">
                              <div className="flex justify-between"><span>{tr('pnl.openingStock')}</span><span className="font-mono">{fmtMoney(bevRow?.opening ?? null)}</span></div>
                              <div className="flex justify-between"><span>{tr('pnl.purchases')}</span><span className="font-mono">{formatINR(data.pnl.food_cost.beverages ?? bevRow?.purchases ?? 0)}</span></div>
                              <div className="flex justify-between"><span>{tr('pnl.lessClosingStock')}</span><span className="font-mono">{fmtMoney(bevRow?.closing ?? null)}</span></div>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Ice Cream (COGS) — standalone row so collapsed P&L reconciles to Total Expenses */}
                    {(data.pnl.food_cost.ice_cream_cogs ?? data.pnl.food_cost.ice_cream ?? 0) > 0 && (() => {
                      const iceRow = data.valuation.rows.find(r => r.key === 'ice_cream');
                      const iceCost = data.pnl.food_cost.ice_cream_cogs ?? data.pnl.food_cost.ice_cream ?? 0;
                      return (
                        <div>
                          <button
                            type="button"
                            data-kbd-row="true"
                            aria-expanded={openPnlGroups.has('ice_cream')}
                            onClick={() => toggleSet(setOpenPnlGroups, 'ice_cream')}
                            onKeyDown={(e) => handleInteractiveRowKeyDown(e)}
                            className="w-full flex items-center justify-between px-3.5 py-2.5 font-semibold hover:bg-stone-50"
                          >
                            <span className="flex items-center gap-1.5">
                              {openPnlGroups.has('ice_cream') ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                              {tr('pnl.iceCreamCogs')}
                            </span>
                            <span className="font-mono">
                              {formatINR(iceCost)} <span className="text-xs text-stone-500">({pctOfNet(iceCost)})</span>
                            </span>
                          </button>
                          {openPnlGroups.has('ice_cream') && (
                            <div className="bg-stone-50/60 px-6 py-2 space-y-1 text-xs text-stone-700">
                              <div className="flex justify-between"><span>{tr('pnl.openingStock')}</span><span className="font-mono">{fmtMoney(iceRow?.opening ?? null)}</span></div>
                              <div className="flex justify-between"><span>{tr('pnl.purchases')}</span><span className="font-mono">{formatINR(data.pnl.food_cost.ice_cream ?? iceRow?.purchases ?? 0)}</span></div>
                              <div className="flex justify-between"><span>{tr('pnl.lessClosingStock')}</span><span className="font-mono">{fmtMoney(iceRow?.closing ?? null)}</span></div>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {data.pnl.food_cost.total_fb_cogs !== undefined && (
                      <div className="flex items-center justify-between bg-amber-50/50 px-3.5 py-1.5 text-xs font-semibold text-stone-700">
                        <span>{tr('pnl.totalFbCogs')}</span>
                        <span className="font-mono">
                          {formatINR(data.pnl.food_cost.total_fb_cogs)} <span className="text-stone-500">({pctOfNet(data.pnl.food_cost.total_fb_cogs)})</span>
                        </span>
                      </div>
                    )}

                    {/* Fuel & Utilities */}
                    <div>
                      <button
                        type="button"
                        data-kbd-row="true"
                        aria-expanded={openPnlGroups.has('fuel_utilities')}
                        onClick={() => toggleSet(setOpenPnlGroups, 'fuel_utilities')}
                        onKeyDown={(e) => handleInteractiveRowKeyDown(e)}
                        className="w-full flex items-center justify-between px-3.5 py-2.5 font-semibold hover:bg-stone-50"
                      >
                        <span className="flex items-center gap-1.5">
                          {openPnlGroups.has('fuel_utilities') ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          {tr('pnl.fuelGroup')}
                        </span>
                        <span className="font-mono">
                          {formatINR(data.pnl.fuel_utilities.total)} <span className="text-xs text-stone-500">({pctOfNet(data.pnl.fuel_utilities.total)})</span>
                        </span>
                      </button>
                      {openPnlGroups.has('fuel_utilities') && (
                        <div className="bg-stone-50/60 px-6 py-2 space-y-1 text-xs text-stone-700">
                          <div className="flex justify-between"><span>{tr('pnl.lpg')}</span><span className="font-mono">{formatINR(data.pnl.fuel_utilities.lpg)}</span></div>
                          <div className="flex justify-between"><span>{tr('pnl.coal')}</span><span className="font-mono">{formatINR(data.pnl.fuel_utilities.coal)}</span></div>
                          {(data.pnl.fuel_utilities.diesel_purchases ?? 0) > 0 && (
                            <div className="flex justify-between"><span>{tr('pnl.dieselPurchases')}</span><span className="font-mono">{formatINR(data.pnl.fuel_utilities.diesel_purchases ?? 0)}</span></div>
                          )}
                          {(data.pnl.fuel_utilities.petrol ?? 0) > 0 && (
                            <div className="flex justify-between"><span>{tr('pnl.petrol')}</span><span className="font-mono">{formatINR(data.pnl.fuel_utilities.petrol ?? 0)}</span></div>
                          )}
                          <div className="flex justify-between"><span>{tr('pnl.diesel')}</span><span className="font-mono">{fmtMoney(data.pnl.fuel_utilities.diesel)}</span></div>
                          <div className="flex justify-between"><span>{tr('pnl.electricity')}</span><span className="font-mono">{fmtMoney(data.pnl.fuel_utilities.electricity)}</span></div>
                        </div>
                      )}
                    </div>

                    {/* Housekeeping */}
                    <div>
                      <button
                        type="button"
                        data-kbd-row="true"
                        aria-expanded={openPnlGroups.has('housekeeping')}
                        onClick={() => toggleSet(setOpenPnlGroups, 'housekeeping')}
                        onKeyDown={(e) => handleInteractiveRowKeyDown(e)}
                        className="w-full flex items-center justify-between px-3.5 py-2.5 font-semibold hover:bg-stone-50"
                      >
                        <span className="flex items-center gap-1.5">
                          {openPnlGroups.has('housekeeping') ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          {tr('pnl.housekeepingGroup')}
                        </span>
                        <span className="font-mono">
                          {fmtMoney(data.pnl.housekeeping.net_expense ?? data.pnl.housekeeping.purchases)}
                        </span>
                      </button>
                      {openPnlGroups.has('housekeeping') && (
                        <div className="bg-stone-50/60 px-6 py-2 space-y-1 text-xs text-stone-700">
                          <div className="flex justify-between"><span>{tr('pnl.openingStock')}</span><span className="font-mono">{fmtMoney(data.pnl.housekeeping.opening_stock)}</span></div>
                          <div className="flex justify-between"><span>{tr('pnl.purchases')}</span><span className="font-mono">{formatINR(data.pnl.housekeeping.purchases)}</span></div>
                          <div className="flex justify-between"><span>{tr('pnl.lessClosingStock')}</span><span className="font-mono">{fmtMoney(data.pnl.housekeeping.closing_stock)}</span></div>
                        </div>
                      )}
                    </div>

                    {/* Salary & Staff */}
                    <div>
                      <button
                        type="button"
                        data-kbd-row="true"
                        aria-expanded={openPnlGroups.has('salary_staff')}
                        onClick={() => toggleSet(setOpenPnlGroups, 'salary_staff')}
                        onKeyDown={(e) => handleInteractiveRowKeyDown(e)}
                        className="w-full flex items-center justify-between px-3.5 py-2.5 font-semibold hover:bg-stone-50"
                      >
                        <span className="flex items-center gap-1.5">
                          {openPnlGroups.has('salary_staff') ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          {tr('pnl.salaryGroup')}
                        </span>
                        <span className="font-mono">
                          {fmtMoney(data.pnl.salary_staff.monthly_salaries)} <span className="text-xs text-stone-500">({pctOfNet(data.pnl.salary_staff.monthly_salaries)})</span>
                        </span>
                      </button>
                      {openPnlGroups.has('salary_staff') && (
                        <div className="bg-stone-50/60 px-6 py-2 space-y-1 text-xs text-stone-700">
                          <div className="flex justify-between">
                            <span>{tr('pnl.monthlySalaries', { count: data.pnl.salary_staff.employee_count })}</span>
                            <span className="font-mono">{fmtMoney(data.pnl.salary_staff.monthly_salaries)}</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Commissions */}
                    <div>
                      <button
                        type="button"
                        data-kbd-row="true"
                        aria-expanded={openPnlGroups.has('commissions')}
                        onClick={() => toggleSet(setOpenPnlGroups, 'commissions')}
                        onKeyDown={(e) => handleInteractiveRowKeyDown(e)}
                        className="w-full flex items-center justify-between px-3.5 py-2.5 font-semibold hover:bg-stone-50"
                      >
                        <span className="flex items-center gap-1.5">
                          {openPnlGroups.has('commissions') ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          {tr('pnl.commissionsGroup')}
                        </span>
                        <span className="font-mono">
                          {formatINR(data.pnl.commissions.total)} <span className="text-xs text-stone-500">({pctOfNet(data.pnl.commissions.total)})</span>
                        </span>
                      </button>
                      {openPnlGroups.has('commissions') && (
                        <div className="bg-stone-50/60 px-6 py-2 space-y-1 text-xs text-stone-700">
                          <div className="flex justify-between">
                            <span>{tr('pnl.driverComm', { count: data.pnl.commissions.driver_visits })}</span>
                            <span className="font-mono">{formatINR(data.pnl.commissions.driver_commission)}</span>
                          </div>
                          <div className="flex justify-between">
                            <span>{tr('pnl.lanchoComm', { pct: data.pnl.commissions.lancho_pct })}</span>
                            <span className="font-mono">{formatINR(data.pnl.commissions.lancho_commission)}</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Other Operating & Fixed Expenses */}
                    <div>
                      <button
                        type="button"
                        data-kbd-row="true"
                        aria-expanded={openPnlGroups.has('other_expenses')}
                        onClick={() => toggleSet(setOpenPnlGroups, 'other_expenses')}
                        onKeyDown={(e) => handleInteractiveRowKeyDown(e)}
                        className="w-full flex items-center justify-between px-3.5 py-2.5 font-semibold hover:bg-stone-50"
                      >
                        <span className="flex items-center gap-1.5">
                          {openPnlGroups.has('other_expenses') ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          {tr('pnl.otherExpensesGroup')}
                        </span>
                        <span className="font-mono">
                          {formatINR(
                            data.pnl.other_expenses.other_purchases +
                            (data.pnl.other_expenses.packaging_disposables ?? 0) +
                            (data.pnl.other_expenses.decor_events ?? 0) +
                            (data.pnl.other_expenses.administrative ?? 0) +
                            (data.pnl.other_expenses.camel ?? 0) +
                            data.pnl.other_expenses.expenses_total
                          )}
                        </span>
                      </button>
                      {openPnlGroups.has('other_expenses') && (
                        <div className="bg-stone-50/60 px-6 py-2 space-y-1 text-xs text-stone-700">
                          {data.pnl.other_expenses.packaging_disposables ? (
                            <div className="flex justify-between"><span>{tr('purchases.cats.packaging_disposables')}</span><span className="font-mono">{formatINR(data.pnl.other_expenses.packaging_disposables)}</span></div>
                          ) : null}
                          {data.pnl.other_expenses.decor_events ? (
                            <div className="flex justify-between"><span>{tr('purchases.cats.decor_events')}</span><span className="font-mono">{formatINR(data.pnl.other_expenses.decor_events)}</span></div>
                          ) : null}
                          {data.pnl.other_expenses.administrative ? (
                            <div className="flex justify-between"><span>{tr('purchases.cats.administrative')}</span><span className="font-mono">{formatINR(data.pnl.other_expenses.administrative)}</span></div>
                          ) : null}
                          {data.pnl.other_expenses.camel ? (
                            <div className="flex justify-between"><span>{tr('purchases.cats.camel')}</span><span className="font-mono">{formatINR(data.pnl.other_expenses.camel)}</span></div>
                          ) : null}
                          <div className="flex justify-between">
                            <span>{tr('pnl.otherPurchases')}</span>
                            <span className="font-mono">{formatINR(data.pnl.other_expenses.other_purchases)}</span>
                          </div>
                          {data.pnl.other_expenses.categories.length === 0 ? (
                            <div className="text-stone-400 italic">{tr('pnl.noExpenses')}</div>
                          ) : (
                            data.pnl.other_expenses.categories.map(ec => (
                              <div key={ec.name} className="flex justify-between">
                                <span>{getLocalizedMasterName(ec, locale)}</span>
                                <span className="font-mono">{formatINR(ec.amount)}</span>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    {/* Totals */}
                    <div className="flex justify-between px-3.5 py-2.5 bg-stone-100 font-bold text-stone-900">
                      <span>{tr('pnl.totalExpenses')}</span>
                      <span className="font-mono">
                        {fmtMoney(data.pnl.total_expenses)} <span className="text-xs text-stone-500">({pctOfNet(data.pnl.total_expenses)})</span>
                      </span>
                    </div>
                    <div className={`flex justify-between px-3.5 py-3 font-bold ${(data.pnl.net_profit ?? 0) < 0 ? 'bg-rose-50 text-rose-800' : 'bg-emerald-50 text-emerald-800'}`}>
                      <span>{tr('pnl.netProfit')}</span>
                      <span className="font-mono">
                        {fmtMoney(data.pnl.net_profit)} <span className="text-xs">({pctOfNet(data.pnl.net_profit)})</span>
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* 5A. Weekly -> Daily Breakdown */}
          <Card className="border-[#E7E2D8] bg-white">
            <CardHeader>
              <CardTitle className="text-base sm:text-lg">{tr('weekly.title')}</CardTitle>
              <CardDescription>{tr('weekly.subtitle')}</CardDescription>
              <div className="flex flex-wrap gap-2 pt-2">
                {(['food', 'housekeeping', 'fuel', 'fixed'] as const).map(g => {
                  const active = visibleWeekGroups.has(g);
                  const labelKey =
                    g === 'food' ? 'groupFood' : g === 'housekeeping' ? 'groupHousekeeping' : g === 'fuel' ? 'groupFuel' : 'groupFixed';
                  return (
                    <button
                      key={g}
                      type="button"
                      onClick={() => toggleSet(setVisibleWeekGroups, g)}
                      className={`rounded-full px-3 py-1 text-xs font-semibold border transition-colors ${
                        active ? 'bg-[#6B162E] text-white border-[#6B162E]' : 'bg-white text-stone-600 border-stone-300 hover:bg-stone-50'
                      }`}
                    >
                      {tr(`weekly.${labelKey}`)}
                    </button>
                  );
                })}
              </div>
            </CardHeader>
            <CardContent>
              {/* Desktop Weekly Table */}
              <div className="hidden md:block overflow-x-auto rounded-xl border border-stone-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-stone-50 text-stone-600 border-b border-stone-200">
                    <tr>
                      <th className="px-3 py-2 font-semibold">{tr('weekly.dateCol')}</th>
                      <th className="px-3 py-2 font-semibold text-right">{tr('weekly.salesCol')}</th>
                      <th className="px-3 py-2 font-semibold text-right">{tr('weekly.paxCol')}</th>
                      <th className="px-3 py-2 font-semibold text-right">{tr('weekly.apcCol')}</th>
                      {visibleWeekGroups.has('food') && (
                        <>
                          <th className="px-2 py-2 font-semibold text-right">{tr('weekly.grocery')}</th>
                          <th className="px-2 py-2 font-semibold text-right">{tr('weekly.dairy')}</th>
                          <th className="px-2 py-2 font-semibold text-right">{tr('weekly.mandi')}</th>
                          <th className="px-2 py-2 font-semibold text-right">{tr('weekly.other')}</th>
                        </>
                      )}
                      {visibleWeekGroups.has('housekeeping') && (
                        <th className="px-2 py-2 font-semibold text-right">{tr('weekly.groupHousekeeping')}</th>
                      )}
                      {visibleWeekGroups.has('fuel') && (
                        <>
                          <th className="px-2 py-2 font-semibold text-right">{tr('weekly.lpg')}</th>
                          <th className="px-2 py-2 font-semibold text-right">{tr('weekly.coal')}</th>
                          <th className="px-2 py-2 font-semibold text-right">{tr('weekly.water')}</th>
                        </>
                      )}
                      {visibleWeekGroups.has('fixed') && (
                        <th className="px-2 py-2 font-semibold text-right">{tr('weekly.expenses')}</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {data.weeks.map(wk => {
                      const isOpen = openWeeks.has(wk.week);
                      return (
                        <React.Fragment key={wk.week}>
                          <tr
                            data-kbd-row="true"
                            tabIndex={0}
                            aria-expanded={isOpen}
                            onClick={() => toggleSet(setOpenWeeks, wk.week)}
                            onKeyDown={(e) => handleInteractiveRowKeyDown(e, () => toggleSet(setOpenWeeks, wk.week))}
                            className="bg-stone-50/70 hover:bg-stone-100/80 cursor-pointer font-semibold"
                          >
                            <td className="px-3 py-2 flex items-center gap-1.5 whitespace-nowrap">
                              {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                              {tr('weekly.weekLabel', { week: wk.week })}
                              <span className="font-normal text-stone-500">
                                ({formatDisplayDate(wk.start_date, 'short')} – {formatDisplayDate(wk.end_date, 'short')})
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right font-mono">{formatINR(wk.net_sales)}</td>
                            <td className="px-3 py-2 text-right font-mono">{formatNumber(wk.pax)}</td>
                            <td className="px-3 py-2 text-right font-mono">{fmtMoney(wk.apc)}</td>
                            {visibleWeekGroups.has('food') && (
                              <>
                                <td className="px-2 py-2 text-right font-mono">{formatINR(wk.grocery)}</td>
                                <td className="px-2 py-2 text-right font-mono">{formatINR(wk.dairy)}</td>
                                <td className="px-2 py-2 text-right font-mono">{formatINR(wk.mandi)}</td>
                                <td className="px-2 py-2 text-right font-mono">{formatINR(wk.other_pur)}</td>
                              </>
                            )}
                            {visibleWeekGroups.has('housekeeping') && <td className="px-2 py-2 text-right font-mono">{formatINR(wk.housekeeping)}</td>}
                            {visibleWeekGroups.has('fuel') && (
                              <>
                                <td className="px-2 py-2 text-right font-mono">{formatINR(wk.lpg)}</td>
                                <td className="px-2 py-2 text-right font-mono">{formatINR(wk.coal)}</td>
                                <td className="px-2 py-2 text-right font-mono">{formatINR(wk.water)}</td>
                              </>
                            )}
                            {visibleWeekGroups.has('fixed') && <td className="px-2 py-2 text-right font-mono">{formatINR(wk.fixed_other)}</td>}
                          </tr>
                          {isOpen &&
                            wk.days.map(d => (
                              <tr key={d.date} className="hover:bg-stone-50">
                                <td className="px-3 py-1.5 pl-8 text-stone-600 whitespace-nowrap">{formatDisplayDate(d.date, 'short')}</td>
                                <td className="px-3 py-1.5 text-right font-mono">{formatINR(d.net_sales)}</td>
                                <td className="px-3 py-1.5 text-right font-mono">{formatNumber(d.pax)}</td>
                                <td className="px-3 py-1.5 text-right font-mono">{fmtMoney(d.apc)}</td>
                                {visibleWeekGroups.has('food') && (
                                  <>
                                    <td className="px-2 py-1.5 text-right font-mono">{formatINR(d.grocery)}</td>
                                    <td className="px-2 py-1.5 text-right font-mono">{formatINR(d.dairy)}</td>
                                    <td className="px-2 py-1.5 text-right font-mono">{formatINR(d.mandi)}</td>
                                    <td className="px-2 py-1.5 text-right font-mono">{formatINR(d.other_pur)}</td>
                                  </>
                                )}
                                {visibleWeekGroups.has('housekeeping') && <td className="px-2 py-1.5 text-right font-mono">{formatINR(d.housekeeping)}</td>}
                                {visibleWeekGroups.has('fuel') && (
                                  <>
                                    <td className="px-2 py-1.5 text-right font-mono">{formatINR(d.lpg)}</td>
                                    <td className="px-2 py-1.5 text-right font-mono">{formatINR(d.coal)}</td>
                                    <td className="px-2 py-1.5 text-right font-mono">{formatINR(d.water)}</td>
                                  </>
                                )}
                                {visibleWeekGroups.has('fixed') && <td className="px-2 py-1.5 text-right font-mono">{formatINR(d.fixed_other)}</td>}
                              </tr>
                            ))}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Week -> Day Cards (375px clean) */}
              <div className="md:hidden space-y-2.5">
                {data.weeks.map(wk => {
                  const isOpen = openWeeks.has(wk.week);
                  return (
                    <div key={wk.week} className="rounded-xl border border-stone-200 overflow-hidden">
                      <button
                        type="button"
                        data-kbd-row="true"
                        aria-expanded={isOpen}
                        onClick={() => toggleSet(setOpenWeeks, wk.week)}
                        onKeyDown={(e) => handleInteractiveRowKeyDown(e)}
                        className="w-full flex items-center justify-between bg-stone-50 px-3 py-2.5 text-left text-xs font-semibold"
                      >
                        <span className="flex items-center gap-1.5">
                          {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          {tr('weekly.weekLabel', { week: wk.week })}
                        </span>
                        <span className="font-mono">
                          {formatINR(wk.net_sales)} · {formatNumber(wk.pax)} PAX
                        </span>
                      </button>
                      {isOpen && (
                        <div className="divide-y divide-stone-100 bg-white">
                          {wk.days.map(d => (
                            <div key={d.date} className="px-3 py-2 text-xs flex items-center justify-between gap-2">
                              <div>
                                <div className="font-medium text-stone-900">{formatDisplayDate(d.date, 'short')}</div>
                                <div className="text-[11px] text-stone-500">
                                  {formatNumber(d.pax)} PAX · APC {fmtMoney(d.apc)}
                                </div>
                              </div>
                              <div className="text-right font-mono">
                                <div className="font-semibold text-stone-900">{formatINR(d.net_sales)}</div>
                                <div className="text-[11px] text-stone-500">
                                  {formatINR(d.grocery + d.dairy + d.mandi + d.housekeeping + d.lpg + d.coal + d.water + d.other_pur)}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          {/* 5B. Item-Wise Consumption & Cost / PAX Control (Collapsed by Default) */}
          <Card className="border-[#E7E2D8] bg-white">
            <CardHeader>
              <button
                type="button"
                aria-expanded={showItemControl}
                onClick={() => setShowItemControl(v => !v)}
                className="w-full flex items-center justify-between text-left"
              >
                <div>
                  <CardTitle className="text-base sm:text-lg flex items-center gap-2">
                    {showItemControl ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    {tr('itemControl.title')}
                  </CardTitle>
                  <CardDescription>{tr('itemControl.subtitle')}</CardDescription>
                </div>
              </button>
            </CardHeader>
            {showItemControl && (
              <CardContent className="space-y-3">
                {data.item_consumption.length === 0 ? (
                  <p className="text-sm text-stone-500">{tr('itemControl.empty')}</p>
                ) : (
                  <>
                    <div className="relative">
                      <Search className="h-4 w-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="search"
                        role="searchbox"
                        name="yatra-filter-query"
                        inputMode="search"
                        enterKeyHint="search"
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        data-lpignore="true"
                        data-1p-ignore="true"
                        data-bwignore="true"
                        data-form-type="other"
                        value={itemSearch}
                        onChange={e => setItemSearch(e.target.value)}
                        placeholder={tr('itemControl.searchPlaceholder')}
                        className="w-full rounded-xl border border-stone-300 pl-9 pr-3 py-2 text-sm"
                      />
                    </div>
                    {filteredItemConsumption.map(cat => (
                      <div key={cat.category} className="rounded-xl border border-stone-200 overflow-hidden">
                        <div className="bg-stone-50 px-3.5 py-2 flex justify-between text-xs sm:text-sm font-bold text-stone-900">
                          <span>{getLocalizedMasterName({ name: cat.category, name_hi: cat.category_hi }, locale)}</span>
                          <span className="font-mono">{formatINR(cat.total_value)}</span>
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-white text-stone-500 border-b border-stone-100">
                              <tr>
                                <th className="px-3 py-1.5 font-medium">{tr('itemControl.itemCol')}</th>
                                <th className="px-3 py-1.5 font-medium text-right">{tr('itemControl.qtyCol')}</th>
                                <th className="px-3 py-1.5 font-medium text-right">{tr('itemControl.valCol')}</th>
                                <th className="px-3 py-1.5 font-medium text-right hidden sm:table-cell">{tr('itemControl.qtyPaxCol')}</th>
                                <th className="px-3 py-1.5 font-medium text-right hidden sm:table-cell">{tr('itemControl.costPaxCol')}</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-stone-100">
                              {cat.items.map(it => (
                                <tr key={it.item_id}>
                                  <td className="px-3 py-1.5 text-stone-800">{getLocalizedMasterName(it, locale)}</td>
                                  <td className="px-3 py-1.5 text-right font-mono">{formatSmartQty(it.qty, it.unit, locale)}</td>
                                  <td className="px-3 py-1.5 text-right font-mono font-semibold">{formatINR(it.value)}</td>
                                  <td className="px-3 py-1.5 text-right font-mono hidden sm:table-cell">
                                    {it.avg_qty_per_pax !== null ? formatSmartQty(it.avg_qty_per_pax, it.unit, locale) : tr('noData')}
                                  </td>
                                  <td className="px-3 py-1.5 text-right font-mono hidden sm:table-cell">
                                    {fmtMoney(it.avg_cost_per_pax)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </CardContent>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
