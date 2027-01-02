/**
 * edge-lib/seoAssets.js
 *
 * Zero-dependency Edge asset loader, UTF-16 FNV-1a bucket hashing,
 * gzip decompression, content negotiation, and HTTP response utilities
 * for Cloudflare Pages Functions & Node 22 Vitest.
 */

import { enrichSeoVerse } from './sanskritRuntime.js';

export const CANONICAL_ORIGIN = 'https://sarvakosa.com';
export const SITE_NAME_ZH = '梵音宝典';
export const SITE_NAME_EN = 'Sarva-Dhāraṇī-Kośa';
export const SITE_NAME_FULL = '梵音宝典 · Sarva-Dhāraṇī-Kośa';
export const OG_IMAGE_URL = `${CANONICAL_ORIGIN}/og-image.png`;
export const HF_CANON_CDN_BASE =
  'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/canon/cbeta';

export const ROBOTS_INDEX =
  'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1';
export const ROBOTS_NOINDEX = 'noindex, follow';

export const MERIT_TAG_TO_SLUG = {
  '消业灭罪': 'karma-purification',
  '增长福慧': 'merit-wisdom',
  '开智证悟': 'awakening-wisdom',
  '满愿成就': 'wish-fulfillment',
  '息灾护身': 'protection-warding',
  '超度往生': 'pureland-rebirth',
  '伏魔除障': 'obstacle-removal',
  '延寿愈病': 'longevity-healing',
};

export const MERIT_OBJECT_LABELS = {
  SUTRA: '经典功德 (Sūtra)',
  DHARANI: '陀罗尼/真言功德 (Dhāraṇī)',
  BUDDHA_NAME: '称念佛菩萨名号 (Buddha-nāma)',
  PRACTICE_OFFERING: '修持供养功德 (Practice & Offering)',
  RELIC_IMAGE: '塔像舍利功德 (Stūpa & Relics)',
  GENERAL_DHARMA: '正法通义功德 (General Dharma)',
};

export const TOPIC_GROUP_META = {
  philosophy: { zh: '核心佛理与法相', en: 'Core Buddhist Philosophy' },
  sutra: { zh: '大乘根本经典', en: 'Major Buddhist Sūtras' },
  dharani: { zh: '陀罗尼真言与本尊', en: 'Dhāraṇīs, Mantras & Deities' },
  tradition: { zh: '宗派源流与藏经', en: 'Traditions & Canons' },
  practice: { zh: '悉昙梵音与修学功德', en: 'Phonetics, Practice & Merits' },
};

export const SEO_ASSET_CACHE_MAX_ENTRIES = 8;
const MAX_CACHE_ENTRIES = SEO_ASSET_CACHE_MAX_ENTRIES;
const CACHE_BY_FETCHER = new WeakMap();
const FALLBACK_CACHE = new Map();

/**
 * Deterministic 32-bit FNV-1a over UTF-16 code units.
 * Matches `scripts/build_merits_shards.ts` & `src/data/seo/seoContracts.ts` byte-for-byte.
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
 * Strips `canon:` or `canon-scripture-` prefix before merits bucket hashing.
 */
export function normalizeMeritBucketKey(rawKey) {
  return String(rawKey || '').trim().replace(/^(?:canon:|canon-scripture-)/, '');
}

export function hashMeritKeyToBucketHex(rawKey) {
  return fnv1aBucketHex(normalizeMeritBucketKey(rawKey), 64);
}

/**
 * Strips Sanskrit diacritics and normalizes to lowercase ASCII slug form for fallback lookup.
 */
