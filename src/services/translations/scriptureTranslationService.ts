/**
 * src/services/translations/scriptureTranslationService.ts
 *
 * Pure Static Pre-Built Scripture Translation Database Client (Contract 2).
 *
 * Loads versioned pre-built gzipped JSON shards exclusively from static CDN mirrors:
 *   - `translations/manifest.json.gz`
 *   - `translations/<lang>/<col>/<canonId>.json.gz`
 * backed by browser `CacheStorage` (`sarva-scripture-translations-v1`) and bounded
 * in-memory caching. Performs strictly read-only static fetches — zero dynamic
 * backend inference calls.
 */
import { HF_CORPUS_CDN_BASE } from '../corpus/cloudCorpusService';
import {
  isStaticDbScriptureLangCode,
  isValidScriptureLangCode,
  type ScriptureLangCode,
} from '../../core/translations/languageCatalog';

export interface TranslationManifest {
  version: string;
  generatedAt: string;
  models: Record<string, string>;
  languages: string[];
  scriptures: Record<string, string[]>;
  counts: Record<string, number>;
}

export interface DharaniPhoneticEntry {
  paraIndex: number;
  source: string;
  matchedEntryId: string;
  sanskritIast: string;
  ipa: string;
  localScript: string;
  localLabel: string;
}

export interface ScriptureTranslationFile {
  id: string;
  lang: string;
  title: string;
  byline?: string;
  model: string;
  standard: string;
  generatedAt: string;
  qaScore?: number;
  paragraphs: Array<[kind: 'h' | 't' | 'd', text: string]>;
  dharaniPhonetics?: Record<string, DharaniPhoneticEntry>;
}

export type ScriptureTranslationLoadResult =
  | { status: 'ready'; data: ScriptureTranslationFile }
  | { status: 'unavailable'; reason: string }
  | { status: 'error'; message: string };

export const TRANSLATIONS_CDN_BASE = HF_CORPUS_CDN_BASE.replace(/\/corpus$/, '/translations');

export const TRANSLATION_BASES = [
  '/hf-cdn/translations',
  '/translations',
  TRANSLATIONS_CDN_BASE,
] as const;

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

function getRuntimeTranslationBases(): readonly string[] {
  if (isStaticHfSpaceHost()) {
    return [TRANSLATIONS_CDN_BASE];
  }
  return TRANSLATION_BASES;
}

export const TRANSLATIONS_CACHE_BUCKET = 'sarva-scripture-translations-v1';
const TRANSLATIONS_CACHE_KEY_PREFIX = '/_translations_cache_v1/';
const MANIFEST_CACHE_KEY = `${TRANSLATIONS_CACHE_KEY_PREFIX}manifest.json.gz`;
const MAX_MEMORY_CACHE_ENTRIES = 60;
export const TRANSLATION_FETCH_TIMEOUT_MS = 12_000;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Matches 100% of canonical CBETA scripture IDs across all 26 collections
 * (including 3-digit volume IDs like `GA000na001` and letter-prefixed/suffixed
 * numbers like `B00na001`, `J01nA042`, `T20n1113B`, `ZW11na064`).
 */
const STRICT_CBETA_CANON_ID_RE = /^([A-Z]{1,3})(\d{2,3})n([A-Za-z]?\d{3,4}[A-Za-z]?)$/;
const PATH_TRAVERSAL_OR_UNSAFE_RE = /[\/\\.%?#\x00-\x1f\x7f]/;
const GENUINE_JSON_CT_RE = /\b(?:application\/json|[^;\s]+\+json)\b/i;

export interface ParsedCanonicalScriptureId {
  canonId: string;
  collection: string;
}

/**
 * Normalize optional `canon:` / `canon-scripture-` prefix and strictly validate
 * against the CBETA canonical scripture ID grammar. Preserves exact case for
 * case-sensitive CDN paths. Returns `null` for non-CBETA or unsafe IDs.
 */
export function parseCanonicalScriptureId(rawId: string): ParsedCanonicalScriptureId | null {
  if (typeof rawId !== 'string') return null;
  const trimmed = rawId.trim();
  if (!trimmed || PATH_TRAVERSAL_OR_UNSAFE_RE.test(trimmed)) return null;
  const bare = trimmed.replace(/^(?:canon:|canon-scripture-)/, '');
  if (!bare || DANGEROUS_KEYS.has(bare)) return null;
  const match = STRICT_CBETA_CANON_ID_RE.exec(bare);
  if (!match) return null;
  return { canonId: bare, collection: match[1] };
}

function isUnsafeScriptureIdInput(rawId: unknown): boolean {
  if (typeof rawId !== 'string') return true;
  const trimmed = rawId.trim();
  if (!trimmed) return false;
  if (PATH_TRAVERSAL_OR_UNSAFE_RE.test(trimmed)) return true;
  const bare = trimmed.replace(/^(?:canon:|canon-scripture-)/, '');
  if (DANGEROUS_KEYS.has(trimmed) || DANGEROUS_KEYS.has(bare)) return true;
  if (bare.includes(':')) return true;
  return false;
}

function getCacheStorage(): CacheStorage | null {
  try {
    if (typeof caches !== 'undefined' && caches) {
      return caches;
    }
    if (typeof window !== 'undefined' && 'caches' in window && window.caches) {
      return window.caches;
    }
  } catch {
    // Restricted or sandboxed browser environment
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function hasDangerousOwnKey(value: unknown, depth = 0): boolean {
  if (depth > 12 || !value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (hasDangerousOwnKey(value[i], depth + 1)) return true;
    }
    return false;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (DANGEROUS_KEYS.has(key)) return true;
    if (hasDangerousOwnKey(obj[key], depth + 1)) return true;
  }
  return false;
}

class HtmlSpaFallbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HtmlSpaFallbackError';
  }
}

