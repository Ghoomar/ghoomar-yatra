'use client';

import React, { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/lib/i18n/context';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { Copy, Check, X, MessageSquare } from 'lucide-react';

interface CashDeskWhatsappModalProps {
  isOpen: boolean;
  onClose: () => void;
  saleReportText: string;
  cashbookText: string;
  includeClosingFooter: boolean;
  onToggleClosingFooter: (next: boolean) => void;
  initialTab?: 'sale' | 'cashbook';
}

export function CashDeskWhatsappModal({
  isOpen,
  onClose,
  saleReportText,
  cashbookText,
  includeClosingFooter,
  onToggleClosingFooter,
  initialTab = 'sale',
}: CashDeskWhatsappModalProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'sale' | 'cashbook'>(initialTab);
  const [copied, setCopied] = useState(false);

  useModalKeyboard(isOpen, onClose);

  if (!isOpen) return null;

  const activeText = tab === 'sale' ? saleReportText : cashbookText;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-3 sm:p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl border border-stone-200 overflow-hidden max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-stone-100 bg-emerald-50/70">
          <h3 className="text-sm font-bold text-stone-900 flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-emerald-700" />
            {t('operations.cashDesk.whatsapp.title')}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200/50 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-4 pt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTab('sale')}
              className={`px-3 py-1 rounded-full text-xs font-semibold cursor-pointer ${
                tab === 'sale' ? 'bg-emerald-700 text-white' : 'bg-stone-100 text-stone-700'
              }`}
            >
              {t('operations.cashDesk.whatsapp.saleTab')}
            </button>
            <button
              type="button"
              onClick={() => setTab('cashbook')}
              className={`px-3 py-1 rounded-full text-xs font-semibold cursor-pointer ${
                tab === 'cashbook' ? 'bg-emerald-700 text-white' : 'bg-stone-100 text-stone-700'
              }`}
            >
              {t('operations.cashDesk.whatsapp.cashbookTab')}
            </button>
          </div>
          {tab === 'sale' && (
            <label className="flex items-center gap-1.5 text-[11px] font-medium text-stone-600 cursor-pointer">
              <input
                type="checkbox"
                checked={includeClosingFooter}
                onChange={(e) => onToggleClosingFooter(e.target.checked)}
                className="rounded border-stone-300"
              />
              <span>{t('operations.cashDesk.whatsapp.includeFees')}</span>
            </label>
          )}
        </div>

        <div className="p-4 flex-1 overflow-y-auto">
          <pre className="p-3.5 rounded-xl bg-stone-50 border border-stone-200 text-xs font-mono text-stone-900 whitespace-pre-wrap leading-relaxed select-all">
            {activeText}
          </pre>
        </div>

        <div className="px-4 py-3 border-t border-stone-100 bg-stone-50 flex items-center justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {t('common.close')}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={handleCopy}
            className="bg-emerald-700 hover:bg-emerald-800 text-white font-semibold gap-1.5"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copied ? t('operations.cashDesk.whatsapp.copied') : t('operations.cashDesk.whatsapp.copyBtn')}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
