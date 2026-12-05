/**
 * src/services/corpus/meritsService.ts
 *
 * Lazy-loaded, Gzip-streamed loader for the authoritative Buddhist Scripture & Dhāraṇī
 * Merits Index (`MERIT-SPEC v2.0 / v3.0`, with non-poisoning fallback to v1 during rollout):
 * - `merits-stems-v2.json.gz` (~27 KiB .gz): ultra-light primary-canon DHARANI targetNameZh stems
 *   for SidebarFilter smart facets (386x smaller than the 10.15 MiB full monolith!).
 * - `merits-buckets/bucket-<00..3f>.json.gz` (~150 KiB .gz each): on-demand per-entry full
 *   `ScriptureMeritProfile` with verbatim verified `evidenceQuotes[]` via `loadMeritsEntry(id)`.
 * - `merits-meta-v2.json.gz` (~450 KiB .gz): all 9,298 summaries, tags & `meritsByObject`
 *   without the 39.47 MiB `evidenceQuotes` payload.
 * - `merits-catalog-patch.json.gz`: ultra-compact `{ [id]: { s, t, p } }` for catalog columns.
 * - `merits-index-v2.json.gz`: full monolithic index (kept backward-compatible on demand).
 */
import { HF_CORPUS_CDN_BASE } from './cloudCorpusService';

export const MERIT_TAGS = [
  '消业灭罪',
  '延寿愈病',
  '息灾护身',
  '增长福慧',
  '超度往生',
  '满愿成就',
  '伏魔除障',
  '开智证悟',
] as const;

export type MeritTag = (typeof MERIT_TAGS)[number];

export type MeritArchetype =
  | 'DIRECT_ANUSAMSA'
  | 'ENUMERATED_LIST'
  | 'COMPARATIVE_MERIT'
  | 'PROTECTION_VOW'
  | 'CONTACT_EFFICACY'
  | 'BODHISATTVA_VOW_BENEFIT'
  | 'PRAISE_EXCELLENCE'
  | 'RARITY_EXHORTATION'
  | 'TRANSFORMATION_SPIRITUAL';

export const MERIT_TARGET_OBJECTS = [
  'SUTRA',
  'DHARANI',
  'BUDDHA_NAME',
  'PRACTICE_OFFERING',
  'RELIC_IMAGE',
  'GENERAL_DHARMA',
] as const;

export type MeritTargetObject = (typeof MERIT_TARGET_OBJECTS)[number];

export interface MeritObjectSummary {
  /** Human-readable Chinese label (e.g. "赞叹经典", "赞叹陀罗尼", "称念名号") */
  labelZh: string;
  /** Specific object names cited in this scripture (e.g. ["僧伽吒法义"]) */
  targetNamesZh: string[];
  /** Concise Chinese summary of the merits/praise attributed to this object */
  summaryZh: string;
  /** Number of verified evidence quotes attributed to this object */
  quoteCount: number;
}

export type MeritSourceLang = 'lzh' | 'sa-Latn' | 'bo' | 'en';

export type MeritProvenance =
  | 'llm-grounded'
  | 'llm-grounded-unverified'
  | 'curated-llm-refined'
  | 'llm-canonical-knowledge'
  | 'rule-non-merit-genre'
  | 'none';

export interface MeritCatalogPatchItem {
  /** Concise 15~38 char Chinese merit summary for the independent table column */
  s: string;
  /** Standardized Buddhist merit tags (up to 3) */
  t: string[];
  /** Provenance tier: curated-llm-refined | llm-grounded | llm-grounded-unverified | llm-canonical-knowledge | rule-non-merit-genre | none */
  p: string;
}

export interface MeritEvidenceQuote {
  paraIndex?: number | null;
  quote: string;
  verified?: boolean;
  sourceRef?: string;
  sourceLang?: MeritSourceLang;
  archetype?: MeritArchetype;
  /** MERIT-SPEC v3.0 object disambiguation (classic sutra vs dharani vs buddha-name vs offering vs relic/image) */
  targetObject?: MeritTargetObject;
  /** MERIT-SPEC v3.0 concrete Chinese object name (e.g. "僧伽吒法义", "大随求陀罗尼", "药师如来名号") */
  targetNameZh?: string;
  sectionHeading?: string;
}

