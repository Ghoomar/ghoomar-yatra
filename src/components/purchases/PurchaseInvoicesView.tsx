'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search, ChevronRight, AlertTriangle } from 'lucide-react';
import type { HistoricalLineAnomalyMeta } from '@/lib/purchases/price-anomaly';
import { createClient } from '@/lib/supabase/client';
import { useI18n } from '@/lib/i18n/context';
import { useAppRole } from '@/components/layout/AppShell';
import { getLocalizedMasterName, getLocalizedMasterSymbol } from '@/lib/i18n/master-data';
import { getSearchableItemText, normalizeSearchTokens } from '@/lib/inventory/search';
import { formatINR, getTodayBusinessDate } from '@/lib/utils';
import { purchasePeriod } from '@/lib/date/purchase-period';
import { DatePicker, formatDisplayDate } from '@/components/ui/DatePicker';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { useTableSort, SortHeader } from '@/components/ui/TableSort';
import { formatSmartQty, formatSmartRate } from '@/lib/units/display-format';
import { formatInventoryItemDisplay, resolveInventorySearchDisplay, highlightMatchSegments } from '@/lib/inventory/display';
import { PurchaseDetails, type PurchaseInvoiceRecord } from './PurchaseDetails';
export type { PurchaseInvoiceRecord } from './PurchaseDetails';

interface PurchaseInvoicesViewProps {
  items: any[]; aliasesMap: Record<string,string[]>; groups: any[]; vendors: any[]; revision: number;
  loading: boolean;
  initialItemId?: string | null;
  selectedVendorOverride?: { vendorId: string; nonce: number } | null;
  onVendorFilterChange?: (vendorId: string) => void;
  onClearItemIdUrl?: () => void;
  onRefresh: () => void;
  onNewInvoice: () => void;
  onRecordPayment: (vendorId?: string) => void;
  onCancelInvoice?: (invoice: PurchaseInvoiceRecord) => void;
  onEditInvoice?: (invoice: PurchaseInvoiceRecord) => void;
  onDeleteInvoice?: (invoice: PurchaseInvoiceRecord) => void;
}
const columns = [
  ['purchase_number','invoice'],['vendor_name','vendor'],['purchase_date','date'],['item_count','items'],
  ['net_amount','netTotal'],['allocated_amount','paid'],['balance_due','balance'],['payment_status','status'],
] as const;
const historyColumns = [
  ['purchase_number','invoice'],['vendor_name','vendor'],['purchase_date','date'],
  ['quantity','qty'],['rate','rate'],['line_amount','lineTotal'],
] as const;
const pageSize = 30;
type Row = PurchaseInvoiceRecord & { balance_due: number; item_count: number; payment_status: string; vendor_name_hi?: string;
  line_id?: string; quantity?: number; rate?: number; line_amount?: number };

