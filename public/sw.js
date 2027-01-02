/**
 * public/sw.js
 *
 * Lightweight Service Worker (v153) for Sarva-Dhāraṇī-Kośa:
 * - Cache-First immutable: `/assets/*`, `/fonts/*`, `/audio/*`, `/ort-static/*`, `/models-static/*`, `/ort-cdn/*`,
 *   `/api/syllable/*`, `/api/tts/cache/*` (audio entries capped at 250 to protect mobile quota).
 * - Network-First (with offline/timeout fallback): root SPA shell (`/`, `/index.html`, `/sanskrit_phonetic_engine.html`)
 *   so deploys never serve stale HTML referencing deleted hashed JS/CSS chunks.
 * - Stale-While-Revalidate: `/corpus/*.gz|.json` (including `/corpus/catalog-index-v1.json.gz`,
 *   `/corpus/canon-catalog.json.gz`, and `/corpus/merits-buckets/*`), `/data/*.json`.
 * - Layer-2 Multi-Origin Hedged Failover (Cloudflare `sarvakosa.com` <-> Tencent EdgeOne `cn.sarvakosa.com`):
 *   On production multi-origin hosts, every cache miss & SWR background revalidation rides the user's
 *   real-time fastest origin with staggered hedged failover to the backup origin on slowness or TLS reset.
 *   Cross-origin CORS responses are cleanly unwrapped into same-origin synthetic Responses (stripping
 *   compressed `content-encoding`/`content-length` when decoded by Fetch) so navigation, scripts, styles,
 *   fonts, gzip shards, and CacheStorage all work seamlessly without changing the canonical URL.
 * - Strict guardrails: bypasses non-GET, Range, cross-origin, `/sw.js`, `/edge-probe.json`,
 *   `/edge-routing.json`, `/robots.txt`, `/sitemap*.xml`, `/llms*.txt`, `/.well-known/*`,
 *   `/openapi.json`, `/feed.xml`, `/manifest.webmanifest`, `/seo/*`, `/api/geo/*`, `*.md`,
 *   IndexNow key, all Edge-SSR routes (`/dharani`, `/sutra`, `/topic`, `/glossary`, `/merits`,
 *   `/canon`, `/databases`, `/ai`, `/phonetics`, `/faq`, `/about`), `?keepalive=`, `/qa-api/*`,
 *   `/source-proxy/*`, `/hf-cdn/*`, `/zh-tts-cdn/*`, `/translations/*`, `/canon/*`, and other `/api/*`;
 *   never caches HTML responses on data/asset routes (and turns missing `/assets/*.js|css` HTML fallbacks
 *   into 404 no-store); never touches app-managed
 *   `sarva-dharani-*`, `sarva-han-*`, `sarva-canon-*`, or `sarva-scripture-*` CacheStorage buckets.
 */

const SW_VERSION = 'v153';
const STATIC_CACHE = `sarva-sw-static-${SW_VERSION}`;
const RUNTIME_CACHE = `sarva-sw-runtime-${SW_VERSION}`;
const MAX_STATIC_AUDIO_ENTRIES = 250;
const SW_EDGE_STATE_CACHE_KEY = '/_sarva_sw_edge_state_v1';

const PRODUCTION_MULTI_ORIGIN_HOSTS = new Set([
  'sarvakosa.com',
  'www.sarvakosa.com',
  'cn.sarvakosa.com',
]);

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

function getDefaultOriginsForCurrentHost() {
  try {
    const host = (self.location.hostname || '').toLowerCase();
    const origin = self.location.origin || '';
    if (!PRODUCTION_MULTI_ORIGIN_HOSTS.has(host)) {
      return [];
    }
    if (host === 'cn.sarvakosa.com') {
      return ['https://cn.sarvakosa.com', 'https://sarvakosa.com'];
    }
    if (host === 'www.sarvakosa.com' && origin) {
      return [origin, 'https://cn.sarvakosa.com'];
    }
    return ['https://sarvakosa.com', 'https://cn.sarvakosa.com'];
  } catch {
    return [];
  }
}

function isAllowedEdgeOrigin(rawOrigin) {
  try {
    const u = new URL(rawOrigin);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === 'sarvakosa.com' || h.endsWith('.sarvakosa.com');
  } catch {
    return false;
  }
}

const defaultOrigins = getDefaultOriginsForCurrentHost();
const edgeState = {
  active: defaultOrigins.length >= 2,
  hydrated: false,
  mode: 'auto',
  pinnedOriginId: null,
  preferredOrigin: defaultOrigins[0] || '',
  origins: defaultOrigins.slice(),
  hedgeDelayMs: 750,
  updatedAt: 0,
  circuitUntilByOrigin: Object.create(null),
  hedgeRescues: 0,
  failovers: 0,
  cacheHits: 0,
};

