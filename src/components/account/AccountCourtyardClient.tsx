'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Image from 'next/image';
import { motion, useReducedMotion } from 'motion/react';
import { useAppRole } from '@/components/layout/AppShell';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { ActivitySummaryResult } from '@/lib/account/activity';
import { CourtyardParallaxImage, SplitText } from './MotionPrimitives';
import {
  ClosingMotif,
  JaaliWatermark,
  OrnamentalDivider,
} from './RajasthaniMotifs';
import { AccountActivitySection } from './AccountActivitySection';
import { AccountPreferencesSection } from './AccountPreferencesSection';

interface AccountMeResponse {
  profile: {
    id: string;
    full_name: string | null;
    email: string | null;
    phone: string | null;
    locale: 'en' | 'hi';
    role: {
      id: string;
      name: string;
      name_hi: string | null;
    } | null;
  };
  activity: ActivitySummaryResult;
}

export function AccountCourtyardClient() {
  const { profile: shellProfile, actualRole, user } = useAppRole();
  const { locale, t } = useI18n();
  const prefersReducedMotion = useReducedMotion();
  const isHindi = locale === 'hi';

  const [accountData, setAccountData] = useState<AccountMeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const loadAccount = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const res = await fetch('/api/account/me', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as AccountMeResponse;
      setAccountData(data);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAccount();
  }, [loadAccount]);

  const fullName =
    accountData?.profile.full_name?.trim() ||
    shellProfile?.full_name?.trim() ||
    t('account.hero.fallbackName');

  const rawRole = accountData?.profile.role;
  const roleDisplay = rawRole
    ? getLocalizedMasterName(rawRole, locale) || t(`navigation.roles.${rawRole.name}`)
    : t(`navigation.roles.${actualRole}`);

  const contactEmail = accountData?.profile.email ?? shellProfile?.email ?? user?.email ?? null;
  const contactPhone = accountData?.profile.phone ?? shellProfile?.phone ?? null;

  const displaySerifClass = isHindi
    ? 'font-sans font-semibold leading-[1.22] tracking-normal'
    : 'font-[family-name:var(--font-cormorant-garamond),Georgia,serif] font-semibold leading-[1.03] tracking-[-0.015em]';

  const footerWordmarkClass = isHindi
    ? 'font-sans font-semibold tracking-[0.06em]'
    : 'font-[family-name:var(--font-cormorant-garamond),Georgia,serif] font-semibold tracking-[0.14em] uppercase';

  return (
    <div className="@container/courtyard bg-[#F8F4EC] text-[#29231F] -m-3 sm:-m-4 md:-m-6 px-3.5 pt-3.5 pb-8 sm:px-6 sm:pt-6 md:px-8 md:pt-7 min-h-[calc(100vh-4rem)] overflow-x-clip">
      <div className="mx-auto w-full max-w-[1280px] min-w-0">
        <div className="space-y-10 @[920px]/courtyard:space-y-12 pb-10 @[920px]/courtyard:pb-14">
          {/* ==========================================================
              SECTION 1 — THE GRAND COURTYARD HERO
              Sidebar-aware @container breakpoint at 920px available width:
              - < 920px: Immersive full-width photo-dominant hero (4 elements only)
              - >= 920px: Asymmetric 40% warm ivory heritage panel + 60% unobstructed courtyard photo
              ========================================================== */}
          <section
            aria-label={t('account.hero.eyebrow')}
            className="relative overflow-hidden rounded-2xl border border-[#E8DED0] bg-[#FFFCF6] shadow-[0_12px_40px_-24px_rgba(41,35,31,0.28)] grid grid-cols-1 @[920px]/courtyard:grid-cols-[2fr_3fr]"
          >
            {/* Courtyard Photograph — full bleed on narrow widths, exact 60% right side on desktop */}
            <div className="relative col-span-1 @[920px]/courtyard:order-2 h-[286px] sm:h-[316px] @[920px]/courtyard:h-[360px] w-full">
              <CourtyardParallaxImage
                src="/images/yatra-frontyard.png"
                alt={t('account.hero.courtyardAlt')}
                className="h-full w-full"
                imageClassName="object-[46%_46%] @[920px]/courtyard:object-[54%_48%]"
              />

              {/* Subtle warm bottom-left gradient vignette (mobile/tablet only) */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-[#29231F]/80 via-[#29231F]/22 to-transparent @[920px]/courtyard:hidden"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-3/5 bg-gradient-to-t from-[#29231F]/68 via-[#29231F]/16 to-transparent @[920px]/courtyard:hidden"
              />

              {/* MOBILE & TABLET OVERLAY (< 920px) — Strictly 4 clean elements over photo */}
              <div className="absolute inset-0 flex flex-col justify-end p-5 sm:p-6 @[920px]/courtyard:hidden">
                <div className="flex flex-col items-start gap-2.5 max-w-[92%]">
                  {/* 1. Complete, uncropped yatra-logo.png square artwork */}
                  <motion.div
                    initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.55, delay: 0.16, ease: [0.22, 1, 0.36, 1] }}
                    className="relative h-[76px] w-[76px] sm:h-[84px] sm:w-[84px] shrink-0 overflow-hidden rounded-md shadow-[0_8px_22px_-8px_rgba(0,0,0,0.48)]"
                  >
                    <Image
                      src="/images/yatra-logo.png"
                      alt={t('account.hero.logoAlt')}
                      width={168}
                      height={168}
                      sizes="84px"
                      className="h-full w-full object-contain"
                    />
                  </motion.div>

                  {/* 2. Editorial serif greeting */}
                  <SplitText
                    as="h1"
                    text={t('account.hero.greeting')}
                    delay={0.28}
                    className={`${displaySerifClass} ${isHindi ? 'text-[1.9rem] sm:text-[2.15rem]' : 'text-[2.05rem] sm:text-[2.4rem]'} text-[#FFFCF6] drop-shadow-[0_2px_10px_rgba(0,0,0,0.3)]`}
                  />

                  {/* 3 & 4. Full Name + subtle Role designation */}
                  <motion.div
                    initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, delay: 0.48, ease: [0.22, 1, 0.36, 1] }}
                    className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-[#FFFCF6]"
                  >
                    <span className="text-[15px] sm:text-base font-medium tracking-[0.01em]">
                      {fullName}
                    </span>
                    <span aria-hidden="true" className="text-[#D6AF61]/90 text-xs">
                      ·
                    </span>
                    <span className="text-xs font-normal tracking-[0.06em] uppercase text-[#F8F4EC]/85">
                      {roleDisplay}
                    </span>
                  </motion.div>
                </div>
              </div>
            </div>

            {/* DESKTOP 40% WARM IVORY HERITAGE PANEL (>= 920px) — Three calm beats */}
            <div className="hidden @[920px]/courtyard:flex @[920px]/courtyard:col-span-1 @[920px]/courtyard:order-1 relative flex-col justify-between bg-[#FFFCF6] px-8 py-8 xl:px-10 xl:py-9 overflow-hidden">
              {/* Ultra-subtle Rajasthani jaali SVG watermark anchored in open lower-right corner */}
              <JaaliWatermark className="absolute -right-16 -bottom-16 h-64 w-64 opacity-[0.15]" />

              {/* Beat 1: Prominent uncropped logo + subtle eyebrow lockup */}
              <motion.div
                initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, delay: 0.16, ease: [0.22, 1, 0.36, 1] }}
                className="relative z-10 flex items-center gap-4"
              >
                <div className="relative h-[80px] w-[80px] xl:h-[88px] xl:w-[88px] shrink-0 overflow-hidden rounded-md shadow-[0_6px_18px_-10px_rgba(41,35,31,0.32)]">
                  <Image
                    src="/images/yatra-logo.png"
                    alt={t('account.hero.logoAlt')}
                    width={176}
                    height={176}
                    sizes="88px"
                    className="h-full w-full object-contain"
                  />
                </div>
                <div className="min-w-0">
                  <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-[#82766C] leading-snug">
                    {t('account.hero.eyebrow').split('·')[0]?.trim()}
                  </p>
                  <div className="my-1.5 h-px w-8 bg-[#D6AF61]/80" aria-hidden="true" />
                  <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-[#98252A]/85 leading-snug">
                    {t('account.hero.eyebrow').split('·')[1]?.trim() || ''}
                  </p>
                </div>
              </motion.div>

              {/* Beat 2: Editorial serif greeting + quiet subtitle */}
              <div className="relative z-10 my-auto py-4">
                <SplitText
                  as="h1"
                  text={t('account.hero.greeting')}
                  delay={0.28}
                  className={`${displaySerifClass} ${
                    isHindi
                      ? 'text-[2.1rem] xl:text-[2.4rem] whitespace-nowrap'
                      : 'text-[2.75rem] xl:text-[3.1rem]'
                  } text-[#29231F]`}
                />
                <motion.p
                  initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.5, delay: 0.48 }}
                  className="mt-2.5 text-[13px] tracking-[0.02em] text-[#82766C]"
                >
                  {t('account.hero.subtitle')}
                </motion.p>
              </div>

              {/* Beat 3: Full Name & refined Role designation */}
              <motion.div
                initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.55, delay: 0.55, ease: [0.22, 1, 0.36, 1] }}
                className="relative z-10 flex items-center gap-3 pt-4 border-t border-[#E8DED0]"
              >
                <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[#98252A]/85 shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#29231F] truncate">
                    {fullName}
                  </p>
                  <p className="mt-0.5 text-[11px] uppercase tracking-[0.14em] text-[#82766C] truncate">
                    {roleDisplay}
                  </p>
                </div>
              </motion.div>
            </div>
          </section>

          {/* Signature animated gold Rajasthani hairline divider */}
          <OrnamentalDivider delay={0.28} className="px-2 sm:px-6" />

          {/* ==========================================================
              SECTIONS 2 & 3 — 7/12 ACTIVITY + 5/12 PREFERENCES & SECURITY
              Calm editorial surface, hairline dividers, zero SaaS cards
              ========================================================== */}
          <div className="grid grid-cols-1 @[920px]/courtyard:grid-cols-12 gap-y-12 @[920px]/courtyard:gap-x-12 xl:gap-x-16 px-1 sm:px-2">
            <div className="@[920px]/courtyard:col-span-7 min-w-0">
              <AccountActivitySection
                activity={accountData?.activity ?? null}
                loading={loading}
                error={error}
                onRetry={loadAccount}
              />
            </div>

            <div className="@[920px]/courtyard:col-span-5 min-w-0 @[920px]/courtyard:border-l @[920px]/courtyard:border-[#E8DED0] @[920px]/courtyard:pl-10 xl:@[920px]/courtyard:pl-12 pt-10 border-t border-[#E8DED0] @[920px]/courtyard:pt-0 @[920px]/courtyard:border-t-0">
              <AccountPreferencesSection
                contactEmail={contactEmail}
                contactPhone={contactPhone}
              />
            </div>
          </div>

          {/* ==========================================================
              SECTION 4 — CLOSING BRAND SIGNATURE
              ========================================================== */}
          <footer className="pt-4">
            <OrnamentalDivider delay={0.45} className="px-6 sm:px-16 mb-7" />
            <div className="flex flex-col items-center text-center gap-2">
              <p className={`${footerWordmarkClass} text-lg sm:text-xl text-[#98252A]`}>
                {t('account.footer.brandName')}
              </p>
              <ClosingMotif />
              <p className="text-[11px] tracking-[0.16em] uppercase text-[#82766C]">
                {t('account.footer.tagline')}
              </p>
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
}
