/**
 * src/services/corpus/cloudCorpusService.ts
 *
 * Plan 3 Cloud Corpus & Search Index Service (Modeled on browserOnnxTtsEngine.ts)
 *
 * Architecture:
 * 1. Zero-Wait First Screen (< 80ms):
 *    - Boots immediately with `FIRST_SCREEN_CORPUS` (36 flagship entries covering all categories & DB1–DB30).
 * 2. Cloud Shards on Hugging Face Hub CDN + Same-Origin `/corpus/` + `/api/search`:
 *    - Hosts compressed `.json.gz` & `.json` shards on Hugging Face Hub CDN
 *      (`https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/corpus/...`)
 *      and `/corpus/...` so initial JS bundle drops from 7.05 MB to ~350 KB.
 * 3. Native Gzip Stream Decompression (`DecompressionStream('gzip')`) + Persistent `CacheStorage`:
 *    - Even on static hosts without HTTP Gzip headers (e.g. `*.static.hf.space`), transfers
 *      pre-compressed `.json.gz` shards (85% smaller) and caches decompressed JSON permanently
 *      in Browser CacheStorage (`sarva-dharani-corpus-v1`) for 0ms repeat loads.
 */

import type { DharaniEntry } from '../../types/kosaTypes';
import type { TaishoMikkyoFileEntry } from '../../data/kosa-generated/taishoMikkyoIndex';
import {
  FIRST_SCREEN_CORPUS,
  attachLazyWordsToEntries,
} from '../../data/firstScreenCorpus';
import { CORPUS_AUTHORITATIVE_STATS } from '../../data/corpusStats';
import {
  hydrateCloudSearchIndex,
  hydrateTaishoSearchIndex,
  type CloudSearchIndexPayload,
  type SearchSuggestionItem,
} from '../../core/search/searchEngine';
import { hydrateExtendedSanskritLexicon } from '../../core/sanskrit/sanskritLexicon';

export const HF_CORPUS_CDN_BASE =
  'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/corpus';

export const CORPUS_CACHE_BUCKET = 'sarva-dharani-corpus-v26';
const CORPUS_QUERY_VERSION =
  (CORPUS_CACHE_BUCKET.match(/v(\d+)$/)?.[1] as string | undefined) || '26';

interface ManifestEntryShardDescriptor {
  id: string;
  file: string;
  gzFile: string;
  parts?: string[];
  count: number;
  rawBytes: number;
  gzBytes: number;
}

interface CloudCorpusManifestV2 {
  version: string;
  entryShards?: ManifestEntryShardDescriptor[];
}

export interface CloudCorpusStatus {
  phase: 'first-screen' | 'streaming-shards' | 'ready';
  loadedCount: number;
  totalCount: number;
  searchIndexReady: boolean;
  source: 'memory' | 'cache-storage' | 'cloud-cdn' | 'local-shard';
}

type CorpusListener = (entries: DharaniEntry[], status: CloudCorpusStatus) => void;

let currentEntries: DharaniEntry[] = FIRST_SCREEN_CORPUS;
let currentStatus: CloudCorpusStatus = {
  phase: 'first-screen',
  loadedCount: FIRST_SCREEN_CORPUS.length,
  totalCount: CORPUS_AUTHORITATIVE_STATS.totalCuratedAndCanonicalEntries,
  searchIndexReady: false,
  source: 'memory',
};

let hydrationPromise: Promise<DharaniEntry[]> | null = null;
const listeners = new Set<CorpusListener>();

function notifyListeners() {
  const snapshotStatus = { ...currentStatus };
  for (const listener of listeners) {
    listener(currentEntries, snapshotStatus);
  }
}

function yieldToMain(delayMs = 48): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

let didPurgeLegacyCache = false;

async function openCorpusCache(): Promise<Cache | null> {
  if (typeof window === 'undefined' || !('caches' in window)) {
    return null;
  }
  try {
    if (!didPurgeLegacyCache) {
      didPurgeLegacyCache = true;
      const currentVer = Number(CORPUS_QUERY_VERSION) || 26;
      for (let v = 1; v < currentVer; v++) {
        window.caches.delete(`sarva-dharani-corpus-v${v}`).catch(() => {});
      }
    }
    return await window.caches.open(CORPUS_CACHE_BUCKET);
  } catch {
    return null;
  }
}

