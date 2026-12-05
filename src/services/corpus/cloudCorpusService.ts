/**
 * src/services/corpus/cloudCorpusService.ts
 *
 * Ultra-fast Cloud-Sharded Corpus Loader & On-Demand Entry Hydrator:
 * 1. Renders `FIRST_SCREEN_CORPUS` synchronously at 0ms (including full 487-verse default entry).
 * 2. Boots all 14,789 entries across 32 databases from a SINGLE compact `catalog-index-v1.json.gz`
 *    request (~1 MiB .gz instead of 29 sequential fetches / 25.12 MiB .gz / 205.68 MiB raw JSON!),
 *    with precomputed smart facets, provenance kinds, preview snippets, and literal search excerpts.
 * 3. Hydrates full verses for any opened entry on demand via `ensureEntryHydrated(entryId)` —
 *    fetching only that entry's single <=1.2 MiB `.json.gz` sub-shard with CacheStorage persistence
 *    and in-flight deduplication.
 * 4. Lazily loads search supplements (`shard-taisho-index`, `search-12db-records`) and the extended
 *    Sanskrit lexicon (`sanskrit-core-lexicon-v1`, `sanskrit-lexicon-v1`) on demand / post-idle.
 */
import type {
  DharaniCategoryId,
  DharaniEntry,
} from '../../types/kosaTypes';
import type { TaishoMikkyoFileEntry } from '../../data/kosa-generated/taishoMikkyoIndex';
import type { CatalogIndexV1Payload } from '../../core/corpus/catalogIndexTypes';
import {
  FIRST_SCREEN_CORPUS,
  attachLazyWordsToEntries,
} from '../../data/firstScreenCorpus';
import { CORPUS_AUTHORITATIVE_STATS } from '../../data/corpusStats';
import {
  hydrateCloudSearchIndex,
  hydrateTaishoSearchIndex,
  seedPrecomputedCatalogEntryMeta,
  type CloudSearchIndexPayload,
  type DharaniEntryKind,
} from '../../core/search/searchEngine';
import { seedPrecomputedEntryFacet } from '../../core/catalog/smartDirectoryFacets';
import {
  invalidateVerseProvenanceCache,
  seedEntryProvenanceHint,
} from '../../core/provenance/fieldProvenance';
import { hydrateExtendedSanskritLexicon } from '../../core/sanskrit/sanskritLexicon';
import { ensureCjkPhoneticFoldLoaded } from '../../core/search/cjkFold';

export interface CloudCorpusStatus {
  phase: 'first-screen' | 'streaming' | 'ready' | 'fallback';
  loadedCount: number;
  totalCount: number;
  searchIndexReady: boolean;
  source: 'local-cache' | 'origin-cdn' | 'hf-cdn' | 'static-fallback';
  errorMessage?: string;
}

interface ShardDescriptor {
  id: string;
  file: string;
  gzFile?: string;
  parts?: string[];
  count: number;
  rawBytes?: number;
  gzBytes?: number;
}

interface CorpusManifest {
  version: string;
  generatedAt: string;
  totalEntries: number;
  shards: {
    gretil: ShardDescriptor;
    global12db: ShardDescriptor;
    taishoIndex: ShardDescriptor;
    searchIndex: ShardDescriptor;
    search12DbRecords?: ShardDescriptor;
    sanskritLexicon?: ShardDescriptor;
    sanskritCoreLexicon?: ShardDescriptor;
    catalogIndex?: ShardDescriptor;
    [key: string]: ShardDescriptor | undefined;
  };
  entryShards?: ShardDescriptor[];
}

const DEFAULT_HF_CORPUS_CDN_BASE =
  'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/corpus';

export const HF_CORPUS_CDN_BASE: string = (() => {
  const env = (import.meta as unknown as { env?: Record<string, string> }).env;
  if (env?.VITE_CORPUS_CDN_BASE) {
    return env.VITE_CORPUS_CDN_BASE.replace(/\/+$/, '');
  }
  return DEFAULT_HF_CORPUS_CDN_BASE;
})();

