import type { PurchaseLineForm } from '@/components/purchases/PurchaseModal';
import type { Locale } from '@/locales';

export interface PurchaseInvoiceDraft {
  version: 1;
  userId: string;
  draftId: string;
  selectedVendorId: string;
  purchaseDate: string;
  businessDate?: string;
  invoiceNumber: string;
  freight: string;
  notes: string;
  lines: PurchaseLineForm[];
  savedAt: string;
}

const DRAFT_KEY_PREFIX = 'yatra:purchase_draft:';

export function getPurchaseDraftKey(userId: string): string {
  return `${DRAFT_KEY_PREFIX}${userId}`;
}

export function hasMeaningfulDraftContent(
  draft: Pick<
    PurchaseInvoiceDraft,
    'selectedVendorId' | 'invoiceNumber' | 'freight' | 'notes' | 'lines'
  > | null | undefined
): boolean {
  if (!draft) return false;
  if (Array.isArray(draft.lines) && draft.lines.length > 0) return true;
  if (draft.selectedVendorId && draft.selectedVendorId.trim() !== '') return true;
  if (draft.invoiceNumber && draft.invoiceNumber.trim() !== '') return true;
  if (draft.freight && draft.freight.trim() !== '' && Number(draft.freight) > 0) return true;
  if (draft.notes && draft.notes.trim() !== '') return true;
  return false;
}

export function loadPurchaseDraft(userId: string | null | undefined): PurchaseInvoiceDraft | null {
  if (!userId || typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(getPurchaseDraftKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.userId !== userId) return null;
    if (!Array.isArray(parsed.lines)) return null;
    if (!hasMeaningfulDraftContent(parsed)) return null;
    return parsed as PurchaseInvoiceDraft;
  } catch {
    return null;
  }
}

export function savePurchaseDraft(
  userId: string | null | undefined,
  draft: Omit<PurchaseInvoiceDraft, 'version' | 'userId' | 'savedAt'> & { savedAt?: string }
): PurchaseInvoiceDraft | null {
  if (!userId || typeof window === 'undefined') return null;
  if (!hasMeaningfulDraftContent(draft)) {
    clearPurchaseDraft(userId);
    return null;
  }
  const payload: PurchaseInvoiceDraft = {
    version: 1,
    userId,
    draftId: draft.draftId || crypto.randomUUID(),
    selectedVendorId: draft.selectedVendorId || '',
    purchaseDate: draft.purchaseDate || '',
    businessDate: draft.businessDate || draft.purchaseDate || '',
    invoiceNumber: draft.invoiceNumber || '',
    freight: draft.freight || '',
    notes: draft.notes || '',
    lines: Array.isArray(draft.lines) ? draft.lines : [],
    savedAt: draft.savedAt || new Date().toISOString(),
  };
  try {
    window.localStorage.setItem(getPurchaseDraftKey(userId), JSON.stringify(payload));
    return payload;
  } catch {
    return null;
  }
}

export function clearPurchaseDraft(userId: string | null | undefined): void {
  if (!userId || typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(getPurchaseDraftKey(userId));
  } catch {
    // ignore storage errors
  }
}

export function formatDraftRelativeTime(savedAtIso: string | null | undefined, locale: Locale = 'en'): string {
  if (!savedAtIso) return locale === 'hi' ? 'अभी' : 'just now';
  const ts = new Date(savedAtIso).getTime();
  if (!Number.isFinite(ts)) return locale === 'hi' ? 'अभी' : 'just now';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return locale === 'hi' ? 'अभी' : 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return locale === 'hi' ? `${diffMin} मिनट पहले` : `${diffMin}m ago`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return locale === 'hi' ? `${diffHr} घंटे पहले` : `${diffHr}h ago`;
  }
  const diffDays = Math.floor(diffHr / 24);
  return locale === 'hi' ? `${diffDays} दिन पहले` : `${diffDays}d ago`;
}
