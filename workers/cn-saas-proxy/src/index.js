/**
 * Cloudflare for SaaS Proxy Worker for `sarvakosa.com` (Apex Hybrid Parent-Zone SaaS)
 * and `cn.sarvakosa.com` (Legacy Child-Zone SaaS).
 *
 * Why this Worker is required:
 * Cloudflare Pages Custom Domains enforce a CNAME directly to `*.pages.dev` and become
 * inactive (HTTP 403 / Error 1000) when routed through Cloudflare for SaaS / preferred IPs
 * or a Parent Zone. Routing traffic through Cloudflare for SaaS + this thin Worker decouples
 * DNS (domestic DNSPod root A records + AxisNow Edge mainland + Cloudflare SaaS overseas/failover)
 * from the Pages origin while rewriting both URL hostname and HTTP Host header to
 * `sarva-dharani-kosa.pages.dev` (preventing Error 522 and Error 403 Domain Fronting blocks).
 */

export const DEFAULT_CONFIG = Object.freeze({
  pagesOrigin: 'sarva-dharani-kosa.pages.dev',
  canonicalHost: 'sarvakosa.com',
  cnHost: 'cn.sarvakosa.com',
  fallbackHost: 'fallback.sarvakosa.com',
  redirectWwwToCanonical: true,
  redirectCnToCanonical: false,
});

const NO_CACHE_PREFIXES = ['/api/', '/qa-api/', '/_cf-saas-health'];

const DCV_PREFIXES = ['/.well-known/acme-challenge/', '/.well-known/pki-validation/'];

function parseBoolEnv(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const s = String(raw).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return fallback;
}

export function resolveWorkerConfig(env = {}) {
  const cleanHost = (raw, fallback) =>
    String(raw || fallback)
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/.*$/, '')
      .toLowerCase();

  return {
    pagesOrigin: cleanHost(env.PAGES_ORIGIN, DEFAULT_CONFIG.pagesOrigin),
    canonicalHost: cleanHost(env.CANONICAL_HOST, DEFAULT_CONFIG.canonicalHost),
    cnHost: cleanHost(env.CN_HOST, DEFAULT_CONFIG.cnHost),
    fallbackHost: cleanHost(env.FALLBACK_HOST, DEFAULT_CONFIG.fallbackHost),
    redirectWwwToCanonical: parseBoolEnv(env.REDIRECT_WWW_TO_CANONICAL, DEFAULT_CONFIG.redirectWwwToCanonical),
    redirectCnToCanonical: parseBoolEnv(env.REDIRECT_CN_TO_CANONICAL, DEFAULT_CONFIG.redirectCnToCanonical),
  };
}

export function isDcvPath(pathname) {
  const lower = String(pathname || '').toLowerCase();
  return DCV_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function shouldEdgeCachePath(pathname, method = 'GET') {
  const upper = String(method || 'GET').toUpperCase();
  if (upper !== 'GET' && upper !== 'HEAD') return false;
  const lower = String(pathname || '/').toLowerCase();
  if (NO_CACHE_PREFIXES.some((prefix) => lower === prefix.replace(/\/$/, '') || lower.startsWith(prefix))) {
    return false;
  }
  return true;
}

export function buildCanonicalRedirectUrl(requestUrl, canonicalHost) {
  const cleanHost = String(canonicalHost || DEFAULT_CONFIG.canonicalHost)
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
  const target = new URL(requestUrl);
  target.protocol = 'https:';
  target.hostname = cleanHost;
  target.port = '';
  if (target.pathname.length > 1 && target.pathname.endsWith('/')) {
    target.pathname = target.pathname.replace(/\/+$/, '') || '/';
  }
  return target.toString();
}

export function rewriteUpstreamUrl(requestUrl, pagesOrigin) {
  const upstream = new URL(requestUrl);
  upstream.protocol = 'https:';
  upstream.hostname = pagesOrigin;
  upstream.port = '';
  return upstream;
}

export function rewriteRedirectLocation(locationHeader, pagesOrigin, publicHost) {
  if (!locationHeader) return null;
  const raw = String(locationHeader).trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw, `https://${pagesOrigin}/`);
    if (parsed.hostname.toLowerCase() === pagesOrigin.toLowerCase()) {
      parsed.protocol = 'https:';
      parsed.hostname = publicHost;
      parsed.port = '';
      return parsed.toString();
    }
    return raw;
  } catch {
    return raw;
  }
}