export interface ScriptureMeritProfile {
  hasMerits: boolean;
  /** Contract 1 v2/v3 canonical concise Chinese merit summary */
  summaryZh?: string;
  /** v1 alias (populated symmetrically by normalizeMeritProfile) */
  shortSummaryZh?: string;
  tags: string[];
  bulletPointsZh: string[];
  practiceConditionZh?: string;
  /** MERIT-SPEC v3.0 per-object grouped merit/praise overview */
  meritsByObject?: Partial<Record<MeritTargetObject, MeritObjectSummary>>;
  evidenceQuotes: MeritEvidenceQuote[];
  provenance: MeritProvenance | string;
  /** Contract 1 v2/v3 model identifier */
  model?: string;
  /** v1 alias (populated symmetrically by normalizeMeritProfile) */
  modelUsed?: string;
  specVersion?: '2.0' | '3.0';
}

export interface MeritsIndexPayload {
  version: string;
  specVersion?: '2.0' | '3.0';
  models?: string[];
  model?: string;
  generatedAt: string;
  stats?: {
    totalProcessed: number;
    withMeritsCount: number;
    verifiedQuoteCount: number;
    v3UpgradedEntries?: number;
    quotesByTargetObject?: Partial<Record<MeritTargetObject, number>>;
  };
  entries: Record<string, ScriptureMeritProfile>;
}

/**
 * Lightweight 27 KiB payload containing primary-canon DHARANI `targetNameZh` stems
 * for `SidebarFilter` / `smartDirectoryFacets` (avoids downloading the 10.15 MiB monolith!).
 */
export interface MeritsStemsPayload {
  version: string;
  generatedAt?: string;
  sutras: Record<string, { t: string; d: string[] }>;
}

interface MeritsBucketPayload {
  version?: string;
  specVersion?: string;
  bucket?: string;
  entries: Record<string, ScriptureMeritProfile>;
}

export const MERITS_INDEX_V2_FILENAME = 'merits-index-v2.json.gz';
export const MERITS_INDEX_V1_FILENAME = 'merits-index-v1.json.gz';
export const MERITS_CATALOG_PATCH_FILENAME = 'merits-catalog-patch.json.gz';
export const MERITS_STEMS_V2_FILENAME = 'merits-stems-v2.json.gz';
export const MERITS_META_V2_FILENAME = 'merits-meta-v2.json.gz';
export const MERITS_CACHE_BUCKET = 'sarva-dharani-merits-v3';
export const LEGACY_MERITS_CACHE_BUCKETS = [
  'sarva-dharani-merits-v1',
  'sarva-dharani-merits-v2',
] as const;

const MERITS_CACHE_KEY_PREFIX = '/_merits_cache_v3/';
const MERITS_BUCKET_COUNT = 64;
const MAX_CACHED_BUCKETS = 16;

let didPurgeLegacyCache = false;
let patchPromise: Promise<Record<string, MeritCatalogPatchItem>> | null = null;
let fullIndexPromise: Promise<MeritsIndexPayload | null> | null = null;
let resolvedFullIndex: MeritsIndexPayload | null = null;
let stemsPromise: Promise<MeritsStemsPayload | null> | null = null;
let resolvedStems: MeritsStemsPayload | null = null;
let metaPromise: Promise<MeritsIndexPayload | null> | null = null;
let resolvedMetaIndex: MeritsIndexPayload | null = null;
const bucketCache = new Map<string, Record<string, ScriptureMeritProfile>>();
const bucketInFlight = new Map<string, Promise<Record<string, ScriptureMeritProfile> | null>>();

function isStaticHfSpaceHost(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.location?.hostname === 'string' &&
    /\.static\.hf\.space$/i.test(window.location.hostname)
  );
}

