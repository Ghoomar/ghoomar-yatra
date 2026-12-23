/**
 * Theoretical vs. Actual (Theo-vs-Act) Inventory Variance Tracker
 * Ghoomar Yatra Phase 2
 */

import { SupabaseClient } from '@supabase/supabase-js';
import { round } from '@/lib/forecasting/math';
import { EXCLUDED_NON_RESTAURANT_ITEMS } from '@/lib/forecasting/bill-classifier';
import { explodeDishDemandsToRawMaterials } from './bom-explosion';
import {
  CanonicalMenuLookup,
  isNonFoodOrTestDishName,
  loadCanonicalMenuLookup,
  resolveCanonicalDishName,
  resolveCanonicalMenuItem,
} from '@/lib/sales/canonical-menu';
import { buildPersonHindiLookup, resolveLocalizedPersonName } from '@/lib/i18n/master-data';
import { suggestHindiName } from '@/lib/i18n/suggest-hindi';

export interface CancelledKotDishLeakage {
  raw_item_name: string;
  canonical_item_name: string;
  canonical_item_name_hi?: string | null;
  cancelled_qty: number;
  menu_value: number;
  kot_count: number;
  servers: string[];
  servers_hi?: string[];
  is_bom_mapped: boolean;
}

export interface CancelledKotRawMaterialImpact {
  item_id: string;
  item_code: string;
  item_name: string;
  item_name_hi?: string | null;
  unit_symbol: string;
  unit_symbol_hi?: string | null;
  wasted_qty: number;
  estimated_cost?: number;
}

export interface CancelledKotLeakageSummary {
  total_cancelled_lines: number;
  total_cancelled_qty: number;
  total_menu_value: number;
  total_estimated_bom_cost?: number;
  dishes: CancelledKotDishLeakage[];
  raw_materials: CancelledKotRawMaterialImpact[];
}

export interface VarianceItem {
  item_id: string;
  item_code: string;
  item_name: string;
  item_name_hi?: string | null;
  unit_symbol: string;
  unit_symbol_hi?: string | null;
  category_name: string;
  category_name_hi?: string | null;
  theoretical_consumption: number;
  actual_consumption: number;
  variance_qty: number;
  variance_pct: number;
  status: 'favorable' | 'unfavorable' | 'aligned';
  count_status: 'verified' | 'count_pending' | 'movement_logged';
  cancelled_kot_qty?: number;
  unit_cost?: number;
  variance_cost?: number;
}

export interface VarianceReport {
  start_date: string;
  end_date: string;
  mode: 'movement_based' | 'count_bounded';
  total_theoretical_items_count: number;
  unfavorable_count: number;
  favorable_count: number;
  aligned_count: number;
  count_pending_count: number;
  total_variance_cost?: number;
  cancelled_kot_leakage?: CancelledKotLeakageSummary;
  items: VarianceItem[];
}

