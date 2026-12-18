/**
 * public/sw.js
 *
 * Lightweight Service Worker (v18) for Sarva-Dhāraṇī-Kośa:
 * - Cache-First immutable: `/assets/*`, `/fonts/*`, `/ort-static/*`, `/models-static/*`, `/ort-cdn/*`,
 *   `/api/syllable/*`, `/api/tts/cache/*` (audio entries capped at 250 to protect mobile quota).
 * - Stale-While-Revalidate: root SPA shell (`/`, `/index.html`, `/sanskrit_phonetic_engine.html`),
 *   `/corpus/*.gz|.json` (including `/corpus/catalog-index-v1.json.gz`, `/corpus/canon-catalog.json.gz`,
 *   and `/corpus/merits-buckets/*`).
 * - Strict guardrails: bypasses non-GET, Range, cross-origin, `/sw.js`, `/robots.txt`, `/sitemap*.xml`,
 *   `/llms*.txt`, `/.well-known/*`, `/openapi.json`, `/feed.xml`, `/manifest.webmanifest`, `/seo/*`,
 *   `/api/geo/*`, `*.md`, IndexNow key, all Edge-SSR routes (`/dharani`, `/sutra`, `/topic`, `/glossary`,
 *   `/merits`, `/canon`, `/databases`, `/ai`, `/phonetics`, `/faq`, `/about`), `?keepalive=`,
 *   `/qa-api/*`, `/source-proxy/*`, `/hf-cdn/*`, `/translations/*`, `/canon/*`, and other `/api/*`;
 *   never caches HTML responses on data/asset routes; never touches app-managed
 *   `sarva-dharani-*`, `sarva-canon-*`, or `sarva-scripture-*` CacheStorage buckets.
 */

const SW_VERSION = 'v18';
const STATIC_CACHE = `sarva-sw-static-${SW_VERSION}`;
const RUNTIME_CACHE = `sarva-sw-runtime-${SW_VERSION}`;
const MAX_STATIC_AUDIO_ENTRIES = 250;

const SSR_BYPASS_PREFIXES = [
  '/dharani',
  '/sutra',
  '/topic',
  '/glossary',
  '/merits',
  '/canon',
  '/databases',
  '/ai',
  '/phonetics',
  '/faq',
  '/about',
];

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (k) =>
                (k.startsWith('sarva-sw-static-') || k.startsWith('sarva-sw-runtime-')) &&
                k !== STATIC_CACHE &&
                k !== RUNTIME_CACHE
            )
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

function isHtmlResponse(resp) {
  if (!resp) return false;
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  return ct.includes('text/html') || ct.includes('application/xhtml');
}

function isImmutablePath(pathname) {
  return (
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/fonts/') ||
    pathname.startsWith('/ort-static/') ||
    pathname.startsWith('/models-static/') ||
    pathname.startsWith('/ort-cdn/') ||
    pathname.startsWith('/api/syllable/') ||
    pathname.startsWith('/api/tts/cache/')
  );
}

function isSwrDataPath(pathname) {
  return (
    (pathname.startsWith('/corpus/') &&
      (pathname.endsWith('.gz') || pathname.endsWith('.json'))) ||
    (pathname.startsWith('/data/') && pathname.endsWith('.json'))
  );
}

