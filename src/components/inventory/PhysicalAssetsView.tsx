'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { createClient } from '@/lib/supabase/client';
import { formatINR, getTodayBusinessDate } from '@/lib/utils';
import { AssetDetailModal } from '@/components/inventory/AssetDetailModal';
import { ItemModal } from '@/components/inventory/ItemModal';
import { DeleteAssetModal } from '@/components/inventory/DeleteAssetModal';
import { useAppRole } from '@/components/layout/AppShell';
import {
  Layers,
  RefreshCw,
  CheckCircle,
  AlertCircle,
  MapPin,
  Search,
  ArrowRight,
  Pencil,
  Trash2,
  RotateCcw,
  Archive,
} from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName, getLocalizedMasterSymbol } from '@/lib/i18n/master-data';

export function PhysicalAssetsView() {
  const { t, locale } = useI18n();
  const { role } = useAppRole();
  const isAdmin = role?.toLowerCase() === 'admin';
  const supabase = createClient();
  const [businessDate] = useState(getTodayBusinessDate());
  const [assets, setAssets] = useState<any[]>([]);
  const [locations, setLocations] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedLocationId, setSelectedLocationId] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [selectedAssetForModal, setSelectedAssetForModal] = useState<any | null>(null);
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [editingAsset, setEditingAsset] = useState<any | null>(null);
  const [deletingAsset, setDeletingAsset] = useState<any | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      // 1. Fetch Locations
      const { data: locData } = await supabase
        .from('inventory_locations')
        .select('*')
        .eq('is_active', true)
        .order('name');
      setLocations(locData || []);

      // 2. Fetch Physical Assets with unit, category, and location-level stocks
      const { data: aData, error: aError } = await supabase
        .from('inventory_items')
        .select(`
          *,
          unit:units!inventory_items_unit_id_fkey(symbol, symbol_hi, name, name_hi),
          category:inventory_categories(name, name_hi),
          location_stocks:item_location_stocks(
            id, quantity, location_id,
            location:inventory_locations(id, name, name_hi, code, location_type)
          )
        `)
        .eq('inventory_class', 'Physical Asset')
        .order('name');

      if (aError) throw aError;

      // 3. Fetch Asset Status Ledger (Breakage, Loss, Repair)
      const { data: statusData } = await supabase
        .from('physical_asset_status_ledger')
        .select('*');

      // Process asset summaries
      const processedAssets = (aData || []).map((asset: any) => {
        const itemStatusEvents = (statusData || []).filter((s: any) => s.item_id === asset.id);
        const brokenTotal = itemStatusEvents
          .filter((s: any) => s.event_type === 'breakage')
          .reduce((sum: number, s: any) => sum + Number(s.quantity || 0), 0);
        const repairedTotal = itemStatusEvents
          .filter((s: any) => s.event_type === 'repair')
          .reduce((sum: number, s: any) => sum + Number(s.quantity || 0), 0);
        const lostTotal = itemStatusEvents
          .filter((s: any) => s.event_type === 'loss')
          .reduce((sum: number, s: any) => sum + Number(s.quantity || 0), 0);

        const netBroken = Math.max(0, brokenTotal - repairedTotal);
        const inService = (asset.location_stocks || []).reduce(
          (sum: number, ls: any) => sum + Number(ls.quantity || 0),
          0
        );

        return {
          ...asset,
          in_service_qty: inService,
          broken_qty: netBroken,
          lost_qty: lostTotal,
        };
      });

      setAssets(processedAssets);

      // If modal is open, refresh selected asset using functional updater to avoid stale closures
      setSelectedAssetForModal((prev: any) => {
        if (!prev) return null;
        return processedAssets.find((a: any) => a.id === prev.id) || prev;
      });
    } catch (err: any) {
      console.error('Error loading physical assets:', err);
      setMessage({ type: 'error', text: err.message || 'Could not load assets.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const activeAssets = useMemo(() => assets.filter((a) => a.is_active !== false), [assets]);
  const archivedCount = useMemo(() => assets.filter((a) => a.is_active === false).length, [assets]);

  const filteredAssets = useMemo(() => {
    return assets.filter((asset) => {
      if (asset.is_active === false && !(isAdmin && showArchived)) {
        return false;
      }

      // Location filter
      if (selectedLocationId !== 'ALL') {
        const locStock = asset.location_stocks?.find((ls: any) => ls.location_id === selectedLocationId);
        if (!locStock || Number(locStock.quantity) <= 0) {
          return false;
        }
      }

      // Search filter
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const name = asset.name?.toLowerCase() || '';
        const nameHi = asset.name_hi?.toLowerCase() || '';
        const code = asset.item_code?.toLowerCase() || '';
        const cat = asset.category?.name?.toLowerCase() || '';
        if (!name.includes(q) && !nameHi.includes(q) && !code.includes(q) && !cat.includes(q)) {
          return false;
        }
      }

      return true;
    });
  }, [assets, selectedLocationId, searchQuery, isAdmin, showArchived]);

  const totalInServiceAll = activeAssets.reduce((sum, a) => sum + a.in_service_qty, 0);
  const totalBrokenAll = activeAssets.reduce((sum, a) => sum + a.broken_qty, 0);
  const totalLostAll = activeAssets.reduce((sum, a) => sum + a.lost_qty, 0);

  const handleRowClick = (asset: any) => {
    setSelectedAssetForModal(asset);
    setDetailModalOpen(true);
  };

  const handleRestoreAsset = async (e: React.MouseEvent, asset: any) => {
    e.stopPropagation();
    if (!isAdmin) return;
    setRestoringId(asset.id);
    setMessage(null);
    try {
      const res = await fetch(`/api/inventory/${encodeURIComponent(asset.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: true }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || t('inventory.assets.restoreFailed'));
      setMessage({ type: 'success', text: t('inventory.assets.restoredSuccess', { name: getLocalizedMasterName(asset, locale) }) });
      await loadData();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || t('inventory.assets.restoreFailed') });
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-stone-900 flex items-center gap-2">
            <Layers className="h-5 w-5 text-amber-600" />
            {t('inventory.assets.title')}
          </h2>
          <p className="text-xs text-stone-500 mt-0.5">
            {t('inventory.assets.subtitle')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={loadData}
            disabled={loading}
            className="gap-1.5"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin text-amber-600' : ''}`} /> {t('common.refresh')}
          </Button>
        </div>
      </div>

      {message && (
        <div
          className={`p-3 rounded-lg text-xs font-medium flex items-center gap-2 ${
            message.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
              : 'bg-red-50 text-red-800 border border-red-200'
          }`}
        >
          {message.type === 'success' ? (
            <CheckCircle className="h-4 w-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 text-red-600 shrink-0" />
          )}
          {message.text}
        </div>
      )}

      {/* KPI Highlights: In Service, Under Repair, Lost */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Card className="p-4 bg-emerald-50/50 border-emerald-200 shadow-xs">
          <div className="text-[11px] font-semibold text-emerald-700 uppercase tracking-wider">{t('inventory.assets.inService')}</div>
          <div className="text-xl font-bold text-emerald-900 mt-1">{totalInServiceAll} <span className="text-xs font-normal text-emerald-600">pcs</span></div>
        </Card>

        <Card className="p-4 bg-amber-50/50 border-amber-200 shadow-xs">
          <div className="text-[11px] font-semibold text-amber-700 uppercase tracking-wider">{t('inventory.assets.brokenRepair')}</div>
          <div className="text-xl font-bold text-amber-900 mt-1">{totalBrokenAll} <span className="text-xs font-normal text-amber-600">pcs</span></div>
        </Card>

        <Card className="p-4 bg-red-50/50 border-red-200 shadow-xs">
          <div className="text-[11px] font-semibold text-red-700 uppercase tracking-wider">{t('inventory.assets.missingLost')}</div>
          <div className="text-xl font-bold text-red-900 mt-1">{totalLostAll} <span className="text-xs font-normal text-red-600">pcs</span></div>
        </Card>

        <Card className="p-4 bg-white border-stone-200 shadow-xs">
          <div className="text-[11px] font-semibold text-stone-500 uppercase tracking-wider">{t('inventory.stock.kpi.locations')}</div>
          <div className="text-xl font-bold text-stone-900 mt-1 flex items-center gap-1.5">
            <MapPin className="h-4 w-4 text-amber-600" />
            {locations.length} <span className="text-xs font-normal text-stone-500">{locale === 'hi' ? 'जगहें' : 'Locations'}</span>
          </div>
        </Card>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-col sm:flex-row gap-3 items-center justify-between bg-white p-3 rounded-xl border border-stone-200 text-xs">
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <MapPin className="h-4 w-4 text-stone-400 shrink-0" />
          <span className="font-medium text-stone-700 whitespace-nowrap">{t('inventory.assets.location')}</span>
          <SearchableSelect
            className="w-full sm:w-64"
            value={selectedLocationId}
            onChange={setSelectedLocationId}
            options={[
              { value: 'ALL', label: t('inventory.assets.allLocations') },
              ...locations.map((loc) => ({
                value: loc.id,
                label: getLocalizedMasterName(loc, locale),
              })),
            ]}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
          {isAdmin && (archivedCount > 0 || showArchived) && (
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              aria-pressed={showArchived}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                showArchived
                  ? 'border-amber-500 bg-amber-100 text-amber-950'
                  : 'border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100'
              }`}
            >
              <Archive className="h-3.5 w-3.5" />
              <span>{t('inventory.assets.showArchived')}</span>
              {archivedCount > 0 && (
                <span className="rounded-full bg-stone-200 text-stone-800 px-1.5 py-0.2 text-[10px] font-bold">
                  {archivedCount}
                </span>
              )}
            </button>
          )}
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-stone-400" />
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
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('inventory.assets.searchPlaceholder')}
              className="w-full pl-8 pr-3 py-1.5 rounded-md border border-stone-300 text-stone-900 focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Assets Table */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle>{t('inventory.assets.table.asset')}</CardTitle>
            </div>
            <div className="text-xs text-stone-500">
              {t('inventory.assets.showingCount', {
                filtered: filteredAssets.length,
                total: isAdmin && showArchived ? assets.length : activeAssets.length,
              })}
            </div>
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          {loading ? (
            <div className="py-16 text-center text-stone-400 text-xs flex items-center justify-center gap-2">
              <RefreshCw className="h-5 w-5 animate-spin text-amber-600" /> {t('inventory.assets.loadingAssets')}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-stone-200 text-stone-500 font-semibold bg-stone-50/50">
                    <th className="py-2.5 px-3">{t('inventory.assets.table.code')}</th>
                    <th className="py-2.5 px-3">{t('inventory.assets.table.asset')}</th>
                    <th className="py-2.5 px-3">{t('inventory.assets.table.category')}</th>
                    <th className="py-2.5 px-3">{t('inventory.assets.table.locations')}</th>
                    <th className="py-2.5 px-3 text-right">{t('inventory.assets.table.inService')}</th>
                    <th className="py-2.5 px-3 text-right">{t('inventory.assets.table.broken')}</th>
                    <th className="py-2.5 px-3 text-right">{t('inventory.assets.table.lost')}</th>
                    <th className="py-2.5 px-3 text-center">{t('inventory.assets.table.action')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {filteredAssets.map((asset) => {
                    const locStocks = (asset.location_stocks || []).filter((ls: any) => Number(ls.quantity) > 0);
                    const selectedLocStock =
                      selectedLocationId !== 'ALL'
                        ? locStocks.find((ls: any) => ls.location_id === selectedLocationId)?.quantity || 0
                        : null;
                    const unitSym = getLocalizedMasterSymbol(asset.unit, locale) || asset.unit?.symbol || 'pcs';

                    return (
                      <tr
                        key={asset.id}
                        onClick={() => handleRowClick(asset)}
                        className="hover:bg-amber-50/40 cursor-pointer transition-colors group"
                      >
                        <td className="py-3 px-3 font-mono text-amber-700 font-bold whitespace-nowrap">
                          {asset.item_code || 'AST'}
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-semibold text-stone-900 group-hover:text-amber-800 flex items-center gap-1.5 flex-wrap">
                            <span>{getLocalizedMasterName(asset, locale)}</span>
                            {asset.is_active === false && (
                              <Badge variant="warning" className="text-[10px] py-0">
                                {t('inventory.assets.archivedBadge')}
                              </Badge>
                            )}
                          </div>
                          <div className="text-[11px] text-stone-400">
                            {formatINR(Number(asset.current_weighted_average_cost || 0))} / {unitSym}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-stone-600">
                          <Badge variant="outline" className="text-[10px] py-0">
                            {getLocalizedMasterName(asset.category, locale) || 'Equipment'}
                          </Badge>
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex flex-wrap gap-1 max-w-xs">
                            {locStocks.map((ls: any) => (
                              <span
                                key={ls.location_id}
                                className={`text-[10px] px-1.5 py-0.5 rounded border flex items-center gap-1 ${
                                  selectedLocationId === ls.location_id
                                    ? 'bg-amber-100 text-amber-900 border-amber-300 font-bold'
                                    : 'bg-stone-50 text-stone-700 border-stone-200'
                                }`}
                              >
                                {getLocalizedMasterName(ls.location, locale)}: {ls.quantity}
                              </span>
                            ))}
                            {locStocks.length === 0 && (
                              <span className="text-[10px] text-stone-400 italic">{t('inventory.assets.noRoomAllocated')}</span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-bold text-emerald-800">
                          {selectedLocStock !== null ? selectedLocStock : asset.in_service_qty}{' '}
                          <span className="text-[10px] text-stone-500 font-normal">{unitSym}</span>
                        </td>
                        <td className="py-3 px-3 text-right font-semibold text-amber-800">
                          {asset.broken_qty > 0 ? (
                            <span className="text-amber-700">{asset.broken_qty}</span>
                          ) : (
                            <span className="text-stone-300">0</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-semibold text-red-800">
                          {asset.lost_qty > 0 ? (
                            <span className="text-red-700">{asset.lost_qty}</span>
                          ) : (
                            <span className="text-stone-300">0</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-center whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleRowClick(asset)}
                              className="text-stone-500 hover:text-amber-700 transition-colors inline-flex items-center gap-0.5 text-[11px] font-semibold px-1.5 py-1 rounded hover:bg-amber-50 cursor-pointer"
                            >
                              {t('inventory.assets.manage')} <ArrowRight className="h-3 w-3" />
                            </button>
                            {isAdmin && (
                              <>
                                {asset.is_active === false && (
                                  <button
                                    type="button"
                                    disabled={restoringId === asset.id}
                                    onClick={(e) => handleRestoreAsset(e, asset)}
                                    title={t('inventory.assets.restoreAction')}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    <span className="hidden lg:inline">{t('inventory.assets.restoreAction')}</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setEditingAsset(asset);
                                  }}
                                  title={t('inventory.assets.editAction')}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-stone-200 bg-white text-stone-700 hover:border-amber-300 hover:text-amber-900 hover:bg-amber-50 text-[11px] font-semibold cursor-pointer"
                                >
                                  <Pencil className="h-3 w-3" />
                                  <span className="hidden lg:inline">{t('inventory.assets.editAction')}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setDeletingAsset(asset);
                                  }}
                                  title={t('inventory.assets.deleteAction')}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 text-[11px] font-semibold cursor-pointer"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span className="hidden lg:inline">{t('inventory.assets.deleteAction')}</span>
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredAssets.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-stone-400">
                        {t('inventory.assets.noAssetsFound')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Asset Detail & Action Modal */}
      <AssetDetailModal
        asset={selectedAssetForModal}
        locations={locations}
        isOpen={detailModalOpen}
        onClose={() => setDetailModalOpen(false)}
        onRefresh={loadData}
        businessDate={businessDate}
        isAdmin={isAdmin}
        onEdit={(asset) => setEditingAsset(asset)}
        onDelete={(asset) => setDeletingAsset(asset)}
      />

      {/* Admin-Only Full Edit Modal */}
      {isAdmin && (
        <ItemModal
          isOpen={Boolean(editingAsset)}
          onClose={() => setEditingAsset(null)}
          item={editingAsset}
          onSaved={async () => {
            setEditingAsset(null);
            setMessage({ type: 'success', text: t('inventory.assets.updatedSuccess') });
            await loadData();
          }}
        />
      )}

      {/* Admin-Only Safe Delete / Archive Modal */}
      {isAdmin && (
        <DeleteAssetModal
          isOpen={Boolean(deletingAsset)}
          onClose={() => setDeletingAsset(null)}
          asset={deletingAsset}
          onCompleted={async (action) => {
            const targetId = deletingAsset?.id;
            const targetName = deletingAsset ? getLocalizedMasterName(deletingAsset, locale) : '';
            setDeletingAsset(null);
            if (targetId && selectedAssetForModal?.id === targetId && (action === 'deleted' || !showArchived)) {
              setDetailModalOpen(false);
              setSelectedAssetForModal(null);
            }
            setMessage({
              type: 'success',
              text:
                action === 'deleted'
                  ? t('inventory.assets.deleteModal.deletedSuccess', { name: targetName })
                  : t('inventory.assets.deleteModal.archivedSuccess', { name: targetName }),
            });
            await loadData();
          }}
        />
      )}
    </div>
  );
}