async function gunzipJsonStrict(resp: Response): Promise<unknown> {
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) {
    throw new HtmlSpaFallbackError('HTML fallback returned instead of static translation JSON/gzip');
  }
  const buf = new Uint8Array(await resp.arrayBuffer());
  if (buf.length < 2) {
    throw new Error('Empty static translation payload');
  }

  // Gzip magic bytes (0x1f 0x8b)
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream is unavailable in this runtime');
    }
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([buf]).stream().pipeThrough(ds);
    const text = await new Response(stream).text();
    if (text.trimStart().startsWith('<')) {
      throw new HtmlSpaFallbackError('HTML payload inside gzip response');
    }
    return JSON.parse(text) as unknown;
  }

  // Uncompressed fallback: require genuine JSON Content-Type
  if (!GENUINE_JSON_CT_RE.test(ct)) {
    throw new Error(`Unexpected Content-Type for uncompressed translation payload: ${ct || 'none'}`);
  }
  const rawStr = new TextDecoder().decode(buf);
  if (rawStr.trimStart().startsWith('<')) {
    throw new HtmlSpaFallbackError('HTML markup returned in JSON response');
  }
  return JSON.parse(rawStr) as unknown;
}

function parseAndSanitizeManifest(raw: unknown): TranslationManifest | null {
  if (!isPlainObject(raw) || hasDangerousOwnKey(raw)) return null;
  const normalizedVersion = normalizeManifestVersion(
    typeof raw.version === 'string' ? raw.version : null
  );
  if (!normalizedVersion) return null;
  if (raw.generatedAt !== undefined && typeof raw.generatedAt !== 'string') return null;
  if (
    !Array.isArray(raw.languages) ||
    !raw.languages.every(
      (lang) => typeof lang === 'string' && lang.trim().length > 0 && !DANGEROUS_KEYS.has(lang)
    )
  ) {
    return null;
  }
  if (!isPlainObject(raw.scriptures)) return null;

  const cleanScriptures: Record<string, string[]> = Object.create(null);
  for (const [id, langs] of Object.entries(raw.scriptures)) {
    if (DANGEROUS_KEYS.has(id)) return null;
    if (
      !Array.isArray(langs) ||
      !langs.every(
        (l) => typeof l === 'string' && l.trim().length > 0 && !DANGEROUS_KEYS.has(l)
      )
    ) {
      return null;
    }
    cleanScriptures[id] = [...langs];
  }

  const cleanModels: Record<string, string> = Object.create(null);
  if (raw.models !== undefined) {
    if (!isPlainObject(raw.models)) return null;
    for (const [k, v] of Object.entries(raw.models)) {
      if (DANGEROUS_KEYS.has(k) || typeof v !== 'string') return null;
      cleanModels[k] = v;
    }
  }

  const cleanCounts: Record<string, number> = Object.create(null);
  if (raw.counts !== undefined) {
    if (!isPlainObject(raw.counts)) return null;
    for (const [k, v] of Object.entries(raw.counts)) {
      if (DANGEROUS_KEYS.has(k) || typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
        return null;
      }
      cleanCounts[k] = v;
    }
  }

  return {
    version: normalizedVersion,
    generatedAt: typeof raw.generatedAt === 'string' ? raw.generatedAt : '',
    models: cleanModels,
    languages: [...(raw.languages as string[])],
    scriptures: cleanScriptures,
    counts: cleanCounts,
  };
}

function parseAndSanitizeTranslationFile(
  raw: unknown,
  expectedId: string,
  expectedLang: string
): ScriptureTranslationFile | null {
  if (!isPlainObject(raw) || hasDangerousOwnKey(raw)) return null;
  if (raw.id !== expectedId || raw.lang !== expectedLang) return null;
  if (typeof raw.title !== 'string') return null;
  if (raw.byline !== undefined && typeof raw.byline !== 'string') return null;
  if (typeof raw.model !== 'string' || raw.model.trim().length === 0) return null;
  if (typeof raw.standard !== 'string' || raw.standard.trim().length === 0) return null;
  if (typeof raw.generatedAt !== 'string') return null;
  if (
    raw.qaScore !== undefined &&
    (typeof raw.qaScore !== 'number' ||
      !Number.isFinite(raw.qaScore) ||
      raw.qaScore < 0 ||
      raw.qaScore > 100)
  ) {
    return null;
  }
  if (!Array.isArray(raw.paragraphs)) return null;

  const cleanParagraphs: Array<['h' | 't' | 'd', string]> = [];
  for (let i = 0; i < raw.paragraphs.length; i++) {
    const item = raw.paragraphs[i];
    if (!Array.isArray(item) || item.length !== 2) return null;
    const [kind, text] = item;
    if ((kind !== 'h' && kind !== 't' && kind !== 'd') || typeof text !== 'string') {
      return null;
    }
    cleanParagraphs.push([kind, text]);
  }

  const sanitized: ScriptureTranslationFile = {
    id: raw.id,
    lang: raw.lang,
    title: raw.title,
    model: raw.model,
    standard: raw.standard,
    generatedAt: raw.generatedAt,
    paragraphs: cleanParagraphs,
  };
  if (raw.byline !== undefined) {
    sanitized.byline = raw.byline;
  }
  if (raw.qaScore !== undefined) {
    sanitized.qaScore = raw.qaScore;
  }
  if (raw.dharaniPhonetics !== undefined && isPlainObject(raw.dharaniPhonetics)) {
    const cleanPhonetics: Record<string, DharaniPhoneticEntry> = Object.create(null);
    let count = 0;
    for (const [k, v] of Object.entries(raw.dharaniPhonetics)) {
      if (DANGEROUS_KEYS.has(k) || !/^\d+$/.test(k) || !isPlainObject(v)) continue;
      if (
        typeof v.source === 'string' &&
        typeof v.sanskritIast === 'string' &&
        typeof v.ipa === 'string' &&
        typeof v.localScript === 'string' &&
        typeof v.localLabel === 'string'
      ) {
        cleanPhonetics[k] = {
          paraIndex: typeof v.paraIndex === 'number' && Number.isFinite(v.paraIndex) ? v.paraIndex : Number(k),
          source: v.source,
          matchedEntryId: typeof v.matchedEntryId === 'string' ? v.matchedEntryId : '',
          sanskritIast: v.sanskritIast,
          ipa: v.ipa,
          localScript: v.localScript,
          localLabel: v.localLabel,
        };
        count += 1;
      }
    }
    if (count > 0) {
      sanitized.dharaniPhonetics = cleanPhonetics;
    }
  }
  return sanitized;
}

// ── Module-Level State (Bounded Memory Cache + In-Flight Deduplication) ────

