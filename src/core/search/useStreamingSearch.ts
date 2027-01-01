/**
 * src/core/search/useStreamingSearch.ts
 *
 * Shared React hook powering true streaming search across both Douyin Theater Search
 * (`TheaterSearchResultsView`) and Classic Scriptorium Search (`CbetaSearchResultsView`).
 *
 * Architecture:
 * - SSR (`typeof window === 'undefined'`): Runs synchronous `searchAllByDatabase` &
 *   `resolveSmartTagRecallForQuery` so SSR HTML & deterministic unit tests get full results immediately.
 * - Browser:
 *   1. Launches `streamSearchAllByDatabase` in <=10ms frame-budgeted slices -> Wave 1 flagship
 *      hits paint in <16ms, remaining 32 databases + CBETA catalog stream smoothly at 60fps.
 *   2. Launches `searchCanonFullText` in parallel with 0ms delay & `onPartialHits` streaming.
 *   3. Launches time-sliced `resolveSmartTagRecallForQueryAsync` right after Wave 1 paints so
 *      smart-tag aggregation never blocks frame #1.
 *   4. Preserves visible results during same-query corpus/canon upgrades (0 flicker / 0 empty flash)
 *      and cancels stale streams immediately via `AbortController` when the query changes.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DharaniEntry } from '../../types/kosaTypes';
import type { CanonCatalogItem } from '../canon/canonLibraryTypes';
import { DATABASE_CATALOG_LIST } from '../databases/databaseCatalog';
import {
  getTaishoSearchIndexVersion,
  hasLoadedTaishoSearchIndex,
  searchAllByDatabase,
  streamSearchAllByDatabase,
  subscribeTaishoSearchIndex,
  type DatabaseGroupedSearchResult,
  type StreamingSearchProgress,
} from './searchEngine';
import {
  searchCanonFullText,
  type CanonFullTextHit,
} from '../../services/canon/canonCatalogSearchService';
import {
  resolveSmartTagRecallForQuery,
  resolveSmartTagRecallForQueryAsync,
  type SmartTagSearchRecallResult,
} from '../theater/theaterSmartFacets';

export interface UseStreamingSearchParams {
  query: string;
  allEntries: DharaniEntry[];
  canonCatalog: CanonCatalogItem[];
  limitPerDb?: number;
  enableSmartTagRecall?: boolean;
  enableCanonBodySearch?: boolean;
  isLoadingCanonCatalog?: boolean;
  isLoadingCorpusCatalog?: boolean;
}

export interface UseStreamingSearchResult {
  baseGrouped: DatabaseGroupedSearchResult;
  sutraBodyHits: CanonFullTextHit[];
  smartTagRecall: SmartTagSearchRecallResult;
  progress: StreamingSearchProgress;
  isStreamingCore: boolean;
  isLoadingBodyHits: boolean;
  isLoadingSmartTags: boolean;
  isStreamingAny: boolean;
  progressPercent: number;
  statusLabelZh: string;
}

const EMPTY_GROUPED: DatabaseGroupedSearchResult = {
  allHits: [],
  byDatabase: new Map(),
  databaseCounts: [],
  totalCount: 0,
  mode: 'literal',
};

const EMPTY_SMART_TAG: SmartTagSearchRecallResult = {
  matchedTag: null,
  entries: [],
  canonItems: [],
};

const TOTAL_DBS = DATABASE_CATALOG_LIST.length;

function createDoneProgress(totalEntries: number, totalCanon: number, matchedDbs: number): StreamingSearchProgress {
  return {
    phase: 'done',
    scannedEntries: totalEntries,
    totalEntries,
    scannedCanon: totalCanon,
    totalCanon,
    matchedDbs,
    totalDbs: TOTAL_DBS,
    isComplete: true,
  };
}

function createInitialProgress(totalEntries: number, totalCanon: number): StreamingSearchProgress {
  return {
    phase: 'instant',
    scannedEntries: 0,
    totalEntries,
    scannedCanon: 0,
    totalCanon,
    matchedDbs: 0,
    totalDbs: TOTAL_DBS,
    isComplete: false,
  };
}

export function computeStreamingProgressPercent(params: {
  progress: StreamingSearchProgress;
  isStreamingCore: boolean;
  isLoadingCanonCatalog: boolean;
  isLoadingCorpusCatalog: boolean;
  isLoadingBodyHits: boolean;
  isLoadingSmartTags: boolean;
}): number {
  const {
    progress,
    isStreamingCore,
    isLoadingCanonCatalog,
    isLoadingCorpusCatalog,
    isLoadingBodyHits,
    isLoadingSmartTags,
  } = params;

  if (
    !isStreamingCore &&
    !isLoadingCanonCatalog &&
    !isLoadingCorpusCatalog &&
    !isLoadingBodyHits &&
    !isLoadingSmartTags
  ) {
    return 100;
  }

  let pct = 12;
  const entryRatio =
    progress.totalEntries > 0
      ? Math.min(1, progress.scannedEntries / progress.totalEntries)
      : isLoadingCorpusCatalog
        ? 0.2
        : 1;
  const canonRatio =
    progress.totalCanon > 0
      ? Math.min(1, progress.scannedCanon / progress.totalCanon)
      : isLoadingCanonCatalog
        ? 0.15
        : 1;

  if (isStreamingCore) {
    pct = Math.round(12 + entryRatio * 48 + canonRatio * 18);
  } else {
    pct = 78;
    if (!isLoadingCorpusCatalog) pct += 6;
    if (!isLoadingCanonCatalog) pct += 6;
    if (!isLoadingSmartTags) pct += 5;
    if (!isLoadingBodyHits) pct += 5;
  }

  return Math.max(8, Math.min(96, pct));
}

export function buildStreamingStatusLabel(params: {
  progress: StreamingSearchProgress;
  isStreamingCore: boolean;
  isLoadingCanonCatalog: boolean;
  isLoadingCorpusCatalog: boolean;
  isLoadingBodyHits: boolean;
  isLoadingSmartTags: boolean;
}): string {
  const {
    progress,
    isStreamingCore,
    isLoadingCanonCatalog,
    isLoadingCorpusCatalog,
    isLoadingBodyHits,
    isLoadingSmartTags,
  } = params;

  if (isStreamingCore) {
    if (progress.phase === 'scanning-verses') {
      return '正在深度检索咒文正文…';
    }
    if (progress.phase === 'scanning-canon') {
      return '正在流式检索 CBETA 大藏经…';
    }
    if (progress.scannedEntries > 0 && progress.totalEntries > 0) {
      const pct = Math.min(99, Math.round((progress.scannedEntries / progress.totalEntries) * 100));
      return `正在流式检索全库 32 大佛典（${pct}%）…`;
    }
    return '正在流式检索全库 32 大权威佛典…';
  }
  if (isLoadingCorpusCatalog) {
    return '正在加载全库 32 大佛典目录…';
  }
  if (isLoadingCanonCatalog) {
    return '正在加载 CBETA 大藏经目录…';
  }
  if (isLoadingSmartTags) {
    return '正在聚合经典智能标签…';
  }
  if (isLoadingBodyHits) {
    return '正在检索大藏经正文…';
  }
  return '';
}

export function useStreamingSearch(params: UseStreamingSearchParams): UseStreamingSearchResult {
  const {
    query,
    allEntries,
    canonCatalog,
    limitPerDb = 250,
    enableSmartTagRecall = false,
    enableCanonBodySearch = true,
    isLoadingCanonCatalog = false,
    isLoadingCorpusCatalog = false,
  } = params;

  const trimmedQuery = query.trim();
  const isBrowser = typeof window !== 'undefined';

  // Deterministic synchronous evaluation for SSR & Node unit tests
  const ssrGrouped = useMemo<DatabaseGroupedSearchResult | null>(() => {
    if (isBrowser) return null;
    return searchAllByDatabase(allEntries, canonCatalog, trimmedQuery, limitPerDb);
  }, [isBrowser, allEntries, canonCatalog, trimmedQuery, limitPerDb]);

  const ssrSmartTag = useMemo<SmartTagSearchRecallResult | null>(() => {
    if (isBrowser || !enableSmartTagRecall) return null;
    return resolveSmartTagRecallForQuery({
      query: trimmedQuery,
      allEntries,
      canonCatalog,
    });
  }, [isBrowser, enableSmartTagRecall, trimmedQuery, allEntries, canonCatalog]);

  const [streamState, setStreamState] = useState<{
    queryKey: string;
    grouped: DatabaseGroupedSearchResult;
    progress: StreamingSearchProgress;
    isStreamingCore: boolean;
  }>(() => ({
    queryKey: trimmedQuery,
    grouped: EMPTY_GROUPED,
    progress: trimmedQuery
      ? createInitialProgress(allEntries.length, canonCatalog.length)
      : createDoneProgress(allEntries.length, canonCatalog.length, 0),
    isStreamingCore: Boolean(trimmedQuery),
  }));

  const [bodyState, setBodyState] = useState<{
    queryKey: string;
    hits: CanonFullTextHit[];
    loading: boolean;
  }>(() => ({
    queryKey: trimmedQuery,
    hits: [],
    loading: false,
  }));

  const [smartTagState, setSmartTagState] = useState<{
    queryKey: string;
    recall: SmartTagSearchRecallResult;
    loading: boolean;
  }>(() => ({
    queryKey: trimmedQuery,
    recall: EMPTY_SMART_TAG,
    loading: false,
  }));

  const lastQueryRef = useRef<string>(trimmedQuery);
  const [taishoIndexVersion, setTaishoIndexVersion] = useState<number>(() =>
    getTaishoSearchIndexVersion()
  );
  const [isLoadingTaishoIndex, setIsLoadingTaishoIndex] = useState<boolean>(false);

  // Subscribe to Taishō Mikkyō index hydration so cold deep-link searches (e.g. /?search=有情决定成佛真言)
  // automatically refresh with embedded-mantra hits as soon as `shard-taisho-index.json.gz` lands!
  useEffect(() => {
    if (!isBrowser) return;
    setTaishoIndexVersion(getTaishoSearchIndexVersion());
    return subscribeTaishoSearchIndex(() => {
      setTaishoIndexVersion(getTaishoSearchIndexVersion());
      setIsLoadingTaishoIndex(false);
    });
  }, [isBrowser]);

  useEffect(() => {
    if (!isBrowser || trimmedQuery.length < 2 || hasLoadedTaishoSearchIndex()) {
      setIsLoadingTaishoIndex(false);
      return;
    }
    let alive = true;
    setIsLoadingTaishoIndex(true);
    void import('../../services/corpus/cloudCorpusService')
      .then((m) => m.loadTaishoIndexShard())
      .catch(() => [])
      .finally(() => {
        if (alive) {
          setIsLoadingTaishoIndex(false);
          setTaishoIndexVersion(getTaishoSearchIndexVersion());
        }
      });
    return () => {
      alive = false;
    };
  }, [isBrowser, trimmedQuery, taishoIndexVersion]);

  // 1. Core streaming search across all 32 databases + CBETA catalog + Taishō Mikkyō embedded mantras
  useEffect(() => {
    if (!isBrowser) return;

    const queryChanged = lastQueryRef.current !== trimmedQuery;
    lastQueryRef.current = trimmedQuery;

    if (!trimmedQuery) {
      setStreamState({
        queryKey: '',
        grouped: EMPTY_GROUPED,
        progress: createDoneProgress(allEntries.length, canonCatalog.length, 0),
        isStreamingCore: false,
      });
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;

    // On a brand-new query, reset stale hits immediately; on same-query corpus/canon hydration,
    // preserve existing hits smoothly while the refreshed stream computes in background slices!
    setStreamState((prev) => ({
      queryKey: trimmedQuery,
      grouped: queryChanged || prev.queryKey !== trimmedQuery ? EMPTY_GROUPED : prev.grouped,
      progress: createInitialProgress(allEntries.length, canonCatalog.length),
      isStreamingCore: true,
    }));

    void streamSearchAllByDatabase(allEntries, canonCatalog, trimmedQuery, {
      limitPerDb,
      signal,
      sliceBudgetMs: 10,
      emitIntervalMs: 55,
      onUpdate: (nextGrouped, nextProgress) => {
        if (signal.aborted) return;
        setStreamState((prev) => {
          // During same-query re-stream (e.g. corpus upgraded), avoid momentarily shrinking
          // visible hits before the new pass catches up unless this is the final completion snapshot.
          if (
            !queryChanged &&
            prev.queryKey === trimmedQuery &&
            !nextProgress.isComplete &&
            nextGrouped.allHits.length < prev.grouped.allHits.length
          ) {
            return {
              ...prev,
              progress: nextProgress,
              isStreamingCore: !nextProgress.isComplete,
            };
          }
          return {
            queryKey: trimmedQuery,
            grouped: nextGrouped,
            progress: nextProgress,
            isStreamingCore: !nextProgress.isComplete,
          };
        });
      },
    }).catch(() => {
      if (!signal.aborted) {
        setStreamState((prev) => ({
          ...prev,
          isStreamingCore: false,
          progress: { ...prev.progress, phase: 'done', isComplete: true },
        }));
      }
    });

    return () => {
      controller.abort();
    };
  }, [isBrowser, trimmedQuery, allEntries, canonCatalog, limitPerDb, taishoIndexVersion]);

  // 2. Parallel 0ms CBETA full-text body search with streaming `onPartialHits`
  useEffect(() => {
    if (!isBrowser || !enableCanonBodySearch) return;
    if (trimmedQuery.length < 2 || canonCatalog.length === 0) {
      setBodyState({ queryKey: trimmedQuery, hits: [], loading: false });
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;

    setBodyState((prev) => ({
      queryKey: trimmedQuery,
      hits: prev.queryKey === trimmedQuery ? prev.hits : [],
      loading: true,
    }));

    void searchCanonFullText(trimmedQuery, canonCatalog, 120, undefined, {
      signal,
      onPartialHits: (partial) => {
        if (!signal.aborted) {
          setBodyState({ queryKey: trimmedQuery, hits: partial, loading: true });
        }
      },
    })
      .then((res) => {
        if (!signal.aborted) {
          setBodyState({ queryKey: trimmedQuery, hits: res, loading: false });
        }
      })
      .catch(() => {
        if (!signal.aborted) {
          setBodyState((prev) => ({
            queryKey: trimmedQuery,
            hits: prev.queryKey === trimmedQuery ? prev.hits : [],
            loading: false,
          }));
        }
      });

    return () => {
      controller.abort();
    };
  }, [isBrowser, enableCanonBodySearch, trimmedQuery, canonCatalog]);

  // 3. Time-sliced non-blocking Smart-Tag recall aggregation (starts right after frame #1 paints)
  useEffect(() => {
    if (!isBrowser || !enableSmartTagRecall) return;
    if (trimmedQuery.length < 2) {
      setSmartTagState({ queryKey: trimmedQuery, recall: EMPTY_SMART_TAG, loading: false });
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;

    setSmartTagState((prev) => ({
      queryKey: trimmedQuery,
      recall: prev.queryKey === trimmedQuery ? prev.recall : EMPTY_SMART_TAG,
      loading: true,
    }));

    // Yield 1 animation frame so Wave-1 search cards ALWAYS paint before smart-tag aggregation starts
    const startTimer = window.setTimeout(() => {
      if (signal.aborted) return;
      void resolveSmartTagRecallForQueryAsync({
        query: trimmedQuery,
        allEntries,
        canonCatalog,
        signal,
      })
        .then((recall) => {
          if (!signal.aborted) {
            setSmartTagState({ queryKey: trimmedQuery, recall, loading: false });
          }
        })
        .catch(() => {
          if (!signal.aborted) {
            setSmartTagState({ queryKey: trimmedQuery, recall: EMPTY_SMART_TAG, loading: false });
          }
        });
    }, 18);

    return () => {
      controller.abort();
      window.clearTimeout(startTimer);
    };
  }, [isBrowser, enableSmartTagRecall, trimmedQuery, allEntries, canonCatalog]);

  if (!isBrowser) {
    const grouped = ssrGrouped ?? EMPTY_GROUPED;
    return {
      baseGrouped: grouped,
      sutraBodyHits: [],
      smartTagRecall: ssrSmartTag ?? EMPTY_SMART_TAG,
      progress: createDoneProgress(allEntries.length, canonCatalog.length, grouped.databaseCounts.length),
      isStreamingCore: false,
      isLoadingBodyHits: false,
      isLoadingSmartTags: false,
      isStreamingAny: false,
      progressPercent: 100,
      statusLabelZh: '',
    };
  }

  const effectiveBaseGrouped =
    streamState.queryKey === trimmedQuery ? streamState.grouped : EMPTY_GROUPED;
  const effectiveBodyHits = bodyState.queryKey === trimmedQuery ? bodyState.hits : [];
  const effectiveSmartTag =
    smartTagState.queryKey === trimmedQuery ? smartTagState.recall : EMPTY_SMART_TAG;
  const isStreamingCore =
    Boolean(trimmedQuery) &&
    (streamState.queryKey !== trimmedQuery || streamState.isStreamingCore || isLoadingTaishoIndex);
  const isLoadingBodyHits = bodyState.queryKey === trimmedQuery && bodyState.loading;
  const isLoadingSmartTags =
    enableSmartTagRecall && smartTagState.queryKey === trimmedQuery && smartTagState.loading;
  const isStreamingAny =
    Boolean(trimmedQuery) &&
    (isStreamingCore ||
      isLoadingCanonCatalog ||
      isLoadingCorpusCatalog ||
      isLoadingBodyHits ||
      isLoadingSmartTags);

  const progress =
    streamState.queryKey === trimmedQuery
      ? streamState.progress
      : createInitialProgress(allEntries.length, canonCatalog.length);

  const progressPercent = computeStreamingProgressPercent({
    progress,
    isStreamingCore,
    isLoadingCanonCatalog,
    isLoadingCorpusCatalog,
    isLoadingBodyHits,
    isLoadingSmartTags,
  });

  const statusLabelZh = buildStreamingStatusLabel({
    progress,
    isStreamingCore,
    isLoadingCanonCatalog,
    isLoadingCorpusCatalog,
    isLoadingBodyHits,
    isLoadingSmartTags,
  });

  return {
    baseGrouped: effectiveBaseGrouped,
    sutraBodyHits: effectiveBodyHits,
    smartTagRecall: effectiveSmartTag,
    progress,
    isStreamingCore,
    isLoadingBodyHits,
    isLoadingSmartTags,
    isStreamingAny,
    progressPercent,
    statusLabelZh,
  };
}
