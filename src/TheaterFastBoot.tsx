/**
 * src/TheaterFastBoot.tsx
 *
 * Ultra-Thin Theoretical-Limit First-Screen Bootloader:
 * 1. Renders the default Douyin Discovery Home (`TheaterHomeFastShell`) immediately from
 *    45 KB compact `FIRST_SCREEN_HOME_STUBS` (~11 KB gzip) + 6 KB gzip `theater-home.css`,
 *    with ZERO static imports of `DouyinMantraTheater`, `sanskritAudioEngine`, `browserOnnxTtsEngine`,
 *    `firstScreenCorpusData` (370 KB), `cloudCorpusService`, `core-sanskrit`, `chanting*`, or `recitation*`.
 * 2. Immediately after First Paint (`requestAnimationFrame` -> idle), silently hydrates the
 *    14,522-entry cloud catalog index AND prefetches `TheaterFullRuntime` in the background so
 *    clicking ANY card transitions to Fullscreen Cinema with near-0ms delay.
 * 3. Deep links (`?dharani=`, `?sutra=`, `?search=`, `?ai=`, `?tab=`) or returning Scriptorium users
 *    boot directly into `lazy(() => import('./App'))`.
 */

import React, {
  Suspense,
  startTransition,
  useCallback,
  useEffect,
  useState,
} from 'react';
import type { ActiveWorkspaceTab, DharaniEntry } from './types/kosaTypes';
import {
  resolveEntryDatabaseId,
  type DatabaseGroupId,
} from './core/databases/databaseCatalog';
import { FIRST_SCREEN_HOME_STUBS } from './data/firstScreenHomeStubs';
import {
  loadBookmarks,
  loadExperienceMode,
  loadTheme,
  saveBookmarks,
  saveExperienceMode,
  saveTheme,
} from './services/storage/lightPrefsStorage';
import {
  TheaterHomeFastShell,
  type FastHomeHandoffRequest,
} from './components/theater/TheaterHomeFastShell';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { lazyWithRetry } from './core/network/chunkLoadRecovery';
import type { AppInitialHandoff } from './App';

const LazyFullApp = lazyWithRetry(() => import('./App'));
const LazyTheaterFullRuntime = lazyWithRetry(() => import('./TheaterFullRuntime'));

export type InitialBootDecision =
  | { target: 'full-app' }
  | { target: 'theater-home'; replaceUrl?: string }
  | { target: 'theater-search'; searchQuery: string; replaceUrl?: string };

export function resolveInitialBootTarget(params: {
  pathname: string;
  search: string;
  hasSsrBootstrap: boolean;
  storedMode: 'theater' | 'scriptorium';
}): InitialBootDecision {
  const { pathname, search, hasSsrBootstrap, storedMode } = params;
  if (hasSsrBootstrap || pathname.startsWith('/dharani/') || pathname.startsWith('/sutra/')) {
    return { target: 'full-app' };
  }
  const p = new URLSearchParams(search || '');
  const tab = (p.get('tab') || '').trim().toLowerCase();
  const hasNonSearchDeepLink =
    p.has('dharani') ||
    p.has('d') ||
    p.has('custom') ||
    p.has('sutra') ||
    p.has('ai') ||
    p.has('db') ||
    p.has('merit') ||
    Boolean(tab && tab !== 'canon-reader' && tab !== 'reader' && tab !== 'dharani');
  const rawSearch = (p.get('search') || p.get('q') || '').trim().slice(0, 200);
  const modeParam = (p.get('mode') || '').trim().toLowerCase();

  if (modeParam === 'theater') {
    if (hasNonSearchDeepLink) return { target: 'full-app' };
    if (rawSearch) {
      return {
        target: 'theater-search',
        searchQuery: rawSearch,
        replaceUrl: `/?search=${encodeURIComponent(rawSearch)}`,
      };
    }
    return { target: 'theater-home', replaceUrl: '/' };
  }

  if (modeParam === 'scriptorium' || hasNonSearchDeepLink) {
    return { target: 'full-app' };
  }

  if (rawSearch) {
    return storedMode === 'theater'
      ? { target: 'theater-search', searchQuery: rawSearch }
      : { target: 'full-app' };
  }

  return storedMode === 'theater' ? { target: 'theater-home' } : { target: 'full-app' };
}