export async function computeCancelledKotLeakage(
  supabase: SupabaseClient,
  startDate: string,
  endDate: string,
  canViewCosts: boolean = false,
  existingMenuLookup?: CanonicalMenuLookup
): Promise<{
  summary: CancelledKotLeakageSummary;
  rawDemands: Map<string, number>;
  invItemMap: Map<string, any>;
}> {
  let cancelledRows: any[] = [];
  let page = 0;
  const pageSize = 1000;
  while (true) {
    const { data, error } = await supabase
      .from('sales_kot_items')
      .select('kot_id, item_name, qty, price, server_name, item_status')
      .gte('business_date', startDate)
      .lte('business_date', endDate)
      .eq('item_status', 'Cancelled')
      .range(page * pageSize, (page + 1) * pageSize - 1);

    if (error) {
      throw error;
    }
    if (!data || data.length === 0) break;
    cancelledRows = cancelledRows.concat(data);
    if (data.length < pageSize) break;
    page++;
  }

  if (cancelledRows.length === 0) {
    const emptySummary: CancelledKotLeakageSummary = {
      total_cancelled_lines: 0,
      total_cancelled_qty: 0,
      total_menu_value: 0,
      ...(canViewCosts ? { total_estimated_bom_cost: 0 } : {}),
      dishes: [],
      raw_materials: [],
    };
    return {
      summary: emptySummary,
      rawDemands: new Map<string, number>(),
      invItemMap: new Map<string, any>(),
    };
  }

  const [menuLookup, empRes, profileRes] = await Promise.all([
    existingMenuLookup ? Promise.resolve(existingMenuLookup) : loadCanonicalMenuLookup(supabase),
    supabase.from('employees').select('name, name_hi'),
    supabase.from('profiles').select('full_name, name_hi'),
  ]);
  const personHiLookup = buildPersonHindiLookup([
    ...(empRes.data || []),
    ...(profileRes.data || []),
  ]);
  const dishAggMap = new Map<
    string,
    {
      raw_item_name: string;
      canonical_item_name: string;
      canonical_item_name_hi: string | null;
      cancelled_qty: number;
      menu_value: number;
      kots: Set<string>;
      servers: Set<string>;
    }
  >();
  const canonicalQtyMap = new Map<string, number>();

  let totalCancelledQty = 0;
  let totalMenuValue = 0;

  for (const row of cancelledRows) {
    const rawName = String(row.item_name || '').trim();
    if (!rawName || isNonFoodOrTestDishName(rawName, EXCLUDED_NON_RESTAURANT_ITEMS)) continue;
    const canonicalItem = resolveCanonicalMenuItem(rawName, menuLookup);
    const canonicalName = canonicalItem?.name || resolveCanonicalDishName(rawName, menuLookup) || rawName;
    if (isNonFoodOrTestDishName(canonicalName, EXCLUDED_NON_RESTAURANT_ITEMS)) continue;
    const canonicalNameHi =
      canonicalItem?.name_hi ||
      suggestHindiName(canonicalName, 'menu_item').suggestion ||
      null;

    const qty = Math.max(0, Number(row.qty || 0));
    const price = Math.max(0, Number(row.price || 0));
    const lineValue = qty * price;
    totalCancelledQty += qty;
    totalMenuValue += lineValue;

    const dishKey = `${rawName}__${canonicalName}`;
    const existing = dishAggMap.get(dishKey) || {
      raw_item_name: rawName,
      canonical_item_name: canonicalName,
      canonical_item_name_hi: canonicalNameHi,
      cancelled_qty: 0,
      menu_value: 0,
      kots: new Set<string>(),
      servers: new Set<string>(),
    };
    existing.cancelled_qty += qty;
    existing.menu_value += lineValue;
    if (row.kot_id) existing.kots.add(String(row.kot_id));
    if (row.server_name && String(row.server_name).trim()) {
      existing.servers.add(String(row.server_name).trim());
    }
    dishAggMap.set(dishKey, existing);

    canonicalQtyMap.set(canonicalName, (canonicalQtyMap.get(canonicalName) || 0) + qty);
  }

  const cancelledDishDemands = Array.from(canonicalQtyMap.entries()).map(
    ([dish_name, predicted_quantity]) => ({
      dish_name,
      predicted_quantity,
    })
  );

  const { rawDemands, invItemMap, mappedDishNames } = await explodeDishDemandsToRawMaterials(
    supabase,
    cancelledDishDemands
  );

  const dishes: CancelledKotDishLeakage[] = Array.from(dishAggMap.values())
    .map((d) => {
      const servers = Array.from(d.servers).sort();
      return {
        raw_item_name: d.raw_item_name,
        canonical_item_name: d.canonical_item_name,
        canonical_item_name_hi: d.canonical_item_name_hi,
        cancelled_qty: round(d.cancelled_qty, 2),
        menu_value: round(d.menu_value, 2),
        kot_count: d.kots.size,
        servers,
        servers_hi: servers.map((s) => resolveLocalizedPersonName(s, 'hi', personHiLookup) || s),
        is_bom_mapped: mappedDishNames.has(d.canonical_item_name),
      };
    })
    .sort((a, b) => b.menu_value - a.menu_value || b.cancelled_qty - a.cancelled_qty);

  let totalEstimatedBomCost = 0;
  const rawMaterials: CancelledKotRawMaterialImpact[] = [];
  for (const [itemId, wastedQty] of rawDemands.entries()) {
    const inv = invItemMap.get(itemId);
    if (!inv || wastedQty <= 0) continue;
    const roundedQty = round(wastedQty, 2);
    const wac = Number(inv.current_weighted_average_cost || 0);
    const estCost = round(roundedQty * wac, 2);
    totalEstimatedBomCost += estCost;

    const unitObj = Array.isArray(inv.unit) ? inv.unit[0] : inv.unit;
    const rm: CancelledKotRawMaterialImpact = {
      item_id: inv.id,
      item_code: inv.item_code || '',
      item_name: inv.name,
      item_name_hi: inv.name_hi || null,
      unit_symbol: unitObj?.symbol || 'pcs',
      unit_symbol_hi: unitObj?.symbol_hi || null,
      wasted_qty: roundedQty,
    };
    if (canViewCosts) {
      rm.estimated_cost = estCost;
    }
    rawMaterials.push(rm);
  }
  rawMaterials.sort((a, b) => (b.estimated_cost ?? b.wasted_qty) - (a.estimated_cost ?? a.wasted_qty));

  const summary: CancelledKotLeakageSummary = {
    total_cancelled_lines: cancelledRows.length,
    total_cancelled_qty: round(totalCancelledQty, 2),
    total_menu_value: round(totalMenuValue, 2),
    ...(canViewCosts ? { total_estimated_bom_cost: round(totalEstimatedBomCost, 2) } : {}),
    dishes,
    raw_materials: rawMaterials,
  };

  return { summary, rawDemands, invItemMap };
}