const DEFAULT_API_BASE: string = (() => {
  const env = (import.meta as unknown as { env?: Record<string, string> }).env;
  if (env?.VITE_TTS_API_URL) {
    return env.VITE_TTS_API_URL.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return '';
})();

export const CORPUS_CACHE_BUCKET = 'sarva-dharani-corpus-v22';
const LEGACY_CORPUS_CACHE_BUCKETS = [
  'sarva-dharani-corpus-v1',
  'sarva-dharani-corpus-v2',
  'sarva-dharani-corpus-v3',
  'sarva-dharani-corpus-v4',
  'sarva-dharani-corpus-v5',
  'sarva-dharani-corpus-v6',
  'sarva-dharani-corpus-v7',
  'sarva-dharani-corpus-v8',
  'sarva-dharani-corpus-v9',
  'sarva-dharani-corpus-v10',
  'sarva-dharani-corpus-v11',
  'sarva-dharani-corpus-v12',
  'sarva-dharani-corpus-v13',
  'sarva-dharani-corpus-v14',
  'sarva-dharani-corpus-v15',
  'sarva-dharani-corpus-v16',
  'sarva-dharani-corpus-v17',
  'sarva-dharani-corpus-v18',
  'sarva-dharani-corpus-v19',
  'sarva-dharani-corpus-v20',
  'sarva-dharani-corpus-v21',
];

let hfCdnUnavailable = false;

function isStaticHfSpaceHost(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.location?.hostname === 'string' &&
    /\.static\.hf\.space$/i.test(window.location.hostname)
  );
}

function isMobileConstrainedClient(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod|Android|Mobile|MicroMessenger|WeChat|MQQBrowser|UCBrowser/i.test(ua)) {
    return true;
  }
  const navMem = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
  return typeof navMem === 'number' && navMem <= 4;
}

const ENTRY_KINDS: readonly DharaniEntryKind[] = [
  'dharani-sanskrit',
  'dharani-phonetic',
  'sutra-only',
];

let currentEntries: DharaniEntry[] = FIRST_SCREEN_CORPUS;
let currentStatus: CloudCorpusStatus = {
  phase: 'first-screen',
  loadedCount: FIRST_SCREEN_CORPUS.length,
  totalCount: CORPUS_AUTHORITATIVE_STATS.totalCuratedAndCanonicalEntries,
  searchIndexReady: false,
  source: 'local-cache',
};

const listeners = new Set<(entries: DharaniEntry[], status: CloudCorpusStatus) => void>();
let loadPromise: Promise<DharaniEntry[]> | null = null;
let allFullShardsPromise: Promise<DharaniEntry[]> | null = null;
let searchSupplementsPromise: Promise<void> | null = null;
let coreLexiconPromise: Promise<void> | null = null;
let fullLexiconPromise: Promise<void> | null = null;

// Per-entry index & hydration state
const entryIndexById = new Map<string, number>();
const entryShardFileById = new Map<string, string>();
const entryExpectedVerseCountById = new Map<string, number>();
const hydratedEntryIds = new Set<string>();
const loadedShardFiles = new Set<string>();
const inFlightShardFetches = new Map<string, Promise<{ data: unknown; source: CloudCorpusStatus['source'] }>>();
const inFlightEntryShardHydrations = new Map<string, Promise<DharaniEntry[]>>();

// Seed initial FIRST_SCREEN_CORPUS index map (the primary full entries are immediately hydrated)
for (let i = 0; i < FIRST_SCREEN_CORPUS.length; i++) {
  const e = FIRST_SCREEN_CORPUS[i];
  entryIndexById.set(e.id, i);
  if (i === 0 || e.id === 'canonical-gretil-prajnaparamita-hrdaya') {
    hydratedEntryIds.add(e.id);
    entryExpectedVerseCountById.set(e.id, e.verses.length);
  }
}

function notifyListeners() {
  for (const fn of listeners) {
    try {
      fn(currentEntries, currentStatus);
    } catch {
      // ignore subscriber errors
    }
  }
}

function rebuildEntryIndexMap(): void {
  entryIndexById.clear();
  for (let i = 0; i < currentEntries.length; i++) {
    entryIndexById.set(currentEntries[i].id, i);
  }
}

export function getCloudCorpusSnapshot(): {
  entries: DharaniEntry[];
  status: CloudCorpusStatus;
} {
  return { entries: currentEntries, status: currentStatus };
}

export function subscribeCloudCorpus(
  fn: (entries: DharaniEntry[], status: CloudCorpusStatus) => void
): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * Streaming magic-byte-aware gzip/JSON parser (avoids Blob full-buffer copy on large shards).
 */
