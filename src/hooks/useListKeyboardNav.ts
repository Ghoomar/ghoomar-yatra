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
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'TEXTAREA') return true;
  if (tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = ((target as HTMLInputElement).type || 'text').toLowerCase();
    return !['button', 'submit', 'reset', 'checkbox', 'radio'].includes(type);
  }
  return Boolean(target.isContentEditable);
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
  if (e.key === 'ArrowRight') {
    e.preventDefault();
    const next = tabKeys[(idx + 1) % tabKeys.length];
    onChange(next);
    (e.currentTarget.querySelector<HTMLElement>(`[data-tab-key="${next}"]`))?.focus();
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    const next = tabKeys[(idx - 1 + tabKeys.length) % tabKeys.length];
    onChange(next);
    (e.currentTarget.querySelector<HTMLElement>(`[data-tab-key="${next}"]`))?.focus();
  } else if (e.key === 'Home') {
    e.preventDefault();
    const first = tabKeys[0];
    onChange(first);
    (e.currentTarget.querySelector<HTMLElement>(`[data-tab-key="${first}"]`))?.focus();
  } else if (e.key === 'End') {
    e.preventDefault();
    const last = tabKeys[tabKeys.length - 1];
    onChange(last);
    (e.currentTarget.querySelector<HTMLElement>(`[data-tab-key="${last}"]`))?.focus();
  }
}