function getCacheStorage(): CacheStorage | null {
  if (typeof caches !== 'undefined') {
    return caches;
  }
  if (typeof window !== 'undefined' && 'caches' in window && window.caches) {
    return window.caches;
  }
  return null;
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isValidCatalogPatchItem(value: unknown): value is MeritCatalogPatchItem {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.s === 'string' &&
    Array.isArray(value.t) &&
    value.t.every((tag) => typeof tag === 'string')
  );
}

function isValidCatalogPatchPayload(parsed: unknown): boolean {
  if (!isPlainObject(parsed)) return false;
  if (Object.prototype.hasOwnProperty.call(parsed, 'entries')) {
    if (isValidCatalogPatchItem(parsed.entries)) {
      return true;
    }
    if (!isPlainObject(parsed.entries)) {
      return false;
    }
    const entryPairs = Object.entries(parsed.entries);
    return (
      entryPairs.length === 0 ||
      entryPairs.some(([k, v]) => !DANGEROUS_KEYS.has(k) && isValidCatalogPatchItem(v))
    );
  }
  const pairs = Object.entries(parsed);
  return (
    pairs.length === 0 ||
    pairs.some(([k, v]) => !DANGEROUS_KEYS.has(k) && isValidCatalogPatchItem(v))
  );
}

function isValidStemsPayload(parsed: unknown): parsed is MeritsStemsPayload {
  if (!isPlainObject(parsed)) return false;
  return isPlainObject(parsed.sutras);
}

function isValidBucketPayload(parsed: unknown): parsed is MeritsBucketPayload {
  if (!isPlainObject(parsed)) return false;
  return isPlainObject(parsed.entries);
}

export function hashMeritKeyToBucketHex(rawKey: string): string {
  const bare = (rawKey || '').trim().replace(/^(?:canon:|canon-scripture-)/, '');
  let h = 2166136261;
  for (let i = 0; i < bare.length; i++) {
    h ^= bare.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % MERITS_BUCKET_COUNT).toString(16).padStart(2, '0');
}

/**
 * Proactively delete obsolete v1 merits CacheStorage buckets so Staging/browser users
 * never receive stale v1 payloads after upgrading to MERIT-SPEC v2.0.
 */
export async function purgeLegacyMeritsCaches(): Promise<void> {
  if (didPurgeLegacyCache) return;
  const storage = getCacheStorage();
  if (!storage || typeof storage.delete !== 'function') return;
  didPurgeLegacyCache = true;
  try {
    await Promise.all(
      LEGACY_MERITS_CACHE_BUCKETS.map((bucket) => {
        try {
          return Promise.resolve(storage.delete(bucket)).catch(() => false);
        } catch {
          return Promise.resolve(false);
        }
      })
    );
  } catch {
    // ignore CacheStorage deletion errors in restricted/private browser contexts
  }
}

/**
 * Normalize a v1 or Contract 1 v2 `ScriptureMeritProfile` so both `summaryZh`/`shortSummaryZh`
 * and `model`/`modelUsed` aliases are consistently available to UI consumers.
 */
export function normalizeMeritProfile(raw: ScriptureMeritProfile): ScriptureMeritProfile {
  const summary =
    (typeof raw.summaryZh === 'string' && raw.summaryZh.trim()) ||
    (typeof raw.shortSummaryZh === 'string' && raw.shortSummaryZh.trim()) ||
    '';
  const model =
    (typeof raw.model === 'string' && raw.model.trim()) ||
    (typeof raw.modelUsed === 'string' && raw.modelUsed.trim()) ||
    undefined;
  const normalized: ScriptureMeritProfile = {
    ...raw,
    hasMerits: Boolean(raw.hasMerits),
    summaryZh: summary,
    shortSummaryZh: summary,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    bulletPointsZh: Array.isArray(raw.bulletPointsZh) ? raw.bulletPointsZh : [],
    practiceConditionZh: typeof raw.practiceConditionZh === 'string' ? raw.practiceConditionZh : '',
    evidenceQuotes: Array.isArray(raw.evidenceQuotes) ? raw.evidenceQuotes : [],
    provenance: raw.provenance || 'none',
    ...(raw.specVersion ? { specVersion: raw.specVersion } : {}),
  };
  if (model) {
    normalized.model = model;
    normalized.modelUsed = model;
  } else {
    delete normalized.model;
    delete normalized.modelUsed;
  }
  return normalized;
}

