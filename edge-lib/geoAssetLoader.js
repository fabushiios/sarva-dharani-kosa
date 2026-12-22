/**
 * edge-lib/geoAssetLoader.js
 *
 * Zero-dependency, Cloudflare Pages Functions & Node 22 (Vitest) compatible static asset
 * loader for Sarva-Dhāraṇī-Kośa (梵音宝典, https://sarvakosa.com) GEO Machine API shards.
 *
 * Uses Web Fetch API (`context.env.ASSETS.fetch`) + `DecompressionStream('gzip')` +
 * memory-bounded in-isolate `Map` caching (isolated per `ASSETS.fetch` reference via
 * `WeakMap` so Cloudflare isolates share cache while unit tests stay isolated).
 */

import { enrichSeoVerse } from './sanskritRuntime.js';

export const CANONICAL_ORIGIN = 'https://sarvakosa.com';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const PINNED_SHARD_PATHS = new Set([
  '/seo/geo-search-index.json.gz',
  '/seo/dharani-aliases.json',
  '/seo/canon-catalog.json.gz',
  '/seo/topics.json.gz',
  '/seo/merits-categories.json.gz',
  '/seo/site-pages.json.gz',
  '/seo/databases.json.gz',
]);

export const GEO_BUCKET_CACHE_MAX_ENTRIES = 8;
const MAX_BUCKET_CACHE_ENTRIES = GEO_BUCKET_CACHE_MAX_ENTRIES;
const MERITS_BUCKET_COUNT = 64;
const DHARANI_BUCKET_COUNT = 64;
const GLOSSARY_BUCKET_COUNT = 32;

const textDecoder = new TextDecoder('utf-8');

/** @type {WeakMap<Function, { pinned: Map<string, any>, buckets: Map<string, any>, inFlight: Map<string, Promise<any>>, derived: Map<string, any> }>} */
let fetcherCaches = new WeakMap();
let fallbackCache = createCacheStore();

function createCacheStore() {
  return {
    pinned: new Map(),
    buckets: new Map(),
    inFlight: new Map(),
    derived: new Map(),
  };
}

function getCacheStore(assets) {
  if (assets && typeof assets.fetch === 'function') {
    let store = fetcherCaches.get(assets.fetch);
    if (!store) {
      store = createCacheStore();
      fetcherCaches.set(assets.fetch, store);
    }
    return store;
  }
  return fallbackCache;
}

/**
 * Clears all in-isolate caches (primarily for deterministic unit testing).
 */
export function clearGeoAssetCache() {
  fetcherCaches = new WeakMap();
  fallbackCache = createCacheStore();
}

/**
 * Exact UTF-16 FNV-1a bucket hash matching `scripts/build_merits_shards.ts`
 * and `src/data/seo/seoContracts.ts`.
 *
 * @param {string} rawKey
 * @param {number} bucketCount
 * @returns {string} 2-char lowercase hex bucket id (`00`..`3f` or `00`..`1f`)
 */
export function fnv1aBucketHex(rawKey, bucketCount) {
  const key = String(rawKey || '');
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % bucketCount).toString(16).padStart(2, '0');
}

/**
 * Strips leading `canon:` or `canon-scripture-` prefix before hashing merits buckets.
 * Matches `normalizeMeritBucketKey` in `scripts/build_merits_shards.ts`.
 *
 * @param {string} rawKey
 * @returns {string}
 */
export function normalizeMeritBucketKey(rawKey) {
  return String(rawKey || '').trim().replace(/^(?:canon:|canon-scripture-)/, '');
}

/**
 * Computes the deterministic 64-way bucket hex for `/corpus/merits-buckets/bucket-<hex>.json.gz`.
 *
 * @param {string} rawKey
 * @returns {string}
 */
export function hashMeritBucketHex(rawKey) {
  return fnv1aBucketHex(normalizeMeritBucketKey(rawKey), MERITS_BUCKET_COUNT);
}

/**
 * Safely checks plain object own property while preventing prototype pollution access.
 *
 * @param {unknown} obj
 * @param {string} key
 * @returns {boolean}
 */