const SHARD_FETCH_TIMEOUT_MS = 12000;

async function fetchShardWithTimeout(
  url: string,
  timeoutMs = SHARD_FETCH_TIMEOUT_MS,
  cacheMode?: RequestCache
): Promise<Response> {
  const fetchInit: RequestInit = { mode: 'cors', ...(cacheMode ? { cache: cacheMode } : {}) };
  if (typeof AbortController === 'undefined') {
    return fetch(url, fetchInit);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...fetchInit, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function parseJsonOrGzipBuffer<T>(buf: Uint8Array): Promise<{ data: T; wasGzip: boolean }> {
  if (buf.length < 2) {
    throw new Error('Empty shard payload');
  }
  const isGzipMagic = buf[0] === 0x1f && buf[1] === 0x8b;
  if (!isGzipMagic) {
    const rawStr = new TextDecoder().decode(buf);
    if (rawStr.trimStart().startsWith('<')) {
      throw new Error('HTML fallback instead of JSON shard');
    }
    return { data: JSON.parse(rawStr) as T, wasGzip: false };
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream unavailable for gzip shard');
  }
  const ds = new DecompressionStream('gzip');
  const decompressedStream = new Blob([buf as BlobPart]).stream().pipeThrough(ds);
  const text = await new Response(decompressedStream).text();
  return { data: JSON.parse(text) as T, wasGzip: true };
}

async function decompressGzipResponseToJson<T>(resp: Response): Promise<T> {
  const buf = new Uint8Array(await resp.arrayBuffer());
  const { data } = await parseJsonOrGzipBuffer<T>(buf);
  return data;
}

async function readShardFromCacheOrEvict<T>(
  cache: Cache | null,
  gzCacheKeyUrl: string,
  plainCacheKeyUrl: string
): Promise<T | null> {
  if (!cache) return null;
  for (const keyUrl of [gzCacheKeyUrl, plainCacheKeyUrl]) {
    try {
      const hit = await cache.match(keyUrl);
      if (hit && hit.ok) {
        try {
          return await decompressGzipResponseToJson<T>(hit);
        } catch {
          // Evict corrupted or truncated CacheStorage entry immediately
          await cache.delete(keyUrl).catch(() => {});
        }
      } else if (hit) {
        await cache.delete(keyUrl).catch(() => {});
      }
    } catch {
      // Ignore individual cache read failure
    }
  }
  return null;
}

/**
 * Fetches a corpus JSON shard with compressed CacheStorage persistence and `.json.gz` stream decompression.
 * Detects gzip strictly via magic bytes (`0x1f 0x8b`) so cross-origin responses without exposed
 * `Content-Encoding` headers are never double-decompressed.
 */
export async function fetchCachedJsonShard<T>(
  fileName: string,
  options?: { gzOnly?: boolean; networkFirst?: boolean }
): Promise<{ data: T; fromCache: boolean; source: 'cache-storage' | 'cloud-cdn' | 'local-shard' }> {
  const normalizedBase = fileName.endsWith('.gz') ? fileName.slice(0, -3) : fileName;
  const gzCacheKeyUrl = `https://sarva-dharani-kosa.local/corpus-gz/${normalizedBase}.gz`;
  const plainCacheKeyUrl = `https://sarva-dharani-kosa.local/corpus/${normalizedBase}`;
  const cache = await openCorpusCache();

  if (!options?.networkFirst) {
    const cachedData = await readShardFromCacheOrEvict<T>(cache, gzCacheKeyUrl, plainCacheKeyUrl);
    if (cachedData !== null) {
      return { data: cachedData, fromCache: true, source: 'cache-storage' };
    }
  }

  const supportsGzipStream = typeof DecompressionStream !== 'undefined';
  const vQuery = `v=${CORPUS_QUERY_VERSION}`;
  const candidateSources: Array<{
    url: string;
    isGz: boolean;
    source: 'local-shard' | 'cloud-cdn';
  }> = [];

  if (supportsGzipStream) {
    candidateSources.push(
      { url: `/corpus/${normalizedBase}.gz?${vQuery}`, isGz: true, source: 'local-shard' },
      { url: `/hf-cdn/corpus/${normalizedBase}.gz?${vQuery}`, isGz: true, source: 'cloud-cdn' },
      { url: `${HF_CORPUS_CDN_BASE}/${normalizedBase}.gz?${vQuery}`, isGz: true, source: 'cloud-cdn' },
      {
        url: `https://hf-mirror.com/bhrum108/sarva-dharani-kosa-tts/resolve/main/corpus/${normalizedBase}.gz?${vQuery}`,
        isGz: true,
        source: 'cloud-cdn',
      }
    );
  }
  if (!options?.gzOnly && !fileName.endsWith('.gz')) {
    candidateSources.push(
      { url: `/corpus/${normalizedBase}?${vQuery}`, isGz: false, source: 'local-shard' },
      { url: `/hf-cdn/corpus/${normalizedBase}?${vQuery}`, isGz: false, source: 'cloud-cdn' },
      { url: `/api/corpus/${normalizedBase}?${vQuery}`, isGz: false, source: 'local-shard' },
      { url: `${HF_CORPUS_CDN_BASE}/${normalizedBase}?${vQuery}`, isGz: false, source: 'cloud-cdn' }
    );
  }

  let lastErr: unknown = null;
  for (const candidate of candidateSources) {
    try {
      const resp = await fetchShardWithTimeout(
        candidate.url,
        SHARD_FETCH_TIMEOUT_MS,
        options?.networkFirst ? 'no-cache' : undefined
      );
      if (!resp.ok) continue;

      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        // SPA fallback returned index.html instead of shard
        continue;
      }

      const rawBuf = new Uint8Array(await resp.arrayBuffer());
      const { data, wasGzip } = await parseJsonOrGzipBuffer<T>(rawBuf);

      if (cache && data && (wasGzip || normalizedBase !== 'shard-12db.json')) {
        const targetKey = wasGzip ? gzCacheKeyUrl : plainCacheKeyUrl;
        const staleOtherKey = wasGzip ? plainCacheKeyUrl : gzCacheKeyUrl;
        const cachedResp = new Response(rawBuf as BodyInit, {
          status: 200,
          headers: {
            'Content-Type': wasGzip ? 'application/gzip' : 'application/json; charset=utf-8',
          },
        });
        void cache
          .put(targetKey, cachedResp)
          .then(() => cache.delete(staleOtherKey).catch(() => {}))
          .catch(() => {
            // Ignore quota errors
          });
      }

      return { data, fromCache: false, source: candidate.source };
    } catch (err) {
      lastErr = err;
    }
  }

  if (options?.networkFirst) {
    const offlineCached = await readShardFromCacheOrEvict<T>(
      cache,
      gzCacheKeyUrl,
      plainCacheKeyUrl
    );
    if (offlineCached !== null) {
      return { data: offlineCached, fromCache: true, source: 'cache-storage' };
    }
  }

  throw lastErr || new Error(`Failed to fetch corpus shard: ${fileName}`);
}

/**
 * Queries the backend `/api/search` endpoint when available.
 */
export async function queryCloudSearchApi(
  query: string,
  limit = 20
): Promise<SearchSuggestionItem[] | null> {
  if (!query.trim()) return null;
  try {
    const params = new URLSearchParams({
      q: query.trim(),
      limit: String(limit),
    });
    const resp = await fetch(`/api/search?${params.toString()}`);
    if (!resp.ok) return null;
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) return null;
    const payload = (await resp.json()) as { results?: SearchSuggestionItem[] };
    return Array.isArray(payload.results) ? payload.results : null;
  } catch {
    return null;
  }
}

