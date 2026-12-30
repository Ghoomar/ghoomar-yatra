'use client';

import React, { useState, useMemo } from 'react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';
import { formatINR } from '@/lib/utils';
import {
  Wallet,
  Plus,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Clock,
} from 'lucide-react';

type QuickPill =
  | 'expense'
  | 'vendor_payment'
  | 'staff_salary'
  | 'driver_commission'
  | 'purchase_float'
  | 'cash_in';

const VENDOR_CATEGORIES = [
  'Mandi',
  'Dairy',
  'Grocery',
  'Paneer',
  'Housekeeping',
  'Gas',
  'Bread',
  'Ice Cream',
  'Fuel',
  'Other',
];

interface CashDrawerSectionProps {
  businessDate: string;
  drawerEntries: any[];
  openFloats: any[];
  heldAdvances: any[];
  openDues: any[];
  expenseCategories: any[];
  vendors: any[];
  allEmployees: any[];
  cashierSelfExpenseLimit: number;
  isGmOrAdmin: boolean;
  disabled?: boolean;
  onRefresh: () => Promise<void>;
}

export function CashDrawerSection({
  businessDate,
  drawerEntries,
  openFloats,
  heldAdvances,
  openDues,
  expenseCategories,
  vendors,
  allEmployees,
  cashierSelfExpenseLimit,
  isGmOrAdmin,
  disabled = false,
  onRefresh,
}: CashDrawerSectionProps) {
  const { t, locale } = useI18n();
  const [pill, setPill] = useState<QuickPill>('expense');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [expenseCategoryId, setExpenseCategoryId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [vendorCategory, setVendorCategory] = useState('Mandi');
  const [employeeId, setEmployeeId] = useState('');
  const [floatAction, setFloatAction] = useState<'purchase_float_out' | 'purchase_float_return' | 'purchase_float_reimburse'>('purchase_float_out');
  const [floatId, setFloatId] = useState('');
  const [cashInType, setCashInType] = useState<'extra_cash_in' | 'cash_advance_in' | 'old_due_cash_in'>('extra_cash_in');
  const [dueId, setDueId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const numAmount = Number(amount) || 0;
  const needsApproval = pill === 'expense' && numAmount > cashierSelfExpenseLimit;

  const expCatOptions = useMemo(
    () => expenseCategories.map((c) => ({ value: c.id, label: getLocalizedMasterName(c, locale) })),
    [expenseCategories, locale]
  );
  const vendorOptions = useMemo(
    () => vendors.map((v) => ({ value: v.id, label: getLocalizedMasterName(v, locale) })),
    [vendors, locale]
  );
  const vendorCatOptions = useMemo(
    () => VENDOR_CATEGORIES.map((c) => ({ value: c, label: c })),
    []
  );
  const empOptions = useMemo(
    () => allEmployees.map((e) => ({ value: e.id, label: getLocalizedMasterName(e, locale) })),
    [allEmployees, locale]
  );
  const floatOptions = useMemo(
    () =>
      openFloats.map((f) => ({
        value: f.id,
        label: `${f.staff_name} · ${formatINR(f.issued_amount)} (${f.issued_date})`,
      })),
    [openFloats]
  );
  const dueOptions = useMemo(
    () =>
      openDues.map((d) => ({
        value: d.id,
        label: `${d.party_name} · #${d.invoice_no} (${formatINR(Number(d.original_amount) - Number(d.settled_amount))})`,
      })),
    [openDues]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!(numAmount > 0)) {
      setError(t('operations.cashDesk.drawer.amountRequired'));
      return;
    }

    const entry_type =
      pill === 'purchase_float'
        ? floatAction
        : pill === 'cash_in'
        ? cashInType
        : pill;

    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/operations/cash-desk/entries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          business_date: businessDate,
          entry_type,
          amount: numAmount,
          description: description.trim(),
          recipient_name: recipientName.trim() || null,
          expense_category_id: pill === 'expense' ? expenseCategoryId : null,
          vendor_id: pill === 'vendor_payment' ? vendorId : null,
          category_label: pill === 'vendor_payment' ? vendorCategory : null,
          employee_id: pill === 'staff_salary' || entry_type === 'purchase_float_out' ? employeeId || null : null,
          purchase_float_id: floatAction !== 'purchase_float_out' && pill === 'purchase_float' ? floatId : null,
          due_receivable_id: cashInType === 'old_due_cash_in' && pill === 'cash_in' ? dueId || null : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('operations.cashDesk.drawer.saveFailed'));
      setAmount('');
      setDescription('');
      setRecipientName('');
      await onRefresh();
    } catch (err: any) {
      setError(err?.message || t('operations.cashDesk.drawer.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await fetch(`/api/operations/cash-desk/entries?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('operations.cashDesk.drawer.saveFailed'));
      await onRefresh();
    } catch (err: any) {
      setError(err?.message || t('operations.cashDesk.drawer.saveFailed'));
    }
  };

  const handleApproveReject = async (entryId: string, decision: 'approved' | 'rejected') => {
    try {
      const res = await fetch('/api/operations/cash-desk/approvals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ drawer_entry_id: entryId, decision }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Approval failed');
      await onRefresh();
    } catch (err: any) {
      setError(err?.message || 'Approval failed');
    }
  };

  const pillDefs: Array<{ id: QuickPill; label: string }> = [
    { id: 'expense', label: t('operations.cashDesk.drawer.pills.expense') },
    { id: 'vendor_payment', label: t('operations.cashDesk.drawer.pills.vendor') },
    { id: 'staff_salary', label: t('operations.cashDesk.drawer.pills.salary') },
    { id: 'driver_commission', label: t('operations.cashDesk.drawer.pills.driver') },
    { id: 'purchase_float', label: t('operations.cashDesk.drawer.pills.float') },
    { id: 'cash_in', label: t('operations.cashDesk.drawer.pills.cashIn') },
  ];

  const shiftEntries = drawerEntries.filter((e) => e.closing_phase === 'shift');
  const closingEntries = drawerEntries.filter((e) => e.closing_phase === 'closing_payout');

  return (
    <Card className="border-stone-200 min-w-0">
      <CardHeader className="pb-2.5 border-b border-stone-100">
        <CardTitle className="text-sm font-bold text-stone-900 flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <Wallet className="h-4 w-4 text-emerald-600" />
            {t('operations.cashDesk.drawer.title')}
          </span>
          <span className="text-[11px] font-medium text-stone-500">
            {t('operations.cashDesk.drawer.countLabel', { count: drawerEntries.length })}
          </span>
        </CardTitle>
      </CardHeader>

      <CardContent className="p-3.5 space-y-3">
        {/* 6 Quick Pills */}
        <div className="flex flex-wrap gap-1.5">
          {pillDefs.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setPill(p.id);
                setError(null);
              }}
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer ${
                pill === p.id
                  ? p.id === 'cash_in'
                    ? 'bg-emerald-700 text-white border-emerald-700'
                    : 'bg-stone-900 text-white border-stone-900'
                  : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Dynamic Quick Entry Form */}
        <form onSubmit={handleSubmit} className="space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {pill === 'expense' && (
              <SearchableSelect
                options={expCatOptions}
                value={expenseCategoryId}
                onChange={(v) => setExpenseCategoryId(String(v || ''))}
                placeholder={t('finance.expenses.selectCategory')}
                size="sm"
              />
            )}

            {pill === 'vendor_payment' && (
              <>
                <SearchableSelect
                  options={vendorOptions}
                  value={vendorId}
                  onChange={(v) => setVendorId(String(v || ''))}
                  placeholder={t('operations.cashDesk.drawer.selectVendor')}
                  size="sm"
                />
                <SearchableSelect
                  options={vendorCatOptions}
                  value={vendorCategory}
                  onChange={(v) => setVendorCategory(String(v || 'Mandi'))}
                  searchable={false}
                  size="sm"
                />
              </>
            )}

            {pill === 'staff_salary' && (
              <SearchableSelect
                options={empOptions}
                value={employeeId}
                onChange={(v) => setEmployeeId(String(v || ''))}
                placeholder={t('operations.cashDesk.tips.selectStaff')}
                size="sm"
              />
            )}

            {pill === 'purchase_float' && (
              <>
                <SearchableSelect
                  options={[
                    { value: 'purchase_float_out', label: t('operations.cashDesk.drawer.floatIssue') },
                    { value: 'purchase_float_return', label: t('operations.cashDesk.drawer.floatReturn') },
                    { value: 'purchase_float_reimburse', label: t('operations.cashDesk.drawer.floatReimburse') },
                  ]}
                  value={floatAction}
                  onChange={(v) => setFloatAction((v || 'purchase_float_out') as any)}
                  searchable={false}
                  size="sm"
                />
                {floatAction === 'purchase_float_out' ? (
                  <SearchableSelect
                    options={empOptions}
                    value={employeeId}
                    onChange={(v) => setEmployeeId(String(v || ''))}
                    placeholder={t('operations.cashDesk.tips.selectStaff')}
                    size="sm"
                  />
                ) : (
                  <SearchableSelect
                    options={floatOptions}
                    value={floatId}
                    onChange={(v) => setFloatId(String(v || ''))}
                    placeholder={t('operations.cashDesk.drawer.selectFloat')}
                    size="sm"
                  />
                )}
              </>
            )}

            {pill === 'cash_in' && (
              <>
                <SearchableSelect
                  options={[
                    { value: 'extra_cash_in', label: t('operations.cashDesk.drawer.extraCashIn') },
                    { value: 'cash_advance_in', label: t('operations.cashDesk.drawer.cashAdvanceIn') },
                    { value: 'old_due_cash_in', label: t('operations.cashDesk.drawer.oldDueCashIn') },
                  ]}
                  value={cashInType}
                  onChange={(v) => setCashInType((v || 'extra_cash_in') as any)}
                  searchable={false}
                  size="sm"
                />
                {cashInType === 'old_due_cash_in' ? (
                  <SearchableSelect
                    options={dueOptions}
                    value={dueId}
                    onChange={(v) => setDueId(String(v || ''))}
                    placeholder={t('operations.cashDesk.drawer.selectDue')}
                    size="sm"
                  />
                ) : (
                  <input
                    type="text"
                    value={recipientName}
                    onChange={(e) => setRecipientName(e.target.value)}
                    placeholder={t('operations.cashDesk.drawer.partyPlaceholder')}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-stone-200 text-xs text-stone-800"
                  />
                )}
              </>
            )}

            <input
              type="number"
              step="0.01"
              min="0"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="₹ 0"
              disabled={disabled || saving}
              className="w-full px-2.5 py-1.5 rounded-lg border border-stone-300 text-xs font-mono font-bold text-stone-900"
            />
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('operations.cashDesk.drawer.descPlaceholder')}
              disabled={disabled || saving}
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-stone-200 text-xs text-stone-800"
            />
            <Button
              type="submit"
              size="sm"
              disabled={disabled || saving}
              className={`h-8 px-3 text-xs font-semibold text-white gap-1 shrink-0 ${
                pill === 'cash_in' ? 'bg-emerald-700 hover:bg-emerald-800' : 'bg-stone-900 hover:bg-stone-800'
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              {t('operations.cashDesk.drawer.saveBtn')}
            </Button>
          </div>

          {needsApproval && (
            <div className="text-[11px] font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
              <span>
                {t('operations.cashDesk.drawer.overLimitNotice', {
                  limit: formatINR(cashierSelfExpenseLimit),
                })}
              </span>
            </div>
          )}

          {error && (
            <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
              {error}
            </div>
          )}
        </form>

        {/* Live Unified Drawer Ledger */}
        <div className="border border-stone-200 rounded-xl overflow-hidden">
          <div className="max-h-56 overflow-y-auto divide-y divide-stone-100 text-xs">
            {drawerEntries.length === 0 ? (
              <div className="py-5 text-center text-stone-400">
                {t('operations.cashDesk.drawer.empty')}
              </div>
            ) : (
              [...shiftEntries, ...closingEntries].map((e) => (
                <div
                  key={e.id}
                  className={`px-2.5 py-2 flex items-center justify-between gap-2 ${
                    e.approval_status === 'rejected' ? 'bg-rose-50/50 line-through opacity-75' : 'hover:bg-stone-50/60'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="font-semibold text-stone-900 truncate max-w-[190px]">
                        {e.description}
                      </span>
                      <Badge variant="outline" className="text-[9px] px-1 py-0">
                        {e.entry_type}
                      </Badge>
                      {e.category_label && (
                        <Badge variant="default" className="text-[9px] px-1 py-0">
                          {e.category_label}
                        </Badge>
                      )}
                      {e.approval_status === 'pending_approval' && (
                        <Badge variant="warning" className="text-[9px] px-1 py-0">
                          <Clock className="h-2.5 w-2.5 mr-0.5" />
                          {t('operations.cashDesk.drawer.pendingApproval')}
                        </Badge>
                      )}
                      {e.approval_status === 'rejected' && (
                        <Badge variant="danger" className="text-[9px] px-1 py-0">
                          {t('operations.cashDesk.drawer.rejected')}
                        </Badge>
                      )}
                    </div>
                    <div className="text-[10px] text-stone-500">
                      {e.recipient_name || '—'} · {e.closing_phase === 'closing_payout' ? 'Closing' : 'Shift'}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className={`font-mono font-bold whitespace-nowrap ${
                        e.direction === 'in' ? 'text-emerald-700' : 'text-rose-600'
                      }`}
                    >
                      {e.direction === 'in' ? '+' : '-'}
                      {formatINR(e.amount)}
                    </span>

                    {isGmOrAdmin && e.approval_status === 'pending_approval' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleApproveReject(e.id, 'approved')}
                          className="p-1 rounded text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                          title={t('operations.cashDesk.drawer.approve')}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleApproveReject(e.id, 'rejected')}
                          className="p-1 rounded text-rose-700 hover:bg-rose-50 cursor-pointer"
                          title={t('operations.cashDesk.drawer.reject')}
                        >
                          <XCircle className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}

                    {!disabled && !e.waiter_tip_id && (
                      <button
                        type="button"
                        onClick={() => handleDelete(e.id)}
                        className="p-1 rounded text-stone-400 hover:text-rose-600 cursor-pointer"
                        aria-label="Delete"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Open Floats & Held Advances Compact Badges */}
        {(openFloats.length > 0 || heldAdvances.length > 0) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
            {openFloats.length > 0 && (
              <div className="rounded-lg border border-stone-200 bg-stone-50 p-2 space-y-1">
                <div className="font-bold text-stone-700">
                  {t('operations.cashDesk.drawer.openFloatsTitle', { count: openFloats.length })}
                </div>
                {openFloats.slice(0, 3).map((f) => (
                  <div key={f.id} className="flex justify-between gap-2 text-stone-600">
                    <span className="truncate">{f.staff_name}</span>
                    <span className="font-mono font-semibold shrink-0">
                      {Number(f.overspend_due) > 0
                        ? `Due ${formatINR(f.overspend_due)}`
                        : `Unacc ${formatINR(f.unaccounted_amount)}`}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {heldAdvances.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-2 space-y-1">
                <div className="font-bold text-amber-900">
                  {t('operations.cashDesk.drawer.heldAdvancesTitle', { count: heldAdvances.length })}
                </div>
                {heldAdvances.slice(0, 3).map((a) => (
                  <div key={a.id} className="flex justify-between gap-2 text-amber-900/80">
                    <span className="truncate">{a.guest_name || a.payer_vpa || a.received_date}</span>
                    <span className="font-mono font-semibold shrink-0">
                      {formatINR(Number(a.amount) - Number(a.amount_utilized || 0) - Number(a.amount_refunded || 0))}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