export function hasSafeOwn(obj, key) {
  return Boolean(
    obj &&
      typeof obj === 'object' &&
      typeof key === 'string' &&
      key.length > 0 &&
      !DANGEROUS_KEYS.has(key) &&
      Object.prototype.hasOwnProperty.call(obj, key)
  );
}

/**
 * Safely decodes a URI component without throwing on malformed percent-encoding.
 *
 * @param {string} raw
 * @returns {string}
 */
export function safeDecodeURIComponent(raw) {
  const value = String(raw || '');
  if (!value.includes('%')) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Encodes a single path segment using NFC normalization.
 *
 * @param {string} segment
 * @returns {string}
 */
export function encodePathSegment(segment) {
  return encodeURIComponent(String(segment || '').normalize('NFC'));
}

/**
 * Decompresses gzip payloads (detected via 0x1f 0x8b magic bytes) using Web
 * `DecompressionStream('gzip')`, or decodes plain UTF-8 JSON if already decompressed.
 *
 * @param {Response} response
 * @returns {Promise<any>}
 */
async function decodeJsonResponse(response) {
  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) return null;

  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (isGzip) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream is unavailable in this runtime');
    }
    const stream = new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'));
    const text = await new Response(stream).text();
    return JSON.parse(text);
  }

  return JSON.parse(textDecoder.decode(bytes));
}

function readFromStore(store, assetPath) {
  if (store.pinned.has(assetPath)) {
    return { hit: true, value: store.pinned.get(assetPath) };
  }
  if (store.buckets.has(assetPath)) {
    // Refresh LRU recency
    const val = store.buckets.get(assetPath);
    store.buckets.delete(assetPath);
    store.buckets.set(assetPath, val);
    return { hit: true, value: val };
  }
  return { hit: false, value: null };
}

function writeToStore(store, assetPath, value) {
  if (PINNED_SHARD_PATHS.has(assetPath)) {
    store.pinned.set(assetPath, value);
    return;
  }
  if (store.buckets.has(assetPath)) {
    store.buckets.delete(assetPath);
  } else if (store.buckets.size >= MAX_BUCKET_CACHE_ENTRIES) {
    const oldestKey = store.buckets.keys().next().value;
    if (oldestKey !== undefined) {
      store.buckets.delete(oldestKey);
    }
  }
  store.buckets.set(assetPath, value);
}

/**
 * Loads a static `.json` or `.json.gz` asset via `context.env.ASSETS.fetch(...)`
 * with gzip streaming and in-isolate caching. Returns `null` cleanly if missing or unreadable.
 *
 * @param {any} context Cloudflare Pages Function context
 * @param {Request | string} request Incoming Request (or URL string)
 * @param {string} assetPath Absolute asset path (e.g. `/seo/geo-search-index.json.gz`)
 * @returns {Promise<any | null>}
 */
export async function loadStaticJson(context, request, assetPath) {
  const assets = context?.env?.ASSETS;
  if (!assets || typeof assets.fetch !== 'function') {
    return null;
  }

  const normalizedPath = assetPath.startsWith('/') ? assetPath : `/${assetPath}`;
  const store = getCacheStore(assets);
  const cached = readFromStore(store, normalizedPath);
  if (cached.hit) {
    return cached.value;
  }

  if (store.inFlight.has(normalizedPath)) {
    return store.inFlight.get(normalizedPath);
  }

  const baseUrl =
    typeof request === 'string'
      ? request
      : request && typeof request.url === 'string'
        ? request.url
        : `${CANONICAL_ORIGIN}/`;

  const promise = (async () => {
    try {
      const targetUrl = new URL(normalizedPath, baseUrl);
      const resp = await assets.fetch(new Request(targetUrl.toString(), { method: 'GET' }));
      if (!resp || !resp.ok) {
        return null;
      }
      const parsed = await decodeJsonResponse(resp);
      if (parsed !== null && parsed !== undefined) {
        writeToStore(store, normalizedPath, parsed);
      }
      return parsed;
    } catch {
      return null;
    } finally {
      store.inFlight.delete(normalizedPath);
    }
  })();

  store.inFlight.set(normalizedPath, promise);
  return promise;
}