async function hydrateEdgeStateOnce() {
  if (!edgeState.active || edgeState.hydrated) return;
  edgeState.hydrated = true;
  try {
    const cache = await caches.open(RUNTIME_CACHE);
    const hit = await cache.match(SW_EDGE_STATE_CACHE_KEY);
    if (!hit || !hit.ok) return;
    const saved = await hit.json();
    if (!saved || typeof saved !== 'object') return;
    applyEdgeConfig(saved, false);
  } catch {
    // ignore state hydration errors
  }
}

async function persistEdgeState() {
  if (!edgeState.active) return;
  try {
    const cache = await caches.open(RUNTIME_CACHE);
    const body = JSON.stringify({
      mode: edgeState.mode,
      pinnedOriginId: edgeState.pinnedOriginId,
      preferredOrigin: edgeState.preferredOrigin,
      origins: edgeState.origins,
      hedgeDelayMs: edgeState.hedgeDelayMs,
      updatedAt: edgeState.updatedAt,
    });
    await cache.put(
      SW_EDGE_STATE_CACHE_KEY,
      new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      })
    );
  } catch {
    // ignore state persistence errors
  }
}

function applyEdgeConfig(cfg, shouldPersist) {
  if (!edgeState.active || !cfg || typeof cfg !== 'object') return;
  if (Array.isArray(cfg.origins)) {
    const valid = [];
    for (const raw of cfg.origins) {
      if (typeof raw === 'string' && isAllowedEdgeOrigin(raw) && !valid.includes(raw)) {
        valid.push(raw);
      }
    }
    if (valid.length >= 2) {
      edgeState.origins = valid;
    }
  }
  if (cfg.mode === 'manual' || cfg.mode === 'auto') {
    edgeState.mode = cfg.mode;
  }
  if (typeof cfg.pinnedOriginId === 'string' || cfg.pinnedOriginId === null) {
    edgeState.pinnedOriginId = cfg.pinnedOriginId;
  }
  if (typeof cfg.preferredOrigin === 'string' && isAllowedEdgeOrigin(cfg.preferredOrigin)) {
    edgeState.preferredOrigin = cfg.preferredOrigin;
    if (!edgeState.origins.includes(cfg.preferredOrigin)) {
      edgeState.origins.unshift(cfg.preferredOrigin);
    } else {
      edgeState.origins = [
        cfg.preferredOrigin,
        ...edgeState.origins.filter((o) => o !== cfg.preferredOrigin),
      ];
    }
  }
  if (typeof cfg.hedgeDelayMs === 'number' && Number.isFinite(cfg.hedgeDelayMs)) {
    edgeState.hedgeDelayMs = Math.max(300, Math.min(2000, Math.round(cfg.hedgeDelayMs)));
  }
  if (typeof cfg.updatedAt === 'number' && Number.isFinite(cfg.updatedAt)) {
    edgeState.updatedAt = cfg.updatedAt;
  }
  if (shouldPersist) {
    void persistEdgeState();
  }
}

function getOrderedOriginsForFetch() {
  if (!edgeState.active || edgeState.origins.length < 2) {
    return [self.location.origin];
  }
  const now = Date.now();
  const list = edgeState.origins.slice();
  if (edgeState.mode === 'manual') {
    return list;
  }
  const healthy = [];
  const circuitOpen = [];
  for (const origin of list) {
    const until = edgeState.circuitUntilByOrigin[origin] || 0;
    if (until > now) {
      circuitOpen.push(origin);
    } else {
      healthy.push(origin);
    }
  }
  return [...healthy, ...circuitOpen];
}

function recordSwOriginSuccess(origin) {
  edgeState.circuitUntilByOrigin[origin] = 0;
  if (edgeState.mode === 'auto' && edgeState.origins.includes(origin) && edgeState.origins[0] !== origin) {
    edgeState.preferredOrigin = origin;
    edgeState.origins = [origin, ...edgeState.origins.filter((o) => o !== origin)];
    edgeState.updatedAt = Date.now();
    void persistEdgeState();
  }
}

function recordSwOriginFailure(origin) {
  edgeState.circuitUntilByOrigin[origin] = Date.now() + 60000;
}

function cloneAsSameOriginResponse(resp, chosenOrigin) {
  if (chosenOrigin === self.location.origin) {
    return resp;
  }
  const headers = new Headers(resp.headers);
  // Fetch automatically decompresses encoded response bodies (e.g. br/gzip HTML or JS);
  // strip stale content-encoding & compressed content-length when constructing a synthetic Response.
  if (headers.has('content-encoding')) {
    headers.delete('content-encoding');
    headers.delete('content-length');
  }
  headers.set('X-Sarva-Edge-Origin', chosenOrigin);
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers,
  });
}

