'use client';

import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Search, ChevronDown, Check, X, Plus } from 'lucide-react';
import { useI18n } from '@/lib/i18n/context';
import { normalizeSearchTokens, buildSearchableText } from '@/lib/inventory/search';
import { useModalKeyboard } from '@/lib/keyboard/modal-stack';
import { isImeComposing, stepListIndex } from '@/hooks/useListKeyboardNav';

export interface SearchableSelectProps<T = any> {
  options: T[];
  value: any;
  onChange: (value: any, option?: T) => void;
  labelKey?: keyof T | ((opt: T) => string);
  valueKey?: keyof T | ((opt: T) => any);
  secondaryLabelKey?: keyof T | ((opt: T) => string | undefined);
  getSearchableText?: (opt: T) => string;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  triggerClassName?: string;
  maxVisibleOptions?: number;
  renderOption?: (option: T, state: { selected: boolean; highlighted: boolean; query: string }) => React.ReactNode;
  renderSelected?: (option: T) => React.ReactNode;
  allowClear?: boolean;
  onClear?: () => void;
  name?: string;
  id?: string;
  'aria-label'?: string;
  title?: string;
  isOptionDisabled?: (option: T) => boolean;
  onAddNew?: (searchTerm: string) => void;
  /**
   * Controls whether the search input renders inside the dropdown popover:
   * - 'auto' (default): renders search bar when options.length >= searchThreshold (default 6)
   * - true: always renders search bar
   * - false: never renders search bar (compact menu for tiny 2–5 option lists)
   */
  searchable?: boolean | 'auto';
  searchThreshold?: number;
  size?: 'xs' | 'sm' | 'md';
  align?: 'left' | 'right';
  variant?: 'default' | 'dark';
}

interface PopoverStyleState {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
}