export async function loadGeoSearchIndex(context, request) {
  return loadStaticJson(context, request, '/seo/geo-search-index.json.gz');
}

export async function loadDharaniAliases(context, request) {
  return loadStaticJson(context, request, '/seo/dharani-aliases.json');
}

export async function loadDharaniBucket(context, request, hex) {
  const bucket = await loadStaticJson(context, request, `/seo/dharani-buckets/bucket-${hex}.json.gz`);
  if (!bucket || typeof bucket !== 'object') return bucket;
  if (!bucket.__enriched) {
    for (const entry of Object.values(bucket)) {
      if (entry && Array.isArray(entry.verses) && entry.verses.length > 0) {
        entry.verses = entry.verses.map((v) => enrichSeoVerse(v));
      }
    }
    Object.defineProperty(bucket, '__enriched', { value: true, enumerable: false });
  }
  return bucket;
}

export async function loadCanonCatalog(context, request) {
  const data = await loadStaticJson(context, request, '/seo/canon-catalog.json.gz');
  return Array.isArray(data) ? data : null;
}

export async function loadTopics(context, request) {
  return loadStaticJson(context, request, '/seo/topics.json.gz');
}

export async function loadGlossaryBucket(context, request, hex) {
  return loadStaticJson(context, request, `/seo/glossary-buckets/bucket-${hex}.json.gz`);
}

export async function loadMeritsCategories(context, request) {
  return loadStaticJson(context, request, '/seo/merits-categories.json.gz');
}

export async function loadSitePages(context, request) {
  return loadStaticJson(context, request, '/seo/site-pages.json.gz');
}

export async function loadDatabases(context, request) {
  return loadStaticJson(context, request, '/seo/databases.json.gz');
}

export async function loadMeritsBucket(context, request, hex) {
  return loadStaticJson(context, request, `/corpus/merits-buckets/bucket-${hex}.json.gz`);
}

/**
 * Builds and caches O(1) lookup tables over `/seo/canon-catalog.json.gz`
 * (by exact uppercase CBETA ID and by Taishō scripture number).
 *
 * @param {any} context
 * @param {Request | string} request
 */
async function getCanonCatalogLookup(context, request) {
  const catalog = await loadCanonCatalog(context, request);
  if (!catalog) return null;

  const store = getCacheStore(context?.env?.ASSETS);
  const cached = store.derived.get('canonCatalogLookup');
  if (cached && cached.source === catalog) {
    return cached;
  }

  const byUpperId = new Map();
  const byTaishoNum = new Map();

  for (let i = 0; i < catalog.length; i++) {
    const item = catalog[i];
    if (!item || typeof item.id !== 'string') continue;
    const upper = item.id.toUpperCase();
    byUpperId.set(upper, item);

    // Index Taishō shorthand numbers (e.g. T08n0251 -> "0251", T19n1022A -> "1022A" & "1022")
    const m = upper.match(/^T\d{2}N(\d{4})([A-Z]?)$/);
    if (m) {
      const fullNum = `${m[1]}${m[2]}`;
      if (!byTaishoNum.has(fullNum)) {
        byTaishoNum.set(fullNum, item);
      }
      if (m[2] && !byTaishoNum.has(m[1])) {
        byTaishoNum.set(m[1], item);
      }
    }
  }

  const lookup = { source: catalog, byUpperId, byTaishoNum };
  store.derived.set('canonCatalogLookup', lookup);
  return lookup;
}

/**
 * Resolves a CBETA sutra ID or Taishō shorthand (`T08n0251`, `canon:T08n0251`,
 * `canon-scripture-T08n0251`, `T251`, `T0251`, `大正藏251`) against `/seo/canon-catalog.json.gz`.
 *
 * @param {any} context
 * @param {Request | string} request
 * @param {string} rawId
 * @returns {Promise<any | null>}
 */
