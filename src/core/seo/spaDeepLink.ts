/**
 * src/core/seo/spaDeepLink.ts
 *
 * SSR-safe parser for inbound query parameters from Edge SSR landing page CTAs,
 * Schema.org WebSite SearchAction, and external deep links into the interactive SPA:
 *   - `/?sutra=<cbetaId>`       -> Open CBETA scripture in reader (`canon-scripture-<id>`)
 *   - `/?search=<query>`        -> Open full cross-database search workspace
 *   - `/?tab=<workspaceTab>`    -> Switch active workspace tab (with friendly aliases)
 *   - `/?db=<databaseGroupId>`  -> Focus left directory on a specific database
 *   - `/?ai=<prompt>`           -> Open MITRA-Qwen3.5 Buddhist AI Q&A with prompt
 *   - `/?merit=<slugOrTag>`     -> Filter/jump to Buddhist merit quotes
 *
 * Existing `/?dharani=<id>&listen=1&v=...` QR share links continue to be handled
 * by `src/core/share/shareUrlCodec.ts` with zero behavioral changes.
 */

import type { ActiveWorkspaceTab } from '../../types/kosaTypes';
import {
  normalizeDatabaseGroupId,
  type DatabaseGroupId,
} from '../databases/databaseCatalog';

export const MERIT_SLUG_TO_TAG_ZH: Record<string, string> = {
  'karma-purification': '消业灭罪',
  'merit-wisdom': '增长福慧',
  'awakening-wisdom': '开智证悟',
  'wish-fulfillment': '满愿成就',
  'protection-warding': '息灾护身',
  'pureland-rebirth': '超度往生',
  'obstacle-removal': '伏魔除障',
  'longevity-healing': '延寿愈病',
};

const VALID_MERIT_TAGS_ZH = new Set<string>(Object.values(MERIT_SLUG_TO_TAG_ZH));

const MERIT_TAG_ZH_TO_SLUG: Record<string, string> = Object.fromEntries(
  Object.entries(MERIT_SLUG_TO_TAG_ZH).map(([slug, tag]) => [tag, slug])
);

const VALID_WORKSPACE_TABS = new Set<ActiveWorkspaceTab>([
  'canon-reader',
  'buddhist-ai',
  'hub',
  'interlinear',
  'concordance',
  'cudl',
  'phonetics-academy',
  'taisho-explorer',
  'canon-library',
  'custom-compiler',
]);

const TAB_ALIASES: Record<string, ActiveWorkspaceTab> = {
  reader: 'canon-reader',
  dharani: 'canon-reader',
  sutra: 'canon-reader',
  ai: 'buddhist-ai',
  qa: 'buddhist-ai',
  databases: 'hub',
  db: 'hub',
  canon: 'canon-library',
  library: 'canon-library',
  phonetics: 'phonetics-academy',
  siddham: 'phonetics-academy',
  taisho: 'taisho-explorer',
  mikkyo: 'taisho-explorer',
  compiler: 'custom-compiler',
};

const SAFE_CBETA_ID_RE = /^[A-Za-z]{1,4}\d+[A-Za-z0-9_.-]{0,36}$/;
const SAFE_DHARANI_SEGMENT_RE = /^[A-Za-z0-9._~-]{1,128}$/;

export interface SsrBootstrapHint {
  kind?: string;
  entryId?: string;
  sutraId?: string;
  canonicalPath?: string;
}

export interface SpaDeepLinkPayload {
  sutraId?: string;
  dharaniId?: string;
  dharaniSlugOrId?: string;
  experienceMode?: 'theater' | 'scriptorium';
  searchQuery?: string;
  tab?: ActiveWorkspaceTab;
  dbId?: DatabaseGroupId | 'all';
  aiPrompt?: string;
  meritTag?: string;
  meritSlug?: string;
}

function normalizeTabParam(raw: string | null): ActiveWorkspaceTab | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return undefined;
  if (VALID_WORKSPACE_TABS.has(cleaned as ActiveWorkspaceTab)) {
    return cleaned as ActiveWorkspaceTab;
  }
  return TAB_ALIASES[cleaned];
}

function normalizeDbParam(raw: string | null): DatabaseGroupId | 'all' | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return undefined;
  if (cleaned === 'all') return 'all';
  if (cleaned === 'cbeta' || cleaned === 'cbeta_canon') return 'cbeta_canon';
  if (
    cleaned === 'gretil' ||
    cleaned === 'gretil_canon' ||
    cleaned === 'gretil_canonical' ||
    cleaned === 'gretil-canonical'
  ) {
    return 'gretil_canon';
  }
  return normalizeDatabaseGroupId(cleaned) ?? undefined;
}

function normalizeSutraParam(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().replace(/^canon-scripture-/i, '');
  if (!trimmed || trimmed.includes('..') || !SAFE_CBETA_ID_RE.test(trimmed)) return undefined;
  return trimmed;
}

