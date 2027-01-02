'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { filterLogicalIngredientGroups, type LogicalIngredientGroup } from '@/lib/inventory/search';
import {
  formatInventoryItemDisplay,
  resolveInventorySearchDisplay,
  highlightMatchSegments,
} from '@/lib/inventory/display';
import { useI18n } from '@/lib/i18n/context';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { useListKeyboardNav } from '@/hooks/useListKeyboardNav';

export function InventoryItemPicker<T extends LogicalIngredientGroup>({
  groups,
  aliases,
  onClose,
  onSelect,
  emptyAction,
  balanceBadges,
}: {
  groups: T[];
  aliases: Record<string, string[]>;
  onClose: () => void;
  onSelect: (group: T) => void;
  emptyAction?: (query: string) => ReactNode;
  balanceBadges?: Record<string, string>;
}) {
  const { t, locale } = useI18n();
  const [searchQuery, setSearchQuery] = useState('');
  const [limit, setLimit] = useState(30);

  const trimmedQuery = searchQuery.trim();
  const filteredParentGroups = useMemo(
    () =>
      trimmedQuery
        ? filterLogicalIngredientGroups(groups, trimmedQuery, aliases)
        : groups.slice(0, limit),
    [groups, trimmedQuery, aliases, limit]
  );

  useModalKeyboard(true, onClose);
  const { highlightedIndex, setHighlightedIndex, listContainerRef, handleKeyDown } = useListKeyboardNav({
    itemCount: filteredParentGroups.length,
    isOpen: true,
    onSelect: (idx) => {
      const grp = filteredParentGroups[idx];
      if (grp) onSelect(grp);
    },
  });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('purchases.bills.searchItemPlaceholder')}
      className="fixed inset-0 z-60 flex items-center justify-center bg-black/50 p-3"
    >
      <div className="bg-white rounded-xl max-w-md w-full shadow-2xl border border-stone-200 overflow-hidden flex flex-col max-h-[85vh]">
        <div className="p-3 border-b border-stone-200 flex items-center gap-2 bg-stone-50">
          <Search className="h-4 w-4 text-stone-400 shrink-0" />
          <input
            autoFocus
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
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t('purchases.bills.searchItemPlaceholder')}
            className="w-full bg-transparent text-sm text-stone-900 focus:outline-none"
          />
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={onClose}
            className="text-stone-400 hover:text-stone-700 text-sm p-1"
          >
            ✕
          </button>
        </div>

        <div
          ref={listContainerRef}
          className="flex-1 overflow-y-auto divide-y divide-stone-100 p-1.5"
          onScroll={(event) => {
            const list = event.currentTarget;
            if (
              !trimmedQuery &&
              limit < groups.length &&
              list.scrollHeight - list.scrollTop - list.clientHeight < 100
            ) {
              setLimit(limit + 30);
            }
          }}
        >
          {filteredParentGroups.length === 0 ? (
            <div className="p-4 text-center space-y-3">
              <p className="text-xs text-stone-500">
                {t('purchases.discovery.noMatches', { query: searchQuery })}
              </p>
              {emptyAction?.(searchQuery)}
            </div>
          ) : (
            filteredParentGroups.map((grp, grpIdx) => {
              const variants = grp.variants || [];
              const isHighlighted = grpIdx === highlightedIndex;
              const variantCount = variants.length;
              const singleItem = variantCount === 1 ? variants[0] : null;
              const display = formatInventoryItemDisplay(
                singleItem || { name: grp.name, name_hi: grp.name_hi, item_code: grp.group_code },
                { locale, includeCode: true }
              );

              const resolved = trimmedQuery
                ? resolveInventorySearchDisplay(
                    {
                      id: grp.id,
                      group_id: grp.group_id || grp.id,
                      name: display.canonicalName,
                      name_hi: grp.name_hi,
                      item_code: grp.group_code,
                      variants: variants.map((v) => ({
                        id: v.id,
                        name: v.name,
                        name_hi: v.name_hi,
                        item_code: v.item_code,
                        brand_name: v.brand_name,
                      })),
                    },
                    display.canonicalName,
                    trimmedQuery,
                    aliases
                  )
                : {
                    primaryName: display.canonicalName,
                    canonicalSubtitle: null,
                    secondaryAliases: [],
                    isAliasPromoted: false,
                    aliasMatch: { matchedAliases: [], primaryMatchedAlias: null, aliasOnlyMatch: false },
                  };

              // Collect distinct non-generic brands for multi-variant rows
              const multiBrands =
                variantCount > 1
                  ? Array.from(
                      new Set(
                        variants
                          .map((v) => (v.brand_name || '').trim())
                          .filter((b) => b && b.toLowerCase() !== 'generic' && b.toLowerCase() !== 'सामान्य')
                      )
                    )
                  : [];

              const secondaryMeta =
                variantCount > 1
                  ? multiBrands.length > 0
                    ? multiBrands.join(' · ')
                    : grp.group_code
                  : [display.sku, display.variantLabel].filter(Boolean).join(' · ');

              return (
                <button
                  key={grp.id}
                  data-kbd-index={grpIdx}
                  type="button"
                  onMouseEnter={() => setHighlightedIndex(grpIdx)}
                  onClick={() => onSelect(grp)}
                  className={`w-full text-left p-2.5 flex items-start justify-between gap-2 rounded-lg transition-colors group ${
                    isHighlighted ? 'bg-amber-50/90 ring-1 ring-inset ring-amber-400' : 'hover:bg-amber-50/70'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-bold text-stone-900 text-sm leading-snug group-hover:text-amber-950">
                        {trimmedQuery
                          ? highlightMatchSegments(resolved.primaryName, trimmedQuery).map((seg, i) =>
                              seg.highlight ? (
                                <mark key={i} className="bg-amber-200/80 text-stone-950 rounded px-0.5 font-bold">
                                  {seg.text}
                                </mark>
                              ) : (
                                <span key={i}>{seg.text}</span>
                              )
                            )
                          : resolved.primaryName}
                      </span>
                      {display.brandLabel && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-stone-100 text-stone-700 border border-stone-200 text-[10px] font-semibold">
                          {display.brandLabel}
                        </span>
                      )}
                      {singleItem && balanceBadges?.[singleItem.id] && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-mono font-semibold">
                          {balanceBadges[singleItem.id]}
                        </span>
                      )}
                      {variantCount > 1 && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
                          {t('purchases.discovery.variants', { count: variantCount })}
                        </span>
                      )}
                    </div>

                    {resolved.isAliasPromoted && resolved.canonicalSubtitle ? (
                      <div className="text-xs text-stone-600 font-medium truncate">
                        <span>{resolved.canonicalSubtitle}</span>
                        {secondaryMeta && (
                          <span className="text-[11px] text-stone-400 font-mono"> · {secondaryMeta}</span>
                        )}
                      </div>
                    ) : (
                      secondaryMeta && (
                        <div className="text-[10px] text-stone-400 font-mono truncate">
                          {secondaryMeta}
                        </div>
                      )
                    )}
                  </div>

                  <span className="text-[11px] font-semibold text-amber-700 bg-amber-50 px-2 py-1 rounded border border-amber-200 shrink-0 mt-0.5">
                    {variantCount > 1 ? t('purchases.bills.selectBrand') : t('purchases.bills.select')}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
