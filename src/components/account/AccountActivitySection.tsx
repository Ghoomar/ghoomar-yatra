'use client';

import React, { useState, useRef, useEffect } from 'react';
import { Info, RefreshCw } from 'lucide-react';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import { useI18n } from '@/lib/i18n/context';
import { CountUp } from './MotionPrimitives';
import { ActivitySummaryResult, formatEstimatedDuration } from '@/lib/account/activity';

interface AccountActivitySectionProps {
  activity: ActivitySummaryResult | null;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
}

function InfoTooltip({
  text,
  label,
  desktopAlign = 'end',
}: {
  text: string;
  label: string;
  desktopAlign?: 'start' | 'end';
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="static sm:relative inline-flex items-center">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        onFocus={() => setOpen(true)}
        onBlur={(e) => {
          if (!wrapRef.current?.contains(e.relatedTarget as Node)) {
            setOpen(false);
          }
        }}
        className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[#82766C] hover:text-[#98252A] focus-visible:text-[#98252A] transition-colors cursor-pointer"
      >
        <Info className="h-3.5 w-3.5" strokeWidth={1.6} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="tooltip"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.16 }}
            className={`absolute left-0 right-auto top-full mt-2 z-20 w-64 max-w-[calc(100vw-2.5rem)] rounded-lg border border-[#E8DED0] bg-[#FFFCF6] px-3 py-2.5 text-[11px] leading-relaxed normal-case tracking-normal text-[#29231F] shadow-sm ${
              desktopAlign === 'start' ? 'sm:left-0 sm:right-auto' : 'sm:right-0 sm:left-auto'
            }`}
          >
            {text}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function AccountActivitySection({
  activity,
  loading,
  error,
  onRetry,
}: AccountActivitySectionProps) {
  const { locale, t } = useI18n();
  const prefersReducedMotion = useReducedMotion();
  const isHindi = locale === 'hi';

  const displayHeadingClass = isHindi
    ? 'font-sans font-semibold tracking-tight leading-[1.3]'
    : 'font-[family-name:var(--font-cormorant-garamond),Georgia,serif] font-semibold tracking-[-0.01em] leading-[1.08]';

  const displayNumberClass = isHindi
    ? 'font-sans font-semibold tabular-nums leading-[1.2]'
    : 'font-[family-name:var(--font-cormorant-garamond),Georgia,serif] font-semibold tabular-nums leading-[0.98] tracking-[-0.02em]';

  const hasTimeSeries = Boolean(
    activity?.timeSeriesAvailable &&
      activity.estimatedActiveMinutes30d !== null &&
      activity.estimatedActiveMinutes7d !== null
  );

  const moduleName = activity?.mostUsedModule
    ? t(activity.mostUsedModule.labelKey)
    : null;

  const dailyBars = activity?.daily7d ?? [];
  const maxDailyMinutes = Math.max(
    ...dailyBars.map((b) => b.minutes),
    1
  );

  return (
    <section
      aria-labelledby="account-activity-heading"
      data-jaali-quiet-zone="activity"
      className="min-w-0"
    >
      <div className="relative mb-6 flex items-baseline justify-between gap-4 border-b border-[#E8DED0] pb-4">
        <div className="min-w-0">
          <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-[#82766C] mb-1.5">
            {t('account.activity.sectionEyebrow')}
          </p>
          <h2
            id="account-activity-heading"
            className={`${displayHeadingClass} text-[1.95rem] @[920px]/courtyard:text-[2.25rem] text-[#29231F]`}
          >
            {t('account.activity.sectionTitle')}
          </h2>
        </div>
        {hasTimeSeries && (
          <InfoTooltip
            text={t('account.activity.estimatedTooltip')}
            label={t('account.activity.infoLabel')}
          />
        )}
      </div>

      {loading ? (
        <div className="py-10 space-y-5" aria-busy="true" aria-label={t('account.activity.loading')}>
          <div className="h-12 w-40 rounded bg-[#E8DED0]/55 animate-pulse" />
          <div className="h-3.5 w-64 max-w-full rounded bg-[#E8DED0]/45 animate-pulse" />
          <div className="h-px w-full bg-[#E8DED0]" />
          <div className="grid grid-cols-2 gap-6 pt-1">
            <div className="h-8 w-24 rounded bg-[#E8DED0]/45 animate-pulse" />
            <div className="h-8 w-32 rounded bg-[#E8DED0]/45 animate-pulse" />
          </div>
        </div>
      ) : error ? (
        <div className="py-8 flex flex-col items-start gap-3">
          <p className="text-sm text-[#82766C] leading-relaxed">
            {t('account.activity.errorLoad')}
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-2 border-b border-[#98252A]/50 pb-0.5 text-xs font-medium text-[#98252A] hover:border-[#98252A] transition-colors cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t('account.activity.retry')}
          </button>
        </div>
      ) : hasTimeSeries && activity ? (
        <div>
          {/* Asymmetric editorial spread: 30d hero figure on left, 7d + module stacked on right */}
          <div className="grid grid-cols-1 @[640px]/courtyard:grid-cols-12 gap-y-7 @[640px]/courtyard:gap-x-8 items-start">
            <div className="@[640px]/courtyard:col-span-6 pb-6 @[640px]/courtyard:pb-0 border-b @[640px]/courtyard:border-b-0 @[640px]/courtyard:border-r border-[#E8DED0] @[640px]/courtyard:pr-8">
              <div className={`${displayNumberClass} text-[3.1rem] @[920px]/courtyard:text-[3.75rem] text-[#29231F]`}>
                <CountUp
                  value={activity.estimatedActiveMinutes30d ?? 0}
                  formatter={(n) => formatEstimatedDuration(n, locale)}
                />
              </div>
              <div className="mt-2.5 flex items-center gap-1.5 text-xs text-[#82766C] leading-snug">
                <span>{t('account.activity.estimated30dLabel')}</span>
              </div>
            </div>

            <div className="@[640px]/courtyard:col-span-6 grid grid-cols-2 @[640px]/courtyard:grid-cols-1 gap-x-5 gap-y-6">
              <div>
                <div className={`${displayNumberClass} text-[1.9rem] @[920px]/courtyard:text-[2.2rem] text-[#29231F]`}>
                  <CountUp
                    value={activity.estimatedActiveMinutes7d ?? 0}
                    formatter={(n) => formatEstimatedDuration(n, locale)}
                    durationMs={600}
                  />
                </div>
                <p className="mt-1.5 text-[11px] sm:text-xs text-[#82766C] leading-snug">
                  {t('account.activity.estimated7dLabel')}
                </p>
              </div>

              <div className="@[640px]/courtyard:border-t @[640px]/courtyard:border-[#E8DED0] @[640px]/courtyard:pt-5">
                <p className="text-[11px] sm:text-xs text-[#82766C] leading-snug">
                  {activity.mostUsedModule?.source === 'workspace_actions'
                    ? t('account.activity.mostActiveAreaLabel')
                    : t('account.activity.mostUsedModuleLabel')}
                </p>
                <p className={`${displayHeadingClass} mt-1 text-[1.25rem] @[920px]/courtyard:text-[1.45rem] text-[#98252A] break-words`}>
                  {moduleName ?? t('account.activity.noModuleYet')}
                </p>
              </div>
            </div>
          </div>

          {/* Minimalist 7-day fine-line bar visualization aligned to Asia/Kolkata */}
          {dailyBars.length === 7 && (
            <div className="mt-9 pt-6 border-t border-[#E8DED0]">
              <div className="flex items-center justify-between gap-2 mb-5">
                <p className="text-[10px] font-medium uppercase tracking-[0.18em] text-[#82766C]">
                  {t('account.activity.dailyRhythmLabel')}
                </p>
              </div>
              <div
                className="flex items-end justify-between gap-3 h-20 px-1"
                role="img"
                aria-label={`${t('account.activity.dailyRhythmLabel')}: ${dailyBars
                  .map((b) =>
                    t('account.activity.dailyBarTooltip', {
                      date: b.dateKey,
                      duration: formatEstimatedDuration(b.minutes, locale),
                    })
                  )
                  .join(', ')}`}
              >
                {dailyBars.map((bucket, idx) => {
                  const isToday = idx === dailyBars.length - 1;
                  const pct = bucket.minutes > 0 ? Math.max(10, Math.round((bucket.minutes / maxDailyMinutes) * 100)) : 4;
                  const labelText = t('account.activity.dailyBarTooltip', {
                    date: bucket.dateKey,
                    duration: formatEstimatedDuration(bucket.minutes, locale),
                  });

                  return (
                    <div
                      key={bucket.dateKey}
                      className="flex flex-1 flex-col items-center justify-end h-full gap-2 group"
                      title={labelText}
                    >
                      <div className="flex-1 w-full flex items-end justify-center">
                        <motion.span
                          style={{ height: `${pct}%` }}
                          className={`block w-[3px] rounded-full origin-bottom will-change-transform ${
                            bucket.minutes === 0
                              ? 'bg-[#E8DED0]'
                              : isToday
                                ? 'bg-[#98252A]'
                                : 'bg-[#D6AF61]'
                          }`}
                          initial={prefersReducedMotion ? { scaleY: 1 } : { scaleY: 0 }}
                          animate={{ scaleY: 1 }}
                          transition={{
                            duration: 0.6,
                            delay: 0.14 + idx * 0.04,
                            ease: [0.22, 1, 0.36, 1],
                          }}
                        />
                      </div>
                      <span
                        className={`text-[10px] tabular-nums ${
                          isToday ? 'text-[#29231F] font-semibold' : 'text-[#82766C]'
                        }`}
                      >
                        {bucket.dayNumber}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Honest editorial empty state when live DB lacks time-series heartbeat rows */
        <div className="py-2 space-y-6">
          {moduleName && (
            <div className="pb-6 border-b border-[#E8DED0]">
              <div className="relative flex items-center gap-1.5 text-[11px] uppercase tracking-[0.16em] text-[#82766C]">
                <span>{t('account.activity.mostActiveAreaLabel')}</span>
                <InfoTooltip
                  text={t('account.activity.mostActiveAreaTooltip')}
                  label={t('account.activity.infoLabel')}
                  desktopAlign="start"
                />
              </div>
              <p
                className={`${displayHeadingClass} mt-2.5 text-[2.25rem] @[920px]/courtyard:text-[2.65rem] text-[#98252A] break-words`}
              >
                {moduleName}
              </p>
            </div>
          )}

          <div className="max-w-lg space-y-2.5 border-l-2 border-[#D6AF61]/65 pl-4 py-0.5">
            {!moduleName && (
              <p className={`${displayHeadingClass} text-[1.45rem] @[920px]/courtyard:text-[1.65rem] text-[#29231F]`}>
                {t('account.activity.emptyTitle')}
              </p>
            )}
            <p className="text-[13px] leading-[1.75] text-[#82766C]">
              {moduleName
                ? t('account.activity.emptyWithModuleNote')
                : t('account.activity.emptyDescription')}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