function isValidMeritsIndexPayload(parsed: unknown): parsed is MeritsIndexPayload {
  if (!isPlainObject(parsed)) return false;
  return isPlainObject(parsed.entries);
}

function normalizeEntriesRecord(
  rawEntries: Record<string, unknown>
): Record<string, ScriptureMeritProfile> {
  const normalizedEntries: Record<string, ScriptureMeritProfile> = Object.create(null);
  for (const [key, prof] of Object.entries(rawEntries)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    if (isPlainObject(prof)) {
      normalizedEntries[key] = normalizeMeritProfile(prof as unknown as ScriptureMeritProfile);
    }
  }
  return normalizedEntries;
}

function normalizeMeritsIndexPayload(
  payload: MeritsIndexPayload | null
): MeritsIndexPayload | null {
  if (!isValidMeritsIndexPayload(payload)) return null;
  return {
    ...payload,
    entries: normalizeEntriesRecord(payload.entries as unknown as Record<string, unknown>),
  };
}

function unwrapCatalogPatch(raw: unknown): Record<string, MeritCatalogPatchItem> {
  const clean: Record<string, MeritCatalogPatchItem> = Object.create(null);
  if (!isPlainObject(raw)) return clean;

  let source: Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(raw, 'entries')) {
    if (isValidCatalogPatchItem(raw.entries)) {
      source = raw;
    } else if (isPlainObject(raw.entries)) {
      source = raw.entries;
    } else {
      return clean;
    }
  } else {
    source = raw;
  }

  for (const [key, val] of Object.entries(source)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    if (isValidCatalogPatchItem(val)) {
      clean[key] = val;
    }
  }
  return clean;
}

/**
 * Streaming magic-byte-aware gzip/JSON parser.
 * Peeks the first stream chunk to detect gzip (`0x1f 0x8b`) without double-copying
 * the full payload into a Blob, then pipes directly through `DecompressionStream('gzip')`.
 */
async function gunzipJson<T>(resp: Response): Promise<T> {
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html')) {
    throw new Error('HTML fallback instead of merits JSON/gzip');
  }

  if (resp.body && typeof resp.body.getReader === 'function' && typeof DecompressionStream !== 'undefined') {
    const reader = resp.body.getReader();
    const first = await reader.read();
    if (first.done || !first.value || first.value.byteLength === 0) {
      throw new Error('Empty merits payload');
    }
    let head = first.value;
    if (head.byteLength === 1) {
      const second = await reader.read();
      if (second.done || !second.value) throw new Error('Empty merits payload');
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
    const rawStr = await new Response(replayStream).text();
    if (rawStr.trimStart().startsWith('<')) {
      throw new Error('HTML fallback');
    }
    return JSON.parse(rawStr) as T;
  }

  const buf = new Uint8Array(await resp.arrayBuffer());
  if (buf.length < 2) throw new Error('Empty merits payload');
  if (!(buf[0] === 0x1f && buf[1] === 0x8b)) {
    const rawStr = new TextDecoder().decode(buf);
    if (rawStr.trimStart().startsWith('<')) {
      throw new Error('HTML fallback');
    }
    return JSON.parse(rawStr) as T;
  }
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([buf]).stream().pipeThrough(ds);
  return (await new Response(stream).json()) as T;
}

