'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Search, Command, Keyboard, CornerDownLeft, ArrowRight, X } from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { useAppRole } from '@/components/layout/AppShell';
import { getActiveOverlayCount, isEventComposing, isTypingTarget, useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { useListKeyboardNav } from '@/hooks/useListKeyboardNav';

interface PaletteItem {
  id: string;
  href: string;
  titleKey: string;
  fallbackTitle: string;
  hiTitle: string;
  sectionKey: string;
  keywords: string;
  permission?: string | string[];
}

const PALETTE_ITEMS: PaletteItem[] = [
  { id: 'dashboard', href: '/dashboard', titleKey: 'navigation.items.dashboard', fallbackTitle: 'Dashboard', hiTitle: 'डैशबोर्ड', sectionKey: 'navigation.sections.commandCenter', keywords: 'home command overview', permission: 'dashboard.view' },
  { id: 'daily-ops', href: '/operations/daily', titleKey: 'navigation.items.dailyOperations', fallbackTitle: 'Daily Operations', hiTitle: 'दैनिक काम', sectionKey: 'navigation.sections.operations', keywords: 'daily shift checklist', permission: 'operations.daily' },
  { id: 'daily-sales', href: '/finance/sales', titleKey: 'navigation.items.dailySales', fallbackTitle: 'Daily Sales', hiTitle: 'दैनिक सेल', sectionKey: 'navigation.sections.operations', keywords: 'pos petpooja bills revenue forecast', permission: 'finance.sales' },
  { id: 'gate', href: '/operations/gate', titleKey: 'navigation.items.gateCounter', fallbackTitle: 'Gate Counter', hiTitle: 'गेट काउंटर', sectionKey: 'navigation.sections.operations', keywords: 'visitors vehicles car bike rto', permission: 'operations.gate' },
  { id: 'drivers', href: '/operations/marketing/drivers', titleKey: 'marketing.drivers', fallbackTitle: 'Drivers & Taxi', hiTitle: 'ड्राइवर और टैक्सी', sectionKey: 'navigation.sections.operations', keywords: 'taxi marketing incentives', permission: ['marketing.view', 'marketing.manage'] },
  { id: 'purchases', href: '/finance/purchases', titleKey: 'navigation.items.purchases', fallbackTitle: 'Purchases', hiTitle: 'खरीद और बिल', sectionKey: 'navigation.sections.finance', keywords: 'bills invoices vendors kharid', permission: 'finance.purchases' },
  { id: 'add-purchase', href: '/finance/purchases?action=new', titleKey: 'purchases.bills.addNew', fallbackTitle: 'Add Purchase Bill', hiTitle: 'नया खरीद बिल जोड़ें', sectionKey: 'navigation.sections.finance', keywords: 'new purchase bill entry kharid', permission: 'finance.purchases' },
  { id: 'expenses', href: '/finance/expenses', titleKey: 'navigation.items.expenses', fallbackTitle: 'Expenses', hiTitle: 'खर्च', sectionKey: 'navigation.sections.finance', keywords: 'kharch overhead vouchers', permission: 'finance.expenses' },
  { id: 'utilities', href: '/finance/utilities', titleKey: 'navigation.items.utilities', fallbackTitle: 'Utilities & Fuel', hiTitle: 'बिजली, डीजल और गैस', sectionKey: 'navigation.sections.finance', keywords: 'electricity uppcl diesel lpg generator gas', permission: 'finance.utilities' },
  { id: 'profitability', href: '/finance/profitability', titleKey: 'navigation.items.profitability', fallbackTitle: 'Daily Profit & Loss', hiTitle: 'दैनिक मुनाफ़ा-नुकसान', sectionKey: 'navigation.sections.finance', keywords: 'pnl profit loss closing', permission: 'finance.profitability' },
  { id: 'inventory', href: '/inventory', titleKey: 'navigation.items.inventoryAndAssets', fallbackTitle: 'Inventory & Assets', hiTitle: 'स्टॉक और एसेट्स', sectionKey: 'navigation.sections.inventory', keywords: 'stock items catalog variance assets', permission: ['inventory.stock', 'inventory.assets'] },
  { id: 'issues', href: '/inventory/issues', titleKey: 'navigation.items.storeIssues', fallbackTitle: 'Store Issues', hiTitle: 'स्टोर से सामान देना', sectionKey: 'navigation.sections.inventory', keywords: 'nikasi transfer wastage kitchen', permission: 'inventory.issues' },
  { id: 'count', href: '/inventory/count', titleKey: 'navigation.items.physicalCount', fallbackTitle: 'Stock Count', hiTitle: 'स्टॉक गिनती', sectionKey: 'navigation.sections.inventory', keywords: 'month end closing stock audit ginti', permission: 'inventory.count' },
  { id: 'menu', href: '/sops/menu', titleKey: 'navigation.items.menuMaster', fallbackTitle: 'Menu Master', hiTitle: 'मेन्यू मास्टर', sectionKey: 'navigation.sections.sops', keywords: 'dishes categories prices', permission: 'sops.menu.view' },
  { id: 'recipes', href: '/sops/recipes', titleKey: 'navigation.items.recipeBook', fallbackTitle: 'Recipe Book', hiTitle: 'रेसिपी बुक', sectionKey: 'navigation.sections.sops', keywords: 'bom formulations costing', permission: 'sops.recipes.view' },
  { id: 'employees', href: '/people/employees', titleKey: 'navigation.items.staffDirectory', fallbackTitle: 'Staff List', hiTitle: 'स्टाफ लिस्ट', sectionKey: 'navigation.sections.people', keywords: 'employees directory hr', permission: 'people.employees' },
  { id: 'attendance', href: '/people/attendance', titleKey: 'navigation.items.attendance', fallbackTitle: 'Attendance', hiTitle: 'हाज़िरी', sectionKey: 'navigation.sections.people', keywords: 'hajiri attendo shift override', permission: 'people.attendance' },
  { id: 'financials', href: '/people/financials', titleKey: 'navigation.items.staffFinancials', fallbackTitle: 'Salary & Advances', hiTitle: 'सैलरी और एडवांस', sectionKey: 'navigation.sections.people', keywords: 'salary advance payout ledger', permission: 'people.financials' },
  { id: 'tips', href: '/people/tips', titleKey: 'navigation.items.tips', fallbackTitle: 'Tips', hiTitle: 'टिप', sectionKey: 'navigation.sections.people', keywords: 'tips cash', permission: 'people.tips' },
  { id: 'uniforms', href: '/uniforms', titleKey: 'navigation.items.uniforms', fallbackTitle: 'Uniforms', hiTitle: 'यूनिफॉर्म', sectionKey: 'navigation.sections.uniforms', keywords: 'shirt pant issue return', permission: 'uniforms.ledger' },
  { id: 'reports', href: '/reports', titleKey: 'navigation.items.reports', fallbackTitle: 'Reports', hiTitle: 'रिपोर्ट', sectionKey: 'navigation.sections.reports', keywords: 'sales analytics footfall vendors', permission: 'reports.view' },
  { id: 'month-end-summary', href: '/reports?tab=month-end-summary', titleKey: 'reports.tabs.monthEndSummary', fallbackTitle: 'Monthly Summary (MIS)', hiTitle: 'महीने का सारांश (MIS)', sectionKey: 'navigation.sections.reports', keywords: 'mis pnl accounts closing', permission: 'reports.view' },
  { id: 'admin', href: '/admin', titleKey: 'navigation.items.settings', fallbackTitle: 'Settings', hiTitle: 'सेटिंग्स', sectionKey: 'navigation.sections.system', keywords: 'users roles locations payment methods admin', permission: 'admin.manage' },
];

export function focusPageSearchInput(): boolean {
  if (typeof document === 'undefined') return false;
  const selectors = [
    'main input[data-kbd-search="true"]',
    'main input[type="search"]',
    'main input[type="text"][placeholder*="search" i]',
    'main input[type="text"][placeholder*="खोजें" i]',
    'main input[type="text"][placeholder*="फिल्टर" i]',
    'main input[placeholder*="Filter" i]',
  ];
  for (const sel of selectors) {
    const candidates = Array.from(document.querySelectorAll<HTMLInputElement>(sel));
    const visible = candidates.find((el) => !el.disabled && (el.offsetParent !== null || el.getClientRects().length > 0));
    if (visible) {
      visible.focus();
      visible.select?.();
      return true;
    }
  }
  return false;
}

export function shouldTriggerShortcutKey(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing' | 'keyCode' | 'target'>,
  overlayCount: number
): 'palette' | 'help' | 'search' | null {
  if (isEventComposing(e)) return null;

  const lower = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && lower === 'k') {
    return 'palette';
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === '/') {
    return 'help';
  }

  // Single-key shortcuts never fire inside inputs, selects, textareas, contentEditable, or with modifiers
  if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) {
    return null;
  }

  if (e.key === '?') {
    return 'help';
  }
  if (e.key === '/' && overlayCount === 0) {
    return 'search';
  }
  return null;
}

