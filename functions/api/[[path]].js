/**
 * Cloudflare Pages Edge Function: /api/*
 * Transparently proxies /api/tts, /api/syllable/*, /api/health, and /api/tts/cache/*
 * from sarvakosa.com (via Visa Cloudflare Anycast IPs) to the Hugging Face 48kHz Sanskrit Neural VITS API Space,
 * enabling mainland China users to use 48kHz neural recitation directly without a VPN/proxy.
 */
const HF_TTS_UPSTREAM = 'https://bhrum108-sarva-dharani-kosa-tts-api.hf.space';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, Accept, If-None-Match',
  'Access-Control-Expose-Headers': 'X-Syllable-Timings, X-Sample-Rate, X-Audio-Source, X-Edge-Cache',
};

const OPTIONS_CORS_HEADERS = {
  ...CORS_HEADERS,
  'Access-Control-Max-Age': '86400',
};

const IMMUTABLE_TTS_CACHE_CONTROL = 'public, max-age=604800, immutable';
const CORPUS_CACHE_CONTROL = 'public, max-age=86400, stale-while-revalidate=604800';
const HEALTH_CACHE_CONTROL = 'public, max-age=15, s-maxage=30, stale-while-revalidate=60';
const MAX_POST_TTS_CACHE_BODY_BYTES = 16384;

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
    // Ignore edge cache storage errors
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

async function sha256Hex(input) {
  const encoded = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function resolveGetCachePolicy(incomingUrl) {
  if (incomingUrl.searchParams.has('keepalive')) {
    return null;
  }
  const p = incomingUrl.pathname;
  if (p.startsWith('/api/syllable/') || p.startsWith('/api/tts/cache/') || p === '/api/tts') {
    return {
      cacheControl: IMMUTABLE_TTS_CACHE_CONTROL,
      cacheKeyUrl: incomingUrl.href,
    };
  }
  if (p.startsWith('/api/corpus/')) {
    return {
      cacheControl: CORPUS_CACHE_CONTROL,
      cacheKeyUrl: incomingUrl.href,
    };
  }
  if (p === '/api/health' || p === '/api/info') {
    return {
      cacheControl: HEALTH_CACHE_CONTROL,
      cacheKeyUrl: `${incomingUrl.origin}${p}`,
    };
  }
  return null;
}

async function buildPostTtsCacheKey(incomingUrl, request, rawBody) {
  if (
    incomingUrl.pathname !== '/api/tts' ||
    incomingUrl.searchParams.has('keepalive') ||
    !rawBody ||
    rawBody.length > MAX_POST_TTS_CACHE_BODY_BYTES ||
    typeof crypto === 'undefined' ||
    !crypto.subtle
  ) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.text !== 'string') {
      return null;
    }
    const canonical = JSON.stringify({
      text: parsed.text.trim(),
      script: String(parsed.script || 'auto').trim().toLowerCase(),
      voice: String(parsed.voice || 'male').trim().toLowerCase(),
      rate: Number.isFinite(Number(parsed.rate)) ? Number(parsed.rate).toFixed(3) : '1.000',
      response_format: String(
        parsed.response_format ||
          parsed.format ||
          incomingUrl.searchParams.get('response_format') ||
          incomingUrl.searchParams.get('format') ||
          ''
      )
        .trim()
        .toLowerCase(),
      accept: (request.headers.get('accept') || '').trim().toLowerCase(),
    });
    const hash = await sha256Hex(canonical);
    return new Request(`${incomingUrl.origin}/__edge_cache/api/tts/v1/${hash}`, {
      method: 'GET',
    });
  } catch {
    return null;
  }
}

export async function onRequest(context) {
  const { request } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: OPTIONS_CORS_HEADERS });
  }

  const incomingUrl = new URL(request.url);
  const upstreamUrl = `${HF_TTS_UPSTREAM}${incomingUrl.pathname}${incomingUrl.search}`;
  const edgeCache = getEdgeCache();
  const isRangeReq = Boolean(request.headers.get('range'));

  let cacheKey = null;
  let cacheControl = null;
  let postBodyText = null;

  if (edgeCache && (request.method === 'GET' || request.method === 'HEAD') && !isRangeReq) {
    const policy = resolveGetCachePolicy(incomingUrl);
    if (policy) {
      cacheControl = policy.cacheControl;
      cacheKey = new Request(policy.cacheKeyUrl, { method: 'GET' });
    }
  } else if (edgeCache && request.method === 'POST' && incomingUrl.pathname === '/api/tts') {
    try {
      postBodyText = await request.text();
      cacheKey = await buildPostTtsCacheKey(incomingUrl, request, postBodyText);
      if (cacheKey) {
        cacheControl = IMMUTABLE_TTS_CACHE_CONTROL;
      }
    } catch {
      postBodyText = null;
      cacheKey = null;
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
        if (
          request.method === 'GET' &&
          etagMatches(request.headers.get('if-none-match'), hitHeaders.get('etag'))
        ) {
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

  const headers = new Headers();
  for (const key of ['content-type', 'accept', 'range', 'if-none-match']) {
    const val = request.headers.get(key);
    if (val) headers.set(key, val);
  }

  const init = {
    method: request.method,
    headers,
    redirect: 'follow',
  };

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = postBodyText !== null ? postBodyText : request.body;
  }

  try {
    const upstreamResp = await fetch(upstreamUrl, init);
    const respHeaders = new Headers(upstreamResp.headers);
    respHeaders.delete('set-cookie');
    respHeaders.delete('set-cookie2');
    for (const [k, v] of Object.entries(CORS_HEADERS)) {
      respHeaders.set(k, v);
    }
    if (cacheControl && (upstreamResp.ok || upstreamResp.status === 304)) {
      respHeaders.set('Cache-Control', cacheControl);
    }
    if (edgeCache && cacheKey) {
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

    if (
      edgeCache &&
      cacheKey &&
      cacheControl &&
      request.method !== 'HEAD' &&
      upstreamResp.status === 200
    ) {
      scheduleCachePut(context, edgeCache, cacheKey, finalResp.clone());
    }

    return finalResp;
  } catch (err) {
    return new Response(
      JSON.stringify({ error: 'Upstream TTS API unreachable', detail: String(err) }),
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
