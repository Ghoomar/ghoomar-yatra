'use client';

import React, { useMemo, useState } from 'react';
import { formatINR } from '@/lib/utils';
import { useI18n } from '@/lib/i18n/context';
import {
  PURCHASE_CLASSIFICATIONS,
  type DailyClassificationPoint,
  type PurchaseClassification,
} from '@/lib/purchases/monthly-analytics';

export const CLASSIFICATION_META: Record<
  PurchaseClassification,
  { color: string; stroke: string; badgeBg: string; i18nKey: string }
> = {
  Dairy: {
    color: '#d97706',
    stroke: '#b45309',
    badgeBg: 'bg-amber-600',
    i18nKey: 'Dairy',
  },
  Mandi: {
    color: '#16a34a',
    stroke: '#15803d',
    badgeBg: 'bg-green-600',
    i18nKey: 'Mandi',
  },
  Grocery: {
    color: '#ea580c',
    stroke: '#c2410c',
    badgeBg: 'bg-orange-600',
    i18nKey: 'Grocery',
  },
  Housekeeping: {
    color: '#0284c7',
    stroke: '#0369a1',
    badgeBg: 'bg-sky-600',
    i18nKey: 'Housekeeping',
  },
  'Mineral Water': {
    color: '#06b6d4',
    stroke: '#0e7490',
    badgeBg: 'bg-cyan-500',
    i18nKey: 'MineralWater',
  },
  Gas: {
    color: '#dc2626',
    stroke: '#b91c1c',
    badgeBg: 'bg-red-600',
    i18nKey: 'Gas',
  },
  Koyla: {
    color: '#57534e',
    stroke: '#44403c',
    badgeBg: 'bg-stone-600',
    i18nKey: 'Koyla',
  },
  Other: {
    color: '#8b5cf6',
    stroke: '#6d28d9',
    badgeBg: 'bg-violet-500',
    i18nKey: 'Other',
  },
};

function formatAxisDate(isoDate: string, locale: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString(locale === 'hi' ? 'hi-IN' : 'en-IN', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  });
}

function formatCompactINR(val: number): string {
  if (val >= 100000) return `₹${(val / 100000).toFixed(1)}L`;
  if (val >= 1000) return `₹${Math.round(val / 1000)}k`;
  return `₹${Math.round(val)}`;
}

interface PurchaseTrendAreaChartProps {
  data: DailyClassificationPoint[];
  sevenDayTotal: number;
  loading?: boolean;
}

