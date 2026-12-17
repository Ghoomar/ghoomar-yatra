import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { parsePetpoojaBuffer, groupParseResultByBusinessDate } from '@/lib/petpooja/parser';
import { loadMenuMasterLookupFromDb, resolveItemCategory, normalizeItemName, isOpenItemDescription } from '@/lib/petpooja/matcher';
import { suggestHindiName } from '@/lib/i18n/suggest-hindi';
import { marketingError } from '@/lib/marketing/http';
import { runAutoGradingForDate } from '@/lib/forecasting/auto-grade';
import { reapplyManualBillEditsForDate } from '@/lib/sales/manual-bill-edits';
import { partitionDatesByExisting } from '@/lib/sales/petpooja-completeness';
import {
  classifyOrdersOverlap,
  classifyItemOrderDetailsOverlap,
  classifyKotOverlap,
  classifyExecutiveSummaryOverlap,
  parseTargetDatesField,
  type ImportConflictMode,
  type DateOverlapDiffEntry,
} from '@/lib/sales/smart-import-diff';

function derivePerDateRequestId(baseUuid: string, businessDate: string): string {
  const hex = crypto.createHash('sha256').update(`${baseUuid}:${businessDate}`).digest('hex');
  // Format as valid RFC-4122 v4-compatible UUID
  const part1 = hex.slice(0, 8);
  const part2 = hex.slice(8, 12);
  const part3 = `4${hex.slice(13, 16)}`;
  const variantNibble = ['8', '9', 'a', 'b'][parseInt(hex[16], 16) % 4];
  const part4 = `${variantNibble}${hex.slice(17, 20)}`;
  const part5 = hex.slice(20, 32);
  return `${part1}-${part2}-${part3}-${part4}-${part5}`;
}

