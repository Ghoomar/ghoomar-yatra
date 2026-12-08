'use client';

import React, { useState, useEffect } from 'react';
import { Button } from '@/components/ui/Button';

import { BilingualNameInput } from '@/components/admin/BilingualNameInput';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';

interface ParentCategoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  parentCategory?: {
    id: string;
    name: string;
    name_hi?: string | null;
    color?: string | null;
    display_order: number;
    is_active: boolean;
  } | null;
}

const PRESET_COLORS = [
  { name: 'Amber', hex: '#d97706' },
  { name: 'Orange', hex: '#ea580c' },
  { name: 'Yellow', hex: '#ca8a04' },
  { name: 'Red', hex: '#dc2626' },
  { name: 'Rose', hex: '#e11d48' },
  { name: 'Sky Blue', hex: '#0284c7' },
  { name: 'Emerald', hex: '#16a34a' },
  { name: 'Purple', hex: '#7c3aed' },
  { name: 'Brown', hex: '#92400e' },
  { name: 'Teal', hex: '#0d9488' },
];

export function ParentCategoryModal({
  isOpen,
  onClose,
  onSuccess,
  parentCategory,
}: ParentCategoryModalProps) {
  const [name, setName] = useState('');
  const [nameHi, setNameHi] = useState('');
  const [color, setColor] = useState('#d97706');
  const [displayOrder, setDisplayOrder] = useState<number>(0);
  const [isActive, setIsActive] = useState(true);

  useModalKeyboard(isOpen, onClose);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (parentCategory) {
      setName(parentCategory.name);
      setNameHi(parentCategory.name_hi || '');
      setColor(parentCategory.color || '#d97706');
      setDisplayOrder(parentCategory.display_order || 0);
      setIsActive(parentCategory.is_active !== false);
    } else {
      setName('');
      setNameHi('');
      setColor('#d97706');
      setDisplayOrder(0);
      setIsActive(true);
    }
    setError(null);
  }, [parentCategory, isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Please provide a Parent Category name.');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const url = '/api/admin/menu/parents';
      const method = parentCategory ? 'PUT' : 'POST';
      const payload: any = {
        name: name.trim(),
        name_hi: nameHi && nameHi.trim() ? nameHi.trim() : null,
        color: color.trim(),
        display_order: Number(displayOrder) || 0,
        is_active: isActive,
      };
      if (parentCategory) {
        payload.id = parentCategory.id;
      }

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Failed to save Parent Category.');
      }

      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
      <div className="bg-white rounded-2xl shadow-xl border border-stone-200 w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        <div className="px-6 py-4 border-b border-stone-100 flex items-center justify-between bg-stone-50/50">
          <div>
            <h3 className="font-bold text-stone-900 text-sm">
              {parentCategory ? 'Edit Parent Category' : 'New Parent Category'}
            </h3>
            <p className="text-[11px] text-stone-500 mt-0.5">
              Top-level reporting & operational group
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-stone-400 hover:text-stone-700 text-base font-bold p-1 rounded-md"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs font-medium">
              {error}
            </div>
          )}

          <BilingualNameInput
            englishName={name}
            onChangeEnglish={setName}
            hindiName={nameHi}
            onChangeHindi={(val) => setNameHi(val)}
            entityType="category"
            englishLabel="Parent Category Name (English)"
            hindiLabel="Parent Category Name (Hindi)"
            placeholderEnglish="e.g. Rajasthani, Beverages, Indian"
            placeholderHindi="उदा. राजस्थानी, बेवरेज, भारतीय भोजन"
            required
          />

          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Reporting & Chart Colour
            </label>
            <div className="flex items-center gap-2 mb-2">
              <div
                className="w-7 h-7 rounded-lg border border-stone-300 shrink-0 shadow-inner"
                style={{ backgroundColor: color }}
              />
              <input
                type="text"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                placeholder="#d97706"
                className="w-24 rounded-xl border border-stone-200 px-2.5 py-1 text-xs font-mono uppercase bg-stone-50/30"
              />
              <input
                type="color"
                value={color.startsWith('#') && color.length === 7 ? color : '#d97706'}
                onChange={(e) => setColor(e.target.value)}
                className="w-7 h-7 rounded-lg cursor-pointer border border-stone-200 bg-transparent p-0"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {PRESET_COLORS.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  onClick={() => setColor(c.hex)}
                  className={`w-5 h-5 rounded-md border transition-all ${
                    color.toLowerCase() === c.hex.toLowerCase()
                      ? 'ring-2 ring-stone-900 ring-offset-1 border-transparent scale-110'
                      : 'border-stone-200 hover:scale-105'
                  }`}
                  style={{ backgroundColor: c.hex }}
                  title={c.name}
                />
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Display Order
              </label>
              <input
                type="number"
                value={displayOrder}
                onChange={(e) => setDisplayOrder(parseInt(e.target.value, 10) || 0)}
                className="w-full rounded-xl border border-stone-200 px-3 py-2 text-xs focus:border-amber-500 focus:outline-none bg-stone-50/30"
              />
            </div>
            <div className="flex flex-col justify-end">
              <label className="flex items-center gap-2 text-xs font-semibold text-stone-700 cursor-pointer py-2">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="rounded text-amber-600 focus:ring-amber-500 h-4 w-4"
                />
                <span>Active Status</span>
              </label>
            </div>
          </div>

          <div className="pt-3 border-t border-stone-100 flex items-center justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={loading}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={loading}>
              {loading ? 'Saving...' : parentCategory ? 'Update' : 'Create'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