let manifestCache: TranslationManifest | null = null;
let manifestLoadedFromNetwork = false;
let manifestRequestSeq = 0;
let manifestCommitSeq = 0;
let manifestCacheOpSeq = 0;
let manifestClearSeq = 0;
let manifestBucketDeleteSeq = 0;
let pendingBucketDeleteCount = 0;
let manifestInFlight: Promise<TranslationManifest | null> | null = null;
const translationMemoryCache = new Map<string, ScriptureTranslationFile>();
const translationInFlight = new Map<string, Promise<ScriptureTranslationLoadResult>>();

export interface LoadTranslationManifestOptions {
  forceRefresh?: boolean;
  /** Optional per-mirror fetch timeout in ms (default: `TRANSLATION_FETCH_TIMEOUT_MS`). */
  timeoutMs?: number;
}

export interface LoadScriptureTranslationOptions {
  version?: string | null;
  /** Optional per-mirror fetch timeout in ms (default: `TRANSLATION_FETCH_TIMEOUT_MS`). */
  timeoutMs?: number;
}

function resolveFetchTimeoutMs(raw?: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return TRANSLATION_FETCH_TIMEOUT_MS;
}

/**
 * Bound every mirror `fetch()` with an `AbortController` timeout so a stalled proxy/CDN
 * mirror reliably fails over to the next mirror instead of hanging indefinitely.
 */
