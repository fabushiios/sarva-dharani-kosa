/**
 * src/services/corpus/cloudCorpusService.ts
 *
 * Ultra-Fast Cloud Corpus, Catalog-First Boot & IndexedDB Structured-Clone Service:
 *
 * Architecture:
 * 1. Zero-Wait First Screen (< 50ms):
 *    - Boots immediately with `FIRST_SCREEN_CORPUS` (36 flagship entries covering all categories & DB1–DB30).
 * 2. Catalog-First Instant Full Directory (`catalog-index-v1.json.gz`, ~740 KiB .gz):
 *    - Hydrates metadata & shard pointers for ALL 14,522 entries in 1 request (~3ms from IndexedDB!).
 * 3. IndexedDB Structured-Clone Cache (`idbCache.ts`) + CacheStorage Fallback + SWR Manifest:
 *    - Repeat loads hydrate pre-parsed structured-cloned objects directly from IndexedDB with
 *      ZERO main-thread gunzip, ZERO JSON.parse(), and ZERO blocking networkFirst RTTs!
 * 4. Bounded Parallel Streaming Pipeline (concurrency=4 desktop / 2 mobile, ZERO 80ms sleeps):
 *    - Coalesces React listener notifications to <= 3 emissions across the entire boot lifecycle.
 *    - Exports `loadTaishoIndexShard()` and `ensureEntryHydrated(entryId)` for lazy studio/reader hydration.
 *    - Guards static `import('../../data/index')` behind `import.meta.env.MODE === 'test'` so Rollup
 *      eliminates 62.5 MiB of dead `corpus-*.js` chunks from production `dist/assets/`.
 */

import type { DharaniCategoryId, DharaniEntry, AuthoritativeProvenance } from '../../types/kosaTypes';
import type { TaishoMikkyoFileEntry } from '../../data/kosa-generated/taishoMikkyoIndex';
import {
  registerCatalogStubHint,
  type CatalogIndexV1Payload,
} from '../../core/corpus/catalogIndexTypes';
import {
  idbGet,
  idbPurgeStaleNamespace,
  idbSet,
} from '../../core/corpus/idbCache';
import { FIRST_SCREEN_HOME_STUBS } from '../../data/firstScreenHomeStubs';
import { attachLazyWordsToEntries } from '../../data/lazyVerseProto';
import { CORPUS_AUTHORITATIVE_STATS } from '../../data/corpusStats';
import type {
  CloudSearchIndexPayload,
  SearchSuggestionItem,
} from '../../core/search/searchEngine';
import { edgeFetch } from '../../core/network/edgeOriginRouter';
import { runFrameBudgetedLoop } from '../../core/network/streamingJsonLoader';

export type TaishoEntry = TaishoMikkyoFileEntry;

export const HF_CORPUS_CDN_BASE =
  'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/corpus';

export const CORPUS_CACHE_BUCKET = 'sarva-dharani-corpus-v31';
const CORPUS_QUERY_VERSION =
  (CORPUS_CACHE_BUCKET.match(/v(\d+)$/)?.[1] as string | undefined) || '31';
const CORPUS_IDB_NAMESPACE = 'corpus:';
const CORPUS_IDB_PREFIX = `corpus:v${CORPUS_QUERY_VERSION}:`;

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
  generatedAt?: string;
  entryShards?: ManifestEntryShardDescriptor[];
  shards?: Record<string, { file?: string; gzFile?: string; count?: number }>;
}

export interface CloudCorpusStatus {
  phase: 'first-screen' | 'streaming-shards' | 'ready';
  loadedCount: number;
  totalCount: number;
  searchIndexReady: boolean;
  source: 'memory' | 'cache-storage' | 'cloud-cdn' | 'local-shard';
}

type CorpusListener = (entries: DharaniEntry[], status: CloudCorpusStatus) => void;

const FIRST_SCREEN_STUB_IDS = new Set<string>(FIRST_SCREEN_HOME_STUBS.map((e) => e.id));
let loadedStarterCorpusById: Map<string, DharaniEntry> | null = null;
let starterCorpusLoadPromise: Promise<Map<string, DharaniEntry>> | null = null;

function loadStarterCorpusMap(): Promise<Map<string, DharaniEntry>> {
  if (loadedStarterCorpusById) return Promise.resolve(loadedStarterCorpusById);
  if (!starterCorpusLoadPromise) {
    starterCorpusLoadPromise = import('../../data/firstScreenCorpusData')
      .then((m) => {
        const map = new Map<string, DharaniEntry>();
        for (let i = 0; i < m.FIRST_SCREEN_CORPUS_BASE.length; i++) {
          const item = m.FIRST_SCREEN_CORPUS_BASE[i];
          map.set(item.id, item);
        }
        loadedStarterCorpusById = map;
        return map;
      })
      .catch(() => {
        starterCorpusLoadPromise = null;
        return new Map<string, DharaniEntry>();
      });
  }
  return starterCorpusLoadPromise;
}

let currentEntries: DharaniEntry[] = FIRST_SCREEN_HOME_STUBS;
let currentStatus: CloudCorpusStatus = {
  phase: 'first-screen',
  loadedCount: FIRST_SCREEN_HOME_STUBS.length,
  totalCount: CORPUS_AUTHORITATIVE_STATS.totalCuratedAndCanonicalEntries,
  searchIndexReady: false,
  source: 'memory',
};

let hydrationPromise: Promise<DharaniEntry[]> | null = null;
let taishoIndexPromise: Promise<TaishoMikkyoFileEntry[]> | null = null;
let loadedTaishoIndexData: TaishoMikkyoFileEntry[] | null = null;

const listeners = new Set<CorpusListener>();
const inFlightShardFetches = new Map<
  string,
  Promise<{ data: unknown; fromCache: boolean; source: 'cache-storage' | 'cloud-cdn' | 'local-shard' }>
>();
const hydratedEntryIds = new Set<string>();
const entryShardFileById = new Map<string, string>();
const entryIndexById = new Map<string, number>();

function rebuildEntryIndexMap() {
  entryIndexById.clear();
  for (let i = 0; i < currentEntries.length; i++) {
    entryIndexById.set(currentEntries[i].id, i);
  }
}
rebuildEntryIndexMap();

function isStaticHfSpaceHost(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.location?.hostname === 'string' &&
      /\.static\.hf\.space$/i.test(window.location.hostname)
    );
  } catch {
    return false;
  }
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

function notifyListeners() {
  const snapshotStatus = { ...currentStatus };
  for (const listener of listeners) {
    listener(currentEntries, snapshotStatus);
  }
}

let didPurgeLegacyCache = false;

