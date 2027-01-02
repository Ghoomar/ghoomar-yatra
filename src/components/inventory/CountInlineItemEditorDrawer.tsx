'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Edit2,
  Loader2,
  Package,
  Plus,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName, getLocalizedMasterSymbol } from '@/lib/i18n/master-data';
import { suggestHindiName } from '@/lib/i18n/suggest-hindi';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { ACCOUNTING_CLASSIFICATIONS, normalizeClassification } from '@/lib/inventory/classifications';
import { normalizeInlineBrandName } from '@/lib/inventory/inline-brand';
import type { CountPack, CountSku, CountUnit } from '@/lib/inventory/count-units';

const INVENTORY_CLASSES = [
  'Food Raw Material',
  'Non-Food Consumable',
  'Physical Asset',
  'Uniform',
] as const;

const QUICK_PACK_NAMES = ['btl', 'pkt', 'box', 'jar', 'tin', 'bag', 'can', 'carton'] as const;

export interface EditorCategory {
  id: string;
  name: string;
  name_hi?: string | null;
  inventory_class?: string | null;
  default_accounting_classification?: string | null;
}

export interface EditorIngredientGroup {
  id: string;
  name: string;
  name_hi?: string | null;
  group_code?: string | null;
}

export interface CountInlineItemEditorDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  item: CountSku;
  countId: string;
  hasHistory: boolean;
  units: CountUnit[];
  categories: EditorCategory[];
  ingredientGroups: EditorIngredientGroup[];
  initialPacks: CountPack[];
  onItemSaved: (result: {
    item: CountSku;
    updatedScope: Record<string, string> | null;
    deactivatedPackagingCount: number;
    packagingUnits: CountPack[];
    ingredientGroups: EditorIngredientGroup[];
  }) => void;
  onPackagingChanged: (result: {
    itemId: string;
    packagingUnits: CountPack[];
    deletedPackagingId?: string;
    mode: string;
    referencedPurchaseLines: number;
  }) => void;
}

