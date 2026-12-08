'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface UseListKeyboardNavOptions {
  itemCount: number;
  isOpen: boolean;
  onSelect: (index: number) => void;
  onClose?: () => void;
  initialIndex?: number;
  loop?: boolean;
  resetOnCountChange?: boolean;
}

export function isImeComposing(e: { nativeEvent?: KeyboardEvent; isComposing?: boolean; keyCode?: number }): boolean {
  const native = e.nativeEvent ?? e;
  return Boolean(native?.isComposing || (native as any)?.keyCode === 229);
}

/**
 * Checks whether keyboard focus is inside an editable form field where plain character
 * navigation keys (Space, ArrowLeft/ArrowRight, Home/End, typing) must keep native behavior.
 */
export function isTextEditingElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  if (typeof HTMLElement !== 'undefined' && !(target instanceof HTMLElement)) return false;
  const el = target as { tagName?: string; type?: string; isContentEditable?: boolean };
  if (typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el.type || 'text').toLowerCase();
    return !['button', 'submit', 'reset', 'checkbox', 'radio'].includes(type);
  }
  return Boolean(el.isContentEditable);
}

/**
 * Pure index stepper for ArrowDown/ArrowUp testing & deterministic keyboard nav.
 */
export function stepListIndex(current: number, direction: 1 | -1, count: number, loop = true): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) {
    return direction === 1 ? 0 : count - 1;
  }
  const next = current + direction;
  if (next >= count) return loop ? 0 : count - 1;
  if (next < 0) return loop ? count - 1 : 0;
  return next;
}

/**
 * Reusable ArrowUp/ArrowDown + Enter + Escape list/combobox keyboard navigation hook.
 * Automatically scrolls the highlighted row into view (`block: 'nearest'`).
 */
export function useListKeyboardNav({
  itemCount,
  isOpen,
  onSelect,
  onClose,
  initialIndex = 0,
  loop = true,
  resetOnCountChange = true,
}: UseListKeyboardNavOptions) {
  const [highlightedIndex, setHighlightedIndex] = useState<number>(() =>
    itemCount > 0 ? Math.min(initialIndex, itemCount - 1) : -1
  );
  const listContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setHighlightedIndex(itemCount > 0 ? Math.min(Math.max(initialIndex, 0), itemCount - 1) : -1);
  }, [isOpen, initialIndex]);

  useEffect(() => {
    if (!isOpen || !resetOnCountChange) return;
    setHighlightedIndex((prev) => {
      if (itemCount <= 0) return -1;
      if (prev < 0 || prev >= itemCount) return 0;
      return prev;
    });
  }, [itemCount, isOpen, resetOnCountChange]);

  const scrollHighlightedIntoView = useCallback((idx: number) => {
    if (idx < 0 || !listContainerRef.current) return;
    const el = listContainerRef.current.querySelector<HTMLElement>(`[data-kbd-index="${idx}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (!isOpen) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightedIndex((prev) => {
          const next = stepListIndex(prev, 1, itemCount, loop);
          window.requestAnimationFrame(() => scrollHighlightedIntoView(next));
          return next;
        });
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightedIndex((prev) => {
          const next = stepListIndex(prev, -1, itemCount, loop);
          window.requestAnimationFrame(() => scrollHighlightedIntoView(next));
          return next;
        });
        return;
      }

      if (e.key === 'Enter') {
        if (itemCount > 0 && highlightedIndex >= 0 && highlightedIndex < itemCount) {
          e.preventDefault();
          e.stopPropagation();
          onSelect(highlightedIndex);
        }
        return;
      }

      if (e.key === 'Escape') {
        if (onClose) {
          e.preventDefault();
          e.stopPropagation();
          e.nativeEvent?.stopPropagation?.();
          onClose();
        }
      }
    },
    [isOpen, itemCount, highlightedIndex, loop, onSelect, onClose, scrollHighlightedIntoView]
  );

  return {
    highlightedIndex,
    setHighlightedIndex,
    listContainerRef,
    handleKeyDown,
  };
}

/**
 * ArrowLeft / ArrowRight + Enter / Space keyboard handler for horizontal/wrapped tab bars.
 */
export function handleTabListKeyDown<T extends string>(
  e: React.KeyboardEvent,
  tabKeys: readonly T[],
  currentKey: T,
  onChange: (next: T) => void
) {
  if (isImeComposing(e)) return;
  if (tabKeys.length === 0) return;

  const idx = tabKeys.indexOf(currentKey);
  const focusTab = (container: EventTarget & HTMLElement, key: T, nextIndex: number) => {
    const byAttr = container.querySelector<HTMLElement>(`[data-tab-key="${key}"]`);
    if (byAttr) {
      byAttr.focus();
      return;
    }
    const byRole = container.querySelectorAll<HTMLElement>('[role="tab"]')[nextIndex];
    byRole?.focus();
  };
  if (e.key === 'ArrowRight') {
    e.preventDefault();
    const nextIdx = (idx + 1) % tabKeys.length;
    const next = tabKeys[nextIdx];
    onChange(next);
    focusTab(e.currentTarget as HTMLElement, next, nextIdx);
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    const nextIdx = (idx - 1 + tabKeys.length) % tabKeys.length;
    const next = tabKeys[nextIdx];
    onChange(next);
    focusTab(e.currentTarget as HTMLElement, next, nextIdx);
  } else if (e.key === 'Home') {
    e.preventDefault();
    const first = tabKeys[0];
    onChange(first);
    focusTab(e.currentTarget as HTMLElement, first, 0);
  } else if (e.key === 'End') {
    e.preventDefault();
    const lastIdx = tabKeys.length - 1;
    const last = tabKeys[lastIdx];
    onChange(last);
    focusTab(e.currentTarget as HTMLElement, last, lastIdx);
  }
}

/**
 * Handles ArrowUp / ArrowDown / Home / End navigation and Enter / Space activation
 * for focusable interactive table rows and accordion headers marked with `data-kbd-row="true"`.
 * Never triggers activation when focus is on a nested interactive element (Edit/Delete button, link, input).
 */
export function handleInteractiveRowKeyDown(
  e: React.KeyboardEvent<HTMLElement>,
  onActivate?: () => void,
  rowSelector = '[data-kbd-row="true"]'
) {
  if (isImeComposing(e)) return;

  const isSelf = e.target === e.currentTarget;
  if (!isSelf) {
    if (e.target instanceof HTMLElement && e.target.closest('button, a, input, select, textarea')) {
      return;
    }
  }

  if (e.key === 'Enter' || e.key === ' ') {
    if (!onActivate) return;
    if (e.currentTarget.tagName === 'BUTTON') return;
    e.preventDefault();
    onActivate();
    return;
  }

  if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
    const scope =
      e.currentTarget.closest('tbody, [data-kbd-scope="true"], table, section, div.space-y-2, div.divide-y') ||
      e.currentTarget.parentElement;
    if (!scope) return;
    const rows = Array.from(scope.querySelectorAll<HTMLElement>(rowSelector)).filter(
      (el) => el.offsetParent !== null || el.getClientRects().length > 0
    );
    const idx = rows.indexOf(e.currentTarget as HTMLElement);
    if (idx === -1 || rows.length === 0) return;

    let nextIdx = idx;
    if (e.key === 'ArrowDown') nextIdx = Math.min(rows.length - 1, idx + 1);
    else if (e.key === 'ArrowUp') nextIdx = Math.max(0, idx - 1);
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = rows.length - 1;

    if (nextIdx !== idx || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const target = rows[nextIdx];
      target?.focus();
      target?.scrollIntoView({ block: 'nearest' });
    }
  }
}
