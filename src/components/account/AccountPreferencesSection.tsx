'use client';

import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import { Check, Eye, EyeOff, Lock, ChevronDown, AlertCircle } from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { Locale } from '@/locales';
import {
  validatePasswordChange,
  PasswordValidationErrorCode,
} from '@/lib/account/password-policy';
import { PasskeysSubsection } from './PasskeysSubsection';

interface AccountPreferencesSectionProps {
  contactEmail: string | null;
  contactPhone: string | null;
}

export function AccountPreferencesSection({
  contactEmail,
  contactPhone,
}: AccountPreferencesSectionProps) {
  const { locale, setLocale, t } = useI18n();
  const prefersReducedMotion = useReducedMotion();
  const isHindi = locale === 'hi';

  const displayHeadingClass = isHindi
    ? 'font-sans font-semibold tracking-tight leading-[1.3]'
    : 'font-[family-name:var(--font-cormorant-garamond),Georgia,serif] font-semibold tracking-[-0.01em] leading-[1.08]';

  // Language switcher state
  const [langStatus, setLangStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, []);

  const handleSelectLocale = async (next: Locale) => {
    if (next === locale) return;
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    setLangStatus('saving');
    try {
      const result = await setLocale(next);
      if (result?.ok === true) {
        setLangStatus('saved');
        savedTimerRef.current = setTimeout(() => setLangStatus('idle'), 2600);
      } else {
        setLangStatus('error');
      }
    } catch {
      setLangStatus('error');
    }
  };

  // Password accordion state (initially collapsed)
  const [passwordOpen, setPasswordOpen] = useState(false);
  const toggleBtnRef = useRef<HTMLButtonElement>(null);
  const currentInputRef = useRef<HTMLInputElement>(null);
  const newInputRef = useRef<HTMLInputElement>(null);
  const confirmInputRef = useRef<HTMLInputElement>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<'currentPassword' | 'newPassword' | 'confirmPassword', string>>
  >({});
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState(false);

  const errorMessageForCode = (code: string | undefined): string => {
    switch (code as PasswordValidationErrorCode | 'currentPasswordIncorrect' | 'unauthenticated' | 'updateFailed') {
      case 'currentRequired':
        return t('account.security.errors.currentRequired');
      case 'newRequired':
        return t('account.security.errors.newRequired');
      case 'newTooShort':
        return t('account.security.errors.newTooShort');
      case 'confirmRequired':
        return t('account.security.errors.confirmRequired');
      case 'mismatch':
        return t('account.security.errors.mismatch');
      case 'sameAsCurrent':
        return t('account.security.errors.sameAsCurrent');
      case 'currentPasswordIncorrect':
        return t('account.security.errors.currentPasswordIncorrect');
      case 'unauthenticated':
        return t('account.security.errors.unauthenticated');
      default:
        return t('account.security.errors.updateFailed');
    }
  };

  const resetPasswordForm = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShowCurrent(false);
    setShowNew(false);
    setShowConfirm(false);
    setFieldErrors({});
    setFormError(null);
  };

  const handleToggleAccordion = () => {
    if (passwordOpen) {
      resetPasswordForm();
      setPasswordOpen(false);
    } else {
      setFormSuccess(false);
      setFormError(null);
      setFieldErrors({});
      setPasswordOpen(true);
    }
  };

  const focusFirstInvalid = (errs: {
    currentPassword?: string;
    newPassword?: string;
    confirmPassword?: string;
  }) => {
    if (errs.currentPassword) {
      currentInputRef.current?.focus();
    } else if (errs.newPassword) {
      newInputRef.current?.focus();
    } else if (errs.confirmPassword) {
      confirmInputRef.current?.focus();
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(false);

    const check = validatePasswordChange({
      currentPassword,
      newPassword,
      confirmPassword,
    });

    if (!check.valid) {
      const nextErrors: typeof fieldErrors = {};
      if (check.errors.currentPassword) {
        nextErrors.currentPassword = errorMessageForCode(check.errors.currentPassword);
      }
      if (check.errors.newPassword) {
        nextErrors.newPassword = errorMessageForCode(check.errors.newPassword);
      }
      if (check.errors.confirmPassword) {
        nextErrors.confirmPassword = errorMessageForCode(check.errors.confirmPassword);
      }
      setFieldErrors(nextErrors);
      focusFirstInvalid(nextErrors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);

    try {
      const res = await fetch('/api/account/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword,
          newPassword,
          confirmPassword,
        }),
      });

      const data = await res.json().catch(() => null);

      if (!res.ok || !data?.success) {
        const msg = errorMessageForCode(data?.errorCode);
        if (data?.errorCode === 'currentPasswordIncorrect') {
          setFieldErrors({ currentPassword: msg });
          currentInputRef.current?.focus();
        } else {
          setFormError(msg);
        }
        return;
      }

      resetPasswordForm();
      setFormSuccess(true);
      setPasswordOpen(false);
      requestAnimationFrame(() => toggleBtnRef.current?.focus());
    } catch {
      setFormError(t('account.security.errors.updateFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const signInContact = contactPhone || contactEmail;

  return (
    <section
      aria-labelledby="account-preferences-heading"
      className="min-w-0"
    >
      <div data-jaali-quiet-zone="preferences-language">
        <div className="mb-6 border-b border-[#E8DED0] pb-4">
        <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-[#82766C] mb-1.5">
          {t('account.preferences.sectionEyebrow')}
        </p>
        <h2
          id="account-preferences-heading"
          className={`${displayHeadingClass} text-[1.95rem] @[920px]/courtyard:text-[2.25rem] text-[#29231F]`}
        >
          {t('account.preferences.sectionTitle')}
        </h2>
      </div>

      {/* 1. Permanent Language Preference */}
      <div className="pb-7 border-b border-[#E8DED0]">
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-[#29231F]">
              {t('account.preferences.languageTitle')}
            </h3>
            <p className="mt-1 text-xs text-[#82766C] leading-relaxed">
              {t('account.preferences.languageDescription')}
            </p>
          </div>
          <div className="min-w-[60px] text-right shrink-0" role="status" aria-live="polite">
            <AnimatePresence mode="wait">
              {langStatus === 'saving' && (
                <motion.span
                  key="saving"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="text-[11px] text-[#82766C]"
                >
                  {t('account.preferences.saving')}
                </motion.span>
              )}
              {langStatus === 'saved' && (
                <motion.span
                  key="saved"
                  initial={{ opacity: 0, y: 2 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#98252A]"
                >
                  <Check className="h-3 w-3" strokeWidth={2.2} />
                  {t('account.preferences.saved')}
                </motion.span>
              )}
              {langStatus === 'error' && (
                <motion.span
                  key="error"
                  initial={{ opacity: 0, y: 2 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800"
                >
                  <AlertCircle className="h-3 w-3 shrink-0" strokeWidth={2} />
                  {t('account.preferences.saveFailed')}
                </motion.span>
              )}
            </AnimatePresence>
          </div>
        </div>

        <div
          role="radiogroup"
          aria-label={t('account.preferences.languageGroupLabel')}
          className="grid grid-cols-2 gap-3"
        >
          {([
            {
              code: 'en' as Locale,
              glyph: t('account.preferences.englishGlyph'),
              label: t('account.preferences.englishLabel'),
              glyphClass: 'font-[family-name:var(--font-cormorant-garamond),Georgia,serif]',
            },
            {
              code: 'hi' as Locale,
              glyph: t('account.preferences.hindiGlyph'),
              label: t('account.preferences.hindiLabel'),
              glyphClass: 'font-sans',
            },
          ]).map((opt) => {
            const active = locale === opt.code;
            return (
              <button
                key={opt.code}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`account-lang-${opt.code}`}
                onClick={() => handleSelectLocale(opt.code)}
                className={`group relative flex flex-col items-start rounded-xl px-4 py-3.5 text-left transition-all duration-200 cursor-pointer border ${
                  active
                    ? 'bg-[#FFFCF6] border-[#98252A]/65 shadow-[0_1px_12px_-4px_rgba(152,37,42,0.16)]'
                    : 'bg-transparent border-[#E8DED0] hover:border-[#D6AF61] hover:bg-[#FFFCF6]/60'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span
                    className={`${opt.glyphClass} text-[1.65rem] leading-none font-semibold ${
                      active ? 'text-[#98252A]' : 'text-[#29231F]/70 group-hover:text-[#29231F]'
                    }`}
                  >
                    {opt.glyph}
                  </span>
                  <span
                    className={`h-2 w-2 rounded-full transition-colors ${
                      active ? 'bg-[#E98200]' : 'bg-[#E8DED0]'
                    }`}
                    aria-hidden="true"
                  />
                </div>
                <span
                  className={`mt-2.5 text-sm font-semibold ${
                    active ? 'text-[#29231F]' : 'text-[#29231F]/80'
                  }`}
                >
                  {opt.label}
                </span>
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-5 bottom-[3px] h-[2px] rounded-full bg-gradient-to-r from-[#98252A] to-[#E98200]"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>
      </div>

      {/* 2. Password & Security (Initially Collapsed — In-App Change Password Only) */}
      <div data-jaali-quiet-zone="preferences-security" className="pt-7">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-[#29231F] flex items-center gap-2 whitespace-nowrap">
              <Lock className="h-3.5 w-3.5 text-[#98252A]/80 shrink-0" strokeWidth={1.7} />
              <span>{t('account.security.title')}</span>
            </h3>
          </div>

          <button
            ref={toggleBtnRef}
            type="button"
            data-testid="account-change-password-toggle"
            aria-expanded={passwordOpen}
            aria-controls="account-change-password-panel"
            onClick={handleToggleAccordion}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap border ${
              passwordOpen
                ? 'border-transparent bg-transparent text-[#82766C] hover:text-[#29231F]'
                : 'border-[#E8DED0] bg-[#FFFCF6] text-[#29231F] hover:border-[#98252A]/50 hover:text-[#98252A]'
            }`}
          >
            <span>
              {passwordOpen
                ? t('account.security.cancelButton')
                : t('account.security.changePasswordButton')}
            </span>
            <ChevronDown
              className={`h-3.5 w-3.5 text-[#82766C] transition-transform duration-200 ${
                passwordOpen ? 'rotate-180' : ''
              }`}
            />
          </button>
        </div>

        <p className="mt-1.5 text-xs text-[#82766C] leading-relaxed">
          {t('account.security.summary')}
        </p>

        {signInContact && (
          <p className="mt-2.5 text-[11.5px] text-[#82766C] flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            <span className="shrink-0">{t('account.security.signInContactLabel')}:</span>
            <span className="font-medium text-[#29231F] break-words">{signInContact}</span>
          </p>
        )}

        {/* Calm inline success confirmation */}
        <AnimatePresence>
          {formSuccess && !passwordOpen && (
            <motion.div
              role="status"
              initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.25 }}
              className="mt-4 flex items-start gap-2.5 border-l-2 border-[#98252A] bg-[#FFFCF6] px-3.5 py-2.5 text-xs text-[#29231F]"
            >
              <Check className="h-4 w-4 shrink-0 text-[#98252A] mt-0.5" strokeWidth={2} />
              <div>
                <p className="font-semibold">{t('account.security.successTitle')}</p>
                <p className="mt-0.5 text-[#82766C] leading-relaxed">
                  {t('account.security.successMessage')}
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Smooth inline accordion */}
        <AnimatePresence initial={false}>
          {passwordOpen && (
            <motion.div
              id="account-change-password-panel"
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  resetPasswordForm();
                  setPasswordOpen(false);
                  toggleBtnRef.current?.focus();
                }
              }}
              initial={
                prefersReducedMotion
                  ? { opacity: 1, height: 'auto' }
                  : { opacity: 0, height: 0 }
              }
              animate={{ opacity: 1, height: 'auto' }}
              exit={
                prefersReducedMotion
                  ? { opacity: 0, height: 0 }
                  : { opacity: 0, height: 0 }
              }
              transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
              className="overflow-hidden"
            >
              <form
                onSubmit={handlePasswordSubmit}
                noValidate
                className="mt-5 pt-5 border-t border-[#E8DED0]/80 space-y-4"
              >
                {formError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 border-l-2 border-[#98252A] bg-[#FFFCF6] px-3 py-2 text-xs text-[#98252A]"
                  >
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{formError}</span>
                  </div>
                )}

                <PasswordField
                  inputRef={currentInputRef}
                  id="account-current-password"
                  label={t('account.security.currentPasswordLabel')}
                  placeholder={t('account.security.currentPasswordPlaceholder')}
                  value={currentPassword}
                  onChange={(val) => {
                    setCurrentPassword(val);
                    if (fieldErrors.currentPassword) {
                      setFieldErrors((prev) => ({ ...prev, currentPassword: undefined }));
                    }
                  }}
                  visible={showCurrent}
                  onToggleVisible={() => setShowCurrent((v) => !v)}
                  showLabel={t('account.security.showPassword')}
                  hideLabel={t('account.security.hidePassword')}
                  error={fieldErrors.currentPassword}
                  autoComplete="current-password"
                />

                <PasswordField
                  inputRef={newInputRef}
                  id="account-new-password"
                  label={t('account.security.newPasswordLabel')}
                  placeholder={t('account.security.newPasswordPlaceholder')}
                  value={newPassword}
                  onChange={(val) => {
                    setNewPassword(val);
                    if (fieldErrors.newPassword) {
                      setFieldErrors((prev) => ({ ...prev, newPassword: undefined }));
                    }
                  }}
                  visible={showNew}
                  onToggleVisible={() => setShowNew((v) => !v)}
                  showLabel={t('account.security.showPassword')}
                  hideLabel={t('account.security.hidePassword')}
                  error={fieldErrors.newPassword}
                  autoComplete="new-password"
                />

                <PasswordField
                  inputRef={confirmInputRef}
                  id="account-confirm-password"
                  label={t('account.security.confirmPasswordLabel')}
                  placeholder={t('account.security.confirmPasswordPlaceholder')}
                  value={confirmPassword}
                  onChange={(val) => {
                    setConfirmPassword(val);
                    if (fieldErrors.confirmPassword) {
                      setFieldErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                    }
                  }}
                  visible={showConfirm}
                  onToggleVisible={() => setShowConfirm((v) => !v)}
                  showLabel={t('account.security.showPassword')}
                  hideLabel={t('account.security.hidePassword')}
                  error={fieldErrors.confirmPassword}
                  autoComplete="new-password"
                />

                <div className="flex items-center gap-3 pt-1">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex items-center justify-center rounded-lg bg-[#98252A] px-5 py-2.5 text-xs font-medium text-[#FFFCF6] hover:bg-[#7f1e22] disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    {submitting
                      ? t('account.security.submittingButton')
                      : t('account.security.submitButton')}
                  </button>
                </div>
              </form>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Passkeys (Native Supabase WebAuthn) */}
        <PasskeysSubsection />

        {/* Calm helper note (strictly NO Forgot Password / email reset flow) */}
        <p className="mt-5 text-[11.5px] leading-relaxed text-[#82766C]">
          {t('account.security.forgotHelper')}
        </p>
      </div>
    </section>
  );
}

function PasswordField({
  inputRef,
  id,
  label,
  placeholder,
  value,
  onChange,
  visible,
  onToggleVisible,
  showLabel,
  hideLabel,
  error,
  autoComplete,
}: {
  inputRef?: React.RefObject<HTMLInputElement | null>;
  id: string;
  label: string;
  placeholder: string;
  value: string;
  onChange: (val: string) => void;
  visible: boolean;
  onToggleVisible: () => void;
  showLabel: string;
  hideLabel: string;
  error?: string;
  autoComplete: string;
}) {
  return (
    <div>
      <label
        htmlFor={id}
        className="block text-[11px] font-medium uppercase tracking-[0.12em] text-[#82766C] mb-1.5"
      >
        {label}
      </label>
      <div className="relative">
        <input
          ref={inputRef}
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          autoComplete={autoComplete}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : undefined}
          className={`w-full rounded-lg border bg-[#FFFCF6] pl-3.5 pr-10 py-2.5 text-sm text-[#29231F] placeholder:text-[#82766C]/60 focus:outline-none transition-colors ${
            error
              ? 'border-[#98252A] focus:border-[#98252A]'
              : 'border-[#E8DED0] focus:border-[#E98200]'
          }`}
        />
        <button
          type="button"
          onClick={onToggleVisible}
          aria-label={visible ? hideLabel : showLabel}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#82766C] hover:text-[#29231F] transition-colors cursor-pointer"
        >
          {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1 text-[11px] text-[#98252A]">
          {error}
        </p>
      )}
    </div>
  );
}