async function decompressGzipResponseToJson<T>(resp: Response): Promise<T> {
  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new Error('Received HTML fallback instead of JSON/gzip shard');
  }

  if (
    resp.body &&
    typeof resp.body.getReader === 'function' &&
    typeof DecompressionStream !== 'undefined'
  ) {
    const reader = resp.body.getReader();
    const first = await reader.read();
    if (first.done || !first.value || first.value.byteLength === 0) {
      throw new Error('Empty shard response');
    }
    let head = first.value;
    if (head.byteLength === 1) {
      const second = await reader.read();
      if (second.done || !second.value) throw new Error('Empty shard response');
      const merged = new Uint8Array(1 + second.value.byteLength);
      merged[0] = head[0];
      merged.set(second.value, 1);
      head = merged;
    }
    const isGz = head[0] === 0x1f && head[1] === 0x8b;
    const replayStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(head);
      },
      async pull(controller) {
        const next = await reader.read();
        if (next.done) {
          controller.close();
        } else if (next.value) {
          controller.enqueue(next.value);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });

    if (isGz) {
      const ds = new DecompressionStream('gzip');
      return (await new Response(replayStream.pipeThrough(ds)).json()) as T;
    }
    const text = await new Response(replayStream).text();
    const trimmed = text.trimStart();
    if (trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html') || trimmed.startsWith('<')) {
      throw new Error('Received HTML SPA fallback instead of JSON shard');
    }
    return JSON.parse(text) as T;
  }

  const buf = new Uint8Array(await resp.arrayBuffer());
  if (buf.length < 2) {
    throw new Error('Empty shard response');
  }
  const isGzipMagic = buf[0] === 0x1f && buf[1] === 0x8b;
  if (!isGzipMagic) {
    const rawStr = new TextDecoder().decode(buf);
    const trimmed = rawStr.trimStart();
    if (trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html') || trimmed.startsWith('<')) {
      throw new Error('Received HTML SPA fallback instead of JSON shard');
    }
    return JSON.parse(rawStr) as T;
  }

  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([buf]).stream().pipeThrough(ds);
    return (await new Response(stream).json()) as T;
  }
  throw new Error('DecompressionStream unsupported');
}

function buildCandidateUrls(filename: string, gzFilename?: string): Array<{ url: string; source: CloudCorpusStatus['source']; isHfCdnProxy?: boolean }> {
  const urls: Array<{ url: string; source: CloudCorpusStatus['source']; isHfCdnProxy?: boolean }> = [];
  const skipHfProxy = hfCdnUnavailable || isStaticHfSpaceHost();
  if (gzFilename) {
    urls.push({ url: `/corpus/${gzFilename}`, source: 'origin-cdn' });
    if (!skipHfProxy) {
      urls.push({ url: `/hf-cdn/corpus/${gzFilename}`, source: 'origin-cdn', isHfCdnProxy: true });
    }
    urls.push({ url: `${HF_CORPUS_CDN_BASE}/${gzFilename}`, source: 'hf-cdn' });
  }
  if (filename && filename !== gzFilename) {
    urls.push({ url: `/corpus/${filename}`, source: 'origin-cdn' });
    if (!skipHfProxy) {
      urls.push({ url: `/hf-cdn/corpus/${filename}`, source: 'origin-cdn', isHfCdnProxy: true });
    }
    urls.push({ url: `${HF_CORPUS_CDN_BASE}/${filename}`, source: 'hf-cdn' });
  }
  return urls;
}

/**
 * Fetches a corpus JSON / JSON.gz shard with CacheStorage persistence + in-flight deduplication:
 * 1. Checks browser CacheStorage (`sarva-dharani-corpus-v22`)
 * 2. Same-origin `/corpus/<file>` (Cloudflare Pages / local Vite)
 * 3. Same-origin `/hf-cdn/corpus/<file>` (skipped on `*.static.hf.space` or once probed unavailable)
 * 4. Direct Hugging Face CDN mirror
 */
