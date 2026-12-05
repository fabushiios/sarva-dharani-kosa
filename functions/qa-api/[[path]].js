/**
 * Cloudflare Pages Edge Function: /qa-api/*
 * Transparently proxies /qa-api/api/qa/chat, /qa-api/api/qa/health, /qa-api/api/qa/search,
 * and /qa-api/v1/chat/completions (including real-time SSE `text/event-stream` streaming)
 * from the website domain to the dedicated Hugging Face MITRA-Qwen3.5 Buddhist Sutra Q&A Space.
 */
const DEFAULT_QA_SPACE_ID = 'bhrum108/sarva-dharani-kosa-buddhist-qa';
const DEFAULT_UPSTREAM = `https://${DEFAULT_QA_SPACE_ID.replace(/\//g, '-').toLowerCase()}.hf.space`;
const UPSTREAM_TIMEOUT_MS = 95_000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization',
};

export async function onRequest(context) {
  const { request, env } = context;
  const method = String(request.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (method !== 'GET' && method !== 'POST' && method !== 'HEAD') {
    return new Response(JSON.stringify({ error: `Method not allowed: ${method}` }), {
      status: 405,
      headers: {
        ...CORS_HEADERS,
        Allow: 'GET, POST, HEAD, OPTIONS',
        'Content-Type': 'application/json; charset=utf-8',
      },
    });
  }

  const incomingUrl = new URL(request.url);
  const rawStripped = incomingUrl.pathname.replace(/^\/qa-api/, '') || '/';
  const strippedPath = rawStripped.startsWith('/') ? rawStripped : `/${rawStripped}`;
  const upstreamBase = (
    env && env.HF_QA_UPSTREAM ? String(env.HF_QA_UPSTREAM) : DEFAULT_UPSTREAM
  ).replace(/\/+$/, '');
  const upstreamUrl = `${upstreamBase}${strippedPath}${incomingUrl.search}`;

  const headers = new Headers();
  for (const key of ['content-type', 'accept', 'authorization']) {
    const val = request.headers?.get?.(key);
    if (val) headers.set(key, val);
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS) : null;

  const init = {
    method,
    headers,
    redirect: 'follow',
    signal: controller?.signal,
  };

  if (method === 'POST') {
    init.body = request.body;
  }

  try {
    const upstreamResp = await fetch(upstreamUrl, init);
    const respHeaders = new Headers(upstreamResp.headers);
    respHeaders.delete('set-cookie');
    for (const [k, v] of Object.entries(CORS_HEADERS)) {
      respHeaders.set(k, v);
    }
    respHeaders.set('X-Content-Type-Options', 'nosniff');
    const ct = (respHeaders.get('content-type') || '').toLowerCase();
    if (ct.includes('text/event-stream')) {
      respHeaders.set('Cache-Control', 'no-cache, no-transform');
      respHeaders.set('X-Accel-Buffering', 'no');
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
    return new Response(
      JSON.stringify({
        error: 'Upstream Buddhist Q&A Space unreachable',
      }),
      {
        status: 502,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
          ...CORS_HEADERS,
        },
      }
    );
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
