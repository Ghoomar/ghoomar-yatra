'use client';

import { standardFactor } from '@/lib/sops/costing/units';
import {
  PACKAGING_CONTAINER_PRESETS,
  formatPackagingOptionLabel,
  getCrossDimensionMeasureOptions,
  getStandardConversionFactor,
  getUnitDimensionSimple,
  resolveConversionFactorToBase,
  resolvePurchaseUnitSelection,
} from '@/lib/inventory/purchase-units';
import { formatSmartQty } from '@/lib/units/display-format';
import { formatProperNoun } from '@/lib/text/title-case';

import React, { useState, useEffect, useMemo } from 'react';
import { Button } from '@/components/ui/Button';
import { createClient } from '@/lib/supabase/client';
import { Unit } from '@/lib/types/database';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName, getLocalizedMasterSymbol } from '@/lib/i18n/master-data';
import { useAppRole } from '@/components/layout/AppShell';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import {
  X,
  Package,
  AlertCircle,
  Tag,
  ArrowLeftRight,
  Trash2,
  Plus,
  Loader2,
  Lock,
  Pencil,
  Layers,
  ChevronDown,
  ChevronUp,
  Archive,
} from 'lucide-react';

import { logAuditAction } from '@/lib/audit-logger';
import { BilingualNameInput } from '@/components/admin/BilingualNameInput';
import { formatNumber } from '@/lib/utils';

interface ItemModalProps {
  isOpen: boolean;
  onClose: () => void;
  item?: any | null;
  onSaved?: (item: any) => void;
  onPackagingUpdated?: (itemId: string, packagings: any[]) => void;
}

const INVENTORY_CLASSES = [
  'Food Raw Material',
  'Non-Food Consumable',
  'Physical Asset',
  'Uniform',
];

const ACCOUNTING_CLASSIFICATIONS = [
  'Dairy',
  'Mandi',
  'Grocery',
  'Housekeeping',
  'Mineral Water',
  'Gas',
  'Koyla',
  'Other',
] as const;

const STORAGE_TYPES = [
  'Ambient',
  'Refrigerated',
  'Frozen',
  'Fresh',
  'Other',
];

const REPLENISHMENT_FREQUENCIES = [
  'Daily',
  'Periodic',
  'Monthly',
  'As Required',
];

