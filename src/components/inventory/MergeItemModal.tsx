'use client';

import React, { useState, useMemo } from 'react';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useI18n } from '@/lib/i18n/context';
import { filterInventoryItems } from '@/lib/inventory/search';
import { standardFactor, normalizeUnit } from '@/lib/sops/costing/units';
import { formatSmartQty, formatSmartRate } from '@/lib/units/display-format';
import { formatInventoryItemDisplay, findMatchedAliases, highlightMatchSegments } from '@/lib/inventory/display';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { useListKeyboardNav } from '@/hooks/useListKeyboardNav';
import { X, GitMerge, AlertTriangle, ArrowRight, CheckCircle2, Search, Loader2 } from 'lucide-react';

interface MergeItemModalProps {
  isOpen: boolean;
  onClose: () => void;
  sourceItem: any;
  items: any[];
  aliases?: any[];
  onMerged?: (result: any) => void;
}

export function MergeItemModal({
  isOpen,
  onClose,
  sourceItem,
  items,
  aliases = [],
  onMerged,
}: MergeItemModalProps) {
  const { t, locale } = useI18n();

  const [targetSearch, setTargetSearch] = useState('');
  const [selectedTargetId, setSelectedTargetId] = useState<string>('');
  const [merging, setMerging] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useModalKeyboard(isOpen, onClose);

  // Build aliases map for search
  const aliasesMap = useMemo(() => {
    const map: Record<string, string[]> = {};
    aliases.forEach((a) => {
      if (a.item_id) {
        if (!map[a.item_id]) map[a.item_id] = [];
        if (a.alias && !map[a.item_id].includes(a.alias)) map[a.item_id].push(a.alias);
      }
      if (a.group_id) {
        if (!map[a.group_id]) map[a.group_id] = [];
        if (a.alias && !map[a.group_id].includes(a.alias)) map[a.group_id].push(a.alias);
      }
    });
    return map;
  }, [aliases]);

  // Filter possible target items (exclude source item itself)
  const candidateItems = useMemo(() => {
    if (!sourceItem) return [];
    const sourceId = sourceItem.id || sourceItem.item_id;
    const filtered = items.filter((it) => {
      const itId = it.id || it.item_id;
      return itId !== sourceId && it.is_active !== false;
    });

    if (!targetSearch.trim()) return filtered.slice(0, 15);
    return filterInventoryItems(filtered, targetSearch, aliasesMap).slice(0, 20);
  }, [items, sourceItem, targetSearch, aliasesMap]);

  const {
    highlightedIndex: mergeHighlightIdx,
    setHighlightedIndex: setMergeHighlightIdx,
    listContainerRef: mergeListRef,
    handleKeyDown: handleMergeSearchKeyDown,
  } = useListKeyboardNav({
    itemCount: candidateItems.length,
    isOpen: isOpen && candidateItems.length > 0,
    onSelect: (idx) => {
      const c = candidateItems[idx];
      if (c) setSelectedTargetId(c.id || c.item_id);
    },
  });

  const selectedTarget = useMemo(() => {
    if (!selectedTargetId) return null;
    return items.find((it) => (it.id || it.item_id) === selectedTargetId) || null;
  }, [items, selectedTargetId]);

  // Preview calculations with standard unit compatibility & conversion
  const preview = useMemo(() => {
    if (!sourceItem || !selectedTarget) return null;

    const sUnit = (sourceItem.unit_symbol || sourceItem.unit?.symbol || '').trim();
    const tUnit = (selectedTarget.unit_symbol || selectedTarget.unit?.symbol || '').trim();
    const sNorm = normalizeUnit(sUnit);
    const tNorm = normalizeUnit(tUnit);
    const unitFactor = sNorm === tNorm ? 1 : standardFactor(sUnit, tUnit);
    const incompatibleUnits = Boolean(sUnit && tUnit && unitFactor == null);

    const effFactor = unitFactor ?? 1;
    const srcStock = Number(sourceItem.current_stock ?? sourceItem.current_quantity ?? 0);
    const srcWac = Number(sourceItem.current_weighted_average_cost ?? sourceItem.weighted_average_cost ?? 0);

    const tgtStock = Number(selectedTarget.current_stock ?? selectedTarget.current_quantity ?? 0);
    const tgtWac = Number(selectedTarget.current_weighted_average_cost ?? selectedTarget.weighted_average_cost ?? 0);

    const convertedSrcStock = srcStock * effFactor;
    const convertedSrcWac = srcWac / effFactor;
    const consolidatedStock = convertedSrcStock + tgtStock;
    let consolidatedWac = tgtWac;

    if (consolidatedStock > 0) {
      if (tgtStock <= 0 || tgtWac <= 0) {
        consolidatedWac = convertedSrcWac;
      } else {
        consolidatedWac = ((tgtStock * tgtWac) + (convertedSrcStock * convertedSrcWac)) / consolidatedStock;
      }
    }

    return {
      srcStock,
      srcWac,
      tgtStock,
      tgtWac,
      consolidatedStock,
      consolidatedWac,
      incompatibleUnits,
      sUnit,
      tUnit,
    };
  }, [sourceItem, selectedTarget]);

  if (!isOpen || !sourceItem) return null;

  const handleExecuteMerge = async () => {
    if (!selectedTargetId) {
      alert(t('inventory.merge.selectTargetWarning'));
      return;
    }

    const sourceId = sourceItem.id || sourceItem.item_id;
    const confirmText = t('inventory.merge.confirmPrompt', {
      source: `${sourceItem.name} (${sourceItem.item_code})`,
      target: `${selectedTarget.name} (${selectedTarget.item_code})`,
    });

    if (!window.confirm(confirmText)) return;

    setMerging(true);
    setErrorMessage(null);

    try {
      const res = await fetch('/api/inventory/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_item_id: sourceId,
          target_item_id: selectedTargetId,
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || t('inventory.merge.failed'));
      }

      alert(t('inventory.merge.successNotice', {
        source: sourceItem.item_code,
        target: selectedTarget.item_code,
      }));

      if (onMerged) {
        onMerged(json.result);
      }
      onClose();
    } catch (err: any) {
      console.error('Merge error:', err);
      setErrorMessage(err.message || t('inventory.merge.failed'));
    } finally {
      setMerging(false);
    }
  };

  const srcCode = sourceItem.item_code || 'ITEM';
  const srcDisp = formatInventoryItemDisplay(sourceItem, { locale });
  const srcName = srcDisp.canonicalName || ((locale === 'hi' && sourceItem.name_hi) ? sourceItem.name_hi : sourceItem.name);
  const srcUnit = sourceItem.unit_symbol || sourceItem.unit?.symbol || '';
  const srcUnitHi = sourceItem.unit_symbol_hi || sourceItem.unit?.symbol_hi || null;
  const srcStock = Number(sourceItem.current_stock ?? sourceItem.current_quantity ?? 0);
  const srcWac = Number(sourceItem.current_weighted_average_cost ?? sourceItem.weighted_average_cost ?? 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="relative w-full max-w-xl rounded-xl bg-white shadow-2xl border border-stone-200 overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-stone-200 bg-stone-50 px-6 py-4">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-lg bg-amber-100 text-amber-800">
              <GitMerge className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-stone-900">
                {t('inventory.merge.modalTitle')}
              </h2>
              <p className="text-xs text-stone-500">
                {t('inventory.merge.modalSubtitle')}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-stone-400 hover:text-stone-700 hover:bg-stone-200/60"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
          {errorMessage && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-800 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Warning Notice */}
          <div className="p-3 bg-amber-50/80 rounded-lg border border-amber-200/70 text-amber-900 flex items-start gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold">{t('inventory.merge.permanentNoticeTitle')}</div>
              <p className="text-stone-600 leading-relaxed">
                {t('inventory.merge.permanentNoticeDesc')}
              </p>
            </div>
          </div>

          {/* Source Item Card */}
          <div className="p-3.5 bg-stone-50 rounded-xl border border-stone-200 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-rose-700 uppercase tracking-wider">
                {t('inventory.merge.sourceItemHeader')} ({t('inventory.merge.willBeDeactivated')})
              </span>
              <Badge variant="outline" className="font-mono">{srcCode}</Badge>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-sm font-bold text-stone-900">
              <span>{srcName}</span>
              {srcDisp.brandLabel && (
                <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">{srcDisp.brandLabel}</span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2 text-stone-600 text-[11px]">
              <div>
                {t('inventory.merge.currentStock')}: <span className="font-semibold text-stone-900">{formatSmartQty(srcStock, srcUnit, locale, srcUnitHi)}</span>
              </div>
              <div>
                {t('inventory.merge.currentWac')}: <span className="font-semibold text-stone-900">{formatSmartRate(srcWac, srcUnit, locale, { unitSymbolHi: srcUnitHi })}</span>
              </div>
            </div>
          </div>

          {/* Target Selector */}
          <div className="space-y-2">
            <label className="block font-semibold text-stone-800">
              {t('inventory.merge.selectTargetLabel')}
            </label>
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-stone-400" />
              <input
                type="search"
                role="searchbox"
                name="yatra-filter-query"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
                autoFocus
                value={targetSearch}
                onChange={(e) => setTargetSearch(e.target.value)}
                onKeyDown={handleMergeSearchKeyDown}
                placeholder={t('inventory.merge.searchTargetPlaceholder')}
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-stone-300 text-xs text-stone-900 focus:outline-none focus:border-amber-500"
              />
            </div>

            {/* Candidate List */}
            <div ref={mergeListRef} className="max-h-40 overflow-y-auto border border-stone-200 rounded-lg divide-y divide-stone-100 bg-white">
              {candidateItems.length === 0 ? (
                <div className="p-3 text-center text-stone-400">
                  {t('inventory.merge.noCandidatesFound')}
                </div>
              ) : (
                candidateItems.map((c, candIdx) => {
                  const cId = c.id || c.item_id;
                  const isSelected = selectedTargetId === cId;
                  const isHighlighted = candIdx === mergeHighlightIdx;
                  const cDisp = formatInventoryItemDisplay(c, { locale });
                  const cName = cDisp.canonicalName || ((locale === 'hi' && c.name_hi) ? c.name_hi : c.name);
                  const cUnit = c.unit_symbol || c.unit?.symbol || '';
                  const cUnitHi = c.unit_symbol_hi || c.unit?.symbol_hi || null;
                  const cStock = Number(c.current_stock ?? c.current_quantity ?? 0);
                  const cWac = Number(c.current_weighted_average_cost ?? c.weighted_average_cost ?? 0);
                  const aliasRes = targetSearch.trim()
                    ? findMatchedAliases({ id: cId, group_id: c.group_id, name: c.name, name_hi: c.name_hi, item_code: c.item_code }, targetSearch, aliasesMap)
                    : { matchedAliases: [], aliasOnlyMatch: false };

                  return (
                    <button
                      key={cId}
                      data-kbd-index={candIdx}
                      type="button"
                      onMouseEnter={() => setMergeHighlightIdx(candIdx)}
                      onClick={() => setSelectedTargetId(cId)}
                      className={`w-full p-2.5 text-left flex items-center justify-between transition-colors ${
                        isSelected
                          ? 'bg-amber-50/80 border-l-4 border-amber-600'
                          : isHighlighted
                          ? 'bg-amber-50/50'
                          : 'hover:bg-stone-50'
                      }`}
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[10px] text-stone-500">{c.item_code}</span>
                          <span className="font-semibold text-stone-900">{cName}</span>
                          {cDisp.brandLabel && (
                            <span className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded font-medium">{cDisp.brandLabel}</span>
                          )}
                        </div>
                        {aliasRes.matchedAliases.length > 0 && (
                          <div className="text-[10px] text-amber-800 mt-0.5">
                            {aliasRes.aliasOnlyMatch ? t('inventory.search.matchesAlias') : t('inventory.search.alsoKnownAs')}: &ldquo;
                            {highlightMatchSegments(aliasRes.matchedAliases[0], targetSearch).map((seg, sIdx) =>
                              seg.highlight ? <mark key={sIdx} className="bg-amber-200/90 text-amber-950 rounded px-0.5">{seg.text}</mark> : <span key={sIdx}>{seg.text}</span>
                            )}&rdquo;
                          </div>
                        )}
                        <div className="text-[10px] text-stone-500 mt-0.5">
                          {t('inventory.merge.stock')}: {formatSmartQty(cStock, cUnit, locale, cUnitHi)} • {formatSmartRate(cWac, cUnit, locale, { unitSymbolHi: cUnitHi })}
                        </div>
                      </div>
                      {isSelected && <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Merge Result Preview */}
          {selectedTarget && preview && (() => {
            const tgtDisp = formatInventoryItemDisplay(selectedTarget, { locale });
            const tgtUnit = selectedTarget.unit_symbol || selectedTarget.unit?.symbol || srcUnit;
            const tgtUnitHi = selectedTarget.unit_symbol_hi || selectedTarget.unit?.symbol_hi || null;
            return (
            <div className="p-3.5 bg-emerald-50/70 rounded-xl border border-emerald-200 space-y-2">
              <div className="flex items-center gap-1.5 text-emerald-800 font-bold">
                <ArrowRight className="h-4 w-4" />
                <span>{t('inventory.merge.previewHeader')}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-emerald-950 font-semibold">
                <span>{tgtDisp.canonicalName || selectedTarget.name}</span>
                {tgtDisp.brandLabel && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-900">{tgtDisp.brandLabel}</span>}
                <span className="font-mono text-stone-600">({selectedTarget.item_code})</span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11px] pt-1 border-t border-emerald-200/60">
                <div>
                  <span className="text-stone-600">{t('inventory.merge.consolidatedStock')}:</span>{' '}
                  <strong className="text-emerald-900">{formatSmartQty(preview.consolidatedStock, tgtUnit, locale, tgtUnitHi)}</strong>
                  <div className="text-[10px] text-stone-500">
                    ({formatSmartQty(preview.tgtStock, tgtUnit, locale, tgtUnitHi)} + {formatSmartQty(preview.srcStock, srcUnit, locale, srcUnitHi)})
                  </div>
                </div>
                <div>
                  <span className="text-stone-600">{t('inventory.merge.newMovingWac')}:</span>{' '}
                  <strong className="text-emerald-900">{formatSmartRate(preview.consolidatedWac, tgtUnit, locale, { unitSymbolHi: tgtUnitHi })}</strong>
                </div>
              </div>
              {preview.incompatibleUnits && (
                <div className="p-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-medium">
                  {locale === 'hi'
                    ? `यूनिट अलग हैं (${preview.sUnit} → ${preview.tUnit}): जब तक दोनों के बीच कन्वर्जन सेट नहीं होगा, मर्ज नहीं होगा।`
                    : `Different units (${preview.sUnit} → ${preview.tUnit}): add a unit conversion before merging.`}
                </div>
              )}
              <div className="text-[10px] text-stone-500 pt-1">
                ↳ {t('inventory.merge.autoAliasExplanation', { name: srcName })}
              </div>
            </div>
            );
          })()}
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-2 border-t border-stone-200 bg-stone-50 px-6 py-3">
          <Button type="button" variant="secondary" onClick={onClose} disabled={merging}>
            {t('inventory.merge.cancel')}
          </Button>
          <Button
            type="button"
            variant="amber"
            onClick={handleExecuteMerge}
            disabled={!selectedTargetId || merging}
            className="gap-1.5"
          >
            {merging ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{t('inventory.merge.merging')}</span>
              </>
            ) : (
              <>
                <GitMerge className="h-3.5 w-3.5" />
                <span>{t('inventory.merge.executeMergeBtn')}</span>
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