export async function loadCanonSutra(context, request, rawId) {
  const cleaned = safeDecodeURIComponent(rawId)
    .trim()
    .replace(/^(?:canon:|canon-scripture-)/i, '');
  if (!cleaned) return null;

  const lookup = await getCanonCatalogLookup(context, request);
  if (!lookup) return null;

  const upper = cleaned.toUpperCase();
  if (lookup.byUpperId.has(upper)) {
    return lookup.byUpperId.get(upper);
  }

  // Handle non-padded CBETA IDs like T8n251 -> T08n0251
  const looseCbeta = upper.match(/^([A-Z]{1,2})(\d{1,3})N([A-Z]?)(\d{1,4})([A-Z]?)$/);
  if (looseCbeta) {
    const col = looseCbeta[1];
    const vol = looseCbeta[2].padStart(2, '0');
    const numPrefix = looseCbeta[3];
    const num = looseCbeta[4].padStart(4, '0');
    const suffix = looseCbeta[5];
    const candidate = `${col}${vol}N${numPrefix}${num}${suffix}`;
    if (lookup.byUpperId.has(candidate)) {
      return lookup.byUpperId.get(candidate);
    }
  }

  // Handle Taishō shorthand: T251, T0251, T.251, Taisho 251, 大正藏251, No.251
  const taishoMatch = cleaned.match(
    /^(?:(?:T|Taish[oō])[\s._-]*|大正藏?(?:第)?|No\.?\s*)(\d{1,4})([a-zA-Z])?(?:号|號)?$/i
  );
  if (taishoMatch) {
    const padded = taishoMatch[1].padStart(4, '0');
    const suffix = (taishoMatch[2] || '').toUpperCase();
    if (suffix && lookup.byTaishoNum.has(`${padded}${suffix}`)) {
      return lookup.byTaishoNum.get(`${padded}${suffix}`);
    }
    if (lookup.byTaishoNum.has(padded)) {
      return lookup.byTaishoNum.get(padded);
    }
  }

  return null;
}

/**
 * Resolves a dhāraṇī by friendly slug (e.g. `great-compassion-mantra`) or full corpus entry ID.
 *
 * @param {any} context
 * @param {Request | string} request
 * @param {string} slugOrId
 * @returns {Promise<{ record: any, alias: any | null, entryId: string, canonicalSlug: string | null } | null>}
 */
export async function loadDharaniRecord(context, request, slugOrId) {
  const decoded = safeDecodeURIComponent(slugOrId).trim().normalize('NFC');
  if (!decoded || DANGEROUS_KEYS.has(decoded)) return null;

  const aliases = await loadDharaniAliases(context, request);
  const slugToId = aliases?.slugToId && typeof aliases.slugToId === 'object' ? aliases.slugToId : null;
  const idToSlug = aliases?.idToSlug && typeof aliases.idToSlug === 'object' ? aliases.idToSlug : null;
  const featuredList = Array.isArray(aliases?.featured) ? aliases.featured : [];

  const lower = decoded.toLowerCase();
  let resolvedEntryId = decoded;
  let matchedSlug = null;

  if (slugToId) {
    if (hasSafeOwn(slugToId, decoded)) {
      resolvedEntryId = slugToId[decoded];
      matchedSlug = decoded;
    } else if (hasSafeOwn(slugToId, lower)) {
      resolvedEntryId = slugToId[lower];
      matchedSlug = lower;
    }
  }

  const candidateIds = [resolvedEntryId];
  if (decoded !== resolvedEntryId) {
    candidateIds.push(decoded);
  }

  let record = null;
  let finalEntryId = resolvedEntryId;

  for (let i = 0; i < candidateIds.length; i++) {
    const cid = candidateIds[i];
    if (!cid || DANGEROUS_KEYS.has(cid)) continue;
    const hex = fnv1aBucketHex(cid, DHARANI_BUCKET_COUNT);
    const bucket = await loadDharaniBucket(context, request, hex);
    if (bucket && hasSafeOwn(bucket, cid)) {
      record = bucket[cid];
      finalEntryId = cid;
      break;
    }
  }

  if (!record) return null;

  const canonicalSlug =
    matchedSlug ||
    (typeof record.slug === 'string' && record.slug) ||
    (idToSlug && hasSafeOwn(idToSlug, finalEntryId) ? idToSlug[finalEntryId] : null) ||
    null;

  let alias = null;
  if (featuredList.length > 0) {
    alias =
      featuredList.find(
        (item) =>
          item &&
          ((canonicalSlug && item.slug === canonicalSlug) ||
            item.entryId === finalEntryId ||
            item.id === finalEntryId)
      ) || null;
  }

  return {
    record,
    alias,
    entryId: finalEntryId,
    canonicalSlug,
  };
}

