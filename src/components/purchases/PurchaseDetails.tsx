'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName, getLocalizedMasterSymbol } from '@/lib/i18n/master-data';
import { formatINR } from '@/lib/utils';
import { formatSmartQty, formatSmartRate } from '@/lib/units/display-format';
import { formatInventoryItemDisplay } from '@/lib/inventory/display';
import type { HistoricalLineAnomalyMeta } from '@/lib/purchases/price-anomaly';
import { AlertTriangle } from 'lucide-react';
export interface PurchaseInvoiceRecord {
  id: string;
  purchase_number: string;
  invoice_number?: string | null;
  purchase_date: string;
  business_date?: string | null;
  net_amount: number;
  total_amount: number;
  conveyance_amount?: number;
  tax_amount?: number;
  discount_amount?: number;
  notes?: string;
  status?: string;
  cancelled_at?: string | null;
  cancelled_reason?: string | null;
  vendor_id: string;
  vendor_name: string;
  vendor_code?: string | null;
  allocated_amount: number;
  lines: {
    id: string;
    item_id: string;
    item_name: string;
    item_code: string;
    quantity: number;
    rate: number;
    total_amount: number;
    unit_symbol?: string;
    raw_unit_symbol?: string;
    raw_unit_symbol_hi?: string | null;
    brand_name?: string | null;
    variant_name?: string | null;
    packaging_unit_id?: string | null;
    brand_name_snapshot?: string | null;
    pack_unit_snapshot?: string | null;
    pack_quantity?: number | null;
    pack_rate?: number | null;
    conversion_factor_snapshot?: number | null;
  }[];
}


export function PurchaseDetails({
  invoice,
  anomalyMap,
  onSelectItemHistory,
  children,
}: {
  invoice: PurchaseInvoiceRecord;
  anomalyMap?: Record<string, HistoricalLineAnomalyMeta>;
  onSelectItemHistory?: (itemId: string) => void;
  children?: (full: PurchaseInvoiceRecord) => React.ReactNode;
}) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [lines, setLines] = useState<PurchaseInvoiceRecord['lines'] | null>(null);
  const [failed,setFailed] = useState(false);
  const [fetchedAnomMap, setFetchedAnomMap] = useState<Record<string, HistoricalLineAnomalyMeta>>({});
  const effectiveAnomalyMap = anomalyMap ?? fetchedAnomMap;

  useEffect(() => {
    if (anomalyMap !== undefined) return;
    let active = true;
    fetch('/api/finance/purchases/anomalies')
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (active && json?.anomaliesByLineId) setFetchedAnomMap(json.anomaliesByLineId);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [anomalyMap]);
  useEffect(() => {
    let active = true;
    setLines(null); setFailed(false);
    createClient().from('purchase_lines').select('*,item:inventory_items(name,name_hi,item_code,brand_name,variant_name,unit:units!inventory_items_unit_id_fkey(symbol,symbol_hi))')
      .eq('purchase_id',invoice.id).order('sort_order', { ascending: true }).order('id', { ascending: true }).then(({data,error}) => {
        if (!active) return;
        setFailed(!!error);
        if (data) setLines(data.map(l => ({
          ...l,
          item_name: getLocalizedMasterName(l.item,locale),
          item_code: l.item?.item_code || '',
          unit_symbol: getLocalizedMasterSymbol(l.item?.unit,locale),
          raw_unit_symbol: l.item?.unit?.symbol || '',
          raw_unit_symbol_hi: l.item?.unit?.symbol_hi || null,
          brand_name: l.item?.brand_name || null,
          variant_name: l.item?.variant_name || null,
        })));
      });
    return () => { active = false; };
  }, [invoice.id,locale]);
  return <section className="space-y-3 border-l-2 border-amber-400 bg-stone-50 p-3 text-xs">
    <div className="font-semibold">{invoice.vendor_name} · {invoice.purchase_number} {invoice.invoice_number && ' / '+invoice.invoice_number}</div>
    {failed && <p role="alert">{t('purchases.bills.errLoad')}</p>}
    {lines?.map(l => {
      const disp = formatInventoryItemDisplay({
        name: l.item_name,
        item_code: l.item_code,
        brand_name: l.brand_name,
        brand_name_snapshot: l.brand_name_snapshot,
        variant_name: l.variant_name,
      }, { locale });
      const rawUnit = l.raw_unit_symbol || l.unit_symbol || '';
      const anom = effectiveAnomalyMap?.[l.id];
      return <div key={l.id} className={`flex items-start justify-between gap-3 border-b border-stone-200 pb-1.5 ${anom ? 'rounded-md bg-rose-50/80 px-2 py-1.5 border-rose-200' : ''}`}>
        <div>
          <div className="flex flex-wrap items-center gap-1.5">
            <strong>{disp.canonicalName || l.item_name}</strong>
            {disp.brandLabel && <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">{disp.brandLabel}</span>}
            <small className="font-mono text-stone-500">{l.item_code}</small>
            {anom && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (onSelectItemHistory) {
                    onSelectItemHistory(l.item_id);
                  } else {
                    router.push(`/finance/purchases?view=invoices&itemId=${l.item_id}`);
                  }
                }}
                aria-label={t('purchases.invoices.viewItemHistory')}
                title={t('purchases.invoices.viewItemHistory')}
                className="inline-flex items-center gap-1 rounded-full bg-rose-100 border border-rose-300 px-2 py-0.5 text-[10px] font-bold text-rose-800 cursor-pointer hover:bg-rose-200/80 hover:border-rose-400 focus:outline-none focus:ring-2 focus:ring-rose-500/40 transition-colors"
              >
                <AlertTriangle className="h-3 w-3 shrink-0" />
                {t('purchases.bills.anomalyLineBadge', {
                  ratio: anom.ratio.toFixed(2),
                  median: `${formatINR(Math.round(anom.displayMedianBulkRate * 100) / 100)}/${anom.displayBulkUnit}`,
                })}
              </button>
            )}
          </div>
          <div>{formatSmartQty(l.quantity, rawUnit, locale, l.raw_unit_symbol_hi)} · {formatSmartRate(l.rate, rawUnit, locale, { forQty: l.quantity, unitSymbolHi: l.raw_unit_symbol_hi })}</div>
          {l.pack_unit_snapshot && <small>{disp.brandLabel ? `${disp.brandLabel} · ` : ''}{formatSmartQty(l.pack_quantity || 0, l.pack_unit_snapshot, locale)} · {formatSmartRate(l.pack_rate || 0, l.pack_unit_snapshot, locale, { scaleBaseSubUnit: false })}</small>}
        </div><b>{formatINR(l.total_amount)}</b>
      </div>;
    })}
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
      {([['discovery.subtotal',invoice.total_amount],['discovery.freight',invoice.conveyance_amount],['discovery.discount',invoice.discount_amount],
        ['discovery.tax',invoice.tax_amount],['bills.invoiceTotal',invoice.net_amount],['bills.paidSoFar',invoice.allocated_amount],
        ['bills.balanceDue',invoice.status==='cancelled'?0:Math.max(0,invoice.net_amount-invoice.allocated_amount)]] as const).map(([key,n]) =>
          <div key={key}><dt className="text-stone-500">{t(`purchases.${key}`)}</dt><dd className="font-semibold tabular-nums">{formatINR(n || 0)}</dd></div>)}
    </dl>
    {invoice.notes && <p>{invoice.notes}</p>}{invoice.cancelled_reason && <p>{invoice.cancelled_reason}</p>}
    {lines && children?.({...invoice,lines})}
  </section>;
}
