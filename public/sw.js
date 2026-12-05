/**
 * public/sw.js
 *
 * Self-updating Service Worker for Sarva-Dhāraṇī-Kośa (梵音宝典).
 *
 * Caching Policy:
 * - Cache-First (Immutable): `/assets/*`, `/fonts/*`, `/ort-cdn/*`,
 *   `/api/syllable/*`, `/api/tts/cache/*`
 * - Stale-While-Revalidate: Navigation HTML (`/`, `/index.html`,
 *   `/sanskrit_phonetic_engine.html`), `/corpus/*.gz`, `/corpus/*.json`, `/data/*`
 * - Strict Guardrails:
 *   1. Never intercepts non-GET requests, cross-origin requests, `/qa-api/*`,
 *      `/source-proxy/*`, `/hf-cdn/*`, `/translations/*`, `/sw.js`, or `?keepalive=`.
 *   2. Never caches or serves `text/html` responses for data/asset/API routes
 *      (preserving client-side SPA fallback detection and mirror cascades).
 *   3. Only cleans up its own `sarva-sw-*` caches on activation — never touches
 *      app-managed CacheStorage buckets (`sarva-dharani-*`, `sarva-canon-*`,
 *      `sarva-scripture-*`).
 */
'use strict';

const SW_VERSION = 'v2';
const STATIC_CACHE = `sarva-sw-static-${SW_VERSION}`;
const RUNTIME_CACHE = `sarva-sw-runtime-${SW_VERSION}`;
const OWNED_CACHE_PREFIX = 'sarva-sw-';
const MAX_STATIC_AUDIO_ENTRIES = 250;

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const names = await caches.keys();
        await Promise.all(
          names.map((name) => {
            if (
              name.startsWith(OWNED_CACHE_PREFIX) &&
              name !== STATIC_CACHE &&
              name !== RUNTIME_CACHE
            ) {
              return caches.delete(name);
            }
            return Promise.resolve(false);
          })
        );
      } catch {
        // Ignore CacheStorage cleanup errors
      }
      await self.clients.claim();
    })()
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
    pathname.startsWith('/ort-cdn/') ||
    pathname.startsWith('/api/syllable/') ||
    pathname.startsWith('/api/tts/cache/')
  );
}

function isSwrDataPath(pathname) {
  return (
    (pathname.startsWith('/corpus/') &&
      (pathname.endsWith('.gz') || pathname.endsWith('.json'))) ||
    pathname.startsWith('/data/')
  );
}

function isBypassedPath(url) {
  const p = url.pathname;
  if (url.searchParams.has('keepalive')) return true;
  if (p === '/sw.js') return true;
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
    request.mode === 'navigate' ||
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/sanskrit_phonetic_engine.html'
  ) {
    event.respondWith(handleSwrNavigation(request, url, event));
  }
});
