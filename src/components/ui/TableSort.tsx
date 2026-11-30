'use client';

import { useState, type ReactNode } from 'react';

export function useTableSort(initial = '', ascending = true) {
  const [sort, setSort] = useState({ field: initial, ascending });
  return { ...sort, change: (field: string) => setSort(prev => ({ field, ascending: prev.field === field ? !prev.ascending : true })) };
}

export function SortHeader({ field, sort, children, className = '' }: {
  field: string; sort: ReturnType<typeof useTableSort>; children: ReactNode; className?: string;
}) {
  const active = field === sort.field;
  return <th scope="col" aria-sort={active ? (sort.ascending ? 'ascending' : 'descending') : 'none'} className={className}>
    <button type="button" onClick={() => sort.change(field)} className="inline-flex items-center gap-1 rounded hover:text-amber-800">
      {children}<span aria-hidden="true" className={active ? 'text-amber-700' : 'text-stone-400'}>{active ? (sort.ascending ? '↑' : '↓') : '↕'}</span>
    </button>
  </th>;
}

export function ordered<T>(rows: T[], sort: { field: string; ascending: boolean }, value: (row: T) => number | string | null | undefined) {
  if (!sort.field) return rows;
  return [...rows].sort((a,b) => {
    const x = value(a), y = value(b);
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    const cmp = typeof x === 'number' && typeof y === 'number' ? x-y : String(x).localeCompare(String(y), undefined, { numeric: true });
    return sort.ascending ? cmp : -cmp;
  });
}