function unwrapRedirectedResponse(resp) {
  if (!resp || !resp.redirected) {
    return resp;
  }
  const headers = new Headers(resp.headers);
  if (headers.has('content-encoding')) {
    headers.delete('content-encoding');
    headers.delete('content-length');
  }
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers,
  });
}

async function fetchWithMultiOriginHedge(request, url, expectHtml) {
  const fetchSameOrigin = (signal) =>
    expectHtml
      ? fetch(url.href, {
          method: 'GET',
          cache: 'no-cache',
          credentials: 'same-origin',
          redirect: 'follow',
          ...(signal ? { signal } : {}),
        }).then(unwrapRedirectedResponse)
      : fetch(request, signal ? { signal } : undefined);

  await hydrateEdgeStateOnce();

  if (!edgeState.active || request.credentials === 'include') {
    return fetchSameOrigin();
  }

  const ordered = getOrderedOriginsForFetch();
  if (ordered.length < 2) {
    return fetchSameOrigin();
  }

  const candidates = ordered.slice(0, 2);
  const pathWithSearch = `${url.pathname}${url.search}`;
  const hedgeDelayMs = edgeState.hedgeDelayMs || 750;
  const perAttemptTimeoutMs = 12000;

  const isValidResponse = (resp) => {
    if (!resp || !resp.ok || resp.status !== 200) return false;
    const html = isHtmlResponse(resp);
    return expectHtml ? html : !html;
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    let launched = 0;
    let completed = 0;
    let fallbackResp = null;
    let lastErr = null;
    let hedgeTimer = null;
    const controllers = [];

    const cleanup = (winnerIdx) => {
      if (hedgeTimer !== null) {
        clearTimeout(hedgeTimer);
        hedgeTimer = null;
      }
      for (let i = 0; i < controllers.length; i++) {
        if (i !== winnerIdx && controllers[i]) {
          try {
            controllers[i].abort();
          } catch {
            // ignore abort error
          }
        }
      }
    };

    const maybeFinishFailed = () => {
      if (settled) return;
      if (completed >= candidates.length || (launched === candidates.length && completed >= launched)) {
        settled = true;
        cleanup(-1);
        if (fallbackResp) {
          resolve(fallbackResp);
        } else {
          reject(lastErr || new Error('All edge origins failed in Service Worker'));
        }
      }
    };

    const launch = (idx) => {
      if (settled || idx >= candidates.length || controllers[idx] !== undefined) return;
      const targetOrigin = candidates[idx];
      launched += 1;
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      controllers[idx] = ctrl;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), perAttemptTimeoutMs) : null;
      const isSameOrigin = targetOrigin === self.location.origin;
      const targetUrl = `${targetOrigin}${pathWithSearch}`;

      const reqPromise = isSameOrigin
        ? fetchSameOrigin(ctrl ? ctrl.signal : undefined)
        : fetch(targetUrl, {
            method: 'GET',
            mode: 'cors',
            credentials: 'omit',
            redirect: 'follow',
            ...(expectHtml ? { cache: 'no-cache' } : {}),
            ...(ctrl ? { signal: ctrl.signal } : {}),
          });

      reqPromise
        .then((resp) => {
          if (timer !== null) clearTimeout(timer);
          completed += 1;
          if (settled) return;
          if (isValidResponse(resp)) {
            settled = true;
            cleanup(idx);
            if (idx > 0) {
              edgeState.hedgeRescues += 1;
              edgeState.failovers += 1;
            }
            recordSwOriginSuccess(targetOrigin);
            resolve(cloneAsSameOriginResponse(resp, targetOrigin));
            return;
          }
          fallbackResp = cloneAsSameOriginResponse(resp, targetOrigin);
          if (resp.status >= 500 || resp.status === 0) {
            recordSwOriginFailure(targetOrigin);
          }
          if (idx === 0 && candidates.length > 1) {
            if (hedgeTimer !== null) {
              clearTimeout(hedgeTimer);
              hedgeTimer = null;
            }
            launch(1);
          }
          maybeFinishFailed();
        })
        .catch((err) => {
          if (timer !== null) clearTimeout(timer);
          completed += 1;
          if (settled) return;
          lastErr = err;
          recordSwOriginFailure(targetOrigin);
          if (idx === 0 && candidates.length > 1) {
            if (hedgeTimer !== null) {
              clearTimeout(hedgeTimer);
              hedgeTimer = null;
            }
            launch(1);
          }
          maybeFinishFailed();
        });
    };

    launch(0);
    hedgeTimer = setTimeout(() => {
      hedgeTimer = null;
      launch(1);
    }, hedgeDelayMs);
  });
}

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
      .then(() =>
        self.registration &&
        self.registration.navigationPreload &&
        typeof self.registration.navigationPreload.enable === 'function'
          ? self.registration.navigationPreload.enable().catch(() => {})
          : undefined
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'SARVA_EDGE_CONFIG' && data.payload) {
    applyEdgeConfig(data.payload, true);
    return;
  }
  if (data.type === 'SARVA_SW_PURGE_SHELL_CACHE') {
    const replyPort = event.ports && event.ports[0] ? event.ports[0] : null;
    event.waitUntil(
      caches
        .open(RUNTIME_CACHE)
        .then((cache) => {
          const origin = self.location.origin;
          return Promise.all([
            cache.delete(`${origin}/`),
            cache.delete(`${origin}/index.html`),
            cache.delete(`${origin}/sanskrit_phonetic_engine.html`),
          ]);
        })
        .catch(() => {})
        .finally(() => {
          if (replyPort) {
            try {
              replyPort.postMessage({ type: 'SARVA_SW_PURGE_SHELL_CACHE_DONE', ok: true });
            } catch {
              // ignore closed port
            }
          }
        })
    );
    return;
  }
  if (data.type === 'SARVA_EDGE_GET_STATE') {
    const reply = {
      type: 'SARVA_EDGE_STATE',
      payload: {
        swVersion: SW_VERSION,
        active: edgeState.active,
        mode: edgeState.mode,
        preferredOrigin: edgeState.preferredOrigin,
        origins: edgeState.origins.slice(),
        hedgeDelayMs: edgeState.hedgeDelayMs,
        hedgeRescues: edgeState.hedgeRescues,
        failovers: edgeState.failovers,
        cacheHits: edgeState.cacheHits,
      },
    };
    if (event.ports && event.ports[0]) {
      event.ports[0].postMessage(reply);
    } else if (event.source && typeof event.source.postMessage === 'function') {
      event.source.postMessage(reply);
    }
  }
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
    pathname.startsWith('/audio/') ||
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
    p === '/edge-probe.json' ||
    p === '/edge-routing.json' ||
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
    p.startsWith('/zh-tts-cdn/') ||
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

