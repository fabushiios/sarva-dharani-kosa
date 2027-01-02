/**
 * src/TheaterFullRuntime.tsx
 *
 * Lazily-loaded Full Douyin Mantra Theater Runtime:
 * Houses `DouyinMantraTheater`, 48kHz `sanskritAudioEngine`, `usePlaybackCoarseMeta`,
 * full `firstScreenCorpusData`, `DharaniShareModal`, and SPA URL/SEO sync.
 * Preloaded silently in idle time right after First Paint so clicking any Discovery
 * Home card transitions into Fullscreen Cinema with near-0ms delay!
 */

import React, {
  Suspense,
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
  loadScriptConfig,
  saveExperienceMode,
  saveScriptConfig,
} from './services/storage/storageService';
import { usePlaybackCoarseMeta } from './components/audio/usePlaybackSelector';
import {
  DouyinMantraTheater,
  type TheaterStageState,
  type TheaterSyncSignal,
} from './components/theater/DouyinMantraTheater';
import type { FastHomeHandoffRequest } from './components/theater/TheaterHomeFastShell';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { lazyWithRetry } from './core/network/chunkLoadRecovery';
import { parseShareDeepLinkFromSearch } from './core/share/shareUrlCodec';
import { parseSpaLocation } from './core/seo/spaDeepLink';
import { buildSpaRelativeUrl, commitSpaUrl } from './core/seo/spaUrlSync';
import { useSeoHead } from './core/seo/useSeoHead';
import type { SearchSuggestionItem } from './core/search/searchEngine';
import type { AppInitialHandoff } from './App';

const DharaniShareModal = lazyWithRetry(() =>
  import('./components/share/DharaniShareModal').then((m) => ({
    default: m.DharaniShareModal,
  }))
);

export interface TheaterFullRuntimeProps {
  initialRequest: FastHomeHandoffRequest;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  bookmarkedIds: Set<string>;
  onToggleBookmark: (id: string) => void;
  onHandoffToFullApp: (handoff: AppInitialHandoff) => void;
}

