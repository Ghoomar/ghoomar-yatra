'use client';

import { PurchaseDetails } from './PurchaseDetails';
import { formatSmartQty, formatSmartRate } from '@/lib/units/display-format';
import { formatInventoryItemDisplay } from '@/lib/inventory/display';
import { formatProperNoun } from '@/lib/text/title-case';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { useAppRole } from '@/components/layout/AppShell';
import {
  loadPurchaseDraft,
  savePurchaseDraft,
  clearPurchaseDraft,
  formatDraftRelativeTime,
  hasMeaningfulDraftContent,
} from '@/lib/purchases/draft';
import {
  PACKAGING_CONTAINER_PRESETS,
  getItemPurchaseUnits,
  getStandardConversionFactor,
  getUnitDimensionSimple,
  type ResolvedPurchaseUnit,
} from '@/lib/inventory/purchase-units';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Button } from '@/components/ui/Button';
import { DatePicker } from '@/components/ui/DatePicker';
import { formatINR, getTodayBusinessDate } from '@/lib/utils';
import { createClient } from '@/lib/supabase/client';
import { VendorOutstandingSummary } from '@/lib/types/database';
import { PurchaseInvoiceRecord } from '@/components/purchases/PurchaseInvoicesView';
import { InventoryItemPicker } from '@/components/inventory/InventoryItemPicker';
import {
  ShoppingBag,
  Plus,
  Trash2,
  X,
  Search,
  Package,
  Check,
  ChevronDown,
  AlertCircle,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName, getLocalizedMasterSymbol } from '@/lib/i18n/master-data';

export interface PurchaseLineForm {
  line_id?: string | null;
  source_request_line_id?: string | null;
  item_id: string;
  item_name?: string;
  brand_name?: string;
  group_name?: string;
  base_unit_canonical?: string; // 'kg', 'g', 'l', 'ml', 'pcs'
  base_unit_symbol?: string;    // localized symbol for UI
  use_pack?: boolean;
  packaging_unit_id?: string | null;
  pack_unit?: string;
  pack_quantity?: string | number | null;
  pack_rate?: string | number | null;
  conversion_factor?: number;
  is_custom_pack?: boolean;
  quantity?: string | number | null;
  rate?: string | number | null;
  line_total?: string | number | null;
  line_notes?: string;
  previous_rate?: number;
  previous_date?: string;
}

interface PurchaseModalProps {
  isOpen: boolean;
  onClose: () => void;
  vendors: VendorOutstandingSummary[];
  items: any[];
  groups: any[];
  packagingUnits: any[];
  categories: any[];
  units: any[];
  locations: any[];
  aliases: any[];
  vendorPriceMemory: Record<string, { rate: number; date: string }>;
  businessDate: string;
  onPurchaseSaved: (purchaseNumber: string) => void;
  onOpenQuickVendor: () => void;
  selectedVendorId: string;
  setSelectedVendorId: (id: string) => void;
  onNewItemCreated?: (newItem: any, newGroup?: any) => void;
  onPackagingUpdated?: (newPkg: any) => void;
  onRefreshMasterData?: () => void;
  invoiceToEdit?: PurchaseInvoiceRecord | null;
  initialVendorId?: string | null;
  initialLines?: PurchaseLineForm[];
}

