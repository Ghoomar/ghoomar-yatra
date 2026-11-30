'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName, getLocalizedMasterSymbol } from '@/lib/i18n/master-data';
import { formatINR } from '@/lib/utils';
import { formatQuantity, formatUnitRate } from '@/lib/sops/costing/units';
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
    packaging_unit_id?: string | null;
    brand_name_snapshot?: string | null;
    pack_unit_snapshot?: string | null;
    pack_quantity?: number | null;
    pack_rate?: number | null;
    conversion_factor_snapshot?: number | null;
  }[];
}


export function PurchaseDetails({ invoice, children }: { invoice: PurchaseInvoiceRecord; children?: (full: PurchaseInvoiceRecord) => React.ReactNode }) {
  const { t, locale } = useI18n();
  const [lines, setLines] = useState<PurchaseInvoiceRecord['lines'] | null>(null);
  const [failed,setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setLines(null); setFailed(false);
    createClient().from('purchase_lines').select('*,item:inventory_items(name,name_hi,item_code,unit:units!inventory_items_unit_id_fkey(symbol,symbol_hi))')
      .eq('purchase_id',invoice.id).order('id').then(({data,error}) => {
        if (!active) return;
        setFailed(!!error);
        if (data) setLines(data.map(l => ({...l,item_name:getLocalizedMasterName(l.item,locale),item_code:l.item.item_code,unit_symbol:getLocalizedMasterSymbol(l.item.unit,locale)})));
      });
    return () => { active = false; };
  }, [invoice.id,locale]);
  return <section className="space-y-3 border-l-2 border-amber-400 bg-stone-50 p-3 text-xs">
    <div className="font-semibold">{invoice.vendor_name} · {invoice.purchase_number} {invoice.invoice_number && ' / '+invoice.invoice_number}</div>
    {failed && <p role="alert">{t('purchases.bills.errLoad')}</p>}
    {lines?.map(l => <div key={l.id} className="flex items-start justify-between gap-3 border-b border-stone-200 pb-1.5">
      <div><strong>{l.item_name}</strong> <small>{l.item_code}</small>
        <div>{formatQuantity(l.quantity,l.unit_symbol,locale)} · {formatUnitRate(l.rate,l.unit_symbol || '')}</div>
        {l.pack_unit_snapshot && <small>{l.brand_name_snapshot} {formatQuantity(l.pack_quantity || 0,l.pack_unit_snapshot,locale)} · {formatUnitRate(l.pack_rate || 0,l.pack_unit_snapshot)}</small>}
      </div><b>{formatINR(l.total_amount)}</b>
    </div>)}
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
