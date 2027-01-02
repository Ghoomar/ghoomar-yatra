'use client';

import { Fragment } from 'react';
import { normalizedQuantity } from '@/lib/sops/costing/units';
import { formatSmartQty, formatSmartRate } from '@/lib/units/display-format';
import { formatInventoryItemDisplay, resolveInventorySearchDisplay, highlightMatchSegments } from '@/lib/inventory/display';
import { ACCOUNTING_CLASSIFICATIONS, normalizeClassification } from '@/lib/inventory/classifications';
import { useTableSort, SortHeader, ordered } from '@/components/ui/TableSort';

import React, { useState, useEffect, useMemo, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { createClient } from '@/lib/supabase/client';
import { formatINR } from '@/lib/utils';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName, getLocalizedMasterSymbol } from '@/lib/i18n/master-data';
import { ItemModal } from '@/components/inventory/ItemModal';
import { MergeItemModal } from '@/components/inventory/MergeItemModal';
import { UnitModal } from '@/components/admin/UnitModal';
import { ItemMovementDrawer } from '@/components/inventory/ItemMovementDrawer';
import { PhysicalAssetsView } from '@/components/inventory/PhysicalAssetsView';
import { InventoryVarianceView } from '@/components/inventory/InventoryVarianceView';
import { useAppRole } from '@/components/layout/AppShell';
import { canViewCosting } from '@/lib/rbac';
import { filterInventoryItems, getSearchableItemText, normalizeSearchTokens } from '@/lib/inventory/search';
import { handleTabListKeyDown } from '@/hooks/useListKeyboardNav';
import {
  Package,
  Layers,
  ArrowRightLeft,
  RefreshCw,
  AlertTriangle,
  ClipboardList,
  Plus,
  Scale,
  Edit2,
  GitMerge,
  Power,
  ShoppingBag,
  Search,
  History,
  MapPin,
  Calendar,
  AlertCircle,
  Truck,
  Flame,
  UtensilsCrossed,
  ShieldAlert,
  ArrowLeft,
} from 'lucide-react';

function getMovementBadge(type: string, t: (key: string, params?: any) => string) {
  switch (type) {
    case 'count_adjustment':
    case 'physical_count_adjustment':
      return (
        <Badge variant="warning" className="gap-1 font-mono text-[10px]">
          <Scale className="h-3 w-3" /> {t('inventory.stock.movementBadges.count_adjustment')}
        </Badge>
      );
    case 'purchase':
      return (
        <Badge variant="success" className="gap-1 font-mono text-[10px]">
          <ShoppingBag className="h-3 w-3" /> {t('inventory.stock.movementBadges.purchase')}
        </Badge>
      );
    case 'transfer':
      return (
        <Badge variant="default" className="gap-1 font-mono text-[10px] bg-blue-100 text-blue-800 border-blue-200">
          <Truck className="h-3 w-3" /> {t('inventory.stock.movementBadges.transfer')}
        </Badge>
      );
    case 'consumption_issue':
    case 'issue':
      return (
        <Badge variant="danger" className="gap-1 font-mono text-[10px]">
          <ArrowRightLeft className="h-3 w-3" /> {t('inventory.stock.movementBadges.consumption_issue')}
        </Badge>
      );
    case 'sale':
      return (
        <Badge variant="success" className="gap-1 font-mono text-[10px] bg-emerald-100 text-emerald-800 border-emerald-200">
          <ShoppingBag className="h-3 w-3" /> {t('inventory.stock.movementBadges.sale')}
        </Badge>
      );
    case 'consumption':
      return (
        <Badge variant="outline" className="gap-1 font-mono text-[10px] bg-purple-50 text-purple-700 border-purple-200">
          <Flame className="h-3 w-3" /> {t('inventory.stock.movementBadges.consumption')}
        </Badge>
      );
    case 'staff_food':
      return (
        <Badge variant="outline" className="gap-1 font-mono text-[10px] bg-indigo-50 text-indigo-700 border-indigo-200">
          <UtensilsCrossed className="h-3 w-3" /> {t('inventory.stock.movementBadges.staff_food')}
        </Badge>
      );
    case 'breakage':
      return (
        <Badge variant="danger" className="gap-1 font-mono text-[10px] bg-rose-100 text-rose-800 border-rose-200">
          <AlertTriangle className="h-3 w-3" /> {t('inventory.stock.movementBadges.breakage')}
        </Badge>
      );
    case 'loss':
      return (
        <Badge variant="danger" className="gap-1 font-mono text-[10px] bg-amber-100 text-amber-800 border-amber-200">
          <AlertCircle className="h-3 w-3" /> {t('inventory.stock.movementBadges.loss')}
        </Badge>
      );
    case 'opening':
      return <Badge variant="outline" className="gap-1 font-mono text-[10px]">{t('inventory.stock.movementBadges.opening')}</Badge>;
    case 'wastage':
      return <Badge variant="danger" className="gap-1 font-mono text-[10px]">{t('inventory.stock.movementBadges.wastage')}</Badge>;
    default:
      return <Badge variant="outline" className="text-[10px]">{type}</Badge>;
  }
}

