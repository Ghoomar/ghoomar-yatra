'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Plus, Pencil, Trash2, Check, X, AlertCircle, RefreshCw } from 'lucide-react';
import type { PasskeyListItem } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import { useI18n } from '@/lib/i18n/context';
import { classifyPasskeyError, isPasskeySupported, PasskeyErrorCode } from '@/lib/auth/passkey-errors';

export function PasskeysSubsection() {
  const { t, formatDate } = useI18n();
  const [supabase] = useState(() => createClient());

  const [supported, setSupported] = useState(true);
  const [passkeys, setPasskeys] = useState<PasskeyListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const logPasskeyError = useCallback((action: string, err: unknown, classified: PasskeyErrorCode) => {
    if (classified === 'cancelled') return;
    const raw = (err && typeof err === 'object' ? err : {}) as {
      code?: unknown;
      name?: unknown;
      message?: unknown;
      status?: unknown;
    };
    console.warn(`[Passkey] ${action} failed (${classified})`, {
      code: raw.code ?? null,
      name: raw.name ?? null,
      status: raw.status ?? null,
      message: raw.message ?? String(err),
    });
  }, []);

  const messageForCode = useCallback(
    (code: PasskeyErrorCode): string => {
      switch (code) {
        case 'unsupported':
          return t('account.passkeys.errors.unsupported');
        case 'disabled':
          return t('account.passkeys.errors.disabled');
        case 'cancelled':
          return t('account.passkeys.errors.cancelled');
        case 'originMismatch':
          return t('account.passkeys.errors.originMismatch');
        case 'challengeExpired':
          return t('account.passkeys.errors.challengeExpired');
        case 'alreadyRegistered':
          return t('account.passkeys.errors.alreadyRegistered');
        case 'ineligible':
          return t('account.passkeys.errors.ineligible');
        default:
          return t('account.passkeys.errors.generic');
      }
    },
    [t]
  );

  const loadPasskeys = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const { data, error } = await supabase.auth.passkey.list();
      if (error) {
        const code = classifyPasskeyError(error);
        logPasskeyError('list', error, code);
        setErrorMsg(messageForCode(code));
        return;
      }
      setPasskeys(Array.isArray(data) ? data : []);
    } catch (err) {
      const code = classifyPasskeyError(err);
      logPasskeyError('list', err, code);
      setErrorMsg(messageForCode(code));
    } finally {
      setLoading(false);
    }
  }, [supabase, messageForCode, logPasskeyError]);

  useEffect(() => {
    const ok = isPasskeySupported();
    setSupported(ok);
    loadPasskeys();
  }, [loadPasskeys]);

  const handleRegister = async () => {
    if (!supported) {
      setErrorMsg(t('account.passkeys.errors.unsupported'));
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { error } = await supabase.auth.registerPasskey();
      if (error) {
        const code = classifyPasskeyError(error);
        logPasskeyError('register', error, code);
        if (code !== 'cancelled') {
          setErrorMsg(messageForCode(code));
        } else {
          setStatusMsg(t('account.passkeys.errors.cancelled'));
        }
        return;
      }
      setStatusMsg(t('account.passkeys.addedSuccess'));
      await loadPasskeys();
    } catch (err) {
      const code = classifyPasskeyError(err);
      logPasskeyError('register', err, code);
      if (code === 'cancelled') {
        setStatusMsg(t('account.passkeys.errors.cancelled'));
      } else {
        setErrorMsg(messageForCode(code));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleStartEdit = (pk: PasskeyListItem) => {
    setEditingId(pk.id);
    setEditingName(pk.friendly_name || '');
    setConfirmDeleteId(null);
    setErrorMsg(null);
  };

  const handleSaveRename = async (passkeyId: string) => {
    const trimmed = editingName.trim().slice(0, 120);
    if (!trimmed) {
      setErrorMsg(t('account.passkeys.errors.nameRequired'));
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { error } = await supabase.auth.passkey.update({
        passkeyId,
        friendlyName: trimmed,
      });
      if (error) {
        const code = classifyPasskeyError(error);
        logPasskeyError('update', error, code);
        setErrorMsg(messageForCode(code));
        return;
      }
      setEditingId(null);
      setEditingName('');
      setStatusMsg(t('account.passkeys.renamedSuccess'));
      await loadPasskeys();
    } catch (err) {
      const code = classifyPasskeyError(err);
      logPasskeyError('update', err, code);
      setErrorMsg(messageForCode(code));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (passkeyId: string) => {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { error } = await supabase.auth.passkey.delete({ passkeyId });
      if (error) {
        const code = classifyPasskeyError(error);
        logPasskeyError('delete', error, code);
        setErrorMsg(messageForCode(code));
        return;
      }
      setConfirmDeleteId(null);
      setStatusMsg(t('account.passkeys.deletedSuccess'));
      await loadPasskeys();
    } catch (err) {
      const code = classifyPasskeyError(err);
      logPasskeyError('delete', err, code);
      setErrorMsg(messageForCode(code));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-6 pt-6 border-t border-[#E8DED0]/80 space-y-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-[#29231F] flex items-center gap-2">
            <KeyRound className="h-3.5 w-3.5 text-[#98252A]/80 shrink-0" strokeWidth={1.7} />
            <span>{t('account.passkeys.title')}</span>
          </h4>
          <p className="mt-1 text-xs text-[#82766C] leading-relaxed">
            {t('account.passkeys.description')}
          </p>
        </div>

        <button
          type="button"
          onClick={handleRegister}
          disabled={busy || !supported}
          data-testid="account-add-passkey"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#E8DED0] bg-[#FFFCF6] px-3 py-2 text-xs font-medium text-[#29231F] hover:border-[#98252A]/50 hover:text-[#98252A] disabled:opacity-55 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
        >
          {busy ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          <span>{t('account.passkeys.addButton')}</span>
        </button>
      </div>

      {!supported && (
        <p className="text-[11.5px] text-amber-800 bg-[#FFFCF6] border-l-2 border-amber-500 px-3 py-2">
          {t('account.passkeys.errors.unsupported')}
        </p>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2 border-l-2 border-[#98252A] bg-[#FFFCF6] px-3 py-2 text-xs text-[#98252A]"
        >
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && !errorMsg && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center gap-2 border-l-2 border-[#D6AF61] bg-[#FFFCF6] px-3 py-2 text-xs text-[#29231F]"
        >
          <Check className="h-3.5 w-3.5 shrink-0 text-[#98252A]" />
          <span>{statusMsg}</span>
        </div>
      )}

      {loading ? (
        <div className="space-y-2 py-1" aria-busy="true">
          <div className="h-10 w-full rounded-lg bg-[#E8DED0]/45 animate-pulse" />
        </div>
      ) : passkeys.length === 0 ? (
        <p className="text-[11.5px] text-[#82766C] italic">
          {t('account.passkeys.empty')}
        </p>
      ) : (
        <ul className="divide-y divide-[#E8DED0]/80 border border-[#E8DED0] rounded-xl bg-[#FFFCF6]/80">
          {passkeys.map((pk) => {
            const isEditing = editingId === pk.id;
            const isConfirmingDelete = confirmDeleteId === pk.id;
            const displayName = pk.friendly_name?.trim() || t('account.passkeys.unnamed');

            return (
              <li key={pk.id} className="px-3.5 py-2.5 flex flex-col gap-2">
                {isEditing ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleSaveRename(pk.id);
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={editingName}
                      onChange={(e) => setEditingName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.stopPropagation();
                          setEditingId(null);
                          setEditingName('');
                        }
                      }}
                      maxLength={120}
                      autoFocus
                      placeholder={t('account.passkeys.renamePlaceholder')}
                      className="flex-1 min-w-0 rounded-md border border-[#E8DED0] bg-white px-2.5 py-1.5 text-xs text-[#29231F] focus:outline-none focus:border-[#E98200]"
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      aria-label={t('common.actions.save')}
                      className="inline-flex items-center justify-center rounded-md bg-[#98252A] px-2.5 py-1.5 text-xs font-medium text-[#FFFCF6] hover:bg-[#7f1e22] disabled:opacity-60 cursor-pointer shrink-0"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(null);
                        setEditingName('');
                      }}
                      aria-label={t('account.security.cancelButton')}
                      className="inline-flex items-center justify-center rounded-md border border-[#E8DED0] px-2 py-1.5 text-xs text-[#82766C] hover:text-[#29231F] cursor-pointer shrink-0"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#29231F] truncate">{displayName}</p>
                      <p className="mt-0.5 text-[11px] text-[#82766C] tabular-nums">
                        {t('account.passkeys.addedOn', { date: formatDate(pk.created_at, 'short') })}
                        {pk.last_used_at
                          ? ` · ${t('account.passkeys.lastUsedOn', { date: formatDate(pk.last_used_at, 'short') })}`
                          : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleStartEdit(pk)}
                        title={t('account.passkeys.renameAction')}
                        aria-label={t('account.passkeys.renameAction')}
                        className="p-1.5 rounded-md text-[#82766C] hover:text-[#29231F] hover:bg-[#E8DED0]/50 transition-colors cursor-pointer"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDeleteId(isConfirmingDelete ? null : pk.id)}
                        title={t('account.passkeys.removeAction')}
                        aria-label={t('account.passkeys.removeAction')}
                        className="p-1.5 rounded-md text-[#82766C] hover:text-[#98252A] hover:bg-[#98252A]/10 transition-colors cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {isConfirmingDelete && !isEditing && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#98252A]/5 border border-[#98252A]/20 px-2.5 py-2 text-[11px]">
                    <span className="text-[#29231F]">{t('account.passkeys.confirmRemove')}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDeleteId(null)}
                        className="rounded px-2 py-1 text-[#82766C] hover:text-[#29231F] cursor-pointer"
                      >
                        {t('account.security.cancelButton')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleDelete(pk.id)}
                        className="rounded bg-[#98252A] px-2.5 py-1 font-medium text-[#FFFCF6] hover:bg-[#7f1e22] disabled:opacity-60 cursor-pointer"
                      >
                        {t('account.passkeys.confirmRemoveButton')}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
