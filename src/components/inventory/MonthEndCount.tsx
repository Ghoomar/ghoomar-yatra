'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardCheck,
  Download,
  Edit2,
  Loader2,
  Search,
  ShoppingBag,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { DatePicker, formatDisplayDate } from '@/components/ui/DatePicker';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { InventoryItemPicker } from './InventoryItemPicker';
import { createClient } from '@/lib/supabase/client';
import { getTodayBusinessDate, formatINR } from '@/lib/utils';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { type ExplicitConversion } from '@/lib/sops/costing/units';
import { formatSmartQty, formatSmartRate, convertForDisplay } from '@/lib/units/display-format';
import { formatInventoryItemDisplay } from '@/lib/inventory/display';
import { countUnits, type CountSku, type CountPack, type CountUnit } from '@/lib/inventory/count-units';
import type { HistoricalLineAnomalyMeta } from '@/lib/purchases/price-anomaly';
import { useAppRole } from '@/components/layout/AppShell';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';

const classes = ['CONSUMABLES', 'All', 'Food Raw Material', 'Non-Food Consumable', 'Physical Asset', 'Uniform'];
type Location = { id: string; name: string; name_hi?: string };
type UnitConflict = {
  id: string; name: string; name_hi?: string; sku: string;
  old_unit_id: string; old_symbol: string; new_unit_id: string; new_symbol: string; qty: string;
};
type Draft = {
  id: string; date: string; location: string | null; class: string; saved: string; version: number;
  scope: Record<string, string>; totals: Record<string, string>; status: string;
  unit_conflicts?: UnitConflict[];
};
type ReviewMissing = {
  id: string; name?: string; name_hi?: string; sku?: string;
  category?: string; category_hi?: string; unit_symbol?: string;
  expected: number; wac_cost?: number; value?: number;
};
type Review = {
  stamp: string; variances: number; value: number; missing: ReviewMissing[];
  counted_count?: number; total_count?: number; uncounted_zero_count?: number;
};
type ClosedCount = {
  id: string; business_date: string; closing_location: string | null;
  closing_class: string; closing_measured_on: string; approved_at: string;
};
type HistoryLine = {
  item_id: string; name: string; name_hi?: string; sku: string; symbol: string; symbol_hi?: string | null;
  unit_id?: string; scale?: number; current_scale?: number; current_unit_id?: string;
  current_symbol?: string; current_symbol_hi?: string | null;
  opening: number; purchases: number; physical: number; consumption: number; expected: number; entered: boolean;
  unit_cost?: number; is_costed?: boolean; purchase_value?: number;
  recorded_consumption?: number; recorded_consumption_value?: number | null;
};
type MonthlyPurchaseLine = {
  id: string;
  purchase_id: string;
  purchase_date: string;
  purchase_number: string | null;
  invoice_number: string | null;
  vendor_name: string;
  vendor_name_hi?: string | null;
  quantity: number;
  rate: number | null;
  total_amount: number | null;
  pack_unit_snapshot?: string | null;
  pack_quantity?: number | null;
  pack_rate?: number | null;
};
type MonthlyPurchaseResult = {
  month: string;
  item_id: string;
  base_unit_symbol: string;
  base_unit_symbol_hi?: string | null;
  lines: MonthlyPurchaseLine[];
  total_quantity: number;
  total_amount: number | null;
  has_cost_access: boolean;
};
type Catalogue = {
  items: CountSku[]; units: CountUnit[]; locations: Location[]; packs: CountPack[];
  conversions: ExplicitConversion[]; aliases: Record<string, string[]>;
};

const panel = 'rounded-xl border border-stone-200 bg-white p-4 sm:p-6 space-y-4';
const field = 'min-h-11 w-full rounded-lg border border-stone-300 bg-white px-3 text-base';

async function loadCatalogue(): Promise<Catalogue> {
  const db = createClient();
  const [items, units, locations, packs, conversions, aliases] = await Promise.all([
    db.from('inventory_items')
      .select('id,name,name_hi,item_code,unit_id,group_id,brand_name,variant_name,secondary_unit_id,conversion_factor')
      .eq('is_active', true)
      .order('name'),
    db.from('units').select('id,symbol,symbol_hi'),
    db.from('inventory_locations').select('*').eq('is_active', true).order('name'),
    db.from('item_packaging_units').select('id,inventory_item_id,pack_unit_name,pack_unit_id,pack_size_in_base_units').eq('is_active', true),
    db.from('yatra_ingredient_unit_conversions').select('inventory_item_id,ingredient_group_id,from_unit,to_unit,multiplier,is_verified').eq('is_verified',true).order('verified_at',{ascending:false,nullsFirst:false}).order('id'),
    db.from('inventory_item_aliases').select('item_id,group_id,alias').order('id'),
  ]);
  for (const result of [items,units,locations,packs,conversions,aliases]) if (result.error) throw result.error;
  const byId: Record<string,string[]> = {};
  for (const row of aliases.data || []) (byId[row.item_id || row.group_id] ??= []).push(row.alias);
  return { items: items.data!, units: units.data!, locations: locations.data!, packs: packs.data!,
    conversions: conversions.data!, aliases: byId };
}

async function unfinished(): Promise<Draft[]> {
  const { data, error } = await createClient().from('inventory_counts')
    .select('id,date:business_date,location:closing_location,class:closing_class,saved:closing_saved_at,scope:closing_scope,totals:closing_totals,status')
    .not('closing_period','is',null).eq('status','draft').order('closing_saved_at',{ ascending: false });
  if (error) throw error;
  return (data || []).map(row => ({ ...row, version: 0 }));
}

async function operation(action: string, args: Record<string,unknown>) {
  const { data, error } = await createClient().rpc('month_end_count',{p_action: action, p_args: args});
  if (error) throw error;
  return data;
}