function InventoryContent() {
  const { t, locale } = useI18n();
  const { hasPermission, role: activeRole, permissions } = useAppRole();
  const supabase = createClient();
  const searchParams = useSearchParams();
  const router = useRouter();

  const canAccessStock = hasPermission('inventory.stock');
  const canAccessAssets = hasPermission('inventory.assets');
  const hasCostAccess = canViewCosting(activeRole, permissions);
  const canViewVariance =
    activeRole === 'Admin' ||
    hasPermission('sops.costing.view') ||
    hasPermission('reports.view') ||
    hasPermission('finance.profitability') ||
    hasPermission('admin.manage');

  const tabParam = searchParams.get('tab');
  const subtabParam = searchParams.get('subtab');

  // Resolve effective top-level tab based on explicit granular permissions
  let effectiveTopTab: 'stock' | 'assets' | 'variance' = 'stock';
  if (tabParam === 'variance') {
    effectiveTopTab = 'variance';
  } else if (tabParam === 'assets') {
    effectiveTopTab = 'assets';
  } else if (!canAccessStock && canAccessAssets) {
    // User only has permission for assets, default to assets
    effectiveTopTab = 'assets';
  } else {
    effectiveTopTab = 'stock';
  }

  const isTabAuthorized =
    (effectiveTopTab === 'stock' && canAccessStock) ||
    (effectiveTopTab === 'assets' && canAccessAssets) ||
    (effectiveTopTab === 'variance' && (canViewVariance || canAccessStock || canAccessAssets));

  const topTab = effectiveTopTab;

  // Subordinate tab inside Inventory: 'catalog' (default) or 'movements'
  const [subTab, setSubTab] = useState<'catalog' | 'movements'>(
    tabParam === 'movements' || subtabParam === 'movements' ? 'movements' : 'catalog'
  );

  useEffect(() => {
    if (tabParam === 'movements' || subtabParam === 'movements') {
      setSubTab('movements');
    } else {
      setSubTab('catalog');
    }
  }, [tabParam, subtabParam]);

  // Catalog State
  const [items, setItems] = useState<any[]>([]);
  const [locations, setLocations] = useState<any[]>([]);
  const [locationStocks, setLocationStocks] = useState<any[]>([]);
  const [aliases, setAliases] = useState<any[]>([]);
  const [selectedLocationId, setSelectedLocationId] = useState<string>('ALL');
  const [loading, setLoading] = useState(true);
  const [filterClass, setFilterClass] = useState('ALL');
  const [filterClassification, setFilterClassification] = useState('ALL');
  const [filterAbc, setFilterAbc] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [hideZeroStock, setHideZeroStock] = useState(false);
  const [search, setSearch] = useState('');

  // Movements State
  const [movements, setMovements] = useState<any[]>([]);
  const [movementsLoading, setMovementsLoading] = useState(false);
  const [movementTypeFilter, setMovementTypeFilter] = useState<string>(
    tabParam === 'movements' ? 'count_adjustment' : 'ALL'
  );
  const [movementItemFilter, setMovementItemFilter] = useState<string>('ALL');
  const [movementLocationFilter, setMovementLocationFilter] = useState<string>('ALL');
  const [movementSearch, setMovementSearch] = useState('');

  // Modals
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<any | null>(null);
  const [mergeModalOpen, setMergeModalOpen] = useState(false);
  const [itemToMerge, setItemToMerge] = useState<any | null>(null);
  const [unitModalOpen, setUnitModalOpen] = useState(false);
  const [selectedMovementItem, setSelectedMovementItem] = useState<any | null>(null);

  const actionParam = searchParams.get('action');
  useEffect(() => {
    if (actionParam === 'new-item' && canAccessStock) {
      setEditingItem(null);
      setItemModalOpen(true);
      const params = new URLSearchParams(window.location.search);
      params.delete('action');
      const qs = params.toString();
      router.replace(qs ? `/inventory?${qs}` : '/inventory', { scroll: false });
    }
  }, [actionParam, canAccessStock, router]);

  const loadData = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/inventory');
      if (res.ok) {
        const json = await res.json();
        setItems(json.items || []);
        setLocations(json.locations || []);
        setLocationStocks(json.locationStocks || []);
        setAliases(json.aliases || []);
      } else {
        const [posRes, locRes, stockRes, aliasRes] = await Promise.all([
          supabase.from('inventory_current_position').select('*').order('name'),
          supabase.from('inventory_locations').select('*').eq('is_active', true).order('code'),
          supabase.from('item_location_stocks').select('item_id, location_id, quantity, location:inventory_locations(id, name, name_hi, code)'),
          supabase.from('inventory_item_aliases').select('item_id, group_id, alias, alias_type'),
        ]);

        if (posRes.error) throw posRes.error;
        setItems(posRes.data || []);
        setLocations(locRes.data || []);
        setLocationStocks(stockRes.data || []);
        setAliases(aliasRes.data || []);
      }
    } catch (err: any) {
      console.error('Error loading inventory:', err);
    } finally {
      setLoading(false);
    }
  };

  const loadMovements = async () => {
    setMovementsLoading(true);
    try {
      const res = await fetch('/api/inventory?include_movements=true');
      if (res.ok) {
        const json = await res.json();
        if (json.movements && json.movements.length > 0) {
          setMovements(json.movements);
          return;
        }
      }
      const { data, error } = await supabase
        .from('stock_movements')
        .select(`*, item:inventory_items(id, name, name_hi, item_code, unit:units!inventory_items_unit_id_fkey(symbol, symbol_hi, name, name_hi)), source_location:inventory_locations!stock_movements_source_location_id_fkey(id, name, name_hi, code), destination_location:inventory_locations!stock_movements_destination_location_id_fkey(id, name, name_hi, code)`)
        .order('business_date', { ascending: false })
        .order('created_at', { ascending: false });

      if (error) throw error;
      setMovements(data || []);
    } catch (err: any) {
      console.error('Error loading stock movements:', err);
    } finally {
      setMovementsLoading(false);
    }
  };

  useEffect(() => {
    if (canAccessStock) {
      loadData();
      loadMovements();
    }
  }, [canAccessStock]);

  // Map of item_id -> array of { location_id, location_name, location_code, quantity }
  const itemLocationStockMap = useMemo(() => {
    const map: Record<string, { location_id: string; location_name: string; location_code: string; quantity: number }[]> = {};
    locationStocks.forEach((s) => {
      if (!map[s.item_id]) map[s.item_id] = [];
      map[s.item_id].push({
        location_id: s.location_id,
        location_name: getLocalizedMasterName(s.location, locale) || (locale === 'hi' ? 'जगह' : 'Location'),
        location_code: s.location?.code || '',
        quantity: Number(s.quantity) || 0,
      });
    });
    return map;
  }, [locationStocks, locale]);

  // Lookup map: item_id -> { [location_id]: quantity }
  const itemLocQtyLookup = useMemo(() => {
    const lookup: Record<string, Record<string, number>> = {};
    locationStocks.forEach((s) => {
      if (!lookup[s.item_id]) lookup[s.item_id] = {};
      lookup[s.item_id][s.location_id] = Number(s.quantity) || 0;
    });
    return lookup;
  }, [locationStocks]);

  const handleToggleStatus = async (item: any) => {
    const current = item.is_active !== false;
    const next = !current;
    try {
      const { error } = await supabase
        .from('inventory_items')
        .update({ is_active: next, updated_at: new Date().toISOString() })
        .eq('id', item.item_id);
      if (error) throw error;
      loadData();
    } catch (err: any) {
      alert(
        locale === 'hi'
          ? `स्थिति नहीं बदल सकी: ${err.message}`
          : `Could not update status: ${err.message}`
      );
    }
  };

  // Separate consumable items from durable assets and uniforms
  const consumableItems = useMemo(() => {
    return items.filter(
      (i) => i.inventory_class === 'Food Raw Material' || i.inventory_class === 'Non-Food Consumable'
    );
  }, [items]);

  const physicalAssetItems = useMemo(() => {
    return items.filter((i) => i.inventory_class === 'Physical Asset');
  }, [items]);

  const uniformItems = useMemo(() => {
    return items.filter((i) => i.inventory_class === 'Uniform');
  }, [items]);

  // Primary consumable stock value (only costed items contribute to valuation)
  const consumableStockValue = useMemo(() => {
    return consumableItems
      .filter((i) => i.is_costed)
      .reduce((acc, i) => acc + (Number(i.current_stock_value) || 0), 0);
  }, [consumableItems]);

  // Secondary read-only indicators
  const physicalAssetsValue = useMemo(() => {
    return physicalAssetItems
      .filter((i) => i.is_costed)
      .reduce((acc, i) => acc + (Number(i.current_stock_value) || 0), 0);
  }, [physicalAssetItems]);

  const uniformsStockValue = useMemo(() => {
    return uniformItems
      .filter((i) => i.is_costed)
      .reduce((acc, i) => acc + (Number(i.current_stock_value) || 0), 0);
  }, [uniformItems]);

  // Lookup map: item_id / group_id -> string[] of aliases
  const itemAliasesMap = useMemo(() => {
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

  const lowStockCount = useMemo(() => {
    return consumableItems.filter(
      (i) => Number(i.current_quantity) <= Number(i.minimum_stock) && Number(i.minimum_stock) > 0 && i.is_active !== false
    ).length;
  }, [consumableItems]);

  const activeCount = useMemo(() => {
    return consumableItems.filter((i) => i.is_active !== false).length;
  }, [consumableItems]);

  const inactiveCount = useMemo(() => {
    return consumableItems.filter((i) => i.is_active === false).length;
  }, [consumableItems]);

  const stockSort = useTableSort();
  const movementSort = useTableSort();
  const [expandedSku,setExpandedSku] = useState('');
  const stockColumns = ['sku','item','category','qty','locations','minimum','maximum','wacCost','valuation','status'];
  const stockLabel = (key: string) => t(['minimum','maximum'].includes(key) ? 'inventory.catalogue.'+key : 'inventory.stock.table.'+key);
  const filteredItems = useMemo(() => {
    const q = search.trim();
    const tokens = q ? normalizeSearchTokens(q) : [];

    const filtered = consumableItems
      .map((item) => {
        const itemAliases = Array.from(
          new Set([
            ...(itemAliasesMap[item.item_id] || []),
            ...(item.group_id ? itemAliasesMap[item.group_id] || [] : []),
          ])
        );
        const canonicalName = formatInventoryItemDisplay(item, { locale }).canonicalName || getLocalizedMasterName(item, locale);
        const resolved = q
          ? resolveInventorySearchDisplay(
              {
                id: item.item_id,
                group_id: item.group_id,
                name: item.name,
                name_hi: item.name_hi,
                item_code: item.item_code,
              },
              canonicalName,
              q,
              itemAliasesMap
            )
          : {
              primaryName: canonicalName,
              canonicalSubtitle: null,
              secondaryAliases: [],
              isAliasPromoted: false,
              aliasMatch: { matchedAliases: [], primaryMatchedAlias: null, aliasOnlyMatch: false },
            };
        return {
          ...item,
          resolved_search: resolved,
          aliases: itemAliases,
        };
      })
      .filter((item) => {
        const matchesClass = filterClass === 'ALL' || item.inventory_class === filterClass;
        const matchesClassification =
          filterClassification === 'ALL' ||
          normalizeClassification(item.accounting_classification) === filterClassification;
        const matchesAbc = filterAbc === 'ALL' || (item.abc_class || 'routine_monitoring') === filterAbc;
        const matchesStatus =
          statusFilter === 'ALL' ||
          (statusFilter === 'ACTIVE' && item.is_active !== false) ||
          (statusFilter === 'INACTIVE' && item.is_active === false);

        let matchesSearch = true;
        if (tokens.length > 0) {
          const searchable = getSearchableItemText(item, itemAliasesMap).toLowerCase();
          matchesSearch = tokens.every((token) => searchable.includes(token));
        }

        // Location filter
        if (selectedLocationId !== 'ALL') {
          const locQty = itemLocQtyLookup[item.item_id]?.[selectedLocationId] || 0;
          if (hideZeroStock && locQty <= 0) return false;
        }

        return matchesClass && matchesClassification && matchesAbc && matchesStatus && matchesSearch;
      });
    return ordered(filtered,stockSort,i => {
      const qty = selectedLocationId === 'ALL' ? Number(i.current_quantity) : itemLocQtyLookup[i.item_id]?.[selectedLocationId] || 0;
      const measure = (n:number) => normalizedQuantity(n,i.unit_symbol);
      switch(stockSort.field) {
        case 'sku': return i.item_code;
        case 'item': return getLocalizedMasterName(i,locale);
        case 'category': return locale === 'hi' && i.category_name_hi || i.category_name;
        case 'qty': return measure(qty);
        case 'locations': return (itemLocationStockMap[i.item_id] || []).filter(l=>l.quantity>0).map(l=>l.location_code).sort().join(' ');
        case 'minimum': return measure(Number(i.minimum_stock));
        case 'maximum': return i.max_stock_level == null ? null : measure(Number(i.max_stock_level));
        case 'wacCost': return i.wac_cost == null ? null : Number(i.wac_cost)/measure(1);
        case 'valuation': return i.wac_cost == null ? null : qty * Number(i.wac_cost);
        case 'status': return Number(Number(i.minimum_stock)>0 && Number(i.current_quantity)<=Number(i.minimum_stock));
      }
    });
  }, [stockSort.field,stockSort.ascending,locale,itemLocationStockMap,consumableItems, filterClass, filterClassification, filterAbc, statusFilter, search, selectedLocationId, hideZeroStock, itemLocQtyLookup, itemAliasesMap]);

  const filteredMovements = useMemo(() => {
    const filtered = movements.filter((m) => {
      if (movementTypeFilter !== 'ALL' && m.movement_type !== movementTypeFilter) {
        return false;
      }
      if (movementItemFilter !== 'ALL' && m.item_id !== movementItemFilter) {
        return false;
      }
      if (movementLocationFilter !== 'ALL') {
        if (m.source_location_id !== movementLocationFilter && m.destination_location_id !== movementLocationFilter) {
          return false;
        }
      }
      if (movementSearch.trim()) {
        const q = movementSearch.toLowerCase();
        const itemName = m.item?.name?.toLowerCase() || '';
        const itemCode = m.item?.item_code?.toLowerCase() || '';
        const purpose = m.purpose?.toLowerCase() || '';
        const notes = m.notes?.toLowerCase() || '';
        if (!itemName.includes(q) && !itemCode.includes(q) && !purpose.includes(q) && !notes.includes(q)) {
          return false;
        }
      }
      return true;
    });
    return ordered(filtered,movementSort,m => {
      switch(movementSort.field) {
        case 'item': return getLocalizedMasterName(m.item,locale);
        case 'qty': return normalizedQuantity(Number(m.quantity),m.item?.unit?.symbol);
        case 'location': return [m.source_location?.code,m.destination_location?.code].filter(Boolean).join(' ');
        case 'date': return m.business_date;
        case 'type': return m.movement_type;
        case 'rate': return m.unit_cost == null ? null : Number(m.unit_cost)/normalizedQuantity(1,m.item?.unit?.symbol);
        case 'value': return m.total_value == null ? null : Number(m.total_value);
        case 'purpose': return m.purpose;
        default: return m.notes;
      }
    });
  }, [movementSort.field,movementSort.ascending,locale,movements, movementTypeFilter, movementItemFilter, movementLocationFilter, movementSearch]);

  const totalAdjustments = movements.filter((m) => m.movement_type === 'count_adjustment' || m.movement_type === 'physical_count_adjustment');
  const netAdjustmentValue = totalAdjustments.reduce(
    (sum, m) => sum + (Number(m.quantity) < 0 ? -Number(m.total_value) : Number(m.total_value)),
    0
  );
  const totalPurchasesLogged = movements.filter((m) => m.movement_type === 'purchase');
  const totalPurchasesValue = totalPurchasesLogged.reduce((sum, m) => sum + Number(m.total_value || 0), 0);
  const totalIssuesLogged = movements.filter((m) => m.movement_type === 'consumption_issue' || m.movement_type === 'issue');
  const totalIssuesValue = totalIssuesLogged.reduce((sum, m) => sum + Number(m.total_value || 0), 0);
  const totalTransfersLogged = movements.filter((m) => m.movement_type === 'transfer');

  const selectedLocationObj = locations.find((l) => l.id === selectedLocationId);

  if (!isTabAuthorized) {
    return (
      <div className="min-h-[50vh] flex items-center justify-center p-6">
        <div className="bg-white rounded-2xl border border-stone-200 shadow-xl p-8 max-w-md w-full text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600">
            <ShieldAlert className="h-8 w-8" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-stone-900">{t('common.app.accessRestricted')}</h2>
            <p className="text-xs text-stone-500 mt-1">
              {t('common.app.accessRestrictedDesc', {
                role: activeRole,
                path: `/inventory?tab=${effectiveTopTab}`,
              })}
            </p>
            <p className="text-[11px] text-stone-400 mt-2 font-mono">
              {t('common.app.requiredPermission', {
                permission: effectiveTopTab === 'stock' ? 'inventory.stock' : 'inventory.assets',
              })}
            </p>
          </div>
          <div className="pt-2">
            <Button
              variant="amber"
              size="sm"
              onClick={() => {
                if (canAccessStock) router.push('/inventory?tab=stock');
                else if (canAccessAssets) router.push('/inventory?tab=assets');
                else router.push('/dashboard');
              }}
              className="gap-2 mx-auto"
            >
              <ArrowLeft className="h-4 w-4" /> {t('common.app.returnToCommandCenter')}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 min-w-0">
      {/* Top-Level Navigation: [ Inventory ] [ Physical Assets ] [ Theo-vs-Act Variance ] */}
      {((canAccessStock && canAccessAssets) || (canAccessStock && canViewVariance)) && (
        <div className="overflow-x-auto scrollbar-none -mx-2 px-2 sm:mx-0 sm:px-0">
          <div
            role="tablist"
            onKeyDown={(e) => {
              const keys = [
                canAccessStock ? ('stock' as const) : null,
                canAccessAssets ? ('assets' as const) : null,
                canViewVariance ? ('variance' as const) : null,
              ].filter((x): x is 'stock' | 'assets' | 'variance' => Boolean(x));
              handleTabListKeyDown(e, keys, topTab as any, (next) => {
                router.push(`/inventory?tab=${next}`);
              });
            }}
            className="flex border-b border-stone-200 bg-white rounded-t-xl min-w-max shadow-xs"
          >
            {canAccessStock && (
              <button
                type="button"
                role="tab"
                data-tab-key="stock"
                aria-selected={topTab === 'stock'}
                onClick={() => {
                  router.push('/inventory?tab=stock');
                }}
                className={`flex items-center gap-2 py-3 px-6 text-sm font-bold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  topTab === 'stock'
                    ? 'border-amber-600 text-amber-800 bg-amber-50/50'
                    : 'border-transparent text-stone-500 hover:text-stone-800'
                }`}
              >
                <Package className="h-4 w-4" />
                {t('inventory.stock.topTabs.stock')}
              </button>
            )}

            {canAccessAssets && (
              <button
                type="button"
                role="tab"
                data-tab-key="assets"
                aria-selected={topTab === 'assets'}
                onClick={() => {
                  router.push('/inventory?tab=assets');
                }}
                className={`flex items-center gap-2 py-3 px-6 text-sm font-bold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  topTab === 'assets'
                    ? 'border-amber-600 text-amber-800 bg-amber-50/50'
                    : 'border-transparent text-stone-500 hover:text-stone-800'
                }`}
              >
                <Layers className="h-4 w-4" />
                {t('inventory.stock.topTabs.assets')}
              </button>
            )}

            {canViewVariance && (
              <button
                type="button"
                role="tab"
                data-tab-key="variance"
                aria-selected={topTab === 'variance'}
                onClick={() => {
                  router.push('/inventory?tab=variance');
                }}
                className={`flex items-center gap-2 py-3 px-6 text-sm font-bold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  topTab === 'variance'
                    ? 'border-amber-600 text-amber-800 bg-amber-50/50'
                    : 'border-transparent text-stone-500 hover:text-stone-800'
                }`}
              >
                <Scale className="h-4 w-4" />
                {t('inventory.stock.topTabs.variance')}
              </button>
            )}
          </div>
        </div>
      )}

      {topTab === 'assets' ? (
        <PhysicalAssetsView />
      ) : topTab === 'variance' ? (
        <InventoryVarianceView />
      ) : (
        <>
          {/* Page Header */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-stone-900 flex items-center gap-2">
                <Package className="h-6 w-6 text-amber-600" />
                {t('inventory.stock.title')}
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setEditingItem(null);
                  setItemModalOpen(true);
                }}
                className="gap-1.5 bg-amber-600 hover:bg-amber-700 text-white"
              >
                <Plus className="h-4 w-4" /> {t('inventory.stock.addItem')}
              </Button>

              <Button
                variant="outline"
                size="sm"
                onClick={() => setUnitModalOpen(true)}
                className="gap-1.5"
              >
                <Scale className="h-4 w-4 text-stone-500" /> {t('inventory.stock.units')}
              </Button>

              <Link href="/inventory/issues">
                <Button variant="outline" size="sm" className="gap-1.5 text-stone-700">
                  <ArrowRightLeft className="h-4 w-4 text-amber-600" /> {t('inventory.stock.issuesAndTransfers')}
                </Button>
              </Link>

              <Link href="/inventory/count">
                <Button variant="outline" size="sm" className="gap-1.5 text-stone-700">
                  <ClipboardList className="h-4 w-4 text-stone-500" /> {t('inventory.stock.stockAudit')}
                </Button>
              </Link>

              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  loadData();
                  loadMovements();
                }}
                title={t('inventory.stock.refresh')}
              >
                <RefreshCw className={`h-4 w-4 text-stone-600 ${loading || movementsLoading ? 'animate-spin' : ''}`} />
              </Button>
            </div>
          </div>

          {/* Subordinate Tabs: [ Catalog ] [ Movements ] */}
          <div className="overflow-x-auto scrollbar-none -mx-2 px-2 sm:mx-0 sm:px-0">
            <div
              role="tablist"
              onKeyDown={(e) => {
                handleTabListKeyDown(e, ['catalog', 'movements'] as const, subTab, (next) => {
                  setSubTab(next);
                  router.push(next === 'movements' ? '/inventory?tab=stock&subtab=movements' : '/inventory?tab=stock');
                });
              }}
              className="flex border-b border-stone-200 bg-white rounded-t-xl min-w-max"
            >
              <button
                type="button"
                role="tab"
                data-tab-key="catalog"
                aria-selected={subTab === 'catalog'}
                onClick={() => {
                  setSubTab('catalog');
                  router.push('/inventory?tab=stock');
                }}
                className={`flex items-center gap-2 py-2.5 px-4 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  subTab === 'catalog'
                    ? 'border-amber-600 text-amber-800 bg-amber-50/50'
                    : 'border-transparent text-stone-500 hover:text-stone-800'
                }`}
              >
                <Package className="h-3.5 w-3.5" />
                {t('inventory.stock.tabs.catalog', { count: consumableItems.length })}
              </button>

              <button
                type="button"
                role="tab"
                data-tab-key="movements"
                aria-selected={subTab === 'movements'}
                onClick={() => {
                  setSubTab('movements');
                  router.push('/inventory?tab=stock&subtab=movements');
                }}
                className={`flex items-center gap-2 py-2.5 px-4 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  subTab === 'movements'
                    ? 'border-amber-600 text-amber-800 bg-amber-50/50'
                    : 'border-transparent text-stone-500 hover:text-stone-800'
                }`}
              >
                <ArrowRightLeft className="h-3.5 w-3.5" />
                {t('inventory.stock.tabs.movements', { count: movements.length })}
              </button>
            </div>
          </div>

          {subTab === 'catalog' ? (
            <>
              {/* Catalog KPI Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <Card>
                  <CardHeader className="pb-3">
                    <CardDescription className="flex items-center justify-between">
                      <span>{t('inventory.stock.kpi.totalValuation')}</span>
                      <span className="text-[10px] text-stone-400 font-medium">({t('inventory.stock.secondaryKpi.consumableNote')})</span>
                    </CardDescription>
                    <div className="text-2xl font-bold text-stone-900 mt-1">
                      {!hasCostAccess ? (
                        <span className="font-mono text-stone-400">🔒 ***</span>
                      ) : (
                        formatINR(consumableStockValue)
                      )}
                    </div>
                    <div className="text-[11px] text-stone-500 mt-1.5 pt-1.5 border-t border-stone-100 flex items-center justify-between gap-1 flex-wrap">
                      {!hasCostAccess ? (
                        <span className="text-stone-400 font-mono">🔒 {locale === 'hi' ? 'रेट छुपा है' : 'Cost hidden'}</span>
                      ) : (
                        <>
                          <span>{t('inventory.stock.secondaryKpi.assetsValue', { val: formatINR(physicalAssetsValue) })}</span>
                          <span>•</span>
                          <span>{t('inventory.stock.secondaryKpi.uniformsValue', { val: formatINR(uniformsStockValue) })}</span>
                        </>
                      )}
                    </div>
                  </CardHeader>
                </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardDescription>{t('inventory.stock.kpi.locations')}</CardDescription>
                <div className="text-2xl font-bold text-stone-900 mt-1 flex items-center gap-1.5">
                  <MapPin className="h-5 w-5 text-amber-600" />
                  {t('inventory.stock.kpi.locationsCount', { count: locations.length })}
                </div>
              </CardHeader>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardDescription>{t('inventory.stock.kpi.lowStock')}</CardDescription>
                <div className={`text-2xl font-bold mt-1 ${lowStockCount > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                  {lowStockCount > 0 ? t('inventory.stock.kpi.belowMin', { count: lowStockCount }) : t('inventory.stock.statuses.sufficient')}
                </div>
              </CardHeader>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardDescription>{t('inventory.stock.kpi.totalItems')}</CardDescription>
                <div className="text-xl font-bold text-stone-800 mt-1">
                  {activeCount} <span className="text-xs font-normal text-emerald-600">{t('inventory.stock.statuses.active')}</span>
                  {inactiveCount > 0 && (
                    <> / {inactiveCount} <span className="text-xs font-normal text-stone-400">{t('inventory.stock.statuses.inactive')}</span></>
                  )}
                </div>
              </CardHeader>
            </Card>
          </div>

          {/* Catalog Location Filter & Toolbar */}
          <div className="bg-white p-3.5 border border-stone-200 rounded-xl space-y-3 text-xs shadow-xs">
            {/* Top Row: Location Selector & Quick Filter Pills */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              {/* Location Selector */}
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-stone-700 flex items-center gap-1.5 shrink-0">
                  <MapPin className="h-4 w-4 text-amber-600" /> {t('inventory.stock.locationLabel')}
                </span>
                <SearchableSelect
                  size="sm"
                  className="w-56"
                  value={selectedLocationId}
                  onChange={setSelectedLocationId}
                  options={[
                    { value: 'ALL', label: `🏢 ${t('inventory.stock.allLocations')}` },
                    ...locations.map((loc) => ({
                      value: loc.id,
                      label: `📍 ${getLocalizedMasterName(loc, locale)} (${loc.code})`,
                    })),
                  ]}
                />

                {selectedLocationId !== 'ALL' && (
                  <label className="flex items-center gap-1.5 text-stone-600 text-[11px] ml-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hideZeroStock}
                      onChange={(e) => setHideZeroStock(e.target.checked)}
                      className="rounded border-stone-300 text-amber-600 focus:ring-amber-500"
                    />
                    {t('inventory.stock.hideZeroStock')}
                  </label>
                )}
              </div>

              {/* Status Filter Toggle */}
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1 bg-stone-100 p-0.5 rounded-lg border border-stone-200 shrink-0">
                  {(['ALL', 'ACTIVE', 'INACTIVE'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setStatusFilter(st)}
                      className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer ${
                        statusFilter === st
                          ? 'bg-white text-stone-900 shadow-xs'
                          : 'text-stone-500 hover:text-stone-800'
                      }`}
                    >
                      {st === 'ALL' ? t('common.all') : st === 'ACTIVE' ? t('inventory.stock.statuses.active') : t('inventory.stock.statuses.inactive')}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Bottom Row: Category Class Pills, ABC Pills & Search Bar */}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-stone-100">
              <div className="flex items-center gap-1.5 w-full sm:w-auto overflow-x-auto pb-1 sm:pb-0 flex-wrap">
                {['ALL', 'Food Raw Material', 'Non-Food Consumable'].map((cls) => (
                  <button
                    key={cls}
                    onClick={() => setFilterClass(cls)}
                    className={`px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer shrink-0 ${
                      filterClass === cls
                        ? 'bg-amber-600 text-white shadow-xs'
                        : 'bg-stone-100 text-stone-700 hover:bg-stone-200'
                    }`}
                  >
                    {cls === 'ALL' ? t('common.all') : t(`inventory.stock.classes.${cls}`, { defaultValue: cls })}
                  </button>
                ))}

                <div className="h-5 w-px bg-stone-300 mx-1 shrink-0 hidden sm:block" />

                <SearchableSelect
                  size="sm"
                  className="w-52"
                  value={filterClassification}
                  onChange={setFilterClassification}
                  aria-label={t('inventory.modal.classification')}
                  options={[
                    { value: 'ALL', label: `${t('inventory.modal.classification')}: ${t('common.all')}` },
                    ...ACCOUNTING_CLASSIFICATIONS.map((ac) => ({
                      value: ac,
                      label: t(`inventory.modal.classifications.${ac}`),
                    })),
                  ]}
                />

                <div className="h-5 w-px bg-stone-300 mx-1 shrink-0 hidden sm:block" />

                {[
                  { id: 'ALL', label: t('inventory.abc.filterAll') },
                  { id: 'high_control', label: t('inventory.abc.filterHigh') },
                  { id: 'frequent_monitoring', label: t('inventory.abc.filterFrequent') },
                  { id: 'routine_monitoring', label: t('inventory.abc.filterRoutine') },
                ].map((abc) => (
                  <button
                    key={abc.id}
                    onClick={() => setFilterAbc(abc.id)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                      filterAbc === abc.id
                        ? 'bg-stone-900 text-white shadow-xs'
                        : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                    }`}
                  >
                    {abc.label}
                  </button>
                ))}
              </div>

              <div className="relative w-full min-w-48 flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-stone-400" />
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
                  placeholder={t('inventory.stock.searchPlaceholder')}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-stone-200 text-stone-900 text-xs focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>
          </div>

          {/* Stock Catalog Table */}
          <Card>
            <CardHeader>
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <CardTitle>
                    {t('inventory.stock.itemsCount', { count: filteredItems.length })}
                    {selectedLocationObj && (
                      <span className="ml-2 text-xs font-normal text-amber-700 bg-amber-50 px-2 py-0.5 rounded-md border border-amber-200">
                        {t('inventory.stock.locationBadge', { name: getLocalizedMasterName(selectedLocationObj, locale) })}
                      </span>
                    )}
                  </CardTitle>
                </div>
              </div>
            </CardHeader>
            <CardContent className="pt-0">
              {loading ? (
                <div className="py-12 text-center text-stone-400 text-xs flex items-center justify-center gap-2">
                  <RefreshCw className="h-4 w-4 animate-spin text-amber-600" /> {t('inventory.stock.loadingInventory')}
                </div>
              ) : filteredItems.length === 0 ? (
                <div className="py-12 text-center text-stone-400 text-xs">{t('inventory.stock.noItemsFound')}</div>
              ) : (
                <div>
                  <div className="mb-2 flex justify-end gap-2 text-xs">
                    <SearchableSelect
                      size="xs"
                      searchable={false}
                      className="w-40"
                      value={stockSort.field}
                      aria-label={t('purchases.discovery.sort')}
                      onChange={stockSort.change}
                      placeholder={t('purchases.discovery.sort')}
                      options={[
                        { value: '', label: t('purchases.discovery.sort') },
                        ...stockColumns.map((k) => ({ value: k, label: stockLabel(k) })),
                      ]}
                    />
                    {stockSort.field && <button onClick={()=>stockSort.change(stockSort.field)} aria-label={t('purchases.discovery.sort')}>{stockSort.ascending?'↑':'↓'}</button>}
                  </div>
                  <table className="block w-full text-left text-sm md:table">
                    <thead className="hidden bg-stone-50 text-xs text-stone-500 md:table-header-group"><tr>
                      {['item','category','qty','wacCost','valuation','status'].map(k=><SortHeader key={k} field={k} sort={stockSort} className="p-2">{stockLabel(k)}</SortHeader>)}
                    </tr></thead>
                    <tbody className="block md:table-row-group">{filteredItems.map(i=>{
                      const isActive=i.is_active!==false;
                      const qty=selectedLocationId==='ALL'?Number(i.current_quantity):itemLocQtyLookup[i.item_id]?.[selectedLocationId] || 0;
                      const rawUnitSymbol=i.unit_symbol || '';
                      const rawUnitSymbolHi=i.unit_symbol_hi || null;
                      const disp=formatInventoryItemDisplay(i,{locale});
                      const category=locale==='hi' && i.category_name_hi || i.category_name;
                      const low=Number(i.minimum_stock)>0 && Number(i.current_quantity)<=Number(i.minimum_stock);
                      const open=expandedSku===i.item_id;
                      const resolvedSearch = i.resolved_search;
                      const q = search.trim();
                      return <Fragment key={i.item_id}><tr className={`grid grid-cols-2 items-baseline gap-1 border-t border-stone-100 py-2 md:table-row ${!isActive?'opacity-60':''}`}>
                        <td className="col-span-2 py-1 md:w-[30%] md:p-2"><button
                          type="button"
                          data-inventory-row-trigger="true"
                          className="text-left focus:outline-none focus:ring-2 focus:ring-amber-500/40 rounded"
                          aria-expanded={open}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                              e.preventDefault();
                              const triggers = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-inventory-row-trigger="true"]'));
                              const idx = triggers.indexOf(e.currentTarget);
                              if (idx !== -1 && triggers.length > 0) {
                                const next = e.key === 'ArrowDown' ? (idx + 1) % triggers.length : (idx - 1 + triggers.length) % triggers.length;
                                triggers[next]?.focus();
                              }
                            }
                          }}
                          onClick={()=>setExpandedSku(open?'':i.item_id)}>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-stone-900">
                              {q && resolvedSearch
                                ? highlightMatchSegments(resolvedSearch.primaryName, q).map((seg, sIdx) =>
                                    seg.highlight ? <mark key={sIdx} className="bg-amber-200/90 text-stone-950 rounded px-0.5">{seg.text}</mark> : <span key={sIdx}>{seg.text}</span>
                                  )
                                : (disp.canonicalName || getLocalizedMasterName(i,locale))}
                            </span>
                            {disp.brandLabel && <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">{disp.brandLabel}</span>}
                          </div>
                          {resolvedSearch?.isAliasPromoted && resolvedSearch.canonicalSubtitle ? (
                            <div className="text-xs text-stone-600 font-medium">
                              {resolvedSearch.canonicalSubtitle} <small className="font-mono text-amber-700">· {i.item_code} {open?'▴':'▾'}</small>
                            </div>
                          ) : (
                            <small className="block font-mono text-amber-700">{i.item_code} {open?'▴':'▾'}</small>
                          )}</button></td>
                        <td className="text-xs text-stone-600 md:p-2">
                          <div>{category}</div>
                          {i.accounting_classification && (
                            <span className="mt-0.5 inline-block rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-semibold text-stone-700 border border-stone-200">
                              {t(`inventory.modal.classifications.${normalizeClassification(i.accounting_classification)}`, { defaultValue: i.accounting_classification })}
                            </span>
                          )}
                        </td>
                        <td className="font-semibold whitespace-nowrap tabular-nums md:p-2">{formatSmartQty(qty,rawUnitSymbol,locale,rawUnitSymbolHi)}</td>
                        <td className="text-xs tabular-nums md:p-2">{!hasCostAccess?'🔒':!i.is_costed?t('inventory.catalogue.uncosted'):formatSmartRate(Number(i.wac_cost),rawUnitSymbol,locale,{unitSymbolHi:rawUnitSymbolHi})}</td>
                        <td className="tabular-nums md:p-2">{!hasCostAccess?'🔒':i.is_costed?formatINR(qty*Number(i.wac_cost)):'—'}</td>
                        <td className="md:p-2"><Badge variant={low?'danger':'success'}>{t(`inventory.stock.statuses.${low?'low':'sufficient'}`)}</Badge></td>
                      </tr>
                      {open && <tr className="block md:table-row"><td colSpan={6} className="block bg-stone-50 p-3 md:table-cell">
                        <div className="flex flex-wrap items-center gap-3 text-xs"><Link className="font-semibold text-amber-800 underline" href={`/inventory/${i.item_id}`}>{i.item_code}</Link>
                          <span>{t('inventory.stock.table.minMax')} {formatSmartQty(Number(i.minimum_stock),rawUnitSymbol,locale,rawUnitSymbolHi)} / {i.max_stock_level==null?'—':formatSmartQty(Number(i.max_stock_level),rawUnitSymbol,locale,rawUnitSymbolHi)}</span>
                          <span>{t(`inventory.abc.${i.abc_class==='high_control'?'highControlShort':i.abc_class==='frequent_monitoring'?'frequentShort':'routineShort'}`)}</span>
                          {(itemLocationStockMap[i.item_id] || []).filter(l=>l.quantity!==0).map(l=><span key={l.location_id}>{l.location_code} · {formatSmartQty(l.quantity,rawUnitSymbol,locale,rawUnitSymbolHi)}</span>)}
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-1">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => setSelectedMovementItem(i)}
                                  className="h-7 px-2 text-stone-600 hover:text-amber-700"
                                  title={t('inventory.stock.actions.viewLedger')}
                                >
                                  <History className="h-3.5 w-3.5 mr-1 text-amber-600" /> {t('inventory.stock.table.ledger')}
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setEditingItem(i);
                                    setItemModalOpen(true);
                                  }}
                                  className="h-7 px-2 text-stone-600 hover:text-stone-900"
                                  title={t('inventory.stock.table.edit')}
                                >
                                  <Edit2 className="h-3.5 w-3.5 mr-1" /> {t('inventory.stock.table.edit')}
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setItemToMerge(i);
                                    setMergeModalOpen(true);
                                  }}
                                  className="h-7 px-2 text-stone-600 hover:text-amber-700"
                                  title={t('inventory.stock.actions.mergeDuplicate')}
                                >
                                  <GitMerge className="h-3.5 w-3.5 mr-1 text-amber-600" /> {t('inventory.stock.table.merge')}
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => handleToggleStatus(i)}
                                  className={`h-7 px-2 ${
                                    isActive
                                      ? 'text-rose-600 hover:text-rose-700 hover:bg-rose-50'
                                      : 'text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50'
                                  }`}
                                  title={isActive ? t('inventory.stock.actions.deactivate') : t('inventory.stock.actions.activate')}
                                >
                                  <Power className="h-3.5 w-3.5" />
                                </Button>
                              </div>
                      </td></tr>}</Fragment>;
                    })}</tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      ) : (
        <>
          {/* Movement Ledger KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <Card>
              <CardHeader className="pb-3">
                <CardDescription>{t('inventory.stock.kpi.movements')}</CardDescription>
                <div className="text-2xl font-bold text-stone-900 mt-1">{movements.length}</div>
              </CardHeader>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardDescription>{t('inventory.stock.kpi.countAudits')}</CardDescription>
                <div className="text-2xl font-bold text-amber-700 mt-1">
                  {totalAdjustments.length} <span className="text-xs font-normal text-stone-500">{t('inventory.stock.postings', { count: totalAdjustments.length })}</span>
                </div>
              </CardHeader>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardDescription>{t('inventory.stock.kpi.purchases')}</CardDescription>
                <div className="text-2xl font-bold text-emerald-700 mt-1">{formatINR(totalPurchasesValue)}</div>
              </CardHeader>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardDescription>{t('inventory.stock.kpi.transfersAndIssues')}</CardDescription>
                <div className="text-2xl font-bold text-blue-700 mt-1">
                  {totalTransfersLogged.length} <span className="text-xs font-normal text-stone-500">{t('inventory.stock.transferCount', { count: totalTransfersLogged.length })}</span> / {totalIssuesLogged.length} <span className="text-xs font-normal text-stone-500">{t('inventory.stock.issueCount', { count: totalIssuesLogged.length })}</span>
                </div>
              </CardHeader>
            </Card>
          </div>

          {/* Movement Filters */}
          <div className="space-y-3 bg-white p-3.5 border border-stone-200 rounded-xl text-xs shadow-xs">
            {/* Quick Movement Type Buttons */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1 sm:pb-0">
              <span className="text-xs font-semibold text-stone-500 shrink-0 mr-1">{t('inventory.stock.movementFilter.type')}</span>
              {[
                { id: 'ALL', labelKey: 'inventory.stock.movementFilter.allMovements' },
                { id: 'count_adjustment', labelKey: 'inventory.stock.movementFilter.countAudits' },
                { id: 'purchase', labelKey: 'inventory.stock.movementFilter.purchases' },
                { id: 'transfer', labelKey: 'inventory.stock.movementFilter.transfers' },
                { id: 'consumption_issue', labelKey: 'inventory.stock.movementFilter.storeIssues' },
                { id: 'sale', labelKey: 'inventory.stock.movementFilter.directSales' },
                { id: 'breakage', labelKey: 'inventory.stock.movementFilter.breakageLoss' },
                { id: 'opening', labelKey: 'inventory.stock.movementFilter.opening' },
                { id: 'wastage', labelKey: 'inventory.stock.movementFilter.wastage' },
              ].map((mType) => (
                <button
                  key={mType.id}
                  onClick={() => setMovementTypeFilter(mType.id)}
                  className={`px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer shrink-0 ${
                    movementTypeFilter === mType.id
                      ? 'bg-amber-600 text-white shadow-xs'
                      : 'bg-stone-100 text-stone-700 hover:bg-stone-200'
                  }`}
                >
                  {t(mType.labelKey)}
                </button>
              ))}
            </div>

            {/* Filter Bar Row: Item, Location & Search */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-stone-100">
              {/* Location Filter */}
              <div className="flex items-center gap-1.5">
                <span className="text-stone-500 font-medium shrink-0">{t('inventory.stock.locationLabel')}</span>
                <SearchableSelect
                  size="sm"
                  value={movementLocationFilter}
                  onChange={setMovementLocationFilter}
                  options={[
                    { value: 'ALL', label: t('inventory.stock.allLocations') },
                    ...locations.map((l) => ({
                      value: l.id,
                      label: `${l.name} (${l.code})`,
                    })),
                  ]}
                />
              </div>

              {/* Item Filter Dropdown */}
              <div className="flex items-center gap-1.5">
                <span className="text-stone-500 font-medium shrink-0">{t('inventory.stock.itemLabel')}</span>
                <SearchableSelect
                  size="sm"
                  value={movementItemFilter}
                  onChange={setMovementItemFilter}
                  options={[
                    { value: 'ALL', label: t('inventory.stock.allItems') },
                    ...items.map((i) => ({
                      value: i.item_id,
                      label: `${i.name} (${i.item_code})`,
                    })),
                  ]}
                />
              </div>

              {/* Search Bar */}
              <div className="relative w-full">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-stone-400" />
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
                  placeholder={t('inventory.stock.searchMovementPlaceholder')}
                  value={movementSearch}
                  onChange={(e) => setMovementSearch(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-stone-200 text-xs text-stone-900 placeholder-stone-400 focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>
          </div>

          {/* Movement Ledger Table */}
          <Card>
            <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-stone-100">
              <div>
                <CardTitle>{t('inventory.stock.tabs.movements', { count: filteredMovements.length })}</CardTitle>
              </div>
              <Link href="/inventory/count">
                <Button variant="outline" size="sm" className="gap-1.5 text-stone-700">
                  <ClipboardList className="h-3.5 w-3.5 text-amber-600" /> {t('inventory.stock.newStockAudit')}
                </Button>
              </Link>
            </CardHeader>
            <CardContent className="pt-0">
              {movementsLoading ? (
                <div className="py-12 text-center text-stone-400 text-xs flex items-center justify-center gap-2">
                  <RefreshCw className="h-4 w-4 animate-spin text-amber-600" /> {t('inventory.stock.loadingMovements')}
                </div>
              ) : filteredMovements.length === 0 ? (
                <div className="py-12 text-center text-stone-500 text-xs">
                  {t('inventory.stock.noMovementsFound')}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-stone-200 text-stone-500 font-semibold bg-stone-50/50">
                        <SortHeader className="py-2.5 px-3" field="date" sort={movementSort}>{t('inventory.stock.movementColumns.date')}</SortHeader>
                        <SortHeader className="py-2.5 px-3" field="item" sort={movementSort}>{t('inventory.stock.movementColumns.item')}</SortHeader>
                        <SortHeader className="py-2.5 px-3 text-center" field="type" sort={movementSort}>{t('inventory.stock.movementColumns.type')}</SortHeader>
                        <SortHeader className="py-2.5 px-3" field="location" sort={movementSort}>{t('inventory.stock.movementColumns.location')}</SortHeader>
                        <SortHeader className="py-2.5 px-3 text-right" field="qty" sort={movementSort}>{t('inventory.stock.movementColumns.qty')}</SortHeader>
                        <SortHeader className="py-2.5 px-3 text-right" field="rate" sort={movementSort}>{t('inventory.stock.movementColumns.rate')}</SortHeader>
                        <SortHeader className="py-2.5 px-3 text-right" field="value" sort={movementSort}>{t('inventory.stock.movementColumns.value')}</SortHeader>
                        <SortHeader className="py-2.5 px-3" field="purpose" sort={movementSort}>{t('inventory.stock.movementColumns.purpose')}</SortHeader>
                        <SortHeader className="py-2.5 px-3" field="notesRef" sort={movementSort}>{t('inventory.stock.movementColumns.notesRef')}</SortHeader>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {filteredMovements.map((m) => {
                        const qty = Number(m.quantity) || 0;
                        const rawUnitSymbol = m.item?.unit?.symbol || (locale === 'hi' ? 'इकाई' : 'units');
                        const rawUnitSymbolHi = m.item?.unit?.symbol_hi || null;
                        const mDisp = formatInventoryItemDisplay(m.item, { locale });

                        return (
                          <tr key={m.id} className="hover:bg-stone-50/80 transition-colors">
                            <td className="py-3 px-3 font-mono text-stone-600 whitespace-nowrap">
                              {m.business_date}
                            </td>
                            <td className="py-3 px-3">
                              <div className="flex flex-wrap items-center gap-1.5 font-semibold text-stone-900">
                                <span>{mDisp.canonicalName || getLocalizedMasterName(m.item, locale) || 'Unknown Item'}</span>
                                {mDisp.brandLabel && <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">{mDisp.brandLabel}</span>}
                              </div>
                              <div className="font-mono text-[10px] text-stone-400">{m.item?.item_code}</div>
                            </td>
                            <td className="py-3 px-3 text-center whitespace-nowrap">
                              {getMovementBadge(m.movement_type, t)}
                            </td>
                            <td className="py-3 px-3 whitespace-nowrap">
                              {m.source_location && m.destination_location ? (
                                <div className="flex items-center gap-1 font-mono text-[11px] text-stone-700">
                                  <span className="font-bold text-amber-800">{m.source_location.code}</span>
                                  <ArrowRightLeft className="h-3 w-3 text-stone-400" />
                                  <span className="font-bold text-emerald-800">{m.destination_location.code}</span>
                                </div>
                              ) : m.destination_location ? (
                                <div className="font-mono text-[11px] text-emerald-700">
                                  ➔ <span className="font-bold">{m.destination_location.code}</span> ({getLocalizedMasterName(m.destination_location, locale)})
                                </div>
                              ) : m.source_location ? (
                                <div className="font-mono text-[11px] text-amber-800">
                                  <span className="font-bold">{m.source_location.code}</span> ➔
                                </div>
                              ) : (
                                <span className="text-stone-400 font-mono text-[10px]">—</span>
                              )}
                            </td>
                            <td className="py-3 px-3 text-right font-mono font-bold whitespace-nowrap">
                              <span className={qty > 0 ? 'text-emerald-700' : qty < 0 ? 'text-rose-600' : 'text-stone-700'}>
                                {qty > 0 ? '+' : ''}{formatSmartQty(qty, rawUnitSymbol, locale, rawUnitSymbolHi)}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-right text-stone-700 font-medium whitespace-nowrap">
                              {m.unit_cost == null ? '—' : formatSmartRate(Number(m.unit_cost), rawUnitSymbol, locale, { forQty: qty, unitSymbolHi: rawUnitSymbolHi })}
                            </td>
                            <td className="py-3 px-3 text-right font-bold text-stone-900 whitespace-nowrap">
                              {formatINR(Number(m.total_value) || 0)}
                            </td>
                            <td className="py-3 px-3 text-stone-700 max-w-[200px]">
                              <div className="font-medium truncate">{m.purpose || '—'}</div>
                            </td>
                            <td className="py-3 px-3 text-stone-500 max-w-[220px]">
                              <div className="text-[11px] truncate" title={m.notes || ''}>
                                {m.notes || (m.reference_type ? `${m.reference_type}` : '—')}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      {/* Modals */}
      <ItemModal
        isOpen={itemModalOpen}
        onClose={() => {
          setItemModalOpen(false)
          setEditingItem(null)
        }}
        item={editingItem}
        onSaved={() => {
          setItemModalOpen(false)
          setEditingItem(null)
          loadData()
          loadMovements()
        }}
      />

      {mergeModalOpen && itemToMerge && (
        <MergeItemModal
          isOpen={mergeModalOpen}
          onClose={() => {
            setMergeModalOpen(false);
            setItemToMerge(null);
          }}
          sourceItem={itemToMerge}
          items={items}
          aliases={aliases}
          onMerged={() => {
            loadData();
            loadMovements();
          }}
        />
      )}

      <UnitModal
        isOpen={unitModalOpen}
        onClose={() => setUnitModalOpen(false)}
        onUpdated={() => {
          loadData()
          loadMovements()
        }}
      />

      <ItemMovementDrawer
        isOpen={Boolean(selectedMovementItem)}
        onClose={() => setSelectedMovementItem(null)}
        item={selectedMovementItem}
      />
        </>
      )}
    </div>
  );
}

export default function InventoryPage() {
  const { t } = useI18n();

  return (
    <Suspense
      fallback={
        <div className="py-16 text-center text-stone-400 text-xs flex items-center justify-center gap-2">
          <RefreshCw className="h-4 w-4 animate-spin text-amber-600" />
          {t('inventory.stock.loadingCentral')}
        </div>
      }
    >
      <InventoryContent />
    </Suspense>
  );
}
