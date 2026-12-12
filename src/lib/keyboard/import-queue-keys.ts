import { isEventComposing, isTypingTarget } from './modal-stack';

export interface ImportQueueKeyEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  target: EventTarget | null;
}

export interface ImportQueueKeyState {
  hasStagedFiles: boolean;
  hasReadyFiles: boolean;
  isBusy: boolean;
  activeOverlayCount: number;
  hasPendingDiffApply?: boolean;
}

export type ImportQueueKeyAction = 'upload' | 'apply_diff' | 'clear' | null;

function isNonCtaInteractiveElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    getAttribute?: (name: string) => string | null;
    closest?: (sel: string) => Element | null;
  };
  if (typeof el.closest === 'function') {
    const interactive = el.closest(
      'button:not([data-import-upload-cta="true"]), a[href], [role="tab"], [role="menuitem"], summary'
    );
    if (interactive) return true;
  } else if (typeof el.tagName === 'string') {
    const tag = el.tagName.toUpperCase();
    const isUploadCta = el.getAttribute?.('data-import-upload-cta') === 'true';
    if ((tag === 'BUTTON' && !isUploadCta) || tag === 'A') {
      return true;
    }
  }
  return false;
}

/**
 * Pure keyboard decision helper for the Petpooja / Attendance multi-file Upload Queue.
 * - Ignores IME composition (keyCode 229 / isComposing)
 * - Ignores modifier combinations (Ctrl/Meta/Alt)
 * - Ignores any action while a modal overlay is active (`activeOverlayCount > 0`)
 * - Ignores text inputs, selects, textareas, contentEditable elements
 * - On Enter: never hijacks non-CTA buttons/links/tabs
 */
export function shouldHandleImportQueueKey(
  e: ImportQueueKeyEventLike,
  state: ImportQueueKeyState
): ImportQueueKeyAction {
  if (isEventComposing({ isComposing: Boolean(e.isComposing), keyCode: e.keyCode ?? 0 })) return null;
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (state.activeOverlayCount > 0) return null;
  if (isTypingTarget(e.target)) return null;

  if (e.key === 'Enter') {
    if (state.isBusy) return null;
    if (isNonCtaInteractiveElement(e.target)) return null;
    if (state.hasReadyFiles) return 'upload';
    if (state.hasPendingDiffApply) return 'apply_diff';
    return null;
  }

  if (e.key === 'Escape') {
    if (state.isBusy) return null;
    if (state.hasStagedFiles) return 'clear';
    return null;
  }

  return null;
}
