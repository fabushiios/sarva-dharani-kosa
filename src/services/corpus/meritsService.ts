/**
 * src/services/corpus/meritsService.ts
 *
 * Lazy-loaded, Gzip-streamed & IndexedDB-cached loader for the authoritative Buddhist Scripture
 * & Dhāraṇī Merits Index (`MERIT-SPEC v2.0 / v3.0 / v4.0`, with non-poisoning fallback to v1 during rollout):
 * - `merits-buckets/bucket-<00..3f>.json.gz` (64 hash buckets): on-demand per-entry full
 *   `ScriptureMeritProfile` with verified verbatim `evidenceQuotes[]` (and cross-bucket lossless
 *   `quotesAliasOf` resolution) via `loadMeritProfileForEntry(entry)` / `loadMeritsEntry(id, cbetaId)`.
 * - `merits-catalog-patch.json.gz`: ultra-compact `{ [id]: { s, t, p } }` for catalog columns.
 * - `merits-meta-v2.json.gz` / `merits-stems-v2.json.gz`: lightweight summaries & stems without quotes.
 * - `merits-index-v2.json.gz`: full monolithic index (kept 100% backward-compatible with in-place normalization).
 */
import type { DharaniEntry } from '../../types/kosaTypes';
import { HF_CORPUS_CDN_BASE } from './cloudCorpusService';
import { idbGet, idbPurgeStaleNamespace, idbSet } from '../../core/corpus/idbCache';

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
  /** Optional lossless alias pointer to a canonical entry sharing identical evidenceQuotes */
  quotesAliasOf?: string;
  /** Optional metadata-only quote count (populated in merits-meta-v2.json.gz when evidenceQuotes is omitted) */
  quoteCount?: number;
  /** Optional extra DHARANI targetNameZh values from evidenceQuotes (populated in merits-meta-v2.json.gz for lossless wiki-link discovery) */
  dharaniTargetNamesZh?: string[];
  provenance: MeritProvenance | string;
  /** Contract 1 v2/v3 model identifier */
  model?: string;
  /** v1 alias (populated symmetrically by normalizeMeritProfile) */
  modelUsed?: string;
  specVersion?: '2.0' | '3.0' | '4.0';
}

export type MeritProfile = ScriptureMeritProfile;

export interface MeritsIndexPayload {
  version: string;
  specVersion?: '2.0' | '3.0' | '4.0';
  models?: string[];
  model?: string;
  generatedAt: string;
  stats?: {
    totalProcessed: number;
    withMeritsCount: number;
    verifiedQuoteCount: number;
    v3UpgradedEntries?: number;
    v4UpgradedEntries?: number;
    quotesAliasMirrors?: number;
    quotesByTargetObject?: Partial<Record<MeritTargetObject, number>>;
  };
  entries: Record<string, ScriptureMeritProfile>;
}

export interface MeritsStemsPayload {
  version: string;
  generatedAt: string;
  sutras: Record<string, { t: string; d: string[] }>;
}

interface MeritsBucketPayload {
  version?: string;
  specVersion?: '2.0' | '3.0' | '4.0';
  bucket?: string;
  entries: Record<string, ScriptureMeritProfile>;
}

export const MERITS_INDEX_V2_FILENAME = 'merits-index-v2.json.gz';
export const MERITS_INDEX_V1_FILENAME = 'merits-index-v1.json.gz';
export const MERITS_CATALOG_PATCH_FILENAME = 'merits-catalog-patch.json.gz';
export const MERITS_META_V2_FILENAME = 'merits-meta-v2.json.gz';
export const MERITS_STEMS_V2_FILENAME = 'merits-stems-v2.json.gz';
export const MERITS_BUCKET_COUNT = 64;
export const MERITS_CACHE_BUCKET = 'sarva-dharani-merits-v4';
export const LEGACY_MERITS_CACHE_BUCKETS = [
  'sarva-dharani-merits-v1',
  'sarva-dharani-merits-v2',
  'sarva-dharani-merits-v3',
] as const;

const MERITS_CACHE_KEY_PREFIX = '/_merits_cache_v4/';
const MERITS_IDB_PREFIX = 'merits:v4:';