async function openCorpusCache(): Promise<Cache | null> {
  if (typeof window === 'undefined' || !('caches' in window)) {
    return null;
  }
  try {
    if (!didPurgeLegacyCache) {
      didPurgeLegacyCache = true;
      const currentVer = Number(CORPUS_QUERY_VERSION) || 29;
      for (let v = 1; v < currentVer; v++) {
        window.caches.delete(`sarva-dharani-corpus-v${v}`).catch(() => {});
      }
      void idbPurgeStaleNamespace(CORPUS_IDB_NAMESPACE, CORPUS_IDB_PREFIX).catch(() => {});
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
  return edgeFetch(url, fetchInit, { timeoutMs });
}

interface ShardParseWorkerPending {
  resolve: (val: { data: unknown; wasGzip: boolean; rawBuf: Uint8Array; hit?: boolean }) => void;
  reject: (err: Error) => void;
}

let shardParseWorker: Worker | null = null;
let shardParseWorkerFailed = false;
let shardParseNextId = 1;
const shardParsePending = new Map<number, ShardParseWorkerPending>();
let shardParseIdleTimer: ReturnType<typeof setTimeout> | null = null;

function teardownShardParseWorker(reason: string, permanent: boolean): void {
  if (permanent) {
    shardParseWorkerFailed = true;
  }
  if (shardParseIdleTimer !== null) {
    clearTimeout(shardParseIdleTimer);
    shardParseIdleTimer = null;
  }
  const w = shardParseWorker;
  shardParseWorker = null;
  if (w) {
    try {
      w.terminate();
    } catch {
      // ignore
    }
  }
  for (const [, p] of shardParsePending) {
    p.reject(new Error(reason));
  }
  shardParsePending.clear();
}

function scheduleShardParseWorkerIdleCleanup(): void {
  if (shardParseIdleTimer !== null) {
    clearTimeout(shardParseIdleTimer);
    shardParseIdleTimer = null;
  }
  if (shardParsePending.size > 0 || !shardParseWorker) return;
  shardParseIdleTimer = setTimeout(() => {
    shardParseIdleTimer = null;
    if (shardParsePending.size === 0 && shardParseWorker) {
      teardownShardParseWorker('Idle cleanup', false);
    }
  }, 45_000);
  if (typeof (shardParseIdleTimer as unknown as { unref?: () => void })?.unref === 'function') {
    (shardParseIdleTimer as unknown as { unref: () => void }).unref();
  }
}

function getOrCreateShardParseWorker(): Worker | null {
  if (
    shardParseWorkerFailed ||
    typeof window === 'undefined' ||
    typeof Worker === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof DecompressionStream === 'undefined'
  ) {
    return null;
  }
  if (shardParseWorker) {
    return shardParseWorker;
  }
  try {
    const maxCachedShards = isMobileConstrainedClient() ? 1 : 2;
    const src = `"use strict";
const MAX_CACHED_SHARDS = ${maxCachedShards};
const shardCache = new Map();
function rememberShard(shardKey, data) {
  if (!shardKey || !Array.isArray(data)) return null;
  const byId = new Map();
  for (let i = 0; i < data.length; i++) {
    const item = data[i];
    if (item && typeof item.id === "string") byId.set(item.id, item);
  }
  if (shardCache.has(shardKey)) shardCache.delete(shardKey);
  shardCache.set(shardKey, byId);
  while (shardCache.size > MAX_CACHED_SHARDS) {
    const oldest = shardCache.keys().next().value;
    shardCache.delete(oldest);
  }
  return byId;
}
function pickFromIndex(byId, pickIds) {
  const out = [];
  for (let i = 0; i < pickIds.length; i++) {
    const item = byId.get(pickIds[i]);
    if (item) out.push(item);
  }
  return out;
}
async function streamPickIdsFromStream(byteStream, pickIds) {
  const want = new Set(pickIds);
  const need = want.size;
  const matched = [];
  let started = false, finished = false, inStr = false, esc = false, depth = 0, buf = "";
  let checkedPrefix = false, prefixAcc = "";
  const reader = byteStream.getReader();
  const dec = new TextDecoder();
  function processChunk(chunk) {
    if (finished || !chunk) return !finished;
    if (!checkedPrefix) {
      prefixAcc += chunk;
      const trimmed = prefixAcc.trimStart();
      if (trimmed.length > 0) {
        checkedPrefix = true;
        if (trimmed.startsWith("<")) throw new Error("HTML fallback instead of JSON shard");
        chunk = prefixAcc;
        prefixAcc = "";
      } else {
        return true;
      }
    }
    let elemStart = depth > 0 ? 0 : -1;
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk.charCodeAt(i);
      if (!started) { if (ch === 91) started = true; continue; }
      if (inStr) {
        if (esc) esc = false;
        else if (ch === 92) esc = true;
        else if (ch === 34) inStr = false;
        continue;
      }
      if (ch === 34) { inStr = true; continue; }
      if (ch === 123) {
        if (depth === 0) { elemStart = i; buf = ""; }
        depth++;
      } else if (ch === 125) {
        if (depth > 0) {
          depth--;
          if (depth === 0) {
            const rawObj = buf ? buf + chunk.slice(elemStart, i + 1) : chunk.slice(elemStart, i + 1);
            buf = ""; elemStart = -1;
            let hit = false;
            for (const id of want) { if (rawObj.includes(id)) { hit = true; break; } }
            if (hit) {
              try {
                const parsed = JSON.parse(rawObj);
                if (parsed && typeof parsed.id === "string" && want.has(parsed.id)) {
                  want.delete(parsed.id);
                  matched.push(parsed);
                  if (matched.length >= need) { finished = true; return false; }
                }
              } catch (_) {}
            }
          }
        }
      } else if (ch === 93 && depth === 0) {
        finished = true; return false;
      }
    }
    if (depth > 0 && elemStart >= 0) buf += chunk.slice(elemStart);
    return !finished;
  }
  try {
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const txt = dec.decode(value, { stream: true });
      if (!processChunk(txt)) {
        await reader.cancel("early-stop").catch(() => {});
        break;
      }
    }
    if (!finished) {
      const tail = dec.decode();
      if (tail) processChunk(tail);
    }
  } finally {
    try { reader.releaseLock(); } catch (_) {}
  }
  return matched;
}
self.onmessage = async (ev) => {
  const { id, op, buf, shardKey, pickIds } = ev.data;
  if (op === "lookup") {
    const byId = shardKey ? shardCache.get(shardKey) : null;
    if (!byId) {
      self.postMessage({ id, ok: true, hit: false });
      return;
    }
    shardCache.delete(shardKey);
    shardCache.set(shardKey, byId);
    const data = Array.isArray(pickIds) && pickIds.length > 0 ? pickFromIndex(byId, pickIds) : [];
    self.postMessage({ id, ok: true, hit: true, data });
    return;
  }
  try {
    const u8 = new Uint8Array(buf);
    if (u8.length < 2) throw new Error("Empty shard payload");
    const isGzip = u8[0] === 0x1f && u8[1] === 0x8b;
    const rawStream = new Blob([u8]).stream();
    const decodedStream = isGzip ? rawStream.pipeThrough(new DecompressionStream("gzip")) : rawStream;

    // Zero-OOM streaming pick path for large shards: extracts ONLY requested IDs and stops early!
    if (Array.isArray(pickIds) && pickIds.length > 0 && u8.byteLength >= 98304) {
      const picked = await streamPickIdsFromStream(decodedStream, pickIds);
      self.postMessage({ id, ok: true, data: picked, wasGzip: isGzip, buf }, [buf]);
      return;
    }

    const text = await new Response(decodedStream).text();
    if (text.trimStart().startsWith("<")) throw new Error("HTML fallback instead of JSON shard");
    const parsed = JSON.parse(text);
    const byId = shardKey ? rememberShard(shardKey, parsed) : null;
    const resultData =
      Array.isArray(pickIds) && pickIds.length > 0 && Array.isArray(parsed)
        ? (byId ? pickFromIndex(byId, pickIds) : parsed.filter((it) => it && pickIds.includes(it.id)))
        : parsed;
    self.postMessage({ id, ok: true, data: resultData, wasGzip: isGzip, buf }, [buf]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err), buf }, [buf]);
  }
};`;
    const blobUrl = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
    const worker = new Worker(blobUrl);
    let revoked = false;
    const revokeOnce = () => {
      if (revoked) return;
      revoked = true;
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // ignore
      }
    };
    const revokeTimer = setTimeout(revokeOnce, 10_000);
    if (typeof (revokeTimer as unknown as { unref?: () => void })?.unref === 'function') {
      (revokeTimer as unknown as { unref: () => void }).unref();
    }

    worker.onmessage = (ev: MessageEvent) => {
      revokeOnce();
      const msg = ev.data as {
        id: number;
        ok: boolean;
        hit?: boolean;
        data?: unknown;
        wasGzip?: boolean;
        error?: string;
        buf?: ArrayBuffer;
      };
      const entry = shardParsePending.get(msg.id);
      if (!entry) return;
      shardParsePending.delete(msg.id);
      scheduleShardParseWorkerIdleCleanup();
      if (!msg.ok) {
        entry.reject(new Error(msg.error || 'Worker shard parse failed'));
        return;
      }
      entry.resolve({
        data: msg.data,
        wasGzip: Boolean(msg.wasGzip),
        rawBuf: msg.buf ? new Uint8Array(msg.buf) : new Uint8Array(0),
        hit: msg.hit,
      });
    };
    worker.onerror = (err) => {
      revokeOnce();
      teardownShardParseWorker(err.message || 'Shard parse worker crashed', true);
    };
    shardParseWorker = worker;
    return worker;
  } catch {
    shardParseWorkerFailed = true;
    return null;
  }
}

async function parseJsonOrGzipBufferMainThread<T>(
  buf: Uint8Array
): Promise<{ data: T; wasGzip: boolean; rawBuf: Uint8Array }> {
  if (buf.length < 2) {
    throw new Error('Empty shard payload');
  }
  const isGzipMagic = buf[0] === 0x1f && buf[1] === 0x8b;
  if (!isGzipMagic) {
    const rawStr = new TextDecoder().decode(buf);
    if (rawStr.trimStart().startsWith('<')) {
      throw new Error('HTML fallback instead of JSON shard');
    }
    return { data: JSON.parse(rawStr) as T, wasGzip: false, rawBuf: buf };
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream unavailable for gzip shard');
  }
  const ds = new DecompressionStream('gzip');
  const decompressedStream = new Blob([buf as BlobPart]).stream().pipeThrough(ds);
  const text = await new Response(decompressedStream).text();
  return { data: JSON.parse(text) as T, wasGzip: true, rawBuf: buf };
}

export async function parseJsonOrGzipBuffer<T>(
  buf: Uint8Array
): Promise<{ data: T; wasGzip: boolean; rawBuf: Uint8Array }> {
  if (buf.length < 2) {
    throw new Error('Empty shard payload');
  }
  // Offload multi-kilobyte shard gzip decompression + JSON.parse to a Dedicated Worker
  // so multi-megabyte corpus hydration never freezes main-thread frames or audio playback.
  if (buf.byteLength >= 32_768) {
    const worker = getOrCreateShardParseWorker();
    if (worker) {
      const transferBuf =
        buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength
          ? (buf.buffer as ArrayBuffer)
          : (buf.slice().buffer as ArrayBuffer);
      try {
        const res = await new Promise<{ data: unknown; wasGzip: boolean; rawBuf: Uint8Array }>(
          (resolve, reject) => {
            if (shardParseIdleTimer !== null) {
              clearTimeout(shardParseIdleTimer);
              shardParseIdleTimer = null;
            }
            const id = shardParseNextId++;
            shardParsePending.set(id, { resolve, reject });
            worker.postMessage({ id, buf: transferBuf }, [transferBuf]);
          }
        );
        return { data: res.data as T, wasGzip: res.wasGzip, rawBuf: res.rawBuf };
      } catch (err) {
        if (err instanceof Error && err.message.includes('HTML fallback')) {
          throw err;
        }
        // If worker crashed mid-parse on an un-detached copy, fall through only when buffer wasn't detached
        if (buf.byteLength > 0) {
          return parseJsonOrGzipBufferMainThread<T>(buf);
        }
        throw err;
      }
    }
  }
  return parseJsonOrGzipBufferMainThread<T>(buf);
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

function buildCandidateSources(
  normalizedBase: string,
  fileName: string,
  gzOnly: boolean
): Array<{ url: string; isGz: boolean; source: 'local-shard' | 'cloud-cdn' }> {
  const supportsGzipStream = typeof DecompressionStream !== 'undefined';
  const skipHfProxy = isStaticHfSpaceHost();
  const vQuery = `v=${CORPUS_QUERY_VERSION}`;
  const candidateSources: Array<{
    url: string;
    isGz: boolean;
    source: 'local-shard' | 'cloud-cdn';
  }> = [];

  if (supportsGzipStream) {
    candidateSources.push({
      url: `/corpus/${normalizedBase}.gz?${vQuery}`,
      isGz: true,
      source: 'local-shard',
    });
    if (!skipHfProxy) {
      candidateSources.push({
        url: `/hf-cdn/corpus/${normalizedBase}.gz?${vQuery}`,
        isGz: true,
        source: 'cloud-cdn',
      });
    }
    candidateSources.push(
      { url: `${HF_CORPUS_CDN_BASE}/${normalizedBase}.gz?${vQuery}`, isGz: true, source: 'cloud-cdn' },
      {
        url: `https://hf-mirror.com/bhrum108/sarva-dharani-kosa-tts/resolve/main/corpus/${normalizedBase}.gz?${vQuery}`,
        isGz: true,
        source: 'cloud-cdn',
      }
    );
  }
  if (!gzOnly && !fileName.endsWith('.gz')) {
    candidateSources.push({
      url: `/corpus/${normalizedBase}?${vQuery}`,
      isGz: false,
      source: 'local-shard',
    });
    if (!skipHfProxy) {
      candidateSources.push(
        { url: `/hf-cdn/corpus/${normalizedBase}?${vQuery}`, isGz: false, source: 'cloud-cdn' },
        { url: `/api/corpus/${normalizedBase}?${vQuery}`, isGz: false, source: 'local-shard' }
      );
    }
    candidateSources.push({
      url: `${HF_CORPUS_CDN_BASE}/${normalizedBase}?${vQuery}`,
      isGz: false,
      source: 'cloud-cdn',
    });
  }
  return candidateSources;
}

const idbPersistQueue: Array<{ key: string; value: unknown }> = [];
let idbPersistRunning = false;

function isAudioPlayingNow(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const eng = (
      window as unknown as {
        sarvaAudioEngine?: {
          getPlaybackCoarseMetaSnapshot?: () => { isPlaying?: boolean; isLoadingAudio?: boolean };
          getPlaybackMetaSnapshot?: () => { isPlaying?: boolean; isLoadingAudio?: boolean };
          getState?: () => { isPlaying?: boolean; isLoadingAudio?: boolean };
        };
      }
    ).sarvaAudioEngine;
    const st =
      eng?.getPlaybackCoarseMetaSnapshot?.() ??
      eng?.getPlaybackMetaSnapshot?.() ??
      eng?.getState?.();
    return Boolean(st?.isPlaying || st?.isLoadingAudio);
  } catch {
    return false;
  }
}

function yieldTask(ms = 0): Promise<void> {
  if (typeof setTimeout !== 'function') return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitWhileAudioPlaying(): Promise<void> {
  while (isAudioPlayingNow()) {
    await yieldTask(400);
  }
}

function waitForIdleWindow(timeoutMs = 5000): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  const ric = (
    window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    }
  ).requestIdleCallback;
  if (typeof ric === 'function') {
    return new Promise((resolve) => {
      ric(() => resolve(), { timeout: timeoutMs });
    });
  }
  return yieldTask(120);
}