export function CommandPalette() {
  const { t, locale } = useI18n();
  const { hasPermission } = useAppRole();
  const router = useRouter();

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [query, setQuery] = useState('');

  const paletteRef = useRef<HTMLDivElement>(null);
  const helpRef = useRef<HTMLDivElement>(null);

  useModalKeyboard(paletteOpen, () => setPaletteOpen(false), { containerRef: paletteRef });
  useModalKeyboard(helpOpen, () => setHelpOpen(false), { containerRef: helpRef });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const action = shouldTriggerShortcutKey(e, getActiveOverlayCount());
      if (action === 'palette') {
        e.preventDefault();
        setHelpOpen(false);
        setPaletteOpen((v) => !v);
        setQuery('');
      } else if (action === 'help') {
        e.preventDefault();
        setPaletteOpen(false);
        setHelpOpen((v) => !v);
      } else if (action === 'search') {
        if (focusPageSearchInput()) {
          e.preventDefault();
        }
      }
    };

    const onOpenPalette = () => {
      setHelpOpen(false);
      setQuery('');
      setPaletteOpen(true);
    };
    const onOpenHelp = () => {
      setPaletteOpen(false);
      setHelpOpen(true);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('yatra:open-command-palette', onOpenPalette);
    window.addEventListener('yatra:open-shortcuts-help', onOpenHelp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('yatra:open-command-palette', onOpenPalette);
      window.removeEventListener('yatra:open-shortcuts-help', onOpenHelp);
    };
  }, []);

  const permittedItems = useMemo(() => {
    return PALETTE_ITEMS.filter((item) => {
      if (!item.permission) return true;
      if (Array.isArray(item.permission)) {
        return item.permission.some((p) => hasPermission(p));
      }
      return hasPermission(item.permission);
    }).map((item) => {
      const translatedTitle = t(item.titleKey, { fallback: item.fallbackTitle });
      const title = translatedTitle && translatedTitle !== item.titleKey ? translatedTitle : (locale === 'hi' ? item.hiTitle : item.fallbackTitle);
      const section = t(item.sectionKey, { fallback: '' });
      return {
        ...item,
        displayTitle: title,
        sectionLabel: section !== item.sectionKey ? section : '',
        searchBlob: `${title} ${item.fallbackTitle} ${item.hiTitle} ${item.keywords} ${section} ${item.href}`.toLowerCase(),
      };
    });
  }, [hasPermission, t, locale]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return permittedItems;
    const tokens = q.split(/\s+/).filter(Boolean);
    return permittedItems.filter((item) => tokens.every((tok) => item.searchBlob.includes(tok)));
  }, [permittedItems, query]);

  const { highlightedIndex, setHighlightedIndex, listContainerRef, handleKeyDown } = useListKeyboardNav({
    itemCount: filteredItems.length,
    isOpen: paletteOpen,
    onSelect: (idx) => {
      const picked = filteredItems[idx];
      if (!picked) return;
      setPaletteOpen(false);
      router.push(picked.href);
    },
  });

  const shortcutRows = [
    { keys: 'Ctrl+K / ⌘K', desc: t('common.keyboard.commandPalette') },
    { keys: '/', desc: t('common.keyboard.focusSearch') },
    { keys: '? or Ctrl+/', desc: t('common.keyboard.shortcutsOverlay') },
    { keys: 'Esc', desc: t('common.keyboard.closeOverlay') },
    { keys: '↑ / ↓', desc: t('common.keyboard.navigateList') },
    { keys: 'Enter', desc: t('common.keyboard.selectHighlighted') },
    { keys: '← / →', desc: t('common.keyboard.switchTabs') },
    { keys: 'Ctrl+Enter / ⌘↵', desc: t('common.keyboard.submitForm') },
    { keys: 'Enter (Bill Line)', desc: t('common.keyboard.quickAddPurchaseItem') },
  ];

  return (
    <>
      {paletteOpen && (
        <div
          ref={paletteRef}
          role="dialog"
          aria-modal="true"
          aria-label={t('common.keyboard.quickJump')}
          className="fixed inset-0 z-90 flex items-start justify-center bg-black/55 pt-[10vh] px-3 backdrop-blur-[1px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setPaletteOpen(false);
          }}
        >
          <div className="w-full max-w-lg rounded-2xl border border-stone-200 bg-white shadow-2xl overflow-hidden flex flex-col max-h-[75vh]">
            <div className="flex items-center gap-2.5 border-b border-stone-200 bg-stone-50 px-3.5 py-2.5">
              <Search className="h-4 w-4 text-amber-600 shrink-0" />
              <input
                type="search"
                role="searchbox"
                name="yatra-filter-query"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t('common.keyboard.searchModulesPlaceholder')}
                className="w-full bg-transparent text-sm text-stone-900 placeholder:text-stone-400 focus:outline-none"
              />
              <kbd className="hidden sm:inline-flex items-center rounded border border-stone-300 bg-white px-1.5 py-0.5 text-[10px] font-mono text-stone-500">
                Esc
              </kbd>
              <button
                type="button"
                aria-label={t('common.close')}
                onClick={() => setPaletteOpen(false)}
                className="rounded-md p-1 text-stone-400 hover:text-stone-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div ref={listContainerRef} className="flex-1 overflow-y-auto divide-y divide-stone-100 p-1.5">
              {filteredItems.length === 0 ? (
                <div className="py-8 text-center text-xs text-stone-500">
                  {t('common.keyboard.noMatchingModules')}
                </div>
              ) : (
                filteredItems.map((item, idx) => {
                  const isHighlighted = idx === highlightedIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-kbd-index={idx}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      onClick={() => {
                        setPaletteOpen(false);
                        router.push(item.href);
                      }}
                      className={`w-full flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
                        isHighlighted ? 'bg-amber-50 text-amber-950 ring-1 ring-inset ring-amber-400' : 'text-stone-800 hover:bg-stone-50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold truncate">{item.displayTitle}</div>
                        {item.sectionLabel && (
                          <div className="text-[11px] text-stone-500 truncate">{item.sectionLabel}</div>
                        )}
                      </div>
                      <span className="flex items-center gap-1 text-[11px] font-mono text-stone-400 shrink-0">
                        {isHighlighted ? <CornerDownLeft className="h-3.5 w-3.5 text-amber-700" /> : <ArrowRight className="h-3.5 w-3.5" />}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-between border-t border-stone-100 bg-stone-50 px-3.5 py-2 text-[11px] text-stone-500">
              <span className="flex items-center gap-1.5">
                <Command className="h-3 w-3 text-amber-600" />
                {t('common.keyboard.quickJump')}
              </span>
              <button
                type="button"
                onClick={() => {
                  setPaletteOpen(false);
                  setHelpOpen(true);
                }}
                className="font-semibold text-amber-700 hover:underline cursor-pointer"
              >
                {t('common.keyboard.shortcutsHelp')}
              </button>
            </div>
          </div>
        </div>
      )}

      {helpOpen && (
        <div
          ref={helpRef}
          role="dialog"
          aria-modal="true"
          aria-label={t('common.keyboard.shortcutsTitle')}
          className="fixed inset-0 z-90 flex items-center justify-center bg-black/55 p-3 backdrop-blur-[1px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setHelpOpen(false);
          }}
        >
          <div className="w-full max-w-lg rounded-2xl border border-stone-200 bg-white shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-stone-200 bg-stone-50 px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <Keyboard className="h-5 w-5 text-amber-600" />
                <div>
                  <h2 className="text-sm font-bold text-stone-900">{t('common.keyboard.shortcutsTitle')}</h2>
                  <p className="text-[11px] text-stone-500">{t('common.keyboard.shortcutsSubtitle')}</p>
                </div>
              </div>
              <button
                type="button"
                aria-label={t('common.close')}
                onClick={() => setHelpOpen(false)}
                className="rounded-lg p-1.5 text-stone-400 hover:text-stone-700 hover:bg-stone-200/70"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="divide-y divide-stone-100 px-5 py-2 max-h-[65vh] overflow-y-auto">
              {shortcutRows.map((row) => (
                <div key={row.keys} className="flex items-center justify-between gap-4 py-2.5 text-xs">
                  <span className="text-stone-700 font-medium">{row.desc}</span>
                  <kbd className="shrink-0 rounded-md border border-stone-300 bg-stone-100 px-2 py-1 font-mono text-[11px] font-semibold text-stone-800">
                    {row.keys}
                  </kbd>
                </div>
              ))}
            </div>

            <div className="border-t border-stone-100 bg-amber-50/60 px-5 py-2.5 text-[11px] text-amber-900">
              {t('common.keyboard.footerTip')}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