let didPurgeLegacyCache = false;
let patchPromise: Promise<Record<string, MeritCatalogPatchItem>> | null = null;
let fullIndexPromise: Promise<MeritsIndexPayload | null> | null = null;
let resolvedFullIndex: MeritsIndexPayload | null = null;
let metaPromise: Promise<MeritsIndexPayload | null> | null = null;
let stemsPromise: Promise<MeritsStemsPayload | null> | null = null;
const bucketPromises = new Map<string, Promise<Record<string, ScriptureMeritProfile> | null>>();
const loadedBuckets = new Map<string, Record<string, ScriptureMeritProfile>>();
const normalizedProfilesWeak = new WeakSet<object>();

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

export function hashMeritKeyToBucketHex(rawKey: string): string {
  const bare = (rawKey || '').trim().replace(/^(?:canon:|canon-scripture-)/, '');
  let h = 2166136261;
  for (let i = 0; i < bare.length; i++) {
    h ^= bare.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % MERITS_BUCKET_COUNT).toString(16).padStart(2, '0');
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

/**
 * Proactively delete obsolete v1/v2/v3 merits CacheStorage buckets and legacy IndexedDB keys
 * so returning browser users never receive stale payloads after upgrading to MERIT-SPEC v4.0.
 */
export async function purgeLegacyMeritsCaches(): Promise<void> {
  if (didPurgeLegacyCache) return;
  const storage = getCacheStorage();
  if (!storage || typeof storage.delete !== 'function') return;
  didPurgeLegacyCache = true;
  void idbPurgeStaleNamespace('merits:', MERITS_IDB_PREFIX).catch(() => {});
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
  normalizedProfilesWeak.add(normalized);
  return normalized;
}

/**
 * In-place normalization for freshly JSON.parsed profiles inside large index/bucket payloads
 * (eliminates 9,043 full object spreads while maintaining identical normalized fields).
 */
function normalizeMeritProfileInPlace(raw: ScriptureMeritProfile): ScriptureMeritProfile {
  if (normalizedProfilesWeak.has(raw)) {
    return raw;
  }
  const summary =
    (typeof raw.summaryZh === 'string' && raw.summaryZh.trim()) ||
    (typeof raw.shortSummaryZh === 'string' && raw.shortSummaryZh.trim()) ||
    '';
  const model =
    (typeof raw.model === 'string' && raw.model.trim()) ||
    (typeof raw.modelUsed === 'string' && raw.modelUsed.trim()) ||
    undefined;
  raw.hasMerits = Boolean(raw.hasMerits);
  raw.summaryZh = summary;
  raw.shortSummaryZh = summary;
  if (!Array.isArray(raw.tags)) raw.tags = [];
  if (!Array.isArray(raw.bulletPointsZh)) raw.bulletPointsZh = [];
  raw.practiceConditionZh = typeof raw.practiceConditionZh === 'string' ? raw.practiceConditionZh : '';
  if (!Array.isArray(raw.evidenceQuotes)) raw.evidenceQuotes = [];
  raw.provenance = raw.provenance || 'none';
  if (model) {
    raw.model = model;
    raw.modelUsed = model;
  } else {
    delete raw.model;
    delete raw.modelUsed;
  }
  normalizedProfilesWeak.add(raw);
  return raw;
}

function isValidMeritsIndexPayload(parsed: unknown): parsed is MeritsIndexPayload {
  if (!isPlainObject(parsed)) return false;
  return isPlainObject(parsed.entries);
}

function isValidMeritsBucketPayload(parsed: unknown): parsed is MeritsBucketPayload {
  if (!isPlainObject(parsed)) return false;
  return isPlainObject(parsed.entries);
}

function isValidMeritsStemsPayload(parsed: unknown): parsed is MeritsStemsPayload {
  if (!isPlainObject(parsed)) return false;
  return isPlainObject(parsed.sutras);
}

function normalizeMeritsIndexPayload(
  payload: MeritsIndexPayload | null
): MeritsIndexPayload | null {
  if (!isValidMeritsIndexPayload(payload)) return null;
  const normalizedEntries: Record<string, ScriptureMeritProfile> = Object.create(null);
  const rawEntries = payload.entries as Record<string, unknown>;
  const keys = Object.keys(rawEntries);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (DANGEROUS_KEYS.has(key)) continue;
    const prof = rawEntries[key];
    if (isPlainObject(prof)) {
      normalizedEntries[key] = normalizeMeritProfileInPlace(
        prof as unknown as ScriptureMeritProfile
      );
    }
  }
  for (const [key, prof] of Object.entries(normalizedEntries)) {
    const aliasOf = typeof prof.quotesAliasOf === 'string' ? prof.quotesAliasOf.trim() : '';
    if (
      aliasOf &&
      aliasOf !== key &&
      !DANGEROUS_KEYS.has(aliasOf) &&
      prof.evidenceQuotes.length === 0 &&
      Object.prototype.hasOwnProperty.call(normalizedEntries, aliasOf)
    ) {
      const target = normalizedEntries[aliasOf];
      if (target && Array.isArray(target.evidenceQuotes) && target.evidenceQuotes.length > 0) {
        prof.evidenceQuotes = target.evidenceQuotes;
      }
    }
  }
  return {
    ...payload,
    entries: normalizedEntries,
  };
}

