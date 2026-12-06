/**
 * src/components/reader/ScriptureLanguageSwitcher.tsx
 *
 * Reusable, accessible 30-mode Scripture Full-Text Language Switcher & Bilingual
 * Parallel Toggle (`原文对照`) shared identically by `InlineOriginalTextPanel`
 * (DharaniReader / OriginalFullTextModal / TaishoCanonExplorer) and `CanonTextView`
 * (`CanonLibrary`).
 *
 * Driven strictly by the static pre-built translation database manifest (`manifest.json.gz`)
 * plus instant client-side modes (`original`, `lzh-Hans`).
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Columns2,
  Languages,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import {
  SCRIPTURE_LANGUAGE_GROUPS,
  filterScriptureLanguages,
  getScriptureLanguageMetaOrDefault,
  type ScriptureLangCode,
  type ScriptureLangMeta,
} from '../../core/translations/languageCatalog';

export interface ScriptureLanguageSwitcherProps {
  selectedLang: ScriptureLangCode;
  onSelectLang: (lang: ScriptureLangCode) => void;
  bilingual: boolean;
  onToggleBilingual: (next: boolean) => void;
  /** Canonical CBETA scripture ID (e.g. `T20n1153`), or `null` for non-CBETA sources */
  scriptureId?: string | null;
  /** Static-DB languages confirmed present for `scriptureId` in `manifest.json.gz` */
  availableLanguages: ReadonlyArray<string>;
  manifestLoading?: boolean;
  /** True when the static translation manifest failed to load (offline / CDN error) */
  manifestUnavailable?: boolean;
  translationLoading?: boolean;
  /** True when the active original text is Classical Chinese (`zh-Hant` / `lzh`) */
  isClassicalChineseSource?: boolean;
  /** Horizontal popover anchor alignment */
  align?: 'left' | 'right';
  /** Initial open state (useful for deterministic SSR testing) */
  defaultOpen?: boolean;
  compact?: boolean;
}

type LangAvailability = 'instant' | 'available' | 'loading' | 'unavailable';