const TheaterFullRuntime: React.FC<TheaterFullRuntimeProps> = ({
  initialRequest,
  theme,
  onToggleTheme,
  bookmarkedIds,
  onToggleBookmark,
  onHandoffToFullApp,
}) => {
  const [scriptConfig, setScriptConfig] = useState<ScriptVisibilityConfig>(() =>
    loadScriptConfig()
  );
  const [activeDatabaseId, setActiveDatabaseId] = useState<DatabaseGroupId | 'all'>(() =>
    initialRequest.entry
      ? resolveEntryDatabaseId(initialRequest.entry)
      : FIRST_SCREEN_CORPUS[0]
        ? resolveEntryDatabaseId(FIRST_SCREEN_CORPUS[0])
        : 'db1_fangshan'
  );
  const [selectedEntryId, setSelectedEntryId] = useState<string>(
    () => initialRequest.entry?.id || FIRST_SCREEN_CORPUS[0]?.id || ''
  );
  const [hasExplicitSelection, setHasExplicitSelection] = useState<boolean>(
    Boolean(initialRequest.entry?.id)
  );
  const [theaterStageState, setTheaterStageState] = useState<TheaterStageState>({
    viewMode: initialRequest.viewMode,
    entry: initialRequest.entry || null,
    searchQuery: initialRequest.searchQuery || '',
  });
  const [theaterSyncSignal, setTheaterSyncSignal] = useState<TheaterSyncSignal | null>(null);
  const theaterSyncNonceRef = useRef<number>(0);
  const prevViewModeRef = useRef<TheaterStageState['viewMode']>(initialRequest.viewMode);
  const isPopstateSyncRef = useRef<boolean>(false);
  const [cloudCorpusEntries, setCloudCorpusEntries] = useState<DharaniEntry[]>(
    () => getCloudCorpusSnapshot().entries
  );
  const [corpusCatalogSettled, setCorpusCatalogSettled] = useState<boolean>(
    () => getCloudCorpusSnapshot().entries.length >= 200
  );
  const [shareModalTarget, setShareModalTarget] = useState<{
    entry: DharaniEntry;
    initialVerseIndex: number | null;
  } | null>(null);

  const emptyCanonCatalog = useMemo<CanonCatalogItem[]>(() => [], []);

  useEffect(() => {
    const unsub = subscribeCloudCorpus((entries, status) => {
      startTransition(() => {
        setCloudCorpusEntries(entries);
        if (status.phase === 'ready' || entries.length >= 200) {
          setCorpusCatalogSettled(true);
        }
      });
      if (status.phase === 'ready' && entries.length >= 200) {
        void import('./core/search/searchEngine')
          .then((m) => m.scheduleIdleSearchIndexWarmup(entries, 1200))
          .catch(() => {});
      }
    });
    void loadCloudCatalogIndex()
      .then((res) => {
        if (!res.loadedCatalog) {
          return loadFullCloudCorpus();
        }
        const snap = getCloudCorpusSnapshot().entries;
        if (snap.length >= 200) {
          void import('./core/search/searchEngine')
            .then((m) => m.scheduleIdleSearchIndexWarmup(snap, 1200))
            .catch(() => {});
        }
      })
      .catch(() => loadFullCloudCorpus())
      .finally(() => {
        startTransition(() => setCorpusCatalogSettled(true));
      });
    return unsub;
  }, []);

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
    return (
      entryByIdMap.get(selectedEntryId) ||
      (initialRequest.entry && initialRequest.entry.id === selectedEntryId
        ? initialRequest.entry
        : undefined) ||
      allEntries[0]
    );
  }, [entryByIdMap, selectedEntryId, initialRequest.entry, allEntries]);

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
      const spaDl = parseSpaLocation(window.location.pathname || '/', search);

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

      const targetDharaniId = shareDl?.entryId || spaDl?.dharaniId || spaDl?.dharaniSlugOrId || '';
      if (targetDharaniId) {
        const found = entryByIdMap.get(targetDharaniId);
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

  const handleScriptConfigChange = useCallback((updated: ScriptVisibilityConfig) => {
    setScriptConfig(updated);
    saveScriptConfig(updated);
  }, []);

  const handleSelectDatabaseId = useCallback(
    (nextDb: DatabaseGroupId | 'all') => {
      sanskritAudioEngine.stop();
      setActiveDatabaseId(nextDb);
      if (nextDb === 'cbeta_canon') {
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
        resetKey={`theater-full:${activeEntry.id}`}
        scopeLabel="梵音沉浸式刷咒剧场"
        onReset={() => handleSwitchToScriptorium('canon-reader')}
      >
        <DouyinMantraTheater
          activeEntry={activeEntry}
          allEntries={allEntries}
          canonCatalog={emptyCanonCatalog}
          isLoadingCorpusCatalog={!corpusCatalogSettled && allEntries.length < 200}
          dbCounts={dbCounts}
          activeDatabaseId={activeDatabaseId}
          onSelectDatabaseId={handleSelectDatabaseId}
          onSelectEntry={handleSelectEntry}
          bookmarkedIds={bookmarkedIds}
          onToggleBookmark={onToggleBookmark}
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
          onToggleTheme={onToggleTheme}
          initialViewMode={initialRequest.viewMode}
          initialSearchQuery={initialRequest.searchQuery || ''}
          initialCategory={initialRequest.category || 'all'}
          initialSmartTagId={initialRequest.smartTagId ?? null}
          initialFeedIds={initialRequest.feedIds ?? null}
          initialChantingMode={Boolean(initialRequest.chantingMode)}
          initialRecitationMode={Boolean(initialRequest.recitationMode)}
          initialStageMediaViewMode={initialRequest.preferFolioStage ? 'folios' : 'auto'}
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

export default TheaterFullRuntime;