async function fetchAllPaginated<T = any>(
  buildQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>
): Promise<T[]> {
  const PAGE_SIZE = 1000;
  const all: T[] = [];
  let offset = 0;
  while (true) {
    const { data, error } = await buildQuery(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(error.message || 'Paginated query failed');
    const chunk = data || [];
    all.push(...chunk);
    if (chunk.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }
  return all;
}

async function backfillKotOrderLinksForDate(businessDate: string): Promise<void> {
  const admin = createAdminClient();
  const [orders, kotRows] = await Promise.all([
    fetchAllPaginated<{ id: string; kot_numbers: string | null }>((from, to) =>
      admin
        .from('sales_orders')
        .select('id, kot_numbers')
        .eq('business_date', businessDate)
        .order('id', { ascending: true })
        .range(from, to)
    ),
    fetchAllPaginated<{ id: string; kot_id: string | null; sales_order_id: string | null }>((from, to) =>
      admin
        .from('sales_kot_items')
        .select('id, kot_id, sales_order_id')
        .eq('business_date', businessDate)
        .order('id', { ascending: true })
        .range(from, to)
    ),
  ]);

  if (kotRows.length === 0) return;

  const kotOrderMap = new Map<string, string>();
  for (const o of orders) {
    if (!o.kot_numbers) continue;
    for (const token of String(o.kot_numbers).split(',')) {
      const k = token.trim();
      if (k && !kotOrderMap.has(k)) {
        kotOrderMap.set(k, o.id);
      }
    }
  }

  const idsByTargetOrder = new Map<string | null, string[]>();
  for (const k of kotRows) {
    const target = kotOrderMap.get(String(k.kot_id || '').trim()) || null;
    if ((k.sales_order_id || null) !== target) {
      const list = idsByTargetOrder.get(target) || [];
      list.push(k.id);
      idsByTargetOrder.set(target, list);
    }
  }

  for (const [targetOrderId, ids] of idsByTargetOrder.entries()) {
    for (let i = 0; i < ids.length; i += 200) {
      await admin
        .from('sales_kot_items')
        .update({ sales_order_id: targetOrderId })
        .in('id', ids.slice(i, i + 200));
    }
  }
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createServerSupabaseClient();
    const [{ data: { user } }, callerAuth] = await Promise.all([
      supabase.auth.getUser(),
      resolveFinanceCallerAuth(request),
    ]);

    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const overwriteStr = formData.get('overwrite');
    const overwrite = overwriteStr === 'true' || overwriteStr === '1';
    const conflictModeRaw = String(formData.get('conflict_mode') || '').trim();
    const targetDatesSet = parseTargetDatesField(formData.get('target_dates'));
    const conflictMode: ImportConflictMode = overwrite
      ? 'overwrite'
      : conflictModeRaw === 'missing_only' ||
        conflictModeRaw === 'overwrite' ||
        conflictModeRaw === 'fail' ||
        conflictModeRaw === 'smart'
      ? conflictModeRaw
      : 'smart';

    if (!file) {
      return NextResponse.json({ error: 'No file uploaded.' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // 1. Parse buffer using Petpooja parser (multi-day enabled for row-level reports)
    let parseResult;
    try {
      parseResult = parsePetpoojaBuffer(buffer, file.name, { allowMultiDay: true });
    } catch (parseErr: any) {
      const msg = parseErr?.message || 'Failed to parse file.';
      if (msg.includes('MULTI_DAY_EXECUTIVE_SUMMARY_UNSUPPORTED')) {
        return NextResponse.json(
          { code: 'MULTI_DAY_EXECUTIVE_SUMMARY_UNSUPPORTED', error: msg },
          { status: 400 }
        );
      }
      return NextResponse.json({ error: msg }, { status: 400 });
    }

    const { reportType, businessDate, fileChecksum, recordCount, totalNetSales, totalGrossSales, metadata, data } =
      parseResult;

    // 1b. Discontinue manual HOURLY_ITEM_SALES import
    if (reportType === 'HOURLY_ITEM_SALES') {
      return NextResponse.json({
        success: true,
        message:
          'Hourly Item Sales import has been streamlined out and is no longer required. Hourly analytics are now automatically derived from the Items Detailed Report. Please upload the Items Detailed Report instead.',
        streamlined: true,
      });
    }

    // 1c. Row-level multi-day-capable reports: ORDERS_MASTER, ITEM_ORDER_DETAILS, KOT_ITEMWISE
    if (
      reportType === 'ORDERS_MASTER' ||
      reportType === 'ITEM_ORDER_DETAILS' ||
      reportType === 'KOT_ITEMWISE'
    ) {
      const dateGroups = groupParseResultByBusinessDate(parseResult);
      const allDates = dateGroups.map((g) => g.businessDate);
      if (allDates.length === 0) {
        return NextResponse.json({ error: 'No valid dated rows found in the uploaded file.' }, { status: 400 });
      }
      const isMultiDay = allDates.length > 1;

      if (reportType === 'ORDERS_MASTER') {
        if (!user) return NextResponse.json({ code: 'AUTH_REQUIRED' }, { status: 401 });
        const requestId = formData.get('request_id');
        if (typeof requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(requestId)) {
          return NextResponse.json({ code: 'INVALID_REQUEST' }, { status: 400 });
        }

        // Single-day ORDERS_MASTER legacy direct RPC path (only for explicit 'fail' or full single-day 'overwrite')
        if (
          !isMultiDay &&
          (conflictMode === 'fail' ||
            (conflictMode === 'overwrite' && (!targetDatesSet || targetDatesSet.has(allDates[0]))))
        ) {
          const singleDate = allDates[0];
          const { data: result, error } = await supabase.rpc('marketing_orders_import', {
            p_request: requestId,
            p_data: {
              action: 'REPLACE',
              business_date: singleDate,
              file_name: file.name,
              checksum: fileChecksum,
              metadata,
              orders: dateGroups[0].data,
              overwrite: conflictMode === 'overwrite',
              expected_revision: Number(formData.get('expected_revision') || '0'),
            },
          });
          if (error) return marketingError(error);

          if (!result?.code) {
            try {
              await reapplyManualBillEditsForDate(singleDate);
              await backfillKotOrderLinksForDate(singleDate);
              await runAutoGradingForDate(supabase, singleDate);
            } catch (gradeErr) {
              console.error('Auto-grading on ORDERS_MASTER import error:', gradeErr);
            }
          }

          return NextResponse.json(result, { status: result?.code ? 409 : 200 });
        }

        // Batched existing batch check + smart overlap/diff comparison + per-date atomic RPC
        const admin = createAdminClient();
        const { data: existingBatches } = await admin
          .from('sales_import_batches')
          .select('id, file_name, file_checksum, business_date, report_type, created_at, record_count, total_net_sales, total_gross_sales, revision')
          .eq('report_type', 'ORDERS_MASTER')
          .in('business_date', allDates);

        const existingByDate = new Map((existingBatches || []).map((b: any) => [b.business_date, b]));
        const { existingDates, missingDates } = partitionDatesByExisting(allDates, existingByDate.keys());

        if (existingDates.length > 0 && conflictMode === 'fail') {
          return NextResponse.json(
            {
              isDuplicate: true,
              isMultiDayConflict: isMultiDay,
              reportType,
              totalDates: allDates.length,
              existingDates,
              missingDates,
              existingBatches: existingBatches || [],
              existingBatch: existingBatches?.[0] || null,
              message: `Orders Master overlaps ${existingDates.length} already-imported date(s) (${existingDates.join(', ')}).`,
            },
            { status: 409 }
          );
        }

        let preservedDates: string[] = [];
        let diffDates: DateOverlapDiffEntry[] = [];

        if (conflictMode === 'smart' && existingDates.length > 0) {
          const [storedOrders, revExistingRows] = await Promise.all([
            fetchAllPaginated<any>((from, to) =>
              admin
                .from('sales_orders')
                .select('business_date, invoice_no, net_sales, grand_total, status, order_timestamp')
                .in('business_date', existingDates)
                .order('id', { ascending: true })
                .range(from, to)
            ),
            admin
              .from('sales_import_revisions')
              .select('business_date, revision')
              .in('business_date', existingDates),
          ]);

          const storedOrdersByDate = new Map<string, any[]>();
          for (const row of storedOrders) {
            const d = String(row.business_date || '').slice(0, 10);
            if (!d) continue;
            const list = storedOrdersByDate.get(d) || [];
            list.push(row);
            storedOrdersByDate.set(d, list);
          }

          const existingRevMap = new Map<string, number>();
          for (const r of revExistingRows.data || []) {
            const prev = existingRevMap.get(r.business_date) ?? 0;
            if (Number(r.revision) > prev) existingRevMap.set(r.business_date, Number(r.revision));
          }

          const overlap = classifyOrdersOverlap(
            dateGroups,
            existingByDate,
            storedOrdersByDate,
            existingRevMap
          );
          preservedDates = overlap.preservedDates;
          diffDates = overlap.diffDates;
        } else if (conflictMode === 'missing_only') {
          preservedDates = existingDates;
        }

        const targetGroups =
          conflictMode === 'missing_only' || conflictMode === 'smart'
            ? dateGroups.filter((g) => !existingByDate.has(g.businessDate))
            : targetDatesSet
            ? dateGroups.filter((g) => targetDatesSet.has(g.businessDate))
            : dateGroups;

        if (targetGroups.length === 0) {
          const isUpToDate = diffDates.length === 0;
          return NextResponse.json({
            success: true,
            skippedAll: isUpToDate,
            upToDate: isUpToDate,
            hasDiffs: diffDates.length > 0,
            reportType,
            isMultiDay,
            businessDate: allDates[0],
            importedDates: [],
            skippedDates: preservedDates,
            preservedDates,
            diffDates,
            recordCount: 0,
            totalNetSales: 0,
            totalGrossSales: 0,
            batches: [],
            message:
              diffDates.length > 0
                ? `${diffDates.length} date(s) differ from saved Orders Master data.`
                : `All ${preservedDates.length} date(s) in ${file.name} are already up to date.`,
          });
        }

        const targetDates = targetGroups.map((g) => g.businessDate);
        const { data: revRows } = await admin
          .from('sales_import_revisions')
          .select('business_date, revision')
          .in('business_date', targetDates);

        const revByDate = new Map<string, number>();
        for (const r of revRows || []) {
          const prev = revByDate.get(r.business_date) ?? 0;
          if (Number(r.revision) > prev) revByDate.set(r.business_date, Number(r.revision));
        }

        const createdBatches: any[] = [];
        let totalImportedRecords = 0;
        let sumNetSales = 0;
        let sumGrossSales = 0;

        for (const g of targetGroups) {
          const perDateReqId =
            targetGroups.length === 1 && !isMultiDay
              ? requestId
              : derivePerDateRequestId(requestId, g.businessDate);
          const expectedRev = revByDate.get(g.businessDate) ?? 0;

          const { data: result, error } = await supabase.rpc('marketing_orders_import', {
            p_request: perDateReqId,
            p_data: {
              action: 'REPLACE',
              business_date: g.businessDate,
              file_name: file.name,
              checksum: fileChecksum,
              metadata: { ...metadata, businessDates: [g.businessDate], splitFromMultiDay: isMultiDay },
              orders: g.data,
              overwrite: conflictMode === 'overwrite',
              expected_revision: expectedRev,
            },
          });
          if (error) return marketingError(error);
          if (result?.code) {
            return NextResponse.json(result, { status: 409 });
          }

          try {
            await reapplyManualBillEditsForDate(g.businessDate);
            await backfillKotOrderLinksForDate(g.businessDate);
            await runAutoGradingForDate(supabase, g.businessDate);
          } catch (gradeErr) {
            console.error(`Auto-grading on ORDERS_MASTER import (${g.businessDate}) error:`, gradeErr);
          }

          if (result?.batch) createdBatches.push(result.batch);
          totalImportedRecords += g.recordCount;
          sumNetSales += g.totalNetSales;
          sumGrossSales += g.totalGrossSales;
        }

        const importedDates = targetGroups.map((g) => g.businessDate);
        const skippedDates =
          conflictMode === 'missing_only' || conflictMode === 'smart' ? preservedDates : [];

        return NextResponse.json({
          success: true,
          reportType,
          isMultiDay,
          businessDate: importedDates[0],
          importedDates,
          skippedDates,
          preservedDates,
          diffDates,
          upToDate: false,
          hasDiffs: diffDates.length > 0,
          recordCount: totalImportedRecords,
          totalNetSales: Math.round(sumNetSales * 100) / 100,
          totalGrossSales: Math.round(sumGrossSales * 100) / 100,
          batch: createdBatches[0] || null,
          batches: createdBatches,
          message: `Successfully imported ${totalImportedRecords} orders across ${importedDates.length} day(s) from ${file.name}.`,
        });
      }

      // RBAC enforcement for ITEM_ORDER_DETAILS & KOT_ITEMWISE
      if (!callerAuth) {
        return NextResponse.json({ error: 'Unauthorized. Please log in.' }, { status: 401 });
      }
      if (
        !callerAuth.isAdmin &&
        !hasPermission(callerAuth.roleName, callerAuth.permissionCodes, 'finance.sales')
      ) {
        return NextResponse.json(
          { error: 'Forbidden: finance.sales permission required.' },
          { status: 403 }
        );
      }

      const db = createAdminClient();

      // Single batched duplicate check across all dates in file
      const { data: existingBatches } = await db
        .from('sales_import_batches')
        .select('id, file_name, file_checksum, business_date, report_type, created_at, record_count, total_net_sales, total_gross_sales')
        .eq('report_type', reportType)
        .in('business_date', allDates);

      const existingByDate = new Map((existingBatches || []).map((b: any) => [b.business_date, b]));
      const { existingDates, missingDates } = partitionDatesByExisting(allDates, existingByDate.keys());

      if (existingDates.length > 0 && conflictMode === 'fail') {
        if (!isMultiDay) {
          const existingBatch = existingBatches?.[0];
          return NextResponse.json(
            {
              isDuplicate: true,
              isMultiDayConflict: false,
              reportType,
              totalDates: 1,
              existingDates,
              missingDates,
              message: `A ${reportType} report for ${existingDates[0]} was already imported (${existingBatch?.file_name || 'previous batch'} on ${new Date(
                existingBatch?.created_at || Date.now()
              ).toLocaleDateString()}). Set overwrite=true to replace it.`,
              existingBatch,
            },
            { status: 409 }
          );
        }
        return NextResponse.json(
          {
            isDuplicate: true,
            isMultiDayConflict: true,
            reportType,
            totalDates: allDates.length,
            existingDates,
            missingDates,
            existingBatches: existingBatches || [],
            existingBatch: existingBatches?.[0] || null,
            message: `${reportType} overlaps ${existingDates.length} already-imported date(s) (${existingDates.join(', ')}).`,
          },
          { status: 409 }
        );
      }

      let preservedDates: string[] = [];
      let diffDates: DateOverlapDiffEntry[] = [];

      if (conflictMode === 'smart' && existingDates.length > 0) {
        if (reportType === 'ITEM_ORDER_DETAILS') {
          const storedItems = await fetchAllPaginated<any>((from, to) =>
            db
              .from('sales_order_items')
              .select('business_date, invoice_no, item_name, quantity, net_sales, status')
              .in('business_date', existingDates)
              .order('id', { ascending: true })
              .range(from, to)
          );
          const byDate = new Map<string, any[]>();
          for (const row of storedItems) {
            const d = String(row.business_date || '').slice(0, 10);
            if (!d) continue;
            const list = byDate.get(d) || [];
            list.push(row);
            byDate.set(d, list);
          }
          const overlap = classifyItemOrderDetailsOverlap(dateGroups, existingByDate, byDate);
          preservedDates = overlap.preservedDates;
          diffDates = overlap.diffDates;
        } else {
          const storedKot = await fetchAllPaginated<any>((from, to) =>
            db
              .from('sales_kot_items')
              .select('business_date, kot_id, item_name, qty, price, item_status')
              .in('business_date', existingDates)
              .order('id', { ascending: true })
              .range(from, to)
          );
          const byDate = new Map<string, any[]>();
          for (const row of storedKot) {
            const d = String(row.business_date || '').slice(0, 10);
            if (!d) continue;
            const list = byDate.get(d) || [];
            list.push(row);
            byDate.set(d, list);
          }
          const overlap = classifyKotOverlap(dateGroups, existingByDate, byDate);
          preservedDates = overlap.preservedDates;
          diffDates = overlap.diffDates;
        }
      } else if (conflictMode === 'missing_only') {
        preservedDates = existingDates;
      }

      const targetGroups =
        conflictMode === 'missing_only' || conflictMode === 'smart'
          ? dateGroups.filter((g) => !existingByDate.has(g.businessDate))
          : targetDatesSet
          ? dateGroups.filter((g) => targetDatesSet.has(g.businessDate))
          : dateGroups;

      if (targetGroups.length === 0) {
        const isUpToDate = diffDates.length === 0;
        return NextResponse.json({
          success: true,
          skippedAll: isUpToDate,
          upToDate: isUpToDate,
          hasDiffs: diffDates.length > 0,
          reportType,
          isMultiDay,
          businessDate: allDates[0],
          importedDates: [],
          skippedDates: preservedDates,
          preservedDates,
          diffDates,
          recordCount: 0,
          totalNetSales: 0,
          totalGrossSales: 0,
          batches: [],
          message:
            diffDates.length > 0
              ? `${diffDates.length} date(s) differ from saved ${reportType} data.`
              : `All ${preservedDates.length} date(s) in ${file.name} are already up to date.`,
        });
      }

      const targetDates = targetGroups.map((g) => g.businessDate);

      if (reportType === 'ITEM_ORDER_DETAILS') {
        const lookup = await loadMenuMasterLookupFromDb(db);
        const unmappedItemsMap = new Map<string, number>();
        const createdBatches: any[] = [];
        let totalImportedRecords = 0;
        let sumNetSales = 0;
        let sumGrossSales = 0;

        for (const g of targetGroups) {
          const existingBatch = existingByDate.get(g.businessDate);
          if (existingBatch && conflictMode === 'overwrite') {
            await db.from('sales_order_items').delete().eq('batch_id', existingBatch.id);
            await db.from('sales_import_batches').delete().eq('id', existingBatch.id);
          }

          const { data: newBatch, error: batchErr } = await db
            .from('sales_import_batches')
            .insert({
              report_type: reportType,
              business_date: g.businessDate,
              file_name: file.name,
              file_checksum: fileChecksum,
              record_count: g.recordCount,
              total_net_sales: g.totalNetSales,
              total_gross_sales: g.totalGrossSales,
              raw_metadata: { ...metadata, businessDates: [g.businessDate], splitFromMultiDay: isMultiDay },
              imported_by: callerAuth?.user?.id || user?.id || null,
            })
            .select()
            .single();

          if (batchErr) {
            return NextResponse.json({ error: `Failed to create batch: ${batchErr.message}` }, { status: 500 });
          }

          const itemsPayload = g.data.map((item: any) => {
            const resolution = resolveItemCategory(item.item_name, lookup);
            if (!resolution.isMatched || resolution.category === 'Uncategorized') {
              const cleanName = item.item_name.trim();
              if (!isOpenItemDescription(cleanName, item.raw_category, item.raw_group_name)) {
                if (!unmappedItemsMap.has(cleanName)) {
                  unmappedItemsMap.set(cleanName, Number(item.unit_price) || 0);
                }
              }
            }
            return {
              batch_id: newBatch.id,
              business_date: g.businessDate,
              order_timestamp: item.order_timestamp,
              hour_of_day: item.hour_of_day,
              invoice_no: item.invoice_no,
              payment_type: item.payment_type,
              order_type: item.order_type,
              area: item.area,
              table_no: item.table_no,
              server_name: item.server_name,
              captain_name: item.captain_name,
              covers: item.covers,
              item_name: item.item_name,
              variation: item.variation,
              parent_category: resolution.parentCategory,
              category: resolution.category,
              raw_group_name: item.raw_group_name,
              raw_category: item.raw_category,
              unit_price: item.unit_price,
              quantity: item.quantity,
              subtotal: item.subtotal,
              discount_amount: item.discount_amount,
              tax_amount: item.tax_amount,
              net_sales: item.net_sales,
              final_total: item.final_total,
              status: item.status,
              customer_phone: item.customer_phone,
              customer_name: item.customer_name,
            };
          });

          try {
            for (let i = 0; i < itemsPayload.length; i += 100) {
              const chunk = itemsPayload.slice(i, i + 100);
              const { error: insErr } = await db.from('sales_order_items').insert(chunk);
              if (insErr) {
                throw new Error(`Failed to insert detailed order items: ${insErr.message}`);
              }
            }
          } catch (err) {
            await db.from('sales_import_batches').delete().eq('id', newBatch.id);
            throw err;
          }

          // Derive and synchronize sales_hourly_items for g.businessDate
          const hourlyAggregationMap = new Map<
            string,
            {
              hour_of_day: number;
              hour_label: string;
              item_name: string;
              parent_category: string;
              category: string;
              unit_price: number;
              total_subtotal: number;
              quantity: number;
              net_amount: number;
              discount_amount: number;
              tax_amount: number;
              total_sales: number;
              net_sales: number;
            }
          >();

          for (const item of itemsPayload) {
            if (item.status && item.status !== 'Success') continue;
            const h = item.hour_of_day ?? 12;
            const displayH = h % 12 === 0 ? 12 : h % 12;
            const displayMeridiem = h >= 12 ? 'PM' : 'AM';
            const hourLabel = `${String(displayH).padStart(2, '0')}:00 ${displayMeridiem}`;
            const key = `${h}__${item.item_name}__${item.parent_category}__${item.category}`;

            const existing = hourlyAggregationMap.get(key);
            if (existing) {
              existing.quantity += Number(item.quantity) || 0;
              existing.total_subtotal += (Number(item.quantity) || 0) * (Number(item.unit_price) || 0);
              existing.net_amount += Number(item.net_sales) || 0;
              existing.discount_amount += Number(item.discount_amount) || 0;
              existing.tax_amount += Number(item.tax_amount) || 0;
              existing.total_sales += Number(item.final_total) || 0;
              existing.net_sales += Number(item.net_sales) || 0;
            } else {
              hourlyAggregationMap.set(key, {
                hour_of_day: h,
                hour_label: hourLabel,
                item_name: item.item_name,
                parent_category: item.parent_category,
                category: item.category,
                unit_price: Number(item.unit_price) || 0,
                total_subtotal: (Number(item.quantity) || 0) * (Number(item.unit_price) || 0),
                quantity: Number(item.quantity) || 0,
                net_amount: Number(item.net_sales) || 0,
                discount_amount: Number(item.discount_amount) || 0,
                tax_amount: Number(item.tax_amount) || 0,
                total_sales: Number(item.final_total) || 0,
                net_sales: Number(item.net_sales) || 0,
              });
            }
          }

          await db.from('sales_hourly_items').delete().eq('business_date', g.businessDate);

          const derivedHourlyPayload = Array.from(hourlyAggregationMap.values()).map((row) => ({
            batch_id: newBatch.id,
            business_date: g.businessDate,
            hour_of_day: row.hour_of_day,
            hour_label: row.hour_label,
            item_name: row.item_name,
            parent_category: row.parent_category,
            category: row.category,
            unit_price: row.quantity > 0 ? Math.round((row.total_subtotal / row.quantity) * 100) / 100 : row.unit_price,
            quantity: row.quantity,
            net_amount: Math.round(row.net_amount * 100) / 100,
            discount_amount: Math.round(row.discount_amount * 100) / 100,
            tax_amount: Math.round(row.tax_amount * 100) / 100,
            total_sales: Math.round(row.total_sales * 100) / 100,
            net_sales: Math.round(row.net_sales * 100) / 100,
          }));

          for (let i = 0; i < derivedHourlyPayload.length; i += 100) {
            const chunk = derivedHourlyPayload.slice(i, i + 100);
            const { error: hInsErr } = await db.from('sales_hourly_items').insert(chunk);
            if (hInsErr) {
              console.error('Failed to insert derived hourly items:', hInsErr);
            }
          }

          try {
            await reapplyManualBillEditsForDate(g.businessDate);
            await runAutoGradingForDate(db, g.businessDate);
          } catch (gradeErr) {
            console.error(`Auto-grading on ITEM_ORDER_DETAILS import (${g.businessDate}) error:`, gradeErr);
          }

          createdBatches.push(newBatch);
          totalImportedRecords += g.recordCount;
          sumNetSales += g.totalNetSales;
          sumGrossSales += g.totalGrossSales;
        }

        // Register newly discovered items into pos_menu_items once across all imported dates
        if (unmappedItemsMap.size > 0) {
          const [{ data: allMenuItems }, { data: allAliases }] = await Promise.all([
            db.from('pos_menu_items').select('name, normalized_name, needs_setup, category'),
            db.from('pos_menu_item_aliases').select('alias, normalized_alias'),
          ]);

          const existingNames = new Set((allMenuItems || []).map((e) => e.name.toLowerCase().trim()));
          const existingNorms = new Set(
            (allMenuItems || []).map((e) => e.normalized_name || normalizeItemName(e.name))
          );
          for (const a of allAliases || []) {
            if (a.alias) existingNames.add(a.alias.toLowerCase().trim());
            if (a.normalized_alias) existingNorms.add(a.normalized_alias.toLowerCase().trim());
          }

          const newItemsToRegister: any[] = [];
          for (const [name, price] of unmappedItemsMap.entries()) {
            if (isOpenItemDescription(name)) continue;
            const norm = normalizeItemName(name);
            if (!existingNames.has(name.toLowerCase()) && !existingNorms.has(norm)) {
              newItemsToRegister.push({
                name,
                normalized_name: norm,
                parent_category: 'Uncategorized',
                category: 'General',
                price,
                gst_percent: 5.0,
                tax_type: 'GST',
                is_active: true,
                needs_setup: true,
                name_hi: suggestHindiName(name, 'menu_item').suggestion,
                name_hi_is_custom: false,
              });
            }
          }

          if (newItemsToRegister.length > 0) {
            for (let i = 0; i < newItemsToRegister.length; i += 100) {
              await db.from('pos_menu_items').insert(newItemsToRegister.slice(i, i + 100));
            }
          }
        }

        const importedDates = targetGroups.map((g) => g.businessDate);
        const skippedDates =
          conflictMode === 'missing_only' || conflictMode === 'smart' ? preservedDates : [];

        try {
          await db.from('audit_logs').insert(
            createdBatches.map((b) => ({
              user_id: callerAuth?.user?.id || user?.id || null,
              action: 'CREATE',
              entity_type: 'Sales Import',
              entity_id: b.id,
              details: {
                report_type: reportType,
                business_date: b.business_date,
                file_name: file.name,
                record_count: b.record_count,
                total_net_sales: b.total_net_sales,
              },
            }))
          );
        } catch {}

        return NextResponse.json({
          success: true,
          reportType,
          isMultiDay,
          businessDate: importedDates[0],
          importedDates,
          skippedDates,
          preservedDates,
          diffDates,
          upToDate: false,
          hasDiffs: diffDates.length > 0,
          recordCount: totalImportedRecords,
          totalNetSales: Math.round(sumNetSales * 100) / 100,
          totalGrossSales: Math.round(sumGrossSales * 100) / 100,
          batch: createdBatches[0] || null,
          batches: createdBatches,
          message: `Successfully imported ${totalImportedRecords} item records across ${importedDates.length} day(s) from ${file.name}.`,
        });
      }

      // KOT_ITEMWISE multi-day or single-day (paginated order lookup avoids 1000-row cap)
      const dayOrders = await fetchAllPaginated<{ id: string; business_date: string; kot_numbers: string | null }>(
        (from, to) =>
          db
            .from('sales_orders')
            .select('id, business_date, kot_numbers')
            .in('business_date', targetDates)
            .order('id', { ascending: true })
            .range(from, to)
      );

      const kotOrderMapByDate = new Map<string, Map<string, string>>();
      for (const o of dayOrders || []) {
        if (!o.kot_numbers || !o.business_date) continue;
        let dateMap = kotOrderMapByDate.get(o.business_date);
        if (!dateMap) {
          dateMap = new Map<string, string>();
          kotOrderMapByDate.set(o.business_date, dateMap);
        }
        for (const token of String(o.kot_numbers).split(',')) {
          const k = token.trim();
          if (k && !dateMap.has(k)) {
            dateMap.set(k, o.id);
          }
        }
      }

      const createdBatches: any[] = [];
      let totalImportedRecords = 0;
      let sumNetSales = 0;
      let sumGrossSales = 0;

      for (const g of targetGroups) {
        const existingBatch = existingByDate.get(g.businessDate);
        if (existingBatch && conflictMode === 'overwrite') {
          await db.from('sales_kot_items').delete().eq('batch_id', existingBatch.id);
          await db.from('sales_import_batches').delete().eq('id', existingBatch.id);
        }
        if (conflictMode === 'overwrite') {
          await db.from('sales_kot_items').delete().eq('business_date', g.businessDate);
        }

        const { data: newBatch, error: batchErr } = await db
          .from('sales_import_batches')
          .insert({
            report_type: reportType,
            business_date: g.businessDate,
            file_name: file.name,
            file_checksum: fileChecksum,
            record_count: g.recordCount,
            total_net_sales: g.totalNetSales,
            total_gross_sales: g.totalGrossSales,
            raw_metadata: { ...metadata, businessDates: [g.businessDate], splitFromMultiDay: isMultiDay },
            imported_by: callerAuth?.user?.id || user?.id || null,
          })
          .select()
          .single();

        if (batchErr) {
          return NextResponse.json({ error: `Failed to create batch: ${batchErr.message}` }, { status: 500 });
        }

        const kotOrderMap = kotOrderMapByDate.get(g.businessDate) || new Map<string, string>();
        const kotPayload = g.data.map((item: any) => ({
          batch_id: newBatch.id,
          business_date: g.businessDate,
          kot_id: String(item.kot_id).trim(),
          order_type: item.order_type || null,
          table_no: item.table_no || null,
          server_name: item.server_name || null,
          item_name: item.item_name,
          qty: Number(item.qty || 1),
          price: Number(item.price || 0),
          item_status: item.item_status === 'Cancelled' ? 'Cancelled' : 'Success',
          punch_time: item.punch_time,
          prepared_time: item.prepared_time || null,
          prep_time_mins:
            item.prep_time_mins !== null && item.prep_time_mins !== undefined
              ? Number(item.prep_time_mins)
              : null,
          line_index: Number(item.line_index ?? 0),
          sales_order_id: kotOrderMap.get(String(item.kot_id).trim()) || null,
        }));

        try {
          for (let i = 0; i < kotPayload.length; i += 200) {
            const chunk = kotPayload.slice(i, i + 200);
            const { error: kotErr } = await db.from('sales_kot_items').insert(chunk);
            if (kotErr) {
              throw new Error(`Failed to insert KOT items: ${kotErr.message}`);
            }
          }
        } catch (err) {
          await db.from('sales_import_batches').delete().eq('id', newBatch.id);
          throw err;
        }

        createdBatches.push(newBatch);
        totalImportedRecords += g.recordCount;
        sumNetSales += g.totalNetSales;
        sumGrossSales += g.totalGrossSales;
      }

      const importedDates = targetGroups.map((g) => g.businessDate);
      const skippedDates =
        conflictMode === 'missing_only' || conflictMode === 'smart' ? preservedDates : [];

      try {
        await db.from('audit_logs').insert(
          createdBatches.map((b) => ({
            user_id: callerAuth?.user?.id || user?.id || null,
            action: 'CREATE',
            entity_type: 'Sales Import',
            entity_id: b.id,
            details: {
              report_type: reportType,
              business_date: b.business_date,
              file_name: file.name,
              record_count: b.record_count,
              total_net_sales: b.total_net_sales,
            },
          }))
        );
      } catch {}

      return NextResponse.json({
        success: true,
        reportType,
        isMultiDay,
        businessDate: importedDates[0],
        importedDates,
        skippedDates,
        preservedDates,
        diffDates,
        upToDate: false,
        hasDiffs: diffDates.length > 0,
        recordCount: totalImportedRecords,
        totalNetSales: Math.round(sumNetSales * 100) / 100,
        totalGrossSales: Math.round(sumGrossSales * 100) / 100,
        batch: createdBatches[0] || null,
        batches: createdBatches,
        message: `Successfully imported ${totalImportedRecords} KOT records across ${importedDates.length} day(s) from ${file.name}.`,
      });
    }

    if (!callerAuth) {
      return NextResponse.json({ error: 'Unauthorized. Please log in.' }, { status: 401 });
    }
    if (
      !callerAuth.isAdmin &&
      !hasPermission(callerAuth.roleName, callerAuth.permissionCodes, 'finance.sales')
    ) {
      return NextResponse.json(
        { error: 'Forbidden: finance.sales permission required.' },
        { status: 403 }
      );
    }

    const db = createAdminClient();

    // 2. Duplicate Detection Check (EXECUTIVE_SUMMARY)
    if (reportType !== 'MENU_MASTER') {
      const { data: existingBatch } = await db
        .from('sales_import_batches')
        .select('id, file_name, file_checksum, business_date, report_type, created_at, record_count, total_net_sales, total_gross_sales')
        .eq('business_date', businessDate)
        .eq('report_type', reportType)
        .maybeSingle();

      if (existingBatch && conflictMode === 'smart') {
        const { data: storedExec } = await db
          .from('sales_executive_summaries')
          .select('successful_bills_count, cancelled_bills_count, net_sales, grand_total')
          .eq('business_date', businessDate)
          .maybeSingle();

        const execOverlap = classifyExecutiveSummaryOverlap(
          businessDate,
          data?.[0] || {},
          existingBatch,
          storedExec
        );

        if (execOverlap.diffDates.length === 0) {
          return NextResponse.json({
            success: true,
            skippedAll: true,
            upToDate: true,
            hasDiffs: false,
            reportType,
            businessDate,
            importedDates: [],
            skippedDates: execOverlap.preservedDates,
            preservedDates: execOverlap.preservedDates,
            diffDates: [],
            recordCount: 0,
            totalNetSales: 0,
            totalGrossSales: 0,
            message: `Executive Summary for ${businessDate} is already up to date.`,
          });
        }

        return NextResponse.json({
          success: true,
          skippedAll: false,
          upToDate: false,
          hasDiffs: true,
          reportType,
          businessDate,
          importedDates: [],
          skippedDates: [],
          preservedDates: [],
          diffDates: execOverlap.diffDates,
          recordCount: 0,
          totalNetSales: 0,
          totalGrossSales: 0,
          message: `Executive Summary for ${businessDate} differs from saved data.`,
        });
      }

      if (existingBatch && conflictMode !== 'overwrite') {
        return NextResponse.json(
          {
            isDuplicate: true,
            isMultiDayConflict: false,
            reportType,
            totalDates: 1,
            existingDates: [businessDate],
            missingDates: [],
            message: `A ${reportType} report for ${businessDate} was already imported (${existingBatch.file_name} on ${new Date(
              existingBatch.created_at
            ).toLocaleDateString()}). Set overwrite=true to replace it.`,
            existingBatch,
          },
          { status: 409 }
        );
      }

      if (existingBatch && conflictMode === 'overwrite') {
        // Delete old batch (cascades to executive summaries)
        await db.from('sales_import_batches').delete().eq('id', existingBatch.id);
      }
    }

    // 3. Create new batch record
    const { data: newBatch, error: batchErr } = await db
      .from('sales_import_batches')
      .insert({
        report_type: reportType,
        business_date: businessDate,
        file_name: file.name,
        file_checksum: fileChecksum,
        record_count: recordCount,
        total_net_sales: totalNetSales,
        total_gross_sales: totalGrossSales,
        raw_metadata: metadata,
        imported_by: callerAuth?.user?.id || user?.id || null,
      })
      .select()
      .single();

    if (batchErr) {
      return NextResponse.json({ error: `Failed to create batch: ${batchErr.message}` }, { status: 500 });
    }

    // 4. Ingest parsed data based on report type
    if (reportType === 'EXECUTIVE_SUMMARY') {
      const exec = data[0];
      const { error: execErr } = await db.from('sales_executive_summaries').insert({
        batch_id: newBatch.id,
        business_date: businessDate,
        successful_bills_count: exec.successful_bills_count,
        invoice_range: exec.invoice_range,
        sub_total: exec.sub_total,
        discount: exec.discount,
        delivery_charges: exec.delivery_charges,
        container_charges: exec.container_charges,
        service_charges: exec.service_charges,
        cgst: exec.cgst,
        sgst: exec.sgst,
        total_tax: exec.total_tax,
        round_off: exec.round_off,
        waived_off: exec.waived_off,
        grand_total: exec.grand_total,
        net_sales: exec.net_sales,
        cancelled_bills_count: exec.cancelled_bills_count,
        cancelled_amount: exec.cancelled_amount,
        order_type_breakdown: exec.order_type_breakdown,
        payment_mode_breakdown: exec.payment_mode_breakdown,
        raw_metadata: metadata,
      });
      if (execErr) {
        await db.from('sales_import_batches').delete().eq('id', newBatch.id);
        throw new Error(`Failed to insert executive summary: ${execErr.message}`);
      }
    } else if (reportType === 'MENU_MASTER') {
      // Fetch existing items to preserve human-customized Hindi names and selling prices
      const names = data.map((d: any) => d.name).filter(Boolean);
      const { data: existingMenuItems } = await db
        .from('pos_menu_items')
        .select('name, name_hi, name_hi_is_custom, price')
        .in('name', names);

      const existingMap = new Map((existingMenuItems || []).map((m: any) => [m.name, m]));

      const enrichedMenuItems = data.map((item: any) => {
        const existing = existingMap.get(item.name);
        // Selling price protection: existing / manually maintained prices must never be overwritten
        const finalPrice = (existing?.price != null && Number(existing.price) > 0)
          ? Number(existing.price)
          : (item.price != null ? Number(item.price) : 0);

        if (existing?.name_hi && existing?.name_hi_is_custom) {
          return {
            ...item,
            price: finalPrice,
            name_hi: existing.name_hi,
            name_hi_is_custom: true,
            needs_setup: false,
          };
        }
        const hindi = existing?.name_hi || suggestHindiName(item.name, 'menu_item').suggestion;
        return {
          ...item,
          price: finalPrice,
          name_hi: hindi,
          name_hi_is_custom: false,
          needs_setup: !item.category || item.category === 'Uncategorized',
        };
      });

      // Upsert menu items on conflict (name)
      for (let i = 0; i < enrichedMenuItems.length; i += 100) {
        const chunk = enrichedMenuItems.slice(i, i + 100);
        const { error: menuErr } = await db.from('pos_menu_items').upsert(chunk, {
          onConflict: 'name',
        });
        if (menuErr) {
          throw new Error(`Failed to upsert menu items: ${menuErr.message}`);
        }
      }
    }

    // 5. Log audit action
    try {
      await db.from('audit_logs').insert({
        user_id: callerAuth?.user?.id || user?.id || null,
        action: 'CREATE',
        entity_type: 'Sales Import',
        entity_id: newBatch.id,
        details: {
          report_type: reportType,
          business_date: businessDate,
          file_name: file.name,
          record_count: recordCount,
          total_net_sales: totalNetSales,
        },
      });
    } catch {
      // Ignore audit log failure
    }

    return NextResponse.json({
      success: true,
      reportType,
      businessDate,
      recordCount,
      totalNetSales,
      totalGrossSales,
      batch: newBatch,
      message: `Successfully imported ${recordCount} records from ${file.name} for ${businessDate}.`,
    });
  } catch (err: any) {
    console.error('Import error:', err);
    return NextResponse.json({ error: err.message || 'Internal import error' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    const supabase = await createServerSupabaseClient();
    const searchParams = request.nextUrl.searchParams;
    const month = searchParams.get('month');

    let query = supabase.from('sales_import_batches').select('*');

    if (month && /^\d{4}-\d{2}$/.test(month)) {
      const [yearStr, monthStr] = month.split('-');
      const y = parseInt(yearStr, 10);
      const m = parseInt(monthStr, 10);
      const startDate = `${yearStr}-${monthStr}-01`;
      const lastDay = new Date(y, m, 0).getDate();
      const endDate = `${yearStr}-${monthStr}-${String(lastDay).padStart(2, '0')}`;
      query = query
        .gte('business_date', startDate)
        .lte('business_date', endDate)
        .order('business_date', { ascending: false });
    } else {
      const limit = parseInt(searchParams.get('limit') || '50', 10);
      query = query.order('created_at', { ascending: false }).limit(limit);
    }

    const { data: batches, error } = await query;

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ batches: batches || [] });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to fetch import history' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const supabase = await createServerSupabaseClient();
    const searchParams = request.nextUrl.searchParams;
    let batchId = searchParams.get('batch_id');

    if (!batchId) {
      try {
        const body = await request.json();
        batchId = body.batchId || body.batch_id;
      } catch (_) {}
    }

    if (!batchId) {
      return NextResponse.json({ error: 'Missing batch_id parameter.' }, { status: 400 });
    }

    // Retry before looking up a possibly deleted batch. The transaction ledger
    // can return the original result even after the first response was lost.
    if (request.headers.get('X-Report-Type') === 'ORDERS_MASTER') {
      const requestId = request.headers.get('Idempotency-Key');
      const date = request.headers.get('X-Business-Date');
      if (!requestId || !/^[0-9a-f-]{36}$/i.test(requestId) || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return NextResponse.json({code: 'INVALID_REQUEST'}, {status: 400});
      }
      const {data: result, error} = await supabase.rpc('marketing_orders_import', {p_request: requestId, p_data: {
        action: 'DELETE', batch_id: batchId, business_date: date,
        expected_revision: Number(request.headers.get('X-Expected-Revision') || '-1'),
      }});
      return error ? marketingError(error) : NextResponse.json(result, {status: result?.code ? 409 : 200});
    }

    // Fetch batch details first
    const { data: batch, error: fetchErr } = await supabase
      .from('sales_import_batches')
      .select('id, file_name, report_type, business_date, total_net_sales, record_count, revision')
      .eq('id', batchId)
      .maybeSingle();

    if (fetchErr || !batch) {
      return NextResponse.json({ error: 'Import batch not found.' }, { status: 404 });
    }

    if (batch.report_type === 'ORDERS_MASTER') {
      const requestId = request.headers.get('Idempotency-Key');
      if (!requestId || !/^[0-9a-f-]{36}$/i.test(requestId)) return NextResponse.json({code: 'INVALID_REQUEST'}, {status: 400});
      const {data: result, error} = await supabase.rpc('marketing_orders_import', {p_request: requestId, p_data: {
        action: 'DELETE', batch_id: batchId, business_date: batch.business_date,
        expected_revision: Number(request.headers.get('X-Expected-Revision') || '-1'),
      }});
      return error ? marketingError(error) : NextResponse.json(result, {status: result?.code ? 409 : 200});
    }

    // Delete child records explicitly for safety, then delete parent batch
    await supabase.from('sales_orders').delete().eq('batch_id', batchId);
    await supabase.from('sales_hourly_items').delete().eq('batch_id', batchId);
    await supabase.from('sales_executive_summaries').delete().eq('batch_id', batchId);
    await supabase.from('sales_order_items').delete().eq('batch_id', batchId);
    await supabase.from('sales_kot_items').delete().eq('batch_id', batchId);

    const { error: delErr } = await supabase
      .from('sales_import_batches')
      .delete()
      .eq('id', batchId);

    if (delErr) {
      return NextResponse.json({ error: `Failed to delete batch: ${delErr.message}` }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: `Successfully deleted ${batch.report_type} import for ${batch.business_date} (${batch.file_name}).`,
      deletedBatch: batch,
    });
  } catch (err: any) {
    console.error('Error deleting import batch:', err);
    return NextResponse.json({ error: err.message || 'Internal error deleting import batch.' }, { status: 500 });
  }
}

