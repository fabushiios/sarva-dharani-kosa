import React, { useState, useRef, useEffect, useMemo, useDeferredValue } from 'react';
import {
  Search,
  X,
  BookOpen,
  BookMarked,
  ScrollText,
  BookA,
  Award,
  Layers,
  Database,
  HelpCircle,
  Info,
  FileText,
  Terminal,
  Library,
  GraduationCap,
  Code2,
  Globe,
  Sun,
  Moon,
  Sparkles,
  ChevronDown,
  Activity,
  RefreshCw,
  Play,
} from 'lucide-react';
import type { ActiveWorkspaceTab, DharaniEntry } from '../../types/kosaTypes';
import {
  getSearchSuggestions,
  getTaishoSearchIndexVersion,
  hasLoadedTaishoSearchIndex,
  normalizeLiteralSearchText,
  subscribeTaishoSearchIndex,
  type SearchSuggestionItem,
} from '../../core/search/searchEngine';
import { lookupCanonicalClustersForQuery } from '../../core/search/canonicalConcordance';
import { BrandSealIcon } from '../common/BrandSealIcon';
import {
  getEdgeRouterSnapshot,
  reprobeEdgeOrigins,
  setEdgeRouteMode,
  subscribeEdgeRouter,
  type EdgeRouterSnapshot,
} from '../../core/network/edgeOriginRouter';

const SEO_GEO_MENU_LINKS = [
  { href: '/topic', label: '泛佛教专题百科（36 专题）', Icon: BookMarked },
  { href: '/dharani', label: '陀罗尼与真言全集（14,522）', Icon: ScrollText },
  { href: '/sutra', label: 'CBETA 藏经原典页（5,017 部）', Icon: BookOpen },
  { href: '/glossary', label: '梵汉四语佛教辞典（41,286）', Icon: BookA },
  { href: '/merits', label: '持经持咒功德汇编（152,410 引文）', Icon: Award },
  { href: '/canon', label: '大藏经 21 部类目录', Icon: Layers },
  { href: '/databases', label: '30 大国际佛典库档案', Icon: Database },
  { href: '/faq', label: '佛学常见问答（FAQ）', Icon: HelpCircle },
  { href: '/about', label: '关于与权威学术来源', Icon: Info },
  { href: '/llms.txt', label: 'AI / GEO 开放索引（llms.txt）', Icon: FileText },
  { href: '/openapi.json', label: 'GEO 原典引文 API（OpenAPI）', Icon: Terminal },
] as const;

interface HeaderProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSubmitSearch?: (query: string) => void;
  allEntries: DharaniEntry[];
  canonCatalogCount?: number;
  onSelectSuggestion: (item: SearchSuggestionItem) => void;
  activeTab: ActiveWorkspaceTab;
  onTabChange: (tab: ActiveWorkspaceTab) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onEnterTheaterMode?: () => void;
}

