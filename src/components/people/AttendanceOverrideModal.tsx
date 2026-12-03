'use client';

import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useI18n } from '@/lib/i18n/context';
import { X, ShieldAlert, AlertCircle, History, Clock } from 'lucide-react';

export interface AttendanceRowForOverride {
  employee_id: string;
  petpooja_emp_id?: number | null;
  employee_code?: string | null;
  name: string;
  status: string;
  shift_multiplier?: number | null;
  punch_in: string | null;
  punch_out: string | null;
  working_hours: string | null;
  is_admin_override?: boolean;
  original_status?: string | null;
  original_punch_in?: string | null;
  original_punch_out?: string | null;
  original_working_hours?: string | null;
  override_reason?: string | null;
  overridden_at?: string | null;
}

interface AttendanceOverrideModalProps {
  isOpen: boolean;
  onClose: () => void;
  businessDate: string;
  row: AttendanceRowForOverride | null;
  onSaved: () => void;
}

const OVERRIDE_STATUSES = ['FD', 'HD', 'Absent', '2P', 'Weekly Off', 'Leave'] as const;

export function AttendanceOverrideModal({
  isOpen,
  onClose,
  businessDate,
  row,
  onSaved,
}: AttendanceOverrideModalProps) {
  const { t } = useI18n();

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !row) return null;

  return (
    <AttendanceOverrideModalInner
      key={`${row.employee_id}-${businessDate}-${row.status}-${row.shift_multiplier ?? ''}-${row.punch_in || ''}-${row.punch_out || ''}`}
      onClose={onClose}
      businessDate={businessDate}
      row={row}
      onSaved={onSaved}
      t={t}
    />
  );
}