async function fetchMeritsShard<T>(
  filename: string,
  options?: { useCache?: boolean; validate?: (parsed: unknown) => boolean }
): Promise<T | null> {
  const useCache = options?.useCache !== false;
  const cacheKey = `${MERITS_CACHE_KEY_PREFIX}${filename}`;
  const storage = getCacheStorage();
  let cache: Cache | null = null;

  if (storage) {
    await purgeLegacyMeritsCaches();
    if (useCache && typeof storage.open === 'function') {
      try {
        cache = await storage.open(MERITS_CACHE_BUCKET);
        const hit = await cache.match(cacheKey);
        if (hit) {
          try {
            const cachedParsed = await gunzipJson<T>(hit);
            if (!options?.validate || options.validate(cachedParsed)) {
              return cachedParsed;
            }
          } catch {
            // Corrupted or incompatible cached entry; fall through to network fetch
          }
        }
      } catch {
        cache = null;
      }
    }
  }

  const urls = isStaticHfSpaceHost()
    ? [`/corpus/${filename}`, `${HF_CORPUS_CDN_BASE}/${filename}`]
    : [`/corpus/${filename}`, `/hf-cdn/corpus/${filename}`, `${HF_CORPUS_CDN_BASE}/${filename}`];

  for (const url of urls) {
    try {
      const resp = await fetch(url);
      if (!resp.ok) continue;
      let cloneForCache: Response | null = null;
      if (useCache && cache && typeof resp.clone === 'function') {
        try {
          cloneForCache = resp.clone();
        } catch {
          cloneForCache = null;
        }
      }
      const parsed = await gunzipJson<T>(resp);
      if (options?.validate && !options.validate(parsed)) {
        continue;
      }
      if (useCache && cache && cloneForCache) {
        try {
          await Promise.resolve(cache.put(cacheKey, cloneForCache));
        } catch {
          // ignore synchronous or asynchronous CacheStorage write errors
        }
      }
      return parsed;
    } catch {
      // try next mirror
    }
  }
  return null;
}

/** Reset module-level promises and legacy eviction guard for deterministic unit tests. */
export function resetMeritsServiceState(): void {
  patchPromise = null;
  fullIndexPromise = null;
  resolvedFullIndex = null;
  stemsPromise = null;
  resolvedStems = null;
  metaPromise = null;
  resolvedMetaIndex = null;
  bucketCache.clear();
  bucketInFlight.clear();
  didPurgeLegacyCache = false;
}

export function loadMeritsCatalogPatch(): Promise<Record<string, MeritCatalogPatchItem>> {
  patchPromise ??= fetchMeritsShard<unknown>(MERITS_CATALOG_PATCH_FILENAME, {
    useCache: true,
    validate: isValidCatalogPatchPayload,
  })
    .then((d) => unwrapCatalogPatch(d))
    .catch(() => Object.create(null) as Record<string, MeritCatalogPatchItem>);
  return patchPromise;
}

/**
 * Loads the ultra-compact (~27 KiB .gz) primary-canon DHARANI targetNameZh stem map
 * used by `SidebarFilter` / `smartDirectoryFacets` — 386x smaller than `merits-index-v2.json.gz`.
 */
export function loadMeritsStemsIndex(): Promise<MeritsStemsPayload | null> {
  if (resolvedStems) return Promise.resolve(resolvedStems);
  stemsPromise ??= fetchMeritsShard<MeritsStemsPayload>(MERITS_STEMS_V2_FILENAME, {
    useCache: true,
    validate: isValidStemsPayload,
  })
    .then((raw) => {
      if (!raw) return null;
      const cleanSutras: Record<string, { t: string; d: string[] }> = Object.create(null);
      for (const [k, v] of Object.entries(raw.sutras)) {
        if (DANGEROUS_KEYS.has(k) || !isPlainObject(v)) continue;
        if (typeof v.t === 'string' && Array.isArray(v.d)) {
          cleanSutras[k] = {
            t: v.t,
            d: v.d.filter((x): x is string => typeof x === 'string'),
          };
        }
      }
      resolvedStems = {
        version: typeof raw.version === 'string' ? raw.version : '2.0.0',
        generatedAt: typeof raw.generatedAt === 'string' ? raw.generatedAt : '',
        sutras: cleanSutras,
      };
      return resolvedStems;
    })
    .catch(() => null);
  return stemsPromise;
}

/**
 * Loads the lightweight (~450 KiB .gz) metadata-only merits index (all 9,298 summaries,
 * tags, bulletPoints, meritsByObject, WITHOUT the 39.47 MiB evidenceQuotes array).
 */
