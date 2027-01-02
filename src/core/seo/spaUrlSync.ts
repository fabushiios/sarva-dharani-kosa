/**
 * src/core/seo/spaUrlSync.ts
 *
 * SSR-safe URL synchronization helper for the interactive SPA (`App.tsx`, `TheaterFastBoot.tsx`,
 * and `DouyinMantraTheater.tsx`).
 *
 * Why query parameters anchored at `/` instead of mutating `window.location.pathname`?
 * - Clean paths (`/dharani/:slug`, `/sutra/:id`, `/topic/:slug`, etc.) serve dedicated
 *   static/Edge-SSR scholarly HTML documents for search engines, AI crawlers, and zero-JS readers.
 * - Keeping the interactive app at `/` with `/?dharani=<id>`, `/?sutra=<cbetaId>`, `/?search=<q>`,
 *   and `/?tab=<alias>` guarantees:
 *     1. Refreshing (F5) immediately restores the exact interactive scripture/mantra/search/tab
 *        directly from CDN-cached `index.html` (0 Worker invocations, zero flash to home).
 *     2. Zero cloaking risk (SSR routes always return SSR HTML; `/` always returns the SPA).
 *     3. 100% parity with existing SSR CTA deep links and QR share URLs (`shareUrlCodec.ts`).
 *     4. Canonical tags in `useSeoHead.ts` consolidate `/?dharani=` and `/?sutra=` to clean
 *        `/dharani/:slug` and `/sutra/:id` URLs, while `/?search=` emits `noindex, follow`.
 */

import type { ActiveWorkspaceTab } from '../../types/kosaTypes';
import type { DatabaseGroupId } from '../databases/databaseCatalog';

export const TAB_TO_URL_ALIAS: Record<ActiveWorkspaceTab, string> = {
  'canon-reader': '',
  'buddhist-ai': 'ai',
  'canon-library': 'canon',
  hub: 'databases',
  'taisho-explorer': 'mikkyo',
  'phonetics-academy': 'phonetics',
  'custom-compiler': 'compiler',
  interlinear: 'interlinear',
  concordance: 'concordance',
  cudl: 'cudl',
};

const QR_PRESERVED_PARAMS = ['listen', 'v', 'single', 'voice', 'mode', 'ci', 'ct', 'cd'] as const;

export interface SpaUrlState {
  activeTab?: ActiveWorkspaceTab;
  entryId?: string | null;
  isExplicitEntry?: boolean;
  searchQuery?: string;
  isSearchView?: boolean;
  dbId?: DatabaseGroupId | 'all';
  meritTag?: string;
  canonicalSlugMap?: Record<string, string>;
  isLocalCustomEntry?: boolean;
}

/**
 * Pure, SSR-safe builder returning a canonical relative URL:
 * - Clean canonical paths `/dharani/<slugOrId>` and `/sutra/<cbetaId>` for standard scripture entries
 * - Query URLs `/?dharani=<id>&...` preserved for local user drafts and active QR share modifiers
 * - Query URLs `/?search=...` and `/?tab=...` for search views and secondary workspace tabs
 */
export function buildSpaRelativeUrl(state: SpaUrlState, currentSearch = ''): string {
  const {
    activeTab = 'canon-reader',
    entryId = null,
    isExplicitEntry = false,
    searchQuery = '',
    isSearchView = false,
    dbId,
    meritTag,
    canonicalSlugMap,
    isLocalCustomEntry = false,
  } = state;

  const params = new URLSearchParams();
  const trimmedSearch = searchQuery.trim();

  if (isSearchView && trimmedSearch) {
    params.set('search', trimmedSearch.slice(0, 200));
  } else if (activeTab === 'hub') {
    params.set('tab', TAB_TO_URL_ALIAS.hub);
    if (dbId && dbId !== 'all') {
      params.set('db', dbId);
    }
  } else if (activeTab && activeTab !== 'canon-reader') {
    const alias = TAB_TO_URL_ALIAS[activeTab];
    if (alias) {
      params.set('tab', alias);
    }
    if (activeTab === 'canon-library' && meritTag && meritTag.trim()) {
      params.set('merit', meritTag.trim().slice(0, 64));
    }
  } else if (isExplicitEntry && entryId) {
    if (entryId.startsWith('canon-scripture-')) {
      const cbetaId = entryId.slice('canon-scripture-'.length).trim();
      if (cbetaId) {
        return `/sutra/${encodeURIComponent(cbetaId)}`;
      }
    } else {
      const prev = currentSearch
        ? new URLSearchParams(
            currentSearch.startsWith('?') ? currentSearch : `?${currentSearch}`
          )
        : null;
      const preservedModifiers: Array<[string, string]> = [];
      if (prev && prev.get('dharani') === entryId) {
        for (const key of QR_PRESERVED_PARAMS) {
          const val = prev.get(key);
          if (val !== null && val !== '') {
            preservedModifiers.push([key, val]);
          }
        }
      }
      if (isLocalCustomEntry || preservedModifiers.length > 0) {
        params.set('dharani', entryId);
        for (const [key, val] of preservedModifiers) {
          params.set(key, val);
        }
      } else {
        const segment = canonicalSlugMap?.[entryId] || entryId;
        return `/dharani/${encodeURIComponent(segment)}`;
      }
    }
  }

  const qs = params.toString();
  return qs ? `/?${qs}` : '/';
}

/**
 * Safely writes `nextRelativeUrl` into browser history without creating duplicate entries.
 * Safe no-op in Node SSR and non-HTTP(S) contexts.
 */
export function commitSpaUrl(
  nextRelativeUrl: string,
  mode: 'push' | 'replace' = 'push'
): boolean {
  if (typeof window === 'undefined' || !window.history || !window.location) {
    return false;
  }
  const proto = window.location.protocol;
  if (proto !== 'http:' && proto !== 'https:') {
    return false;
  }
  const current = `${window.location.pathname || '/'}${window.location.search || ''}`;
  if (current === nextRelativeUrl) {
    return false;
  }
  try {
    if (mode === 'replace') {
      window.history.replaceState(null, '', nextRelativeUrl);
    } else {
      window.history.pushState(null, '', nextRelativeUrl);
    }
    return true;
  } catch {
    return false;
  }
}
