'use client';

import React, { useState, useEffect, useRef } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { createClient } from '@/lib/supabase/client';
import { formatINR } from '@/lib/utils';
import {
  Layers,
  ArrowRightLeft,
  AlertTriangle,
  Wrench,
  RotateCcw,
  CheckCircle,
  AlertCircle,
  Clock,
  MapPin,
  History,
  X,
  Pencil,
  Trash2,
} from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName, getLocalizedMasterSymbol } from '@/lib/i18n/master-data';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { handleTabListKeyDown } from '@/hooks/useListKeyboardNav';

const ASSET_DETAIL_TABS = ['overview', 'transfer', 'breakage', 'history'] as const;

interface AssetDetailModalProps {
  asset: any | null;
  locations: any[];
  isOpen: boolean;
  onClose: () => void;
  onRefresh: () => void;
  businessDate: string;
  isAdmin?: boolean;
  onEdit?: (asset: any) => void;
  onDelete?: (asset: any) => void;
}

export function AssetDetailModal({
  asset,
  locations,
  isOpen,
  onClose,
  onRefresh,
  businessDate,
  isAdmin = false,
  onEdit,
  onDelete,
}: AssetDetailModalProps) {
  const { t, locale } = useI18n();
  const supabase = createClient();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'transfer' | 'breakage' | 'history'>('overview');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useModalKeyboard(isOpen && Boolean(asset), onClose, { containerRef: dialogRef });
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Transfer State
  const [transferFromLoc, setTransferFromLoc] = useState('');
  const [transferToLoc, setTransferToLoc] = useState('');
  const [transferQty, setTransferQty] = useState<number>(1);
  const [transferNotes, setTransferNotes] = useState('');

  // Breakage / Loss State
  const [actionType, setActionType] = useState<'breakage' | 'loss' | 'repair'>('breakage');
  const [actionLoc, setActionLoc] = useState('');
  const [actionQty, setActionQty] = useState<number>(1);
  const [actionNotes, setActionNotes] = useState('');

  // History State
  const [historyMovements, setHistoryMovements] = useState<any[]>([]);
  const [historyStatus, setHistoryStatus] = useState<any[]>([]);

  useEffect(() => {
    if (asset && isOpen) {
      loadAssetHistory();
      setMessage(null);
      setActiveTab('overview');
    }
  }, [asset, isOpen]);

  const loadAssetHistory = async () => {
    if (!asset) return;
    setLoading(true);
    try {
      const [{ data: mData }, { data: sData }] = await Promise.all([
        supabase
          .from('stock_movements')
          .select('*, src:inventory_locations!stock_movements_source_location_id_fkey(name, name_hi), dest:inventory_locations!stock_movements_destination_location_id_fkey(name, name_hi)')
          .eq('item_id', asset.id)
          .order('created_at', { ascending: false })
          .limit(20),
        supabase
          .from('physical_asset_status_ledger')
          .select('*, loc:inventory_locations(name, name_hi)')
          .eq('item_id', asset.id)
          .order('created_at', { ascending: false })
          .limit(20),
      ]);

      setHistoryMovements(mData || []);
      setHistoryStatus(sData || []);
    } catch (err: any) {
      console.error('Error loading asset history:', err);
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen || !asset) return null;

  // Compute location stocks for this asset
  const locationAllocations = (asset.location_stocks || []).filter((ls: any) => Number(ls.quantity) > 0);
  const totalInService = locationAllocations.reduce((sum: number, ls: any) => sum + Number(ls.quantity || 0), 0);
  const brokenQty = Number(asset.broken_qty || 0);
  const lostQty = Number(asset.lost_qty || 0);

  const handleExecuteTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferFromLoc || !transferToLoc || transferQty <= 0) return;
    if (transferFromLoc === transferToLoc) {
      setMessage({ type: 'error', text: 'Source and destination locations cannot be identical.' });
      return;
    }

    const srcStock = asset.location_stocks?.find((ls: any) => ls.location_id === transferFromLoc)?.quantity || 0;
    if (Number(srcStock) < transferQty) {
      setMessage({ type: 'error', text: `Insufficient stock in source location! Only ${srcStock} available.` });
      return;
    }

    setSaving(true);
    setMessage(null);

    try {
      const wac = Number(asset.current_weighted_average_cost || 0);
      const { error } = await supabase.rpc('execute_inventory_transaction', {
        p_item_id: asset.id,
        p_business_date: businessDate,
        p_movement_type: 'transfer',
        p_quantity: transferQty,
        p_unit_cost: wac,
        p_source_location_id: transferFromLoc,
        p_destination_location_id: transferToLoc,
        p_purpose: 'Inter-Location Asset Transfer',
        p_notes: transferNotes || `Transferred from ${locations.find((l) => l.id === transferFromLoc)?.name} to ${locations.find((l) => l.id === transferToLoc)?.name}`,
      });

      if (error) throw error;

      setMessage({ type: 'success', text: `Successfully transferred ${transferQty} pcs.` });
      setTransferQty(1);
      setTransferNotes('');
      onRefresh();
      loadAssetHistory();
      setActiveTab('overview');
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Error executing transfer.' });
    } finally {
      setSaving(false);
    }
  };

  const handleExecuteStatusAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (actionQty <= 0) return;

    if (actionType !== 'repair' && !actionLoc) {
      setMessage({ type: 'error', text: 'Please select the location of the affected asset.' });
      return;
    }

    if (actionType === 'repair' && !actionLoc) {
      setMessage({ type: 'error', text: 'Please select destination location where repaired asset is being placed.' });
      return;
    }

    if (actionType !== 'repair') {
      const srcStock = asset.location_stocks?.find((ls: any) => ls.location_id === actionLoc)?.quantity || 0;
      if (Number(srcStock) < actionQty) {
        setMessage({ type: 'error', text: `Insufficient stock in selected location! Only ${srcStock} available.` });
        return;
      }
    } else {
      if (brokenQty < actionQty) {
        setMessage({ type: 'error', text: `Cannot repair ${actionQty} pcs! Only ${brokenQty} pcs currently marked broken.` });
        return;
      }
    }

    setSaving(true);
    setMessage(null);

    try {
      const wac = Number(asset.current_weighted_average_cost || 0);

      if (actionType === 'repair') {
        // Return repaired asset to in-service destination location
        const { error } = await supabase.rpc('execute_inventory_transaction', {
          p_item_id: asset.id,
          p_business_date: businessDate,
          p_movement_type: 'return',
          p_quantity: actionQty,
          p_unit_cost: wac,
          p_destination_location_id: actionLoc,
          p_purpose: 'Asset Restored to Service',
          p_notes: actionNotes || 'Repaired and restored back to active service',
        });
        if (error) throw error;

        await supabase.from('physical_asset_status_ledger').insert({
          item_id: asset.id,
          business_date: businessDate,
          event_type: 'repair',
          quantity: actionQty,
          location_id: actionLoc,
          notes: actionNotes || 'Repaired and placed in service',
        });
      } else {
        // Breakage or Loss: deduct from location and record in status ledger
        const movType = actionType === 'breakage' ? 'breakage' : 'loss';
        const { error } = await supabase.rpc('execute_inventory_transaction', {
          p_item_id: asset.id,
          p_business_date: businessDate,
          p_movement_type: movType,
          p_quantity: actionQty,
          p_unit_cost: wac,
          p_source_location_id: actionLoc,
          p_purpose: actionType === 'breakage' ? 'Asset Breakage' : 'Asset Missing / Lost',
          p_notes: actionNotes || `Logged ${actionType} at ${locations.find((l) => l.id === actionLoc)?.name}`,
        });
        if (error) throw error;

        await supabase.from('physical_asset_status_ledger').insert({
          item_id: asset.id,
          business_date: businessDate,
          event_type: actionType,
          quantity: actionQty,
          location_id: actionLoc,
          notes: actionNotes || `Logged ${actionType}`,
        });
      }

      setMessage({
        type: 'success',
        text: `Successfully recorded ${actionType} (${actionQty} pcs).`,
      });
      setActionQty(1);
      setActionNotes('');
      onRefresh();
      loadAssetHistory();
      setActiveTab('overview');
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Error recording asset status.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        className="bg-white rounded-xl max-w-2xl w-full p-6 space-y-4 shadow-2xl text-xs max-h-[90vh] overflow-y-auto focus:outline-none"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b pb-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-amber-700 font-bold bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                {asset.item_code || 'AST'}
              </span>
              <h2 className="text-lg font-bold text-stone-900">{getLocalizedMasterName(asset, locale)}</h2>
              <Badge variant="outline">{getLocalizedMasterName(asset.category, locale) || 'Equipment'}</Badge>
              {asset.is_active === false && (
                <Badge variant="warning">{t('inventory.assets.archivedBadge')}</Badge>
              )}
            </div>
            <p className="text-stone-500 mt-1">
              {t('inventory.assets.rate')} {formatINR(Number(asset.current_weighted_average_cost || 0))} / {getLocalizedMasterSymbol(asset.unit, locale) || asset.unit?.symbol || 'pcs'} •{' '}
              {t('inventory.assets.unit')} {getLocalizedMasterSymbol(asset.unit, locale) || asset.unit?.symbol || 'pcs'}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {isAdmin && onEdit && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onEdit(asset)}
                className="h-7 px-2.5 text-xs gap-1 border-amber-300 text-amber-900 hover:bg-amber-50"
              >
                <Pencil className="h-3 w-3" />
                <span>{t('inventory.assets.editAction')}</span>
              </Button>
            )}
            {isAdmin && onDelete && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onDelete(asset)}
                className="h-7 px-2.5 text-xs gap-1 border-rose-300 text-rose-700 hover:bg-rose-50"
              >
                <Trash2 className="h-3 w-3" />
                <span>{t('inventory.assets.deleteAction')}</span>
              </Button>
            )}
            <button onClick={onClose} className="text-stone-400 hover:text-stone-700 p-1 rounded">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Message Banner */}
        {message && (
          <div
            className={`p-3 rounded-lg font-medium flex items-center gap-2 ${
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

        {/* KPI Metrics Cards */}
        {(() => {
          const unitSym = getLocalizedMasterSymbol(asset.unit, locale) || asset.unit?.symbol || 'pcs';
          return (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="p-3 bg-emerald-50/50 rounded-lg border border-emerald-200">
                <div className="text-[10px] text-emerald-700 uppercase tracking-wider font-semibold">{t('inventory.assets.inService')}</div>
                <div className="text-base font-bold text-emerald-900 mt-0.5">
                  {totalInService} <span className="text-[10px] text-emerald-600 font-normal">{unitSym}</span>
                </div>
              </div>
              <div className="p-3 bg-amber-50/50 rounded-lg border border-amber-200">
                <div className="text-[10px] text-amber-700 uppercase tracking-wider font-semibold">{t('inventory.assets.brokenRepair')}</div>
                <div className="text-base font-bold text-amber-900 mt-0.5">
                  {brokenQty} <span className="text-[10px] text-amber-600 font-normal">{unitSym}</span>
                </div>
              </div>
              <div className="p-3 bg-red-50/50 rounded-lg border border-red-200">
                <div className="text-[10px] text-red-700 uppercase tracking-wider font-semibold">{t('inventory.assets.missingLost')}</div>
                <div className="text-base font-bold text-red-900 mt-0.5">
                  {lostQty} <span className="text-[10px] text-red-600 font-normal">{unitSym}</span>
                </div>
              </div>
              <div className="p-3 bg-stone-50 rounded-lg border border-stone-200">
                <div className="text-[10px] text-stone-500 uppercase tracking-wider font-semibold">{t('inventory.assets.table.locations')}</div>
                <div className="text-base font-bold text-stone-900 mt-0.5">
                  {locationAllocations.length} <span className="text-[10px] text-stone-500 font-normal">{locale === 'hi' ? 'कमरे' : 'Rooms'}</span>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Tab Navigation */}
        <div
          role="tablist"
          onKeyDown={(e) => handleTabListKeyDown(e, ASSET_DETAIL_TABS, activeTab, setActiveTab)}
          className="flex border-b border-stone-200 gap-4 text-xs font-semibold overflow-x-auto"
        >
          <button
            type="button"
            role="tab"
            data-tab-key="overview"
            aria-selected={activeTab === 'overview'}
            onClick={() => setActiveTab('overview')}
            className={`pb-2 transition-colors flex items-center gap-1.5 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
              activeTab === 'overview'
                ? 'border-b-2 border-amber-600 text-amber-700'
                : 'text-stone-500 hover:text-stone-800'
            }`}
          >
            <MapPin className="h-3.5 w-3.5" /> {t('inventory.assets.tabs.locations')}
          </button>
          <button
            type="button"
            role="tab"
            data-tab-key="transfer"
            aria-selected={activeTab === 'transfer'}
            onClick={() => setActiveTab('transfer')}
            className={`pb-2 transition-colors flex items-center gap-1.5 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
              activeTab === 'transfer'
                ? 'border-b-2 border-amber-600 text-amber-700'
                : 'text-stone-500 hover:text-stone-800'
            }`}
          >
            <ArrowRightLeft className="h-3.5 w-3.5" /> {t('inventory.assets.tabs.transfer')}
          </button>
          <button
            type="button"
            role="tab"
            data-tab-key="breakage"
            aria-selected={activeTab === 'breakage'}
            onClick={() => setActiveTab('breakage')}
            className={`pb-2 transition-colors flex items-center gap-1.5 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
              activeTab === 'breakage'
                ? 'border-b-2 border-amber-600 text-amber-700'
                : 'text-stone-500 hover:text-stone-800'
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5" /> {t('inventory.assets.tabs.breakage')}
          </button>
          <button
            type="button"
            role="tab"
            data-tab-key="history"
            aria-selected={activeTab === 'history'}
            onClick={() => setActiveTab('history')}
            className={`pb-2 transition-colors flex items-center gap-1.5 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
              activeTab === 'history'
                ? 'border-b-2 border-amber-600 text-amber-700'
                : 'text-stone-500 hover:text-stone-800'
            }`}
          >
            <History className="h-3.5 w-3.5" /> {t('inventory.assets.tabs.movements')}
          </button>
        </div>

        {/* Tab 1: Locations */}
        {activeTab === 'overview' && (
          <div className="space-y-3">
            <div className="border border-stone-200 rounded-lg overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-stone-50 border-b border-stone-200 text-stone-500 font-semibold">
                    <th className="py-2.5 px-3">{t('inventory.assets.tableLocations.location')}</th>
                    <th className="py-2.5 px-3">{t('inventory.assets.tableLocations.type')}</th>
                    <th className="py-2.5 px-3 text-right">{t('inventory.assets.tableLocations.inService')}</th>
                    <th className="py-2.5 px-3 text-right">{t('inventory.assets.tableLocations.action')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {locationAllocations.map((la: any) => {
                    const unitSym = getLocalizedMasterSymbol(asset.unit, locale) || asset.unit?.symbol || 'pcs';
                    return (
                      <tr key={la.location_id} className="hover:bg-stone-50/50">
                        <td className="py-2.5 px-3 font-medium text-stone-900 flex items-center gap-1.5">
                          <MapPin className="h-3.5 w-3.5 text-stone-400" />
                          {getLocalizedMasterName(la.location, locale) || 'Unknown Location'}
                        </td>
                        <td className="py-2.5 px-3 text-stone-500 capitalize">
                          {la.location?.location_type?.replace('_', ' ') || 'Zone'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold text-stone-900">
                          {la.quantity} {unitSym}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            onClick={() => {
                              setTransferFromLoc(la.location_id);
                              setActiveTab('transfer');
                            }}
                            className="text-amber-700 hover:text-amber-900 font-semibold underline text-[11px]"
                          >
                            {t('inventory.assets.tableLocations.transferOut')}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {locationAllocations.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-stone-400">
                        {t('inventory.assets.tableLocations.noStockAllocated')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex justify-end">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setActiveTab('transfer')}
                className="gap-1.5 text-amber-700 border-amber-300 hover:bg-amber-50"
              >
                <ArrowRightLeft className="h-3.5 w-3.5" /> {t('inventory.assets.tabs.transfer')}
              </Button>
            </div>
          </div>
        )}

        {/* Tab 2: Transfer */}
        {activeTab === 'transfer' && (
          <form onSubmit={handleExecuteTransfer} className="space-y-3 bg-stone-50/50 p-4 rounded-lg border border-stone-200">
            <h3 className="font-bold text-stone-900 text-sm flex items-center gap-1.5">
              <ArrowRightLeft className="h-4 w-4 text-amber-600" /> {t('inventory.assets.transfer.title')}
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('inventory.assets.transfer.from')} <span className="text-rose-500">*</span></label>
                <select
                  value={transferFromLoc}
                  onChange={(e) => setTransferFromLoc(e.target.value)}
                  required
                  className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none bg-white"
                >
                  <option value="">{t('inventory.assets.transfer.selectLocation')}</option>
                  {locations.map((loc) => {
                    const avail = asset.location_stocks?.find((ls: any) => ls.location_id === loc.id)?.quantity || 0;
                    const unitSym = getLocalizedMasterSymbol(asset.unit, locale) || asset.unit?.symbol || 'pcs';
                    return (
                      <option key={loc.id} value={loc.id} disabled={Number(avail) <= 0}>
                        {getLocalizedMasterName(loc, locale)} ({avail} {unitSym} {t('inventory.assets.transfer.available')})
                      </option>
                    );
                  })}
                </select>
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('inventory.assets.transfer.to')} <span className="text-rose-500">*</span></label>
                <select
                  value={transferToLoc}
                  onChange={(e) => setTransferToLoc(e.target.value)}
                  required
                  className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none bg-white"
                >
                  <option value="">{t('inventory.assets.transfer.selectLocation')}</option>
                  {locations
                    .filter((l) => l.id !== transferFromLoc)
                    .map((loc) => (
                      <option key={loc.id} value={loc.id}>
                        {getLocalizedMasterName(loc, locale)}
                      </option>
                    ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('inventory.assets.transfer.quantity')} <span className="text-rose-500">*</span></label>
                <input
                  type="number"
                  min="1"
                  max={asset.location_stocks?.find((ls: any) => ls.location_id === transferFromLoc)?.quantity || 9999}
                  value={transferQty || ''}
                  onChange={(e) => setTransferQty(parseInt(e.target.value) || 0)}
                  placeholder="1"
                  required
                  className="w-full rounded-md border border-stone-300 p-2 font-bold text-stone-900 focus:outline-none bg-white"
                />
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('common.notes')}</label>
                <input
                  type="text"
                  value={transferNotes}
                  onChange={(e) => setTransferNotes(e.target.value)}
                  placeholder={t('inventory.assets.transfer.notesPlaceholder')}
                  className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none bg-white"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-stone-200">
              <Button type="button" variant="outline" onClick={() => setActiveTab('overview')}>
                {t('inventory.assets.cancel')}
              </Button>
              <Button type="submit" variant="primary" disabled={saving} className="bg-amber-600 hover:bg-amber-700 text-white">
                {saving ? t('inventory.assets.transfer.transferring') : t('inventory.assets.transfer.transferBtn')}
              </Button>
            </div>
          </form>
        )}

        {/* Tab 3: Damage / Repair */}
        {activeTab === 'breakage' && (
          <form onSubmit={handleExecuteStatusAction} className="space-y-3 bg-stone-50/50 p-4 rounded-lg border border-stone-200">
            <h3 className="font-bold text-stone-900 text-sm flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 text-amber-600" /> {t('inventory.assets.damage.title')}
            </h3>

            <div>
              <label className="block font-medium text-stone-700 mb-1">{t('inventory.assets.damage.type')} <span className="text-rose-500">*</span></label>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setActionType('breakage')}
                  className={`p-2 rounded-md border text-center font-medium transition-colors ${
                    actionType === 'breakage'
                      ? 'bg-amber-100 border-amber-400 text-amber-900'
                      : 'bg-white border-stone-300 text-stone-700 hover:bg-stone-50'
                  }`}
                >
                  {t('inventory.assets.damage.brokenDamaged')}
                </button>
                <button
                  type="button"
                  onClick={() => setActionType('loss')}
                  className={`p-2 rounded-md border text-center font-medium transition-colors ${
                    actionType === 'loss'
                      ? 'bg-red-100 border-red-400 text-red-900'
                      : 'bg-white border-stone-300 text-stone-700 hover:bg-stone-50'
                  }`}
                >
                  {t('inventory.assets.damage.missingLost')}
                </button>
                <button
                  type="button"
                  onClick={() => setActionType('repair')}
                  className={`p-2 rounded-md border text-center font-medium transition-colors ${
                    actionType === 'repair'
                      ? 'bg-emerald-100 border-emerald-400 text-emerald-900'
                      : 'bg-white border-stone-300 text-stone-700 hover:bg-stone-50'
                  }`}
                >
                  {t('inventory.assets.damage.repairedRestored')}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block font-medium text-stone-700 mb-1">
                  {t('inventory.assets.damage.location')} <span className="text-rose-500">*</span>
                </label>
                <select
                  value={actionLoc}
                  onChange={(e) => setActionLoc(e.target.value)}
                  required
                  className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none bg-white"
                >
                  <option value="">{t('inventory.assets.transfer.selectLocation')}</option>
                  {locations.map((loc) => {
                    const avail = asset.location_stocks?.find((ls: any) => ls.location_id === loc.id)?.quantity || 0;
                    return (
                      <option key={loc.id} value={loc.id} disabled={actionType !== 'repair' && Number(avail) <= 0}>
                        {getLocalizedMasterName(loc, locale)} {actionType !== 'repair' ? `(${avail} ${t('inventory.assets.transfer.available')})` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div>
                <label className="block font-medium text-stone-700 mb-1">{t('inventory.assets.transfer.quantity')} <span className="text-rose-500">*</span></label>
                <input
                  type="number"
                  min="1"
                  value={actionQty || ''}
                  onChange={(e) => setActionQty(parseInt(e.target.value) || 0)}
                  placeholder="1"
                  required
                  className="w-full rounded-md border border-stone-300 p-2 font-bold text-stone-900 focus:outline-none bg-white"
                />
              </div>
            </div>

            <div>
              <label className="block font-medium text-stone-700 mb-1">{t('common.notes')}</label>
              <input
                type="text"
                value={actionNotes}
                onChange={(e) => setActionNotes(e.target.value)}
                placeholder={t('inventory.assets.damage.notesPlaceholder')}
                className="w-full rounded-md border border-stone-300 p-2 text-stone-900 focus:outline-none bg-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-stone-200">
              <Button type="button" variant="outline" onClick={() => setActiveTab('overview')}>
                {t('inventory.assets.cancel')}
              </Button>
              <Button type="submit" variant="primary" disabled={saving} className="bg-amber-600 hover:bg-amber-700 text-white">
                {saving ? t('inventory.assets.damage.recording') : t('inventory.assets.damage.recordBtn')}
              </Button>
            </div>
          </form>
        )}

        {/* Tab 4: Movements */}
        {activeTab === 'history' && (
          <div className="space-y-3">
            <div className="border border-stone-200 rounded-lg overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-stone-50 border-b border-stone-200 text-stone-500 font-semibold">
                    <th className="py-2.5 px-3">{t('inventory.assets.history.date')}</th>
                    <th className="py-2.5 px-3">{t('inventory.assets.history.type')}</th>
                    <th className="py-2.5 px-3">{t('inventory.assets.history.quantity')}</th>
                    <th className="py-2.5 px-3">{t('inventory.assets.history.route')}</th>
                    <th className="py-2.5 px-3">{t('inventory.assets.history.notes')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {historyMovements.map((m) => {
                    const unitSym = getLocalizedMasterSymbol(asset.unit, locale) || asset.unit?.symbol || 'pcs';
                    const badgeText = t(`inventory.stock.movementBadges.${m.movement_type}` as any) || m.movement_type;
                    return (
                      <tr key={m.id} className="hover:bg-stone-50/50">
                        <td className="py-2.5 px-3 font-mono text-stone-600 whitespace-nowrap">{m.business_date}</td>
                        <td className="py-2.5 px-3">
                          <Badge
                            variant={
                              m.movement_type === 'purchase' || m.movement_type === 'opening' || m.movement_type === 'return'
                                ? 'success'
                                : m.movement_type === 'transfer'
                                ? 'info'
                                : 'danger'
                            }
                            className="capitalize text-[10px]"
                          >
                            {badgeText}
                          </Badge>
                        </td>
                        <td className="py-2.5 px-3 font-mono font-bold">
                          {m.quantity} {unitSym}
                        </td>
                        <td className="py-2.5 px-3 text-stone-600">
                          {m.movement_type === 'transfer' ? (
                            <span>
                              {getLocalizedMasterName(m.src, locale) || 'Store'} → {getLocalizedMasterName(m.dest, locale) || 'Room'}
                            </span>
                          ) : m.dest?.name ? (
                            <span>{t('inventory.assets.history.inwardTo', { dest: getLocalizedMasterName(m.dest, locale) || m.dest.name })}</span>
                          ) : m.src?.name ? (
                            <span>{t('inventory.assets.history.deductedFrom', { src: getLocalizedMasterName(m.src, locale) || m.src.name })}</span>
                          ) : (
                            m.purpose || '—'
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-stone-500 truncate max-w-xs">{m.notes || '—'}</td>
                      </tr>
                    );
                  })}
                  {historyMovements.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-stone-400">
                        {t('inventory.assets.history.noMovements')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="flex justify-end pt-3 border-t">
          <Button variant="outline" onClick={onClose}>
            {t('inventory.assets.close')}
          </Button>
        </div>
      </div>
    </div>
  );
}
