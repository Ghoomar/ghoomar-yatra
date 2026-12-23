'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { formatINR, getTodayBusinessDate } from '@/lib/utils';
import { useI18n } from '@/lib/i18n/context';
import { RefreshCw, Search, AlertCircle, CalendarRange, ChevronDown, ChevronUp } from 'lucide-react';
import { handleInteractiveRowKeyDown } from '@/hooks/useListKeyboardNav';
import { HousekeepingCapBanner } from '@/components/people/HousekeepingCapBanner';
import type { HousekeepingCapSummary } from '@/lib/attendance/payable-rules';

interface MonthCell {
  gross: number;
  paid: number;
  pending: number;
  status?: string;
}

interface SummaryEmployeeRow {
  employee_id: string;
  name: string;
  name_hi?: string | null;
  petpooja_emp_id?: number | null;
  designation?: string | null;
  role_name?: string | null;
  role_name_hi?: string | null;
  employment_status?: string;
  is_contractor_aggregate?: boolean;
  monthly_salary?: number;
  pending_clearance?: boolean;
  total_balance?: number;
  unallocated_advance?: number;
  by_month: Record<string, MonthCell>;
  total_gross: number;
  total_paid: number;
  total_pending: number;
}

interface SummaryTotals {
  by_month: Record<string, { gross: number; paid: number; pending: number }>;
  total_gross: number;
  total_paid: number;
  total_pending: number;
}

interface SummarySubgroup {
  name: string;
  rows: SummaryEmployeeRow[];
  subtotal: SummaryTotals;
}

interface SummaryGroup {
  name: string;
  rows: SummaryEmployeeRow[];
  subgroups?: SummarySubgroup[];
  subtotal: SummaryTotals;
}

interface MultiMonthSalarySummaryProps {
  onSelectEmployee?: (employeeId: string) => void;
  refreshNonce?: number;
}

type RawRecord = Record<string, unknown>;

function normalizeMonthCell(raw: unknown): MonthCell {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as RawRecord;
  return {
    gross: Number(obj.gross ?? obj.net_earned_salary ?? obj.gross_earned_salary ?? 0),
    paid: Number(obj.paid ?? obj.paid_amount ?? obj.total_salary_given ?? 0),
    pending: Number(obj.pending ?? obj.pending_balance ?? obj.pending_salary_balance ?? 0),
    status: (obj.status ?? obj.payment_status) as string | undefined,
  };
}

function normalizeTotals(raw: unknown, months: string[], rowsForFallback?: SummaryEmployeeRow[]): SummaryTotals {
  const obj = (raw && typeof raw === 'object' ? raw : null) as RawRecord | null;
  if (obj && (obj.by_month || obj.months || obj.overall || obj.total_gross !== undefined)) {
    const rawByMonth = (obj.by_month || obj.months || {}) as Record<string, RawRecord>;
    const by_month: Record<string, { gross: number; paid: number; pending: number }> = {};
    for (const m of months) {
      const c = rawByMonth[m] || {};
      by_month[m] = {
        gross: Number(c.gross ?? 0),
        paid: Number(c.paid ?? 0),
        pending: Number(c.pending ?? 0),
      };
    }
    const overall = (obj.overall && typeof obj.overall === 'object' ? obj.overall : obj) as RawRecord;
    return {
      by_month,
      total_gross: Number(overall.total_gross ?? overall.gross ?? 0),
      total_paid: Number(overall.total_paid ?? overall.paid ?? 0),
      total_pending: Number(overall.total_pending ?? overall.pending ?? overall.balance_left ?? 0),
    };
  }

  const by_month: Record<string, { gross: number; paid: number; pending: number }> = {};
  for (const m of months) by_month[m] = { gross: 0, paid: 0, pending: 0 };
  let total_gross = 0;
  let total_paid = 0;
  let total_pending = 0;

  for (const r of rowsForFallback || []) {
    for (const m of months) {
      const cell = r.by_month[m] || { gross: 0, paid: 0, pending: 0 };
      by_month[m].gross += cell.gross;
      by_month[m].paid += cell.paid;
      by_month[m].pending += cell.pending;
    }
    total_gross += r.total_gross;
    total_paid += r.total_paid;
    total_pending += r.total_pending;
  }

  return {
    by_month,
    total_gross: Math.round(total_gross * 100) / 100,
    total_paid: Math.round(total_paid * 100) / 100,
    total_pending: Math.round(total_pending * 100) / 100,
  };
}