function isBypassedPath(url) {
  const p = url.pathname;
  if (url.searchParams.has('keepalive')) return true;
  if (
    p === '/sw.js' ||
    p === '/robots.txt' ||
    p === '/sitemap.xml' ||
    p === '/llms.txt' ||
    p === '/llms-full.txt' ||
    p === '/openapi.json' ||
    p === '/feed.xml' ||
    p === '/rss.xml' ||
    p === '/manifest.webmanifest' ||
    p === '/a8c4e7f19b2d406581c3a5e9d7f2b406.txt'
  ) {
    return true;
  }
  if (
    (p.startsWith('/sitemap-') && p.endsWith('.xml')) ||
    (p.startsWith('/llms') && p.endsWith('.txt')) ||
    p.endsWith('.md') ||
    p.startsWith('/.well-known/') ||
    p.startsWith('/seo/') ||
    p.startsWith('/api/geo/')
  ) {
    return true;
  }
  if (SSR_BYPASS_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`))) {
    return true;
  }
  if (
    p.startsWith('/qa-api/') ||
    p.startsWith('/source-proxy/') ||
    p.startsWith('/hf-cdn/') ||
    p.startsWith('/translations/') ||
    p.startsWith('/canon/')
  ) {
    return true;
  }
  if (
    p.startsWith('/api/') &&
    !p.startsWith('/api/syllable/') &&
    !p.startsWith('/api/tts/cache/')
  ) {
    return true;
  }
  return false;
}

async function trimAudioCacheEntries(cache) {
  try {
    const keys = await cache.keys();
    const audioKeys = keys.filter((req) => {
      try {
        const u = new URL(req.url);
        return (
          u.pathname.startsWith('/api/syllable/') ||
          u.pathname.startsWith('/api/tts/cache/')
        );
      } catch {
        return false;
      }
    });
    const excess = audioKeys.length - MAX_STATIC_AUDIO_ENTRIES;
    if (excess > 0) {
      await Promise.all(audioKeys.slice(0, excess).map((k) => cache.delete(k)));
    }
  } catch {
    // Ignore cache trim errors
  }
}

async function handleCacheFirstImmutable(request, pathname, event) {
  let cache = null;
  try {
    cache = await caches.open(STATIC_CACHE);
    const cached = await cache.match(request);
    if (cached && cached.ok && !isHtmlResponse(cached)) {
      return cached;
    }
  } catch {
    cache = null;
  }

  const netResp = await fetch(request);
  if (cache && netResp && netResp.ok && netResp.status === 200 && !isHtmlResponse(netResp)) {
    const clone = netResp.clone();
    const putWork = cache
      .put(request, clone)
      .then(() => {
        if (pathname.startsWith('/api/syllable/') || pathname.startsWith('/api/tts/cache/')) {
          return trimAudioCacheEntries(cache);
        }
        return undefined;
      })
      .catch(() => {});
    event.waitUntil(putWork);
  }
  return netResp;
}

async function handleSwrData(request, event) {
  let cache = null;
  let cached = null;
  try {
    cache = await caches.open(RUNTIME_CACHE);
    const hit = await cache.match(request);
    if (hit && hit.ok && !isHtmlResponse(hit)) {
      cached = hit;
    }
  } catch {
    cache = null;
  }

  const networkPromise = fetch(request)
    .then((netResp) => {
      if (cache && netResp && netResp.ok && netResp.status === 200 && !isHtmlResponse(netResp)) {
        const clone = netResp.clone();
        event.waitUntil(cache.put(request, clone).catch(() => {}));
      }
      return netResp;
    })
    .catch((err) => {
      if (cached) return cached;
      throw err;
    });

  if (cached) {
    event.waitUntil(networkPromise.catch(() => {}));
    return cached;
  }
  return networkPromise;
}

async function handleSwrNavigation(request, url, event) {
  const cacheKeyUrl =
    url.pathname === '/sanskrit_phonetic_engine.html'
      ? `${url.origin}/sanskrit_phonetic_engine.html`
      : `${url.origin}/index.html`;
  const cacheKey = new Request(cacheKeyUrl, { method: 'GET' });

  let cache = null;
  let cached = null;
  try {
    cache = await caches.open(RUNTIME_CACHE);
    const hit = await cache.match(cacheKey);
    if (hit && hit.ok && isHtmlResponse(hit)) {
      cached = hit;
    }
  } catch {
    cache = null;
  }

  const networkPromise = fetch(request)
    .then((netResp) => {
      if (cache && netResp && netResp.ok && netResp.status === 200 && isHtmlResponse(netResp)) {
        const clone = netResp.clone();
        event.waitUntil(cache.put(cacheKey, clone).catch(() => {}));
      }
      return netResp;
    })
    .catch((err) => {
      if (cached) return cached;
      throw err;
    });

  if (cached) {
    event.waitUntil(networkPromise.catch(() => {}));
    return cached;
  }
  return networkPromise;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (isBypassedPath(url)) return;

  const { pathname } = url;

  if (isImmutablePath(pathname)) {
    event.respondWith(handleCacheFirstImmutable(request, pathname, event));
    return;
  }

  if (isSwrDataPath(pathname)) {
    event.respondWith(handleSwrData(request, event));
    return;
  }

  if (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/sanskrit_phonetic_engine.html'
  ) {
    event.respondWith(handleSwrNavigation(request, url, event));
  }
});
