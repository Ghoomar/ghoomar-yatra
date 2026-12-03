'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { Button } from '@/components/ui/Button';
import { DatePicker } from '@/components/ui/DatePicker';
import { createClient } from '@/lib/supabase/client';
import { getTodayBusinessDate, getYesterdayBusinessDate, formatINR } from '@/lib/utils';
import { 
  calculateDailyProfitability, 
  calculateBreakEvenPacing, 
  calculateDinerPacing,
  fetchMTDFinancialSummary 
} from '@/lib/finance-engine';
import { isDineInOrder } from '@/lib/sales/business-units';
import { OperatingMetrics } from '@/components/marketing/OperatingMetrics';
import type { OperatingMetrics as OperatingData } from '@/lib/marketing/domain';
import { KPICards } from '@/components/dashboard/KPICards';
import { TargetPacing } from '@/components/dashboard/TargetPacing';
import { MonthlyPosition } from '@/components/dashboard/MonthlyPosition';
import { ActionRequiredFlags, ActionFlag } from '@/components/dashboard/ActionRequiredFlags';
import { BusinessHealth } from '@/components/dashboard/BusinessHealth';
import { SalesOutlookCard } from '@/components/dashboard/SalesOutlookCard';
import { LayoutDashboard, RefreshCw } from 'lucide-react';
import { MTDFinancialSummary } from '@/lib/types/database';
import { getMonthDateRange } from '@/lib/utils';
import { useI18n } from '@/lib/i18n/context';

