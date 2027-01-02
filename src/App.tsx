import './styles/layout.css';
import './styles/reader.css';
import './styles/components.css';
import './styles/originalReader.css';
import './styles/scriptorium.css';
import React, {
  useState,
  useEffect,
  useMemo,
  useRef,
  Suspense,
  useCallback,
  startTransition,
} from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Bookmark,
  Database,
  ListOrdered,
  Volume2,
  Play,
  Square,
  Share2,
  X,
  Loader2,
} from 'lucide-react';
import type {
  ActiveWorkspaceTab,
  DharaniEntry,
  ScriptVisibilityConfig,
} from './types/kosaTypes';
import type { CanonCatalogItem } from './core/canon/canonLibraryTypes';
import {
  DATABASE_CATALOG_LIST,
  getDatabaseMeta,
  normalizeDatabaseGroupId,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from './core/databases/databaseCatalog';
import { canChantDharaniEntry } from './core/provenance/fieldProvenance';
import { FIRST_SCREEN_CORPUS } from './data/firstScreenCorpus';
import {
  ensureEntryHydrated,
  getCloudCorpusSnapshot,
  isEntryHydrated,
  loadCloudCatalogIndex,
  loadFullCloudCorpus,
  subscribeCloudCorpus,
} from './services/corpus/cloudCorpusService';
import {
  buildReaderEntryFromCanonItem,
  loadCanonCatalog,
  loadCanonText,
} from './services/canon/canonLibraryService';
import type { SearchSuggestionItem } from './core/search/searchEngine';
import {
  sanskritAudioEngine,
  type AudioEngineMode,
} from './services/audio/sanskritAudioEngine';
import {
  loadBookmarks,
  saveBookmarks,
  loadCustomDharanis,
  saveCustomDharanis,
  loadScriptConfig,
  saveScriptConfig,
  loadTheme,
  saveTheme,
  loadExperienceMode,
  saveExperienceMode,
  type StoredExperienceMode,
} from './services/storage/storageService';
import { Header } from './components/layout/Header';
import { SidebarFilter, type SidebarViewMode } from './components/layout/SidebarFilter';
import { MobileDatabaseSheet } from './components/layout/MobileDatabaseSheet';
import {
  DharaniReader,
  type ReaderNavigationRequest,
  type ReaderParallelTab,
  type WikiLinkReturnTarget,
} from './components/reader/DharaniReader';
import {
  DouyinMantraTheater,
  type TheaterStageState,
  type TheaterSyncSignal,
} from './components/theater/DouyinMantraTheater';
import { useGretilProgressiveHydration } from './core/theater/theaterEntryHydrator';
import type { MeritWikiLink } from './core/links/meritWikiLinkEngine';
import type { MeritEvidenceQuote } from './services/corpus/meritsService';
import { AudioPlayerBar } from './components/audio/AudioPlayerBar';
import { usePlaybackCoarseMeta } from './components/audio/usePlaybackSelector';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import {
  parseShareDeepLinkFromSearch,
  synthesizeEntryFromCustomDeepLink,
  type ShareDeepLinkPayload,
} from './core/share/shareUrlCodec';
import {
  parseSpaLocation,
  type SpaDeepLinkPayload,
  type SsrBootstrapHint,
} from './core/seo/spaDeepLink';
import { buildSpaRelativeUrl, commitSpaUrl } from './core/seo/spaUrlSync';
import {
  getCachedDharaniAliasMaps,
  loadDharaniAliasMapsInBrowser,
  useSeoHead,
  type DharaniAliasMaps,
} from './core/seo/useSeoHead';
import {
  APP_SCROLL_CONTAINER_ID,
  getActiveScrollContainer,
  scrollReaderToTop,
} from './core/dom/scrollUtils';
import { lazyWithRetry } from './core/network/chunkLoadRecovery';

const CbetaSearchResultsView = lazyWithRetry(() =>
  import('./components/search/CbetaSearchResultsView').then((m) => ({
    default: m.CbetaSearchResultsView,
  }))
);
const DharaniShareModal = lazyWithRetry(() =>
  import('./components/share/DharaniShareModal').then((m) => ({
    default: m.DharaniShareModal,
  }))
);
const BuddhistAiQaStudio = lazyWithRetry(() => import('./components/ai/BuddhistAiQaStudio'));
const TaishoCanonExplorer = lazyWithRetry(() =>
  import('./components/catalog/TaishoCanonExplorer').then((m) => ({
    default: m.TaishoCanonExplorer,
  }))
);
const CanonLibrary = lazyWithRetry(() => import('./components/catalog/CanonLibrary'));
const SanskritPhoneticsAcademy = lazyWithRetry(() =>
  import('./components/guide/SanskritPhoneticsAcademy').then((m) => ({
    default: m.SanskritPhoneticsAcademy,
  }))
);
const CustomDharaniCompiler = lazyWithRetry(() =>
  import('./components/extensibility/CustomDharaniCompiler').then((m) => ({
    default: m.CustomDharaniCompiler,
  }))
);
const FangshanTaishoInterlinearStudio = lazyWithRetry(() =>
  import('./components/FangshanTaishoInterlinearStudio').then((m) => ({
    default: m.FangshanTaishoInterlinearStudio,
  }))
);
const DatabaseHubExplorer = lazyWithRetry(() =>
  import('./components/DatabaseHubExplorer').then((m) => ({
    default: m.DatabaseHubExplorer,
  }))
);
const ConcordanceParallelStudio = lazyWithRetry(() =>
  import('./components/ConcordanceParallelStudio').then((m) => ({
    default: m.ConcordanceParallelStudio,
  }))
);
const CudlPalmLeafViewer = lazyWithRetry(() =>
  import('./components/CudlPalmLeafViewer').then((m) => ({
    default: m.CudlPalmLeafViewer,
  }))
);
const SiddhamBijaAcademy = lazyWithRetry(() =>
  import('./components/SiddhamBijaAcademy').then((m) => ({
    default: m.SiddhamBijaAcademy,
  }))
);

/**
 * Only mounts (and triggers React.lazy chunk download for) collapsed studio workbenches
 * once the user explicitly toggles the `<details>` disclosure open.
 */
const LazyStudioDetails: React.FC<{
  summary: string;
  loadingText: string;
  children: React.ReactNode;
}> = React.memo(({ summary, loadingText, children }) => {
  const [opened, setOpened] = useState(false);
  return (
    <details
      style={{ marginTop: '1.25rem' }}
      onToggle={(e) => {
        if ((e.currentTarget as HTMLDetailsElement).open) {
          setOpened(true);
        }
      }}
    >
      <summary
        className="btn-scholarly"
        style={{ cursor: 'pointer', display: 'inline-flex', marginBottom: '0.75rem' }}
      >
        {summary}
      </summary>
      {opened && (
        <Suspense fallback={<div style={{ padding: '2rem', textAlign: 'center' }}>{loadingText}</div>}>
          {children}
        </Suspense>
      )}
    </details>
  );
});

interface WikiLinkHistoryRecord {
  kind: 'entry' | 'canon';
  entryId: string;
  dbId: DatabaseGroupId | 'all';
  label: string;
  codeId?: string;
  canonItem?: CanonCatalogItem;
  returnTab?: ReaderParallelTab;
}

export interface AppInitialHandoff {
  experienceMode?: StoredExperienceMode;
  activeTab?: ActiveWorkspaceTab;
  selectedEntryId?: string;
  activeDatabaseId?: DatabaseGroupId | 'all';
  searchQuery?: string;
  openSearchResults?: boolean;
  aiPrompt?: string;
  pendingSuggestion?: SearchSuggestionItem;
  wikiTargetEntry?: DharaniEntry;
}

export interface AppProps {
  initialHandoff?: AppInitialHandoff | null;
}

export const App: React.FC<AppProps> = ({ initialHandoff = null }) => {
  const ssrBootstrap = useMemo<SsrBootstrapHint | null>(() => {
    if (typeof document === 'undefined') return null;
    const el = document.getElementById('sdk-ssr-bootstrap');
    if (!el?.textContent) return null;
    try {
      return JSON.parse(el.textContent) as SsrBootstrapHint;
    } catch {
      return null;
    }
  }, []);

  const initialDeepLink = useMemo<ShareDeepLinkPayload | null>(() => {
    if (typeof window === 'undefined') return null;
    return parseShareDeepLinkFromSearch(window.location.search);
  }, []);

  const initialSpaDeepLink = useMemo<SpaDeepLinkPayload | null>(() => {
    if (typeof window === 'undefined') return null;
    return parseSpaLocation(window.location.pathname, window.location.search, ssrBootstrap);
  }, [ssrBootstrap]);

  const [dharaniAliasMaps, setDharaniAliasMaps] = useState<DharaniAliasMaps | null>(() =>
    getCachedDharaniAliasMaps()
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.sessionStorage.setItem('sdk_interactive_session', '1');
    } catch {
      // ignore storage errors
    }
    if (dharaniAliasMaps) return;
    let cancelled = false;
    void loadDharaniAliasMapsInBrowser().then((maps) => {
      if (!cancelled && maps) setDharaniAliasMaps(maps);
    });
    return () => {
      cancelled = true;
    };
  }, [dharaniAliasMaps]);

  const effectiveInitialDeepLink = useMemo<ShareDeepLinkPayload | null>(() => {
    if (initialDeepLink) return initialDeepLink;
    if (initialSpaDeepLink?.sutraId) {
      return {
        entryId: `canon-scripture-${initialSpaDeepLink.sutraId}`,
        listen: false,
        verseIndex: null,
        singleVerse: false,
      };
    }
    if (initialSpaDeepLink?.dharaniId) {
      return {
        entryId: initialSpaDeepLink.dharaniId,
        listen: false,
        verseIndex: null,
        singleVerse: false,
      };
    }
    if (initialSpaDeepLink?.dharaniSlugOrId) {
      const slug = initialSpaDeepLink.dharaniSlugOrId;
      const mapped = dharaniAliasMaps?.slugToId?.[slug];
      return {
        entryId: mapped || slug,
        listen: false,
        verseIndex: null,
        singleVerse: false,
      };
    }
    return null;
  }, [initialDeepLink, initialSpaDeepLink, dharaniAliasMaps]);

  const hasExplicitHandoff = Boolean(initialHandoff && Object.keys(initialHandoff).length > 0);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadTheme());
  const [experienceMode, setExperienceMode] = useState<StoredExperienceMode>(() => {
    if (initialHandoff?.experienceMode) return initialHandoff.experienceMode;
    if (initialSpaDeepLink?.experienceMode) return initialSpaDeepLink.experienceMode;
    if (
      ssrBootstrap ||
      initialSpaDeepLink?.sutraId ||
      initialSpaDeepLink?.dharaniId ||
      initialSpaDeepLink?.dharaniSlugOrId ||
      initialSpaDeepLink?.aiPrompt ||
      (initialSpaDeepLink?.tab && initialSpaDeepLink.tab !== 'canon-reader')
    ) {
      return 'scriptorium';
    }
    return loadExperienceMode();
  });
  const [activeTab, setActiveTab] = useState<ActiveWorkspaceTab>(() => {
    if (initialHandoff?.activeTab) return initialHandoff.activeTab;
    if (!effectiveInitialDeepLink && initialSpaDeepLink) {
      if (initialSpaDeepLink.aiPrompt) return 'buddhist-ai';
      if (initialSpaDeepLink.searchQuery) return 'canon-reader';
      if (initialSpaDeepLink.tab) return initialSpaDeepLink.tab;
      if (initialSpaDeepLink.meritTag && !initialSpaDeepLink.dbId) return 'canon-reader';
    }
    return 'canon-reader';
  });
  const [hasExplicitEntrySelection, setHasExplicitEntrySelection] = useState<boolean>(() =>
    Boolean(effectiveInitialDeepLink || initialHandoff?.selectedEntryId || initialHandoff?.wikiTargetEntry)
  );
  const [aiInitialPrompt, setAiInitialPrompt] = useState<string>(
    () => initialHandoff?.aiPrompt || (!effectiveInitialDeepLink ? initialSpaDeepLink?.aiPrompt || '' : '')
  );
  const [mobileCatalogOpen, setMobileCatalogOpen] = useState(false);
  const [mobileDbSheetOpen, setMobileDbSheetOpen] = useState(false);
  const [sidebarMode, setSidebarMode] = useState<SidebarViewMode>('catalog');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [companionOpen, setCompanionOpen] = useState<boolean>(false);
  const [readerNavRequest, setReaderNavRequest] = useState<ReaderNavigationRequest | null>(null);

  // Google-style global search state (decoupled from sidebar directory filtering!)
  const [searchQuery, setSearchQuery] = useState(() => {
    if (hasExplicitHandoff) return initialHandoff?.searchQuery || '';
    if (!effectiveInitialDeepLink && initialSpaDeepLink?.searchQuery) {
      return initialSpaDeepLink.searchQuery;
    }
    if (
      !effectiveInitialDeepLink &&
      initialSpaDeepLink?.meritTag &&
      !initialSpaDeepLink.tab &&
      !initialSpaDeepLink.dbId
    ) {
      return initialSpaDeepLink.meritTag;
    }
    return '';
  });
  const [searchResultsViewOpen, setSearchResultsViewOpen] = useState<boolean>(() => {
    if (hasExplicitHandoff) {
      return Boolean(initialHandoff?.openSearchResults && initialHandoff?.searchQuery);
    }
    if (experienceMode === 'theater') return false;
    if (!effectiveInitialDeepLink && initialSpaDeepLink?.searchQuery) return true;
    if (
      !effectiveInitialDeepLink &&
      initialSpaDeepLink?.meritTag &&
      !initialSpaDeepLink.tab &&
      !initialSpaDeepLink.dbId
    ) {
      return true;
    }
    return false;
  });

  // Word-style active database shown in the left Navigation Pane
  const [activeDatabaseId, setActiveDatabaseId] = useState<DatabaseGroupId | 'all'>(() =>
    initialHandoff?.activeDatabaseId ||
    (!effectiveInitialDeepLink && initialSpaDeepLink?.dbId
      ? initialSpaDeepLink.dbId
      : initialHandoff?.wikiTargetEntry
        ? resolveEntryDatabaseId(initialHandoff.wikiTargetEntry)
        : FIRST_SCREEN_CORPUS[0]
          ? resolveEntryDatabaseId(FIRST_SCREEN_CORPUS[0])
          : 'db1_fangshan')
  );
  const initialTheaterSearchQuery =
    !hasExplicitHandoff &&
    experienceMode === 'theater' &&
    !effectiveInitialDeepLink &&
    initialSpaDeepLink?.searchQuery
      ? initialSpaDeepLink.searchQuery
      : '';
  const initialTheaterViewMode: TheaterStageState['viewMode'] = initialTheaterSearchQuery
    ? 'search'
    : Boolean(effectiveInitialDeepLink || initialHandoff?.selectedEntryId || initialHandoff?.wikiTargetEntry)
      ? 'fullscreen'
      : 'home';
  const [theaterStageState, setTheaterStageState] = useState<TheaterStageState>(() => ({
    viewMode: initialTheaterViewMode,
    entry: null,
    searchQuery: initialTheaterSearchQuery,
  }));
  const [theaterSyncSignal, setTheaterSyncSignal] = useState<TheaterSyncSignal | null>(null);
  const theaterSyncNonceRef = useRef<number>(0);
  const prevTheaterModeRef = useRef<TheaterStageState['viewMode']>(initialTheaterViewMode);
  const isPopstateSyncRef = useRef<boolean>(false);
  const [onlyBookmarked, setOnlyBookmarked] = useState(false);

  // Obsidian-style bidirectional wiki-link return stack
  const [wikiLinkHistory, setWikiLinkHistory] = useState<WikiLinkHistoryRecord[]>([]);
  const wikiLinkHistoryRef = useRef<WikiLinkHistoryRecord[]>(wikiLinkHistory);
  wikiLinkHistoryRef.current = wikiLinkHistory;

  const [bookmarkedIds, setBookmarkedIds] = useState<Set<string>>(() => loadBookmarks());
  const [customEntries, setCustomEntries] = useState<DharaniEntry[]>(() => loadCustomDharanis());
  const [scriptConfig, setScriptConfig] = useState<ScriptVisibilityConfig>(() => loadScriptConfig());
  const [selectedTaishoScriptureId, setSelectedTaishoScriptureId] = useState<string | null>(null);
  const [cloudCorpusEntries, setCloudCorpusEntries] = useState<DharaniEntry[]>(() => {
    const snap = getCloudCorpusSnapshot().entries;
    if (snap.length <= FIRST_SCREEN_CORPUS.length) {
      return FIRST_SCREEN_CORPUS;
    }
    const starterById = new Map<string, DharaniEntry>();
    for (let i = 0; i < FIRST_SCREEN_CORPUS.length; i++) {
      starterById.set(FIRST_SCREEN_CORPUS[i].id, FIRST_SCREEN_CORPUS[i]);
    }
    return snap.map((e) => (e.verses.length === 0 ? starterById.get(e.id) || e : e));
  });
  const [corpusHydrated, setCorpusHydrated] = useState<boolean>(false);

  const [canonCatalog, setCanonCatalog] = useState<CanonCatalogItem[]>([]);
  const [canonCatalogSettled, setCanonCatalogSettled] = useState<boolean>(false);
  const [dynamicCanonEntries, setDynamicCanonEntries] = useState<Map<string, DharaniEntry>>(
    () => new Map()
  );

  const [pendingDeepLink, setPendingDeepLink] = useState<ShareDeepLinkPayload | null>(
    effectiveInitialDeepLink
  );

  useEffect(() => {
    if (!initialSpaDeepLink?.dharaniSlugOrId || initialSpaDeepLink.dharaniId) return;
    const mapped = dharaniAliasMaps?.slugToId?.[initialSpaDeepLink.dharaniSlugOrId];
    if (!mapped) return;
    setPendingDeepLink((prev) =>
      prev && prev.entryId === initialSpaDeepLink.dharaniSlugOrId
        ? { ...prev, entryId: mapped }
        : prev
    );
    setSelectedEntryId((prev) =>
      prev === initialSpaDeepLink.dharaniSlugOrId ? mapped : prev
    );
  }, [initialSpaDeepLink, dharaniAliasMaps]);
  const [qrListenBanner, setQrListenBanner] = useState<{
    entryId: string;
    startVerseIndex: number;
    singleVerse: boolean;
  } | null>(null);
  const [shareModalTarget, setShareModalTarget] = useState<{
    entry: DharaniEntry;
    initialVerseIndex: number | null;
  } | null>(null);

  const customSharedEntry = useMemo<DharaniEntry | null>(() => {
    if (!initialDeepLink?.customIast) return null;
    return synthesizeEntryFromCustomDeepLink(initialDeepLink);
  }, [initialDeepLink]);

  useEffect(() => {
    const starterById = new Map<string, DharaniEntry>();
    for (let i = 0; i < FIRST_SCREEN_CORPUS.length; i++) {
      starterById.set(FIRST_SCREEN_CORPUS[i].id, FIRST_SCREEN_CORPUS[i]);
    }
    const unsub = subscribeCloudCorpus((entries, status) => {
      const merged = entries.map((e) =>
        e.verses.length === 0 ? starterById.get(e.id) || e : e
      );
      startTransition(() => {
        setCloudCorpusEntries(merged);
        if (status.phase === 'ready') {
          setCorpusHydrated(true);
        }
      });
      if (status.phase === 'ready') {
        void import('./core/search/searchEngine')
          .then((m) => m.scheduleIdleSearchIndexWarmup(merged))
          .catch(() => {});
      }
    });
    // Catalog-First Boot: loads ALL 14,522 entries + shard pointers in 1 single 1.2MB .gz request
    // (0 eager 25MB full-text shard storm, 0 GC pause!). Individual entries hydrate on-demand via
    // ensureEntryHydrated(), and full corpus shards stream on demand when user searches or opens AI/Library.
    void loadCloudCatalogIndex()
      .then((res) => {
        if (!res.loadedCatalog) {
          return loadFullCloudCorpus();
        }
      })
      .catch(() => loadFullCloudCorpus())
      .finally(() => {
        startTransition(() => setCorpusHydrated(true));
      });
    loadCanonCatalog()
      .then((cat) => {
        startTransition(() => setCanonCatalog(cat));
        void import('./core/search/searchEngine')
          .then((m) => m.hydrateCanonCatalogForSearch(cat))
          .catch(() => {});
      })
      .catch(() => {})
      .finally(() => {
        startTransition(() => setCanonCatalogSettled(true));
      });
    return unsub;
  }, []);

  // Stream full-text cloud shards on demand when user opens Search, AI Q&A, or Canon/Taishō browsers.
  // In Search mode, yield 650ms so search UI chunks, CBETA catalog & full-text buckets get network priority first.
  useEffect(() => {
    const isHeavyTab =
      activeTab === 'buddhist-ai' ||
      activeTab === 'canon-library' ||
      activeTab === 'taisho-explorer';
    const isSearchActive = searchResultsViewOpen || searchQuery.trim().length > 0;
    if (!isHeavyTab && !isSearchActive) return;
    if (isHeavyTab) {
      void loadFullCloudCorpus();
      return;
    }
    const timer = window.setTimeout(() => {
      void loadFullCloudCorpus();
    }, 650);
    return () => window.clearTimeout(timer);
  }, [searchResultsViewOpen, searchQuery, activeTab]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (mobileCatalogOpen) {
      document.body.style.overflow = 'hidden';
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') setMobileCatalogOpen(false);
      };
      window.addEventListener('keydown', onKey);
      return () => {
        document.body.style.overflow = '';
        window.removeEventListener('keydown', onKey);
      };
    } else {
      document.body.style.overflow = '';
    }
  }, [mobileCatalogOpen]);

  // All non-dynamic corpus entries + O(1) entry index (decoupled from canonCatalog.length so
  // loading CBETA catalog never invalidates WeakMap search/facet caches on `allEntries`!)
  const { allEntries, entryByIdMap, baseDbCounts } = useMemo(() => {
    const map = new Map<string, DharaniEntry>();
    const combined: DharaniEntry[] = [];
    const counts = new Map<DatabaseGroupId, number>();
    for (const db of DATABASE_CATALOG_LIST) counts.set(db.id, 0);

    if (customSharedEntry) {
      map.set(customSharedEntry.id, customSharedEntry);
      combined.push(customSharedEntry);
      if (!customSharedEntry.id.startsWith('canon-scripture-')) {
        const dbId = resolveEntryDatabaseId(customSharedEntry);
        counts.set(dbId, (counts.get(dbId) || 0) + 1);
      }
    }
    for (let i = 0; i < cloudCorpusEntries.length; i++) {
      const item = cloudCorpusEntries[i];
      if (!map.has(item.id)) {
        map.set(item.id, item);
        combined.push(item);
        if (!item.id.startsWith('canon-scripture-')) {
          const dbId = resolveEntryDatabaseId(item);
          counts.set(dbId, (counts.get(dbId) || 0) + 1);
        }
      }
    }
    return { allEntries: combined, entryByIdMap: map, baseDbCounts: counts };
  }, [cloudCorpusEntries, customSharedEntry]);

  const dbCounts = useMemo(() => {
    if (canonCatalog.length === 0) return baseDbCounts;
    const next = new Map(baseDbCounts);
    next.set('cbeta_canon', canonCatalog.length);
    return next;
  }, [baseDbCounts, canonCatalog.length]);

  const canonByIdMap = useMemo(() => {
    const map = new Map<string, { item: CanonCatalogItem; idx: number }>();
    for (let i = 0; i < canonCatalog.length; i++) {
      map.set(canonCatalog[i].id, { item: canonCatalog[i], idx: i });
    }
    return map;
  }, [canonCatalog]);

  // Entries strictly in the currently selected database (for mobile prev/next stepping)
  const activeDbEntries = useMemo(() => {
    if (activeDatabaseId === 'cbeta_canon') return [];
    if (activeDatabaseId === 'all') return allEntries;
    return allEntries.filter((e) => resolveEntryDatabaseId(e) === activeDatabaseId);
  }, [allEntries, activeDatabaseId]);

  const [selectedEntryId, setSelectedEntryId] = useState<string>(
    initialHandoff?.wikiTargetEntry?.id ||
      initialHandoff?.selectedEntryId ||
      effectiveInitialDeepLink?.entryId ||
      FIRST_SCREEN_CORPUS[0]?.id ||
      ''
  );

  const [taishoActiveEntry, setTaishoActiveEntry] = useState<DharaniEntry | null>(null);
  const [compilerLiveEntry, setCompilerLiveEntry] = useState<DharaniEntry | null>(null);

  const activeEntry = useMemo(() => {
    const foundDynamicCanon = dynamicCanonEntries.get(selectedEntryId);
    if (foundDynamicCanon) return foundDynamicCanon;
    const foundCustomLocal = customEntries.find((e) => e.id === selectedEntryId);
    if (foundCustomLocal) return foundCustomLocal;
    const foundInAll = entryByIdMap.get(selectedEntryId);
    if (foundInAll) return foundInAll;
    if (activeDbEntries.length > 0) return activeDbEntries[0];
    return allEntries[0];
  }, [allEntries, entryByIdMap, activeDbEntries, customEntries, dynamicCanonEntries, selectedEntryId]);

  const isTheaterModeActive = Boolean(
    experienceMode === 'theater' &&
      activeTab === 'canon-reader' &&
      !searchResultsViewOpen &&
      activeEntry &&
      !activeEntry.id.startsWith('canon-scripture-')
  );

  const {
    hydratedEntry: hydratedReaderEntryRaw,
    hydrationStatus: readerGretilHydrationStatus,
    expectedTotalVerses: readerExpectedTotalVerses,
    retryHydration: retryReaderGretilHydration,
  } = useGretilProgressiveHydration(activeEntry, !isTheaterModeActive);
  const readerActiveEntry = hydratedReaderEntryRaw ?? activeEntry;

  useEffect(() => {
    if (!readerActiveEntry || isTheaterModeActive) return;
    if (readerActiveEntry.verses.length > (activeEntry?.verses.length ?? 0)) {
      sanskritAudioEngine.extendActiveVerses(readerActiveEntry.id, readerActiveEntry.verses);
    }
  }, [readerActiveEntry, activeEntry?.verses.length, isTheaterModeActive]);

  const seoActiveEntry =
    isTheaterModeActive && theaterStageState.viewMode === 'fullscreen' && theaterStageState.entry
      ? theaterStageState.entry
      : activeEntry;
  const seoHasExplicitEntrySelection = isTheaterModeActive
    ? theaterStageState.viewMode === 'fullscreen'
    : hasExplicitEntrySelection;
  const seoIsSearchView = isTheaterModeActive
    ? theaterStageState.viewMode === 'search'
    : searchResultsViewOpen;
  const seoSearchQuery = isTheaterModeActive
    ? theaterStageState.searchQuery
    : searchQuery;

  const dharaniAliasMapsRef = useRef<DharaniAliasMaps | null>(dharaniAliasMaps);
  dharaniAliasMapsRef.current = dharaniAliasMaps;

  useSeoHead({
    activeTab,
    activeEntry: seoActiveEntry,
    hasExplicitEntrySelection: seoHasExplicitEntrySelection,
    isSearchView: seoIsSearchView,
    searchQuery: seoSearchQuery,
    canonicalSlugMap: dharaniAliasMaps?.idToSlug,
  });

  const pendingDeepLinkRef = useRef<boolean>(Boolean(pendingDeepLink));
  pendingDeepLinkRef.current = Boolean(pendingDeepLink);

  const handleTheaterStageStateChange = useCallback((state: TheaterStageState) => {
    setTheaterStageState(state);
    const prevMode = prevTheaterModeRef.current;
    prevTheaterModeRef.current = state.viewMode;

    if (pendingDeepLinkRef.current) {
      return;
    }

    if (isPopstateSyncRef.current) {
      isPopstateSyncRef.current = false;
      return;
    }

    const nextUrl = buildSpaRelativeUrl(
      {
        activeTab: 'canon-reader',
        entryId: state.viewMode === 'fullscreen' ? state.entry?.id || null : null,
        isExplicitEntry: state.viewMode === 'fullscreen' && Boolean(state.entry?.id),
        isSearchView: state.viewMode === 'search',
        searchQuery: state.searchQuery,
        canonicalSlugMap: dharaniAliasMapsRef.current?.idToSlug,
        isLocalCustomEntry: state.entry?.provenance?.sourceType === 'LOCAL-USER-DRAFT',
      },
      typeof window !== 'undefined' ? window.location.search : ''
    );
    commitSpaUrl(nextUrl, prevMode !== state.viewMode ? 'push' : 'replace');
  }, []);

  const urlSyncInitializedRef = useRef<boolean>(false);
  const prevNonTheaterKeyRef = useRef<string>('');
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (pendingDeepLink) return;
    if (isTheaterModeActive) return;

    const nextUrl = buildSpaRelativeUrl(
      {
        activeTab,
        entryId: activeEntry?.id || null,
        isExplicitEntry: hasExplicitEntrySelection,
        isSearchView: searchResultsViewOpen,
        searchQuery,
        dbId: activeDatabaseId,
        canonicalSlugMap: dharaniAliasMaps?.idToSlug,
        isLocalCustomEntry: activeEntry?.provenance?.sourceType === 'LOCAL-USER-DRAFT',
      },
      window.location.search
    );

    if (isPopstateSyncRef.current) {
      isPopstateSyncRef.current = false;
      urlSyncInitializedRef.current = true;
      prevNonTheaterKeyRef.current = `${activeTab}:${searchResultsViewOpen ? '1' : '0'}:${hasExplicitEntrySelection ? '1' : '0'}`;
      return;
    }

    const currentKey = `${activeTab}:${searchResultsViewOpen ? '1' : '0'}:${hasExplicitEntrySelection ? '1' : '0'}`;
    if (!urlSyncInitializedRef.current) {
      urlSyncInitializedRef.current = true;
      prevNonTheaterKeyRef.current = currentKey;
      // Avoid overwriting an explicit initial deep link that is still hydrating (e.g. `?dharani=`)
      if (hasExplicitEntrySelection || activeTab !== 'canon-reader' || searchResultsViewOpen) {
        commitSpaUrl(nextUrl, 'replace');
      }
      return;
    }

    prevNonTheaterKeyRef.current = currentKey;
    commitSpaUrl(nextUrl, 'push');
  }, [
    pendingDeepLink,
    isTheaterModeActive,
    activeTab,
    activeEntry?.id,
    activeEntry?.provenance?.sourceType,
    hasExplicitEntrySelection,
    searchResultsViewOpen,
    searchQuery,
    activeDatabaseId,
    dharaniAliasMaps,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      const pathname = window.location.pathname || '/';
      const search = window.location.search || '';
      const shareDl = parseShareDeepLinkFromSearch(search);
      const spaDl = parseSpaLocation(pathname, search);

      isPopstateSyncRef.current = true;
      window.setTimeout(() => {
        isPopstateSyncRef.current = false;
      }, 80);

      if (spaDl?.sutraId) {
        const foundCanon = canonByIdMap.get(spaDl.sutraId)?.item;
        setExperienceMode('scriptorium');
        setSearchResultsViewOpen(false);
        setActiveTab('canon-reader');
        setHasExplicitEntrySelection(true);
        if (foundCanon) {
          const synthesized = buildReaderEntryFromCanonItem(foundCanon, null);
          setDynamicCanonEntries((prev) => {
            const next = new Map(prev);
            next.set(synthesized.id, synthesized);
            return next;
          });
          setActiveDatabaseId('cbeta_canon');
          setSelectedEntryId(synthesized.id);
        } else {
          setPendingDeepLink({
            entryId: `canon-scripture-${spaDl.sutraId}`,
            listen: false,
            verseIndex: null,
            singleVerse: false,
          });
        }
        return;
      }

      const resolvedDharaniId =
        shareDl?.entryId ||
        spaDl?.dharaniId ||
        (spaDl?.dharaniSlugOrId
          ? dharaniAliasMapsRef.current?.slugToId?.[spaDl.dharaniSlugOrId] || spaDl.dharaniSlugOrId
          : undefined);

      if (resolvedDharaniId) {
        const found =
          entryByIdMap.get(resolvedDharaniId) ||
          customEntries.find((e) => e.id === resolvedDharaniId);
        setSearchResultsViewOpen(false);
        setActiveTab('canon-reader');
        setHasExplicitEntrySelection(true);
        if (found) {
          setActiveDatabaseId(resolveEntryDatabaseId(found));
          setSelectedEntryId(found.id);
          if (experienceMode === 'theater') {
            theaterSyncNonceRef.current += 1;
            setTheaterSyncSignal({
              nonce: theaterSyncNonceRef.current,
              viewMode: 'fullscreen',
              entry: found,
            });
          }
        } else {
          setSelectedEntryId(resolvedDharaniId);
          setPendingDeepLink(
            shareDl || {
              entryId: resolvedDharaniId,
              listen: false,
              verseIndex: null,
              singleVerse: false,
            }
          );
        }
        return;
      }

      if (spaDl?.aiPrompt) {
        setExperienceMode('scriptorium');
        setSearchResultsViewOpen(false);
        setAiInitialPrompt(spaDl.aiPrompt);
        setActiveTab('buddhist-ai');
        return;
      }

      if (spaDl?.searchQuery) {
        setSearchQuery(spaDl.searchQuery);
        if (experienceMode === 'theater' && activeTab === 'canon-reader') {
          setSearchResultsViewOpen(false);
          theaterSyncNonceRef.current += 1;
          setTheaterSyncSignal({
            nonce: theaterSyncNonceRef.current,
            viewMode: 'search',
            searchQuery: spaDl.searchQuery,
            entry: null,
          });
        } else {
          setActiveTab('canon-reader');
          setSearchResultsViewOpen(true);
        }
        return;
      }

      if (spaDl?.tab && spaDl.tab !== 'canon-reader') {
        setExperienceMode('scriptorium');
        setSearchResultsViewOpen(false);
        if (spaDl.dbId) setActiveDatabaseId(spaDl.dbId);
        setActiveTab(spaDl.tab);
        return;
      }

      // Root `/`
      setSearchResultsViewOpen(false);
      setSearchQuery('');
      setActiveTab('canon-reader');
      setHasExplicitEntrySelection(false);
      if (experienceMode === 'theater') {
        theaterSyncNonceRef.current += 1;
        setTheaterSyncSignal({
          nonce: theaterSyncNonceRef.current,
          viewMode: 'home',
          searchQuery: '',
          entry: null,
        });
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [activeTab, canonByIdMap, customEntries, entryByIdMap, experienceMode]);

  // While a shared/QR deep-linked entry is still streaming in from the cloud corpus, `activeEntry`
  // resolves to an unrelated fallback (first DB/GRETIL entry). Hide the reader until the real
  // target arrives so no wrong title flashes before jumping to the requested content.
  const isAwaitingDeepLinkEntry =
    Boolean(pendingDeepLink) &&
    selectedEntryId === pendingDeepLink?.entryId &&
    activeEntry?.id !== pendingDeepLink?.entryId;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!isAwaitingDeepLinkEntry) {
      (window as unknown as { __SDK_REVEAL_SPA__?: () => void }).__SDK_REVEAL_SPA__?.();
    }
  }, [isAwaitingDeepLinkEntry]);

  const effectiveAudioEntry =
    activeTab === 'custom-compiler' && compilerLiveEntry
      ? compilerLiveEntry
      : activeTab === 'taisho-explorer' && taishoActiveEntry
      ? taishoActiveEntry
      : readerActiveEntry;

  const currentEntryIdx = useMemo(() => {
    if (!activeEntry) return -1;
    if (activeDatabaseId === 'cbeta_canon') {
      const cbetaId = activeEntry.provenance.cbetaId;
      return cbetaId ? (canonByIdMap.get(cbetaId)?.idx ?? -1) : -1;
    }
    return activeDbEntries.findIndex((e) => e.id === activeEntry.id);
  }, [activeDbEntries, activeDatabaseId, activeEntry, canonByIdMap]);

  // Coarse playback metadata ONLY (0 React re-renders on 50ms progress ticks OR 5-10Hz syllable ticks!)
  const playbackState = usePlaybackCoarseMeta();
  const playbackStateRef = useRef(playbackState);
  playbackStateRef.current = playbackState;

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.content = theme === 'dark' ? '#080a10' : '#f8f4eb';
    }
    saveTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (
      selectedEntryId &&
      !selectedEntryId.startsWith('canon-scripture-') &&
      !isEntryHydrated(selectedEntryId)
    ) {
      void ensureEntryHydrated(selectedEntryId);
    }
  }, [selectedEntryId]);

  useEffect(() => {
    // Never contend with Discovery Home First Paint by downloading 43MB ONNX WASM/models while
    // browsing the home grid; prewarm smoothly once user enters Fullscreen or Scriptorium Reader.
    const isPassiveTheaterHome = experienceMode === 'theater' && !hasExplicitEntrySelection;
    if (isPassiveTheaterHome) return;
    if (
      activeEntry?.verses &&
      activeEntry.verses.length > 0 &&
      canChantDharaniEntry(activeEntry)
    ) {
      const timer = window.setTimeout(() => {
        sanskritAudioEngine.prewarmVerses(activeEntry.verses, 3);
      }, 900);
      return () => window.clearTimeout(timer);
    }
  }, [activeEntry, experienceMode, hasExplicitEntrySelection]);

  const navNonceRef = useRef<number>(0);
  const nextNavNonce = useCallback(() => {
    navNonceRef.current += 1;
    return navNonceRef.current;
  }, []);

  const handleOpenCanonScriptureInReader = useCallback(
    (
      canonItem: CanonCatalogItem,
      preserveWikiHistory = false,
      navOverride?: Omit<ReaderNavigationRequest, 'nonce'>,
      embeddedMantra?: { mantraOrdinal?: number } | null
    ) => {
      sanskritAudioEngine.stop();
      setQrListenBanner(null);
      setMobileCatalogOpen(false);
      setSearchResultsViewOpen(false);
      setExperienceMode('scriptorium');
      if (!preserveWikiHistory) {
        setWikiLinkHistory([]);
      }

      const initialSynthesized = buildReaderEntryFromCanonItem(canonItem, null);
      setDynamicCanonEntries((prev) => {
        const next = new Map(prev);
        next.set(initialSynthesized.id, initialSynthesized);
        return next;
      });
      setActiveDatabaseId('cbeta_canon');
      setOnlyBookmarked(false);
      setHasExplicitEntrySelection(true);
      setSelectedEntryId(initialSynthesized.id);
      setActiveTab('canon-reader');
      setReaderNavRequest(
        navOverride
          ? { ...navOverride, nonce: nextNavNonce() }
          : { target: 'original', nonce: nextNavNonce() }
      );

      // Hydrate authentic Chinese dharani blocks from the CBETA file itself (zero external Sanskrit grafting!)
      if (canonItem.dharani > 0 || embeddedMantra?.mantraOrdinal) {
        loadCanonText(canonItem)
          .then((canonText) => {
            const hydratedEntry = buildReaderEntryFromCanonItem(canonItem, canonText);
            setDynamicCanonEntries((prev) => {
              const next = new Map(prev);
              next.set(hydratedEntry.id, hydratedEntry);
              return next;
            });
            if (embeddedMantra?.mantraOrdinal && hydratedEntry.verses.length > 0) {
              const blockPrefix = `canon-${canonItem.id}-b${embeddedMantra.mantraOrdinal}-`;
              const targetIdx = hydratedEntry.verses.findIndex((v) =>
                Boolean(v.id && v.id.startsWith(blockPrefix))
              );
              if (targetIdx >= 0) {
                setReaderNavRequest({
                  target: 'verse',
                  verseArrayIndex: targetIdx,
                  nonce: nextNavNonce(),
                });
              }
            }
          })
          .catch(() => {});
      }
    },
    [nextNavNonce]
  );

  const handledDeepLinkRef = useRef<boolean>(false);

  useEffect(() => {
    if (!pendingDeepLink || handledDeepLinkRef.current) return;

    const matched =
      allEntries.find((e) => e.id === pendingDeepLink.entryId) ||
      customEntries.find((e) => e.id === pendingDeepLink.entryId);

    if (!matched) {
      const canonIdMatch = pendingDeepLink.entryId.match(/^canon-scripture-(.+)$/);
      if (canonIdMatch) {
        if (canonCatalog.length > 0) {
          const foundCanon = canonCatalog.find((c) => c.id === canonIdMatch[1]);
          if (foundCanon) {
            handledDeepLinkRef.current = true;
            handleOpenCanonScriptureInReader(
              foundCanon,
              false,
              initialSpaDeepLink?.meritTag ? { target: 'merits' } : undefined
            );
            setPendingDeepLink(null);
            return;
          }
        }
        if (canonCatalogSettled && corpusHydrated) {
          handledDeepLinkRef.current = true;
          setPendingDeepLink(null);
        }
        return;
      }
      if (corpusHydrated) {
        handledDeepLinkRef.current = true;
        setPendingDeepLink(null);
      }
      return;
    }

    handledDeepLinkRef.current = true;
    const payload = pendingDeepLink;
    setPendingDeepLink(null);

    setActiveTab('canon-reader');
    setSearchResultsViewOpen(false);
    setActiveDatabaseId(resolveEntryDatabaseId(matched));
    setOnlyBookmarked(false);
    setHasExplicitEntrySelection(true);
    setSelectedEntryId(matched.id);

    if (payload.voice) {
      sanskritAudioEngine.setVoice(payload.voice);
    }
    if (payload.mode) {
      sanskritAudioEngine.setMode(payload.mode);
    }

    const safeVerseIdx =
      payload.verseIndex !== null &&
      payload.verseIndex >= 0 &&
      payload.verseIndex < matched.verses.length
        ? payload.verseIndex
        : 0;

    if (payload.verseIndex !== null && safeVerseIdx > 0) {
      setReaderNavRequest({
        target: 'verse',
        verseArrayIndex: safeVerseIdx,
        nonce: nextNavNonce(),
      });
    } else if (initialSpaDeepLink?.meritTag && !payload.listen) {
      setReaderNavRequest({ target: 'merits', nonce: nextNavNonce() });
    } else {
      setReaderNavRequest({ target: 'dharani', nonce: nextNavNonce() });
    }

    if (
      payload.listen &&
      matched.verses.length > 0 &&
      canChantDharaniEntry(matched)
    ) {
      setQrListenBanner({
        entryId: matched.id,
        startVerseIndex: safeVerseIdx,
        singleVerse: payload.singleVerse,
      });

      // Kick off QR audio immediately without a cancellable effect timeout;
      // if browser autoplay policy holds AudioContext suspended, the engine buffers the verse
      // warm in RAM and activates instant 1-tap / WeixinJSBridgeReady unlock instead of stalling.
      void sanskritAudioEngine.playVerses(
        matched.verses,
        safeVerseIdx,
        payload.singleVerse,
        { fromAutoplay: true }
      );
    }
  }, [pendingDeepLink, initialSpaDeepLink, allEntries, customEntries, corpusHydrated, canonCatalog, canonCatalogSettled, handleOpenCanonScriptureInReader, nextNavNonce]);

  const handledSpaDeepLinkRef = useRef<boolean>(false);
  useEffect(() => {
    if (handledSpaDeepLinkRef.current || !initialSpaDeepLink) return;
    if (effectiveInitialDeepLink) {
      handledSpaDeepLinkRef.current = true;
      return;
    }
    handledSpaDeepLinkRef.current = true;

    if (initialSpaDeepLink.aiPrompt) {
      setAiInitialPrompt(initialSpaDeepLink.aiPrompt);
      setActiveTab('buddhist-ai');
      return;
    }
    if (initialSpaDeepLink.searchQuery) {
      setSearchQuery(initialSpaDeepLink.searchQuery);
      setActiveTab('canon-reader');
      setSearchResultsViewOpen(true);
      return;
    }
    if (initialSpaDeepLink.tab) {
      setActiveTab(initialSpaDeepLink.tab);
    }
    if (initialSpaDeepLink.dbId) {
      setActiveDatabaseId(initialSpaDeepLink.dbId);
      setOnlyBookmarked(false);
    }
    if (initialSpaDeepLink.meritTag && !initialSpaDeepLink.tab && !initialSpaDeepLink.dbId) {
      setSearchQuery(initialSpaDeepLink.meritTag);
      setActiveTab('canon-reader');
      setSearchResultsViewOpen(true);
    }
  }, [initialSpaDeepLink, effectiveInitialDeepLink]);

  const appliedSpaDbSelectionRef = useRef<boolean>(false);
  useEffect(() => {
    if (appliedSpaDbSelectionRef.current || !initialSpaDeepLink?.dbId || effectiveInitialDeepLink) {
      return;
    }
    const targetDb = initialSpaDeepLink.dbId;
    if (targetDb === 'cbeta_canon') {
      if (canonCatalog.length > 0) {
        appliedSpaDbSelectionRef.current = true;
        handleOpenCanonScriptureInReader(canonCatalog[0]);
      }
      return;
    }
    const firstMatch =
      targetDb === 'all'
        ? allEntries[0]
        : allEntries.find((e) => resolveEntryDatabaseId(e) === targetDb);
    if (firstMatch) {
      appliedSpaDbSelectionRef.current = true;
      setSelectedEntryId(firstMatch.id);
    } else if (corpusHydrated) {
      appliedSpaDbSelectionRef.current = true;
    }
  }, [initialSpaDeepLink, effectiveInitialDeepLink, canonCatalog, allEntries, corpusHydrated, handleOpenCanonScriptureInReader]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  const handleScriptConfigChange = useCallback((updated: ScriptVisibilityConfig) => {
    setScriptConfig(updated);
    saveScriptConfig(updated);
  }, []);

  const handleToggleBookmark = useCallback((id: string) => {
    setBookmarkedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      saveBookmarks(next);
      return next;
    });
  }, []);

  const handleAddCustomEntry = useCallback((entry: DharaniEntry) => {
    setCustomEntries((prev) => {
      const next = [entry, ...prev];
      saveCustomDharanis(next);
      return next;
    });
  }, []);

  const handleDeleteCustomEntry = useCallback((id: string) => {
    setCustomEntries((prev) => {
      const next = prev.filter((item) => item.id !== id);
      saveCustomDharanis(next);
      return next;
    });
  }, []);

  const handleClearAllCustomEntries = useCallback(() => {
    setCustomEntries([]);
    saveCustomDharanis([]);
  }, []);

  const handleSelectDatabaseId = useCallback(
    (nextDb: DatabaseGroupId | 'all') => {
      sanskritAudioEngine.stop();
      setActiveDatabaseId(nextDb);
      setOnlyBookmarked(false);
      if (nextDb === 'cbeta_canon') {
        if (canonCatalog.length > 0 && !selectedEntryId.startsWith('canon-scripture-')) {
          handleOpenCanonScriptureInReader(canonCatalog[0]);
        }
        return;
      }
      const firstMatch =
        nextDb === 'all'
          ? allEntries[0]
          : allEntries.find((e) => resolveEntryDatabaseId(e) === nextDb);
      if (firstMatch && (nextDb === 'all' || resolveEntryDatabaseId(activeEntry) !== nextDb)) {
        setSelectedEntryId(firstMatch.id);
        setReaderNavRequest({ target: 'hero', nonce: nextNavNonce() });
      }
    },
    [allEntries, canonCatalog, selectedEntryId, activeEntry, handleOpenCanonScriptureInReader, nextNavNonce]
  );

  const handleSelectAdapterDbId = useCallback(
    (dbId: string) => {
      const normalized = dbId === 'all' ? 'all' : normalizeDatabaseGroupId(dbId) || 'db1_fangshan';
      handleSelectDatabaseId(normalized);
    },
    [handleSelectDatabaseId]
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const resetRootViewportIfLocked = () => {
      if (!getActiveScrollContainer()) return;
      if (window.scrollY !== 0 || window.scrollX !== 0) {
        window.scrollTo(0, 0);
      }
    };
    const onFocusOut = () => {
      window.setTimeout(resetRootViewportIfLocked, 32);
    };
    document.addEventListener('focusout', onFocusOut);
    window.addEventListener('scroll', resetRootViewportIfLocked, { passive: true });
    const vv = window.visualViewport;
    vv?.addEventListener('resize', resetRootViewportIfLocked);
    return () => {
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('scroll', resetRootViewportIfLocked);
      vv?.removeEventListener('resize', resetRootViewportIfLocked);
    };
  }, []);

  const handleTabChange = useCallback(
    (tab: ActiveWorkspaceTab) => {
      sanskritAudioEngine.stop();
      setMobileCatalogOpen(false);
      setMobileDbSheetOpen(false);
      setSearchResultsViewOpen(false);
      setActiveTab(tab);
      scrollReaderToTop('auto');

      if (tab === 'hub') {
        handleSelectDatabaseId('db1_fangshan');
      } else if (tab === 'interlinear') {
        handleSelectDatabaseId('db1_fangshan');
      } else if (tab === 'concordance') {
        handleSelectDatabaseId('db8_polyglotta');
      } else if (tab === 'cudl') {
        handleSelectDatabaseId('db7_cudl_hidas');
      }
    },
    [handleSelectDatabaseId]
  );

  const handleSelectEntry = useCallback(
    (id: string) => {
      sanskritAudioEngine.stop();
      setHasExplicitEntrySelection(true);
      setSelectedEntryId(id);
      setQrListenBanner(null);
      setMobileCatalogOpen(false);
      setSearchResultsViewOpen(false);
      setWikiLinkHistory([]);
      if (
        activeTab !== 'canon-reader' &&
        activeTab !== 'hub' &&
        activeTab !== 'interlinear' &&
        activeTab !== 'concordance' &&
        activeTab !== 'cudl'
      ) {
        setActiveTab('canon-reader');
      }
      setReaderNavRequest({ target: 'hero', nonce: nextNavNonce() });
    },
    [activeTab, nextNavNonce]
  );

  // Obsidian-style forward/backward wiki-link jump (pushes current entry onto return stack & syncs sidebar DB!)
  const handleOpenWikiLinkEntry = useCallback(
    (targetEntry: DharaniEntry) => {
      sanskritAudioEngine.stop();
      if (activeEntry && activeEntry.id !== targetEntry.id) {
        const isCurrCanon = activeEntry.id.startsWith('canon-scripture-');
        const currCanonItem = isCurrCanon
          ? canonCatalog.find((c) => `canon-scripture-${c.id}` === activeEntry.id)
          : undefined;
        setWikiLinkHistory((prev) => [
          ...prev.slice(-9),
          {
            kind: isCurrCanon && currCanonItem ? 'canon' : 'entry',
            entryId: activeEntry.id,
            dbId: activeDatabaseId,
            label: activeEntry.titleZh,
            codeId: activeEntry.provenance.cbetaId || activeEntry.taishoNo,
            canonItem: currCanonItem,
          },
        ]);
      }
      setQrListenBanner(null);
      setMobileCatalogOpen(false);
      setSearchResultsViewOpen(false);
      setActiveDatabaseId(resolveEntryDatabaseId(targetEntry));
      setHasExplicitEntrySelection(true);
      setSelectedEntryId(targetEntry.id);
      setActiveTab('canon-reader');
      setReaderNavRequest({ target: 'dharani', nonce: nextNavNonce() });
      scrollReaderToTop('auto');
    },
    [activeEntry, activeDatabaseId, canonCatalog, nextNavNonce]
  );

  const handleOpenWikiLinkCanon = useCallback(
    (canonItem: CanonCatalogItem) => {
      if (activeEntry && activeEntry.id !== `canon-scripture-${canonItem.id}`) {
        setWikiLinkHistory((prev) => [
          ...prev.slice(-9),
          {
            kind: 'entry',
            entryId: activeEntry.id,
            dbId: activeDatabaseId,
            label: activeEntry.titleZh,
            codeId: activeEntry.taishoNo,
          },
        ]);
      }
      handleOpenCanonScriptureInReader(canonItem, true);
    },
    [activeEntry, activeDatabaseId, handleOpenCanonScriptureInReader]
  );

  const resolveOrSynthesizeCanonItemForMeritLink = useCallback(
    (link: MeritWikiLink): CanonCatalogItem | null => {
      if (link.targetCanonItem) return link.targetCanonItem;
      if (!link.targetCanonId) return null;
      const hit = canonCatalog.find((c) => c.id === link.targetCanonId);
      if (hit) return hit;
      const colMatch = link.targetCanonId.match(/^([A-Z]+)(\d+)/);
      const collection = colMatch?.[1] || 'T';
      const vol = colMatch ? `${colMatch[1]}${colMatch[2]}` : collection;
      return {
        id: link.targetCanonId,
        collection,
        vol,
        title: link.targetTitleZh,
        byline: '',
        chars: 0,
        dharani: 1,
      };
    },
    [canonCatalog]
  );

  const pushCurrentEntryToMeritWikiHistory = useCallback(
    (targetEntryId: string) => {
      if (!activeEntry || activeEntry.id === targetEntryId) return;
      const isCurrCanon = activeEntry.id.startsWith('canon-scripture-');
      const currCanonItem = isCurrCanon
        ? canonCatalog.find((c) => `canon-scripture-${c.id}` === activeEntry.id)
        : undefined;
      setWikiLinkHistory((prev) => [
        ...prev.slice(-9),
        {
          kind: isCurrCanon && currCanonItem ? 'canon' : 'entry',
          entryId: activeEntry.id,
          dbId: activeDatabaseId,
          label: activeEntry.titleZh,
          codeId: activeEntry.provenance.cbetaId || activeEntry.taishoNo,
          canonItem: currCanonItem,
          returnTab: 'merits',
        },
      ]);
    },
    [activeEntry, activeDatabaseId, canonCatalog]
  );

  const handleOpenWikiLinkMeritTarget = useCallback(
    (link: MeritWikiLink) => {
      const navPayload: Omit<ReaderNavigationRequest, 'nonce'> = {
        target: 'merits',
        ...(link.targetObjectFilter ? { meritObjectFilter: link.targetObjectFilter } : {}),
        ...(link.matchedSubEntityNames.length === 1
          ? { meritNameFilter: link.matchedSubEntityNames[0] }
          : {}),
      };
      skipNextAutoHeroScrollRef.current = true;
      const canonItem = resolveOrSynthesizeCanonItemForMeritLink(link);
      if (canonItem) {
        pushCurrentEntryToMeritWikiHistory(`canon-scripture-${canonItem.id}`);
        handleOpenCanonScriptureInReader(canonItem, true, navPayload);
        scrollReaderToTop('auto');
        return;
      }
      if (link.targetEntry) {
        sanskritAudioEngine.stop();
        pushCurrentEntryToMeritWikiHistory(link.targetEntry.id);
        setQrListenBanner(null);
        setMobileCatalogOpen(false);
        setSearchResultsViewOpen(false);
        setActiveDatabaseId(resolveEntryDatabaseId(link.targetEntry));
        setHasExplicitEntrySelection(true);
        setSelectedEntryId(link.targetEntry.id);
        setActiveTab('canon-reader');
        setReaderNavRequest({ ...navPayload, nonce: nextNavNonce() });
        scrollReaderToTop('auto');
      }
    },
    [
      resolveOrSynthesizeCanonItemForMeritLink,
      pushCurrentEntryToMeritWikiHistory,
      handleOpenCanonScriptureInReader,
      nextNavNonce,
    ]
  );

  const handleOpenWikiLinkMeritQuote = useCallback(
    (link: MeritWikiLink, quote: MeritEvidenceQuote) => {
      const hasValidPara =
        typeof quote.paraIndex === 'number' &&
        Number.isInteger(quote.paraIndex) &&
        quote.paraIndex >= 0;
      const navPayload: Omit<ReaderNavigationRequest, 'nonce'> = hasValidPara
        ? {
            target: 'original',
            meritJumpTarget: { paraIndex: quote.paraIndex! },
          }
        : {
            target: 'merits',
            ...(link.targetObjectFilter ? { meritObjectFilter: link.targetObjectFilter } : {}),
          };
      skipNextAutoHeroScrollRef.current = true;
      const canonItem = resolveOrSynthesizeCanonItemForMeritLink(link);
      if (canonItem) {
        pushCurrentEntryToMeritWikiHistory(`canon-scripture-${canonItem.id}`);
        handleOpenCanonScriptureInReader(canonItem, true, navPayload);
        return;
      }
      if (link.targetEntry) {
        sanskritAudioEngine.stop();
        pushCurrentEntryToMeritWikiHistory(link.targetEntry.id);
        setQrListenBanner(null);
        setMobileCatalogOpen(false);
        setSearchResultsViewOpen(false);
        setActiveDatabaseId(resolveEntryDatabaseId(link.targetEntry));
        setHasExplicitEntrySelection(true);
        setSelectedEntryId(link.targetEntry.id);
        setActiveTab('canon-reader');
        setReaderNavRequest({ ...navPayload, nonce: nextNavNonce() });
      }
    },
    [
      resolveOrSynthesizeCanonItemForMeritLink,
      pushCurrentEntryToMeritWikiHistory,
      handleOpenCanonScriptureInReader,
      nextNavNonce,
    ]
  );

  const handleReturnFromWikiLink = useCallback(() => {
    const prev = wikiLinkHistoryRef.current;
    if (prev.length === 0) return;
    const last = prev[prev.length - 1];
    const rest = prev.slice(0, -1);
    wikiLinkHistoryRef.current = rest;
    setWikiLinkHistory(rest);

    sanskritAudioEngine.stop();
    setSearchResultsViewOpen(false);
    setActiveTab('canon-reader');
    skipNextAutoHeroScrollRef.current = true;
    if (last.kind === 'canon' && last.canonItem) {
      const synthesized = buildReaderEntryFromCanonItem(last.canonItem, null);
      setDynamicCanonEntries((m) => {
        const next = new Map(m);
        next.set(synthesized.id, synthesized);
        return next;
      });
      setActiveDatabaseId('cbeta_canon');
      setSelectedEntryId(synthesized.id);
      setReaderNavRequest({
        target: last.returnTab === 'merits' ? 'merits' : 'original',
        nonce: nextNavNonce(),
      });
    } else {
      setActiveDatabaseId(last.dbId);
      setSelectedEntryId(last.entryId);
      setReaderNavRequest({
        target: last.returnTab === 'merits' ? 'merits' : 'hero',
        nonce: nextNavNonce(),
      });
    }
  }, [nextNavNonce]);

  const currentWikiReturnTarget = useMemo<WikiLinkReturnTarget | null>(() => {
    if (wikiLinkHistory.length === 0) return null;
    const top = wikiLinkHistory[wikiLinkHistory.length - 1];
    return { label: top.label, codeId: top.codeId };
  }, [wikiLinkHistory]);

  const handleOpenEntryFromAi = useCallback(
    (entry: DharaniEntry) => {
      sanskritAudioEngine.stop();
      setSearchResultsViewOpen(false);
      setWikiLinkHistory([]);
      setActiveDatabaseId(resolveEntryDatabaseId(entry));
      setOnlyBookmarked(false);
      setHasExplicitEntrySelection(true);
      setSelectedEntryId(entry.id);
      setActiveTab('canon-reader');
      setReaderNavRequest({ target: 'hero', nonce: nextNavNonce() });
    },
    [nextNavNonce]
  );

  const handleAskBuddhistAiFromReader = useCallback((entry: DharaniEntry) => {
    sanskritAudioEngine.stop();
    setSearchResultsViewOpen(false);
    const prompt =
      entry.verses.length > 0
        ? `请结合本库《${entry.titleZh}》（${entry.taishoNo}）的原典全文与陀罗尼咒句，解析本篇经典的缘起出处与核心法义。`
        : `请检索并结合本库《${entry.titleZh}》（${entry.taishoNo}）的原典全文，梳理本经的核心宗趣与重要品段经句。`;
    setSelectedEntryId(entry.id);
    setAiInitialPrompt(prompt);
    setActiveTab('buddhist-ai');
    scrollReaderToTop('smooth');
  }, []);

  const handleSelectSuggestion = (item: SearchSuggestionItem) => {
    setMobileCatalogOpen(false);
    setQrListenBanner(null);
    setSearchResultsViewOpen(false);
    setWikiLinkHistory([]);

    if (item.kind === 'canon-scripture' && item.canonItem) {
      handleOpenCanonScriptureInReader(item.canonItem, false, undefined, item.embeddedMantra);
      return;
    }

    if (item.kind === 'taisho-scripture' && (item.taishoScriptureId || item.canonItem)) {
      sanskritAudioEngine.stop();
      const matchedCanon =
        (item.taishoScriptureId ? canonByIdMap.get(item.taishoScriptureId)?.item : undefined) ||
        item.canonItem;
      if (matchedCanon) {
        handleOpenCanonScriptureInReader(matchedCanon, false, undefined, item.embeddedMantra);
        return;
      }
      if (item.taishoScriptureId) {
        setSelectedTaishoScriptureId(item.taishoScriptureId);
        setActiveTab('taisho-explorer');
        scrollReaderToTop('smooth');
      }
      return;
    }

    if (item.entry) {
      sanskritAudioEngine.stop();
      setActiveDatabaseId(resolveEntryDatabaseId(item.entry));
      setOnlyBookmarked(false);
      setHasExplicitEntrySelection(true);
      setSelectedEntryId(item.entry.id);
      setActiveTab('canon-reader');
      if (item.matchedVerseId) {
        const matchedIdx = item.entry.verses.findIndex((v) => v.id === item.matchedVerseId);
        if (matchedIdx >= 0) {
          setReaderNavRequest({
            target: 'verse',
            verseArrayIndex: matchedIdx,
            nonce: nextNavNonce(),
          });
          return;
        }
      }
      setReaderNavRequest({ target: 'hero', nonce: nextNavNonce() });
      return;
    }

    if (item.kind === 'global-12db-hit' && item.targetTab) {
      handleTabChange(item.targetTab);
    }
  };

  const handleSelectSuggestionRef = useRef(handleSelectSuggestion);
  handleSelectSuggestionRef.current = handleSelectSuggestion;
  const stableHandleSelectSuggestion = useCallback((item: SearchSuggestionItem) => {
    handleSelectSuggestionRef.current(item);
  }, []);

  const consumedHandoffSuggestionRef = useRef<boolean>(false);
  useEffect(() => {
    if (consumedHandoffSuggestionRef.current || !initialHandoff?.pendingSuggestion) return;
    consumedHandoffSuggestionRef.current = true;
    handleSelectSuggestionRef.current(initialHandoff.pendingSuggestion);
  }, [initialHandoff]);

  const handleSubmitFullSearch = useCallback((q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    sanskritAudioEngine.stop();
    setSearchQuery(trimmed);
    setActiveTab('canon-reader');
    setSearchResultsViewOpen(true);
    scrollReaderToTop('auto');
  }, []);

  const handleHeaderSearchChange = useCallback((q: string) => {
    setSearchQuery(q);
    if (!q.trim()) setSearchResultsViewOpen(false);
  }, []);

  const handleHeaderAskAi = useCallback((q: string) => {
    sanskritAudioEngine.stop();
    setSearchResultsViewOpen(false);
    setAiInitialPrompt(q);
    setActiveTab('buddhist-ai');
    scrollReaderToTop('smooth');
  }, []);

  const handleConsumeAiInitialPrompt = useCallback(() => {
    setAiInitialPrompt('');
  }, []);

  const handleCloseSearchResults = useCallback(() => {
    setSearchResultsViewOpen(false);
  }, []);

  const handleOpenSearchResultEntry = useCallback(
    (entry: DharaniEntry, opts?: { openOriginalTab?: boolean; verseArrayIndex?: number }) => {
      sanskritAudioEngine.stop();
      setSearchResultsViewOpen(false);
      setWikiLinkHistory([]);
      setActiveDatabaseId(resolveEntryDatabaseId(entry));
      setOnlyBookmarked(false);
      setHasExplicitEntrySelection(true);
      setSelectedEntryId(entry.id);
      if (opts?.openOriginalTab) {
        setReaderNavRequest({ target: 'original', nonce: nextNavNonce() });
      } else if (typeof opts?.verseArrayIndex === 'number') {
        setReaderNavRequest({
          target: 'verse',
          verseArrayIndex: opts.verseArrayIndex,
          nonce: nextNavNonce(),
        });
      } else {
        setReaderNavRequest({ target: 'hero', nonce: nextNavNonce() });
      }
    },
    [nextNavNonce]
  );

  const handleToggleActiveEntryBookmark = useCallback(() => {
    if (activeEntry) {
      handleToggleBookmark(activeEntry.id);
    }
  }, [activeEntry, handleToggleBookmark]);

  const handleOpenShareModal = useCallback(
    (entry: DharaniEntry, initialVerseIndex: number | null = null) => {
      if (entry.verses.length === 0) return;
      setShareModalTarget({ entry, initialVerseIndex });
    },
    []
  );

  const handleRequestReaderShare = useCallback(
    (entryToShare: DharaniEntry, verseIdx?: number | null) => {
      handleOpenShareModal(entryToShare, verseIdx ?? null);
    },
    [handleOpenShareModal]
  );

  const handleOpenCanonLibraryEntry = useCallback(
    (e: DharaniEntry) => {
      setActiveTab('canon-reader');
      setActiveDatabaseId(resolveEntryDatabaseId(e));
      handleSelectEntry(e.id);
    },
    [handleSelectEntry]
  );

  const handleCompilerPlayVerses = useCallback(
    (verses: DharaniEntry['verses'], startIdx = 0, singleOnly = false) => {
      void sanskritAudioEngine.playVerses(verses, startIdx, singleOnly);
    },
    []
  );

  const handleAudioBarToggleLoop = useCallback(() => {
    sanskritAudioEngine.setLoopVerse(!playbackStateRef.current.loopVerse);
  }, []);

  const handleAudioBarToggleAutoScroll = useCallback(() => {
    sanskritAudioEngine.setAutoScroll(!playbackStateRef.current.autoScroll);
  }, []);

  const handleAudioBarChangeRate = useCallback((r: number) => {
    sanskritAudioEngine.setRate(r);
  }, []);

  const handleAudioBarChangeMode = useCallback((m: AudioEngineMode) => {
    sanskritAudioEngine.setMode(m);
  }, []);

  const handleCloseShareModal = useCallback(() => {
    setShareModalTarget(null);
  }, []);

  const isUnifiedReaderTab =
    activeTab === 'canon-reader' ||
    activeTab === 'hub' ||
    activeTab === 'interlinear' ||
    activeTab === 'concordance' ||
    activeTab === 'cudl';

  const handleAudioBarPlayAll = useCallback(() => {
    if (!effectiveAudioEntry) return;
    if (isUnifiedReaderTab && effectiveAudioEntry === readerActiveEntry) {
      setReaderNavRequest({ target: 'dharani', nonce: nextNavNonce() });
    }
    void sanskritAudioEngine.playVerses(effectiveAudioEntry.verses, 0, false, {
      entryId: effectiveAudioEntry.id,
    });
  }, [effectiveAudioEntry, isUnifiedReaderTab, readerActiveEntry, nextNavNonce]);

  const handleAudioBarSharePoster = useCallback(() => {
    if (!effectiveAudioEntry) return;
    const pb = playbackStateRef.current;
    const activeVerseArrIdx =
      pb.isPlaying && pb.currentVerseIndex !== null
        ? effectiveAudioEntry.verses.findIndex((v) => v.index === pb.currentVerseIndex)
        : -1;
    handleOpenShareModal(
      effectiveAudioEntry,
      activeVerseArrIdx >= 0 ? activeVerseArrIdx : null
    );
  }, [effectiveAudioEntry, handleOpenShareModal]);

  const prevActiveEntryIdRef = useRef<string | undefined>(activeEntry?.id);
  const skipNextAutoHeroScrollRef = useRef<boolean>(false);
  useEffect(() => {
    const prevId = prevActiveEntryIdRef.current;
    prevActiveEntryIdRef.current = activeEntry?.id;
    if (!isUnifiedReaderTab || !activeEntry?.id || !prevId || prevId === activeEntry.id) {
      return;
    }
    if (skipNextAutoHeroScrollRef.current) {
      skipNextAutoHeroScrollRef.current = false;
      return;
    }
    if (typeof window === 'undefined') return;
    const container = getActiveScrollContainer();
    const currentScrollTop = container ? container.scrollTop : window.scrollY;
    if (currentScrollTop > 180) {
      setReaderNavRequest({ target: 'hero', nonce: nextNavNonce() });
    }
  }, [activeEntry?.id, isUnifiedReaderTab, nextNavNonce]);

  // Explicit play handlers: NEVER jump to 经文 (original tab) — always ensure `'dharani'` tab is active!
  const handlePlayAllActive = useCallback(() => {
    if (!readerActiveEntry || readerActiveEntry.verses.length === 0) return;
    setReaderNavRequest({ target: 'dharani', nonce: nextNavNonce() });
    void sanskritAudioEngine.playVerses(readerActiveEntry.verses, 0, false, {
      entryId: readerActiveEntry.id,
    });
  }, [readerActiveEntry, nextNavNonce]);

  const handleStopPlayback = useCallback(() => {
    sanskritAudioEngine.stop();
  }, []);

  const handlePlaySingleVerseActive = useCallback(
    (verseIdx: number) => {
      if (!readerActiveEntry || readerActiveEntry.verses.length === 0) return;
      setReaderNavRequest({ target: 'dharani', nonce: nextNavNonce() });
      void sanskritAudioEngine.playVerses(readerActiveEntry.verses, verseIdx, true, {
        entryId: readerActiveEntry.id,
      });
    },
    [readerActiveEntry, nextNavNonce]
  );

  const handlePlaySingleSyllable = useCallback((iastSyl: string) => {
    void sanskritAudioEngine.playSingleSyllable(iastSyl);
  }, []);

  const handleSidebarJumpToSection = useCallback(
    (target: 'hero' | 'original' | 'summary' | 'interlinear') => {
      setReaderNavRequest({ target, nonce: nextNavNonce() });
    },
    [nextNavNonce]
  );

  const handleSidebarJumpToVerse = useCallback(
    (verseArrayIndex: number) => {
      setReaderNavRequest({
        target: 'verse',
        verseArrayIndex,
        nonce: nextNavNonce(),
      });
    },
    [nextNavNonce]
  );

  const handleToggleOnlyBookmarked = useCallback(() => {
    setOnlyBookmarked((b) => !b);
  }, []);

  const handleToggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((c) => !c);
  }, []);

  const handleCloseMobileCatalog = useCallback(() => {
    setMobileCatalogOpen(false);
  }, []);

  const hasPlayableSanskrit = Boolean(
    effectiveAudioEntry && canChantDharaniEntry(effectiveAudioEntry)
  );

  const showBottomAudioBar = Boolean(
    effectiveAudioEntry &&
      !searchResultsViewOpen &&
      (playbackState.isPlaying || (activeTab !== 'buddhist-ai' && hasPlayableSanskrit))
  );

  const activeDbLabelFull =
    activeDatabaseId === 'all'
      ? '全部数据库合览'
      : getDatabaseMeta(activeDatabaseId).labelZh;
  const activeDbCount =
    activeDatabaseId === 'cbeta_canon' ? canonCatalog.length : activeDbEntries.length;
  const totalNonDynamicEntriesCount = useMemo(
    () => allEntries.filter((e) => !e.id.startsWith('canon-scripture-')).length,
    [allEntries]
  );
  const handleCloseMobileDbSheet = useCallback(() => {
    setMobileDbSheetOpen(false);
  }, []);
  const handleOpenCatalogFromDbSheet = useCallback(() => {
    setSidebarMode('catalog');
    setMobileCatalogOpen(true);
  }, []);

  const handleEnterTheaterMode = useCallback(() => {
    sanskritAudioEngine.stop();
    setMobileCatalogOpen(false);
    setMobileDbSheetOpen(false);
    const activeSearch = searchResultsViewOpen ? searchQuery.trim() : '';
    if (activeSearch) {
      setTheaterStageState({ viewMode: 'search', entry: null, searchQuery: activeSearch });
      prevTheaterModeRef.current = 'search';
    } else {
      const nextMode: TheaterStageState['viewMode'] = hasExplicitEntrySelection
        ? 'fullscreen'
        : 'home';
      setTheaterStageState({ viewMode: nextMode, entry: null, searchQuery: '' });
      prevTheaterModeRef.current = nextMode;
    }
    setSearchResultsViewOpen(false);
    setActiveTab('canon-reader');
    if (!activeEntry || activeEntry.id.startsWith('canon-scripture-')) {
      const fallbackPlayable =
        FIRST_SCREEN_CORPUS[0] ||
        allEntries.find((e) => !e.id.startsWith('canon-scripture-') && e.verses.length > 0);
      if (fallbackPlayable) {
        setActiveDatabaseId(resolveEntryDatabaseId(fallbackPlayable));
        setSelectedEntryId(fallbackPlayable.id);
      }
    }
    setExperienceMode('theater');
    saveExperienceMode('theater');
  }, [activeEntry, allEntries, searchResultsViewOpen, searchQuery, hasExplicitEntrySelection]);

  const handleSwitchToScriptorium = useCallback(
    (targetTab?: ActiveWorkspaceTab) => {
      setExperienceMode('scriptorium');
      saveExperienceMode('scriptorium');
      if (targetTab && targetTab !== 'canon-reader') {
        handleTabChange(targetTab);
      } else {
        setActiveTab('canon-reader');
        setSearchResultsViewOpen(false);
        scrollReaderToTop('auto');
      }
    },
    [handleTabChange]
  );

  const handleAskBuddhistAiFromTheater = useCallback(
    (entry: DharaniEntry) => {
      setExperienceMode('scriptorium');
      handleAskBuddhistAiFromReader(entry);
    },
    [handleAskBuddhistAiFromReader]
  );

  const showDouyinTheater = Boolean(
    experienceMode === 'theater' &&
      activeTab === 'canon-reader' &&
      !searchResultsViewOpen &&
      !isAwaitingDeepLinkEntry &&
      activeEntry &&
      !activeEntry.id.startsWith('canon-scripture-')
  );

  if (showDouyinTheater && activeEntry) {
    return (
      <>
        <ErrorBoundary
          resetKey={`theater:${activeEntry.id}`}
          scopeLabel="梵音沉浸式刷咒剧场"
          onReset={() => handleSwitchToScriptorium('canon-reader')}
        >
          <DouyinMantraTheater
            activeEntry={activeEntry}
            allEntries={allEntries}
            canonCatalog={canonCatalog}
            isLoadingCorpusCatalog={!corpusHydrated && allEntries.length < 200}
            dbCounts={dbCounts}
            activeDatabaseId={activeDatabaseId}
            onSelectDatabaseId={handleSelectDatabaseId}
            onSelectEntry={handleSelectEntry}
            bookmarkedIds={bookmarkedIds}
            onToggleBookmark={handleToggleBookmark}
            scriptConfig={scriptConfig}
            onScriptConfigChange={handleScriptConfigChange}
            playbackState={playbackState}
            onStopPlayback={handleStopPlayback}
            onPlaySingleSyllable={handlePlaySingleSyllable}
            onRequestShare={handleRequestReaderShare}
            onSelectSearchSuggestion={stableHandleSelectSuggestion}
            onSubmitFullSearch={handleSubmitFullSearch}
            onSwitchToScriptorium={handleSwitchToScriptorium}
            onAskBuddhistAiFull={handleAskBuddhistAiFromTheater}
            onOpenWikiLinkEntry={handleOpenWikiLinkEntry}
            theme={theme}
            onToggleTheme={handleToggleTheme}
            initialViewMode={theaterStageState.viewMode}
            initialSearchQuery={theaterStageState.searchQuery}
            onStageStateChange={handleTheaterStageStateChange}
            syncSignal={theaterSyncSignal}
          />
        </ErrorBoundary>

        {shareModalTarget && (
          <Suspense fallback={null}>
            <DharaniShareModal
              entry={shareModalTarget.entry}
              scriptConfig={scriptConfig}
              playbackState={playbackState}
              initialVerseIndex={shareModalTarget.initialVerseIndex}
              theme={theme}
              onClose={handleCloseShareModal}
            />
          </Suspense>
        )}
      </>
    );
  }

  return (
    <div className="app-shell">
      <Header
        searchQuery={searchQuery}
        onSearchChange={handleHeaderSearchChange}
        onSubmitSearch={handleSubmitFullSearch}
        allEntries={allEntries}
        canonCatalogCount={canonCatalog.length}
        onSelectSuggestion={stableHandleSelectSuggestion}
        activeTab={activeTab}
        onTabChange={handleTabChange}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onEnterTheaterMode={handleEnterTheaterMode}
      />

      <div id={APP_SCROLL_CONTAINER_ID} className="app-scroll-main">
        <div className="workspace-container">
          <ErrorBoundary
            resetKey={`${activeTab}:${activeEntry?.id ?? ''}:${searchResultsViewOpen ? '1' : '0'}`}
            scopeLabel="当前工作区"
            onReset={() => {
              setSearchResultsViewOpen(false);
              setActiveTab('canon-reader');
            }}
          >
          {pendingDeepLink && !corpusHydrated && (
            <div className="qr-listen-landing-banner" role="status">
              <div className="qr-listen-banner-main">
                <Loader2 size={18} className="spin-icon" color="var(--accent-vermilion)" />
                <span>正在加载经典与梵音数据…</span>
              </div>
            </div>
          )}

          {qrListenBanner &&
            activeEntry &&
            canChantDharaniEntry(activeEntry) &&
            qrListenBanner.entryId === activeEntry.id && (
              <div className="qr-listen-landing-banner" role="region" aria-label="二维码扫码音频直达">
                <div className="qr-listen-banner-main">
                  <span className="qr-listen-badge">
                    <Volume2 size={14} />
                    <span>扫码聆听直达</span>
                  </span>
                  <div className="qr-listen-text">
                    <strong>《{activeEntry.titleZh}》</strong>
                    {playbackState.autoplayBlocked ? (
                      <span style={{ color: 'var(--accent-vermilion)', fontWeight: 600 }}>
                        音频已就绪 · 轻触屏幕任意处或点击「立即聆听」即刻播放
                      </span>
                    ) : playbackState.isLoadingAudio ? (
                      <span>正在准备 48kHz 梵音…</span>
                    ) : null}
                  </div>
                </div>

                <div className="qr-listen-actions">
                  {playbackState.isPlaying ? (
                    <button
                      type="button"
                      className="btn-scholarly primary"
                      onClick={handleStopPlayback}
                    >
                      <Square size={14} />
                      <span>停止</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-scholarly primary qr-listen-play-btn"
                      onClick={() => {
                        setReaderNavRequest({ target: 'dharani', nonce: nextNavNonce() });
                        void sanskritAudioEngine.playVerses(
                          activeEntry.verses,
                          qrListenBanner.startVerseIndex,
                          qrListenBanner.singleVerse
                        );
                      }}
                    >
                      <Play size={14} />
                      <span>立即聆听</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="btn-scholarly gold"
                    onClick={() =>
                      handleOpenShareModal(
                        activeEntry,
                        qrListenBanner.singleVerse ? qrListenBanner.startVerseIndex : null
                      )
                    }
                  >
                    <Share2 size={14} />
                    <span>分享卡片</span>
                  </button>

                  <button
                    type="button"
                    className="qr-listen-close-btn"
                    onClick={() => setQrListenBanner(null)}
                    aria-label="关闭"
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>
            )}

          {activeTab === 'buddhist-ai' && (
            <ErrorBoundary resetKey="buddhist-ai" scopeLabel="佛经 AI 问答工作台">
              <Suspense fallback={<div style={{ padding: '2rem', textAlign: 'center' }}>正在加载佛经 AI 问答工作台…</div>}>
                <BuddhistAiQaStudio
                  allEntries={allEntries}
                  canonCatalog={canonCatalog}
                  activeEntry={activeEntry || null}
                  initialPrompt={aiInitialPrompt}
                  onConsumeInitialPrompt={handleConsumeAiInitialPrompt}
                  onOpenEntryInReader={handleOpenEntryFromAi}
                  onOpenCanonScriptureInReader={handleOpenCanonScriptureInReader}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {activeTab === 'hub' && !searchResultsViewOpen && (
            <ErrorBoundary resetKey="hub" scopeLabel="全球 30 大数据库导航">
              <Suspense fallback={<div style={{ padding: '1rem', textAlign: 'center' }}>正在加载全球 30 大国际佛典数据库导航…</div>}>
                <div style={{ marginBottom: '1rem' }}>
                  <DatabaseHubExplorer
                    activeAdapterDbId={activeDatabaseId}
                    onSelectAdapterDbId={handleSelectAdapterDbId}
                    allEntries={allEntries}
                    dbCounts={dbCounts}
                  />
                </div>
              </Suspense>
            </ErrorBoundary>
          )}

          {/* Google-Style Full Search Results Workspace Grouped by Database */}
          {isUnifiedReaderTab && searchResultsViewOpen && searchQuery.trim() ? (
            <Suspense
              fallback={
                <div className="cbeta-search-page google-search-page" aria-busy="true">
                  <div className="cbeta-search-stream-bar" role="progressbar" aria-valuenow={28} aria-valuemin={0} aria-valuemax={100}>
                    <div className="cbeta-search-stream-bar-fill" style={{ width: '28%' }} />
                  </div>
                  <div className="cbeta-results-list cbeta-search-skel-list" style={{ padding: '1rem' }}>
                    {Array.from({ length: 4 }).map((_, i) => (
                      <div key={i} className="cbeta-result-item google-result-card cbeta-search-skel-card">
                        <div className="cbeta-skel-row-meta">
                          <span className="th-skel-shimmer cbeta-skel-pill" />
                          <span className="th-skel-shimmer cbeta-skel-code" />
                        </div>
                        <div className="th-skel-shimmer cbeta-skel-title" />
                        <div className="th-skel-shimmer cbeta-skel-snippet" />
                      </div>
                    ))}
                  </div>
                </div>
              }
            >
              <CbetaSearchResultsView
                query={searchQuery}
                allEntries={allEntries}
                canonCatalog={canonCatalog}
                isLoadingCanonCatalog={!canonCatalogSettled}
                isLoadingCorpusCatalog={!corpusHydrated && allEntries.length < 200}
                onQueryChange={setSearchQuery}
                onCloseSearchView={handleCloseSearchResults}
                onOpenEntry={handleOpenSearchResultEntry}
                onOpenCanonItem={(item, embeddedMantra) =>
                  handleOpenCanonScriptureInReader(item, false, undefined, embeddedMantra)
                }
                onAskAi={handleHeaderAskAi}
              />
            </Suspense>
          ) : (
            isUnifiedReaderTab &&
            activeEntry &&
            !isAwaitingDeepLinkEntry && (
              <div
                className={`canon-reader-grid ${
                  sidebarCollapsed ? 'is-sidebar-collapsed' : ''
                } ${companionOpen ? 'has-companion-open' : ''}`}
              >
                <div className="mobile-catalog-bar is-reader-mobile-bar">
                  <div className="mobile-db-switcher-row">
                    <button
                      id="mobile-db-switcher-btn"
                      type="button"
                      className="mobile-db-switcher-btn"
                      aria-haspopup="dialog"
                      aria-expanded={mobileDbSheetOpen}
                      onClick={() => {
                        setMobileCatalogOpen(false);
                        setMobileDbSheetOpen(true);
                      }}
                      title="切换权威佛典数据库"
                    >
                      <Database size={15} className="mobile-db-switcher-icon" aria-hidden="true" />
                      <span className="mobile-db-switcher-label">{activeDbLabelFull}</span>
                      <span className="mobile-db-switcher-count">
                        {activeDbCount.toLocaleString()}
                      </span>
                      <ChevronDown
                        size={15}
                        className="mobile-db-switcher-chevron"
                        aria-hidden="true"
                      />
                    </button>

                    <button
                      id="mobile-bookmark-filter-btn"
                      type="button"
                      className={`mobile-bookmark-btn ${onlyBookmarked ? 'active' : ''}`}
                      onClick={handleToggleOnlyBookmarked}
                      aria-pressed={onlyBookmarked}
                      aria-label={onlyBookmarked ? '取消仅看收藏' : `仅看收藏 (${bookmarkedIds.size})`}
                      title={onlyBookmarked ? '取消仅看收藏' : `仅看收藏 (${bookmarkedIds.size})`}
                    >
                      <Bookmark size={14} fill={onlyBookmarked ? 'currentColor' : 'none'} />
                      {bookmarkedIds.size > 0 && (
                        <span className="mobile-bookmark-count">{bookmarkedIds.size}</span>
                      )}
                    </button>
                  </div>

                  <div className="mobile-catalog-actions-row">
                    <div className="mobile-catalog-trigger-group">
                      <button
                        id="mobile-catalog-trigger-btn"
                        type="button"
                        className="mobile-catalog-trigger-btn"
                        onClick={() => {
                          setMobileDbSheetOpen(false);
                          setSidebarMode('catalog');
                          setMobileCatalogOpen(true);
                        }}
                      >
                        <BookOpen size={14} />
                        <span>本库目录</span>
                      </button>

                      <button
                        id="mobile-outline-trigger-btn"
                        type="button"
                        className="mobile-outline-trigger-btn"
                        onClick={() => {
                          setMobileDbSheetOpen(false);
                          setSidebarMode('outline');
                          setMobileCatalogOpen(true);
                        }}
                      >
                        <ListOrdered size={14} />
                        <span>本篇大纲</span>
                      </button>
                    </div>

                    <div className="mobile-catalog-nav-group">
                      <button
                        type="button"
                        className="mobile-step-btn"
                        aria-label="上一条"
                        title="上一条"
                        disabled={currentEntryIdx <= 0}
                        onClick={() => {
                          if (currentEntryIdx <= 0) return;
                          if (activeDatabaseId === 'cbeta_canon') {
                            handleOpenCanonScriptureInReader(canonCatalog[currentEntryIdx - 1]);
                          } else if (activeDbEntries[currentEntryIdx - 1]) {
                            handleSelectEntry(activeDbEntries[currentEntryIdx - 1].id);
                          }
                        }}
                      >
                        <ChevronLeft size={16} />
                      </button>

                      <button
                        type="button"
                        className="mobile-step-btn"
                        aria-label="下一条"
                        title="下一条"
                        disabled={currentEntryIdx < 0 || currentEntryIdx >= activeDbCount - 1}
                        onClick={() => {
                          if (currentEntryIdx < 0 || currentEntryIdx >= activeDbCount - 1) return;
                          if (activeDatabaseId === 'cbeta_canon') {
                            handleOpenCanonScriptureInReader(canonCatalog[currentEntryIdx + 1]);
                          } else if (activeDbEntries[currentEntryIdx + 1]) {
                            handleSelectEntry(activeDbEntries[currentEntryIdx + 1].id);
                          }
                        }}
                      >
                        <ChevronRight size={16} />
                      </button>
                    </div>
                  </div>
                </div>

                <SidebarFilter
                  allEntries={allEntries}
                  canonCatalog={canonCatalog}
                  dbCounts={dbCounts}
                  activeDatabaseId={activeDatabaseId}
                  onSelectDatabaseId={handleSelectDatabaseId}
                  selectedId={activeEntry.id}
                  activeEntry={readerActiveEntry ?? activeEntry}
                  onSelectEntry={handleSelectEntry}
                  onSelectCanonScripture={handleOpenCanonScriptureInReader}
                  onlyBookmarked={onlyBookmarked}
                  onToggleOnlyBookmarked={handleToggleOnlyBookmarked}
                  bookmarkedIds={bookmarkedIds}
                  onToggleBookmark={handleToggleBookmark}
                  isPlaying={playbackState.isPlaying}
                  onPlayAllVerses={handlePlayAllActive}
                  onStopPlayback={handleStopPlayback}
                  onJumpToSection={handleSidebarJumpToSection}
                  onJumpToVerse={handleSidebarJumpToVerse}
                  sidebarMode={sidebarMode}
                  onSidebarModeChange={setSidebarMode}
                  sidebarCollapsed={sidebarCollapsed}
                  onToggleSidebarCollapsed={handleToggleSidebarCollapsed}
                  mobileOpen={mobileCatalogOpen}
                  onCloseMobile={handleCloseMobileCatalog}
                />

                <DharaniReader
                  entry={readerActiveEntry ?? activeEntry}
                  allEntries={allEntries}
                  canonCatalog={canonCatalog}
                  scriptConfig={scriptConfig}
                  onScriptConfigChange={handleScriptConfigChange}
                  isBookmarked={bookmarkedIds.has(activeEntry.id)}
                  onToggleBookmark={handleToggleActiveEntryBookmark}
                  playbackState={playbackState}
                  onPlayAllVerses={handlePlayAllActive}
                  onStopPlayback={handleStopPlayback}
                  onPlaySingleVerse={handlePlaySingleVerseActive}
                  onPlaySingleSyllable={handlePlaySingleSyllable}
                  onNavigateTab={handleTabChange}
                  navigationRequest={readerNavRequest}
                  onRequestShare={handleRequestReaderShare}
                  onAskBuddhistAi={handleAskBuddhistAiFromReader}
                  onOpenWikiLinkEntry={handleOpenWikiLinkEntry}
                  onOpenWikiLinkCanon={handleOpenWikiLinkCanon}
                  onOpenWikiLinkMeritTarget={handleOpenWikiLinkMeritTarget}
                  onOpenWikiLinkMeritQuote={handleOpenWikiLinkMeritQuote}
                  wikiLinkReturnTarget={currentWikiReturnTarget}
                  onReturnFromWikiLink={handleReturnFromWikiLink}
                  companionOpen={companionOpen}
                  onCompanionOpenChange={setCompanionOpen}
                  theme={theme}
                  progressiveHydrationStatus={readerGretilHydrationStatus}
                  expectedTotalVerses={readerExpectedTotalVerses}
                  onRetryProgressiveHydration={retryReaderGretilHydration}
                />
              </div>
            )
          )}

          {activeTab === 'interlinear' && !searchResultsViewOpen && (
            <ErrorBoundary resetKey="interlinear" scopeLabel="房山石经与 T54 对音台">
              <LazyStudioDetails
                summary="展开 / 收起：房山石经与 T54 梵汉对音辞书工作台附表"
                loadingText="正在加载房山石经与 T54 对音语料库…"
              >
                <FangshanTaishoInterlinearStudio />
              </LazyStudioDetails>
            </ErrorBoundary>
          )}

          {activeTab === 'concordance' && !searchResultsViewOpen && (
            <ErrorBoundary resetKey="concordance" scopeLabel="多译本平行对勘台">
              <LazyStudioDetails
                summary="展开 / 收起：多译本平行分栏对勘总表"
                loadingText="正在加载多本同源对勘台…"
              >
                <ConcordanceParallelStudio />
              </LazyStudioDetails>
            </ErrorBoundary>
          )}

          {activeTab === 'cudl' && !searchResultsViewOpen && (
            <ErrorBoundary resetKey="cudl" scopeLabel="剑桥 CUDL 贝叶经写本馆">
              <LazyStudioDetails
                summary="展开 / 收起：剑桥大学图书馆 CUDL 高清贝叶经 IIIF 图版检视器"
                loadingText="正在加载剑桥大学 CUDL 梵文贝叶经写本馆…"
              >
                <CudlPalmLeafViewer />
              </LazyStudioDetails>
            </ErrorBoundary>
          )}

          {activeTab === 'taisho-explorer' && (
            <ErrorBoundary resetKey="taisho-explorer" scopeLabel="大正藏密教部浏览器">
              <Suspense fallback={<div style={{ padding: '2rem', textAlign: 'center' }}>正在加载大正藏密教部…</div>}>
                <TaishoCanonExplorer
                  initialScriptureId={selectedTaishoScriptureId}
                  allEntries={allEntries}
                  canonCatalog={canonCatalog}
                  scriptConfig={scriptConfig}
                  onScriptConfigChange={handleScriptConfigChange}
                  bookmarkedIds={bookmarkedIds}
                  onToggleBookmark={handleToggleBookmark}
                  playbackState={playbackState}
                  onNavigateTab={handleTabChange}
                  onActiveEntryChange={setTaishoActiveEntry}
                  onAskBuddhistAi={handleAskBuddhistAiFromReader}
                  onOpenWikiLinkEntry={handleOpenWikiLinkEntry}
                  onOpenWikiLinkCanon={handleOpenWikiLinkCanon}
                  onOpenWikiLinkMeritTarget={handleOpenWikiLinkMeritTarget}
                  onOpenWikiLinkMeritQuote={handleOpenWikiLinkMeritQuote}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {activeTab === 'canon-library' && (
            <ErrorBoundary resetKey="canon-library" scopeLabel="全部藏经全文库">
              <Suspense fallback={<div style={{ padding: '2rem', textAlign: 'center' }}>正在加载全部藏经全文库…</div>}>
                <CanonLibrary
                  allEntries={allEntries}
                  onOpenEntry={handleOpenCanonLibraryEntry}
                  onOpenCanonInReader={handleOpenCanonScriptureInReader}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {activeTab === 'phonetics-academy' && (
            <ErrorBoundary resetKey="phonetics-academy" scopeLabel="悉昙十八章与种子字辞典">
              <Suspense fallback={<div style={{ padding: '2rem', textAlign: 'center' }}>正在加载悉昙十八章与牛津 OCHS 种子字辞典…</div>}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.35rem' }}>
                  <SiddhamBijaAcademy onPlaySyllable={handlePlaySingleSyllable} />
                  <SanskritPhoneticsAcademy onPlaySyllable={handlePlaySingleSyllable} />
                </div>
              </Suspense>
            </ErrorBoundary>
          )}

          {activeTab === 'custom-compiler' && (
            <ErrorBoundary resetKey="custom-compiler" scopeLabel="梵音编译器">
              <Suspense fallback={<div style={{ padding: '2rem', textAlign: 'center' }}>正在加载梵音编译器…</div>}>
                <CustomDharaniCompiler
                  customEntries={customEntries}
                  onAddCustomEntry={handleAddCustomEntry}
                  onDeleteCustomEntry={handleDeleteCustomEntry}
                  onClearAllCustomEntries={handleClearAllCustomEntries}
                  playbackState={playbackState}
                  onPlayVerses={handleCompilerPlayVerses}
                  onStopPlayback={handleStopPlayback}
                  onPlaySyllable={handlePlaySingleSyllable}
                  onLiveEntryChange={setCompilerLiveEntry}
                />
              </Suspense>
            </ErrorBoundary>
          )}
          </ErrorBoundary>

          {!searchResultsViewOpen && (
            <nav
              aria-label="佛典知识索引"
              className={`seo-hub-footer-nav${showBottomAudioBar ? ' has-audio-bar' : ''}`}
            >
              <div className="seo-hub-footer-colophon">
                <span className="seo-hub-footer-brand">梵音宝典 · Sarva-Dhāraṇī-Kośa</span>
                <div className="seo-hub-footer-links">
                  {[
                    { href: '/topic', label: '佛学专题' },
                    { href: '/dharani', label: '陀罗尼全集' },
                    { href: '/sutra', label: 'CBETA 大藏经' },
                    { href: '/glossary', label: '梵汉辞典' },
                    { href: '/merits', label: '功德汇编' },
                    { href: '/canon', label: '21 部类' },
                    { href: '/databases', label: '30 国际库' },
                    { href: '/ai', label: '佛学 AI' },
                    { href: '/phonetics', label: '悉昙梵音' },
                    { href: '/faq', label: '常见问题' },
                    { href: '/about', label: '关于与来源' },
                  ].map((link) => (
                    <a key={link.href} href={link.href} className="seo-hub-footer-link">
                      {link.label}
                    </a>
                  ))}
                </div>
              </div>
            </nav>
          )}
        </div>
      </div>

      {showBottomAudioBar && effectiveAudioEntry && (
        <AudioPlayerBar
          entryId={effectiveAudioEntry.id}
          dharaniTitleZh={effectiveAudioEntry.titleZh}
          verses={effectiveAudioEntry.verses}
          playbackState={playbackState}
          onPlayAll={handleAudioBarPlayAll}
          onStop={handleStopPlayback}
          onToggleLoop={handleAudioBarToggleLoop}
          onToggleAutoScroll={handleAudioBarToggleAutoScroll}
          onChangeRate={handleAudioBarChangeRate}
          onChangeMode={handleAudioBarChangeMode}
          onSharePoster={handleAudioBarSharePoster}
        />
      )}

      {shareModalTarget && (
        <Suspense fallback={null}>
          <DharaniShareModal
            entry={shareModalTarget.entry}
            scriptConfig={scriptConfig}
            playbackState={playbackState}
            initialVerseIndex={shareModalTarget.initialVerseIndex}
            theme={theme}
            onClose={handleCloseShareModal}
          />
        </Suspense>
      )}

      <MobileDatabaseSheet
        open={mobileDbSheetOpen}
        onClose={handleCloseMobileDbSheet}
        activeDatabaseId={activeDatabaseId}
        onSelectDatabaseId={handleSelectDatabaseId}
        dbCounts={dbCounts}
        totalEntriesCount={totalNonDynamicEntriesCount}
        onOpenCatalogAfterPick={handleOpenCatalogFromDbSheet}
      />
    </div>
  );
};

export default App;