export function PurchaseInvoicesView({ items, groups, aliasesMap, vendors, revision, initialItemId, selectedVendorOverride, onVendorFilterChange, onClearItemIdUrl, onRecordPayment, onEditInvoice, onDeleteInvoice, onCancelInvoice }: PurchaseInvoicesViewProps) {
  const { t, locale } = useI18n();
  const { role, hasPermission } = useAppRole();
  const canEdit = role === 'Admin' || hasPermission('finance.purchases.edit');
  const [input,setInput] = useState('');
  const [query,setQuery] = useState('');
  const [itemId,setItem] = useState(initialItemId || '');
  const [vendorId,setVendor] = useState('');
  const [status,setStatus] = useState('');
  const [anomaliesOnly, setAnomaliesOnly] = useState(false);
  const [anomalyStats, setAnomalyStats] = useState<{
    totalFlaggedLines: number;
    anomalousPurchaseIds: string[];
    anomaliesByLineId: Record<string, HistoricalLineAnomalyMeta>;
    anomaliesByPurchaseId: Record<string, { count: number; maxDeviationRatio: number; primaryItemId?: string; lines?: HistoricalLineAnomalyMeta[] }>;
  }>({
    totalFlaggedLines: 0,
    anomalousPurchaseIds: [],
    anomaliesByLineId: {},
    anomaliesByPurchaseId: {},
  });
  const historyCardRef = useRef<HTMLElement | null>(null);
  const pendingScrollToHistoryRef = useRef(false);
  const [page,setPage] = useState(0);
  const [expanded,setExpanded] = useState('');
  const [rows,setRows] = useState<Row[]>([]);
  const [count,setCount] = useState(0);
  const [loadedSearch, setLoadedSearch] = useState('');
  const [error,setError] = useState(false);
  const [stats,setStats] = useState<any>(null);
  const sort = useTableSort('purchase_date',false);
  const item = items.find(i => i.id === itemId);
  const vendor = vendors.find(v => v.vendor_id === vendorId);
  const rawUnit = item?.unit?.symbol || '';
  const rawUnitHi = item?.unit?.symbol_hi || null;
  const itemDisplay = item ? formatInventoryItemDisplay(item, { locale }) : null;
  const shownColumns = itemId ? historyColumns : columns;
  const labelFor = (key:string) => t(['qty','rate','lineTotal'].includes(key) ? `purchases.invoices.${key}` : `purchases.invoices.table.${key}`);
  const period = useMemo(() => purchasePeriod(query,getTodayBusinessDate()),[query]);
  const searchKey = JSON.stringify([itemId, vendorId, status, anomaliesOnly, anomalyStats.anomalousPurchaseIds.length, period, query, sort.field, sort.ascending, page, revision]);
  const busy = loadedSearch !== searchKey;
  const numeric = /^(?:₹|rs\.?|inr)?\s*[\d,]+(?:\.\d{1,2})?$/i.test(query) ? Number(query.replace(/[^\d.]/g,'')) : null;
  const catalogue = useMemo(() => {
    const parents = new Map(groups.map(g => [g.id,g]));
    return items.map(item => {
      const group = parents.get(item.group_id);
      return { item, text: [getSearchableItemText(item,aliasesMap),group?.name,group?.name_hi,...(aliasesMap[item.group_id] || [])].join(' ').toLowerCase() };
    });
  },[items,groups,aliasesMap]);
  const suggestions = useMemo(() => {
    if (!query || period || numeric !== null || itemId || vendorId) return [];
    const tokens = normalizeSearchTokens(query);
    const rank = (name: string) => name.toLowerCase() === query ? 0 : name.toLowerCase().startsWith(query) ? 1 : 2;
    return catalogue.filter(({text}) => tokens.every(token => text.includes(token))).sort((a,b) => rank(a.item.name)-rank(b.item.name) || a.item.name.localeCompare(b.item.name)).slice(0,8);
  },[catalogue,query,period,numeric,itemId,vendorId]);
  const matchingVendors = query && !period && !itemId && !vendorId ? vendors.filter(v => [v.vendor_name,v.vendor_code,v.vendor_name_hi].some(s => s?.toLowerCase().includes(query))).slice(0,6) : [];
  useEffect(() => {
    const timer = setTimeout(() => { setQuery(input.trim().toLowerCase()); setPage(0); setExpanded(''); },160);
    return () => clearTimeout(timer);
  },[input]);

  const openItemHistory = useCallback((targetItemId: string, shouldScroll = true) => {
    if (!targetItemId) return;
    setStats(null);
    setItem(targetItemId);
    setVendor('');
    onVendorFilterChange?.('');
    setStatus('');
    setAnomaliesOnly(false);
    setInput('');
    setQuery('');
    setPage(0);
    setExpanded('');
    if (initialItemId && targetItemId !== initialItemId) {
      onClearItemIdUrl?.();
    }
    if (shouldScroll) {
      if (historyCardRef.current) {
        pendingScrollToHistoryRef.current = false;
        const node = historyCardRef.current;
        requestAnimationFrame(() => {
          setTimeout(() => {
            node.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 40);
        });
      } else {
        pendingScrollToHistoryRef.current = true;
      }
    }
  }, [onVendorFilterChange, initialItemId, onClearItemIdUrl]);

  useEffect(() => {
    if (!pendingScrollToHistoryRef.current) return;
    if (!item && !vendor) return;
    const node = historyCardRef.current;
    if (!node) return;
    pendingScrollToHistoryRef.current = false;
    requestAnimationFrame(() => {
      setTimeout(() => {
        node.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 40);
    });
  }, [item, vendor, itemId]);

  useEffect(() => {
    if (!initialItemId) return;
    openItemHistory(initialItemId, true);
  }, [initialItemId, openItemHistory]);

  useEffect(() => {
    if (!selectedVendorOverride) return;
    setStats(null);
    setItem('');
    setVendor(selectedVendorOverride.vendorId);
    setQuery('');
    setInput('');
    setPage(0);
    setExpanded('');
    onClearItemIdUrl?.();
  }, [selectedVendorOverride, onClearItemIdUrl]);

  useEffect(() => {
    const abort = new AbortController();
    fetch('/api/finance/purchases/anomalies', { signal: abort.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!abort.signal.aborted && json?.success) {
          setAnomalyStats({
            totalFlaggedLines: json.totalFlaggedLines || 0,
            anomalousPurchaseIds: json.anomalousPurchaseIds || [],
            anomaliesByLineId: json.anomaliesByLineId || {},
            anomaliesByPurchaseId: json.anomaliesByPurchaseId || {},
          });
        }
      })
      .catch(() => {});
    return () => abort.abort();
  }, [revision]);

  useEffect(() => {
    setStats(null);
    if (!itemId) return;
    const abort = new AbortController();
    createClient().rpc('purchase_item_statistics',{p_item:itemId}).abortSignal(abort.signal).then(({data,error}) => {
      if (!abort.signal.aborted) { setStats(data); if (error) setError(true); }
    });
    return () => abort.abort();
  },[itemId,revision]);

  useEffect(() => {
    const abort = new AbortController();
    setError(false); setExpanded('');
    let request = createClient().from(itemId ? 'purchase_item_history' : 'purchase_invoice_index').select('*',{count:'exact'});
    if (itemId) request = request.eq('item_id',itemId);
    if (vendorId) request = request.eq('vendor_id',vendorId);
    if (status) request = request.eq('payment_status',status);
    if (anomaliesOnly) {
      if (itemId) {
        const lineIds = Object.keys(anomalyStats.anomaliesByLineId);
        request = request.in('line_id', lineIds.length > 0 ? lineIds : ['00000000-0000-0000-0000-000000000000']);
      } else {
        const pIds = anomalyStats.anomalousPurchaseIds;
        request = request.in('id', pIds.length > 0 ? pIds : ['00000000-0000-0000-0000-000000000000']);
      }
    }
    if (period) request = request.gte('purchase_date',period[0]).lte('purchase_date',period[1]);
    else if (query && !itemId && !vendorId) {
      const pattern = '"%' + query.replace(/[\\"]/g,'\\$&').replace(/[%_]/g,'\\$&') + '%"';
      const refs = ['purchase_number','invoice_number','vendor_name','vendor_name_hi','vendor_code'].map(k => k+'.ilike.'+pattern);
      if (numeric !== null) refs.push('net_amount.eq.'+numeric);
      request = request.or(refs.join(','));
    }
    request.order(!itemId && ['quantity','rate','line_amount'].includes(sort.field) ? 'purchase_date' : sort.field,{ascending:sort.ascending,nullsFirst:false}).order(itemId?'line_id':'id')
      .range(page*pageSize,(page+1)*pageSize-1).abortSignal(abort.signal).then(({data,count,error}) => {
        if (abort.signal.aborted) return;
        setRows((data || []) as Row[]); setCount(count || 0); setError(!!error); setLoadedSearch(searchKey);
      });
    return () => abort.abort();
  },[itemId,vendorId,status,anomaliesOnly,anomalyStats.anomalousPurchaseIds,anomalyStats.anomaliesByLineId,period,query,numeric,sort.field,sort.ascending,page,revision,searchKey]);

  const select = (id: string,kind:'item'|'vendor') => {
    if (['quantity','rate','line_amount'].includes(sort.field)) sort.change('purchase_date');
    setStats(null);
    const nextVendor = kind === 'vendor' ? id : '';
    const nextItem = kind === 'item' ? id : '';
    setItem(nextItem); setVendor(nextVendor); setQuery(''); setInput(''); setPage(0); setExpanded('');
    onVendorFilterChange?.(nextVendor);
    if (!nextItem) onClearItemIdUrl?.();
  };
  const changeInput = (value:string) => {
    if (itemId) select('','item');
    if (vendorId) {
      setVendor('');
      onVendorFilterChange?.('');
    }
    setInput(value);
  };
  const metric = (key:string,value:string) => <div key={key}><dt className="text-xs text-stone-500">{t(key)}</dt><dd className="font-semibold">{value}</dd></div>;
  return <div className="space-y-3">
    <section className="sticky top-12 lg:top-0 z-10 space-y-2 rounded-xl border border-stone-200 bg-white p-3 shadow-sm">
      <div className="flex flex-wrap gap-2">
        <label className="flex min-w-[14rem] flex-1 items-center gap-2 rounded-lg border border-stone-300 px-3 focus-within:border-amber-600">
          <Search aria-hidden="true" size={16}/><input className="w-full bg-transparent py-2 text-sm outline-none" type="search" role="searchbox" name="yatra-filter-query" inputMode="search" enterKeyHint="search" autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other"
          value={input} aria-label={t('purchases.discovery.search')} placeholder={t('purchases.discovery.search')} onChange={e=>changeInput(e.target.value)}/></label>
        <DatePicker value={period?.[0] || ''} onChange={changeInput} clearable placeholder={t('purchases.invoices.table.date')}/>
        <SearchableSelect
          value={status}
          onChange={(val) => {
            setStatus(String(val || ''));
            setPage(0);
          }}
          searchable={false}
          size="sm"
          className="w-auto min-w-[135px]"
          aria-label={t('purchases.invoices.allStatuses')}
          options={[
            { value: '', label: t('purchases.invoices.allStatuses') },
            ...['unpaid', 'partial', 'settled', 'cancelled'].map((s) => ({
              value: s,
              label: t(`purchases.bills.${s === 'cancelled' ? 'cancelledBadge' : s}`),
            })),
          ]}
        />
        <button
          type="button"
          onClick={() => { setAnomaliesOnly((v) => !v); setPage(0); }}
          aria-pressed={anomaliesOnly}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
            anomaliesOnly
              ? 'border-rose-400 bg-rose-600 text-white shadow-2xs'
              : anomalyStats.totalFlaggedLines > 0
              ? 'border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100'
              : 'border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100'
          }`}
        >
          <AlertTriangle size={14} />
          <span>{t('purchases.invoices.anomaliesOnly')}</span>
          {anomalyStats.totalFlaggedLines > 0 && (
            <span className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold tabular-nums ${anomaliesOnly ? 'bg-white text-rose-700' : 'bg-rose-200/80 text-rose-900'}`}>
              {anomalyStats.totalFlaggedLines}
            </span>
          )}
        </button>
      </div>
      {period && <small>{formatDisplayDate(period[0],locale)} — {formatDisplayDate(period[1],locale)}</small>}
      {suggestions.length > 0 && <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <b>{t('purchases.discovery.items')}</b>
        {suggestions.map(({item: sug}) => {
          const sugDisp = formatInventoryItemDisplay(sug, { locale });
          const canonicalTitle = sugDisp.canonicalName || getLocalizedMasterName(sug, locale);
          const resolved = query
            ? resolveInventorySearchDisplay(sug, canonicalTitle, query, aliasesMap)
            : { primaryName: canonicalTitle, canonicalSubtitle: null, secondaryAliases: [], isAliasPromoted: false, aliasMatch: { matchedAliases: [], primaryMatchedAlias: null, aliasOnlyMatch: false } };
          return <button type="button" key={sug.id} onClick={()=>select(sug.id,'item')} className="inline-flex flex-col items-start rounded-md bg-stone-100 px-2.5 py-1.5 hover:bg-amber-100 text-left">
            <span className="inline-flex flex-wrap items-center gap-1">
              <span className="font-semibold text-stone-900">
                {query
                  ? highlightMatchSegments(resolved.primaryName, query).map((seg, sIdx) =>
                      seg.highlight ? <mark key={sIdx} className="bg-amber-200 text-stone-950 rounded px-0.5">{seg.text}</mark> : <span key={sIdx}>{seg.text}</span>
                    )
                  : resolved.primaryName}
              </span>
              {sugDisp.brandLabel && <span className="rounded bg-amber-50 border border-amber-200 px-1 py-0.5 text-[10px] font-semibold text-amber-800">{sugDisp.brandLabel}</span>}
              {!resolved.isAliasPromoted && <span className="text-stone-500 font-mono text-[10px]">{sug.item_code}</span>}
            </span>
            {resolved.isAliasPromoted && resolved.canonicalSubtitle && (
              <span className="text-[10px] text-stone-600">
                {resolved.canonicalSubtitle} <span className="font-mono text-stone-400">· {sug.item_code}</span>
              </span>
            )}
          </button>;
        })}
      </div>}
      {matchingVendors.length > 0 && <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <b>{t('purchases.tabs.vendors')}</b>
        {matchingVendors.map(v => <button type="button" key={v.vendor_id} onClick={()=>select(v.vendor_id,'vendor')} className="rounded-md bg-stone-100 px-2 py-1.5 hover:bg-amber-100">{locale === 'hi' && v.vendor_name_hi ? v.vendor_name_hi : v.vendor_name}</button>)}
      </div>}
    </section>
    {(item || vendor) && <section ref={historyCardRef} className="scroll-mt-24 rounded-xl border border-amber-200 bg-amber-50/50 p-4">
      <div className="flex items-center justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-bold">{item ? (itemDisplay?.canonicalName || getLocalizedMasterName(item,locale)) : (locale === 'hi' && vendor.vendor_name_hi ? vendor.vendor_name_hi : vendor.vendor_name)}</h3>
          {itemDisplay?.brandLabel && <span className="rounded bg-amber-100 border border-amber-300 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900">{itemDisplay.brandLabel}</span>}
        </div>
        <button onClick={()=>select('','item')}>{t('purchases.vendors.filter.reset')}</button>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
        {item && stats && <>
          {metric('purchases.discovery.lastDate',formatDisplayDate(stats.last_date,locale) || '—')}
          {metric('purchases.discovery.lastQty',stats.last_qty==null?'—':formatSmartQty(stats.last_qty,rawUnit,locale,rawUnitHi))}
          {metric('purchases.discovery.lastRate',stats.last_rate==null?'—':formatSmartRate(stats.last_rate,rawUnit,locale,{forQty:stats.last_qty,unitSymbolHi:rawUnitHi}))}
          {metric('purchases.discovery.frequency',stats.frequency==null?'—':Number(stats.frequency).toLocaleString('en-IN',{maximumFractionDigits:1}))}
          {metric('purchases.discovery.quantity',formatSmartQty(stats.quantity || 0,rawUnit,locale,rawUnitHi))}
          {metric('purchases.discovery.weighted',stats.rate==null?'—':formatSmartRate(stats.rate,rawUnit,locale,{forQty:stats.quantity,unitSymbolHi:rawUnitHi}))}
          {metric('purchases.kpi.totalPurchased',formatINR(stats.amount))}
          {metric('purchases.tabs.vendors',(stats.vendors || []).join(', ') || '—')}
        </>}
        {vendor && <>{metric('purchases.kpi.totalPurchased',formatINR(vendor.total_purchased))}{metric('purchases.kpi.totalPaid',formatINR(vendor.total_paid))}
          {metric('purchases.bills.outstanding',formatINR(vendor.outstanding_balance))}{metric('purchases.discovery.lastDate',formatDisplayDate(vendor.last_purchase_date,locale))}</>}
      </dl>
    </section>}
    <section aria-busy={busy} className="rounded-xl border border-stone-200 bg-white p-3 md:p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold">{t('purchases.tabs.invoices')} <small>({busy ? '…' : count})</small></h3>
        <div className="flex items-center gap-1.5">
          <SearchableSelect
            value={sort.field}
            onChange={(val) => sort.change(String(val || ''))}
            searchable={false}
            size="xs"
            className="w-auto min-w-[130px]"
            aria-label={t('purchases.discovery.sort')}
            options={[...shownColumns, ['invoice_number', 'billNo']].map(([key, label]) => ({
              value: key,
              label: labelFor(label),
            }))}
          />
          <button className="rounded border px-2 py-1 text-xs min-h-[34px] sm:min-h-[28px]" aria-label={t('purchases.discovery.sort')} onClick={()=>sort.change(sort.field)}>{sort.ascending?'↑':'↓'}</button>
        </div>
      </div>
      {!busy && error ? <p role="alert">{t('purchases.bills.errLoad')}</p> : <table className="block w-full text-left text-xs xl:table">
        <thead className="hidden bg-stone-50 text-stone-500 xl:table-header-group"><tr>
          {shownColumns.map(([key,label])=><SortHeader key={key} field={key} sort={sort} className="p-2">{labelFor(label)}</SortHeader>)}
        </tr></thead><tbody className="block xl:table-row-group">{!busy && rows.map(row=>{
          const id = row.line_id || row.id, open = expanded === id;
          const numbers = [row.net_amount,row.allocated_amount,row.balance_due];
          return <Fragment key={id}><tr className="grid grid-cols-2 items-baseline gap-1 border-t border-stone-100 py-2 sm:grid-cols-4 xl:table-row">
            <td className="p-1 xl:p-2"><button
              type="button"
              data-invoice-row-trigger="true"
              className="flex items-center gap-1 font-semibold text-amber-800 rounded focus:outline-none focus:ring-2 focus:ring-amber-500/40"
              aria-expanded={open}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  const triggers = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-invoice-row-trigger="true"]'));
                  const idx = triggers.indexOf(e.currentTarget);
                  if (idx !== -1 && triggers.length > 0) {
                    const next = e.key === 'ArrowDown' ? (idx + 1) % triggers.length : (idx - 1 + triggers.length) % triggers.length;
                    triggers[next]?.focus();
                  }
                }
              }}
              onClick={()=>setExpanded(open?'':id)}>
              <ChevronRight size={14} className={open?'rotate-90':''}/>{row.purchase_number}</button>{row.invoice_number && <small className="mr-1.5">{row.invoice_number}</small>}
              {(() => {
                const lineAnom = row.line_id ? anomalyStats.anomaliesByLineId[row.line_id] : null;
                const invAnom = !itemId ? anomalyStats.anomaliesByPurchaseId[row.id] : null;
                if (lineAnom) {
                  return (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openItemHistory(lineAnom.itemId || itemId);
                      }}
                      aria-label={t('purchases.invoices.viewItemHistory')}
                      title={t('purchases.invoices.viewItemHistory')}
                      className="inline-flex items-center gap-0.5 rounded-full bg-rose-100 border border-rose-300 px-1.5 py-0.2 text-[10px] font-bold text-rose-800 cursor-pointer hover:bg-rose-200/80 hover:border-rose-400 focus:outline-none focus:ring-2 focus:ring-rose-500/40 transition-colors"
                    >
                      <AlertTriangle size={10} /> {lineAnom.ratio.toFixed(2)}×
                    </button>
                  );
                }
                if (invAnom) {
                  const targetItemId = invAnom.primaryItemId || invAnom.lines?.[0]?.itemId;
                  return (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (targetItemId) {
                          openItemHistory(targetItemId);
                        } else {
                          setExpanded(open ? '' : id);
                        }
                      }}
                      aria-label={t('purchases.invoices.viewItemHistory')}
                      title={t('purchases.invoices.viewItemHistory')}
                      className="inline-flex items-center gap-0.5 rounded-full bg-rose-100 border border-rose-300 px-1.5 py-0.2 text-[10px] font-bold text-rose-800 cursor-pointer hover:bg-rose-200/80 hover:border-rose-400 focus:outline-none focus:ring-2 focus:ring-rose-500/40 transition-colors"
                    >
                      <AlertTriangle size={10} /> {t('purchases.invoices.priceCheckBadge', { count: invAnom.count })}
                    </button>
                  );
                }
                return null;
              })()}</td>
            <td className="p-1 font-medium"><button onClick={()=>select(row.vendor_id,'vendor')}>{locale==='hi' && row.vendor_name_hi || row.vendor_name}</button></td>
            <td className="p-1">{formatDisplayDate(row.purchase_date,locale)}</td>{itemId ? <>{[[labelFor('qty'),formatSmartQty(row.quantity || 0,rawUnit,locale,rawUnitHi)],[labelFor('rate'),formatSmartRate(row.rate || 0,rawUnit,locale,{forQty:row.quantity || 0,unitSymbolHi:rawUnitHi})],[labelFor('lineTotal'),formatINR(row.line_amount)]].map(([label,value])=><td key={label} className="p-1 tabular-nums"><small className="block text-stone-500 xl:hidden">{label}</small>{value}</td>)}</> : <><td className="p-1">{row.item_count} {t(row.item_count===1?'purchases.bills.singleItem':'purchases.bills.multipleItems')}</td>
            {numbers.map((n,i)=><td key={i} className="p-1 font-semibold tabular-nums"><small className="block font-normal text-stone-500 xl:hidden">{t(`purchases.invoices.table.${columns[i+4][1]}`)}</small>{formatINR(n)}</td>)}
            <td className="p-1"><span className="rounded bg-stone-100 px-1.5 py-1">{t(`purchases.bills.${row.payment_status==='cancelled'?'cancelledBadge':row.payment_status}`)}</span></td></>}
          </tr>
          {open && <tr className="block xl:table-row"><td colSpan={shownColumns.length} className="block xl:table-cell"><PurchaseDetails invoice={row} anomalyMap={anomalyStats.anomaliesByLineId} onSelectItemHistory={(targetId) => openItemHistory(targetId)}>{full=><div className="flex flex-wrap gap-3 font-semibold text-amber-800">
            {row.status!=='cancelled' && canEdit && <button onClick={()=>onEditInvoice?.(full)}>{t('purchases.bills.editPurchase')}</button>}
            {row.status!=='cancelled' && row.balance_due>0.01 && <button onClick={()=>onRecordPayment(row.vendor_id)}>{t('purchases.bills.recordPayment')}</button>}
            {row.status!=='cancelled' && canEdit && row.allocated_amount<=0.01 && <button onClick={()=>onCancelInvoice?.(full)}>{t('purchases.bills.cancelInvoice')}</button>}
            {role==='Admin' && <button onClick={()=>onDeleteInvoice?.(full)}>{t('purchases.bills.deleteInvoice')}</button>}
          </div>}</PurchaseDetails></td></tr>}
          </Fragment>;
        })}</tbody></table>}
      {!busy && !error && !count && <p className="py-5 text-sm text-stone-500">{t('purchases.discovery.empty')}</p>}
      {!busy && count>pageSize && <div className="mt-3 flex justify-end gap-3"><button disabled={!page} onClick={()=>setPage(page-1)} aria-label={t('purchases.discovery.previous')}>←</button>
        {page+1} / {Math.ceil(count/pageSize)}<button disabled={(page+1)*pageSize>=count} onClick={()=>setPage(page+1)} aria-label={t('purchases.discovery.next')}>→</button></div>}
    </section>
  </div>;
}