function sanitizeBucketEntries(
  rawEntries: Record<string, unknown>
): Record<string, ScriptureMeritProfile> {
  const clean: Record<string, ScriptureMeritProfile> = Object.create(null);
  const keys = Object.keys(rawEntries);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (DANGEROUS_KEYS.has(key)) continue;
    const val = rawEntries[key];
    if (isPlainObject(val)) {
      clean[key] = val as unknown as ScriptureMeritProfile;
    }
  }
  return clean;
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

async function gunzipJson<T>(resp: Response): Promise<T> {
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html')) {
    throw new Error('HTML fallback instead of merits JSON/gzip');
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
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream unavailable for gzip merits payload');
  }
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([buf]).stream().pipeThrough(ds);
  return JSON.parse(await new Response(stream).text()) as T;
}

const MERITS_FETCH_TIMEOUT_MS = 12000;

async function fetchWithTimeout(url: string, timeoutMs = MERITS_FETCH_TIMEOUT_MS): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetch(url);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchMeritsShard<T>(
  filename: string,
  options?: { useCache?: boolean; validate?: (parsed: unknown) => boolean }
): Promise<T | null> {
  const useCache = options?.useCache !== false;
  const cacheKey = `${MERITS_CACHE_KEY_PREFIX}${filename}`;
  const idbKey = `${MERITS_IDB_PREFIX}${filename}`;
  const storage = getCacheStorage();
  let cache: Cache | null = null;

  if (storage) {
    await purgeLegacyMeritsCaches();
    if (useCache && typeof storage.open === 'function') {
      try {
        cache = await storage.open(MERITS_CACHE_BUCKET);
      } catch {
        cache = null;
      }
    }
  }

  // Fast path 1: IndexedDB structured-clone cache (0ms gunzip, 0ms JSON.parse)
  if (useCache) {
    const idbHit = await idbGet<T>(idbKey);
    if (idbHit !== null && (!options?.validate || options.validate(idbHit))) {
      return idbHit;
    }
  }

  // Fast path 2: CacheStorage
  if (useCache && cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        try {
          const cachedParsed = await gunzipJson<T>(hit);
          if (!options?.validate || options.validate(cachedParsed)) {
            void idbSet(idbKey, cachedParsed).catch(() => {});
            return cachedParsed;
          }
        } catch {
          // Corrupted or incompatible cached entry; fall through to network fetch
        }
      }
    } catch {
      // ignore CacheStorage read errors
    }
  }

  const urls = isStaticHfSpaceHost()
    ? [`/corpus/${filename}`, `${HF_CORPUS_CDN_BASE}/${filename}`]
    : [`/corpus/${filename}`, `/hf-cdn/corpus/${filename}`, `${HF_CORPUS_CDN_BASE}/${filename}`];

  for (const url of urls) {
    try {
      const resp = await fetchWithTimeout(url);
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
      if (useCache) {
        void idbSet(idbKey, parsed).catch(() => {});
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
  metaPromise = null;
  stemsPromise = null;
  bucketPromises.clear();
  loadedBuckets.clear();
  didPurgeLegacyCache = false;
}

export function loadMeritsCatalogPatch(): Promise<Record<string, MeritCatalogPatchItem>> {
  if (!patchPromise) {
    const p = fetchMeritsShard<unknown>(MERITS_CATALOG_PATCH_FILENAME, {
      useCache: true,
      validate: isValidCatalogPatchPayload,
    })
      .then((d) => {
        const unwrapped = unwrapCatalogPatch(d);
        if (!d || Object.keys(unwrapped).length === 0) {
          if (patchPromise === p) patchPromise = null;
        }
        return unwrapped;
      })
      .catch(() => {
        if (patchPromise === p) patchPromise = null;
        return Object.create(null) as Record<string, MeritCatalogPatchItem>;
      });
    patchPromise = p;
  }
  return patchPromise;
}

export function loadMeritsStems(): Promise<MeritsStemsPayload | null> {
  if (!stemsPromise) {
    const p = fetchMeritsShard<MeritsStemsPayload>(MERITS_STEMS_V2_FILENAME, {
      useCache: true,
      validate: isValidMeritsStemsPayload,
    })
      .then((res) => {
        if (!res && stemsPromise === p) stemsPromise = null;
        return res;
      })
      .catch(() => {
        if (stemsPromise === p) stemsPromise = null;
        return null;
      });
    stemsPromise = p;
  }
  return stemsPromise;
}

export function loadMeritsMetaIndex(): Promise<MeritsIndexPayload | null> {
  if (resolvedFullIndex) {
    return Promise.resolve(resolvedFullIndex);
  }
  if (!metaPromise) {
    const p = fetchMeritsShard<MeritsIndexPayload>(MERITS_META_V2_FILENAME, {
      useCache: true,
      validate: isValidMeritsIndexPayload,
    })
      .then((raw) => {
        const norm = normalizeMeritsIndexPayload(raw);
        if (!norm && metaPromise === p) metaPromise = null;
        return norm;
      })
      .catch(() => {
        if (metaPromise === p) metaPromise = null;
        return null;
      });
    metaPromise = p;
  }
  return metaPromise;
}

async function loadMeritsBucket(
  hex: string
): Promise<Record<string, ScriptureMeritProfile> | null> {
  const cached = loadedBuckets.get(hex);
  if (cached) return cached;

  let p = bucketPromises.get(hex);
  if (!p) {
    p = fetchMeritsShard<MeritsBucketPayload>(`merits-buckets/bucket-${hex}.json.gz`, {
      useCache: true,
      validate: isValidMeritsBucketPayload,
    })
      .then((payload) => {
        if (!payload) {
          bucketPromises.delete(hex);
          return null;
        }
        const clean = sanitizeBucketEntries(payload.entries as Record<string, unknown>);
        loadedBuckets.set(hex, clean);
        return clean;
      })
      .catch(() => {
        bucketPromises.delete(hex);
        return null;
      });
    bucketPromises.set(hex, p);
  }
  return p;
}

/**
 * Resolves MERIT-SPEC v4.0 lossless `quotesAliasOf` pointers across 64-way hash buckets so
 * mirrored db2/db11/db15/db16 entries inherit the full canonical `evidenceQuotes[]` array
 * without duplicating 271k+ quote payloads inside the bucket shards.
 */
async function resolveBucketQuotesAlias(
  key: string,
  prof: ScriptureMeritProfile
): Promise<ScriptureMeritProfile> {
  const aliasOf = typeof prof.quotesAliasOf === 'string' ? prof.quotesAliasOf.trim() : '';
  if (
    !aliasOf ||
    aliasOf === key ||
    DANGEROUS_KEYS.has(aliasOf) ||
    prof.evidenceQuotes.length > 0
  ) {
    return prof;
  }
  const aliasHex = hashMeritKeyToBucketHex(aliasOf);
  const aliasBucket = loadedBuckets.get(aliasHex) ?? (await loadMeritsBucket(aliasHex));
  if (aliasBucket && Object.prototype.hasOwnProperty.call(aliasBucket, aliasOf)) {
    const targetVal = aliasBucket[aliasOf];
    if (isPlainObject(targetVal)) {
      const targetProf = normalizeMeritProfileInPlace(
        targetVal as unknown as ScriptureMeritProfile
      );
      if (Array.isArray(targetProf.evidenceQuotes) && targetProf.evidenceQuotes.length > 0) {
        prof.evidenceQuotes = targetProf.evidenceQuotes;
      }
    }
  }
  return prof;
}

/**
 * Fetches ONLY the deterministic 64-way hash bucket(s) needed to resolve the full
 * `ScriptureMeritProfile` (including verified verbatim `evidenceQuotes[]` and cross-bucket
 * lossless `quotesAliasOf` mirrors) for a single scripture/dhāraṇī ID, avoiding the 22.8 MiB gz
 * monolithic index on boot. Gracefully falls back to `loadMeritsFullIndex()` if bucket shards
 * are unavailable.
 */
export async function loadMeritsEntry(
  id: string,
  cbetaId?: string
): Promise<ScriptureMeritProfile | null> {
  if (resolvedFullIndex) {
    return lookupFullMerit(resolvedFullIndex, id, cbetaId);
  }

  const keys = buildMeritLookupKeys(id, cbetaId);
  if (keys.length === 0) return null;

  // Check already-loaded buckets in memory first (0ms)
  const hexOrder: string[] = [];
  const hexSeen = new Set<string>();
  for (let i = 0; i < keys.length; i++) {
    const hex = hashMeritKeyToBucketHex(keys[i]);
    const inMem = loadedBuckets.get(hex);
    if (inMem && Object.prototype.hasOwnProperty.call(inMem, keys[i])) {
      const val = inMem[keys[i]];
      if (isPlainObject(val)) {
        const norm = normalizeMeritProfileInPlace(val as unknown as ScriptureMeritProfile);
        return resolveBucketQuotesAlias(keys[i], norm);
      }
    }
    if (!hexSeen.has(hex)) {
      hexSeen.add(hex);
      hexOrder.push(hex);
    }
  }

  // Fetch required unique buckets in parallel (typically 1 bucket!)
  const results = await Promise.all(hexOrder.map((hex) => loadMeritsBucket(hex)));
  let anyBucketLoaded = false;
  for (let i = 0; i < results.length; i++) {
    if (results[i] !== null) {
      anyBucketLoaded = true;
    }
  }

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const hex = hashMeritKeyToBucketHex(key);
    const bucket = loadedBuckets.get(hex);
    if (bucket && Object.prototype.hasOwnProperty.call(bucket, key)) {
      const val = bucket[key];
      if (isPlainObject(val)) {
        const norm = normalizeMeritProfileInPlace(val as unknown as ScriptureMeritProfile);
        return resolveBucketQuotesAlias(key, norm);
      }
    }
  }

  if (anyBucketLoaded) {
    return null;
  }

  // Graceful fallback for environments hosting only monolithic merits-index-v2.json.gz
  const full = await loadMeritsFullIndex();
  return lookupFullMerit(full, id, cbetaId);
}

/**
 * Shared contract for DharaniReader: loads ONLY the single hash bucket for `entry`
 * (~150 KiB .gz, cached in RAM + IDB + CacheStorage), lazy-normalizes once, and falls
 * back cleanly to `merits-index-v2.json.gz` if buckets are unavailable.
 * Preserves the exact scholarly invariant of `lookupOwnMeritProfile`:
 * - For CBETA sūtras (`canon-scripture-*`): resolves via `entry.id` + `entry.provenance?.cbetaId`.
 * - For non-CBETA entries (DB1–DB30, GRETIL): resolves strictly via `entry.id` only.
 */
export async function loadMeritProfileForEntry(
  entry: Pick<DharaniEntry, 'id'> & { provenance?: { cbetaId?: string } }
): Promise<ScriptureMeritProfile | null> {
  if (!entry || typeof entry.id !== 'string') return null;
  const isCanonSutra = entry.id.startsWith('canon-scripture-');
  const own = isCanonSutra
    ? await loadMeritsEntry(entry.id, entry.provenance?.cbetaId)
    : await loadMeritsEntry(entry.id);
  if (!own || !own.hasMerits) return null;
  const summary = (own.shortSummaryZh || own.summaryZh || '').trim();
  if (!summary) return null;
  return own;
}

/**
 * Batch-fetches ONLY the deterministic 64-way hash buckets needed for a small set of exact
 * merit index keys (e.g. 1–12 matched wiki-link targets such as `canon:T19n0945`) in parallel,
 * resolving any cross-bucket lossless `quotesAliasOf` pointers without ever downloading the
 * 22.80 MiB `merits-index-v2.json.gz` monolith.
 */
export async function loadMeritsEntriesByKeys(
  rawKeys: readonly string[]
): Promise<Record<string, ScriptureMeritProfile>> {
  const out: Record<string, ScriptureMeritProfile> = Object.create(null);
  if (!Array.isArray(rawKeys) || rawKeys.length === 0) return out;

  const uniqueKeys: string[] = [];
  const keySeen = new Set<string>();
  for (let i = 0; i < rawKeys.length; i++) {
    const k = typeof rawKeys[i] === 'string' ? rawKeys[i].trim() : '';
    if (!k || DANGEROUS_KEYS.has(k) || keySeen.has(k)) continue;
    keySeen.add(k);
    uniqueKeys.push(k);
  }
  if (uniqueKeys.length === 0) return out;

  if (resolvedFullIndex) {
    for (let i = 0; i < uniqueKeys.length; i++) {
      const k = uniqueKeys[i];
      const hit = lookupFullMerit(resolvedFullIndex, k);
      if (hit) out[k] = hit;
    }
    return out;
  }

  const missingHexes: string[] = [];
  const hexSeen = new Set<string>();
  let anyBucketLoaded = false;
  for (let i = 0; i < uniqueKeys.length; i++) {
    const hex = hashMeritKeyToBucketHex(uniqueKeys[i]);
    if (loadedBuckets.has(hex)) {
      anyBucketLoaded = true;
    } else if (!hexSeen.has(hex)) {
      hexSeen.add(hex);
      missingHexes.push(hex);
    }
  }

  if (missingHexes.length > 0) {
    const fetched = await Promise.all(missingHexes.map((hex) => loadMeritsBucket(hex)));
    for (let i = 0; i < fetched.length; i++) {
      if (fetched[i] !== null) anyBucketLoaded = true;
    }
  }

  if (!anyBucketLoaded) {
    const full = await loadMeritsFullIndex();
    if (full) {
      for (let i = 0; i < uniqueKeys.length; i++) {
        const k = uniqueKeys[i];
        const hit = lookupFullMerit(full, k);
        if (hit) out[k] = hit;
      }
    }
    return out;
  }

  const aliasWork: Array<Promise<void>> = [];
  for (let i = 0; i < uniqueKeys.length; i++) {
    const key = uniqueKeys[i];
    const hex = hashMeritKeyToBucketHex(key);
    const bucket = loadedBuckets.get(hex);
    if (!bucket) continue;
    let foundKey: string | null = null;
    if (Object.prototype.hasOwnProperty.call(bucket, key)) {
      foundKey = key;
    } else if (!key.startsWith('canon:') && Object.prototype.hasOwnProperty.call(bucket, `canon:${key}`)) {
      foundKey = `canon:${key}`;
    }
    if (!foundKey) continue;
    const val = bucket[foundKey];
    if (!isPlainObject(val)) continue;
    const norm = normalizeMeritProfileInPlace(val as unknown as ScriptureMeritProfile);
    aliasWork.push(
      resolveBucketQuotesAlias(foundKey, norm).then((resolved) => {
        out[key] = resolved;
      })
    );
  }
  if (aliasWork.length > 0) {
    await Promise.all(aliasWork);
  }
  return out;
}

export function loadMeritsFullIndex(): Promise<MeritsIndexPayload | null> {
  if (!fullIndexPromise) {
    let p: Promise<MeritsIndexPayload | null> | null = null;
    p = (async () => {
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
      if (v1) {
        resolvedFullIndex = v1;
      } else if (fullIndexPromise === p) {
        fullIndexPromise = null;
      }
      return v1;
    })().catch(() => {
      if (fullIndexPromise === p) fullIndexPromise = null;
      return null;
    });
    fullIndexPromise = p;
  }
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
        const normalized = normalizedProfilesWeak.has(val)
          ? (val as unknown as ScriptureMeritProfile)
          : normalizeMeritProfile(val as unknown as ScriptureMeritProfile);
        const aliasOf =
          typeof normalized.quotesAliasOf === 'string' ? normalized.quotesAliasOf.trim() : '';
        if (
          aliasOf &&
          aliasOf !== key &&
          !DANGEROUS_KEYS.has(aliasOf) &&
          normalized.evidenceQuotes.length === 0 &&
          Object.prototype.hasOwnProperty.call(entries, aliasOf)
        ) {
          const target = entries[aliasOf];
          if (
            isPlainObject(target) &&
            Array.isArray(target.evidenceQuotes) &&
            target.evidenceQuotes.length > 0
          ) {
            normalized.evidenceQuotes = target.evidenceQuotes;
          }
        }
        return normalized;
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
