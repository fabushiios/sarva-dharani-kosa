/**
 * src/components/layout/SidebarFilter.tsx
 *
 * Word-Style Database Navigation Pane (`数据库目录` & `本篇大纲`):
 * - Automatically displays the ENTIRE sequential catalog of the currently active database
 *   (e.g., all 741 records of DB1 房山石经 in exact roll/line order, or all 5,017 CBETA sutras)
 *   so contiguous content (like F28n1071 0006a13 -> 0006a14) is immediately visible & switchable!
 * - Built-in instant directory search box with match count + ↑/↓ navigation (just like MS Word!)
 * - Centered windowed rendering around the selected entry (< 80 DOM nodes) for 0ms lag
 * - Wrapped in React.memo & accepts boolean `isPlaying` so 60fps audio ticks never re-render sidebar
 */
import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import {
  Bookmark,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Crosshair,
  Database,
  ListOrdered,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RotateCcw,
  Search,
  Square,
  X,
} from 'lucide-react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../../core/canon/canonLibraryTypes';
import {
  DATABASE_CATALOG_LIST,
  getDatabaseMeta,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from '../../core/databases/databaseCatalog';
import {
  classifyDharaniEntryKind,
  filterEntriesInDatabaseDirectory,
} from '../../core/search/searchEngine';
import { filterCatalog } from '../../services/canon/canonLibraryService';

export type SidebarViewMode = 'catalog' | 'outline';

export interface SidebarFilterProps {
  /** Full corpus entries (all non-dynamic entries) */
  allEntries: DharaniEntry[];
  /** Full CBETA Canon catalog (5,017 sutras) */
  canonCatalog?: CanonCatalogItem[];
  /** Currently active database shown in the left directory pane */
  activeDatabaseId: DatabaseGroupId | 'all';
  onSelectDatabaseId: (dbId: DatabaseGroupId | 'all') => void;
  selectedId: string;
  activeEntry?: DharaniEntry;
  onSelectEntry: (id: string) => void;
  onSelectCanonScripture?: (item: CanonCatalogItem) => void;
  onlyBookmarked: boolean;
  onToggleOnlyBookmarked: () => void;
  bookmarkedIds: Set<string>;
  onToggleBookmark?: (id: string) => void;
  /** Boolean-only playing state so 60fps playback ticks never re-render the sidebar */
  isPlaying?: boolean;
  onPlayAllVerses?: () => void;
  onStopPlayback?: () => void;
  onJumpToSection?: (target: 'hero' | 'original' | 'summary' | 'interlinear') => void;
  onJumpToVerse?: (verseArrayIdx: number) => void;
  sidebarMode?: SidebarViewMode;
  onSidebarModeChange?: (mode: SidebarViewMode) => void;
  sidebarCollapsed?: boolean;
  onToggleSidebarCollapsed?: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

interface UnifiedDirectoryRow {
  id: string;
  titleZh: string;
  codeTag: string;
  subInfo: string;
  isBookmarked: boolean;
  kind: 'entry' | 'canon';
  entry?: DharaniEntry;
  canonItem?: CanonCatalogItem;
}

const CBETA_COLLECTION_PILLS = [
  { id: 'all', label: '全藏' },
  { id: 'T', label: '大正藏 T' },
  { id: 'X', label: '续藏 X' },
  { id: 'F', label: '房山 F' },
  { id: 'J', label: '嘉兴 J' },
] as const;

const WINDOW_HALF = 40;
const WINDOW_STEP = 60;

function formatCompactTag(entry: DharaniEntry): string {
  const primary = (entry.taishoNo || '').split('/')[0]?.trim();
  return primary || entry.provenance.cbetaId || entry.id;
}

const SidebarFilterInner: React.FC<SidebarFilterProps> = ({
  allEntries,
  canonCatalog = [],
  activeDatabaseId,
  onSelectDatabaseId,
  selectedId,
  activeEntry,
  onSelectEntry,
  onSelectCanonScripture,
  onlyBookmarked,
  onToggleOnlyBookmarked,
  bookmarkedIds,
  onToggleBookmark,
  isPlaying = false,
  onPlayAllVerses,
  onStopPlayback,
  onJumpToSection,
  onJumpToVerse,
  sidebarMode: controlledMode,
  onSidebarModeChange,
  sidebarCollapsed = false,
  onToggleSidebarCollapsed,
  mobileOpen = false,
  onCloseMobile,
}) => {
  const [internalMode, setInternalMode] = useState<SidebarViewMode>('catalog');
  const [dirSearchQuery, setDirSearchQuery] = useState<string>('');
  const [cbetaCollectionFilter, setCbetaCollectionFilter] = useState<string>('all');
  const [verseFilterQuery, setVerseFilterQuery] = useState<string>('');
  const [extraBefore, setExtraBefore] = useState<number>(0);
  const [extraAfter, setExtraAfter] = useState<number>(0);

  const catalogListRef = useRef<HTMLDivElement>(null);

  const sidebarMode = controlledMode ?? internalMode;
  const setSidebarMode = useCallback(
    (next: SidebarViewMode) => {
      if (onSidebarModeChange) onSidebarModeChange(next);
      else setInternalMode(next);
    },
    [onSidebarModeChange]
  );

  // Reset local verse search when active entry changes
  useEffect(() => {
    setVerseFilterQuery('');
  }, [selectedId]);

  // Reset window expansion when switching database or directory search query
  useEffect(() => {
    setExtraBefore(0);
    setExtraAfter(0);
  }, [activeDatabaseId, dirSearchQuery, cbetaCollectionFilter, onlyBookmarked]);

  // Pre-compute live entry counts per database for the Database Switcher dropdown
  const dbCounts = useMemo(() => {
    const counts = new Map<DatabaseGroupId, number>();
    for (const db of DATABASE_CATALOG_LIST) counts.set(db.id, 0);
    counts.set('cbeta_canon', canonCatalog.length);
    for (let i = 0; i < allEntries.length; i++) {
      const e = allEntries[i];
      if (e.id.startsWith('canon-scripture-')) continue;
      const dbId = resolveEntryDatabaseId(e);
      counts.set(dbId, (counts.get(dbId) || 0) + 1);
    }
    return counts;
  }, [allEntries, canonCatalog.length]);

  // Sequential directory items strictly for the active database (preserving canonical roll/line order!)
  const directoryRows = useMemo<UnifiedDirectoryRow[]>(() => {
    if (activeDatabaseId === 'cbeta_canon') {
      const baseCanon = filterCatalog(canonCatalog, dirSearchQuery, {
        collection: cbetaCollectionFilter === 'all' ? undefined : cbetaCollectionFilter,
      });
      const rows: UnifiedDirectoryRow[] = [];
      for (let i = 0; i < baseCanon.length; i++) {
        const c = baseCanon[i];
        const synthId = `canon-scripture-${c.id}`;
        const isBk = bookmarkedIds.has(synthId);
        if (onlyBookmarked && !isBk) continue;
        rows.push({
          id: synthId,
          titleZh: `《${c.title}》`,
          codeTag: c.id,
          subInfo: c.dharani > 0 ? `${c.byline || '藏经'} · 含咒 ${c.dharani} 段` : c.byline || '藏经原典',
          isBookmarked: isBk,
          kind: 'canon',
          canonItem: c,
        });
      }
      return rows;
    }

    const dbPool: DharaniEntry[] = [];
    for (let i = 0; i < allEntries.length; i++) {
      const e = allEntries[i];
      if (e.id.startsWith('canon-scripture-')) continue;
      if (onlyBookmarked && !bookmarkedIds.has(e.id)) continue;
      if (activeDatabaseId !== 'all' && resolveEntryDatabaseId(e) !== activeDatabaseId) {
        continue;
      }
      dbPool.push(e);
    }

    const filtered = dirSearchQuery.trim()
      ? filterEntriesInDatabaseDirectory(dbPool, dirSearchQuery)
      : dbPool;

    return filtered.map((e) => ({
      id: e.id,
      titleZh: e.titleZh.replace(/^【[^】]+】\s*/, ''),
      codeTag: formatCompactTag(e),
      subInfo:
        activeDatabaseId === 'all'
          ? getDatabaseMeta(resolveEntryDatabaseId(e)).shortLabelZh
          : e.translatorZh || e.deityZh || '',
      isBookmarked: bookmarkedIds.has(e.id),
      kind: 'entry',
      entry: e,
    }));
  }, [
    allEntries,
    canonCatalog,
    activeDatabaseId,
    dirSearchQuery,
    cbetaCollectionFilter,
    onlyBookmarked,
    bookmarkedIds,
  ]);

  const selectedIdx = useMemo(
    () => directoryRows.findIndex((r) => r.id === selectedId),
    [directoryRows, selectedId]
  );

  // Centered windowed slice so jumping to item #2,500 of 5,017 renders < 85 DOM rows in < 2ms!
  const { windowStart, windowEnd, visibleRows } = useMemo(() => {
    const total = directoryRows.length;
    if (total === 0) {
      return { windowStart: 0, windowEnd: 0, visibleRows: [] as UnifiedDirectoryRow[] };
    }
    const anchor = selectedIdx >= 0 ? selectedIdx : 0;
    const start = Math.max(0, anchor - WINDOW_HALF - extraBefore);
    const end = Math.min(total, Math.max(anchor + WINDOW_HALF, WINDOW_HALF * 2) + extraAfter);
    return {
      windowStart: start,
      windowEnd: end,
      visibleRows: directoryRows.slice(start, end),
    };
  }, [directoryRows, selectedIdx, extraBefore, extraAfter]);

  // Auto-scroll active item cleanly into view inside the sidebar container (like Word Navigation Pane!)
  useEffect(() => {
    if (sidebarMode !== 'catalog' || !catalogListRef.current || !selectedId) return;
    const container = catalogListRef.current;
    const activeEl = container.querySelector<HTMLElement>(
      `[data-entry-id="${CSS.escape ? CSS.escape(selectedId) : selectedId}"]`
    );
    if (!activeEl) return;
    const cRect = container.getBoundingClientRect();
    const eRect = activeEl.getBoundingClientRect();
    if (eRect.top < cRect.top + 8 || eRect.bottom > cRect.bottom - 8) {
      const targetTop =
        container.scrollTop + (eRect.top - cRect.top) - container.clientHeight * 0.36;
      container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    }
  }, [selectedId, activeDatabaseId, sidebarMode]);

  const openRow = useCallback(
    (row: UnifiedDirectoryRow) => {
      if (row.kind === 'canon' && row.canonItem && onSelectCanonScripture) {
        onSelectCanonScripture(row.canonItem);
      } else {
        onSelectEntry(row.id);
      }
      onCloseMobile?.();
    },
    [onSelectCanonScripture, onSelectEntry, onCloseMobile]
  );

  const stepRelative = useCallback(
    (delta: number) => {
      if (directoryRows.length === 0) return;
      const baseIdx = selectedIdx >= 0 ? selectedIdx : delta > 0 ? -1 : directoryRows.length;
      const nextIdx = baseIdx + delta;
      if (nextIdx >= 0 && nextIdx < directoryRows.length) {
        openRow(directoryRows[nextIdx]);
      }
    },
    [directoryRows, selectedIdx, openRow]
  );

  const resolvedCurrentEntry = activeEntry;
  const currentVerseCount = resolvedCurrentEntry?.verses.length ?? 0;
  const activeDbMeta =
    activeDatabaseId === 'all' ? null : getDatabaseMeta(activeDatabaseId);

  const totalNonDynamicEntries = useMemo(
    () =>
      allEntries.filter((e) => !e.id.startsWith('canon-scripture-')).length + canonCatalog.length,
    [allEntries, canonCatalog.length]
  );

  return (
    <>
      <div
        className={`mobile-drawer-backdrop ${mobileOpen ? 'is-open' : ''}`}
        onClick={onCloseMobile}
        aria-hidden="true"
      />

      {sidebarCollapsed && (
        <aside className="sidebar-collapsed-rail" aria-label="已收起的数据库目录栏">
          <button
            id="btn-expand-sidebar-rail"
            type="button"
            className="sidebar-rail-btn is-primary"
            onClick={onToggleSidebarCollapsed}
            title="展开数据库目录"
          >
            <PanelLeftOpen size={16} />
          </button>
        </aside>
      )}

      <aside
        className={`sidebar-panel is-word-nav-sidebar ${mobileOpen ? 'is-mobile-open' : ''}`}
        style={sidebarCollapsed && !mobileOpen ? { display: 'none' } : undefined}
        aria-label="数据库导航目录"
      >
        {/* Mode Tabs: 数据库目录 | 本篇大纲 */}
        <div className="sidebar-mode-header">
          <div className="sidebar-mode-tabs" role="tablist">
            <button
              id="sidebar-tab-catalog"
              type="button"
              role="tab"
              aria-selected={sidebarMode === 'catalog'}
              className={`sidebar-mode-tab ${sidebarMode === 'catalog' ? 'active' : ''}`}
              onClick={() => setSidebarMode('catalog')}
            >
              <Database size={13} />
              <span>数据库目录</span>
              <span className="sidebar-mode-badge">{directoryRows.length}</span>
            </button>

            <button
              id="sidebar-tab-outline"
              type="button"
              role="tab"
              aria-selected={sidebarMode === 'outline'}
              className={`sidebar-mode-tab ${sidebarMode === 'outline' ? 'active' : ''}`}
              onClick={() => setSidebarMode('outline')}
            >
              <ListOrdered size={13} />
              <span>本篇大纲</span>
            </button>
          </div>

          {onToggleSidebarCollapsed && (
            <button
              id="btn-collapse-sidebar"
              type="button"
              className="sidebar-icon-collapse-btn sidebar-desktop-collapse-only"
              onClick={onToggleSidebarCollapsed}
              title="收起左侧导航栏"
            >
              <PanelLeftClose size={15} />
            </button>
          )}

          {onCloseMobile && (
            <button
              id="btn-close-mobile-sidebar"
              type="button"
              className="sidebar-icon-collapse-btn sidebar-mobile-close-only"
              style={{ display: 'none' }}
              onClick={onCloseMobile}
            >
              <X size={15} />
            </button>
          )}
        </div>

        {sidebarMode === 'catalog' ? (
          <>
            {/* Word-Style Top Control Block: Active Database Picker + In-Directory Search */}
            <div className="sidebar-word-controls">
              <div className="sidebar-db-switcher-row">
                <select
                  id="sidebar-12db-select"
                  className="sidebar-db-select is-primary-db-picker"
                  aria-label="切换数据库目录"
                  value={activeDatabaseId}
                  onChange={(e) => {
                    const nextDb = e.target.value as DatabaseGroupId | 'all';
                    setDirSearchQuery('');
                    onSelectDatabaseId(nextDb);
                  }}
                >
                  {DATABASE_CATALOG_LIST.map((db) => {
                    const cnt = dbCounts.get(db.id) || 0;
                    return (
                      <option key={db.id} value={db.id}>
                        {db.labelZh} ({cnt.toLocaleString()})
                      </option>
                    );
                  })}
                  <option value="all">全部数据库合览 ({totalNonDynamicEntries.toLocaleString()})</option>
                </select>

                <button
                  id="filter-bookmarks-toggle"
                  type="button"
                  className={`sidebar-mini-icon-btn ${onlyBookmarked ? 'active' : ''}`}
                  onClick={onToggleOnlyBookmarked}
                  title={onlyBookmarked ? '取消仅看收藏' : `仅看收藏 (${bookmarkedIds.size})`}
                  aria-label="仅看收藏"
                >
                  <Bookmark size={14} fill={onlyBookmarked ? 'currentColor' : 'none'} />
                </button>
              </div>

              {activeDbMeta && (
                <div className="sidebar-active-db-desc">{activeDbMeta.descriptionZh}</div>
              )}

              {/* Compact Collection Filter Pills ONLY when browsing CBETA Full Canon (5,017 sutras) */}
              {activeDatabaseId === 'cbeta_canon' && (
                <div className="sidebar-cbeta-col-pills" role="group" aria-label="CBETA 藏别筛选">
                  {CBETA_COLLECTION_PILLS.map((col) => (
                    <button
                      key={col.id}
                      type="button"
                      className={`sidebar-col-pill ${cbetaCollectionFilter === col.id ? 'active' : ''}`}
                      onClick={() => setCbetaCollectionFilter(col.id)}
                    >
                      {col.label}
                    </button>
                  ))}
                </div>
              )}

              {/* Word-Style Directory Quick Search Input + Up/Down Match Stepping */}
              <div className="sidebar-word-search-bar">
                <Search size={13} className="sidebar-word-search-icon" aria-hidden="true" />
                <input
                  id="sidebar-directory-search-input"
                  type="search"
                  className="sidebar-word-search-input"
                  placeholder={
                    activeDbMeta
                      ? `在「${activeDbMeta.shortLabelZh}」目录中搜索…`
                      : '在当前目录中搜索卷号、咒名或关键词…'
                  }
                  value={dirSearchQuery}
                  onChange={(e) => setDirSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === 'Enter' && directoryRows.length > 0) {
                      e.preventDefault();
                      if (e.shiftKey) stepRelative(-1);
                      else if (selectedIdx < 0) openRow(directoryRows[0]);
                      else stepRelative(1);
                    } else if (e.key === 'Escape') {
                      setDirSearchQuery('');
                    }
                  }}
                />
                {dirSearchQuery && (
                  <button
                    id="sidebar-reset-filters-btn"
                    type="button"
                    className="sidebar-word-clear-btn"
                    onClick={() => setDirSearchQuery('')}
                    title="清空目录筛选"
                    aria-label="清空目录筛选"
                  >
                    <X size={13} />
                  </button>
                )}
                <div className="sidebar-word-step-btns">
                  <button
                    type="button"
                    className="sidebar-word-step-btn"
                    disabled={selectedIdx <= 0}
                    onClick={() => stepRelative(-1)}
                    title="上一条"
                    aria-label="上一条"
                  >
                    <ChevronUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="sidebar-word-step-btn"
                    disabled={directoryRows.length === 0 || selectedIdx >= directoryRows.length - 1}
                    onClick={() => stepRelative(1)}
                    title="下一条"
                    aria-label="下一条"
                  >
                    <ChevronDown size={13} />
                  </button>
                </div>
              </div>
            </div>

            {/* Clean Full-Height Sequential Directory List (Windowed around active entry!) */}
            <div ref={catalogListRef} className="dharani-catalog-list is-word-dir-list">
              {directoryRows.length === 0 ? (
                <div className="sidebar-empty-hint">
                  <div>当前目录中暂无匹配条目。</div>
                  {(dirSearchQuery || onlyBookmarked || cbetaCollectionFilter !== 'all') && (
                    <button
                      type="button"
                      className="btn-scholarly"
                      onClick={() => {
                        setDirSearchQuery('');
                        setCbetaCollectionFilter('all');
                        if (onlyBookmarked) onToggleOnlyBookmarked();
                      }}
                    >
                      <RotateCcw size={13} />
                      <span>显示本库全部条目</span>
                    </button>
                  )}
                </div>
              ) : (
                <>
                  {windowStart > 0 && (
                    <div className="sidebar-window-more-wrap">
                      <button
                        type="button"
                        className="sidebar-window-more-btn"
                        onClick={() => setExtraBefore((n) => n + WINDOW_STEP)}
                      >
                        <ChevronUp size={13} />
                        <span>向上显示更早条目（前有 {windowStart} 条）</span>
                      </button>
                    </div>
                  )}

                  {visibleRows.map((row, localIdx) => {
                    const globalNum = windowStart + localIdx + 1;
                    const isSelected = row.id === selectedId;
                    return (
                      <div
                        key={row.id}
                        data-entry-id={row.id}
                        className={`catalog-entry-row word-dir-row ${isSelected ? 'selected' : ''}`}
                      >
                        <button
                          id={`catalog-item-${row.id}`}
                          type="button"
                          className="catalog-entry-select-btn"
                          onClick={() => openRow(row)}
                        >
                          <div className="word-dir-title-line">
                            <span className="word-dir-seq-num">{globalNum}</span>
                            <span className="catalog-row-title-zh">{row.titleZh}</span>
                          </div>

                          <div className="catalog-row-meta-line">
                            <span className="catalog-taisho-tag">{row.codeTag}</span>
                            {row.subInfo && (
                              <span className="catalog-deity-snippet">{row.subInfo}</span>
                            )}
                          </div>
                        </button>

                        {onToggleBookmark && (
                          <div className="catalog-entry-actions">
                            <button
                              type="button"
                              className={`catalog-fav-btn ${row.isBookmarked ? 'is-bookmarked' : ''}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleBookmark(row.id);
                              }}
                              aria-label="收藏"
                            >
                              <Bookmark
                                size={13}
                                fill={row.isBookmarked ? 'currentColor' : 'none'}
                              />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {windowEnd < directoryRows.length && (
                    <div className="sidebar-window-more-wrap">
                      <button
                        id="btn-load-more-catalog"
                        type="button"
                        className="sidebar-window-more-btn"
                        onClick={() => setExtraAfter((n) => n + WINDOW_STEP)}
                      >
                        <ChevronDown size={13} />
                        <span>向下加载更多（剩余 {directoryRows.length - windowEnd} 条）</span>
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Footer Prev / Position / Next Bar */}
            <div className="sidebar-footer-bar">
              <button
                id="sidebar-prev-entry-btn"
                type="button"
                className="sidebar-step-btn"
                disabled={selectedIdx <= 0}
                onClick={() => stepRelative(-1)}
              >
                <ChevronLeft size={13} />
                <span>上一条</span>
              </button>

              <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>
                {selectedIdx >= 0
                  ? `${selectedIdx + 1} / ${directoryRows.length}`
                  : `${directoryRows.length} 条`}
              </span>

              <button
                id="sidebar-next-entry-btn"
                type="button"
                className="sidebar-step-btn"
                disabled={selectedIdx < 0 || selectedIdx >= directoryRows.length - 1}
                onClick={() => stepRelative(1)}
              >
                <span>下一条</span>
                <ChevronRight size={13} />
              </button>
            </div>
          </>
        ) : (
          /* Word-Style Current Document Outline Tab */
          <div className="dharani-catalog-list" style={{ padding: '0.75rem' }}>
            {resolvedCurrentEntry && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                <div style={{ fontWeight: 700, fontSize: '0.9rem', lineHeight: 1.4 }}>
                  {resolvedCurrentEntry.titleZh}
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  {getDatabaseMeta(resolveEntryDatabaseId(resolvedCurrentEntry)).labelZh} ·{' '}
                  {resolvedCurrentEntry.taishoNo}
                </div>

                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn-scholarly"
                    onClick={() => onJumpToSection?.('hero')}
                  >
                    <Crosshair size={13} />
                    <span>跳至顶部</span>
                  </button>
                  <button
                    type="button"
                    className="btn-scholarly"
                    onClick={() => onJumpToSection?.('original')}
                  >
                    <BookOpen size={13} />
                    <span>查看数据库原文</span>
                  </button>
                  {currentVerseCount > 0 && isPlaying && onStopPlayback && (
                    <button
                      type="button"
                      className="btn-scholarly primary"
                      onClick={onStopPlayback}
                    >
                      <Square size={13} />
                      <span>停止</span>
                    </button>
                  )}
                  {currentVerseCount > 0 &&
                    !isPlaying &&
                    classifyDharaniEntryKind(resolvedCurrentEntry) === 'dharani-sanskrit' &&
                    onPlayAllVerses && (
                      <button
                        type="button"
                        className="btn-scholarly primary"
                        onClick={onPlayAllVerses}
                      >
                        <Play size={13} />
                        <span>跟诵</span>
                      </button>
                    )}
                </div>

                {currentVerseCount > 1 && (
                  <>
                    <div className="sidebar-word-search-bar" style={{ marginTop: '0.2rem' }}>
                      <Search size={13} className="sidebar-word-search-icon" />
                      <input
                        type="search"
                        className="sidebar-word-search-input"
                        placeholder="筛选本篇句号或咒文…"
                        value={verseFilterQuery}
                        onChange={(e) => setVerseFilterQuery(e.target.value)}
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                      {resolvedCurrentEntry.verses
                        .map((v, arrIdx) => ({ v, arrIdx }))
                        .filter(({ v }) => {
                          const q = verseFilterQuery.trim().toLowerCase();
                          if (!q) return true;
                          return `${v.index} ${v.classicalTranslitZh || ''} ${v.iast || ''}`
                            .toLowerCase()
                            .includes(q);
                        })
                        .slice(0, 120)
                        .map(({ v, arrIdx }) => (
                          <button
                            key={v.id}
                            type="button"
                            className="catalog-entry-select-btn"
                            style={{
                              padding: '0.42rem 0.55rem',
                              border: '1px solid var(--border-subtle)',
                              borderRadius: '6px',
                            }}
                            onClick={() => {
                              onJumpToVerse?.(arrIdx);
                              onCloseMobile?.();
                            }}
                          >
                            <div
                              style={{
                                fontSize: '0.75rem',
                                fontWeight: 700,
                                color: 'var(--accent-vermilion)',
                              }}
                            >
                              第 {String(v.index).padStart(2, '0')} 句
                            </div>
                            <div
                              style={{
                                fontSize: '0.8rem',
                                color: 'var(--text-secondary)',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {v.classicalTranslitZh || v.iast}
                            </div>
                          </button>
                        ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </aside>
    </>
  );
};

export const SidebarFilter = React.memo(SidebarFilterInner);
