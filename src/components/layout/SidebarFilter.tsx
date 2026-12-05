/**
 * src/components/layout/SidebarFilter.tsx
 *
 * Word-Style Database Navigation Pane (`数据库目录` & `本篇大纲`):
 * - Automatically displays the ENTIRE sequential catalog of the currently active database
 *   (e.g., all 739 coalesced records of DB1 房山石经 in exact roll/line order, or all 5,017 CBETA sutras)
 *   so contiguous content is immediately visible & switchable!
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
  Filter,
  ListOrdered,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RotateCcw,
  Search,
  Sparkles,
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
import {
  loadMeritsFullIndex,
  type MeritsIndexPayload,
} from '../../services/corpus/meritsService';
import {
  buildCanonCatalogSmartFacets,
  buildDirectorySmartFacets,
  filterSmartFacetTags,
  type DirectorySmartFacetsResult,
  type SmartFacetKind,
  type SmartFacetTag,
} from '../../core/catalog/smartDirectoryFacets';

export type SidebarViewMode = 'catalog' | 'outline';

export interface SidebarFilterProps {
  /** Full corpus entries (all non-dynamic entries) */
  allEntries: DharaniEntry[];
  /** Full CBETA Canon catalog (5,017 sutras) */
  canonCatalog?: CanonCatalogItem[];
  /** Optional pre-loaded MERIT-SPEC v3.0 index for long-tail canonical sutra attribution */
  meritIndex?: MeritsIndexPayload | null;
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
  smartTag?: SmartFacetTag;
}

const CBETA_COLLECTION_PILLS = [
  { id: 'all', label: '全藏' },
  { id: 'T', label: '大正藏 T' },
  { id: 'X', label: '续藏 X' },
  { id: 'F', label: '房山 F' },
  { id: 'J', label: '嘉兴 J' },
] as const;

const SMART_KIND_LABELS: Record<SmartFacetKind, string> = {
  sutra: '经典',
  family: '法系',
  collection: '子集',
};

const SMART_TAG_PREVIEW_LIMIT = 5;
const WINDOW_HALF = 40;
const WINDOW_STEP = 60;

function formatCompactTag(entry: DharaniEntry): string {
  const primary = (entry.taishoNo || '').split('/')[0]?.trim();
  return primary || entry.provenance.cbetaId || entry.id;
}

function formatPillDisplayLabel(tag: SmartFacetTag): string {
  const fullChars = Array.from(tag.labelZh);
  return fullChars.length <= 10 ? tag.labelZh : tag.shortLabelZh;
}

