'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { useI18n } from '@/lib/i18n/context';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import {
  Plus,
  Edit2,
  Trash2,
  RefreshCw,
  Tag,
  X,
  AlertCircle,
  CheckCircle2,
  Info,
  GitMerge,
} from 'lucide-react';

interface ExpenseCategoryRow {
  id: string;
  name: string;
  name_hi: string | null;
  display_order: number;
  is_active: boolean;
  usageCount: number;
}

export function ExpenseCategoriesManager() {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState<ExpenseCategoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Add/Edit modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ExpenseCategoryRow | null>(null);
  const [name, setName] = useState('');
  const [nameHi, setNameHi] = useState('');
  const [displayOrder, setDisplayOrder] = useState('50');
  const [saving, setSaving] = useState(false);

  // Merge/Delete modal
  const [deletingRow, setDeletingRow] = useState<ExpenseCategoryRow | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [deleting, setDeleting] = useState(false);

  useModalKeyboard(modalOpen, () => {
    if (!saving) setModalOpen(false);
  });
  useModalKeyboard(Boolean(deletingRow), () => {
    if (!deleting) setDeletingRow(null);
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/finance/expense-categories', { credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load categories');
      setRows(data.categories || []);
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to load categories' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const openAdd = () => {
    setEditing(null);
    setName('');
    setNameHi('');
    setDisplayOrder('50');
    setModalOpen(true);
  };

  const openEdit = (r: ExpenseCategoryRow) => {
    setEditing(r);
    setName(r.name);
    setNameHi(r.name_hi || '');
    setDisplayOrder(String(r.display_order ?? 50));
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      const url = editing
        ? `/api/admin/finance/expense-categories/${editing.id}`
        : '/api/admin/finance/expense-categories';
      const method = editing ? 'PATCH' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          name: name.trim(),
          name_hi: nameHi.trim(),
          display_order: Number(displayOrder) || 50,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save');
      setModalOpen(false);
      setBanner({
        type: 'success',
        text: editing
          ? t('adminSettings.expenseCategories.updated')
          : t('adminSettings.expenseCategories.created'),
      });
      await load();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to save' });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (r: ExpenseCategoryRow) => {
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/finance/expense-categories/${r.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ is_active: !r.is_active }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update status');
      await load();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to update status' });
    }
  };

  const confirmDeleteOrMerge = async () => {
    if (!deletingRow) return;
    setDeleting(true);
    setBanner(null);
    try {
      const qs = deletingRow.usageCount > 0 && mergeTargetId ? `?mergeInto=${encodeURIComponent(mergeTargetId)}` : '';
      const res = await fetch(`/api/admin/finance/expense-categories/${deletingRow.id}${qs}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete');
      setDeletingRow(null);
      setMergeTargetId('');
      setBanner({ type: 'success', text: t('adminSettings.expenseCategories.deleted') });
      await load();
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to delete' });
    } finally {
      setDeleting(false);
    }
  };

  const mergeOptions = useMemo(
    () =>
      rows
        .filter((r) => deletingRow && r.id !== deletingRow.id && r.is_active !== false)
        .map((r) => ({
          value: r.id,
          label: locale === 'hi' && r.name_hi ? r.name_hi : r.name,
        })),
    [rows, deletingRow, locale]
  );

  return (
    <Card className="border-stone-200">
      <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-stone-100">
        <div>
          <CardTitle className="text-base font-bold text-stone-900 flex items-center gap-2">
            <Tag className="h-4 w-4 text-amber-600" />
            {t('adminSettings.expenseCategories.title')}
          </CardTitle>
          <CardDescription className="text-xs text-stone-500">
            {t('adminSettings.expenseCategories.subtitle')}
          </CardDescription>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
          <Button size="sm" variant="amber" onClick={openAdd} className="gap-1.5">
            <Plus className="h-3.5 w-3.5" />
            {t('adminSettings.expenseCategories.addBtn')}
          </Button>
        </div>
      </CardHeader>

      <CardContent className="p-4 space-y-3">
        <div className="rounded-xl bg-amber-50/70 border border-amber-200 p-2.5 text-xs text-amber-900 flex items-center gap-2">
          <Info className="h-4 w-4 text-amber-600 shrink-0" />
          <span>{t('adminSettings.expenseCategories.fuelReminder')}</span>
        </div>

        {banner && (
          <div
            className={`p-2.5 rounded-xl text-xs font-medium flex items-center gap-2 border ${
              banner.type === 'success'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-rose-50 text-rose-800 border-rose-200'
            }`}
          >
            {banner.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
        )}

        <div className="overflow-x-auto text-xs">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-stone-200 text-stone-500 font-semibold bg-stone-50/70">
                <th className="py-2.5 px-3">{t('adminSettings.expenseCategories.colName')}</th>
                <th className="py-2.5 px-3">{t('adminSettings.expenseCategories.colNameHi')}</th>
                <th className="py-2.5 px-3 text-center">{t('adminSettings.expenseCategories.colOrder')}</th>
                <th className="py-2.5 px-3 text-center">{t('adminSettings.expenseCategories.colUsage')}</th>
                <th className="py-2.5 px-3 text-center">{t('adminSettings.expenseCategories.colStatus')}</th>
                <th className="py-2.5 px-3 text-right">{t('adminSettings.expenseCategories.colActions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {rows.map((r) => (
                <tr key={r.id} className={r.is_active === false ? 'opacity-60 bg-stone-50/40' : 'hover:bg-stone-50/70'}>
                  <td className="py-2.5 px-3 font-semibold text-stone-900">{r.name}</td>
                  <td className="py-2.5 px-3 text-stone-700">{r.name_hi || '—'}</td>
                  <td className="py-2.5 px-3 text-center font-mono text-stone-600">{r.display_order}</td>
                  <td className="py-2.5 px-3 text-center">
                    <Badge variant={r.usageCount > 0 ? 'info' : 'outline'} className="font-mono text-[10px]">
                      {r.usageCount}
                    </Badge>
                  </td>
                  <td className="py-2.5 px-3 text-center">
                    <button
                      type="button"
                      onClick={() => handleToggleActive(r)}
                      className="cursor-pointer"
                    >
                      <Badge variant={r.is_active !== false ? 'success' : 'outline'}>
                        {r.is_active !== false ? t('statuses.active') : t('statuses.inactive')}
                      </Badge>
                    </button>
                  </td>
                  <td className="py-2.5 px-3 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      <Button variant="outline" size="sm" onClick={() => openEdit(r)} className="h-7 px-2 text-[11px]">
                        <Edit2 className="h-3 w-3" />
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setDeletingRow(r);
                          setMergeTargetId('');
                        }}
                        className="h-7 px-2 text-[11px] text-rose-600 border-rose-200 hover:bg-rose-50"
                      >
                        {r.usageCount > 0 ? <GitMerge className="h-3 w-3" /> : <Trash2 className="h-3 w-3" />}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>

      {/* Add/Edit Modal */}
      {modalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-stone-200 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-stone-100 bg-stone-50">
              <h3 className="text-sm font-bold text-stone-900">
                {editing ? t('adminSettings.expenseCategories.editTitle') : t('adminSettings.expenseCategories.addTitle')}
              </h3>
              <button type="button" onClick={() => setModalOpen(false)} className="p-1 rounded hover:bg-stone-200/50 cursor-pointer">
                <X className="h-4 w-4 text-stone-500" />
              </button>
            </div>
            <form onSubmit={handleSave} className="p-5 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-stone-700 mb-1">
                  {t('adminSettings.expenseCategories.colName')} *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-stone-300 text-stone-900"
                />
              </div>
              <div>
                <label className="block font-semibold text-stone-700 mb-1">
                  {t('adminSettings.expenseCategories.colNameHi')}
                </label>
                <input
                  type="text"
                  value={nameHi}
                  onChange={(e) => setNameHi(e.target.value)}
                  placeholder={t('adminSettings.expenseCategories.autoHindiHint')}
                  className="w-full px-3 py-2 rounded-lg border border-stone-300 text-stone-900"
                />
              </div>
              <div>
                <label className="block font-semibold text-stone-700 mb-1">
                  {t('adminSettings.expenseCategories.colOrder')}
                </label>
                <input
                  type="number"
                  value={displayOrder}
                  onChange={(e) => setDisplayOrder(e.target.value)}
                  className="w-28 px-3 py-2 rounded-lg border border-stone-300 font-mono text-stone-900"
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

      {/* Delete / Merge Modal */}
      {deletingRow && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-stone-200 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-stone-100 bg-rose-50/70">
              <h3 className="text-sm font-bold text-stone-900">
                {deletingRow.usageCount > 0
                  ? t('adminSettings.expenseCategories.mergeTitle')
                  : t('adminSettings.expenseCategories.deleteTitle')}
              </h3>
              <button type="button" onClick={() => setDeletingRow(null)} className="p-1 rounded hover:bg-stone-200/50 cursor-pointer">
                <X className="h-4 w-4 text-stone-500" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              {deletingRow.usageCount > 0 ? (
                <>
                  <p className="text-stone-700">
                    {t('adminSettings.expenseCategories.mergeWarning', {
                      name: deletingRow.name,
                      count: deletingRow.usageCount,
                    })}
                  </p>
                  <SearchableSelect
                    options={mergeOptions}
                    value={mergeTargetId}
                    onChange={(v) => setMergeTargetId(String(v || ''))}
                    placeholder={t('adminSettings.expenseCategories.selectMergeTarget')}
                    size="sm"
                  />
                </>
              ) : (
                <p className="text-stone-700">
                  {t('adminSettings.expenseCategories.deleteWarning', { name: deletingRow.name })}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setDeletingRow(null)}>
                  {t('common.actions.cancel')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={deleting || (deletingRow.usageCount > 0 && !mergeTargetId)}
                  onClick={confirmDeleteOrMerge}
                  className="bg-rose-600 hover:bg-rose-700 text-white font-semibold"
                >
                  {deletingRow.usageCount > 0
                    ? t('adminSettings.expenseCategories.mergeDeleteBtn')
                    : t('common.actions.delete')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
