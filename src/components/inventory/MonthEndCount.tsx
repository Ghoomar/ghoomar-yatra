'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, ClipboardCheck, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { DatePicker } from '@/components/ui/DatePicker';
import { InventoryItemPicker } from './InventoryItemPicker';
import { createClient } from '@/lib/supabase/client';
import { getTodayBusinessDate, formatINR } from '@/lib/utils';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { formatQuantity, type ExplicitConversion } from '@/lib/sops/costing/units';
import { countUnits, type CountSku, type CountPack, type CountUnit } from '@/lib/inventory/count-units';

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
type ClosedCount = { id: string; business_date: string; closing_location: string | null; closing_class: string; closing_measured_on: string; approved_at: string };
type HistoryLine = { item_id: string; name: string; name_hi?: string; sku: string; symbol: string; opening: number; purchases: number; physical: number; consumption: number; expected: number; entered: boolean };
type Catalogue = {
  items: CountSku[]; units: CountUnit[]; locations: Location[]; packs: CountPack[];
  conversions: ExplicitConversion[]; aliases: Record<string, string[]>;
};
const panel = 'rounded-xl border border-stone-200 bg-white p-4 sm:p-6 space-y-4';
const field = 'min-h-11 w-full rounded-lg border border-stone-300 bg-white px-3 text-base';

