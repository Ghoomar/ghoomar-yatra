'use client';

import { type RefObject, useEffect, useRef } from 'react';

export interface ModalStackEntry {
  id: symbol;
  onEscape: () => void;
  restoreFocusTo: HTMLElement | null;
  containerRef?: RefObject<HTMLElement | null>;
  trapFocus?: boolean;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const overlayStack: ModalStackEntry[] = [];
let listenerAttached = false;

export function isTypingTarget(target: EventTarget | null): boolean {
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

export function isEventComposing(e: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>): boolean {
  return Boolean(e.isComposing || e.keyCode === 229);
}

export function getActiveOverlayCount(): number {
  return overlayStack.length;
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => {
    if (el.getAttribute('aria-hidden') === 'true') return false;
    if (el.tabIndex < 0) return false;
    return el.offsetParent !== null || el.getClientRects().length > 0;
  });
}

export function findTopmostDialogContainer(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const nodes = Array.from(
    document.querySelectorAll<HTMLElement>('[role="dialog"], [aria-modal="true"], div.fixed.inset-0')
  );
  for (let i = nodes.length - 1; i >= 0; i--) {
    const el = nodes[i];
    if (el.offsetParent !== null || el.getClientRects().length > 0) {
      return el;
    }
  }
  return null;
}

function handleGlobalKeyDown(e: KeyboardEvent) {
  if (isEventComposing(e)) return;

  // Global Ctrl+Enter / Cmd+Enter form submission inside any open form (including textareas)
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.altKey) {
    const active = document.activeElement;
    if (active instanceof HTMLElement) {
      const form = active.closest('form');
      if (form) {
        const submitBtn = Array.from(form.querySelectorAll<HTMLButtonElement>('button[type="submit"], input[type="submit"]'))
          .find((btn) => !btn.disabled && (btn.offsetParent !== null || btn.getClientRects().length > 0));
        if (submitBtn) {
          e.preventDefault();
          e.stopPropagation();
          if (typeof form.requestSubmit === 'function') {
            form.requestSubmit(submitBtn);
          } else {
            submitBtn.click();
          }
          return;
        }
      }
    }
  }

  // Strictly topmost-only LIFO Escape handling
  if (e.key === 'Escape') {
    if (e.defaultPrevented || overlayStack.length === 0) return;
    const top = overlayStack[overlayStack.length - 1];
    e.preventDefault();
    e.stopPropagation();
    top.onEscape();
    return;
  }

  // Focus trap inside the active topmost modal/drawer when Tab / Shift+Tab is pressed
  if (e.key === 'Tab' && overlayStack.length > 0 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const top = overlayStack[overlayStack.length - 1];
    if (top.trapFocus === false) return;
    const container = top.containerRef?.current || findTopmostDialogContainer();
    if (!container) return;

    const focusables = getFocusableElements(container);
    if (focusables.length === 0) {
      e.preventDefault();
      container.focus?.();
      return;
    }

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;

    if (!active || !container.contains(active)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
      return;
    }

    if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    } else if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    }
  }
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

export interface UseModalKeyboardOptions {
  restoreFocus?: boolean;
  enabled?: boolean;
  trapFocus?: boolean;
  autoFocus?: boolean;
  containerRef?: RefObject<HTMLElement | null>;
}

/**
 * Registers an open modal/drawer/popover in the global LIFO Escape stack,
 * traps Tab/Shift+Tab inside the topmost dialog, auto-focuses the initial control if
 * focus is outside the dialog, and restores focus cleanly to the opener on close.
 */
export function useModalKeyboard(
  isOpen: boolean,
  onClose: () => void,
  options?: UseModalKeyboardOptions
) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const restoreFocus = options?.restoreFocus !== false;
  const enabled = options?.enabled !== false;
  const trapFocus = options?.trapFocus !== false;
  const autoFocus = options?.autoFocus !== false;
  const containerRef = options?.containerRef;

  useEffect(() => {
    if (!isOpen || !enabled || typeof document === 'undefined') return;

    const id = Symbol('modal-overlay');
    const previousActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    pushOverlayEntry({
      id,
      onEscape: () => onCloseRef.current(),
      restoreFocusTo: previousActive,
      containerRef,
      trapFocus,
    });

    if (autoFocus && trapFocus) {
      window.requestAnimationFrame(() => {
        const container = containerRef?.current || findTopmostDialogContainer();
        if (!container) return;
        const active = document.activeElement as HTMLElement | null;
        if (active && container.contains(active) && active !== container) return;

        const explicitAuto = container.querySelector<HTMLElement>('[autofocus], [data-autofocus="true"]');
        if (explicitAuto && (explicitAuto.offsetParent !== null || explicitAuto.getClientRects().length > 0)) {
          explicitAuto.focus();
          return;
        }
        const preferredInput = container.querySelector<HTMLElement>(
          'input:not([disabled]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea:not([disabled])'
        );
        if (preferredInput && (preferredInput.offsetParent !== null || preferredInput.getClientRects().length > 0)) {
          preferredInput.focus();
          return;
        }
        const focusables = getFocusableElements(container);
        if (focusables[0]) {
          focusables[0].focus();
        }
      });
    }

    return () => {
      removeOverlayEntry(id, restoreFocus);
    };
  }, [isOpen, enabled, restoreFocus, trapFocus, autoFocus, containerRef]);
}

export const useDialogKeyboard = useModalKeyboard;