async function fetchWithTimeout(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number
): Promise<Response> {
  if (typeof AbortController !== 'function') {
    return init ? await fetch(url, init) : await fetch(url);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(url, init ? { ...init, signal: controller.signal } : { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function normalizeManifestVersion(version: string | null | undefined): string | null {
  if (typeof version !== 'string') return null;
  const trimmed = version.trim();
  if (trimmed.length === 0) return null;
  try {
    encodeURIComponent(trimmed);
  } catch {
    return null;
  }
  return trimmed;
}

function toVersionCacheSegment(version: string): string {
  // Never emit WHATWG URL dot-segments (`.` / `..` / `%2E` / `%2E%2E`), which browsers'
  // CacheStorage (`new Request(key)`) normalize and collapse out of `/_translations_cache_v1/`.
  // Because `encodeURIComponent` encodes `%` as `%25`, `'v_%2E'` / `'v_%2E%2E'` are bijective
  // and cannot collide with any real version string while keeping normal semvers (e.g. `1.1.0`) intact.
  if (version === '.') return 'v_%2E';
  if (version === '..') return 'v_%2E%2E';
  return encodeURIComponent(version);
}

export function buildTranslationShardCacheKey(
  relPath: string,
  version?: string | null
): string {
  const norm = normalizeManifestVersion(version);
  return norm
    ? `${TRANSLATIONS_CACHE_KEY_PREFIX}${toVersionCacheSegment(norm)}/${relPath}`
    : `${TRANSLATIONS_CACHE_KEY_PREFIX}${relPath}`;
}

export function buildTranslationShardUrl(
  base: string,
  relPath: string,
  version?: string | null
): string {
  const norm = normalizeManifestVersion(version);
  return norm ? `${base}/${relPath}?v=${encodeURIComponent(norm)}` : `${base}/${relPath}`;
}

export function getCachedTranslationManifest(): TranslationManifest | null {
  return manifestCache;
}

export function getCachedTranslationManifestVersion(): string | null {
  return manifestCache?.version ?? null;
}

function putMemoryCache(key: string, data: ScriptureTranslationFile): void {
  if (translationMemoryCache.has(key)) {
    translationMemoryCache.delete(key);
  }
  translationMemoryCache.set(key, data);
  if (translationMemoryCache.size > MAX_MEMORY_CACHE_ENTRIES) {
    const oldestKey = translationMemoryCache.keys().next().value;
    if (oldestKey !== undefined) {
      translationMemoryCache.delete(oldestKey);
    }
  }
}

async function openTranslationsCacheSafe(): Promise<Cache | null> {
  const storage = getCacheStorage();
  if (!storage || typeof storage.open !== 'function') return null;
  try {
    return await Promise.resolve(storage.open(TRANSLATIONS_CACHE_BUCKET));
  } catch {
    return null;
  }
}

async function readValidatedFromCache<T>(
  cache: Cache | null,
  cacheKey: string,
  parseFn: (raw: unknown) => T | null
): Promise<T | null> {
  if (!cache || typeof cache.match !== 'function') return null;
  try {
    const hit = await Promise.resolve(cache.match(cacheKey));
    if (!hit) return null;
    const parsed = await gunzipJsonStrict(hit);
    return parseFn(parsed);
  } catch {
    return null;
  }
}

async function writeToCacheSafe(
  cache: Cache | null,
  cacheKey: string,
  responseClone: Response | null
): Promise<void> {
  if (!cache || !responseClone || typeof cache.put !== 'function') return;
  try {
    await Promise.resolve(cache.put(cacheKey, responseClone));
  } catch {
    // Ignore synchronous or asynchronous CacheStorage quota/security failures
  }
}

function extractCacheEntryPathname(entry: unknown): string | null {
  const raw =
    typeof entry === 'string'
      ? entry
      : entry &&
          typeof entry === 'object' &&
          'url' in entry &&
          typeof (entry as { url: unknown }).url === 'string'
        ? (entry as { url: string }).url
        : '';
  if (!raw) return null;
  if (raw.startsWith('/')) {
    return raw.split(/[?#]/, 1)[0];
  }
  try {
    return new URL(raw).pathname;
  } catch {
    return null;
  }
}

async function reconcileManifestCacheEntry(
  staleCache: Cache | null,
  startClearSeq: number,
  openBucketDeleteSeq: number
): Promise<Cache | null> {
  if (!staleCache) return null;
  let targetCache: Cache = staleCache;
  let targetBucketDeleteSeq = openBucketDeleteSeq;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const snapCommitSeq = manifestCommitSeq;
    const snapClearSeq = manifestClearSeq;
    const latestManifest = manifestCache;
    let overlappedOp = false;
    if (latestManifest !== null) {
      if (manifestBucketDeleteSeq !== targetBucketDeleteSeq) {
        const nextBucketDeleteSeq = manifestBucketDeleteSeq;
        const refreshedCache = await openTranslationsCacheSafe();
        targetBucketDeleteSeq = nextBucketDeleteSeq;
        if (refreshedCache) {
          targetCache = refreshedCache;
        }
        if (
          manifestCommitSeq !== snapCommitSeq ||
          manifestCache !== latestManifest ||
          manifestClearSeq !== snapClearSeq ||
          manifestBucketDeleteSeq !== targetBucketDeleteSeq
        ) {
          continue;
        }
      }
      const opSeq = ++manifestCacheOpSeq;
      try {
        const repairResp = new Response(JSON.stringify(latestManifest), {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        });
        await writeToCacheSafe(targetCache, MANIFEST_CACHE_KEY, repairResp);
      } catch {
        // Ignore Response construction / serialization errors
      } finally {
        overlappedOp = manifestCacheOpSeq !== opSeq;
        manifestCacheOpSeq += 1;
      }
    } else if (snapClearSeq !== startClearSeq && typeof targetCache.delete === 'function') {
      const opSeq = ++manifestCacheOpSeq;
      try {
        await Promise.resolve(targetCache.delete(MANIFEST_CACHE_KEY));
      } catch {
        // Ignore CacheStorage.delete errors during reconciliation
      } finally {
        overlappedOp = manifestCacheOpSeq !== opSeq;
        manifestCacheOpSeq += 1;
      }
    }
    if (
      manifestCommitSeq === snapCommitSeq &&
      manifestCache === latestManifest &&
      manifestClearSeq === snapClearSeq &&
      !overlappedOp &&
      (latestManifest === null || manifestBucketDeleteSeq === targetBucketDeleteSeq)
    ) {
      break;
    }
  }
  return targetCache;
}

async function evictStaleTranslationCacheEntries(
  cache: Cache | null,
  activeVersion: string,
  shouldContinue?: () => boolean
): Promise<number> {
  const norm = normalizeManifestVersion(activeVersion);
  if (
    !norm ||
    !cache ||
    typeof cache.keys !== 'function' ||
    typeof cache.delete !== 'function'
  ) {
    return 0;
  }
  let evicted = 0;
  try {
    const activePrefix = `${TRANSLATIONS_CACHE_KEY_PREFIX}${toVersionCacheSegment(norm)}/`;
    const entries = await Promise.resolve(cache.keys());
    for (const entry of entries) {
      if (shouldContinue && !shouldContinue()) break;
      const pathname = extractCacheEntryPathname(entry);
      if (!pathname || !pathname.startsWith(TRANSLATIONS_CACHE_KEY_PREFIX)) continue;
      if (pathname === MANIFEST_CACHE_KEY) continue;
      if (pathname.startsWith(activePrefix)) continue;
      try {
        const deleted = await Promise.resolve(cache.delete(entry as RequestInfo));
        if (deleted) evicted += 1;
      } catch {
        // Ignore individual entry delete errors
      }
    }
  } catch {
    // Ignore restricted/throwing CacheStorage.keys() or encoding errors
  }
  return evicted;
}

/**
 * Reset in-memory caches and in-flight maps (for deterministic unit testing).
 */
export function resetTranslationServiceState(): void {
  manifestRequestSeq += 1;
  manifestCommitSeq += 1;
  manifestCacheOpSeq += 1;
  manifestClearSeq += 1;
  manifestCache = null;
  manifestLoadedFromNetwork = false;
  manifestInFlight = null;
  translationMemoryCache.clear();
  translationInFlight.clear();
}

/**
 * Clear both in-memory translation state and the browser CacheStorage bucket.
 */
export async function clearTranslationCaches(): Promise<void> {
  resetTranslationServiceState();
  const clearSeq = manifestClearSeq;
  const storage = getCacheStorage();
  if (storage && typeof storage.delete === 'function') {
    pendingBucketDeleteCount += 1;
    try {
      await Promise.resolve(storage.delete(TRANSLATIONS_CACHE_BUCKET));
    } catch {
      // Ignore restricted CacheStorage delete failures
    } finally {
      pendingBucketDeleteCount -= 1;
      manifestBucketDeleteSeq += 1;
      manifestCacheOpSeq += 1;
    }
    if (manifestCache !== null) {
      const postDeleteBucketSeq = manifestBucketDeleteSeq;
      const liveCache = await openTranslationsCacheSafe();
      await reconcileManifestCacheEntry(liveCache, clearSeq, postDeleteBucketSeq);
    }
  }
}

/**
 * Load the static pre-built translation database manifest (`translations/manifest.json.gz`).
 * Fetches network-first (`cache: 'no-cache'`, preserving query-free URL) so upgraded
 * datasets (e.g., v1.0.0 -> v1.1.0) are discovered immediately and stale shard entries
 * are evicted from CacheStorage, while falling back to CacheStorage cleanly offline.
 */
export function loadTranslationManifest(
  options?: LoadTranslationManifestOptions
): Promise<TranslationManifest | null> {
  const forceRefresh = options?.forceRefresh === true;
  if (!forceRefresh && manifestCache && manifestLoadedFromNetwork) {
    return Promise.resolve(manifestCache);
  }
  if (!forceRefresh && manifestInFlight) {
    return manifestInFlight;
  }

  const reqSeq = ++manifestRequestSeq;
  const startClearSeq = manifestClearSeq;
  const timeoutMs = resolveFetchTimeoutMs(options?.timeoutMs);
  const isLatest = (): boolean => reqSeq === manifestRequestSeq;

  const work = (async (): Promise<TranslationManifest | null> => {
    let openBucketDeleteSeq = manifestBucketDeleteSeq;
    let cache = await openTranslationsCacheSafe();

    for (const base of getRuntimeTranslationBases()) {
      const url = `${base}/manifest.json.gz`;
      try {
        const resp = await fetchWithTimeout(url, { cache: 'no-cache' }, timeoutMs);
        if (!resp.ok) continue;

        let cloneForCache: Response | null = null;
        if (cache && typeof resp.clone === 'function') {
          try {
            cloneForCache = resp.clone();
          } catch {
            cloneForCache = null;
          }
        }

        const raw = await gunzipJsonStrict(resp);
        const sanitized = parseAndSanitizeManifest(raw);
        if (!sanitized) continue;

        if (!isLatest()) {
          return manifestCache ?? sanitized;
        }
        for (
          let reopen = 0;
          reopen < 2 && manifestBucketDeleteSeq !== openBucketDeleteSeq;
          reopen += 1
        ) {
          const nextBucketDeleteSeq = manifestBucketDeleteSeq;
          const refreshedCache = await openTranslationsCacheSafe();
          if (!isLatest()) {
            return manifestCache ?? sanitized;
          }
          openBucketDeleteSeq = nextBucketDeleteSeq;
          if (refreshedCache) {
            cache = refreshedCache;
          }
        }
        const prevVersion = manifestCache?.version ?? null;
        const writeOpSeq = ++manifestCacheOpSeq;
        await writeToCacheSafe(cache, MANIFEST_CACHE_KEY, cloneForCache);
        const overlappedManifestCacheOp = manifestCacheOpSeq !== writeOpSeq;
        manifestCacheOpSeq += 1;
        if (!isLatest()) {
          if (cloneForCache) {
            await reconcileManifestCacheEntry(cache, startClearSeq, openBucketDeleteSeq);
          }
          return manifestCache ?? sanitized;
        }
        manifestCache = sanitized;
        manifestLoadedFromNetwork = true;
        manifestCommitSeq += 1;
        if (prevVersion !== sanitized.version) {
          translationMemoryCache.clear();
        }
        if (
          cloneForCache &&
          (overlappedManifestCacheOp || manifestBucketDeleteSeq !== openBucketDeleteSeq)
        ) {
          cache = await reconcileManifestCacheEntry(cache, startClearSeq, openBucketDeleteSeq);
          openBucketDeleteSeq = manifestBucketDeleteSeq;
          if (!isLatest()) {
            return manifestCache ?? sanitized;
          }
        }
        await evictStaleTranslationCacheEntries(cache, sanitized.version, isLatest);
        return sanitized;
      } catch {
        // Try next static mirror
      }
    }

    if (!isLatest()) {
      return manifestCache;
    }
    if (manifestCache) {
      manifestLoadedFromNetwork = false;
      return manifestCache;
    }
    let offlineCache: Cache | null = null;
    let readBucketDeleteSeq = openBucketDeleteSeq;
    if (pendingBucketDeleteCount === 0) {
      if (manifestBucketDeleteSeq === openBucketDeleteSeq) {
        offlineCache = cache;
      } else {
        const storage = getCacheStorage();
        if (storage && typeof storage.has === 'function') {
          try {
            const exists = await Promise.resolve(storage.has(TRANSLATIONS_CACHE_BUCKET));
            if (
              exists &&
              isLatest() &&
              !manifestCache &&
              pendingBucketDeleteCount === 0
            ) {
              readBucketDeleteSeq = manifestBucketDeleteSeq;
              const refreshed = await openTranslationsCacheSafe();
              if (
                refreshed &&
                isLatest() &&
                !manifestCache &&
                pendingBucketDeleteCount === 0 &&
                manifestBucketDeleteSeq === readBucketDeleteSeq
              ) {
                offlineCache = refreshed;
              }
            }
          } catch {
            offlineCache = null;
          }
        }
      }
    }
    if (!isLatest()) {
      return manifestCache;
    }
    if (manifestCache) {
      manifestLoadedFromNetwork = false;
      return manifestCache;
    }
    const cachedManifest = await readValidatedFromCache(
      offlineCache,
      MANIFEST_CACHE_KEY,
      parseAndSanitizeManifest
    );
    if (!isLatest()) {
      return manifestCache;
    }
    if (manifestCache) {
      manifestLoadedFromNetwork = false;
      return manifestCache;
    }
    if (pendingBucketDeleteCount > 0 || manifestBucketDeleteSeq !== readBucketDeleteSeq) {
      return null;
    }
    if (cachedManifest) {
      manifestCache = cachedManifest;
      manifestLoadedFromNetwork = false;
      manifestCommitSeq += 1;
      translationMemoryCache.clear();
      return cachedManifest;
    }
    return null;
  })().finally(() => {
    if (manifestInFlight === work) {
      manifestInFlight = null;
    }
  });

  manifestInFlight = work;
  return work;
}

/**
 * Prototype-safe query of which pre-built static-DB language codes are available
 * for a given canonical scripture ID according to `manifest.json.gz`.
 */
export function getAvailableLanguagesForScripture(
  manifest: TranslationManifest | null | undefined,
  scriptureId: string
): ScriptureLangCode[] {
  if (!manifest || !isPlainObject(manifest.scriptures)) return [];
  const parsed = parseCanonicalScriptureId(scriptureId);
  if (!parsed) return [];
  const { canonId } = parsed;
  if (DANGEROUS_KEYS.has(canonId)) return [];
  if (!Object.prototype.hasOwnProperty.call(manifest.scriptures, canonId)) return [];

  const list = manifest.scriptures[canonId];
  if (!Array.isArray(list)) return [];

  const seen = new Set<ScriptureLangCode>();
  const out: ScriptureLangCode[] = [];
  for (let i = 0; i < list.length; i++) {
    const code = list[i];
    if (isStaticDbScriptureLangCode(code) && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

/**
 * Load a single pre-built static scripture translation file
 * (`translations/<lang>/<col>/<canonId>.json.gz`) from CacheStorage or the
 * 3-mirror static CDN fallback chain.
 *
 * Strictly validates both `scriptureId` and `lang` before performing any network
 * request and rejects HTML SPA fallbacks, malformed payloads, prototype pollution,
 * and ID/lang mismatches without ever poisoning `CacheStorage`.
 */
export function loadScriptureTranslation(
  scriptureId: string,
  lang: string,
  options?: LoadScriptureTranslationOptions
): Promise<ScriptureTranslationLoadResult> {
  // 1. Validate `lang` strictly against the 30-mode catalog allowlist
  if (!isValidScriptureLangCode(lang)) {
    return Promise.resolve({
      status: 'error',
      message: 'Unsupported scripture translation language code',
    });
  }
  if (!isStaticDbScriptureLangCode(lang)) {
    // `'original'` and `'lzh-Hans'` are local instant modes — 0 network calls
    return Promise.resolve({
      status: 'unavailable',
      reason: 'local-mode',
    });
  }

  // 2. Reject path traversal, unsafe characters, or prototype keys with 0 network calls
  if (isUnsafeScriptureIdInput(scriptureId)) {
    return Promise.resolve({
      status: 'error',
      message: 'Invalid scripture identifier',
    });
  }

  const parsedId = parseCanonicalScriptureId(scriptureId);
  if (!parsedId) {
    // Benign non-CBETA identifier (e.g. GRETIL Sanskrit / empty string) — 0 network calls
    return Promise.resolve({
      status: 'unavailable',
      reason: 'non-cbeta-scripture',
    });
  }

  const { canonId, collection } = parsedId;
  const explicitVersion = normalizeManifestVersion(options?.version);
  const startManifestSeq = manifestRequestSeq;
  const startManifestCommitSeq = manifestCommitSeq;
  const syncVersion = explicitVersion ?? manifestCache?.version ?? null;
  const inFlightKey = `${syncVersion ?? ''}:${lang}:${canonId}`;

  ensureScriptFontLoaded(lang);

  const memHit = translationMemoryCache.get(inFlightKey);
  if (memHit) {
    // True LRU: promote hit to most-recently-used position
    translationMemoryCache.delete(inFlightKey);
    translationMemoryCache.set(inFlightKey, memHit);
    return Promise.resolve({ status: 'ready', data: memHit });
  }

  const existingInFlight = translationInFlight.get(inFlightKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const relPath = `${lang}/${collection}/${canonId}.json.gz`;

  const work = (async (): Promise<ScriptureTranslationLoadResult> => {
    const cache = await openTranslationsCacheSafe();

    let baselineCommitSeq = startManifestCommitSeq;
    let resolvedVersion = syncVersion;
    if (!resolvedVersion && manifestInFlight) {
      try {
        const inFlightManifest = await manifestInFlight;
        const inFlightVer = normalizeManifestVersion(inFlightManifest?.version);
        if (inFlightVer) {
          resolvedVersion = inFlightVer;
          if (manifestCache && manifestCache.version === inFlightVer) {
            baselineCommitSeq = manifestCommitSeq;
          }
        }
      } catch {
        // Ignore in-flight manifest errors; fall back to local peek or unversioned
      }
    }
    if (!resolvedVersion) {
      const localCachedManifest = await readValidatedFromCache(
        cache,
        MANIFEST_CACHE_KEY,
        parseAndSanitizeManifest
      );
      resolvedVersion = normalizeManifestVersion(localCachedManifest?.version);
    }

    const isStillCurrentVersion = (): boolean => {
      if (explicitVersion !== null) {
        return (
          manifestCommitSeq === startManifestCommitSeq &&
          manifestRequestSeq === startManifestSeq
        );
      }
      return (
        manifestCommitSeq === baselineCommitSeq &&
        (!manifestCache || manifestCache.version === resolvedVersion)
      );
    };

    const effectiveMemKey = `${resolvedVersion ?? ''}:${lang}:${canonId}`;
    if (effectiveMemKey !== inFlightKey) {
      const deferredMemHit = translationMemoryCache.get(effectiveMemKey);
      if (deferredMemHit) {
        return { status: 'ready', data: deferredMemHit };
      }
    }

    const cacheKey = buildTranslationShardCacheKey(relPath, resolvedVersion);

    const cachedFile = await readValidatedFromCache(cache, cacheKey, (raw) =>
      parseAndSanitizeTranslationFile(raw, canonId, lang)
    );
    if (cachedFile) {
      if (isStillCurrentVersion()) {
        putMemoryCache(effectiveMemKey, cachedFile);
      }
      return { status: 'ready', data: cachedFile };
    }

    let sawNotFound = false;
    let authoritativeNotFound = false;
    let sawHardError = false;
    let authoritativeHardError = false;
    let lastError = '';

    const timeoutMs = resolveFetchTimeoutMs(options?.timeoutMs);

    const bases = getRuntimeTranslationBases();
    for (let i = 0; i < bases.length; i++) {
      const base = bases[i];
      const isAuthoritative = base === TRANSLATIONS_CDN_BASE || i === bases.length - 1;
      const url = buildTranslationShardUrl(base, relPath, resolvedVersion);

      try {
        const resp = await fetchWithTimeout(url, undefined, timeoutMs);
        if (resp.status === 404) {
          sawNotFound = true;
          if (isAuthoritative) authoritativeNotFound = true;
          continue;
        }
        if (!resp.ok) {
          sawHardError = true;
          if (isAuthoritative) authoritativeHardError = true;
          lastError = `HTTP ${resp.status}`;
          continue;
        }

        let cloneForCache: Response | null = null;
        if (cache && typeof resp.clone === 'function') {
          try {
            cloneForCache = resp.clone();
          } catch {
            cloneForCache = null;
          }
        }

        const raw = await gunzipJsonStrict(resp);
        const sanitized = parseAndSanitizeTranslationFile(raw, canonId, lang);
        if (!sanitized) {
          sawHardError = true;
          if (isAuthoritative) authoritativeHardError = true;
          lastError = 'Invalid static translation schema or mismatched scripture metadata';
          continue;
        }

        if (isStillCurrentVersion()) {
          await writeToCacheSafe(cache, cacheKey, cloneForCache);
          if (isStillCurrentVersion()) {
            putMemoryCache(effectiveMemKey, sanitized);
          } else if (cloneForCache && cache && typeof cache.delete === 'function') {
            try {
              await Promise.resolve(cache.delete(cacheKey));
            } catch {
              // Ignore CacheStorage cleanup errors
            }
          }
        }
        return { status: 'ready', data: sanitized };
      } catch (err: unknown) {
        const isLocalSpaFallback = !isAuthoritative && err instanceof HtmlSpaFallbackError;
        if (!isLocalSpaFallback) {
          sawHardError = true;
          if (isAuthoritative) authoritativeHardError = true;
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
    }

    if (authoritativeNotFound || (sawNotFound && !sawHardError && !authoritativeHardError)) {
      return { status: 'unavailable', reason: 'not-found' };
    }

    return {
      status: 'error',
      message: lastError || 'Failed to load static scripture translation',
    };
  })().finally(() => {
    if (translationInFlight.get(inFlightKey) === work) {
      translationInFlight.delete(inFlightKey);
    }
  });

  translationInFlight.set(inFlightKey, work);
  return work;
}

// ── F17 Heirloom Reader Helpers (Phonetics, Copy, Provenance, Lang Detection) ─

const PROVISIONAL_PHONETIC_LABELS = new Map<string, string>([
  ['original', '拟构待校'],
  ['lzh-Hans', '拟构待校'],
  ['zh-modern', '拟构待校'],
  ['en', 'Provisional'],
  ['ja', '暫定再構'],
  ['ko', '잠정 재구'],
  ['vi', 'Tạm phục nguyên'],
  ['th', 'ฉบับร่างรอตรวจ'],
  ['bo', 'གནས་སྐབས་སྒྲ་སྦྱོར'],
  ['my', 'ယာယီပြန်လည်တည်ဆောက်ချက်'],
  ['si', 'තාවකාලික ප්‍රතිනිර්මාණය'],
  ['km', 'បណ្តោះអាសន្ន'],
  ['lo', 'ສະບັບຊົ່ວຄາວ'],
  ['hi', 'अनंतिम पुनर्निर्माण'],
  ['ne', 'अस्थायी पुनर्निर्माण'],
  ['ta', 'தற்காலிக மீளுருவாக்கம்'],
  ['mn', 'Түр сэргээсэн'],
  ['ru', 'Предварительная реконструкция'],
  ['uk', 'Попередня реконструкція'],
  ['ar', 'إعادة بناء مؤقتة'],
  ['fr', 'Provisoire'],
  ['de', 'Vorläufig'],
  ['es', 'Provisional'],
  ['pt', 'Provisório'],
  ['it', 'Provvisorio'],
  ['id', 'Sementara'],
  ['ms', 'Sementara'],
  ['nl', 'Voorlopig'],
  ['pl', 'Wstępna rekonstrukcja'],
  ['tr', 'Geçici'],
]);

const NON_LATIN_LETTER_RE = /(?!\p{Script=Latin}|\p{Script=Common}|\p{Script=Inherited})\p{L}/u;
const LATIN_LETTER_RE = /\p{Script=Latin}/u;

/**
 * Return the localized provisional label for `llm_reconstructed_provisional` dhāraṇī phonetics.
 */
export function getProvisionalPhoneticLabel(lang: string): string {
  if (typeof lang !== 'string') return 'Provisional';
  return PROVISIONAL_PHONETIC_LABELS.get(lang) ?? 'Provisional';
}

/**
 * Prototype-safe own-property lookup into `dharaniPhonetics` by paragraph index.
 */
export function getDharaniPhoneticEntry(
  phonetics: Record<string, DharaniPhoneticEntry> | null | undefined,
  paraIndex: number
): DharaniPhoneticEntry | null {
  if (!phonetics || typeof phonetics !== 'object' || !Number.isInteger(paraIndex) || paraIndex < 0) {
    return null;
  }
  const key = String(paraIndex);
  if (!Object.prototype.hasOwnProperty.call(phonetics, key)) return null;
  return phonetics[key] ?? null;
}

/**
 * Return true iff a `DharaniPhoneticEntry` has renderable non-empty localScript or sanskritIast
 * (filtering out `unmatched_chinese_only` placeholders).
 */
export function hasRenderableDharaniPhonetics(
  ph: DharaniPhoneticEntry | null | undefined
): ph is DharaniPhoneticEntry {
  return Boolean(ph && (ph.localScript.trim().length > 0 || ph.sanskritIast.trim().length > 0));
}

/**
 * Return true iff `sanskritIast` should render on its own row (non-empty and not already
 * prefixed into `localScript`, as in `zh-modern` or Latin-script pronunciation guides).
 */
export function shouldShowSeparateSanskritIast(
  ph: DharaniPhoneticEntry | null | undefined
): boolean {
  if (!ph) return false;
  const iast = ph.sanskritIast.trim();
  if (!iast) return false;
  const local = ph.localScript.trim();
  return !local || !local.startsWith(iast);
}

/**
 * Format the local pronunciation row label, appending a localized provisional suffix
 * only when `source === 'llm_reconstructed_provisional'`.
 */
export function formatDharaniPhoneticLabel(
  ph: Pick<DharaniPhoneticEntry, 'localLabel' | 'source'>,
  lang: string
): string {
  const base = (ph.localLabel || '').trim();
  if (ph.source === 'llm_reconstructed_provisional') {
    const prov = getProvisionalPhoneticLabel(lang);
    return base ? `${base} · ${prov}` : prov;
  }
  return base;
}

/**
 * Format the `Sanskrit IAST` row label, preserving the localized provisional suffix when
 * `localScript` is empty so provisional provenance is never silently dropped.
 */
export function formatSanskritIastLabel(
  ph: Pick<DharaniPhoneticEntry, 'localScript' | 'source'>,
  lang: string
): string {
  if (ph.source === 'llm_reconstructed_provisional' && !(ph.localScript || '').trim()) {
    return `Sanskrit IAST · ${getProvisionalPhoneticLabel(lang)}`;
  }
  return 'Sanskrit IAST';
}

/**
 * Return searchable phonetic text (localScript + sanskritIast + ipa) for in-text filtering.
 */
export function getDharaniPhoneticSearchText(
  ph: DharaniPhoneticEntry | null | undefined
): string {
  if (!hasRenderableDharaniPhonetics(ph)) return '';
  return [ph.localScript, ph.sanskritIast, ph.ipa]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' ');
}

/**
 * Format a renderable `DharaniPhoneticEntry` into clipboard copy lines matching UI display.
 */
export function formatDharaniPhoneticsForCopy(
  ph: DharaniPhoneticEntry | null | undefined,
  lang: string
): string[] {
  if (!hasRenderableDharaniPhonetics(ph)) return [];
  const lines: string[] = [];
  const local = ph.localScript.trim();
  if (local) {
    const label = formatDharaniPhoneticLabel(ph, lang);
    lines.push(label ? `${label}: ${local}` : local);
  }
  if (shouldShowSeparateSanskritIast(ph)) {
    const iastLabel = formatSanskritIastLabel(ph, lang);
    lines.push(`${iastLabel}: ${ph.sanskritIast.trim()}`);
  }
  const ipa = ph.ipa.trim();
  if (ipa) {
    lines.push(`IPA: ${ipa}`);
  }
  return lines;
}

export interface CopyableScriptureParagraph {
  idx: number;
  kind: 'h' | 't' | 'd';
  originalText: string;
  displayText: string;
  siddhamLine?: string;
  cbetaIastLine?: string;
}

export interface BuildScriptureCopyOptions {
  title?: string;
  byline?: string;
  langCode: string;
  langLabelZh?: string;
  bilingual?: boolean;
  isShowingTranslation?: boolean;
  paragraphs: ReadonlyArray<CopyableScriptureParagraph>;
  dharaniPhonetics?: Record<string, DharaniPhoneticEntry> | null;
}

/**
 * Build unified clipboard text across both `InlineOriginalTextPanel` and `CanonTextView`,
 * including formatted `dharaniPhonetics` beneath both `kind === 'd'` and unmarked `kind === 't'`
 * dhāraṇī paragraphs when displaying a translation.
 */
export function buildDisplayedScriptureCopyText(options: BuildScriptureCopyOptions): string {
  const {
    title,
    byline,
    langCode,
    langLabelZh,
    bilingual = false,
    isShowingTranslation = false,
    paragraphs,
    dharaniPhonetics,
  } = options;
  const blocks: string[] = [];

  if (isShowingTranslation && title) {
    const headLines = [title];
    if (byline) headLines.push(byline);
    blocks.push(headLines.filter(Boolean).join('\n'));
  }

  for (let i = 0; i < paragraphs.length; i++) {
    const { idx, kind, originalText, displayText, siddhamLine, cbetaIastLine } = paragraphs[i];
    const parts: string[] = [];
    const ph =
      isShowingTranslation && dharaniPhonetics
        ? getDharaniPhoneticEntry(dharaniPhonetics, idx)
        : null;
    const isVerbatimDharani =
      kind === 'd' ||
      (ph !== null && originalText.trim() !== '' && originalText.trim() === displayText.trim());
    if (isShowingTranslation && bilingual && !isVerbatimDharani) {
      parts.push(`【原文】${originalText}`);
      parts.push(`【${langLabelZh || langCode}】${displayText}`);
    } else {
      parts.push(displayText);
    }

    if (ph) {
      const phLines = formatDharaniPhoneticsForCopy(ph, langCode);
      for (let j = 0; j < phLines.length; j++) {
        parts.push(phLines[j]);
      }
    }

    if (siddhamLine) {
      parts.push(`【CBETA <cb:tt> 悉昙原文】${siddhamLine}`);
    }
    if (cbetaIastLine) {
      parts.push(`【CBETA <charDecl> 字表转写】${cbetaIastLine}`);
    }
    blocks.push(parts.join('\n'));
  }

  return blocks.join('\n\n');
}

/**
 * Format a dataset manifest version string as a compact badge (e.g. `"1.1.0"` -> `"v1.1.0"`).
 */
export function formatDatasetVersionBadge(version: string | null | undefined): string {
  if (typeof version !== 'string') return '';
  const trimmed = version.trim();
  if (!trimmed) return '';
  return /^v\d/i.test(trimmed) ? trimmed : `v${trimmed}`;
}

/**
 * Detect an accurate BCP-47 `lang` attribute for a verbatim `kind === 'd'` dhāraṇī block:
 * returns `'sa-Latn'` for pure Latin/IAST Sanskrit mantras (zero non-Latin script letters)
 * and preserves `fallbackLang` (default `'zh-Hant'`) for Han, Tibetan, Devanagari, or mixed blocks.
 */
export function detectDharaniHtmlLang(text: string, fallbackLang = 'zh-Hant'): string {
  if (
    typeof text === 'string' &&
    text.trim().length > 0 &&
    !NON_LATIN_LETTER_RE.test(text) &&
    LATIN_LETTER_RE.test(text)
  ) {
    return 'sa-Latn';
  }
  return fallbackLang;
}

/**
 * On-demand lazy Web Font stylesheet map for non-Latin translation scripts.
 * Uses China-accessible `fonts.loli.net` (Google Fonts mirror) with non-blocking
 * `media="print"` + `onload` swap so Mainland China visitors never stall on
 * blocked `fonts.googleapis.com` TCP drops. Zero first-paint overhead for default
 * Chinese/Latin visitors.
 */
const SCRIPT_FONT_SPECS: Partial<
  Record<ScriptureLangCode, { key: string; href: string }>
> = {
  ar: {
    key: 'arabic',
    href: 'https://fonts.loli.net/css2?family=Noto+Naskh+Arabic:wght@400;600;700&family=Noto+Sans+Arabic:wght@400;600;700&display=swap',
  },
  bo: {
    key: 'tibetan',
    href: 'https://fonts.loli.net/css2?family=Noto+Sans+Tibetan:wght@400;600;700&display=swap',
  },
  th: {
    key: 'thai',
    href: 'https://fonts.loli.net/css2?family=Noto+Sans+Thai:wght@400;600;700&display=swap',
  },
  my: {
    key: 'myanmar',
    href: 'https://fonts.loli.net/css2?family=Noto+Sans+Myanmar:wght@400;600;700&display=swap',
  },
  si: {
    key: 'sinhala',
    href: 'https://fonts.loli.net/css2?family=Noto+Sans+Sinhala:wght@400;600;700&display=swap',
  },
  km: {
    key: 'khmer',
    href: 'https://fonts.loli.net/css2?family=Noto+Sans+Khmer:wght@400;600;700&display=swap',
  },
  lo: {
    key: 'lao',
    href: 'https://fonts.loli.net/css2?family=Noto+Sans+Lao:wght@400;600;700&display=swap',
  },
  hi: {
    key: 'devanagari',
    href: 'https://fonts.loli.net/css2?family=Noto+Sans+Devanagari:wght@400;600;700&display=swap',
  },
  ne: {
    key: 'devanagari',
    href: 'https://fonts.loli.net/css2?family=Noto+Sans+Devanagari:wght@400;600;700&display=swap',
  },
  ta: {
    key: 'tamil',
    href: 'https://fonts.loli.net/css2?family=Noto+Sans+Tamil:wght@400;600;700&display=swap',
  },
};

const loadedScriptFontKeys = new Set<string>();

export function ensureScriptFontLoaded(lang: ScriptureLangCode): boolean {
  const spec = SCRIPT_FONT_SPECS[lang];
  if (!spec) return false;
  if (loadedScriptFontKeys.has(spec.key)) return false;
  if (typeof document === 'undefined' || !document.head) return false;
  try {
    const existing = document.head.querySelector(
      `link[data-sarva-script-font="${spec.key}"]`
    );
    if (existing) {
      loadedScriptFontKeys.add(spec.key);
      return false;
    }
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = spec.href;
    link.media = 'print';
    link.onload = () => {
      link.media = 'all';
    };
    link.setAttribute('data-sarva-script-font', spec.key);
    document.head.appendChild(link);
    loadedScriptFontKeys.add(spec.key);
    return true;
  } catch {
    return false;
  }
}

export function __resetScriptFontLoaderForTests(): void {
  loadedScriptFontKeys.clear();
}