export function SearchableSelect<T = any>({
  options = [],
  value,
  onChange,
  labelKey,
  valueKey,
  secondaryLabelKey,
  getSearchableText,
  placeholder,
  searchPlaceholder,
  emptyMessage,
  disabled = false,
  required = false,
  className = '',
  triggerClassName = '',
  maxVisibleOptions = 80,
  renderOption,
  renderSelected,
  allowClear = false,
  onClear,
  name,
  id,
  'aria-label': ariaLabel,
  title,
  isOptionDisabled,
  onAddNew,
  searchable = 'auto',
  searchThreshold = 6,
  size = 'md',
  align = 'left',
  variant = 'default',
}: SearchableSelectProps<T>) {
  const isDark = variant === 'dark';
  const { t } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [isMobile, setIsMobile] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);
  const [popoverStyle, setPopoverStyle] = useState<PopoverStyleState | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Detect mobile screen (< 640px)
  useEffect(() => {
    setMounted(true);
    const media = window.matchMedia('(max-width: 639px)');
    const updateMobile = () => setIsMobile(media.matches);
    updateMobile();
    media.addEventListener('change', updateMobile);
    return () => media.removeEventListener('change', updateMobile);
  }, []);

  // Track visualViewport for Android virtual keyboard resilience
  useEffect(() => {
    if (!isOpen || !isMobile || typeof window === 'undefined') return;
    const vv = window.visualViewport;
    if (!vv) return;

    const handleResize = () => {
      setViewportHeight(vv.height);
    };
    handleResize();
    vv.addEventListener('resize', handleResize);
    return () => {
      vv.removeEventListener('resize', handleResize);
      setViewportHeight(null);
    };
  }, [isOpen, isMobile]);

  const showSearchInput = useMemo(() => {
    if (searchable === true) return true;
    if (searchable === false) return false;
    return options.length >= searchThreshold;
  }, [searchable, options.length, searchThreshold]);

  // Helper to extract value (supports explicit valueKey or smart {id}/{value} objects)
  const getOptValue = useCallback(
    (opt: T): any => {
      if (opt === null || opt === undefined) return undefined;
      if (typeof opt !== 'object') return opt;
      if (typeof valueKey === 'function') return valueKey(opt);
      if (valueKey) return (opt as any)[valueKey];
      if ('id' in (opt as any)) return (opt as any).id;
      if ('value' in (opt as any)) return (opt as any).value;
      return undefined;
    },
    [valueKey]
  );

  // Helper to extract primary label (supports explicit labelKey or smart {name}/{label} objects)
  const getOptLabel = useCallback(
    (opt: T): string => {
      if (opt === null || opt === undefined) return '';
      if (typeof opt !== 'object') return String(opt);
      if (typeof labelKey === 'function') return labelKey(opt);
      if (labelKey) return String((opt as any)[labelKey] ?? '');
      if ('name' in (opt as any)) return String((opt as any).name ?? '');
      if ('label' in (opt as any)) return String((opt as any).label ?? '');
      return '';
    },
    [labelKey]
  );

  // Helper to extract secondary label (supports explicit secondaryLabelKey or subLabel)
  const getOptSecondary = useCallback(
    (opt: T): string | undefined => {
      if (!opt || typeof opt !== 'object') return undefined;
      if (typeof secondaryLabelKey === 'function') return secondaryLabelKey(opt);
      if (secondaryLabelKey) return (opt as any)[secondaryLabelKey];
      if ('subLabel' in (opt as any)) return (opt as any).subLabel;
      return undefined;
    },
    [secondaryLabelKey]
  );

  // Currently selected option object
  const selectedOption = useMemo(() => {
    return options.find((opt) => getOptValue(opt) === value) || null;
  }, [options, value, getOptValue]);

  // Multi-token search filtering
  const filteredOptions = useMemo(() => {
    if (!showSearchInput) return options;
    const trimmed = query.trim();
    if (!trimmed) return options;

    const tokens = normalizeSearchTokens(trimmed);
    if (tokens.length === 0) return options;

    return options.filter((opt) => {
      let searchableText = '';
      if (getSearchableText) {
        searchableText = getSearchableText(opt);
      } else {
        const primary = getOptLabel(opt);
        const secondary = getOptSecondary(opt) || '';
        const rawCode = (opt as any)?.item_code || (opt as any)?.code || (opt as any)?.employee_code || '';
        const rawNameHi = (opt as any)?.name_hi || '';
        const rawSearchFamily = (opt as any)?.search_family || '';
        searchableText = buildSearchableText({
          name: `${primary} ${secondary}`.trim(),
          name_hi: rawNameHi,
          item_code: rawCode,
          search_family: rawSearchFamily,
        });
      }
      const lowerSearchable = searchableText.toLowerCase();
      return tokens.every((token) => lowerSearchable.includes(token));
    });
  }, [options, showSearchInput, query, getSearchableText, getOptLabel, getOptSecondary]);

  const visibleOptions = useMemo(() => {
    return filteredOptions.slice(0, maxVisibleOptions);
  }, [filteredOptions, maxVisibleOptions]);

  // Compute desktop portal coordinates with viewport collision detection
  const updatePopoverPosition = useCallback(() => {
    if (!triggerRef.current || typeof window === 'undefined') return;
    const rect = triggerRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openUpward = spaceBelow < 220 && spaceAbove > spaceBelow;

    const desiredWidth = Math.min(Math.max(rect.width, 200), window.innerWidth - 16);
    let left = align === 'right' ? rect.right - desiredWidth : rect.left;
    left = Math.max(8, Math.min(left, window.innerWidth - desiredWidth - 8));

    const availableHeight = openUpward ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(140, Math.min(340, availableHeight));

    setPopoverStyle({
      left,
      width: desiredWidth,
      maxHeight,
      ...(openUpward
        ? { bottom: window.innerHeight - rect.top + 4 }
        : { top: rect.bottom + 4 }),
    });
  }, [align]);

  useEffect(() => {
    if (!isOpen || isMobile) {
      setPopoverStyle(null);
      return;
    }
    updatePopoverPosition();

    const handleScrollOrResize = (e: Event) => {
      if (e.type === 'scroll' && popoverRef.current && popoverRef.current.contains(e.target as Node)) {
        return;
      }
      updatePopoverPosition();
    };

    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [isOpen, isMobile, updatePopoverPosition]);

  // Reset highlight on query change or open (pre-highlight selected option when opening without query)
  useEffect(() => {
    if (isOpen && !query.trim()) {
      const selIdx = visibleOptions.findIndex((o) => getOptValue(o) === value);
      setHighlightedIndex(selIdx >= 0 ? selIdx : 0);
    } else {
      setHighlightedIndex(0);
    }
  }, [query, isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Autofocus search input or listbox when opened
  useEffect(() => {
    if (isOpen) {
      const timer = setTimeout(() => {
        if (showSearchInput) {
          inputRef.current?.focus();
        } else {
          listRef.current?.focus({ preventScroll: true });
        }
      }, 30);
      return () => clearTimeout(timer);
    } else {
      setQuery('');
    }
  }, [isOpen, showSearchInput]);

  // Close desktop popover on outside click
  useEffect(() => {
    if (!isOpen || isMobile) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      const inContainer = containerRef.current?.contains(target);
      const inPopover = popoverRef.current?.contains(target);
      if (!inContainer && !inPopover) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen, isMobile]);

  // Prevent background scroll when mobile sheet is open
  useEffect(() => {
    if (isOpen && isMobile) {
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = prevOverflow;
      };
    }
  }, [isOpen, isMobile]);

  const closeAndReturnFocus = useCallback(() => {
    setIsOpen(false);
    window.requestAnimationFrame(() => {
      triggerRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const handleSelect = (opt: T) => {
    if (isOptionDisabled && isOptionDisabled(opt)) return;
    const optVal = getOptValue(opt);
    onChange(optVal, opt);
    closeAndReturnFocus();
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChange('');
    onClear?.();
  };

  // Register open dropdown/sheet in global LIFO Escape stack so Esc closes ONLY this dropdown
  useModalKeyboard(isOpen, closeAndReturnFocus);

  const scrollHighlightedIntoView = (index: number) => {
    if (!listRef.current || index < 0) return;
    const element = listRef.current.querySelector<HTMLElement>(`[data-kbd-index="${index}"]`);
    if (element) {
      element.scrollIntoView({ block: 'nearest' });
    }
  };

  // Keyboard navigation
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled || isImeComposing(e)) return;

    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setIsOpen(true);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent?.stopPropagation?.();
      closeAndReturnFocus();
      return;
    }

    if (e.key === 'Tab') {
      setIsOpen(false);
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => {
        const next = stepListIndex(prev, 1, visibleOptions.length, true);
        window.requestAnimationFrame(() => scrollHighlightedIntoView(next));
        return next;
      });
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => {
        const next = stepListIndex(prev, -1, visibleOptions.length, true);
        window.requestAnimationFrame(() => scrollHighlightedIntoView(next));
        return next;
      });
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const current = visibleOptions[highlightedIndex];
      if (current) {
        handleSelect(current);
      }
    }
  };

  const effectivePlaceholder = placeholder || t('common.labels.select');
  const effectiveSearchPlaceholder = searchPlaceholder || t('common.labels.searchPlaceholder');
  const effectiveEmptyMessage = emptyMessage || t('common.labels.noResultsFound');

  const sizeClass =
    size === 'xs'
      ? 'min-h-[38px] sm:min-h-[28px] px-2.5 py-1 text-[11px]'
      : size === 'sm'
      ? 'min-h-[42px] sm:min-h-[34px] px-2.5 py-1.5 text-xs'
      : 'min-h-[44px] sm:min-h-[36px] px-3 py-2 text-xs';

  // Trigger content
  const triggerDisplay = selectedOption ? (
    renderSelected ? (
      renderSelected(selectedOption)
    ) : (
      <span className={`truncate font-medium ${isDark ? 'text-white' : 'text-stone-900'}`}>
        {getOptLabel(selectedOption)}
        {getOptSecondary(selectedOption) && (
          <span className={`font-normal ml-1.5 text-[11px] ${isDark ? 'text-[#A393B7]' : 'text-stone-400'}`}>
            ({getOptSecondary(selectedOption)})
          </span>
        )}
      </span>
    )
  ) : (
    <span className={`truncate font-normal ${isDark ? 'text-[#A393B7]' : 'text-stone-400'}`}>{effectivePlaceholder}</span>
  );

  // Render options list content
  const renderListContent = (listMaxHeightPx?: number) => (
    <>
      {showSearchInput && (
        <div className={`p-2 border-b sticky top-0 z-10 shrink-0 ${isDark ? 'border-[#2C1842] bg-[#160C22]' : 'border-stone-200 bg-stone-50/80'}`}>
          <div className="relative flex items-center">
            <Search className={`h-4 w-4 absolute left-2.5 pointer-events-none ${isDark ? 'text-[#A393B7]' : 'text-stone-400'}`} />
            <input
              ref={inputRef}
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
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={effectiveSearchPlaceholder}
              className={`w-full pl-8 pr-7 py-1.5 text-xs rounded-lg border focus:outline-none ${
                isDark
                  ? 'bg-[#241436] border-[#3A1F54] text-white placeholder:text-[#A393B7] focus:border-amber-400 focus:ring-1 focus:ring-amber-400'
                  : 'bg-white border-stone-300 text-stone-900 placeholder:text-stone-400 focus:border-amber-500 focus:ring-1 focus:ring-amber-500'
              }`}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className={`absolute right-2 p-0.5 ${isDark ? 'text-[#A393B7] hover:text-white' : 'text-stone-400 hover:text-stone-700'}`}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {filteredOptions.length > maxVisibleOptions && (
            <div className={`text-[10px] mt-1 px-1 ${isDark ? 'text-[#A393B7]' : 'text-stone-500'}`}>
              {t('common.labels.showingResults', {
                count: visibleOptions.length,
                total: filteredOptions.length,
              })}
            </div>
          )}
        </div>
      )}

      {/* Options Scrollable Container */}
      <div
        ref={listRef}
        tabIndex={showSearchInput ? undefined : -1}
        role="listbox"
        style={
          listMaxHeightPx
            ? { maxHeight: `${Math.max(120, listMaxHeightPx - (showSearchInput ? 52 : 8))}px` }
            : undefined
        }
        className={`flex-1 overflow-y-auto overscroll-contain p-1 divide-y max-h-[300px] sm:max-h-[320px] focus:outline-none ${
          isDark ? 'divide-[#2C1842]' : 'divide-stone-100'
        }`}
      >
        {visibleOptions.length === 0 ? (
          <div className={`py-6 px-4 text-center text-xs space-y-2 ${isDark ? 'text-[#A393B7]' : 'text-stone-400'}`}>
            <div>{effectiveEmptyMessage}</div>
            {onAddNew && query.trim() && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onAddNew(query.trim());
                  setIsOpen(false);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 rounded-lg text-xs font-semibold cursor-pointer transition-colors"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>+ Add &ldquo;{query.trim()}&rdquo;</span>
              </button>
            )}
          </div>
        ) : (
          visibleOptions.map((opt, idx) => {
            const isSelected = getOptValue(opt) === value;
            const isHighlighted = idx === highlightedIndex;
            const isDisabled = isOptionDisabled ? isOptionDisabled(opt) : false;

            return (
              <div
                key={String(getOptValue(opt) ?? idx)}
                data-kbd-index={idx}
                role="option"
                aria-selected={isSelected}
                aria-disabled={isDisabled}
                onMouseEnter={() => setHighlightedIndex(idx)}
                onClick={() => !isDisabled && handleSelect(opt)}
                className={`
                  min-h-[44px] sm:min-h-[36px] flex items-center justify-between px-3 py-2.5 sm:py-2 text-xs rounded-md transition-colors cursor-pointer select-none
                  ${isDisabled ? (isDark ? 'opacity-40 cursor-not-allowed bg-[#160C22]' : 'opacity-40 cursor-not-allowed bg-stone-50') : ''}
                  ${
                    isDark
                      ? isSelected
                        ? 'bg-[#2C1842] text-amber-300 font-semibold'
                        : !isDisabled && isHighlighted
                        ? 'bg-[#2C1842] text-white font-medium'
                        : 'text-[#D4C9E2]'
                      : isSelected
                      ? 'bg-amber-100/70 text-amber-950 font-semibold'
                      : !isDisabled && isHighlighted
                      ? 'bg-amber-50 text-amber-950 font-medium'
                      : 'text-stone-800'
                  }
                `}
              >
                <div className="flex-1 min-w-0 pr-2">
                  {renderOption ? (
                    renderOption(opt, { selected: isSelected, highlighted: isHighlighted, query })
                  ) : (
                    <div>
                      <div className="truncate font-medium">{getOptLabel(opt)}</div>
                      {getOptSecondary(opt) && (
                        <div className={`text-[10px] truncate ${isDark ? 'text-[#A393B7]' : 'text-stone-500'}`}>{getOptSecondary(opt)}</div>
                      )}
                    </div>
                  )}
                </div>
                {isSelected && (
                  <Check className={`h-4 w-4 shrink-0 ml-1 ${isDark ? 'text-emerald-400' : 'text-amber-600'}`} />
                )}
              </div>
            );
          })
        )}
      </div>
    </>
  );

  return (
    <div
      ref={containerRef}
      className={`relative w-full min-w-0 ${className}`}
      onKeyDown={handleKeyDown}
    >
      {/* Hidden inputs for FormData submission & HTML form validation */}
      {required ? (
        <input
          tabIndex={-1}
          autoComplete="off"
          value={value ?? ''}
          onChange={() => {}}
          required={required}
          name={name}
          className="sr-only"
        />
      ) : name ? (
        <input type="hidden" name={name} value={value ?? ''} />
      ) : null}

      {/* Trigger Button */}
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        title={title}
        aria-label={ariaLabel}
        onClick={() => !disabled && setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        className={`
          w-full flex items-center justify-between gap-2 rounded-lg text-left transition-all touch-manipulation
          focus:outline-none focus-visible:ring-2
          ${sizeClass}
          ${
            isDark
              ? disabled
                ? 'border-0 bg-transparent cursor-not-allowed text-[#A393B7]/60'
                : 'border-0 bg-transparent text-white focus-visible:ring-amber-400/70 cursor-pointer'
              : disabled
              ? 'border bg-stone-100 border-stone-200 cursor-not-allowed text-stone-400 focus-visible:ring-amber-500 focus:border-amber-500'
              : 'border bg-white border-stone-300 hover:border-stone-400 shadow-2xs cursor-pointer focus-visible:ring-amber-500 focus:border-amber-500'
          }
          ${triggerClassName}
        `}
      >
        <div className="flex-1 min-w-0 overflow-hidden">{triggerDisplay}</div>
        <div className={`flex items-center gap-1 shrink-0 ${isDark ? 'text-[#A393B7]' : 'text-stone-400'}`}>
          {allowClear && selectedOption && value !== '' && !disabled && (
            <span
              role="button"
              tabIndex={0}
              onClick={handleClear}
              className={`p-0.5 rounded transition-colors ${isDark ? 'hover:text-white' : 'hover:text-stone-700'}`}
              title={t('common.actions.clear')}
            >
              <X className="h-3.5 w-3.5" />
            </span>
          )}
          <ChevronDown
            className={`h-4 w-4 transition-transform duration-200 ${
              isOpen ? (isDark ? 'rotate-180 text-amber-400' : 'rotate-180 text-amber-600') : ''
            }`}
          />
        </div>
      </button>

      {/* DESKTOP PORTALED POPOVER (Viewport collision-safe inside scrolling modals/tables) */}
      {isOpen && !isMobile && mounted && popoverStyle && typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            data-testid="searchable-select-desktop-popover"
            onKeyDown={handleKeyDown}
            style={{
              position: 'fixed',
              left: `${popoverStyle.left}px`,
              width: `${popoverStyle.width}px`,
              maxHeight: `${popoverStyle.maxHeight}px`,
              ...(popoverStyle.top !== undefined ? { top: `${popoverStyle.top}px` } : {}),
              ...(popoverStyle.bottom !== undefined ? { bottom: `${popoverStyle.bottom}px` } : {}),
            }}
            className={`z-[70] rounded-xl border shadow-xl overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-100 ${
              isDark ? 'border-[#3A1F54] bg-[#1B0F29] text-white shadow-2xl' : 'border-stone-200 bg-white'
            }`}
          >
            {renderListContent(popoverStyle.maxHeight)}
          </div>,
          document.body
        )}

      {/* MOBILE BOTTOM-SHEET MODAL (React Portal) */}
      {isOpen && isMobile && mounted && typeof document !== 'undefined' &&
        createPortal(
          <div
            data-testid="searchable-select-mobile-portal"
            className="fixed inset-0 z-[70] flex flex-col justify-end bg-black/60 backdrop-blur-xs animate-in fade-in duration-150"
            onClick={(e) => {
              if (e.target === e.currentTarget) closeAndReturnFocus();
            }}
          >
            <div
              style={viewportHeight ? { maxHeight: `${Math.min(viewportHeight * 0.85, 600)}px` } : undefined}
              onKeyDown={handleKeyDown}
              className={`w-full max-h-[85dvh] rounded-t-2xl shadow-2xl flex flex-col overflow-hidden animate-in slide-in-from-bottom duration-200 ${
                isDark ? 'bg-[#1B0F29] border-t border-[#3A1F54] text-white' : 'bg-white'
              }`}
            >
              {/* Mobile Header */}
              <div className={`flex items-center justify-between px-4 py-3 border-b ${isDark ? 'border-[#2C1842]' : 'border-stone-200'}`}>
                <span className={`font-bold text-sm ${isDark ? 'text-white' : 'text-stone-900'}`}>{ariaLabel || effectivePlaceholder}</span>
                <button
                  type="button"
                  onClick={closeAndReturnFocus}
                  className={`p-1 rounded-full ${isDark ? 'text-[#A393B7] hover:text-white hover:bg-[#2C1842]' : 'text-stone-400 hover:text-stone-700 hover:bg-stone-100'}`}
                  aria-label={t('common.actions.close')}
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* Mobile List Content */}
              {renderListContent()}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
