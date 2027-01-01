import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { hasPermission } from '@/lib/rbac';
import { parsePaytmBuffer, findUniqueExactBillMatch, type CandidateSalesOrder } from '@/lib/paytm/parser';

interface PosMasterRow {
  pos_id: string;
  default_channel: string;
  auto_classify_purpose: string | null;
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

export async function POST(request: NextRequest) {
  try {
    const callerAuth = await resolveFinanceCallerAuth(request);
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

    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    if (!file) {
      return NextResponse.json({ error: 'No file uploaded.' }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    let parsed;
    try {
      parsed = parsePaytmBuffer(buffer, file.name);
    } catch (err: any) {
      return NextResponse.json({ error: err?.message || 'Failed to parse Paytm CSV.' }, { status: 400 });
    }

    if (parsed.transactions.length === 0) {
      return NextResponse.json({
        success: true,
        reportType: 'PAYTM_TRANSACTIONS',
        fileName: file.name,
        importedCount: 0,
        insertedCount: 0,
        updatedCount: 0,
        settlementsUpserted: 0,
        autoAdvancesCreated: 0,
        autoBillMatches: 0,
        unresolvedCount: 0,
        skippedCount: parsed.skippedCount,
        skippedByStatus: parsed.skippedByStatus,
        businessDates: [],
        message: `No SUCCESS transactions found in ${file.name} (${parsed.skippedCount} skipped).`,
      });
    }

    const db = createAdminClient();

    // 1. Load configurable POS ID routing master
    const { data: posMasterRows, error: posErr } = await db
      .from('paytm_pos_master')
      .select('pos_id, default_channel, auto_classify_purpose')
      .eq('is_active', true);
    if (posErr) throw new Error(posErr.message);
    const posMap = new Map<string, PosMasterRow>(
      (posMasterRows || []).map((r: any) => [String(r.pos_id), r])
    );

    // 2. Resolve original_business_date for REFUND / REVERSAL rows
    const refIds = Array.from(
      new Set(
        parsed.transactions
          .filter((t) => t.transaction_type !== 'ACQUIRING' && t.reference_transaction_id)
          .map((t) => String(t.reference_transaction_id))
      )
    );
    const refDateMap = new Map<string, string>();
    for (const t of parsed.transactions) {
      if (t.transaction_type === 'ACQUIRING') {
        refDateMap.set(t.transaction_id, t.business_date);
      }
    }
    if (refIds.length > 0) {
      for (let i = 0; i < refIds.length; i += 200) {
        const { data: origRows } = await db
          .from('paytm_transactions')
          .select('transaction_id, business_date')
          .eq('transaction_type', 'ACQUIRING')
          .in('transaction_id', refIds.slice(i, i + 200));
        for (const r of origRows || []) {
          refDateMap.set(String(r.transaction_id), String(r.business_date));
        }
      }
    }

    // 3. Identify already-existing transactions so we NEVER overwrite manual allocations
    const allTxnIds = Array.from(new Set(parsed.transactions.map((t) => t.transaction_id)));
    const existingByKey = new Map<
      string,
      { id: string; allocation_status: string; unallocated_amount: number }
    >();
    for (let i = 0; i < allTxnIds.length; i += 200) {
      const { data: exRows } = await db
        .from('paytm_transactions')
        .select('id, transaction_id, transaction_type, allocation_status, unallocated_amount')
        .in('transaction_id', allTxnIds.slice(i, i + 200));
      for (const r of exRows || []) {
        existingByKey.set(`${r.transaction_id}::${r.transaction_type}`, {
          id: r.id,
          allocation_status: r.allocation_status,
          unallocated_amount: Number(r.unallocated_amount) || 0,
        });
      }
    }

    // 4. Upsert paytm_transactions on (transaction_id, transaction_type)
    const upsertRows = parsed.transactions.map((t) => {
      const posInfo = posMap.get(t.pos_id);
      const channelBucket = posInfo?.default_channel || 'other';
      const key = `${t.transaction_id}::${t.transaction_type}`;
      const existing = existingByKey.get(key);
      const originalBusinessDate =
        t.transaction_type !== 'ACQUIRING' && t.reference_transaction_id
          ? refDateMap.get(t.reference_transaction_id) || null
          : null;

      const baseRow: Record<string, any> = {
        transaction_id: t.transaction_id,
        transaction_type: t.transaction_type,
        order_id: t.order_id,
        reference_transaction_id: t.reference_transaction_id,
        transaction_at: t.transaction_at,
        business_date: t.business_date,
        original_business_date: originalBusinessDate,
        status: t.status,
        pos_id: t.pos_id,
        channel_bucket: channelBucket,
        request_type: t.request_type,
        payment_mode: t.payment_mode,
        mode_group: t.mode_group,
        card_scheme: t.card_scheme,
        issuing_bank: t.issuing_bank,
        bank_gateway: t.bank_gateway,
        card_last4: t.card_last4,
        auth_code: t.auth_code,
        rrn: t.rrn,
        customer_vpa: t.customer_vpa,
        fee_factor: t.fee_factor,
        additional_comments: t.additional_comments,
        amount: t.amount,
        commission: t.commission,
        gst_on_fee: t.gst_on_fee,
        expected_net_amount: t.expected_net_amount,
        file_name: file.name,
        imported_by: callerAuth.user.id,
        updated_at: new Date().toISOString(),
      };

      // Only initialize allocation status on BRAND NEW rows; preserve existing allocations on re-import!
      if (!existing) {
        baseRow.allocation_status = 'unresolved';
        baseRow.unallocated_amount = Math.abs(t.amount);
        baseRow.settled_amount = 0;
        baseRow.settled_at = null;
        baseRow.is_settled = false;
      }

      return baseRow;
    });

    const upsertedIdByKey = new Map<string, string>();
    let insertedCount = 0;
    let updatedCount = 0;

    for (const row of upsertRows) {
      const k = `${row.transaction_id}::${row.transaction_type}`;
      if (existingByKey.has(k)) updatedCount += 1;
      else insertedCount += 1;
    }

    for (let i = 0; i < upsertRows.length; i += 200) {
      const chunk = upsertRows.slice(i, i + 200);
      // Separate new vs existing so we never accidentally overwrite allocation_status or settled_* columns
      const newChunk = chunk.filter(
        (r) => !existingByKey.has(`${r.transaction_id}::${r.transaction_type}`)
      );
      const exChunk = chunk.filter((r) =>
        existingByKey.has(`${r.transaction_id}::${r.transaction_type}`)
      );

      if (newChunk.length > 0) {
        const { data: insData, error: insErr } = await db
          .from('paytm_transactions')
          .upsert(newChunk, { onConflict: 'transaction_id,transaction_type' })
          .select('id, transaction_id, transaction_type');
        if (insErr) throw new Error(`Failed inserting Paytm rows: ${insErr.message}`);
        for (const r of insData || []) {
          upsertedIdByKey.set(`${r.transaction_id}::${r.transaction_type}`, r.id);
        }
      }

      if (exChunk.length > 0) {
        const { data: updData, error: updErr } = await db
          .from('paytm_transactions')
          .upsert(exChunk, { onConflict: 'transaction_id,transaction_type' })
          .select('id, transaction_id, transaction_type');
        if (updErr) throw new Error(`Failed refreshing Paytm rows: ${updErr.message}`);
        for (const r of updData || []) {
          upsertedIdByKey.set(`${r.transaction_id}::${r.transaction_type}`, r.id);
        }
      }
    }

    // 5. Idempotently upsert settlement entries into paytm_settlement_entries
    const settlementRows: any[] = [];
    const affectedSettlementTxnIds = new Set<string>();

    for (const t of parsed.transactions) {
      const key = `${t.transaction_id}::${t.transaction_type}`;
      const uuid = upsertedIdByKey.get(key) || existingByKey.get(key)?.id;
      if (!uuid) continue;

      if (t.settlementEntry) {
        settlementRows.push({
          paytm_transaction_id: uuid,
          payout_id: t.settlementEntry.payout_id,
          utr_no: t.settlementEntry.utr_no,
          payout_date: t.settlementEntry.payout_date,
          settled_at: t.settlementEntry.settled_at,
          settled_amount: t.settlementEntry.settled_amount,
          updated_at: new Date().toISOString(),
        });
        affectedSettlementTxnIds.add(uuid);
      }
    }

    let settlementsUpserted = 0;
    for (let i = 0; i < settlementRows.length; i += 200) {
      const chunk = settlementRows.slice(i, i + 200);
      const { error: seErr } = await db
        .from('paytm_settlement_entries')
        .upsert(chunk, { onConflict: 'paytm_transaction_id,payout_id,utr_no' });
      if (seErr) throw new Error(`Failed upserting Paytm settlements: ${seErr.message}`);
      settlementsUpserted += chunk.length;
    }

    if (affectedSettlementTxnIds.size > 0) {
      const { error: syncErr } = await db.rpc('fn_sync_paytm_settlement_summary', {
        p_paytm_txn_ids: Array.from(affectedSettlementTxnIds),
      });
      if (syncErr) throw new Error(`Failed syncing settlement summaries: ${syncErr.message}`);
    }

    // 6. Auto-allocate ONLY brand-new unresolved transactions (never touches existing manual allocations)
    const brandNewTxns = parsed.transactions.filter(
      (t) => !existingByKey.has(`${t.transaction_id}::${t.transaction_type}`)
    );

    const salesOrdersByDate = new Map<string, CandidateSalesOrder[]>();
    if (brandNewTxns.length > 0 && parsed.businessDates.length > 0) {
      const dayOrders = await fetchAllPaginated<CandidateSalesOrder & { business_date: string }>(
        (from, to) =>
          db
            .from('sales_orders')
            .select('id, business_date, invoice_no, grand_total, order_timestamp, status')
            .in('business_date', parsed.businessDates)
            .eq('status', 'Success')
            .order('id', { ascending: true })
            .range(from, to)
      );
      for (const o of dayOrders) {
        const list = salesOrdersByDate.get(o.business_date) || [];
        list.push(o);
        salesOrdersByDate.set(o.business_date, list);
      }
    }

    let autoAdvancesCreated = 0;
    let autoBillMatches = 0;
    let unresolvedCount = 0;

    for (const t of brandNewTxns) {
      const key = `${t.transaction_id}::${t.transaction_type}`;
      const txnUuid = upsertedIdByKey.get(key);
      if (!txnUuid) continue;

      const posInfo = posMap.get(t.pos_id);

      // Rule 1: Configurable auto_classify_purpose === 'booking_advance' (POS_ID = 'Advance')
      if (t.transaction_type === 'ACQUIRING' && posInfo?.auto_classify_purpose === 'booking_advance') {
        const { data: adv, error: advErr } = await db
          .from('booking_advances')
          .upsert(
            {
              customer_id: null,
              booking_id: null,
              booking_group_id: null,
              received_date: t.business_date,
              event_date: null,
              guest_name: null,
              guest_phone: null,
              payer_vpa: t.customer_vpa,
              amount: Math.abs(t.amount),
              payment_mode: t.mode_group === 'Card' ? 'Card' : 'UPI',
              paytm_transaction_id: txnUuid,
              assignment_status: 'unassigned',
              lifecycle_status: 'held',
              created_by: callerAuth.user.id,
            },
            { onConflict: 'paytm_transaction_id' }
          )
          .select('id')
          .single();

        if (!advErr && adv?.id) {
          await db.rpc('fn_replace_paytm_allocations_atomic', {
            p_paytm_txn_id: txnUuid,
            p_allocations: [
              {
                amount: Math.abs(t.amount),
                allocation_type: 'booking_advance',
                booking_advance_id: adv.id,
                match_source: 'auto_pos_rule',
              },
            ],
            p_user_id: callerAuth.user.id,
          });
          autoAdvancesCreated += 1;
          continue;
        }
      }

      // Rule 2: Exact 1-to-1 Bill Match (±₹1, ±45 min) for ACQUIRING transactions only
      if (t.transaction_type === 'ACQUIRING') {
        const dayOrders = salesOrdersByDate.get(t.business_date) || [];
        const match = findUniqueExactBillMatch(t, dayOrders);
        if (match) {
          await db.rpc('fn_replace_paytm_allocations_atomic', {
            p_paytm_txn_id: txnUuid,
            p_allocations: [
              {
                amount: Math.abs(t.amount),
                allocation_type: 'bill_payment',
                sales_order_id: match.id,
                invoice_no: match.invoice_no,
                match_source: 'auto_bill_match',
              },
            ],
            p_user_id: callerAuth.user.id,
          });
          autoBillMatches += 1;
          continue;
        }
      }

      // Rule 3: Everything else stays explicitly unresolved
      unresolvedCount += 1;
    }

    try {
      await db.from('audit_logs').insert({
        user_id: callerAuth.user.id,
        action: 'CREATE',
        entity_type: 'Paytm Import',
        entity_id: null,
        new_values: {
          file_name: file.name,
          total_rows: parsed.totalRows,
          inserted_count: insertedCount,
          updated_count: updatedCount,
          settlements_upserted: settlementsUpserted,
          auto_advances_created: autoAdvancesCreated,
          auto_bill_matches: autoBillMatches,
          unresolved_count: unresolvedCount,
          skipped_count: parsed.skippedCount,
          business_dates: parsed.businessDates,
        },
      });
    } catch {}

    return NextResponse.json({
      success: true,
      reportType: 'PAYTM_TRANSACTIONS',
      fileName: file.name,
      businessDates: parsed.businessDates,
      importedCount: parsed.importedCount,
      insertedCount,
      updatedCount,
      settlementsUpserted,
      autoAdvancesCreated,
      autoBillMatches,
      unresolvedCount,
      skippedCount: parsed.skippedCount,
      skippedByStatus: parsed.skippedByStatus,
      message: `Imported ${parsed.importedCount} Paytm transactions (${insertedCount} new, ${updatedCount} refreshed, ${autoBillMatches} bill-matched, ${autoAdvancesCreated} advances, ${unresolvedCount} unresolved).`,
    });
  } catch (err: any) {
    console.error('Paytm import error:', err);
    return NextResponse.json({ error: err?.message || 'Paytm import failed.' }, { status: 500 });
  }
}