function evaluateBrowserBootTarget(): InitialBootDecision {
  if (typeof window === 'undefined') return { target: 'full-app' };
  const hasSsrBootstrap =
    typeof document !== 'undefined' && Boolean(document.getElementById('sdk-ssr-bootstrap'));
  const pathname = window.location.pathname || '/';
  const search = window.location.search || '';
  const p = new URLSearchParams(search);
  const modeParam = (p.get('mode') || '').trim().toLowerCase();
  if (modeParam === 'theater') {
    saveExperienceMode('theater');
  }
  const decision = resolveInitialBootTarget({
    pathname,
    search,
    hasSsrBootstrap,
    storedMode: loadExperienceMode(),
  });
  if ('replaceUrl' in decision && decision.replaceUrl) {
    try {
      window.history.replaceState(null, '', decision.replaceUrl);
    } catch {
      // ignore history error
    }
  }
  return decision;
}

const TheaterFastShellInner: React.FC<{
  initialSearchQuery?: string;
  onHandoffToFullApp: (handoff: AppInitialHandoff) => void;
}> = ({ initialSearchQuery = '', onHandoffToFullApp }) => {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadTheme());
  const [bookmarkedIds, setBookmarkedIds] = useState<Set<string>>(() => loadBookmarks());
  const [entries, setEntries] = useState<DharaniEntry[]>(() => FIRST_SCREEN_HOME_STUBS);
  const [fullTheaterRequest, setFullTheaterRequest] = useState<FastHomeHandoffRequest | null>(() =>
    initialSearchQuery ? { viewMode: 'search', searchQuery: initialSearchQuery } : null
  );

  const activeDatabaseId: DatabaseGroupId | 'all' = entries[0]
    ? resolveEntryDatabaseId(entries[0])
    : 'db1_fangshan';
  const activeEntryId = entries[0]?.id || '';

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.content = theme === 'dark' ? '#080a10' : '#f8f4eb';
    }
    saveTheme(theme);
  }, [theme]);

  // Post-First-Paint Streaming Pipeline (zero contention with FCP / LCP):
  // 1) Immediately on the next animation frame after First Paint, start streaming the
  //    14,522-entry catalog index via the ultra-thin cloudCorpusService + Dedicated Worker
  //    so Discovery Home cards & counts stream in without waiting for window.load + 280ms.
  // 2) Warm `TheaterFullRuntime` during idle time (or immediately on first pointer/key/focus intent)
  //    so clicking ANY card transitions to Fullscreen Cinema with near-0ms delay.
  useEffect(() => {
    if (fullTheaterRequest !== null) return;
    let disposed = false;
    let cloudStarted = false;
    let runtimePrefetched = false;
    let unsubCloud: (() => void) | null = null;
    let rafId: number | null = null;
    let cloudTimer: number | null = null;
    let prefetchTimer: number | null = null;
    let idleId: number | null = null;

    const ric = (
      window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      }
    );

    const startCloudHydration = () => {
      if (disposed || cloudStarted) return;
      cloudStarted = true;
      void import('./services/corpus/cloudCorpusService')
        .then((mod) => {
          if (disposed) return;
          const snap = mod.getCloudCorpusSnapshot();
          if (snap.entries.length > 0) {
            startTransition(() => setEntries(snap.entries));
          }
          unsubCloud = mod.subscribeCloudCorpus((nextEntries) => {
            if (disposed) return;
            startTransition(() => setEntries(nextEntries));
          });
          return mod
            .loadCloudCatalogIndex()
            .then((res) => {
              if (!res.loadedCatalog && !disposed) {
                return mod.loadFullCloudCorpus();
              }
            })
            .catch(() => {
              if (!disposed) return mod.loadFullCloudCorpus();
            });
        })
        .catch(() => {});
    };

    const prefetchFullRuntime = () => {
      if (disposed || runtimePrefetched) return;
      runtimePrefetched = true;
      void import('./TheaterFullRuntime').catch(() => {});
    };

    const onFirstIntent = () => {
      startCloudHydration();
      prefetchFullRuntime();
    };

    const scheduleAfterFirstPaint = () => {
      if (disposed) return;
      cloudTimer = window.setTimeout(() => {
        if (disposed) return;
        startCloudHydration();
        if (typeof ric.requestIdleCallback === 'function') {
          idleId = ric.requestIdleCallback(prefetchFullRuntime, { timeout: 1400 });
        } else {
          prefetchTimer = window.setTimeout(prefetchFullRuntime, 650);
        }
      }, 0);
    };

    window.addEventListener('pointerdown', onFirstIntent, { once: true, passive: true });
    window.addEventListener('keydown', onFirstIntent, { once: true, passive: true });
    window.addEventListener('focusin', onFirstIntent, { once: true, passive: true });

    rafId = window.requestAnimationFrame(scheduleAfterFirstPaint);

    return () => {
      disposed = true;
      window.removeEventListener('pointerdown', onFirstIntent);
      window.removeEventListener('keydown', onFirstIntent);
      window.removeEventListener('focusin', onFirstIntent);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (cloudTimer !== null) window.clearTimeout(cloudTimer);
      if (prefetchTimer !== null) window.clearTimeout(prefetchTimer);
      if (idleId !== null && typeof ric.cancelIdleCallback === 'function') {
        ric.cancelIdleCallback(idleId);
      }
      unsubCloud?.();
    };
  }, [fullTheaterRequest]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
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

  const handleSwitchToScriptorium = useCallback(
    (targetTab?: ActiveWorkspaceTab) => {
      saveExperienceMode('scriptorium');
      onHandoffToFullApp({
        experienceMode: 'scriptorium',
        activeTab: targetTab || 'canon-reader',
        selectedEntryId: activeEntryId,
        activeDatabaseId,
      });
    },
    [activeEntryId, activeDatabaseId, onHandoffToFullApp]
  );

  const handleHandoffToFullTheater = useCallback((req: FastHomeHandoffRequest) => {
    setFullTheaterRequest(req);
  }, []);

  if (fullTheaterRequest !== null) {
    const isSearchHandoff = fullTheaterRequest.viewMode === 'search';
    return (
      <Suspense
        fallback={
          isSearchHandoff ? (
            <div
              className="theater-root is-view-home"
              data-theme-mode={theme}
              style={{
                minHeight: '100dvh',
                background: theme === 'dark' ? '#080a10' : '#f8f4eb',
                color: theme === 'dark' ? '#f2e9d8' : '#2a2118',
                fontFamily: 'var(--font-zh-sans)',
                padding: '1.25rem 1.5rem',
              }}
            >
              <div
                style={{
                  maxWidth: 1120,
                  margin: '0 auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '1rem',
                }}
                role="status"
                aria-live="polite"
              >
                <div
                  style={{
                    height: 3,
                    borderRadius: 999,
                    background: theme === 'dark' ? 'rgba(218,170,84,0.22)' : 'rgba(154,68,24,0.16)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: '38%',
                      height: '100%',
                      borderRadius: 999,
                      background: theme === 'dark' ? '#e3b55a' : '#a83c24',
                    }}
                  />
                </div>
                <div style={{ fontSize: '0.9rem', opacity: 0.82 }}>
                  正在流式检索「{fullTheaterRequest.searchQuery || '全库经典'}」…
                </div>
              </div>
            </div>
          ) : (
            <div
              className="theater-root is-view-fullscreen"
              data-theme-mode={theme}
              style={{
                minHeight: '100dvh',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: theme === 'dark' ? '#080a10' : '#f8f4eb',
                color: theme === 'dark' ? '#f2e9d8' : '#2a2118',
                fontFamily: 'var(--font-zh-sans)',
                fontSize: '0.92rem',
              }}
            >
              正在进入沉浸式梵音剧场…
            </div>
          )
        }
      >
        <LazyTheaterFullRuntime
          initialRequest={fullTheaterRequest}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          bookmarkedIds={bookmarkedIds}
          onToggleBookmark={handleToggleBookmark}
          onHandoffToFullApp={onHandoffToFullApp}
        />
      </Suspense>
    );
  }

  return (
    <ErrorBoundary
      resetKey="theater-fast-home"
      scopeLabel="梵音精选首页"
      onReset={() => handleSwitchToScriptorium('canon-reader')}
    >
      <TheaterHomeFastShell
        allEntries={entries}
        activeDatabaseId={activeDatabaseId}
        activeEntryId={activeEntryId}
        bookmarkedIds={bookmarkedIds}
        onToggleBookmark={handleToggleBookmark}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onHandoffToFullTheater={handleHandoffToFullTheater}
        onSwitchToScriptorium={handleSwitchToScriptorium}
      />
    </ErrorBoundary>
  );
};

