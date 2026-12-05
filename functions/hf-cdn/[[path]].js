/**
 * Cloudflare Pages Edge Function: /hf-cdn/*
 * Proxies ONNX neural models (sa.onnx, sa_female.onnx, vocabs.json), cloud corpus shards,
 * and static scripture translation shards from Hugging Face Hub CDN through Cloudflare's edge
 * with version-aware caching:
 *   - `translations/manifest.json.gz`: short non-immutable TTL (5 min) so dataset upgrades
 *     propagate immediately without 7-day edge/browser lock-in.
 *   - `translations/*?v=<ver>`: 7-day immutable caching keyed by query string `?v=`.
 *   - `translations/*` (legacy unversioned): moderate 1-hour non-immutable caching.
 *   - Other assets (ONNX models, corpus/*, canon/*): 7-day immutable caching.
 */
const HF_CDN_UPSTREAM = 'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main';
const HF_CDN_ORIGIN = 'https://huggingface.co';
const HF_CDN_PREFIX_PATH = '/bhrum108/sarva-dharani-kosa-tts/resolve/main/';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, Accept, If-None-Match, If-Modified-Since',
};

const OPTIONS_CORS_HEADERS = {
  ...CORS_HEADERS,
  'Access-Control-Max-Age': '86400',
};

const MANIFEST_CACHE_TTL_SEC = 300;
const MANIFEST_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=600';

const UNVERSIONED_TRANSLATION_TTL_SEC = 3600;
const UNVERSIONED_TRANSLATION_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=86400';

const IMMUTABLE_CACHE_TTL_SEC = 604800;
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=604800, immutable';

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/;
const RAW_PATH_FORBIDDEN_RE = /[\x00-\x1f\x7f-\x9f?#]/;

function getEdgeCache() {
  return typeof caches !== 'undefined' && caches && caches.default ? caches.default : null;
}

function scheduleCachePut(context, cache, key, response) {
  try {
    const putPromise = cache.put(key, response);
    if (context && typeof context.waitUntil === 'function') {
      context.waitUntil(putPromise.catch(() => {}));
    } else if (putPromise && typeof putPromise.catch === 'function') {
      putPromise.catch(() => {});
    }
  } catch {
    // Ignore edge cache storage errors (e.g. non-cacheable responses)
  }
}

function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  if (ifNoneMatch.trim() === '*') return true;
  const normTarget = etag.trim().replace(/^W\//i, '');
  return ifNoneMatch
    .split(',')
    .some((candidate) => candidate.trim().replace(/^W\//i, '') === normTarget);
}

function extractRawPath(params, incomingUrl) {
  if (Array.isArray(params?.path)) {
    const joined = params.path
      .filter((seg) => typeof seg === 'string' && seg.length > 0)
      .join('/');
    if (joined.length > 0) {
      return joined;
    }
  } else if (typeof params?.path === 'string' && params.path.length > 0) {
    return params.path;
  }
  return incomingUrl.pathname.replace(/^\/hf-cdn\/?/, '');
}

function normalizeRawRelativePath(rawPath) {
  return String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/');
}

function resolveNoEscape(segments) {
  const stack = [];
  for (const seg of segments) {
    if (!seg) continue;
    const lower = seg.toLowerCase();
    if (lower === '.' || lower === '%2e') continue;
    if (lower === '..' || lower === '.%2e' || lower === '%2e.' || lower === '%2e%2e') {
      if (stack.length === 0) {
        return null;
      }
      stack.pop();
      continue;
    }
    stack.push(seg);
  }
  return stack;
}

function decodeSegmentOnce(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    // Malformed UTF-8 bytes in one segment must never abort ASCII percent-decoding (e.g. %2F, %6D)
    return segment.replace(/%([0-7][0-9a-fA-F])/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16))
    );
  }
}

function decodeSegmentForPolicy(segment) {
  let current = segment;
  for (let i = 0; i < 3; i++) {
    const decoded = decodeSegmentOnce(current);
    if (decoded === current) break;
    current = decoded;
  }
  return current;
}

function resolveUpstreamAndPolicyPath(rawPath, incomingUrl) {
  if (typeof rawPath !== 'string' || RAW_PATH_FORBIDDEN_RE.test(rawPath)) {
    return null;
  }
  const normalizedRaw = normalizeRawRelativePath(rawPath);
  const rawSegments = normalizedRaw ? normalizedRaw.split('/').filter(Boolean) : [];
  const rawResolved = resolveNoEscape(rawSegments);
  if (rawResolved === null) {
    return null;
  }

  let resolvedUpstream;
  try {
    resolvedUpstream = new URL(`${HF_CDN_UPSTREAM}/${rawResolved.join('/')}${incomingUrl.search}`);
  } catch {
    return null;
  }
  if (
    resolvedUpstream.origin !== HF_CDN_ORIGIN ||
    !resolvedUpstream.pathname.startsWith(HF_CDN_PREFIX_PATH)
  ) {
    return null;
  }

  const upstreamRelPath = resolvedUpstream.pathname.slice(HF_CDN_PREFIX_PATH.length);
  const decodedParts = [];
  for (const seg of upstreamRelPath.split('/')) {
    if (!seg) continue;
    const decoded = decodeSegmentForPolicy(seg);
    if (CONTROL_CHAR_RE.test(decoded)) {
      return null;
    }
    for (const piece of decoded.split(/[/\\]/)) {
      if (piece) decodedParts.push(piece);
    }
  }

  const policyResolved = resolveNoEscape(decodedParts);
  if (policyResolved === null) {
    return null;
  }

  return {
    upstreamUrl: resolvedUpstream.href,
    policyPath: policyResolved.join('/').toLowerCase(),
  };
}