export async function fetchCachedJsonShard<T>(
  filename: string,
  gzFilename?: string
): Promise<{ data: T; source: CloudCorpusStatus['source'] }> {
  const dedupKey = `${gzFilename || filename}`;
  const existingInFlight = inFlightShardFetches.get(dedupKey);
  if (existingInFlight) {
    return existingInFlight as Promise<{ data: T; source: CloudCorpusStatus['source'] }>;
  }

  const task = (async (): Promise<{ data: T; source: CloudCorpusStatus['source'] }> => {
    const cacheKey = `/_corpus_cache_v22/${gzFilename || filename}`;

    let cache: Cache | null = null;
    if (typeof caches !== 'undefined' && typeof window !== 'undefined') {
      try {
        cache = await caches.open(CORPUS_CACHE_BUCKET);
        const hit = await cache.match(cacheKey);
        if (hit) {
          const data = await decompressGzipResponseToJson<T>(hit);
          return { data, source: 'local-cache' };
        }
      } catch {
        // Ignore CacheStorage errors in private browsing / restricted origins
      }
    }

    const candidates = buildCandidateUrls(filename, gzFilename);
    let lastErr: unknown = null;

    for (const { url, source, isHfCdnProxy } of candidates) {
      try {
        const resp = await fetch(url, { mode: 'cors', credentials: 'omit' });
        if (!resp.ok) {
          if (isHfCdnProxy && resp.status === 404) hfCdnUnavailable = true;
          lastErr = new Error(`HTTP ${resp.status} for ${url}`);
          continue;
        }

        const respForCache = cache ? resp.clone() : null;
        const data = await decompressGzipResponseToJson<T>(resp);

        if (cache && respForCache) {
          cache.put(cacheKey, respForCache).catch(() => {
            // QuotaExceededError — silently ignore
          });
        }

        return { data, source };
      } catch (err) {
        if (isHfCdnProxy && err instanceof Error && err.message.includes('HTML')) {
          hfCdnUnavailable = true;
        }
        lastErr = err;
      }
    }

    throw lastErr || new Error(`Failed to fetch corpus shard: ${filename}`);
  })().finally(() => {
    inFlightShardFetches.delete(dedupKey);
  });

  inFlightShardFetches.set(dedupKey, task);
  return task;
}

/**
 * Optional fast backend search endpoint (zero-RAM fallback when browser corpus hasn't hydrated yet)
 */
export async function queryCloudSearchApi(
  query: string,
  limit = 40
): Promise<Array<{ id: string; titleZh: string; taishoNo: string; translatorZh: string; snippet: string }>> {
  const q = query.trim();
  if (!q || !DEFAULT_API_BASE) return [];
  try {
    const resp = await fetch(
      `${DEFAULT_API_BASE}/api/search?q=${encodeURIComponent(q)}&limit=${limit}`,
      { mode: 'cors' }
    );
    if (!resp.ok) return [];
    const payload = (await resp.json()) as {
      hits?: Array<{ id: string; titleZh: string; taishoNo: string; translatorZh: string; snippet: string }>;
    };
    return Array.isArray(payload.hits) ? payload.hits : [];
  } catch {
    return [];
  }
}