function highlightInline(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q || !text) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const directRe = new RegExp(`(${escaped})`, 'gi');
  if (directRe.test(text)) {
    return text.split(directRe).map((part, idx) =>
      part.toLowerCase() === q.toLowerCase() ? (
        <mark key={idx} className="google-suggest-mark">
          {part}
        </mark>
      ) : (
        <React.Fragment key={idx}>{part}</React.Fragment>
      )
    );
  }
  const qNorm = normalizeLiteralSearchText(q);
  if (!qNorm) return text;

  const clusters = lookupCanonicalClustersForQuery(qNorm);
  if (clusters.length > 0) {
    const normText = normalizeLiteralSearchText(text);
    const phrases: string[] = [];
    for (const cl of clusters) {
      for (const term of cl.highlightTerms) {
        const t = term.trim();
        if (t.length < 2) continue;
        const tEsc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(tEsc, 'i').test(text)) {
          phrases.push(t);
        } else if (normText.includes(normalizeLiteralSearchText(t))) {
          const foldedTerm = normalizeLiteralSearchText(t);
          const chars = Array.from(text);
          const foldedChars = chars.map((ch) => normalizeLiteralSearchText(ch));
          const termLen = Array.from(foldedTerm).length;
          if (termLen >= 2) {
            for (let i = 0; i + termLen <= foldedChars.length; i++) {
              if (foldedChars.slice(i, i + termLen).join('') === foldedTerm) {
                phrases.push(chars.slice(i, i + termLen).join(''));
                break;
              }
            }
          }
        }
      }
    }
    if (phrases.length > 0) {
      phrases.sort((a, b) => b.length - a.length);
      const uniqueEsc = Array.from(new Set(phrases)).map((p) =>
        p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      );
      const phraseRe = new RegExp(`(${uniqueEsc.join('|')})`, 'gi');
      const parts = text.split(phraseRe);
      if (parts.length > 1) {
        const lowerSet = new Set(phrases.map((p) => p.toLowerCase()));
        return parts.map((part, idx) =>
          lowerSet.has(part.toLowerCase()) ? (
            <mark key={idx} className="google-suggest-mark">
              {part}
            </mark>
          ) : (
            <React.Fragment key={idx}>{part}</React.Fragment>
          )
        );
      }
    }
  }

  // Fallback: highlight contiguous normalized token spans (never isolated Latin letters)
  const chars = Array.from(text);
  const normTokens = qNorm.split(/\s+/).filter((t) => t.length >= 2);
  if (normTokens.length > 0) {
    const foldedChars = chars.map((ch) => normalizeLiteralSearchText(ch));
    const normJoinedParts: string[] = [];
    const normToOrigIdx: number[] = [];
    for (let i = 0; i < foldedChars.length; i++) {
      for (const fc of Array.from(foldedChars[i])) {
        normJoinedParts.push(fc);
        normToOrigIdx.push(i);
      }
    }
    const normJoined = normJoinedParts.join('');
    const mask = new Uint8Array(chars.length);
    let anyMarked = false;
    for (const tok of normTokens) {
      let from = 0;
      while (from < normJoined.length) {
        const hitAt = normJoined.indexOf(tok, from);
        if (hitAt === -1) break;
        const origStart = normToOrigIdx[hitAt];
        const origEnd = normToOrigIdx[hitAt + tok.length - 1];
        for (let k = origStart; k <= origEnd; k++) mask[k] = 1;
        anyMarked = true;
        from = hitAt + tok.length;
      }
    }
    if (anyMarked) {
      const out: React.ReactNode[] = [];
      let buf = '';
      let inHit = false;
      chars.forEach((ch, idx) => {
        const hit = mask[idx] === 1;
        if (hit !== inHit) {
          if (buf) {
            out.push(
              inHit ? (
                <mark key={`m-${idx}`} className="google-suggest-mark">
                  {buf}
                </mark>
              ) : (
                <React.Fragment key={`t-${idx}`}>{buf}</React.Fragment>
              )
            );
            buf = '';
          }
          inHit = hit;
        }
        buf += ch;
      });
      if (buf) {
        out.push(
          inHit ? (
            <mark key="m-end" className="google-suggest-mark">
              {buf}
            </mark>
          ) : (
            <React.Fragment key="t-end">{buf}</React.Fragment>
          )
        );
      }
      return out;
    }
  }

  const qHanSet = new Set(Array.from(qNorm).filter((c) => /\p{Script=Han}/u.test(c)));
  if (qHanSet.size === 0) return text;
  const out: React.ReactNode[] = [];
  let buf = '';
  let inHit = false;
  chars.forEach((ch, idx) => {
    const folded = normalizeLiteralSearchText(ch);
    const hit = folded.length > 0 && qHanSet.has(folded);
    if (hit !== inHit) {
      if (buf) {
        out.push(
          inHit ? (
            <mark key={`m-${idx}`} className="google-suggest-mark">
              {buf}
            </mark>
          ) : (
            <React.Fragment key={`t-${idx}`}>{buf}</React.Fragment>
          )
        );
        buf = '';
      }
      inHit = hit;
    }
    buf += ch;
  });
  if (buf) {
    out.push(
      inHit ? (
        <mark key="m-end" className="google-suggest-mark">
          {buf}
        </mark>
      ) : (
        <React.Fragment key="t-end">{buf}</React.Fragment>
      )
    );
  }
  return out;
}

