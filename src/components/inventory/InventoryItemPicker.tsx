'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { filterLogicalIngredientGroups, type LogicalIngredientGroup } from '@/lib/inventory/search';
import { useI18n } from '@/lib/i18n/context';
import { getLocalizedMasterName } from '@/lib/i18n/master-data';

export function InventoryItemPicker<T extends LogicalIngredientGroup>({ groups, aliases, onClose, onSelect, emptyAction }: {
  groups: T[];
  aliases: Record<string, string[]>;
  onClose: () => void;
  onSelect: (group: T) => void;
  emptyAction?: (query: string) => ReactNode;
}) {
  const { t, locale } = useI18n();
  const [searchQuery, setSearchQuery] = useState('');
  const [limit, setLimit] = useState(30);
  const filteredParentGroups = useMemo(() => searchQuery.trim()
    ? filterLogicalIngredientGroups(groups, searchQuery, aliases)
    : groups.slice(0, limit), [groups, searchQuery, aliases, limit]);
  return (
    <div role="dialog" aria-modal="true" aria-label={t('purchases.bills.searchItemPlaceholder')} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }} className="fixed inset-0 z-60 flex items-center justify-center bg-black/50 p-3">
      <div className="bg-white rounded-xl max-w-md w-full shadow-2xl border border-stone-200 overflow-hidden flex flex-col max-h-[85vh]">
        <div className="p-3 border-b border-stone-200 flex items-center gap-2 bg-stone-50">
          <Search className="h-4 w-4 text-stone-400 shrink-0" />
          <input
            autoFocus
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('purchases.bills.searchItemPlaceholder')}
            className="w-full bg-transparent text-xs sm:text-sm text-stone-900 focus:outline-none"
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

        <div className="flex-1 overflow-y-auto divide-y divide-stone-100 p-1" onScroll={event => {
          const list = event.currentTarget;
          if (!searchQuery.trim() && limit < groups.length && list.scrollHeight - list.scrollTop - list.clientHeight < 100) {
            setLimit(limit + 30);
          }
        }}>
          {filteredParentGroups.length === 0 ? (
            <div className="p-4 text-center space-y-3">
              <p className="text-xs text-stone-500">
                {t('purchases.discovery.noMatches', { query: searchQuery })}
              </p>
              
              {emptyAction?.(searchQuery)}
            </div>
          ) : (
            filteredParentGroups.map((grp) => {
              const variantCount = (grp.variants || []).length;
              return (
                <button
                  key={grp.id}
                  type="button"
                  onClick={() => onSelect(grp)}
                  className="w-full text-left p-2.5 hover:bg-amber-50/50 flex items-center justify-between rounded-lg transition-colors group"
                >
                  <div>
                    <div className="font-semibold text-stone-900 text-xs sm:text-sm group-hover:text-amber-900">
                      {getLocalizedMasterName(variantCount === 1 ? grp.variants![0] : grp, locale)}
                    </div>
                    <div className="text-[10px] text-stone-400 mt-0.5">
                      {variantCount > 1
                        ? t('purchases.discovery.variants', { count: variantCount })
                        : [grp.variants?.[0]?.item_code, grp.variants?.[0]?.brand_name, grp.variants?.[0]?.variant_name].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <span className="text-[11px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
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
