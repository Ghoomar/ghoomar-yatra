'use client';

import React, { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n/context';
import { formatINR } from '@/lib/utils';
import { BillIndicators, BusinessUnit, SalesOrder, SalesOrderItem } from '@/lib/types/sales';
import { getCategoryColor } from '@/lib/constants/category-colors';
import { resolveLocalizedPersonName } from '@/lib/i18n/master-data';
import {
  Clock,
  Printer,
  AlertTriangle,
  ShieldAlert,
  UserCheck,
  Utensils,
  CreditCard,
  Coins,
  Ban,
  RefreshCw,
  Edit3,
  Tag,
} from 'lucide-react';

export interface BillDetailItem extends SalesOrderItem {
  canonical_name: string;
  canonical_name_hi: string | null;
  raw_pos_name: string;
  parent_category_color: string;
}

export interface BillDetailKotItem {
  id: string;
  kot_id: string;
  item_name: string;
  canonical_name: string;
  canonical_name_hi: string | null;
  qty: number;
  price: number;
  item_status: 'Success' | 'Cancelled';
  punch_time: string;
  prepared_time: string | null;
  prep_time_mins: number | null;
  server_name: string | null;
  table_no: string | null;
  line_index: number;
}

export interface BillDetailAuditItem {
  id: string;
  item_name: string;
  item_modified_at: string;
  by_user: string | null;
  old_value: string;
  new_value: string;
  item_status: string;
  when_modified: string;
  reason: string | null;
  delay_after_print_mins: number | null;
}

export interface BillDetailResponse {
  success: true;
  order: SalesOrder & { business_unit: BusinessUnit };
  items: BillDetailItem[];
  kot_items: BillDetailKotItem[];
  timeline: {
    has_kot: boolean;
    order_placed_at: string | null;
    order_placed_source: 'first_kot_punch' | 'bill_timestamp';
    bill_settled_at: string;
    turnaround_mins: number | null;
    kots: Array<{
      kot_id: string;
      first_punch_at: string;
      item_count: number;
      cancelled_count: number;
    }>;
  };
  print_count: {
    print_count: number;
    print_timings: string[];
    has_timing_burst: boolean;
  } | null;
  item_audits: BillDetailAuditItem[];
  due_payment: {
    total_amount: number;
    received_amount: number;
    remaining_amount: number;
    settled_by: string | null;
  } | null;
  complimentary_order: {
    order_no: string;
    reason: string | null;
    remark: string | null;
    grand_total: number;
  } | null;
  discounted_order: {
    order_no: string;
    biller_name: string | null;
    coupon: string | null;
    discount_name: string | null;
    reason: string | null;
    discount_amount: number;
  } | null;
  manual_edit: any | null;
}

function formatIstTime(isoStr: string | null | undefined, locale: string): string {
  if (!isoStr) return '—';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr);
  return d.toLocaleTimeString(locale === 'hi' ? 'hi-IN' : 'en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
}

export function BillIndicatorBadges({ indicators }: { indicators?: BillIndicators | null }) {
  const { t } = useI18n();
  if (!indicators) return null;

  return (
    <div className="flex items-center gap-1 flex-wrap mt-0.5">
      {indicators.hasAfterSettleEdit && (
        <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-200 text-[9px] font-bold">
          {t('finance.sales.billDrawer.afterSettleBadge')}
        </span>
      )}
      {indicators.hasAfterPrintEdit && !indicators.hasAfterSettleEdit && (
        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200 text-[9px] font-bold">
          {t('finance.sales.billDrawer.afterPrintBadge')}
        </span>
      )}
      {indicators.printCount >= 2 && (
        <span className="px-1.5 py-0.5 rounded bg-purple-50 text-purple-800 border border-purple-200 text-[9px] font-semibold">
          {t('finance.sales.billDrawer.printCountBadge', { count: indicators.printCount })}
        </span>
      )}
      {indicators.cancelledKotCount > 0 && (
        <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[9px] font-semibold">
          {t('finance.sales.billDrawer.kotCancelledCount', { count: indicators.cancelledKotCount })}
        </span>
      )}
      {indicators.dueRemaining > 0 && (
        <span className="px-1.5 py-0.5 rounded bg-orange-50 text-orange-800 border border-orange-200 text-[9px] font-semibold">
          {t('finance.sales.billDrawer.dueBadge', { amount: formatINR(indicators.dueRemaining) })}
        </span>
      )}
      {indicators.tipAmount > 0 && (
        <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[9px] font-semibold">
          {t('finance.sales.billDrawer.tipBadge', { amount: formatINR(indicators.tipAmount) })}
        </span>
      )}
    </div>
  );
}

interface ExpandableBillDrawerProps {
  billId: string;
  isOpen: boolean;
  colSpan: number;
  cachedDetail?: BillDetailResponse | null;
  refreshVersion?: number;
  onDetailLoaded?: (billId: string, detail: BillDetailResponse) => void;
}

export function ExpandableBillDrawer({
  billId,
  isOpen,
  colSpan,
  cachedDetail,
  refreshVersion = 0,
  onDetailLoaded,
}: ExpandableBillDrawerProps) {
  const { t, locale } = useI18n();
  const [detail, setDetail] = useState<BillDetailResponse | null>(cachedDetail || null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    setDetail(cachedDetail || null);
  }, [cachedDetail, billId]);

  useEffect(() => {
    if (!isOpen) {
      setEntered(false);
      return;
    }
    const raf = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(raf);
  }, [isOpen]);

  const fetchDetail = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/finance/sales/bills/${encodeURIComponent(billId)}`, {
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || t('finance.sales.billDrawer.loadError'));
      }
      setDetail(data as BillDetailResponse);
      onDetailLoaded?.(billId, data as BillDetailResponse);
    } catch (err: any) {
      setError(err?.message || t('finance.sales.billDrawer.loadError'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && !cachedDetail && !loading) {
      fetchDetail();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, billId, refreshVersion]);

  if (!isOpen) return null;

  const cancelledKots = (detail?.kot_items || []).filter((k) => k.item_status === 'Cancelled');
  const order = detail?.order;

  return (
    <tr className="bg-stone-50/80 border-b border-stone-200">
      <td colSpan={colSpan} className="p-0">
        <div
          data-testid="expandable-bill-drawer"
          className={`grid transition-all duration-200 ease-out motion-reduce:transition-none ${
            entered ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
          }`}
        >
          <div className="overflow-hidden min-w-0">
            <div className="sticky left-0 w-[calc(100vw-2.25rem)] sm:w-full max-w-full p-3 sm:p-4 space-y-3 border-t border-amber-200/70 bg-gradient-to-b from-amber-50/30 to-white">
              {loading ? (
                <div className="py-6 flex items-center justify-center gap-2 text-xs text-stone-500">
                  <RefreshCw className="h-4 w-4 animate-spin text-amber-600" />
                  <span>{t('finance.sales.billDrawer.loading')}</span>
                </div>
              ) : error ? (
                <div className="py-4 px-3 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-between gap-2 text-xs text-rose-800">
                  <span>{error}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      fetchDetail();
                    }}
                    className="px-2.5 py-1 rounded-lg bg-white border border-rose-300 font-semibold hover:bg-rose-100 cursor-pointer"
                  >
                    {t('finance.sales.billDrawer.retry')}
                  </button>
                </div>
              ) : detail && order ? (
                <>
                  {/* 1. Governance / Tip / Audit / Reason Badges */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {Number(order.tip_amount || 0) > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900 border border-emerald-200 text-[11px] font-bold">
                        <Coins className="h-3 w-3" />
                        {t('finance.sales.billDrawer.tipBadge', {
                          amount: formatINR(Number(order.tip_amount)),
                        })}
                      </span>
                    )}
                    {detail.due_payment && detail.due_payment.remaining_amount > 0 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-orange-100 text-orange-900 border border-orange-200 text-[11px] font-bold">
                        <CreditCard className="h-3 w-3" />
                        {t('finance.sales.billDrawer.dueBadge', {
                          amount: formatINR(detail.due_payment.remaining_amount),
                        })}
                      </span>
                    )}
                    {detail.print_count && detail.print_count.print_count >= 2 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-purple-100 text-purple-900 border border-purple-200 text-[11px] font-bold">
                        <Printer className="h-3 w-3" />
                        {t('finance.sales.billDrawer.printCountBadge', {
                          count: detail.print_count.print_count,
                        })}
                      </span>
                    )}
                    {detail.print_count?.has_timing_burst && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 border border-rose-200 text-[11px] font-bold">
                        <AlertTriangle className="h-3 w-3" />
                        {t('finance.sales.billDrawer.timingBurstBadge')}
                      </span>
                    )}
                    {detail.manual_edit && (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300 text-[11px] font-bold"
                        title={detail.manual_edit.reason || ''}
                      >
                        <Edit3 className="h-3 w-3" />
                        {t('finance.sales.billDrawer.manualEditBadge')}
                      </span>
                    )}
                  </div>

                  {/* Manual Edit / Comp / Discount / Cancel Reasons & Due Details */}
                  {(detail.manual_edit?.reason ||
                    order.cancel_reason ||
                    detail.complimentary_order?.reason ||
                    detail.discounted_order?.reason ||
                    detail.discounted_order?.coupon ||
                    detail.due_payment) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                      {detail.manual_edit?.reason && (
                        <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
                          <span className="font-semibold">
                            {t('finance.sales.billDrawer.manualEditReason', {
                              reason: detail.manual_edit.reason,
                            })}
                          </span>
                        </div>
                      )}
                      {order.cancel_reason && (
                        <div className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-900">
                          <span className="font-bold">
                            {t('finance.sales.billDrawer.cancelReasonLabel')}:{' '}
                          </span>
                          <span>{order.cancel_reason}</span>
                        </div>
                      )}
                      {detail.complimentary_order && (
                        <div className="px-3 py-2 rounded-lg bg-sky-50 border border-sky-200 text-sky-900">
                          <span className="font-bold">
                            {t('finance.sales.billDrawer.compReasonLabel')}:{' '}
                          </span>
                          <span>
                            {detail.complimentary_order.reason ||
                              detail.complimentary_order.remark ||
                              '—'}
                          </span>
                        </div>
                      )}
                      {detail.discounted_order && (
                        <div className="px-3 py-2 rounded-lg bg-purple-50 border border-purple-200 text-purple-900">
                          <span className="font-bold">
                            {t('finance.sales.billDrawer.discountReasonLabel')}:{' '}
                          </span>
                          <span>
                            {detail.discounted_order.reason ||
                              detail.discounted_order.discount_name ||
                              '—'}
                          </span>
                          {detail.discounted_order.coupon && (
                            <span className="ml-2 font-mono text-[10px] px-1.5 py-0.5 rounded bg-white border border-purple-200">
                              {detail.discounted_order.coupon}
                            </span>
                          )}
                        </div>
                      )}
                      {detail.due_payment && (
                        <div className="px-3 py-2 rounded-lg bg-orange-50 border border-orange-200 text-orange-950">
                          <div className="font-bold">
                            {t('finance.sales.billDrawer.dueDetailsTitle')}
                          </div>
                          <div>
                            {t('finance.sales.billDrawer.dueSummary', {
                              total: formatINR(detail.due_payment.total_amount),
                              received: formatINR(detail.due_payment.received_amount),
                              remaining: formatINR(detail.due_payment.remaining_amount),
                            })}
                          </div>
                          {detail.due_payment.settled_by && (
                            <div className="text-[10px] text-orange-800">
                              {t('finance.sales.billDrawer.settledBy', {
                                name: detail.due_payment.settled_by,
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 2. Order Timeline & Staff Context */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    {/* Order Timeline */}
                    <div className="rounded-xl border border-stone-200 bg-white p-3 space-y-2 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-stone-900 flex items-center gap-1.5">
                          <Clock className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                          {t('finance.sales.billDrawer.timelineTitle')}
                        </span>
                        {detail.timeline.turnaround_mins != null && (
                          <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-900 text-[10px] font-bold">
                            {t('finance.sales.billDrawer.turnaroundLabel')}:{' '}
                            {t('finance.sales.billDrawer.turnaroundMins', {
                              mins: Math.round(detail.timeline.turnaround_mins),
                            })}
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                        <div className="p-2 rounded-lg bg-stone-50 border border-stone-100">
                          <div className="text-[10px] text-stone-500 font-semibold uppercase">
                            {t('finance.sales.billDrawer.orderPlaced')}
                          </div>
                          <div className="font-mono font-bold text-stone-900 mt-0.5">
                            {formatIstTime(detail.timeline.order_placed_at, locale)}
                          </div>
                          <div className="text-[10px] text-stone-500 mt-0.5">
                            {detail.timeline.order_placed_source === 'first_kot_punch'
                              ? t('finance.sales.billDrawer.firstKotPunch')
                              : t('finance.sales.billDrawer.billTimeFallback')}
                          </div>
                        </div>

                        <div className="p-2 rounded-lg bg-stone-50 border border-stone-100">
                          <div className="text-[10px] text-stone-500 font-semibold uppercase">
                            {t('finance.sales.billDrawer.billSettled')}
                          </div>
                          <div className="font-mono font-bold text-stone-900 mt-0.5">
                            {formatIstTime(detail.timeline.bill_settled_at, locale)}
                          </div>
                        </div>
                      </div>

                      {detail.timeline.kots.length > 0 && (
                        <div className="pt-1">
                          <div className="text-[10px] text-stone-500 font-semibold uppercase mb-1">
                            {t('finance.sales.billDrawer.kotBreakdown')}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {detail.timeline.kots.map((k) => (
                              <span
                                key={k.kot_id}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-stone-100 border border-stone-200 text-[10px] font-medium text-stone-800"
                              >
                                <span className="font-mono font-bold">
                                  {t('finance.sales.billDrawer.kotPill', { kotId: k.kot_id })}
                                </span>
                                <span className="text-stone-400">·</span>
                                <span className="font-mono">{formatIstTime(k.first_punch_at, locale)}</span>
                                <span className="text-stone-400">({k.item_count})</span>
                                {k.cancelled_count > 0 && (
                                  <span className="text-rose-700 font-bold">
                                    · {t('finance.sales.billDrawer.kotCancelledCount', { count: k.cancelled_count })}
                                  </span>
                                )}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Staff & Order Context */}
                    <div className="rounded-xl border border-stone-200 bg-white p-3 space-y-2 min-w-0">
                      <div className="text-xs font-bold text-stone-900 flex items-center gap-1.5">
                        <UserCheck className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                        {t('finance.sales.billDrawer.staffContextTitle')}
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
                        <div className="p-2 rounded-lg bg-stone-50 border border-stone-100 min-w-0">
                          <div className="text-[10px] text-stone-500 font-semibold uppercase">
                            {t('finance.sales.billDrawer.captainLabel')}
                          </div>
                          <div className="font-semibold text-stone-900 truncate mt-0.5">
                            {order.captain_name ? resolveLocalizedPersonName(order.captain_name, locale) : '—'}
                          </div>
                        </div>
                        <div className="p-2 rounded-lg bg-stone-50 border border-stone-100 min-w-0">
                          <div className="text-[10px] text-stone-500 font-semibold uppercase">
                            {t('finance.sales.billDrawer.billerLabel')}
                          </div>
                          <div className="font-semibold text-stone-900 truncate mt-0.5">
                            {order.biller ? resolveLocalizedPersonName(order.biller, locale) : '—'}
                          </div>
                        </div>
                        <div className="p-2 rounded-lg bg-stone-50 border border-stone-100 min-w-0">
                          <div className="text-[10px] text-stone-500 font-semibold uppercase">
                            {t('finance.sales.billDrawer.tableLabel')}
                          </div>
                          <div className="font-semibold text-stone-900 truncate mt-0.5">
                            {detail.kot_items?.[0]?.table_no || order.area || '—'}
                          </div>
                        </div>
                        <div className="p-2 rounded-lg bg-stone-50 border border-stone-100 min-w-0">
                          <div className="text-[10px] text-stone-500 font-semibold uppercase">
                            {t('finance.sales.billDrawer.channelLabel')}
                          </div>
                          <div className="font-semibold text-stone-900 truncate mt-0.5">
                            {order.business_unit || order.sub_order_type || order.order_type || '—'}
                          </div>
                          {order.sub_order_type &&
                            order.sub_order_type !== order.business_unit && (
                              <div className="text-[10px] text-stone-400 truncate">
                                {order.sub_order_type}
                              </div>
                            )}
                        </div>
                        <div className="p-2 rounded-lg bg-stone-50 border border-stone-100 min-w-0 col-span-2 sm:col-span-1">
                          <div className="text-[10px] text-stone-500 font-semibold uppercase">
                            {t('finance.sales.billDrawer.paymentLabel')}
                          </div>
                          <div className="font-semibold text-stone-900 truncate mt-0.5">
                            {order.payment_type
                              ? order.payment_type.trim().toLowerCase() === 'cash'
                                ? t('finance.sales.insights.paymentModes.cash')
                                : order.payment_type.trim().toLowerCase() === 'card'
                                ? t('finance.sales.insights.paymentModes.card')
                                : order.payment_type.trim().toLowerCase() === 'part payment'
                                ? t('finance.sales.insights.paymentModes.partPayment')
                                : order.payment_type.trim().toLowerCase() === 'due payment'
                                ? t('finance.sales.insights.paymentModes.duePayment')
                                : order.payment_type.trim().toLowerCase() === 'not paid'
                                ? t('finance.sales.insights.paymentModes.notPaid')
                                : order.payment_type.trim().toLowerCase() === 'online'
                                ? t('finance.sales.insights.paymentModes.online')
                                : order.payment_type
                              : '—'}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* 3. Items Ordered */}
                  <div className="rounded-xl border border-stone-200 bg-white overflow-hidden">
                    <div className="px-3 py-2 border-b border-stone-100 bg-stone-50/70 flex items-center justify-between">
                      <span className="text-xs font-bold text-stone-900 flex items-center gap-1.5">
                        <Utensils className="h-3.5 w-3.5 text-amber-600" />
                        {t('finance.sales.billDrawer.itemsOrderedTitle', {
                          count: detail.items.length,
                        })}
                      </span>
                    </div>

                    {detail.items.length === 0 ? (
                      <div className="p-4 text-center text-xs text-stone-400">
                        {t('finance.sales.billDrawer.noItems')}
                      </div>
                    ) : (
                      <>
                        {/* Mobile Cards (<640px) */}
                        <div className="sm:hidden divide-y divide-stone-100">
                          {detail.items.map((item) => {
                            const displayName =
                              locale === 'hi' && item.canonical_name_hi
                                ? item.canonical_name_hi
                                : item.canonical_name || item.item_name;
                            const color =
                              item.parent_category_color || getCategoryColor(item.parent_category);
                            return (
                              <div key={item.id} className="p-2.5 space-y-1 text-xs">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div
                                      className="font-bold text-stone-900 break-words"
                                      title={item.raw_pos_name || item.item_name}
                                    >
                                      {displayName}
                                    </div>
                                    {item.raw_pos_name && item.raw_pos_name !== displayName && (
                                      <div className="text-[10px] text-stone-400 truncate">
                                        {t('finance.sales.billDrawer.rawPosAlias', {
                                          name: item.raw_pos_name,
                                        })}
                                      </div>
                                    )}
                                  </div>
                                  <div className="font-mono font-bold text-stone-900 shrink-0">
                                    {formatINR(Number(item.net_sales || 0))}
                                  </div>
                                </div>
                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                  <span
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold"
                                    style={{
                                      backgroundColor: `${color}18`,
                                      color,
                                      borderColor: `${color}55`,
                                    }}
                                  >
                                    <span
                                      className="h-1.5 w-1.5 rounded-full shrink-0"
                                      style={{ backgroundColor: color }}
                                    />
                                    {item.parent_category || 'Other'}
                                  </span>
                                  <div className="text-[11px] text-stone-600 font-mono">
                                    {item.quantity} &times; {formatINR(Number(item.unit_price || 0))}
                                    {Number(item.discount_amount || 0) > 0 && (
                                      <span className="text-amber-700 ml-1.5">
                                        (-{formatINR(Number(item.discount_amount))})
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        {/* Desktop Table (>=640px) */}
                        <div className="hidden sm:block overflow-x-auto">
                          <table className="w-full text-left text-[11px] border-collapse">
                            <thead className="bg-stone-50 text-stone-500 border-b border-stone-200 font-semibold">
                              <tr>
                                <th className="py-2 px-3">{t('finance.sales.billDrawer.colItem')}</th>
                                <th className="py-2 px-3">{t('finance.sales.billDrawer.colCategory')}</th>
                                <th className="py-2 px-3 text-center">{t('finance.sales.billDrawer.colQty')}</th>
                                <th className="py-2 px-3 text-right">{t('finance.sales.billDrawer.colRate')}</th>
                                <th className="py-2 px-3 text-right">{t('finance.sales.billDrawer.colDiscount')}</th>
                                <th className="py-2 px-3 text-right">{t('finance.sales.billDrawer.colNet')}</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-stone-100">
                              {detail.items.map((item) => {
                                const displayName =
                                  locale === 'hi' && item.canonical_name_hi
                                    ? item.canonical_name_hi
                                    : item.canonical_name || item.item_name;
                                const color =
                                  item.parent_category_color || getCategoryColor(item.parent_category);
                                return (
                                  <tr key={item.id} className="hover:bg-stone-50/60">
                                    <td className="py-2 px-3">
                                      <div
                                        className="font-semibold text-stone-900"
                                        title={item.raw_pos_name || item.item_name}
                                      >
                                        {displayName}
                                      </div>
                                      {item.raw_pos_name && item.raw_pos_name !== displayName && (
                                        <div className="text-[10px] text-stone-400">
                                          {t('finance.sales.billDrawer.rawPosAlias', {
                                            name: item.raw_pos_name,
                                          })}
                                        </div>
                                      )}
                                    </td>
                                    <td className="py-2 px-3">
                                      <span
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-semibold"
                                        style={{
                                          backgroundColor: `${color}18`,
                                          color,
                                          borderColor: `${color}55`,
                                        }}
                                      >
                                        <span
                                          className="h-1.5 w-1.5 rounded-full shrink-0"
                                          style={{ backgroundColor: color }}
                                        />
                                        {item.parent_category || 'Other'}
                                      </span>
                                    </td>
                                    <td className="py-2 px-3 text-center font-bold text-stone-800">
                                      {item.quantity}
                                    </td>
                                    <td className="py-2 px-3 text-right font-mono text-stone-600">
                                      {formatINR(Number(item.unit_price || 0))}
                                    </td>
                                    <td className="py-2 px-3 text-right font-mono text-amber-700">
                                      {Number(item.discount_amount || 0) > 0
                                        ? `-${formatINR(Number(item.discount_amount))}`
                                        : '—'}
                                    </td>
                                    <td className="py-2 px-3 text-right font-mono font-bold text-stone-900">
                                      {formatINR(Number(item.net_sales || 0))}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </>
                    )}
                  </div>

                  {/* 4. Cancelled KOT Items */}
                  {cancelledKots.length > 0 && (
                    <div className="rounded-xl border border-rose-200 bg-rose-50/40 p-3 space-y-2">
                      <div className="text-xs font-bold text-rose-900 flex items-center gap-1.5">
                        <Ban className="h-3.5 w-3.5 text-rose-600" />
                        {t('finance.sales.billDrawer.cancelledKotTitle', {
                          count: cancelledKots.length,
                        })}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {cancelledKots.map((kot) => {
                          const kotName =
                            locale === 'hi' && kot.canonical_name_hi
                              ? kot.canonical_name_hi
                              : kot.canonical_name || kot.item_name;
                          return (
                            <div
                              key={kot.id}
                              className="p-2 rounded-lg bg-white border border-rose-200 text-[11px] flex items-start justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[9px] font-bold">
                                    {t('finance.sales.billDrawer.cancelledKotBadge')}
                                  </span>
                                  <span className="font-mono text-[10px] text-stone-500">
                                    {t('finance.sales.billDrawer.kotPill', { kotId: kot.kot_id })}
                                  </span>
                                </div>
                                <div className="font-semibold text-stone-900 mt-1 break-words" title={kot.item_name}>
                                  {kotName} &times; {kot.qty}
                                </div>
                                {kot.item_name && kot.item_name !== kotName && (
                                  <div className="text-[10px] text-stone-400 truncate">
                                    {t('finance.sales.billDrawer.rawPosAlias', {
                                      name: kot.item_name,
                                    })}
                                  </div>
                                )}
                                <div className="text-[10px] text-stone-500 mt-0.5">
                                  {formatIstTime(kot.punch_time, locale)}
                                  {kot.server_name &&
                                    ` · ${t('finance.sales.billDrawer.serverLabel', {
                                      name: kot.server_name,
                                    })}`}
                                </div>
                              </div>
                              <div className="font-mono font-bold text-rose-800 shrink-0">
                                {formatINR(Number(kot.price || 0) * Number(kot.qty || 1))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* 5. POS Item Audits (After Print / After Settle) */}
                  {detail.item_audits.length > 0 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/30 p-3 space-y-2">
                      <div className="text-xs font-bold text-stone-900 flex items-center gap-1.5">
                        <ShieldAlert className="h-3.5 w-3.5 text-rose-600" />
                        {t('finance.sales.billDrawer.itemAuditsTitle', {
                          count: detail.item_audits.length,
                        })}
                      </div>
                      <div className="space-y-2">
                        {detail.item_audits.map((audit) => {
                          const isAfterSettle = audit.when_modified
                            .toLowerCase()
                            .includes('settle');
                          return (
                            <div
                              key={audit.id}
                              className={`p-2.5 rounded-lg border text-[11px] bg-white ${
                                isAfterSettle ? 'border-rose-300' : 'border-amber-300'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                      isAfterSettle
                                        ? 'bg-rose-100 text-rose-800'
                                        : 'bg-amber-100 text-amber-800'
                                    }`}
                                  >
                                    {isAfterSettle
                                      ? t('finance.sales.billDrawer.afterSettleBadge')
                                      : t('finance.sales.billDrawer.afterPrintBadge')}
                                  </span>
                                  <span className="font-bold text-stone-900 break-words">{audit.item_name}</span>
                                  <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-700 text-[9px] font-semibold">
                                    {audit.item_status.toLowerCase() === 'deleted'
                                      ? t('finance.sales.insights.itemStatus.deleted')
                                      : audit.item_status.toLowerCase() === 'modified'
                                      ? t('finance.sales.insights.itemStatus.modified')
                                      : audit.item_status}
                                  </span>
                                </div>
                                <span className="font-mono font-bold text-stone-800 break-words">
                                  {t('finance.sales.billDrawer.oldToNew', {
                                    oldVal: audit.old_value,
                                    newVal: audit.new_value,
                                  })}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-stone-600 mt-1">
                                <span className="font-mono">
                                  {formatIstTime(audit.item_modified_at, locale)}
                                </span>
                                {audit.delay_after_print_mins != null && (
                                  <span className="font-semibold text-rose-700">
                                    {t('finance.sales.billDrawer.delayAfterPrint', {
                                      mins: Math.round(audit.delay_after_print_mins),
                                    })}
                                  </span>
                                )}
                                {audit.by_user && (
                                  <span>
                                    {t('finance.sales.billDrawer.byUser', {
                                      user: resolveLocalizedPersonName(audit.by_user, locale),
                                    })}
                                  </span>
                                )}
                                {audit.reason && (
                                  <span className="text-stone-800 font-medium">
                                    {t('finance.sales.billDrawer.auditReason', {
                                      reason: audit.reason,
                                    })}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </div>
        </div>
      </td>
    </tr>
  );
}
