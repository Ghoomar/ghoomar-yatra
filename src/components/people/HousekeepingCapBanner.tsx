'use client';

import React, { useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { useI18n } from '@/lib/i18n/context';
import { formatShortCalendarDate } from '@/lib/sales/petpooja-completeness';
import type { HousekeepingCapSummary } from '@/lib/attendance/payable-rules';
import { ChevronDown, ChevronUp, ShieldCheck } from 'lucide-react';

interface HousekeepingCapBannerProps {
  summary: HousekeepingCapSummary | null | undefined;
  mode?: 'monthly' | 'daily';
  compact?: boolean;
  className?: string;
}

export function HousekeepingCapBanner({
  summary,
  mode = 'monthly',
  compact = false,
  className = '',
}: HousekeepingCapBannerProps) {
  const { t, locale } = useI18n();
  const shortLocale = locale === 'hi' ? 'hi' : 'en';
  const [expanded, setExpanded] = useState(false);

  if (!summary || !summary.capEnabled) return null;
  if (summary.days.length === 0 && mode === 'daily') return null;

  const effLabel = formatShortCalendarDate(summary.effectiveFrom, shortLocale) || summary.effectiveFrom;
  const hasCappedDays = summary.cappedDayCount > 0;
  const showDailyRows = summary.days.filter((d) => d.isCapActive || d.actualDays > summary.dailyCap);

  return (
    <div
      className={`rounded-xl border px-3.5 py-2.5 text-xs ${
        hasCappedDays
          ? 'border-amber-300 bg-amber-50/80 text-amber-950'
          : 'border-sky-200 bg-sky-50/60 text-sky-950'
      } ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-start gap-2 min-w-0">
          <ShieldCheck
            className={`h-4 w-4 shrink-0 mt-0.5 ${hasCappedDays ? 'text-amber-700' : 'text-sky-700'}`}
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold">{t('people.attendance.housekeepingCap.title')}</span>
              {hasCappedDays ? (
                <Badge variant="warning" className="text-[10px]">
                  {t('people.attendance.housekeepingCap.cappedDaysCount', {
                    count: summary.cappedDayCount,
                  })}
                </Badge>
              ) : (
                <Badge className="text-[10px] bg-white/80 text-sky-800 border-sky-200">
                  {t('people.attendance.housekeepingCap.uncappedNotice', { date: effLabel })}
                </Badge>
              )}
            </div>
            {!compact && (
              <p className="text-[11px] opacity-80 mt-0.5">
                {t('people.attendance.housekeepingCap.subtitle', { date: effLabel })}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="rounded-lg border border-black/10 bg-white/80 px-2.5 py-1 flex items-center gap-1.5">
            <span className="text-[10px] text-stone-500">
              {t('people.attendance.housekeepingCap.actualDays')}:
            </span>
            <span className="font-mono font-bold text-stone-900">
              {summary.totalActualDays.toFixed(1)}
            </span>
          </div>
          <div className="rounded-lg border border-black/10 bg-white px-2.5 py-1 flex items-center gap-1.5">
            <span className="text-[10px] text-stone-500">
              {t('people.attendance.housekeepingCap.payableDays', {
                cap: summary.dailyCap.toFixed(1),
              })}
              :
            </span>
            <span
              className={`font-mono font-bold ${
                hasCappedDays ? 'text-amber-800' : 'text-emerald-800'
              }`}
            >
              {summary.totalPayableDays.toFixed(1)}
            </span>
          </div>
          {summary.totalCappedDays > 0 && (
            <span className="text-[10px] font-semibold text-amber-800">
              {t('people.attendance.housekeepingCap.cappedDays', {
                days: summary.totalCappedDays.toFixed(1),
              })}
            </span>
          )}
          {mode === 'monthly' && summary.days.length > 0 && (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 text-[11px] font-semibold underline underline-offset-2 cursor-pointer opacity-80 hover:opacity-100"
            >
              {expanded
                ? t('people.attendance.housekeepingCap.hideBreakdown')
                : t('people.attendance.housekeepingCap.viewBreakdown')}
              {expanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {expanded && mode === 'monthly' && summary.days.length > 0 && (
        <div className="mt-2.5 pt-2.5 border-t border-black/10 overflow-x-auto max-h-56 overflow-y-auto">
          <table className="w-full text-[11px] text-left">
            <thead>
              <tr className="border-b border-black/10 text-stone-600">
                <th className="py-1 pr-3 font-semibold">{t('people.attendance.housekeepingCap.colDate')}</th>
                <th className="py-1 pr-3 font-semibold text-right">{t('people.attendance.housekeepingCap.colWorkers')}</th>
                <th className="py-1 pr-3 font-semibold text-right">{t('people.attendance.housekeepingCap.colActual')}</th>
                <th className="py-1 pr-3 font-semibold text-right">{t('people.attendance.housekeepingCap.colPayable')}</th>
                <th className="py-1 font-semibold">{t('people.attendance.housekeepingCap.colStatus')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/5">
              {(showDailyRows.length > 0 ? summary.days : summary.days).map((d) => (
                <tr key={d.date} className={d.isCapped ? 'bg-amber-100/70 font-semibold' : ''}>
                  <td className="py-1 pr-3 font-mono">{d.date}</td>
                  <td className="py-1 pr-3 text-right font-mono">{d.workerCount}</td>
                  <td className="py-1 pr-3 text-right font-mono">{d.actualDays.toFixed(1)}</td>
                  <td className="py-1 pr-3 text-right font-mono">{d.payableDays.toFixed(1)}</td>
                  <td className="py-1">
                    {d.isCapped ? (
                      <Badge variant="warning" className="text-[10px]">
                        {t('people.attendance.housekeepingCap.statusCapped')} (-{d.cappedDays.toFixed(1)})
                      </Badge>
                    ) : d.isCapActive ? (
                      <span className="text-emerald-700">
                        {t('people.attendance.housekeepingCap.statusWithinCap')}
                      </span>
                    ) : (
                      <span className="text-stone-500">
                        {t('people.attendance.housekeepingCap.statusUncapped')}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