async function loadEntryShardDescriptor(
  desc: ManifestEntryShardDescriptor
): Promise<{
  entries: DharaniEntry[];
  fromCache: boolean;
  source: 'cache-storage' | 'cloud-cdn' | 'local-shard';
}> {
  if (Array.isArray(desc.parts) && desc.parts.length > 0) {
    try {
      const combined: DharaniEntry[] = [];
      let allFromCache = true;
      let lastSource: 'cache-storage' | 'cloud-cdn' | 'local-shard' = 'cache-storage';
      for (const partGz of desc.parts) {
        const res = await fetchCachedJsonShard<DharaniEntry[]>(partGz, { gzOnly: true });
        if (!Array.isArray(res.data)) {
          throw new Error(`Invalid split-shard array in ${partGz}`);
        }
        const hydrated = attachLazyWordsToEntries(res.data);
        for (let i = 0; i < hydrated.length; i++) combined.push(hydrated[i]);
        if (!res.fromCache) {
          allFromCache = false;
          lastSource = res.source;
        }
        await yieldToMain(80);
      }
      if (typeof desc.count === 'number' && desc.count > 0 && combined.length !== desc.count) {
        throw new Error(
          `Split-shard count mismatch for ${desc.id}: got ${combined.length}, expected ${desc.count}`
        );
      }
      return { entries: combined, fromCache: allFromCache, source: lastSource };
    } catch {
      // Fall back to monolithic shard
    }
  }
  const res = await fetchCachedJsonShard<DharaniEntry[]>(desc.file);
  return {
    entries: attachLazyWordsToEntries(res.data),
    fromCache: res.fromCache,
    source: res.source,
  };
}