function normalizeDharaniSegment(raw: string | null): string | undefined {
  if (!raw) return undefined;
  let decoded = raw.trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    return undefined;
  }
  if (
    !decoded ||
    decoded.includes('..') ||
    decoded.includes('/') ||
    decoded.includes('\\') ||
    !SAFE_DHARANI_SEGMENT_RE.test(decoded)
  ) {
    return undefined;
  }
  return decoded;
}

function normalizeModeParam(raw: string | null): 'theater' | 'scriptorium' | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === 'theater' || cleaned === 'scriptorium') {
    return cleaned;
  }
  return undefined;
}

function normalizeMeritParam(
  raw: string | null
): { meritTag?: string; meritSlug?: string } {
  if (!raw) return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const lower = trimmed.toLowerCase();
  if (MERIT_SLUG_TO_TAG_ZH[lower]) {
    return { meritSlug: lower, meritTag: MERIT_SLUG_TO_TAG_ZH[lower] };
  }
  if (VALID_MERIT_TAGS_ZH.has(trimmed)) {
    return { meritSlug: MERIT_TAG_ZH_TO_SLUG[trimmed], meritTag: trimmed };
  }
  return { meritTag: trimmed.slice(0, 64) };
}

/**
 * Pure, SSR-safe parser for inbound SPA query parameters.
 * Never accesses `window` or `document`.
 */
export function parseSpaDeepLinkFromSearch(search: string): SpaDeepLinkPayload | null {
  if (!search) return null;
  const sp = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);

  const sutraId = normalizeSutraParam(sp.get('sutra'));
  const experienceMode = normalizeModeParam(sp.get('mode'));
  const rawSearch = (sp.get('search') ?? sp.get('q') ?? '').trim();
  const searchQuery = rawSearch ? rawSearch.slice(0, 200) : undefined;
  const tab = normalizeTabParam(sp.get('tab'));
  const dbId = normalizeDbParam(sp.get('db'));
  const rawAi = (sp.get('ai') ?? '').trim();
  const aiPrompt = rawAi ? rawAi.slice(0, 1000) : undefined;
  const { meritTag, meritSlug } = normalizeMeritParam(sp.get('merit'));

  if (!sutraId && !experienceMode && !searchQuery && !tab && !dbId && !aiPrompt && !meritTag) {
    return null;
  }

  return {
    ...(sutraId ? { sutraId } : {}),
    ...(experienceMode ? { experienceMode } : {}),
    ...(searchQuery ? { searchQuery } : {}),
    ...(tab ? { tab } : {}),
    ...(dbId ? { dbId } : {}),
    ...(aiPrompt ? { aiPrompt } : {}),
    ...(meritTag ? { meritTag } : {}),
    ...(meritSlug ? { meritSlug } : {}),
  };
}

/**
 * Pure, SSR-safe location parser uniting `#sdk-ssr-bootstrap` hints, clean canonical pathnames
 * (`/dharani/:slugOrId`, `/sutra/:cbetaId`), and legacy query parameters (`/?...`).
 */
export function parseSpaLocation(
  pathname: string,
  search: string,
  ssrBootstrap?: SsrBootstrapHint | null
): SpaDeepLinkPayload | null {
  const fromSearch = parseSpaDeepLinkFromSearch(search);

  if (ssrBootstrap && typeof ssrBootstrap === 'object') {
    if (ssrBootstrap.kind === 'sutra' && ssrBootstrap.sutraId) {
      const sutraId = normalizeSutraParam(ssrBootstrap.sutraId);
      if (sutraId) {
        return { ...(fromSearch || {}), sutraId };
      }
    }
    if (ssrBootstrap.kind === 'dharani' && ssrBootstrap.entryId) {
      const entryId = normalizeDharaniSegment(ssrBootstrap.entryId);
      if (entryId) {
        return { ...(fromSearch || {}), dharaniId: entryId, dharaniSlugOrId: entryId };
      }
    }
  }

  const cleanPath = String(pathname || '/').replace(/\/+$/, '') || '/';
  const sutraMatch = cleanPath.match(/^\/sutra\/([^/]+)$/);
  if (sutraMatch) {
    const rawSeg = sutraMatch[1].replace(/\.md$/i, '');
    let decodedSeg = rawSeg;
    try {
      decodedSeg = decodeURIComponent(rawSeg);
    } catch {
      decodedSeg = '';
    }
    const sutraId = normalizeSutraParam(decodedSeg);
    if (sutraId) {
      return { ...(fromSearch || {}), sutraId };
    }
  }

  const dharaniMatch = cleanPath.match(/^\/dharani\/([^/]+)$/);
  if (dharaniMatch) {
    const rawSeg = dharaniMatch[1].replace(/\.md$/i, '');
    const slugOrId = normalizeDharaniSegment(rawSeg);
    if (slugOrId && slugOrId !== 'page' && slugOrId !== 'db') {
      return { ...(fromSearch || {}), dharaniSlugOrId: slugOrId };
    }
  }

  return fromSearch;
}
