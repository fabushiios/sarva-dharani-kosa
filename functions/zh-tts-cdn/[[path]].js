/**
 * Cloudflare Pages Edge Function: /zh-tts-cdn/*
 * Proxies lightweight 18.6 MB int8 Piper Chinese Neural VITS ONNX acoustic models
 * (`xiao_ya.onnx` — BZNSYP studio female, `chaowen.onnx` — CC0 broadcast male)
 * from Hugging Face Hub CDN through Cloudflare's edge with 7-day immutable caching
 * and strict allowlisting so mainland China and global users alike get fast, CORS-safe downloads.
 */
const ALLOWED_ZH_VITS_UPSTREAMS = Object.freeze({
  'xiao_ya.onnx':
    'https://huggingface.co/csukuangfj2/vits-piper-zh_CN-xiao_ya-medium-int8/resolve/main/zh_CN-xiao_ya-medium.onnx',
  'chaowen.onnx':
    'https://huggingface.co/csukuangfj2/vits-piper-zh_CN-chaowen-medium-int8/resolve/main/zh_CN-chaowen-medium.onnx',
});

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, Accept',
  'Timing-Allow-Origin': '*',
};

const IMMUTABLE_CACHE_TTL_SEC = 604800;
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=604800, s-maxage=604800, immutable';
const UPSTREAM_TIMEOUT_MS = 45_000;

function resolveAllowedUpstream(params, incomingUrl) {
  let raw = '';
  if (Array.isArray(params?.path) && params.path.length > 0) {
    raw = params.path.filter((s) => typeof s === 'string' && s.length > 0).join('/');
  } else if (typeof params?.path === 'string' && params.path.length > 0) {
    raw = params.path;
  } else {
    raw = incomingUrl.pathname.replace(/^\/zh-tts-cdn\/?/, '');
  }

  if (
    !raw ||
    raw.includes('\\') ||
    raw.includes('%') ||
    raw.includes('..') ||
    raw.includes('?') ||
    raw.includes('#')
  ) {
    return null;
  }
  const normalized = raw.replace(/^\/+|\/+$/g, '');
  if (!Object.prototype.hasOwnProperty.call(ALLOWED_ZH_VITS_UPSTREAMS, normalized)) {
    return null;
  }
  return {
    relPath: normalized,
    upstreamUrl: ALLOWED_ZH_VITS_UPSTREAMS[normalized],
  };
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
  const safe = resolveAllowedUpstream(params, incomingUrl);
  if (!safe) {
    return new Response('Invalid Chinese VITS TTS asset path', {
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
    if (
      forwardHeaders.has('range') ||
      forwardHeaders.has('if-none-match') ||
      forwardHeaders.has('if-modified-since')
    ) {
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
      respHeaders.set('CDN-Cache-Control', IMMUTABLE_CACHE_CONTROL);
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
    return new Response('Chinese VITS TTS CDN upstream unavailable', {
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