export default function DashboardPage() {
  const { t, locale } = useI18n();
  const supabase = createClient();
  const [operatingData, setOperatingData] = useState<OperatingData | null>(null);
  const todayIST = useMemo(() => getTodayBusinessDate(), []);
  const yesterdayIST = useMemo(() => getYesterdayBusinessDate(), []);
  const [businessDate, setBusinessDate] = useState(todayIST);
  const [loading, setLoading] = useState(true);

  // Raw Query States
  const [salesSummary, setSalesSummary] = useState<any>(null);
  const [targetProgress, setTargetProgress] = useState<any>(null);
  const [financialSummary, setFinancialSummary] = useState<any>(null);
  const [lowStockItems, setLowStockItems] = useState<any[]>([]);
  const [activeStaffCount, setActiveStaffCount] = useState<number>(0);
  const [absentStaffCount, setAbsentStaffCount] = useState<number>(0);

  // Hardened Dynamic Financial States
  const [mtdSummary, setMtdSummary] = useState<MTDFinancialSummary | null>(null);
  const [monthlySalaries, setMonthlySalaries] = useState<number>(0);
  const [otherFixedCosts, setOtherFixedCosts] = useState<number>(0);
  const [planningBreakEven, setPlanningBreakEven] = useState<number>(3000000);
  const [healthBufferPercent, setHealthBufferPercent] = useState<number>(10);
  const [rentRate, setRentRate] = useState<number>(0.10);
  const [investorRate, setInvestorRate] = useState<number>(0.08);
  const [operationalUtilitiesCost, setOperationalUtilitiesCost] = useState({
    electricityCost: 0,
    generatorDieselCost: 0,
    commercialLpgCost: 0,
  });

  const loadDashboardData = async () => {
    setLoading(true);
    try {
      // 1. Fetch sales summary, sales orders (for authentic dine-in calculations), targets, and financial summary in parallel
      const [{ data: salesData }, { data: targetData }, { data: finData }] = await Promise.all([
        supabase.from('daily_sales_summary').select('*').eq('business_date', businessDate).maybeSingle(),
        supabase.from('daily_target_progress').select('*').eq('business_date', businessDate).maybeSingle(),
        supabase.from('daily_financial_summary').select('*').eq('business_date', businessDate).maybeSingle(),
      ]);
      setSalesSummary(salesData || null);
      setTargetProgress(targetData || null);
      setFinancialSummary(finData || null);

      const {data: operating, error: operatingError} = await supabase.rpc('operating_metrics', {p_from: businessDate, p_to: businessDate});
      setOperatingData(operatingError ? null : operating);

      // 5. Fetch low stock items from inventory_current_position view
      const { data: items } = await supabase
        .from('inventory_current_position')
        .select('name, current_quantity, minimum_stock, unit_symbol');
      const low = (items || []).filter((i) => Number(i.current_quantity) <= Number(i.minimum_stock) && Number(i.minimum_stock) > 0);
      setLowStockItems(low);

      // 6. Fetch attendance for date and active non-exempt employee salaries
      const [{ data: activeEmps }, { data: attRecords }] = await Promise.all([
        supabase
          .from('employees')
          .select('id, monthly_salary')
          .eq('employment_status', 'Active')
          .eq('is_attendance_exempt', false)
          .eq('is_contractor_aggregate', false),
        supabase
          .from('attendance')
          .select('status, employee:employees!inner(is_attendance_exempt, is_contractor_aggregate)')
          .eq('business_date', businessDate)
          .eq('employee.is_attendance_exempt', false)
          .eq('employee.is_contractor_aggregate', false),
      ]);

      const activeList = activeEmps || [];
      setActiveStaffCount(activeList.length);
      const totalSal = activeList.reduce((acc: number, emp: any) => acc + (Number(emp.monthly_salary) || 0), 0);
      setMonthlySalaries(totalSal);
      setAbsentStaffCount((attRecords || []).filter((a) => a.status === 'Absent').length);

      // 7. Authoritative MTD Financial RPC, Fixed Cost Rules, Proportional Daily Electricity Allocation & Fuel
      const [mtdRes, { data: costRules }, { data: bepTarget }, { data: bufferTarget }, { data: elecAlloc }, { data: fuelMovs }] = await Promise.all([
        fetchMTDFinancialSummary(supabase, businessDate),
        supabase.from('financial_cost_rules').select('*').eq('is_active', true),
        supabase.from('financial_targets').select('target_value').eq('target_type', 'monthly_break_even').eq('is_active', true).maybeSingle(),
        supabase.from('financial_targets').select('target_value').eq('target_type', 'break_even_health_buffer_percent').eq('is_active', true).maybeSingle(),
        supabase.from('daily_electricity_allocations').select('*').eq('business_date', businessDate).maybeSingle(),
        supabase.from('stock_movements').select('purpose, movement_type, total_value')
          .eq('business_date', businessDate)
          .in('purpose', ['Generator Fuel', 'Kitchen Gas']),
      ]);

      setMtdSummary(mtdRes);
      if (bufferTarget?.target_value) {
        setHealthBufferPercent(Number(bufferTarget.target_value) || 10);
      }

      let elecRate = 10.00;
      if (costRules && costRules.length > 0) {
        const fixedRules = costRules.filter((r) => r.cost_classification === 'Fixed');
        const fixedSum = fixedRules.reduce((sum, r) => sum + (Number(r.amount_or_rate) || 0), 0);
        setOtherFixedCosts(fixedSum);

        const rentRule = costRules.find((r) => r.category === 'Rent' && r.calculation_method === 'percentage_of_revenue');
        if (rentRule && rentRule.amount_or_rate != null) setRentRate(Number(rentRule.amount_or_rate));

        const investorRule = costRules.find((r) => r.category === 'Finance' && r.calculation_method === 'percentage_of_revenue');
        if (investorRule && investorRule.amount_or_rate != null) setInvestorRate(Number(investorRule.amount_or_rate));

        const elecCostRule = costRules.find((r) => r.category === 'Utilities' && r.calculation_method === 'meter_based');
        if (elecCostRule && elecCostRule.amount_or_rate != null) elecRate = Number(elecCostRule.amount_or_rate);
      } else {
        setOtherFixedCosts(0);
      }

      // Calculate Operational Utilities (Electricity, Diesel, LPG)
      const totalKvah = Number(elecAlloc?.daily_kvah) || 0;
      const totalElec = elecAlloc?.operational_cost != null
        ? Number(elecAlloc.operational_cost)
        : totalKvah * elecRate;
      const dieselVal = (fuelMovs || [])
        .filter((m: any) => m.purpose === 'Generator Fuel' && m.movement_type === 'consumption')
        .reduce((s: number, m: any) => s + (Number(m.total_value) || 0), 0);
      const lpgVal = (fuelMovs || [])
        .filter((m: any) => m.purpose === 'Kitchen Gas' && m.movement_type === 'consumption')
        .reduce((s: number, m: any) => s + (Number(m.total_value) || 0), 0);

      setOperationalUtilitiesCost({
        electricityCost: totalElec,
        generatorDieselCost: dieselVal,
        commercialLpgCost: lpgVal,
      });

      if (bepTarget?.target_value) {
        setPlanningBreakEven(Number(bepTarget.target_value) || 3000000);
      }
    } catch (err: any) {
      console.error('Error loading dashboard:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDashboardData();
  }, [businessDate]);

  // Derived Calculations
  // 1. Consolidated Net Sales across all channels (Petpooja POS settled)
  const revenue = Number(salesSummary?.net_sales) || 0;
  const isSalesReported = Boolean(salesSummary?.is_reported);
  const revenueUpdatedAt = salesSummary?.last_updated_at;

  const restaurantApc = Number(operatingData?.spend_per_cover) || 0;

  // 4. Target Pacing (Restaurant APC and Diners Needed)
  const dailyTarget = Number(targetProgress?.daily_target) || 100000;
  const { 
    actualSpendPerDiner, 
    remainingRevenue, 
    requiredDinersAtTargetSpend, 
    requiredDinersAtCurrentSpend, 
    achievementPercent 
  } = calculateDinerPacing(revenue, restaurantApc, dailyTarget);

  const { daysInMonth, daysElapsed } = getMonthDateRange(businessDate);
  const actualSalariesPool = monthlySalaries;

  const profitResult = calculateDailyProfitability({
    businessDate,
    isReported: isSalesReported,
    grossSales: Number(salesSummary?.gross_sales) || 0,
    discounts: Number(salesSummary?.discounts) || 0,
    netSales: revenue,
    paymentCommissions: Number(salesSummary?.total_payment_commissions) || 0,
    customerFoodConsumption: Number(financialSummary?.customer_food_consumption) || 0,
    staffFoodConsumption: Number(financialSummary?.staff_food_consumption) || 0,
    wastageCost: Number(financialSummary?.wastage_cost) || 0,
    variableExpenses: Number(financialSummary?.variable_expenses) || 0,
    operationalUtilities: operationalUtilitiesCost,
    revenueLinkedRates: { rentPercent: rentRate, investorSharePercent: investorRate },
    monthlyFixedAllocations: { 
      totalMonthlySalaries: actualSalariesPool, 
      otherMonthlyFixedCosts: otherFixedCosts, 
      daysInMonth 
    },
  });

  const mtdNetSales = mtdSummary ? mtdSummary.mtd_net_sales : (isSalesReported ? revenue : 0);
  const mtdContribution = mtdSummary && mtdSummary.mtd_gross_operating_surplus > 0 
    ? mtdSummary.mtd_gross_operating_surplus 
    : mtdNetSales * 0.45;

  const breakEven = calculateBreakEvenPacing({
    mtdRevenue: mtdNetSales,
    daysElapsed: mtdSummary?.days_elapsed || daysElapsed,
    daysInMonth: mtdSummary?.days_in_month || daysInMonth,
    daysReported: mtdSummary?.days_reported,
    healthBufferPercent: healthBufferPercent,
    totalMonthlyFixedCosts: actualSalariesPool + otherFixedCosts,
    mtdContributionMargin: mtdContribution,
  });

  // Action Required Flags
  const flags: ActionFlag[] = [];
  if (lowStockItems.length > 0) {
    const itemNames = lowStockItems.slice(0, 3).map((i) => i.name).join(', ');
    flags.push({
      id: 'low_stock',
      severity: 'critical',
      title: t('dashboard.actionFlags.lowStockTitle', { count: lowStockItems.length }),
      description: t('dashboard.actionFlags.lowStockDesc', { items: itemNames }),
      linkText: t('dashboard.actionFlags.openCatalog'),
      href: '/inventory',
    });
  }
  if (!isSalesReported) {
    flags.push({
      id: 'missing_sales',
      severity: 'warning',
      title: t('dashboard.actionFlags.salesPendingTitle'),
      description: t('dashboard.actionFlags.salesPendingDesc', { date: businessDate }),
      linkText: t('dashboard.actionFlags.uploadSales'),
      href: '/finance/sales',
    });
  }
  if (absentStaffCount > 2) {
    flags.push({
      id: 'absent_staff',
      severity: 'warning',
      title: t('dashboard.actionFlags.absentStaffTitle', { count: absentStaffCount }),
      description: t('dashboard.actionFlags.absentStaffDesc'),
      linkText: t('dashboard.actionFlags.checkMuster'),
      href: '/people/attendance',
    });
  }

  return (
    <div className="space-y-6 max-w-full overflow-hidden">
      {/* Top Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-stone-900 flex items-center gap-2">
            <LayoutDashboard className="h-6 w-6 text-stone-800" />
            {t('dashboard.centralTitle')}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {/* Quick Date Preset Pills */}
          <div className="inline-flex rounded-lg bg-stone-100 p-0.5 border border-stone-200 text-xs">
            <button
              type="button"
              data-testid="dashboard-preset-today"
              onClick={() => setBusinessDate(todayIST)}
              className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${
                businessDate === todayIST
                  ? 'bg-white text-stone-900 shadow-2xs font-bold'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              {t('common.labels.today')}
            </button>
            <button
              type="button"
              data-testid="dashboard-preset-yesterday"
              onClick={() => setBusinessDate(yesterdayIST)}
              className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${
                businessDate === yesterdayIST
                  ? 'bg-white text-stone-900 shadow-2xs font-bold'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              {t('common.labels.yesterday')}
            </button>
          </div>

          <div className="flex items-center gap-1.5 bg-white border border-stone-200 rounded-lg px-2.5 py-1 shadow-2xs text-xs font-medium">
            <span className="text-stone-500">{t('dashboard.dateLabel')}</span>
            <DatePicker
              value={businessDate}
              onChange={(val) => setBusinessDate(val)}
              clearable={false}
              triggerClassName="border-0 shadow-none bg-transparent p-0 font-semibold text-stone-900"
            />
          </div>
          <Button variant="outline" size="sm" onClick={loadDashboardData} disabled={loading} title={t('dashboard.refreshTitle')}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {/* 8 KPI Cards with Last Updated Timestamps */}
      <KPICards
        revenue={revenue}
        revenueUpdatedAt={revenueUpdatedAt}
        isSalesReported={isSalesReported}
        dailyTarget={dailyTarget}
        achievementPercent={achievementPercent}
        estimatedNetProfit={profitResult.estimatedNetProfit}
        profitMarginPercent={profitResult.netProfitMarginPercent}
        breakEvenPacingStatus={breakEven.status}
        projectedMonthEndRevenue={breakEven.projectedMonthEndRevenue}
        calculatedBreakEven={breakEven.calculatedBreakEven}
      />

      {/* Compact Sales Outlook & Dual-Track Pace */}
      <SalesOutlookCard businessDate={businessDate} />

      <OperatingMetrics from={businessDate} to={businessDate} />

      {/* Row 2: Target Pacing and Monthly Performance */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <TargetPacing
          dailyTarget={dailyTarget}
          revenueAchieved={revenue}
          remainingRevenue={remainingRevenue}
          actualSpendPerDiner={restaurantApc}
          requiredDinersRemaining={requiredDinersAtCurrentSpend > 0 ? requiredDinersAtCurrentSpend : requiredDinersAtTargetSpend}
          achievementPercent={achievementPercent}
        />

        <MonthlyPosition
          calculatedBreakEven={breakEven.calculatedBreakEven}
          mtdRevenue={breakEven.mtdRevenue}
          daysElapsed={breakEven.daysElapsed}
          daysInMonth={mtdSummary?.days_in_month || daysInMonth}
          daysReported={mtdSummary?.days_reported}
          averageDailyRevenue={breakEven.averageDailyRevenue}
          requiredDailyRevenue={breakEven.requiredDailyRevenue}
          projectedMonthEndRevenue={breakEven.projectedMonthEndRevenue}
          breakEvenProgressPercent={breakEven.breakEvenProgressPercent}
          status={breakEven.status}
        />
      </div>

      {/* Row 3: Action Required Deck and Business Health */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <ActionRequiredFlags flags={flags} />
        <BusinessHealth
          salesHealth={isSalesReported ? 'Healthy' : 'Pending'}
          inventoryHealth={lowStockItems.length > 0 ? 'Warning' : 'Healthy'}
          attendanceHealth={absentStaffCount > 3 ? 'Warning' : 'Healthy'}
          cashHealth="Healthy"
          profitabilityHealth={breakEven.status}
        />
      </div>
    </div>
  );
}
