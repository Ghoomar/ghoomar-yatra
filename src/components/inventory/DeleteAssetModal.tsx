'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import {
  AlertTriangle,
  Archive,
  CheckCircle,
  Loader2,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';

interface AssetDependency {
  key: string;
  count: number;
  quantity?: number;
}

interface DependencyCheckResponse {
  canDelete: boolean;
  totalDependencies: number;
  dependencies: AssetDependency[];
}

interface DeleteAssetModalProps {
  isOpen: boolean;
  onClose: () => void;
  asset: any | null;
  onCompleted: (action: 'deleted' | 'archived') => void;
}

export function DeleteAssetModal({
  isOpen,
  onClose,
  asset,
  onCompleted,
}: DeleteAssetModalProps) {
  const { t, locale } = useI18n();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [loadingCheck, setLoadingCheck] = useState(true);
  const [checkResult, setCheckResult] = useState<DependencyCheckResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useModalKeyboard(isOpen && Boolean(asset), () => {
    if (!busy) onClose();
  }, { containerRef: dialogRef });

  useEffect(() => {
    if (!isOpen || !asset?.id) return;
    let active = true;
    setLoadingCheck(true);
    setErrorMessage(null);
    setCheckResult(null);

    fetch(`/api/inventory/${encodeURIComponent(asset.id)}?check=1`)
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(json.error || t('inventory.assets.deleteModal.checkFailed'));
        }
        if (active) {
          setCheckResult({
            canDelete: Boolean(json.canDelete),
            totalDependencies: Number(json.totalDependencies || 0),
            dependencies: Array.isArray(json.dependencies) ? json.dependencies : [],
          });
        }
      })
      .catch((err: any) => {
        if (active) setErrorMessage(err.message || t('inventory.assets.deleteModal.checkFailed'));
      })
      .finally(() => {
        if (active) setLoadingCheck(false);
      });

    return () => {
      active = false;
    };
  }, [isOpen, asset?.id, t]);

  if (!isOpen || !asset) return null;

  const assetName = getLocalizedMasterName(asset, locale) || asset.name;

  const handleHardDelete = async () => {
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/inventory/${encodeURIComponent(asset.id)}`, {
        method: 'DELETE',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409 && Array.isArray(json.dependencies)) {
          setCheckResult({
            canDelete: false,
            totalDependencies: Number(json.totalDependencies || 0),
            dependencies: json.dependencies,
          });
        }
        throw new Error(json.error || t('inventory.assets.deleteModal.deleteFailed'));
      }
      onCompleted('deleted');
      onClose();
    } catch (err: any) {
      setErrorMessage(err.message || t('inventory.assets.deleteModal.deleteFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleArchive = async () => {
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/inventory/${encodeURIComponent(asset.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: false }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || t('inventory.assets.deleteModal.archiveFailed'));
      }
      onCompleted('archived');
      onClose();
    } catch (err: any) {
      setErrorMessage(err.message || t('inventory.assets.deleteModal.archiveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const depLabel = (dep: AssetDependency) =>
    t(`inventory.assets.deleteModal.depLabels.${dep.key}`, {
      defaultValue: dep.key.replace(/_/g, ' '),
    });

  return (
    <div className="fixed inset-0 z-70 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl border border-stone-200 text-xs focus:outline-none"
      >
        <div className="flex items-start justify-between gap-3 border-b border-stone-200 pb-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`p-2 rounded-lg shrink-0 ${
                checkResult?.canDelete
                  ? 'bg-rose-100 text-rose-700'
                  : 'bg-amber-100 text-amber-800'
              }`}
            >
              {checkResult?.canDelete ? (
                <Trash2 className="h-5 w-5" />
              ) : (
                <ShieldAlert className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-stone-900 truncate">
                {checkResult?.canDelete
                  ? t('inventory.assets.deleteModal.titlePermanent')
                  : t('inventory.assets.deleteModal.titleGuarded')}
              </h3>
              <p className="text-[11px] font-mono text-stone-500 truncate">
                {asset.item_code || 'AST'} · {assetName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => !busy && onClose()}
            className="text-stone-400 hover:text-stone-700 p-1 rounded"
            aria-label={t('inventory.assets.close')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {errorMessage && (
          <div role="alert" className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 font-medium">
            {errorMessage}
          </div>
        )}

        {loadingCheck ? (
          <div className="py-6 flex items-center justify-center gap-2 text-stone-500">
            <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
            <span>{t('inventory.assets.deleteModal.checking')}</span>
          </div>
        ) : checkResult?.canDelete ? (
          <div className="space-y-3">
            <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 text-emerald-900 flex items-start gap-2">
              <CheckCircle className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>{t('inventory.assets.deleteModal.zeroDepsSafe')}</span>
            </div>
            <p className="text-stone-600 leading-relaxed">
              {t('inventory.assets.deleteModal.confirmPermanent', { name: assetName })}
            </p>
          </div>
        ) : checkResult ? (
          <div className="space-y-3">
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
              <span>{t('inventory.assets.deleteModal.hasDepsNotice')}</span>
            </div>

            <div className="rounded-xl border border-stone-200 bg-stone-50/80 divide-y divide-stone-200/80 overflow-hidden">
              {checkResult.dependencies.map((dep) => (
                <div key={dep.key} className="px-3 py-2 flex items-center justify-between gap-2">
                  <span className="font-medium text-stone-700">{depLabel(dep)}</span>
                  <span className="font-mono font-bold text-stone-900">
                    {dep.count}
                    {dep.quantity != null ? ` (${dep.quantity})` : ''}
                  </span>
                </div>
              ))}
            </div>

            {asset.is_active !== false ? (
              <p className="text-stone-600 leading-relaxed">
                {t('inventory.assets.deleteModal.archiveGuidance')}
              </p>
            ) : (
              <p className="text-stone-500 italic">
                {t('inventory.assets.deleteModal.alreadyArchived')}
              </p>
            )}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-stone-200">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={busy}>
            {t('inventory.modal.cancel')}
          </Button>
          {!loadingCheck && checkResult?.canDelete && (
            <Button
              type="button"
              variant="danger"
              size="sm"
              disabled={busy}
              onClick={handleHardDelete}
              className="gap-1.5"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {busy
                ? t('inventory.assets.deleteModal.deleting')
                : t('inventory.assets.deleteModal.deletePermanently')}
            </Button>
          )}
          {!loadingCheck && checkResult && !checkResult.canDelete && asset.is_active !== false && (
            <Button
              type="button"
              variant="amber"
              size="sm"
              disabled={busy}
              onClick={handleArchive}
              className="gap-1.5"
            >
              <Archive className="h-3.5 w-3.5" />
              {busy
                ? t('inventory.assets.deleteModal.archiving')
                : t('inventory.assets.deleteModal.archiveBtn')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
