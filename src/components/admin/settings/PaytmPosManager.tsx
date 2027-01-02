'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { useI18n } from '@/lib/i18n/context';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { BilingualNameInput } from '@/components/admin/BilingualNameInput';
import { CreditCard, Plus, Edit2, Trash2, RefreshCw, X, AlertCircle, CheckCircle2 } from 'lucide-react';

interface PosTerminalRow {
  pos_id: string;
  display_name_en: string;
  display_name_hi: string;
  default_channel: string;
  auto_classify_purpose: string | null;
  strict_cutover_date: string | null;
  is_active: boolean;
  txnCount: number;
}

const CHANNEL_OPTIONS = [
  { value: 'restaurant_upi', label: 'Restaurant UPI' },
  { value: 'outside_upi', label: 'Outside Counter UPI' },
  { value: 'card_machine', label: 'Card Machine' },
  { value: 'advance', label: 'Booking Advance QR' },
];

const PURPOSE_OPTIONS = [
  { value: '', label: 'None (Match Bill)' },
  { value: 'booking_advance', label: 'Booking Advance' },
];

export function PaytmPosManager() {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState<PosTerminalRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<PosTerminalRow | null>(null);
  const [posId, setPosId] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [nameHi, setNameHi] = useState('');
  const [isCustomHindi, setIsCustomHindi] = useState(false);
  const [channel, setChannel] = useState('restaurant_upi');
  const [purpose, setPurpose] = useState('');
  const [cutoverDate, setCutoverDate] = useState('2026-12-29');
  const [saving, setSaving] = useState(false);

  useModalKeyboard(modalOpen, () => {
    if (!saving) setModalOpen(false);
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/finance/paytm-pos', { credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load terminals');
      setRows(data.terminals || []);
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to load terminals' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const openAdd = () => {
    setEditing(null);
    setPosId('');
    setNameEn('');
    setNameHi('');
    setIsCustomHindi(false);
    setChannel('restaurant_upi');
    setPurpose('');
    setCutoverDate('2026-12-29');
    setModalOpen(true);
  };

  const openEdit = (r: PosTerminalRow) => {
    setEditing(r);
    setPosId(r.pos_id);
    setNameEn(r.display_name_en);
    setNameHi(r.display_name_hi || '');
    setIsCustomHindi(Boolean(r.display_name_hi && r.display_name_hi.trim()));
    setChannel(r.default_channel);
    setPurpose(r.auto_classify_purpose || '');
    setCutoverDate(r.strict_cutover_date ? String(r.strict_cutover_date).slice(0, 10) : '2026-12-29');
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      const url = editing
        ? `/api/admin/finance/paytm-pos/${encodeURIComponent(editing.pos_id)}`
        : '/api/admin/finance/paytm-pos';
      const method = editing ? 'PATCH' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          pos_id: posId.trim(),
          display_name_en: nameEn.trim(),
          display_name_hi: nameHi.trim(),
          default_channel: channel,
          auto_classify_purpose: purpose || null,
          strict_cutover_date: cutoverDate || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save terminal');
      setModalOpen(false);
      setBanner({ type: 'success', text: t('adminSettings.paytmPos.saved') });
      await load();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to save terminal' });
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (r: PosTerminalRow) => {
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/finance/paytm-pos/${encodeURIComponent(r.pos_id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ is_active: !r.is_active }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update');
      await load();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to update' });
    }
  };

  const handleDelete = async (r: PosTerminalRow) => {
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/finance/paytm-pos/${encodeURIComponent(r.pos_id)}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete');
      setBanner({ type: 'success', text: t('adminSettings.paytmPos.deleted') });
      await load();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to delete' });
    }
  };

  return (
    <Card className="border-stone-200">
      <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-stone-100">
        <div>
          <CardTitle className="text-base font-bold text-stone-900 flex items-center gap-2">
            <CreditCard className="h-4 w-4 text-sky-600" />
            {t('adminSettings.paytmPos.title')}
          </CardTitle>
          <CardDescription className="text-xs text-stone-500">
            {t('adminSettings.paytmPos.subtitle')}
          </CardDescription>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
          <Button size="sm" variant="amber" onClick={openAdd} className="gap-1.5">
            <Plus className="h-3.5 w-3.5" />
            {t('adminSettings.paytmPos.addBtn')}
          </Button>
        </div>
      </CardHeader>

      <CardContent className="p-4 space-y-3">
        {banner && (
          <div
            className={`p-2.5 rounded-xl text-xs font-medium flex items-center gap-2 border ${
              banner.type === 'success'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-rose-50 text-rose-800 border-rose-200'
            }`}
          >
            {banner.type === 'success' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
            <span>{banner.text}</span>
          </div>
        )}

        <div className="overflow-x-auto text-xs">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-stone-200 text-stone-500 font-semibold bg-stone-50/70">
                <th className="py-2.5 px-3">POS ID</th>
                <th className="py-2.5 px-3">{t('adminSettings.paytmPos.colLabel')}</th>
                <th className="py-2.5 px-3">{t('adminSettings.paytmPos.colChannel')}</th>
                <th className="py-2.5 px-3 text-center">{t('adminSettings.paytmPos.colTxns')}</th>
                <th className="py-2.5 px-3 text-center">{t('adminSettings.expenseCategories.colStatus')}</th>
                <th className="py-2.5 px-3 text-right">{t('adminSettings.expenseCategories.colActions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {rows.map((r) => (
                <tr key={r.pos_id} className={r.is_active === false ? 'opacity-60' : 'hover:bg-stone-50/70'}>
                  <td className="py-2.5 px-3 font-mono font-bold text-stone-900">{r.pos_id}</td>
                  <td className="py-2.5 px-3">
                    <div className="font-semibold text-stone-900">{r.display_name_en}</div>
                    <div className="text-[11px] text-stone-500">{r.display_name_hi}</div>
                  </td>
                  <td className="py-2.5 px-3">
                    <Badge variant="outline" className="text-[10px]">{r.default_channel}</Badge>
                    {r.auto_classify_purpose && (
                      <Badge variant="info" className="ml-1 text-[10px]">{r.auto_classify_purpose}</Badge>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-center font-mono">{r.txnCount}</td>
                  <td className="py-2.5 px-3 text-center">
                    <button type="button" onClick={() => handleToggle(r)} className="cursor-pointer">
                      <Badge variant={r.is_active ? 'success' : 'outline'}>
                        {r.is_active ? t('statuses.active') : t('statuses.inactive')}
                      </Badge>
                    </button>
                  </td>
                  <td className="py-2.5 px-3 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <Button variant="outline" size="sm" onClick={() => openEdit(r)} className="h-7 px-2">
                        <Edit2 className="h-3 w-3" />
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={r.txnCount > 0}
                        onClick={() => handleDelete(r)}
                        className="h-7 px-2 text-rose-600 border-rose-200 hover:bg-rose-50 disabled:opacity-40"
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>

      {modalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-stone-200 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-stone-100 bg-stone-50">
              <h3 className="text-sm font-bold text-stone-900">
                {editing ? t('adminSettings.paytmPos.editTitle') : t('adminSettings.paytmPos.addTitle')}
              </h3>
              <button type="button" onClick={() => setModalOpen(false)} className="p-1 rounded hover:bg-stone-200/50 cursor-pointer">
                <X className="h-4 w-4 text-stone-500" />
              </button>
            </div>
            <form onSubmit={handleSave} className="p-5 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-stone-700 mb-1">POS ID *</label>
                <input
                  type="text"
                  required
                  disabled={Boolean(editing)}
                  value={posId}
                  onChange={(e) => setPosId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-stone-300 font-mono text-stone-900 disabled:bg-stone-100"
                />
              </div>
              <BilingualNameInput
                englishName={nameEn}
                onChangeEnglish={setNameEn}
                hindiName={nameHi}
                onChangeHindi={(val, isCustom) => {
                  setNameHi(val);
                  if (isCustom !== undefined) setIsCustomHindi(isCustom);
                }}
                isCustomHindi={isCustomHindi}
                onCustomHindiChange={setIsCustomHindi}
                entityType="general"
                englishLabel={locale === 'hi' ? 'नाम (अंग्रेज़ी)' : 'English Name'}
                hindiLabel={locale === 'hi' ? 'नाम (हिंदी)' : 'Hindi Name'}
                placeholderEnglish="e.g. Dining Hall UPI"
                placeholderHindi="उदा. डाइनिंग हॉल यूपीआई"
                required
              />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-stone-700 mb-1">{t('adminSettings.paytmPos.colChannel')}</label>
                  <SearchableSelect
                    options={CHANNEL_OPTIONS.map((o) => ({
                      value: o.value,
                      label:
                        locale === 'hi'
                          ? o.value === 'restaurant_upi'
                            ? 'रेस्टोरेंट UPI'
                            : o.value === 'outside_upi'
                            ? 'बाहर काउंटर UPI'
                            : o.value === 'card_machine'
                            ? 'कार्ड मशीन'
                            : 'बुकिंग एडवांस QR'
                          : o.label,
                    }))}
                    value={channel}
                    onChange={(v) => setChannel(String(v || 'restaurant_upi'))}
                    searchable={false}
                    size="sm"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-stone-700 mb-1">
                    {locale === 'hi' ? 'ऑटो वर्गीकरण' : 'Auto Classify'}
                  </label>
                  <SearchableSelect
                    options={PURPOSE_OPTIONS.map((o) => ({
                      value: o.value,
                      label:
                        locale === 'hi'
                          ? o.value === ''
                            ? 'कोई नहीं (बिल मिलाएं)'
                            : 'बुकिंग एडवांस'
                          : o.label,
                    }))}
                    value={purpose}
                    onChange={(v) => setPurpose(String(v || ''))}
                    searchable={false}
                    size="sm"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-stone-700 mb-1">
                  {locale === 'hi' ? 'लागू होने की तारीख' : 'Strict Cutover Date'}
                </label>
                <input
                  type="date"
                  value={cutoverDate}
                  onChange={(e) => setCutoverDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-stone-300 font-mono text-stone-900"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setModalOpen(false)}>
                  {t('common.actions.cancel')}
                </Button>
                <Button type="submit" variant="amber" size="sm" disabled={saving}>
                  {saving ? t('common.actions.saving') : t('common.actions.save')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </Card>
  );
}