function decodeCatalogIndexToEntries(payload: CatalogIndexV1Payload): DharaniEntry[] {
  const firstScreenById = new Map<string, DharaniEntry>();
  for (let i = 0; i < FIRST_SCREEN_CORPUS.length; i++) {
    firstScreenById.set(FIRST_SCREEN_CORPUS[i].id, FIRST_SCREEN_CORPUS[i]);
  }

  const { tables, entries: rows } = payload;
  const out: DharaniEntry[] = new Array(rows.length);

  const decodeFacet = (
    rawFc: CatalogIndexV1Payload['entries'][number]['fc']
  ) => {
    if (!rawFc) return undefined;
    return {
      ...(rawFc.s
        ? { s: rawFc.s.map((idx) => tables.sutraRuleIds[idx]).filter(Boolean) }
        : {}),
      ...(rawFc.f
        ? { f: rawFc.f.map((idx) => tables.familyRuleIds[idx]).filter(Boolean) }
        : {}),
      ...(rawFc.c
        ? { c: rawFc.c.map((idx) => tables.collectionTags[idx]).filter(Boolean) }
        : {}),
      ...(typeof rawFc.w === 'number' && tables.nativeWorks[rawFc.w]
        ? { w: tables.nativeWorks[rawFc.w] }
        : {}),
      ...(rawFc.k ? { k: rawFc.k } : {}),
    };
  };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = r.i;
    const shardFile = tables.shardFiles[r.sh] || '';
    if (shardFile) entryShardFileById.set(id, shardFile);
    entryExpectedVerseCountById.set(id, r.vc);

    const kind = ENTRY_KINDS[r.ek] || 'sutra-only';
    const existing = firstScreenById.get(id);
    const decodedFacet = decodeFacet(r.fc);

    // If FIRST_SCREEN_CORPUS already contains the complete entry (all verses), reuse it verbatim!
    if (existing && existing.verses.length >= r.vc) {
      hydratedEntryIds.add(id);
      seedPrecomputedEntryFacet(existing, decodedFacet);
      out[i] = existing;
      continue;
    }

    const p = r.p;
    const sourceType = (tables.sourceTypes[p[0]] || 'GLOBAL-12DB') as DharaniEntry['provenance']['sourceType'];
    const dbId = p[1] >= 0 ? tables.dbIds[p[1]] : undefined;
    const badgeZh = p[2] >= 0 ? tables.badges[p[2]] : undefined;

    const provenance: DharaniEntry['provenance'] = {
      sourceType,
      editionCitation: '',
      manuscriptNotesZh: '',
      ...(dbId ? { databaseId: dbId } : {}),
      ...(badgeZh ? { databaseBadgeZh: badgeZh } : {}),
      ...(p[3] ? { cbetaId: p[3] } : {}),
      ...(p[4] ? { gretilFile: p[4] } : {}),
    };

    const shell: DharaniEntry = existing
      ? { ...existing }
      : {
          id,
          titleZh: r.t,
          titleSanskritIast: r.s || '',
          titleEnglish: r.e || '',
          categoryId: (tables.categories[r.cat] || 'gretil-canonical') as DharaniCategoryId,
          taishoNo: r.no || '',
          translatorZh: r.tr >= 0 ? tables.translators[r.tr] : '',
          sutraSourceZh: r.src >= 0 ? tables.sutraSources[r.src] : '',
          deityZh: r.de >= 0 ? tables.deities[r.de] : '',
          ...(r.bj ? { bijaIast: r.bj } : {}),
          meritsAndSummaryZh: '',
          recitationTipsZh: '',
          provenance,
          verses: [],
        };

    // Entries with 0 verses in the source DB are already complete without needing a shard fetch!
    if (r.vc === 0) {
      hydratedEntryIds.add(id);
    }

    seedEntryProvenanceHint(shell, kind);
    seedPrecomputedEntryFacet(shell, decodedFacet);
    seedPrecomputedCatalogEntryMeta(shell, {
      kind,
      contentChars: r.cc,
      previewSnippet: r.sn,
      litVerseBlob: r.lv,
    });

    out[i] = shell;
  }

  return out;
}

/**
 * Synchronous check: returns the entry if its full verses are already hydrated in memory.
 */
export function getHydratedEntrySync(entryId: string): DharaniEntry | null {
  if (!entryId || !hydratedEntryIds.has(entryId)) return null;
  const idx = entryIndexById.get(entryId);
  return idx !== undefined ? currentEntries[idx] ?? null : null;
}

/**
 * True if the entry's full verses are already hydrated in memory (no shard fetch needed).
 */
export function isEntryHydrated(entryId: string): boolean {
  return hydratedEntryIds.has(entryId);
}

/**
 * Returns the authoritative verse count known from `catalog-index-v1.json.gz` (or live entry).
 */
export function getEntryExpectedVerseCount(entryId: string): number {
  const known = entryExpectedVerseCountById.get(entryId);
  if (known !== undefined) return known;
  const idx = entryIndexById.get(entryId);
  return idx !== undefined ? currentEntries[idx]?.verses.length ?? 0 : 0;
}

/**
 * Fetches and hydrates a single `.json.gz` shard (or mobile sub-shard part) into `currentEntries`,
 * deduplicating concurrent requests for the same shard file.
 */