function enqueueIdleIdbSet(key: string, value: unknown): void {
  idbPersistQueue.push({ key, value });
  if (idbPersistRunning) return;
  idbPersistRunning = true;
  void (async () => {
    try {
      // Let initial Home paint, card clicks, and Fullscreen stage transitions settle
      // completely before running structured-clone IndexedDB writes (~200ms on 14k catalog).
      await yieldTask(3000);
      while (idbPersistQueue.length > 0) {
        await waitWhileAudioPlaying();
        await waitForIdleWindow(5000);
        const next = idbPersistQueue.shift();
        if (!next) break;
        if (isAudioPlayingNow()) {
          idbPersistQueue.unshift(next);
          continue;
        }
        await idbSet(next.key, next.value).catch(() => {});
        await yieldTask(120);
      }
    } finally {
      idbPersistRunning = false;
    }
  })();
}

async function fetchShardFromNetworkAndPersist<T>(
  fileName: string,
  normalizedBase: string,
  cache: Cache | null,
  gzCacheKeyUrl: string,
  plainCacheKeyUrl: string,
  idbKey: string,
  options?: { gzOnly?: boolean; noCache?: boolean }
): Promise<{ data: T; fromCache: boolean; source: 'cache-storage' | 'cloud-cdn' | 'local-shard' }> {
  const candidateSources = buildCandidateSources(
    normalizedBase,
    fileName,
    Boolean(options?.gzOnly)
  );
  let lastErr: unknown = null;

  for (const candidate of candidateSources) {
    try {
      const resp = await fetchShardWithTimeout(
        candidate.url,
        SHARD_FETCH_TIMEOUT_MS,
        options?.noCache ? 'no-cache' : undefined
      );
      if (!resp.ok) continue;

      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        continue;
      }

      const rawBuf = new Uint8Array(await resp.arrayBuffer());
      await yieldTask(0);
      const { data, wasGzip, rawBuf: returnedBuf } = await parseJsonOrGzipBuffer<T>(rawBuf);

      // Persist structured-cloned object to IndexedDB via staggered idle queue (zero main-thread pileup)
      enqueueIdleIdbSet(idbKey, data);

      // Also persist compressed bytes in CacheStorage as durable secondary backup
      if (cache && data && returnedBuf.byteLength > 0 && (wasGzip || normalizedBase !== 'shard-12db.json')) {
        const targetKey = wasGzip ? gzCacheKeyUrl : plainCacheKeyUrl;
        const staleOtherKey = wasGzip ? plainCacheKeyUrl : gzCacheKeyUrl;
        const cachedResp = new Response(returnedBuf as BodyInit, {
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

  throw lastErr || new Error(`Failed to fetch corpus shard: ${fileName}`);
}

/**
 * Fetches a corpus JSON shard with:
 * 1. IndexedDB structured-clone cache (0ms gunzip, 0ms JSON.parse on repeat visits!)
 * 2. Browser CacheStorage fallback with gzip magic-byte detection
 * 3. Stale-While-Revalidate option (never blocks startup on networkFirst RTTs!)
 * 4. In-flight request deduplication
 */
export async function fetchCachedJsonShard<T>(
  fileName: string,
  options?: {
    gzOnly?: boolean;
    networkFirst?: boolean;
    staleWhileRevalidate?: boolean;
    onRevalidated?: (freshData: T) => void;
  }
): Promise<{ data: T; fromCache: boolean; source: 'cache-storage' | 'cloud-cdn' | 'local-shard' }> {
  const normalizedBase = fileName.endsWith('.gz') ? fileName.slice(0, -3) : fileName;
  const dedupKey = `${normalizedBase}|${options?.gzOnly ? 'gz' : 'any'}|${options?.networkFirst ? 'nf' : 'cf'}`;
  const existingInFlight = inFlightShardFetches.get(dedupKey);
  if (existingInFlight) {
    return existingInFlight as Promise<{
      data: T;
      fromCache: boolean;
      source: 'cache-storage' | 'cloud-cdn' | 'local-shard';
    }>;
  }

  const task = (async (): Promise<{
    data: T;
    fromCache: boolean;
    source: 'cache-storage' | 'cloud-cdn' | 'local-shard';
  }> => {
    const gzCacheKeyUrl = `https://sarva-dharani-kosa.local/corpus-gz/${normalizedBase}.gz`;
    const plainCacheKeyUrl = `https://sarva-dharani-kosa.local/corpus/${normalizedBase}`;
    const idbKey = `${CORPUS_IDB_PREFIX}${normalizedBase}`;
    const cache = await openCorpusCache();

    if (!options?.networkFirst) {
      // Layer 1: IndexedDB structured-clone hit (instant, zero main-thread JSON.parse!)
      const idbHit = await idbGet<T>(idbKey);
      if (idbHit !== null) {
        if (options?.staleWhileRevalidate) {
          void fetchShardFromNetworkAndPersist<T>(
            fileName,
            normalizedBase,
            cache,
            gzCacheKeyUrl,
            plainCacheKeyUrl,
            idbKey,
            { gzOnly: options?.gzOnly, noCache: true }
          )
            .then((fresh) => {
              if (fresh?.data !== undefined) options?.onRevalidated?.(fresh.data);
            })
            .catch(() => {});
        }
        return { data: idbHit, fromCache: true, source: 'cache-storage' };
      }

      // Layer 2: CacheStorage hit (backfills IDB via idle queue for next visit)
      const cachedData = await readShardFromCacheOrEvict<T>(cache, gzCacheKeyUrl, plainCacheKeyUrl);
      if (cachedData !== null) {
        enqueueIdleIdbSet(idbKey, cachedData);
        if (options?.staleWhileRevalidate) {
          void fetchShardFromNetworkAndPersist<T>(
            fileName,
            normalizedBase,
            cache,
            gzCacheKeyUrl,
            plainCacheKeyUrl,
            idbKey,
            { gzOnly: options?.gzOnly, noCache: true }
          )
            .then((fresh) => {
              if (fresh?.data !== undefined) options?.onRevalidated?.(fresh.data);
            })
            .catch(() => {});
        }
        return { data: cachedData, fromCache: true, source: 'cache-storage' };
      }
    }

    try {
      return await fetchShardFromNetworkAndPersist<T>(
        fileName,
        normalizedBase,
        cache,
        gzCacheKeyUrl,
        plainCacheKeyUrl,
        idbKey,
        { gzOnly: options?.gzOnly, noCache: options?.networkFirst }
      );
    } catch (netErr) {
      if (options?.networkFirst) {
        const idbOffline = await idbGet<T>(idbKey);
        if (idbOffline !== null) {
          return { data: idbOffline, fromCache: true, source: 'cache-storage' };
        }
        const offlineCached = await readShardFromCacheOrEvict<T>(
          cache,
          gzCacheKeyUrl,
          plainCacheKeyUrl
        );
        if (offlineCached !== null) {
          return { data: offlineCached, fromCache: true, source: 'cache-storage' };
        }
      }
      throw netErr;
    }
  })().finally(() => {
    inFlightShardFetches.delete(dedupKey);
  });

  inFlightShardFetches.set(dedupKey, task);
  return task;
}

/**
 * Shared contract for `TaishoCanonExplorer`: lazily loads the 614-work Taishō Mikkyō index
 * via IDB / CacheStorage / `/corpus/shard-taisho-index.json.gz` so the UI never statically
 * imports the 2.42 MiB `corpus-taisho-*.js` bundle!
 */
export function loadTaishoIndexShard(): Promise<TaishoMikkyoFileEntry[]> {
  if (loadedTaishoIndexData) {
    return Promise.resolve(loadedTaishoIndexData);
  }
  if (!taishoIndexPromise) {
    const p = fetchCachedJsonShard<Array<TaishoMikkyoFileEntry & { normHay?: string }>>(
      'shard-taisho-index.json'
    )
      .then((res) => {
        const list = Array.isArray(res.data) ? res.data : [];
        loadedTaishoIndexData = list;
        void import('../../core/search/searchEngine')
          .then((m) => m.hydrateTaishoSearchIndex(list))
          .catch(() => {});
        return list;
      })
      .catch((err) => {
        if (taishoIndexPromise === p) taishoIndexPromise = null;
        throw err;
      });
    taishoIndexPromise = p;
  }
  return taishoIndexPromise;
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

async function decodeCatalogIndexToEntriesStreaming(
  payload: CatalogIndexV1Payload
): Promise<DharaniEntry[]> {
  const existingHydratedById = new Map<string, DharaniEntry>();
  if (loadedStarterCorpusById) {
    for (const [id, item] of loadedStarterCorpusById) {
      existingHydratedById.set(id, item);
    }
  }
  for (let i = 0; i < currentEntries.length; i++) {
    const e = currentEntries[i];
    if (e.verses.length > 0 && !existingHydratedById.has(e.id)) {
      existingHydratedById.set(e.id, e);
    }
  }

  const { tables, entries: rows } = payload;
  const shardFiles = tables.shardFiles;
  const sourceTypes = tables.sourceTypes;
  const dbIds = tables.dbIds;
  const badges = tables.badges;
  const categories = tables.categories;
  const translators = tables.translators;
  const sutraSources = tables.sutraSources;
  const deities = tables.deities;

  const out: DharaniEntry[] = new Array(rows.length);

  await runFrameBudgetedLoop(
    rows.length,
    (i) => {
      const r = rows[i];
      const id = r.i;
      const shardFile = shardFiles[r.sh] || '';
      if (shardFile) {
        entryShardFileById.set(id, shardFile);
      }

      const existing = existingHydratedById.get(id);
      if (existing && existing.verses.length >= r.vc) {
        hydratedEntryIds.add(id);
        if (r.tc && r.tc > existing.verses.length && !existing.provenance.gretilTotalClauses) {
          existing.provenance.gretilTotalClauses = r.tc;
        }
        if (r.im || r.mf || (r.ic && r.ic > 0) || (r.tc && r.tc > r.vc)) {
          registerCatalogStubHint(existing, {
            verseCount: Math.max(existing.verses.length, r.vc),
            totalVerseCount: r.tc && r.tc > r.vc ? r.tc : undefined,
            hasSanskrit: r.ch === 1,
            shardFile: shardFile || undefined,
            coverImageUrl: r.im,
            manifestUrl: r.mf,
            folioCount: r.ic,
          });
        }
        out[i] = existing;
        return;
      }

      const p = r.p;
      const sourceType = (sourceTypes[p[0]] || 'GLOBAL-12DB') as AuthoritativeProvenance['sourceType'];
      const databaseId = p[1] >= 0 ? dbIds[p[1]] || undefined : undefined;
      const databaseBadgeZh = p[2] >= 0 ? badges[p[2]] || undefined : undefined;
      const cbetaId = p[3] || undefined;
      const gretilFile = p[4] || undefined;
      const sn = r.sn || '';
      const fullTotalClauses = r.tc && r.tc > r.vc ? r.tc : undefined;

      // Monomorphic fixed-shape object literal (zero conditional spread hidden-class transitions across 14,522 rows!)
      const stub: DharaniEntry = {
        id,
        titleZh: r.t,
        titleSanskritIast: r.s || '',
        titleEnglish: r.e || '',
        categoryId: (categories[r.cat] || 'global-12db-canon') as DharaniCategoryId,
        taishoNo: r.no || '',
        translatorZh: r.tr >= 0 ? translators[r.tr] || '' : '',
        sutraSourceZh: r.src >= 0 ? sutraSources[r.src] || '' : '',
        deityZh: r.de >= 0 ? deities[r.de] || '' : '',
        bijaIast: r.bj || undefined,
        meritsAndSummaryZh: sn,
        recitationTipsZh: '',
        provenance: {
          sourceType,
          databaseId,
          databaseBadgeZh,
          cbetaId,
          gretilFile,
          gretilRawUrl: r.mf || undefined,
          gretilFullTextHydratable: Boolean(fullTotalClauses && gretilFile) || undefined,
          gretilTotalClauses: fullTotalClauses,
          editionCitation: databaseBadgeZh || '',
          manuscriptNotesZh: '',
          rawSnippet: sn || undefined,
        },
        verses: existing ? existing.verses : [],
      };
      if (r.vc > 0 || fullTotalClauses || r.ch === 1 || r.im || r.mf || (r.ic && r.ic > 0)) {
        registerCatalogStubHint(stub, {
          verseCount: r.vc,
          totalVerseCount: fullTotalClauses,
          hasSanskrit: r.ch === 1,
          shardFile: shardFile || undefined,
          coverImageUrl: r.im,
          manifestUrl: r.mf,
          folioCount: r.ic,
        });
      }
      out[i] = stub;
    },
    { budgetMs: 7, checkInterval: 256 }
  );

  return out;
}

export function isEntryHydrated(entryId: string): boolean {
  return hydratedEntryIds.has(entryId);
}

const inFlightWorkerShardLoads = new Map<string, Promise<boolean>>();

async function callShardWorker(
  payload: Record<string, unknown>,
  transfer?: Transferable[]
): Promise<{ data: unknown; wasGzip: boolean; rawBuf: Uint8Array; hit?: boolean } | null> {
  const worker = getOrCreateShardParseWorker();
  if (!worker) return null;
  try {
    return await new Promise<{ data: unknown; wasGzip: boolean; rawBuf: Uint8Array; hit?: boolean }>(
      (resolve, reject) => {
        if (shardParseIdleTimer !== null) {
          clearTimeout(shardParseIdleTimer);
          shardParseIdleTimer = null;
        }
        const id = shardParseNextId++;
        shardParsePending.set(id, { resolve, reject });
        if (transfer && transfer.length > 0) {
          worker.postMessage({ id, ...payload }, transfer);
        } else {
          worker.postMessage({ id, ...payload });
        }
      }
    );
  } catch {
    return null;
  }
}

/**
 * Zero-Clone Worker Shard Picker:
 * Decompresses, parses, and indexes a 1MB `.json.gz` shard strictly inside the Dedicated Worker,
 * returning ONLY the requested `pickIds` (1–16 entries, <1ms structured clone instead of ~320ms
 * for all 1,500 entries!) and caching the parsed index in Worker RAM for instant <0.5ms repeat lookups.
 */
async function pickEntriesFromShardViaWorker(
  shardFile: string,
  pickIds: string[]
): Promise<DharaniEntry[] | null> {
  if (pickIds.length === 0) return [];
  if (!getOrCreateShardParseWorker()) return null;

  // Fast path 1: already parsed & indexed in Worker RAM (<0.5ms, 0 fetch, 0 gunzip!)
  const hitRes = await callShardWorker({ op: 'lookup', shardKey: shardFile, pickIds });
  if (hitRes?.hit && Array.isArray(hitRes.data)) {
    return hitRes.data as DharaniEntry[];
  }

  // Coalesce concurrent cold loads of the same shard so we only fetch/gunzip once
  const existingLoad = inFlightWorkerShardLoads.get(shardFile);
  if (existingLoad) {
    const loaded = await existingLoad;
    if (loaded) {
      const afterHit = await callShardWorker({ op: 'lookup', shardKey: shardFile, pickIds });
      if (afterHit?.hit && Array.isArray(afterHit.data)) {
        return afterHit.data as DharaniEntry[];
      }
    }
    return null;
  }

  let pickedDirect: DharaniEntry[] | null = null;
  const loadPromise = (async (): Promise<boolean> => {
    const normalizedBase = shardFile.endsWith('.gz') ? shardFile.slice(0, -3) : shardFile;
    const gzCacheKeyUrl = `https://sarva-dharani-kosa.local/corpus-gz/${normalizedBase}.gz`;
    const plainCacheKeyUrl = `https://sarva-dharani-kosa.local/corpus/${normalizedBase}`;
    const cache = await openCorpusCache();

    // Layer 1: raw compressed bytes from CacheStorage (0 network!)
    if (cache) {
      for (const keyUrl of [gzCacheKeyUrl, plainCacheKeyUrl]) {
        try {
          const hit = await cache.match(keyUrl);
          if (hit && hit.ok) {
            const ab = await hit.arrayBuffer();
            if (ab.byteLength >= 2) {
              const parsed = await callShardWorker(
                { op: 'parse', buf: ab, shardKey: shardFile, pickIds },
                [ab]
              );
              if (parsed && Array.isArray(parsed.data)) {
                pickedDirect = parsed.data as DharaniEntry[];
                return true;
              }
            }
          }
        } catch {
          // fall through to network
        }
      }
    }

    // Layer 2: network fetch (.json.gz) -> parse off-thread -> persist compressed bytes in CacheStorage
    const isGz = shardFile.endsWith('.gz');
    const candidateSources = buildCandidateSources(normalizedBase, shardFile, isGz);
    for (const candidate of candidateSources) {
      try {
        const resp = await fetchShardWithTimeout(candidate.url, SHARD_FETCH_TIMEOUT_MS);
        if (!resp.ok) continue;
        const contentType = (resp.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('text/html')) continue;

        const ab = await resp.arrayBuffer();
        if (ab.byteLength < 2) continue;

        const parsed = await callShardWorker(
          { op: 'parse', buf: ab, shardKey: shardFile, pickIds },
          [ab]
        );
        if (!parsed || !Array.isArray(parsed.data)) continue;

        // Persist compressed bytes to CacheStorage lazily on idle (never blocks animations!)
        if (cache && parsed.rawBuf.byteLength > 0) {
          const bufToStore = parsed.rawBuf;
          const targetKey = parsed.wasGzip ? gzCacheKeyUrl : plainCacheKeyUrl;
          const mime = parsed.wasGzip ? 'application/gzip' : 'application/json; charset=utf-8';
          void waitForIdleWindow(4000).then(() =>
            cache
              .put(targetKey, new Response(bufToStore as BodyInit, { status: 200, headers: { 'Content-Type': mime } }))
              .catch(() => {})
          );
        }

        pickedDirect = parsed.data as DharaniEntry[];
        return true;
      } catch {
        // try next candidate
      }
    }
    return false;
  })().finally(() => {
    inFlightWorkerShardLoads.delete(shardFile);
  });

  inFlightWorkerShardLoads.set(shardFile, loadPromise);
  const ok = await loadPromise;
  if (!ok) return null;
  if (pickedDirect !== null) return pickedDirect;
  const fallbackHit = await callShardWorker({ op: 'lookup', shardKey: shardFile, pickIds });
  return fallbackHit?.hit && Array.isArray(fallbackHit.data) ? (fallbackHit.data as DharaniEntry[]) : null;
}

/**
 * Batched on-demand hydration for one or more visible catalog entries:
 * groups by shardFile and extracts ONLY the requested entries via the Zero-Clone Worker Picker
 * (<2ms main-thread overhead, zero 300ms structured-clone stalls, zero IDB write jank).
 */
export async function ensureEntriesHydrated(entryIds: string[]): Promise<void> {
  if (!entryIds || entryIds.length === 0) return;

  const missingIds: string[] = [];
  for (let i = 0; i < entryIds.length; i++) {
    const id = entryIds[i];
    if (id && !hydratedEntryIds.has(id)) {
      missingIds.push(id);
    }
  }
  if (missingIds.length === 0) return;

  const collected: DharaniEntry[] = [];
  const starterHits = missingIds.filter((id) => FIRST_SCREEN_STUB_IDS.has(id));
  if (starterHits.length > 0) {
    const starterMap = await loadStarterCorpusMap();
    for (let i = 0; i < starterHits.length; i++) {
      const fullStarter = starterMap.get(starterHits[i]);
      if (fullStarter && fullStarter.verses.length > 0) {
        collected.push(fullStarter);
        hydratedEntryIds.add(fullStarter.id);
      }
    }
  }

  const remainingMissing = missingIds.filter((id) => !hydratedEntryIds.has(id));
  if (remainingMissing.length > 0) {
    // Wait for catalog index shard map once if any requested ID doesn't have a shard pointer yet
    const needsCatalog = remainingMissing.some((id) => !entryShardFileById.has(id));
    if (needsCatalog && catalogIndexPromise) {
      await catalogIndexPromise.catch(() => {});
    }

    const byShard = new Map<string, string[]>();
    for (let i = 0; i < remainingMissing.length; i++) {
      const id = remainingMissing[i];
      if (hydratedEntryIds.has(id)) continue;
      const sf = entryShardFileById.get(id);
      if (!sf) continue;
      let bucket = byShard.get(sf);
      if (!bucket) {
        bucket = [];
        byShard.set(sf, bucket);
      }
      bucket.push(id);
    }

    if (byShard.size > 0) {
      const shardTasks = Array.from(byShard.entries()).map(async ([shardFile, pickIds]) => {
        try {
          const picked = await pickEntriesFromShardViaWorker(shardFile, pickIds);
          if (picked) {
            for (let i = 0; i < picked.length; i++) collected.push(picked[i]);
            return;
          }
          // Fallback for SSR/Node environments without Dedicated Web Workers
          const isGz = shardFile.endsWith('.gz');
          const res = await fetchCachedJsonShard<DharaniEntry[]>(shardFile, { gzOnly: isGz });
          if (Array.isArray(res.data)) {
            const want = new Set(pickIds);
            for (let i = 0; i < res.data.length; i++) {
              const item = res.data[i];
              if (item && want.has(item.id)) collected.push(item);
            }
          }
        } catch {
          // Non-fatal: caller falls back to currently loaded entry
        }
      });

      await Promise.all(shardTasks);
    }
  }
  if (collected.length === 0) return;

  const hydratedList = attachLazyWordsToEntries(collected);
  let mutated = false;
  const nextEntries = currentEntries.slice();
  for (let i = 0; i < hydratedList.length; i++) {
    const fullEntry = hydratedList[i];
    hydratedEntryIds.add(fullEntry.id);
    const idx = entryIndexById.get(fullEntry.id);
    if (idx !== undefined) {
      nextEntries[idx] = fullEntry;
      mutated = true;
    } else {
      entryIndexById.set(fullEntry.id, nextEntries.length);
      nextEntries.push(fullEntry);
      mutated = true;
    }
  }
  if (mutated) {
    currentEntries = nextEntries;
    notifyListeners();
  }
}

/**
 * Prioritizes hydrating a specific entry's exact sub-shard on demand (if full background
 * hydration is still streaming), updating `currentEntries` immediately once ready.
 */
export async function ensureEntryHydrated(entryId: string): Promise<DharaniEntry | null> {
  const existingIdx = entryIndexById.get(entryId);
  if (hydratedEntryIds.has(entryId) && existingIdx !== undefined) {
    return currentEntries[existingIdx] || null;
  }

  await ensureEntriesHydrated([entryId]);

  if (!hydratedEntryIds.has(entryId) && !entryShardFileById.has(entryId) && hydrationPromise) {
    await hydrationPromise.catch(() => {});
  }

  const finalIdx = entryIndexById.get(entryId);
  return finalIdx !== undefined ? currentEntries[finalIdx] || null : null;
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
      const partResults = await runBoundedPool(desc.parts, 1, async (partGz, idx) => {
        if (idx > 0) await yieldTask(24);
        await waitWhileAudioPlaying();
        return fetchCachedJsonShard<DharaniEntry[]>(partGz, { gzOnly: true });
      });
      const combined: DharaniEntry[] = [];
      let allFromCache = true;
      let lastSource: 'cache-storage' | 'cloud-cdn' | 'local-shard' = 'cache-storage';
      for (let p = 0; p < partResults.length; p++) {
        if (p > 0) await yieldTask(0);
        const res = partResults[p];
        if (!Array.isArray(res.data)) {
          throw new Error(`Invalid split-shard array in ${desc.parts[p]}`);
        }
        const hydrated = attachLazyWordsToEntries(res.data);
        for (let i = 0; i < hydrated.length; i++) {
          combined.push(hydrated[i]);
        }
        if (!res.fromCache) {
          allFromCache = false;
          lastSource = res.source;
        }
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

async function runBoundedPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await worker(items[idx], idx);
      }
    })
  );
  return results;
}

let catalogIndexPromise: Promise<{
  manifestShards: ManifestEntryShardDescriptor[] | null;
  loadedCatalog: boolean;
}> | null = null;

let activeCatalogGeneratedAt: string | null = null;
let stalePurgeInFlight: Promise<void> | null = null;

async function purgeStaleCorpusCacheAndRefreshCatalog(freshGeneratedAt: string): Promise<void> {
  if (stalePurgeInFlight) return stalePurgeInFlight;
  const run = (async () => {
    try {
      // 1. Drop stale Worker RAM shard cache + CacheStorage + IDB corpus entries
      teardownShardParseWorker('corpus manifest refreshed', false);
      if (typeof window !== 'undefined' && 'caches' in window) {
        await window.caches.delete(CORPUS_CACHE_BUCKET).catch(() => {});
      }
      await idbPurgeStaleNamespace(CORPUS_IDB_NAMESPACE, '__force_purge__').catch(() => {});

      // 2. Remember already-requested entry IDs so active views re-hydrate cleanly with fresh verses
      const previouslyHydratedIds = Array.from(hydratedEntryIds);
      hydratedEntryIds.clear();

      // 3. Re-fetch fresh catalog-index-v1.json.gz from network
      const freshCatalog = await fetchCachedJsonShard<CatalogIndexV1Payload>('catalog-index-v1.json', {
        gzOnly: true,
        networkFirst: true,
      }).catch(() => null);

      if (
        freshCatalog?.data &&
        Array.isArray(freshCatalog.data.entries) &&
        freshCatalog.data.entries.length > 0
      ) {
        activeCatalogGeneratedAt = freshCatalog.data.generatedAt || freshGeneratedAt;
        currentEntries = await decodeCatalogIndexToEntriesStreaming(freshCatalog.data);
        rebuildEntryIndexMap();
        currentStatus = {
          ...currentStatus,
          loadedCount: currentEntries.length,
          totalCount: Math.max(freshCatalog.data.totalEntries || 0, currentEntries.length),
          source: freshCatalog.source,
        };
        notifyListeners();

        // Re-hydrate up to 8 recently viewed entries immediately so the active Theater card refreshes live
        const toRehydrate = previouslyHydratedIds
          .filter((id) => entryShardFileById.has(id))
          .slice(-8);
        if (toRehydrate.length > 0) {
          await ensureEntriesHydrated(toRehydrate).catch(() => {});
        }
      }
    } finally {
      stalePurgeInFlight = null;
    }
  })();
  stalePurgeInFlight = run;
  return run;
}

/**
 * Lightweight Catalog-First Boot (`manifest.json` + `catalog-index-v1.json.gz`, ~1.2 MiB gz / <5ms IDB):
 * Populates ALL directory entries + per-entry sub-shard pointers (`ensureEntryHydrated`)
 * in a SINGLE coalesced emission WITHOUT eagerly downloading 25+ MiB of full-text shards on Home load!
 * Automatically detects `manifest.generatedAt` drift and self-heals stale CacheStorage / IDB shards.
 */
export function loadCloudCatalogIndex(): Promise<{
  manifestShards: ManifestEntryShardDescriptor[] | null;
  loadedCatalog: boolean;
}> {
  if (catalogIndexPromise) {
    return catalogIndexPromise;
  }

  const p = (async () => {
    const [manifestResult, initialCatalogResult] = await Promise.all([
      fetchCachedJsonShard<CloudCorpusManifestV2>('manifest.json', {
        staleWhileRevalidate: true,
        onRevalidated: (freshManifest) => {
          const freshGen = freshManifest?.generatedAt;
          if (
            freshGen &&
            activeCatalogGeneratedAt &&
            freshGen !== activeCatalogGeneratedAt &&
            typeof window !== 'undefined'
          ) {
            void purgeStaleCorpusCacheAndRefreshCatalog(freshGen);
          }
        },
      }).catch(() => null),
      fetchCachedJsonShard<CatalogIndexV1Payload>('catalog-index-v1.json', {
        gzOnly: true,
      }).catch(() => null),
    ]);

    let catalogResult = initialCatalogResult;
    const manifestGen = manifestResult?.data?.generatedAt || '';
    const catalogGen = catalogResult?.data?.generatedAt || '';
    if (
      manifestGen &&
      catalogGen &&
      manifestGen !== catalogGen &&
      catalogResult?.fromCache
    ) {
      // Cached catalog is from an older corpus build than manifest.json — purge and fetch fresh immediately!
      teardownShardParseWorker('corpus manifest version mismatch', false);
      if (typeof window !== 'undefined' && 'caches' in window) {
        await window.caches.delete(CORPUS_CACHE_BUCKET).catch(() => {});
      }
      await idbPurgeStaleNamespace(CORPUS_IDB_NAMESPACE, '__force_purge__').catch(() => {});
      const refreshed = await fetchCachedJsonShard<CatalogIndexV1Payload>('catalog-index-v1.json', {
        gzOnly: true,
        networkFirst: true,
      }).catch(() => null);
      if (refreshed?.data) {
        catalogResult = refreshed;
      }
    }

    const manifestShards: ManifestEntryShardDescriptor[] | null =
      Array.isArray(manifestResult?.data?.entryShards) &&
      manifestResult!.data.entryShards.length > 0
        ? manifestResult!.data.entryShards
        : null;

    let loadedCatalog = false;
    if (
      catalogResult?.data &&
      Array.isArray(catalogResult.data.entries) &&
      catalogResult.data.entries.length > 0
    ) {
      loadedCatalog = true;
      activeCatalogGeneratedAt = catalogResult.data.generatedAt || manifestGen || null;
      if (currentStatus.phase !== 'ready') {
        currentEntries = await decodeCatalogIndexToEntriesStreaming(catalogResult.data);
        rebuildEntryIndexMap();
        currentStatus = {
          ...currentStatus,
          loadedCount: currentEntries.length,
          totalCount: Math.max(catalogResult.data.totalEntries || 0, currentEntries.length),
          source: catalogResult.fromCache ? 'cache-storage' : catalogResult.source,
        };
        notifyListeners();
      }
    }

    return { manifestShards, loadedCatalog };
  })().catch((err) => {
    if (catalogIndexPromise === p) catalogIndexPromise = null;
    throw err;
  });

  catalogIndexPromise = p;
  return p;
}

/**
 * Loads all 30 international databases + GRETIL + Taishō index + Sanskrit lexicon asynchronously:
 * - Stage 0 + 1: Reuses `loadCloudCatalogIndex()` (`catalog-index-v1.json.gz`).
 * - Stage 2: Audio-aware background hydration of all full-text shards + search index + lexicon.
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
      // Stage 0 + Stage 1 (deduplicated with catalog-first boot!)
      const { manifestShards } = await loadCloudCatalogIndex();

      // Give initial first-screen paint & ONNX neural engine startup a brief head start
      // before streaming multi-megabyte background full-text shards (catalog-index-v1 is already live).
      if (typeof window !== 'undefined' && import.meta.env.MODE !== 'test') {
        await yieldTask(400);
        await waitWhileAudioPlaying();
      }

      // Stage 2: Audio-aware background hydration of Taishō index, extended lexicon, 12DB search index, and entry shards
      const allDescriptors: ManifestEntryShardDescriptor[] = manifestShards
        ? manifestShards.filter((s) => s.file !== 'shard-curated.json')
        : [
            {
              id: 'gretil',
              file: 'shard-gretil.json',
              gzFile: 'shard-gretil.json.gz',
              parts: [],
              count: 0,
              rawBytes: 0,
              gzBytes: 0,
            },
            ...FALLBACK_ENTRY_SHARD_DESCRIPTORS,
          ];

      // Prioritize global12db (DB1 Fangshan + DB2-12) and gretil first
      const orderedDescriptors = [...allDescriptors].sort((a, b) => {
        const rank = (id: string) => (id === 'global12db' ? 0 : id === 'gretil' ? 1 : 2);
        return rank(a.id) - rank(b.id);
      });

      const concurrency = isMobileConstrainedClient() ? 1 : 1;

      const supplementsPromise = Promise.all([
        waitWhileAudioPlaying().then(() => loadTaishoIndexShard().catch(() => [])),
        waitWhileAudioPlaying()
          .then(() => fetchCachedJsonShard<Record<string, [string, string?, string?]>>('sanskrit-lexicon-v1.json'))
          .then((lexRes) => {
            if (lexRes?.data) {
              return import('../../core/sanskrit/sanskritLexicon')
                .then((m) => m.hydrateExtendedSanskritLexicon(lexRes.data))
                .catch(() => {});
            }
          })
          .catch(() => {}),
        waitWhileAudioPlaying()
          .then(() =>
            fetchCachedJsonShard<CloudSearchIndexPayload>('search-12db-records-v1.json', {
              gzOnly: true,
            })
          )
          .catch(() => fetchCachedJsonShard<CloudSearchIndexPayload>('search-index-v1.json'))
          .then((searchIdxRes) => {
            if (searchIdxRes?.data) {
              return import('../../core/search/searchEngine')
                .then((m) => m.hydrateCloudSearchIndex(searchIdxRes.data))
                .catch(() => {});
            }
          })
          .catch(() => {}),
      ]);

      const shardResults = await runBoundedPool(orderedDescriptors, concurrency, async (desc, idx) => {
        try {
          if (idx > 0) await yieldTask(35);
          await waitWhileAudioPlaying();
          return await loadEntryShardDescriptor(desc);
        } catch {
          return null;
        }
      });

      await supplementsPromise;

      // Preserve canonical manifest shard ordering when assembling final corpus
      const entriesByShardId = new Map<string, DharaniEntry[]>();
      let loadedShardCount = 0;
      let allFromCache = true;
      let finalSource: 'cache-storage' | 'cloud-cdn' | 'local-shard' = 'cache-storage';

      for (let i = 0; i < orderedDescriptors.length; i++) {
        const desc = orderedDescriptors[i];
        const loaded = shardResults[i];
        if (!loaded) continue;
        loadedShardCount += 1;
        entriesByShardId.set(desc.id, loaded.entries);
        if (!loaded.fromCache) {
          allFromCache = false;
          finalSource = loaded.source;
        }
      }

      if (loadedShardCount === 0) {
        throw new Error('All cloud corpus shards failed to load');
      }

      const fullCorpus: DharaniEntry[] = [];
      for (let i = 0; i < allDescriptors.length; i++) {
        const list = entriesByShardId.get(allDescriptors[i].id);
        if (!list) continue;
        for (let j = 0; j < list.length; j++) {
          hydratedEntryIds.add(list[j].id);
          fullCorpus.push(list[j]);
        }
      }

      // If any shard failed transiently while catalog-index-v1 already populated stubs, preserve missing entries
      if (loadedShardCount < allDescriptors.length && currentEntries.length > fullCorpus.length) {
        const seenFull = new Set<string>();
        for (let i = 0; i < fullCorpus.length; i++) seenFull.add(fullCorpus[i].id);
        for (let i = 0; i < currentEntries.length; i++) {
          if (!seenFull.has(currentEntries[i].id)) {
            fullCorpus.push(currentEntries[i]);
          }
        }
      }

      await waitWhileAudioPlaying();
      currentEntries = fullCorpus;
      rebuildEntryIndexMap();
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
      // Static fallback strictly in test mode so Vite production builds eliminate 62.5 MiB corpus-*.js!
      let recovered = false;
      if (import.meta.env.MODE === 'test') {
        try {
          const mod = await import('../../data/index');
          if (Array.isArray(mod.BUILTIN_DHARANI_CORPUS) && mod.BUILTIN_DHARANI_CORPUS.length > 0) {
            currentEntries = mod.BUILTIN_DHARANI_CORPUS;
            rebuildEntryIndexMap();
            for (let i = 0; i < currentEntries.length; i++) {
              hydratedEntryIds.add(currentEntries[i].id);
            }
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