function normalizeRow(rawInput: unknown, months: string[]): SummaryEmployeeRow {
  const raw = (rawInput && typeof rawInput === 'object' ? rawInput : {}) as RawRecord;
  const rawMonths = (raw.months || raw.by_month || raw.periods || {}) as Record<string, unknown>;
  const by_month: Record<string, MonthCell> = {};
  for (const m of months) {
    by_month[m] = normalizeMonthCell(rawMonths[m]);
  }
  const overall = (raw.overall && typeof raw.overall === 'object' ? raw.overall : raw) as RawRecord;
  const totalGross = Number(
    overall.total_gross ??
      Object.values(by_month).reduce((s, c) => s + c.gross, 0)
  );
  const totalPaid = Number(
    overall.total_paid ??
      Object.values(by_month).reduce((s, c) => s + c.paid, 0)
  );
  const totalPending = Number(
    overall.total_pending ??
      overall.balance_left ??
      raw.total_balance ??
      Object.values(by_month).reduce((s, c) => s + c.pending, 0)
  );
  const totalBalance = Math.round(Number(raw.total_balance ?? totalPending) * 100) / 100;
  const unallocatedAdvance = Math.round(
    Number(raw.unallocated_advance ?? (totalBalance < 0 ? Math.abs(totalBalance) : 0)) * 100
  ) / 100;

  return {
    employee_id: String(raw.employee_id || raw.id || ''),
    name: String(raw.name || raw.employee_name || '—'),
    petpooja_emp_id: (raw.petpooja_emp_id as number | null) ?? null,
    designation: (raw.designation || raw.role_name || null) as string | null,
    role_name: (raw.role_name || null) as string | null,
    role_name_hi: (raw.role_name_hi || null) as string | null,
    employment_status: String(raw.employment_status || 'Active'),
    is_contractor_aggregate: Boolean(raw.is_contractor_aggregate),
    monthly_salary: Number(raw.monthly_salary || 0),
    pending_clearance: Boolean(
      raw.pending_clearance ||
        (raw.employment_status &&
          raw.employment_status !== 'Active' &&
          totalBalance > 0)
    ),
    total_balance: totalBalance,
    unallocated_advance: unallocatedAdvance,
    by_month,
    total_gross: Math.round(totalGross * 100) / 100,
    total_paid: Math.round(totalPaid * 100) / 100,
    total_pending: Math.round(totalPending * 100) / 100,
  };
}

function buildMonthList(fromMonth: string, toMonth: string): string[] {
  if (!fromMonth || !toMonth || fromMonth > toMonth) return [];
  const [fy, fm] = fromMonth.split('-').map(Number);
  const [ty, tm] = toMonth.split('-').map(Number);
  const res: string[] = [];
  let y = fy;
  let m = fm;
  while (y < ty || (y === ty && m <= tm)) {
    res.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (res.length > 36) break;
  }
  return res;
}

