/**
 * Cloudflare Pages Edge Function: /qa-api/*
 * Transparently proxies /qa-api/api/qa/chat, /qa-api/api/qa/health, /qa-api/api/qa/search,
 * and /qa-api/v1/chat/completions (including real-time SSE `text/event-stream` streaming)
 * from the website domain to the dedicated Hugging Face MITRA-Qwen3.5 Buddhist Sutra Q&A Space.
 */
const DEFAULT_QA_SPACE_ID = 'bhrum108/sarva-dharani-kosa-buddhist-qa';
const DEFAULT_UPSTREAM = `https://${DEFAULT_QA_SPACE_ID.replace(/\//g, '-').toLowerCase()}.hf.space`;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization',
};

const OPTIONS_CORS_HEADERS = {
  ...CORS_HEADERS,
  'Access-Control-Max-Age': '86400',
};

const QA_SEARCH_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=600';
const QA_HEALTH_CACHE_CONTROL = 'public, max-age=15, s-maxage=20, stale-while-revalidate=30';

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

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: OPTIONS_CORS_HEADERS });
  }

  const incomingUrl = new URL(request.url);
  const strippedPath = incomingUrl.pathname.replace(/^\/qa-api/, '') || '/';
  const upstreamBase = (
    env && env.HF_QA_UPSTREAM ? String(env.HF_QA_UPSTREAM) : DEFAULT_UPSTREAM
  ).replace(/\/+$/, '');
  const upstreamUrl = `${upstreamBase}${strippedPath}${incomingUrl.search}`;

  const edgeCache = getEdgeCache();
  const isKeepAlive = incomingUrl.searchParams.has('keepalive');
  let cacheKey = null;
  let cacheControl = null;

  if (edgeCache && (request.method === 'GET' || request.method === 'HEAD') && !isKeepAlive) {
    if (strippedPath === '/api/qa/search') {
      cacheControl = QA_SEARCH_CACHE_CONTROL;
      cacheKey = new Request(incomingUrl.href, { method: 'GET' });
    } else if (strippedPath === '/api/qa/health' || strippedPath === '/api/health') {
      cacheControl = QA_HEALTH_CACHE_CONTROL;
      cacheKey = new Request(`${incomingUrl.origin}/qa-api${strippedPath}`, { method: 'GET' });
    }
  }

  if (edgeCache && cacheKey) {
    try {
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        for (const [k, v] of Object.entries(CORS_HEADERS)) {
          hitHeaders.set(k, v);
        }
        if (cacheControl) {
          hitHeaders.set('Cache-Control', cacheControl);
        }
        hitHeaders.set('X-Edge-Cache', 'HIT');
        return new Response(request.method === 'HEAD' ? null : cached.body, {
          status: cached.status,
          headers: hitHeaders,
        });
      }
    } catch {
      // Fall through to upstream fetch
    }
  }

  const headers = new Headers();
  for (const key of ['content-type', 'accept', 'authorization']) {
    const val = request.headers.get(key);
    if (val) headers.set(key, val);
  }

  const init = {
    method: request.method,
    headers,
    redirect: 'follow',
  };

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body;
  }

  try {
    const upstreamResp = await fetch(upstreamUrl, init);
    const respHeaders = new Headers(upstreamResp.headers);
    for (const [k, v] of Object.entries(CORS_HEADERS)) {
      respHeaders.set(k, v);
    }
    const ct = (respHeaders.get('content-type') || '').toLowerCase();
    const isSse = ct.includes('text/event-stream');
    if (isSse) {
      respHeaders.set('Cache-Control', 'no-cache, no-transform');
      respHeaders.set('X-Accel-Buffering', 'no');
    } else if (cacheControl && upstreamResp.ok) {
      respHeaders.delete('set-cookie');
      respHeaders.delete('set-cookie2');
      respHeaders.set('Cache-Control', cacheControl);
      respHeaders.set('X-Edge-Cache', 'MISS');
    }

    const finalResp = new Response(request.method === 'HEAD' ? null : upstreamResp.body, {
      status: upstreamResp.status,
      headers: respHeaders,
    });

    if (
      edgeCache &&
      cacheKey &&
      cacheControl &&
      !isSse &&
      request.method === 'GET' &&
      upstreamResp.status === 200 &&
      ct.includes('application/json')
    ) {
      scheduleCachePut(context, edgeCache, cacheKey, finalResp.clone());
    }

    return finalResp;
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: 'Upstream Buddhist Q&A Space unreachable',
        upstream: upstreamBase,
        detail: String(err),
      }),
      {
        status: 502,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          ...CORS_HEADERS,
        },
      }
    );
  }
}
