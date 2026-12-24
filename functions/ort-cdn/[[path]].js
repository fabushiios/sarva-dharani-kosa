/**
 * Cloudflare Pages Edge Function: /ort-cdn/*
 * Proxies onnxruntime-web JS & WASM SIMD binaries through Cloudflare's edge with 1-year caching
 * so mainland China users never fail if cdn.jsdelivr.net or unpkg.com is throttled.
 */
const ORT_UPSTREAM = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist';
const ORT_UPSTREAM_ORIGIN = 'https://cdn.jsdelivr.net';
const ORT_UPSTREAM_PREFIX = '/npm/onnxruntime-web@1.20.1/dist/';
const ALLOWED_ORT_FILENAME_RE = /^[a-zA-Z0-9._-]+\.(?:js|mjs|wasm)$/;
const UPSTREAM_TIMEOUT_MS = 20_000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, Accept',
};

function extractSafeOrtFilename(params, incomingUrl) {
  let raw = '';
  if (Array.isArray(params?.path) && params.path.length > 0) {
    raw = params.path.join('/');
  } else if (typeof params?.path === 'string' && params.path.length > 0) {
    raw = params.path;
  } else {
    raw = incomingUrl.pathname.replace(/^\/ort-cdn\/?/, '');
  }
  if (!raw || raw.includes('/') || raw.includes('\\') || raw.includes('%') || raw.includes('..')) {
    return null;
  }
  if (!ALLOWED_ORT_FILENAME_RE.test(raw)) {
    return null;
  }
  let resolved;
  try {
    resolved = new URL(`${ORT_UPSTREAM}/${raw}`);
  } catch {
    return null;
  }
  if (
    resolved.origin !== ORT_UPSTREAM_ORIGIN ||
    !resolved.pathname.startsWith(ORT_UPSTREAM_PREFIX) ||
    resolved.pathname !== `${ORT_UPSTREAM_PREFIX}${raw}`
  ) {
    return null;
  }
  return { file: raw, upstreamUrl: resolved.href };
}

export async function onRequest(context) {
  const { request, params } = context;
  const method = String(request.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: {
        ...CORS_HEADERS,
        Allow: 'GET, HEAD, OPTIONS',
      },
    });
  }

  const incomingUrl = new URL(request.url);
  const safe = extractSafeOrtFilename(params, incomingUrl);
  if (!safe) {
    return new Response('Invalid ORT asset path', {
      status: 400,
      headers: {
        ...CORS_HEADERS,
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  const { file, upstreamUrl } = safe;
  const forwardHeaders = new Headers();
  const rangeVal = request.headers?.get?.('range');
  if (rangeVal) forwardHeaders.set('Range', rangeVal);

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS) : null;

  try {
    const upstreamResp = await fetch(upstreamUrl, {
      method,
      headers: forwardHeaders,
      redirect: 'follow',
      signal: controller?.signal,
      cf: {
        cacheEverything: true,
        cacheTtl: 31536000,
        cacheTtlByStatus: {
          '200-299': 31536000,
          '404': 0,
          '500-599': 0,
        },
      },
    });

    const respHeaders = new Headers(upstreamResp.headers);
    respHeaders.delete('set-cookie');
    for (const [k, v] of Object.entries(CORS_HEADERS)) {
      respHeaders.set(k, v);
    }
    respHeaders.set('X-Content-Type-Options', 'nosniff');

    if (upstreamResp.ok) {
      if (file.endsWith('.wasm')) {
        respHeaders.set('Content-Type', 'application/wasm');
      } else if (file.endsWith('.js') || file.endsWith('.mjs')) {
        respHeaders.set('Content-Type', 'application/javascript; charset=utf-8');
      }
      respHeaders.set('Cache-Control', 'public, max-age=31536000, immutable');
      respHeaders.set('CDN-Cache-Control', 'public, max-age=31536000, immutable');
    }

    const respBody =
      method === 'HEAD' || upstreamResp.status === 204 || upstreamResp.status === 304
        ? null
        : upstreamResp.body;

    return new Response(respBody, {
      status: upstreamResp.status,
      headers: respHeaders,
    });
  } catch {
    return new Response('ORT Proxy Error: upstream unreachable', {
      status: 502,
      headers: {
        ...CORS_HEADERS,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
