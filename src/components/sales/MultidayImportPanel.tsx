'use client';

import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useI18n } from '@/lib/i18n/context';
import { MultidayReportType } from '@/lib/types/sales';
import { formatINR } from '@/lib/utils';
import {
  FileDiff,
  RefreshCw,
  X,
  ArrowRight,
  CheckSquare,
} from 'lucide-react';
import type { MultidayDiffPreview, PreviewNewRecord, PreviewChangedRecord } from '@/lib/sales/multiday-diff';

function summarizeRow(
  reportType: MultidayReportType,
  row: any,
  t: (key: string, params?: Record<string, string | number>) => string
): string {
  switch (reportType) {
    case 'COMPLIMENTARY_ORDERS':
      return `${row.business_date} · #${row.order_no} · ${row.customer_name || t('finance.sales.walkInCustomer')} · ${formatINR(Number(row.grand_total || 0))}`;
    case 'DISCOUNTED_ORDERS':
      return `${row.business_date} · #${row.order_no} · ${row.biller_name || '—'} · -${formatINR(Number(row.discount_amount || 0))}`;
    case 'DUE_PAYMENTS':
      return `${row.business_date} · #${row.invoice_no} · ${row.customer_name || '—'} · ${t('finance.sales.multidayImport.dueRemainingShort', { amount: formatINR(Number(row.remaining_amount || 0)) })}`;
    case 'ORDER_PRINT_COUNTS':
      return `${row.business_date} · #${row.invoice_no} · ${t('finance.sales.multidayImport.printsCount', { count: row.print_count })}`;
    case 'ORDER_AUDIT_ITEMWISE':
      return `${row.business_date} · #${row.invoice_no} · ${row.item_name} (${row.item_status} / ${row.when_modified})`;
  }
}

function formatDiffVal(val: unknown): string {
  if (val === null || val === undefined || val === '') return '—';
  if (Array.isArray(val)) return val.join(', ');
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  return String(val);
}

export interface MultidayDiffReviewCardProps {
  preview: MultidayDiffPreview;
  applying: boolean;
  onApply: (
    selectedNewKeys: string[],
    selectedChangedKeys: string[],
    options?: { confirmCoverageOnly?: boolean }
  ) => Promise<void> | void;
  onDismiss?: () => void;
  showEnterHint?: boolean;
  applyTriggerRef?: React.MutableRefObject<(() => void) | null>;
}

