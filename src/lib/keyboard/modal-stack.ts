'use client';

import { useEffect, useRef } from 'react';

export interface ModalStackEntry {
  id: symbol;
  onEscape: () => void;
  restoreFocusTo: HTMLElement | null;
}

const overlayStack: ModalStackEntry[] = [];
let listenerAttached = false;

function handleGlobalKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  if (e.isComposing || e.keyCode === 229) return;
  if (e.defaultPrevented) return;
  if (overlayStack.length === 0) return;

  const top = overlayStack[overlayStack.length - 1];
  e.preventDefault();
  e.stopPropagation();
  top.onEscape();
}

function ensureListener() {
  if (typeof window === 'undefined' || listenerAttached) return;
  window.addEventListener('keydown', handleGlobalKeyDown);
  listenerAttached = true;
}

/**
 * Pure stack helper exposed for unit testing & deterministic LIFO overlay tracking.
 */
export function createModalStackController() {
  const stack: ModalStackEntry[] = [];
  return {
    push(entry: ModalStackEntry) {
      stack.push(entry);
    },
    pop(id: symbol): ModalStackEntry | null {
      const idx = stack.findIndex((item) => item.id === id);
      if (idx === -1) return null;
      const [removed] = stack.splice(idx, 1);
      return removed || null;
    },
    triggerTopEscape(): boolean {
      if (stack.length === 0) return false;
      const top = stack[stack.length - 1];
      top.onEscape();
      return true;
    },
    size(): number {
      return stack.length;
    },
  };
}

export function pushOverlayEntry(entry: ModalStackEntry) {
  ensureListener();
  overlayStack.push(entry);
}

export function removeOverlayEntry(id: symbol, shouldRestoreFocus = true) {
  const idx = overlayStack.findIndex((item) => item.id === id);
  if (idx === -1) return;
  const [removed] = overlayStack.splice(idx, 1);
  if (
    shouldRestoreFocus &&
    typeof window !== 'undefined' &&
    removed?.restoreFocusTo &&
    removed.restoreFocusTo.isConnected &&
    typeof removed.restoreFocusTo.focus === 'function'
  ) {
    const target = removed.restoreFocusTo;
    window.requestAnimationFrame(() => {
      if (target.isConnected) {
        try {
          target.focus({ preventScroll: true });
        } catch {
          target.focus();
        }
      }
    });
  }
}

/**
 * Registers an open modal/drawer/popover in the global LIFO Escape stack.
 * Pressing Escape closes ONLY the topmost active overlay and restores focus on close.
 */
export function useModalKeyboard(
  isOpen: boolean,
  onClose: () => void,
  options?: { restoreFocus?: boolean; enabled?: boolean }
) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const restoreFocus = options?.restoreFocus !== false;
  const enabled = options?.enabled !== false;

  useEffect(() => {
    if (!isOpen || !enabled || typeof document === 'undefined') return;

    const id = Symbol('modal-overlay');
    const previousActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    pushOverlayEntry({
      id,
      onEscape: () => onCloseRef.current(),
      restoreFocusTo: previousActive,
    });

    return () => {
      removeOverlayEntry(id, restoreFocus);
    };
  }, [isOpen, enabled, restoreFocus]);
}
