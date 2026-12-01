/**
 * src/services/corpus/cloudCorpusService.ts
 *
 * Plan 3 Cloud Corpus & Search Index Service (Modeled on browserOnnxTtsEngine.ts)
 *
 * Architecture:
 * 1. Zero-Wait First Screen (< 80ms):
 *    - Boots immediately with `FIRST_SCREEN_CORPUS` (29 flagship entries covering all categories & DB1–DB12).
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

export const CORPUS_CACHE_BUCKET = 'sarva-dharani-corpus-v16';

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
      for (let v = 1; v <= 15; v++) {
        window.caches.delete(`sarva-dharani-corpus-v${v}`).catch(() => {});
      }
    }
    return await window.caches.open(CORPUS_CACHE_BUCKET);
  } catch {
    return null;
  }
}

async function decompressGzipResponseToJson<T>(resp: Response): Promise<T> {
  if (typeof DecompressionStream !== 'undefined' && resp.body) {
    const ds = new DecompressionStream('gzip');
    const decompressedStream = resp.body.pipeThrough(ds);
    const decompressedResp = new Response(decompressedStream);
    return (await decompressedResp.json()) as T;
  }
  return (await resp.json()) as T;
}

/**
 * Fetches a corpus JSON shard with compressed CacheStorage persistence and `.json.gz` stream decompression.
 * Caches the raw `.json.gz` Response via `resp.clone()` so `JSON.stringify` never doubles peak RAM.
 */