export async function ensureShardLoaded(shardFile: string): Promise<DharaniEntry[]> {
  if (!shardFile) return [];
  if (loadedShardFiles.has(shardFile)) return currentEntries;

  const existing = inFlightEntryShardHydrations.get(shardFile);
  if (existing) return existing;

  const task = (async () => {
    const isGz = shardFile.endsWith('.gz');
    const rawFile = isGz ? shardFile.slice(0, -3) : shardFile;
    const gzFile = isGz ? shardFile : `${shardFile}.gz`;
    const { data } = await fetchCachedJsonShard<DharaniEntry[]>(rawFile, gzFile);
    if (!Array.isArray(data) || data.length === 0) {
      loadedShardFiles.add(shardFile);
      return [];
    }

    const hydrated = attachLazyWordsToEntries(data);
    const nextEntries = currentEntries.slice();
    let changed = false;

    for (let i = 0; i < hydrated.length; i++) {
      const fullEntry = hydrated[i];
      hydratedEntryIds.add(fullEntry.id);
      entryExpectedVerseCountById.set(fullEntry.id, fullEntry.verses.length);
      const existingIdx = entryIndexById.get(fullEntry.id);
      if (existingIdx !== undefined) {
        nextEntries[existingIdx] = fullEntry;
        changed = true;
      } else {
        entryIndexById.set(fullEntry.id, nextEntries.length);
        nextEntries.push(fullEntry);
        changed = true;
      }
    }

    loadedShardFiles.add(shardFile);
    if (changed) {
      currentEntries = nextEntries;
      currentStatus = {
        ...currentStatus,
        loadedCount: currentEntries.length,
        totalCount: Math.max(currentStatus.totalCount, currentEntries.length),
      };
      notifyListeners();
    }
    return hydrated;
  })().finally(() => {
    inFlightEntryShardHydrations.delete(shardFile);
  });

  inFlightEntryShardHydrations.set(shardFile, task);
  return task;
}

/**
 * Ensures the full verses & provenance of `entryId` are hydrated in memory.
 * - O(1) immediate return if already hydrated (including default `FIRST_SCREEN_CORPUS[0]`).
 * - Otherwise fetches ONLY the single sub-shard `.json.gz` containing `entryId` (~0.5–1.2 MiB).
 */
export async function ensureEntryHydrated(entryId: string): Promise<DharaniEntry | null> {
  if (!entryId) return null;
  const syncHit = getHydratedEntrySync(entryId);
  if (syncHit) return syncHit;

  // Ensure catalog index has loaded so we know which shard owns `entryId`
  if (entryShardFileById.size === 0 && !loadPromise) {
    await loadFullCloudCorpus().catch(() => {});
  } else if (loadPromise && !entryShardFileById.has(entryId)) {
    await loadPromise.catch(() => {});
  }

  const afterCatalogHit = getHydratedEntrySync(entryId);
  if (afterCatalogHit) return afterCatalogHit;

  const shardFile = entryShardFileById.get(entryId);
  if (shardFile) {
    try {
      await ensureShardLoaded(shardFile);
    } catch {
      // fall through to lookup
    }
  }

  const idx = entryIndexById.get(entryId);
  return idx !== undefined ? currentEntries[idx] ?? null : null;
}

/**
 * Lazily hydrates the 6,425-stem core Sanskrit lexicon (~115 KiB .gz) first, then optionally
 * the extended 49,304-stem Sanskrit lexicon (~1.1 MiB .gz) in browser runtime.
 */
export function ensureCoreLexiconLoaded(): Promise<void> {
  if (coreLexiconPromise) return coreLexiconPromise;
  coreLexiconPromise = (async () => {
    try {
      const { data } = await fetchCachedJsonShard<Record<string, [string, string?, string?]>>(
        'sanskrit-core-lexicon-v1.json',
        'sanskrit-core-lexicon-v1.json.gz'
      );
      if (data && typeof data === 'object') {
        hydrateExtendedSanskritLexicon(data);
        invalidateVerseProvenanceCache();
        notifyListeners();
      }
    } catch {
      // optional core shard
    }
  })();
  return coreLexiconPromise;
}

export function ensureLexiconLoaded(): Promise<void> {
  if (fullLexiconPromise) return fullLexiconPromise;
  fullLexiconPromise = (async () => {
    await ensureCoreLexiconLoaded();
    try {
      const { data } = await fetchCachedJsonShard<Record<string, [string, string?, string?]>>(
        'sanskrit-lexicon-v1.json',
        'sanskrit-lexicon-v1.json.gz'
      );
      if (data && typeof data === 'object') {
        hydrateExtendedSanskritLexicon(data);
        invalidateVerseProvenanceCache();
        notifyListeners();
      }
    } catch {
      // optional extended lexicon shard
    }
  })();
  return fullLexiconPromise;
}

