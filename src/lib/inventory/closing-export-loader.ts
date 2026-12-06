import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ACCOUNTING_CLASSIFICATIONS,
  buildClosingExcelWorkbook,
  type AccountingClassification,
  type ClosingExportRawItem,
} from './closing-excel-export';

const VALID_CLASS_SET = new Set<string>(ACCOUNTING_CLASSIFICATIONS);

function toClassification(val: string | null | undefined): AccountingClassification {
  if (val && VALID_CLASS_SET.has(val)) return val as AccountingClassification;
  return 'Other';
}

function getMonthBounds(month: string): { start: string; end: string; label: string } {
  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const start = `${month}-01`;
  const end = `${month}-${String(lastDay).padStart(2, '0')}`;
  const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return { start, end, label };
}

async function fetchAllPages<T = any>(
  buildQuery: (from: number, to: number) => any
): Promise<T[]> {
  const pageSize = 1000;
  const rows: T[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await buildQuery(offset, offset + pageSize - 1);
    if (error) throw error;
    if (data && data.length > 0) rows.push(...data);
    if (!data || data.length < pageSize) break;
  }
  return rows;
}

export async function generateClosingExcelExport(
  admin: SupabaseClient,
  params: { month?: string | null; countId?: string | null }
): Promise<{ buffer: Buffer; filename: string; itemCount: number }> {
  let countRow: any = null;

  if (params.countId) {
    const { data, error } = await admin
      .from('inventory_counts')
      .select('id, business_date, closing_period, closing_location, closing_class, closing_measured_on, status, closing_snapshot, approved_at')
      .eq('id', params.countId)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Closing count not found');
    countRow = data;
  }

  const targetMonth =
    (countRow?.closing_period ? String(countRow.closing_period).slice(0, 7) : null) ||
    (params.month && /^\d{4}-\d{2}$/.test(params.month) ? params.month : null);

  if (!targetMonth) {
    throw new Error('Valid month (YYYY-MM) or countId is required');
  }

  const { start, end, label: monthLabel } = getMonthBounds(targetMonth);

  if (!countRow) {
    const { data, error } = await admin
      .from('inventory_counts')
      .select('id, business_date, closing_period, closing_location, closing_class, closing_measured_on, status, closing_snapshot, approved_at')
      .eq('closing_period', start)
      .eq('status', 'approved')
      .not('closing_snapshot', 'is', null)
      .order('approved_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    countRow = data;
  }

  const locationId: string | null = countRow?.closing_location || null;

  const [itemsList, locRes, purHeaders, issueMovs] = await Promise.all([
    fetchAllPages((from, to) =>
      admin
        .from('inventory_items')
        .select(
          'id, item_code, name, brand_name, is_active, closing_unit_scale, current_weighted_average_cost, accounting_classification, unit:units!inventory_items_unit_id_fkey(id, symbol), category:inventory_categories(id, name, default_accounting_classification)'
        )
        .order('name')
        .order('id')
        .range(from, to)
    ),
    locationId
      ? admin.from('inventory_locations').select('id, name').eq('id', locationId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    fetchAllPages((from, to) =>
      admin
        .from('purchase_headers')
        .select('id, purchase_date, business_date, status')
        .or(`and(purchase_date.gte.${start},purchase_date.lte.${end}),and(purchase_date.is.null,business_date.gte.${start},business_date.lte.${end})`)
        .order('id')
        .range(from, to)
    ),
    fetchAllPages((from, to) =>
      admin
        .from('stock_movements')
        .select('item_id, quantity, source_location_id, business_date, movement_type')
        .gte('business_date', start)
        .lte('business_date', end)
        .in('movement_type', [
          'issue',
          'consumption_issue',
          'consumption',
          'staff_food',
          'wastage',
          'spoilage',
          'breakage',
          'loss',
        ])
        .order('id')
        .range(from, to)
    ),
  ]);

  if (locRes.error) throw locRes.error;

  const validPurchaseMap = new Map<string, string>();
  for (const ph of purHeaders) {
    const status = String(ph.status || 'approved').toLowerCase();
    if (status === 'cancelled' || status === 'draft') continue;
    const effDate = String(ph.purchase_date || ph.business_date || '').slice(0, 10);
    if (effDate >= start && effDate <= end) {
      validPurchaseMap.set(ph.id, effDate);
    }
  }

  const validPurchaseIds = Array.from(validPurchaseMap.keys());
  const purLines: any[] = [];
  for (let i = 0; i < validPurchaseIds.length; i += 200) {
    const chunk = validPurchaseIds.slice(i, i + 200);
    const chunkLines = await fetchAllPages((from, to) =>
      admin
        .from('purchase_lines')
        .select('purchase_id, item_id, quantity, rate, total_amount')
        .in('purchase_id', chunk)
        .order('id')
        .range(from, to)
    );
    purLines.push(...chunkLines);
  }

  const snapMap = new Map<string, any>();
  if (Array.isArray(countRow?.closing_snapshot)) {
    for (const entry of countRow.closing_snapshot) {
      if (entry?.item_id) snapMap.set(entry.item_id, entry);
    }
  }

  const purAgg = new Map<
    string,
    {
      qty: number;
      value: number;
      txns: number;
      dates: string[];
      latestDate: string | null;
      latestPrice: number | null;
    }
  >();

  for (const pl of purLines) {
    const effDate = validPurchaseMap.get(pl.purchase_id);
    if (!effDate) continue;

    const itemId = pl.item_id as string;
    const qty = Number(pl.quantity || 0);
    const val = Number(pl.total_amount || 0);
    const rate = pl.rate != null ? Number(pl.rate) : qty > 0 ? val / qty : null;

    const cur = purAgg.get(itemId) || {
      qty: 0,
      value: 0,
      txns: 0,
      dates: [],
      latestDate: null,
      latestPrice: null,
    };
    cur.qty += qty;
    cur.value += val;
    cur.txns += 1;
    cur.dates.push(effDate);
    if (!cur.latestDate || effDate >= cur.latestDate) {
      cur.latestDate = effDate;
      cur.latestPrice = rate;
    }
    purAgg.set(itemId, cur);
  }

  const issueAgg = new Map<string, number>();
  for (const sm of issueMovs) {
    if (locationId && sm.source_location_id && sm.source_location_id !== locationId) continue;
    if (locationId && !sm.source_location_id) continue;
    const itemId = sm.item_id as string;
    issueAgg.set(itemId, (issueAgg.get(itemId) || 0) + Math.abs(Number(sm.quantity || 0)));
  }

  const priorSnapMap = new Map<string, number>();
  if (!countRow) {
    const { data: priorCnt } = await admin
      .from('inventory_counts')
      .select('closing_snapshot')
      .eq('status', 'approved')
      .not('closing_snapshot', 'is', null)
      .lt('closing_period', start)
      .order('closing_period', { ascending: false })
      .order('approved_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (Array.isArray(priorCnt?.closing_snapshot)) {
      for (const entry of priorCnt.closing_snapshot) {
        if (entry?.item_id) priorSnapMap.set(entry.item_id, Number(entry.physical || 0));
      }
    }
  }

  const exportItems: ClosingExportRawItem[] = [];

  for (const raw of itemsList) {
    const itemId = raw.id as string;
    const snap = snapMap.get(itemId);
    const pur = purAgg.get(itemId);
    const recQty = issueAgg.get(itemId) || 0;

    if (!raw.is_active && !snap && !pur && recQty === 0) {
      continue;
    }

    const unitObj = Array.isArray(raw.unit) ? raw.unit[0] : raw.unit;
    const catObj = Array.isArray(raw.category) ? raw.category[0] : raw.category;
    const baseUnitSymbol = (unitObj?.symbol || 'unit').trim();
    const itemScale = Number(raw.closing_unit_scale || 1) || 1;
    const snapScale = Number(snap?.scale || 1) || 1;
    const scaleToBase = itemScale / snapScale;

    const openingBaseQty = snap
      ? Number(snap.opening || 0) * scaleToBase
      : priorSnapMap.get(itemId) || 0;
    const closingBaseQty = snap ? Number(snap.physical || 0) * scaleToBase : 0;

    const snapWac = snap ? Number(snap.wac_cost || 0) : 0;
    const itemWac = Number(raw.current_weighted_average_cost || 0);
    const baseUnitRate = itemWac > 0 ? itemWac : snapWac > 0 ? snapWac / scaleToBase : 0;

    const countStatus: ClosingExportRawItem['countStatus'] = snap
      ? snap.entered
        ? 'Counted'
        : 'Uncounted → 0'
      : 'No Closing Count';

    exportItems.push({
      itemId,
      sku: raw.item_code || '',
      name: raw.name || '',
      brandName: raw.brand_name || 'Generic',
      category: catObj?.name || 'Uncategorized',
      classification: toClassification(
        raw.accounting_classification || catObj?.default_accounting_classification
      ),
      baseUnitSymbol,
      baseUnitRate,
      openingBaseQty,
      purchasedBaseQty: pur?.qty || 0,
      purchaseValue: pur?.value || 0,
      latestPurchaseDate: pur?.latestDate || null,
      latestPurchaseBasePrice: pur?.latestPrice ?? null,
      purchaseTxnsCount: pur?.txns || 0,
      distinctPurchaseDates: pur?.dates || [],
      recordedConsumptionBaseQty: recQty,
      closingBaseQty,
      countStatus,
    });
  }

  const nowIst =
    new Date(Date.now() + 5.5 * 60 * 60 * 1000)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 16) + ' IST';

  const buffer = await buildClosingExcelWorkbook(exportItems, {
    month: targetMonth,
    monthLabel,
    countDate: countRow?.closing_measured_on || countRow?.business_date || end,
    locationLabel: (locRes.data as any)?.name || 'All Locations (Combined)',
    statusLabel: countRow ? 'Finalized (Approved)' : 'Draft / No Approved Closing',
    exportedAt: nowIst,
  });

  return {
    buffer,
    filename: `ghoomar-yatra-closing-${targetMonth}.xlsx`,
    itemCount: exportItems.length,
  };
}