export function MonthEndCount({ onPeriodic }: { onPeriodic: () => void }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const { role } = useAppRole();
  const isAdmin = role === 'Admin';

  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [closed, setClosed] = useState<ClosedCount[]>([]);
  const [selectedCount, setSelectedCount] = useState('');
  const [history, setHistory] = useState<HistoryLine[] | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const [showMissing, setShowMissing] = useState(false);
  const [measured, setMeasured] = useState(getTodayBusinessDate);
  const [date, setDate] = useState(getTodayBusinessDate);
  const [location, setLocation] = useState('');
  const [itemClass, setClass] = useState('CONSUMABLES');
  const [picker, setPicker] = useState<'all' | 'remaining' | 'remaining_nonzero' | null>(null);
  const [item, setItem] = useState<CountSku | null>(null);
  const [editing, setEditing] = useState(false);
  const [quantity, setQuantity] = useState('');
  const [unitId, setUnitId] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [unitConflicts, setUnitConflicts] = useState<UnitConflict[]>([]);
  const [nonzeroMissingIds, setNonzeroMissingIds] = useState<Set<string>>(new Set());
  const [showZeroCountInfo, setShowZeroCountInfo] = useState(false);

  useModalKeyboard(Boolean(review), () => setReview(null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);

  // Requirement 3: Accordion Purchase History State & Cache
  const [expandedHistoryItems, setExpandedHistoryItems] = useState<Set<string>>(new Set());
  const [purchaseCache, setPurchaseCache] = useState<Record<string, MonthlyPurchaseResult>>({});
  const [loadingPurchases, setLoadingPurchases] = useState<Set<string>>(new Set());
  const [purchaseErrors, setPurchaseErrors] = useState<Record<string, string>>({});
  const [anomalyByLineId, setAnomalyByLineId] = useState<Record<string, HistoricalLineAnomalyMeta>>({});

  // Requirement 2: Admin-Only Finalized Count Edit Modal State
  const [adminEditingRow, setAdminEditingRow] = useState<HistoryLine | null>(null);
  const [adminEditQty, setAdminEditQty] = useState('');
  const [adminEditUnitId, setAdminEditUnitId] = useState('');
  const [adminEditSaving, setAdminEditSaving] = useState(false);
  const [adminEditError, setAdminEditError] = useState('');
  const [adminEditSuccess, setAdminEditSuccess] = useState('');
  const [exportingExcel, setExportingExcel] = useState(false);

  useModalKeyboard(Boolean(adminEditingRow), () => {
    if (!adminEditSaving) setAdminEditingRow(null);
  });

  const guard = useRef(false);
  const pending = useRef<{ key: string; request: string } | null>(null);
  const search = useRef<HTMLButtonElement>(null);
  const amount = useRef<HTMLInputElement>(null);
  const tr = (key: string, params?: Record<string,string | number>) => t(`inventory.closing.${key}`, params);

  useEffect(() => {
    let active = true;
    Promise.all([loadCatalogue(), unfinished(), createClient().from('inventory_counts')
      .select('id,business_date,closing_location,closing_class,closing_measured_on,approved_at')
      .eq('status','approved').not('closing_snapshot','is',null).order('business_date',{ascending:false})]).then(([catalog, list, completed]) => {
      if (!active) return;
      if (completed.error) throw completed.error;
      setClosed(completed.data || []);
      setCatalogue(catalog); setDrafts(list); setError('');
      setLocation(previous => previous || catalog.locations[0]?.id || '');
    }).catch(() => { if (active) setError('load'); });
    return () => { active = false; };
  }, [reload]);

  useEffect(() => { if (item) { amount.current?.focus(); amount.current?.select(); } }, [item, editing]);

  const refreshHistory = useCallback(() => {
    if (!selectedCount) return;
    operation('history', { id: selectedCount })
      .then((rows) => {
        setHistory(rows);
        setHistoryError(false);
      })
      .catch(() => setHistoryError(true));
  }, [selectedCount]);

  useEffect(() => {
    if (!selectedCount) return;
    let active = true;
    setExpandedHistoryItems(new Set());
    setAdminEditSuccess('');
    operation('history',{id:selectedCount}).then(rows => { if (active) { setHistory(rows); setHistoryError(false); } })
      .catch(() => { if (active) setHistoryError(true); });
    fetch('/api/finance/purchases/anomalies')
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (active && json?.anomaliesByLineId) setAnomalyByLineId(json.anomaliesByLineId);
      })
      .catch(() => {});
    const onFocus = () => { if (active) refreshHistory(); };
    window.addEventListener('focus', onFocus);
    return () => { active=false; window.removeEventListener('focus', onFocus); };
  }, [selectedCount, reload, refreshHistory]);

  const selectedClosedCount = useMemo(
    () => closed.find((c) => c.id === selectedCount) || null,
    [closed, selectedCount]
  );
  const selectedClosingMonth = selectedClosedCount?.business_date?.slice(0, 7) || '';

  const historySummary = useMemo(() => {
    if (!history || history.length === 0) return null;
    let openingVal = 0;
    let purchasesVal = 0;
    let closingVal = 0;
    let varianceVal = 0;
    let recordedVal = 0;
    let hasRecordedIssues = false;

    for (const row of history) {
      const rate = Number(row.unit_cost ?? 0);
      openingVal += Number(row.opening || 0) * rate;
      purchasesVal += Number(row.purchase_value ?? (Number(row.purchases || 0) * rate));
      closingVal += Number(row.physical || 0) * rate;
      varianceVal += (Number(row.physical || 0) - Number(row.expected || 0)) * rate;
      if (row.recorded_consumption_value !== null && row.recorded_consumption_value !== undefined) {
        hasRecordedIssues = true;
        recordedVal += Number(row.recorded_consumption_value);
      }
    }

    return {
      openingVal,
      purchasesVal,
      closingVal,
      calcConsumptionVal: openingVal + purchasesVal - closingVal,
      recordedVal: hasRecordedIssues ? recordedVal : null,
      varianceVal,
    };
  }, [history]);

  const handleExportExcel = async () => {
    if (!selectedCount || exportingExcel) return;
    setExportingExcel(true);
    try {
      const res = await fetch(`/api/inventory/count/export?countId=${encodeURIComponent(selectedCount)}`, {
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ghoomar-yatra-closing-${selectedClosingMonth || 'report'}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setError('load');
    } finally {
      setExportingExcel(false);
    }
  };

  const groups = useMemo(() => (catalogue?.items || [])
    .filter(i => {
      if (!draft || !(i.id in draft.scope)) return false;
      if (picker === 'remaining') return !(i.id in draft.totals);
      if (picker === 'remaining_nonzero') return !(i.id in draft.totals) && nonzeroMissingIds.has(i.id);
      return true;
    })
    .map(i => ({ id: i.id, name: i.name, name_hi: i.name_hi, group_code: i.item_code,
      base_unit_id: i.unit_id, inventory_class: '', variants:[i] })), [catalogue, draft, picker, nonzeroMissingIds]);

  const aliases = useMemo(() => Object.fromEntries((catalogue?.items || []).map(i => [i.id, [
    ...(catalogue?.aliases[i.id] || []), ...(catalogue?.aliases[i.group_id || ''] || []),
  ]])), [catalogue]);

  const units = useMemo(() => item && catalogue ? countUnits(item,catalogue.units,catalogue.packs,catalogue.conversions,locale) : [],
    [item,catalogue,locale]);
  const byId = useMemo(() => new Map(catalogue?.items.map(i => [i.id,i])),[catalogue]);
  const unitMap = useMemo(() => new Map(catalogue?.units.map(u => [u.id,u])),[catalogue]);

  const adminEditSku = useMemo(
    () => (adminEditingRow ? byId.get(adminEditingRow.item_id) || null : null),
    [adminEditingRow, byId]
  );
  const adminEditUnits = useMemo(() => {
    if (!adminEditingRow || !catalogue) return [];
    if (adminEditSku) {
      return countUnits(adminEditSku, catalogue.units, catalogue.packs, catalogue.conversions, locale);
    }
    const matchingUnit = catalogue.units.find(
      (u) => u.symbol.toLowerCase() === (adminEditingRow.symbol || '').toLowerCase()
    );
    if (!matchingUnit) return [];
    return countUnits(
      {
        id: adminEditingRow.item_id,
        name: adminEditingRow.name,
        name_hi: adminEditingRow.name_hi,
        item_code: adminEditingRow.sku,
        unit_id: matchingUnit.id,
        group_id: null,
        secondary_unit_id: null,
        conversion_factor: null,
      },
      catalogue.units,
      catalogue.packs,
      catalogue.conversions,
      locale
    );
  }, [adminEditingRow, adminEditSku, catalogue, locale]);

  const fmt = (id: string, value: number | string) => {
    const u = unitMap.get(draft?.scope[id] || '');
    return formatSmartQty(Number(value), u?.symbol, locale, u?.symbol_hi);
  };
  const className = (cls: string) => cls === 'CONSUMABLES' ? t('inventory.count.consumablesOnly') :
    cls === 'All' ? t('inventory.count.allClasses') : t(`inventory.classes.${cls}`);
  const locationName = (id: string | null) => id ? getLocalizedMasterName(catalogue?.locations.find(l => l.id === id),locale) : t('inventory.count.allLocations');
  const progress = (d: Draft) => tr('progress',{ counted: Object.keys(d.totals).length, total: Object.keys(d.scope).length });
  const savedAt = (d: Draft) => tr('lastSaved',{ time: new Date(d.saved).toLocaleString(locale === 'hi' ? 'hi-IN-u-nu-latn' : 'en-IN') });
  const clearEntry = () => { setItem(null); setQuantity(''); setEditing(false); setPicker(null); };
  const exit = () => { clearEntry(); setDraft(null); setReview(null); setUnitConflicts([]); setReload(v => v+1); };

  const toggleHistoryAccordion = async (itemId: string) => {
    if (!selectedClosingMonth) return;
    const cacheKey = `${itemId}:${selectedClosingMonth}`;
    const isCurrentlyOpen = expandedHistoryItems.has(itemId);

    setExpandedHistoryItems((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });

    if (isCurrentlyOpen || purchaseCache[cacheKey] || loadingPurchases.has(cacheKey)) {
      return;
    }

    setLoadingPurchases((prev) => new Set(prev).add(cacheKey));
    setPurchaseErrors((prev) => {
      const next = { ...prev };
      delete next[cacheKey];
      return next;
    });

    try {
      const res = await fetch(
        `/api/inventory/${encodeURIComponent(itemId)}/monthly-purchases?month=${encodeURIComponent(selectedClosingMonth)}`,
        { credentials: 'include' }
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || tr('purchasesLoadError'));
      }
      setPurchaseCache((prev) => ({ ...prev, [cacheKey]: json }));
    } catch (err: any) {
      setPurchaseErrors((prev) => ({
        ...prev,
        [cacheKey]: err?.message || tr('purchasesLoadError'),
      }));
    } finally {
      setLoadingPurchases((prev) => {
        const next = new Set(prev);
        next.delete(cacheKey);
        return next;
      });
    }
  };

  const openAdminEdit = (e: React.MouseEvent, row: HistoryLine) => {
    e.stopPropagation();
    if (!isAdmin) return;
    const sku = byId.get(row.item_id);
    const snapScale = Number(row.scale || 1);
    const currScale = Number(row.current_scale || 1);
    const currBaseQty = Number(row.physical || 0) * (currScale / snapScale);
    const currBaseSym = row.current_symbol || (sku ? unitMap.get(sku.unit_id)?.symbol : '') || row.symbol;
    const currUnitId = row.current_unit_id || sku?.unit_id || '';

    const disp = convertForDisplay(currBaseQty, currBaseSym);
    let defaultUnitId = currUnitId || catalogue?.units.find((u) => u.symbol.toLowerCase() === currBaseSym.toLowerCase())?.id || '';
    let defaultQty = String(Math.round(currBaseQty * 1000) / 1000);

    if (disp.wasScaled && catalogue) {
      const scaledUnit = catalogue.units.find(
        (u) => u.symbol.toLowerCase() === disp.unit.toLowerCase()
      );
      if (scaledUnit) {
        defaultUnitId = scaledUnit.id;
        defaultQty = String(Math.round(disp.value * 1000) / 1000);
      }
    }

    setAdminEditingRow(row);
    setAdminEditQty(defaultQty);
    setAdminEditUnitId(defaultUnitId);
    setAdminEditError('');
  };

  const handleAdminEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !adminEditingRow || !selectedCount) return;

    const numQty = Number(adminEditQty);
    if (!Number.isFinite(numQty) || numQty < 0 || !adminEditUnitId) {
      setAdminEditError(tr('errors.quantity'));
      return;
    }

    setAdminEditSaving(true);
    setAdminEditError('');
    try {
      const res = await fetch('/api/inventory/count/admin-edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          count_id: selectedCount,
          item_id: adminEditingRow.item_id,
          quantity: numQty,
          unit_id: adminEditUnitId,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        if (json.error_code && ['later_movements', 'quantity', 'scope', 'missing', 'forbidden'].includes(json.error_code)) {
          throw new Error(tr(`errors.${json.error_code}`));
        }
        throw new Error(json.error || tr('adminEditError'));
      }

      setAdminEditingRow(null);
      setAdminEditSuccess(tr('adminEditSaved'));
      refreshHistory();
      setReload((v) => v + 1);
    } catch (err: any) {
      setAdminEditError(err?.message || tr('adminEditError'));
    } finally {
      setAdminEditSaving(false);
    }
  };

  async function act(action: string, args: Record<string,unknown> = {}) {
    if (guard.current) return;
    guard.current = true; setBusy(true); setError(''); setNotice('');
    const payload = { id: draft?.id, version: draft?.version, ...args };
    const key = JSON.stringify([action,payload]);
    if (pending.current?.key !== key) pending.current = { key, request: crypto.randomUUID() };
    try {
      const result = await operation(action,{...payload, request: pending.current.request});
      pending.current = null;
      if (action === 'review') {
        if (result?.status === 'unit_conflicts') {
          setUnitConflicts(result.unit_conflicts || []);
          setReview(null);
          return;
        }
        setUnitConflicts([]);
        setShowMissing(false);
        setShowZeroCountInfo(false);
        setReview(result);
        return;
      }
      if (action === 'discard' || result?.status === 'approved') {
        exit(); setNotice(action === 'discard' ? 'discarded' : 'submitted'); return;
      }
      setDraft(result);
      setUnitConflicts(result?.unit_conflicts || []);
      setSelectedCount(''); setReview(null);
      if (['add','replace','remove'].includes(action)) {
        clearEntry();
        if (action === 'add') setPicker('all');
        else requestAnimationFrame(() => search.current?.focus());
      }
    } catch (exception) {
      const message = (exception as {message?: string}).message || '';
      const known = ['changed','consolidated','empty','location','incomplete','acknowledge','later_movements','quantity','scope_changed','forbidden','closed','missing'];
      const code = known.find(k => message === 'count_' + k);
      if (code === 'changed' && draft) {
        setReview(null);
        try { setDraft(await operation('get',{id:draft.id})); } catch { /* Retain the input for retry. */ }
      }
      if (code === 'closed' || code === 'missing') exit();
      setError(code || 'failed');
    } finally { guard.current = false; setBusy(false); }
  }

  function select(i: CountSku, correct = false) {
    setPicker(null); setItem(i); setEditing(correct); setQuantity(correct ? draft?.totals[i.id] || '0' : '');
    setUnitId(i.unit_id); setReview(null); setError('');
  }
  const choice = units.find(u => u.id === unitId);
  const valid = /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(quantity) && Number.isFinite(Number(quantity)) && !!choice;
  const previous = item && draft ? draft.totals[item.id] : undefined;
  const remaining = draft ? Object.keys(draft.scope).length - Object.keys(draft.totals).length : 0;

  return <main className="mx-auto max-w-3xl space-y-4 pb-10">
    <h1 className="flex items-center gap-2 text-2xl font-bold"><ClipboardCheck className="h-6 w-6 text-amber-600" />{tr('title')}</h1>
    {error && <div role="alert" className="rounded-lg bg-rose-50 p-3 text-rose-800">{tr('errors.' + error)}
      {error === 'load' && <Button variant="ghost" onClick={() => setReload(v=>v+1)}>{t('common.refresh')}</Button>}</div>}
    {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-emerald-800">{tr(notice)}</p>}
    {!draft && <>
      {drafts.map(d => <section className={panel} key={d.id}><h2 className="font-bold">{d.date.slice(0,7)} · {locationName(d.location)} · {className(d.class)}</h2>
        <p>{progress(d)} · {savedAt(d)}</p><Button variant="amber" disabled={busy} onClick={() => act('get',{id:d.id})}>{tr('resume')}</Button></section>)}
      <section className={panel}><div className="grid gap-3 sm:grid-cols-3">
        <div><p className="mb-1 text-sm font-semibold">{tr('period')}</p><DatePicker value={date} onChange={v=>setDate(v)} clearable={false} /></div>
        <div><p className="mb-1 text-sm font-semibold">{tr('physicalDate')}</p><DatePicker value={measured} onChange={setMeasured} clearable={false} /></div>
        <div className="text-sm font-semibold">{t('inventory.count.locationFilter')}
          <SearchableSelect
            value={location}
            onChange={setLocation}
            options={[
              ...(catalogue?.locations.map((l) => ({
                value: l.id,
                label: getLocalizedMasterName(l, locale),
              })) ?? []),
              { value: '', label: locationName(null) },
            ]}
          />
        </div>
        <div className="text-sm font-semibold">{t('inventory.count.classFilter')}
          <SearchableSelect
            value={itemClass}
            onChange={setClass}
            options={classes.map((cls) => ({
              value: cls,
              label: className(cls),
            }))}
          />
        </div></div>
        {!location && catalogue && <p className="text-sm">{tr('consolidatedHint')}</p>}
        <Button variant="amber" size="lg" className="w-full sm:w-auto" disabled={!catalogue || busy} onClick={() => act('start',{date,measured,location:location || null,class:itemClass})}>{tr('start')}</Button>
      </section><Button variant="ghost" onClick={onPeriodic}>{tr('periodic')}</Button>
      {closed.length > 0 && <section className={panel}>
        <div className="block font-semibold space-y-1">{tr('history')}
          <SearchableSelect
            value={selectedCount}
            onChange={(val) => {
              setHistory(null);
              setHistoryError(false);
              setSelectedCount(val);
            }}
            placeholder={tr('choosePeriod')}
            options={closed.map((c) => ({
              value: c.id,
              label: `${c.business_date.slice(0, 7)} · ${locationName(c.closing_location)} · ${className(c.closing_class)}`,
            }))}
          />
        </div>
        {selectedCount && <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-stone-600">{tr('physicalDate')} · {closed.find(c=>c.id===selectedCount)?.closing_measured_on}</p>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" disabled={exportingExcel || !history} onClick={handleExportExcel} className="gap-1.5">
              <Download className="h-3.5 w-3.5" />
              <span>{exportingExcel ? tr('exportingExcel') : tr('exportExcel')}</span>
            </Button>
            <Button variant="outline" size="sm" onClick={()=>setReload(x=>x+1)}>{t('common.refresh')}</Button>
          </div>
        </div>}
        {adminEditSuccess && (
          <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-xs font-medium text-emerald-800">
            {adminEditSuccess}
          </p>
        )}
        {historyError && <p role="alert">{tr('errors.load')}</p>}
        {historySummary && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
            {[
              { label: tr('summaryOpening'), val: formatINR(historySummary.openingVal), cls: 'text-stone-900' },
              { label: tr('summaryPurchases'), val: formatINR(historySummary.purchasesVal), cls: 'text-stone-900' },
              { label: tr('summaryClosing'), val: formatINR(historySummary.closingVal), cls: 'text-emerald-800' },
              { label: tr('summaryCalcConsumption'), val: formatINR(historySummary.calcConsumptionVal), cls: 'text-stone-900' },
              { label: tr('summaryRecordedConsumption'), val: historySummary.recordedVal === null ? '—' : formatINR(historySummary.recordedVal), cls: 'text-stone-700' },
              { label: tr('summaryNetVariance'), val: formatINR(historySummary.varianceVal), cls: historySummary.varianceVal < 0 ? 'text-rose-700' : 'text-emerald-700' },
            ].map((kpi) => (
              <div key={kpi.label} className="rounded-xl border border-stone-200 bg-stone-50/70 px-3 py-2">
                <div className="text-[11px] font-medium text-stone-500">{kpi.label}</div>
                <div className={`font-mono text-sm sm:text-base font-bold mt-0.5 ${kpi.cls}`}>{kpi.val}</div>
              </div>
            ))}
          </div>
        )}
        {history && history.map((row) => {
          const sku = byId.get(row.item_id);
          const display = formatInventoryItemDisplay(
            {
              name: row.name,
              name_hi: row.name_hi || sku?.name_hi,
              item_code: row.sku,
              brand_name: sku?.brand_name,
              variant_name: sku?.variant_name,
            },
            { locale, includeCode: true }
          );
          const isExpanded = expandedHistoryItems.has(row.item_id);
          const cacheKey = `${row.item_id}:${selectedClosingMonth}`;
          const purchaseData = purchaseCache[cacheKey];
          const isLoadingPur = loadingPurchases.has(cacheKey);
          const purchaseErr = purchaseErrors[cacheKey];
          const unitCost = Number(row.unit_cost ?? 0);
          const hasCost = unitCost > 0;
          const fmtVal = (qty: number, explicitVal?: number | null) => {
            if (explicitVal !== undefined) return explicitVal === null ? '—' : formatINR(explicitVal);
            if (qty === 0) return formatINR(0);
            return hasCost ? formatINR(qty * unitCost) : '—';
          };
          const openVal = Number(row.opening || 0) * unitCost;
          const purVal = Number(row.purchase_value ?? (Number(row.purchases || 0) * unitCost));
          const closeVal = Number(row.physical || 0) * unitCost;
          const calcConsVal = hasCost || (row.opening === 0 && row.physical === 0) ? openVal + purVal - closeVal : null;
          const varianceQty = row.physical - row.expected;

          return (
            <article key={row.item_id} className="border-t border-stone-200 pt-3">
              <div
                role="button"
                tabIndex={0}
                data-closing-accordion="true"
                aria-expanded={isExpanded}
                onClick={() => toggleHistoryAccordion(row.item_id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    toggleHistoryAccordion(row.item_id);
                  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    const nodes = Array.from(document.querySelectorAll<HTMLElement>('[data-closing-accordion="true"]'));
                    const idx = nodes.indexOf(e.currentTarget);
                    if (idx !== -1 && nodes.length > 0) {
                      const nextIdx = e.key === 'ArrowDown' ? (idx + 1) % nodes.length : (idx - 1 + nodes.length) % nodes.length;
                      nodes[nextIdx]?.focus();
                    }
                  }
                }}
                className="w-full text-left rounded-lg p-1.5 -m-1.5 hover:bg-stone-50/90 transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-amber-500/30"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4 text-amber-700 shrink-0" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-stone-400 shrink-0" />
                      )}
                      <strong className="text-stone-900">{display.canonicalName}</strong>
                      {display.brandLabel && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-stone-100 text-stone-700 border border-stone-200 text-[10px] font-semibold">
                          {display.brandLabel}
                        </span>
                      )}
                      <small className="font-mono text-stone-400">{row.sku}</small>
                      <span className="text-[11px] font-mono font-semibold text-amber-800 bg-amber-50 border border-amber-200/80 px-1.5 py-0.5 rounded">
                        {hasCost
                          ? formatSmartRate(unitCost, row.symbol, locale, { unitSymbolHi: row.symbol_hi })
                          : t('inventory.catalogue.uncosted')}
                      </span>
                    </div>
                    <p className="text-xs text-stone-500 pl-5 mt-0.5">{tr(row.entered ? 'entered' : 'omitted')}</p>
                  </div>

                  {isAdmin && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={(e) => openAdminEdit(e, row)}
                      className="h-7 px-2.5 text-xs shrink-0 border-amber-300 text-amber-900 hover:bg-amber-50 gap-1"
                    >
                      <Edit2 className="h-3 w-3" />
                      <span>{tr('adminEdit')}</span>
                    </Button>
                  )}
                </div>

                <dl className="mt-2 pl-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  <div>
                    <dt className="text-xs text-stone-500">{tr('opening')}</dt>
                    <dd className="font-semibold text-stone-900">
                      {formatSmartQty(row.opening, row.symbol, locale, row.symbol_hi)}
                      <span className="block text-[11px] font-mono font-normal text-stone-500">{fmtVal(row.opening)}</span>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-stone-500">{tr('purchases')}</dt>
                    <dd className="font-semibold text-stone-900">
                      {formatSmartQty(row.purchases, row.symbol, locale, row.symbol_hi)}
                      <span className="block text-[11px] font-mono font-normal text-stone-500">{fmtVal(row.purchases, purVal)}</span>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-stone-500">{tr('physical')}</dt>
                    <dd className="font-semibold text-stone-900">
                      {formatSmartQty(row.physical, row.symbol, locale, row.symbol_hi)}
                      <span className="block text-[11px] font-mono font-normal text-stone-500">{fmtVal(row.physical)}</span>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-stone-500">{tr('consumption')}</dt>
                    <dd className={row.consumption < 0 ? 'font-bold text-amber-800' : 'font-semibold text-stone-900'}>
                      {formatSmartQty(row.consumption, row.symbol, locale, row.symbol_hi)}
                      <span className="block text-[11px] font-mono font-normal text-stone-500">
                        {row.consumption === 0 ? formatINR(0) : calcConsVal !== null ? formatINR(calcConsVal) : '—'}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-stone-500">{tr('recordedConsumption')}</dt>
                    <dd className="font-semibold text-stone-700">
                      {formatSmartQty(row.recorded_consumption ?? 0, row.symbol, locale, row.symbol_hi)}
                      <span className="block text-[11px] font-mono font-normal text-stone-500">
                        {row.recorded_consumption_value != null ? formatINR(row.recorded_consumption_value) : '—'}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-stone-500">{tr('variance')}</dt>
                    <dd className={varianceQty < 0 ? 'font-semibold text-rose-700' : varianceQty > 0 ? 'font-semibold text-emerald-700' : 'font-semibold text-stone-900'}>
                      {formatSmartQty(varianceQty, row.symbol, locale, row.symbol_hi)}
                      <span className="block text-[11px] font-mono font-normal text-stone-500">{fmtVal(varianceQty)}</span>
                    </dd>
                  </div>
                </dl>
                {row.consumption < 0 && <p className="text-xs text-amber-800 pl-5 mt-1">{tr('surplus')}</p>}
              </div>

              {/* Smooth Accordion Purchase History Panel */}
              <div
                className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
                  isExpanded ? 'grid-rows-[1fr] opacity-100 mt-2.5' : 'grid-rows-[0fr] opacity-0'
                }`}
              >
                <div className="overflow-hidden">
                  <div className="ml-0 sm:ml-5 rounded-xl border border-stone-200 bg-stone-50/80 p-3 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-stone-200/80">
                      <span className="font-bold text-stone-800 flex items-center gap-1.5">
                        <ShoppingBag className="h-3.5 w-3.5 text-amber-600" />
                        {tr('purchaseHistoryTitle', { month: selectedClosingMonth })}
                      </span>
                      {purchaseData && (
                        <span className="font-mono font-semibold text-stone-700">
                          {formatSmartQty(purchaseData.total_quantity, purchaseData.base_unit_symbol || row.symbol, locale, purchaseData.base_unit_symbol_hi)}
                        </span>
                      )}
                    </div>

                    {isLoadingPur ? (
                      <div className="py-4 flex items-center justify-center gap-2 text-stone-500">
                        <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
                        <span>{tr('loadingPurchases')}</span>
                      </div>
                    ) : purchaseErr ? (
                      <p role="alert" className="py-2 text-rose-700">{purchaseErr}</p>
                    ) : !purchaseData || purchaseData.lines.length === 0 ? (
                      <p className="py-3 text-center text-stone-500 italic">{tr('noPurchasesInMonth')}</p>
                    ) : (
                      <>
                        {/* Desktop table */}
                        <div className="hidden sm:block overflow-x-auto rounded-lg border border-stone-200 bg-white">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-stone-50 text-stone-500 border-b border-stone-200">
                              <tr>
                                <th className="px-2.5 py-1.5 font-semibold">{tr('colDate')}</th>
                                <th className="px-2.5 py-1.5 font-semibold">{tr('colVendor')}</th>
                                <th className="px-2.5 py-1.5 font-semibold">{tr('colPoInvoice')}</th>
                                <th className="px-2.5 py-1.5 font-semibold text-right">{tr('colQty')}</th>
                                <th className="px-2.5 py-1.5 font-semibold text-right">{tr('colRate')}</th>
                                <th className="px-2.5 py-1.5 font-semibold text-right">{tr('colTotal')}</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-stone-100">
                              {purchaseData.lines.map((pl) => {
                                const unitSym = purchaseData.base_unit_symbol || row.symbol;
                                const unitSymHi = purchaseData.base_unit_symbol_hi;
                                const vendorLabel = getLocalizedMasterName(
                                  { name: pl.vendor_name, name_hi: pl.vendor_name_hi },
                                  locale
                                );
                                const refLabel = pl.invoice_number
                                  ? `${pl.purchase_number || ''} / ${pl.invoice_number}`.replace(/^ \/ /, '')
                                  : pl.purchase_number || '—';
                                const anom = anomalyByLineId[pl.id];
                                return (
                                  <tr key={pl.id} className={anom ? 'bg-rose-50/70 hover:bg-rose-50' : 'hover:bg-stone-50/70'}>
                                    <td className="px-2.5 py-1.5 font-mono text-stone-700 whitespace-nowrap">
                                      {formatDisplayDate(pl.purchase_date, 'short')}
                                    </td>
                                    <td className="px-2.5 py-1.5 font-medium text-stone-900">{vendorLabel}</td>
                                    <td className="px-2.5 py-1.5 font-mono text-stone-600 whitespace-nowrap">{refLabel}</td>
                                    <td className="px-2.5 py-1.5 text-right font-mono font-semibold text-stone-900 whitespace-nowrap">
                                      {formatSmartQty(pl.quantity, unitSym, locale, unitSymHi)}
                                    </td>
                                    <td className="px-2.5 py-1.5 text-right font-mono text-stone-600 whitespace-nowrap">
                                      <div>{pl.rate != null ? formatSmartRate(pl.rate, unitSym, locale, { forQty: pl.quantity, unitSymbolHi: unitSymHi }) : '—'}</div>
                                      {anom && (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            router.push(`/finance/purchases?view=invoices&itemId=${row.item_id}`);
                                          }}
                                          aria-label={t('purchases.invoices.viewItemHistory')}
                                          title={t('purchases.invoices.viewItemHistory')}
                                          className="inline-flex items-center gap-0.5 rounded-full bg-rose-100 border border-rose-300 px-1.5 py-0.2 text-[10px] font-bold text-rose-800 mt-0.5 cursor-pointer hover:bg-rose-200/80 hover:border-rose-400 focus:outline-none focus:ring-2 focus:ring-rose-500/40 transition-colors"
                                        >
                                          <AlertTriangle className="h-2.5 w-2.5" />
                                          {anom.ratio.toFixed(2)}× vs {formatINR(Math.round(anom.displayMedianBulkRate * 100) / 100)}/{anom.displayBulkUnit}
                                        </button>
                                      )}
                                    </td>
                                    <td className="px-2.5 py-1.5 text-right font-mono font-semibold text-stone-900 whitespace-nowrap">
                                      {pl.total_amount != null ? formatINR(pl.total_amount) : '—'}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                            <tfoot className="bg-stone-100/90 border-t border-stone-200 font-bold text-stone-900">
                              <tr>
                                <td colSpan={3} className="px-2.5 py-1.5">{tr('totalReconciled')}</td>
                                <td className="px-2.5 py-1.5 text-right font-mono whitespace-nowrap">
                                  {formatSmartQty(purchaseData.total_quantity, purchaseData.base_unit_symbol || row.symbol, locale, purchaseData.base_unit_symbol_hi)}
                                </td>
                                <td className="px-2.5 py-1.5"></td>
                                <td className="px-2.5 py-1.5 text-right font-mono whitespace-nowrap">
                                  {purchaseData.total_amount != null ? formatINR(purchaseData.total_amount) : '—'}
                                </td>
                              </tr>
                            </tfoot>
                          </table>
                        </div>

                        {/* Mobile cards (375px clean) */}
                        <div className="sm:hidden space-y-2">
                          {purchaseData.lines.map((pl) => {
                            const unitSym = purchaseData.base_unit_symbol || row.symbol;
                            const unitSymHi = purchaseData.base_unit_symbol_hi;
                            const vendorLabel = getLocalizedMasterName(
                              { name: pl.vendor_name, name_hi: pl.vendor_name_hi },
                              locale
                            );
                            const refLabel = pl.invoice_number
                              ? `${pl.purchase_number || ''} / ${pl.invoice_number}`.replace(/^ \/ /, '')
                              : pl.purchase_number || '—';
                            const anom = anomalyByLineId[pl.id];
                            return (
                              <div key={pl.id} className={`rounded-lg border p-2.5 space-y-1 ${anom ? 'border-rose-300 bg-rose-50/70' : 'border-stone-200 bg-white'}`}>
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-semibold text-stone-900 truncate">{vendorLabel}</span>
                                  <span className="font-mono font-bold text-stone-900 shrink-0">
                                    {pl.total_amount != null ? formatINR(pl.total_amount) : '—'}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between gap-2 text-[11px] text-stone-500">
                                  <span className="font-mono">{formatDisplayDate(pl.purchase_date, 'short')} · {refLabel}</span>
                                  <span className="font-mono text-stone-700">
                                    {formatSmartQty(pl.quantity, unitSym, locale, unitSymHi)}
                                    {pl.rate != null ? ` @ ${formatSmartRate(pl.rate, unitSym, locale, { forQty: pl.quantity, unitSymbolHi: unitSymHi })}` : ''}
                                  </span>
                                </div>
                                {anom && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      router.push(`/finance/purchases?view=invoices&itemId=${row.item_id}`);
                                    }}
                                    aria-label={t('purchases.invoices.viewItemHistory')}
                                    title={t('purchases.invoices.viewItemHistory')}
                                    className="inline-flex items-center gap-1 rounded-full bg-rose-100 border border-rose-300 px-2 py-0.5 text-[10px] font-bold text-rose-800 cursor-pointer hover:bg-rose-200/80 hover:border-rose-400 focus:outline-none focus:ring-2 focus:ring-rose-500/40 transition-colors"
                                  >
                                    <AlertTriangle className="h-2.5 w-2.5" />
                                    {anom.ratio.toFixed(2)}× vs {formatINR(Math.round(anom.displayMedianBulkRate * 100) / 100)}/{anom.displayBulkUnit}
                                  </button>
                                )}
                              </div>
                            );
                          })}
                          <div className="flex items-center justify-between rounded-lg bg-stone-200/70 px-2.5 py-1.5 font-bold text-stone-900">
                            <span>{tr('totalReconciled')}</span>
                            <span className="font-mono">
                              {formatSmartQty(purchaseData.total_quantity, purchaseData.base_unit_symbol || row.symbol, locale, purchaseData.base_unit_symbol_hi)}
                              {purchaseData.total_amount != null ? ` · ${formatINR(purchaseData.total_amount)}` : ''}
                            </span>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </section>}
    </>}

    {/* Admin-Only Finalized Count Edit Modal */}
    {isAdmin && adminEditingRow && (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={tr('adminEditTitle')}
        className="fixed inset-0 z-60 flex items-center justify-center bg-black/50 p-3"
      >
        <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-stone-200 overflow-hidden">
          <div className="flex items-center justify-between border-b border-stone-200 bg-stone-50 px-4 py-3">
            <div>
              <h2 className="text-base font-bold text-stone-900">{tr('adminEditTitle')}</h2>
              <p className="text-xs text-stone-600">
                {getLocalizedMasterName(adminEditingRow, locale)}{' '}
                <span className="font-mono text-stone-400">{adminEditingRow.sku}</span>
              </p>
            </div>
            <button
              type="button"
              aria-label={t('common.close')}
              onClick={() => setAdminEditingRow(null)}
              className="rounded-lg p-1 text-stone-500 hover:bg-stone-200/70"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <form onSubmit={handleAdminEditSubmit} className="p-4 space-y-4">
            <p className="rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-xs text-amber-950">
              {tr('adminEditNote')}
            </p>

            {adminEditError && (
              <div role="alert" className="rounded-lg bg-rose-50 border border-rose-200 p-2.5 text-xs text-rose-800">
                {adminEditError}
              </div>
            )}

            <div className="grid grid-cols-[1fr_minmax(7rem,42%)] gap-2.5">
              <label className="text-xs font-semibold text-stone-700">
                {tr('correctTotal')}
                <input
                  type="number"
                  step="any"
                  min="0"
                  required
                  autoFocus
                  disabled={adminEditSaving}
                  value={adminEditQty}
                  onChange={(e) => setAdminEditQty(e.target.value)}
                  className={field + ' mt-1 text-lg font-bold'}
                />
              </label>

              <div className="text-xs font-semibold text-stone-700 space-y-1">
                <span>{tr('unit')}</span>
                <SearchableSelect
                  disabled={adminEditSaving}
                  value={adminEditUnitId}
                  onChange={setAdminEditUnitId}
                  searchable={false}
                  options={adminEditUnits.map((u) => ({
                    value: u.id,
                    label: u.label,
                  }))}
                />
              </div>
            </div>

            {(() => {
              const selUnit = adminEditUnits.find((u) => u.id === adminEditUnitId);
              const q = Number(adminEditQty);
              if (selUnit && Number.isFinite(q) && q >= 0) {
                const snapScale = Number(adminEditingRow.scale || 1);
                const currScale = Number(adminEditingRow.current_scale || 1);
                const qtyInCurrentBase = q * selUnit.factor;
                const qtyInSnapUnit = qtyInCurrentBase * (snapScale / currScale);
                const currSym = adminEditingRow.current_symbol || (adminEditSku ? unitMap.get(adminEditSku.unit_id)?.symbol : '') || adminEditingRow.symbol;
                const currSymHi = adminEditingRow.current_symbol_hi || (adminEditSku ? unitMap.get(adminEditSku.unit_id)?.symbol_hi : null);
                const snapFormatted = formatSmartQty(qtyInSnapUnit, adminEditingRow.symbol, locale, adminEditingRow.symbol_hi);
                const currFormatted = formatSmartQty(qtyInCurrentBase, currSym, locale, currSymHi);
                const previewText = currSym.toLowerCase() !== (adminEditingRow.symbol || '').toLowerCase()
                  ? `${snapFormatted} (${currFormatted})`
                  : snapFormatted;
                return (
                  <p className="text-xs text-stone-600 font-medium">
                    {tr('newTotal', {
                      quantity: previewText,
                    })}
                  </p>
                );
              }
              return null;
            })()}

            <div className="flex justify-end gap-2 pt-2 border-t border-stone-100">
              <Button
                type="button"
                variant="outline"
                disabled={adminEditSaving}
                onClick={() => setAdminEditingRow(null)}
              >
                {t('common.cancel')}
              </Button>
              <Button type="submit" variant="amber" disabled={adminEditSaving}>
                {adminEditSaving ? tr('saving') : tr('replace')}
              </Button>
            </div>
          </form>
        </div>
      </div>
    )}

    {draft && <>
      <section className={panel}><div className="flex flex-wrap items-center justify-between gap-2"><strong>{draft.date.slice(0,7)} · {locationName(draft.location)} · {className(draft.class)}</strong>
        <Button size="sm" variant="outline" disabled={busy} onClick={exit}>{tr('exit')}</Button></div>
        <div className="flex flex-wrap justify-between gap-2 text-sm"><b>{progress(draft)}</b><span role="status">{busy ? tr('saving') : savedAt(draft)}</span></div>
        <progress className="h-2 w-full accent-amber-600" max={Object.keys(draft.scope).length} value={Object.keys(draft.totals).length} aria-label={progress(draft)} />
        {!review && <button type="button" ref={search} className="flex min-h-12 w-full items-center gap-2 rounded-lg border border-stone-300 px-3 text-left text-stone-700" disabled={busy} onClick={()=>setPicker('all')}><Search size={18}/>{t('purchases.bills.searchItemPlaceholder')}</button>}
        {item && (() => {
          const itemDisp = formatInventoryItemDisplay(item, { locale, includeCode: true });
          return (
            <form className="space-y-3 rounded-xl bg-amber-50 p-4" onSubmit={e=>{e.preventDefault(); if(valid && choice) act(editing?'replace':'add',{
              item:item.id,quantity:quantity.replace(/^\./,'0.').replace(/\.$/,''),unit:choice.id,factor:String(choice.factor) });}}>
              <h2 className="font-bold flex items-center gap-1.5 flex-wrap">
                <span>{itemDisp.canonicalName}</span>
                {itemDisp.brandLabel && (
                  <span className="text-[11px] font-semibold bg-white px-1.5 py-0.5 rounded border border-amber-200 text-stone-700">
                    {itemDisp.brandLabel}
                  </span>
                )}
                <small className="font-mono text-stone-500">{item.item_code}</small>
              </h2>
              <p>{previous === undefined ? tr('notCounted') : tr('previous',{quantity:fmt(item.id,previous)})}</p>
              <div className="grid grid-cols-[1fr_minmax(6rem,40%)] gap-2">
                <label>{editing ? tr('correctTotal') : tr('newQuantity')}<input ref={amount} disabled={busy} inputMode="decimal" autoComplete="off" value={quantity} onChange={e=>setQuantity(e.target.value)} className={field + ' text-xl font-semibold'} /></label>
                <div className="space-y-1">
                  <span className="block text-sm font-medium text-stone-700">{t('inventory.closing.unit')}</span>
                  <SearchableSelect
                    disabled={busy}
                    value={unitId}
                    onChange={setUnitId}
                    searchable={false}
                    options={units.map((u) => ({
                      value: u.id,
                      label: u.label,
                    }))}
                  />
                </div></div>
              {valid && choice && <p aria-live="polite">{tr('newTotal',{quantity:fmt(item.id,(editing?0:Number(previous || 0)) + Number(quantity)*choice.factor)})}</p>}
              <Button variant="amber" type="submit" disabled={!valid || busy}>{tr(editing?'replace':'add')}</Button>
              <Button type="button" variant="ghost" disabled={busy} onClick={clearEntry}>{t('common.cancel')}</Button>
            </form>
          );
        })()}
      </section>
      {unitConflicts.length > 0 && (
        <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 sm:p-5 space-y-3" role="alert">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <h2 className="font-bold text-amber-950">{tr('unitConflictsTitle', { count: unitConflicts.length })}</h2>
              <p className="text-sm text-amber-900 mt-0.5">{tr('unitConflictsDesc')}</p>
            </div>
          </div>
          <ul className="divide-y divide-amber-200/80 rounded-lg border border-amber-200 bg-white">
            {unitConflicts.map(uc => {
              const sku = byId.get(uc.id);
              return (
                <li key={uc.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-stone-900">{getLocalizedMasterName(uc, locale)} <small className="font-mono text-stone-500">{uc.sku}</small></p>
                    <p className="text-xs text-stone-600">{tr('unitConflictLine', { qty: uc.qty, oldUnit: uc.old_symbol, newUnit: uc.new_symbol })}</p>
                  </div>
                  <Button size="sm" variant="amber" disabled={busy || !sku} onClick={() => sku && select(sku, true)}>
                    {tr('updateCount')}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <section className={panel}><h2 className="font-bold">{tr('counted',{count:Object.keys(draft.totals).length})}</h2>
        {Object.entries(draft.totals).map(([id,qty])=>{
          const sku=byId.get(id);
          const skuDisp = formatInventoryItemDisplay(sku, { locale, includeCode: true });
          return <div key={id} className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-2">
            <div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <b>{skuDisp.canonicalName || getLocalizedMasterName(sku,locale)}</b>
                {skuDisp.brandLabel && (
                  <span className="text-[10px] font-semibold bg-stone-100 text-stone-700 px-1.5 py-0.5 rounded border border-stone-200">
                    {skuDisp.brandLabel}
                  </span>
                )}
              </div>
              <small className="block font-mono text-stone-400">{sku?.item_code}</small>
            </div>
            <strong>{fmt(id,qty)}</strong>
            {!review && <div><Button size="sm" variant="ghost" disabled={busy || !sku} onClick={()=>sku && select(sku,true)}>{tr('edit')}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={()=>act('remove',{item:id})}>{tr('remove')}</Button></div>}
          </div>;
        })}
        {remaining>0 && <Button variant="outline" disabled={busy} onClick={()=>setPicker('remaining')}>{tr('remaining',{count:remaining})}</Button>}
      </section>
      {review && (
        <div role="dialog" aria-modal="true" aria-label={tr('modalTitle')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3">
          <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-stone-200 overflow-hidden flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between gap-2 border-b border-stone-200 px-4 py-3 sm:px-6 bg-stone-50">
              <div>
                <h2 className="text-lg font-bold text-stone-900">{tr('modalTitle')}</h2>
                <p className="text-xs sm:text-sm text-stone-600">
                  {tr('modalSummary', {
                    counted: review.counted_count ?? Object.keys(draft.totals).length,
                    uncounted: (review.missing.length + (review.uncounted_zero_count ?? 0)) || remaining,
                  })}
                  {' · '}
                  {tr('impact', { count: review.variances, value: formatINR(review.value) })}
                </p>
              </div>
              <button type="button" aria-label={t('common.close')} onClick={() => setReview(null)} className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-200/70">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
              {!draft.location && review.variances > 0 && (
                <p className="rounded-lg bg-stone-100 p-3 text-sm text-stone-700">{tr('consolidatedReview')}</p>
              )}

              {review.missing.length > 0 ? (
                <div className="space-y-3">
                  <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-amber-950">
                    <AlertTriangle className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
                    <div className="text-sm space-y-1">
                      <p className="font-semibold">{tr('warning', { count: review.missing.length })}</p>
                      <p>{tr('modalWarningBanner')}</p>
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-xl border border-stone-200">
                    <table className="w-full text-left text-xs sm:text-sm">
                      <thead className="bg-stone-50 text-stone-600 border-b border-stone-200">
                        <tr>
                          <th className="px-3 py-2 font-semibold">{tr('colItem')}</th>
                          <th className="px-3 py-2 font-semibold hidden sm:table-cell">{tr('colCategory')}</th>
                          <th className="px-3 py-2 font-semibold text-right">{tr('colAppStock')}</th>
                          <th className="px-3 py-2 font-semibold text-right">{tr('colEstValue')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {review.missing.map(row => {
                          const sku = byId.get(row.id);
                          const itemName = row.name
                            ? getLocalizedMasterName({ name: row.name, name_hi: row.name_hi || sku?.name_hi }, locale)
                            : getLocalizedMasterName(sku, locale);
                          const catName = row.category ? getLocalizedMasterName({ name: row.category, name_hi: row.category_hi }, locale) : '—';
                          const estVal = row.value ?? (row.expected * (row.wac_cost ?? 0));
                          return (
                            <tr key={row.id} className="hover:bg-stone-50/70">
                              <td className="px-3 py-2">
                                <div className="font-medium text-stone-900">{itemName}</div>
                                <div className="text-[11px] text-stone-500 sm:hidden">{catName}</div>
                              </td>
                              <td className="px-3 py-2 text-stone-600 hidden sm:table-cell">{catName}</td>
                              <td className="px-3 py-2 text-right font-mono font-semibold text-stone-900 whitespace-nowrap">
                                {row.unit_symbol ? formatSmartQty(Number(row.expected), row.unit_symbol, locale) : fmt(row.id, row.expected)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-stone-700 whitespace-nowrap">
                                {formatINR(estVal)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm font-medium text-emerald-900">
                  {tr('allUncountedZero')}
                </p>
              )}

              {(review.uncounted_zero_count ?? 0) > 0 && (
                <div className="rounded-xl border border-stone-200 bg-stone-50/70">
                  <button
                    type="button"
                    onClick={() => setShowZeroCountInfo(v => !v)}
                    className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs sm:text-sm font-medium text-stone-700"
                  >
                    <span>{tr('modalZeroCount', { count: review.uncounted_zero_count ?? 0 })}</span>
                    {showZeroCountInfo ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  </button>
                  {showZeroCountInfo && (
                    <p className="border-t border-stone-200 px-3.5 py-2.5 text-xs text-stone-600">
                      {tr('zeroEffect')}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-between gap-2.5 border-t border-stone-200 bg-stone-50 px-4 py-3 sm:px-6">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  const ids = new Set(review.missing.map(m => m.id));
                  setReview(null);
                  if (ids.size > 0) {
                    setNonzeroMissingIds(ids);
                    setPicker('remaining_nonzero');
                  }
                }}
              >
                {review.missing.length > 0 ? tr('goBackAndCount') : tr('back')}
              </Button>
              <Button
                variant="amber"
                disabled={busy}
                onClick={() => act('submit', { stamp: review.stamp, acknowledge_zero: review.missing.length > 0 })}
              >
                {review.missing.length > 0 ? tr('confirmAndSaveZero') : tr('submit')}
              </Button>
            </div>
          </div>
        </div>
      )}
      <div className="flex flex-wrap justify-between gap-3">
        <Button variant="ghost" disabled={busy} onClick={()=>{if(window.confirm(tr('confirmDiscard'))) act('discard');}}>{tr('discard')}</Button>
        <Button variant="amber" disabled={busy || !!item}
          onClick={()=>act('review',{})}>{tr('review')}</Button></div>
      {picker && <InventoryItemPicker groups={groups} aliases={aliases} onClose={()=>setPicker(null)} onSelect={g=>select(g.variants[0])} />}
    </>}
  </main>;
}