export function MultidayDiffReviewCard({
  preview,
  applying,
  onApply,
  onDismiss,
  showEnterHint = false,
  applyTriggerRef,
}: MultidayDiffReviewCardProps) {
  const { t } = useI18n();
  const [selectedNewKeys, setSelectedNewKeys] = useState<Set<string>>(
    () => new Set((preview.newRecords || []).map((r) => r.key))
  );
  const [selectedChangedKeys, setSelectedChangedKeys] = useState<Set<string>>(
    () => new Set((preview.changedRecords || []).map((r) => r.key))
  );

  useEffect(() => {
    setSelectedNewKeys(new Set((preview.newRecords || []).map((r) => r.key)));
    setSelectedChangedKeys(new Set((preview.changedRecords || []).map((r) => r.key)));
  }, [preview]);

  const toggleNewKey = (key: string) => {
    setSelectedNewKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleChangedKey = (key: string) => {
    setSelectedChangedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const totalSelected = selectedNewKeys.size + selectedChangedKeys.size;
  const isZeroDiffRange =
    preview.summary.newCount === 0 && preview.summary.changedCount === 0;
  const canConfirmCoverage = totalSelected === 0 && isZeroDiffRange;

  useEffect(() => {
    if (!applyTriggerRef) return;
    applyTriggerRef.current = () => {
      if (applying) return;
      if (totalSelected > 0) {
        onApply(Array.from(selectedNewKeys), Array.from(selectedChangedKeys));
      } else if (canConfirmCoverage) {
        onApply([], [], { confirmCoverageOnly: true });
      }
    };
    return () => {
      applyTriggerRef.current = null;
    };
  }, [applyTriggerRef, applying, totalSelected, canConfirmCoverage, selectedNewKeys, selectedChangedKeys, onApply]);
  const getReportTypeLabel = (rt: MultidayReportType) =>
    t(`finance.sales.multidayImport.types.${rt}`);

  return (
    <div className="rounded-2xl border border-amber-200 bg-stone-50/60 p-3.5 sm:p-4 space-y-4 shadow-xs animate-in fade-in duration-150">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-stone-200">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <FileDiff className="h-4 w-4 text-amber-600 shrink-0" />
            <h4 className="text-sm font-bold text-stone-900">
              {t('finance.sales.multidayImport.previewTitle', {
                reportType: getReportTypeLabel(preview.reportType),
              })}
            </h4>
          </div>
          <p className="text-xs text-stone-500 font-mono mt-0.5">
            {preview.fileName} ·{' '}
            {t('finance.sales.multidayImport.dateRange', {
              from: preview.dateFrom,
              to: preview.dateTo,
            })}{' '}
            ·{' '}
            {t('finance.sales.multidayImport.totalParsed', {
              count: preview.summary.totalParsed,
            })}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200 text-[11px]">
            {t('finance.sales.multidayImport.newCount', {
              count: preview.summary.newCount,
            })}
          </Badge>
          <Badge className="bg-amber-100 text-amber-800 border-amber-200 text-[11px]">
            {t('finance.sales.multidayImport.changedCount', {
              count: preview.summary.changedCount,
            })}
          </Badge>
          <Badge variant="outline" className="bg-white text-stone-600 text-[11px]">
            {t('finance.sales.multidayImport.unchangedCount', {
              count: preview.summary.unchangedCount,
            })}
          </Badge>
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              disabled={applying}
              className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200/70 cursor-pointer ml-1"
              title={t('finance.sales.import.close')}
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {preview.summary.unchangedCount > 0 && (
        <div className="px-3 py-2 rounded-xl bg-white border border-stone-200 text-xs text-stone-600">
          {t('finance.sales.multidayImport.unchangedNotice', {
            count: preview.summary.unchangedCount,
          })}
        </div>
      )}

      {/* New Records */}
      <div className="rounded-xl border border-emerald-200 bg-white overflow-hidden">
        <div className="px-3 py-2 bg-emerald-50/70 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-emerald-950 flex items-center gap-1.5">
            <CheckSquare className="h-3.5 w-3.5 text-emerald-600" />
            {t('finance.sales.multidayImport.newRecordsTitle', {
              selected: selectedNewKeys.size,
              total: preview.newRecords.length,
            })}
          </span>
          {preview.newRecords.length > 0 && (
            <div className="flex items-center gap-2 text-[11px]">
              <button
                type="button"
                onClick={() =>
                  setSelectedNewKeys(new Set(preview.newRecords.map((r) => r.key)))
                }
                className="font-semibold text-emerald-800 hover:underline cursor-pointer"
              >
                {t('finance.sales.multidayImport.selectAll')}
              </button>
              <button
                type="button"
                onClick={() => setSelectedNewKeys(new Set())}
                className="font-semibold text-stone-500 hover:underline cursor-pointer"
              >
                {t('finance.sales.multidayImport.deselectAll')}
              </button>
            </div>
          )}
        </div>

        {preview.newRecords.length === 0 ? (
          <div className="p-3 text-xs text-stone-400 text-center">
            {t('finance.sales.multidayImport.noNewRecords')}
          </div>
        ) : (
          <div className="max-h-56 overflow-y-auto divide-y divide-stone-100">
            {preview.newRecords.map((rec: PreviewNewRecord) => (
              <label
                key={rec.key}
                className="flex items-start gap-2.5 p-2.5 hover:bg-emerald-50/30 cursor-pointer text-xs"
              >
                <input
                  type="checkbox"
                  checked={selectedNewKeys.has(rec.key)}
                  onChange={() => toggleNewKey(rec.key)}
                  className="mt-0.5 rounded border-stone-300 text-amber-600"
                />
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-[10px] text-stone-400 truncate">
                    {rec.key}
                  </div>
                  <div className="font-medium text-stone-900 break-words">
                    {summarizeRow(preview.reportType, rec.row, t)}
                  </div>
                </div>
              </label>
            ))}
          </div>
        )}
      </div>

      {/* Changed / Updated Records */}
      <div className="rounded-xl border border-amber-200 bg-white overflow-hidden">
        <div className="px-3 py-2 bg-amber-50/70 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-amber-950 flex items-center gap-1.5">
            <FileDiff className="h-3.5 w-3.5 text-amber-600" />
            {t('finance.sales.multidayImport.changedRecordsTitle', {
              selected: selectedChangedKeys.size,
              total: preview.changedRecords.length,
            })}
          </span>
          {preview.changedRecords.length > 0 && (
            <div className="flex items-center gap-2 text-[11px]">
              <button
                type="button"
                onClick={() =>
                  setSelectedChangedKeys(new Set(preview.changedRecords.map((r) => r.key)))
                }
                className="font-semibold text-amber-800 hover:underline cursor-pointer"
              >
                {t('finance.sales.multidayImport.selectAll')}
              </button>
              <button
                type="button"
                onClick={() => setSelectedChangedKeys(new Set())}
                className="font-semibold text-stone-500 hover:underline cursor-pointer"
              >
                {t('finance.sales.multidayImport.deselectAll')}
              </button>
            </div>
          )}
        </div>

        {preview.changedRecords.length === 0 ? (
          <div className="p-3 text-xs text-stone-400 text-center">
            {t('finance.sales.multidayImport.noChangedRecords')}
          </div>
        ) : (
          <div className="max-h-72 overflow-y-auto divide-y divide-stone-100">
            {preview.changedRecords.map((rec: PreviewChangedRecord) => (
              <label
                key={rec.key}
                className="flex items-start gap-2.5 p-2.5 hover:bg-amber-50/30 cursor-pointer text-xs"
              >
                <input
                  type="checkbox"
                  checked={selectedChangedKeys.has(rec.key)}
                  onChange={() => toggleChangedKey(rec.key)}
                  className="mt-0.5 rounded border-stone-300 text-amber-600"
                />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="font-semibold text-stone-900 break-words">
                    {summarizeRow(preview.reportType, rec.row, t)}
                  </div>
                  <div className="space-y-1">
                    {rec.diffs.map((d) => (
                      <div
                        key={d.field}
                        className="grid grid-cols-1 sm:grid-cols-12 gap-1 sm:gap-2 items-center rounded-lg bg-stone-50 border border-stone-200 px-2 py-1 text-[11px]"
                      >
                        <span className="sm:col-span-3 font-mono font-semibold text-stone-600 truncate">
                          {d.field}
                        </span>
                        <span className="sm:col-span-4 text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded font-mono truncate">
                          {formatDiffVal(d.before)}
                        </span>
                        <span className="hidden sm:flex sm:col-span-1 justify-center text-stone-400">
                          <ArrowRight className="h-3 w-3" />
                        </span>
                        <span className="sm:col-span-4 text-emerald-800 bg-emerald-50 px-1.5 py-0.5 rounded font-mono truncate">
                          {formatDiffVal(d.after)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </label>
            ))}
          </div>
        )}
      </div>

      {isZeroDiffRange && (
        <div className="px-3 py-2.5 rounded-xl bg-emerald-50/80 border border-emerald-200 text-xs text-emerald-900 font-medium">
          {t('finance.sales.multidayImport.zeroDiffNotice', {
            from: preview.dateFrom,
            to: preview.dateTo,
          })}
        </div>
      )}

      {/* Apply Action Bar */}
      <div className="flex items-center justify-end gap-2 pt-1">
        {onDismiss && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onDismiss}
            disabled={applying}
          >
            {t('finance.sales.multidayImport.clear')}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          onClick={() =>
            canConfirmCoverage
              ? onApply([], [], { confirmCoverageOnly: true })
              : onApply(Array.from(selectedNewKeys), Array.from(selectedChangedKeys))
          }
          disabled={applying || (totalSelected === 0 && !canConfirmCoverage)}
          data-import-upload-cta="true"
          className="bg-emerald-700 hover:bg-emerald-800 text-white font-semibold gap-2"
        >
          {applying ? (
            <>
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              <span>{t('finance.sales.multidayImport.applying')}</span>
            </>
          ) : canConfirmCoverage ? (
            <>
              <span>{t('finance.sales.multidayImport.markCheckedAction')}</span>
              {showEnterHint && (
                <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-900/50 border border-emerald-500/40 text-[10px] font-mono text-emerald-50">
                  {t('finance.sales.import.queue.enterHint')}
                </kbd>
              )}
            </>
          ) : (
            <>
              <span>
                {t('finance.sales.multidayImport.applyAction', {
                  count: totalSelected,
                })}
              </span>
              {showEnterHint && totalSelected > 0 && (
                <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-900/50 border border-emerald-500/40 text-[10px] font-mono text-emerald-50">
                  {t('finance.sales.import.queue.enterHint')}
                </kbd>
              )}
            </>
          )}
        </Button>
      </div>
    </div>
  );
}

export function MultidayImportPanel() {
  return null;
}