function resolveCachePolicy(policyPath, incomingUrl) {
  if (policyPath === 'translations/manifest.json.gz') {
    return {
      cacheTtl: MANIFEST_CACHE_TTL_SEC,
      cacheControl: MANIFEST_CACHE_CONTROL,
    };
  }
  if (policyPath.startsWith('translations/')) {
    const hasVersionParam = (incomingUrl.searchParams.get('v') ?? '').trim().length > 0;
    if (hasVersionParam) {
      return {
        cacheTtl: IMMUTABLE_CACHE_TTL_SEC,
        cacheControl: IMMUTABLE_CACHE_CONTROL,
      };
    }
    return {
      cacheTtl: UNVERSIONED_TRANSLATION_TTL_SEC,
      cacheControl: UNVERSIONED_TRANSLATION_CACHE_CONTROL,
    };
  }
  return {
    cacheTtl: IMMUTABLE_CACHE_TTL_SEC,
    cacheControl: IMMUTABLE_CACHE_CONTROL,
  };
}

export async function onRequest(context) {
  const { request, params } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: OPTIONS_CORS_HEADERS });
  }

  const incomingUrl = new URL(request.url);
  const rawPath = extractRawPath(params, incomingUrl);
  const resolved = resolveUpstreamAndPolicyPath(rawPath, incomingUrl);
  if (!resolved) {
    return new Response('Invalid path', {
      status: 400,
      headers: CORS_HEADERS,
    });
  }

  const { upstreamUrl, policyPath } = resolved;
  const { cacheTtl, cacheControl } = resolveCachePolicy(policyPath, incomingUrl);

  const edgeCache = getEdgeCache();
  const isRangeReq = Boolean(request.headers.get('range'));
  const isKeepAlive = incomingUrl.searchParams.has('keepalive');
  const canUseEdgeCache =
    Boolean(edgeCache) &&
    (request.method === 'GET' || request.method === 'HEAD') &&
    !isRangeReq &&
    !isKeepAlive;
  const cacheKey = canUseEdgeCache
    ? new Request(`${incomingUrl.origin}/hf-cdn/${policyPath}${incomingUrl.search}`, {
        method: 'GET',
      })
    : null;

  if (canUseEdgeCache && cacheKey) {
    try {
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        for (const [k, v] of Object.entries(CORS_HEADERS)) {
          hitHeaders.set(k, v);
        }
        hitHeaders.set('Cache-Control', cacheControl);
        hitHeaders.set('X-Edge-Cache', 'HIT');

        const inm = request.headers.get('if-none-match');
        if (etagMatches(inm, hitHeaders.get('etag'))) {
          return new Response(null, { status: 304, headers: hitHeaders });
        }

        return new Response(request.method === 'HEAD' ? null : cached.body, {
          status: cached.status,
          headers: hitHeaders,
        });
      }
    } catch {
      // Fall through to upstream fetch on cache read errors
    }
  }

  const forwardHeaders = new Headers();
  let hasForwardHeaders = false;
  for (const key of ['range', 'if-none-match', 'if-modified-since']) {
    const val = request.headers.get(key);
    if (val) {
      forwardHeaders.set(key, val);
      hasForwardHeaders = true;
    }
  }

  const fetchInit = {
    method: request.method,
    redirect: 'follow',
    cf: {
      cacheEverything: true,
      cacheTtl,
    },
  };
  if (hasForwardHeaders) {
    fetchInit.headers = forwardHeaders;
  }

  try {
    const upstreamResp = await fetch(upstreamUrl, fetchInit);

    const respHeaders = new Headers(upstreamResp.headers);
    respHeaders.delete('set-cookie');
    respHeaders.delete('set-cookie2');
    for (const [k, v] of Object.entries(CORS_HEADERS)) {
      respHeaders.set(k, v);
    }
    if (upstreamResp.ok || upstreamResp.status === 304) {
      respHeaders.set('Cache-Control', cacheControl);
    }
    if (canUseEdgeCache) {
      respHeaders.set('X-Edge-Cache', 'MISS');
    }

    const respBody =
      upstreamResp.status === 204 || upstreamResp.status === 304 || request.method === 'HEAD'
        ? null
        : upstreamResp.body;

    const finalResp = new Response(respBody, {
      status: upstreamResp.status,
      headers: respHeaders,
    });

    if (canUseEdgeCache && cacheKey && request.method === 'GET' && upstreamResp.status === 200) {
      scheduleCachePut(context, edgeCache, cacheKey, finalResp.clone());
    }

    return finalResp;
  } catch (err) {
    return new Response(`HF CDN Proxy Error: ${String(err)}`, {
      status: 502,
      headers: CORS_HEADERS,
    });
  }
}

export const onRequestGet = onRequest;