export function loadMeritsMetaIndex(): Promise<MeritsIndexPayload | null> {
  if (resolvedFullIndex) return Promise.resolve(resolvedFullIndex);
  if (resolvedMetaIndex) return Promise.resolve(resolvedMetaIndex);
  metaPromise ??= fetchMeritsShard<MeritsIndexPayload>(MERITS_META_V2_FILENAME, {
    useCache: true,
    validate: isValidMeritsIndexPayload,
  })
    .then((raw) => {
      const norm = normalizeMeritsIndexPayload(raw);
      if (norm) resolvedMetaIndex = norm;
      return norm;
    })
    .catch(() => null);
  return metaPromise;
}

async function loadMeritsBucket(
  bucketHex: string
): Promise<Record<string, ScriptureMeritProfile> | null> {
  const memHit = bucketCache.get(bucketHex);
  if (memHit) {
    // Refresh LRU order
    bucketCache.delete(bucketHex);
    bucketCache.set(bucketHex, memHit);
    return memHit;
  }
  let inflight = bucketInFlight.get(bucketHex);
  if (!inflight) {
    inflight = fetchMeritsShard<MeritsBucketPayload>(
      `merits-buckets/bucket-${bucketHex}.json.gz`,
      {
        useCache: true,
        validate: isValidBucketPayload,
      }
    )
      .then((raw) => {
        if (!raw) return null;
        const normalized = normalizeEntriesRecord(
          raw.entries as unknown as Record<string, unknown>
        );
        if (bucketCache.size >= MAX_CACHED_BUCKETS) {
          const oldest = bucketCache.keys().next().value;
          if (oldest !== undefined) bucketCache.delete(oldest);
        }
        bucketCache.set(bucketHex, normalized);
        return normalized;
      })
      .catch(() => null)
      .finally(() => {
        bucketInFlight.delete(bucketHex);
      });
    bucketInFlight.set(bucketHex, inflight);
  }
  return inflight;
}

/**
 * Synchronous lookup across already-loaded merits caches (full index or loaded buckets).
 */
export function getCachedMeritsEntrySync(
  id: string,
  cbetaId?: string
): ScriptureMeritProfile | null {
  if (resolvedFullIndex) {
    return lookupFullMerit(resolvedFullIndex, id, cbetaId);
  }
  const keys = buildMeritLookupKeys(id, cbetaId);
  for (const key of keys) {
    const hex = hashMeritKeyToBucketHex(key);
    const bucket = bucketCache.get(hex);
    if (bucket && Object.prototype.hasOwnProperty.call(bucket, key)) {
      return bucket[key];
    }
  }
  return null;
}

/**
 * On-demand single-entry merits loader (~150 KiB bucket fetch instead of 10.15 MiB monolith!).
 * Returns the full `ScriptureMeritProfile` (including verified `evidenceQuotes[]`) for `id`
 * (or optional fallback `cbetaId`), falling back gracefully to `loadMeritsFullIndex()` if
 * buckets are unavailable.
 */
export async function loadMeritsEntry(
  id: string,
  cbetaId?: string
): Promise<ScriptureMeritProfile | null> {
  const syncHit = getCachedMeritsEntrySync(id, cbetaId);
  if (syncHit) return syncHit;

  const keys = buildMeritLookupKeys(id, cbetaId);
  if (keys.length === 0) return null;

  const uniqueBuckets: string[] = [];
  for (const key of keys) {
    const hex = hashMeritKeyToBucketHex(key);
    if (!uniqueBuckets.includes(hex)) uniqueBuckets.push(hex);
  }

  let anyBucketLoaded = false;
  for (const hex of uniqueBuckets) {
    const bucket = await loadMeritsBucket(hex);
    if (bucket) {
      anyBucketLoaded = true;
      for (const key of keys) {
        if (hashMeritKeyToBucketHex(key) !== hex) continue;
        if (Object.prototype.hasOwnProperty.call(bucket, key)) {
          return bucket[key];
        }
      }
    }
  }

  if (anyBucketLoaded) {
    return null;
  }

  // Fallback for environments hosting only the monolithic merits-index-v2.json.gz
  const full = await loadMeritsFullIndex();
  return lookupFullMerit(full, id, cbetaId);
}

