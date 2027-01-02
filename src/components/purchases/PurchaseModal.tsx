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
  formatPackagingOptionLabel,
  getCrossDimensionMeasureOptions,
  getItemPurchaseUnits,
  getStandardConversionFactor,
  getUnitDimensionSimple,
  localizePackContainerLabel,
  localizePackagingText,
  resolveConversionFactorToBase,
  resolvePurchaseUnitSelection,
  type CustomUnitConversionRow,
  type ResolvedPurchaseUnit,
} from '@/lib/inventory/purchase-units';
import {
  evaluatePurchaseLineAnomaly,
  type PriceStatsSummary,
  type PurchaseLineAnomalyResult,
  type SuggestedUnitSwitch,
} from '@/lib/purchases/price-anomaly';
import {
  getPurchaseLineRowId,
  validatePurchaseDraft,
  type PurchaseValidationResult,
} from '@/lib/purchases/purchase-validation';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Button } from '@/components/ui/Button';
import { DatePicker } from '@/components/ui/DatePicker';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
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
  CheckCircle2,
  ChevronDown,
  AlertCircle,
  Eye,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName, getLocalizedMasterSymbol } from '@/lib/i18n/master-data';

const makePurchaseLineId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `line-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

export interface PurchaseLineForm {
  id?: string;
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
  previous_base_rate?: number;
  previous_date?: string;
  unit_selection_pending?: boolean;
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

  // Error-Focus Validation UX state
  const [validationAttempted, setValidationAttempted] = useState(false);
  const [errorFocusMode, setErrorFocusMode] = useState(false);
  const [focusRowIds, setFocusRowIds] = useState<string[]>([]);
  const [errorAttentionNonce, setErrorAttentionNonce] = useState(0);
  const [readySuccessNotice, setReadySuccessNotice] = useState(false);
  const [revealAllTransition, setRevealAllTransition] = useState(false);
  const modalBodyRef = useRef<HTMLDivElement>(null);
  const bottomAddItemRef = useRef<HTMLButtonElement>(null);
  const deliveryInputRef = useRef<HTMLInputElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const autoUnhideTimerRef = useRef<number | null>(null);
  const readyNoticeTimerRef = useRef<number | null>(null);
  const pendingScrollTargetRef = useRef<PurchaseValidationResult['firstErrorTarget']>(null);

  const clearAutoUnhideTimer = () => {
    if (autoUnhideTimerRef.current !== null) {
      window.clearTimeout(autoUnhideTimerRef.current);
      autoUnhideTimerRef.current = null;
    }
  };

  const clearReadyNoticeTimer = () => {
    if (readyNoticeTimerRef.current !== null) {
      window.clearTimeout(readyNoticeTimerRef.current);
      readyNoticeTimerRef.current = null;
    }
  };

  const dismissReadyNotice = () => {
    if (readySuccessNotice) {
      clearReadyNoticeTimer();
      setReadySuccessNotice(false);
      setRevealAllTransition(false);
    }
  };

  useEffect(() => {
    return () => {
      clearAutoUnhideTimer();
      clearReadyNoticeTimer();
    };
  }, []);

  // Per-user draft retention state
  const [draftRestoredAt, setDraftRestoredAt] = useState<string | null>(null);
  const [draftLastSavedAt, setDraftLastSavedAt] = useState<string | null>(null);
  const wasOpenRef = useRef(false);
  const hydratedContextRef = useRef<string>('');
  const flushDraftRef = useRef<() => void>(() => {});
  const skipDraftFlushRef = useRef(false);

  // Cross-dimension conversions (yatra_ingredient_unit_conversions) & median price stats
  const [customConversions, setCustomConversions] = useState<CustomUnitConversionRow[]>([]);
  const [itemStatsMap, setItemStatsMap] = useState<Record<string, PriceStatsSummary>>({});
  const [pkgDensityInput, setPkgDensityInput] = useState('');
  const [anomalyConfirmLines, setAnomalyConfirmLines] = useState<
    Array<{ idx: number; itemName: string; analysis: PurchaseLineAnomalyResult }>
  >([]);
  const anomalyConfirmedRef = useRef(false);

  // Lazy-fetch verified unit conversions & real-time item median rates whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    Promise.all([
      fetch('/api/sops/conversions').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/finance/purchases/anomalies').then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]).then(([convJson, anomJson]) => {
      if (!active) return;
      if (convJson?.conversions) setCustomConversions(convJson.conversions);
      if (anomJson?.itemStatsMap) setItemStatsMap(anomJson.itemStatsMap);
    });
    return () => {
      active = false;
    };
  }, [isOpen]);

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
    clearAutoUnhideTimer();
    clearReadyNoticeTimer();
    setValidationAttempted(false);
    setErrorFocusMode(false);
    setFocusRowIds([]);
    setErrorAttentionNonce(0);
    setReadySuccessNotice(false);
    setRevealAllTransition(false);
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
        const convFactor = l.conversion_factor_snapshot ? Number(l.conversion_factor_snapshot) : 1;
        const vMem = vendorPriceMemory[l.item_id];
        const prevBaseRate = vMem?.rate && vMem.rate > 0 ? vMem.rate : undefined;

        const itemDisp = formatInventoryItemDisplay(matchedItem || { name: l.item_name, brand_name_snapshot: l.brand_name_snapshot }, { locale });
        return {
          id: l.id || makePurchaseLineId(),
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
          conversion_factor: convFactor,
          quantity: String(l.quantity),
          rate: String(l.rate),
          line_total: l.total_amount !== undefined && l.total_amount !== null ? String(l.total_amount) : '',
          previous_base_rate: prevBaseRate,
          previous_rate: prevBaseRate ? prevBaseRate * (usePack ? convFactor : 1) : undefined,
          previous_date: vMem?.date,
          unit_selection_pending: false,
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
      setLines(
        (initialLines || []).map((l) => ({
          ...l,
          id: l.id || l.line_id || l.source_request_line_id || makePurchaseLineId(),
        }))
      );
    } else {
      const savedDraft = loadPurchaseDraft(currentUserId);
      if (savedDraft) {
        draftId.current = savedDraft.draftId || crypto.randomUUID();
        setSelectedVendorId(savedDraft.selectedVendorId || '');
        setPurchaseDate(savedDraft.purchaseDate || businessDate || getTodayBusinessDate());
        setInvoiceNumber(savedDraft.invoiceNumber || '');
        setFreight(savedDraft.freight || '');
        setNotes(savedDraft.notes || '');
        setLines(
          (Array.isArray(savedDraft.lines) ? savedDraft.lines : []).map((l) => ({
            ...l,
            id: l.id || l.line_id || makePurchaseLineId(),
          }))
        );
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
    clearAutoUnhideTimer();
    clearReadyNoticeTimer();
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
    setValidationAttempted(false);
    setErrorFocusMode(false);
    setFocusRowIds([]);
    setErrorMessage(null);
    setReadySuccessNotice(false);
    setRevealAllTransition(false);
    setErrorAttentionNonce(0);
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

  const isElementVisible = (el: HTMLElement | null): el is HTMLElement =>
    Boolean(el && (el.offsetParent !== null || el.getClientRects().length > 0));

  const focusDeliveryInput = () => {
    const el = deliveryInputRef.current;
    if (!el) return false;
    el.focus();
    el.select();
    return true;
  };

  const focusLastVisibleAmount = () => {
    const lastEntry = visibleLineEntries[visibleLineEntries.length - 1];
    if (!lastEntry) return false;
    const nodes = Array.from(
      document.querySelectorAll<HTMLInputElement>(`[data-purchase-amount="${lastEntry.origIdx}"]`)
    );
    const target = nodes.find((el) => isElementVisible(el));
    if (!target) return false;
    target.focus();
    target.select();
    return true;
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
  useModalKeyboard(anomalyConfirmLines.length > 0, () => setAnomalyConfirmLines([]));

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
    dismissReadyNotice();
    const prevMemory = data;
    const nextLines = [...lines];
    const vendorMemory = vendorPriceMemory[variantItem.id];
    const statsMem = itemStatsMap[variantItem.id];

    const canonicalUnit = (variantItem.unit?.symbol || 'kg').toLowerCase();
    const baseUnitDisplay =
      getLocalizedMasterSymbol(variantItem.unit, locale) ||
      variantItem.unit?.symbol ||
      (locale === 'hi' ? 'किग्रा' : 'kg');

    // Canonical per-base-unit reference rate (prevents Last: ₹34/g bug when toggling g <-> kg!)
    const resolvedPrevBaseRate =
      (vendorMemory?.rate && vendorMemory.rate > 0 ? vendorMemory.rate : null) ??
      (prevMemory?.rate && Number(prevMemory.rate) > 0 ? Number(prevMemory.rate) : null) ??
      (statsMem?.lastBaseRate && statsMem.lastBaseRate > 0 ? statsMem.lastBaseRate : null) ??
      undefined;
    const resolvedPrevDate = vendorMemory?.date || prevMemory?.purchase_date || statsMem?.lastDate || undefined;

    const unitRes = resolvePurchaseUnitSelection(
      variantItem,
      units,
      allPackagingUnits,
      locale,
      customConversions
    );

    const varDisp = formatInventoryItemDisplay(variantItem, { locale });
    const grpName = parentGroup ? getLocalizedMasterName(parentGroup, locale) : varDisp.canonicalName;
    const existingLineAtTarget =
      targetIndex !== null && targetIndex >= 0 && targetIndex < nextLines.length
        ? nextLines[targetIndex]
        : null;
    const newLine: PurchaseLineForm = {
      id: existingLineAtTarget?.id || makePurchaseLineId(),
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
      previous_base_rate: resolvedPrevBaseRate,
      previous_date: resolvedPrevDate,
    };

    // Strict blank enforcement when default_purchase_unit_key is NULL ('auto_learn') or 'ask'
    if (unitRes.selectionMode !== 'configured' || !unitRes.defaultOption) {
      newLine.use_pack = false;
      newLine.packaging_unit_id = null;
      newLine.pack_unit = '';
      newLine.conversion_factor = 1;
      newLine.unit_selection_pending = true;
      newLine.previous_rate = resolvedPrevBaseRate;
    } else {
      const def = unitRes.defaultOption;
      newLine.unit_selection_pending = false;
      if (def.kind === 'base') {
        newLine.use_pack = false;
        newLine.packaging_unit_id = null;
        newLine.conversion_factor = 1;
        newLine.previous_rate = resolvedPrevBaseRate;
      } else {
        newLine.use_pack = true;
        newLine.packaging_unit_id = def.packagingUnitId || null;
        newLine.pack_unit =
          def.kind === 'standard' || def.kind === 'converted' ? def.shortSymbol : def.label;
        newLine.conversion_factor = def.factorToBase;
        newLine.previous_rate =
          def.defaultRate && def.defaultRate > 0
            ? def.defaultRate
            : resolvedPrevBaseRate
            ? resolvedPrevBaseRate * def.factorToBase
            : undefined;
      }
    }

    let landedIdx = targetIndex ?? 0;
    const isAppendingNewRow = targetIndex === null || targetIndex < 0 || targetIndex >= nextLines.length;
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

    if (isAppendingNewRow && validationAttempted) {
      setValidationAttempted(false);
      setErrorMessage(null);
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
            ? `"${cleanBrand}" पहले से दूसरे नाम के रूप में जुड़ा है; इसे नया ब्रांड नहीं बना सकते।`
            : `"${cleanBrand}" is already saved as another name for this item. Pick it instead of adding a new brand.`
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

  // Helper: Resolve previous_rate scaled dynamically to line's currently active unit
  const getDisplayPreviousRate = (line: PurchaseLineForm): number | undefined => {
    const conv = Number(line.conversion_factor) || 1;
    if (line.previous_base_rate && line.previous_base_rate > 0) {
      return line.use_pack ? line.previous_base_rate * conv : line.previous_base_rate;
    }
    if (line.previous_rate && line.previous_rate > 0) {
      return line.previous_rate;
    }
    const stat = itemStatsMap[line.item_id] || (vendorPriceMemory[line.item_id] ? { lastBaseRate: vendorPriceMemory[line.item_id].rate } : null);
    if (stat?.lastBaseRate && stat.lastBaseRate > 0) {
      return line.use_pack ? stat.lastBaseRate * conv : stat.lastBaseRate;
    }
    return undefined;
  };

  // Helper: Analyze price & unit sanity for a given line
  const analyzeLine = (line: PurchaseLineForm): PurchaseLineAnomalyResult => {
    const itemObj = items.find((it) => it.id === line.item_id);
    const q = Number(line.use_pack ? line.pack_quantity : line.quantity) || 0;
    const r = Number(line.use_pack ? line.pack_rate : line.rate) || 0;
    const conv = line.use_pack ? Number(line.conversion_factor) || 1 : 1;
    const lineTotal =
      line.line_total !== undefined && line.line_total !== null && line.line_total !== ''
        ? Number(line.line_total)
        : q * r;
    const baseCanon = itemObj?.unit?.symbol || line.base_unit_canonical || 'unit';
    const baseSymHi = itemObj?.unit?.symbol_hi || line.base_unit_symbol;
    const unitLabel = line.unit_selection_pending
      ? t('purchases.bills.selectUnitShort')
      : line.use_pack
      ? line.pack_unit || baseCanon
      : line.base_unit_symbol || baseCanon;

    const mem = itemStatsMap[line.item_id];
    const vMem = vendorPriceMemory[line.item_id];
    const baseStats: PriceStatsSummary = {
      medianBaseRate: mem?.medianBaseRate ?? null,
      lastBaseRate: vMem?.rate || line.previous_base_rate || mem?.lastBaseRate || null,
      lastDate: vMem?.date || line.previous_date || mem?.lastDate || null,
      sampleCount: mem?.sampleCount ?? (vMem?.rate ? 1 : 0),
    };

    const availableUnits = itemObj
      ? getItemPurchaseUnits(itemObj, units, allPackagingUnits, locale, customConversions)
      : [];

    return evaluatePurchaseLineAnomaly({
      item: itemObj,
      baseSymbol: baseCanon,
      baseSymbolHi: baseSymHi,
      enteredQty: q,
      enteredRate: r,
      enteredTotal: lineTotal,
      factorToBase: conv,
      unitLabel,
      isPackOrConverted: Boolean(line.use_pack),
      stats: baseStats,
      availableUnits,
      locale,
    });
  };

  // Handler: Selecting any unified purchase unit (base / standard / converted / packaging / legacy)
  const handleSelectResolvedUnit = (lineIdx: number, opt: ResolvedPurchaseUnit) => {
    dismissReadyNotice();
    const nextLines = [...lines];
    const existingLine = nextLines[lineIdx];
    if (!existingLine) return;
    const line = { ...existingLine };
    nextLines[lineIdx] = line;

    const prevQty = line.use_pack ? line.pack_quantity : line.quantity;
    const prevRate = line.use_pack ? line.pack_rate : line.rate;
    const prevBaseRate =
      line.previous_base_rate ??
      vendorPriceMemory[line.item_id]?.rate ??
      itemStatsMap[line.item_id]?.lastBaseRate;

    line.unit_selection_pending = false;
    if (prevBaseRate && prevBaseRate > 0) {
      line.previous_base_rate = prevBaseRate;
    }

    if (opt.kind === 'base') {
      line.use_pack = false;
      line.is_custom_pack = false;
      line.packaging_unit_id = null;
      line.pack_unit = line.base_unit_symbol || opt.shortSymbol;
      line.conversion_factor = 1;
      line.quantity = prevQty ?? '';
      line.rate = prevRate ?? '';
      line.pack_quantity = '';
      line.pack_rate = '';
      line.previous_rate = prevBaseRate;
    } else {
      line.use_pack = true;
      line.is_custom_pack = false;
      line.packaging_unit_id = opt.packagingUnitId || null;
      line.pack_unit = opt.kind === 'standard' || opt.kind === 'converted' ? opt.shortSymbol : opt.shortSymbol || opt.label;
      line.conversion_factor = opt.factorToBase;
      line.pack_quantity = prevQty ?? '';
      line.pack_rate = prevRate ?? '';
      line.quantity = '';
      line.rate = '';
      line.previous_rate =
        opt.defaultRate && opt.defaultRate > 0
          ? opt.defaultRate
          : prevBaseRate
          ? prevBaseRate * opt.factorToBase
          : undefined;
    }

    setLines(nextLines);
    setPkgCreatorOpen(false);
    setPkgDensityInput('');
    setUnitSelectLineIndex(null);
    focusVisibleField(`[data-purchase-rate="${lineIdx}"]`);
  };

  // One-tap auto-fix switch (e.g. g -> kg or Packet -> kg)
  const handleOneTapSwitchUnit = (lineIdx: number, switchTarget: SuggestedUnitSwitch) => {
    const line = lines[lineIdx];
    if (!line) return;
    const itemObj = items.find((it) => it.id === line.item_id);
    if (!itemObj) return;
    const opts = getItemPurchaseUnits(itemObj, units, allPackagingUnits, locale, customConversions);
    const matchedOpt =
      opts.find((o) => o.key === switchTarget.optionKey) ||
      opts.find((o) => o.shortSymbol.toLowerCase() === switchTarget.targetSymbol.toLowerCase());
    if (matchedOpt) {
      handleSelectResolvedUnit(lineIdx, matchedOpt);
    }
  };

  // Handler: Create & immediately persist direct or nested custom packaging unit
  const handleCreateAndUsePackaging = async (lineIdx: number) => {
    const line = lines[lineIdx];
    if (!line) return;
    const itemObj = items.find((it) => it.id === line.item_id);
    const baseCanon = itemObj?.unit?.symbol || line.base_unit_canonical || 'unit';

    const baseLabel = (pkgLabelPreset === 'CUSTOM' ? pkgCustomLabel : pkgLabelPreset).trim();
    if (!baseLabel) {
      alert(t('inventory.modal.packLabelRequired'));
      return;
    }

    const label =
      pkgMode === 'direct' && pkgDirectSize && !/\([^)]+\)\s*$/.test(baseLabel)
        ? `${baseLabel} (${pkgDirectSize} ${pkgDirectUnit || baseCanon})`
        : baseLabel;

    const activeItemPacks = allPackagingUnits.filter(
      (p) => (p.inventory_item_id || p.item_id) === line.item_id && p.is_active !== false
    );

    const measureOpts = itemObj
      ? getCrossDimensionMeasureOptions(itemObj, units, customConversions, locale)
      : [];
    const selectedMeasure = measureOpts.find(
      (o) => o.symbol.toLowerCase() === (pkgDirectUnit || baseCanon).toLowerCase()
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
      const resolved = itemObj
        ? resolveConversionFactorToBase(pkgDirectUnit || baseCanon, itemObj, units, customConversions)
        : getStandardConversionFactor(pkgDirectUnit, baseCanon);
      if (resolved !== null && resolved > 0) {
        computedBaseFactor = Number((num * resolved).toFixed(6));
      } else if (selectedMeasure?.requiresDensityPrompt && Number(pkgDensityInput) > 0) {
        computedBaseFactor = Number((num * Number(pkgDensityInput)).toFixed(6));
      } else {
        alert(t('inventory.modal.densityRequired'));
        return;
      }
    }

    setPkgSaving(true);
    try {
      if (pkgMode === 'direct' && selectedMeasure?.requiresDensityPrompt) {
        const densityNum = Number(pkgDensityInput);
        if (!Number.isFinite(densityNum) || densityNum <= 0) {
          throw new Error(t('inventory.modal.densityRequired'));
        }
        const convRes = await fetch('/api/sops/conversions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            inventory_item_id: line.item_id,
            from_unit: selectedMeasure.symbol.toLowerCase(),
            to_unit: baseCanon.toLowerCase(),
            conversion_factor: densityNum,
            notes: `Cross-dimension packaging density (1 ${selectedMeasure.symbol} = ${densityNum} ${baseCanon})`,
          }),
        });
        const convJson = await convRes.json().catch(() => ({}));
        if (!convRes.ok) throw new Error(convJson.error || 'Failed to save density conversion');
        if (convJson?.conversion) {
          setCustomConversions((prev) => [...prev, convJson.conversion]);
        }
      }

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

      dismissReadyNotice();
      const nextLines = [...lines];
      const existingTarget = nextLines[lineIdx];
      if (!existingTarget) return;
      const target = { ...existingTarget };
      nextLines[lineIdx] = target;
      const prevQty = target.use_pack ? target.pack_quantity : target.quantity;
      const prevRate = target.use_pack ? target.pack_rate : target.rate;
      const effConv = Number(createdPkg?.pack_size_in_base_units) || computedBaseFactor;

      target.unit_selection_pending = false;
      target.use_pack = true;
      target.is_custom_pack = false;
      target.packaging_unit_id = createdPkg?.id || null;
      target.pack_unit = createdPkg?.pack_unit_name || label;
      target.conversion_factor = effConv;
      target.pack_quantity = prevQty ?? '';
      target.pack_rate = prevRate ?? '';
      target.quantity = '';
      target.rate = '';
      if (target.previous_base_rate && target.previous_base_rate > 0) {
        target.previous_rate = target.previous_base_rate * effConv;
      }

      setLines(nextLines);
      setPkgCreatorOpen(false);
      setPkgCustomLabel('');
      setPkgDirectSize('');
      setPkgDensityInput('');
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
    dismissReadyNotice();
    const next = [...lines];
    const existing = next[idx];
    if (!existing) return;
    const line = { ...existing };
    next[idx] = line;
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
    dismissReadyNotice();
    const next = [...lines];
    const existing = next[idx];
    if (!existing) return;
    const line = { ...existing };
    next[idx] = line;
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
    dismissReadyNotice();
    const next = [...lines];
    const existing = next[idx];
    if (!existing) return;
    const line = { ...existing };
    next[idx] = line;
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

  const indexedLines = useMemo(
    () =>
      lines.map((line, origIdx) => ({
        line,
        origIdx,
        rowNumber: origIdx + 1,
        rowId: getPurchaseLineRowId(line, origIdx),
      })),
    [lines]
  );

  const liveValidation = useMemo(
    () =>
      validatePurchaseDraft(
        {
          selectedVendorId,
          purchaseDate,
          conveyance: freight,
          lines,
        },
        { locale, t }
      ),
    [selectedVendorId, purchaseDate, freight, lines, locale, t]
  );

  const focusRowIdSet = useMemo(() => new Set(focusRowIds), [focusRowIds]);

  const visibleLineEntries = useMemo(() => {
    if (!errorFocusMode) return indexedLines;
    const filtered = indexedLines.filter((entry) => focusRowIdSet.has(entry.rowId));
    return filtered.length > 0 ? filtered : indexedLines;
  }, [errorFocusMode, indexedLines, focusRowIdSet]);

  const scrollFirstErrorIntoView = (target: PurchaseValidationResult['firstErrorTarget']) => {
    if (typeof window === 'undefined' || !target) return;
    window.requestAnimationFrame(() => {
      const container = modalBodyRef.current;
      if (!container) return;
      const selector =
        target.kind === 'header'
          ? `[data-purchase-error-field="${target.field}"]`
          : `[data-purchase-row-id="${target.rowId}"]`;
      const candidates = Array.from(container.querySelectorAll<HTMLElement>(selector));
      const visible =
        candidates.find((el) => el.offsetParent !== null || el.getClientRects().length > 0) ||
        candidates[0];
      if (visible && typeof visible.scrollIntoView === 'function') {
        const reducedMotion =
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        visible.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
      }
    });
  };

  useEffect(() => {
    if (errorAttentionNonce <= 0) return;
    const target = pendingScrollTargetRef.current;
    if (!target) return;
    pendingScrollTargetRef.current = null;
    scrollFirstErrorIntoView(target);
  }, [errorAttentionNonce]);

  const handleOpenAddItem = (targetIdx: number = lines.length) => {
    clearAutoUnhideTimer();
    clearReadyNoticeTimer();
    setReadySuccessNotice(false);
    setRevealAllTransition(false);
    if (errorFocusMode) {
      setErrorFocusMode(false);
      setFocusRowIds([]);
    }
    setActiveLineIndex(targetIdx);
    setShowItemSearch(true);
  };

  const handleShowAllRows = () => {
    clearAutoUnhideTimer();
    setErrorFocusMode(false);
    setFocusRowIds([]);
    setRevealAllTransition(true);
    if (liveValidation.isValid && lines.length > 0) {
      setValidationAttempted(false);
      setErrorMessage(null);
      setReadySuccessNotice(true);
      clearReadyNoticeTimer();
      readyNoticeTimerRef.current = window.setTimeout(() => {
        setReadySuccessNotice(false);
        setRevealAllTransition(false);
      }, 2500);
    }
  };

  const handleDeleteLine = (rowId: string, origIdx: number) => {
    dismissReadyNotice();
    setLines((prev) => prev.filter((l, i) => getPurchaseLineRowId(l, i) !== rowId && i !== origIdx));
    setFocusRowIds((prev) => prev.filter((id) => id !== rowId));
    if (unitSelectLineIndex === origIdx) {
      setUnitSelectLineIndex(null);
    } else if (unitSelectLineIndex !== null && unitSelectLineIndex > origIdx) {
      setUnitSelectLineIndex(unitSelectLineIndex - 1);
    }
    if (activeLineIndex === origIdx) {
      setActiveLineIndex(null);
    } else if (activeLineIndex !== null && activeLineIndex > origIdx) {
      setActiveLineIndex(activeLineIndex - 1);
    }
  };

  // Live error resolution lifecycle: updates top error banner, flips fixed rows to emerald,
  // shows emerald success banner when 0 errors remain, and auto-unhides all rows after ~1,100ms.
  useEffect(() => {
    if (!isOpen) {
      clearAutoUnhideTimer();
      clearReadyNoticeTimer();
      return;
    }
    if (lines.length === 0) {
      clearAutoUnhideTimer();
      if (errorFocusMode) {
        setErrorFocusMode(false);
        setFocusRowIds([]);
      }
      if (validationAttempted) {
        setErrorMessage(liveValidation.summaryMessage || liveValidation.firstErrorMessage);
      }
      return;
    }
    if (!validationAttempted) return;

    if (!liveValidation.isValid) {
      clearAutoUnhideTimer();
      setErrorMessage(liveValidation.summaryMessage || liveValidation.firstErrorMessage);
      if (errorFocusMode) {
        const hasVisibleFocused = indexedLines.some((entry) => focusRowIdSet.has(entry.rowId));
        if (!hasVisibleFocused) {
          if (liveValidation.errorRowIds.length > 0) {
            setFocusRowIds(liveValidation.errorRowIds);
          } else {
            setErrorFocusMode(false);
            setFocusRowIds([]);
          }
        }
      }
      return;
    }

    // 0 errors remain across header + all rows!
    setErrorMessage(null);
    if (errorFocusMode) {
      const hasVisibleFocused = indexedLines.some((entry) => focusRowIdSet.has(entry.rowId));
      if (!hasVisibleFocused) {
        clearAutoUnhideTimer();
        setErrorFocusMode(false);
        setFocusRowIds([]);
        setValidationAttempted(false);
        setRevealAllTransition(true);
        setReadySuccessNotice(true);
        clearReadyNoticeTimer();
        readyNoticeTimerRef.current = window.setTimeout(() => {
          setReadySuccessNotice(false);
          setRevealAllTransition(false);
        }, 2500);
        return;
      }

      if (autoUnhideTimerRef.current === null) {
        autoUnhideTimerRef.current = window.setTimeout(() => {
          autoUnhideTimerRef.current = null;
          setErrorFocusMode(false);
          setFocusRowIds([]);
          setValidationAttempted(false);
          setRevealAllTransition(true);
          setReadySuccessNotice(true);
          clearReadyNoticeTimer();
          readyNoticeTimerRef.current = window.setTimeout(() => {
            setReadySuccessNotice(false);
            setRevealAllTransition(false);
          }, 2500);
        }, 1100);
      }
    } else {
      setValidationAttempted(false);
      setReadySuccessNotice(true);
      clearReadyNoticeTimer();
      readyNoticeTimerRef.current = window.setTimeout(() => {
        setReadySuccessNotice(false);
      }, 2500);
    }
  }, [isOpen, validationAttempted, errorFocusMode, liveValidation, indexedLines, focusRowIdSet, lines.length]);

  // Handler: Post / Save Purchase
  const performSubmitPurchase = async () => {
    clearAutoUnhideTimer();
    clearReadyNoticeTimer();
    setReadySuccessNotice(false);
    setRevealAllTransition(false);

    const validation = validatePurchaseDraft(
      {
        selectedVendorId,
        purchaseDate,
        conveyance: freight,
        lines,
      },
      { locale, t }
    );

    if (!validation.isValid) {
      setValidationAttempted(true);
      setErrorMessage(validation.summaryMessage || validation.firstErrorMessage);
      pendingScrollTargetRef.current = validation.firstErrorTarget;
      setErrorAttentionNonce((n) => n + 1);
      if (validation.errorRowIds.length >= 1) {
        setFocusRowIds(validation.errorRowIds);
        setErrorFocusMode(true);
      } else {
        setFocusRowIds([]);
        setErrorFocusMode(false);
      }
      return;
    }

    setErrorFocusMode(false);
    setFocusRowIds([]);
    setValidationAttempted(false);
    setErrorMessage(null);

    // 3-tier price & unit-confusion guardrail check (extreme deviations require one-click confirmation)
    if (!anomalyConfirmedRef.current) {
      const flagged: Array<{ idx: number; itemName: string; analysis: PurchaseLineAnomalyResult }> = [];
      lines.forEach((l, idx) => {
        const analysis = analyzeLine(l);
        if (analysis.severity === 'extreme') {
          flagged.push({ idx, itemName: l.item_name || l.group_name || 'Item', analysis });
        }
      });
      if (flagged.length > 0) {
        setAnomalyConfirmLines(flagged);
        return;
      }
    }
    anomalyConfirmedRef.current = false;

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
      setValidationAttempted(false);
      setErrorFocusMode(false);
      setFocusRowIds([]);
      setErrorAttentionNonce(0);
      setReadySuccessNotice(false);
      setRevealAllTransition(false);
      onClose();
    } catch (err: any) {
      console.error('Error posting purchase:', err);
      setErrorMessage(err.message || t('purchases.discovery.saveError'));
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    await performSubmitPurchase();
  };

  const selectedVendor = vendors.find((v) => v.vendor_id === selectedVendorId);

  const shakeClass =
    errorAttentionNonce > 0
      ? errorAttentionNonce % 2 === 1
        ? 'yatra-error-shake'
        : 'yatra-error-shake-replay'
      : '';
  const flashClass =
    errorAttentionNonce > 0
      ? errorAttentionNonce % 2 === 1
        ? 'yatra-field-flash'
        : 'yatra-field-flash-replay'
      : '';

  const activeHeaderErrors = validationAttempted ? liveValidation.headerErrors : {};
  const activeRowErrorsById = validationAttempted ? liveValidation.rowErrorsById : {};

  const errorFocusTotalCount = lines.length;
  const errorFocusShownCount = visibleLineEntries.length;
  const errorFocusHiddenCount = Math.max(0, errorFocusTotalCount - errorFocusShownCount);
  const errorFocusRemainingCount = visibleLineEntries.filter((e) =>
    Boolean(liveValidation.rowErrorsById[e.rowId])
  ).length;
  const isErrorFocusAllFixed =
    errorFocusMode && lines.length > 0 && liveValidation.isValid;
  const isErrorFocusRowsFixedHeaderPending =
    errorFocusMode &&
    lines.length > 0 &&
    !liveValidation.isValid &&
    errorFocusRemainingCount === 0;

  const errorFocusBarText = (() => {
    if (!errorFocusMode) return '';
    if (isErrorFocusAllFixed) {
      return t('purchases.bills.allIssuesFixedShowingAll', { count: errorFocusTotalCount });
    }
    if (isErrorFocusRowsFixedHeaderPending) {
      return t('purchases.bills.focusBarRowsFixedHeaderPending');
    }
    if (errorFocusHiddenCount === 0) {
      return errorFocusRemainingCount <= 1
        ? t('purchases.bills.focusBarNoHiddenSingle')
        : t('purchases.bills.focusBarNoHiddenMultiple', { count: errorFocusRemainingCount });
    }
    if (errorFocusRemainingCount === errorFocusShownCount) {
      if (errorFocusShownCount === 1) {
        return errorFocusHiddenCount === 1
          ? t('purchases.bills.focusBarSingleOneHidden')
          : t('purchases.bills.focusBarSingle', { hidden: errorFocusHiddenCount });
      }
      return errorFocusHiddenCount === 1
        ? t('purchases.bills.focusBarMultipleOneHidden', { count: errorFocusShownCount })
        : t('purchases.bills.focusBarMultiple', {
            count: errorFocusShownCount,
            hidden: errorFocusHiddenCount,
          });
    }
    if (errorFocusRemainingCount <= 1) {
      return errorFocusHiddenCount === 1
        ? t('purchases.bills.focusBarRemainingSingleOneHidden')
        : t('purchases.bills.focusBarRemainingSingle', { hidden: errorFocusHiddenCount });
    }
    return errorFocusHiddenCount === 1
      ? t('purchases.bills.focusBarRemainingMultipleOneHidden', { count: errorFocusRemainingCount })
      : t('purchases.bills.focusBarRemainingMultiple', {
          count: errorFocusRemainingCount,
          hidden: errorFocusHiddenCount,
        });
  })();

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2 sm:p-4 backdrop-blur-xs"
      onKeyDown={(e) => {
        if (e.altKey && e.key.toLowerCase() === 'n') {
          e.preventDefault();
          handleOpenAddItem(lines.length);
        }
      }}
    >
      <div className="bg-white rounded-xl max-w-5xl xl:max-w-6xl w-[96vw] sm:w-[94vw] shadow-2xl border border-stone-200 overflow-hidden flex flex-col max-h-[92dvh]">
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
        <form onSubmit={handleSubmitPurchase} noValidate className="flex-1 flex flex-col min-h-0">
          <div
            ref={modalBodyRef}
            data-purchase-modal-body="true"
            className="flex-1 overflow-y-auto overflow-x-hidden p-3 sm:p-5 pb-6 space-y-4 text-xs sm:text-sm"
          >
          {errorMessage && (
            <div
              role="alert"
              data-purchase-error-banner="true"
              className={`p-2.5 bg-rose-50 border border-rose-300 rounded-lg text-rose-900 flex items-center gap-2 text-xs font-semibold shadow-2xs ${shakeClass}`}
            >
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
              <span>{errorMessage}</span>
            </div>
          )}

          {!errorMessage && readySuccessNotice && (
            <div
              role="status"
              data-purchase-ready-banner="true"
              className="p-2.5 bg-emerald-50 border border-emerald-300 rounded-lg text-emerald-900 flex items-center gap-2 text-xs font-bold shadow-2xs yatra-reveal-fade"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>{t('purchases.bills.allIssuesFixedReadyToSave')}</span>
            </div>
          )}

          {/* Top Row: Vendor, Purchase Date & Bill No. */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div
              data-purchase-error-field="vendor"
              className={activeHeaderErrors.vendor ? shakeClass : ''}
            >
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
              <SearchableSelect
                size="sm"
                required
                value={selectedVendorId}
                onChange={(val) => {
                  dismissReadyNotice();
                  setSelectedVendorId(val);
                }}
                placeholder={t('purchases.bills.selectVendor')}
                triggerClassName={
                  activeHeaderErrors.vendor
                    ? `border-rose-500 bg-rose-50/75 ring-2 ring-rose-500/30 ${flashClass}`
                    : ''
                }
                options={vendors
                  .filter((v) => v.is_active !== false)
                  .map((v) => ({
                    value: v.vendor_id,
                    label: `${v.vendor_name}${v.contact_person && v.contact_person !== v.vendor_name ? ` (${v.contact_person})` : ''}`,
                  }))}
              />
              {activeHeaderErrors.vendor && (
                <p
                  data-purchase-field-error="vendor"
                  className="mt-1 text-[11px] font-bold text-rose-600 flex items-center gap-1 leading-tight"
                >
                  <AlertCircle className="h-3 w-3 shrink-0" />
                  <span>{activeHeaderErrors.vendor}</span>
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 sm:col-span-2 gap-2.5">
              <div
                data-purchase-error-field="purchaseDate"
                className={activeHeaderErrors.purchaseDate ? shakeClass : ''}
              >
                <label className="block font-semibold text-stone-700 mb-1">
                  {t('purchases.bills.purchaseDate')} <span className="text-rose-500">*</span>
                </label>
                <DatePicker
                  required
                  value={purchaseDate}
                  onChange={(val) => {
                    dismissReadyNotice();
                    setPurchaseDate(val);
                  }}
                  clearable={false}
                  className="w-full"
                  triggerClassName={
                    activeHeaderErrors.purchaseDate
                      ? `w-full rounded-md border border-rose-500 bg-rose-50/75 p-0.5 text-stone-900 text-xs ring-2 ring-rose-500/30 ${flashClass}`
                      : 'w-full rounded-md border border-stone-300 p-0.5 text-stone-900 text-xs bg-white'
                  }
                />
                {activeHeaderErrors.purchaseDate && (
                  <p
                    data-purchase-field-error="purchaseDate"
                    className="mt-1 text-[11px] font-bold text-rose-600 flex items-center gap-1 leading-tight"
                  >
                    <AlertCircle className="h-3 w-3 shrink-0" />
                    <span>{activeHeaderErrors.purchaseDate}</span>
                  </p>
                )}
              </div>

              <div>
                <label className="block font-semibold text-stone-700 mb-1">
                  {t('purchases.bills.invoiceNo')}
                </label>
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={(e) => {
                    dismissReadyNotice();
                    setInvoiceNumber(e.target.value);
                  }}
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
                tabIndex={-1}
                data-purchase-add-item="true"
                onClick={() => handleOpenAddItem(lines.length)}
                className="gap-1 text-xs shadow-xs"
              >
                <Plus className="h-3.5 w-3.5" /> {t('purchases.bills.addItem')}
              </Button>
            </div>

            {/* Error-Focus Bar (Shown above items when filtered to error rows or during all-fixed beat) */}
            {errorFocusMode && lines.length > 0 && (
              <div
                data-purchase-error-focus-bar="true"
                role="status"
                className={`mb-2.5 rounded-xl border px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 transition-colors ${
                  isErrorFocusAllFixed
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                    : isErrorFocusRowsFixedHeaderPending
                    ? 'bg-amber-50 border-amber-300 text-amber-950'
                    : 'bg-rose-50/95 border-rose-200 text-rose-950'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  {isErrorFocusAllFixed || isErrorFocusRowsFixedHeaderPending ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                  )}
                  <span className="text-xs font-bold leading-snug">
                    {errorFocusBarText}
                  </span>
                </div>
                {errorFocusHiddenCount > 0 && (
                  <button
                    type="button"
                    data-purchase-show-all="true"
                    onClick={handleShowAllRows}
                    className={`inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded-lg border text-xs font-bold transition-colors cursor-pointer shrink-0 ${
                      isErrorFocusAllFixed
                        ? 'border-emerald-300 bg-white text-emerald-800 hover:bg-emerald-100'
                        : isErrorFocusRowsFixedHeaderPending
                        ? 'border-amber-300 bg-white text-amber-900 hover:bg-amber-100 shadow-2xs'
                        : 'border-rose-300 bg-white text-rose-800 hover:bg-rose-100 shadow-2xs'
                    }`}
                  >
                    <Eye className="h-3.5 w-3.5 shrink-0" />
                    <span>{t('purchases.bills.showAllItemsBtn', { count: errorFocusTotalCount })}</span>
                  </button>
                )}
              </div>
            )}

            {/* Empty state prompt */}
            {lines.length === 0 ? (
              <div
                onClick={() => handleOpenAddItem(0)}
                className="border-2 border-dashed border-stone-200 rounded-lg p-6 text-center text-stone-500 cursor-pointer hover:border-amber-400 hover:bg-amber-50/20 transition-colors"
              >
                <Package className="h-8 w-8 mx-auto text-stone-300 mb-1" />
                <p className="font-medium text-xs text-stone-700">{t('purchases.bills.emptyItemsNotice')}</p>
              </div>
            ) : (
              <>
                {/* 1. Desktop 5-Column Table View (Screen >= 640px) */}
                <div className={`hidden sm:block border border-stone-200 rounded-xl overflow-hidden bg-white shadow-2xs ${revealAllTransition && !errorFocusMode ? 'yatra-reveal-fade' : ''}`}>
                  <table className="w-full text-left text-sm">
                    <thead className="bg-stone-50 border-b border-stone-200 text-stone-700 font-semibold text-xs uppercase tracking-wide">
                      <tr>
                        <th className="py-2.5 px-3">{t('purchases.bills.particulars')}</th>
                        <th className="py-2.5 px-3 w-28">{t('purchases.bills.qty')}</th>
                        <th className="py-2.5 px-3 w-44">{t('purchases.bills.unit')}</th>
                        <th className="py-2.5 px-3 w-32">{t('purchases.bills.rate')}</th>
                        <th className="py-2.5 px-3 w-36">{t('purchases.bills.lineTotal')}</th>
                        <th className="py-2.5 px-2 w-10 text-center"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {visibleLineEntries.map(({ line, origIdx, rowNumber, rowId }) => {
                        const rowErr = activeRowErrorsById[rowId];
                        const hasRowError = Boolean(rowErr);
                        const isRowFixed = errorFocusMode && !hasRowError;
                        const fieldErrors = rowErr?.fields || {};
                        const analysis = analyzeLine(line);
                        const prevRateDisp = getDisplayPreviousRate(line);
                        const activeUnitLabel = line.unit_selection_pending
                          ? t('purchases.bills.selectUnitShort')
                          : line.use_pack
                          ? localizePackagingText(line.pack_unit, locale)
                          : line.base_unit_symbol;
                        const prevRateStr =
                          prevRateDisp !== undefined && prevRateDisp > 0
                            ? prevRateDisp >= 1
                              ? formatINR(Math.round(prevRateDisp * 100) / 100)
                              : `₹${parseFloat(prevRateDisp.toFixed(4))}`
                            : null;
                        const hasSubRow =
                          Boolean(analysis.equivBulkText) ||
                          Boolean(prevRateStr && !line.unit_selection_pending) ||
                          Boolean(analysis.comparisonPillText) ||
                          Boolean(analysis.warningMessage);

                        return (
                          <React.Fragment key={rowId}>
                            <tr
                              data-purchase-row-id={rowId}
                              data-purchase-row-number={rowNumber}
                              data-purchase-row-state={isRowFixed ? 'fixed' : hasRowError ? 'error' : 'valid'}
                              className={`transition-colors ${
                                isRowFixed
                                  ? 'bg-emerald-50/50'
                                  : hasRowError
                                  ? `bg-rose-50/25 ${shakeClass}`
                                  : 'hover:bg-amber-50/20'
                              }`}
                            >
                              {/* Particulars (Row #, Item & Brand) with tappable brand chip */}
                              <td className="py-2.5 px-3 align-top">
                                <div className="flex items-center gap-2 min-w-0 min-h-[44px]">
                                  <span
                                    className={`inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] font-bold tabular-nums shrink-0 ${
                                      isRowFixed
                                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                        : hasRowError
                                        ? 'bg-rose-100 text-rose-800 border border-rose-300'
                                        : 'bg-stone-100 text-stone-600'
                                    }`}
                                  >
                                    #{rowNumber}
                                  </span>
                                  <span className="font-bold text-stone-900 text-sm truncate">
                                    {line.group_name || line.item_name}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenBrandSelector(origIdx)}
                                    className="px-2 py-0.5 rounded bg-amber-100 hover:bg-amber-200 text-amber-800 text-[11px] font-semibold shrink-0 flex items-center gap-1 transition-colors cursor-pointer border border-amber-300"
                                    title={t('purchases.bills.selectBrand')}
                                  >
                                    <span>{!line.brand_name || line.brand_name === 'Generic' ? t('purchases.discovery.generic') : line.brand_name}</span>
                                    <ChevronDown className="h-3 w-3 text-amber-700" />
                                  </button>
                                  {isRowFixed && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[11px] font-bold shrink-0">
                                      <Check className="h-3 w-3" />
                                      <span>{t('purchases.bills.rowFixedBadge')}</span>
                                    </span>
                                  )}
                                </div>
                                {fieldErrors.item && (
                                  <p
                                    data-purchase-field-error="item"
                                    className="mt-1 text-[11px] font-bold text-rose-600 flex items-center gap-1 leading-tight"
                                  >
                                    <AlertCircle className="h-3 w-3 shrink-0" />
                                    <span>{fieldErrors.item}</span>
                                  </p>
                                )}
                              </td>

                              {/* Quantity Input */}
                              <td className="py-2.5 px-3 align-top">
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  data-purchase-qty={origIdx}
                                  value={line.use_pack ? (line.pack_quantity ?? '') : (line.quantity ?? '')}
                                  onChange={(e) => handleQuantityChange(origIdx, e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      focusVisibleField(`[data-purchase-rate="${origIdx}"]`);
                                    }
                                  }}
                                  placeholder={t('purchases.bills.enterQty')}
                                  className={`w-full h-11 rounded-lg border px-2.5 text-stone-900 text-base font-semibold tabular-nums focus:outline-none ${
                                    fieldErrors.qty
                                      ? `border-rose-500 bg-rose-50/75 ring-2 ring-rose-500/30 ${flashClass}`
                                      : 'border-stone-300 focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500 bg-white'
                                  }`}
                                />
                                {fieldErrors.qty && (
                                  <p
                                    data-purchase-field-error="qty"
                                    className="mt-1 text-[11px] font-bold text-rose-600 flex items-center gap-1 leading-tight"
                                  >
                                    <AlertCircle className="h-3 w-3 shrink-0" />
                                    <span>{fieldErrors.qty}</span>
                                  </p>
                                )}
                              </td>

                              {/* Unit Selector Button */}
                              <td className="py-2.5 px-3 align-top">
                                <button
                                  type="button"
                                  data-purchase-unit={origIdx}
                                  onClick={() => setUnitSelectLineIndex(origIdx)}
                                  className={`w-full h-11 px-2.5 rounded-lg border text-sm font-semibold flex items-center justify-between transition-colors ${
                                    fieldErrors.unit
                                      ? `border-rose-600 bg-rose-50 text-rose-950 ring-2 ring-rose-500/35 ${flashClass}`
                                      : line.unit_selection_pending
                                      ? 'border-amber-500 bg-amber-50 text-amber-900 ring-2 ring-amber-400/40 animate-pulse'
                                      : 'border-amber-300 bg-amber-50/70 text-amber-950 hover:bg-amber-100'
                                  }`}
                                >
                                  <span className="truncate">{activeUnitLabel}</span>
                                  <ChevronDown className={`h-3.5 w-3.5 shrink-0 ml-1 ${fieldErrors.unit ? 'text-rose-600' : 'text-amber-700'}`} />
                                </button>
                                {fieldErrors.unit && (
                                  <p
                                    data-purchase-field-error="unit"
                                    className="mt-1 text-[11px] font-bold text-rose-600 flex items-center gap-1 leading-tight"
                                  >
                                    <AlertCircle className="h-3 w-3 shrink-0" />
                                    <span>{fieldErrors.unit}</span>
                                  </p>
                                )}
                              </td>

                              {/* Rate Input */}
                              <td className="py-2.5 px-3 align-top">
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  data-purchase-rate={origIdx}
                                  value={line.use_pack ? (line.pack_rate ?? '') : (line.rate ?? '')}
                                  onChange={(e) => handleRateChange(origIdx, e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      focusVisibleField(`[data-purchase-amount="${origIdx}"]`);
                                    }
                                  }}
                                  placeholder={t('purchases.bills.enterRate')}
                                  className={`w-full h-11 rounded-lg border px-2.5 text-stone-900 text-base font-semibold tabular-nums focus:outline-none ${
                                    fieldErrors.rate
                                      ? `border-rose-500 bg-rose-50/75 ring-2 ring-rose-500/30 ${flashClass}`
                                      : 'border-stone-300 focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500 bg-white'
                                  }`}
                                />
                                {fieldErrors.rate && (
                                  <p
                                    data-purchase-field-error="rate"
                                    className="mt-1 text-[11px] font-bold text-rose-600 flex items-center gap-1 leading-tight"
                                  >
                                    <AlertCircle className="h-3 w-3 shrink-0" />
                                    <span>{fieldErrors.rate}</span>
                                  </p>
                                )}
                              </td>

                              {/* Line Amount Input (Editable!) */}
                              <td className="py-2.5 px-3 align-top">
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  data-purchase-amount={origIdx}
                                  value={line.line_total ?? ''}
                                  onChange={(e) => handleTotalChange(origIdx, e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.nativeEvent.isComposing) return;
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      if (isElementVisible(bottomAddItemRef.current)) {
                                        bottomAddItemRef.current.focus();
                                      } else {
                                        focusVisibleField('[data-purchase-add-item]');
                                      }
                                      return;
                                    }
                                    const isLastVisibleRow =
                                      visibleLineEntries[visibleLineEntries.length - 1]?.rowId === rowId;
                                    if (e.key === 'Tab' && !e.shiftKey && isLastVisibleRow) {
                                      e.preventDefault();
                                      if (isElementVisible(bottomAddItemRef.current)) {
                                        bottomAddItemRef.current.focus();
                                      } else {
                                        focusDeliveryInput();
                                      }
                                    }
                                  }}
                                  placeholder="0.00"
                                  className={`w-full h-11 rounded-lg border px-2.5 text-stone-900 text-base font-bold tabular-nums text-right focus:outline-none ${
                                    fieldErrors.amount
                                      ? `border-rose-500 bg-rose-50/75 ring-2 ring-rose-500/30 ${flashClass}`
                                      : 'border-amber-300 bg-amber-50/30 focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500'
                                  }`}
                                />
                                {fieldErrors.amount && (
                                  <p
                                    data-purchase-field-error="amount"
                                    className="mt-1 text-[11px] font-bold text-rose-600 flex items-center gap-1 leading-tight"
                                  >
                                    <AlertCircle className="h-3 w-3 shrink-0" />
                                    <span>{fieldErrors.amount}</span>
                                  </p>
                                )}
                              </td>

                              {/* Delete Action */}
                              <td className="py-2.5 px-2 align-top text-center">
                                <div className="min-h-[44px] flex items-center justify-center">
                                  <button
                                    type="button"
                                    tabIndex={-1}
                                    onClick={() => handleDeleteLine(rowId, origIdx)}
                                    className="text-stone-400 hover:text-rose-600 p-1.5 rounded transition-colors"
                                    title={t('purchases.bills.delete')}
                                  >
                                    <Trash2 className="h-4 w-4" />
                                  </button>
                                </div>
                              </td>
                            </tr>

                            {/* Full-width single-line high-contrast helper & anomaly sub-row */}
                            {hasSubRow && (
                              <tr className={analysis.severity === 'extreme' ? 'bg-rose-50/70' : analysis.severity === 'notable' ? 'bg-amber-50/50' : 'bg-stone-50/50'}>
                                <td colSpan={6} className="px-3 py-1.5 border-t border-stone-100/80">
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium text-stone-700 tabular-nums">
                                    <div className="flex flex-wrap items-center gap-3">
                                      {analysis.equivBulkText && (
                                        <span className="font-mono text-amber-950 font-semibold">
                                          {analysis.equivBulkText}
                                        </span>
                                      )}
                                      {prevRateStr && !line.unit_selection_pending && (
                                        <span className="text-stone-700">
                                          {t('purchases.bills.lastRatePrefix')}: <strong className="text-stone-900">{prevRateStr}/{activeUnitLabel}</strong>
                                          {line.previous_date ? <span className="text-stone-500 ml-1">({line.previous_date})</span> : null}
                                        </span>
                                      )}
                                      {analysis.comparisonPillText && analysis.severity !== 'extreme' && (
                                        <span
                                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold border ${
                                            analysis.severity === 'notable'
                                              ? 'bg-amber-100 text-amber-900 border-amber-300'
                                              : 'bg-stone-100 text-stone-700 border-stone-200'
                                          }`}
                                        >
                                          {analysis.comparisonPillText}
                                        </span>
                                      )}
                                    </div>

                                    {analysis.severity === 'extreme' && analysis.warningMessage && (
                                      <div className="flex flex-wrap items-center gap-2 text-rose-800 font-semibold text-sm">
                                        <span className="inline-flex items-center gap-1">
                                          <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
                                          {analysis.warningMessage}
                                        </span>
                                        {analysis.suggestedUnitSwitch && (
                                          <button
                                            type="button"
                                            onClick={() => handleOneTapSwitchUnit(origIdx, analysis.suggestedUnitSwitch!)}
                                            className="px-2.5 py-1 rounded-md bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold shadow-2xs transition-colors cursor-pointer"
                                          >
                                            {t('purchases.bills.switchUnitBtn', { unit: analysis.suggestedUnitSwitch.targetSymbol })}
                                          </button>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* 2. Mobile 2x2 Grid View (Screen < 640px) */}
                <div className={`block sm:hidden divide-y divide-stone-200 border border-stone-200 rounded-xl bg-stone-50/40 overflow-hidden ${revealAllTransition && !errorFocusMode ? 'yatra-reveal-fade' : ''}`}>
                  {visibleLineEntries.map(({ line, origIdx, rowNumber, rowId }) => {
                    const rowErr = activeRowErrorsById[rowId];
                    const hasRowError = Boolean(rowErr);
                    const isRowFixed = errorFocusMode && !hasRowError;
                    const fieldErrors = rowErr?.fields || {};
                    const analysis = analyzeLine(line);
                    const prevRateDisp = getDisplayPreviousRate(line);
                    const activeUnitLabel = line.unit_selection_pending
                      ? t('purchases.bills.selectUnitShort')
                      : line.use_pack
                      ? localizePackagingText(line.pack_unit, locale)
                      : line.base_unit_symbol;
                    const prevRateStr =
                      prevRateDisp !== undefined && prevRateDisp > 0
                        ? prevRateDisp >= 1
                          ? formatINR(Math.round(prevRateDisp * 100) / 100)
                          : `₹${parseFloat(prevRateDisp.toFixed(4))}`
                        : null;

                    return (
                      <div
                        key={rowId}
                        data-purchase-row-id={rowId}
                        data-purchase-row-number={rowNumber}
                        data-purchase-row-state={isRowFixed ? 'fixed' : hasRowError ? 'error' : 'valid'}
                        className={`p-3.5 space-y-2.5 transition-colors ${
                          isRowFixed
                            ? 'bg-emerald-50/55 border-l-4 border-l-emerald-500'
                            : hasRowError
                            ? `bg-rose-50/25 border-l-4 border-l-rose-500 ${shakeClass}`
                            : 'bg-white'
                        }`}
                      >
                        {/* Row 1: Original Row Badge + Item Name + Brand chip + Fixed badge / Delete button */}
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0 flex-1 flex-wrap">
                            <span
                              className={`inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] font-bold tabular-nums shrink-0 ${
                                isRowFixed
                                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                  : hasRowError
                                  ? 'bg-rose-100 text-rose-800 border border-rose-300'
                                  : 'bg-stone-100 text-stone-600'
                              }`}
                            >
                              #{rowNumber}
                            </span>
                            <span className="font-bold text-stone-900 text-sm truncate max-w-full">
                              {line.group_name || line.item_name}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleOpenBrandSelector(origIdx)}
                              className="px-2 py-0.5 rounded bg-amber-100 hover:bg-amber-200 text-amber-800 text-[11px] font-semibold shrink-0 flex items-center gap-1 transition-colors cursor-pointer border border-amber-300"
                            >
                              <span>{!line.brand_name || line.brand_name === 'Generic' ? t('purchases.discovery.generic') : line.brand_name}</span>
                              <ChevronDown className="h-3 w-3 text-amber-700" />
                            </button>
                            {isRowFixed && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[11px] font-bold shrink-0">
                                <Check className="h-3 w-3" />
                                <span>{t('purchases.bills.rowFixedBadge')}</span>
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            tabIndex={-1}
                            onClick={() => handleDeleteLine(rowId, origIdx)}
                            className="text-stone-400 hover:text-rose-600 p-1.5 rounded transition-colors shrink-0"
                            title={t('purchases.bills.delete')}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>

                        {fieldErrors.item && (
                          <p
                            data-purchase-field-error="item"
                            className="text-[11px] font-bold text-rose-600 flex items-center gap-1 leading-tight"
                          >
                            <AlertCircle className="h-3 w-3 shrink-0" />
                            <span>{fieldErrors.item}</span>
                          </p>
                        )}

                        {/* Row 2: 2x2 grid (Qty + Unit; Rate + Total) with 48px touch targets */}
                        <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                          <div>
                            <label className="text-[13px] font-semibold text-stone-700 mb-1 block">
                              {t('purchases.bills.qty')}
                            </label>
                            <input
                              type="text"
                              inputMode="decimal"
                              data-purchase-qty={origIdx}
                              value={line.use_pack ? (line.pack_quantity ?? '') : (line.quantity ?? '')}
                              onChange={(e) => handleQuantityChange(origIdx, e.target.value)}
                              placeholder="0"
                              className={`w-full min-h-[48px] rounded-lg border px-3 text-stone-900 text-base font-semibold tabular-nums focus:outline-none ${
                                fieldErrors.qty
                                  ? `border-rose-500 bg-rose-50/75 ring-2 ring-rose-500/30 ${flashClass}`
                                  : 'border-stone-300 focus:border-amber-500 bg-white'
                              }`}
                            />
                            {fieldErrors.qty && (
                              <p
                                data-purchase-field-error="qty"
                                className="mt-1 text-[11px] font-bold text-rose-600 flex items-center gap-1 leading-tight"
                              >
                                <AlertCircle className="h-3 w-3 shrink-0" />
                                <span>{fieldErrors.qty}</span>
                              </p>
                            )}
                          </div>

                          <div>
                            <label className="text-[13px] font-semibold text-stone-700 mb-1 block">
                              {t('purchases.bills.unit')}
                            </label>
                            <button
                              type="button"
                              data-purchase-unit={origIdx}
                              onClick={() => setUnitSelectLineIndex(origIdx)}
                              className={`w-full min-h-[48px] px-3 rounded-lg border text-base font-semibold flex items-center justify-between transition-colors ${
                                fieldErrors.unit
                                  ? `border-rose-600 bg-rose-50 text-rose-950 ring-2 ring-rose-500/35 ${flashClass}`
                                  : line.unit_selection_pending
                                  ? 'border-amber-500 bg-amber-50 text-amber-900 ring-2 ring-amber-400/40'
                                  : 'border-amber-300 bg-amber-50/70 text-amber-950 hover:bg-amber-100'
                              }`}
                            >
                              <span className="truncate">{activeUnitLabel}</span>
                              <ChevronDown className={`h-4 w-4 shrink-0 ml-1 ${fieldErrors.unit ? 'text-rose-600' : 'text-amber-700'}`} />
                            </button>
                            {fieldErrors.unit && (
                              <p
                                data-purchase-field-error="unit"
                                className="mt-1 text-[11px] font-bold text-rose-600 flex items-center gap-1 leading-tight"
                              >
                                <AlertCircle className="h-3 w-3 shrink-0" />
                                <span>{fieldErrors.unit}</span>
                              </p>
                            )}
                          </div>

                          <div>
                            <label className="text-[13px] font-semibold text-stone-700 mb-1 block">
                              {t('purchases.bills.rate')}
                            </label>
                            <input
                              type="text"
                              inputMode="decimal"
                              data-purchase-rate={origIdx}
                              value={line.use_pack ? (line.pack_rate ?? '') : (line.rate ?? '')}
                              onChange={(e) => handleRateChange(origIdx, e.target.value)}
                              placeholder="0.00"
                              className={`w-full min-h-[48px] rounded-lg border px-3 text-stone-900 text-base font-semibold tabular-nums focus:outline-none ${
                                fieldErrors.rate
                                  ? `border-rose-500 bg-rose-50/75 ring-2 ring-rose-500/30 ${flashClass}`
                                  : 'border-stone-300 focus:border-amber-500 bg-white'
                              }`}
                            />
                            {fieldErrors.rate && (
                              <p
                                data-purchase-field-error="rate"
                                className="mt-1 text-[11px] font-bold text-rose-600 flex items-center gap-1 leading-tight"
                              >
                                <AlertCircle className="h-3 w-3 shrink-0" />
                                <span>{fieldErrors.rate}</span>
                              </p>
                            )}
                          </div>

                          <div>
                            <label className="text-[13px] font-semibold text-stone-700 mb-1 block">
                              {t('purchases.bills.amount')}
                            </label>
                            <input
                              type="text"
                              inputMode="decimal"
                              data-purchase-amount={origIdx}
                              value={line.line_total ?? ''}
                              onChange={(e) => handleTotalChange(origIdx, e.target.value)}
                              placeholder="0.00"
                              className={`w-full min-h-[48px] rounded-lg border px-3 text-stone-900 text-base font-bold tabular-nums text-right focus:outline-none ${
                                fieldErrors.amount
                                  ? `border-rose-500 bg-rose-50/75 ring-2 ring-rose-500/30 ${flashClass}`
                                  : 'border-amber-300 bg-amber-50/30 focus:border-amber-500'
                              }`}
                            />
                            {fieldErrors.amount && (
                              <p
                                data-purchase-field-error="amount"
                                className="mt-1 text-[11px] font-bold text-rose-600 flex items-center gap-1 leading-tight"
                              >
                                <AlertCircle className="h-3 w-3 shrink-0" />
                                <span>{fieldErrors.amount}</span>
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Row 3: Subline helper + anomaly warning */}
                        {(analysis.equivBulkText || (prevRateStr && !line.unit_selection_pending) || analysis.comparisonPillText || analysis.warningMessage) && (
                          <div className="space-y-1.5 pt-2 border-t border-stone-100 text-xs sm:text-sm font-medium text-stone-700 tabular-nums">
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              {analysis.equivBulkText ? (
                                <span className="font-mono text-amber-950 font-semibold">
                                  {analysis.equivBulkText}
                                </span>
                              ) : <span />}
                              {prevRateStr && !line.unit_selection_pending && (
                                <span className="text-stone-700 shrink-0">
                                  {t('purchases.bills.lastRatePrefix')}: <strong className="text-stone-900">{prevRateStr}/{activeUnitLabel}</strong>
                                </span>
                              )}
                            </div>
                            {analysis.comparisonPillText && analysis.severity !== 'extreme' && (
                              <div>
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold border ${
                                    analysis.severity === 'notable'
                                      ? 'bg-amber-100 text-amber-900 border-amber-300'
                                      : 'bg-stone-100 text-stone-700 border-stone-200'
                                  }`}
                                >
                                  {analysis.comparisonPillText}
                                </span>
                              </div>
                            )}
                            {analysis.severity === 'extreme' && analysis.warningMessage && (
                              <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 space-y-1.5">
                                <div className="flex items-start gap-1.5 font-semibold text-xs leading-snug">
                                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-600 mt-0.5" />
                                  <span>{analysis.warningMessage}</span>
                                </div>
                                {analysis.suggestedUnitSwitch && (
                                  <button
                                    type="button"
                                    onClick={() => handleOneTapSwitchUnit(origIdx, analysis.suggestedUnitSwitch!)}
                                    className="px-3 py-1.5 rounded-md bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold shadow-2xs transition-colors"
                                  >
                                    {t('purchases.bills.switchUnitBtn', { unit: analysis.suggestedUnitSwitch.targetSymbol })}
                                  </button>
                                )}
                              </div>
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
                      onClick={() => handleOpenAddItem(lines.length)}
                      className="w-full justify-center gap-1.5 min-h-[44px] text-sm font-bold shadow-xs"
                    >
                      <Plus className="h-4 w-4" /> {t('purchases.bills.addItem')}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3 sm:gap-5 items-stretch sm:items-center justify-end border-t border-stone-200 pt-3 pb-2 text-sm">
            <div className="flex items-center justify-between sm:justify-end gap-2">
              <span className="text-stone-600 font-medium">{t('purchases.discovery.subtotal')}</span>
              <strong className="text-stone-900 tabular-nums">{formatINR(invoiceTotal)}</strong>
            </div>
            <div
              data-purchase-error-field="conveyance"
              className={`flex flex-col items-stretch sm:items-end ${activeHeaderErrors.conveyance ? shakeClass : ''}`}
            >
              <label className="flex items-center justify-between sm:justify-end gap-2">
                <span className="text-stone-700 font-semibold">{t('purchases.discovery.freight')}</span>
                <input
                  ref={deliveryInputRef}
                  type="number"
                  min="0"
                  step="0.01"
                  value={freight}
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.key !== 'Tab') return;
                    if (!e.shiftKey) {
                      if (saveButtonRef.current && !saveButtonRef.current.disabled) {
                        e.preventDefault();
                        saveButtonRef.current.focus();
                      }
                    } else if (isElementVisible(bottomAddItemRef.current)) {
                      e.preventDefault();
                      bottomAddItemRef.current.focus();
                    } else if (focusLastVisibleAmount()) {
                      e.preventDefault();
                    }
                  }}
                  onChange={e => {
                    dismissReadyNotice();
                    setFreight(e.target.value);
                  }}
                  placeholder="0"
                  className={`w-32 sm:w-28 min-h-[44px] sm:min-h-[38px] rounded-lg border px-3 py-1.5 text-base sm:text-sm font-semibold text-right tabular-nums focus:outline-none ${
                    activeHeaderErrors.conveyance
                      ? `border-rose-500 bg-rose-50/75 ring-2 ring-rose-500/30 ${flashClass}`
                      : 'border-stone-300 bg-white focus:border-amber-500'
                  }`}
                />
              </label>
              {activeHeaderErrors.conveyance && (
                <p
                  data-purchase-field-error="conveyance"
                  className="mt-1 text-[11px] font-bold text-rose-600 flex items-center justify-end gap-1 leading-tight"
                >
                  <AlertCircle className="h-3 w-3 shrink-0" />
                  <span>{activeHeaderErrors.conveyance}</span>
                </p>
              )}
            </div>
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
                ref={bottomAddItemRef}
                type="button"
                variant="outline"
                size="sm"
                data-purchase-bottom-add-item="true"
                onClick={() => handleOpenAddItem(lines.length)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.key !== 'Tab') return;
                  if (!e.shiftKey) {
                    e.preventDefault();
                    focusDeliveryInput();
                  } else if (focusLastVisibleAmount()) {
                    e.preventDefault();
                  }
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
              <Button
                ref={saveButtonRef}
                type="submit"
                variant="amber"
                size="sm"
                disabled={saving || lines.length === 0 || (matches.length > 0 && !acknowledged)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.key !== 'Tab' || !e.shiftKey) return;
                  if (isElementVisible(deliveryInputRef.current)) {
                    e.preventDefault();
                    focusDeliveryInput();
                  }
                }}
                className="font-bold"
              >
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
                <SearchableSelect
                  size="sm"
                  required
                  value={newItemUnitId}
                  onChange={setNewItemUnitId}
                  placeholder={t('purchases.bills.selectUnit')}
                  options={units.map((u) => ({
                    value: u.id,
                    label: `${getLocalizedMasterSymbol(u, locale) || u.symbol} (${getLocalizedMasterName(u, locale) || u.name})`,
                  }))}
                />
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
          ? getItemPurchaseUnits(lineItem, units, allPackagingUnits, locale, customConversions)
          : [];
        const primaryUnits = resolvedUnits.filter((u) => u.tier === 'primary');
        const baseUnits = resolvedUnits.filter((u) => u.tier === 'base');
        const baseSym = lineItem?.unit?.symbol || activeLine?.base_unit_canonical || 'unit';
        const baseDim = getUnitDimensionSimple(baseSym);
        const directMeasureOpts = lineItem
          ? getCrossDimensionMeasureOptions(lineItem, units, customConversions, locale)
          : [];
        const selectedMeasureOpt =
          directMeasureOpts.find(
            (o) => o.symbol.toLowerCase() === (pkgDirectUnit || baseSym).toLowerCase()
          ) || null;
        const activePacksForNest = allPackagingUnits.filter(
          (p) => (p.inventory_item_id || p.item_id) === activeLine?.item_id && p.is_active !== false
        );

        const previewDirectSize = (() => {
          const n = Number(pkgDirectSize);
          if (!Number.isFinite(n) || n <= 0) return null;
          const conv = lineItem
            ? resolveConversionFactorToBase(pkgDirectUnit || baseSym, lineItem, units, customConversions)
            : getStandardConversionFactor(pkgDirectUnit || baseSym, baseSym);
          if (conv !== null && conv > 0) return Number((n * conv).toFixed(6));
          const density = Number(pkgDensityInput);
          if (selectedMeasureOpt?.requiresDensityPrompt && Number.isFinite(density) && density > 0) {
            return Number((n * density).toFixed(6));
          }
          return null;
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
                    {primaryUnits.map((opt) => {
                      const isSelected =
                        !activeLine?.unit_selection_pending &&
                        (opt.kind === 'base'
                          ? !activeLine?.use_pack
                          : opt.packagingUnitId
                          ? activeLine?.use_pack && activeLine?.packaging_unit_id === opt.packagingUnitId
                          : activeLine?.use_pack &&
                            !activeLine?.packaging_unit_id &&
                            (activeLine?.pack_unit || '').toLowerCase() === opt.shortSymbol.toLowerCase());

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
                              <span className="font-bold text-stone-900 text-sm">{opt.label}</span>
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

                    {baseUnits.length > 0 && (
                      <div className="pt-2 mt-2 border-t border-dashed border-stone-200 space-y-1.5">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400 px-0.5">
                          {t('purchases.bills.smallBaseUnitSection')}
                        </div>
                        {baseUnits.map((opt) => {
                          const isSelected =
                            !activeLine?.unit_selection_pending &&
                            (opt.kind === 'base'
                              ? !activeLine?.use_pack
                              : activeLine?.use_pack &&
                                !activeLine?.packaging_unit_id &&
                                (activeLine?.pack_unit || '').toLowerCase() === opt.shortSymbol.toLowerCase());

                          return (
                            <button
                              key={opt.key}
                              type="button"
                              data-unit-option="true"
                              onClick={() => handleSelectResolvedUnit(unitSelectLineIndex, opt)}
                              className={`w-full p-2 rounded-lg border text-left flex items-center justify-between gap-2 transition-colors focus:outline-none focus:ring-2 focus:ring-amber-500 ${
                                isSelected
                                  ? 'border-amber-400 bg-amber-50/70 text-amber-950 font-semibold'
                                  : 'border-stone-200/80 bg-white hover:bg-stone-50 text-stone-600 font-medium'
                              }`}
                            >
                              <div className="min-w-0">
                                <span className="text-xs">{opt.label}</span>
                                {opt.nestingFormula && (
                                  <div className="text-[10px] text-stone-400 font-mono">{opt.nestingFormula}</div>
                                )}
                              </div>
                              {isSelected && <Check className="h-4 w-4 text-emerald-600 shrink-0" />}
                            </button>
                          );
                        })}
                      </div>
                    )}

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
                            {localizePackContainerLabel(preset, locale)}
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
                          placeholder={locale === 'hi' ? 'जैसे ड्रम, टब, पाउच' : 'e.g. Drum, Tub, Pouch'}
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
                            placeholder={locale === 'hi' ? 'जैसे 12' : 'e.g. 12'}
                            className="w-full rounded-lg border border-stone-300 p-2 text-xs font-mono"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-stone-700 mb-1">
                            {t('inventory.modal.parentPackUnit')}
                          </label>
                          <SearchableSelect
                            size="sm"
                            searchable={false}
                            value={pkgParentId}
                            onChange={setPkgParentId}
                            placeholder={t('inventory.modal.selectParentPack')}
                            options={activePacksForNest.map((p) => ({
                              value: p.id,
                              label: formatPackagingOptionLabel(p.pack_unit_name, Number(p.pack_size_in_base_units), baseSym, locale),
                            }))}
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="grid grid-cols-12 gap-2 items-end">
                          <div className="col-span-7">
                            <label className="block font-semibold text-stone-700 mb-1">
                              1 {pkgLabelPreset === 'CUSTOM'
                                ? (pkgCustomLabel ? localizePackagingText(pkgCustomLabel, locale) : (locale === 'hi' ? 'यूनिट' : 'Unit'))
                                : localizePackContainerLabel(pkgLabelPreset, locale)}{' '}
                              {t('inventory.modal.containsLabel')}
                            </label>
                            <input
                              type="number"
                              step="any"
                              min="0.0001"
                              value={pkgDirectSize}
                              onChange={(e) => setPkgDirectSize(e.target.value)}
                              placeholder={locale === 'hi' ? 'जैसे 15' : 'e.g. 15'}
                              className="w-full rounded-lg border border-stone-300 p-2 text-xs font-mono"
                            />
                          </div>
                          <div className="col-span-5">
                            <label className="block font-semibold text-stone-700 mb-1">
                              {t('inventory.modal.measureUnitLabel')}
                            </label>
                            <SearchableSelect
                              size="sm"
                              searchable={false}
                              value={pkgDirectUnit || baseSym}
                              onChange={(val) => {
                                setPkgDirectUnit(val);
                                setPkgDensityInput('');
                              }}
                              options={directMeasureOpts.map((opt) => ({
                                value: opt.symbol,
                                label: opt.label,
                              }))}
                            />
                          </div>
                        </div>

                        {selectedMeasureOpt?.requiresDensityPrompt && (
                          <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 space-y-1.5 text-[11px] text-amber-950">
                            <div className="font-semibold">{t('inventory.modal.densityPromptTitle')}</div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-bold">1 {selectedMeasureOpt.symbol} =</span>
                              <input
                                type="number"
                                step="any"
                                min="0.0001"
                                value={pkgDensityInput}
                                onChange={(e) => setPkgDensityInput(e.target.value)}
                                placeholder={locale === 'hi' ? 'जैसे 920' : 'e.g. 920'}
                                className="w-24 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                              />
                              <span className="font-mono font-bold">{baseSym}</span>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {(pkgMode === 'nested' ? previewNestedSize : previewDirectSize) != null && (
                      <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 font-mono font-semibold text-[11px]">
                        1 {pkgLabelPreset === 'CUSTOM'
                          ? (pkgCustomLabel ? localizePackagingText(pkgCustomLabel, locale) : (locale === 'hi' ? 'यूनिट' : 'Unit'))
                          : localizePackContainerLabel(pkgLabelPreset, locale)} ={' '}
                        {formatSmartQty(
                          (pkgMode === 'nested' ? previewNestedSize : previewDirectSize) || 0,
                          baseSym,
                          locale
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

      {/* ======================================================== */}
      {/* 5. Confirm Unusual Price / Unit Guardrail Modal           */}
      {/* ======================================================== */}
      {anomalyConfirmLines.length > 0 && (
        <div className="fixed inset-0 z-80 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-2xl border border-rose-200 text-sm">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-rose-100 text-rose-700 shrink-0">
                <AlertCircle className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h3 className="font-bold text-stone-900 text-base">
                  {t('purchases.bills.anomalyConfirmTitle')}
                </h3>
                <p className="text-xs text-stone-600 leading-relaxed">
                  {t('purchases.bills.anomalyConfirmSubtitle')}
                </p>
              </div>
            </div>

            <div className="max-h-60 overflow-y-auto space-y-2.5">
              {anomalyConfirmLines.map(({ idx, itemName, analysis }) => (
                <div
                  key={idx}
                  className="p-3 rounded-xl bg-rose-50/70 border border-rose-200 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-stone-900">{itemName}</span>
                    {analysis.ratio !== null && (
                      <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-xs font-mono font-bold">
                        {analysis.ratio.toFixed(2)}×
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-medium text-rose-900 leading-snug">
                    {analysis.warningMessage}
                  </p>
                  {analysis.suggestedUnitSwitch && (
                    <button
                      type="button"
                      onClick={() => {
                        handleOneTapSwitchUnit(idx, analysis.suggestedUnitSwitch!);
                        setAnomalyConfirmLines([]);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold shadow-2xs transition-colors"
                    >
                      {t('purchases.bills.switchUnitBtn', { unit: analysis.suggestedUnitSwitch.targetSymbol })}
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-stone-200">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setAnomalyConfirmLines([])}
              >
                {t('purchases.bills.goBackAndFix')}
              </Button>
              <Button
                type="button"
                variant="amber"
                size="sm"
                disabled={saving}
                onClick={() => {
                  anomalyConfirmedRef.current = true;
                  setAnomalyConfirmLines([]);
                  performSubmitPurchase();
                }}
                className="font-bold"
              >
                {t('purchases.bills.confirmAndSaveBill')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