export function ItemModal({ isOpen, onClose, item, onSaved, onPackagingUpdated }: ItemModalProps) {
  const { t, locale } = useI18n();
  const { role } = useAppRole();
  const isAdminOrGm = ['Admin', 'Owner', 'General Manager'].includes(role || '');
  const supabase = createClient();
  const isEdit = Boolean(item?.id || item?.item_id);
  const itemId = item?.id || item?.item_id;

  const [itemCode, setItemCode] = useState('');
  const [name, setName] = useState('');
  const [nameHi, setNameHi] = useState('');
  const [brandName, setBrandName] = useState('Generic');
  const [isCustomHindi, setIsCustomHindi] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [inventoryClass, setInventoryClass] = useState('Food Raw Material');
  const [accountingClassification, setAccountingClassification] = useState<string>('Grocery');
  const [manualFactor, setManualFactor] = useState('1');
  const [confirmed, setConfirmed] = useState(false);
  const [unitId, setUnitId] = useState('');
  const [secondaryUnitId, setSecondaryUnitId] = useState('');
  const [conversionFactor, setConversionFactor] = useState<number>(1);
  const [defaultPurchaseUnitKey, setDefaultPurchaseUnitKey] = useState<string>('');
  const [storageType, setStorageType] = useState('Ambient');
  const [minimumStock, setMinimumStock] = useState<number>(0);
  const [preferredStock, setPreferredStock] = useState<number>(0);
  const [abcClass, setAbcClass] = useState<string>('routine_monitoring');
  const [maxStockLevel, setMaxStockLevel] = useState<string>('');
  const [shelfLifeDays, setShelfLifeDays] = useState<string>('');
  const [minMaxUnitMode, setMinMaxUnitMode] = useState<'base' | 'kilo_liter'>('base');

  const switchMinMaxMode = (newMode: 'base' | 'kilo_liter') => {
    if (newMode === minMaxUnitMode) return;
    if (newMode === 'kilo_liter') {
      if (minimumStock) setMinimumStock(Math.round((minimumStock / 1000) * 10000) / 10000);
      if (maxStockLevel && !isNaN(Number(maxStockLevel))) {
        setMaxStockLevel(String(Math.round((Number(maxStockLevel) / 1000) * 10000) / 10000));
      }
    } else {
      if (minimumStock) setMinimumStock(Math.round(minimumStock * 1000));
      if (maxStockLevel && !isNaN(Number(maxStockLevel))) {
        setMaxStockLevel(String(Math.round(Number(maxStockLevel) * 1000)));
      }
    }
    setMinMaxUnitMode(newMode);
  };

  const [replenishmentFrequency, setReplenishmentFrequency] = useState('As Required');
  const [notes, setNotes] = useState('');
  const [isActive, setIsActive] = useState(true);

  const [categories, setCategories] = useState<any[]>([]);
  const [units, setUnits] = useState<Unit[]>([]);
  const [saving, setSaving] = useState(false);

  useModalKeyboard(isOpen, onClose);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Aliases state
  const [aliasesList, setAliasesList] = useState<any[]>([]);
  const [loadingAliases, setLoadingAliases] = useState(false);
  const [newAliasText, setNewAliasText] = useState('');
  const [newAliasType, setNewAliasType] = useState('colloquial');
  const [addingAlias, setAddingAlias] = useState(false);

  // Packaging Units state (single source of truth via item_packaging_units)
  const [packagingsList, setPackagingsList] = useState<any[]>([]);
  const [pendingPackagings, setPendingPackagings] = useState<any[]>([]);
  const [loadingPackagings, setLoadingPackagings] = useState(false);
  const [pkgLoadError, setPkgLoadError] = useState<string | null>(null);
  const [pkgFeedback, setPkgFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [showAddPkgForm, setShowAddPkgForm] = useState(false);
  const [pkgFormMode, setPkgFormMode] = useState<'direct' | 'nested'>('direct');
  const [pkgLabelPreset, setPkgLabelPreset] = useState<string>('Box');
  const [pkgCustomLabel, setPkgCustomLabel] = useState('');
  const [pkgBrandInput, setPkgBrandInput] = useState('');
  const [pkgDirectSize, setPkgDirectSize] = useState('');
  const [pkgDirectUnitSymbol, setPkgDirectUnitSymbol] = useState('');
  const [pkgParentId, setPkgParentId] = useState('');
  const [pkgUnitsPerParent, setPkgUnitsPerParent] = useState('');
  const [pkgDensityInput, setPkgDensityInput] = useState('');
  const [pkgIsDefault, setPkgIsDefault] = useState(false);
  const [savingPkg, setSavingPkg] = useState(false);

  // Edit / Delete packaging sub-state
  const [editingPkgId, setEditingPkgId] = useState<string | null>(null);
  const [editPkgName, setEditPkgName] = useState('');
  const [editPkgBrand, setEditPkgBrand] = useState('');
  const [editPkgMode, setEditPkgMode] = useState<'direct' | 'nested'>('direct');
  const [editPkgSize, setEditPkgSize] = useState('');
  const [editPkgUnitSymbol, setEditPkgUnitSymbol] = useState('');
  const [editPkgDensityInput, setEditPkgDensityInput] = useState('');
  const [editPkgParentId, setEditPkgParentId] = useState('');
  const [editPkgUnitsPerParent, setEditPkgUnitsPerParent] = useState('');
  const [editPkgIsDefault, setEditPkgIsDefault] = useState(false);
  const [editPkgConversionMode, setEditPkgConversionMode] = useState<'future_only' | 'recalculate_historical'>('future_only');
  const [deletingPkgId, setDeletingPkgId] = useState<string | null>(null);
  const [remapTargetId, setRemapTargetId] = useState<string>('');

  // Recipe / cross-dimension conversions state (collapsed unless active)
  const [showRecipeConversions, setShowRecipeConversions] = useState(false);
  const [conversionsList, setConversionsList] = useState<any[]>([]);
  const [loadingConversions, setLoadingConversions] = useState(false);
  const [convMultiplier, setConvMultiplier] = useState<string>('');
  const [convToUnit, setConvToUnit] = useState<string>('');
  const [convNotes, setConvNotes] = useState<string>('');
  const [addingConversion, setAddingConversion] = useState(false);

  const baseUnitObj = useMemo(() => units.find((u) => u.id === unitId), [units, unitId]);
  const secUnitObj = useMemo(() => units.find((u) => u.id === secondaryUnitId), [units, secondaryUnitId]);
  const baseSymbol = baseUnitObj?.symbol || 'unit';
  const baseSymbolHi = baseUnitObj?.symbol_hi || null;

  // Automatically recognize and lock standard unit pairs (kg<->g, g<->mg, L<->ml, dozen<->pcs, 1:1)
  const autoStdFactor = useMemo(() => {
    if (!secondaryUnitId || secondaryUnitId === unitId) return 1;
    if (!baseUnitObj?.symbol || !secUnitObj?.symbol) return null;
    return getStandardConversionFactor(secUnitObj.symbol, baseUnitObj.symbol);
  }, [secondaryUnitId, unitId, baseUnitObj?.symbol, secUnitObj?.symbol]);

  const isSameUnit = !secondaryUnitId || secondaryUnitId === unitId;
  const isLockedConversion = isSameUnit || autoStdFactor !== null;
  const effectiveConversionFactor = isSameUnit ? 1 : autoStdFactor !== null ? autoStdFactor : conversionFactor;

  useEffect(() => {
    if (autoStdFactor !== null && !isSameUnit) {
      setConversionFactor(autoStdFactor);
    }
  }, [autoStdFactor, isSameUnit]);

  const fetchAliases = async () => {
    if (!itemId) return;
    setLoadingAliases(true);
    try {
      const res = await fetch(`/api/inventory/aliases?item_id=${itemId}${item?.group_id ? `&group_id=${item.group_id}` : ''}`);
      const data = await res.json();
      if (data.aliases) setAliasesList(data.aliases);
    } catch (e) {
      console.error('Error fetching aliases:', e);
    } finally {
      setLoadingAliases(false);
    }
  };

  const fetchPackagings = async (outerSignal?: AbortSignal) => {
    if (!itemId) {
      setLoadingPackagings(false);
      return;
    }
    setLoadingPackagings(true);
    setPkgLoadError(null);
    const timeoutController = new AbortController();
    const timer = window.setTimeout(() => timeoutController.abort(), 10000);
    const onOuterAbort = () => timeoutController.abort();
    outerSignal?.addEventListener('abort', onOuterAbort);

    try {
      const res = await fetch(`/api/inventory/packaging?item_id=${itemId}`, {
        signal: timeoutController.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (outerSignal?.aborted) return;
      if (!res.ok) {
        setPkgLoadError(data.error || 'Could not load purchase units.');
        return;
      }
      if (Array.isArray(data.packagings)) {
        setPackagingsList(data.packagings);
        onPackagingUpdated?.(itemId, data.packagings);
      }
    } catch (e: any) {
      if (outerSignal?.aborted) return;
      console.error('Error fetching packagings:', e);
      setPkgLoadError(
        e?.name === 'AbortError'
          ? 'Purchase units request timed out. Please retry.'
          : e?.message || 'Could not load purchase units.'
      );
    } finally {
      window.clearTimeout(timer);
      outerSignal?.removeEventListener('abort', onOuterAbort);
      if (!outerSignal?.aborted) {
        setLoadingPackagings(false);
      }
    }
  };

  const fetchConversions = async () => {
    if (!itemId) return;
    setLoadingConversions(true);
    try {
      const res = await fetch(`/api/sops/conversions?item_id=${itemId}${item?.group_id ? `&group_id=${item.group_id}` : ''}`);
      const data = await res.json();
      if (data.conversions) {
        setConversionsList(data.conversions);
        if (data.conversions.length > 0) setShowRecipeConversions(true);
      }
    } catch (e) {
      console.error('Error fetching conversions:', e);
    } finally {
      setLoadingConversions(false);
    }
  };

  useEffect(() => {
    if (isOpen && itemId) {
      const controller = new AbortController();
      fetchAliases();
      fetchPackagings(controller.signal);
      fetchConversions();
      return () => {
        controller.abort();
      };
    } else {
      setAliasesList([]);
      setPackagingsList([]);
      setPendingPackagings([]);
      setConversionsList([]);
      setLoadingAliases(false);
      setLoadingPackagings(false);
      setPkgLoadError(null);
      setLoadingConversions(false);
      setNewAliasText('');
      setConvMultiplier('');
      setConvToUnit('');
      setConvNotes('');
      setPkgDirectSize('');
      setPkgDensityInput('');
      setPkgUnitsPerParent('');
      setEditPkgDensityInput('');
      setShowAddPkgForm(false);
      setEditingPkgId(null);
      setDeletingPkgId(null);
      setPkgFeedback(null);
      setShowRecipeConversions(false);
    }
  }, [isOpen, itemId, item?.group_id]);

  // Keep pkgDirectUnitSymbol synced with base unit dimension when opening form
  useEffect(() => {
    if (!pkgDirectUnitSymbol && baseUnitObj?.symbol) {
      setPkgDirectUnitSymbol(baseUnitObj.symbol);
    }
  }, [baseUnitObj?.symbol, pkgDirectUnitSymbol]);

  const itemConversionInput = useMemo(
    () => ({
      id: itemId || 'new-item',
      group_id: item?.group_id || null,
      unit_id: unitId,
      secondary_unit_id: secondaryUnitId || null,
      conversion_factor: effectiveConversionFactor,
      default_purchase_unit_key: defaultPurchaseUnitKey || null,
      unit: baseUnitObj,
      sec_unit: secUnitObj,
    }),
    [itemId, item?.group_id, unitId, secondaryUnitId, effectiveConversionFactor, defaultPurchaseUnitKey, baseUnitObj, secUnitObj]
  );

  const directSizeUnitOptions = useMemo(
    () => getCrossDimensionMeasureOptions(itemConversionInput, units, conversionsList, locale),
    [itemConversionInput, units, conversionsList, locale]
  );

  const selectedAddMeasureOption = useMemo(
    () => directSizeUnitOptions.find((o) => o.symbol.toLowerCase() === (pkgDirectUnitSymbol || baseSymbol).toLowerCase()) || null,
    [directSizeUnitOptions, pkgDirectUnitSymbol, baseSymbol]
  );

  const selectedEditMeasureOption = useMemo(
    () => directSizeUnitOptions.find((o) => o.symbol.toLowerCase() === (editPkgUnitSymbol || baseSymbol).toLowerCase()) || null,
    [directSizeUnitOptions, editPkgUnitSymbol, baseSymbol]
  );

  const computedDirectPackBaseSize = useMemo(() => {
    const qty = Number(pkgDirectSize);
    if (!Number.isFinite(qty) || qty <= 0) return null;
    const sym = pkgDirectUnitSymbol || baseSymbol;
    const resolved = resolveConversionFactorToBase(sym, itemConversionInput, units, conversionsList);
    if (resolved !== null && resolved > 0) return Number((qty * resolved).toFixed(6));
    const density = Number(pkgDensityInput);
    if (selectedAddMeasureOption?.requiresDensityPrompt && Number.isFinite(density) && density > 0) {
      return Number((qty * density).toFixed(6));
    }
    return null;
  }, [pkgDirectSize, pkgDirectUnitSymbol, baseSymbol, itemConversionInput, units, conversionsList, pkgDensityInput, selectedAddMeasureOption]);

  const computedEditDirectBaseSize = useMemo(() => {
    const qty = Number(editPkgSize);
    if (!Number.isFinite(qty) || qty <= 0) return null;
    const sym = editPkgUnitSymbol || baseSymbol;
    const resolved = resolveConversionFactorToBase(sym, itemConversionInput, units, conversionsList);
    if (resolved !== null && resolved > 0) return Number((qty * resolved).toFixed(6));
    const density = Number(editPkgDensityInput);
    if (selectedEditMeasureOption?.requiresDensityPrompt && Number.isFinite(density) && density > 0) {
      return Number((qty * density).toFixed(6));
    }
    return null;
  }, [editPkgSize, editPkgUnitSymbol, baseSymbol, itemConversionInput, units, conversionsList, editPkgDensityInput, selectedEditMeasureOption]);

  const activePackagings = useMemo(
    () => (isEdit ? packagingsList : pendingPackagings).filter((p) => p.is_active !== false),
    [isEdit, packagingsList, pendingPackagings]
  );

  const computedNestedPackBaseSize = useMemo(() => {
    const count = Number(pkgUnitsPerParent);
    const parent = activePackagings.find((p) => p.id === pkgParentId);
    if (!parent || !Number.isFinite(count) || count <= 0) return null;
    return Number((Number(parent.pack_size_in_base_units) * count).toFixed(6));
  }, [pkgUnitsPerParent, pkgParentId, activePackagings]);

  const handleAddPackaging = async () => {
    const baseLabel = (pkgLabelPreset === 'CUSTOM' ? pkgCustomLabel : pkgLabelPreset).trim();
    if (!baseLabel) {
      setPkgFeedback({ type: 'err', text: t('inventory.modal.packLabelRequired') });
      return;
    }

    const measureSym = pkgDirectUnitSymbol || baseSymbol;
    const label =
      pkgFormMode === 'direct' && pkgDirectSize && !/\([^)]+\)\s*$/.test(baseLabel)
        ? `${baseLabel} (${pkgDirectSize} ${measureSym})`
        : baseLabel;

    const brand = formatProperNoun(pkgBrandInput || brandName || 'Generic') || 'Generic';

    if (!isEdit) {
      // Queue for creation immediately on item save
      const size = pkgFormMode === 'nested' ? computedNestedPackBaseSize : computedDirectPackBaseSize;
      if (!size || size <= 0) {
        setPkgFeedback({ type: 'err', text: t('inventory.modal.packSizeRequired') });
        return;
      }
      const tempRow = {
        id: `pending-${Date.now()}`,
        pack_unit_name: label,
        brand_name: brand,
        pack_size_in_base_units: size,
        parent_packaging_unit_id: pkgFormMode === 'nested' ? pkgParentId : null,
        units_per_parent: pkgFormMode === 'nested' ? Number(pkgUnitsPerParent) : null,
        is_default: pkgIsDefault,
        is_active: true,
        usage_count: 0,
        pendingDensity:
          pkgFormMode === 'direct' && selectedAddMeasureOption?.requiresDensityPrompt && Number(pkgDensityInput) > 0
            ? { from_unit: measureSym.toLowerCase(), to_unit: baseSymbol.toLowerCase(), multiplier: Number(pkgDensityInput) }
            : null,
      };
      setPendingPackagings((prev) =>
        pkgIsDefault
          ? [...prev.map((x) => ({ ...x, is_default: false })), tempRow]
          : [...prev, tempRow]
      );
      setShowAddPkgForm(false);
      setPkgCustomLabel('');
      setPkgDirectSize('');
      setPkgDensityInput('');
      setPkgUnitsPerParent('');
      setPkgIsDefault(false);
      setPkgFeedback(null);
      return;
    }

    setSavingPkg(true);
    setPkgFeedback(null);
    try {
      // If cross-dimension density was supplied inline, persist it to yatra_ingredient_unit_conversions first
      if (pkgFormMode === 'direct' && selectedAddMeasureOption?.requiresDensityPrompt) {
        const densityNum = Number(pkgDensityInput);
        if (!Number.isFinite(densityNum) || densityNum <= 0) {
          throw new Error(t('inventory.modal.densityRequired'));
        }
        const convRes = await fetch('/api/sops/conversions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            inventory_item_id: itemId,
            from_unit: measureSym.toLowerCase(),
            to_unit: baseSymbol.toLowerCase(),
            conversion_factor: densityNum,
            notes: `Cross-dimension packaging density (1 ${measureSym} = ${densityNum} ${baseSymbol})`,
          }),
        });
        const convJson = await convRes.json().catch(() => ({}));
        if (!convRes.ok) throw new Error(convJson.error || 'Failed to save density conversion');
        await fetchConversions();
      }

      const payload: Record<string, any> = {
        inventory_item_id: itemId,
        brand_name: brand,
        pack_unit_name: label,
        is_default: pkgIsDefault,
      };
      if (pkgFormMode === 'nested') {
        if (!pkgParentId || !Number(pkgUnitsPerParent) || Number(pkgUnitsPerParent) <= 0) {
          throw new Error(t('inventory.modal.packSizeRequired'));
        }
        payload.parent_packaging_unit_id = pkgParentId;
        payload.units_per_parent = Number(pkgUnitsPerParent);
      } else {
        if (!computedDirectPackBaseSize || computedDirectPackBaseSize <= 0) {
          throw new Error(t('inventory.modal.packSizeRequired'));
        }
        payload.pack_size_in_base_units = computedDirectPackBaseSize;
      }

      const res = await fetch('/api/inventory/packaging', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to add purchase unit');
      if (Array.isArray(data.packagings)) {
        setPackagingsList(data.packagings);
        onPackagingUpdated?.(itemId, data.packagings);
        const createdPkg = data.packaging || data.packagings.find((x: any) => x.pack_unit_name === label);
        if (pkgIsDefault && createdPkg?.id) {
          setDefaultPurchaseUnitKey(`pkg:${createdPkg.id}`);
        }
      } else {
        await fetchPackagings();
      }
      setShowAddPkgForm(false);
      setPkgCustomLabel('');
      setPkgDirectSize('');
      setPkgDensityInput('');
      setPkgUnitsPerParent('');
      setPkgIsDefault(false);
      setPkgFeedback({ type: 'ok', text: t('inventory.modal.packSaved') });
    } catch (err: any) {
      setPkgFeedback({ type: 'err', text: err.message || 'Failed to add purchase unit' });
    } finally {
      setSavingPkg(false);
    }
  };

  const startEditPackaging = (pkg: any) => {
    setEditingPkgId(pkg.id);
    setEditPkgName(pkg.pack_unit_name || '');
    setEditPkgBrand(pkg.brand_name || brandName || 'Generic');
    setEditPkgMode(pkg.parent_packaging_unit_id ? 'nested' : 'direct');
    const rawSize = Number(pkg.pack_size_in_base_units) || 0;
    const dim = getUnitDimensionSimple(baseSymbol);
    if (dim === 'mass' && baseSymbol.toLowerCase() === 'g' && rawSize >= 1000 && rawSize % 100 === 0) {
      setEditPkgSize(String(rawSize / 1000));
      setEditPkgUnitSymbol('kg');
    } else if (dim === 'volume' && baseSymbol.toLowerCase() === 'ml' && rawSize >= 1000 && rawSize % 100 === 0) {
      setEditPkgSize(String(rawSize / 1000));
      setEditPkgUnitSymbol('L');
    } else {
      setEditPkgSize(String(rawSize || ''));
      setEditPkgUnitSymbol(baseSymbol);
    }
    setEditPkgParentId(pkg.parent_packaging_unit_id || '');
    setEditPkgUnitsPerParent(pkg.units_per_parent != null ? String(pkg.units_per_parent) : '');
    setEditPkgIsDefault(Boolean(pkg.is_default));
    setEditPkgConversionMode('future_only');
    setDeletingPkgId(null);
    setPkgFeedback(null);
  };

  const handleSaveEditPackaging = async (pkg: any) => {
    if (!editPkgName.trim()) {
      setPkgFeedback({ type: 'err', text: t('inventory.modal.packLabelRequired') });
      return;
    }

    if (!isEdit) {
      const nextSize =
        editPkgMode === 'nested'
          ? (() => {
              const p = pendingPackagings.find((x) => x.id === editPkgParentId);
              return p ? Number(p.pack_size_in_base_units) * Number(editPkgUnitsPerParent) : 0;
            })()
          : (computedEditDirectBaseSize || 0);
      if (!nextSize || nextSize <= 0) {
        setPkgFeedback({ type: 'err', text: t('inventory.modal.packSizeRequired') });
        return;
      }
      setPendingPackagings((prev) =>
        prev.map((x) =>
          x.id === pkg.id
            ? {
                ...x,
                pack_unit_name: editPkgName.trim(),
                brand_name: formatProperNoun(editPkgBrand) || 'Generic',
                pack_size_in_base_units: nextSize,
                parent_packaging_unit_id: editPkgMode === 'nested' ? editPkgParentId : null,
                units_per_parent: editPkgMode === 'nested' ? Number(editPkgUnitsPerParent) : null,
                is_default: editPkgIsDefault,
              }
            : editPkgIsDefault
            ? { ...x, is_default: false }
            : x
        )
      );
      setEditingPkgId(null);
      return;
    }

    setSavingPkg(true);
    setPkgFeedback(null);
    try {
      if (editPkgMode === 'direct' && selectedEditMeasureOption?.requiresDensityPrompt) {
        const densityNum = Number(editPkgDensityInput);
        if (!Number.isFinite(densityNum) || densityNum <= 0) {
          throw new Error(t('inventory.modal.densityRequired'));
        }
        const convRes = await fetch('/api/sops/conversions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            inventory_item_id: itemId,
            from_unit: selectedEditMeasureOption.symbol.toLowerCase(),
            to_unit: baseSymbol.toLowerCase(),
            conversion_factor: densityNum,
            notes: `Cross-dimension packaging density (1 ${selectedEditMeasureOption.symbol} = ${densityNum} ${baseSymbol})`,
          }),
        });
        const convJson = await convRes.json().catch(() => ({}));
        if (!convRes.ok) throw new Error(convJson.error || 'Failed to save density conversion');
        await fetchConversions();
      }

      const body: Record<string, any> = {
        id: pkg.id,
        pack_unit_name: editPkgName.trim(),
        brand_name: editPkgBrand.trim() || 'Generic',
        is_default: editPkgIsDefault,
        conversion_mode: editPkgConversionMode,
      };
      if (editPkgMode === 'nested') {
        if (!editPkgParentId || !Number(editPkgUnitsPerParent) || Number(editPkgUnitsPerParent) <= 0) {
          throw new Error(t('inventory.modal.packSizeRequired'));
        }
        body.parent_packaging_unit_id = editPkgParentId;
        body.units_per_parent = Number(editPkgUnitsPerParent);
      } else {
        const s = computedEditDirectBaseSize;
        if (!s || !Number.isFinite(s) || s <= 0) throw new Error(t('inventory.modal.packSizeRequired'));
        body.parent_packaging_unit_id = null;
        body.units_per_parent = null;
        body.pack_size_in_base_units = s;
      }

      const res = await fetch('/api/inventory/packaging', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update purchase unit');

      if (Array.isArray(data.packagings)) {
        setPackagingsList(data.packagings);
        onPackagingUpdated?.(itemId, data.packagings);
        const updatedSelf = data.packagings.find((x: any) => x.id === pkg.id);
        if (updatedSelf && secondaryUnitId && updatedSelf.pack_unit_id === secondaryUnitId) {
          setConversionFactor(Number(updatedSelf.pack_size_in_base_units) || 1);
        }
      }
      setEditingPkgId(null);
      setPkgFeedback({ type: 'ok', text: t('inventory.modal.packUpdated') });
    } catch (err: any) {
      setPkgFeedback({ type: 'err', text: err.message || 'Failed to update purchase unit' });
    } finally {
      setSavingPkg(false);
    }
  };

  const handleDeletePackaging = async (pkg: any, mode: 'auto' | 'archive' | 'remap') => {
    if (!isEdit) {
      setPendingPackagings((prev) => prev.filter((x) => x.id !== pkg.id));
      setDeletingPkgId(null);
      return;
    }
    setSavingPkg(true);
    setPkgFeedback(null);
    try {
      const res = await fetch('/api/inventory/packaging', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: pkg.id,
          mode,
          remap_to_id: mode === 'remap' ? remapTargetId : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to remove purchase unit');
      if (Array.isArray(data.packagings)) {
        setPackagingsList(data.packagings);
        onPackagingUpdated?.(itemId, data.packagings);
      }
      setDeletingPkgId(null);
      setRemapTargetId('');
      setPkgFeedback({ type: 'ok', text: mode === 'archive' ? t('inventory.modal.packArchived') : t('inventory.modal.packDeleted') });
    } catch (err: any) {
      setPkgFeedback({ type: 'err', text: err.message || 'Failed to remove purchase unit' });
    } finally {
      setSavingPkg(false);
    }
  };

  const handleAddAlias = async () => {
    if (!newAliasText.trim() || !itemId) return;
    setAddingAlias(true);
    try {
      const res = await fetch('/api/inventory/aliases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          item_id: itemId,
          alias: formatProperNoun(newAliasText),
          alias_type: newAliasType || 'colloquial',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to add alias');
      setNewAliasText('');
      fetchAliases();
    } catch (err: any) {
      alert(err.message || 'Failed to add alias');
    } finally {
      setAddingAlias(false);
    }
  };

  const handleDeleteAlias = async (aliasId: string) => {
    if (!window.confirm(t('inventory.modal.confirmDeleteAlias'))) return;
    try {
      const res = await fetch(`/api/inventory/aliases?id=${aliasId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to delete alias');
      fetchAliases();
    } catch (err: any) {
      alert(err.message || 'Failed to delete alias');
    }
  };

  const handleAddConversion = async () => {
    if (!convMultiplier || isNaN(Number(convMultiplier)) || Number(convMultiplier) <= 0 || !convToUnit.trim() || !itemId) {
      alert(t('inventory.modal.conversionInputsRequired'));
      return;
    }
    const currentBaseUnit = units.find((u) => u.id === unitId);
    const sym = currentBaseUnit ? currentBaseUnit.symbol || currentBaseUnit.name : 'pkt';

    setAddingConversion(true);
    try {
      const res = await fetch('/api/sops/conversions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inventory_item_id: itemId,
          from_unit: sym.toLowerCase(),
          to_unit: convToUnit.trim().toLowerCase(),
          conversion_factor: Number(convMultiplier),
          notes: convNotes.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to add conversion');
      setConvMultiplier('');
      setConvToUnit('');
      setConvNotes('');
      fetchConversions();
    } catch (err: any) {
      alert(err.message || 'Failed to add conversion');
    } finally {
      setAddingConversion(false);
    }
  };

  const handleDeleteConversion = async (convId: string) => {
    if (!window.confirm(t('inventory.modal.confirmDeleteConversion'))) return;
    try {
      const res = await fetch(`/api/sops/conversions?id=${convId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to delete conversion');
      fetchConversions();
    } catch (err: any) {
      alert(err.message || 'Failed to delete conversion');
    }
  };

  const generateNextItemCode = async (
    targetClass?: string,
    targetCategoryId?: string,
    loadedCategories?: any[]
  ) => {
    try {
      const cls = targetClass || inventoryClass;
      const catId = targetCategoryId || categoryId;
      const catsList = loadedCategories || categories;

      const selectedCat = catsList.find((c) => c.id === catId);
      let prefix = 'RAW';
      if (selectedCat && selectedCat.code) {
        prefix = selectedCat.code.toUpperCase();
      } else if (cls === 'Food Raw Material') {
        prefix = 'RAW';
      } else if (cls === 'Non-Food Consumable') {
        prefix = 'CON';
      } else if (cls === 'Physical Asset') {
        prefix = 'AST';
      } else if (cls === 'Uniform') {
        prefix = 'UNI';
      } else {
        prefix = 'SKU';
      }

      const { data } = await supabase
        .from('inventory_items')
        .select('item_code')
        .like('item_code', `${prefix}-%`);

      let maxNum = 0;
      const regex = new RegExp(`^${prefix}-(\\d+)`);
      if (data) {
        for (const row of data) {
          if (!row.item_code) continue;
          const match = row.item_code.match(regex);
          if (match) {
            const num = parseInt(match[1], 10);
            if (num > maxNum) maxNum = num;
          }
        }
      }
      setItemCode(`${prefix}-${String(maxNum + 1).padStart(3, '0')}`);
    } catch {
      setItemCode('SKU-001');
    }
  };

  useEffect(() => {
    async function fetchMasters() {
      const [{ data: cData }, { data: uData }] = await Promise.all([
        supabase.from('inventory_categories').select('*').order('name'),
        supabase.from('units').select('*').order('name'),
      ]);
      const cats = cData || [];
      setCategories(cats);
      setUnits(uData || []);

      if (!item) {
        generateNextItemCode(inventoryClass, categoryId, cats);
      }
    }
    if (isOpen) fetchMasters();
  }, [isOpen, supabase]);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMessage(null);

    if (item) {
      setItemCode(item.item_code || '');
      setName(item.name || '');
      setNameHi(item.name_hi || '');
      setBrandName(item.brand_name || 'Generic');
      setIsCustomHindi(Boolean(item.name_hi_is_custom));
      setCategoryId(item.category_id || '');
      setInventoryClass(item.inventory_class || 'Food Raw Material');
      setAccountingClassification(item.accounting_classification || 'Other');
      setUnitId(item.unit_id || '');
      setManualFactor('1');
      setConfirmed(false);
      setSecondaryUnitId(item.secondary_unit_id || '');
      setConversionFactor(Number(item.conversion_factor) || 1);
      setDefaultPurchaseUnitKey(item.default_purchase_unit_key || '');
      setStorageType(item.storage_type || 'Ambient');
      setMinimumStock(Number(item.minimum_stock) || 0);
      setPreferredStock(Number(item.preferred_stock) || 0);
      setAbcClass(
        item.abc_class ||
          (item.abc_risk === 'High Control'
            ? 'high_control'
            : item.abc_risk === 'Frequent Monitoring'
            ? 'frequent_monitoring'
            : 'routine_monitoring')
      );
      setMaxStockLevel(item.max_stock_level != null ? String(item.max_stock_level) : '');
      setShelfLifeDays(item.shelf_life_days != null ? String(item.shelf_life_days) : '');
      setMinMaxUnitMode('base');
      setReplenishmentFrequency(item.replenishment_frequency || 'As Required');
      setNotes(item.notes || '');
      setIsActive(item.is_active !== false);
    } else {
      setName('');
      setNameHi('');
      setBrandName('Generic');
      setIsCustomHindi(false);
      setCategoryId('');
      setInventoryClass('Food Raw Material');
      setAccountingClassification('Grocery');
      setUnitId('');
      setSecondaryUnitId('');
      setConversionFactor(1);
      setDefaultPurchaseUnitKey('');
      setStorageType('Ambient');
      setMinimumStock(0);
      setPreferredStock(0);
      setAbcClass('routine_monitoring');
      setMaxStockLevel('');
      setShelfLifeDays('');
      setMinMaxUnitMode('base');
      setReplenishmentFrequency('As Required');
      setNotes('');
      setIsActive(true);

      generateNextItemCode('Food Raw Material', '');
    }
  }, [isOpen, item]);

  const handleClassChange = (newClass: string) => {
    setInventoryClass(newClass);
    setCategoryId('');
    setAccountingClassification(newClass === 'Food Raw Material' ? 'Grocery' : 'Other');
    if (!isEdit) generateNextItemCode(newClass, '');
  };

  const handleCategoryChange = (newCatId: string) => {
    setCategoryId(newCatId);
    const cat = categories.find((c) => c.id === newCatId);
    if (cat?.default_accounting_classification) {
      setAccountingClassification(cat.default_accounting_classification);
    }
    if (!isEdit) generateNextItemCode(inventoryClass, newCatId);
  };

  const changingUnit = Boolean(isEdit && item?.unit_id && unitId && item.unit_id !== unitId);
  const oldSymbol = units.find((u) => u.id === item?.unit_id)?.symbol || '';
  const newSymbol = units.find((u) => u.id === unitId)?.symbol || '';
  const standard = standardFactor(oldSymbol, newSymbol);
  const rebaseFactor = standard ?? Number(manualFactor);
  const stockBefore = Number(item?.current_stock ?? item?.current_quantity ?? 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setErrorMessage(t('inventory.modal.nameRequired'));
      return;
    }
    if (!unitId) {
      setErrorMessage(t('inventory.modal.unitRequired'));
      return;
    }

    const parsedFactor = Number(effectiveConversionFactor);
    if (isNaN(parsedFactor) || parsedFactor <= 0 || !isFinite(parsedFactor)) {
      setErrorMessage(t('inventory.modal.factorInvalid'));
      return;
    }

    setSaving(true);
    setErrorMessage(null);

    try {
      if (changingUnit && (!Number.isFinite(rebaseFactor) || rebaseFactor <= 0 || (standard == null && !confirmed))) {
        throw new Error(t('inventory.catalogue.confirm'));
      }
      const isFood = inventoryClass === 'Food Raw Material';

      let assignedGroupId = item?.group_id || null;
      const cleanItemName = formatProperNoun(name);
      const cleanBrandName = formatProperNoun(brandName) || 'Generic';
      if (isFood && (!isEdit || !assignedGroupId)) {
        const { data: existingGroup } = await supabase
          .from('logical_ingredient_groups')
          .select('id')
          .ilike('name', cleanItemName)
          .maybeSingle();

        if (existingGroup?.id) {
          assignedGroupId = existingGroup.id;
        } else {
          const rawCode = itemCode.trim() || cleanItemName.slice(0, 6).toUpperCase();
          const groupCode = rawCode.startsWith('GRP-') ? rawCode : `GRP-${rawCode}`;
          const { data: codeConflict } = await supabase
            .from('logical_ingredient_groups')
            .select('id')
            .eq('group_code', groupCode)
            .maybeSingle();

          const finalCode = codeConflict?.id ? `${groupCode}-${Date.now().toString().slice(-4)}` : groupCode;
          const { data: newGroup, error: groupErr } = await supabase
            .from('logical_ingredient_groups')
            .insert({
              group_code: finalCode,
              name: cleanItemName,
              name_hi: nameHi && nameHi.trim() ? nameHi.trim() : null,
              category_id: categoryId || null,
              base_unit_id: unitId || null,
              inventory_class: 'Food Raw Material',
              is_active: isActive,
            })
            .select('id')
            .single();

          if (!groupErr && newGroup?.id) assignedGroupId = newGroup.id;
        }
      }

      const riskLabel =
        abcClass === 'high_control'
          ? 'High Control'
          : abcClass === 'frequent_monitoring'
          ? 'Frequent Monitoring'
          : 'Routine Monitoring';

      let finalMinStock = Number(minimumStock) || 0;
      let finalMaxStock = maxStockLevel && !isNaN(Number(maxStockLevel)) ? Number(maxStockLevel) : null;
      if (minMaxUnitMode === 'kilo_liter') {
        finalMinStock = finalMinStock * 1000;
        if (finalMaxStock != null) finalMaxStock = finalMaxStock * 1000;
      }

      const payload: any = {
        item_code: itemCode.trim() || null,
        name: cleanItemName,
        name_hi: nameHi && nameHi.trim() ? nameHi.trim() : null,
        brand_name: cleanBrandName,
        name_hi_is_custom: isCustomHindi,
        category_id: categoryId || null,
        inventory_class: inventoryClass,
        accounting_classification: accountingClassification || 'Other',
        unit_id: unitId || null,
        secondary_unit_id: secondaryUnitId || null,
        conversion_factor: parsedFactor,
        default_purchase_unit_key: defaultPurchaseUnitKey || null,
        storage_type: isFood ? storageType : 'Ambient',
        minimum_stock: finalMinStock,
        preferred_stock: preferredStock,
        max_stock_level: finalMaxStock,
        shelf_life_days: shelfLifeDays && !isNaN(parseInt(shelfLifeDays, 10)) ? parseInt(shelfLifeDays, 10) : null,
        abc_class: abcClass,
        abc_risk: riskLabel,
        replenishment_frequency: replenishmentFrequency,
        notes: notes.trim() || null,
        is_active: isActive,
        updated_at: new Date().toISOString(),
      };

      if (assignedGroupId) payload.group_id = assignedGroupId;

      let savedResult;
      if (isEdit && itemId) {
        const isPhysicalAsset = item?.inventory_class === 'Physical Asset' || inventoryClass === 'Physical Asset';
        const { data, error } = changingUnit
          ? await (async () => {
              const res = await fetch('/api/inventory/rebase', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  item_id: itemId,
                  old_unit: item.unit_id,
                  fields: payload,
                  factor: rebaseFactor,
                  confirmed,
                  stock: stockBefore,
                }),
              });
              const result = await res.json();
              return { data: result.item, error: res.ok ? null : new Error(result.error || t('inventory.modal.failedToSave')) };
            })()
          : isPhysicalAsset
          ? await (async () => {
              const res = await fetch(`/api/inventory/${itemId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fields: payload }),
              });
              const result = await res.json();
              return { data: result.item, error: res.ok ? null : new Error(result.error || t('inventory.modal.failedToSave')) };
            })()
          : await supabase.from('inventory_items').update(payload).eq('id', itemId).select().single();
        if (error) throw error;
        savedResult = data;

        if (assignedGroupId && !isPhysicalAsset) {
          const { count: grpMemberCount } = await supabase
            .from('inventory_items')
            .select('id', { count: 'exact', head: true })
            .eq('group_id', assignedGroupId);
          const groupPatch: Record<string, any> = { abc_risk: riskLabel, updated_at: new Date().toISOString() };
          if ((grpMemberCount || 0) <= 1) {
            groupPatch.name = cleanItemName;
            groupPatch.name_hi = payload.name_hi;
          }
          await supabase.from('logical_ingredient_groups').update(groupPatch).eq('id', assignedGroupId);
        }

        if (!isPhysicalAsset) {
          await logAuditAction({
            action: 'UPDATE',
            entityType: 'inventory_items',
            entityId: itemId,
            oldValues: item,
            newValues: payload,
          });
        }
      } else {
        const { data, error } = await supabase
          .from('inventory_items')
          .insert({
            ...payload,
            current_stock: 0,
            current_weighted_average_cost: 0,
            created_at: new Date().toISOString(),
          })
          .select()
          .single();
        if (error) throw error;
        savedResult = data;

        if (assignedGroupId) {
          await supabase.from('logical_ingredient_groups').update({ abc_risk: riskLabel }).eq('id', assignedGroupId);
        }

        await logAuditAction({
          action: 'CREATE',
          entityType: 'inventory_items',
          entityId: data?.id,
          newValues: payload,
        });
      }

      const savedId = savedResult?.id || itemId;

      // Sync packaging brand if item brand was renamed in Edit Item
      const oldBrand = (item?.brand_name || 'Generic').trim();
      const nextBrand = cleanBrandName;
      if (isEdit && savedId && nextBrand.toLowerCase() !== oldBrand.toLowerCase()) {
        for (const p of packagingsList.filter((x) => x.is_active !== false)) {
          if ((p.brand_name || 'Generic').trim().toLowerCase() === oldBrand.toLowerCase()) {
            await fetch('/api/inventory/packaging', {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: p.id, brand_name: nextBrand }),
            }).catch(() => {});
          }
        }
      }

      // Keep custom default purchase unit synced to item_packaging_units ONLY when user chose defaultPurchaseUnitKey = 'secondary'
      if (savedId && !isSameUnit && secUnitObj && autoStdFactor === null && parsedFactor > 0) {
        const activeExisting = packagingsList.filter((p) => p.is_active !== false);
        const matchingByIdOrSize = activeExisting.find(
          (p) =>
            p.pack_unit_id === secUnitObj.id ||
            (Math.abs(Number(p.pack_size_in_base_units) - parsedFactor) < 0.001 &&
              (p.pack_unit_name || '').trim().toLowerCase().startsWith((secUnitObj.name || '').trim().toLowerCase()))
        );
        if (!matchingByIdOrSize) {
          await fetch('/api/inventory/packaging', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              inventory_item_id: savedId,
              brand_name: nextBrand,
              pack_unit_name: `${secUnitObj.name} (${formatSmartQty(parsedFactor, baseSymbol, 'en')})`,
              pack_unit_id: secUnitObj.id,
              pack_size_in_base_units: parsedFactor,
              is_default: defaultPurchaseUnitKey === 'secondary',
            }),
          }).catch(() => {});
        }
      }

      // Sync item_packaging_units.is_default strictly with defaultPurchaseUnitKey on existing items
      if (isEdit && savedId && packagingsList.length > 0) {
        const targetPkgId = defaultPurchaseUnitKey.startsWith('pkg:') ? defaultPurchaseUnitKey.slice(4) : null;
        for (const p of packagingsList.filter((x) => x.is_active !== false)) {
          const shouldBeDef = Boolean(targetPkgId && p.id === targetPkgId);
          if (Boolean(p.is_default) !== shouldBeDef) {
            await fetch('/api/inventory/packaging', {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: p.id, is_default: shouldBeDef }),
            }).catch(() => {});
          }
        }
      }

      // Persist queued packaging units & pending densities when creating a brand new item
      if (!isEdit && savedId && pendingPackagings.length > 0) {
        for (const p of pendingPackagings) {
          if (p.pendingDensity) {
            await fetch('/api/sops/conversions', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                inventory_item_id: savedId,
                from_unit: p.pendingDensity.from_unit,
                to_unit: p.pendingDensity.to_unit,
                conversion_factor: p.pendingDensity.multiplier,
                notes: 'Cross-dimension packaging density',
              }),
            }).catch(() => {});
          }
        }
        const tempIdToReal = new Map<string, string>();
        for (const p of pendingPackagings) {
          const resolvedParent = p.parent_packaging_unit_id
            ? tempIdToReal.get(p.parent_packaging_unit_id) || p.parent_packaging_unit_id
            : null;
          const res = await fetch('/api/inventory/packaging', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              inventory_item_id: savedId,
              brand_name: p.brand_name || brandName.trim() || 'Generic',
              pack_unit_name: p.pack_unit_name,
              pack_size_in_base_units: resolvedParent ? undefined : p.pack_size_in_base_units,
              parent_packaging_unit_id: resolvedParent,
              units_per_parent: resolvedParent ? p.units_per_parent : undefined,
              is_default: p.is_default,
            }),
          }).catch(() => null);
          if (res?.ok) {
            const d = await res.json();
            if (d?.packaging?.id) tempIdToReal.set(p.id, d.packaging.id);
          }
        }
      }

      if (onSaved) onSaved(savedResult);
      onClose();
    } catch (err: any) {
      setErrorMessage(err.message || t('inventory.modal.failedToSave'));
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen) return null;

  const filteredCategories = categories.filter(
    (c) => (c.is_active || c.id === categoryId) && (!c.inventory_class || c.inventory_class === inventoryClass || c.id === categoryId)
  );

  const displayedPackagings = isEdit ? packagingsList : pendingPackagings;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-4 backdrop-blur-xs overflow-y-auto">
      <div className="bg-stone-50 rounded-2xl max-w-3xl w-full my-4 shadow-2xl border border-stone-200 overflow-hidden flex flex-col max-h-[92dvh]">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-stone-200 flex items-center justify-between bg-white shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 bg-amber-100 text-amber-800 rounded-lg shrink-0">
              <Package className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-stone-900 truncate">
                {isEdit ? t('inventory.modal.editTitle', { name: item?.name }) : t('inventory.modal.addTitle')}
              </h2>
              {isEdit && itemCode && (
                <p className="text-[11px] font-mono text-stone-500">{itemCode}</p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-stone-400 hover:text-stone-700 hover:bg-stone-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <form id="item-modal-form" onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 sm:p-5 pb-6 space-y-4 text-xs">
          {errorMessage && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* CARD 1: Basic Info & Brand */}
          <section className="bg-white rounded-xl border border-stone-200 p-4 shadow-2xs space-y-3">
            <h3 className="font-bold text-stone-800 text-xs uppercase tracking-wider text-stone-500">
              {t('inventory.modal.basicInfoSection')}
            </h3>
            <BilingualNameInput
              englishName={name}
              onChangeEnglish={setName}
              hindiName={nameHi}
              onChangeHindi={(val, isCustom) => {
                setNameHi(val);
                if (isCustom !== undefined) setIsCustomHindi(isCustom);
              }}
              entityType="inventory_item"
              englishLabel={locale === 'hi' ? 'आइटम का नाम (अंग्रेज़ी)' : 'Item Name (English)'}
              hindiLabel={locale === 'hi' ? 'आइटम का नाम (हिंदी)' : 'Item Name (Hindi)'}
              placeholderEnglish="e.g. Sunflower Oil, Basmati Rice"
              placeholderHindi="उदा. सनफ्लावर ऑयल, बासमती चावल"
              required
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('inventory.modal.code')}</label>
                <input
                  type="text"
                  value={itemCode}
                  onChange={(e) => setItemCode(e.target.value)}
                  placeholder={t('inventory.modal.codePlaceholder')}
                  className="w-full rounded-lg border border-stone-300 bg-stone-50 p-2 font-mono text-stone-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('purchases.bills.brandName')}</label>
                <input
                  type="text"
                  value={brandName}
                  onChange={(e) => setBrandName(e.target.value)}
                  placeholder={t('purchases.discovery.brandExample')}
                  className="w-full rounded-lg border border-stone-300 bg-white p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('inventory.modal.class')}</label>
                <select
                  value={inventoryClass}
                  onChange={(e) => handleClassChange(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 bg-white"
                >
                  {INVENTORY_CLASSES.map((c) => (
                    <option key={c} value={c}>
                      {t(`inventory.stock.classes.${c}`, { defaultValue: c })}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('inventory.modal.category')}</label>
                <select
                  value={categoryId}
                  onChange={(e) => handleCategoryChange(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 bg-white"
                >
                  <option value="">{t('inventory.modal.selectCategory')}</option>
                  {filteredCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {getLocalizedMasterName(c, locale)} {c.code ? `(${c.code})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2 lg:col-span-2">
                <label className="block font-medium text-stone-700 mb-1">{t('inventory.modal.classification')}</label>
                <select
                  value={accountingClassification}
                  onChange={(e) => setAccountingClassification(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 bg-white"
                >
                  {ACCOUNTING_CLASSIFICATIONS.map((ac) => (
                    <option key={ac} value={ac}>
                      {t(`inventory.modal.classifications.${ac}`)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {changingUnit && (
            <fieldset className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3.5">
              <legend className="font-bold text-amber-950 px-1">{t('inventory.catalogue.unitChange')}</legend>
              {standard == null && (
                <>
                  <p className="text-amber-900">{t('inventory.catalogue.warning')}</p>
                  <label className="block">
                    {t('inventory.catalogue.factor')}{' '}
                    <input
                      type="number"
                      min="0"
                      step="any"
                      required
                      className="w-24 rounded border bg-white p-1"
                      value={manualFactor}
                      onChange={(e) => {
                        setManualFactor(e.target.value);
                        setConfirmed(false);
                      }}
                    />
                  </label>
                </>
              )}
              <p>
                {t('inventory.catalogue.preview')}{' '}
                <strong>
                  {stockBefore.toLocaleString('en-IN', { maximumSignificantDigits: 15 })} {oldSymbol} →{' '}
                  {(stockBefore * rebaseFactor).toLocaleString('en-IN', { maximumSignificantDigits: 15 })} {newSymbol}
                </strong>
              </p>
              {standard == null && (
                <label className="flex items-center gap-1.5">
                  <input type="checkbox" required checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />{' '}
                  {t('inventory.catalogue.confirm')}
                </label>
              )}
            </fieldset>
          )}

          {/* CARD 2: Units & Unified Purchase Packaging */}
          <section className="bg-white rounded-xl border border-stone-200 p-4 shadow-2xs space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-xs uppercase tracking-wider text-stone-500 flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-amber-600" />
                {t('inventory.modal.unitsPackaging')}
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('inventory.modal.unit')}</label>
                <select
                  required
                  value={unitId}
                  onChange={(e) => {
                    const newUnit = e.target.value;
                    setUnitId(newUnit);
                    setManualFactor('1');
                    setConfirmed(false);
                    const nextBaseSym = units.find((u) => u.id === newUnit)?.symbol || '';
                    setPkgDirectUnitSymbol(nextBaseSym);
                    if (!secondaryUnitId || secondaryUnitId === newUnit) {
                      setConversionFactor(1);
                    }
                  }}
                  className="w-full rounded-lg border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 bg-white"
                >
                  <option value="">{t('inventory.modal.selectUnit')}</option>
                  {units
                    .filter((u) => u.is_active || u.id === unitId)
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {getLocalizedMasterName(u, locale)} ({getLocalizedMasterSymbol(u, locale)})
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('inventory.modal.purchaseUnit')}</label>
                <select
                  value={secondaryUnitId}
                  onChange={(e) => {
                    const newSec = e.target.value;
                    setSecondaryUnitId(newSec);
                    if (!newSec || newSec === unitId) {
                      setConversionFactor(1);
                    } else {
                      const newSecObj = units.find((u) => u.id === newSec);
                      const std = getStandardConversionFactor(newSecObj?.symbol, baseUnitObj?.symbol);
                      if (std !== null) setConversionFactor(std);
                    }
                  }}
                  className="w-full rounded-lg border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 bg-white"
                >
                  <option value="">{t('inventory.modal.sameAsBase')}</option>
                  {units
                    .filter((u) => u.is_active || u.id === secondaryUnitId)
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {getLocalizedMasterName(u, locale)} ({getLocalizedMasterSymbol(u, locale)})
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1 flex items-center gap-1">
                  <span>{t('inventory.modal.conversionFactor')}</span>
                  {isLockedConversion && !isSameUnit && (
                    <Lock className="h-3 w-3 text-emerald-700 shrink-0" />
                  )}
                </label>
                <input
                  type="number"
                  min="0.000001"
                  step="any"
                  value={effectiveConversionFactor}
                  disabled={isLockedConversion}
                  onChange={(e) => {
                    const val = e.target.value;
                    setConversionFactor(val === '' ? ('' as any) : parseFloat(val));
                  }}
                  placeholder="1.0"
                  className={`w-full rounded-lg border p-2 font-mono focus:outline-none ${
                    isLockedConversion
                      ? 'bg-stone-100 border-stone-200 text-stone-600 cursor-not-allowed'
                      : 'border-stone-300 focus:border-amber-500 bg-white text-stone-900'
                  }`}
                />
                {isSameUnit && (
                  <span className="text-[10px] text-stone-400 mt-0.5 block">{t('inventory.modal.fixedAtOne')}</span>
                )}
              </div>
            </div>

            {!isSameUnit && secondaryUnitId && (
              <div
                className={`p-2.5 rounded-lg border text-[11px] flex items-center justify-between gap-2 ${
                  autoStdFactor !== null
                    ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900'
                    : 'bg-amber-50/80 border-amber-200 text-amber-900'
                }`}
              >
                <span>
                  {t('inventory.modal.conversionFormula', {
                    purchaseUnit: getLocalizedMasterName(secUnitObj, locale) || 'Purchase Unit',
                    factor: formatNumber(Number(effectiveConversionFactor) || 1),
                    baseUnit: getLocalizedMasterSymbol(baseUnitObj, locale) || baseSymbol,
                  })}
                </span>
                {autoStdFactor !== null && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold shrink-0">
                    <Lock className="h-2.5 w-2.5" />
                    {t('inventory.modal.autoStandardBadge')}
                  </span>
                )}
              </div>
            )}

            {/* Default Purchase Unit Mode Selector */}
            <div className="pt-3 border-t border-stone-100 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="font-semibold text-stone-800 text-xs">
                  {t('inventory.modal.defaultPurchaseUnitLabel')}
                </label>
                <span className="text-[11px] text-stone-500">
                  {defaultPurchaseUnitKey === 'ask'
                    ? t('inventory.modal.defaultModeAskHint')
                    : !defaultPurchaseUnitKey
                    ? t('inventory.modal.defaultModeUnsetHint')
                    : t('inventory.modal.defaultModeConfiguredHint')}
                </span>
              </div>
              <select
                value={defaultPurchaseUnitKey}
                onChange={(e) => setDefaultPurchaseUnitKey(e.target.value)}
                className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 focus:outline-none focus:border-amber-500"
              >
                <option value="">{t('inventory.modal.defaultModeAutoLearn')}</option>
                <option value="ask">{t('inventory.modal.defaultModeAskEveryTime')}</option>
                {(() => {
                  const sel = resolvePurchaseUnitSelection(
                    itemConversionInput,
                    units,
                    displayedPackagings,
                    locale,
                    conversionsList
                  );
                  return sel.options.map((opt) => {
                    const keyVal =
                      opt.kind === 'packaging' && opt.packagingUnitId
                        ? `pkg:${opt.packagingUnitId}`
                        : opt.kind === 'base'
                        ? 'base'
                        : opt.kind === 'legacy_secondary'
                        ? 'secondary'
                        : `unit:${opt.shortSymbol}`;
                    return (
                      <option key={opt.key} value={keyVal}>
                        {opt.label}
                      </option>
                    );
                  });
                })()}
              </select>
            </div>

            {/* Unified Purchase Packaging Definitions */}
            <div className="pt-3 border-t border-stone-100 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-stone-800 text-xs">
                    {t('inventory.modal.purchaseUnitsTitle')}
                  </span>
                  <p className="text-[11px] text-stone-500">{t('inventory.modal.purchaseUnitsSubtitle')}</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setShowAddPkgForm((v) => !v);
                    setPkgBrandInput(brandName || 'Generic');
                    setPkgDirectUnitSymbol(baseSymbol);
                    setPkgFeedback(null);
                  }}
                  className="h-7 text-[11px] shrink-0"
                >
                  <Plus className="h-3 w-3 mr-1" />
                  {t('inventory.modal.addPurchaseUnit')}
                </Button>
              </div>

              {pkgFeedback && (
                <div
                  className={`px-3 py-2 rounded-lg text-[11px] border ${
                    pkgFeedback.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  {pkgFeedback.text}
                </div>
              )}

              {loadingPackagings ? (
                <div className="flex items-center gap-1.5 text-stone-400 py-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{t('inventory.modal.loadingPackagings')}</span>
                </div>
              ) : pkgLoadError ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] text-rose-700">
                  <span>{pkgLoadError}</span>
                  <button
                    type="button"
                    onClick={() => fetchPackagings()}
                    className="font-semibold underline hover:text-rose-900 cursor-pointer shrink-0"
                  >
                    {locale === 'hi' ? 'पुनः प्रयास करें' : 'Retry'}
                  </button>
                </div>
              ) : displayedPackagings.length === 0 ? (
                <div className="text-[11px] text-stone-400 italic py-1.5 px-2.5 bg-stone-50 rounded-lg border border-dashed border-stone-200">
                  {t('inventory.modal.noPackagingsYet')}
                </div>
              ) : (
                <div className="space-y-2">
                  {displayedPackagings.map((pkg) => {
                    const isEditingThis = editingPkgId === pkg.id;
                    const isDeletingThis = deletingPkgId === pkg.id;
                    const parentPkg = pkg.parent_packaging_unit_id
                      ? displayedPackagings.find((p) => p.id === pkg.parent_packaging_unit_id)
                      : null;
                    const otherActiveForRemap = displayedPackagings.filter(
                      (p) => p.id !== pkg.id && p.is_active !== false
                    );

                    const oldSizeNum = Number(pkg.pack_size_in_base_units);
                    const newEditSizeNum =
                      editPkgMode === 'nested'
                        ? (() => {
                            const p = displayedPackagings.find((x) => x.id === editPkgParentId);
                            return p ? Number(p.pack_size_in_base_units) * Number(editPkgUnitsPerParent || 0) : 0;
                          })()
                        : Number(computedEditDirectBaseSize || 0);
                    const editConversionChanged = Math.abs(newEditSizeNum - oldSizeNum) > 1e-6;

                    return (
                      <div
                        key={pkg.id}
                        className={`rounded-lg border p-2.5 space-y-2 ${
                          pkg.is_active === false
                            ? 'bg-stone-100/70 border-stone-200 opacity-65'
                            : 'bg-stone-50/70 border-stone-200'
                        }`}
                      >
                        {!isEditingThis ? (
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-bold text-stone-900">
                                  1 {pkg.pack_unit_name}
                                </span>
                                <span className="text-stone-400">=</span>
                                <span className="font-mono font-semibold text-amber-900 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                                  {parentPkg && pkg.units_per_parent
                                    ? `${formatNumber(Number(pkg.units_per_parent))} × ${parentPkg.pack_unit_name} (${formatSmartQty(Number(pkg.pack_size_in_base_units), baseSymbol, locale, baseSymbolHi)})`
                                    : formatSmartQty(Number(pkg.pack_size_in_base_units), baseSymbol, locale, baseSymbolHi)}
                                </span>
                                {pkg.brand_name && pkg.brand_name.toLowerCase() !== 'generic' && (
                                  <span className="px-1.5 py-0.5 rounded bg-stone-200/70 text-stone-700 text-[10px] font-medium">
                                    {pkg.brand_name}
                                  </span>
                                )}
                                {pkg.is_default && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                                    {t('inventory.modal.defaultBadge')}
                                  </span>
                                )}
                                {pkg.is_active === false && (
                                  <span className="px-1.5 py-0.5 rounded bg-stone-200 text-stone-600 text-[10px] font-semibold">
                                    {t('inventory.modal.archivedBadge')}
                                  </span>
                                )}
                                {(pkg.usage_count || 0) > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 text-[10px] font-medium">
                                    {t('inventory.modal.usedOnBills', { count: pkg.usage_count })}
                                  </span>
                                )}
                              </div>
                            </div>

                            {pkg.is_active !== false && (
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => startEditPackaging(pkg)}
                                  className="p-1 rounded text-stone-500 hover:text-amber-800 hover:bg-amber-50"
                                  title={t('inventory.modal.editPurchaseUnit')}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if ((pkg.usage_count || 0) === 0) {
                                      if (window.confirm(t('inventory.modal.confirmDeletePack'))) {
                                        handleDeletePackaging(pkg, 'auto');
                                      }
                                    } else {
                                      setDeletingPkgId(isDeletingThis ? null : pkg.id);
                                      setRemapTargetId(otherActiveForRemap[0]?.id || '');
                                    }
                                  }}
                                  className="p-1 rounded text-stone-400 hover:text-rose-600 hover:bg-rose-50"
                                  title={t('inventory.modal.deletePurchaseUnit')}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                        ) : (
                          /* Inline Edit Packaging Form */
                          <div className="space-y-2.5 bg-white p-2.5 rounded-lg border border-amber-200">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <div>
                                <label className="block text-[10px] font-semibold text-stone-600 mb-0.5">
                                  {t('inventory.modal.packContainerName')}
                                </label>
                                <input
                                  type="text"
                                  value={editPkgName}
                                  onChange={(e) => setEditPkgName(e.target.value)}
                                  className="w-full rounded border border-stone-300 px-2 py-1 text-xs"
                                />
                              </div>
                              <div>
                                <label className="block text-[10px] font-semibold text-stone-600 mb-0.5">
                                  {t('purchases.bills.brandName')}
                                </label>
                                <input
                                  type="text"
                                  value={editPkgBrand}
                                  onChange={(e) => setEditPkgBrand(e.target.value)}
                                  className="w-full rounded border border-stone-300 px-2 py-1 text-xs"
                                />
                              </div>
                            </div>

                            {displayedPackagings.filter((x) => x.id !== pkg.id && x.is_active !== false).length > 0 && (
                              <div className="flex items-center gap-2 text-[11px]">
                                <button
                                  type="button"
                                  onClick={() => setEditPkgMode('direct')}
                                  className={`px-2 py-0.5 rounded border font-semibold ${
                                    editPkgMode === 'direct' ? 'bg-amber-700 text-white border-amber-700' : 'bg-white text-stone-700 border-stone-300'
                                  }`}
                                >
                                  {t('inventory.modal.directPackMode')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditPkgMode('nested')}
                                  className={`px-2 py-0.5 rounded border font-semibold ${
                                    editPkgMode === 'nested' ? 'bg-amber-700 text-white border-amber-700' : 'bg-white text-stone-700 border-stone-300'
                                  }`}
                                >
                                  {t('inventory.modal.nestedPackMode')}
                                </button>
                              </div>
                            )}

                            {editPkgMode === 'nested' ? (
                              <div className="grid grid-cols-2 gap-2 items-end">
                                <div>
                                  <label className="block text-[10px] font-semibold text-stone-600 mb-0.5">
                                    {t('inventory.modal.unitsPerParent')}
                                  </label>
                                  <input
                                    type="number"
                                    step="any"
                                    min="0.0001"
                                    value={editPkgUnitsPerParent}
                                    onChange={(e) => setEditPkgUnitsPerParent(e.target.value)}
                                    className="w-full rounded border border-stone-300 px-2 py-1 text-xs font-mono"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10px] font-semibold text-stone-600 mb-0.5">
                                    {t('inventory.modal.parentPackUnit')}
                                  </label>
                                  <select
                                    value={editPkgParentId}
                                    onChange={(e) => setEditPkgParentId(e.target.value)}
                                    className="w-full rounded border border-stone-300 px-2 py-1 text-xs bg-white"
                                  >
                                    <option value="">{t('inventory.modal.selectParentPack')}</option>
                                      {displayedPackagings
                                        .filter((x) => x.id !== pkg.id && x.is_active !== false)
                                        .map((p) => (
                                          <option key={p.id} value={p.id}>
                                            {formatPackagingOptionLabel(p.pack_unit_name, Number(p.pack_size_in_base_units), baseSymbol, locale, baseSymbolHi)}
                                          </option>
                                        ))}
                                  </select>
                                </div>
                              </div>
                            ) : (
                              <div className="space-y-1.5">
                                <div className="grid grid-cols-12 gap-2 items-end">
                                  <div className="col-span-7">
                                    <label className="block text-[10px] font-semibold text-stone-600 mb-0.5">
                                      1 {editPkgName || 'Unit'} {t('inventory.modal.containsLabel')}
                                    </label>
                                    <input
                                      type="number"
                                      step="any"
                                      min="0.0001"
                                      value={editPkgSize}
                                      onChange={(e) => setEditPkgSize(e.target.value)}
                                      className="w-full rounded border border-stone-300 px-2 py-1 text-xs font-mono"
                                    />
                                  </div>
                                  <div className="col-span-5">
                                    <label className="block text-[10px] font-semibold text-stone-600 mb-0.5">
                                      {t('inventory.modal.measureUnitLabel')}
                                    </label>
                                      <select
                                        value={editPkgUnitSymbol || baseSymbol}
                                        onChange={(e) => {
                                          setEditPkgUnitSymbol(e.target.value);
                                          setEditPkgDensityInput('');
                                        }}
                                        className="w-full rounded border border-stone-300 px-2 py-1 text-xs bg-white"
                                      >
                                        {directSizeUnitOptions.map((opt) => (
                                          <option key={opt.symbol} value={opt.symbol}>
                                            {opt.label}
                                          </option>
                                        ))}
                                      </select>
                                    </div>
                                  </div>
                                  {selectedEditMeasureOption?.requiresDensityPrompt && (
                                    <div className="p-2 rounded bg-amber-50 border border-amber-200 flex flex-wrap items-center gap-2 text-[11px] text-amber-950">
                                      <span className="font-semibold">
                                        1 {selectedEditMeasureOption.symbol} =
                                      </span>
                                      <input
                                        type="number"
                                        step="any"
                                        min="0.0001"
                                        value={editPkgDensityInput}
                                        onChange={(e) => setEditPkgDensityInput(e.target.value)}
                                        placeholder="e.g. 920"
                                        className="w-24 rounded border border-amber-300 bg-white px-2 py-1 text-xs font-mono"
                                      />
                                      <span className="font-semibold">{baseSymbol}</span>
                                    </div>
                                  )}
                                {computedEditDirectBaseSize != null && (
                                  <div className="px-2 py-1 rounded bg-emerald-50 border border-emerald-200 text-emerald-900 text-[10px] font-mono font-semibold">
                                    1 {editPkgName || 'Unit'} = {formatSmartQty(computedEditDirectBaseSize, baseSymbol, locale, baseSymbolHi)}
                                  </div>
                                )}
                              </div>
                            )}

                            {(pkg.usage_count || 0) > 0 && editConversionChanged && (
                              <div className="p-2 rounded bg-amber-50 border border-amber-200 space-y-1 text-[11px] text-amber-950">
                                <div className="font-semibold">
                                  {t('inventory.modal.conversionImpactPrompt', { count: pkg.usage_count })}
                                </div>
                                <label className="flex items-start gap-1.5 cursor-pointer">
                                  <input
                                    type="radio"
                                    name={`conv-mode-${pkg.id}`}
                                    checked={editPkgConversionMode === 'future_only'}
                                    onChange={() => setEditPkgConversionMode('future_only')}
                                    className="mt-0.5"
                                  />
                                  <span>{t('inventory.modal.futureOnlyOption')}</span>
                                </label>
                                {isAdminOrGm && (
                                  <label className="flex items-start gap-1.5 cursor-pointer">
                                    <input
                                      type="radio"
                                      name={`conv-mode-${pkg.id}`}
                                      checked={editPkgConversionMode === 'recalculate_historical'}
                                      onChange={() => setEditPkgConversionMode('recalculate_historical')}
                                      className="mt-0.5"
                                    />
                                    <span>{t('inventory.modal.recalculateHistoryOption')}</span>
                                  </label>
                                )}
                              </div>
                            )}

                            <div className="flex items-center justify-between gap-2 pt-1">
                              <label className="flex items-center gap-1.5 text-[11px] text-stone-700 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={editPkgIsDefault}
                                  onChange={(e) => setEditPkgIsDefault(e.target.checked)}
                                />
                                <span>{t('inventory.modal.setDefaultPack')}</span>
                              </label>
                              <div className="flex items-center gap-1.5">
                                <Button type="button" variant="ghost" size="sm" onClick={() => setEditingPkgId(null)} className="h-7 text-[11px]">
                                  {t('inventory.modal.cancel')}
                                </Button>
                                <Button
                                  type="button"
                                  variant="amber"
                                  size="sm"
                                  disabled={savingPkg}
                                  onClick={() => handleSaveEditPackaging(pkg)}
                                  className="h-7 text-[11px]"
                                >
                                  {savingPkg ? t('inventory.modal.saving') : t('inventory.modal.savePack')}
                                </Button>
                              </div>
                            </div>
                          </div>
                        )}

                        {isDeletingThis && (
                          <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 space-y-2 text-[11px] text-rose-900">
                            <p className="font-semibold">
                              {t('inventory.modal.deleteUsedPackPrompt', { count: pkg.usage_count })}
                            </p>
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={savingPkg}
                                onClick={() => handleDeletePackaging(pkg, 'archive')}
                                className="h-7 text-[11px] bg-white"
                              >
                                <Archive className="h-3 w-3 mr-1" />
                                {t('inventory.modal.archivePackBtn')}
                              </Button>
                              {otherActiveForRemap.length > 0 && (
                                <div className="flex items-center gap-1.5">
                                  <select
                                    value={remapTargetId}
                                    onChange={(e) => setRemapTargetId(e.target.value)}
                                    className="rounded border border-rose-300 bg-white px-2 py-1 text-[11px]"
                                  >
                                      {otherActiveForRemap.map((alt) => (
                                        <option key={alt.id} value={alt.id}>
                                          {formatPackagingOptionLabel(alt.pack_unit_name, Number(alt.pack_size_in_base_units), baseSymbol, locale, baseSymbolHi)}
                                        </option>
                                      ))}
                                  </select>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="danger"
                                    disabled={savingPkg || !remapTargetId}
                                    onClick={() => handleDeletePackaging(pkg, 'remap')}
                                    className="h-7 text-[11px]"
                                  >
                                    {t('inventory.modal.remapAndDeleteBtn')}
                                  </Button>
                                </div>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => setDeletingPkgId(null)}
                                className="h-7 text-[11px]"
                              >
                                {t('inventory.modal.cancel')}
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Add Purchase Unit Form (Direct or Nested, any container preset or custom) */}
              {showAddPkgForm && (
                <div className="p-3 rounded-xl border border-amber-200 bg-amber-50/40 space-y-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {PACKAGING_CONTAINER_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setPkgLabelPreset(preset)}
                        className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border transition-colors ${
                          pkgLabelPreset === preset
                            ? 'bg-amber-700 text-white border-amber-700'
                            : 'bg-white text-stone-700 border-stone-300 hover:bg-amber-50'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setPkgLabelPreset('CUSTOM')}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border transition-colors ${
                        pkgLabelPreset === 'CUSTOM'
                          ? 'bg-amber-700 text-white border-amber-700'
                          : 'bg-white text-stone-700 border-stone-300 hover:bg-amber-50'
                      }`}
                    >
                      {t('inventory.modal.customLabelOption')}
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {pkgLabelPreset === 'CUSTOM' && (
                      <div>
                        <label className="block text-[10px] font-semibold text-stone-700 mb-0.5">
                          {t('inventory.modal.packContainerName')}
                        </label>
                        <input
                          type="text"
                          value={pkgCustomLabel}
                          onChange={(e) => setPkgCustomLabel(e.target.value)}
                          placeholder="e.g. Drum, Tub, Pouch"
                          className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    )}
                    <div>
                      <label className="block text-[10px] font-semibold text-stone-700 mb-0.5">
                        {t('purchases.bills.brandName')}
                      </label>
                      <input
                        type="text"
                        value={pkgBrandInput}
                        onChange={(e) => setPkgBrandInput(e.target.value)}
                        placeholder={brandName || 'Generic'}
                        className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                      />
                    </div>
                  </div>

                  {activePackagings.length > 0 && (
                    <div className="flex items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setPkgFormMode('direct')}
                        className={`px-2.5 py-1 rounded-md border font-semibold ${
                          pkgFormMode === 'direct' ? 'bg-stone-900 text-white border-stone-900' : 'bg-white text-stone-700 border-stone-300'
                        }`}
                      >
                        {t('inventory.modal.directPackMode')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPkgFormMode('nested')}
                        className={`px-2.5 py-1 rounded-md border font-semibold ${
                          pkgFormMode === 'nested' ? 'bg-stone-900 text-white border-stone-900' : 'bg-white text-stone-700 border-stone-300'
                        }`}
                      >
                        {t('inventory.modal.nestedPackMode')}
                      </button>
                    </div>
                  )}

                  {pkgFormMode === 'nested' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-semibold text-stone-700 mb-0.5">
                          {t('inventory.modal.unitsPerParent')}
                        </label>
                        <input
                          type="number"
                          step="any"
                          min="0.0001"
                          value={pkgUnitsPerParent}
                          onChange={(e) => setPkgUnitsPerParent(e.target.value)}
                          placeholder="e.g. 12"
                          className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-stone-700 mb-0.5">
                          {t('inventory.modal.parentPackUnit')}
                        </label>
                        <select
                          value={pkgParentId}
                          onChange={(e) => setPkgParentId(e.target.value)}
                          className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                        >
                          <option value="">{t('inventory.modal.selectParentPack')}</option>
                          {activePackagings.map((p) => (
                            <option key={p.id} value={p.id}>
                              {formatPackagingOptionLabel(p.pack_unit_name, Number(p.pack_size_in_base_units), baseSymbol, locale, baseSymbolHi)}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-12 gap-2 items-end">
                      <div className="col-span-7">
                        <label className="block text-[10px] font-semibold text-stone-700 mb-0.5">
                          1 {pkgLabelPreset === 'CUSTOM' ? pkgCustomLabel || 'Unit' : pkgLabelPreset} {t('inventory.modal.containsLabel')}
                        </label>
                        <input
                          type="number"
                          step="any"
                          min="0.0001"
                          value={pkgDirectSize}
                          onChange={(e) => setPkgDirectSize(e.target.value)}
                          placeholder="e.g. 850"
                          className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                        />
                      </div>
                      <div className="col-span-5">
                        <label className="block text-[10px] font-semibold text-stone-700 mb-0.5">
                          {t('inventory.modal.measureUnitLabel')}
                        </label>
                        <select
                          value={pkgDirectUnitSymbol || baseSymbol}
                          onChange={(e) => {
                            setPkgDirectUnitSymbol(e.target.value);
                            setPkgDensityInput('');
                          }}
                          className="w-full rounded-lg border border-stone-300 bg-white px-2 py-1.5 text-xs"
                        >
                          {directSizeUnitOptions.map((opt) => (
                            <option key={opt.symbol} value={opt.symbol}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}

                  {pkgFormMode === 'direct' && selectedAddMeasureOption?.requiresDensityPrompt && (
                    <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 space-y-1.5 text-[11px] text-amber-950">
                      <div className="font-semibold">{t('inventory.modal.densityPromptTitle')}</div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold">1 {selectedAddMeasureOption.symbol} =</span>
                        <input
                          type="number"
                          step="any"
                          min="0.0001"
                          value={pkgDensityInput}
                          onChange={(e) => setPkgDensityInput(e.target.value)}
                          placeholder="e.g. 920"
                          className="w-28 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                        />
                        <span className="font-mono font-bold">{baseSymbol}</span>
                      </div>
                    </div>
                  )}

                  {(pkgFormMode === 'nested' ? computedNestedPackBaseSize : computedDirectPackBaseSize) != null && (
                    <div className="px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] font-mono font-semibold">
                      1 {pkgLabelPreset === 'CUSTOM' ? pkgCustomLabel || 'Unit' : pkgLabelPreset} ={' '}
                      {formatSmartQty(
                        (pkgFormMode === 'nested' ? computedNestedPackBaseSize : computedDirectPackBaseSize) || 0,
                        baseSymbol,
                        locale,
                        baseSymbolHi
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <label className="flex items-center gap-1.5 text-[11px] text-stone-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={pkgIsDefault}
                        onChange={(e) => setPkgIsDefault(e.target.checked)}
                      />
                      <span>{t('inventory.modal.setDefaultPack')}</span>
                    </label>
                    <div className="flex items-center gap-1.5">
                      <Button type="button" variant="ghost" size="sm" onClick={() => setShowAddPkgForm(false)} className="h-7 text-[11px]">
                        {t('inventory.modal.cancel')}
                      </Button>
                      <Button
                        type="button"
                        variant="amber"
                        size="sm"
                        disabled={savingPkg}
                        onClick={handleAddPackaging}
                        className="h-7 text-[11px]"
                      >
                        {savingPkg ? t('inventory.modal.saving') : t('inventory.modal.savePack')}
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* CARD 3: Search Aliases */}
          <section className="bg-white rounded-xl border border-stone-200 p-4 shadow-2xs space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 font-bold text-xs uppercase tracking-wider text-stone-500">
                <Tag className="h-3.5 w-3.5 text-amber-600" />
                <span>{t('inventory.modal.aliasesTitle')}</span>
                {aliasesList.length > 0 && (
                  <span className="text-[10px] bg-amber-100 text-amber-800 font-bold px-1.5 py-0.2 rounded-full">
                    {aliasesList.length}
                  </span>
                )}
              </div>
            </div>
            <p className="text-[11px] text-stone-500 leading-snug">{t('inventory.modal.aliasesSubtitle')}</p>

            {isEdit ? (
              <div className="space-y-2 bg-stone-50/70 p-3 rounded-lg border border-stone-200">
                {loadingAliases ? (
                  <div className="flex items-center gap-1.5 text-stone-400 py-2">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>{t('inventory.modal.loadingAliases')}</span>
                  </div>
                ) : aliasesList.length === 0 ? (
                  <div className="text-stone-400 italic text-[11px] py-1">{t('inventory.modal.noAliases')}</div>
                ) : (
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                    {aliasesList.map((al) => (
                      <span
                        key={al.id}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-stone-200 text-stone-800 text-[11px] shadow-2xs"
                      >
                        <span className="font-medium">{al.alias}</span>
                        <span className="text-[9px] text-stone-400 bg-stone-100 px-1 rounded">
                          {t(`inventory.modal.aliasTypes.${al.alias_type}`, { defaultValue: al.alias_type })}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleDeleteAlias(al.id)}
                          className="text-stone-400 hover:text-rose-600 p-0.5 rounded transition-colors cursor-pointer"
                          title={t('inventory.modal.deleteAlias')}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex items-center gap-2 pt-2 border-t border-stone-200/60">
                  <input
                    type="text"
                    value={newAliasText}
                    onChange={(e) => setNewAliasText(e.target.value)}
                    placeholder={t('inventory.modal.aliasPlaceholder')}
                    className="flex-1 rounded-md border border-stone-300 bg-white p-1.5 text-stone-900 focus:outline-none focus:border-amber-500 text-xs"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddAlias();
                      }
                    }}
                  />
                  <select
                    value={newAliasType}
                    onChange={(e) => setNewAliasType(e.target.value)}
                    className="rounded-md border border-stone-300 bg-white p-1.5 text-stone-800 focus:outline-none focus:border-amber-500 text-xs shrink-0"
                  >
                    <option value="colloquial">{t('inventory.modal.aliasTypes.colloquial')}</option>
                    <option value="hindi">{t('inventory.modal.aliasTypes.hindi')}</option>
                    <option value="brand">{t('inventory.modal.aliasTypes.brand')}</option>
                    <option value="transliteration">{t('inventory.modal.aliasTypes.transliteration')}</option>
                    <option value="common">{t('inventory.modal.aliasTypes.common')}</option>
                  </select>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleAddAlias}
                    disabled={!newAliasText.trim() || addingAlias}
                    className="h-8 text-xs shrink-0 cursor-pointer"
                  >
                    {addingAlias ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3 mr-1" />}
                    {t('inventory.modal.addAlias')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="p-2.5 bg-stone-50 rounded-lg border border-dashed border-stone-300 text-stone-500 text-[11px]">
                {t('inventory.modal.saveItemFirstForExtra')}
              </div>
            )}
          </section>

          {/* CARD 4: Storage, ABC & Stock Thresholds */}
          <section className="bg-white rounded-xl border border-stone-200 p-4 shadow-2xs space-y-3">
            <h3 className="font-bold text-xs uppercase tracking-wider text-stone-500">
              {t('inventory.modal.stockStorage')}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {inventoryClass === 'Food Raw Material' && (
                <div>
                  <label className="block font-medium text-stone-700 mb-1">{t('inventory.modal.storage')}</label>
                  <select
                    value={storageType}
                    onChange={(e) => setStorageType(e.target.value)}
                    className="w-full rounded-lg border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 bg-white"
                  >
                    {STORAGE_TYPES.map((s) => (
                      <option key={s} value={s}>
                        {t(`inventory.modal.storageTypes.${s}`, { defaultValue: s })}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('inventory.modal.abcClassification')}</label>
                <select
                  value={abcClass}
                  onChange={(e) => setAbcClass(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 bg-white"
                >
                  <option value="routine_monitoring">{t('inventory.abc.routineMonitoring')}</option>
                  <option value="frequent_monitoring">{t('inventory.abc.frequentMonitoring')}</option>
                  <option value="high_control">{t('inventory.abc.highControl')}</option>
                </select>
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('inventory.modal.replenishment')}</label>
                <select
                  value={replenishmentFrequency}
                  onChange={(e) => setReplenishmentFrequency(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 bg-white"
                >
                  {REPLENISHMENT_FREQUENCIES.map((r) => (
                    <option key={r} value={r}>
                      {t(`inventory.modal.replenishmentFrequencies.${r}`, { defaultValue: r })}
                    </option>
                  ))}
                </select>
              </div>

              {(() => {
                const selectedUnitObj = units.find((u) => u.id === (changingUnit ? item.unit_id : unitId));
                const isGramOrMl = selectedUnitObj?.symbol === 'g' || selectedUnitObj?.symbol === 'ml';
                const unitSymbolDisplay = selectedUnitObj?.symbol || 'units';
                const altUnit = unitSymbolDisplay === 'g' ? 'kg' : 'L';

                return (
                  <>
                    {isGramOrMl && (
                      <div className="col-span-full flex items-center gap-2 p-2 bg-amber-50/60 border border-amber-200/70 rounded-lg text-xs">
                        <span className="text-stone-700 font-semibold">Par Unit:</span>
                        <button
                          type="button"
                          onClick={() => switchMinMaxMode('base')}
                          className={`px-2 py-0.5 rounded font-bold transition-all ${
                            minMaxUnitMode === 'base' ? 'bg-amber-700 text-white shadow-2xs' : 'bg-white text-stone-700 border hover:bg-stone-50'
                          }`}
                        >
                          {t('inventory.modal.enterInBase')} ({unitSymbolDisplay})
                        </button>
                        <button
                          type="button"
                          onClick={() => switchMinMaxMode('kilo_liter')}
                          className={`px-2 py-0.5 rounded font-bold transition-all ${
                            minMaxUnitMode === 'kilo_liter' ? 'bg-amber-700 text-white shadow-2xs' : 'bg-white text-stone-700 border hover:bg-stone-50'
                          }`}
                        >
                          {unitSymbolDisplay === 'g' ? t('inventory.modal.enterInKg') : t('inventory.modal.enterInL')}
                        </button>
                      </div>
                    )}

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block font-medium text-stone-700">{t('inventory.modal.minStock')}</label>
                        {isGramOrMl && minimumStock > 0 && (
                          <span className="text-[10px] text-amber-800 font-mono font-medium">
                            {minMaxUnitMode === 'kilo_liter'
                              ? `(${formatNumber(minimumStock * 1000)} ${unitSymbolDisplay})`
                              : `(${formatNumber(minimumStock / 1000)} ${altUnit})`}
                          </span>
                        )}
                      </div>
                      <input
                        type="number"
                        step="0.001"
                        value={minimumStock || ''}
                        onChange={(e) => setMinimumStock(parseFloat(e.target.value) || 0)}
                        placeholder="0"
                        className="w-full rounded-lg border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 font-mono"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block font-medium text-stone-700">{t('inventory.modal.maxStock')}</label>
                        {isGramOrMl && maxStockLevel && Number(maxStockLevel) > 0 && (
                          <span className="text-[10px] text-amber-800 font-mono font-medium">
                            {minMaxUnitMode === 'kilo_liter'
                              ? `(${formatNumber(Number(maxStockLevel) * 1000)} ${unitSymbolDisplay})`
                              : `(${formatNumber(Number(maxStockLevel) / 1000)} ${altUnit})`}
                          </span>
                        )}
                      </div>
                      <input
                        type="number"
                        step="0.001"
                        value={maxStockLevel}
                        onChange={(e) => setMaxStockLevel(e.target.value)}
                        placeholder="0"
                        className="w-full rounded-lg border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 font-mono"
                      />
                    </div>

                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('inventory.modal.preferredStock')}</label>
                      <input
                        type="number"
                        step="0.001"
                        value={preferredStock || ''}
                        onChange={(e) => setPreferredStock(parseFloat(e.target.value) || 0)}
                        placeholder="0"
                        className="w-full rounded-lg border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 font-mono"
                      />
                    </div>

                    <div>
                      <label className="block font-medium text-stone-700 mb-1">{t('inventory.modal.shelfLife')}</label>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={shelfLifeDays}
                        onChange={(e) => setShelfLifeDays(e.target.value)}
                        placeholder="e.g. 7"
                        className="w-full rounded-lg border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 font-mono"
                      />
                    </div>
                  </>
                );
              })()}
            </div>
          </section>

          {/* CARD 5: Collapsible Recipe / Cross-Dimension Conversions */}
          {isEdit && (
            <section className="bg-white rounded-xl border border-stone-200 shadow-2xs overflow-hidden">
              <button
                type="button"
                onClick={() => setShowRecipeConversions((v) => !v)}
                className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-stone-50"
              >
                <div className="flex items-center gap-1.5 font-bold text-xs uppercase tracking-wider text-stone-500">
                  <ArrowLeftRight className="h-3.5 w-3.5 text-amber-600" />
                  <span>{t('inventory.modal.conversionsTitle')}</span>
                  {conversionsList.length > 0 && (
                    <span className="text-[10px] bg-amber-100 text-amber-800 font-bold px-1.5 py-0.2 rounded-full">
                      {conversionsList.length}
                    </span>
                  )}
                </div>
                {showRecipeConversions ? <ChevronUp className="h-4 w-4 text-stone-400" /> : <ChevronDown className="h-4 w-4 text-stone-400" />}
              </button>

              {showRecipeConversions && (
                <div className="p-4 pt-2 border-t border-stone-100 space-y-2.5">
                  <p className="text-[11px] text-stone-500 leading-snug">{t('inventory.modal.conversionsSubtitle')}</p>
                  <div className="space-y-2 bg-stone-50/70 p-3 rounded-lg border border-stone-200">
                    {loadingConversions ? (
                      <div className="flex items-center gap-1.5 text-stone-400 py-2">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>{t('inventory.modal.loadingConversions')}</span>
                      </div>
                    ) : conversionsList.length === 0 ? (
                      <div className="text-stone-400 italic text-[11px] py-1">{t('inventory.modal.noConversions')}</div>
                    ) : (
                      <div className="space-y-1.5 max-h-36 overflow-y-auto">
                        {conversionsList.map((conv) => {
                          const isItemTarget = Boolean(conv.inventory_item_id);
                          return (
                            <div
                              key={conv.id}
                              className="flex items-center justify-between p-2 rounded-md bg-white border border-stone-200 text-xs shadow-2xs"
                            >
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-bold text-amber-900 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                                  1 {conv.from_unit} = {conv.multiplier ?? conv.conversion_factor} {conv.to_unit}
                                </span>
                                <span className="text-[9px] uppercase tracking-wider font-semibold text-stone-500 bg-stone-100 px-1.5 py-0.5 rounded">
                                  {isItemTarget ? t('inventory.modal.itemLevel') : t('inventory.modal.groupLevel')}
                                </span>
                                {conv.notes && (
                                  <span className="text-[10px] text-stone-500 italic max-w-xs truncate">({conv.notes})</span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => handleDeleteConversion(conv.id)}
                                className="text-stone-400 hover:text-rose-600 p-1 rounded transition-colors cursor-pointer"
                                title={t('inventory.modal.deleteConversion')}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <div className="pt-2 border-t border-stone-200/60 space-y-2">
                      <div className="grid grid-cols-12 gap-2 items-center">
                        <div className="col-span-3 flex items-center bg-stone-100 rounded-md border border-stone-300 px-2 py-1.5 font-mono text-stone-700 text-xs">
                          <span className="font-semibold mr-1">1</span>
                          <span className="truncate">{units.find((u) => u.id === unitId)?.symbol || 'pkt'} =</span>
                        </div>
                        <div className="col-span-3">
                          <input
                            type="number"
                            min="0.000001"
                            step="any"
                            value={convMultiplier}
                            onChange={(e) => setConvMultiplier(e.target.value)}
                            placeholder={t('inventory.modal.multiplierPlaceholder')}
                            className="w-full rounded-md border border-stone-300 bg-white p-1.5 text-stone-900 focus:outline-none focus:border-amber-500 text-xs"
                          />
                        </div>
                        <div className="col-span-3">
                          <input
                            type="text"
                            value={convToUnit}
                            onChange={(e) => setConvToUnit(e.target.value)}
                            placeholder={t('inventory.modal.toUnitPlaceholder')}
                            className="w-full rounded-md border border-stone-300 bg-white p-1.5 text-stone-900 focus:outline-none focus:border-amber-500 text-xs"
                          />
                        </div>
                        <div className="col-span-3 flex justify-end">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={handleAddConversion}
                            disabled={!convMultiplier || !convToUnit.trim() || addingConversion}
                            className="w-full h-8 text-xs cursor-pointer"
                          >
                            {addingConversion ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3 mr-1" />}
                            {t('inventory.modal.addConversion')}
                          </Button>
                        </div>
                      </div>
                      <input
                        type="text"
                        value={convNotes}
                        onChange={(e) => setConvNotes(e.target.value)}
                        placeholder={t('inventory.modal.conversionNotesPlaceholder')}
                        className="w-full rounded-md border border-stone-300 bg-white p-1.5 text-stone-700 focus:outline-none focus:border-amber-500 text-[11px]"
                      />
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* CARD 6: Notes & Active Status */}
          <section className="bg-white rounded-xl border border-stone-200 p-4 shadow-2xs space-y-3">
            <div>
              <label className="block font-medium text-stone-700 mb-1">{t('inventory.modal.notes')}</label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={t('inventory.modal.notesPlaceholder')}
                className="w-full rounded-lg border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 resize-none"
              />
            </div>

            <div className="flex items-center justify-between p-2.5 bg-stone-50 rounded-lg border border-stone-200">
              <div className="font-semibold text-stone-800">{t('inventory.modal.active')}</div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-stone-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-stone-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600"></div>
              </label>
            </div>
          </section>

        </form>

        {/* Non-overlapping Actions Footer */}
        <div className="shrink-0 px-4 sm:px-5 py-3 bg-white border-t border-stone-200 flex justify-end gap-2 shadow-[0_-4px_12px_rgba(0,0,0,0.04)]">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            {t('inventory.modal.cancel')}
          </Button>
          <Button type="submit" form="item-modal-form" variant="amber" disabled={saving}>
            {saving ? t('inventory.modal.saving') : isEdit ? t('inventory.modal.saveChanges') : t('inventory.modal.save')}
          </Button>
        </div>
      </div>
    </div>
  );
}