export function loadMeritsFullIndex(): Promise<MeritsIndexPayload | null> {
  fullIndexPromise ??= (async () => {
    const v2Raw = await fetchMeritsShard<MeritsIndexPayload>(MERITS_INDEX_V2_FILENAME, {
      useCache: true,
      validate: isValidMeritsIndexPayload,
    });
    const v2 = normalizeMeritsIndexPayload(v2Raw);
    if (v2) {
      resolvedFullIndex = v2;
      return v2;
    }

    // Non-poisoning fallback to v1 when v2 is unavailable (NEVER stored in v2 CacheStorage)
    const v1Raw = await fetchMeritsShard<MeritsIndexPayload>(MERITS_INDEX_V1_FILENAME, {
      useCache: false,
      validate: isValidMeritsIndexPayload,
    });
    const v1 = normalizeMeritsIndexPayload(v1Raw);
    if (v1) resolvedFullIndex = v1;
    return v1;
  })().catch(() => null);
  return fullIndexPromise;
}

function buildMeritLookupKeys(id: string, cbetaId?: string): string[] {
  const keys: string[] = [];
  const push = (k: string) => {
    if (k && !DANGEROUS_KEYS.has(k) && !keys.includes(k)) keys.push(k);
  };

  const trimmedId = (id || '').trim();
  if (trimmedId && !DANGEROUS_KEYS.has(trimmedId)) {
    const bareId = trimmedId.replace(/^(?:canon:|canon-scripture-)/, '');
    if (!DANGEROUS_KEYS.has(bareId)) {
      push(trimmedId);
      if (!trimmedId.startsWith('canon:')) {
        push(`canon:${trimmedId}`);
      }
      if (bareId) {
        push(`canon:${bareId}`);
        push(bareId);
      }
    }
  }

  const trimmedCbeta = (cbetaId || '').trim();
  if (trimmedCbeta && !DANGEROUS_KEYS.has(trimmedCbeta)) {
    const bareCbeta = trimmedCbeta.replace(/^(?:canon:|canon-scripture-)/, '');
    if (bareCbeta && !DANGEROUS_KEYS.has(bareCbeta)) {
      push(`canon:${bareCbeta}`);
      push(bareCbeta);
    }
  }

  return keys;
}

export function lookupCatalogMerit(
  patch: Record<string, MeritCatalogPatchItem>,
  id: string,
  cbetaId?: string
): MeritCatalogPatchItem | null {
  if (!isPlainObject(patch)) return null;
  for (const key of buildMeritLookupKeys(id, cbetaId)) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      const val = patch[key];
      if (isValidCatalogPatchItem(val)) {
        return val;
      }
    }
  }
  return null;
}

export function lookupFullMerit(
  index: MeritsIndexPayload | null,
  id: string,
  cbetaId?: string
): ScriptureMeritProfile | null {
  if (!index || !isPlainObject(index.entries)) return null;
  const entries = index.entries;
  for (const key of buildMeritLookupKeys(id, cbetaId)) {
    if (Object.prototype.hasOwnProperty.call(entries, key)) {
      const val = entries[key];
      if (isPlainObject(val)) {
        return normalizeMeritProfile(val as unknown as ScriptureMeritProfile);
      }
    }
  }
  return null;
}

export function formatMeritProvenanceLabel(provenance?: string): string {
  switch (provenance) {
    case 'curated-llm-refined':
      return '精校原典提炼';
    case 'llm-grounded':
      return '原典核验提取';
    case 'llm-grounded-unverified':
      return '原典摘录归纳';
    case 'llm-canonical-knowledge':
      return '传统经载提要';
    case 'rule-non-merit-genre':
      return '非功德类文献';
    case 'none':
      return '原典未载功德';
    default:
      return '原典标注';
  }
}
