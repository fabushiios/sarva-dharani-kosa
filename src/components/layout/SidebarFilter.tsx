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
import React, {
  useState,
  useMemo,
  useEffect,
  useRef,
  useCallback,
  useDeferredValue,
} from 'react';
import {
  Bookmark,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Crosshair,
  Database,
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
  filterEntriesInDatabaseDirectory,
  normalizeLiteralSearchText,
} from '../../core/search/searchEngine';
import { canChantDharaniEntry } from '../../core/provenance/fieldProvenance';
import { filterCatalog } from '../../services/canon/canonLibraryService';
import type { MeritsIndexPayload } from '../../services/corpus/meritsService';
import {
  buildCanonCatalogSmartFacets,
  buildDirectorySmartFacets,
  filterSmartFacetTags,
  type DirectorySmartFacetsResult,
  type SmartFacetKind,
  type SmartFacetTag,
} from '../../core/catalog/smartDirectoryFacets';
import { resolveCuratedClassicPicks } from '../../core/reader/readingPresentation';

export type SidebarViewMode = 'catalog' | 'outline';

export interface SidebarFilterProps {
  /** Full corpus entries (all non-dynamic entries) */
  allEntries: DharaniEntry[];
  /** Full CBETA Canon catalog (5,017 sutras) */
  canonCatalog?: CanonCatalogItem[];
  /** Optional pre-computed per-database counts shared from App to avoid duplicate O(N) scans */
  dbCounts?: ReadonlyMap<DatabaseGroupId, number>;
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

const SMART_KIND_HEADINGS: Record<SmartFacetKind, string> = {
  sutra: '按经典筛选',
  family: '按法系筛选',
  collection: '按子集筛选',
};

const SMART_RAIL_LIMIT = 14;
const SMART_DRAWER_PAGE = 80;
const WINDOW_HALF = 40;
const WINDOW_STEP = 60;

const SIDEBAR_DB_GROUPS: Array<{ label: string; ids: ReadonlyArray<DatabaseGroupId> }> = [
  {
    label: '核心原典与大藏经',
    ids: ['db1_fangshan', 'gretil_canon', 'cbeta_canon', 'db2_taisho_ext'],
  },
  {
    label: '梵文陀罗尼与贝叶写本',
    ids: [
      'db3_dsbc_gretil',
      'db5_buddhanexus',
      'db6_sarit',
      'db7_cudl_hidas',
      'db10_all_nibs',
      'db12_muktabodha_ochs',
      'db14_utokyo_skt',
      'db16_sanskrit_tantra_ext',
      'db17_sadhanamala',
      'db18_ngmcp',
      'db22_sanskritdocuments',
    ],
  },
  {
    label: '东亚密教悉昙・图像・辞典',
    ids: [
      'db13_jp_mikkyo_siddham',
      'db15_shingon_visiblemantra',
      'db20_sanskrit_lexicons',
      'db23_sat_iconography_hbg',
      'db24_jp_iiif_manuscripts',
      'db25_koryo_tripitaka',
    ],
  },
  {
    label: '藏文・丝路・巴利・多语对勘',
    ids: [
      'db4_84000',
      'db8_polyglotta',
      'db9_rkts',
      'db11_idp_dunhuang',
      'db19_titus_cetom',
      'db21_gandhari',
      'db26_bdrc_openpecha',
      'db27_otdo_dunhuang',
      'db28_lotsawa_house',
      'db29_turfan_silkroad',
      'db30_suttacentral_paritta',
    ],
  },
];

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
  dbCounts: externalDbCounts,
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
  const [showClassicPicks, setShowClassicPicks] = useState<boolean>(false);
  const deferredDirSearchQuery = useDeferredValue(dirSearchQuery);
  const [cbetaCollectionFilter, setCbetaCollectionFilter] = useState<string>('all');
  const [activeSmartTagId, setActiveSmartTagId] = useState<string | null>(null);
  const [selectedFacetKind, setSelectedFacetKind] = useState<SmartFacetKind | null>(null);
  const [smartTagsExpanded, setSmartTagsExpanded] = useState<boolean>(false);
  const [smartTagSearchQuery, setSmartTagSearchQuery] = useState<string>('');
  const deferredSmartTagSearchQuery = useDeferredValue(smartTagSearchQuery);
  const [drawerTagLimit, setDrawerTagLimit] = useState<number>(SMART_DRAWER_PAGE);
  const [verseFilterQuery, setVerseFilterQuery] = useState<string>('');
  const deferredVerseFilterQuery = useDeferredValue(verseFilterQuery);
  const [outlineVerseLimit, setOutlineVerseLimit] = useState<number>(120);
  const [extraBefore, setExtraBefore] = useState<number>(0);
  const [extraAfter, setExtraAfter] = useState<number>(0);