export function foldDiacritics(input) {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function encodePathSegment(seg) {
  return encodeURIComponent(String(seg || '').normalize('NFC'));
}

export function normalizePathname(pathname) {
  let p = String(pathname || '/').trim();
  if (!p.startsWith('/')) p = `/${p}`;
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p || '/';
}

export function buildCanonicalUrl(pathname) {
  return `${CANONICAL_ORIGIN}${normalizePathname(pathname)}`;
}

export function buildMarkdownUrl(pathname) {
  const norm = normalizePathname(pathname);
  if (norm === '/') return `${CANONICAL_ORIGIN}/llms.txt`;
  if (norm.endsWith('.md')) return `${CANONICAL_ORIGIN}${norm}`;
  return `${CANONICAL_ORIGIN}${norm}.md`;
}

/**
 * Safe URI decoding (never throws on malformed percent-encoding).
 */
export function safeDecodeSegment(seg) {
  const raw = String(seg || '');
  try {
    return decodeURIComponent(raw).normalize('NFC');
  } catch {
    return raw.normalize('NFC');
  }
}

/**
 * Parses Accept header quality weights to determine whether the client prefers text/markdown.
 */
export function acceptPrefersMarkdown(acceptHeader) {
  if (!acceptHeader || typeof acceptHeader !== 'string') return false;
  const lower = acceptHeader.toLowerCase();
  if (!lower.includes('text/markdown') && !lower.includes('text/x-markdown')) {
    return false;
  }
  let mdQ = -1;
  let htmlQ = -1;
  for (const part of lower.split(',')) {
    const tokens = part.trim().split(';');
    const mime = (tokens[0] || '').trim();
    let q = 1;
    for (let i = 1; i < tokens.length; i++) {
      const m = tokens[i].trim().match(/^q=([0-9.]+)$/);
      if (m) {
        const parsed = parseFloat(m[1]);
        if (!Number.isNaN(parsed)) q = parsed;
      }
    }
    if (mime === 'text/markdown' || mime === 'text/x-markdown') {
      if (q > mdQ) mdQ = q;
    } else if (mime === 'text/html' || mime === 'application/xhtml+xml') {
      if (q > htmlQ) htmlQ = q;
    }
  }
  if (mdQ <= 0) return false;
  return htmlQ < 0 || mdQ >= htmlQ;
}

/**
 * Extracts clean route segment and markdown negotiation state for catch-all `[[path]].js` routes.
 */
export function parseRouteRequest(context, routePrefix) {
  const { request, params } = context;
  const url = new URL(request.url);
  const cleanPrefix = normalizePathname(routePrefix);

  let rawSegments = [];
  if (Array.isArray(params?.path)) {
    rawSegments = params.path.filter((s) => typeof s === 'string' && s.length > 0);
  } else if (typeof params?.path === 'string' && params.path.length > 0) {
    rawSegments = params.path.split('/').filter(Boolean);
  } else {
    let rel = url.pathname;
    if (rel === cleanPrefix || rel === `${cleanPrefix}/`) {
      rel = '';
    } else if (rel.startsWith(`${cleanPrefix}/`)) {
      rel = rel.slice(cleanPrefix.length + 1);
    } else if (rel === `${cleanPrefix}.md`) {
      rel = 'index.md';
    }
    rawSegments = rel.split('/').filter(Boolean);
  }

  let rawJoined = rawSegments.map((s) => safeDecodeSegment(s)).join('/').replace(/^\/+|\/+$/g, '');
  let isMdSuffix = false;
  if (/\.md$/i.test(rawJoined)) {
    isMdSuffix = true;
    rawJoined = rawJoined.slice(0, -3);
  }
  if (rawJoined === 'index') {
    rawJoined = '';
  }

  const formatParam = (url.searchParams.get('format') || '').toLowerCase();
  const wantsMarkdown =
    isMdSuffix ||
    formatParam === 'markdown' ||
    formatParam === 'md' ||
    acceptPrefersMarkdown(request.headers?.get?.('accept') || '');

  const isInvalid =
    rawJoined.length > 512 ||
    rawJoined.includes('..') ||
    /[\x00-\x1f\x7f]/.test(rawJoined);

  return {
    url,
    slug: rawJoined,
    isIndex: rawJoined.length === 0,
    isMdSuffix,
    wantsMarkdown,
    isInvalid,
    method: String(request.method || 'GET').toUpperCase(),
  };
}

/**
 * Standard HTTP method guard for GET / HEAD / OPTIONS read-only SSR routes.
 */
export function guardReadOnlyMethod(request) {
  const method = String(request?.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Accept, Content-Type',
        Allow: 'GET, HEAD, OPTIONS',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: {
        Allow: 'GET, HEAD, OPTIONS',
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
  return null;
}

/**
 * Builds a clean HTTP 301/308 redirect Response (edge-cacheable for 301).
 */
export function buildRedirectResponse(location, status = 301, method = 'GET') {
  const headers = new Headers();
  headers.set('Location', location);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set(
    'Cache-Control',
    status === 301 || status === 308
      ? 'public, max-age=86400, s-maxage=604800'
      : 'no-store'
  );
  if (status === 301 || status === 308) {
    headers.set('CDN-Cache-Control', 'public, max-age=604800');
  }
  return new Response(method === 'HEAD' ? null : null, { status, headers });
}

/**
 * Canonicalizes `www.sarvakosa.com` -> `https://sarvakosa.com`, `http://sarvakosa.com` -> `https://`,
 * and strips redundant trailing slashes (`/sutra/` -> `/sutra`, `/dharani/x/` -> `/dharani/x`)
 * in a SINGLE 301 hop, preserving query strings.
 * Leaves `*.pages.dev`, `localhost`, and `cn.sarvakosa.com` on their own host (only stripping trailing slashes).
 */
export function maybeRedirectCanonical(request) {
  const method = String(request?.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return null;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  const isApex = host === 'sarvakosa.com';
  const isWww = host === 'www.sarvakosa.com';
  const shouldCanonicalizeHost = isWww || (isApex && url.protocol === 'http:');

  const rawPath = url.pathname || '/';
  const normalizedPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') || '/' : rawPath;
  const hasTrailingSlash = rawPath !== normalizedPath;

  if (!shouldCanonicalizeHost && !hasTrailingSlash) {
    return null;
  }

  const targetOrigin = shouldCanonicalizeHost ? CANONICAL_ORIGIN : url.origin;
  const target = `${targetOrigin}${normalizedPath}${url.search || ''}`;
  if (target === url.toString()) return null;

  return buildRedirectResponse(target, 301, method);
}

/**
 * Builds an HTML Response with full SEO/GEO headers.
 */
export function buildHtmlResponse(html, { canonicalUrl, markdownUrl, status = 200, noindex = false, method = 'GET' }) {
  const headers = new Headers();
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Vary', 'Accept');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  const cacheControl =
    status >= 500
      ? 'no-store'
      : status === 200
        ? 'public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400'
        : 'public, max-age=300, stale-while-revalidate=3600';
  const cdnCacheControl =
    status >= 500
      ? 'no-store'
      : status === 200
        ? 'public, max-age=604800, stale-while-revalidate=86400'
        : 'public, max-age=300, stale-while-revalidate=3600';
  headers.set('Cache-Control', cacheControl);
  headers.set('CDN-Cache-Control', cdnCacheControl);
  if (status === 200 && markdownUrl) {
    headers.set(
      'Link',
      `<${markdownUrl}>; rel="alternate"; type="text/markdown", <${CANONICAL_ORIGIN}/llms.txt>; rel="alternate"; type="text/markdown"`
    );
  }
  if (noindex || status === 404) {
    headers.set('X-Robots-Tag', ROBOTS_NOINDEX);
  }
  return new Response(method === 'HEAD' ? null : html, { status, headers });
}

/**
 * Builds a clean Markdown Response for `.md` twin routes and `Accept: text/markdown`.
 */
export function buildMarkdownResponse(markdown, { canonicalUrl, status = 200, noindex = false, method = 'GET' }) {
  const headers = new Headers();
  headers.set('Content-Type', 'text/markdown; charset=utf-8');
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Vary', 'Accept');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  const cacheControl =
    status >= 500
      ? 'no-store'
      : status === 200
        ? 'public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400'
        : 'public, max-age=300, stale-while-revalidate=3600';
  const cdnCacheControl =
    status >= 500
      ? 'no-store'
      : status === 200
        ? 'public, max-age=604800, stale-while-revalidate=86400'
        : 'public, max-age=300, stale-while-revalidate=3600';
  headers.set('Cache-Control', cacheControl);
  headers.set('CDN-Cache-Control', cdnCacheControl);
  if (canonicalUrl) {
    headers.set('Link', `<${canonicalUrl}>; rel="canonical"`);
  }
  if (noindex || status === 404) {
    headers.set('X-Robots-Tag', ROBOTS_NOINDEX);
  }
  return new Response(method === 'HEAD' ? null : markdown, { status, headers });
}

function getCacheForAssets(assets) {
  const key = assets && typeof assets.fetch === 'function' ? assets.fetch : null;
  if (!key) return FALLBACK_CACHE;
  let cache = CACHE_BY_FETCHER.get(key);
  if (!cache) {
    cache = new Map();
    CACHE_BY_FETCHER.set(key, cache);
  }
  return cache;
}

function cacheSetBounded(cache, key, value) {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, value);
}

export function clearSeoAssetCache() {
  FALLBACK_CACHE.clear();
}

/**
 * Reads an ArrayBuffer from a Response and gunzips if gzip magic bytes (0x1f 0x8b) are present.
 */
export async function parseJsonOrGzipResponse(response) {
  const buf = await response.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.length === 0) return null;

  let text;
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream is unavailable in this runtime');
    }
    const stream = new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'));
    text = await new Response(stream).text();
  } else {
    text = new TextDecoder('utf-8').decode(bytes);
  }
  return JSON.parse(text);
}