function prefetchDeepLinkStreamsInParallel(): void {
  if (typeof window === 'undefined') return;
  const search = window.location.search || '';
  const pathname = window.location.pathname || '/';
  const p = new URLSearchParams(search);
  let dharaniId = (p.get('dharani') || p.get('d') || '').trim();
  let hasSutraOrSearch =
    p.has('sutra') ||
    p.has('search') ||
    p.has('q') ||
    p.has('merit') ||
    pathname.startsWith('/sutra/');

  if (typeof document !== 'undefined') {
    const el = document.getElementById('sdk-ssr-bootstrap');
    if (el?.textContent) {
      try {
        const boot = JSON.parse(el.textContent) as {
          kind?: string;
          entryId?: string;
          sutraId?: string;
        };
        if (boot.kind === 'dharani' && boot.entryId) {
          dharaniId = boot.entryId;
        } else if (boot.kind === 'sutra' && boot.sutraId) {
          hasSutraOrSearch = true;
        }
      } catch {
        // ignore malformed bootstrap JSON
      }
    }
  }

  if (!dharaniId && !hasSutraOrSearch && !p.has('db') && !p.has('ai') && !pathname.startsWith('/dharani/')) {
    return;
  }

  if (dharaniId || hasSutraOrSearch || p.has('db') || p.has('ai') || pathname.startsWith('/dharani/')) {
    void import('./services/corpus/cloudCorpusService')
      .then((mod) =>
        mod.loadCloudCatalogIndex().then(() => {
          if (dharaniId && !dharaniId.startsWith('canon-scripture-')) {
            return mod.ensureEntryHydrated(dharaniId);
          }
          return null;
        })
      )
      .catch(() => {});
  }
  if (hasSutraOrSearch) {
    void import('./services/canon/canonCatalogSearchService')
      .then((mod) => mod.loadCanonCatalog())
      .catch(() => {});
  }
}

export const ClientBootstrap: React.FC = () => {
  const [bootDecision] = useState<InitialBootDecision>(() => {
    const decision = evaluateBrowserBootTarget();
    if (decision.target === 'full-app' || decision.target === 'theater-search') {
      prefetchDeepLinkStreamsInParallel();
    }
    return decision;
  });
  const [fullAppHandoff, setFullAppHandoff] = useState<AppInitialHandoff | null>(() =>
    bootDecision.target === 'full-app' ? {} : null
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (fullAppHandoff === null) {
      (window as unknown as { __SDK_REVEAL_SPA__?: () => void }).__SDK_REVEAL_SPA__?.();
    }
  }, [fullAppHandoff]);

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
            正在流式加载典籍内容…
          </div>
        }
      >
        <LazyFullApp initialHandoff={fullAppHandoff} />
      </Suspense>
    );
  }

  return (
    <TheaterFastShellInner
      initialSearchQuery={bootDecision.target === 'theater-search' ? bootDecision.searchQuery : ''}
      onHandoffToFullApp={handleHandoff}
    />
  );
};
