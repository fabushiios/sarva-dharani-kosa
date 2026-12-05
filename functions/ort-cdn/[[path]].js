/**
 * Cloudflare Pages Edge Function: /ort-cdn/*
 * Proxies onnxruntime-web JS & WASM SIMD binaries through Cloudflare's edge with 1-year caching
 * so mainland China users never fail if cdn.jsdelivr.net or unpkg.com is throttled.
 */
const ORT_UPSTREAM = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, Accept, If-None-Match, If-Modified-Since',
};

const OPTIONS_CORS_HEADERS = {
  ...CORS_HEADERS,
  'Access-Control-Max-Age': '86400',
};

const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const SAFE_ORT_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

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
    // Ignore edge cache put errors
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

function sanitizeOrtFilePath(params, incomingUrl) {
  const raw = Array.isArray(params?.path)
    ? params.path.join('/')
    : typeof params?.path === 'string' && params.path.length > 0
      ? params.path
      : incomingUrl.pathname.replace(/^\/ort-cdn\/?/, '');
  if (!raw || raw.includes('\\') || /[\x00-\x1f\x7f?#%]/.test(raw)) {
    return null;
  }
  const segments = raw.replace(/^\/+|\/+$/g, '').split('/');
  if (segments.length === 0) return null;
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || !SAFE_ORT_SEGMENT_RE.test(seg)) {
      return null;
    }
  }
  return segments.join('/');
}

export async function onRequest(context) {
  const { request, params } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: OPTIONS_CORS_HEADERS });
  }

  const incomingUrl = new URL(request.url);
  const file = sanitizeOrtFilePath(params, incomingUrl);
  if (!file) {
    return new Response('Invalid ORT asset path', { status: 400, headers: CORS_HEADERS });
  }

  const upstreamUrl = `${ORT_UPSTREAM}/${file}`;
  const edgeCache = getEdgeCache();
  const isRangeReq = Boolean(request.headers.get('range'));
  const canUseEdgeCache =
    Boolean(edgeCache) && (request.method === 'GET' || request.method === 'HEAD') && !isRangeReq;
  const cacheKey = canUseEdgeCache
    ? new Request(`${incomingUrl.origin}/ort-cdn/${file}`, { method: 'GET' })
    : null;

  if (canUseEdgeCache && cacheKey) {
    try {
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        for (const [k, v] of Object.entries(CORS_HEADERS)) {
          hitHeaders.set(k, v);
        }
        hitHeaders.set('Cache-Control', IMMUTABLE_CACHE_CONTROL);
        hitHeaders.set('X-Edge-Cache', 'HIT');
        if (etagMatches(request.headers.get('if-none-match'), hitHeaders.get('etag'))) {
          return new Response(null, { status: 304, headers: hitHeaders });
        }
        return new Response(request.method === 'HEAD' ? null : cached.body, {
          status: cached.status,
          headers: hitHeaders,
        });
      }
    } catch {
      // Fall through to upstream fetch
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
      cacheTtl: 31536000,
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
    if (file.endsWith('.wasm')) {
      respHeaders.set('Content-Type', 'application/wasm');
    } else if (file.endsWith('.js') || file.endsWith('.mjs')) {
      respHeaders.set('Content-Type', 'application/javascript; charset=utf-8');
    }
    if (upstreamResp.ok || upstreamResp.status === 304) {
      respHeaders.set('Cache-Control', IMMUTABLE_CACHE_CONTROL);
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
    return new Response(`ORT Proxy Error: ${String(err)}`, {
      status: 502,
      headers: CORS_HEADERS,
    });
  }
}

export const onRequestGet = onRequest;