function AttendanceOverrideModalInner({
  onClose,
  businessDate,
  row,
  onSaved,
  t,
}: {
  onClose: () => void;
  businessDate: string;
  row: AttendanceRowForOverride;
  onSaved: () => void;
  t: (path: string, params?: Record<string, string | number | null | undefined>) => string;
}) {
  const normalizedStatus =
    row.status === '2P' || ((row.status === 'FD' || row.status === 'Present') && Number(row.shift_multiplier) >= 2)
      ? '2P'
      : row.status === 'Present'
      ? 'FD'
      : row.status === 'Half Day'
      ? 'HD'
      : (OVERRIDE_STATUSES as readonly string[]).includes(row.status)
      ? row.status
      : 'Absent';

  const [status, setStatus] = useState<string>(normalizedStatus);
  const [punchIn, setPunchIn] = useState<string>(row.punch_in || '');
  const [punchOut, setPunchOut] = useState<string>(row.punch_out || '');
  const [workingHours, setWorkingHours] = useState<string>(row.working_hours || '');
  const [reason, setReason] = useState<string>(row.override_reason || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reasonError, setReasonError] = useState<string | null>(null);

  const origStatus = row.original_status ?? row.status;
  const origPunchIn = row.original_punch_in ?? row.punch_in;
  const origPunchOut = row.original_punch_out ?? row.punch_out;
  const origHours = row.original_working_hours ?? row.working_hours;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      setReasonError(t('people.attendance.overrideModal.reasonRequired'));
      return;
    }

    setSaving(true);
    setError(null);
    setReasonError(null);

    try {
      const res = await fetch('/api/people/attendance/override', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employee_id: row.employee_id,
          business_date: businessDate,
          status,
          punch_in: punchIn.trim() || null,
          punch_out: punchOut.trim() || null,
          working_hours: workingHours.trim() || null,
          override_reason: trimmedReason,
          reason: trimmedReason,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || data.message || 'Override failed');
      }

      onSaved();
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      setError(t('people.attendance.overrideModal.saveFailed', { error: msg }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-4 backdrop-blur-xs overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="attendance-override-title"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl border border-stone-200 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-stone-200 bg-stone-50 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-lg bg-amber-100 text-amber-800 shrink-0">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 id="attendance-override-title" className="text-base font-bold text-stone-900 truncate">
                {t('people.attendance.overrideModal.title')}
              </h2>
              <p className="text-[11px] text-stone-500">
                {t('people.attendance.overrideModal.subtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label={t('people.attendance.overrideModal.cancel')}
            className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-200/60"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto overscroll-contain p-5 space-y-4 text-xs">
          {error && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 flex items-center gap-2"
            >
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
              <span>{error}</span>
            </div>
          )}

          {/* Employee & Business Date */}
          <div className="rounded-xl border border-stone-200 bg-stone-50 p-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-[11px] text-stone-500 block">
                {t('people.attendance.overrideModal.employee')}
              </span>
              <div className="font-bold text-stone-900 text-sm flex items-center gap-1.5">
                <span>{row.name}</span>
                {row.petpooja_emp_id && (
                  <span className="font-mono text-[11px] font-semibold bg-white border border-stone-200 px-1.5 py-0.5 rounded">
                    #{row.petpooja_emp_id}
                  </span>
                )}
              </div>
            </div>
            <div className="text-right">
              <span className="text-[11px] text-stone-500 block">
                {t('people.attendance.overrideModal.businessDate')}
              </span>
              <span className="font-mono font-bold text-stone-900">{businessDate}</span>
            </div>
          </div>

          {/* Preserved Original Attendo Values */}
          <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-amber-900 flex items-center gap-1.5">
                <History className="h-3.5 w-3.5 text-amber-700" />
                {t('people.attendance.overrideModal.originalValues')}
              </span>
              {row.is_admin_override && (
                <Badge variant="warning" className="text-[10px]">
                  {t('people.attendance.editedByAdmin')}
                </Badge>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
              <div>
                <span className="text-stone-500 block">{t('people.attendance.origStatus')}</span>
                <span className="font-semibold text-stone-900">{origStatus || '—'}</span>
              </div>
              <div>
                <span className="text-stone-500 block">{t('people.attendance.origPunchIn')}</span>
                <span className="font-mono text-stone-900">{origPunchIn || '—'}</span>
              </div>
              <div>
                <span className="text-stone-500 block">{t('people.attendance.origPunchOut')}</span>
                <span className="font-mono text-stone-900">{origPunchOut || '—'}</span>
              </div>
              <div>
                <span className="text-stone-500 block">{t('people.attendance.origHours')}</span>
                <span className="font-mono text-stone-900">{origHours || '—'}</span>
              </div>
            </div>
          </div>

          {/* Editable Fields */}
          <div className="space-y-3">
            <div>
              <label htmlFor="override-status" className="block font-semibold text-stone-700 mb-1">
                {t('people.attendance.overrideModal.status')}
              </label>
              <select
                id="override-status"
                name="status"
                autoFocus
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-semibold text-stone-900 focus:border-amber-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/30"
              >
                {OVERRIDE_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {t(`people.attendance.overrideModal.statuses.${st}`)}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="override-punch-in" className="block font-semibold text-stone-700 mb-1">
                  {t('people.attendance.overrideModal.punchIn')}
                </label>
                <input
                  id="override-punch-in"
                  name="punch_in"
                  type="text"
                  value={punchIn}
                  onChange={(e) => setPunchIn(e.target.value)}
                  placeholder={t('people.attendance.overrideModal.punchInPlaceholder')}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 font-mono text-stone-900 focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="override-punch-out" className="block font-semibold text-stone-700 mb-1">
                  {t('people.attendance.overrideModal.punchOut')}
                </label>
                <input
                  id="override-punch-out"
                  name="punch_out"
                  type="text"
                  value={punchOut}
                  onChange={(e) => setPunchOut(e.target.value)}
                  placeholder={t('people.attendance.overrideModal.punchOutPlaceholder')}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 font-mono text-stone-900 focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="override-working-hours" className="block font-semibold text-stone-700 mb-1">
                  {t('people.attendance.overrideModal.workingHours')}
                </label>
                <input
                  id="override-working-hours"
                  name="working_hours"
                  type="text"
                  value={workingHours}
                  onChange={(e) => setWorkingHours(e.target.value)}
                  placeholder={t('people.attendance.overrideModal.workingHoursPlaceholder')}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 font-mono text-stone-900 focus:border-amber-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="override-reason" className="block font-semibold text-stone-700 mb-1">
                {t('people.attendance.overrideModal.reason')}
              </label>
              <textarea
                id="override-reason"
                name="override_reason"
                rows={3}
                required
                aria-invalid={reasonError ? 'true' : undefined}
                aria-describedby={reasonError ? 'override-reason-error' : 'override-admin-note'}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (reasonError && e.target.value.trim()) setReasonError(null);
                }}
                placeholder={t('people.attendance.overrideModal.reasonPlaceholder')}
                className={`w-full rounded-lg border px-3 py-2 text-stone-900 focus:outline-none ${
                  reasonError
                    ? 'border-rose-400 focus:border-rose-500'
                    : 'border-stone-300 focus:border-amber-500'
                }`}
              />
              {reasonError && (
                <p id="override-reason-error" role="alert" className="text-[11px] text-rose-600 mt-1 font-medium">
                  {reasonError}
                </p>
              )}
            </div>
          </div>

          <div
            id="override-admin-note"
            className="rounded-lg border border-stone-200 bg-stone-50 p-2.5 text-[11px] text-stone-600 flex items-start gap-2"
          >
            <Clock className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
            <span>{t('people.attendance.overrideModal.adminOnlyNotice')}</span>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-2 pt-3 border-t border-stone-100">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={saving}
            >
              {t('people.attendance.overrideModal.cancel')}
            </Button>
            <Button
              type="submit"
              variant="amber"
              size="sm"
              disabled={saving}
            >
              {saving
                ? t('people.attendance.overrideModal.saving')
                : t('people.attendance.overrideModal.save')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