/**
 * Lazily loads Taishō Mikkyō full-text index & 12DB specialized search records on demand
 * (e.g. when the user focuses or submits a global search query).
 */
export function ensureSearchSupplementsLoaded(): Promise<void> {
  if (searchSupplementsPromise) return searchSupplementsPromise;
  searchSupplementsPromise = (async () => {
    const tasks: Array<Promise<void>> = [
      ensureCjkPhoneticFoldLoaded().catch(() => {}),
    ];

    tasks.push(
      fetchCachedJsonShard<TaishoMikkyoFileEntry[]>(
        'shard-taisho-index.json',
        'shard-taisho-index.json.gz'
      )
        .then(({ data }) => {
          hydrateTaishoSearchIndex(data);
        })
        .catch(() => {})
    );

    tasks.push(
      fetchCachedJsonShard<CloudSearchIndexPayload>(
        'search-12db-records-v1.json',
        'search-12db-records-v1.json.gz'
      )
        .then(({ data }) => {
          hydrateCloudSearchIndex(data);
        })
        .catch(() => {})
    );

    await Promise.all(tasks);
    currentStatus = { ...currentStatus, searchIndexReady: true };
    notifyListeners();
  })();
  return searchSupplementsPromise;
}

function purgeLegacyCorpusCaches(): void {
  if (typeof caches === 'undefined' || typeof window === 'undefined') return;
  for (const oldBucket of LEGACY_CORPUS_CACHE_BUCKETS) {
    caches.delete(oldBucket).catch(() => {});
  }
}

/**
 * Optional helper to hydrate every remaining full shard in bounded parallel batches (concurrency=4)
 * with zero artificial main-thread sleeps.
 */
export function loadAllFullShards(): Promise<DharaniEntry[]> {
  if (allFullShardsPromise) return allFullShardsPromise;
  allFullShardsPromise = (async () => {
    await loadFullCloudCorpus();
    const uniqueShards = Array.from(new Set(entryShardFileById.values())).filter(
      (sf) => sf && !loadedShardFiles.has(sf)
    );
    const CONCURRENCY = isMobileConstrainedClient() ? 2 : 4;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(CONCURRENCY, uniqueShards.length) }, async () => {
      while (cursor < uniqueShards.length) {
        const sf = uniqueShards[cursor++];
        try {
          await ensureShardLoaded(sf);
        } catch {
          // continue hydrating other shards
        }
      }
    });
    await Promise.all(workers);
    return currentEntries;
  })();
  return allFullShardsPromise;
}

/**
 * Primary fast startup loader called by `App.tsx` on mount:
 * 1. Fetches ONLY `catalog-index-v1.json.gz` (1 request, ~1 MiB .gz) -> hydrates all 14,789
 *    entries with precomputed smart facets, provenance kinds, preview snippets, and search excerpts!
 * 2. Fires ONE clean state update (`phase: 'ready'`) with zero `yieldToMain` sleep stalls.
 * 3. Loads core Sanskrit lexicon (~115 KiB .gz) gently after paint; leaves full shards & heavy
 *    search supplements strictly on-demand (or gentle post-idle on desktop).
 * 4. Gracefully falls back to parallel-bounded manifest shards if `catalog-index-v1.json.gz` is absent.
 */
