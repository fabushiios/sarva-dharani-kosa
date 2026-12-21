/**
 * Cloudflare Pages Edge Function: /zh-tts-cdn/*
 * Proxies Kokoro-82M-v1.1-zh ONNX acoustic model weights (`onnx/*.onnx`),
 * voice style embeddings (`voices/*.bin`), and tokenizer metadata (`tokenizer.json`)
 * from Hugging Face Hub CDN (`onnx-community/Kokoro-82M-v1.1-zh-ONNX`, Apache 2.0)
 * through Cloudflare's edge with 7-day immutable caching and strict path allowlisting
 * so mainland China and global users alike get fast, CORS-safe downloads.
 */
const ZH_TTS_UPSTREAM = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.1-zh-ONNX/resolve/main';
const ZH_TTS_ORIGIN = 'https://huggingface.co';
const ZH_TTS_PREFIX_PATH = '/onnx-community/Kokoro-82M-v1.1-zh-ONNX/resolve/main/';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, Accept',
};

const IMMUTABLE_CACHE_TTL_SEC = 604800;
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=604800, immutable';
const UPSTREAM_TIMEOUT_MS = 45_000;

const ALLOWED_ZH_TTS_REL_PATH_RE =
  /^(?:onnx\/[a-zA-Z0-9._-]+\.onnx|voices\/[a-zA-Z0-9._-]+\.bin|tokenizer\.json|config\.json)$/;

function extractSafeRelPath(params, incomingUrl) {
  let raw = '';
  if (Array.isArray(params?.path) && params.path.length > 0) {
    raw = params.path.filter((s) => typeof s === 'string' && s.length > 0).join('/');
  } else if (typeof params?.path === 'string' && params.path.length > 0) {
    raw = params.path;
  } else {
    raw = incomingUrl.pathname.replace(/^\/zh-tts-cdn\/?/, '');
  }

  if (!raw || raw.includes('\\') || raw.includes('%') || raw.includes('..') || raw.includes('?') || raw.includes('#')) {
    return null;
  }
  const normalized = raw.replace(/^\/+|\/+$/g, '');
  if (!ALLOWED_ZH_TTS_REL_PATH_RE.test(normalized)) {
    return null;
  }

  let resolved;
  try {
    resolved = new URL(`${ZH_TTS_UPSTREAM}/${normalized}`);
  } catch {
    return null;
  }
  if (
    resolved.origin !== ZH_TTS_ORIGIN ||
    !resolved.pathname.startsWith(ZH_TTS_PREFIX_PATH) ||
    resolved.pathname !== `${ZH_TTS_PREFIX_PATH}${normalized}`
  ) {
    return null;
  }
  return { relPath: normalized, upstreamUrl: resolved.href };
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
  const safe = extractSafeRelPath(params, incomingUrl);
  if (!safe) {
    return new Response('Invalid Chinese TTS asset path', {
      status: 400,
      headers: {
        ...CORS_HEADERS,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const forwardHeaders = new Headers();
  for (const key of ['range', 'if-none-match', 'if-modified-since']) {
    const val = request.headers?.get?.(key);
    if (val) forwardHeaders.set(key, val);
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS) : null;

  try {
    const upstreamInit = {
      method,
      redirect: 'follow',
      signal: controller?.signal,
      cf: {
        cacheEverything: true,
        cacheTtl: IMMUTABLE_CACHE_TTL_SEC,
        cacheTtlByStatus: {
          '200-299': IMMUTABLE_CACHE_TTL_SEC,
          '404': 0,
          '500-599': 0,
        },
      },
    };
    if (forwardHeaders.has('range') || forwardHeaders.has('if-none-match') || forwardHeaders.has('if-modified-since')) {
      upstreamInit.headers = forwardHeaders;
    }

    const upstreamResp = await fetch(safe.upstreamUrl, upstreamInit);

    const respHeaders = new Headers(upstreamResp.headers);
    respHeaders.delete('set-cookie');
    for (const [k, v] of Object.entries(CORS_HEADERS)) {
      respHeaders.set(k, v);
    }
    respHeaders.set('X-Content-Type-Options', 'nosniff');
    if (upstreamResp.ok || upstreamResp.status === 304) {
      respHeaders.set('Cache-Control', IMMUTABLE_CACHE_CONTROL);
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
    return new Response('Chinese TTS CDN upstream unavailable', {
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

export const onRequestGet = onRequest;
