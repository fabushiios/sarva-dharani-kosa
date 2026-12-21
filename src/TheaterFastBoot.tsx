/**
 * src/TheaterFastBoot.tsx
 *
 * Ultra-Lightweight First-Screen Theater Shell:
 * Boots the default Douyin Immersive Mantra Theater (Discovery Home + Fullscreen Cinema)
 * WITHOUT downloading or parsing 1+ MiB of Scriptorium Reader, SidebarFilter, smartDirectoryFacets,
 * searchEngine, meritWikiLinkEngine, or 300 KiB of Scriptorium CSS before First Paint!
 *
 * Seamlessly hands off to `lazy(() => import('./App'))` (and preloads it in the background on idle)
 * only when the user explicitly switches to 藏经阁精读 or opens full AI Q&A studio;
 * full-corpus & CBETA canon search now run natively inside the Douyin Theater!
 */
import React, {
  Suspense,
  lazy,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ActiveWorkspaceTab, DharaniEntry, ScriptVisibilityConfig } from './types/kosaTypes';
import type { CanonCatalogItem } from './core/canon/canonLibraryTypes';
import {
  DATABASE_CATALOG_LIST,
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from './core/databases/databaseCatalog';
import { FIRST_SCREEN_CORPUS_BASE as FIRST_SCREEN_CORPUS } from './data/firstScreenCorpusData';
import {
  ensureEntryHydrated,
  getCloudCorpusSnapshot,
  isEntryHydrated,
  loadCloudCatalogIndex,
  loadFullCloudCorpus,
  subscribeCloudCorpus,
} from './services/corpus/cloudCorpusService';
import { sanskritAudioEngine } from './services/audio/sanskritAudioEngine';
import {
  loadBookmarks,
  loadExperienceMode,
  loadScriptConfig,
  loadTheme,
  saveBookmarks,
  saveExperienceMode,
  saveScriptConfig,
  saveTheme,
} from './services/storage/storageService';
import { usePlaybackCoarseMeta } from './components/audio/usePlaybackSelector';
import {
  DouyinMantraTheater,
  type TheaterStageState,
  type TheaterSyncSignal,
} from './components/theater/DouyinMantraTheater';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { parseShareDeepLinkFromSearch } from './core/share/shareUrlCodec';
import { parseSpaDeepLinkFromSearch } from './core/seo/spaDeepLink';
import { buildSpaRelativeUrl, commitSpaUrl } from './core/seo/spaUrlSync';
import { useSeoHead } from './core/seo/useSeoHead';
import type { SearchSuggestionItem } from './core/search/searchEngine';
import type { AppInitialHandoff } from './App';

const LazyFullApp = lazy(() => import('./App'));
const DharaniShareModal = lazy(() =>
  import('./components/share/DharaniShareModal').then((m) => ({
    default: m.DharaniShareModal,
  }))
);

function shouldBootDirectlyInFullApp(): boolean {
  if (typeof window === 'undefined') return true;
  const search = window.location.search || '';
  if (search.length > 1) {
    const shareDl = parseShareDeepLinkFromSearch(search);
    if (shareDl) return true;
    const spaDl = parseSpaDeepLinkFromSearch(search);
    if (
      spaDl?.sutraId ||
      spaDl?.searchQuery ||
      spaDl?.aiPrompt ||
      spaDl?.dbId ||
      spaDl?.meritTag ||
      (spaDl?.tab && spaDl.tab !== 'canon-reader')
    ) {
      return true;
    }
  }
  return loadExperienceMode() !== 'theater';
}

const TheaterFastShellInner: React.FC<{
  onHandoffToFullApp: (handoff: AppInitialHandoff) => void;
}> = ({ onHandoffToFullApp }) => {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadTheme());
  const [bookmarkedIds, setBookmarkedIds] = useState<Set<string>>(() => loadBookmarks());
  const [scriptConfig, setScriptConfig] = useState<ScriptVisibilityConfig>(() => loadScriptConfig());
  const [activeDatabaseId, setActiveDatabaseId] = useState<DatabaseGroupId | 'all'>(() =>
    FIRST_SCREEN_CORPUS[0] ? resolveEntryDatabaseId(FIRST_SCREEN_CORPUS[0]) : 'db1_fangshan'
  );
  const [selectedEntryId, setSelectedEntryId] = useState<string>(
    () => FIRST_SCREEN_CORPUS[0]?.id || ''
  );
  const [hasExplicitSelection, setHasExplicitSelection] = useState<boolean>(false);
  const [theaterStageState, setTheaterStageState] = useState<TheaterStageState>({
    viewMode: 'home',
    entry: null,
    searchQuery: '',
  });
  const [theaterSyncSignal, setTheaterSyncSignal] = useState<TheaterSyncSignal | null>(null);
  const theaterSyncNonceRef = useRef<number>(0);
  const prevViewModeRef = useRef<TheaterStageState['viewMode']>('home');
  const isPopstateSyncRef = useRef<boolean>(false);
  const [cloudCorpusEntries, setCloudCorpusEntries] = useState<DharaniEntry[]>(
    () => getCloudCorpusSnapshot().entries
  );
  const [shareModalTarget, setShareModalTarget] = useState<{
    entry: DharaniEntry;
    initialVerseIndex: number | null;
  } | null>(null);

  const emptyCanonCatalog = useMemo<CanonCatalogItem[]>(() => [], []);

  useEffect(() => {
    const unsub = subscribeCloudCorpus((entries) => {
      startTransition(() => {
        setCloudCorpusEntries(entries);
      });
    });
    // Catalog-First Boot: loads ONLY 1.2 MiB `catalog-index-v1.json.gz` -> all 14,522 entries + shard pointers!
    void loadCloudCatalogIndex()
      .then((res) => {
        if (!res.loadedCatalog) {
          return loadFullCloudCorpus();
        }
      })
      .catch(() => loadFullCloudCorpus());
    return unsub;
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.content = theme === 'dark' ? '#080a10' : '#f8f4eb';
    }
    saveTheme(theme);
  }, [theme]);

  const { allEntries, entryByIdMap, dbCounts } = useMemo(() => {
    const map = new Map<string, DharaniEntry>();
    const combined: DharaniEntry[] = [];
    const counts = new Map<DatabaseGroupId, number>();
    for (const db of DATABASE_CATALOG_LIST) counts.set(db.id, 0);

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
    return { allEntries: combined, entryByIdMap: map, dbCounts: counts };
  }, [cloudCorpusEntries]);

  const activeEntry = useMemo(() => {
    return entryByIdMap.get(selectedEntryId) || allEntries[0];
  }, [entryByIdMap, selectedEntryId, allEntries]);

  const seoStageEntry =
    theaterStageState.viewMode === 'fullscreen'
      ? theaterStageState.entry || activeEntry
      : activeEntry;

  useSeoHead({
    activeTab: 'canon-reader',
    activeEntry: seoStageEntry,
    hasExplicitEntrySelection:
      theaterStageState.viewMode === 'fullscreen' || hasExplicitSelection,
    isSearchView: theaterStageState.viewMode === 'search',
    searchQuery: theaterStageState.searchQuery,
  });

  const handleTheaterStageStateChange = useCallback((state: TheaterStageState) => {
    setTheaterStageState(state);
    const prevMode = prevViewModeRef.current;
    prevViewModeRef.current = state.viewMode;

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
      },
      typeof window !== 'undefined' ? window.location.search : ''
    );
    const historyMode: 'push' | 'replace' = prevMode !== state.viewMode ? 'push' : 'replace';
    commitSpaUrl(nextUrl, historyMode);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      const search = window.location.search || '';
      const shareDl = parseShareDeepLinkFromSearch(search);
      const spaDl = parseSpaDeepLinkFromSearch(search);

      if (
        spaDl?.sutraId ||
        spaDl?.aiPrompt ||
        spaDl?.dbId ||
        spaDl?.meritTag ||
        (spaDl?.tab && spaDl.tab !== 'canon-reader')
      ) {
        onHandoffToFullApp({});
        return;
      }

      isPopstateSyncRef.current = true;
      window.setTimeout(() => {
        isPopstateSyncRef.current = false;
      }, 80);
      theaterSyncNonceRef.current += 1;
      const nonce = theaterSyncNonceRef.current;

      if (shareDl?.entryId) {
        const found = entryByIdMap.get(shareDl.entryId);
        if (found) {
          setActiveDatabaseId(resolveEntryDatabaseId(found));
          setSelectedEntryId(found.id);
          setHasExplicitSelection(true);
          setTheaterSyncSignal({ nonce, viewMode: 'fullscreen', entry: found });
        } else {
          isPopstateSyncRef.current = false;
          onHandoffToFullApp({});
        }
        return;
      }

      if (spaDl?.searchQuery) {
        setTheaterSyncSignal({
          nonce,
          viewMode: 'search',
          searchQuery: spaDl.searchQuery,
          entry: null,
        });
        return;
      }

      setHasExplicitSelection(false);
      setTheaterSyncSignal({ nonce, viewMode: 'home', searchQuery: '', entry: null });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [entryByIdMap, onHandoffToFullApp]);

  useEffect(() => {
    if (
      selectedEntryId &&
      !selectedEntryId.startsWith('canon-scripture-') &&
      !isEntryHydrated(selectedEntryId)
    ) {
      void ensureEntryHydrated(selectedEntryId);
    }
  }, [selectedEntryId]);

  const playbackState = usePlaybackCoarseMeta();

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

  const handleSelectDatabaseId = useCallback(
    (nextDb: DatabaseGroupId | 'all') => {
      sanskritAudioEngine.stop();
      setActiveDatabaseId(nextDb);
      if (nextDb === 'cbeta_canon') {
        // Stay natively inside Douyin Theater — DouyinMantraTheater loads & renders CBETA scriptures as video cards!
        return;
      }
      const firstMatch =
        nextDb === 'all'
          ? allEntries[0]
          : allEntries.find((e) => resolveEntryDatabaseId(e) === nextDb);
      if (firstMatch) {
        setSelectedEntryId(firstMatch.id);
      }
    },
    [allEntries]
  );

  const handleSelectEntry = useCallback((id: string) => {
    sanskritAudioEngine.stop();
    setHasExplicitSelection(true);
    setSelectedEntryId(id);
  }, []);

  const handleStopPlayback = useCallback(() => {
    sanskritAudioEngine.stop();
  }, []);

  const handlePlaySingleSyllable = useCallback((iastSyl: string) => {
    void sanskritAudioEngine.playSingleSyllable(iastSyl);
  }, []);

  const handleRequestShare = useCallback(
    (entry: DharaniEntry, verseIdx?: number | null) => {
      if (entry.verses.length === 0) return;
      setShareModalTarget({ entry, initialVerseIndex: verseIdx ?? null });
    },
    []
  );

  const handleSwitchToScriptorium = useCallback(
    (targetTab?: ActiveWorkspaceTab) => {
      saveExperienceMode('scriptorium');
      onHandoffToFullApp({
        experienceMode: 'scriptorium',
        activeTab: targetTab || 'canon-reader',
        selectedEntryId: activeEntry?.id || selectedEntryId,
        activeDatabaseId,
      });
    },
    [activeEntry, selectedEntryId, activeDatabaseId, onHandoffToFullApp]
  );

  const handleSubmitFullSearch = useCallback(
    (q: string) => {
      const trimmed = q.trim();
      if (!trimmed) return;
      sanskritAudioEngine.stop();
      onHandoffToFullApp({
        experienceMode: 'scriptorium',
        activeTab: 'canon-reader',
        searchQuery: trimmed,
        openSearchResults: true,
        selectedEntryId: activeEntry?.id || selectedEntryId,
        activeDatabaseId,
      });
    },
    [activeEntry, selectedEntryId, activeDatabaseId, onHandoffToFullApp]
  );

  const handleAskBuddhistAiFull = useCallback(
    (entry: DharaniEntry) => {
      sanskritAudioEngine.stop();
      const prompt =
        entry.verses.length > 0
          ? `请结合本库《${entry.titleZh}》（${entry.taishoNo}）的原典全文与陀罗尼咒句，解析本篇经典的缘起出处与核心法义。`
          : `请检索并结合本库《${entry.titleZh}》（${entry.taishoNo}）的原典全文，梳理本经的核心宗趣与重要品段经句。`;
      onHandoffToFullApp({
        experienceMode: 'scriptorium',
        activeTab: 'buddhist-ai',
        selectedEntryId: entry.id,
        activeDatabaseId: resolveEntryDatabaseId(entry),
        aiPrompt: prompt,
      });
    },
    [onHandoffToFullApp]
  );

  const handleSelectSearchSuggestion = useCallback(
    (item: SearchSuggestionItem) => {
      if (item.entry) {
        sanskritAudioEngine.stop();
        setActiveDatabaseId(resolveEntryDatabaseId(item.entry));
        setHasExplicitSelection(true);
        setSelectedEntryId(item.entry.id);
        return;
      }
      saveExperienceMode('scriptorium');
      onHandoffToFullApp({
        experienceMode: 'scriptorium',
        activeTab: 'canon-reader',
        pendingSuggestion: item,
        selectedEntryId: activeEntry?.id || selectedEntryId,
        activeDatabaseId,
      });
    },
    [activeEntry, selectedEntryId, activeDatabaseId, onHandoffToFullApp]
  );

  const handleOpenWikiLinkEntry = useCallback(
    (targetEntry: DharaniEntry) => {
      sanskritAudioEngine.stop();
      saveExperienceMode('scriptorium');
      onHandoffToFullApp({
        experienceMode: 'scriptorium',
        activeTab: 'canon-reader',
        wikiTargetEntry: targetEntry,
        selectedEntryId: targetEntry.id,
        activeDatabaseId: resolveEntryDatabaseId(targetEntry),
      });
    },
    [onHandoffToFullApp]
  );

  if (!activeEntry) return null;

  return (
    <>
      <ErrorBoundary
        resetKey={`theater-fast:${activeEntry.id}`}
        scopeLabel="抖音沉浸式刷咒剧场"
        onReset={() => handleSwitchToScriptorium('canon-reader')}
      >
        <DouyinMantraTheater
          activeEntry={activeEntry}
          allEntries={allEntries}
          canonCatalog={emptyCanonCatalog}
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
          onRequestShare={handleRequestShare}
          onSelectSearchSuggestion={handleSelectSearchSuggestion}
          onSubmitFullSearch={handleSubmitFullSearch}
          onSwitchToScriptorium={handleSwitchToScriptorium}
          onAskBuddhistAiFull={handleAskBuddhistAiFull}
          onOpenWikiLinkEntry={handleOpenWikiLinkEntry}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          initialViewMode="home"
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
            onClose={() => setShareModalTarget(null)}
          />
        </Suspense>
      )}
    </>
  );
};

export const ClientBootstrap: React.FC = () => {
  const [fullAppHandoff, setFullAppHandoff] = useState<AppInitialHandoff | null>(() =>
    shouldBootDirectlyInFullApp() ? {} : null
  );

  const handleHandoff = useCallback((handoff: AppInitialHandoff) => {
    setFullAppHandoff(handoff);
  }, []);

  if (fullAppHandoff !== null) {
    return (
      <Suspense
        fallback={
          <div
            style={{
              minHeight: '100dvh',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontFamily: 'var(--font-zh-sans)',
              fontSize: '0.92rem',
              color: 'var(--text-muted)',
              background: 'var(--bg-canvas)',
            }}
          >
            正在进入藏经阁精读工作台…
          </div>
        }
      >
        <LazyFullApp initialHandoff={fullAppHandoff} />
      </Suspense>
    );
  }

  return <TheaterFastShellInner onHandoffToFullApp={handleHandoff} />;
};