export const FALLBACK_ENTRY_SHARD_DESCRIPTORS: ReadonlyArray<ManifestEntryShardDescriptor> = [
  {
    id: 'global12db',
    file: 'shard-12db.json',
    gzFile: 'shard-12db.json.gz',
    parts: [
      'shard-12db-p0.json.gz',
      'shard-12db-p1.json.gz',
      'shard-12db-p2.json.gz',
      'shard-12db-p3.json.gz',
      'shard-12db-p4.json.gz',
    ],
    count: 0,
    rawBytes: 0,
    gzBytes: 0,
  },
  {
    id: 'tier4',
    file: 'shard-tier4.json',
    gzFile: 'shard-tier4.json.gz',
    parts: [],
    count: 0,
    rawBytes: 0,
    gzBytes: 0,
  },
  {
    id: 'cat5-expansion-a',
    file: 'shard-cat5-expansion-a.json',
    gzFile: 'shard-cat5-expansion-a.json.gz',
    parts: [
      'shard-cat5-expansion-a-p0.json.gz',
      'shard-cat5-expansion-a-p1.json.gz',
      'shard-cat5-expansion-a-p2.json.gz',
      'shard-cat5-expansion-a-p3.json.gz',
    ],
    count: 0,
    rawBytes: 0,
    gzBytes: 0,
  },
  {
    id: 'cat5-expansion-b',
    file: 'shard-cat5-expansion-b.json',
    gzFile: 'shard-cat5-expansion-b.json.gz',
    parts: ['shard-cat5-expansion-b-p0.json.gz', 'shard-cat5-expansion-b-p1.json.gz'],
    count: 0,
    rawBytes: 0,
    gzBytes: 0,
  },
  {
    id: 'tier5-sanskrit',
    file: 'shard-tier5-sanskrit.json',
    gzFile: 'shard-tier5-sanskrit.json.gz',
    parts: ['shard-tier5-sanskrit-p0.json.gz', 'shard-tier5-sanskrit-p1.json.gz'],
    count: 0,
    rawBytes: 0,
    gzBytes: 0,
  },
  {
    id: 'tier5-eastasia',
    file: 'shard-tier5-eastasia.json',
    gzFile: 'shard-tier5-eastasia.json.gz',
    parts: ['shard-tier5-eastasia-p0.json.gz', 'shard-tier5-eastasia-p1.json.gz'],
    count: 0,
    rawBytes: 0,
    gzBytes: 0,
  },
  {
    id: 'tier5-tibetan-a',
    file: 'shard-tier5-tibetan-a.json',
    gzFile: 'shard-tier5-tibetan-a.json.gz',
    parts: [
      'shard-tier5-tibetan-a-p0.json.gz',
      'shard-tier5-tibetan-a-p1.json.gz',
      'shard-tier5-tibetan-a-p2.json.gz',
      'shard-tier5-tibetan-a-p3.json.gz',
    ],
    count: 0,
    rawBytes: 0,
    gzBytes: 0,
  },
  {
    id: 'tier5-tibetan-b',
    file: 'shard-tier5-tibetan-b.json',
    gzFile: 'shard-tier5-tibetan-b.json.gz',
    parts: [],
    count: 0,
    rawBytes: 0,
    gzBytes: 0,
  },
  {
    id: 'tier5-silkroad-pali',
    file: 'shard-tier5-silkroad-pali.json',
    gzFile: 'shard-tier5-silkroad-pali.json.gz',
    parts: [],
    count: 0,
    rawBytes: 0,
    gzBytes: 0,
  },
];