export function PurchaseModal({
  isOpen,
  onClose,
  vendors,
  items,
  groups,
  packagingUnits,
  categories,
  units,
  locations,
  aliases,
  vendorPriceMemory,
  businessDate,
  onPurchaseSaved,
  onOpenQuickVendor,
  selectedVendorId,
  setSelectedVendorId,
  onNewItemCreated,
  onPackagingUpdated,
  onRefreshMasterData,
  invoiceToEdit,
  initialVendorId,
  initialLines,
}: PurchaseModalProps) {
  const { t, locale } = useI18n();
  const { user } = useAppRole();
  const currentUserId = user?.id || null;
  const supabase = createClient();
  const isEdit = Boolean(invoiceToEdit?.id);
  const isRequestConversion = !isEdit && Boolean(initialLines && initialLines.length > 0);

  // Invoice Header State
  const [purchaseDate, setPurchaseDate] = useState(businessDate || getTodayBusinessDate());
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [freight, setFreight] = useState('');
  const draftId = useRef('');
  const [matches, setMatches] = useState<PurchaseInvoiceRecord[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<PurchaseLineForm[]>([]);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Per-user draft retention state
  const [draftRestoredAt, setDraftRestoredAt] = useState<string | null>(null);
  const [draftLastSavedAt, setDraftLastSavedAt] = useState<string | null>(null);
  const wasOpenRef = useRef(false);
  const hydratedContextRef = useRef<string>('');
  const flushDraftRef = useRef<() => void>(() => {});
  const skipDraftFlushRef = useRef(false);

  // Keep a local merged copy of packagingUnits so newly created packs appear immediately
  const [createdPackagings, setCreatedPackagings] = useState<any[]>([]);
  const allPackagingUnits = useMemo(() => {
    const map = new Map<string, any>();
    for (const p of packagingUnits || []) map.set(p.id, p);
    for (const p of createdPackagings) if (!map.has(p.id)) map.set(p.id, p);
    return Array.from(map.values());
  }, [packagingUnits, createdPackagings]);

  const handleRefreshMasterData = () => {
    setCreatedPackagings([]);
    onRefreshMasterData?.();
  };

  const handleSafeClose = () => {
    if (!skipDraftFlushRef.current) {
      flushDraftRef.current();
    }
    onClose();
  };

  // Sync / Hydrate modal state only on open, edit-target switch, or authenticated-user switch
  // (Never wipe active unsaved draft when master data or businessDate refreshes)
  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      hydratedContextRef.current = '';
      return;
    }

    const ctxKey = isEdit
      ? `edit:${invoiceToEdit?.id}`
      : isRequestConversion
      ? `req:${initialVendorId || ''}:${initialLines?.length || 0}`
      : `new:${currentUserId || 'anon'}`;

    if (wasOpenRef.current && hydratedContextRef.current === ctxKey) {
      return;
    }

    wasOpenRef.current = true;
    hydratedContextRef.current = ctxKey;
    skipDraftFlushRef.current = false;
    setErrorMessage(null);
    setMatches([]);
    setAcknowledged(false);

    if (invoiceToEdit) {
      draftId.current = crypto.randomUUID();
      setDraftRestoredAt(null);
      setDraftLastSavedAt(null);
      setFreight(String(invoiceToEdit?.conveyance_amount || ''));
      setSelectedVendorId(invoiceToEdit.vendor_id);
      setPurchaseDate(invoiceToEdit.purchase_date);
      setInvoiceNumber(invoiceToEdit.invoice_number || '');
      setNotes((invoiceToEdit as any).notes || '');

      const mappedLines: PurchaseLineForm[] = (invoiceToEdit.lines || []).map((l: any) => {
        const matchedItem = items.find((it) => it.id === l.item_id);
        const matchedGroup = groups.find((g) => g.id === matchedItem?.group_id);
        const canonicalUnit = (matchedItem?.unit?.symbol || 'kg').toLowerCase();
        const baseUnitDisplay =
          getLocalizedMasterSymbol(matchedItem?.unit, locale) ||
          matchedItem?.unit?.symbol ||
          l.unit_symbol ||
          (locale === 'hi' ? 'किग्रा' : 'kg');

        const usePack = Boolean(l.pack_unit_snapshot);
        const qVal = usePack ? (l.pack_quantity ?? l.quantity) : l.quantity;
        const rVal = usePack ? (l.pack_rate ?? l.rate) : l.rate;

        const itemDisp = formatInventoryItemDisplay(matchedItem || { name: l.item_name, brand_name_snapshot: l.brand_name_snapshot }, { locale });
        return {
          line_id: l.id,
          item_id: l.item_id,
          item_name: itemDisp.canonicalName || ((locale === 'hi' && matchedItem?.name_hi) ? matchedItem.name_hi : (l.item_name || matchedItem?.name || 'Item')),
          brand_name: l.brand_name_snapshot || itemDisp.brandLabel || matchedItem?.brand_name || 'Generic',
          group_name: (matchedGroup ? getLocalizedMasterName(matchedGroup, locale) : '') || itemDisp.canonicalName || getLocalizedMasterName(matchedItem, locale) || l.item_name,
          base_unit_canonical: canonicalUnit,
          base_unit_symbol: baseUnitDisplay,
          use_pack: usePack,
          packaging_unit_id: l.packaging_unit_id || null,
          pack_unit: l.pack_unit_snapshot || baseUnitDisplay,
          pack_quantity: usePack ? String(qVal) : '',
          pack_rate: usePack ? String(rVal) : '',
          conversion_factor: l.conversion_factor_snapshot ? Number(l.conversion_factor_snapshot) : 1,
          quantity: String(l.quantity),
          rate: String(l.rate),
          line_total: l.total_amount ? String(l.total_amount) : '',
        };
      });
      setLines(mappedLines);
    } else if (isRequestConversion) {
      draftId.current = crypto.randomUUID();
      setDraftRestoredAt(null);
      setDraftLastSavedAt(null);
      setFreight('');
      setPurchaseDate(businessDate || getTodayBusinessDate());
      setInvoiceNumber('');
      setNotes('');
      if (initialVendorId) setSelectedVendorId(initialVendorId);
      setLines(initialLines || []);
    } else {
      const savedDraft = loadPurchaseDraft(currentUserId);
      if (savedDraft) {
        draftId.current = savedDraft.draftId || crypto.randomUUID();
        setSelectedVendorId(savedDraft.selectedVendorId || '');
        setPurchaseDate(savedDraft.purchaseDate || businessDate || getTodayBusinessDate());
        setInvoiceNumber(savedDraft.invoiceNumber || '');
        setFreight(savedDraft.freight || '');
        setNotes(savedDraft.notes || '');
        setLines(Array.isArray(savedDraft.lines) ? savedDraft.lines : []);
        setDraftRestoredAt(savedDraft.savedAt);
        setDraftLastSavedAt(savedDraft.savedAt);
      } else {
        draftId.current = crypto.randomUUID();
        setDraftRestoredAt(null);
        setDraftLastSavedAt(null);
        setFreight('');
        setPurchaseDate(businessDate || getTodayBusinessDate());
        setInvoiceNumber('');
        setNotes('');
        setSelectedVendorId(initialVendorId || '');
        setLines([]);
      }
    }
  }, [isOpen, invoiceToEdit?.id, isRequestConversion, currentUserId, initialVendorId, initialLines]);

  // Debounced per-user draft auto-save + beforeunload flush
  useEffect(() => {
    if (!isOpen || isEdit || isRequestConversion || !currentUserId) return;
    if (hydratedContextRef.current !== `new:${currentUserId}`) return;

    const persistNow = () => {
      if (skipDraftFlushRef.current) return;
      const saved = savePurchaseDraft(currentUserId, {
        draftId: draftId.current,
        selectedVendorId,
        purchaseDate,
        businessDate,
        invoiceNumber,
        freight,
        notes,
        lines,
      });
      if (saved) {
        setDraftLastSavedAt(saved.savedAt);
      } else {
        setDraftRestoredAt(null);
        setDraftLastSavedAt(null);
      }
    };

    flushDraftRef.current = persistNow;

    const timer = window.setTimeout(persistNow, 250);
    const onUnload = () => persistNow();
    window.addEventListener('beforeunload', onUnload);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [
    isOpen,
    isEdit,
    isRequestConversion,
    currentUserId,
    selectedVendorId,
    purchaseDate,
    businessDate,
    invoiceNumber,
    freight,
    notes,
    lines,
  ]);

  const handleDiscardDraft = () => {
    if (!window.confirm(t('purchases.bills.confirmDiscardDraft'))) return;
    clearPurchaseDraft(currentUserId);
    draftId.current = crypto.randomUUID();
    setSelectedVendorId('');
    setPurchaseDate(businessDate || getTodayBusinessDate());
    setInvoiceNumber('');
    setFreight('');
    setNotes('');
    setLines([]);
    setDraftRestoredAt(null);
    setDraftLastSavedAt(null);
    setMatches([]);
    setAcknowledged(false);
  };

  // Item Search Submodal State
  const [showItemSearch, setShowItemSearch] = useState(false);

  const [activeLineIndex, setActiveLineIndex] = useState<number | null>(null);


  // Brand Selector Submodal State
  const [brandSelectGroup, setBrandSelectGroup] = useState<any | null>(null);
  const [showAddBrandModal, setShowAddBrandModal] = useState(false);
  const [newBrandName, setNewBrandName] = useState('');
  const [brandSaving, setBrandSaving] = useState(false);

  // Add New Item Submodal State (When search has no results)
  const [showNewItemModal, setShowNewItemModal] = useState(false);
  const [newItemName, setNewItemName] = useState('');
  const [newItemCategoryId, setNewItemCategoryId] = useState('');
  const [categorySearchQuery, setCategorySearchQuery] = useState('');
  const [isCategoryPickerOpen, setIsCategoryPickerOpen] = useState(false);
  const [newItemUnitId, setNewItemUnitId] = useState('');
  const [newItemSaving, setNewItemSaving] = useState(false);

  // Unit & Packaging Selection Submodal State
  const [unitSelectLineIndex, setUnitSelectLineIndex] = useState<number | null>(null);
  const [pkgCreatorOpen, setPkgCreatorOpen] = useState(false);
  const [pkgMode, setPkgMode] = useState<'direct' | 'nested'>('direct');
  const [pkgLabelPreset, setPkgLabelPreset] = useState<string>('Box');
  const [pkgCustomLabel, setPkgCustomLabel] = useState('');
  const [pkgDirectSize, setPkgDirectSize] = useState('');
  const [pkgDirectUnit, setPkgDirectUnit] = useState('g');
  const [pkgParentId, setPkgParentId] = useState('');
  const [pkgUnitsPerParent, setPkgUnitsPerParent] = useState('');
  const [pkgSaving, setPkgSaving] = useState(false);

  const focusVisibleField = (selector: string) => {
    if (typeof document === 'undefined') return;
    window.requestAnimationFrame(() => {
      const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector));
      const target = nodes.find((el) => el.offsetParent !== null) || nodes[0];
      if (target) {
        target.focus();
        if (target instanceof HTMLInputElement && typeof target.select === 'function') {
          target.select();
        }
      }
    });
  };

  // Global LIFO Escape stack registration (outer modal first, nested submodals on top)
  useModalKeyboard(isOpen, onClose);
  useModalKeyboard(unitSelectLineIndex !== null, () => {
    setUnitSelectLineIndex(null);
    setPkgCreatorOpen(false);
  });
  useModalKeyboard(Boolean(brandSelectGroup), () => setBrandSelectGroup(null));
  useModalKeyboard(showNewItemModal, () => setShowNewItemModal(false));
  useModalKeyboard(showAddBrandModal, () => setShowAddBrandModal(false));

  const brandDialogRef = useRef<HTMLDivElement>(null);
  const unitDialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (brandSelectGroup) {
      window.requestAnimationFrame(() => brandDialogRef.current?.focus());
    }
  }, [brandSelectGroup]);
  useEffect(() => {
    if (unitSelectLineIndex !== null) {
      window.requestAnimationFrame(() => unitDialogRef.current?.focus());
    }
  }, [unitSelectLineIndex]);

  // Central Store Location lookup
  const centralStoreId = useMemo(() => {
    return (
      locations.find((l) => l.code?.toUpperCase() === 'STORE' && l.is_active)?.id ||
      locations.find((l) => l.name?.toLowerCase().includes('central store') && l.is_active)?.id ||
      'a89335e9-01b4-4edd-bee5-a894053d798d'
    );
  }, [locations]);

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

  // Build consolidated parent groups with variants
  const enrichedGroups = useMemo(() => {
    const parents = new Map(groups.map(group => [group.id, group]));
    const catalogue = new Map<string, any>();
    for (const item of items) {
      if (item.is_active === false) continue;
      const parent = parents.get(item.group_id);
      const key = parent?.id || item.id;
      if (!catalogue.has(key)) catalogue.set(key, {
        ...(parent || { id: item.id, name: item.name, name_hi: item.name_hi,
          group_code: item.item_code, base_unit: item.unit, category_id: item.category_id,
          inventory_class: item.inventory_class }), variants: [],
      });
      catalogue.get(key).variants.push(item);
    }
    return Array.from(catalogue.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [groups, items]);



  // Filtered categories for Add Item modal
  const filteredCategories = useMemo(() => {
    if (!categorySearchQuery.trim()) return categories;
    const q = categorySearchQuery.toLowerCase().trim();
    return categories.filter((c) => {
      const en = (c.name || '').toLowerCase();
      const hi = (c.name_hi || '').toLowerCase();
      return en.includes(q) || hi.includes(q);
    });
  }, [categories, categorySearchQuery]);

  // Reset or initialize modal
  useEffect(() => {
    if (isOpen) {
      setErrorMessage(null);
    }
  }, [isOpen]);

  // Calculate invoice total
  const invoiceTotal = useMemo(() => {
    return lines.reduce((acc, l) => {
      if (l.line_total !== undefined && l.line_total !== null && l.line_total !== '') {
        return acc + Math.round((Number(l.line_total) || 0) * 100) / 100;
      }
      const q = Number(l.use_pack ? l.pack_quantity : l.quantity) || 0;
      const r = Number(l.use_pack ? l.pack_rate : l.rate) || 0;
      return acc + Math.round((q * r + Number.EPSILON) * 100) / 100;
    }, 0);
  }, [lines]);

  const payable = Math.round((invoiceTotal + Number(freight || 0) + Number(invoiceToEdit?.tax_amount || 0) - Number(invoiceToEdit?.discount_amount || 0)) * 100) / 100;
  useEffect(() => { setMatches([]); setAcknowledged(false); }, [selectedVendorId, purchaseDate, invoiceNumber, payable]);

  // Helper: Classify unit dimension strictly from canonical symbol (not localized)
  const getUnitDimension = (canonicalUnit?: string): 'mass' | 'volume' | 'count' => {
    const c = (canonicalUnit || '').toLowerCase().trim();
    if (['kg', 'g', 'mg', 'gram', 'kilogram'].includes(c)) return 'mass';
    if (['l', 'ml', 'liter', 'litre', 'milliliter'].includes(c)) return 'volume';
    return 'count';
  };

  // Helper: Find previous purchase memory for an item from history
  const selectionVersion = useRef(0);
  const applyVariantToLine = async (targetIndex: number | null, variantItem: any, parentGroup?: any) => {
    const version = ++selectionVersion.current;
    const { data } = await supabase.from('purchase_item_history')
      .select('pack_unit_snapshot,pack_rate,conversion_factor_snapshot,packaging_unit_id,rate,purchase_date')
      .eq('item_id', variantItem.id).order('purchase_date', { ascending: false })
      .order('posted_at', { ascending: false }).order('line_id').limit(1).maybeSingle();
    if (version !== selectionVersion.current) return;
    const prevMemory = data;
    const nextLines = [...lines];
    const vendorMemory = vendorPriceMemory[variantItem.id];

    // Determine canonical symbol and localized display symbol
    const canonicalUnit = (variantItem.unit?.symbol || 'kg').toLowerCase();
    const baseUnitDisplay =
      getLocalizedMasterSymbol(variantItem.unit, locale) ||
      variantItem.unit?.symbol ||
      (locale === 'hi' ? 'किग्रा' : 'kg');

    // Determine default packaging (includes newly created units in allPackagingUnits)
    const itemPkgs = allPackagingUnits.filter((p) => (p.inventory_item_id || p.item_id) === variantItem.id && p.is_active !== false);
    const defaultPkg = itemPkgs.find((p) => p.is_default) || itemPkgs[0];

    const varDisp = formatInventoryItemDisplay(variantItem, { locale });
    const grpName = parentGroup ? getLocalizedMasterName(parentGroup, locale) : varDisp.canonicalName;
    let newLine: PurchaseLineForm = {
      item_id: variantItem.id,
      item_name: varDisp.canonicalName || ((locale === 'hi' && variantItem.name_hi) ? variantItem.name_hi : variantItem.name),
      brand_name: varDisp.brandLabel || variantItem.brand_name || (locale === 'hi' ? 'सामान्य' : 'Generic'),
      group_name: grpName || varDisp.canonicalName,
      base_unit_canonical: canonicalUnit,
      base_unit_symbol: baseUnitDisplay,
      quantity: '',
      rate: '',
      pack_quantity: '',
      pack_rate: '',
    };

    // Priority 1: Use previous purchase history memory for packaging unit & size
    // (respecting active itemPkgs renames/updates and falling back if that unit was archived/deleted)
    if (prevMemory) {
      const activeMatchedPkg = prevMemory.packaging_unit_id
        ? itemPkgs.find((p) => p.id === prevMemory.packaging_unit_id)
        : null;

      if (prevMemory.packaging_unit_id && !activeMatchedPkg) {
        // Previously used packaging unit was archived/deleted; use current active default or base unit
        if (defaultPkg) {
          newLine.use_pack = true;
          newLine.packaging_unit_id = defaultPkg.id;
          newLine.pack_unit = defaultPkg.pack_unit_name || defaultPkg.packaging_name || `${defaultPkg.pack_size_in_base_units} ${baseUnitDisplay}`;
          newLine.conversion_factor = Number(defaultPkg.pack_size_in_base_units) || 1;
          newLine.previous_rate = defaultPkg.default_purchase_rate ? Number(defaultPkg.default_purchase_rate) : (vendorMemory ? vendorMemory.rate * newLine.conversion_factor : undefined);
          newLine.previous_date = vendorMemory?.date || prevMemory.purchase_date;
        } else {
          newLine.use_pack = false;
          newLine.conversion_factor = 1;
          newLine.previous_rate = vendorMemory ? vendorMemory.rate : prevMemory.rate;
          newLine.previous_date = prevMemory.purchase_date;
        }
      } else if (activeMatchedPkg) {
        const effFactor = Number(activeMatchedPkg.pack_size_in_base_units) || Number(prevMemory.conversion_factor_snapshot) || 1;
        newLine.use_pack = true;
        newLine.packaging_unit_id = activeMatchedPkg.id;
        newLine.pack_unit = activeMatchedPkg.pack_unit_name;
        newLine.conversion_factor = effFactor;
        newLine.previous_rate =
          Math.abs(effFactor - Number(prevMemory.conversion_factor_snapshot || 0)) <= 0.001
            ? (prevMemory.pack_rate || (vendorMemory ? vendorMemory.rate * effFactor : undefined))
            : (vendorMemory ? vendorMemory.rate * effFactor : undefined);
        newLine.previous_date = prevMemory.purchase_date;
      } else if (prevMemory.pack_unit_snapshot && prevMemory.conversion_factor_snapshot && prevMemory.conversion_factor_snapshot > 0) {
        newLine.use_pack = true;
        newLine.pack_unit = prevMemory.pack_unit_snapshot;
        newLine.conversion_factor = prevMemory.conversion_factor_snapshot;
        newLine.packaging_unit_id = null;
        newLine.previous_rate = prevMemory.pack_rate || (vendorMemory ? vendorMemory.rate * prevMemory.conversion_factor_snapshot : undefined);
        newLine.previous_date = prevMemory.purchase_date;
      } else {
        newLine.use_pack = false;
        newLine.conversion_factor = 1;
        newLine.previous_rate = prevMemory.rate || (vendorMemory ? vendorMemory.rate : undefined);
        newLine.previous_date = prevMemory.purchase_date;
      }
    } else if (defaultPkg) {
      // Priority 2: Use default item packaging unit
      newLine.use_pack = true;
      newLine.packaging_unit_id = defaultPkg.id;
      newLine.pack_unit = defaultPkg.pack_unit_name || defaultPkg.packaging_name || `${defaultPkg.pack_size_in_base_units} ${baseUnitDisplay}`;
      newLine.conversion_factor = Number(defaultPkg.pack_size_in_base_units) || 1;
      if (defaultPkg.default_purchase_rate) {
        newLine.previous_rate = Number(defaultPkg.default_purchase_rate);
      } else if (vendorMemory) {
        newLine.previous_rate = vendorMemory.rate * newLine.conversion_factor;
        newLine.previous_date = vendorMemory.date;
      }
    } else if (variantItem.secondary_unit_id && Number(variantItem.conversion_factor) > 0) {
      // Priority 3: Legacy secondary unit
      newLine.use_pack = true;
      newLine.conversion_factor = Number(variantItem.conversion_factor);
      newLine.pack_unit = variantItem.sec_unit?.symbol || 'Pack';
      if (vendorMemory) {
        newLine.previous_rate = vendorMemory.rate * newLine.conversion_factor;
        newLine.previous_date = vendorMemory.date;
      }
    } else {
      // Priority 4: Base unit
      newLine.use_pack = false;
      newLine.conversion_factor = 1;
      if (vendorMemory) {
        newLine.previous_rate = vendorMemory.rate;
        newLine.previous_date = vendorMemory.date;
      }
    }

    let landedIdx = targetIndex ?? 0;
    if (targetIndex !== null && targetIndex >= 0 && targetIndex < nextLines.length) {
      const existingLine = nextLines[targetIndex];
      if (existingLine.quantity) newLine.quantity = existingLine.quantity;
      if (existingLine.pack_quantity) newLine.pack_quantity = existingLine.pack_quantity;
      if (existingLine.rate) newLine.rate = existingLine.rate;
      if (existingLine.pack_rate) newLine.pack_rate = existingLine.pack_rate;
      if (existingLine.line_total) newLine.line_total = existingLine.line_total;
      nextLines[targetIndex] = newLine;
      landedIdx = targetIndex;
    } else {
      nextLines.push(newLine);
      landedIdx = nextLines.length - 1;
    }

    setLines(nextLines);
    setShowItemSearch(false);
    setBrandSelectGroup(null);
    focusVisibleField(`[data-purchase-qty="${landedIdx}"]`);

  };

  // Handler: Selecting a parent group from search
  const handleSelectParentGroup = (group: any) => {
    const variants = (group.variants || []).filter((v: any) => v.is_active !== false);

    // If exactly 1 variant, auto-select it immediately without extra tap
    if (variants.length <= 1) {
      const singleVariant = variants[0] || items.find((i) => i.id === group.id) || group;
      applyVariantToLine(activeLineIndex, singleVariant, group);
    } else {
      // Multiple variants: open "Select Brand" popup
      setBrandSelectGroup(group);
    }
  };

  // Handler: Save brand for an existing group
  const handleSaveNewBrand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBrandName.trim() || !brandSelectGroup) return;

    setBrandSaving(true);
    try {
      const cleanBrand = formatProperNoun(newBrandName);
      const group = brandSelectGroup;
      const existing = group.variants?.find((item: any) => item.brand_name?.trim().toLowerCase() === cleanBrand.toLowerCase());
      if (existing) {
        setShowAddBrandModal(false);
        await applyVariantToLine(activeLineIndex,existing,group);
        return;
      }
      const groupAliasList = [
        ...(aliasesMap[group.id] || []),
        ...(group.variants || []).flatMap((v: any) => aliasesMap[v.id] || []),
      ];
      if (groupAliasList.some((al) => al.trim().toLowerCase() === cleanBrand.toLowerCase())) {
        setErrorMessage(
          locale === 'hi'
            ? `"${cleanBrand}" पहले से एक उपनाम/पहचान शब्द के रूप में जुड़ा है; इसे नया ब्रांड नहीं बनाया जा सकता।`
            : `"${cleanBrand}" is already registered as an alias/variant spelling and cannot be added as a separate brand.`
        );
        setShowAddBrandModal(false);
        return;
      }
      const baseUnitId = group.base_unit_id || group.base_unit?.id || group.variants?.[0]?.unit_id;
      const categoryId = group.category_id || group.variants?.[0]?.category_id;
      const invClass = group.inventory_class || group.variants?.[0]?.inventory_class || 'Food Raw Material';
      const uniqueSuffix = `${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 1000)}`;
      const itemCode = `ITM-${cleanBrand.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'RAW'}-${uniqueSuffix}`;
      const itemName = group.name;
      const itemNameHi = group.name_hi || null;

      const { data: newItem, error: insErr } = await supabase
        .from('inventory_items')
        .insert({
          group_id: group.id,
          item_code: itemCode,
          name: itemName,
          name_hi: itemNameHi,
          brand_name: cleanBrand,
          variant_name: null,
          category_id: categoryId,
          inventory_class: invClass,
          unit_id: baseUnitId,
          current_stock: 0,
          current_weighted_average_cost: 0,
          is_costed: false,
          is_active: true,
        })
        .select(`
          id, item_code, name, name_hi, group_id, brand_name, variant_name, category_id, inventory_class, unit_id, secondary_unit_id, conversion_factor, is_active, current_stock, current_weighted_average_cost,
          unit:units!inventory_items_unit_id_fkey(id, symbol, symbol_hi, name, name_hi),
          sec_unit:units!inventory_items_secondary_unit_id_fkey(id, symbol, symbol_hi, name, name_hi)
        `)
        .single();

      if (insErr) throw insErr;

      // Seed Central Store stock record
      if (centralStoreId) {
        await supabase
          .from('item_location_stocks')
          .insert({
            item_id: newItem.id,
            location_id: centralStoreId,
            quantity: 0,
          })
          .select();
      }

      if (onNewItemCreated) {
        onNewItemCreated(newItem, group);
      }

      // Automatically select newly created brand variant
      applyVariantToLine(activeLineIndex, newItem, group);
      setShowAddBrandModal(false);
      setNewBrandName('');
    } catch (err: any) {
      console.error('Error creating new brand:', err);
      alert(t('purchases.discovery.brandError'));
    } finally {
      setBrandSaving(false);
    }
  };

  // Handler: Save completely new item with 3 fields (Item Name, Category, Unit)
  const handleSaveNewItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newItemName.trim() || !newItemCategoryId || !newItemUnitId) {
      alert(t('purchases.discovery.itemFields'));
      return;
    }

    setNewItemSaving(true);
    try {
      const cleanName = formatProperNoun(newItemName);

      // Check for existing item with identical name to prevent duplicate creation
      const existingItem = items.find(
        (it) => it.name.toLowerCase().trim() === cleanName.toLowerCase() ||
                (it.name_hi && it.name_hi.trim() === cleanName)
      );

      if (existingItem) {
        const existingGroup = groups.find((g) => g.id === existingItem.group_id) || {
          id: existingItem.group_id || existingItem.id,
          name: existingItem.name,
          name_hi: existingItem.name_hi,
          variants: [existingItem],
        };
        applyVariantToLine(activeLineIndex, existingItem, existingGroup);
        setShowNewItemModal(false);
        setNewItemName('');
        return;
      }

      const uniqueSuffix = `${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 1000)}`;
      const groupCode = `GRP-ITM-${uniqueSuffix}`;
      const itemCode = `ITM-${uniqueSuffix}`;

      const selectedCat = categories.find((c) => c.id === newItemCategoryId);
      const validClasses = ['Food Raw Material', 'Non-Food Consumable', 'Physical Asset', 'Uniform'];
      const invClass = selectedCat?.inventory_class && validClasses.includes(selectedCat.inventory_class)
        ? selectedCat.inventory_class
        : 'Non-Food Consumable';

      // 1. Create logical ingredient group
      const { data: newGroup, error: grpErr } = await supabase
        .from('logical_ingredient_groups')
        .insert({
          group_code: groupCode,
          name: cleanName,
          category_id: newItemCategoryId,
          base_unit_id: newItemUnitId,
          inventory_class: invClass,
          is_active: true,
        })
        .select(`
          id, group_code, name, name_hi, category_id, inventory_class, base_unit_id,
          base_unit:units!logical_ingredient_groups_base_unit_id_fkey(id, symbol, symbol_hi, name, name_hi)
        `)
        .single();

      if (grpErr) throw grpErr;

      // 2. Create inventory item (unbranded / generic)
      const { data: newItem, error: itmErr } = await supabase
        .from('inventory_items')
        .insert({
          group_id: newGroup.id,
          item_code: itemCode,
          name: cleanName,
          brand_name: 'Generic',
          variant_name: null,
          category_id: newItemCategoryId,
          unit_id: newItemUnitId,
          inventory_class: invClass,
          current_stock: 0,
          current_weighted_average_cost: 0,
          is_costed: false,
          is_active: true,
        })
        .select(`
          id, item_code, name, name_hi, group_id, brand_name, variant_name, category_id, inventory_class, unit_id, secondary_unit_id, conversion_factor, is_active, current_stock, current_weighted_average_cost,
          unit:units!inventory_items_unit_id_fkey(id, symbol, symbol_hi, name, name_hi),
          sec_unit:units!inventory_items_secondary_unit_id_fkey(id, symbol, symbol_hi, name, name_hi)
        `)
        .single();

      if (itmErr) throw itmErr;

      // 3. Central Store stock
      if (centralStoreId) {
        await supabase
          .from('item_location_stocks')
          .insert({
            item_id: newItem.id,
            location_id: centralStoreId,
            quantity: 0,
          });
      }

      if (onNewItemCreated) {
        onNewItemCreated(newItem, newGroup);
      }

      // 4. Auto-select created item without losing invoice state
      applyVariantToLine(activeLineIndex, newItem, newGroup);
      setShowNewItemModal(false);
      setNewItemName('');
    } catch (err: any) {
      console.error('Error creating new item:', err);
      alert(t('purchases.discovery.itemError'));
    } finally {
      setNewItemSaving(false);
    }
  };

  // Handler: Selecting any unified purchase unit (base / standard / packaging / legacy)
  const handleSelectResolvedUnit = (lineIdx: number, opt: ResolvedPurchaseUnit) => {
    const nextLines = [...lines];
    const line = nextLines[lineIdx];
    if (!line) return;

    if (opt.kind === 'base') {
      line.use_pack = false;
      line.is_custom_pack = false;
      line.packaging_unit_id = null;
      line.conversion_factor = 1;
      if (line.pack_quantity && !line.quantity) line.quantity = line.pack_quantity;
      if (line.pack_rate && !line.rate) line.rate = line.pack_rate;
    } else {
      line.use_pack = true;
      line.is_custom_pack = false;
      line.packaging_unit_id = opt.packagingUnitId || null;
      line.pack_unit = opt.kind === 'standard' ? opt.shortSymbol : opt.label;
      line.conversion_factor = opt.factorToBase;
      if (opt.defaultRate && opt.defaultRate > 0) {
        line.previous_rate = opt.defaultRate;
      }
      if (line.quantity && !line.pack_quantity) line.pack_quantity = line.quantity;
      if (line.rate && !line.pack_rate) line.pack_rate = line.rate;
    }

    setLines(nextLines);
    setPkgCreatorOpen(false);
    setUnitSelectLineIndex(null);
    focusVisibleField(`[data-purchase-rate="${lineIdx}"]`);
  };

  // Handler: Create & immediately persist direct or nested custom packaging unit
  const handleCreateAndUsePackaging = async (lineIdx: number) => {
    const line = lines[lineIdx];
    if (!line) return;
    const itemObj = items.find((it) => it.id === line.item_id);
    const baseCanon = itemObj?.unit?.symbol || line.base_unit_canonical || 'unit';

    const label = (pkgLabelPreset === 'CUSTOM' ? pkgCustomLabel : pkgLabelPreset).trim();
    if (!label) {
      alert(t('inventory.modal.packLabelRequired'));
      return;
    }

    const activeItemPacks = allPackagingUnits.filter(
      (p) => (p.inventory_item_id || p.item_id) === line.item_id && p.is_active !== false
    );

    let computedBaseFactor = 0;
    if (pkgMode === 'nested') {
      const parentPkg = activeItemPacks.find((p) => p.id === pkgParentId);
      const count = Number(pkgUnitsPerParent);
      if (!parentPkg || !Number.isFinite(count) || count <= 0) {
        alert(t('inventory.modal.packSizeRequired'));
        return;
      }
      computedBaseFactor = Number((Number(parentPkg.pack_size_in_base_units) * count).toFixed(6));
    } else {
      const num = Number(pkgDirectSize);
      if (!Number.isFinite(num) || num <= 0) {
        alert(t('inventory.modal.packSizeRequired'));
        return;
      }
      const stdF = getStandardConversionFactor(pkgDirectUnit, baseCanon);
      computedBaseFactor = stdF !== null ? Number((num * stdF).toFixed(6)) : num;
    }

    setPkgSaving(true);
    try {
      const payload: Record<string, any> = {
        inventory_item_id: line.item_id,
        brand_name: (line.brand_name || itemObj?.brand_name || 'Generic').trim(),
        pack_unit_name: label,
        vendor_id: selectedVendorId || null,
        is_default: false,
      };
      if (pkgMode === 'nested') {
        payload.parent_packaging_unit_id = pkgParentId;
        payload.units_per_parent = Number(pkgUnitsPerParent);
      } else {
        payload.pack_size_in_base_units = computedBaseFactor;
      }

      const res = await fetch('/api/inventory/packaging', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save purchase unit');

      const createdPkg = data.packaging;
      if (createdPkg) {
        setCreatedPackagings((prev) => [...prev, createdPkg]);
        onPackagingUpdated?.(createdPkg);
      }

      const nextLines = [...lines];
      const target = nextLines[lineIdx];
      target.use_pack = true;
      target.is_custom_pack = false;
      target.packaging_unit_id = createdPkg?.id || null;
      target.pack_unit = createdPkg?.pack_unit_name || label;
      target.conversion_factor = Number(createdPkg?.pack_size_in_base_units) || computedBaseFactor;
      if (target.quantity && !target.pack_quantity) target.pack_quantity = target.quantity;
      if (target.rate && !target.pack_rate) target.pack_rate = target.rate;

      setLines(nextLines);
      setPkgCreatorOpen(false);
      setPkgCustomLabel('');
      setPkgDirectSize('');
      setPkgUnitsPerParent('');
      setUnitSelectLineIndex(null);
    } catch (err: any) {
      alert(err.message || 'Failed to save purchase unit');
    } finally {
      setPkgSaving(false);
    }
  };

  // Handlers for Dual Rate / Total-Amount Entry
  const handleQuantityChange = (idx: number, val: string) => {
    const next = [...lines];
    const line = next[idx];
    if (line.use_pack) {
      line.pack_quantity = val;
    } else {
      line.quantity = val;
    }

    const q = parseFloat(val);
    const tot = parseFloat(String(line.line_total));
    const r = parseFloat(String(line.use_pack ? line.pack_rate : line.rate));

    if (!isNaN(q) && q > 0) {
      if (!isNaN(tot) && tot > 0) {
        const derivedRate = String(parseFloat((tot / q).toFixed(4)));
        if (line.use_pack) line.pack_rate = derivedRate;
        else line.rate = derivedRate;
      } else if (!isNaN(r) && r >= 0) {
        line.line_total = parseFloat((q * r).toFixed(2));
      }
    } else {
      if (!line.line_total) line.line_total = '';
    }
    setLines(next);
  };

  const handleRateChange = (idx: number, val: string) => {
    const next = [...lines];
    const line = next[idx];
    if (line.use_pack) {
      line.pack_rate = val;
    } else {
      line.rate = val;
    }

    const r = parseFloat(val);
    const q = parseFloat(String(line.use_pack ? line.pack_quantity : line.quantity));
    if (!isNaN(q) && q > 0 && !isNaN(r) && r >= 0) {
      line.line_total = parseFloat((q * r).toFixed(2));
    }
    setLines(next);
  };

  const handleTotalChange = (idx: number, val: string) => {
    const next = [...lines];
    const line = next[idx];
    line.line_total = val;

    const tot = parseFloat(val);
    const q = parseFloat(String(line.use_pack ? line.pack_quantity : line.quantity));
    if (!isNaN(tot) && tot >= 0 && !isNaN(q) && q > 0) {
      const derivedRate = String(parseFloat((tot / q).toFixed(4)));
      if (line.use_pack) {
        line.pack_rate = derivedRate;
      } else {
        line.rate = derivedRate;
      }
    }
    setLines(next);
  };

  const handleOpenBrandSelector = (lineIdx: number) => {
    const line = lines[lineIdx];
    if (!line) return;
    setActiveLineIndex(lineIdx);
    const itm = items.find((i) => i.id === line.item_id);
    const gId = itm?.group_id || line.item_id;
    const grp = enrichedGroups.find((g) => g.id === gId) || {
      id: gId,
      name: line.group_name || line.item_name,
      variants: items.filter((i) => (i.group_id && i.group_id === gId) || i.id === line.item_id),
    };
    setBrandSelectGroup(grp);
  };

  // Handler: Post / Save Purchase
  const handleSubmitPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedVendorId) {
      alert(t('purchases.bills.errSelectVendor'));
      return;
    }

    if (!purchaseDate) {
      alert(t('purchases.bills.purchaseDate'));
      return;
    }

    if (lines.length === 0) {
      alert(t('purchases.bills.emptyItemsNotice'));
      return;
    }

    // Verify all lines have quantity and rate > 0
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const q = line.use_pack ? Number(line.pack_quantity) : Number(line.quantity);
      const r = line.use_pack ? Number(line.pack_rate) : Number(line.rate);
      if (!line.item_id) {
        alert(t('purchases.discovery.lineItem', { row: i + 1 }));
        return;
      }
      if (isNaN(q) || q <= 0) {
        alert(t('purchases.discovery.lineQuantity', { row: i + 1, item: line.item_name }));
        return;
      }
      if (isNaN(r) || r < 0) {
        alert(t('purchases.discovery.lineRate', { row: i + 1, item: line.item_name }));
        return;
      }
    }

    setSaving(true);
    setErrorMessage(null);

    try {
      {
        // 1. Check if any new custom packaging units need to be persisted
        for (const line of lines) {
          if (line.use_pack && line.is_custom_pack && !line.packaging_unit_id) {
            const conv = Number(line.conversion_factor) || 1;
            const brandSnapshot = line.brand_name?.trim() || null;
            const packUnitSnapshot = line.pack_unit?.trim() || 'Pack';
            if (brandSnapshot && packUnitSnapshot && conv > 0) {
              try {
                const pkgRes = await fetch('/api/inventory/packaging', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    inventory_item_id: line.item_id,
                    brand_name: brandSnapshot,
                    pack_unit_name: packUnitSnapshot,
                    pack_size_in_base_units: conv,
                    vendor_id: selectedVendorId || null,
                    is_default: false,
                  }),
                });
                if (pkgRes.ok) {
                  const pkgJson = await pkgRes.json();
                  if (pkgJson.packaging?.id) line.packaging_unit_id = pkgJson.packaging.id;
                }
              } catch (pErr) {
                console.warn('Could not persist packaging definition:', pErr);
              }
            }
          }
        }

        // 2. Format payload lines (preserving exact entered order)
        const payloadLines = lines.map((line, idx) => {
          let baseQty: number;
          let baseRate: number;
          let packQty: number | null = null;
          let packRate: number | null = null;
          let convFactorSnapshot: number | null = null;
          let packUnitSnapshot: string | null = null;

          const q = Number(line.use_pack ? line.pack_quantity : line.quantity) || 0;
          const r = Number(line.use_pack ? line.pack_rate : line.rate) || 0;
          const lineTotal = line.line_total !== undefined && line.line_total !== null && line.line_total !== ''
            ? Number(line.line_total)
            : q * r;

          if (line.use_pack) {
            const conv = Number(line.conversion_factor) || 1;
            packQty = q;
            packRate = r;
            baseQty = q * conv;
            baseRate = baseQty > 0 ? lineTotal / baseQty : (conv > 0 ? r / conv : r);
            convFactorSnapshot = conv;
            packUnitSnapshot = line.pack_unit?.trim() || 'Pack';
          } else {
            baseQty = q;
            baseRate = baseQty > 0 ? lineTotal / baseQty : r;
          }

          return {
            unit_id: items.find(item => item.id === line.item_id)?.unit_id,
            source_request_line_id: line.source_request_line_id,
            line_id: line.line_id || undefined,
            item_id: line.item_id,
            quantity: baseQty,
            rate: baseRate,
            total_amount: Math.round((lineTotal + Number.EPSILON) * 100) / 100,
            packaging_unit_id: line.packaging_unit_id || null,
            brand_name_snapshot: line.brand_name?.trim() || null,
            pack_unit_snapshot: packUnitSnapshot,
            pack_quantity: packQty,
            pack_rate: packRate,
            conversion_factor_snapshot: convFactorSnapshot,
            sort_order: idx,
          };
        });

        const res = await fetch('/api/finance/purchases/save', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: invoiceToEdit?.id || draftId.current, create: !isEdit, vendor_id: selectedVendorId,
            date: purchaseDate, reference: invoiceNumber.trim(), notes: notes.trim(), lines: payloadLines,
            conveyance: Number(freight || 0), acknowledged: acknowledged ? matches.map(m => m.id) : [] }),
        });
        const result = await res.json();
        if (!res.ok) throw new Error(result.error || t('purchases.discovery.saveError'));
        if (result.duplicates) {
          setMatches(previous => Array.from(new Map([...previous,...result.duplicates].map(bill => [bill.id,bill])).values()));
          setAcknowledged(false);
          return;
        }
        if (!isEdit && !isRequestConversion) {
          skipDraftFlushRef.current = true;
          clearPurchaseDraft(currentUserId);
          setDraftRestoredAt(null);
          setDraftLastSavedAt(null);
        }
        onPurchaseSaved(result.purchase_number);
      }
      // Clean reset after successful purchase
      setInvoiceNumber('');
      setLines([]);
      setFreight('');
      setNotes('');
      setSelectedVendorId('');
      setPurchaseDate(businessDate || getTodayBusinessDate());
      onClose();
    } catch (err: any) {
      console.error('Error posting purchase:', err);
      setErrorMessage(err.message || t('purchases.discovery.saveError'));
    } finally {
      setSaving(false);
    }
  };

  const selectedVendor = vendors.find((v) => v.vendor_id === selectedVendorId);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2 sm:p-4 backdrop-blur-xs"
      onKeyDown={(e) => {
        if (e.altKey && e.key.toLowerCase() === 'n') {
          e.preventDefault();
          setActiveLineIndex(lines.length);
          setShowItemSearch(true);
        }
      }}
    >
      <div className="bg-white rounded-xl max-w-3xl w-full shadow-2xl border border-stone-200 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-4 py-3 border-b border-stone-200 flex items-center justify-between gap-2 bg-stone-50 shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <div className="p-1.5 bg-amber-100 text-amber-800 rounded-lg shrink-0">
              <ShoppingBag className="h-4 w-4" />
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm sm:text-base font-bold text-stone-900">
                {isEdit
                  ? t('purchases.bills.editTitle', { number: invoiceToEdit?.purchase_number })
                  : t('purchases.bills.newPurchaseInvoice')}
              </h2>
              {!isEdit && !isRequestConversion && (draftRestoredAt || draftLastSavedAt) && hasMeaningfulDraftContent({ selectedVendorId, invoiceNumber, freight, notes, lines }) && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100/90 border border-amber-300 text-[11px] font-medium text-amber-900">
                  <span>
                    {draftRestoredAt
                      ? t('purchases.bills.draftRestoredPill', {
                          time: formatDraftRelativeTime(draftLastSavedAt || draftRestoredAt, locale),
                        })
                      : t('purchases.bills.draftAutosavedPill', {
                          time: formatDraftRelativeTime(draftLastSavedAt, locale),
                        })}
                  </span>
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onRefreshMasterData && (
              <button
                type="button"
                onClick={handleRefreshMasterData}
                title={t('purchases.bills.refreshItemsUnits')}
                className="p-1.5 rounded-md text-stone-500 hover:text-amber-800 hover:bg-amber-50 transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            )}
            {!isEdit && !isRequestConversion && hasMeaningfulDraftContent({ selectedVendorId, invoiceNumber, freight, notes, lines }) && (
              <button
                type="button"
                onClick={handleDiscardDraft}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 text-[11px] font-semibold transition-colors"
              >
                <RotateCcw className="h-3 w-3" />
                <span>{t('purchases.bills.discardDraft')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleSafeClose}
              className="p-1 rounded-md text-stone-400 hover:text-stone-700 hover:bg-stone-200/60 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Content + Sticky Footer */}
        <form onSubmit={handleSubmitPurchase} className="flex-1 flex flex-col min-h-0">
          <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-3.5 text-xs">
          {errorMessage && (
            <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-lg text-rose-800 flex items-center gap-2 text-xs">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Top Row: Vendor, Purchase Date & Bill No. */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold text-stone-700">
                  {t('purchases.bills.vendor')} <span className="text-rose-500">*</span>
                </label>
                <button
                  type="button"
                  onClick={onOpenQuickVendor}
                  className="text-[11px] text-amber-700 hover:text-amber-900 font-semibold hover:underline flex items-center gap-0.5"
                >
                  <Plus className="h-3 w-3" /> {t('purchases.bills.quickAddVendor')}
                </button>
              </div>
              <select
                value={selectedVendorId}
                onChange={(e) => setSelectedVendorId(e.target.value)}
                required
                className="w-full rounded-md border border-stone-300 p-2 text-stone-900 text-xs focus:outline-none focus:border-amber-500 bg-white"
              >
                <option value="">{t('purchases.bills.selectVendor')}</option>
                {vendors
                  .filter((v) => v.is_active !== false)
                  .map((v) => (
                    <option key={v.vendor_id} value={v.vendor_id}>
                      {v.vendor_name} {v.contact_person && v.contact_person !== v.vendor_name ? `(${v.contact_person})` : ''}
                    </option>
                  ))}
              </select>
            </div>

            <div className="grid grid-cols-2 sm:col-span-2 gap-2.5">
              <div>
                <label className="block font-semibold text-stone-700 mb-1">
                  {t('purchases.bills.purchaseDate')} <span className="text-rose-500">*</span>
                </label>
                <DatePicker
                  required
                  value={purchaseDate}
                  onChange={(val) => setPurchaseDate(val)}
                  clearable={false}
                  className="w-full"
                  triggerClassName="w-full rounded-md border border-stone-300 p-0.5 text-stone-900 text-xs bg-white"
                />
              </div>

              <div>
                <label className="block font-semibold text-stone-700 mb-1">
                  {t('purchases.bills.invoiceNo')}
                </label>
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  placeholder="e.g. 1042"
                  className="w-full rounded-md border border-stone-300 p-2 text-stone-900 text-xs focus:outline-none focus:border-amber-500 bg-white"
                />
              </div>
            </div>
          </div>

          {/* Items Section Header */}
          <div className="border-t border-stone-200 pt-3">
            <div className="flex items-center justify-between mb-2">
              <label className="font-bold text-stone-900 text-sm">
                {t('purchases.bills.items')} ({lines.length})
              </label>
              <Button
                type="button"
                variant="amber"
                size="sm"
                data-purchase-add-item="true"
                onClick={() => {
                  setActiveLineIndex(lines.length);

                  setShowItemSearch(true);
                }}
                className="gap-1 text-xs shadow-xs"
              >
                <Plus className="h-3.5 w-3.5" /> {t('purchases.bills.addItem')}
              </Button>
            </div>

            {/* Empty state prompt */}
            {lines.length === 0 ? (
              <div
                onClick={() => {
                  setActiveLineIndex(0);

                  setShowItemSearch(true);
                }}
                className="border-2 border-dashed border-stone-200 rounded-lg p-6 text-center text-stone-500 cursor-pointer hover:border-amber-400 hover:bg-amber-50/20 transition-colors"
              >
                <Package className="h-8 w-8 mx-auto text-stone-300 mb-1" />
                <p className="font-medium text-xs text-stone-700">{t('purchases.bills.emptyItemsNotice')}</p>
              </div>
            ) : (
              <>
                {/* 1. Desktop 5-Column Table View (Screen >= 640px) */}
                <div className="hidden sm:block border border-stone-200 rounded-lg overflow-hidden bg-white">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-stone-50 border-b border-stone-200 text-stone-600 font-semibold">
                      <tr>
                        <th className="py-2.5 px-3">{t('purchases.bills.particulars')}</th>
                        <th className="py-2.5 px-3 w-28">{t('purchases.bills.qty')}</th>
                        <th className="py-2.5 px-3 w-32">{t('purchases.bills.unit')}</th>
                        <th className="py-2.5 px-3 w-28">{t('purchases.bills.rate')}</th>
                        <th className="py-2.5 px-3 w-32">{t('purchases.bills.lineTotal')}</th>
                        <th className="py-2.5 px-2 w-10 text-center"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {lines.map((line, idx) => {
                        const q = Number(line.use_pack ? line.pack_quantity : line.quantity) || 0;
                        const r = Number(line.use_pack ? line.pack_rate : line.rate) || 0;
                        const conv = Number(line.conversion_factor) || 1;
                        const baseQty = line.use_pack ? q * conv : q;
                        const lineTotal = line.line_total !== undefined && line.line_total !== null && line.line_total !== ''
                          ? Number(line.line_total)
                          : q * r;
                        const baseRate = baseQty > 0 ? lineTotal / baseQty : (line.use_pack && conv > 0 ? r / conv : r);

                        return (
                          <tr key={idx} className="hover:bg-amber-50/20 transition-colors">
                            {/* Particulars (Item & Brand) with tappable brand chip */}
                            <td className="py-2 px-3 align-middle">
                              <div className="flex items-center gap-1.5 truncate">
                                <span className="font-bold text-stone-900 truncate">
                                  {line.group_name || line.item_name}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleOpenBrandSelector(idx)}
                                  className="px-2 py-0.5 rounded bg-amber-100 hover:bg-amber-200 text-amber-800 text-[10px] font-semibold shrink-0 flex items-center gap-1 transition-colors cursor-pointer border border-amber-300"
                                  title={t('purchases.bills.selectBrand')}
                                >
                                  <span>{!line.brand_name || line.brand_name === 'Generic' ? t('purchases.discovery.generic') : line.brand_name}</span>
                                  <ChevronDown className="h-2.5 w-2.5 text-amber-700" />
                                </button>
                              </div>
                              {/* Subline helper */}
                              {((line.use_pack && q > 0) || line.previous_rate) && (
                                <div className="text-[10px] text-stone-500 pt-0.5 flex items-center gap-2">
                                  {line.use_pack && q > 0 && (
                                    <span className="font-mono text-amber-900">
                                      ↳ {q} {line.pack_unit} = <strong>{formatSmartQty(baseQty, line.base_unit_canonical || line.base_unit_symbol, locale, line.base_unit_symbol)}</strong> @ {formatSmartRate(baseRate, line.base_unit_canonical || line.base_unit_symbol, locale, { forQty: baseQty, unitSymbolHi: line.base_unit_symbol })}
                                    </span>
                                  )}
                                  {line.previous_rate && (
                                    <span className="text-stone-400">
                                      Last: {formatINR(line.previous_rate)}/{line.use_pack ? line.pack_unit : line.base_unit_symbol} {line.previous_date ? `(${line.previous_date})` : ''}
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>

                            {/* Quantity Input */}
                            <td className="py-2 px-3 align-middle">
                              <input
                                type="text"
                                inputMode="decimal"
                                data-purchase-qty={idx}
                                value={line.use_pack ? (line.pack_quantity ?? '') : (line.quantity ?? '')}
                                onChange={(e) => handleQuantityChange(idx, e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    focusVisibleField(`[data-purchase-rate="${idx}"]`);
                                  }
                                }}
                                placeholder={t('purchases.bills.enterQty')}
                                className="w-full rounded border border-stone-300 p-1.5 text-stone-900 text-xs font-semibold focus:outline-none focus:border-amber-500 bg-white"
                              />
                            </td>

                            {/* Unit Selector Button */}
                            <td className="py-2 px-3 align-middle">
                              <button
                                type="button"
                                data-purchase-unit={idx}
                                onClick={() => setUnitSelectLineIndex(idx)}
                                className="w-full px-2 py-1.5 rounded border border-amber-300 bg-amber-50/70 text-amber-900 text-xs font-semibold hover:bg-amber-100 flex items-center justify-between transition-colors"
                              >
                                <span className="truncate">{line.use_pack ? line.pack_unit : line.base_unit_symbol}</span>
                                <ChevronDown className="h-3 w-3 text-amber-700 shrink-0 ml-1" />
                              </button>
                            </td>

                            {/* Rate Input */}
                            <td className="py-2 px-3 align-middle">
                              <input
                                type="text"
                                inputMode="decimal"
                                data-purchase-rate={idx}
                                value={line.use_pack ? (line.pack_rate ?? '') : (line.rate ?? '')}
                                onChange={(e) => handleRateChange(idx, e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    focusVisibleField(`[data-purchase-amount="${idx}"]`);
                                  }
                                }}
                                placeholder={t('purchases.bills.enterRate')}
                                className="w-full rounded border border-stone-300 p-1.5 text-stone-900 text-xs font-semibold focus:outline-none focus:border-amber-500 bg-white"
                              />
                            </td>

                            {/* Line Amount Input (Editable!) */}
                            <td className="py-2 px-3 align-middle">
                              <input
                                type="text"
                                inputMode="decimal"
                                data-purchase-amount={idx}
                                value={line.line_total ?? ''}
                                onChange={(e) => handleTotalChange(idx, e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    focusVisibleField('[data-purchase-add-item]');
                                  }
                                }}
                                placeholder="0.00"
                                className="w-full rounded border border-amber-300 bg-amber-50/30 p-1.5 text-stone-900 text-xs font-bold text-right focus:outline-none focus:border-amber-500"
                              />
                            </td>

                            {/* Delete Action */}
                            <td className="py-2 px-2 align-middle text-center">
                              <button
                                type="button"
                                onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                                className="text-stone-400 hover:text-rose-600 p-1 rounded transition-colors"
                                title={t('purchases.bills.delete')}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* 2. Mobile 2x2 Grid View (Screen < 640px) */}
                <div className="block sm:hidden divide-y divide-stone-200 border border-stone-200 rounded-lg bg-stone-50/40 overflow-hidden">
                  {lines.map((line, idx) => {
                    const q = Number(line.use_pack ? line.pack_quantity : line.quantity) || 0;
                    const r = Number(line.use_pack ? line.pack_rate : line.rate) || 0;
                    const conv = Number(line.conversion_factor) || 1;
                    const baseQty = line.use_pack ? q * conv : q;
                    const lineTotal = line.line_total !== undefined && line.line_total !== null && line.line_total !== ''
                      ? Number(line.line_total)
                      : q * r;
                    const baseRate = baseQty > 0 ? lineTotal / baseQty : (line.use_pack && conv > 0 ? r / conv : r);

                    return (
                      <div key={idx} className="p-3 space-y-2 bg-white">
                        {/* Row 1: Item Name + Brand chip + Delete button */}
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 truncate flex-1 min-w-0">
                            <span className="font-bold text-stone-900 text-xs truncate">
                              {line.group_name || line.item_name}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleOpenBrandSelector(idx)}
                              className="px-2 py-0.5 rounded bg-amber-100 hover:bg-amber-200 text-amber-800 text-[10px] font-semibold shrink-0 flex items-center gap-1 transition-colors cursor-pointer border border-amber-300"
                            >
                              <span>{!line.brand_name || line.brand_name === 'Generic' ? t('purchases.discovery.generic') : line.brand_name}</span>
                              <ChevronDown className="h-2.5 w-2.5 text-amber-700" />
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                            className="text-stone-400 hover:text-rose-600 p-1 rounded transition-colors shrink-0"
                            title={t('purchases.bills.delete')}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        {/* Row 2: 2x2 grid (Qty + Unit; Rate + Total) */}
                        <div className="grid grid-cols-2 gap-2 pt-0.5">
                          <div>
                            <label className="text-[10px] font-semibold text-stone-500 mb-0.5 block">
                              {t('purchases.bills.qty')}
                            </label>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={line.use_pack ? (line.pack_quantity ?? '') : (line.quantity ?? '')}
                              onChange={(e) => handleQuantityChange(idx, e.target.value)}
                              placeholder="0"
                              className="w-full rounded border border-stone-300 p-1.5 text-stone-900 text-xs font-semibold focus:outline-none focus:border-amber-500 bg-white"
                            />
                          </div>

                          <div>
                            <label className="text-[10px] font-semibold text-stone-500 mb-0.5 block">
                              {t('purchases.bills.unit')}
                            </label>
                            <button
                              type="button"
                              onClick={() => setUnitSelectLineIndex(idx)}
                              className="w-full px-2 py-1.5 rounded border border-amber-300 bg-amber-50/70 text-amber-900 text-xs font-semibold hover:bg-amber-100 flex items-center justify-between transition-colors"
                            >
                              <span className="truncate">{line.use_pack ? line.pack_unit : line.base_unit_symbol}</span>
                              <ChevronDown className="h-3 w-3 text-amber-700 shrink-0 ml-1" />
                            </button>
                          </div>

                          <div>
                            <label className="text-[10px] font-semibold text-stone-500 mb-0.5 block">
                              {t('purchases.bills.rate')} (₹)
                            </label>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={line.use_pack ? (line.pack_rate ?? '') : (line.rate ?? '')}
                              onChange={(e) => handleRateChange(idx, e.target.value)}
                              placeholder="0.00"
                              className="w-full rounded border border-stone-300 p-1.5 text-stone-900 text-xs font-semibold focus:outline-none focus:border-amber-500 bg-white"
                            />
                          </div>

                          <div>
                            <label className="text-[10px] font-semibold text-stone-500 mb-0.5 block">
                              {t('purchases.bills.amount')} (₹)
                            </label>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={line.line_total ?? ''}
                              onChange={(e) => handleTotalChange(idx, e.target.value)}
                              placeholder="0.00"
                              className="w-full rounded border border-amber-300 bg-amber-50/30 p-1.5 text-stone-900 text-xs font-bold text-right focus:outline-none focus:border-amber-500"
                            />
                          </div>
                        </div>

                        {/* Row 3: Subline helper (hidden if qty <= 0 and no previous rate) */}
                        {((line.use_pack && q > 0) || line.previous_rate) && (
                          <div className="flex items-center justify-between text-[10px] text-stone-500 pt-1 border-t border-stone-100">
                            {line.use_pack && q > 0 ? (
                              <span className="font-mono text-amber-900 truncate">
                                ↳ {q} {line.pack_unit} = <strong>{formatSmartQty(baseQty, line.base_unit_canonical || line.base_unit_symbol, locale, line.base_unit_symbol)}</strong> @ {formatSmartRate(baseRate, line.base_unit_canonical || line.base_unit_symbol, locale, { forQty: baseQty, unitSymbolHi: line.base_unit_symbol })}
                              </span>
                            ) : <span />}
                            {line.previous_rate && (
                              <span className="text-stone-400 shrink-0 ml-2">
                                Last: {formatINR(line.previous_rate)}/{line.use_pack ? line.pack_unit : line.base_unit_symbol}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Mobile + Add Item button below the items list */}
                  <div className="p-2.5 bg-stone-50 border-t border-stone-200">
                    <Button
                      type="button"
                      variant="amber"
                      size="sm"
                      onClick={() => {
                        setActiveLineIndex(lines.length);

                        setShowItemSearch(true);
                      }}
                      className="w-full justify-center gap-1.5 text-xs font-bold py-2 shadow-xs"
                    >
                      <Plus className="h-3.5 w-3.5" /> {t('purchases.bills.addItem')}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="flex flex-wrap gap-4 items-end justify-end border-t border-stone-200 pt-3">
            <span>{t('purchases.discovery.subtotal')} <strong>{formatINR(invoiceTotal)}</strong></span>
            <label>{t('purchases.discovery.freight')} <input type="number" min="0" step="0.01" value={freight}
              onChange={e => setFreight(e.target.value)} placeholder="0" className="w-24 rounded border p-1.5 text-right" /></label>
          </div>
          {matches.length > 0 && <aside className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3" role="alert">
            <strong>{t('purchases.discovery.duplicate')}</strong>
            {matches.map(inv => <details key={inv.id}><summary>{inv.purchase_number} · {inv.purchase_date} · {formatINR(inv.net_amount)}</summary>
              <PurchaseDetails invoice={inv} /></details>)}
            <label className="flex items-center gap-2"><input type="checkbox" checked={acknowledged} onChange={e => setAcknowledged(e.target.checked)} />{t('purchases.discovery.proceed')}</label>
          </aside>}
          </div>

          {/* Sticky Action Bar (Pinned at bottom: + Add Item always accessible on desktop + Total + Save) */}
          <div className="shrink-0 border-t border-stone-200 bg-white px-3 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 shadow-[0_-4px_12px_rgba(0,0,0,0.04)]">
            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setActiveLineIndex(lines.length);
                  setShowItemSearch(true);
                }}
                className="hidden sm:inline-flex items-center gap-1 border-amber-300 bg-amber-50/70 text-amber-900 hover:bg-amber-100 font-bold text-xs"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t('purchases.bills.addItem')}</span>
              </Button>
              <div>
                <span className="text-[11px] text-stone-500 block leading-tight">{t('purchases.bills.invoiceTotal')}</span>
                <span className="text-base sm:text-xl font-extrabold text-amber-700 leading-tight">
                  {formatINR(payable)}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={handleSafeClose} disabled={saving}>
                {t('purchases.bills.cancel')}
              </Button>
              <Button type="submit" variant="amber" size="sm" disabled={saving || lines.length === 0 || (matches.length > 0 && !acknowledged)} className="font-bold">
                {saving
                  ? (isEdit ? t('purchases.bills.updating') : t('purchases.bills.saving'))
                  : (isEdit ? t('purchases.bills.updatePurchase') : t('purchases.bills.postPurchase'))}
              </Button>
            </div>
          </div>
        </form>
      </div>

      {/* ======================================================== */}
      {/* 1. Item Search Submodal (Displays parent products once)  */}
      {/* ======================================================== */}
      {showItemSearch && (
        <InventoryItemPicker groups={enrichedGroups} aliases={aliasesMap}
          onClose={() => setShowItemSearch(false)} onSelect={handleSelectParentGroup}
          emptyAction={searchQuery => (
                  <Button
                    type="button"
                    variant="amber"
                    size="sm"
                    onClick={() => {
                      setNewItemName(searchQuery.trim());
                      setNewItemCategoryId(categories[0]?.id || '');
                      setCategorySearchQuery('');
                      setNewItemUnitId(units.find((u) => u.symbol === 'kg')?.id || units[0]?.id || '');
                      setShowNewItemModal(true);
                      setShowItemSearch(false);
                    }}
                    className="w-full text-xs font-bold gap-1"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {t('purchases.bills.addNewItemOption', { name: searchQuery.trim() })}
                  </Button>
          )} />
      )}

      {/* ======================================================== */}
      {/* 2. Brand Selector Bottom Sheet / Popup                   */}
      {/* ======================================================== */}
      {brandSelectGroup && (
        <div
          ref={brandDialogRef}
          tabIndex={-1}
          onKeyDown={(e) => {
            const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-brand-option="true"]'));
            if (buttons.length === 0) return;
            const currentIdx = buttons.findIndex((b) => b === document.activeElement);
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              const next = buttons[(currentIdx + 1) % buttons.length];
              next?.focus();
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              const prev = buttons[(currentIdx - 1 + buttons.length) % buttons.length];
              prev?.focus();
            } else if (e.key === 'Enter' && currentIdx === -1) {
              e.preventDefault();
              buttons[0]?.click();
            }
          }}
          className="fixed inset-0 z-70 flex items-center justify-center bg-black/50 p-4 focus:outline-none"
        >
          <div className="bg-white rounded-xl max-w-sm w-full p-4 space-y-3 shadow-2xl border border-stone-200">
            <div className="flex items-center justify-between border-b pb-2">
              <div>
                <h3 className="text-sm font-bold text-stone-900">{t('purchases.bills.selectBrand')}</h3>
                <p className="text-[11px] text-stone-500">{getLocalizedMasterName(brandSelectGroup, locale)}</p>
              </div>
              <button
                type="button"
                onClick={() => setBrandSelectGroup(null)}
                className="text-stone-400 hover:text-stone-700"
              >
                ✕
              </button>
            </div>

            <div className="space-y-1.5 max-h-60 overflow-y-auto">
              {(brandSelectGroup.variants || []).map((v: any) => {
                const vDisp = formatInventoryItemDisplay(v, { locale, includeGenericBrand: true });
                return (
                <button
                  key={v.id}
                  type="button"
                  data-brand-option="true"
                  onClick={() => applyVariantToLine(activeLineIndex, v, brandSelectGroup)}
                  className="w-full p-2.5 text-left text-xs font-semibold text-stone-800 bg-stone-50 hover:bg-amber-100/70 hover:text-amber-900 focus:bg-amber-100/90 focus:outline-none focus:ring-2 focus:ring-amber-500 rounded-lg border border-stone-200 transition-colors flex items-center justify-between"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="truncate">{vDisp.canonicalName || getLocalizedMasterName(v,locale)}</span>
                    {vDisp.brandLabel && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 shrink-0">{vDisp.brandLabel}</span>}
                  </div>
                  <span className="text-[10px] font-mono text-stone-400 shrink-0">{v.item_code}</span>
                </button>
                );
              })}

              {/* + Add New Brand Option */}
              <button
                type="button"
                data-brand-option="true"
                onClick={() => {
                  setNewBrandName('');
                  setShowAddBrandModal(true);
                }}
                className="w-full p-2.5 text-left text-xs font-bold text-amber-700 bg-amber-50 hover:bg-amber-100 focus:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-amber-500 rounded-lg border border-amber-200 flex items-center gap-1.5 transition-colors"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t('purchases.bills.addNewBrand')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add New Brand Modal */}
      {showAddBrandModal && (
        <div className="fixed inset-0 z-80 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-white rounded-xl max-w-xs w-full p-4 space-y-3 shadow-2xl border border-stone-200 text-xs">
            <h3 className="font-bold text-stone-900 text-sm">{t('purchases.bills.brandNamePrompt')}</h3>
            <form onSubmit={handleSaveNewBrand} className="space-y-3">
              <input
                type="text"
                autoFocus
                required
                value={newBrandName}
                onChange={(e) => setNewBrandName(e.target.value)}
                placeholder={t('purchases.discovery.brandExample')}
                className="w-full rounded border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
              />
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowAddBrandModal(false)}
                >
                  {t('purchases.bills.cancel')}
                </Button>
                <Button type="submit" variant="amber" size="sm" disabled={brandSaving}>
                  {brandSaving ? t('purchases.bills.saving') : t('purchases.bills.saveBrand')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* 3. Add New Item Submodal (Searchable Category Dropdown)   */}
      {/* ======================================================== */}
      {showNewItemModal && (
        <div className="fixed inset-0 z-70 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl max-w-sm w-full p-4 space-y-3 shadow-2xl border border-stone-200 text-xs">
            <div className="flex items-center justify-between border-b pb-2">
              <h3 className="font-bold text-stone-900 text-sm">{t('purchases.bills.newItemTitle')}</h3>
              <button
                type="button"
                onClick={() => setShowNewItemModal(false)}
                className="text-stone-400 hover:text-stone-700"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveNewItem} className="space-y-3">
              {/* Field 1: Item Name */}
              <div>
                <label className="block font-semibold text-stone-700 mb-1">
                  {t('purchases.bills.itemName')} <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                  className="w-full rounded border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500"
                />
              </div>

              {/* Field 2: Searchable Category Dropdown */}
              <div>
                <label className="block font-semibold text-stone-700 mb-1">
                  {t('purchases.bills.category')} <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <div
                    onClick={() => setIsCategoryPickerOpen(!isCategoryPickerOpen)}
                    className="w-full rounded border border-stone-300 p-2 text-stone-900 flex items-center justify-between cursor-pointer bg-white"
                  >
                    <span className="truncate">
                      {categories.find((c) => c.id === newItemCategoryId)
                        ? getLocalizedMasterName(categories.find((c) => c.id === newItemCategoryId), locale) || categories.find((c) => c.id === newItemCategoryId)?.name
                        : t('purchases.bills.selectCategory')}
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 text-stone-500 shrink-0" />
                  </div>

                  {isCategoryPickerOpen && (
                    <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-stone-200 rounded-lg shadow-xl z-80 p-2 space-y-1.5 max-h-52 flex flex-col">
                      <div className="flex items-center gap-1 border-b pb-1.5 px-1">
                        <Search className="h-3.5 w-3.5 text-stone-400 shrink-0" />
                        <input
                          type="text"
                          value={categorySearchQuery}
                          onChange={(e) => setCategorySearchQuery(e.target.value)}
                          placeholder={t('purchases.discovery.searchCategories')}
                          className="w-full text-xs text-stone-900 focus:outline-none"
                          autoFocus
                        />
                      </div>
                      <div className="overflow-y-auto space-y-0.5 flex-1">
                        {filteredCategories.length === 0 ? (
                          <p className="text-[11px] text-stone-400 p-2 text-center">{t('purchases.discovery.noCategories')}</p>
                        ) : (
                          filteredCategories.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => {
                                setNewItemCategoryId(c.id);
                                setIsCategoryPickerOpen(false);
                                setCategorySearchQuery('');
                              }}
                              className={`w-full text-left px-2 py-1.5 rounded text-xs flex items-center justify-between ${
                                newItemCategoryId === c.id ? 'bg-amber-100 text-amber-900 font-bold' : 'hover:bg-stone-50 text-stone-800'
                              }`}
                            >
                              <span>{getLocalizedMasterName(c, locale) || c.name}</span>
                              {newItemCategoryId === c.id && <Check className="h-3 w-3 text-amber-700" />}
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Field 3: Unit */}
              <div>
                <label className="block font-semibold text-stone-700 mb-1">
                  {t('purchases.bills.unit')} <span className="text-rose-500">*</span>
                </label>
                <select
                  required
                  value={newItemUnitId}
                  onChange={(e) => setNewItemUnitId(e.target.value)}
                  className="w-full rounded border border-stone-300 p-2 text-stone-900 focus:outline-none focus:border-amber-500 bg-white"
                >
                  <option value="">{t('purchases.bills.selectUnit')}</option>
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {getLocalizedMasterSymbol(u, locale) || u.symbol} ({getLocalizedMasterName(u, locale) || u.name})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowNewItemModal(false)}
                >
                  {t('purchases.bills.cancel')}
                </Button>
                <Button type="submit" variant="amber" size="sm" disabled={newItemSaving}>
                  {newItemSaving ? t('purchases.bills.saving') : t('purchases.bills.saveItem')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* 4. Unified Purchase Unit & Flexible Packaging Submodal   */}
      {/* ======================================================== */}
      {unitSelectLineIndex !== null && (() => {
        const activeLine = lines[unitSelectLineIndex];
        const lineItem = items.find((it) => it.id === activeLine?.item_id);
        const resolvedUnits = lineItem
          ? getItemPurchaseUnits(lineItem, units, allPackagingUnits, locale)
          : [];
        const baseSym = lineItem?.unit?.symbol || activeLine?.base_unit_canonical || 'unit';
        const baseDim = getUnitDimensionSimple(baseSym);
        const directMeasureOpts =
          baseDim === 'mass' ? ['g', 'kg', 'mg'] : baseDim === 'volume' ? ['ml', 'L'] : ['pcs', 'dozen'];
        const activePacksForNest = allPackagingUnits.filter(
          (p) => (p.inventory_item_id || p.item_id) === activeLine?.item_id && p.is_active !== false
        );

        const previewDirectSize = (() => {
          const n = Number(pkgDirectSize);
          if (!Number.isFinite(n) || n <= 0) return null;
          const std = getStandardConversionFactor(pkgDirectUnit || baseSym, baseSym);
          return std !== null ? Number((n * std).toFixed(6)) : n;
        })();

        const previewNestedSize = (() => {
          const p = activePacksForNest.find((x) => x.id === pkgParentId);
          const cnt = Number(pkgUnitsPerParent);
          if (!p || !Number.isFinite(cnt) || cnt <= 0) return null;
          return Number((Number(p.pack_size_in_base_units) * cnt).toFixed(6));
        })();

        return (
          <div
            ref={unitDialogRef}
            tabIndex={-1}
            onKeyDown={(e) => {
              if (pkgCreatorOpen) return;
              const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-unit-option="true"]'));
              if (buttons.length === 0) return;
              const currentIdx = buttons.findIndex((b) => b === document.activeElement);
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                buttons[(currentIdx + 1) % buttons.length]?.focus();
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                buttons[(currentIdx - 1 + buttons.length) % buttons.length]?.focus();
              }
            }}
            className="fixed inset-0 z-70 flex items-center justify-center bg-black/50 p-4 focus:outline-none"
          >
            <div className="bg-white rounded-xl max-w-md w-full p-4 space-y-3 shadow-2xl border border-stone-200 text-xs max-h-[88vh] flex flex-col">
              <div className="flex items-center justify-between border-b pb-2 shrink-0">
                <div>
                  <h3 className="font-bold text-stone-900 text-sm">{t('purchases.bills.selectPurchaseUnit')}</h3>
                  <p className="text-[11px] text-stone-500">{activeLine?.item_name}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  {onRefreshMasterData && (
                    <button
                      type="button"
                      onClick={handleRefreshMasterData}
                      title={t('purchases.bills.refreshItemsUnits')}
                      className="p-1 rounded text-stone-400 hover:text-amber-800 hover:bg-amber-50"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setUnitSelectLineIndex(null);
                      setPkgCreatorOpen(false);
                    }}
                    className="text-stone-400 hover:text-stone-700 p-1"
                  >
                    ✕
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
                {!pkgCreatorOpen ? (
                  <>
                    {resolvedUnits.map((opt) => {
                      const isSelected =
                        opt.kind === 'base'
                          ? !activeLine?.use_pack
                          : opt.packagingUnitId
                          ? activeLine?.use_pack && activeLine?.packaging_unit_id === opt.packagingUnitId
                          : activeLine?.use_pack &&
                            !activeLine?.packaging_unit_id &&
                            (activeLine?.pack_unit || '').toLowerCase() === opt.shortSymbol.toLowerCase();

                      return (
                        <button
                          key={opt.key}
                          type="button"
                          data-unit-option="true"
                          onClick={() => handleSelectResolvedUnit(unitSelectLineIndex, opt)}
                          className={`w-full p-2.5 rounded-lg border text-left font-semibold flex items-center justify-between gap-2 transition-colors focus:outline-none focus:ring-2 focus:ring-amber-500 ${
                            isSelected
                              ? 'border-amber-400 bg-amber-50/90 text-amber-950'
                              : 'border-stone-200 bg-stone-50 hover:bg-amber-50 text-stone-800'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-bold text-stone-900">{opt.label}</span>
                              {opt.isDefault && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                                  {t('inventory.modal.defaultBadge')}
                                </span>
                              )}
                              {opt.isNested && (
                                <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[10px] font-semibold">
                                  {t('purchases.bills.nestedBadge')}
                                </span>
                              )}
                            </div>
                            {opt.nestingFormula && (
                              <div className="text-[11px] font-normal text-stone-500 font-mono mt-0.5">
                                {opt.nestingFormula}
                              </div>
                            )}
                          </div>
                          {isSelected && <Check className="h-4 w-4 text-emerald-600 shrink-0" />}
                        </button>
                      );
                    })}

                    <div className="pt-2 border-t border-stone-200">
                      <button
                        type="button"
                        onClick={() => {
                          setPkgCreatorOpen(true);
                          setPkgMode('direct');
                          setPkgLabelPreset(baseDim === 'volume' ? 'Bottle' : 'Box');
                          setPkgCustomLabel('');
                          setPkgDirectSize('');
                          setPkgDirectUnit(baseSym);
                          setPkgParentId(activePacksForNest[0]?.id || '');
                          setPkgUnitsPerParent('');
                        }}
                        className="w-full p-2.5 rounded-lg border border-dashed border-amber-400 bg-amber-50/50 hover:bg-amber-100/70 text-amber-900 font-bold flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{t('purchases.bills.addCustomOrNestedUnit')}</span>
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="space-y-3">
                    <div>
                      <span className="text-[10px] font-bold text-stone-500 uppercase tracking-wider block mb-1.5">
                        {t('inventory.modal.packContainerName')}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {PACKAGING_CONTAINER_PRESETS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setPkgLabelPreset(preset)}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                              pkgLabelPreset === preset
                                ? 'bg-amber-700 text-white border-amber-700'
                                : 'bg-stone-50 text-stone-700 border-stone-300 hover:bg-amber-50'
                            }`}
                          >
                            {preset}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setPkgLabelPreset('CUSTOM')}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                            pkgLabelPreset === 'CUSTOM'
                              ? 'bg-amber-700 text-white border-amber-700'
                              : 'bg-stone-50 text-stone-700 border-stone-300 hover:bg-amber-50'
                          }`}
                        >
                          {t('inventory.modal.customLabelOption')}
                        </button>
                      </div>
                    </div>

                    {pkgLabelPreset === 'CUSTOM' && (
                      <div>
                        <label className="block font-semibold text-stone-700 mb-1">
                          {t('inventory.modal.packContainerName')}
                        </label>
                        <input
                          type="text"
                          value={pkgCustomLabel}
                          onChange={(e) => setPkgCustomLabel(e.target.value)}
                          placeholder="e.g. Drum, Tub, Pouch"
                          className="w-full rounded-lg border border-stone-300 p-2 text-xs"
                          autoFocus
                        />
                      </div>
                    )}

                    {activePacksForNest.length > 0 && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setPkgMode('direct')}
                          className={`flex-1 py-1.5 rounded-md border font-semibold ${
                            pkgMode === 'direct' ? 'bg-stone-900 text-white border-stone-900' : 'bg-white text-stone-700 border-stone-300'
                          }`}
                        >
                          {t('inventory.modal.directPackMode')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPkgMode('nested')}
                          className={`flex-1 py-1.5 rounded-md border font-semibold ${
                            pkgMode === 'nested' ? 'bg-stone-900 text-white border-stone-900' : 'bg-white text-stone-700 border-stone-300'
                          }`}
                        >
                          {t('inventory.modal.nestedPackMode')}
                        </button>
                      </div>
                    )}

                    {pkgMode === 'nested' ? (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block font-semibold text-stone-700 mb-1">
                            {t('inventory.modal.unitsPerParent')}
                          </label>
                          <input
                            type="number"
                            step="any"
                            min="0.0001"
                            value={pkgUnitsPerParent}
                            onChange={(e) => setPkgUnitsPerParent(e.target.value)}
                            placeholder="e.g. 12"
                            className="w-full rounded-lg border border-stone-300 p-2 text-xs font-mono"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-stone-700 mb-1">
                            {t('inventory.modal.parentPackUnit')}
                          </label>
                          <select
                            value={pkgParentId}
                            onChange={(e) => setPkgParentId(e.target.value)}
                            className="w-full rounded-lg border border-stone-300 p-2 text-xs bg-white"
                          >
                            <option value="">{t('inventory.modal.selectParentPack')}</option>
                            {activePacksForNest.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.pack_unit_name} ({formatSmartQty(Number(p.pack_size_in_base_units), baseSym, locale, activeLine?.base_unit_symbol)})
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-12 gap-2 items-end">
                        <div className="col-span-7">
                          <label className="block font-semibold text-stone-700 mb-1">
                            1 {pkgLabelPreset === 'CUSTOM' ? pkgCustomLabel || 'Unit' : pkgLabelPreset} {t('inventory.modal.containsLabel')}
                          </label>
                          <input
                            type="number"
                            step="any"
                            min="0.0001"
                            value={pkgDirectSize}
                            onChange={(e) => setPkgDirectSize(e.target.value)}
                            placeholder="e.g. 850"
                            className="w-full rounded-lg border border-stone-300 p-2 text-xs font-mono"
                          />
                        </div>
                        <div className="col-span-5">
                          <label className="block font-semibold text-stone-700 mb-1">
                            {t('inventory.modal.measureUnitLabel')}
                          </label>
                          <select
                            value={pkgDirectUnit || baseSym}
                            onChange={(e) => setPkgDirectUnit(e.target.value)}
                            className="w-full rounded-lg border border-stone-300 p-2 text-xs bg-white"
                          >
                            {directMeasureOpts.map((u) => (
                              <option key={u} value={u}>
                                {u}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}

                    {(pkgMode === 'nested' ? previewNestedSize : previewDirectSize) != null && (
                      <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 font-mono font-semibold text-[11px]">
                        1 {pkgLabelPreset === 'CUSTOM' ? pkgCustomLabel || 'Unit' : pkgLabelPreset} ={' '}
                        {formatSmartQty(
                          (pkgMode === 'nested' ? previewNestedSize : previewDirectSize) || 0,
                          baseSym,
                          locale,
                          activeLine?.base_unit_symbol
                        )}
                      </div>
                    )}

                    <div className="flex justify-end gap-2 pt-2 border-t border-stone-200">
                      <Button type="button" variant="secondary" size="sm" onClick={() => setPkgCreatorOpen(false)} disabled={pkgSaving}>
                        {t('purchases.bills.cancel')}
                      </Button>
                      <Button
                        type="button"
                        variant="amber"
                        size="sm"
                        disabled={pkgSaving}
                        onClick={() => handleCreateAndUsePackaging(unitSelectLineIndex)}
                      >
                        {pkgSaving ? t('purchases.bills.saving') : t('purchases.bills.saveAndUseUnit')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