/**
 * Computes Theo-vs-Act Variance for an IST date range.
 */
export async function calculateInventoryVariance(
  supabase: SupabaseClient,
  startDate: string,
  endDate: string,
  mode: 'movement_based' | 'count_bounded' = 'movement_based',
  canViewCosts: boolean = false
): Promise<VarianceReport> {
  // 1. Fetch Sales Items sold during the date range (exclude Cancelled, preserve Success & Complimentary)
  // Note: handle pagination if large range (>1000 rows) cleanly in chunks or single high-limit read
  let soldLines: any[] = [];
  let page = 0;
  const pageSize = 1000;
  while (true) {
    const { data, error } = await supabase
      .from('sales_order_items')
      .select('item_name, quantity, status')
      .gte('business_date', startDate)
      .lte('business_date', endDate)
      .neq('status', 'Cancelled')
      .range(page * pageSize, (page + 1) * pageSize - 1);

    if (error) throw error;
    if (!data || data.length === 0) break;
    soldLines = soldLines.concat(data);
    if (data.length < pageSize) break;
    page++;
  }

  const menuLookup = await loadCanonicalMenuLookup(supabase);

  // Aggregate dish quantities (canonicalized so [D] / (1 FULL) / aliases roll up cleanly)
  const dishQuantities = new Map<string, number>();
  for (const line of soldLines) {
    if (isNonFoodOrTestDishName(line.item_name, EXCLUDED_NON_RESTAURANT_ITEMS)) continue;
    const cleanName = resolveCanonicalDishName(line.item_name, menuLookup);
    if (!cleanName || isNonFoodOrTestDishName(cleanName, EXCLUDED_NON_RESTAURANT_ITEMS)) continue;
    dishQuantities.set(cleanName, (dishQuantities.get(cleanName) || 0) + Number(line.quantity || 0));
  }

  const dishDemands = Array.from(dishQuantities.entries()).map(([dish_name, predicted_quantity]) => ({
    dish_name,
    predicted_quantity,
  }));

  // 2. Explode Dish Quantities through shared 4-tier DAG engine
  const [{ rawDemands: theoreticalDemandMap, invItemMap }, cancelledLeakage] = await Promise.all([
    explodeDishDemandsToRawMaterials(supabase, dishDemands),
    computeCancelledKotLeakage(supabase, startDate, endDate, canViewCosts, menuLookup),
  ]);

  // 3. Fetch logged issues & wastage (used in movement_based AND as honest fallback when count_bounded lacks closing count)
  const loggedUsageMap = new Map<string, number>();

  const [{ data: issues }, { data: usageMovements }] = await Promise.all([
    supabase
      .from('consumption_issues')
      .select('business_date, items:consumption_issue_items(item_id, quantity)')
      .gte('business_date', startDate)
      .lte('business_date', endDate),
    supabase
      .from('stock_movements')
      .select('item_id, movement_type, quantity')
      .gte('business_date', startDate)
      .lte('business_date', endDate)
      .in('movement_type', ['issue', 'consumption', 'consumption_issue', 'wastage', 'spoilage', 'breakage', 'loss']),
  ]);

  for (const issue of (issues || [])) {
    for (const iss of (issue.items || [])) {
      const q = Math.abs(Number(iss.quantity || 0));
      loggedUsageMap.set(iss.item_id, (loggedUsageMap.get(iss.item_id) || 0) + q);
    }
  }

  for (const mov of (usageMovements || [])) {
    const q = Math.abs(Number(mov.quantity || 0));
    loggedUsageMap.set(mov.item_id, (loggedUsageMap.get(mov.item_id) || 0) + q);
  }

  // 4. Compute Actual Consumption & Count Status
  const actualConsumptionMap = new Map<string, number>();
  const countStatusMap = new Map<string, 'verified' | 'count_pending' | 'movement_logged'>();

  if (mode === 'count_bounded') {
    // True Count-Bounded Mode: Read physical balances from inventory_count_items joined to approved inventory_counts
    const [{ data: approvedCounts }, { data: purchaseMovements }] = await Promise.all([
      supabase
        .from('inventory_counts')
        .select('id, business_date, status, items:inventory_count_items(item_id, physical_quantity)')
        .eq('status', 'approved')
        .is('closing_period', null)
        .lte('business_date', endDate)
        .order('business_date', { ascending: true }),
      supabase
        .from('stock_movements')
        .select('item_id, quantity, business_date')
        .eq('movement_type', 'purchase')
        .lte('business_date', endDate),
    ]);

    // Map item_id -> ordered count snapshots [{ business_date, physical_quantity }]
    const itemCountHistory = new Map<string, Array<{ date: string; qty: number }>>();
    for (const cnt of (approvedCounts || [])) {
      const cntDate = String(cnt.business_date).slice(0, 10);
      for (const ci of (cnt.items || [])) {
        const list = itemCountHistory.get(ci.item_id) || [];
        list.push({ date: cntDate, qty: Number(ci.physical_quantity || 0) });
        itemCountHistory.set(ci.item_id, list);
      }
    }

    // Map item_id -> purchase movements [{ date, qty }]
    const itemPurchases = new Map<string, Array<{ date: string; qty: number }>>();
    for (const p of (purchaseMovements || [])) {
      const pDate = String(p.business_date).slice(0, 10);
      const list = itemPurchases.get(p.item_id) || [];
      list.push({ date: pDate, qty: Number(p.quantity || 0) });
      itemPurchases.set(p.item_id, list);
    }

    const allCandidateIds = new Set<string>([
      ...theoreticalDemandMap.keys(),
      ...loggedUsageMap.keys(),
    ]);

    for (const itemId of allCandidateIds) {
      const history = itemCountHistory.get(itemId) || [];
      // Opening count: latest approved count on or before startDate (or earliest count in [startDate, endDate])
      const beforeOrAtStart = history.filter((h) => h.date <= startDate);
      const opening =
        beforeOrAtStart.length > 0
          ? beforeOrAtStart[beforeOrAtStart.length - 1]
          : history.find((h) => h.date >= startDate && h.date <= endDate) || null;

      // Closing count: latest approved count strictly after opening date and <= endDate
      const closingCandidates = opening
        ? history.filter((h) => h.date > opening.date && h.date <= endDate)
        : [];
      const closing = closingCandidates.length > 0 ? closingCandidates[closingCandidates.length - 1] : null;

      if (opening && closing) {
        const purchasesBetween = (itemPurchases.get(itemId) || [])
          .filter((p) => p.date > opening.date && p.date <= closing.date)
          .reduce((sum, p) => sum + p.qty, 0);

        const consumed = opening.qty + purchasesBetween - closing.qty;
        actualConsumptionMap.set(itemId, consumed);
        countStatusMap.set(itemId, 'verified');
      } else {
        // Missing either opening or closing count -> NEVER fabricate via Math.min(theo, p)
        const logged = loggedUsageMap.get(itemId) || 0;
        actualConsumptionMap.set(itemId, logged);
        countStatusMap.set(itemId, 'count_pending');
      }
    }
    // A period-wide report can use a combined count, or one count for each
    // active location. Never pass off a single location as a restaurant total.
    const monthEnd = new Date(startDate + 'T00:00:00Z');
    monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
    if (startDate.endsWith('-01') && monthEnd.toISOString().slice(0,10) === endDate) {
      const {data: locations,error: locationError} = await supabase.from('inventory_locations').select('id').eq('is_active',true);
      if (locationError) throw locationError;
      const activeLocations = (locations || []).map(row => row.id as string);
      const bySku = new Map<string,Map<string | null,number>>();
      for (let offset=0; ; offset+=pageSize) {
        const {data,error} = await supabase.from('month_end_consumption')
          .select('item_id,closing_location,consumption_current_unit,approved_at,count_id')
          .eq('closing_period',startDate).order('approved_at').order('count_id').order('item_id').range(offset,offset+pageSize-1);
        if (error) throw error;
        for (const row of data || []) {
          const scopes = bySku.get(row.item_id) || new Map<string | null,number>();
          scopes.set(row.closing_location,Number(row.consumption_current_unit));
          bySku.set(row.item_id,scopes);
        }
        if (!data || data.length<pageSize) break;
      }
      for (const [id,scopes] of bySku) {
        const total = scopes.get(null) ?? (activeLocations.length && activeLocations.every(loc=>scopes.has(loc))
          ? Array.from(scopes.values()).reduce((sum,qty)=>sum+qty,0) : undefined);
        if (total !== undefined) {
          actualConsumptionMap.set(id,total);
          countStatusMap.set(id,'verified');
        }
      }
    }
  } else {
    // Movement-Based Mode: Strictly logged store issues & wastage (0 if none logged)
    for (const [itemId, q] of loggedUsageMap.entries()) {
      actualConsumptionMap.set(itemId, q);
      countStatusMap.set(itemId, q > 0 ? 'movement_logged' : 'count_pending');
    }
  }

  // 5. Assemble Variance Items
  const items: VarianceItem[] = [];
  let unfavorableCount = 0;
  let favorableCount = 0;
  let alignedCount = 0;
  let countPendingCount = 0;
  let totalVarianceCost = 0;

  const evaluatedItemIds = new Set<string>([
    ...theoreticalDemandMap.keys(),
    ...actualConsumptionMap.keys(),
  ]);

  for (const itemId of evaluatedItemIds) {
    const inv = invItemMap.get(itemId);
    if (!inv) continue;

    const theo = round(theoreticalDemandMap.get(itemId) || 0, 2);
    const act = round(actualConsumptionMap.get(itemId) || 0, 2);
    const varQty = round(act - theo, 2);
    const countStatus = countStatusMap.get(itemId) || 'count_pending';

    if (countStatus === 'count_pending') {
      countPendingCount++;
    }

    let varPct = 0;
    if (theo > 0) {
      varPct = round((varQty / theo) * 100, 1);
    } else if (act > 0) {
      varPct = 100.0;
    }

    let status: 'favorable' | 'unfavorable' | 'aligned' = 'aligned';
    if (varQty > 0.05) {
      status = 'unfavorable';
      unfavorableCount++;
    } else if (varQty < -0.05) {
      status = 'favorable';
      favorableCount++;
    } else {
      alignedCount++;
    }

    const wac = Number(inv.current_weighted_average_cost || 0);
    const varCost = round(varQty * wac, 2);
    totalVarianceCost += varCost;

    const cancelledQty = cancelledLeakage.rawDemands.get(itemId);
    const unitObj = Array.isArray(inv.unit) ? inv.unit[0] : inv.unit;
    const catObj = Array.isArray(inv.category) ? inv.category[0] : inv.category;
    const item: VarianceItem = {
      item_id: inv.id,
      item_code: inv.item_code || '',
      item_name: inv.name,
      item_name_hi: inv.name_hi || null,
      unit_symbol: unitObj?.symbol || 'pcs',
      unit_symbol_hi: unitObj?.symbol_hi || null,
      category_name: catObj?.name || 'Kitchen',
      category_name_hi: catObj?.name_hi || null,
      theoretical_consumption: theo,
      actual_consumption: act,
      variance_qty: varQty,
      variance_pct: varPct,
      status,
      count_status: countStatus,
      ...(cancelledQty !== undefined && cancelledQty > 0
        ? { cancelled_kot_qty: round(cancelledQty, 2) }
        : {}),
    };

    if (canViewCosts) {
      item.unit_cost = round(wac, 2);
      item.variance_cost = varCost;
    }

    items.push(item);
  }

  // Sort by theoretical consumption descending (so highest impact kitchen items surface first)
  items.sort((a, b) => Math.abs(b.variance_qty) - Math.abs(a.variance_qty));

  const report: VarianceReport = {
    start_date: startDate,
    end_date: endDate,
    mode,
    total_theoretical_items_count: items.length,
    unfavorable_count: unfavorableCount,
    favorable_count: favorableCount,
    aligned_count: alignedCount,
    count_pending_count: countPendingCount,
    cancelled_kot_leakage: cancelledLeakage.summary,
    items,
  };

  if (canViewCosts) {
    report.total_variance_cost = round(totalVarianceCost, 2);
  }

  return report;
}