export const ScriptureLanguageSwitcher: React.FC<ScriptureLanguageSwitcherProps> = ({
  selectedLang,
  onSelectLang,
  bilingual,
  onToggleBilingual,
  scriptureId = null,
  availableLanguages,
  manifestLoading = false,
  manifestUnavailable = false,
  translationLoading = false,
  isClassicalChineseSource = true,
  align = 'left',
  defaultOpen = false,
  compact = false,
}) => {
  const [open, setOpen] = useState<boolean>(defaultOpen);
  const [query, setQuery] = useState<string>('');
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [resolvedAlign, setResolvedAlign] = useState<'left' | 'right'>(align);
  const [popoverShiftX, setPopoverShiftX] = useState<number>(0);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const uid = useId();
  const listboxId = `scripture-lang-listbox-${uid}`;
  const getOptionId = (code: ScriptureLangCode) => `${listboxId}-opt-${code}`;

  const activeMeta = useMemo(
    () => getScriptureLanguageMetaOrDefault(selectedLang),
    [selectedLang]
  );

  const availableSet = useMemo(() => new Set<string>(availableLanguages), [availableLanguages]);

  const filteredLanguages = useMemo(() => filterScriptureLanguages(query), [query]);

  const groupedLanguages = useMemo(() => {
    const byGroup = new Map<string, ScriptureLangMeta[]>();
    for (const meta of filteredLanguages) {
      const arr = byGroup.get(meta.group);
      if (arr) arr.push(meta);
      else byGroup.set(meta.group, [meta]);
    }
    return SCRIPTURE_LANGUAGE_GROUPS.map((group) => ({
      group,
      items: byGroup.get(group.id) ?? [],
    })).filter((entry) => entry.items.length > 0);
  }, [filteredLanguages]);

  const flatIndexByCode = useMemo(() => {
    const map = new Map<string, number>();
    filteredLanguages.forEach((m, idx) => map.set(m.code, idx));
    return map;
  }, [filteredLanguages]);

  // Keep highlighted option aligned with selected language when opening or filtering
  useEffect(() => {
    if (!open) return;
    const selectedIdx = filteredLanguages.findIndex((m) => m.code === selectedLang);
    setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
  }, [open, query, selectedLang, filteredLanguages]);

  // Viewport-aware alignment & horizontal clamping on open and resize so popover never clips off mobile/desktop edges
  useEffect(() => {
    if (!open) {
      setResolvedAlign(align);
      setPopoverShiftX(0);
      return;
    }
    if (typeof window === 'undefined' || !triggerRef.current) {
      setResolvedAlign(align);
      setPopoverShiftX(0);
      return;
    }
    const computePosition = () => {
      if (!triggerRef.current) return;
      const rect = triggerRef.current.getBoundingClientRect();
      const vw = window.innerWidth;
      const maxW = vw <= 768 ? 340 : 370;
      const popoverWidth = Math.min(maxW, Math.max(220, vw - 24));
      const pad = 12;

      let nextAlign: 'left' | 'right' = align;
      const spaceToRight = vw - rect.left;
      const spaceToLeft = rect.right;
      if (align === 'right') {
        nextAlign = spaceToLeft < popoverWidth && spaceToRight >= spaceToLeft ? 'left' : 'right';
      } else {
        nextAlign = spaceToRight < popoverWidth && spaceToLeft > spaceToRight ? 'right' : 'left';
      }
      setResolvedAlign(nextAlign);

      // Compute final left/right box edges and clamp horizontally within [pad, vw - pad]
      const boxLeft = nextAlign === 'left' ? rect.left : rect.right - popoverWidth;
      const boxRight = boxLeft + popoverWidth;
      let shift = 0;
      if (boxRight > vw - pad) {
        shift -= boxRight - (vw - pad);
      }
      if (boxLeft + shift < pad) {
        shift += pad - (boxLeft + shift);
      }
      setPopoverShiftX(Math.round(shift));
    };

    computePosition();
    window.addEventListener('resize', computePosition);
    return () => window.removeEventListener('resize', computePosition);
  }, [open, align]);

  // Auto-focus search input when popover opens
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  // Click-outside & focus-outside dismissal while open
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (rootRef.current && target && !rootRef.current.contains(target)) {
        setOpen(false);
        setQuery('');
      }
    };
    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null;
      if (rootRef.current && target && !rootRef.current.contains(target)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('focusin', handleFocusIn);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('focusin', handleFocusIn);
    };
  }, [open]);

  const closeAndRestoreFocus = () => {
    setOpen(false);
    setQuery('');
    window.setTimeout(() => {
      triggerRef.current?.focus();
    }, 0);
  };

  const handlePick = (code: ScriptureLangCode) => {
    onSelectLang(code);
    closeAndRestoreFocus();
  };

  const moveHighlight = (nextIndex: number, moveDomFocus: boolean) => {
    if (filteredLanguages.length === 0) return;
    const bounded =
      ((nextIndex % filteredLanguages.length) + filteredLanguages.length) %
      filteredLanguages.length;
    setActiveIndex(bounded);
    const nextCode = filteredLanguages[bounded]?.code;
    if (nextCode) {
      const el = optionRefs.current.get(nextCode);
      el?.scrollIntoView({ block: 'nearest' });
      if (moveDomFocus) {
        el?.focus();
      }
    }
  };

  const handleRootKeyDown = (e: React.KeyboardEvent) => {
    if (open && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeAndRestoreFocus();
    }
  };

  const handlePopoverKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeAndRestoreFocus();
      return;
    }
    const isSearchFocused = e.target === searchInputRef.current;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveHighlight(activeIndex + 1, !isSearchFocused);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveHighlight(activeIndex - 1, !isSearchFocused);
      return;
    }
    if (e.key === 'Home') {
      e.preventDefault();
      moveHighlight(0, !isSearchFocused);
      return;
    }
    if (e.key === 'End') {
      e.preventDefault();
      moveHighlight(filteredLanguages.length - 1, !isSearchFocused);
      return;
    }
    if (e.key === 'Enter') {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      const targetMeta = filteredLanguages[activeIndex];
      if (targetMeta && (isSearchFocused || (e.target as HTMLElement | null)?.getAttribute('role') === 'option')) {
        e.preventDefault();
        handlePick(targetMeta.code);
      }
    }
  };

  const getAvailability = (meta: ScriptureLangMeta): { status: LangAvailability; label: string } => {
    if (meta.code === 'original') {
      return { status: 'instant', label: '原典即时' };
    }
    if (meta.code === 'lzh-Hans') {
      return isClassicalChineseSource
        ? { status: 'instant', label: '原典即时' }
        : { status: 'unavailable', label: '仅汉文底本' };
    }
    if (scriptureId && availableSet.has(meta.code)) {
      return { status: 'available', label: '已收录' };
    }
    if (scriptureId && manifestLoading) {
      return { status: 'loading', label: '检测中…' };
    }
    if (scriptureId && manifestUnavailable) {
      return { status: 'unavailable', label: '索引未加载' };
    }
    return { status: 'unavailable', label: '未收录' };
  };

  const showBilingualToggle = !activeMeta.isInstant;
  const activeDescendantId =
    open && filteredLanguages[activeIndex]
      ? getOptionId(filteredLanguages[activeIndex].code)
      : undefined;

  return (
    <div
      ref={rootRef}
      className={`scripture-lang-switcher ${compact ? 'is-compact' : ''}`}
      dir="ltr"
      onKeyDown={handleRootKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`scripture-lang-trigger ${!activeMeta.isInstant ? 'is-translated' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={`切换经文语言，当前：${activeMeta.zhName}（${activeMeta.nativeName}）`}
        title={`切换经文全文语言（当前：${activeMeta.zhName} · 支持白话文与 27 种世界语言）`}
        onClick={() => setOpen((prev) => !prev)}
      >
        {translationLoading ? (
          <Loader2 size={14} className="spin-icon" aria-hidden="true" />
        ) : (
          <Languages size={14} aria-hidden="true" />
        )}
        <span className="scripture-lang-trigger-label">{activeMeta.shortLabel}</span>
        <ChevronDown
          size={13}
          className={`scripture-lang-chevron ${open ? 'is-open' : ''}`}
          aria-hidden="true"
        />
      </button>

      {showBilingualToggle && (
        <button
          type="button"
          className={`scripture-bilingual-toggle ${bilingual ? 'is-active' : ''}`}
          aria-pressed={bilingual}
          onClick={() => onToggleBilingual(!bilingual)}
          title="切换原典与译文双栏逐段对照"
        >
          <Columns2 size={13} aria-hidden="true" />
          <span>原文对照</span>
        </button>
      )}

      {open && (
        <div
          className={`scripture-lang-popover ${resolvedAlign === 'right' ? 'is-align-right' : ''}`}
          data-scripture-lang-popover="1"
          dir="ltr"
          style={popoverShiftX !== 0 ? { transform: `translateX(${popoverShiftX}px)` } : undefined}
          onKeyDown={handlePopoverKeyDown}
        >
          <div className="scripture-lang-search-wrap">
            <Search size={13} className="scripture-lang-search-icon" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="search"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={open}
              className="scripture-lang-search-input"
              aria-label="搜索经文语言"
              aria-controls={listboxId}
              aria-activedescendant={activeDescendantId}
              placeholder="搜索语言（白话文、English、日本語、ar…）"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="scripture-lang-search-clear"
                aria-label="清空语言搜索"
                onClick={() => {
                  setQuery('');
                  searchInputRef.current?.focus();
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="scripture-lang-popover-meta">
            <span>
              {scriptureId
                ? availableSet.size > 0
                  ? `${scriptureId} 已收录 ${availableSet.size} 种静态译本`
                  : manifestLoading
                    ? `${scriptureId} 正在检查静态译本库索引…`
                    : manifestUnavailable
                      ? `${scriptureId} 静态译本索引未加载（仍可尝试读取本地缓存）`
                      : `${scriptureId} 静态译本库索引`
                : '当前非 CBETA 汉文原典，仅支持原典模式'}
            </span>
          </div>

          <div
            id={listboxId}
            role="listbox"
            aria-label="经文显示语言列表"
            className="scripture-lang-groups"
          >
            {groupedLanguages.length === 0 ? (
              <div className="scripture-lang-empty">
                未找到匹配「{query}」的经文语言
              </div>
            ) : (
              groupedLanguages.map(({ group, items }) => {
                const groupHeadingId = `${listboxId}-group-${group.id}`;
                return (
                  <div
                    key={group.id}
                    role="group"
                    aria-labelledby={groupHeadingId}
                    className="scripture-lang-group"
                  >
                    <div id={groupHeadingId} className="scripture-lang-group-label">
                      {group.labelZh}
                    </div>
                    <div className="scripture-lang-group-list">
                      {items.map((meta) => {
                        const isSelected = meta.code === selectedLang;
                        const flatIdx = flatIndexByCode.get(meta.code) ?? -1;
                        const isHighlighted = flatIdx === activeIndex;
                        const avail = getAvailability(meta);
                        return (
                          <button
                            key={meta.code}
                            id={getOptionId(meta.code)}
                            ref={(el) => {
                              if (el) optionRefs.current.set(meta.code, el);
                              else optionRefs.current.delete(meta.code);
                            }}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            data-lang-code={meta.code}
                            data-lang-availability={avail.status}
                            className={[
                              'scripture-lang-option',
                              isSelected ? 'is-active' : '',
                              isHighlighted ? 'is-highlighted' : '',
                              avail.status === 'unavailable' ? 'is-unavailable' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            onClick={() => handlePick(meta.code)}
                            onFocus={() => {
                              if (flatIdx >= 0) setActiveIndex(flatIdx);
                            }}
                            onMouseEnter={() => {
                              if (flatIdx >= 0) setActiveIndex(flatIdx);
                            }}
                          >
                            <span className="scripture-lang-option-main">
                              <span
                                className="scripture-lang-option-native"
                                lang={meta.htmlLang}
                                dir={meta.dir}
                              >
                                {meta.nativeName}
                              </span>
                              <span className="scripture-lang-option-sub">
                                {meta.zhName !== meta.nativeName ? `${meta.zhName} · ` : ''}
                                <code className="scripture-lang-option-code">{meta.code}</code>
                              </span>
                            </span>
                            <span className="scripture-lang-option-right">
                              <span className={`scripture-lang-badge is-${avail.status}`}>
                                {avail.label}
                              </span>
                              {isSelected && (
                                <Check
                                  size={13}
                                  className="scripture-lang-check"
                                  aria-hidden="true"
                                />
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default ScriptureLanguageSwitcher;
