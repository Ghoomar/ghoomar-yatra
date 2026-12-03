'use client';

import React, { useState, useRef } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useI18n } from '@/lib/i18n/context';
import { MultidayReportType } from '@/lib/types/sales';
import { formatINR } from '@/lib/utils';
import {
  FileDiff,
  UploadCloud,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  X,
  ArrowRight,
  CheckSquare,
} from 'lucide-react';
import type { MultidayDiffPreview, PreviewNewRecord, PreviewChangedRecord } from '@/lib/sales/multiday-diff';

interface MultidayImportPanelProps {
  onImportSuccess?: () => void;
}

const MULTIDAY_TYPES: MultidayReportType[] = [
  'COMPLIMENTARY_ORDERS',
  'DISCOUNTED_ORDERS',
  'DUE_PAYMENTS',
  'ORDER_PRINT_COUNTS',
  'ORDER_AUDIT_ITEMWISE',
];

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

export function MultidayImportPanel({ onImportSuccess }: MultidayImportPanelProps) {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [file, setFile] = useState<File | null>(null);
  const [selectedReportType, setSelectedReportType] = useState<string>('AUTO');
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState<MultidayDiffPreview | null>(null);
  const [selectedNewKeys, setSelectedNewKeys] = useState<Set<string>>(new Set());
  const [selectedChangedKeys, setSelectedChangedKeys] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const getReportTypeLabel = (rt: MultidayReportType) =>
    t(`finance.sales.multidayImport.types.${rt}`);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      setFile(e.target.files[0]);
      setPreview(null);
      setMessage(null);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      setFile(e.dataTransfer.files[0]);
      setPreview(null);
      setMessage(null);
    }
  };

  const handlePreview = async () => {
    if (!file) return;
    setPreviewing(true);
    setMessage(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      if (selectedReportType !== 'AUTO') {
        formData.append('reportType', selectedReportType);
      }

      const res = await fetch('/api/finance/sales/multiday-import/preview', {
        method: 'POST',
        body: formData,
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || t('finance.sales.multidayImport.previewFailed'));
      }

      const prev = (data.preview || data) as MultidayDiffPreview;
      setPreview(prev);
      setSelectedNewKeys(new Set((prev.newRecords || []).map((r) => r.key)));
      setSelectedChangedKeys(new Set((prev.changedRecords || []).map((r) => r.key)));
    } catch (err: any) {
      setMessage({
        type: 'error',
        text: err?.message || t('finance.sales.multidayImport.previewFailed'),
      });
    } finally {
      setPreviewing(false);
    }
  };

  const handleApply = async () => {
    if (!preview) return;
    setApplying(true);
    setMessage(null);
    try {
      const res = await fetch('/api/finance/sales/multiday-import/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          reportType: preview.reportType,
          fileName: preview.fileName,
          fileChecksum: preview.fileChecksum,
          dateFrom: preview.dateFrom,
          dateTo: preview.dateTo,
          totalParsed: preview.summary.totalParsed,
          unchangedCount: preview.summary.unchangedCount,
          selectedNewKeys: Array.from(selectedNewKeys),
          selectedChangedKeys: Array.from(selectedChangedKeys),
          newRecords: preview.newRecords,
          changedRecords: preview.changedRecords,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || t('finance.sales.multidayImport.applyFailed'));
      }

      setMessage({
        type: 'success',
        text: t('finance.sales.multidayImport.applySuccess', {
          reportType: getReportTypeLabel(preview.reportType),
          from: preview.dateFrom,
          to: preview.dateTo,
          inserted: data.insertedCount ?? selectedNewKeys.size,
          updated: data.updatedCount ?? selectedChangedKeys.size,
          unchanged: data.unchangedCount ?? preview.summary.unchangedCount,
        }),
      });
      setPreview(null);
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      onImportSuccess?.();
    } catch (err: any) {
      setMessage({
        type: 'error',
        text: err?.message || t('finance.sales.multidayImport.applyFailed'),
      });
    } finally {
      setApplying(false);
    }
  };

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

  return (
    <Card className="border-stone-200 shadow-xs">
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-bold text-stone-900 flex items-center gap-2">
          <FileDiff className="h-5 w-5 text-amber-600 shrink-0" />
          <span>{t('finance.sales.multidayImport.title')}</span>
        </CardTitle>
        <CardDescription className="text-xs text-stone-500">
          {t('finance.sales.multidayImport.subtitle')}
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {message && (
          <div
            className={`p-3 rounded-xl text-xs font-medium flex items-center justify-between gap-2 ${
              message.type === 'success'
                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                : 'bg-rose-50 text-rose-800 border border-rose-200'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {message.type === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
              )}
              <span className="break-words">{message.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setMessage(null)}
              className="text-stone-400 hover:text-stone-600 shrink-0 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Report Type Selector */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 text-xs">
          <label htmlFor="multiday-report-type" className="font-semibold text-stone-700 shrink-0">
            {t('finance.sales.multidayImport.reportTypeLabel')}:
          </label>
          <select
            id="multiday-report-type"
            value={selectedReportType}
            onChange={(e) => setSelectedReportType(e.target.value)}
            className="w-full sm:w-auto rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs bg-stone-50 font-medium"
          >
            <option value="AUTO">{t('finance.sales.multidayImport.autoDetect')}</option>
            {MULTIDAY_TYPES.map((rt) => (
              <option key={rt} value={rt}>
                {getReportTypeLabel(rt)}
              </option>
            ))}
          </select>
        </div>

        {/* File Dropzone */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          className="border-2 border-dashed border-stone-200 hover:border-amber-400 bg-stone-50/50 hover:bg-amber-50/20 rounded-2xl p-6 text-center cursor-pointer transition-all flex flex-col items-center justify-center gap-2"
        >
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileChange}
            accept=".xlsx,.xls,.csv"
            className="hidden"
          />
          <div className="h-10 w-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center">
            <UploadCloud className="h-5 w-5" />
          </div>
          {file ? (
            <div className="space-y-0.5 max-w-full">
              <p className="text-xs sm:text-sm font-bold text-stone-900 flex items-center justify-center gap-1.5 break-all">
                <FileSpreadsheet className="h-4 w-4 text-amber-600 shrink-0" />
                {file.name}
              </p>
              <p className="text-[11px] text-stone-500 font-mono">
                {(file.size / 1024).toFixed(1)} KB
              </p>
            </div>
          ) : (
            <div className="space-y-0.5">
              <p className="text-xs sm:text-sm font-semibold text-stone-800">
                {t('finance.sales.multidayImport.dropPrompt')}
              </p>
              <p className="text-[11px] text-stone-400">
                {t('finance.sales.multidayImport.supportedFormats')}
              </p>
            </div>
          )}
        </div>

        {file && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setFile(null);
                setPreview(null);
                if (fileInputRef.current) fileInputRef.current.value = '';
              }}
              disabled={previewing || applying}
            >
              {t('finance.sales.multidayImport.clear')}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handlePreview}
              disabled={previewing || applying}
              className="bg-amber-600 hover:bg-amber-700 text-white font-semibold"
            >
              {previewing ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin mr-1.5" />
                  {t('finance.sales.multidayImport.previewing')}
                </>
              ) : (
                t('finance.sales.multidayImport.previewAction')
              )}
            </Button>
          </div>
        )}

        {/* Diff Preview Panel */}
        {preview && (
          <div className="rounded-2xl border border-stone-200 bg-stone-50/50 p-3 sm:p-4 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-stone-200">
              <div className="min-w-0">
                <h4 className="text-sm font-bold text-stone-900">
                  {t('finance.sales.multidayImport.previewTitle', {
                    reportType: getReportTypeLabel(preview.reportType),
                  })}
                </h4>
                <p className="text-xs text-stone-500 font-mono">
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

            {/* Changed / Updated Records (Side-by-Side Before -> After Diff) */}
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

            {/* Apply Action Bar */}
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                onClick={handleApply}
                disabled={applying || totalSelected === 0}
                className="bg-emerald-700 hover:bg-emerald-800 text-white font-semibold"
              >
                {applying ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin mr-1.5" />
                    {t('finance.sales.multidayImport.applying')}
                  </>
                ) : (
                  t('finance.sales.multidayImport.applyAction', {
                    count: totalSelected,
                  })
                )}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