export function MultiMonthSalarySummary({
  onSelectEmployee,
  refreshNonce = 0,
}: MultiMonthSalarySummaryProps) {
  const { t, locale } = useI18n();
  const currentMonth = getTodayBusinessDate().slice(0, 7);

  const [fromMonth, setFromMonth] = useState<string>('2026-09');
  const [toMonth, setToMonth] = useState<string>(currentMonth >= '2026-09' ? currentMonth : '2026-11');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [months, setMonths] = useState<string[]>([]);
  const [groups, setGroups] = useState<SummaryGroup[]>([]);
  const [housekeepingCap, setHousekeepingCap] = useState<HousekeepingCapSummary | null>(null);
  const [grandTotal, setGrandTotal] = useState<SummaryTotals | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedMobileKey, setExpandedMobileKey] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    if (!fromMonth || !toMonth) return;
    if (fromMonth > toMonth) {
      setError(t('people.financials.multiMonth.invalidRange'));
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        from: fromMonth,
        to: toMonth,
        from_month: fromMonth,
        to_month: toMonth,
      });
      const res = await fetch(`/api/people/salary/summary?${params.toString()}`, {
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || data.message || 'Failed to load summary');
      }

      const monthList: string[] =
        Array.isArray(data.months) && data.months.length > 0
          ? data.months
          : buildMonthList(fromMonth, toMonth);
      setMonths(monthList);

      const rawGroups: RawRecord[] = Array.isArray(data.groups) ? data.groups : [];
      const normalizedGroups: SummaryGroup[] = rawGroups.map((g) => {
        const rawSubgroups: RawRecord[] = Array.isArray(g.subgroups)
          ? g.subgroups
          : Array.isArray(g.sub_groups)
          ? g.sub_groups
          : [];
        const subgroups: SummarySubgroup[] | undefined =
          rawSubgroups.length > 0
            ? rawSubgroups.map((sg) => {
                const rawSgRows = Array.isArray(sg.rows) ? sg.rows : [];
                const sgRows = rawSgRows.map((r) => normalizeRow(r, monthList));
                return {
                  name: String(sg.name || sg.label || ''),
                  rows: sgRows,
                  subtotal: normalizeTotals(sg.subtotals || sg.subtotal, monthList, sgRows),
                };
              })
            : undefined;

        const rawDirectRows = Array.isArray(g.rows) ? g.rows : [];
        const directRows: SummaryEmployeeRow[] = rawDirectRows.map((r) =>
          normalizeRow(r, monthList)
        );
        const allGroupRows = subgroups
          ? subgroups.flatMap((sg) => sg.rows).concat(directRows)
          : directRows;

        return {
          name: String(g.name || g.label || g.group || ''),
          rows: directRows,
          subgroups,
          subtotal: normalizeTotals(g.subtotals || g.subtotal, monthList, allGroupRows),
        };
      });

      setGroups(normalizedGroups);
      setHousekeepingCap(data.housekeeping_cap || null);

      const allRows = normalizedGroups.flatMap((g) =>
        (g.subgroups ? g.subgroups.flatMap((sg) => sg.rows) : []).concat(g.rows)
      );
      setGrandTotal(
        normalizeTotals(data.grand_total || data.grandTotal, monthList, allRows)
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('people.financials.multiMonth.loadFailed');
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [fromMonth, toMonth, t]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadSummary();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadSummary, refreshNonce]);

  const translateGroupName = (name: string) => {
    const keyMap: Record<string, string> = {
      'Management Staff': 'people.financials.multiMonth.groups.management',
      'Support Staff': 'people.financials.multiMonth.groups.support',
      'Service Staff': 'people.financials.multiMonth.groups.service',
      'Kitchen Staff': 'people.financials.multiMonth.groups.kitchen',
      Rajasthani: 'people.financials.multiMonth.groups.rajasthani',
      Indian: 'people.financials.multiMonth.groups.indian',
      'Cultural Staff': 'people.financials.multiMonth.groups.cultural',
      'Housekeeping Staff': 'people.financials.multiMonth.groups.housekeeping',
    };
    const key = keyMap[name];
    return key ? t(key) : name;
  };

  const q = searchQuery.trim().toLowerCase();
  const filterRow = (r: SummaryEmployeeRow, groupName: string) => {
    if (!q) return true;
    return (
      r.name.toLowerCase().includes(q) ||
      (r.name_hi || '').toLowerCase().includes(q) ||
      (r.designation || '').toLowerCase().includes(q) ||
      (r.role_name || '').toLowerCase().includes(q) ||
      groupName.toLowerCase().includes(q) ||
      (r.petpooja_emp_id && String(r.petpooja_emp_id).includes(q))
    );
  };

  const renderEmployeeRow = (r: SummaryEmployeeRow) => {
    const isClickable = Boolean(onSelectEmployee && r.employee_id && !r.is_contractor_aggregate);
    const roleLabel =
      locale === 'hi'
        ? r.role_name_hi || r.role_name || r.designation || '—'
        : r.role_name || r.designation || '—';
    const netBalance = r.total_balance ?? r.total_pending;
    const unallocatedAdv = Number(r.unallocated_advance ?? 0);
    const hasAdvanceCarry = netBalance < 0 || unallocatedAdv > 0;
    const displayBalance = netBalance < 0 ? netBalance : r.total_pending;

    return (
      <tr
        key={`${r.employee_id}-${r.name}`}
        data-kbd-row="true"
        tabIndex={0}
        onClick={() => {
          if (isClickable && onSelectEmployee) onSelectEmployee(r.employee_id);
        }}
        onKeyDown={(e) =>
          handleInteractiveRowKeyDown(
            e,
            isClickable && onSelectEmployee ? () => onSelectEmployee(r.employee_id) : undefined
          )
        }
        title={isClickable ? t('people.financials.multiMonth.clickToOpenLedger') : undefined}
        className={`group hover:bg-amber-50/30 transition-colors ${
          isClickable ? 'cursor-pointer' : ''
        }`}
      >
        <td className="py-1.5 px-2.5 font-semibold text-stone-900 sticky left-0 bg-white group-hover:bg-amber-50/60 z-10 border-r border-stone-200 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)] min-w-[140px] max-w-[185px]">
          <div className="flex flex-wrap items-center gap-1">
            <span className="truncate">
              {locale === 'hi' && r.name_hi ? r.name_hi : r.name}
            </span>
            {r.petpooja_emp_id && (
              <span className="font-mono text-[9.5px] text-stone-400">#{r.petpooja_emp_id}</span>
            )}
            {r.is_contractor_aggregate && (
              <Badge variant="purple" className="text-[9px] py-0 px-1">
                {t('people.financials.multiMonth.contractorBadge')}
              </Badge>
            )}
            {r.pending_clearance && (
              <Badge variant="danger" className="text-[9px] py-0 px-1 font-bold">
                {t('people.financials.multiMonth.pendingClearanceBadge')}
              </Badge>
            )}
            {hasAdvanceCarry && (
              <Badge variant="info" className="text-[9px] py-0 px-1">
                {t('people.financials.multiMonth.advanceBadge')}
              </Badge>
            )}
          </div>
          <div className="text-[10px] font-normal text-stone-500 truncate mt-0.5">
            {roleLabel}
          </div>
        </td>
        <td className="py-1.5 px-1.5 text-right font-mono tabular-nums text-[11px] text-stone-700 whitespace-nowrap border-r border-stone-200">
          {r.monthly_salary ? formatINR(r.monthly_salary) : '—'}
        </td>

        {months.map((m) => {
          const cell = r.by_month[m] || { gross: 0, paid: 0, pending: 0 };
          return (
            <React.Fragment key={m}>
              <td className="py-1.5 px-1.5 text-right font-mono tabular-nums text-[10.5px] text-stone-700 whitespace-nowrap">
                {formatINR(cell.gross)}
              </td>
              <td className="py-1.5 px-1.5 text-right font-mono tabular-nums text-[10.5px] text-emerald-700 whitespace-nowrap">
                {formatINR(cell.paid)}
              </td>
              <td
                className={`py-1.5 px-1.5 text-right font-mono tabular-nums text-[10.5px] font-semibold whitespace-nowrap border-r border-stone-200 ${
                  cell.pending > 0
                    ? 'text-amber-800'
                    : cell.pending < 0
                    ? 'text-sky-700'
                    : 'text-stone-400'
                }`}
              >
                {formatINR(cell.pending)}
              </td>
            </React.Fragment>
          );
        })}

        <td className="py-1.5 px-1.5 text-right font-mono tabular-nums text-[11px] font-semibold text-stone-900 whitespace-nowrap bg-stone-50/40">
          {formatINR(r.total_gross)}
        </td>
        <td className="py-1.5 px-1.5 text-right font-mono tabular-nums text-[11px] font-semibold text-emerald-700 whitespace-nowrap bg-stone-50/40">
          {formatINR(r.total_paid)}
        </td>
        <td
          className={`py-1.5 px-2 text-right font-mono tabular-nums text-[11px] font-extrabold whitespace-nowrap bg-amber-50/40 ${
            displayBalance > 0
              ? 'text-amber-900'
              : displayBalance < 0
              ? 'text-sky-800'
              : 'text-emerald-700'
          }`}
        >
          <div>{formatINR(displayBalance)}</div>
          {unallocatedAdv > 0 && displayBalance >= 0 && (
            <div className="text-[9.5px] font-semibold text-sky-700">
              {t('people.financials.multiMonth.advanceBadge')}: -{formatINR(unallocatedAdv)}
            </div>
          )}
        </td>
      </tr>
    );
  };

  const renderSubtotalRow = (label: string, totals: SummaryTotals, isGrand = false) => (
    <tr
      className={
        isGrand
          ? 'bg-stone-900 text-white font-extrabold text-[11px]'
          : 'bg-stone-100/90 text-stone-900 font-bold text-[10.5px] border-t border-stone-300'
      }
    >
      <td
        colSpan={2}
        className={`py-2 px-2.5 sticky left-0 z-10 border-r shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)] ${
          isGrand ? 'bg-stone-900 border-stone-700' : 'bg-stone-100 border-stone-300'
        }`}
      >
        {label}
      </td>
      {months.map((m) => {
        const cell = totals.by_month[m] || { gross: 0, paid: 0, pending: 0 };
        return (
          <React.Fragment key={m}>
            <td className="py-2 px-1.5 text-right font-mono tabular-nums whitespace-nowrap">
              {formatINR(cell.gross)}
            </td>
            <td
              className={`py-2 px-1.5 text-right font-mono tabular-nums whitespace-nowrap ${
                isGrand ? 'text-emerald-300' : 'text-emerald-700'
              }`}
            >
              {formatINR(cell.paid)}
            </td>
            <td
              className={`py-2 px-1.5 text-right font-mono tabular-nums whitespace-nowrap border-r ${
                isGrand
                  ? 'text-amber-300 border-stone-700'
                  : 'text-amber-900 border-stone-300'
              }`}
            >
              {formatINR(cell.pending)}
            </td>
          </React.Fragment>
        );
      })}
      <td className="py-2 px-1.5 text-right font-mono tabular-nums whitespace-nowrap">
        {formatINR(totals.total_gross)}
      </td>
      <td
        className={`py-2 px-1.5 text-right font-mono tabular-nums whitespace-nowrap ${
          isGrand ? 'text-emerald-300' : 'text-emerald-700'
        }`}
      >
        {formatINR(totals.total_paid)}
      </td>
      <td
        className={`py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap ${
          isGrand ? 'text-amber-300' : 'text-amber-900'
        }`}
      >
        {formatINR(totals.total_pending)}
      </td>
    </tr>
  );

  const totalColCount = 2 + months.length * 3 + 3;

  return (
    <Card className="border-stone-200 shadow-xs">
      <CardHeader className="pb-3 border-b border-stone-100">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base font-bold text-stone-900 flex items-center gap-2">
              <CalendarRange className="h-4 w-4 text-amber-600 shrink-0" />
              <span>{t('people.financials.multiMonth.title')}</span>
            </CardTitle>
            <CardDescription className="text-xs text-stone-500 mt-0.5">
              {t('people.financials.multiMonth.subtitle')}
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-end gap-2 text-xs">
            <div>
              <label htmlFor="mm-from" className="block text-[11px] font-semibold text-stone-600 mb-1">
                {t('people.financials.multiMonth.fromMonth')}
              </label>
              <input
                id="mm-from"
                type="month"
                value={fromMonth}
                onChange={(e) => setFromMonth(e.target.value)}
                className="h-8 rounded-lg border border-stone-300 bg-white px-2.5 text-xs font-semibold text-stone-900 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="mm-to" className="block text-[11px] font-semibold text-stone-600 mb-1">
                {t('people.financials.multiMonth.toMonth')}
              </label>
              <input
                id="mm-to"
                type="month"
                value={toMonth}
                onChange={(e) => setToMonth(e.target.value)}
                className="h-8 rounded-lg border border-stone-300 bg-white px-2.5 text-xs font-semibold text-stone-900 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <Button
              type="button"
              size="sm"
              variant="amber"
              onClick={loadSummary}
              disabled={loading}
              className="h-8 text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 mr-1 ${loading ? 'animate-spin' : ''}`} />
              {t('people.financials.multiMonth.apply')}
            </Button>

            <div className="relative w-full sm:w-52">
              <Search className="h-3.5 w-3.5 text-stone-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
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
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('people.financials.multiMonth.searchPlaceholder')}
                className="w-full h-8 rounded-lg border border-stone-300 pl-8 pr-3 text-xs text-stone-900 focus:border-amber-500 focus:outline-none"
              />
            </div>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {error && (
          <div
            role="alert"
            className="m-4 p-3 rounded-xl border border-rose-200 bg-rose-50 text-rose-800 text-xs flex items-center gap-2"
          >
            <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {loading ? (
          <div className="py-16 text-center text-xs text-stone-400 flex items-center justify-center gap-2">
            <RefreshCw className="h-5 w-5 animate-spin text-amber-600" />
            <span>{t('people.financials.multiMonth.loading')}</span>
          </div>
        ) : groups.every(
            (g) => g.rows.length === 0 && !(g.subgroups || []).some((sg) => sg.rows.length > 0)
          ) ? (
          <div className="py-16 text-center text-xs text-stone-400">
            {t('people.financials.multiMonth.noData')}
          </div>
        ) : (
          <>
            {housekeepingCap && (
              <div className="px-4 pt-3">
                <HousekeepingCapBanner summary={housekeepingCap} mode="monthly" />
              </div>
            )}
            {/* DESKTOP REGISTER (md+) */}
            <div
              tabIndex={0}
              role="region"
              aria-label={t('people.financials.multiMonth.title')}
              className="hidden md:block overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  {/* Top Group Header Row */}
                  <tr className="bg-stone-100 border-b border-stone-200 text-stone-700 font-bold text-[10.5px]">
                    <th
                      scope="col"
                      rowSpan={2}
                      className="py-2 px-2.5 sticky left-0 bg-stone-100 z-20 border-r border-stone-200 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)] min-w-[140px] max-w-[185px]"
                    >
                      <div>{t('people.financials.multiMonth.staffCol')}</div>
                      <div className="text-[9.5px] font-normal text-stone-500">
                        {t('people.financials.multiMonth.roleCol')}
                      </div>
                    </th>
                    <th
                      scope="col"
                      rowSpan={2}
                      className="py-2 px-1.5 text-right border-r border-stone-200 min-w-[64px]"
                    >
                      {t('people.financials.multiMonth.baseSalaryCol')}
                    </th>
                    {months.map((m) => (
                      <th
                        key={m}
                        scope="colgroup"
                        colSpan={3}
                        className="py-1.5 px-1.5 text-center font-mono border-r border-stone-200 bg-stone-50 tabular-nums"
                      >
                        {m}
                      </th>
                    ))}
                    <th
                      scope="colgroup"
                      colSpan={3}
                      className="py-1.5 px-1.5 text-center bg-amber-50/70 text-amber-950"
                    >
                      {t('people.financials.multiMonth.overallHeader')}
                    </th>
                  </tr>

                  {/* Sub-header Row */}
                  <tr className="bg-stone-50 border-b border-stone-200 text-[9.5px] font-semibold text-stone-500">
                    {months.map((m) => (
                      <React.Fragment key={m}>
                        <th scope="col" className="py-1 px-1.5 text-right">
                          {t('people.financials.multiMonth.gross')}
                        </th>
                        <th scope="col" className="py-1 px-1.5 text-right text-emerald-700">
                          {t('people.financials.multiMonth.paid')}
                        </th>
                        <th scope="col" className="py-1 px-1.5 text-right text-amber-800 border-r border-stone-200">
                          {t('people.financials.multiMonth.pending')}
                        </th>
                      </React.Fragment>
                    ))}
                    <th scope="col" className="py-1 px-1.5 text-right bg-stone-50">
                      {t('people.financials.multiMonth.overallTotal')}
                    </th>
                    <th scope="col" className="py-1 px-1.5 text-right text-emerald-700 bg-stone-50">
                      {t('people.financials.multiMonth.overallPaid')}
                    </th>
                    <th scope="col" className="py-1 px-2 text-right text-amber-900 bg-amber-50/50">
                      {t('people.financials.multiMonth.balanceLeft')}
                    </th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-stone-100">
                  {groups.map((grp) => {
                    const grpLabel = translateGroupName(grp.name);
                    const visibleSubgroups = (grp.subgroups || [])
                      .map((sg) => ({
                        ...sg,
                        rows: sg.rows.filter((r) => filterRow(r, `${grp.name} ${sg.name}`)),
                      }))
                      .filter((sg) => sg.rows.length > 0);
                    const visibleDirectRows = grp.rows.filter((r) => filterRow(r, grp.name));

                    if (visibleSubgroups.length === 0 && visibleDirectRows.length === 0) {
                      return null;
                    }

                    const displayedRows = visibleSubgroups
                      .flatMap((sg) => sg.rows)
                      .concat(visibleDirectRows);
                    const grpSubtotal = q
                      ? normalizeTotals(null, months, displayedRows)
                      : grp.subtotal;

                    return (
                      <React.Fragment key={grp.name}>
                        {/* Group Banner */}
                        <tr className="bg-amber-50/60 border-t border-amber-200/80">
                          <td
                            colSpan={totalColCount}
                            className="py-1.5 px-2.5 font-extrabold text-[11px] text-amber-950 uppercase tracking-wide sticky left-0"
                          >
                            {grpLabel}
                          </td>
                        </tr>

                        {/* Subgroups */}
                        {visibleSubgroups.map((sg) => {
                          const sgLabel = translateGroupName(sg.name);
                          const sgSubtotal = q
                            ? normalizeTotals(null, months, sg.rows)
                            : sg.subtotal;
                          return (
                            <React.Fragment key={`${grp.name}-${sg.name}`}>
                              <tr className="bg-stone-50 border-t border-stone-200">
                                <td
                                  colSpan={totalColCount}
                                  className="py-1 px-3 font-bold text-[10.5px] text-stone-700 sticky left-0"
                                >
                                  {sgLabel}
                                </td>
                              </tr>
                              {sg.rows.map(renderEmployeeRow)}
                              {renderSubtotalRow(
                                t('people.financials.multiMonth.subtotal', { group: sgLabel }),
                                sgSubtotal
                              )}
                            </React.Fragment>
                          );
                        })}

                        {/* Direct Rows */}
                        {visibleDirectRows.map(renderEmployeeRow)}

                        {/* Group Subtotal */}
                        {renderSubtotalRow(
                          t('people.financials.multiMonth.subtotal', { group: grpLabel }),
                          grpSubtotal
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>

                {grandTotal && (
                  <tfoot>
                    {renderSubtotalRow(t('people.financials.multiMonth.grandTotal'), grandTotal, true)}
                  </tfoot>
                )}
              </table>
            </div>

            {/* MOBILE CONTROLLED CARDS (md:hidden) */}
            <div className="md:hidden divide-y divide-stone-200">
              {groups.map((grp) => {
                const grpLabel = translateGroupName(grp.name);
                const visibleSubgroups = (grp.subgroups || [])
                  .map((sg) => ({
                    ...sg,
                    rows: sg.rows.filter((r) => filterRow(r, `${grp.name} ${sg.name}`)),
                  }))
                  .filter((sg) => sg.rows.length > 0);
                const visibleDirectRows = grp.rows.filter((r) => filterRow(r, grp.name));
                const allMobileRows = visibleSubgroups
                  .flatMap((sg) => sg.rows)
                  .concat(visibleDirectRows);
                if (allMobileRows.length === 0) return null;

                return (
                  <div key={grp.name}>
                    <div className="px-3.5 py-2 bg-amber-50/70 border-b border-amber-200/80 text-[11px] font-extrabold text-amber-950 uppercase tracking-wide flex items-center justify-between">
                      <span>{grpLabel}</span>
                      <span className="font-mono tabular-nums text-amber-900">
                        {formatINR(grp.subtotal.total_pending)}
                      </span>
                    </div>

                    <div className="divide-y divide-stone-100">
                      {allMobileRows.map((r) => {
                        const rowKey = `${grp.name}-${r.employee_id}-${r.name}`;
                        const isOpen = expandedMobileKey === rowKey;
                        const roleLabel =
                          locale === 'hi'
                            ? r.role_name_hi || r.role_name || r.designation || '—'
                            : r.role_name || r.designation || '—';
                        const netBalance = r.total_balance ?? r.total_pending;
                        const displayBalance = netBalance < 0 ? netBalance : r.total_pending;
                        const isClickable = Boolean(
                          onSelectEmployee && r.employee_id && !r.is_contractor_aggregate
                        );

                        return (
                          <div key={rowKey} className="p-3 space-y-2">
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              onClick={() => setExpandedMobileKey(isOpen ? null : rowKey)}
                              className="w-full text-left flex items-start justify-between gap-2 cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-bold text-stone-900 truncate">
                                  {locale === 'hi' && r.name_hi ? r.name_hi : r.name}
                                  {r.petpooja_emp_id && (
                                    <span className="ml-1 font-mono text-[10px] text-stone-400">
                                      #{r.petpooja_emp_id}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-stone-500 truncate">
                                  {roleLabel}
                                  {r.monthly_salary ? ` · ${formatINR(r.monthly_salary)}` : ''}
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <div className="text-right font-mono tabular-nums">
                                  <div
                                    className={`text-xs font-extrabold ${
                                      displayBalance > 0
                                        ? 'text-amber-900'
                                        : displayBalance < 0
                                        ? 'text-sky-800'
                                        : 'text-emerald-700'
                                    }`}
                                  >
                                    {formatINR(displayBalance)}
                                  </div>
                                  <div className="text-[9.5px] text-stone-400">
                                    {t('people.financials.multiMonth.balanceLeft')}
                                  </div>
                                </div>
                                {isOpen ? (
                                  <ChevronUp className="h-4 w-4 text-stone-400" />
                                ) : (
                                  <ChevronDown className="h-4 w-4 text-stone-400" />
                                )}
                              </div>
                            </button>

                            {isOpen && (
                              <div className="rounded-xl bg-stone-50 border border-stone-200 p-2.5 space-y-2 text-[11px]">
                                <div className="grid grid-cols-3 gap-2 pb-2 border-b border-stone-200 font-mono tabular-nums text-center">
                                  <div>
                                    <span className="text-[9.5px] text-stone-500 block font-sans">
                                      {t('people.financials.multiMonth.overallTotal')}
                                    </span>
                                    <span className="font-bold text-stone-900">
                                      {formatINR(r.total_gross)}
                                    </span>
                                  </div>
                                  <div>
                                    <span className="text-[9.5px] text-emerald-700 block font-sans">
                                      {t('people.financials.multiMonth.overallPaid')}
                                    </span>
                                    <span className="font-bold text-emerald-700">
                                      {formatINR(r.total_paid)}
                                    </span>
                                  </div>
                                  <div>
                                    <span className="text-[9.5px] text-amber-800 block font-sans">
                                      {t('people.financials.multiMonth.balanceLeft')}
                                    </span>
                                    <span className="font-extrabold text-amber-900">
                                      {formatINR(displayBalance)}
                                    </span>
                                  </div>
                                </div>

                                <div className="space-y-1">
                                  {months.map((m) => {
                                    const cell = r.by_month[m] || { gross: 0, paid: 0, pending: 0 };
                                    return (
                                      <div
                                        key={m}
                                        className="flex items-center justify-between text-[10.5px] font-mono tabular-nums"
                                      >
                                        <span className="font-semibold text-stone-600">{m}</span>
                                        <div className="flex items-center gap-2.5">
                                          <span className="text-stone-700">{formatINR(cell.gross)}</span>
                                          <span className="text-emerald-700">{formatINR(cell.paid)}</span>
                                          <span
                                            className={`font-bold ${
                                              cell.pending > 0 ? 'text-amber-800' : 'text-stone-400'
                                            }`}
                                          >
                                            {formatINR(cell.pending)}
                                          </span>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>

                                {isClickable && onSelectEmployee && (
                                  <div className="pt-1.5 border-t border-stone-200 flex justify-end">
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      onClick={() => onSelectEmployee(r.employee_id)}
                                      className="h-7 px-2.5 text-[11px] bg-white"
                                    >
                                      {t('people.financials.multiMonth.clickToOpenLedger')}
                                    </Button>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {grandTotal && (
                <div className="p-3.5 bg-stone-900 text-white flex items-center justify-between text-xs font-extrabold">
                  <span>{t('people.financials.multiMonth.grandTotal')}</span>
                  <span className="font-mono tabular-nums text-amber-300">
                    {formatINR(grandTotal.total_pending)}
                  </span>
                </div>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