/**
 * Folds Sanskrit/Latin diacritics to ASCII lowercase slug form for resilient glossary lookup.
 *
 * @param {string} raw
 * @returns {string}
 */
function toAsciiGlossaryKey(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Looks up a Sanskrit/quadrilingual glossary term in `/seo/glossary-buckets/bucket-<00..1f>.json.gz`.
 *
 * @param {any} context
 * @param {Request | string} request
 * @param {string} rawKey
 * @returns {Promise<any | null>}
 */
export async function loadGlossaryTerm(context, request, rawKey) {
  const decoded = safeDecodeURIComponent(rawKey).trim();
  if (!decoded || DANGEROUS_KEYS.has(decoded)) return null;

  const lower = decoded.toLowerCase();
  const ascii = toAsciiGlossaryKey(decoded);
  const slugified = ascii.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const compact = ascii.replace(/[^a-z0-9]+/g, '');

  const candidates = [];
  for (const key of [lower, ascii, slugified, compact]) {
    if (key && !DANGEROUS_KEYS.has(key) && !candidates.includes(key)) {
      candidates.push(key);
    }
  }

  for (let i = 0; i < candidates.length; i++) {
    const key = candidates[i];
    const hex = fnv1aBucketHex(key, GLOSSARY_BUCKET_COUNT);
    const bucket = await loadGlossaryBucket(context, request, hex);
    if (bucket && hasSafeOwn(bucket, key)) {
      return bucket[key];
    }
  }

  return null;
}

/**
 * Builds prioritized lookup keys for `/corpus/merits-buckets/` matching `meritsService.ts`.
 *
 * @param {string} rawId
 * @param {string} [optionalCbetaId]
 * @returns {string[]}
 */
function buildMeritLookupKeys(rawId, optionalCbetaId) {
  const keys = [];
  const push = (k) => {
    if (k && !DANGEROUS_KEYS.has(k) && !keys.includes(k)) {
      keys.push(k);
    }
  };

  const trimmed = String(rawId || '').trim();
  if (trimmed && !DANGEROUS_KEYS.has(trimmed)) {
    const bare = normalizeMeritBucketKey(trimmed);
    if (trimmed.startsWith('canon:') || trimmed.startsWith('canon-scripture-')) {
      if (bare) {
        push(`canon:${bare}`);
        push(bare);
      }
      push(trimmed);
    } else {
      push(trimmed);
      push(`canon:${trimmed}`);
      if (bare && bare !== trimmed) {
        push(`canon:${bare}`);
        push(bare);
      }
    }
  }

  const cbetaList = Array.isArray(optionalCbetaId)
    ? optionalCbetaId
    : optionalCbetaId
      ? [optionalCbetaId]
      : [];
  for (let i = 0; i < cbetaList.length; i++) {
    const cbeta = String(cbetaList[i] || '').trim();
    if (cbeta && !DANGEROUS_KEYS.has(cbeta)) {
      const bareCbeta = normalizeMeritBucketKey(cbeta);
      if (bareCbeta) {
        push(`canon:${bareCbeta}`);
        push(bareCbeta);
      }
    }
  }

  return keys;
}

/**
 * Loads the full `ScriptureMeritProfile` including verbatim verified `evidenceQuotes[]`
 * from `/corpus/merits-buckets/bucket-<hex>.json.gz`, resolving cross-bucket `quotesAliasOf`
 * mirrors cleanly (capped to 1 hop, never mutating cached bucket objects).
 *
 * @param {any} context
 * @param {Request | string} request
 * @param {string} rawId
 * @param {string} [optionalCbetaId]
 * @returns {Promise<{ key: string, profile: any, resolvedQuotesFrom: string | null } | null>}
 */
export async function loadMeritProfileWithQuotes(context, request, rawId, optionalCbetaId) {
  const keys = buildMeritLookupKeys(rawId, optionalCbetaId);
  if (keys.length === 0) return null;

  // Group unique bucket hexes so we fetch each needed bucket at most once
  const uniqueHexes = [];
  for (let i = 0; i < keys.length; i++) {
    const hex = hashMeritBucketHex(keys[i]);
    if (!uniqueHexes.includes(hex)) {
      uniqueHexes.push(hex);
    }
  }

  const fetchedBuckets = await Promise.all(
    uniqueHexes.map(async (hex) => [hex, await loadMeritsBucket(context, request, hex)])
  );
  const bucketMap = new Map(fetchedBuckets);

  let matchedKey = null;
  let matchedProfile = null;
  let firstEmptyKey = null;
  let firstEmptyProfile = null;

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const hex = hashMeritBucketHex(key);
    const payload = bucketMap.get(hex);
    const entries = payload?.entries && typeof payload.entries === 'object' ? payload.entries : null;
    if (entries && hasSafeOwn(entries, key)) {
      const val = entries[key];
      if (val && typeof val === 'object') {
        const hasOwnQuotes =
          (Array.isArray(val.evidenceQuotes) && val.evidenceQuotes.length > 0) ||
          (typeof val.quotesAliasOf === 'string' && val.quotesAliasOf.trim().length > 0);
        if (val.hasMerits || hasOwnQuotes) {
          matchedKey = key;
          matchedProfile = val;
          break;
        }
        if (!firstEmptyProfile) {
          firstEmptyKey = key;
          firstEmptyProfile = val;
        }
      }
    }
  }

  if (!matchedProfile && firstEmptyProfile) {
    matchedKey = firstEmptyKey;
    matchedProfile = firstEmptyProfile;
  }

  if (!matchedProfile || !matchedKey) {
    return null;
  }

  let evidenceQuotes = Array.isArray(matchedProfile.evidenceQuotes)
    ? matchedProfile.evidenceQuotes
    : [];
  let resolvedQuotesFrom = null;

  const aliasOf =
    typeof matchedProfile.quotesAliasOf === 'string' ? matchedProfile.quotesAliasOf.trim() : '';

  if (
    evidenceQuotes.length === 0 &&
    aliasOf &&
    aliasOf !== matchedKey &&
    !DANGEROUS_KEYS.has(aliasOf)
  ) {
    const aliasHex = hashMeritBucketHex(aliasOf);
    const aliasPayload =
      bucketMap.get(aliasHex) ?? (await loadMeritsBucket(context, request, aliasHex));
    const aliasEntries =
      aliasPayload?.entries && typeof aliasPayload.entries === 'object'
        ? aliasPayload.entries
        : null;
    if (aliasEntries && hasSafeOwn(aliasEntries, aliasOf)) {
      const target = aliasEntries[aliasOf];
      if (target && Array.isArray(target.evidenceQuotes) && target.evidenceQuotes.length > 0) {
        evidenceQuotes = target.evidenceQuotes;
        resolvedQuotesFrom = aliasOf;
      }
    }
  }

  const normalizedSummary =
    (typeof matchedProfile.summaryZh === 'string' && matchedProfile.summaryZh.trim()) ||
    (typeof matchedProfile.shortSummaryZh === 'string' && matchedProfile.shortSummaryZh.trim()) ||
    '';

  const profile = {
    ...matchedProfile,
    summaryZh: normalizedSummary,
    tags: Array.isArray(matchedProfile.tags) ? matchedProfile.tags : [],
    bulletPointsZh: Array.isArray(matchedProfile.bulletPointsZh)
      ? matchedProfile.bulletPointsZh
      : [],
    evidenceQuotes,
  };

  return {
    key: matchedKey,
    profile,
    resolvedQuotesFrom,
  };
}
