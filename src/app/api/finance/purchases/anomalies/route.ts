import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import {
  classifyHistoricalPurchaseAnomalies,
  computeMedianRate,
  getCanonicalBulkDisplay,
  type HistoricalLineAnomalyMeta,
} from '@/lib/purchases/price-anomaly';

/**
 * GET /api/finance/purchases/anomalies
 * Computes normalized median base rates per active item across all non-cancelled purchase lines
 * and identifies historical lines deviating >= 2.5x or <= 0.4x from item median.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await resolveFinanceCallerAuth(request);
    if (!auth || !auth.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const admin = createAdminClient();
    const [{ data: linesData, error: linesErr }, { data: itemsData, error: itemsErr }] =
      await Promise.all([
        admin
          .from('purchase_lines')
          .select(
            `
            id,
            purchase_id,
            item_id,
            quantity,
            rate,
            total_amount,
            pack_quantity,
            pack_rate,
            pack_unit_snapshot,
            conversion_factor_snapshot,
            purchase:purchase_headers!inner(id, purchase_date, purchase_number, status, created_at)
          `
          )
          .neq('purchase.status', 'cancelled')
          .neq('purchase.status', 'draft'),
        admin
          .from('inventory_items')
          .select('id, unit:units!inventory_items_unit_id_fkey(symbol)'),
      ]);

    if (linesErr) throw linesErr;
    if (itemsErr) throw itemsErr;

    const itemBaseSymMap: Record<string, string> = {};
    for (const it of itemsData || []) {
      itemBaseSymMap[it.id] = (it as any).unit?.symbol || 'unit';
    }

    const lines = (linesData || []).map((l: any) => ({
      id: l.id,
      purchase_id: l.purchase_id,
      item_id: l.item_id,
      quantity: l.quantity,
      rate: l.rate,
      total_amount: l.total_amount,
      pack_quantity: l.pack_quantity,
      pack_rate: l.pack_rate,
      pack_unit_snapshot: l.pack_unit_snapshot,
      conversion_factor_snapshot: l.conversion_factor_snapshot,
      purchase_date: l.purchase?.purchase_date || '',
      created_at: l.purchase?.created_at || '',
    }));

    // Build per-item median & latest stats for real-time PurchaseModal guardrails
    const itemGroups = new Map<
      string,
      Array<{ rate: number; date: string; created_at: string }>
    >();
    for (const l of lines) {
      const r = Number(l.rate);
      if (!l.item_id || !Number.isFinite(r) || r <= 0) continue;
      if (!itemGroups.has(l.item_id)) itemGroups.set(l.item_id, []);
      itemGroups.get(l.item_id)!.push({
        rate: r,
        date: l.purchase_date,
        created_at: l.created_at,
      });
    }

    const itemStatsMap: Record<
      string,
      {
        medianBaseRate: number | null;
        lastBaseRate: number | null;
        lastDate: string | null;
        sampleCount: number;
      }
    > = {};

    for (const [itemId, arr] of itemGroups.entries()) {
      const sortedByDate = [...arr].sort((a, b) => {
        if (b.date !== a.date) return b.date.localeCompare(a.date);
        return b.created_at.localeCompare(a.created_at);
      });
      itemStatsMap[itemId] = {
        medianBaseRate: arr.length >= 2 ? computeMedianRate(arr.map((x) => x.rate)) : sortedByDate[0]?.rate || null,
        lastBaseRate: sortedByDate[0]?.rate || null,
        lastDate: sortedByDate[0]?.date || null,
        sampleCount: arr.length,
      };
    }

    // Focus historical anomaly classification on all non-cancelled lines
    const anomaliesMap = classifyHistoricalPurchaseAnomalies(lines, itemBaseSymMap);

    const anomaliesByLineId: Record<string, HistoricalLineAnomalyMeta> = {};
    const anomaliesByPurchaseId: Record<
      string,
      {
        count: number;
        maxDeviationRatio: number;
        primaryItemId: string;
        lines: HistoricalLineAnomalyMeta[];
      }
    > = {};

    for (const l of lines) {
      const meta = anomaliesMap.get(String(l.id));
      if (!meta) continue;
      anomaliesByLineId[l.id] = meta;
      if (!anomaliesByPurchaseId[l.purchase_id]) {
        anomaliesByPurchaseId[l.purchase_id] = {
          count: 0,
          maxDeviationRatio: 1,
          primaryItemId: meta.itemId,
          lines: [],
        };
      }
      const bucket = anomaliesByPurchaseId[l.purchase_id];
      bucket.count += 1;
      const devMagnitude = meta.ratio >= 1 ? meta.ratio : 1 / Math.max(meta.ratio, 0.0001);
      const curMag =
        bucket.maxDeviationRatio >= 1
          ? bucket.maxDeviationRatio
          : 1 / Math.max(bucket.maxDeviationRatio, 0.0001);
      if (devMagnitude > curMag || bucket.lines.length === 0) {
        bucket.maxDeviationRatio = meta.ratio;
        bucket.primaryItemId = meta.itemId;
      }
      bucket.lines.push(meta);
    }

    const totalFlaggedLines = Object.keys(anomaliesByLineId).length;
    const anomalousPurchaseIds = Object.keys(anomaliesByPurchaseId);

    // Also include per-item display bulk metadata for client quick lookups
    const itemBulkUnitMap: Record<string, { unit: string; multiplier: number }> = {};
    for (const [id, sym] of Object.entries(itemBaseSymMap)) {
      const b = getCanonicalBulkDisplay(sym);
      itemBulkUnitMap[id] = { unit: b.unit, multiplier: b.multiplier };
    }

    return NextResponse.json({
      success: true,
      totalFlaggedLines,
      anomalousPurchaseCount: anomalousPurchaseIds.length,
      anomalousPurchaseIds,
      anomaliesByLineId,
      anomaliesByPurchaseId,
      itemStatsMap,
      itemBulkUnitMap,
    });
  } catch (err: any) {
    console.error('GET /api/finance/purchases/anomalies error:', err);
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
  }
}