export async function handleRequest(request, env = {}, fetchImpl = fetch) {
  const config = resolveWorkerConfig(env);
  const url = new URL(request.url);
  const incomingHost = url.hostname.toLowerCase();

  // 1. Always pass through ACME / PKI validation paths untouched for SaaS certificate renewal.
  if (isDcvPath(url.pathname)) {
    return fetchImpl(request);
  }

  // 2. Lightweight diagnostic health endpoint (no origin hop, no-store).
  if (url.pathname === '/_cf-saas-health') {
    return new Response(
      JSON.stringify({
        ok: true,
        mode: 'cf-saas-preferred',
        host: incomingHost,
        canonicalHost: config.canonicalHost,
        fallbackHost: config.fallbackHost,
        colo: request.cf?.colo || null,
        origin: config.pagesOrigin,
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-sarva-edge-mode': 'cf-saas-preferred',
        },
      }
    );
  }

  // 3. Prevent direct SEO indexing or direct user browsing of the SaaS fallback origin hostname.
  if (incomingHost === config.fallbackHost) {
    return new Response(null, {
      status: 301,
      headers: {
        location: buildCanonicalRedirectUrl(request.url, config.canonicalHost),
        'cache-control': 'public, max-age=3600',
        'x-sarva-edge-mode': 'cf-saas-preferred',
      },
    });
  }

  // 4. Canonical www -> apex 301 redirect (preserves SEO canonical when root NS is on DNSPod).
  if (config.redirectWwwToCanonical && incomingHost === `www.${config.canonicalHost}`) {
    return new Response(null, {
      status: 301,
      headers: {
        location: buildCanonicalRedirectUrl(request.url, config.canonicalHost),
        'cache-control': 'public, max-age=3600',
        'x-sarva-edge-mode': 'cf-saas-preferred',
      },
    });
  }

  // 5. Optional cn -> apex 301 redirect after retiring cn.sarvakosa.com in apex-hybrid mode.
  if (config.redirectCnToCanonical && incomingHost === config.cnHost) {
    return new Response(null, {
      status: 301,
      headers: {
        location: buildCanonicalRedirectUrl(request.url, config.canonicalHost),
        'cache-control': 'public, max-age=3600',
        'x-sarva-edge-mode': 'cf-saas-preferred',
      },
    });
  }

  // 6. Enforce single-hop HTTPS on the public hostname.
  if (url.protocol === 'http:') {
    const httpsTarget = new URL(request.url);
    httpsTarget.protocol = 'https:';
    httpsTarget.port = '';
    return new Response(null, {
      status: 301,
      headers: {
        location: httpsTarget.toString(),
        'cache-control': 'public, max-age=3600',
        'x-sarva-edge-mode': 'cf-saas-preferred',
      },
    });
  }

  // 7. Proxy to Cloudflare Pages origin with matching URL hostname + Host header.
  const upstreamUrl = rewriteUpstreamUrl(request.url, config.pagesOrigin);
  const upstreamHeaders = new Headers(request.headers);
  upstreamHeaders.set('Host', config.pagesOrigin);
  upstreamHeaders.set('X-Forwarded-Host', incomingHost);
  upstreamHeaders.set('X-Forwarded-Proto', 'https');
  const clientIp = request.headers.get('CF-Connecting-IP');
  if (clientIp) {
    upstreamHeaders.set('X-Real-IP', clientIp);
  }

  const method = request.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const cacheable = shouldEdgeCachePath(url.pathname, method);

  const upstreamRequest = new Request(upstreamUrl.toString(), {
    method,
    headers: upstreamHeaders,
    body: hasBody ? request.body : undefined,
    redirect: 'manual',
  });

  const fetchOptions = cacheable
    ? { redirect: 'manual', cf: { cacheEverything: true } }
    : { redirect: 'manual' };

  const upstreamResponse = await fetchImpl(upstreamRequest, fetchOptions);
  const responseHeaders = new Headers(upstreamResponse.headers);

  // Preserve redirects without leaking *.pages.dev in Location headers.
  if (upstreamResponse.status >= 300 && upstreamResponse.status < 400) {
    const rewrittenLoc = rewriteRedirectLocation(
      responseHeaders.get('location'),
      config.pagesOrigin,
      incomingHost
    );
    if (rewrittenLoc) {
      responseHeaders.set('location', rewrittenLoc);
    }
  }

  responseHeaders.set('x-sarva-edge-mode', 'cf-saas-preferred');

  return new Response(method === 'HEAD' ? null : upstreamResponse.body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers: responseHeaders,
  });
}

export default {
  async fetch(request, env) {
    return handleRequest(request, env, fetch);
  },
};