export function PurchaseTrendAreaChart({
  data,
  sevenDayTotal,
  loading = false,
}: PurchaseTrendAreaChartProps) {
  const { t, locale } = useI18n();
  const [activeDayIdx, setActiveDayIdx] = useState<number | null>(null);
  const [focusedCls, setFocusedCls] = useState<PurchaseClassification | null>(null);

  const svgWidth = 640;
  const svgHeight = 220;
  const padLeft = 52;
  const padRight = 18;
  const padTop = 16;
  const padBottom = 30;
  const plotW = svgWidth - padLeft - padRight;
  const plotH = svgHeight - padTop - padBottom;

  const activeSeriesList = useMemo(
    () =>
      focusedCls
        ? [focusedCls]
        : [...PURCHASE_CLASSIFICATIONS],
    [focusedCls]
  );

  const { yMax, yTicks, xPositions, stackedPolygons } = useMemo(() => {
    const n = Math.max(data.length, 2);
    const maxDayVal = Math.max(
      1000,
      ...data.map((d) =>
        focusedCls ? d.byClassification[focusedCls] || 0 : d.total || 0
      )
    );
    // Round up cleanly to nice step
    const mag = Math.pow(10, Math.floor(Math.log10(maxDayVal)));
    const niceMax = Math.ceil((maxDayVal * 1.15) / (mag / 2)) * (mag / 2);
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((frac) => Math.round(niceMax * frac));

    const xs = data.map((_, i) =>
      data.length <= 1 ? padLeft + plotW / 2 : padLeft + (i / (n - 1)) * plotW
    );

    const cumulativeBase = new Array<number>(data.length).fill(0);
    const polygons: Array<{
      cls: PurchaseClassification;
      areaPath: string;
      linePath: string;
      seriesTotal: number;
    }> = [];

    for (const cls of activeSeriesList) {
      const lowerY: number[] = [];
      const upperPoints: Array<{ x: number; y: number }> = [];
      let seriesTotal = 0;

      for (let i = 0; i < data.length; i++) {
        const val = data[i]?.byClassification?.[cls] || 0;
        seriesTotal += val;
        const lowVal = cumulativeBase[i];
        const highVal = lowVal + val;
        cumulativeBase[i] = highVal;

        const yLow = padTop + plotH - (lowVal / niceMax) * plotH;
        const yHigh = padTop + plotH - (highVal / niceMax) * plotH;
        lowerY.push(yLow);
        upperPoints.push({ x: xs[i], y: yHigh });
      }

      if (upperPoints.length === 0) continue;

      const linePath = upperPoints
        .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
        .join(' ');

      const lowerReturn = upperPoints
        .map((pt, idx) => ({ x: pt.x, y: lowerY[idx] }))
        .reverse()
        .map((pt) => `L ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
        .join(' ');

      const areaPath = `${linePath} ${lowerReturn} Z`;
      polygons.push({ cls, areaPath, linePath, seriesTotal });
    }

    return { yMax: niceMax, yTicks: ticks, xPositions: xs, stackedPolygons: polygons };
  }, [data, activeSeriesList, focusedCls, plotW, plotH]);

  const seriesTotalsByCls = useMemo(() => {
    const totals: Record<PurchaseClassification, number> = {
      Dairy: 0,
      Mandi: 0,
      Grocery: 0,
      Housekeeping: 0,
      'Mineral Water': 0,
      Gas: 0,
      Koyla: 0,
      Other: 0,
    };
    for (const d of data) {
      for (const cls of PURCHASE_CLASSIFICATIONS) {
        totals[cls] += d.byClassification[cls] || 0;
      }
    }
    return totals;
  }, [data]);

  const activePoint = activeDayIdx !== null ? data[activeDayIdx] : null;
  const activeBreakdown = useMemo(() => {
    if (!activePoint) return [];
    return PURCHASE_CLASSIFICATIONS.map((cls) => ({
      cls,
      amount: activePoint.byClassification[cls] || 0,
    }))
      .filter((entry) => entry.amount > 0)
      .sort((a, b) => b.amount - a.amount);
  }, [activePoint]);

  const clsLabel = (cls: PurchaseClassification) =>
    t(`purchases.monthlyAnalytics.classifications.${CLASSIFICATION_META[cls].i18nKey}`) || cls;

  return (
    <div className="bg-white rounded-2xl border border-stone-200/80 shadow-xs p-3.5 sm:p-4 flex flex-col justify-between min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-2 pb-2 border-b border-stone-100">
        <div className="min-w-0">
          <h3 className="text-xs sm:text-sm font-bold text-stone-900">
            {t('purchases.monthlyAnalytics.sevenDayTitle')}
          </h3>
          <p className="text-[11px] text-stone-500">
            {t('purchases.monthlyAnalytics.sevenDaySubtitle')}
          </p>
        </div>
        <div className="text-right shrink-0">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-stone-400 block">
            {t('purchases.monthlyAnalytics.last7DaysTotal')}
          </span>
          <span className="text-sm font-black font-mono text-stone-900">
            {loading ? '—' : formatINR(sevenDayTotal)}
          </span>
        </div>
      </div>

      {/* Responsive SVG Stacked Area Chart */}
      <div
        className="relative mt-2 w-full"
        onMouseLeave={() => setActiveDayIdx(null)}
      >
        <svg
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="w-full h-auto block select-none overflow-visible"
          role="img"
          aria-label={t('purchases.monthlyAnalytics.sevenDayTitle')}
        >
          {/* Horizontal gridlines + Y-axis labels */}
          {yTicks.map((tickVal, idx) => {
            const y = padTop + plotH - (tickVal / yMax) * plotH;
            return (
              <g key={idx}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={svgWidth - padRight}
                  y2={y}
                  stroke={idx === 0 ? '#d6d3d1' : '#f5f5f4'}
                  strokeWidth={1}
                  strokeDasharray={idx === 0 ? undefined : '3 3'}
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-stone-400 font-mono text-[10px]"
                >
                  {formatCompactINR(tickVal)}
                </text>
              </g>
            );
          })}

          {/* Stacked Area Series */}
          {stackedPolygons.map(({ cls, areaPath, linePath }) => {
            const meta = CLASSIFICATION_META[cls];
            return (
              <g key={cls}>
                <path
                  d={areaPath}
                  fill={meta.color}
                  fillOpacity={0.38}
                  className="transition-opacity duration-200"
                />
                <path
                  d={linePath}
                  fill="none"
                  stroke={meta.stroke}
                  strokeWidth={1.75}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              </g>
            );
          })}

          {/* Active Day Vertical Guide & Dots */}
          {activeDayIdx !== null && xPositions[activeDayIdx] !== undefined && (
            <line
              x1={xPositions[activeDayIdx]}
              y1={padTop}
              x2={xPositions[activeDayIdx]}
              y2={padTop + plotH}
              stroke="#b45309"
              strokeWidth={1.25}
              strokeDasharray="3 3"
            />
          )}

          {/* X-axis Labels */}
          {data.map((d, i) => (
            <text
              key={d.date}
              x={xPositions[i]}
              y={svgHeight - 8}
              textAnchor="middle"
              className={`text-[10.5px] font-medium ${
                activeDayIdx === i ? 'fill-amber-800 font-bold' : 'fill-stone-500'
              }`}
            >
              {formatAxisDate(d.date, locale)}
            </text>
          ))}

          {/* Interactive Column Hit Areas */}
          {data.map((d, i) => {
            const colWidth = plotW / Math.max(data.length, 1);
            const rectX = xPositions[i] - colWidth / 2;
            const totalVal = focusedCls
              ? d.byClassification[focusedCls] || 0
              : d.total || 0;
            const dotY = padTop + plotH - (totalVal / yMax) * plotH;
            return (
              <g key={`hit-${d.date}`}>
                {activeDayIdx === i && (
                  <circle
                    cx={xPositions[i]}
                    cy={dotY}
                    r={4.5}
                    fill="#d97706"
                    stroke="#ffffff"
                    strokeWidth={2}
                  />
                )}
                <rect
                  x={rectX}
                  y={padTop}
                  width={colWidth}
                  height={plotH + padBottom}
                  fill="transparent"
                  className="cursor-pointer outline-none"
                  tabIndex={0}
                  aria-label={`${formatAxisDate(d.date, locale)}: ${formatINR(totalVal)}`}
                  onMouseEnter={() => setActiveDayIdx(i)}
                  onFocus={() => setActiveDayIdx(i)}
                  onClick={() => setActiveDayIdx((prev) => (prev === i ? null : i))}
                />
              </g>
            );
          })}
        </svg>

        {/* Interactive Tooltip Strip (Rendered inside container — zero viewport clipping) */}
        {activePoint && (
          <div className="mt-2 rounded-xl border border-amber-200/90 bg-amber-50/75 px-3 py-2 text-xs animate-in fade-in duration-100">
            <div className="flex items-center justify-between gap-2 pb-1 border-b border-amber-200/60">
              <span className="font-bold text-stone-900">
                {formatAxisDate(activePoint.date, locale)}
              </span>
              <span className="font-mono font-black text-amber-900">
                {formatINR(
                  focusedCls
                    ? activePoint.byClassification[focusedCls] || 0
                    : activePoint.total
                )}
              </span>
            </div>
            {activeBreakdown.length > 0 ? (
              <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1.5">
                {activeBreakdown.map(({ cls, amount }) => (
                  <span key={cls} className="inline-flex items-center gap-1.5 text-[11px]">
                    <span
                      className="h-2 w-2 rounded-full shrink-0"
                      style={{ backgroundColor: CLASSIFICATION_META[cls].color }}
                    />
                    <span className="text-stone-600">{clsLabel(cls)}:</span>
                    <span className="font-mono font-bold text-stone-900">
                      {formatINR(amount)}
                    </span>
                  </span>
                ))}
              </div>
            ) : (
              <div className="text-[11px] text-stone-500 pt-1">
                {t('purchases.monthlyAnalytics.noDayPurchases')}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Classification Legend Chips (8 Series, Click to Isolate) */}
      <div className="mt-2.5 pt-2.5 border-t border-stone-100 flex flex-wrap gap-1.5">
        {PURCHASE_CLASSIFICATIONS.map((cls) => {
          const meta = CLASSIFICATION_META[cls];
          const isFocused = focusedCls === cls;
          const total = seriesTotalsByCls[cls] || 0;
          return (
            <button
              key={cls}
              type="button"
              onClick={() => setFocusedCls((prev) => (prev === cls ? null : cls))}
              aria-pressed={isFocused}
              className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] font-medium transition-all cursor-pointer ${
                isFocused
                  ? 'border-amber-400 bg-amber-50 text-stone-900 ring-1 ring-amber-400 font-bold'
                  : total > 0
                  ? 'border-stone-200 bg-stone-50/70 text-stone-700 hover:bg-stone-100'
                  : 'border-stone-200/70 bg-white text-stone-400 hover:text-stone-600'
              }`}
            >
              <span
                className="h-2.5 w-2.5 rounded-sm shrink-0"
                style={{ backgroundColor: meta.color }}
              />
              <span>{clsLabel(cls)}</span>
              {total > 0 && (
                <span className="font-mono text-[10px] text-stone-500">
                  {formatCompactINR(total)}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
