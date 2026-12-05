/**
 * Cloudflare Pages Edge Function: /api/*
 * Transparently proxies /api/tts, /api/syllable/*, /api/health, and /api/tts/cache/*
 * from sarvakosa.com (via Visa Cloudflare Anycast IPs) to the Hugging Face 48kHz Sanskrit Neural VITS API Space,
 * enabling mainland China users to use 48kHz neural recitation directly without a VPN/proxy.
 */
const HF_TTS_UPSTREAM = 'https://bhrum108-sarva-dharani-kosa-tts-api.hf.space';
const UPSTREAM_TIMEOUT_MS = 45_000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, Accept',
  'Access-Control-Expose-Headers': 'X-Syllable-Timings, X-Sample-Rate, X-Audio-Source',
};

export async function onRequest(context) {
  const { request } = context;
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
  const upstreamUrl = `${HF_TTS_UPSTREAM}${incomingUrl.pathname}${incomingUrl.search}`;

  const headers = new Headers();
  for (const key of ['content-type', 'accept', 'range']) {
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
    if (incomingUrl.pathname === '/api/health') {
      respHeaders.set('Cache-Control', 'no-store');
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
    return new Response(JSON.stringify({ error: 'Upstream TTS API unreachable' }), {
      status: 502,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        ...CORS_HEADERS,
      },
    });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
