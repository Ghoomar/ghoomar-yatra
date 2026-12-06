import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { resolveFinanceCallerAuth } from '@/lib/auth/finance-auth';
import { runAutoGradingForDate } from '@/lib/forecasting/auto-grade';
import { hasPermission } from '@/lib/rbac';
import { getOrderBusinessUnit } from '@/lib/sales/business-units';
import { loadCanonicalMenuLookup, resolveCanonicalMenuItem } from '@/lib/sales/canonical-menu';
import { getCategoryColor } from '@/lib/constants/category-colors';
import { isValidIndianPhone, normalizeIndianPhone } from '@/lib/validation/phone';

const ALLOWED_BILL_STATUSES = new Set(['Success', 'Complimentary', 'Cancelled']);

function sanitizeNullableString(val: unknown): string | null | undefined {
  if (val === undefined) return undefined;
  if (val === null) return null;
  const trimmed = String(val).trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await resolveFinanceCallerAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized. Please log in.' }, { status: 401 });
    }

    const canView =
      auth.isAdmin ||
      hasPermission(auth.roleName, auth.permissionCodes, 'finance.sales') ||
      hasPermission(auth.roleName, auth.permissionCodes, 'reports.view');

    if (!canView) {
      return NextResponse.json(
        { error: 'Forbidden: Insufficient permissions to view bill details.' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
      return NextResponse.json({ error: 'Invalid bill ID.' }, { status: 400 });
    }

    const admin = createAdminClient();
    const { data: order, error: orderErr } = await admin
      .from('sales_orders')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (orderErr) {
      return NextResponse.json({ error: orderErr.message }, { status: 500 });
    }
    if (!order) {
      return NextResponse.json({ error: 'Sales order not found.' }, { status: 404 });
    }

    const kotIds = String(order.kot_numbers || '')
      .split(',')
      .map((s: string) => s.trim())
      .filter(Boolean);

    const [
      { data: rawItems },
      { data: rawKots },
      { data: printRows },
      { data: auditRows },
      { data: dueRows },
      { data: compRows },
      { data: discRows },
      { data: manualEdit },
      canonicalLookup,
      { data: parentCats },
    ] = await Promise.all([
      admin
        .from('sales_order_items')
        .select('*')
        .eq('business_date', order.business_date)
        .eq('invoice_no', order.invoice_no)
        .order('id', { ascending: true }),
      admin
        .from('sales_kot_items')
        .select('*')
        .eq('business_date', order.business_date),
      admin
        .from('sales_order_print_counts')
        .select('*')
        .eq('business_date', order.business_date)
        .or(`sales_order_id.eq.${id},invoice_no.eq.${order.invoice_no}`),
      admin
        .from('sales_order_item_audits')
        .select('*')
        .eq('business_date', order.business_date)
        .or(`sales_order_id.eq.${id},invoice_no.eq.${order.invoice_no}`)
        .order('item_modified_at', { ascending: true }),
      admin
        .from('sales_due_payments')
        .select('*')
        .eq('business_date', order.business_date)
        .or(`sales_order_id.eq.${id},invoice_no.eq.${order.invoice_no}`),
      admin
        .from('sales_complimentary_orders')
        .select('*')
        .eq('business_date', order.business_date)
        .or(`sales_order_id.eq.${id},order_no.eq.${order.invoice_no}`),
      admin
        .from('sales_discounted_orders')
        .select('*')
        .eq('business_date', order.business_date)
        .or(`sales_order_id.eq.${id},order_no.eq.${order.invoice_no}`),
      admin
        .from('sales_bill_manual_edits')
        .select('*')
        .eq('sales_order_id', id)
        .eq('is_active', true)
        .maybeSingle(),
      loadCanonicalMenuLookup(admin),
      admin.from('pos_parent_categories').select('name, color'),
    ]);

    const colorOverrides: Record<string, string> = {};
    for (const p of parentCats || []) {
      if (p.name && p.color) {
        colorOverrides[String(p.name).trim().toLowerCase()] = p.color;
      }
    }

    const items = (rawItems || []).map((it: any) => {
      const canonical = resolveCanonicalMenuItem(it.item_name, canonicalLookup);
      const parentCategory = canonical?.parent_category || it.parent_category || 'Uncategorized';
      const category = canonical?.category || it.category || 'General';
      return {
        ...it,
        parent_category: parentCategory,
        category,
        canonical_name: canonical?.name || it.item_name,
        canonical_name_hi: canonical?.name_hi ?? null,
        raw_pos_name: it.item_name,
        parent_category_color: getCategoryColor(parentCategory, colorOverrides),
      };
    });

    const kotIdSet = new Set(kotIds);
    const matchingKots = (rawKots || [])
      .filter(
        (k: any) =>
          k.sales_order_id === id || (k.kot_id && kotIdSet.has(String(k.kot_id).trim()))
      )
      .sort((a: any, b: any) => {
        const t = String(a.punch_time).localeCompare(String(b.punch_time));
        if (t !== 0) return t;
        const kid = String(a.kot_id).localeCompare(String(b.kot_id));
        if (kid !== 0) return kid;
        return Number(a.line_index ?? 0) - Number(b.line_index ?? 0);
      });

    const kotItems = matchingKots.map((k: any) => {
      const canonical = resolveCanonicalMenuItem(k.item_name, canonicalLookup);
      return {
        id: k.id,
        kot_id: String(k.kot_id),
        item_name: k.item_name,
        canonical_name: canonical?.name || k.item_name,
        canonical_name_hi: canonical?.name_hi ?? null,
        qty: Number(k.qty || 0),
        price: Number(k.price || 0),
        item_status: k.item_status === 'Cancelled' ? ('Cancelled' as const) : ('Success' as const),
        punch_time: k.punch_time,
        prepared_time: k.prepared_time || null,
        prep_time_mins:
          k.prep_time_mins !== null && k.prep_time_mins !== undefined
            ? Number(k.prep_time_mins)
            : null,
        server_name: k.server_name || null,
        table_no: k.table_no || null,
        line_index: Number(k.line_index ?? 0),
      };
    });

    const kotGroupMap = new Map<
      string,
      { kot_id: string; first_punch_at: string; item_count: number; cancelled_count: number }
    >();
    let firstKotPunch: string | null = null;

    for (const k of kotItems) {
      if (!firstKotPunch || new Date(k.punch_time).getTime() < new Date(firstKotPunch).getTime()) {
        firstKotPunch = k.punch_time;
      }
      const existingGroup = kotGroupMap.get(k.kot_id) || {
        kot_id: k.kot_id,
        first_punch_at: k.punch_time,
        item_count: 0,
        cancelled_count: 0,
      };
      if (new Date(k.punch_time).getTime() < new Date(existingGroup.first_punch_at).getTime()) {
        existingGroup.first_punch_at = k.punch_time;
      }
      existingGroup.item_count += 1;
      if (k.item_status === 'Cancelled') {
        existingGroup.cancelled_count += 1;
      }
      kotGroupMap.set(k.kot_id, existingGroup);
    }

    const hasKot = kotItems.length > 0;
    const billSettledAt = order.order_timestamp;
    let turnaroundMins: number | null = null;
    if (hasKot && firstKotPunch && billSettledAt) {
      const diffMins =
        (new Date(billSettledAt).getTime() - new Date(firstKotPunch).getTime()) / 60000;
      if (Number.isFinite(diffMins) && diffMins >= 0) {
        turnaroundMins = Math.round(diffMins * 10) / 10;
      }
    }

    const printRow = (printRows || [])[0] || null;
    const dueRow = (dueRows || [])[0] || null;
    const compRow = (compRows || [])[0] || null;
    const discRow = (discRows || [])[0] || null;

    return NextResponse.json({
      success: true,
      order: {
        ...order,
        business_unit: getOrderBusinessUnit(order),
      },
      items,
      kot_items: kotItems,
      timeline: {
        has_kot: hasKot,
        order_placed_at: firstKotPunch || billSettledAt || null,
        order_placed_source: hasKot && firstKotPunch ? 'first_kot_punch' : 'bill_timestamp',
        bill_settled_at: billSettledAt,
        turnaround_mins: turnaroundMins,
        kots: Array.from(kotGroupMap.values()).sort((a, b) =>
          String(a.first_punch_at).localeCompare(String(b.first_punch_at))
        ),
      },
      print_count: printRow
        ? {
            print_count: Number(printRow.print_count || 0),
            print_timings: Array.isArray(printRow.print_timings) ? printRow.print_timings : [],
            has_timing_burst: Boolean(printRow.has_timing_burst),
          }
        : null,
      item_audits: (auditRows || []).map((a: any) => ({
        id: a.id,
        item_name: a.item_name,
        item_modified_at: a.item_modified_at,
        by_user: a.by_user || null,
        old_value: a.old_value ?? '',
        new_value: a.new_value ?? '',
        item_status: a.item_status,
        when_modified: a.when_modified,
        reason: a.reason || null,
        delay_after_print_mins:
          a.delay_after_print_mins !== null && a.delay_after_print_mins !== undefined
            ? Number(a.delay_after_print_mins)
            : null,
      })),
      due_payment: dueRow
        ? {
            total_amount: Number(dueRow.total_amount || 0),
            received_amount: Number(dueRow.received_amount || 0),
            remaining_amount: Number(dueRow.remaining_amount || 0),
            settled_by: dueRow.settled_by || null,
          }
        : null,
      complimentary_order: compRow
        ? {
            order_no: compRow.order_no,
            reason: compRow.reason || null,
            remark: compRow.remark || null,
            grand_total: Number(compRow.grand_total || 0),
          }
        : null,
      discounted_order: discRow
        ? {
            order_no: discRow.order_no,
            biller_name: discRow.biller_name || null,
            coupon: discRow.coupon || null,
            discount_name: discRow.discount_name || null,
            reason: discRow.reason || null,
            discount_amount: Number(discRow.discount_amount || 0),
          }
        : null,
      manual_edit: manualEdit || null,
    });
  } catch (err: any) {
    console.error('GET /api/finance/sales/bills/[id] error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to fetch bill detail.' },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await resolveFinanceCallerAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized. Please log in.' }, { status: 401 });
    }
    if (!auth.isAdmin && auth.roleName !== 'Admin') {
      return NextResponse.json(
        { error: 'Forbidden: Only Admin users can manually edit POS bills.' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
      return NextResponse.json({ error: 'Invalid bill ID.' }, { status: 400 });
    }

    const body = await request.json();
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 3) {
      return NextResponse.json(
        { error: 'Audit reason (at least 3 characters) is required.' },
        { status: 400 }
      );
    }

    if (body.covers_pax !== undefined && body.covers_pax !== null) {
      const paxNum = Number(body.covers_pax);
      if (!Number.isInteger(paxNum) || paxNum < 0 || paxNum > 2000) {
        return NextResponse.json(
          { error: 'covers_pax must be a whole number between 0 and 2000.' },
          { status: 400 }
        );
      }
    }

    if (body.status !== undefined && body.status !== null) {
      if (!ALLOWED_BILL_STATUSES.has(String(body.status))) {
        return NextResponse.json(
          { error: 'status must be Success, Complimentary, or Cancelled.' },
          { status: 400 }
        );
      }
    }

    const admin = createAdminClient();

    const [{ data: existingOrder, error: orderErr }, { data: existingEdit }] = await Promise.all([
      admin.from('sales_orders').select('*').eq('id', id).maybeSingle(),
      admin
        .from('sales_bill_manual_edits')
        .select('*')
        .eq('sales_order_id', id)
        .eq('is_active', true)
        .maybeSingle(),
    ]);

    if (orderErr) {
      return NextResponse.json({ error: orderErr.message }, { status: 500 });
    }
    if (!existingOrder) {
      return NextResponse.json({ error: 'Sales order not found.' }, { status: 404 });
    }

    const originalSnapshot =
      (existingEdit?.original_snapshot_json as Record<string, any> | null) || {
        covers_pax: existingOrder.covers_pax,
        order_type: existingOrder.order_type,
        area: existingOrder.area,
        payment_type: existingOrder.payment_type,
        customer_name: existingOrder.customer_name,
        customer_phone: existingOrder.customer_phone,
        status: existingOrder.status,
      };

    const nextCoversPax =
      body.covers_pax !== undefined && body.covers_pax !== null
        ? Number(body.covers_pax)
        : existingOrder.covers_pax;
    const nextOrderType =
      body.order_type !== undefined ? sanitizeNullableString(body.order_type) : existingOrder.order_type;
    const nextArea =
      body.area !== undefined ? sanitizeNullableString(body.area) : existingOrder.area;
    const nextPaymentType =
      body.payment_type !== undefined
        ? sanitizeNullableString(body.payment_type)
        : existingOrder.payment_type;
    const nextCustomerName =
      body.customer_name !== undefined
        ? sanitizeNullableString(body.customer_name)
        : existingOrder.customer_name;
    const rawCustomerPhone =
      body.customer_phone !== undefined
        ? sanitizeNullableString(body.customer_phone)
        : existingOrder.customer_phone;
    if (body.customer_phone !== undefined && rawCustomerPhone) {
      if (!isValidIndianPhone(rawCustomerPhone, { required: false })) {
        return NextResponse.json(
          { error: 'Please enter a valid 10-digit mobile number.' },
          { status: 400 }
        );
      }
    }
    const nextCustomerPhone =
      body.customer_phone !== undefined
        ? (rawCustomerPhone ? normalizeIndianPhone(rawCustomerPhone) : null)
        : existingOrder.customer_phone;
    const nextStatus =
      body.status !== undefined && body.status !== null
        ? String(body.status)
        : existingOrder.status;
    const nextNotes = sanitizeNullableString(body.notes) ?? null;

    const overridePayload = {
      sales_order_id: id,
      business_date: existingOrder.business_date,
      invoice_no: existingOrder.invoice_no,
      override_covers_pax:
        nextCoversPax !== originalSnapshot.covers_pax ? nextCoversPax : null,
      override_order_type:
        (nextOrderType ?? null) !== (originalSnapshot.order_type ?? null) ? nextOrderType : null,
      override_area:
        (nextArea ?? null) !== (originalSnapshot.area ?? null) ? nextArea : null,
      override_payment_type:
        (nextPaymentType ?? null) !== (originalSnapshot.payment_type ?? null)
          ? nextPaymentType
          : null,
      override_customer_name:
        (nextCustomerName ?? null) !== (originalSnapshot.customer_name ?? null)
          ? nextCustomerName
          : null,
      override_customer_phone:
        (nextCustomerPhone ?? null) !== (originalSnapshot.customer_phone ?? null)
          ? nextCustomerPhone
          : null,
      override_status:
        nextStatus !== originalSnapshot.status ? nextStatus : null,
      override_notes: nextNotes,
      original_snapshot_json: originalSnapshot,
      reason,
      edited_by: auth.user.id,
      edited_at: new Date().toISOString(),
      is_active: true,
      reverted_at: null,
      reverted_by: null,
      updated_at: new Date().toISOString(),
    };

    const hasAnyOverride =
      overridePayload.override_covers_pax !== null ||
      overridePayload.override_order_type !== null ||
      overridePayload.override_area !== null ||
      overridePayload.override_payment_type !== null ||
      overridePayload.override_customer_name !== null ||
      overridePayload.override_customer_phone !== null ||
      overridePayload.override_status !== null;

    if (!hasAnyOverride && !existingEdit) {
      return NextResponse.json(
        { error: 'No changes detected compared to raw POS bill values.' },
        { status: 400 }
      );
    }

    let savedEdit: any = null;
    if (!hasAnyOverride && existingEdit) {
      const { data: revData, error: revErr } = await admin
        .from('sales_bill_manual_edits')
        .update({
          is_active: false,
          reverted_at: new Date().toISOString(),
          reverted_by: auth.user.id,
          updated_at: new Date().toISOString(),
        })
        .eq('id', existingEdit.id)
        .select()
        .single();
      if (revErr) return NextResponse.json({ error: revErr.message }, { status: 500 });
      savedEdit = revData;
    } else if (existingEdit) {
      const { data: updData, error: updErr } = await admin
        .from('sales_bill_manual_edits')
        .update(overridePayload)
        .eq('id', existingEdit.id)
        .select()
        .single();
      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });
      savedEdit = updData;
    } else {
      const { data: insData, error: insErr } = await admin
        .from('sales_bill_manual_edits')
        .insert(overridePayload)
        .select()
        .single();
      if (insErr) return NextResponse.json({ error: insErr.message }, { status: 500 });
      savedEdit = insData;
    }

    const { data: updatedOrder, error: updOrderErr } = await admin
      .from('sales_orders')
      .update({
        covers_pax: nextCoversPax,
        order_type: nextOrderType,
        area: nextArea,
        payment_type: nextPaymentType,
        customer_name: nextCustomerName,
        customer_phone: nextCustomerPhone,
        status: nextStatus,
      })
      .eq('id', id)
      .select('*')
      .single();

    if (updOrderErr) {
      return NextResponse.json({ error: updOrderErr.message }, { status: 500 });
    }

    // Sync sales_order_items (covers + status + channel metadata) to preserve covers/status analytics & variance parity
    const itemsSyncPayload: Record<string, any> = {};
    if (nextCoversPax !== existingOrder.covers_pax) {
      itemsSyncPayload.covers = nextCoversPax;
    }
    if (nextStatus !== existingOrder.status) {
      itemsSyncPayload.status = nextStatus;
    }
    if ((nextOrderType ?? null) !== (existingOrder.order_type ?? null)) {
      itemsSyncPayload.order_type = nextOrderType;
    }
    if ((nextArea ?? null) !== (existingOrder.area ?? null)) {
      itemsSyncPayload.area = nextArea;
    }
    if ((nextPaymentType ?? null) !== (existingOrder.payment_type ?? null)) {
      itemsSyncPayload.payment_type = nextPaymentType;
    }
    if (Object.keys(itemsSyncPayload).length > 0) {
      await admin
        .from('sales_order_items')
        .update(itemsSyncPayload)
        .eq('business_date', existingOrder.business_date)
        .eq('invoice_no', existingOrder.invoice_no);
    }

    // Also clear stale manual bill_class override note unless user set explicit classification override,
    // so runAutoGradingForDate re-evaluates APC / Complimentary / Cancelled cleanly with the new pax/status!
    await admin.from('audit_logs').insert({
      user_id: auth.user.id,
      action: 'ADMIN_BILL_MANUAL_EDIT',
      entity_type: 'sales_orders',
      entity_id: id,
      old_values: {
        covers_pax: existingOrder.covers_pax,
        order_type: existingOrder.order_type,
        area: existingOrder.area,
        payment_type: existingOrder.payment_type,
        customer_name: existingOrder.customer_name,
        customer_phone: existingOrder.customer_phone,
        status: existingOrder.status,
      },
      new_values: {
        covers_pax: nextCoversPax,
        order_type: nextOrderType,
        area: nextArea,
        payment_type: nextPaymentType,
        customer_name: nextCustomerName,
        customer_phone: nextCustomerPhone,
        status: nextStatus,
        reason,
      },
    });

    await runAutoGradingForDate(admin, existingOrder.business_date);

    return NextResponse.json({
      success: true,
      bill: updatedOrder,
      manual_edit: hasAnyOverride ? savedEdit : null,
    });
  } catch (err: any) {
    console.error('PATCH /api/finance/sales/bills/[id] error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to update bill.' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await resolveFinanceCallerAuth(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized. Please log in.' }, { status: 401 });
    }
    if (!auth.isAdmin && auth.roleName !== 'Admin') {
      return NextResponse.json(
        { error: 'Forbidden: Only Admin users can revert POS bill edits.' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
      return NextResponse.json({ error: 'Invalid bill ID.' }, { status: 400 });
    }

    const admin = createAdminClient();

    const [{ data: existingOrder }, { data: activeEdit }] = await Promise.all([
      admin.from('sales_orders').select('*').eq('id', id).maybeSingle(),
      admin
        .from('sales_bill_manual_edits')
        .select('*')
        .eq('sales_order_id', id)
        .eq('is_active', true)
        .maybeSingle(),
    ]);

    if (!existingOrder || !activeEdit) {
      return NextResponse.json(
        { error: 'No active manual edit found for this bill.' },
        { status: 404 }
      );
    }

    const orig = (activeEdit.original_snapshot_json || {}) as Record<string, any>;
    const restoredPayload = {
      covers_pax: orig.covers_pax ?? existingOrder.covers_pax,
      order_type: orig.order_type !== undefined ? orig.order_type : existingOrder.order_type,
      area: orig.area !== undefined ? orig.area : existingOrder.area,
      payment_type:
        orig.payment_type !== undefined ? orig.payment_type : existingOrder.payment_type,
      customer_name:
        orig.customer_name !== undefined ? orig.customer_name : existingOrder.customer_name,
      customer_phone:
        orig.customer_phone !== undefined ? orig.customer_phone : existingOrder.customer_phone,
      status: orig.status ?? existingOrder.status,
    };

    const { data: revertedOrder, error: updErr } = await admin
      .from('sales_orders')
      .update(restoredPayload)
      .eq('id', id)
      .select('*')
      .single();

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 500 });
    }

    await admin
      .from('sales_order_items')
      .update({
        covers: restoredPayload.covers_pax,
        status: restoredPayload.status,
        order_type: restoredPayload.order_type,
        area: restoredPayload.area,
        payment_type: restoredPayload.payment_type,
      })
      .eq('business_date', existingOrder.business_date)
      .eq('invoice_no', existingOrder.invoice_no);

    await admin
      .from('sales_bill_manual_edits')
      .update({
        is_active: false,
        reverted_at: new Date().toISOString(),
        reverted_by: auth.user.id,
        updated_at: new Date().toISOString(),
      })
      .eq('id', activeEdit.id);

    await admin.from('audit_logs').insert({
      user_id: auth.user.id,
      action: 'ADMIN_BILL_MANUAL_REVERT',
      entity_type: 'sales_orders',
      entity_id: id,
      old_values: {
        covers_pax: existingOrder.covers_pax,
        order_type: existingOrder.order_type,
        area: existingOrder.area,
        payment_type: existingOrder.payment_type,
        customer_name: existingOrder.customer_name,
        customer_phone: existingOrder.customer_phone,
        status: existingOrder.status,
      },
      new_values: restoredPayload,
    });

    await runAutoGradingForDate(admin, existingOrder.business_date);

    return NextResponse.json({
      success: true,
      bill: revertedOrder,
      manual_edit: null,
    });
  } catch (err: any) {
    console.error('DELETE /api/finance/sales/bills/[id] error:', err);
    return NextResponse.json(
      { error: err.message || 'Failed to revert bill edit.' },
      { status: 500 }
    );
  }
}