/**
 * Loads a static JSON or `.json.gz` asset from `context.env.ASSETS` with bounded in-isolate caching.
 */
export async function loadStaticJsonAsset(context, assetPath) {
  const assets = context?.env?.ASSETS;
  if (!assets || typeof assets.fetch !== 'function') {
    return null;
  }
  const cache = getCacheForAssets(assets);
  if (cache.has(assetPath)) {
    const val = cache.get(assetPath);
    // Refresh LRU order
    cache.delete(assetPath);
    cache.set(assetPath, val);
    return val;
  }

  try {
    const baseUrl = context?.request?.url || `${CANONICAL_ORIGIN}/`;
    const assetUrl = new URL(assetPath, baseUrl);
    const resp = await assets.fetch(new Request(assetUrl.toString(), { method: 'GET' }));
    if (!resp || !resp.ok) {
      return null;
    }
    const parsed = await parseJsonOrGzipResponse(resp);
    if (parsed !== null && parsed !== undefined) {
      cacheSetBounded(cache, assetPath, parsed);
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function loadDharaniAliases(context) {
  return (await loadStaticJsonAsset(context, '/seo/dharani-aliases.json')) || {
    generatedAt: '',
    slugToId: {},
    idToSlug: {},
    cbetaToSlugs: {},
    featured: [],
  };
}

export async function loadDharaniIndex(context) {
  const raw = await loadStaticJsonAsset(context, '/seo/dharani-index.json.gz');
  return Array.isArray(raw) ? raw : [];
}

export async function loadDharaniBucket(context, bucketHex) {
  return await loadStaticJsonAsset(context, `/seo/dharani-buckets/bucket-${bucketHex}.json.gz`);
}

function withEnrichedVerses(entry) {
  if (!entry || typeof entry !== 'object') return entry;
  if (!Array.isArray(entry.verses) || entry.verses.length === 0) return entry;
  if (entry.__versesEnriched) return entry;
  const enriched = {
    ...entry,
    verses: entry.verses.map((v) => enrichSeoVerse(v)),
  };
  Object.defineProperty(enriched, '__versesEnriched', { value: true, enumerable: false });
  return enriched;
}

export async function loadDharaniById(context, entryId) {
  const id = String(entryId || '').trim().normalize('NFC');
  if (!id) return null;
  const hex = fnv1aBucketHex(id, 64);
  const bucket = await loadDharaniBucket(context, hex);
  if (!bucket || typeof bucket !== 'object') return null;
  if (bucket[id]) return withEnrichedVerses(bucket[id]);

  // Fallback case-insensitive / NFC match inside the same bucket
  const lower = id.toLowerCase();
  for (const [k, v] of Object.entries(bucket)) {
    if (k.toLowerCase() === lower || (v && typeof v.id === 'string' && v.id.toLowerCase() === lower)) {
      return withEnrichedVerses(v);
    }
  }
  return null;
}

/**
 * Resolves a dhāraṇī by friendly slug (e.g. `great-compassion-mantra`) OR raw corpus `entryId`.
 */
export async function loadDharaniBySlugOrId(context, slugOrId) {
  const raw = String(slugOrId || '').trim().normalize('NFC');
  if (!raw) return null;

  const aliases = await loadDharaniAliases(context);
  const slugToId = aliases?.slugToId || {};
  const idToSlug = aliases?.idToSlug || {};
  const featured = Array.isArray(aliases?.featured) ? aliases.featured : [];

  const lower = raw.toLowerCase();
  const mappedId = slugToId[raw] || slugToId[lower] || null;
  const targetId = mappedId || raw;

  const entry = await loadDharaniById(context, targetId);
  if (!entry) return null;

  const canonicalSlug = entry.slug || idToSlug[entry.id] || null;
  const aliasRecord =
    featured.find(
      (f) =>
        (canonicalSlug && f.slug === canonicalSlug) ||
        f.entryId === entry.id ||
        f.id === entry.id
    ) || null;

  return {
    entry,
    aliasRecord,
    aliases,
    canonicalSlug,
    canonicalPath: canonicalSlug
      ? `/dharani/${encodePathSegment(canonicalSlug)}`
      : `/dharani/${encodePathSegment(entry.id)}`,
  };
}

export async function loadCanonCatalog(context) {
  const raw = await loadStaticJsonAsset(context, '/seo/canon-catalog.json.gz');
  return Array.isArray(raw) ? raw : [];
}

/**
 * Finds a CBETA scripture in `canon-catalog.json.gz` (supports case-insensitive lookup).
 */
export async function loadSutraCatalogItem(context, rawId) {
  const clean = normalizeMeritBucketKey(rawId);
  if (!clean) return null;
  const catalog = await loadCanonCatalog(context);
  if (!catalog.length) return null;

  // Build or reuse O(1) lookup index cached on the catalog array? Avoid mutating frozen arrays;
  // linear scan over 5,017 objects takes <0.3ms in V8, or cache in WeakMap!
  let idx = CANON_INDEX_CACHE.get(catalog);
  if (!idx) {
    idx = new Map();
    for (const item of catalog) {
      if (item && item.id) {
        idx.set(item.id, item);
        idx.set(item.id.toUpperCase(), item);
      }
    }
    CANON_INDEX_CACHE.set(catalog, idx);
  }
  return idx.get(clean) || idx.get(clean.toUpperCase()) || null;
}

const CANON_INDEX_CACHE = new WeakMap();

/**
 * Loads a verified MERIT-SPEC v4.0 profile from `/corpus/merits-buckets/bucket-<hex>.json.gz`,
 * resolving `quotesAliasOf` cleanly with at most 1 extra bucket fetch.
 */
export async function loadMeritProfile(context, rawKey) {
  const raw = String(rawKey || '').trim();
  if (!raw) return null;
  const cleaned = raw.replace(/^entry:/, '');
  const bare = normalizeMeritBucketKey(cleaned);
  if (!bare) return null;

  const hex = fnv1aBucketHex(bare, 64);
  const bucketPayload = await loadStaticJsonAsset(
    context,
    `/corpus/merits-buckets/bucket-${hex}.json.gz`
  );
  const entries = bucketPayload?.entries;
  if (!entries || typeof entries !== 'object') return null;

  const found =
    entries[raw] ||
    entries[cleaned] ||
    entries[bare] ||
    entries[`canon:${bare}`] ||
    entries[`entry:${bare}`] ||
    null;

  if (!found || typeof found !== 'object') return null;

  const hasQuotes = Array.isArray(found.evidenceQuotes) && found.evidenceQuotes.length > 0;
  if (!hasQuotes && typeof found.quotesAliasOf === 'string' && found.quotesAliasOf.trim()) {
    const aliasKey = found.quotesAliasOf.trim();
    const aliasCleaned = aliasKey.replace(/^entry:/, '');
    const aliasBare = normalizeMeritBucketKey(aliasCleaned);
    const aliasHex = fnv1aBucketHex(aliasBare, 64);
    const aliasEntries =
      aliasHex === hex
        ? entries
        : (await loadStaticJsonAsset(context, `/corpus/merits-buckets/bucket-${aliasHex}.json.gz`))
            ?.entries;
    const aliasTarget =
      aliasEntries?.[aliasKey] ||
      aliasEntries?.[aliasCleaned] ||
      aliasEntries?.[aliasBare] ||
      aliasEntries?.[`canon:${aliasBare}`] ||
      aliasEntries?.[`entry:${aliasBare}`] ||
      null;
    if (aliasTarget && Array.isArray(aliasTarget.evidenceQuotes) && aliasTarget.evidenceQuotes.length > 0) {
      return {
        ...found,
        evidenceQuotes: aliasTarget.evidenceQuotes,
      };
    }
  }

  return found;
}

/**
 * Fetches full on-demand primary CBETA scripture text from Hugging Face CDN
 * with a strict 2.5s AbortController timeout + Cloudflare 7d edge cache.
 * Gracefully returns null if offline, timed out, or in unit-test environments.
 */
export async function fetchCbetaPrimaryText(col, id, timeoutMs = 2500) {
  const safeCol = String(col || '').trim();
  const safeId = String(id || '').trim();
  if (!/^[A-Za-z0-9_-]{1,8}$/.test(safeCol) || !/^[A-Za-z0-9_.-]{2,32}$/.test(safeId)) {
    return null;
  }
  if (typeof fetch !== 'function') return null;

  const url = `${HF_CANON_CDN_BASE}/${encodeURIComponent(safeCol)}/${encodeURIComponent(safeId)}.json.gz`;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const resp = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller?.signal,
      cf: {
        cacheTtl: 604800,
        cacheEverything: true,
      },
    });
    if (!resp || !resp.ok) return null;
    const parsed = await parseJsonOrGzipResponse(resp);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export async function loadTopics(context) {
  const data = await loadStaticJsonAsset(context, '/seo/topics.json.gz');
  return data && Array.isArray(data.topics)
    ? data
    : { version: '1.0', generatedAt: '', topics: [] };
}

export async function loadSitePages(context) {
  const data = await loadStaticJsonAsset(context, '/seo/site-pages.json.gz');
  return (
    data || {
      version: '1.0',
      generatedAt: '',
      stats: {},
      faqs: [],
      pages: {},
      buleiList: [],
      seedSyllables: [],
    }
  );
}

export async function loadDatabases(context) {
  const data = await loadStaticJsonAsset(context, '/seo/databases.json.gz');
  return data && Array.isArray(data.databases)
    ? data
    : { version: '1.0', generatedAt: '', databases: [] };
}

export async function loadGlossaryFeatured(context) {
  const data = await loadStaticJsonAsset(context, '/seo/glossary-featured.json.gz');
  return data && Array.isArray(data.featured)
    ? data
    : { version: '1.0', generatedAt: '', totalTerms: 0, featured: [] };
}

/**
 * Looks up a glossary term across the 32 FNV-1a glossary buckets.
 * Tries exact lowercased NFC key first, then ASCII-folded fallback key.
 */
export async function loadGlossaryTerm(context, slugOrTerm) {
  const raw = String(slugOrTerm || '').trim().normalize('NFC');
  if (!raw) return null;

  const normKey = raw.toLowerCase();
  const hex = fnv1aBucketHex(normKey, 32);
  const bucket = await loadStaticJsonAsset(context, `/seo/glossary-buckets/bucket-${hex}.json.gz`);
  if (bucket && typeof bucket === 'object') {
    if (bucket[normKey]) {
      return { term: bucket[normKey], bucket };
    }
    // Check matching slug inside bucket
    for (const v of Object.values(bucket)) {
      if (v && typeof v.slug === 'string' && v.slug.toLowerCase() === normKey) {
        return { term: v, bucket };
      }
    }
  }

  // Fallback: diacritic-folded key (e.g. user visited `/glossary/prajñā` when slug is `prajna`)
  const folded = foldDiacritics(normKey).replace(/\s+/g, '-');
  if (folded && folded !== normKey) {
    const foldedHex = fnv1aBucketHex(folded, 32);
    const foldedBucket =
      foldedHex === hex
        ? bucket
        : await loadStaticJsonAsset(context, `/seo/glossary-buckets/bucket-${foldedHex}.json.gz`);
    if (foldedBucket && typeof foldedBucket === 'object') {
      if (foldedBucket[folded]) {
        return { term: foldedBucket[folded], bucket: foldedBucket };
      }
      for (const v of Object.values(foldedBucket)) {
        if (v && typeof v.slug === 'string' && foldDiacritics(v.slug) === folded) {
          return { term: v, bucket: foldedBucket };
        }
      }
    }
  }

  return null;
}

export async function loadMeritsCategories(context) {
  const data = await loadStaticJsonAsset(context, '/seo/merits-categories.json.gz');
  return data && Array.isArray(data.categories)
    ? data
    : { version: '1.0', generatedAt: '', stats: {}, targetObjects: {}, categories: [] };
}

export async function loadSpaShellManifest(context) {
  try {
    const data = await loadStaticJsonAsset(context, '/seo/spa-shell-manifest.json');
    if (data && Array.isArray(data.scripts) && data.scripts.length > 0) {
      return {
        scripts: data.scripts,
        styles: Array.isArray(data.styles) ? data.styles : [],
        preloads: Array.isArray(data.preloads) ? data.preloads : [],
      };
    }
    return null;
  } catch {
    return null;
  }
}
