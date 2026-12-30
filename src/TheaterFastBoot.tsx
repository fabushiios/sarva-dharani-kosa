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
  lazy,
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
import type { AppInitialHandoff } from './App';

const LazyFullApp = lazy(() => import('./App'));
const LazyTheaterFullRuntime = lazy(() => import('./TheaterFullRuntime'));

function shouldBootDirectlyInFullApp(): boolean {
  if (typeof window === 'undefined') return true;
  const search = window.location.search || '';
  if (search.length > 1) {
    const p = new URLSearchParams(search);
    if (
      p.has('dharani') ||
      p.has('d') ||
      p.has('custom') ||
      p.has('sutra') ||
      p.has('search') ||
      p.has('q') ||
      p.has('ai') ||
      p.has('db') ||
      p.has('merit')
    ) {
      return true;
    }
    const tab = (p.get('tab') || '').trim().toLowerCase();
    if (tab && tab !== 'canon-reader' && tab !== 'reader' && tab !== 'dharani') {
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
  const [entries, setEntries] = useState<DharaniEntry[]>(() => FIRST_SCREEN_HOME_STUBS);
  const [fullTheaterRequest, setFullTheaterRequest] = useState<FastHomeHandoffRequest | null>(null);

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

  // Post-Load Background Pipeline (zero contention with FCP / LCP / TTI):
  // 1) Never fetch heavy background chunks (cloudCorpusService 492 KB, TheaterFullRuntime 777 KB)
  //    before `window.load` completes, keeping initial cold-load transfer strictly at ~185 KB total.
  // 2) After `window.load` + idle — OR immediately upon first user pointer/touch/focus intent —
  //    silently hydrate the 14,522-entry cloud catalog index and warm `TheaterFullRuntime` so
  //    clicking ANY card transitions to Fullscreen Cinema instantaneously.
  useEffect(() => {
    if (fullTheaterRequest !== null) return;
    let disposed = false;
    let cloudStarted = false;
    let runtimePrefetched = false;
    let unsubCloud: (() => void) | null = null;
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

    const schedulePostLoad = () => {
      if (disposed) return;
      cloudTimer = window.setTimeout(() => {
        if (disposed) return;
        startCloudHydration();
        if (typeof ric.requestIdleCallback === 'function') {
          idleId = ric.requestIdleCallback(prefetchFullRuntime, { timeout: 2200 });
        } else {
          prefetchTimer = window.setTimeout(prefetchFullRuntime, 1100);
        }
      }, 280);
    };

    window.addEventListener('pointerdown', onFirstIntent, { once: true, passive: true });
    window.addEventListener('keydown', onFirstIntent, { once: true, passive: true });
    window.addEventListener('focusin', onFirstIntent, { once: true, passive: true });

    if (document.readyState === 'complete') {
      schedulePostLoad();
    } else {
      window.addEventListener('load', schedulePostLoad, { once: true });
    }

    return () => {
      disposed = true;
      window.removeEventListener('load', schedulePostLoad);
      window.removeEventListener('pointerdown', onFirstIntent);
      window.removeEventListener('keydown', onFirstIntent);
      window.removeEventListener('focusin', onFirstIntent);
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