async function handleCacheFirstImmutable(request, url, pathname, event) {
  let cache = null;
  try {
    cache = await caches.open(STATIC_CACHE);
    const cached = await cache.match(request);
    if (cached && cached.ok && !isHtmlResponse(cached)) {
      edgeState.cacheHits += 1;
      return cached;
    }
  } catch {
    cache = null;
  }

  const netResp = await fetchWithMultiOriginHedge(request, url, false);
  if (
    pathname.startsWith('/assets/') &&
    /\.(?:m?js|css)$/i.test(pathname) &&
    netResp &&
    isHtmlResponse(netResp)
  ) {
    return new Response('Asset not found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }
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

async function handleSwrData(request, url, event) {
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

  const networkPromise = fetchWithMultiOriginHedge(request, url, false)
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
    edgeState.cacheHits += 1;
    event.waitUntil(networkPromise.catch(() => {}));
    return cached;
  }
  return networkPromise;
}

async function handleNetworkFirstNavigation(request, url, event) {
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

  const networkPromise = Promise.resolve(event.preloadResponse)
    .then((preloaded) => {
      if (
        preloaded &&
        preloaded.ok &&
        preloaded.status === 200 &&
        isHtmlResponse(preloaded) &&
        !preloaded.redirected
      ) {
        return preloaded;
      }
      return fetchWithMultiOriginHedge(request, url, true);
    })
    .catch(() => fetchWithMultiOriginHedge(request, url, true))
    .then((netResp) => {
      const cleanResp = unwrapRedirectedResponse(netResp);
      if (
        cache &&
        cleanResp &&
        cleanResp.ok &&
        cleanResp.status === 200 &&
        isHtmlResponse(cleanResp)
      ) {
        const clone = cleanResp.clone();
        event.waitUntil(cache.put(cacheKey, clone).catch(() => {}));
      }
      return cleanResp;
    });

  if (cached) {
    let timeoutId = null;
    const timeoutFallback = new Promise((resolve) => {
      timeoutId = setTimeout(() => {
        edgeState.cacheHits += 1;
        resolve(cached);
      }, 4500);
    });
    event.waitUntil(networkPromise.catch(() => {}));
    return Promise.race([
      networkPromise
        .then((resp) => {
          if (timeoutId !== null) clearTimeout(timeoutId);
          return resp && resp.ok && isHtmlResponse(resp) ? resp : cached;
        })
        .catch(() => {
          if (timeoutId !== null) clearTimeout(timeoutId);
          edgeState.cacheHits += 1;
          return cached;
        }),
      timeoutFallback,
    ]);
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
    event.respondWith(handleCacheFirstImmutable(request, url, pathname, event));
    return;
  }

  if (isSwrDataPath(pathname)) {
    event.respondWith(handleSwrData(request, url, event));
    return;
  }

  if (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/sanskrit_phonetic_engine.html'
  ) {
    event.respondWith(handleNetworkFirstNavigation(request, url, event));
  }
});