async function loadCatalogue(): Promise<Catalogue> {
  const db = createClient();
  const [items, units, locations, packs, conversions, aliases] = await Promise.all([
    db.from('inventory_items').select('id,name,name_hi,item_code,unit_id,group_id,brand_name,variant_name,secondary_unit_id,conversion_factor').order('name'),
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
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

  useEffect(() => {
    if (!selectedCount) return;
    let active = true;
    const refresh = () => {
      operation('history',{id:selectedCount}).then(rows => { if (active) { setHistory(rows); setHistoryError(false); } })
        .catch(() => { if (active) setHistoryError(true); });
    };
    refresh();
    window.addEventListener('focus',refresh);
    return () => { active=false; window.removeEventListener('focus',refresh); };
  },[selectedCount,reload]);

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
  const fmt = (id: string, value: number | string) => formatQuantity(Number(value),unitMap.get(draft?.scope[id] || '')?.symbol,locale);
  const className = (cls: string) => cls === 'CONSUMABLES' ? t('inventory.count.consumablesOnly') :
    cls === 'All' ? t('inventory.count.allClasses') : t(`inventory.classes.${cls}`);
  const locationName = (id: string | null) => id ? getLocalizedMasterName(catalogue?.locations.find(l => l.id === id),locale) : t('inventory.count.allLocations');
  const progress = (d: Draft) => tr('progress',{ counted: Object.keys(d.totals).length, total: Object.keys(d.scope).length });
  const savedAt = (d: Draft) => tr('lastSaved',{ time: new Date(d.saved).toLocaleString(locale === 'hi' ? 'hi-IN-u-nu-latn' : 'en-IN') });
  const clearEntry = () => { setItem(null); setQuantity(''); setEditing(false); setPicker(null); };
  const exit = () => { clearEntry(); setDraft(null); setReview(null); setUnitConflicts([]); setReload(v => v+1); };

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
        <label className="text-sm font-semibold">{t('inventory.count.locationFilter')}<select value={location} onChange={e=>setLocation(e.target.value)} className={field}>
          {catalogue?.locations.map(l=><option key={l.id} value={l.id}>{getLocalizedMasterName(l,locale)}</option>)}
          <option value="">{locationName(null)}</option></select></label>
        <label className="text-sm font-semibold">{t('inventory.count.classFilter')}<select value={itemClass} onChange={e=>setClass(e.target.value)} className={field}>
          {classes.map(cls=><option key={cls} value={cls}>{className(cls)}</option>)}</select></label></div>
        {!location && catalogue && <p className="text-sm">{tr('consolidatedHint')}</p>}
        <Button variant="amber" size="lg" className="w-full sm:w-auto" disabled={!catalogue || busy} onClick={() => act('start',{date,measured,location:location || null,class:itemClass})}>{tr('start')}</Button>
      </section><Button variant="ghost" onClick={onPeriodic}>{tr('periodic')}</Button>
      {closed.length > 0 && <section className={panel}>
        <label className="block font-semibold">{tr('history')}<select className={field} value={selectedCount}
          onChange={e=>{setHistory(null); setHistoryError(false); setSelectedCount(e.target.value);}}>
          <option value="">{tr('choosePeriod')}</option>{closed.map(c=><option key={c.id} value={c.id}>
            {c.business_date.slice(0,7)} · {locationName(c.closing_location)} · {className(c.closing_class)}</option>)}</select></label>
        {selectedCount && <><p>{tr('physicalDate')} · {closed.find(c=>c.id===selectedCount)?.closing_measured_on}</p>
          <Button variant="outline" onClick={()=>setReload(x=>x+1)}>{t('common.refresh')}</Button></>}
        {historyError && <p role="alert">{tr('errors.load')}</p>}
        {history && history.map(row=><article key={row.item_id} className="border-t pt-3">
          <strong>{getLocalizedMasterName(row,locale)}</strong> <small>{row.sku}</small>
          <p className="text-sm">{tr(row.entered?'entered':'omitted')}</p>
          <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">{([
            ['opening',row.opening],['purchases',row.purchases],['physical',row.physical],
            ['consumption',row.consumption],['variance',row.physical-row.expected]
          ] as const).map(([key,value])=><div key={key}><dt className="text-xs">{tr(key)}</dt>
            <dd className={key==='consumption' && value<0?'font-bold text-amber-800':'font-semibold'}>{formatQuantity(value,row.symbol,locale)}</dd></div>)}</dl>
          {row.consumption<0 && <p className="text-sm text-amber-800">{tr('surplus')}</p>}
        </article>)}
      </section>}
    </>}
    {draft && <>
      <section className={panel}><div className="flex flex-wrap items-center justify-between gap-2"><strong>{draft.date.slice(0,7)} · {locationName(draft.location)} · {className(draft.class)}</strong>
        <Button size="sm" variant="outline" disabled={busy} onClick={exit}>{tr('exit')}</Button></div>
        <div className="flex flex-wrap justify-between gap-2 text-sm"><b>{progress(draft)}</b><span role="status">{busy ? tr('saving') : savedAt(draft)}</span></div>
        <progress className="h-2 w-full accent-amber-600" max={Object.keys(draft.scope).length} value={Object.keys(draft.totals).length} aria-label={progress(draft)} />
        {!review && <button type="button" ref={search} className="flex min-h-12 w-full items-center gap-2 rounded-lg border border-stone-300 px-3 text-left text-stone-700" disabled={busy} onClick={()=>setPicker('all')}><Search size={18}/>{t('purchases.bills.searchItemPlaceholder')}</button>}
        {item && <form className="space-y-3 rounded-xl bg-amber-50 p-4" onSubmit={e=>{e.preventDefault(); if(valid && choice) act(editing?'replace':'add',{
          item:item.id,quantity:quantity.replace(/^\./,'0.').replace(/\.$/,''),unit:choice.id,factor:String(choice.factor) });}}>
          <h2 className="font-bold">{getLocalizedMasterName(item,locale)} <small className="font-mono">{item.item_code}</small></h2>
          <p>{previous === undefined ? tr('notCounted') : tr('previous',{quantity:fmt(item.id,previous)})}</p>
          <div className="grid grid-cols-[1fr_minmax(6rem,40%)] gap-2">
            <label>{editing ? tr('correctTotal') : tr('newQuantity')}<input ref={amount} disabled={busy} inputMode="decimal" autoComplete="off" value={quantity} onChange={e=>setQuantity(e.target.value)} className={field + ' text-xl font-semibold'} /></label>
            <label>{t('inventory.closing.unit')}<select disabled={busy} value={unitId} onChange={e=>setUnitId(e.target.value)} className={field}>{units.map(u=><option key={u.id} value={u.id}>{u.label}</option>)}</select></label></div>
          {valid && choice && <p aria-live="polite">{tr('newTotal',{quantity:fmt(item.id,(editing?0:Number(previous || 0)) + Number(quantity)*choice.factor)})}</p>}
          <Button variant="amber" type="submit" disabled={!valid || busy}>{tr(editing?'replace':'add')}</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={clearEntry}>{t('common.cancel')}</Button>
        </form>}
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
        {Object.entries(draft.totals).map(([id,qty])=>{const sku=byId.get(id);return <div key={id} className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-2">
          <div><b>{getLocalizedMasterName(sku,locale)}</b><small className="block font-mono">{sku?.item_code}</small></div><strong>{fmt(id,qty)}</strong>
          {!review && <div><Button size="sm" variant="ghost" disabled={busy || !sku} onClick={()=>sku && select(sku,true)}>{tr('edit')}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={()=>act('remove',{item:id})}>{tr('remove')}</Button></div>}</div>;})}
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
                          const itemName = row.name ? getLocalizedMasterName({ name: row.name, name_hi: row.name_hi }, locale) : getLocalizedMasterName(sku, locale);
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
                                {row.unit_symbol ? formatQuantity(Number(row.expected), row.unit_symbol, locale) : fmt(row.id, row.expected)}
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