export async function fetchCachedJsonShard<T>(
  fileName: string,
  options?: { gzOnly?: boolean }
): Promise<{ data: T; fromCache: boolean; source: 'cache-storage' | 'cloud-cdn' | 'local-shard' }> {
  const gzCacheKeyUrl = `https://sarva-dharani-kosa.local/corpus-gz/${fileName}.gz`;
  const plainCacheKeyUrl = `https://sarva-dharani-kosa.local/corpus/${fileName}`;
  const cache = await openCorpusCache();

  if (cache) {
    try {
      const cachedGzResp = await cache.match(gzCacheKeyUrl);
      if (cachedGzResp && cachedGzResp.ok) {
        const data = await decompressGzipResponseToJson<T>(cachedGzResp);
        return { data, fromCache: true, source: 'cache-storage' };
      }
      const cachedPlainResp = await cache.match(plainCacheKeyUrl);
      if (cachedPlainResp && cachedPlainResp.ok) {
        const data = (await cachedPlainResp.json()) as T;
        return { data, fromCache: true, source: 'cache-storage' };
      }
    } catch {
      // Ignore cache read error and proceed to network fetch
    }
  }

  const supportsGzipStream = typeof DecompressionStream !== 'undefined';
  const candidateSources: Array<{
    url: string;
    isGz: boolean;
    source: 'local-shard' | 'cloud-cdn';
  }> = [];

  if (supportsGzipStream) {
    candidateSources.push(
      { url: `/corpus/${fileName}.gz?v=15`, isGz: true, source: 'local-shard' },
      { url: `/hf-cdn/corpus/${fileName}.gz?v=15`, isGz: true, source: 'cloud-cdn' },
      { url: `${HF_CORPUS_CDN_BASE}/${fileName}.gz?v=15`, isGz: true, source: 'cloud-cdn' },
      {
        url: `https://hf-mirror.com/bhrum108/sarva-dharani-kosa-tts/resolve/main/corpus/${fileName}.gz?v=15`,
        isGz: true,
        source: 'cloud-cdn',
      }
    );
  }
  if (!options?.gzOnly) {
    candidateSources.push(
      { url: `/corpus/${fileName}?v=15`, isGz: false, source: 'local-shard' },
      { url: `/hf-cdn/corpus/${fileName}?v=15`, isGz: false, source: 'cloud-cdn' },
      { url: `/api/corpus/${fileName}?v=15`, isGz: false, source: 'local-shard' },
      { url: `${HF_CORPUS_CDN_BASE}/${fileName}?v=15`, isGz: false, source: 'cloud-cdn' }
    );
  }

  let lastErr: unknown = null;
  for (const candidate of candidateSources) {
    try {
      const resp = await fetch(candidate.url, { mode: 'cors' });
      if (!resp.ok) continue;

      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        // SPA fallback returned index.html instead of shard
        continue;
      }

      const contentEncoding = (resp.headers.get('content-encoding') || '').toLowerCase();
      const isRawGzipBody =
        candidate.isGz && !contentEncoding.includes('gzip') && !contentEncoding.includes('br');

      // Clone BEFORE reading body when caching compact raw gzip streams (or small plain JSON)
      // so CacheStorage stores compact bytes without JSON.stringify RAM spikes.
      let respForCache: Response | null = null;
      if (cache && typeof resp.clone === 'function' && (isRawGzipBody || fileName !== 'shard-12db.json')) {
        try {
          respForCache = resp.clone();
        } catch {
          respForCache = null;
        }
      }

      const data = isRawGzipBody
        ? await decompressGzipResponseToJson<T>(resp)
        : ((await resp.json()) as T);

      if (cache && respForCache && data) {
        const targetKey = isRawGzipBody ? gzCacheKeyUrl : plainCacheKeyUrl;
        void cache.put(targetKey, respForCache).catch(() => {
          // Ignore quota errors
        });
      }

      return { data, fromCache: false, source: candidate.source };
    } catch (err) {
      lastErr = err;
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

/**
 * Loads all 3,618+ entries + pre-computed 12DB search index + 614 Taishō scriptures + 41,746-stem Sanskrit lexicon
 * asynchronously in staged sequential phases with event-loop yields so V8 GC can reclaim each temporary
 * decompressed JSON buffer before parsing the next shard (prevents mobile Chrome OOM crashes).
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

  hydrationPromise = (async () => {
    try {
      // Stage 1: Curated flagship dhāraṇīs (1.2 MB raw / 195 KB .gz)
      const curatedRes = await fetchCachedJsonShard<DharaniEntry[]>('shard-curated.json');
      const curatedEntries = attachLazyWordsToEntries(curatedRes.data);
      currentEntries = curatedEntries;
      currentStatus = {
        ...currentStatus,
        loadedCount: curatedEntries.length,
        source: curatedRes.fromCache ? 'cache-storage' : curatedRes.source,
      };
      notifyListeners();
      await yieldToMain(40);

      // Stage 2: 614 Taishō Mikkyō index (5.2 MB raw / 1.5 MB .gz)
      const taishoRes = await fetchCachedJsonShard<
        Array<TaishoMikkyoFileEntry & { normHay?: string }>
      >('shard-taisho-index.json');
      hydrateTaishoSearchIndex(taishoRes.data);
      await yieldToMain(60);

      // Stage 3: Extended 35,245-stem Sanskrit lexicon (1.8 MB raw / 683 KB .gz, non-fatal if CDN lags)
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

      // Stage 4: Compact specialized 12DB search records (1.2 MB raw / 220 KB .gz),
      // falling back to full search-index-v1.json if compact shard is unavailable.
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

      // Stage 5: GRETIL Sanskrit corpus shard (7.9 MB raw / 1.2 MB .gz)
      const gretilRes = await fetchCachedJsonShard<DharaniEntry[]>('shard-gretil.json');
      const gretilEntries = attachLazyWordsToEntries(gretilRes.data);
      currentEntries = [...curatedEntries, ...gretilEntries];
      currentStatus = {
        ...currentStatus,
        loadedCount: currentEntries.length,
      };
      notifyListeners();
      await yieldToMain(100);

      // Stage 6: Global 12DB corpus loaded in 4 sequential ~11 MB quarters (1.1 MB .gz each)
      // so V8 interns fieldSources and GCs each temporary JSON buffer instead of spiking +200 MB
      // on a single 44 MB parse. Falls back to monolithic shard-12db.json if sub-shards are absent.
      let db12Entries: DharaniEntry[] = [];
      let db12FromCache = false;
      let db12Source: 'cache-storage' | 'cloud-cdn' | 'local-shard' = curatedRes.source;
      try {
        const parts: DharaniEntry[] = [];
        let allFromCache = true;
        for (let partIdx = 0; partIdx < 4; partIdx++) {
          const partRes = await fetchCachedJsonShard<DharaniEntry[]>(
            `shard-12db-p${partIdx}.json`,
            { gzOnly: true }
          );
          const hydratedPart = attachLazyWordsToEntries(partRes.data);
          for (let i = 0; i < hydratedPart.length; i++) {
            parts.push(hydratedPart[i]);
          }
          if (!partRes.fromCache) {
            allFromCache = false;
            db12Source = partRes.source;
          }
          await yieldToMain(90);
        }
        db12Entries = parts;
        db12FromCache = allFromCache;
      } catch {
        const db12Res = await fetchCachedJsonShard<DharaniEntry[]>('shard-12db.json');
        db12Entries = attachLazyWordsToEntries(db12Res.data);
        db12FromCache = db12Res.fromCache;
        db12Source = db12Res.source;
      }

      const fullCorpus = [...curatedEntries, ...db12Entries, ...gretilEntries];

      currentEntries = fullCorpus;
      currentStatus = {
        phase: 'ready',
        loadedCount: fullCorpus.length,
        totalCount: fullCorpus.length,
        searchIndexReady: true,
        source: db12FromCache ? 'cache-storage' : db12Source,
      };
      notifyListeners();
      return fullCorpus;
    } catch {
      // Fallback for offline/unit-test environments without static shard serving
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
          notifyListeners();
        }
      } catch {
        // Keep FIRST_SCREEN_CORPUS
      }
      return currentEntries;
    }
  })();

  return hydrationPromise;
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