/**
 * Loads all 30 international databases + curated + GRETIL + Taishō index + Sanskrit lexicon
 * asynchronously via Manifest v2.0.0 `entryShards` with <= 12 MiB mobile sub-shard streaming
 * and event-loop yields so mobile Chrome never suffers peak RAM OOM spikes.
 */
export function loadFullCloudCorpus(): Promise<DharaniEntry[]> {
  if (currentStatus.phase === 'ready' && currentEntries.length >= 2000) {
    return Promise.resolve(currentEntries);
  }
  if (hydrationPromise) {
    return hydrationPromise;
  }

  currentStatus = {
    ...currentStatus,
    phase: 'streaming-shards',
  };
  notifyListeners();

  let runPromise: Promise<DharaniEntry[]> | null = null;
  runPromise = (async () => {
    try {
      // Stage 0: Manifest v2.0.0 discovery (network-first with offline CacheStorage fallback)
      let manifestShards: ManifestEntryShardDescriptor[] | null = null;
      try {
        const manRes = await fetchCachedJsonShard<CloudCorpusManifestV2>('manifest.json', {
          networkFirst: true,
        });
        if (Array.isArray(manRes.data?.entryShards) && manRes.data.entryShards.length > 0) {
          manifestShards = manRes.data.entryShards;
        }
      } catch {
        manifestShards = null;
      }

      const mergeWithFirstScreenFallback = (loadedEntries: DharaniEntry[]): DharaniEntry[] => {
        const loadedIds = new Set<string>();
        for (let i = 0; i < loadedEntries.length; i++) {
          loadedIds.add(loadedEntries[i].id);
        }
        const pendingSeeds = FIRST_SCREEN_CORPUS.filter((e) => !loadedIds.has(e.id));
        if (pendingSeeds.length === 0) return loadedEntries;
        return [...loadedEntries, ...pendingSeeds];
      };

      // Stage 1: Resolve primary GRETIL / first manifest shard dynamically from manifestShards
      const primaryDesc: ManifestEntryShardDescriptor =
        manifestShards?.find((s) => s.id === 'gretil' || s.file === 'shard-gretil.json') ??
        manifestShards?.[0] ?? {
          id: 'gretil',
          file: 'shard-gretil.json',
          gzFile: 'shard-gretil.json.gz',
          parts: [],
          count: 0,
          rawBytes: 0,
          gzBytes: 0,
        };
      const primaryLoaded = await loadEntryShardDescriptor(primaryDesc);
      const gretilEntries = primaryLoaded.entries;
      currentEntries = mergeWithFirstScreenFallback(gretilEntries);
      currentStatus = {
        ...currentStatus,
        loadedCount: currentEntries.length,
        source: primaryLoaded.fromCache ? 'cache-storage' : primaryLoaded.source,
      };
      notifyListeners();
      await yieldToMain(40);

      // Stage 2: 614 Taishō Mikkyō index (5.2 MB raw / 1.5 MB .gz)
      const taishoRes = await fetchCachedJsonShard<
        Array<TaishoMikkyoFileEntry & { normHay?: string }>
      >('shard-taisho-index.json');
      hydrateTaishoSearchIndex(taishoRes.data);
      await yieldToMain(60);

      // Stage 3: Extended Sanskrit lexicon (non-fatal if CDN lags)
      try {
        const lexRes = await fetchCachedJsonShard<Record<string, [string, string?, string?]>>(
          'sanskrit-lexicon-v1.json'
        );
        hydrateExtendedSanskritLexicon(lexRes.data);
        notifyListeners();
      } catch {
        // Keep built-in core lexicon
      }
      await yieldToMain(60);

      // Stage 4: Compact specialized 12DB search records
      let searchIdxRes: {
        data: CloudSearchIndexPayload;
        fromCache: boolean;
        source: 'cache-storage' | 'cloud-cdn' | 'local-shard';
      };
      try {
        searchIdxRes = await fetchCachedJsonShard<CloudSearchIndexPayload>(
          'search-12db-records-v1.json',
          { gzOnly: true }
        );
      } catch {
        searchIdxRes = await fetchCachedJsonShard<CloudSearchIndexPayload>('search-index-v1.json');
      }
      hydrateCloudSearchIndex(searchIdxRes.data);
      currentStatus = {
        ...currentStatus,
        searchIndexReady: true,
      };
      await yieldToMain(80);

      // Stage 5+: Stream all remaining entry shards in manifest order
      const remainingDescriptors: ReadonlyArray<ManifestEntryShardDescriptor> = manifestShards
        ? manifestShards.filter(
            (s) =>
              s.id !== primaryDesc.id &&
              s.file !== primaryDesc.file &&
              s.file !== 'shard-curated.json'
          )
        : FALLBACK_ENTRY_SHARD_DESCRIPTORS;

      const fullCorpus: DharaniEntry[] = [...gretilEntries];
      let allFromCache = primaryLoaded.fromCache;
      let finalSource: 'cache-storage' | 'cloud-cdn' | 'local-shard' = primaryLoaded.source;

      for (const desc of remainingDescriptors) {
        const loaded = await loadEntryShardDescriptor(desc);
        for (let i = 0; i < loaded.entries.length; i++) {
          fullCorpus.push(loaded.entries[i]);
        }
        if (!loaded.fromCache) {
          allFromCache = false;
          finalSource = loaded.source;
        }
        currentEntries = mergeWithFirstScreenFallback(fullCorpus);
        currentStatus = {
          ...currentStatus,
          loadedCount: currentEntries.length,
        };
        notifyListeners();
        await yieldToMain(60);
      }

      currentEntries = fullCorpus;
      currentStatus = {
        phase: 'ready',
        loadedCount: fullCorpus.length,
        totalCount: fullCorpus.length,
        searchIndexReady: true,
        source: allFromCache ? 'cache-storage' : finalSource,
      };
      notifyListeners();
      return fullCorpus;
    } catch {
      // Fallback for offline/unit-test environments without static shard serving
      let recovered = false;
      try {
        const mod = await import('../../data/index');
        if (Array.isArray(mod.BUILTIN_DHARANI_CORPUS) && mod.BUILTIN_DHARANI_CORPUS.length > 0) {
          currentEntries = mod.BUILTIN_DHARANI_CORPUS;
          currentStatus = {
            phase: 'ready',
            loadedCount: currentEntries.length,
            totalCount: currentEntries.length,
            searchIndexReady: true,
            source: 'memory',
          };
          recovered = true;
          notifyListeners();
        }
      } catch {
        // Keep FIRST_SCREEN_CORPUS and allow future retry
      }
      if (!recovered) {
        currentStatus = {
          ...currentStatus,
          phase: 'first-screen',
        };
        if (hydrationPromise === runPromise) {
          hydrationPromise = null;
        }
        notifyListeners();
      }
      return currentEntries;
    }
  })();

  hydrationPromise = runPromise;
  return runPromise;
}

export function getCloudCorpusSnapshot(): {
  entries: DharaniEntry[];
  status: CloudCorpusStatus;
} {
  return {
    entries: currentEntries,
    status: { ...currentStatus },
  };
}

export function subscribeCloudCorpus(listener: CorpusListener): () => void {
  listeners.add(listener);
  listener(currentEntries, { ...currentStatus });
  return () => {
    listeners.delete(listener);
  };
}