const SidebarFilterInner: React.FC<SidebarFilterProps> = ({
  allEntries,
  canonCatalog = [],
  meritIndex: externalMeritIndex,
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
  const [activeSmartTagId, setActiveSmartTagId] = useState<string | null>(null);
  const [selectedFacetKind, setSelectedFacetKind] = useState<SmartFacetKind | null>(null);
  const [smartTagsExpanded, setSmartTagsExpanded] = useState<boolean>(false);
  const [smartTagSearchQuery, setSmartTagSearchQuery] = useState<string>('');
  const [loadedMeritIndex, setLoadedMeritIndex] = useState<MeritsIndexPayload | null>(null);
  const [verseFilterQuery, setVerseFilterQuery] = useState<string>('');
  const [extraBefore, setExtraBefore] = useState<number>(0);
  const [extraAfter, setExtraAfter] = useState<number>(0);

  const catalogListRef = useRef<HTMLDivElement>(null);

  const meritIndex = externalMeritIndex !== undefined ? externalMeritIndex : loadedMeritIndex;

  // Hydrate shared MERIT-SPEC v3.0 singleton index on client (zero extra network requests)
  useEffect(() => {
    if (externalMeritIndex !== undefined) return;
    let cancelled = false;
    loadMeritsFullIndex()
      .then((idx) => {
        if (!cancelled && idx) setLoadedMeritIndex(idx);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [externalMeritIndex]);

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

  // Reset smart filter state when switching databases
  useEffect(() => {
    setActiveSmartTagId(null);
    setSelectedFacetKind(null);
    setSmartTagsExpanded(false);
    setSmartTagSearchQuery('');
  }, [activeDatabaseId]);

  // Reset window expansion when switching database or directory filters
  useEffect(() => {
    setExtraBefore(0);
    setExtraAfter(0);
  }, [
    activeDatabaseId,
    dirSearchQuery,
    cbetaCollectionFilter,
    activeSmartTagId,
    onlyBookmarked,
  ]);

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

  // Base pool for the active database (respecting bookmark toggle & CBETA collection filter,
  // independent of dirSearchQuery / activeSmartTagId so smart facets stay stable while filtering!)
  const activeCanonBaseItems = useMemo<CanonCatalogItem[]>(() => {
    if (activeDatabaseId !== 'cbeta_canon') return [];
    const base = filterCatalog(canonCatalog, '', {
      collection: cbetaCollectionFilter === 'all' ? undefined : cbetaCollectionFilter,
    });
    if (!onlyBookmarked) return base;
    return base.filter((c) => bookmarkedIds.has(`canon-scripture-${c.id}`));
  }, [activeDatabaseId, canonCatalog, cbetaCollectionFilter, onlyBookmarked, bookmarkedIds]);

  const activeDbBaseEntries = useMemo<DharaniEntry[]>(() => {
    if (activeDatabaseId === 'cbeta_canon') return [];
    const pool: DharaniEntry[] = [];
    for (let i = 0; i < allEntries.length; i++) {
      const e = allEntries[i];
      if (e.id.startsWith('canon-scripture-')) continue;
      if (onlyBookmarked && !bookmarkedIds.has(e.id)) continue;
      if (activeDatabaseId !== 'all' && resolveEntryDatabaseId(e) !== activeDatabaseId) {
        continue;
      }
      pool.push(e);
    }
    return pool;
  }, [allEntries, activeDatabaseId, onlyBookmarked, bookmarkedIds]);

  // Universal smart canonical sutra & similarity facets for the active database
  const smartFacets = useMemo<DirectorySmartFacetsResult>(() => {
    if (activeDatabaseId === 'cbeta_canon') {
      return buildCanonCatalogSmartFacets(activeCanonBaseItems);
    }
    return buildDirectorySmartFacets({
      entries: activeDbBaseEntries,
      activeDatabaseId,
      canonCatalog,
      meritIndex,
    });
  }, [activeDatabaseId, activeCanonBaseItems, activeDbBaseEntries, canonCatalog, meritIndex]);

  const activeSmartTag = useMemo<SmartFacetTag | null>(() => {
    if (!activeSmartTagId) return null;
    return smartFacets.tagById.get(activeSmartTagId) ?? null;
  }, [activeSmartTagId, smartFacets.tagById]);

  const defaultFacetKind = useMemo<SmartFacetKind>(() => {
    const { sutra, family, collection } = smartFacets.kindCounts;
    if (
      (activeDatabaseId === 'db20_sanskrit_lexicons' ||
        activeDatabaseId === 'db27_otdo_dunhuang' ||
        activeDatabaseId === 'db30_suttacentral_paritta') &&
      collection > 0
    ) {
      return 'collection';
    }
    if (sutra > 0) return 'sutra';
    if (collection > 0) return 'collection';
    if (family > 0) return 'family';
    return 'sutra';
  }, [smartFacets.kindCounts, activeDatabaseId]);

  const activeFacetKind: SmartFacetKind =
    selectedFacetKind && smartFacets.kindCounts[selectedFacetKind] > 0
      ? selectedFacetKind
      : defaultFacetKind;

  const availableFacetKinds = useMemo<SmartFacetKind[]>(() => {
    const order: SmartFacetKind[] =
      activeDatabaseId === 'cbeta_canon' ||
      activeDatabaseId === 'db20_sanskrit_lexicons' ||
      activeDatabaseId === 'db27_otdo_dunhuang'
        ? ['collection', 'sutra', 'family']
        : ['sutra', 'family', 'collection'];
    return order.filter((k) => smartFacets.kindCounts[k] > 0);
  }, [smartFacets.kindCounts, activeDatabaseId]);

  const tagsForActiveKind = useMemo<SmartFacetTag[]>(() => {
    return smartFacets.tags.filter((t) => t.kind === activeFacetKind);
  }, [smartFacets.tags, activeFacetKind]);

  const drawerFilteredTags = useMemo<SmartFacetTag[]>(() => {
    const q = smartTagSearchQuery.trim();
    if (q) {
      // Search across ALL facet kinds when user types a tag query so any classic/deity/collection is found immediately
      return filterSmartFacetTags(smartFacets.tags, q);
    }
    return tagsForActiveKind;
  }, [smartTagSearchQuery, smartFacets.tags, tagsForActiveKind]);

  const previewSmartTags = useMemo<SmartFacetTag[]>(() => {
    const list = tagsForActiveKind.slice(0, SMART_TAG_PREVIEW_LIMIT);
    if (activeSmartTag && activeSmartTag.kind === activeFacetKind && !list.some((t) => t.id === activeSmartTag.id)) {
      return [activeSmartTag, ...list.slice(0, SMART_TAG_PREVIEW_LIMIT - 1)];
    }
    return list;
  }, [tagsForActiveKind, activeSmartTag, activeFacetKind]);

  // Recognized primary classic/group for the currently selected entry (enables 1-click "筛同类")
  const currentEntryPrimaryTag = useMemo<SmartFacetTag | null>(() => {
    if (!selectedId) return null;
    return smartFacets.primaryTagByEntryId.get(selectedId) ?? null;
  }, [selectedId, smartFacets.primaryTagByEntryId]);

  const showCurrentEntryQuickChip = Boolean(
    currentEntryPrimaryTag &&
      currentEntryPrimaryTag.kind !== 'collection' &&
      currentEntryPrimaryTag.count >= 2 &&
      activeSmartTag?.id !== currentEntryPrimaryTag.id &&
      !previewSmartTags.some((t) => t.id === currentEntryPrimaryTag.id)
  );

  // Sequential directory items strictly for the active database (preserving canonical roll/line order!)
  const directoryRows = useMemo<UnifiedDirectoryRow[]>(() => {
    const activeTagIdSet = activeSmartTag ? smartFacets.entryIdsByTag.get(activeSmartTag.id) : undefined;

    if (activeDatabaseId === 'cbeta_canon') {
      const tagScopedCanon = activeTagIdSet
        ? activeCanonBaseItems.filter((c) => activeTagIdSet.has(`canon-scripture-${c.id}`))
        : activeCanonBaseItems;
      const searchedCanon = dirSearchQuery.trim()
        ? filterCatalog(tagScopedCanon, dirSearchQuery)
        : tagScopedCanon;

      const rows: UnifiedDirectoryRow[] = [];
      for (let i = 0; i < searchedCanon.length; i++) {
        const c = searchedCanon[i];
        const synthId = `canon-scripture-${c.id}`;
        const pTag = smartFacets.primaryTagByEntryId.get(synthId);
        rows.push({
          id: synthId,
          titleZh: `《${c.title}》`,
          codeTag: c.id,
          subInfo:
            c.dharani > 0
              ? `${c.byline || '藏经'} · 含咒 ${c.dharani} 段`
              : c.byline || '藏经原典',
          isBookmarked: bookmarkedIds.has(synthId),
          kind: 'canon',
          canonItem: c,
          smartTag: pTag && pTag.kind === 'sutra' ? pTag : undefined,
        });
      }
      return rows;
    }

    const tagScopedEntries = activeTagIdSet
      ? activeDbBaseEntries.filter((e) => activeTagIdSet.has(e.id))
      : activeDbBaseEntries;

    const filtered = dirSearchQuery.trim()
      ? filterEntriesInDatabaseDirectory(tagScopedEntries, dirSearchQuery)
      : tagScopedEntries;

    return filtered.map((e) => {
      const pTag = smartFacets.primaryTagByEntryId.get(e.id);
      return {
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
        smartTag: pTag,
      };
    });
  }, [
    activeDatabaseId,
    activeCanonBaseItems,
    activeDbBaseEntries,
    activeSmartTag,
    smartFacets,
    dirSearchQuery,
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

  // Auto-scroll active item cleanly into view inside the sidebar container (or to top when a filter excludes it)
  useEffect(() => {
    if (sidebarMode !== 'catalog' || !catalogListRef.current) return;
    const container = catalogListRef.current;
    if (activeSmartTag && selectedIdx < 0) {
      container.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (!selectedId) return;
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
  }, [selectedId, selectedIdx, activeDatabaseId, activeSmartTag, sidebarMode]);

  const handleToggleSmartTag = useCallback((tagId: string) => {
    setActiveSmartTagId((prev) => (prev === tagId ? null : tagId));
    setSmartTagsExpanded(false);
    setSmartTagSearchQuery('');
  }, []);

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
            {/* Word-Style Top Control Block: Active Database Picker + Smart Classic/Similarity Tags + In-Directory Search */}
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
                    setActiveSmartTagId(null);
                    setSelectedFacetKind(null);
                    setSmartTagsExpanded(false);
                    setSmartTagSearchQuery('');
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
                <div className="sidebar-active-db-desc" title={activeDbMeta.descriptionZh}>
                  {activeDbMeta.descriptionZh}
                </div>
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

              {/* Universal Smart Canonical Sutra & Similarity Tag Filter (All 32 Databases!) */}
              {smartFacets.tags.length > 0 && (
                <div
                  id="sidebar-smart-filter-section"
                  className="sidebar-smart-filter-section"
                  role="region"
                  aria-label="智能经典与同类标签筛选"
                >
                  <div className="sidebar-smart-filter-header">
                    <div className="sidebar-smart-filter-title">
                      <Sparkles size={11} className="sidebar-smart-sparkle" aria-hidden="true" />
                      <span>智能筛选</span>
                      {availableFacetKinds.length > 1 && (
                        <div className="sidebar-smart-kind-tabs" role="tablist" aria-label="标签维度">
                          {availableFacetKinds.map((k) => (
                            <button
                              key={k}
                              id={`sidebar-smart-kind-${k}`}
                              type="button"
                              role="tab"
                              aria-selected={activeFacetKind === k}
                              className={`sidebar-smart-kind-tab ${activeFacetKind === k ? 'active' : ''}`}
                              onClick={() => {
                                setSelectedFacetKind(k);
                                setSmartTagSearchQuery('');
                              }}
                            >
                              {SMART_KIND_LABELS[k]}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {tagsForActiveKind.length > SMART_TAG_PREVIEW_LIMIT && (
                      <button
                        id="sidebar-smart-tags-expand-btn"
                        type="button"
                        className={`sidebar-smart-expand-btn ${smartTagsExpanded ? 'is-open' : ''}`}
                        onClick={() => {
                          setSmartTagsExpanded((v) => !v);
                          if (smartTagsExpanded) setSmartTagSearchQuery('');
                        }}
                        aria-expanded={smartTagsExpanded}
                      >
                        <span>
                          {smartTagsExpanded ? '收起' : `全部 ${tagsForActiveKind.length}`}
                        </span>
                        {smartTagsExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                      </button>
                    )}
                  </div>

                  {/* Active Smart Tag Filter Banner */}
                  {activeSmartTag && (
                    <div className="sidebar-smart-active-banner" role="status">
                      <span
                        className="sidebar-smart-active-label"
                        title={
                          activeSmartTag.subLabel
                            ? `${activeSmartTag.labelZh}（${activeSmartTag.subLabel}）`
                            : activeSmartTag.labelZh
                        }
                      >
                        <Filter size={11} aria-hidden="true" />
                        <span className="sidebar-smart-active-text">
                          {activeSmartTag.labelZh}
                        </span>
                        <span className="sidebar-smart-active-count">
                          {activeSmartTag.count}条
                        </span>
                      </span>
                      <button
                        id="sidebar-smart-tag-clear-btn"
                        type="button"
                        className="sidebar-smart-active-clear"
                        onClick={() => setActiveSmartTagId(null)}
                        title="清除智能标签筛选"
                        aria-label="清除智能标签筛选"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  )}

                  {/* 1-Click Peer Filter for Currently Viewed Entry (when not already shown in top preview) */}
                  {showCurrentEntryQuickChip && currentEntryPrimaryTag && (
                    <button
                      id="sidebar-smart-current-peer-btn"
                      type="button"
                      className="sidebar-smart-peer-quick-btn"
                      onClick={() => handleToggleSmartTag(currentEntryPrimaryTag.id)}
                      title={`点击筛选本库全部「${currentEntryPrimaryTag.labelZh}」同类条目`}
                    >
                      <span className="sidebar-smart-peer-prefix">本条同类</span>
                      <span className="sidebar-smart-peer-name">
                        {formatPillDisplayLabel(currentEntryPrimaryTag)}
                      </span>
                      <span className="sidebar-smart-pill-count">
                        {currentEntryPrimaryTag.count}
                      </span>
                    </button>
                  )}

                  {!smartTagsExpanded ? (
                    /* Compact Top Smart Tag Pills */
                    <div className="sidebar-smart-tag-strip" role="group" aria-label="热门智能经典标签">
                      {previewSmartTags.map((tag) => {
                        const isActive = activeSmartTag?.id === tag.id;
                        const isCurrentEntryMatch =
                          !isActive && currentEntryPrimaryTag?.id === tag.id;
                        return (
                          <button
                            key={tag.id}
                            id={`smart-tag-pill-${tag.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`}
                            type="button"
                            className={`sidebar-smart-pill ${isActive ? 'active' : ''} ${
                              isCurrentEntryMatch ? 'is-current-match' : ''
                            }`}
                            onClick={() => handleToggleSmartTag(tag.id)}
                            title={
                              tag.subLabel
                                ? `${tag.labelZh}（${tag.subLabel}）· ${tag.count} 条`
                                : `${tag.labelZh} · ${tag.count} 条`
                            }
                            aria-pressed={isActive}
                          >
                            <span className="sidebar-smart-pill-label">
                              {formatPillDisplayLabel(tag)}
                            </span>
                            <span className="sidebar-smart-pill-count">{tag.count}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    /* Expanded Searchable Smart Tag Drawer */
                    <div className="sidebar-smart-tag-drawer">
                      <div className="sidebar-smart-drawer-search">
                        <Search size={11} className="sidebar-smart-drawer-search-icon" aria-hidden="true" />
                        <input
                          id="sidebar-smart-tag-search-input"
                          type="search"
                          className="sidebar-smart-drawer-input"
                          placeholder="搜经典名、本尊或梵文标签，如「不空神变」…"
                          value={smartTagSearchQuery}
                          onChange={(e) => setSmartTagSearchQuery(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              if (smartTagSearchQuery) setSmartTagSearchQuery('');
                              else setSmartTagsExpanded(false);
                            }
                          }}
                        />
                        {smartTagSearchQuery && (
                          <button
                            type="button"
                            className="sidebar-word-clear-btn"
                            onClick={() => setSmartTagSearchQuery('')}
                            aria-label="清空标签搜索"
                          >
                            <X size={11} />
                          </button>
                        )}
                      </div>

                      <div className="sidebar-smart-drawer-list">
                        {drawerFilteredTags.length === 0 ? (
                          <div className="sidebar-smart-drawer-empty">
                            未找到匹配的经典或同类标签
                          </div>
                        ) : (
                          drawerFilteredTags.map((tag) => {
                            const isActive = activeSmartTag?.id === tag.id;
                            const isCurrentEntryMatch =
                              !isActive && currentEntryPrimaryTag?.id === tag.id;
                            return (
                              <button
                                key={tag.id}
                                type="button"
                                className={`sidebar-smart-pill is-drawer-pill ${
                                  isActive ? 'active' : ''
                                } ${isCurrentEntryMatch ? 'is-current-match' : ''}`}
                                onClick={() => handleToggleSmartTag(tag.id)}
                                title={
                                  tag.subLabel
                                    ? `${tag.labelZh}（${tag.subLabel}）· ${tag.count} 条`
                                    : `${tag.labelZh} · ${tag.count} 条`
                                }
                                aria-pressed={isActive}
                              >
                                <span className="sidebar-smart-pill-label">{tag.labelZh}</span>
                                <span className="sidebar-smart-pill-count">{tag.count}</span>
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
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
                    activeSmartTag
                      ? `在「${activeSmartTag.shortLabelZh}」(${activeSmartTag.count}) 中搜索…`
                      : activeDbMeta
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
                  {(dirSearchQuery ||
                    onlyBookmarked ||
                    cbetaCollectionFilter !== 'all' ||
                    activeSmartTag) && (
                    <button
                      type="button"
                      className="btn-scholarly"
                      onClick={() => {
                        setDirSearchQuery('');
                        setCbetaCollectionFilter('all');
                        setActiveSmartTagId(null);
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
                    const showRowSmartPill =
                      Boolean(row.smartTag) &&
                      row.smartTag!.id !== activeSmartTag?.id &&
                      row.smartTag!.kind === 'sutra';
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
                            {showRowSmartPill && row.smartTag ? (
                              <span
                                className="catalog-smart-origin-pill"
                                title={`智能识别出自：${row.smartTag.labelZh}`}
                              >
                                {row.smartTag.shortLabelZh}
                              </span>
                            ) : (
                              row.subInfo && (
                                <span className="catalog-deity-snippet">{row.subInfo}</span>
                              )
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
