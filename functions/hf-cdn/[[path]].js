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
  'Access-Control-Allow-Headers': 'Content-Type, Range, Accept',
};

const MANIFEST_CACHE_TTL_SEC = 300;
const MANIFEST_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=600';

const UNVERSIONED_TRANSLATION_TTL_SEC = 3600;
const UNVERSIONED_TRANSLATION_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=86400';

const IMMUTABLE_CACHE_TTL_SEC = 604800;
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=604800, immutable';

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f-\x9f]/;
const RAW_PATH_FORBIDDEN_RE = /[\x00-\x1f\x7f-\x9f?#]/;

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
  if (rawSegments.length === 0) {
    return null;
  }
  const rawResolved = resolveNoEscape(rawSegments);
  if (rawResolved === null || rawResolved.length === 0) {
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
  if (policyResolved === null || policyResolved.length === 0) {
    return null;
  }

  return {
    upstreamUrl: resolvedUpstream.href,
    policyPath: policyResolved.join('/').toLowerCase(),
  };
}

const CORPUS_MANIFEST_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=86400';

const MUTABLE_CORPUS_MANIFEST_PATHS = new Set([
  'translations/manifest.json',
  'corpus/manifest.json',
  'corpus/manifest.json.gz',
  'corpus/merits-buckets/manifest.json.gz',
  'canon/catalog.json',
  'canon/catalog.json.gz',
]);

function isMutableCorpusManifestOrIndexPath(policyPath) {
  if (MUTABLE_CORPUS_MANIFEST_PATHS.has(policyPath)) {
    return true;
  }
  return /^corpus\/merits-[^/]+\.json(?:\.gz)?$/.test(policyPath);
}

function resolveCachePolicy(policyPath, incomingUrl) {
  if (policyPath === 'translations/manifest.json.gz') {
    return {
      cacheTtl: MANIFEST_CACHE_TTL_SEC,
      cacheControl: MANIFEST_CACHE_CONTROL,
    };
  }
  if (isMutableCorpusManifestOrIndexPath(policyPath)) {
    return {
      cacheTtl: MANIFEST_CACHE_TTL_SEC,
      cacheControl: CORPUS_MANIFEST_CACHE_CONTROL,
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

const UPSTREAM_TIMEOUT_MS = 30_000;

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
  const rawPath = extractRawPath(params, incomingUrl);
  const resolved = resolveUpstreamAndPolicyPath(rawPath, incomingUrl);
  if (!resolved) {
    return new Response('Invalid path', {
      status: 400,
      headers: {
        ...CORS_HEADERS,
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  const { upstreamUrl, policyPath } = resolved;
  const { cacheTtl, cacheControl } = resolveCachePolicy(policyPath, incomingUrl);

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
        cacheTtl,
        cacheTtlByStatus: {
          '200-299': cacheTtl,
          '404': 0,
          '500-599': 0,
        },
      },
    };
    if (forwardHeaders.has('range') || forwardHeaders.has('if-none-match') || forwardHeaders.has('if-modified-since')) {
      upstreamInit.headers = forwardHeaders;
    }

    const upstreamResp = await fetch(upstreamUrl, upstreamInit);

    const respHeaders = new Headers(upstreamResp.headers);
    respHeaders.delete('set-cookie');
    for (const [k, v] of Object.entries(CORS_HEADERS)) {
      respHeaders.set(k, v);
    }
    respHeaders.set('X-Content-Type-Options', 'nosniff');
    if (upstreamResp.ok || upstreamResp.status === 304) {
      respHeaders.set('Cache-Control', cacheControl);
      const cdnCacheControl =
        cacheTtl >= IMMUTABLE_CACHE_TTL_SEC
          ? 'public, max-age=2592000, immutable'
          : cacheControl;
      respHeaders.set('CDN-Cache-Control', cdnCacheControl);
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
    return new Response('HF CDN upstream unavailable', {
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