const HeaderSuggestionRow: React.FC<{
  item: SearchSuggestionItem;
  idx: number;
  isHighlighted: boolean;
  query: string;
  setOptionRef: (idx: number, el: HTMLButtonElement | null) => void;
  onHover: (idx: number) => void;
  onPick: (item: SearchSuggestionItem) => void;
}> = React.memo(({ item, idx, isHighlighted, query, setOptionRef, onHover, onPick }) => {
  const highlightedTitle = useMemo(() => highlightInline(item.titleZh, query), [item.titleZh, query]);
  const highlightedSnippet = useMemo(
    () => highlightInline(item.snippetPrimary, query),
    [item.snippetPrimary, query]
  );

  return (
    <button
      ref={(el) => setOptionRef(idx, el)}
      id={`search-suggestion-item-${idx}`}
      type="button"
      role="option"
      aria-selected={isHighlighted}
      className={`google-suggest-row ${isHighlighted ? 'highlighted' : ''}`}
      onMouseEnter={() => onHover(idx)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => onPick(item)}
    >
      <div className="google-suggest-top">
        <span className="google-suggest-title">{highlightedTitle}</span>
        <span className="google-suggest-db-pill">{item.dbLabelZh || item.matchTypeLabel}</span>
      </div>
      <div className="google-suggest-snippet">{highlightedSnippet}</div>
    </button>
  );
});