  useEffect(() => {
    setOutlineVerseLimit(120);
  }, [selectedId, deferredVerseFilterQuery]);

  useEffect(() => {
    setDrawerTagLimit(SMART_DRAWER_PAGE);
  }, [smartTagsExpanded, deferredSmartTagSearchQuery, selectedFacetKind, activeDatabaseId]);

  const catalogListRef = useRef<HTMLDivElement>(null);
  const smartFilterSectionRef = useRef<HTMLDivElement>(null);
  const smartRailRef = useRef<HTMLDivElement>(null);
  const smartDrawerInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!smartTagsExpanded) return;
    const focusTimer = window.setTimeout(() => smartDrawerInputRef.current?.focus(), 20);
    const handlePointerDown = (ev: MouseEvent) => {
      if (
        smartFilterSectionRef.current &&
        !smartFilterSectionRef.current.contains(ev.target as Node)
      ) {
        setSmartTagsExpanded(false);
        setSmartTagSearchQuery('');
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [smartTagsExpanded]);

  const meritIndex = externalMeritIndex ?? null;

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
    deferredDirSearchQuery,
    cbetaCollectionFilter,
    activeSmartTagId,
    onlyBookmarked,
  ]);

  // Reuse App's pre-computed per-database counts when passed, falling back to local computation
  const dbCounts = useMemo<ReadonlyMap<DatabaseGroupId, number>>(() => {
    if (externalDbCounts) return externalDbCounts;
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
  }, [externalDbCounts, allEntries, canonCatalog.length]);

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
    const q = deferredSmartTagSearchQuery.trim();
    if (q) {
      // Search across ALL facet kinds when user types a tag query so any classic/deity/collection is found immediately
      return filterSmartFacetTags(smartFacets.tags, q);
    }
    return tagsForActiveKind;
  }, [deferredSmartTagSearchQuery, smartFacets.tags, tagsForActiveKind]);

  const railSmartTags = useMemo<SmartFacetTag[]>(() => {
    const rest = tagsForActiveKind
      .filter((t) => t.id !== activeSmartTag?.id)
      .slice(0, SMART_RAIL_LIMIT);
    return activeSmartTag ? [activeSmartTag, ...rest] : rest;
  }, [tagsForActiveKind, activeSmartTag]);

  // Recognized primary classic/group for the currently selected entry (1-click peer filter inside drawer)
  const currentEntryPrimaryTag = useMemo<SmartFacetTag | null>(() => {
    if (!selectedId) return null;
    return smartFacets.primaryTagByEntryId.get(selectedId) ?? null;
  }, [selectedId, smartFacets.primaryTagByEntryId]);

  const showCurrentEntryDrawerShortcut = Boolean(
    currentEntryPrimaryTag &&
      currentEntryPrimaryTag.kind !== 'collection' &&
      currentEntryPrimaryTag.count >= 2 &&
      activeSmartTag?.id !== currentEntryPrimaryTag.id
  );

  const handleSmartRailWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const el = smartRailRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      el.scrollLeft += e.deltaY;
    }
  }, []);

  // Sequential directory items strictly for the active database (preserving canonical roll/line order!)
  // Bookmark membership is read O(1) at render time on visibleRows so toggling a bookmark NEVER rebuilds 5,017 rows!
  const directoryRows = useMemo<UnifiedDirectoryRow[]>(() => {
    const activeTagIdSet = activeSmartTag ? smartFacets.entryIdsByTag.get(activeSmartTag.id) : undefined;
    const trimmedSearch = deferredDirSearchQuery.trim();

    if (activeDatabaseId === 'cbeta_canon') {
      const tagScopedCanon = activeTagIdSet
        ? activeCanonBaseItems.filter((c) => activeTagIdSet.has(`canon-scripture-${c.id}`))
        : activeCanonBaseItems;
      const searchedCanon = trimmedSearch
        ? filterCatalog(tagScopedCanon, trimmedSearch)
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

    const filtered = trimmedSearch
      ? filterEntriesInDatabaseDirectory(tagScopedEntries, trimmedSearch)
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
    deferredDirSearchQuery,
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

  const outlineMatchedVerses = useMemo(() => {
    if (!activeEntry || activeEntry.verses.length <= 1) return [];
    const rawQ = deferredVerseFilterQuery.trim();
    const normQ = rawQ ? normalizeLiteralSearchText(rawQ).replace(/\s+/g, ' ').trim() : '';
    const rawQLower = rawQ.toLowerCase();
    const out: Array<{ v: DharaniEntry['verses'][number]; arrIdx: number }> = [];
    for (let arrIdx = 0; arrIdx < activeEntry.verses.length; arrIdx++) {
      const v = activeEntry.verses[arrIdx];
      if (!rawQ) {
        out.push({ v, arrIdx });
        continue;
      }
      const rawHay = `${v.index} ${v.classicalTranslitZh || ''} ${v.iast || ''} ${v.modernPhoneticZh || ''}`;
      if (
        rawHay.toLowerCase().includes(rawQLower) ||
        Boolean(normQ && normalizeLiteralSearchText(rawHay).includes(normQ))
      ) {
        out.push({ v, arrIdx });
      }
    }
    return out;
  }, [activeEntry, deferredVerseFilterQuery]);

  // Auto-scroll active item cleanly into view inside the sidebar container (or to top when a filter excludes it)
  useEffect(() => {
    if (sidebarMode !== 'catalog' || !catalogListRef.current) return;
    const container = catalogListRef.current;
    if (activeSmartTag && selectedIdx < 0) {
      container.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (!selectedId) return;
    const escapedId =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(selectedId)
        : selectedId.replace(/["\\]/g, '\\$&');
    const activeEl = container.querySelector<HTMLElement>(`[data-entry-id="${escapedId}"]`);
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
    smartRailRef.current?.scrollTo({ left: 0, behavior: 'smooth' });
  }, []);

  const handleClearSmartTag = useCallback(() => {
    setActiveSmartTagId(null);
    smartRailRef.current?.scrollTo({ left: 0, behavior: 'smooth' });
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
    () => allEntries.filter((e) => !e.id.startsWith('canon-scripture-')).length,
    [allEntries]
  );

  const curatedClassicPicks = useMemo(
    () => resolveCuratedClassicPicks(allEntries),
    [allEntries]
  );

  const groupedDbCatalog = useMemo(() => {
    const byId = new Map(DATABASE_CATALOG_LIST.map((db) => [db.id, db]));
    const assigned = new Set<DatabaseGroupId>();
    const groups = SIDEBAR_DB_GROUPS.map((g) => {
      const items = g.ids
        .map((id) => byId.get(id))
        .filter((item): item is (typeof DATABASE_CATALOG_LIST)[number] => Boolean(item));
      items.forEach((it) => assigned.add(it.id));
      return { label: g.label, items };
    }).filter((g) => g.items.length > 0);
    const extras = DATABASE_CATALOG_LIST.filter((db) => !assigned.has(db.id));
    if (extras.length > 0) {
      groups.push({ label: '其他佛典库', items: extras });
    }
    return groups;
  }, []);

  const switchDatabaseCleanly = useCallback(
    (nextDb: DatabaseGroupId | 'all') => {
      setShowClassicPicks(false);
      setDirSearchQuery('');
      setActiveSmartTagId(null);
      setSelectedFacetKind(null);
      setSmartTagsExpanded(false);
      setSmartTagSearchQuery('');
      onSelectDatabaseId(nextDb);
    },
    [onSelectDatabaseId]
  );

  const smartHeading = SMART_KIND_HEADINGS[activeFacetKind] || '按经典筛选';
  const showExpandDrawerBtn =
    smartFacets.tags.length > 1 &&
    (tagsForActiveKind.length > 3 || availableFacetKinds.length > 1);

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
        <div className="mobile-sheet-grabber sidebar-mobile-only-grabber" aria-hidden="true" />
        {/* Clean Editorial Underline Mode Tabs: 数据库目录 | 本篇大纲 */}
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
              aria-label="收起左侧导航栏"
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
              aria-label="关闭目录"
            >
              <X size={15} />
            </button>
          )}
        </div>

        {sidebarMode === 'catalog' ? (
          <>
            {/* Layered Scriptorium Navigation Controls */}
            <div className="sidebar-word-controls">
              {/* Quick 4-Category Collection Strip */}
              <div className="sidebar-quick-collections" role="group" aria-label="藏经快捷分类">
                <button
                  id="sidebar-quick-classics-btn"
                  type="button"
                  className={`sidebar-quick-col-btn ${showClassicPicks ? 'active' : ''}`}
                  aria-expanded={showClassicPicks}
                  onClick={() => setShowClassicPicks((v) => !v)}
                  title="一键直达常用经典名咒（心经、大白伞盖、大悲咒、药师咒等）"
                >
                  <Sparkles size={12} aria-hidden="true" />
                  <span>经典名咒</span>
                </button>
                <button
                  type="button"
                  className={`sidebar-quick-col-btn ${!showClassicPicks && activeDatabaseId === 'db1_fangshan' ? 'active' : ''}`}
                  onClick={() => switchDatabaseCleanly('db1_fangshan')}
                >
                  <span>房山石经</span>
                </button>
                <button
                  type="button"
                  className={`sidebar-quick-col-btn ${!showClassicPicks && activeDatabaseId === 'gretil_canon' ? 'active' : ''}`}
                  onClick={() => switchDatabaseCleanly('gretil_canon')}
                >
                  <span>梵本原典</span>
                </button>
                <button
                  type="button"
                  className={`sidebar-quick-col-btn ${!showClassicPicks && activeDatabaseId === 'cbeta_canon' ? 'active' : ''}`}
                  onClick={() => switchDatabaseCleanly('cbeta_canon')}
                >
                  <span>CBETA 藏经</span>
                </button>
              </div>

              {/* Curated Classic Mantras Quick-Jump Panel */}
              {showClassicPicks && curatedClassicPicks.length > 0 && (
                <div className="sidebar-classics-panel" role="region" aria-label="常用经典名咒快捷直达">
                  {curatedClassicPicks.map((pick) => {
                    const isCurrent = pick.entry.id === selectedId;
                    return (
                      <button
                        key={pick.specId}
                        type="button"
                        className={`sidebar-classic-pick-btn ${isCurrent ? 'active' : ''}`}
                        onClick={() => {
                          const targetDb = resolveEntryDatabaseId(pick.entry);
                          if (targetDb !== activeDatabaseId) {
                            onSelectDatabaseId(targetDb);
                          }
                          onSelectEntry(pick.entry.id);
                          setShowClassicPicks(false);
                          onCloseMobile?.();
                        }}
                      >
                        <span className="sidebar-classic-pick-title">{pick.labelZh}</span>
                        <span className="sidebar-classic-pick-sub">{pick.subZh}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Step 1: Grouped 32-Database Picker + Bookmark Filter */}
              <div className="sidebar-db-switcher-row">
                <div
                  className="sidebar-db-picker-wrap"
                  title={
                    activeDbMeta?.descriptionZh ||
                    '全部 30 大国际佛典库 + GRETIL / CBETA 藏经合览（共 32 个数据源）'
                  }
                >
                  <Database size={14} className="sidebar-db-picker-icon" aria-hidden="true" />
                  <select
                    id="sidebar-12db-select"
                    className="sidebar-db-select is-primary-db-picker"
                    aria-label="切换数据库目录"
                    value={activeDatabaseId}
                    onChange={(e) => {
                      const nextDb = e.target.value as DatabaseGroupId | 'all';
                      switchDatabaseCleanly(nextDb);
                    }}
                  >
                    {groupedDbCatalog.map((group) => (
                      <optgroup key={group.label} label={group.label}>
                        {group.items.map((db) => {
                          const cnt = dbCounts.get(db.id) || 0;
                          return (
                            <option key={db.id} value={db.id}>
                              {db.labelZh} ({cnt.toLocaleString()})
                            </option>
                          );
                        })}
                      </optgroup>
                    ))}
                    <optgroup label="全库合览">
                      <option value="all">
                        全部数据库合览 ({totalNonDynamicEntries.toLocaleString()})
                      </option>
                    </optgroup>
                  </select>
                  <ChevronDown size={14} className="sidebar-db-picker-chevron" aria-hidden="true" />
                </div>

                <button
                  id="filter-bookmarks-toggle"
                  type="button"
                  className={`sidebar-mini-icon-btn ${onlyBookmarked ? 'active' : ''}`}
                  onClick={onToggleOnlyBookmarked}
                  title={onlyBookmarked ? '取消仅看收藏' : `仅看收藏 (${bookmarkedIds.size})`}
                  aria-label="仅看收藏"
                  aria-pressed={onlyBookmarked}
                >
                  <Bookmark size={14} fill={onlyBookmarked ? 'currentColor' : 'none'} />
                </button>
              </div>

              {/* Compact Collection Strip ONLY when browsing CBETA Full Canon */}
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

              {/* Step 2: Single-Line Smart Classic & Similarity Filter Rail (Zero Nested Card Clutter) */}
              {smartFacets.tags.length > 0 && (
                <div
                  ref={smartFilterSectionRef}
                  id="sidebar-smart-filter-section"
                  className="sidebar-smart-filter-section"
                  role="region"
                  aria-label={`智能筛选 · ${smartHeading}`}
                >
                  <div className="sidebar-smart-filter-header">
                    <span className="sidebar-smart-filter-heading">{smartHeading}</span>
                    {showExpandDrawerBtn && (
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
                        {smartTagsExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                      </button>
                    )}
                  </div>

                  <div className="sidebar-smart-rail-wrap">
                    <div
                      ref={smartRailRef}
                      className="sidebar-smart-rail"
                      role="group"
                      aria-label="快捷经典标签筛选"
                      onWheel={handleSmartRailWheel}
                    >
                      <button
                        id="smart-tag-pill-all"
                        type="button"
                        className={`sidebar-smart-pill is-reset-pill ${!activeSmartTag ? 'active' : ''}`}
                        onClick={handleClearSmartTag}
                        aria-pressed={!activeSmartTag}
                      >
                        <span className="sidebar-smart-pill-label">全部</span>
                      </button>

                      {railSmartTags.map((tag) => {
                        const isActive = activeSmartTag?.id === tag.id;
                        const isCurrentEntryMatch =
                          !isActive && currentEntryPrimaryTag?.id === tag.id;
                        return (
                          <button
                            key={tag.id}
                            id={
                              isActive
                                ? 'sidebar-smart-tag-clear-btn'
                                : `smart-tag-pill-${tag.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
                            }
                            type="button"
                            className={`sidebar-smart-pill ${isActive ? 'active' : ''} ${
                              isCurrentEntryMatch ? 'is-current-match' : ''
                            }`}
                            onClick={() => handleToggleSmartTag(tag.id)}
                            title={
                              isActive
                                ? `点击取消筛选「${tag.labelZh}」`
                                : tag.subLabel
                                ? `${tag.labelZh}（${tag.subLabel}）· ${tag.count} 条`
                                : `${tag.labelZh} · ${tag.count} 条`
                            }
                            aria-pressed={isActive}
                          >
                            {isCurrentEntryMatch && (
                              <span className="sidebar-smart-match-dot" aria-hidden="true" />
                            )}
                            <span className="sidebar-smart-pill-label">
                              {formatPillDisplayLabel(tag)}
                            </span>
                            <span className="sidebar-smart-pill-count">{tag.count}</span>
                            {isActive && (
                              <X size={11} className="sidebar-smart-pill-x" aria-hidden="true" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Floating Scannable Vertical Filter Popover (Zero Layout Shift) */}
                  {smartTagsExpanded && (
                    <div className="sidebar-smart-tag-drawer">
                      <div className="sidebar-smart-drawer-search">
                        <Search
                          size={12}
                          className="sidebar-smart-drawer-search-icon"
                          aria-hidden="true"
                        />
                        <input
                          ref={smartDrawerInputRef}
                          id="sidebar-smart-tag-search-input"
                          type="search"
                          className="sidebar-smart-drawer-input"
                          placeholder="搜经典、本尊或梵文，如「不空神变」…"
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
                            <X size={12} />
                          </button>
                        )}
                      </div>

                      {availableFacetKinds.length > 1 && !smartTagSearchQuery.trim() && (
                        <div className="sidebar-smart-kind-tabs" role="tablist" aria-label="筛选维度">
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
                              <span>{SMART_KIND_LABELS[k]}</span>
                              <span className="sidebar-smart-kind-count">
                                {smartFacets.kindCounts[k]}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                      {showCurrentEntryDrawerShortcut &&
                        currentEntryPrimaryTag &&
                        !smartTagSearchQuery.trim() && (
                          <button
                            id="sidebar-smart-current-peer-btn"
                            type="button"
                            className="sidebar-smart-peer-quick-btn"
                            onClick={() => handleToggleSmartTag(currentEntryPrimaryTag.id)}
                          >
                            <span className="sidebar-smart-peer-prefix">本条所属</span>
                            <span className="sidebar-smart-peer-name">
                              {currentEntryPrimaryTag.labelZh}
                            </span>
                            <span className="sidebar-smart-drawer-row-count">
                              {currentEntryPrimaryTag.count}
                            </span>
                          </button>
                        )}

                      <div className="sidebar-smart-drawer-list" role="listbox" aria-label="经典标签列表">
                        {drawerFilteredTags.length === 0 ? (
                          <div className="sidebar-smart-drawer-empty">
                            未找到匹配的经典或同类标签
                          </div>
                        ) : (
                          <>
                            {drawerFilteredTags.slice(0, drawerTagLimit).map((tag) => {
                              const isActive = activeSmartTag?.id === tag.id;
                              const isCurrentEntryMatch =
                                !isActive && currentEntryPrimaryTag?.id === tag.id;
                              return (
                                <button
                                  key={tag.id}
                                  type="button"
                                  role="option"
                                  aria-selected={isActive}
                                  className={`sidebar-smart-drawer-row ${isActive ? 'active' : ''} ${
                                    isCurrentEntryMatch ? 'is-current-match' : ''
                                  }`}
                                  onClick={() => handleToggleSmartTag(tag.id)}
                                  title={
                                    tag.subLabel
                                      ? `${tag.labelZh}（${tag.subLabel}）· ${tag.count} 条`
                                      : `${tag.labelZh} · ${tag.count} 条`
                                  }
                                >
                                  <span className="sidebar-smart-drawer-row-main">
                                    <span className="sidebar-smart-drawer-row-title">
                                      {tag.labelZh}
                                    </span>
                                    {tag.subLabel && (
                                      <span className="sidebar-smart-drawer-row-sub">
                                        {tag.subLabel}
                                      </span>
                                    )}
                                  </span>
                                  <span className="sidebar-smart-drawer-row-right">
                                    <span className="sidebar-smart-drawer-row-count">
                                      {tag.count}
                                    </span>
                                    {isActive && <Check size={13} aria-hidden="true" />}
                                  </span>
                                </button>
                              );
                            })}
                            {drawerFilteredTags.length > drawerTagLimit && (
                              <button
                                type="button"
                                className="sidebar-window-more-btn"
                                onClick={() => setDrawerTagLimit((n) => n + SMART_DRAWER_PAGE)}
                              >
                                <ChevronDown size={13} />
                                <span>
                                  显示更多标签（已显示 {drawerTagLimit} / {drawerFilteredTags.length}）
                                </span>
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Step 3: Clean Single-Line In-Directory Search */}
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
                      ? `搜索「${activeDbMeta.shortLabelZh}」咒名或经号…`
                      : '搜索目录咒名、卷号或经号…'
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
                    title="清空目录搜索"
                    aria-label="清空目录搜索"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>

            {/* Serene Full-Height Sequential Directory List (Windowed around active entry) */}
            <div ref={catalogListRef} className="dharani-catalog-list is-word-dir-list">
              {directoryRows.length === 0 ? (
                <div className="sidebar-empty-hint">
                  <div>当前筛选条件下暂无匹配条目</div>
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
                        <span>向上展开更早条目（前有 {windowStart} 条）</span>
                      </button>
                    </div>
                  )}

                  {visibleRows.map((row, localIdx) => {
                    const globalNum = windowStart + localIdx + 1;
                    const isSelected = row.id === selectedId;
                    const isRowBookmarked = bookmarkedIds.has(row.id);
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
                            <span className="catalog-taisho-code">{row.codeTag}</span>
                            {showRowSmartPill && row.smartTag ? (
                              <>
                                <span className="catalog-meta-dot" aria-hidden="true">·</span>
                                <span
                                  className="catalog-smart-origin-pill"
                                  title={`智能识别出自：${row.smartTag.labelZh}`}
                                >
                                  {row.smartTag.shortLabelZh}
                                </span>
                              </>
                            ) : (
                              row.subInfo && (
                                <>
                                  <span className="catalog-meta-dot" aria-hidden="true">·</span>
                                  <span className="catalog-deity-snippet">{row.subInfo}</span>
                                </>
                              )
                            )}
                          </div>
                        </button>

                        {onToggleBookmark && (
                          <div className="catalog-entry-actions">
                            <button
                              type="button"
                              className={`catalog-fav-btn ${isRowBookmarked ? 'is-bookmarked' : ''}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleBookmark(row.id);
                              }}
                              title={isRowBookmarked ? '取消收藏' : '加入收藏'}
                              aria-label="收藏"
                            >
                              <Bookmark
                                size={13}
                                fill={isRowBookmarked ? 'currentColor' : 'none'}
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

            {/* Minimalist Symmetric Footer Bar */}
            <div className="sidebar-footer-bar">
              <button
                id="sidebar-prev-entry-btn"
                type="button"
                className="sidebar-step-btn"
                disabled={selectedIdx <= 0}
                onClick={() => stepRelative(-1)}
              >
                <ChevronLeft size={14} />
                <span>上一条</span>
              </button>

              <span className="sidebar-footer-progress">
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
                <ChevronRight size={14} />
              </button>
            </div>
          </>
        ) : (
          /* Refined Current Document Outline Tab */
          <div className="dharani-catalog-list sidebar-outline-body">
            {resolvedCurrentEntry && (
              <div className="sidebar-outline-inner">
                <div className="sidebar-outline-head">
                  <div className="sidebar-outline-title">{resolvedCurrentEntry.titleZh}</div>
                  <div className="sidebar-outline-meta">
                    {getDatabaseMeta(resolveEntryDatabaseId(resolvedCurrentEntry)).shortLabelZh} ·{' '}
                    {resolvedCurrentEntry.taishoNo}
                  </div>
                </div>

                <div className="sidebar-outline-actions">
                  <button
                    type="button"
                    className="sidebar-outline-action-btn"
                    onClick={() => {
                      onJumpToSection?.('hero');
                      onCloseMobile?.();
                    }}
                  >
                    <Crosshair size={13} />
                    <span>跳至顶部</span>
                  </button>
                  <button
                    type="button"
                    className="sidebar-outline-action-btn"
                    onClick={() => {
                      onJumpToSection?.('original');
                      onCloseMobile?.();
                    }}
                  >
                    <BookOpen size={13} />
                    <span>查看数据库原文</span>
                  </button>
                  {currentVerseCount > 0 && isPlaying && onStopPlayback && (
                    <button
                      type="button"
                      className="sidebar-outline-action-btn is-primary"
                      onClick={onStopPlayback}
                    >
                      <Square size={12} />
                      <span>停止</span>
                    </button>
                  )}
                  {currentVerseCount > 0 &&
                    !isPlaying &&
                    canChantDharaniEntry(resolvedCurrentEntry) &&
                    onPlayAllVerses && (
                      <button
                        type="button"
                        className="sidebar-outline-action-btn is-primary"
                        onClick={onPlayAllVerses}
                      >
                        <Play size={12} />
                        <span>跟诵</span>
                      </button>
                    )}
                </div>

                {currentVerseCount > 1 && (
                  <>
                    <div className="sidebar-word-search-bar">
                      <Search size={13} className="sidebar-word-search-icon" aria-hidden="true" />
                      <input
                        type="search"
                        className="sidebar-word-search-input"
                        placeholder="筛选本篇句号或咒文…"
                        value={verseFilterQuery}
                        onChange={(e) => setVerseFilterQuery(e.target.value)}
                      />
                    </div>
                    <div className="sidebar-outline-verse-list">
                      {outlineMatchedVerses.slice(0, outlineVerseLimit).map(({ v, arrIdx }) => (
                        <button
                          key={v.id}
                          type="button"
                          className="sidebar-outline-verse-btn"
                          onClick={() => {
                            onJumpToVerse?.(arrIdx);
                            onCloseMobile?.();
                          }}
                        >
                          <span className="sidebar-outline-verse-idx">
                            第 {String(v.index).padStart(2, '0')} 句
                          </span>
                          <span className="sidebar-outline-verse-text">
                            {v.classicalTranslitZh || v.iast}
                          </span>
                        </button>
                      ))}
                      {outlineMatchedVerses.length > outlineVerseLimit && (
                        <button
                          type="button"
                          className="sidebar-window-more-btn"
                          onClick={() => setOutlineVerseLimit((n) => n + 120)}
                        >
                          <ChevronDown size={13} />
                          <span>
                            展开更多句段（已显示 {Math.min(outlineVerseLimit, outlineMatchedVerses.length)} /{' '}
                            {outlineMatchedVerses.length} 句）
                          </span>
                        </button>
                      )}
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