export function CountInlineItemEditorDrawer({
  isOpen,
  onClose,
  item,
  countId,
  hasHistory,
  units,
  categories,
  ingredientGroups,
  initialPacks,
  onItemSaved,
  onPackagingChanged,
}: CountInlineItemEditorDrawerProps) {
  const { t, locale } = useI18n();
  const tr = (key: string, params?: Record<string, string | number>) =>
    t(`inventory.closing.editor.${key}`, params);

  const [tab, setTab] = useState<'details' | 'packaging'>('details');

  // Details tab state
  const [name, setName] = useState('');
  const [nameHi, setNameHi] = useState('');
  const [isCustomHindi, setIsCustomHindi] = useState(false);
  const [brandName, setBrandName] = useState('');
  const [inventoryClass, setInventoryClass] = useState<string>('Food Raw Material');
  const [categoryId, setCategoryId] = useState<string>('');
  const [classification, setClassification] = useState<string>('Others');
  const [groupId, setGroupId] = useState<string>('');
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [baseUnitId, setBaseUnitId] = useState<string>('');
  const [savingDetails, setSavingDetails] = useState(false);
  const [detailsError, setDetailsError] = useState('');
  const [detailsSuccess, setDetailsSuccess] = useState('');

  // Packaging tab state
  const [packs, setPacks] = useState<CountPack[]>(initialPacks);
  const [loadingPacks, setLoadingPacks] = useState(false);
  const [packBusyId, setPackBusyId] = useState<string | null>(null);
  const [packError, setPackError] = useState('');
  const [packSuccess, setPackSuccess] = useState('');
  const [newPackName, setNewPackName] = useState('');
  const [newPackSize, setNewPackSize] = useState('');
  const [newPackDefault, setNewPackDefault] = useState(false);
  const [editingPackId, setEditingPackId] = useState<string | null>(null);
  const [editingPackName, setEditingPackName] = useState('');
  const [editingPackSize, setEditingPackSize] = useState('');

  useModalKeyboard(isOpen, () => {
    if (!savingDetails && !packBusyId) onClose();
  });

  useEffect(() => {
    if (!isOpen) return;
    setTab('details');
    setName(item.name || '');
    setNameHi(item.name_hi || '');
    setIsCustomHindi(Boolean(item.name_hi && String(item.name_hi).trim()));
    setBrandName(item.brand_name || 'Generic');
    setInventoryClass(item.inventory_class || 'Food Raw Material');
    setCategoryId(item.category_id || '');
    setClassification(normalizeClassification(item.accounting_classification));
    setGroupId(item.group_id || '');
    setShowNewGroup(false);
    setNewGroupName('');
    setBaseUnitId(item.unit_id || '');
    setDetailsError('');
    setDetailsSuccess('');
    setPackError('');
    setPackSuccess('');
    setEditingPackId(null);
    setNewPackName('');
    setNewPackSize('');
    setNewPackDefault(false);
    setPacks(initialPacks);

    // Fetch live packaging usage counts from Admin API
    let active = true;
    setLoadingPacks(true);
    fetch(`/api/inventory/count/admin-packaging?itemId=${encodeURIComponent(item.id)}`, {
      credentials: 'include',
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (active && json?.success && Array.isArray(json.packagingUnits)) {
          setPacks(json.packagingUnits);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingPacks(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, item.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const baseUnitObj = useMemo(
    () => units.find((u) => u.id === (baseUnitId || item.unit_id)) || null,
    [units, baseUnitId, item.unit_id]
  );
  const baseUnitLabel = baseUnitObj ? getLocalizedMasterSymbol(baseUnitObj, locale) : '';

  const filteredCategories = useMemo(() => {
    const exact = categories.filter((c) => !c.inventory_class || c.inventory_class === inventoryClass);
    return exact.length > 0 ? exact : categories;
  }, [categories, inventoryClass]);

  if (!isOpen) return null;

  const handleSaveDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setDetailsError(tr('nameRequired'));
      return;
    }

    setSavingDetails(true);
    setDetailsError('');
    setDetailsSuccess('');
    try {
      const normalizedBrand = normalizeInlineBrandName(brandName) || 'Generic';
      const body: Record<string, unknown> = {
        itemId: item.id,
        countId,
        name: name.trim(),
        name_hi: nameHi.trim() || null,
        brand_name: normalizedBrand,
        inventory_class: inventoryClass,
        category_id: categoryId || null,
        accounting_classification: classification,
        group_id: showNewGroup ? null : (groupId || null),
        ...(showNewGroup && newGroupName.trim() ? { new_group_name: newGroupName.trim() } : {}),
        unit_id: baseUnitId || item.unit_id,
      };

      const res = await fetch('/api/inventory/count/admin-item-edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        if (json.error_code === 'UNIT_LOCKED_HAS_HISTORY') {
          throw new Error(tr('errUnitLockedHistory'));
        }
        if (json.error_code === 'ITEM_COUNTED_CLEAR_FIRST') {
          throw new Error(tr('errClearCountFirst'));
        }
        if (json.error_code === 'EXISTING_SIBLING_BRAND') {
          throw new Error(tr('errDuplicateSibling', { brand: json.existingBrandName || normalizedBrand }));
        }
        throw new Error(json.error || tr('errSaveFailed'));
      }

      if (Array.isArray(json.packagingUnits)) {
        setPacks(json.packagingUnits);
      }
      setShowNewGroup(false);
      setNewGroupName('');
      if (json.item?.group_id) setGroupId(json.item.group_id);
      setDetailsSuccess(
        json.deactivatedPackagingCount > 0
          ? tr('savedWithPacksDeactivated', { count: json.deactivatedPackagingCount })
          : tr('savedDetails')
      );
      onItemSaved({
        item: json.item,
        updatedScope: json.updatedScope ?? null,
        deactivatedPackagingCount: Number(json.deactivatedPackagingCount || 0),
        packagingUnits: Array.isArray(json.packagingUnits) ? json.packagingUnits : packs,
        ingredientGroups: Array.isArray(json.ingredientGroups) ? json.ingredientGroups : ingredientGroups,
      });
    } catch (err: unknown) {
      setDetailsError(err instanceof Error ? err.message : tr('errSaveFailed'));
    } finally {
      setSavingDetails(false);
    }
  };

  const handlePackAction = async (
    action: 'add' | 'update' | 'delete',
    packagingId: string | null,
    payload: Record<string, unknown>,
    busyKey: string
  ) => {
    setPackBusyId(busyKey);
    setPackError('');
    setPackSuccess('');
    try {
      const res = await fetch('/api/inventory/count/admin-packaging', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          action,
          itemId: item.id,
          ...(packagingId ? { packagingId } : {}),
          ...payload,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        if (json.error_code === 'DUPLICATE_PACKAGING_UNIT') throw new Error(tr('errDupPack'));
        if (json.error_code === 'PACKAGING_IN_USE_CANNOT_RESIZE') throw new Error(tr('errPackInUseResize'));
        if (json.error_code === 'PACK_SIZE_INVALID') throw new Error(tr('errPackSize'));
        if (json.error_code === 'PACK_NAME_REQUIRED') throw new Error(tr('errPackName'));
        throw new Error(json.error || tr('errSaveFailed'));
      }

      const nextPacks: CountPack[] = Array.isArray(json.packagingUnits) ? json.packagingUnits : [];
      setPacks(nextPacks);
      if (action === 'add') {
        setNewPackName('');
        setNewPackSize('');
        setNewPackDefault(false);
        setPackSuccess(tr('packAdded'));
      } else if (action === 'update') {
        setEditingPackId(null);
        setPackSuccess(tr('packUpdated'));
      } else if (action === 'delete') {
        setPackSuccess(
          json.mode === 'deactivated'
            ? tr('packDeactivated', { count: json.referencedPurchaseLines || 0 })
            : tr('packDeleted')
        );
      }
      onPackagingChanged({
        itemId: item.id,
        packagingUnits: nextPacks,
        deletedPackagingId: action === 'delete' && packagingId ? packagingId : undefined,
        mode: json.mode || action,
        referencedPurchaseLines: Number(json.referencedPurchaseLines || 0),
      });
    } catch (err: unknown) {
      setPackError(err instanceof Error ? err.message : tr('errSaveFailed'));
    } finally {
      setPackBusyId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={tr('title')}
      className="fixed inset-0 z-55 flex items-end sm:items-center justify-center bg-black/50 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !savingDetails && !packBusyId) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-t-2xl sm:rounded-2xl bg-white shadow-2xl border border-stone-200 flex flex-col max-h-[90dvh] overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-2 border-b border-stone-200 bg-stone-50 px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-stone-900 truncate">{tr('title')}</h2>
            <p className="text-xs text-stone-500 font-mono truncate">{item.item_code} · {item.name}</p>
          </div>
          <button
            type="button"
            aria-label={t('common.close')}
            disabled={savingDetails || Boolean(packBusyId)}
            onClick={onClose}
            className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-200/70 shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* 2 Tabs: Details | Packaging (count) */}
        <div className="flex border-b border-stone-200 bg-white px-4 gap-4 text-xs sm:text-sm font-semibold">
          <button
            type="button"
            onClick={() => setTab('details')}
            className={`py-2.5 border-b-2 transition-colors ${
              tab === 'details'
                ? 'border-amber-600 text-amber-900'
                : 'border-transparent text-stone-500 hover:text-stone-800'
            }`}
          >
            {tr('tabDetails')}
          </button>
          <button
            type="button"
            onClick={() => setTab('packaging')}
            className={`py-2.5 border-b-2 transition-colors flex items-center gap-1.5 ${
              tab === 'packaging'
                ? 'border-amber-600 text-amber-900'
                : 'border-transparent text-stone-500 hover:text-stone-800'
            }`}
          >
            <Package className="h-3.5 w-3.5" />
            <span>{tr('tabPackaging', { count: packs.length })}</span>
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
          {tab === 'details' ? (
            <form id="inline-item-editor-form" onSubmit={handleSaveDetails} className="space-y-3">
              {detailsError && (
                <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
                  <span>{detailsError}</span>
                </div>
              )}
              {detailsSuccess && (
                <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 flex items-center gap-2">
                  <Check className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>{detailsSuccess}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-stone-700 mb-1">{tr('nameEn')}</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => {
                    const next = e.target.value;
                    setName(next);
                    if (!isCustomHindi) {
                      setNameHi(next.trim() ? suggestHindiName(next, 'inventory_item').suggestion : '');
                    }
                  }}
                  className="min-h-10 w-full rounded-lg border border-stone-300 bg-white px-3 text-sm text-stone-900 focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-semibold text-stone-700">{tr('nameHi')}</label>
                  <button
                    type="button"
                    onClick={() => {
                      setIsCustomHindi(false);
                      setNameHi(name.trim() ? suggestHindiName(name, 'inventory_item').suggestion : '');
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 hover:text-amber-950"
                  >
                    <Sparkles className="h-3 w-3" />
                    {tr('suggestHi')}
                  </button>
                </div>
                <input
                  type="text"
                  value={nameHi}
                  onChange={(e) => {
                    const next = e.target.value;
                    setNameHi(next);
                    setIsCustomHindi(Boolean(next.trim()));
                  }}
                  className="min-h-10 w-full rounded-lg border border-stone-300 bg-white px-3 text-sm text-stone-900 focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1">{tr('brand')}</label>
                  <input
                    type="text"
                    value={brandName}
                    onChange={(e) => setBrandName(e.target.value)}
                    className="min-h-10 w-full rounded-lg border border-stone-300 bg-white px-3 text-sm text-stone-900 focus:border-amber-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1">{tr('itemType')}</label>
                  <SearchableSelect
                    value={inventoryClass}
                    onChange={(nextClass) => {
                      setInventoryClass(nextClass);
                      const currentCat = categories.find((c) => c.id === categoryId);
                      if (currentCat?.inventory_class && currentCat.inventory_class !== nextClass) {
                        setCategoryId('');
                      }
                    }}
                    searchable={false}
                    options={INVENTORY_CLASSES.map((cls) => ({
                      value: cls,
                      label: t(`inventory.classes.${cls}`),
                    }))}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1">{tr('category')}</label>
                  <SearchableSelect
                    value={categoryId}
                    onChange={(val) => {
                      setCategoryId(val);
                      const cat = categories.find((c) => c.id === val);
                      if (cat?.default_accounting_classification) {
                        setClassification(normalizeClassification(cat.default_accounting_classification));
                      }
                    }}
                    allowClear
                    placeholder={t('inventory.modal.selectCategory')}
                    options={filteredCategories.map((c) => ({
                      value: c.id,
                      label: getLocalizedMasterName(c, locale),
                    }))}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-stone-700 mb-1">{tr('classification')}</label>
                  <SearchableSelect
                    value={classification}
                    onChange={setClassification}
                    options={ACCOUNTING_CLASSIFICATIONS.map((ac) => ({
                      value: ac,
                      label: t(`inventory.modal.classifications.${ac}`),
                    }))}
                  />
                </div>
              </div>

              {/* Ingredient Group + Inline + New Group */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-stone-700">{tr('ingredientGroup')}</label>
                  <button
                    type="button"
                    onClick={() => setShowNewGroup((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 hover:text-amber-950"
                  >
                    <Plus className="h-3 w-3" />
                    {showNewGroup ? t('common.cancel') : tr('newGroupBtn')}
                  </button>
                </div>
                {showNewGroup ? (
                  <input
                    type="text"
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                    placeholder={tr('newGroupPlaceholder')}
                    className="min-h-10 w-full rounded-lg border border-amber-400 bg-amber-50/40 px-3 text-sm text-stone-900 focus:border-amber-600 focus:outline-none"
                  />
                ) : (
                  <SearchableSelect
                    value={groupId}
                    onChange={setGroupId}
                    allowClear
                    placeholder={tr('selectGroup')}
                    options={ingredientGroups.map((g) => ({
                      value: g.id,
                      label: getLocalizedMasterName(g, locale),
                    }))}
                  />
                )}
              </div>

              {/* Base Unit (STRICTLY disabled when hasHistory === true) */}
              <div className="space-y-1">
                <label className="block text-xs font-semibold text-stone-700">{tr('baseUnit')}</label>
                <SearchableSelect
                  value={baseUnitId}
                  onChange={setBaseUnitId}
                  disabled={hasHistory}
                  options={units.map((u) => ({
                    value: u.id,
                    label: `${u.name ? getLocalizedMasterName({ name: u.name }, locale) + ' ' : ''}(${getLocalizedMasterSymbol(u, locale)})`,
                  }))}
                />
                {hasHistory ? (
                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                    {tr('unitLockedNote')}
                  </p>
                ) : (
                  <p className="text-[11px] text-stone-500">{tr('unitEditableNote')}</p>
                )}
              </div>
            </form>
          ) : (
            <div className="space-y-3">
              {packError && (
                <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
                  <span>{packError}</span>
                </div>
              )}
              {packSuccess && (
                <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 flex items-center gap-2">
                  <Check className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>{packSuccess}</span>
                </div>
              )}

              {loadingPacks ? (
                <div className="py-4 flex items-center justify-center gap-2 text-xs text-stone-500">
                  <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
                  <span>{tr('loadingPacks')}</span>
                </div>
              ) : packs.length === 0 ? (
                <p className="text-xs text-stone-500 text-center py-3 rounded-lg border border-dashed border-stone-300">
                  {tr('noPacks')}
                </p>
              ) : (
                <ul className="space-y-2">
                  {packs.map((pack) => {
                    const usageCount = Number(pack.usage_count || 0);
                    const isEditing = editingPackId === pack.id;
                    const busyRow = packBusyId === pack.id;

                    return (
                      <li key={pack.id} className="rounded-xl border border-stone-200 bg-stone-50/60 p-3 space-y-2">
                        {isEditing ? (
                          <div className="space-y-2">
                            <div className="grid grid-cols-2 gap-2">
                              <input
                                type="text"
                                value={editingPackName}
                                onChange={(e) => setEditingPackName(e.target.value)}
                                placeholder={tr('packNamePlaceholder')}
                                className="min-h-9 rounded-lg border border-stone-300 bg-white px-2.5 text-xs"
                              />
                              <input
                                type="number"
                                step="any"
                                min="0.0001"
                                value={editingPackSize}
                                onChange={(e) => setEditingPackSize(e.target.value)}
                                placeholder={baseUnitLabel}
                                className="min-h-9 rounded-lg border border-stone-300 bg-white px-2.5 text-xs font-mono"
                              />
                            </div>
                            <div className="flex justify-end gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => setEditingPackId(null)}
                              >
                                {t('common.cancel')}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="amber"
                                disabled={
                                  busyRow ||
                                  !editingPackName.trim() ||
                                  !Number.isFinite(Number(editingPackSize)) ||
                                  Number(editingPackSize) <= 0
                                }
                                onClick={() => {
                                  const nextName = editingPackName.trim();
                                  const renamed = nextName !== (pack.pack_unit_name || '').trim();
                                  handlePackAction(
                                    'update',
                                    pack.id,
                                    {
                                      pack_unit_name: nextName,
                                      pack_size_in_base_units: Number(editingPackSize),
                                      ...(renamed ? { pack_unit_id: null } : {}),
                                    },
                                    pack.id
                                  );
                                }}
                              >
                                {busyRow ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t('common.save')}
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-xs font-bold text-stone-900">
                                  1 {pack.pack_unit_name} = {Number(pack.pack_size_in_base_units)} {baseUnitLabel}
                                </span>
                                {pack.is_default && (
                                  <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 border border-amber-300 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                    <Star className="h-2.5 w-2.5 fill-amber-600 text-amber-600" />
                                    {tr('defaultBadge')}
                                  </span>
                                )}
                              </div>
                              <span
                                className={`inline-block mt-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                  usageCount > 0
                                    ? 'bg-sky-50 text-sky-800 border border-sky-200'
                                    : 'bg-stone-100 text-stone-600 border border-stone-200'
                                }`}
                              >
                                {usageCount > 0 ? tr('usedOnBills', { count: usageCount }) : tr('unusedBadge')}
                              </span>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              {!pack.is_default && (
                                <button
                                  type="button"
                                  disabled={busyRow}
                                  title={tr('setDefault')}
                                  onClick={() =>
                                    handlePackAction('update', pack.id, { is_default: true }, pack.id)
                                  }
                                  className="rounded-lg border border-stone-200 bg-white px-2 py-1 text-[11px] font-medium text-stone-700 hover:bg-amber-50 hover:border-amber-300"
                                >
                                  {tr('setDefault')}
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busyRow}
                                aria-label={tr('editPack')}
                                onClick={() => {
                                  setEditingPackId(pack.id);
                                  setEditingPackName(pack.pack_unit_name);
                                  setEditingPackSize(String(pack.pack_size_in_base_units));
                                  setPackError('');
                                }}
                                className="rounded-lg border border-stone-200 bg-white p-1.5 text-stone-600 hover:bg-stone-100"
                              >
                                <Edit2 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={busyRow}
                                aria-label={usageCount > 0 ? tr('deactivatePack') : tr('deletePack')}
                                onClick={() => handlePackAction('delete', pack.id, {}, pack.id)}
                                className="rounded-lg border border-rose-200 bg-white p-1.5 text-rose-700 hover:bg-rose-50"
                              >
                                {busyRow ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* Add Pack Unit Form */}
              <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-3 space-y-2.5">
                <p className="text-xs font-bold text-stone-900">{tr('addPackTitle')}</p>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_PACK_NAMES.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setNewPackName(preset)}
                      className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                        newPackName.trim().toLowerCase() === preset
                          ? 'border-amber-500 bg-amber-100 text-amber-950'
                          : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-50'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={newPackName}
                    onChange={(e) => setNewPackName(e.target.value)}
                    placeholder={tr('packNamePlaceholder')}
                    className="min-h-9 rounded-lg border border-stone-300 bg-white px-2.5 text-xs"
                  />
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      step="any"
                      min="0.0001"
                      value={newPackSize}
                      onChange={(e) => setNewPackSize(e.target.value)}
                      placeholder={tr('packSizePlaceholder', { unit: baseUnitLabel || 'unit' })}
                      className="min-h-9 flex-1 min-w-0 rounded-lg border border-stone-300 bg-white px-2.5 text-xs font-mono"
                    />
                    <span className="text-xs font-mono text-stone-600 shrink-0">{baseUnitLabel}</span>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-xs text-stone-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newPackDefault}
                      onChange={(e) => setNewPackDefault(e.target.checked)}
                    />
                    <span>{tr('markDefault')}</span>
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    variant="amber"
                    disabled={packBusyId === 'add' || !newPackName.trim() || !newPackSize.trim()}
                    onClick={() =>
                      handlePackAction(
                        'add',
                        null,
                        {
                          pack_unit_name: newPackName.trim(),
                          pack_size_in_base_units: Number(newPackSize),
                          brand_name: item.brand_name || 'Generic',
                          is_default: newPackDefault,
                        },
                        'add'
                      )
                    }
                  >
                    {packBusyId === 'add' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : tr('addPackBtn')}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-2 border-t border-stone-200 bg-stone-50 px-4 py-3">
          <Button
            type="button"
            variant="outline"
            disabled={savingDetails || Boolean(packBusyId)}
            onClick={onClose}
          >
            {t('common.close')}
          </Button>
          {tab === 'details' && (
            <Button
              type="submit"
              form="inline-item-editor-form"
              variant="amber"
              disabled={savingDetails}
            >
              {savingDetails ? tr('saving') : t('common.save')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
