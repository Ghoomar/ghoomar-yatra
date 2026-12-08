'use client';

import React, { useState, useEffect, useRef } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { formatINR } from '@/lib/utils';
import { SalesImportBatch } from '@/lib/types/sales';
import { useI18n } from '@/lib/i18n/context';
import {
  UploadCloud,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  RefreshCw,
  X,
  History,
  Trash2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { MonthlyReportCalendar } from '@/components/sales/MonthlyReportCalendar';
import { MultidayImportPanel } from '@/components/sales/MultidayImportPanel';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { localizeErrorMessage } from '@/lib/i18n/error-message';

interface SalesImportSectionProps {
  onImportSuccess?: () => void;
}

export function SalesImportSection({ onImportSuccess }: SalesImportSectionProps) {
  const { t, locale } = useI18n();
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const [duplicateModal, setDuplicateModal] = useState<{
    isOpen: boolean;
    message: string;
    existingBatch?: any;
    expectedRevision?: number;
  }>({ isOpen: false, message: '' });

  const [batchToDelete, setBatchToDelete] = useState<SalesImportBatch | null>(null);
  const [deleting, setDeleting] = useState(false);

  useModalKeyboard(duplicateModal.isOpen, () => setDuplicateModal({ isOpen: false, message: '' }));
  useModalKeyboard(Boolean(batchToDelete), () => {
    if (!deleting) setBatchToDelete(null);
  });

  const [batches, setBatches] = useState<SalesImportBatch[]>([]);
  const [loadingBatches, setLoadingBatches] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [calendarRefreshKey, setCalendarRefreshKey] = useState(0);
  const importRetry = useRef<{file: File; overwrite: boolean; revision: number; id: string} | null>(null);
  const deleteRetry = useRef<{id: string; request: string} | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadBatches = async () => {
    setLoadingBatches(true);
    try {
      const res = await fetch('/api/finance/sales/import?limit=100');
      const data = await res.json();
      if (res.ok) {
        setBatches(data.batches || []);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingBatches(false);
    }
  };

  useEffect(() => {
    if (showHistory) {
      loadBatches();
    }
  }, [showHistory]);

  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      setFile(e.dataTransfer.files[0]);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      setFile(e.target.files[0]);
    }
  };

  const formatReportTypeLabel = (type: string) => {
    switch (type) {
      case 'HOURLY_ITEM_SALES':
        return t('finance.sales.import.reportTypes.hourlyItemSales');
      case 'ORDERS_MASTER':
        return t('finance.sales.import.reportTypes.ordersMaster');
      case 'EXECUTIVE_SUMMARY':
        return t('finance.sales.import.reportTypes.executiveSummary');
      case 'MENU_MASTER':
        return t('finance.sales.import.reportTypes.menuMaster');
      case 'ITEM_ORDER_DETAILS':
        return t('finance.sales.import.reportTypes.itemOrderDetails');
      case 'KOT_ITEMWISE':
        return t('finance.sales.import.reportTypes.kotItemwise');
      default:
        return type;
    }
  };

  const uploadFile = async (overwrite: boolean = false) => {
    if (!file) return;

    setUploading(true);
    setMessage(null);
    setDuplicateModal({ isOpen: false, message: '' });

    try {
      const formData = new FormData();
      formData.append('file', file);
      const revision = overwrite ? (duplicateModal.expectedRevision ?? duplicateModal.existingBatch?.revision ?? 0) : (duplicateModal.expectedRevision ?? 0);
      if (!importRetry.current || importRetry.current.file !== file || importRetry.current.overwrite !== overwrite || importRetry.current.revision !== revision) importRetry.current = {file, overwrite, revision, id: crypto.randomUUID()};
      formData.append('request_id', importRetry.current.id);
      formData.append('expected_revision', String(revision));
      if (overwrite) {
        formData.append('overwrite', 'true');
      }

      const res = await fetch('/api/finance/sales/import', {
        method: 'POST',
        body: formData,
      });

      const data = await res.json();

      if (res.status === 409 && (data.isDuplicate || data.code === 'REVISION_CONFLICT')) {
        setDuplicateModal({
          isOpen: true,
          message: data.code ? t(`marketing.errors.${data.code}`) : data.message,
          existingBatch: data.existingBatch,
          expectedRevision: data.expectedRevision,
        });
        return;
      }

      if (!res.ok) {
        throw new Error((data.code ? t(`marketing.errors.${data.code}`) : data.error) || t('finance.sales.import.failedImport'));
      }

      setMessage({
        type: 'success',
        text: t('finance.sales.import.successImport', {
          reportType: formatReportTypeLabel(data.batch.report_type),
          date: data.batch.business_date || 'Menu Master',
          records: data.insertedRecords || data.batch.record_count,
        }),
      });

      // Clear selection
      setFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }

      // Refresh list & calendar
      if (showHistory) {
        loadBatches();
      }
      setCalendarRefreshKey((k) => k + 1);

      // Notify parent to refresh analytics/reconciliation
      if (onImportSuccess) {
        onImportSuccess();
      }
    } catch (err: any) {
      setMessage({ type: 'error', text: localizeErrorMessage(err, t, t('finance.sales.import.failedImport')) });
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteBatch = async () => {
    if (!batchToDelete) return;
    setDeleting(true);
    try {
      if (deleteRetry.current?.id !== batchToDelete.id) deleteRetry.current = {id: batchToDelete.id, request: crypto.randomUUID()};
      const res = await fetch(`/api/finance/sales/import?batch_id=${batchToDelete.id}`, {
        method: 'DELETE',
        headers: {'Idempotency-Key': deleteRetry.current.request, 'X-Expected-Revision': String(batchToDelete.revision ?? 0), 'X-Report-Type': batchToDelete.report_type, 'X-Business-Date': batchToDelete.business_date},
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.code ? t(`marketing.errors.${data.code}`) : data.error || t('finance.sales.import.failedImport'));
      }

      setMessage({
        type: 'success',
        text: `${formatReportTypeLabel(batchToDelete.report_type)} (${batchToDelete.business_date || ''})`,
      });
      setBatchToDelete(null);
      await loadBatches();
      setCalendarRefreshKey((k) => k + 1);
      if (onImportSuccess) {
        onImportSuccess();
      }
    } catch (err: any) {
      setMessage({ type: 'error', text: localizeErrorMessage(err, t, t('errors.deleteFailed') || 'Error deleting import batch.') });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Upload Zone Card */}
      <Card className="border-stone-200 shadow-xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-bold text-stone-900 flex items-center gap-2">
            <UploadCloud className="h-5 w-5 text-amber-600" />
            {t('finance.sales.import.title')}
          </CardTitle>
          <CardDescription className="text-xs text-stone-500">
            {t('finance.sales.import.description')}
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          {message && (
            <div
              className={`p-3 rounded-xl text-xs font-medium flex items-center justify-between gap-2 ${
                message.type === 'success'
                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  : message.type === 'warning'
                  ? 'bg-amber-50 text-amber-800 border border-amber-200'
                  : 'bg-rose-50 text-rose-800 border border-rose-200'
              }`}
            >
              <div className="flex items-center gap-2">
                {message.type === 'success' ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                )}
                <span>{message.text}</span>
              </div>
              <button onClick={() => setMessage(null)} className="text-stone-400 hover:text-stone-600">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Drag & Drop Zone */}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleFileDrop}
            onClick={() => fileInputRef.current?.click()}
            className="border-2 border-dashed border-stone-200 hover:border-amber-400 bg-stone-50/50 hover:bg-amber-50/20 rounded-2xl p-8 text-center cursor-pointer transition-all flex flex-col items-center justify-center gap-3"
          >
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileChange}
              accept=".xlsx,.xls,.csv"
              className="hidden"
            />
            <div className="h-12 w-12 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shadow-2xs">
              <UploadCloud className="h-6 w-6" />
            </div>

            {file ? (
              <div className="space-y-1">
                <p className="text-sm font-bold text-stone-900 flex items-center justify-center gap-1.5">
                  <FileSpreadsheet className="h-4 w-4 text-amber-600" />
                  {file.name}
                </p>
                <p className="text-xs text-stone-500 font-mono">
                  {(file.size / 1024).toFixed(1)} KB • {t('finance.sales.import.clickToReplace')}
                </p>
              </div>
            ) : (
              <div className="space-y-1">
                <p className="text-sm font-semibold text-stone-800">
                  {t('finance.sales.import.dropPrompt')}
                </p>
                <p className="text-xs text-stone-400">
                  {t('finance.sales.import.supportedFormats')}
                </p>
              </div>
            )}
          </div>

          {/* Upload Button */}
          {file && (
            <div className="flex items-center justify-end gap-3 pt-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setFile(null);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
                disabled={uploading}
              >
                {t('finance.sales.import.clear')}
              </Button>
              <Button
                size="sm"
                onClick={() => uploadFile(false)}
                disabled={uploading}
                className="bg-amber-600 hover:bg-amber-700 text-white font-semibold"
              >
                {uploading ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin mr-1.5" />
                    {t('finance.sales.import.importing')}
                  </>
                ) : (
                  t('finance.sales.import.importReport')
                )}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 2. Primary Monthly Petpooja Report Status Calendar */}
      <MonthlyReportCalendar refreshKey={calendarRefreshKey} />

      {/* 2b. Flexible-Date Multi-Day Petpooja Reports (Diff & Selective Apply) */}
      <MultidayImportPanel onImportSuccess={onImportSuccess} />

      {/* 3. Secondary Action: View Import History */}
      <div className="flex items-center justify-between pt-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setShowHistory(!showHistory)}
          className="text-xs text-stone-600 hover:text-stone-900 border-stone-300 gap-1.5 h-8 font-medium cursor-pointer"
        >
          <History className="h-3.5 w-3.5 text-stone-500" />
          <span>{showHistory ? t('finance.sales.import.hideHistory') : t('finance.sales.import.viewHistory')}</span>
          {showHistory ? <ChevronUp className="h-3.5 w-3.5 text-stone-400" /> : <ChevronDown className="h-3.5 w-3.5 text-stone-400" />}
        </Button>
      </div>

      {/* 4. Collapsible Detailed Import History Table */}
      {showHistory && (
        <Card className="border-stone-200 shadow-xs animate-in fade-in duration-200">
          <CardHeader className="pb-3 flex flex-row items-center justify-between border-b border-stone-100">
            <div>
              <CardTitle className="text-sm font-bold text-stone-900 flex items-center gap-2">
                <History className="h-4 w-4 text-stone-500" />
                {t('finance.sales.import.historyAuditTitle')}
              </CardTitle>
              <CardDescription className="text-xs text-stone-500">
                {t('finance.sales.import.historyAuditDescription')}
              </CardDescription>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={loadBatches}
              disabled={loadingBatches}
              className="h-7 text-xs cursor-pointer"
            >
              <RefreshCw className={`h-3 w-3 mr-1 ${loadingBatches ? 'animate-spin' : ''}`} />
              {t('finance.sales.import.refresh')}
            </Button>
          </CardHeader>

          <CardContent className="p-0">
            {loadingBatches ? (
              <div className="py-12 text-center text-xs text-stone-400">
                <RefreshCw className="h-4 w-4 animate-spin mx-auto mb-2 text-amber-500" />
                {t('finance.sales.import.loadingHistory')}
              </div>
            ) : batches.length === 0 ? (
              <div className="py-12 text-center text-xs text-stone-400">
                {t('finance.sales.import.noHistory')}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-stone-50 border-b border-stone-200 text-stone-600 font-semibold">
                    <tr>
                      <th className="p-3">{t('finance.sales.import.colDate')}</th>
                      <th className="p-3">{t('finance.sales.import.colType')}</th>
                      <th className="p-3">{t('finance.sales.import.colFile')}</th>
                      <th className="p-3 text-center">{t('finance.sales.import.colRecords')}</th>
                      <th className="p-3 text-right">{t('finance.sales.import.colNetSales')}</th>
                      <th className="p-3 text-right">{t('finance.sales.import.colImportedAt')}</th>
                      <th className="p-3 text-center w-16">{t('finance.sales.import.colAction')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {batches.map((b) => (
                      <tr key={b.id} className="hover:bg-stone-50/50">
                        <td className="p-3 font-semibold text-stone-900 whitespace-nowrap">
                          {b.business_date || '—'}
                        </td>
                        <td className="p-3 whitespace-nowrap">
                          <Badge
                            variant={
                              b.report_type === 'EXECUTIVE_SUMMARY'
                                ? 'default'
                                : b.report_type === 'ORDERS_MASTER'
                                ? 'info'
                                : b.report_type === 'HOURLY_ITEM_SALES' || b.report_type === 'KOT_ITEMWISE'
                                ? 'warning'
                                : 'outline'
                            }
                            className="text-[10px]"
                          >
                            {formatReportTypeLabel(b.report_type)}
                          </Badge>
                        </td>
                        <td className="p-3 text-stone-600 font-mono text-[11px] truncate max-w-[200px]" title={b.file_name}>
                          {b.file_name}
                        </td>
                        <td className="p-3 text-center font-medium text-stone-700 whitespace-nowrap">
                          {b.record_count}
                        </td>
                        <td className="p-3 text-right font-bold text-stone-900 whitespace-nowrap">
                          {b.total_net_sales > 0 ? formatINR(b.total_net_sales) : '—'}
                        </td>
                        <td className="p-3 text-right text-stone-400 whitespace-nowrap">
                          {new Date(b.created_at).toLocaleString(locale === 'hi' ? 'hi-IN' : 'en-IN', {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>
                        <td className="p-3 text-center whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setBatchToDelete(b)}
                            className="p-1.5 rounded-lg text-stone-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                            title={t('finance.sales.import.deleteTitle')}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Duplicate Warning Modal */}
      {duplicateModal.isOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-4 backdrop-blur-sm animate-in fade-in"
        >
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-stone-200 overflow-hidden">
            <div className="flex items-center justify-between border-b border-stone-100 px-6 py-4 bg-amber-50/50">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-amber-100 text-amber-800">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-stone-900">
                    {t('finance.sales.import.duplicateModal.title')}
                  </h3>
                  <p className="text-xs text-stone-500">
                    {t('finance.sales.import.duplicateModal.subtitle')}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setDuplicateModal({ isOpen: false, message: '' })}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200/50"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <p className="text-xs text-stone-600 leading-relaxed">
                {duplicateModal.message}
              </p>

              <div className="p-3 rounded-xl bg-stone-50 border border-stone-200 text-xs space-y-1">
                <span className="text-stone-400 block text-[10px] uppercase font-semibold">
                  {t('finance.sales.import.duplicateModal.existingBatch')}
                </span>
                <p className="font-semibold text-stone-900">{duplicateModal.existingBatch?.file_name}</p>
                <p className="text-stone-500">
                  {locale === 'hi' ? 'नेट सेल:' : 'Net Sales:'} {formatINR(duplicateModal.existingBatch?.total_net_sales)} • {locale === 'hi' ? 'अपलोड तारीख:' : 'Imported:'} {new Date(duplicateModal.existingBatch?.created_at).toLocaleDateString(locale === 'hi' ? 'hi-IN' : 'en-IN')}
                </p>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setDuplicateModal({ isOpen: false, message: '' })}
                >
                  {t('finance.sales.import.duplicateModal.cancel')}
                </Button>
                <Button
                  size="sm"
                  onClick={() => uploadFile(true)}
                  disabled={uploading}
                  className="bg-amber-600 hover:bg-amber-700 text-white font-semibold"
                >
                  {uploading
                    ? t('finance.sales.import.duplicateModal.overwriting')
                    : t('finance.sales.import.duplicateModal.overwrite')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {batchToDelete && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-4 backdrop-blur-sm animate-in fade-in"
        >
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-stone-200 overflow-hidden">
            <div className="flex items-center justify-between border-b border-stone-100 px-6 py-4 bg-rose-50/60">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-rose-100 text-rose-800">
                  <Trash2 className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-stone-900">
                    {t('finance.sales.import.deleteModal.title')}
                  </h3>
                  <p className="text-xs text-stone-500">
                    {t('finance.sales.import.deleteModal.subtitle')}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setBatchToDelete(null)}
                className="p-1 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200/50"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <p className="text-xs text-stone-600 leading-relaxed">
                {t('finance.sales.import.deleteModal.warning')}
              </p>

              <div className="p-3 rounded-xl bg-stone-50 border border-stone-200 text-xs space-y-1.5">
                <div className="flex justify-between items-center text-stone-500 text-[11px]">
                  <span>{t('finance.sales.import.deleteModal.reportType')}</span>
                  <span className="font-semibold text-stone-800">{formatReportTypeLabel(batchToDelete.report_type)}</span>
                </div>
                <div className="flex justify-between items-center text-stone-500 text-[11px]">
                  <span>{t('finance.sales.import.deleteModal.reportDate')}</span>
                  <span className="font-semibold text-stone-800">{batchToDelete.business_date || 'N/A'}</span>
                </div>
                <div className="flex justify-between items-center text-stone-500 text-[11px]">
                  <span>{t('finance.sales.import.deleteModal.fileName')}</span>
                  <span className="font-mono text-stone-700 truncate max-w-[220px]" title={batchToDelete.file_name}>{batchToDelete.file_name}</span>
                </div>
                <div className="flex justify-between items-center text-stone-500 text-[11px]">
                  <span>{t('finance.sales.import.deleteModal.records')}</span>
                  <span className="font-semibold text-stone-800">{batchToDelete.record_count}</span>
                </div>
                <div className="flex justify-between items-center text-stone-500 text-[11px]">
                  <span>{t('finance.sales.import.deleteModal.netSales')}</span>
                  <span className="font-bold text-stone-900">{formatINR(batchToDelete.total_net_sales)}</span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setBatchToDelete(null)}
                  disabled={deleting}
                >
                  {t('finance.sales.import.deleteModal.cancel')}
                </Button>
                <Button
                  size="sm"
                  onClick={handleDeleteBatch}
                  disabled={deleting}
                  className="bg-rose-600 hover:bg-rose-700 text-white font-semibold"
                >
                  {deleting
                    ? t('finance.sales.import.deleteModal.deleting')
                    : t('finance.sales.import.deleteModal.deleteAction')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