const HeaderInner: React.FC<HeaderProps> = ({
  searchQuery,
  onSearchChange,
  onSubmitSearch,
  allEntries,
  canonCatalogCount = 0,
  onSelectSuggestion,
  activeTab,
  onTabChange,
  theme,
  onToggleTheme,
  onEnterTheaterMode,
}) => {
  // Decoupled immediate draft input so typing is always 60fps with 0ms lag
  const [draftQuery, setDraftQuery] = useState<string>(searchQuery);
  const [debouncedQuery, setDebouncedQuery] = useState<string>(searchQuery);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const [edgeSnap, setEdgeSnap] = useState<EdgeRouterSnapshot>(() => getEdgeRouterSnapshot());
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const toolsDetailsRef = useRef<HTMLDetailsElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    setEdgeSnap(getEdgeRouterSnapshot());
    return subscribeEdgeRouter((next) => setEdgeSnap(next));
  }, []);

  // Sync external searchQuery updates (e.g. clicking synonym or clearing) into local draft
  useEffect(() => {
    setDraftQuery(searchQuery);
    setDebouncedQuery(searchQuery);
  }, [searchQuery]);

  // 80ms debounce for instant Google-style autocomplete without blocking typing
  useEffect(() => {
    const trimmed = draftQuery.trim();
    if (!trimmed) {
      setDebouncedQuery('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(draftQuery);
    }, 80);
    return () => window.clearTimeout(timer);
  }, [draftQuery]);

  const deferredQuery = useDeferredValue(debouncedQuery);
  const [taishoIndexVersion, setTaishoIndexVersion] = useState<number>(() =>
    getTaishoSearchIndexVersion()
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setTaishoIndexVersion(getTaishoSearchIndexVersion());
    return subscribeTaishoSearchIndex(() => {
      setTaishoIndexVersion(getTaishoSearchIndexVersion());
    });
  }, []);

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      !dropdownOpen ||
      deferredQuery.trim().length < 2 ||
      hasLoadedTaishoSearchIndex()
    ) {
      return;
    }
    void import('../../services/corpus/cloudCorpusService')
      .then((m) => m.loadTaishoIndexShard())
      .catch(() => []);
  }, [dropdownOpen, deferredQuery]);

  const suggestions = useMemo(() => {
    void canonCatalogCount; // re-evaluate once async CBETA canon catalog finishes hydrating
    void taishoIndexVersion; // re-evaluate once Taishō Mikkyō embedded-mantra index finishes hydrating
    return dropdownOpen && deferredQuery.trim()
      ? getSearchSuggestions(allEntries, deferredQuery, 8, 'all', {
          preferDharaniDatabase: true,
          fastColdFallback: typeof window !== 'undefined',
        })
      : [];
  }, [allEntries, canonCatalogCount, taishoIndexVersion, deferredQuery, dropdownOpen]);

  useEffect(() => {
    setHighlightIndex(-1);
  }, [deferredQuery]);

  useEffect(() => {
    if (highlightIndex >= 0 && optionRefs.current[highlightIndex]) {
      optionRefs.current[highlightIndex]?.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightIndex]);

  useEffect(() => {
    const handleClickOutside = (ev: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(ev.target as Node)) {
        setDropdownOpen(false);
      }
      if (toolsDetailsRef.current && !toolsDetailsRef.current.contains(ev.target as Node)) {
        toolsDetailsRef.current.open = false;
      }
    };

    const handleGlobalShortcut = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      const isTypingInInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (!isTypingInInput && ev.key === '/') {
        ev.preventDefault();
        searchInputRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleGlobalShortcut);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleGlobalShortcut);
    };
  }, []);

  const triggerFullSearch = (raw?: string) => {
    const trimmed = (raw ?? draftQuery).trim();
    setDropdownOpen(false);
    if (!trimmed) {
      onSearchChange('');
      return;
    }
    onSearchChange(trimmed);
    onSubmitSearch?.(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' && suggestions.length > 0) {
      e.preventDefault();
      setDropdownOpen(true);
      setHighlightIndex((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp' && suggestions.length > 0) {
      e.preventDefault();
      setHighlightIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightIndex >= 0 && suggestions[highlightIndex]) {
        const picked = suggestions[highlightIndex];
        setDropdownOpen(false);
        onSelectSuggestion(picked);
        searchInputRef.current?.blur();
      } else if (draftQuery.trim()) {
        triggerFullSearch(draftQuery);
        searchInputRef.current?.blur();
      }
    } else if (e.key === 'Escape') {
      setDropdownOpen(false);
      setHighlightIndex(-1);
    }
  };

  const closeToolsMenu = () => {
    if (toolsDetailsRef.current) {
      toolsDetailsRef.current.open = false;
    }
  };

  const selectTabAndCloseMenu = (tab: ActiveWorkspaceTab) => {
    onTabChange(tab);
    closeToolsMenu();
  };

  const setOptionRef = React.useCallback((idx: number, el: HTMLButtonElement | null) => {
    optionRefs.current[idx] = el;
  }, []);

  const handlePickSuggestion = React.useCallback(
    (item: SearchSuggestionItem) => {
      setDropdownOpen(false);
      onSelectSuggestion(item);
      searchInputRef.current?.blur();
    },
    [onSelectSuggestion]
  );

  const isPopupVisible = Boolean(dropdownOpen && draftQuery.trim());
  const activeOptionId =
    isPopupVisible && highlightIndex >= 0 && suggestions[highlightIndex]
      ? `search-suggestion-item-${highlightIndex}`
      : undefined;

  return (
    <header className="app-header">
      <div className="header-top-row">
        {/* Clean Brand Identity */}
        <button
          type="button"
          className="brand-group brand-reset-btn"
          onClick={() => onTabChange('canon-reader')}
          title="返回主阅读器"
        >
          <div className="brand-seal" aria-hidden="true">
            <BrandSealIcon />
          </div>
          <div className="brand-titles">
            <div className="brand-title-zh">
              <span>梵音宝典</span>
              <span className="brand-title-en-inline">· Sarva-Dhāraṇī-Kośa</span>
            </div>
          </div>
        </button>

        {/* Google-Style Unified Single Search Bar (Zero Scope Dropdown Clutter!) */}
        <div className="google-header-search-box" ref={searchWrapRef}>
          <Search size={16} className="google-search-leading-icon" aria-hidden="true" />

          <input
            ref={searchInputRef}
            id="global-dharani-search-input"
            type="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={isPopupVisible}
            aria-controls={isPopupVisible && suggestions.length > 0 ? 'global-search-listbox' : undefined}
            aria-activedescendant={activeOptionId}
            autoComplete="off"
            spellCheck={false}
            className="google-header-input"
            placeholder="搜索经名、陀罗尼、咒句、梵文 IAST 或经号…"
            value={draftQuery}
            onFocus={() => {
              if (draftQuery.trim()) setDropdownOpen(true);
            }}
            onKeyDown={handleKeyDown}
            onChange={(e) => {
              const val = e.target.value;
              setDraftQuery(val);
              if (!val.trim()) {
                setDropdownOpen(false);
                onSearchChange('');
              } else {
                setDropdownOpen(true);
              }
            }}
          />

          {!draftQuery && (
            <kbd className="google-search-kbd" aria-hidden="true">
              ⌘K
            </kbd>
          )}

          {draftQuery && (
            <button
              id="clear-global-search-btn"
              type="button"
              className="google-clear-btn"
              onClick={() => {
                setDraftQuery('');
                setDebouncedQuery('');
                onSearchChange('');
                setDropdownOpen(false);
                searchInputRef.current?.focus();
              }}
              title="清空搜索"
              aria-label="清空搜索"
            >
              <X size={16} />
            </button>
          )}

          <button
            id="global-search-submit-btn"
            type="button"
            className="google-submit-btn"
            onClick={() => triggerFullSearch(draftQuery)}
          >
            <span>搜索</span>
          </button>

          {/* Fast Google-Style Autocomplete Popover */}
          {isPopupVisible && (
            <div
              id="global-search-dropdown-results"
              className="header-search-dropdown is-google-autocomplete"
            >
              <button
                type="button"
                className="google-preview-all-bar"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => triggerFullSearch(draftQuery)}
              >
                <Search size={14} />
                <span>
                  按数据库查看「<strong>{draftQuery.trim()}</strong>」全部搜索结果 →
                </span>
              </button>

              {suggestions.length === 0 ? (
                <div className="google-suggest-empty">
                  按 Enter 查看「{draftQuery.trim()}」全库与藏经全文检索结果…
                </div>
              ) : (
                <div id="global-search-listbox" role="listbox" aria-label="全库即时搜索建议">
                  {suggestions.map((item, idx) => (
                    <HeaderSuggestionRow
                      key={`${item.kind}-${item.taishoNo}-${idx}`}
                      item={item}
                      idx={idx}
                      isHighlighted={idx === highlightIndex}
                      query={deferredQuery}
                      setOptionRef={setOptionRef}
                      onHover={setHighlightIndex}
                      onPick={handlePickSuggestion}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Calm Right Utility Controls */}
        <div className="header-utility-actions">
          {onEnterTheaterMode && (
            <button
              id="header-theater-mode-btn"
              type="button"
              className="header-util-btn header-theater-pill"
              onClick={onEnterTheaterMode}
              title="切换抖音沉浸式刷咒剧场模式"
            >
              <Play size={13} fill="currentColor" />
              <span className="header-util-label-desktop">抖音剧场</span>
              <span className="header-util-label-mobile">剧场</span>
            </button>
          )}

          <button
            id="header-buddhist-ai-shortcut"
            type="button"
            className={`header-util-btn ${activeTab === 'buddhist-ai' ? 'active' : ''}`}
            onClick={() => onTabChange('buddhist-ai')}
            title="打开佛经 AI 问答工作台"
          >
            <Sparkles size={14} color="var(--accent-vermilion)" />
            <span className="header-util-label-desktop">AI 伴读</span>
            <span className="header-util-label-mobile">AI</span>
          </button>

          <a
            id="header-seo-encyclopedia-link"
            href="/topic"
            className="header-util-btn header-util-quiet"
            title="打开泛佛教专题百科与全库公开索引"
            aria-label="佛学百科"
          >
            <BookMarked size={14} color="var(--accent-gold, #b07d3b)" />
            <span className="header-util-label-desktop">佛学百科</span>
            <span className="header-util-label-mobile">百科</span>
          </a>

          <details ref={toolsDetailsRef} className="header-tools-dropdown">
            <summary className="header-util-btn" title="切换藏经阁工作台与公开百科">
              <Library size={14} />
              <span className="header-util-label-desktop">藏经阁</span>
              <span className="header-util-label-mobile">藏经</span>
              <ChevronDown size={13} />
            </summary>
            <div className="header-tools-popover">
              <div className="header-tools-section-label">核心修学工作台</div>
              <button type="button" onClick={() => selectTabAndCloseMenu('canon-reader')}>
                <BookOpen size={14} />
                <span>经咒与原典阅读器</span>
              </button>
              <button type="button" onClick={() => selectTabAndCloseMenu('canon-library')}>
                <Library size={14} />
                <span>CBETA 全部藏经目录</span>
              </button>
              <button type="button" onClick={() => selectTabAndCloseMenu('hub')}>
                <Globe size={14} />
                <span>全球 30 大国际佛典数据库 (DB1–30)</span>
              </button>
              <button type="button" onClick={() => selectTabAndCloseMenu('taisho-explorer')}>
                <Library size={14} />
                <span>大正藏密教部 (T18–T21)</span>
              </button>
              <button type="button" onClick={() => selectTabAndCloseMenu('phonetics-academy')}>
                <GraduationCap size={14} />
                <span>悉昙十八章与种子字辞典</span>
              </button>
              <button type="button" onClick={() => selectTabAndCloseMenu('custom-compiler')}>
                <Code2 size={14} />
                <span>梵音编译与发声台</span>
              </button>

              <div className="header-tools-divider" role="separator" />
              <div className="header-tools-section-label">公开百科 · SEO / GEO 知识库</div>
              <nav className="header-tools-seo-grid" aria-label="公开百科与开放索引">
                {SEO_GEO_MENU_LINKS.map(({ href, label, Icon }) => (
                  <a
                    key={href}
                    href={href}
                    className="header-tools-link"
                    onClick={closeToolsMenu}
                  >
                    <Icon size={13} aria-hidden="true" />
                    <span>{label}</span>
                  </a>
                ))}
              </nav>

              {edgeSnap.active && edgeSnap.origins.length >= 2 && (
                <>
                  <div className="header-tools-divider" role="separator" />
                  <div className="header-tools-section-label">三网动态加速线路</div>
                  <div className="edge-route-panel" data-testid="edge-route-panel">
                    <div className="edge-route-head">
                      <span>
                        <Activity size={12} aria-hidden="true" style={{ marginRight: 4, verticalAlign: '-1px' }} />
                        {edgeSnap.mode === 'auto' ? '实时自动择优' : '已手动锁定线路'}
                      </span>
                      <button
                        type="button"
                        className="edge-route-reprobe-btn"
                        disabled={edgeSnap.probing}
                        onClick={() => {
                          void reprobeEdgeOrigins(true);
                        }}
                        title="立即重新探测所有合法加速入口延迟"
                      >
                        <RefreshCw size={11} aria-hidden="true" style={{ marginRight: 3 }} />
                        <span>{edgeSnap.probing ? '测速中…' : '重测'}</span>
                      </button>
                    </div>
                    <div className="edge-route-options" role="radiogroup" aria-label="选择访问加速线路">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={edgeSnap.mode === 'auto'}
                        className={`edge-route-option-btn ${edgeSnap.mode === 'auto' ? 'is-active' : ''}`}
                        onClick={() => setEdgeRouteMode('auto')}
                      >
                        <span>自动择优（双线容灾）</span>
                        <span className="edge-route-latency is-fast">
                          {edgeSnap.origins.find((o) => o.id === edgeSnap.preferredOriginId)?.shortLabel || 'AUTO'}
                        </span>
                      </button>
                      {edgeSnap.origins.map((origin) => {
                        const st = edgeSnap.statsById[origin.id];
                        const isManualActive =
                          edgeSnap.mode === 'manual' && edgeSnap.pinnedOriginId === origin.id;
                        const isAutoWinner =
                          edgeSnap.mode === 'auto' && edgeSnap.preferredOriginId === origin.id;
                        const isBroken = Boolean(
                          st && (st.circuitOpenUntil > Date.now() || (st.consecutiveFailures > 0 && st.ewmaMs === null))
                        );
                        const latencyText = isBroken
                          ? '熔断回退'
                          : st?.ewmaMs !== null && st?.ewmaMs !== undefined
                            ? `${st.ewmaMs}ms`
                            : '待测';
                        return (
                          <button
                            key={origin.id}
                            type="button"
                            role="radio"
                            aria-checked={isManualActive}
                            className={`edge-route-option-btn ${isManualActive || isAutoWinner ? 'is-active' : ''}`}
                            onClick={() => setEdgeRouteMode('manual', origin.id)}
                          >
                            <span>
                              {origin.labelZh}
                              {isAutoWinner ? ' · 当前最快' : ''}
                            </span>
                            <span
                              className={`edge-route-latency ${
                                isBroken ? 'is-bad' : st?.ewmaMs !== null && st?.ewmaMs !== undefined && st.ewmaMs <= 350 ? 'is-fast' : ''
                              }`}
                            >
                              {latencyText}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}
            </div>
          </details>

          <button
            id="theme-toggle-button"
            type="button"
            className="theme-toggle-btn"
            onClick={onToggleTheme}
            title={theme === 'light' ? '切换绀纸泥金深色模式' : '切换宣纸朱砂浅色模式'}
            aria-label={theme === 'light' ? '切换深色模式' : '切换浅色模式'}
          >
            {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
          </button>
        </div>
      </div>
    </header>
  );
};

export const Header = React.memo(HeaderInner);