export function loadFullCloudCorpus(): Promise<DharaniEntry[]> {
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    purgeLegacyCorpusCaches();

    currentStatus = {
      ...currentStatus,
      phase: 'streaming',
    };
    notifyListeners();

    // Fast path: single-request compact catalog index for ALL 14,789 entries!
    try {
      const { data: catalogPayload, source } = await fetchCachedJsonShard<CatalogIndexV1Payload>(
        'catalog-index-v1.json',
        'catalog-index-v1.json.gz'
      );
      if (catalogPayload && Array.isArray(catalogPayload.entries) && catalogPayload.entries.length > 0) {
        currentEntries = decodeCatalogIndexToEntries(catalogPayload);
        rebuildEntryIndexMap();
        currentStatus = {
          phase: 'ready',
          loadedCount: currentEntries.length,
          totalCount: Math.max(catalogPayload.totalEntries || 0, currentEntries.length),
          searchIndexReady: true,
          source,
        };
        notifyListeners();

        // Non-blocking post-paint hydration of core 6.4k Sanskrit lexicon (~115 KiB .gz)
        if (typeof window !== 'undefined') {
          window.setTimeout(() => {
            void ensureCoreLexiconLoaded();
          }, 120);
        }
        return currentEntries;
      }
    } catch {
      // Fall through to legacy manifest shard loader if catalog-index-v1 is unavailable
    }

    // Fallback path: bounded parallel manifest shards (no artificial 80ms sleeps!)
    try {
      const { data: manifest, source: manifestSource } = await fetchCachedJsonShard<CorpusManifest>(
        'manifest.json',
        'manifest.json.gz'
      );
      const totalCount = Math.max(
        manifest.totalEntries || 0,
        CORPUS_AUTHORITATIVE_STATS.totalCuratedAndCanonicalEntries
      );
      const entryShardList: ShardDescriptor[] =
        Array.isArray(manifest.entryShards) && manifest.entryShards.length > 0
          ? manifest.entryShards
          : [manifest.shards.gretil, manifest.shards.global12db].filter(Boolean) as ShardDescriptor[];

      const filesToLoad: string[] = [];
      for (const sd of entryShardList) {
        if (Array.isArray(sd.parts) && sd.parts.length > 0) {
          filesToLoad.push(...sd.parts);
        } else {
          filesToLoad.push(sd.gzFile || sd.file);
        }
      }

      const CONCURRENCY = isMobileConstrainedClient() ? 2 : 4;
      let cursor = 0;
      const mergedMap = new Map<string, DharaniEntry>();
      for (const e of FIRST_SCREEN_CORPUS) mergedMap.set(e.id, e);

      const workers = Array.from({ length: Math.min(CONCURRENCY, filesToLoad.length) }, async () => {
        while (cursor < filesToLoad.length) {
          const sf = filesToLoad[cursor++];
          try {
            const isGz = sf.endsWith('.gz');
            const { data } = await fetchCachedJsonShard<DharaniEntry[]>(
              isGz ? sf.slice(0, -3) : sf,
              isGz ? sf : `${sf}.gz`
            );
            if (Array.isArray(data)) {
              for (const item of attachLazyWordsToEntries(data)) {
                hydratedEntryIds.add(item.id);
                mergedMap.set(item.id, item);
              }
            }
          } catch {
            // continue loading remaining shards
          }
        }
      });

      await Promise.all(workers);
      currentEntries = Array.from(mergedMap.values());
      rebuildEntryIndexMap();

      currentStatus = {
        phase: 'ready',
        loadedCount: currentEntries.length,
        totalCount: Math.max(totalCount, currentEntries.length),
        searchIndexReady: true,
        source: manifestSource,
      };
      notifyListeners();

      void ensureSearchSupplementsLoaded();
      void ensureLexiconLoaded();
      return currentEntries;
    } catch (cloudErr) {
      // Static fallback ONLY in Vitest/test mode so Vite production never bundles 66.5 MiB static corpus chunks!
      const isTestEnv = Boolean(
        (import.meta as unknown as { env?: { MODE?: string; VITEST?: unknown } }).env?.MODE === 'test' ||
          (import.meta as unknown as { env?: { VITEST?: unknown } }).env?.VITEST
      );
      if (isTestEnv) {
        try {
          const mod = await import('../../data/index');
          currentEntries = mod.BUILTIN_DHARANI_CORPUS;
          rebuildEntryIndexMap();
          currentStatus = {
            phase: 'fallback',
            loadedCount: currentEntries.length,
            totalCount: currentEntries.length,
            searchIndexReady: true,
            source: 'static-fallback',
            errorMessage: cloudErr instanceof Error ? cloudErr.message : String(cloudErr),
          };
          notifyListeners();
          return currentEntries;
        } catch {
          // ignore
        }
      }
      currentStatus = {
        phase: 'fallback',
        loadedCount: currentEntries.length,
        totalCount: currentEntries.length,
        searchIndexReady: false,
        source: 'static-fallback',
        errorMessage: cloudErr instanceof Error ? cloudErr.message : String(cloudErr),
      };
      notifyListeners();
      return currentEntries;
    }
  })();

  return loadPromise;
}
