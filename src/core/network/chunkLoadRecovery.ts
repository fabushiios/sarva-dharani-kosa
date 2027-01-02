/**
 * src/core/network/chunkLoadRecovery.ts
 *
 * Self-healing dynamic-import / lazy-chunk recovery for Vite + React + Cloudflare Pages.
 *
 * Why this exists:
 * - After a new deployment, older open tabs or stale cached HTML shells can reference hashed
 *   `/assets/<Chunk>-<OldHash>.js` files that no longer exist on the CDN.
 * - Transient mobile/proxy packet drops can also fail a single `import()` call.
 *
 * Strategy:
 * 1. `importWithRetry()` retries chunk errors once after a short delay to absorb transient blips
 *    without disturbing the user.
 * 2. If the error is still a dynamic-import / chunk load error, `recoverFromChunkLoadError()`:
 *    - Enforces a 60s `sessionStorage` cooldown keyed by normalized path+search (fails closed if
 *      offline, SSR, or `sessionStorage` throws) so reload loops are impossible.
 *    - Purges cached SPA HTML shells from `sarva-sw-runtime-*` CacheStorage buckets directly,
 *      pings the active Service Worker (`SARVA_SW_PURGE_SHELL_CACHE`), and calls `reg.update()`.
 *    - Replaces `window.location` with a cache-busted `?_r=<ts>` URL while preserving all query
 *      params (e.g. `?tab=ai`) and `#hash`.
 * 3. `installChunkErrorRecovery()` strips `_r` on boot and listens for Vite's `vite:preloadError`.
 * 4. `lazyWithRetry()` wraps `React.lazy()` across all split views so failures heal silently.
 */

import React, { type ComponentType, type LazyExoticComponent } from 'react';

export const CHUNK_RELOAD_PARAM = '_r';
export const CHUNK_RELOAD_GUARD_KEY = 'sarva_chunk_reload_guard_v1';
export const CHUNK_RELOAD_COOLDOWN_MS = 60_000;

const SHELL_PURGE_TIMEOUT_MS = 1_200;
const DEFAULT_IMPORT_RETRIES = 1;
const DEFAULT_IMPORT_RETRY_DELAY_MS = 400;

const CHUNK_ERROR_PATTERNS: readonly RegExp[] = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /failed to load module script/i,
  /loading (?:css )?chunk\s+[\w.-]+\s+failed/i,
  /unable to preload css/i,
  /\bchunkloaderror\b/i,
];

let reloadInFlight: Promise<boolean> | null = null;

function extractErrorText(error: unknown): string {
  if (!error) return '';
  if (typeof error === 'string') return error;
  if (error instanceof Error) {
    return `${error.name || ''} ${error.message || ''}`.trim();
  }
  if (typeof error === 'object') {
    const rec = error as { name?: unknown; message?: unknown };
    const name = typeof rec.name === 'string' ? rec.name : '';
    const message = typeof rec.message === 'string' ? rec.message : '';
    if (name || message) return `${name} ${message}`.trim();
  }
  try {
    return String(error);
  } catch {
    return '';
  }
}

export function isChunkLoadError(error: unknown): boolean {
  const text = extractErrorText(error);
  if (!text) return false;
  return CHUNK_ERROR_PATTERNS.some((re) => re.test(text));
}

function getNormalizedRouteKey(href: string): string {
  try {
    const u = new URL(href, 'https://localhost');
    u.searchParams.delete(CHUNK_RELOAD_PARAM);
    u.searchParams.sort();
    const qs = u.searchParams.toString();
    return qs ? `${u.pathname}?${qs}` : u.pathname;
  } catch {
    return '/';
  }
}

export function buildCacheBustReloadUrl(href: string, now: number = Date.now()): string {
  const ts = String(Math.floor(now));
  try {
    const base =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://sarvakosa.com';
    const isAbsolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href);
    const u = new URL(href, base);
    u.searchParams.set(CHUNK_RELOAD_PARAM, ts);
    return isAbsolute ? u.toString() : `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return href;
  }
}

export function cleanupChunkRecoveryQueryParam(): void {
  if (typeof window === 'undefined' || !window.location || !window.history?.replaceState) {
    return;
  }
  try {
    const u = new URL(window.location.href);
    if (!u.searchParams.has(CHUNK_RELOAD_PARAM)) return;
    u.searchParams.delete(CHUNK_RELOAD_PARAM);
    const nextUrl = `${u.pathname}${u.search}${u.hash}`;
    window.history.replaceState(window.history.state, '', nextUrl);
  } catch {
    // ignore history cleanup errors
  }
}

interface GuardMap {
  [routeKey: string]: number;
}

function readGuardMap(): GuardMap | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(CHUNK_RELOAD_GUARD_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as GuardMap;
  } catch {
    return null;
  }
}

export function canAutoReloadForChunkError(now: number = Date.now()): boolean {
  if (typeof window === 'undefined' || !window.location) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

  const map = readGuardMap();
  if (!map) return false;

  const routeKey = getNormalizedRouteKey(window.location.href);
  const lastTs = map[routeKey];
  if (typeof lastTs === 'number' && Number.isFinite(lastTs) && now - lastTs < CHUNK_RELOAD_COOLDOWN_MS) {
    return false;
  }
  return true;
}

export function markAutoReloadForChunkError(now: number = Date.now()): void {
  if (typeof window === 'undefined' || !window.location) return;
  const map = readGuardMap();
  if (!map) return;

  const routeKey = getNormalizedRouteKey(window.location.href);
  const next: GuardMap = {};
  for (const [k, ts] of Object.entries(map)) {
    if (typeof ts === 'number' && Number.isFinite(ts) && now - ts < CHUNK_RELOAD_COOLDOWN_MS * 2) {
      next[k] = ts;
    }
  }
  next[routeKey] = now;
  try {
    window.sessionStorage.setItem(CHUNK_RELOAD_GUARD_KEY, JSON.stringify(next));
  } catch {
    // ignore quota / privacy errors
  }
}

export async function purgeStaleShellCaches(): Promise<void> {
  if (typeof window === 'undefined') return;
  const origin = window.location?.origin || '';

  const work = (async () => {
    const tasks: Promise<unknown>[] = [];

    if (typeof window.caches !== 'undefined' && typeof window.caches.keys === 'function' && origin) {
      tasks.push(
        window.caches
          .keys()
          .then((keys) =>
            Promise.all(
              keys
                .filter((k) => k.startsWith('sarva-sw-runtime-'))
                .map((k) =>
                  window.caches
                    .open(k)
                    .then((cache) =>
                      Promise.all([
                        cache.delete(`${origin}/`),
                        cache.delete(`${origin}/index.html`),
                        cache.delete(`${origin}/sanskrit_phonetic_engine.html`),
                      ])
                    )
                    .catch(() => {})
                )
            )
          )
          .catch(() => {})
      );
    }

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const sw = navigator.serviceWorker;
      try {
        if (sw.controller && typeof sw.controller.postMessage === 'function') {
          sw.controller.postMessage({ type: 'SARVA_SW_PURGE_SHELL_CACHE' });
        }
      } catch {
        // ignore postMessage errors
      }
      if (typeof sw.getRegistration === 'function') {
        tasks.push(
          sw
            .getRegistration()
            .then((reg) => {
              if (reg && typeof reg.update === 'function') {
                return reg.update().catch(() => {});
              }
              return undefined;
            })
            .catch(() => {})
        );
      }
    }

    await Promise.all(tasks);
  })();

  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SHELL_PURGE_TIMEOUT_MS);
  });

  try {
    await Promise.race([work, timeout]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function recoverFromChunkLoadError(
  error: unknown,
  options?: { force?: boolean }
): Promise<boolean> {
  if (typeof window === 'undefined' || !window.location) {
    return Promise.resolve(false);
  }
  const force = Boolean(options?.force);
  if (!force && !isChunkLoadError(error)) {
    return Promise.resolve(false);
  }
  if (reloadInFlight) {
    return reloadInFlight;
  }
  if (!force && !canAutoReloadForChunkError()) {
    return Promise.resolve(false);
  }
  if (!force) {
    markAutoReloadForChunkError();
  }

  reloadInFlight = (async () => {
    try {
      await purgeStaleShellCaches();
    } catch {
      // ignore purge failures and proceed with navigation
    }
    const targetUrl = buildCacheBustReloadUrl(window.location.href);
    try {
      window.location.replace(targetUrl);
    } catch {
      try {
        window.location.reload();
      } catch {
        // ignore navigation errors in restricted environments
      }
    }
    return true;
  })();

  return reloadInFlight;
}

function waitMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function importWithRetry<T>(
  importer: () => Promise<T>,
  options?: { retries?: number; retryDelayMs?: number; autoReload?: boolean }
): Promise<T> {
  const retries = options?.retries ?? DEFAULT_IMPORT_RETRIES;
  const retryDelayMs = options?.retryDelayMs ?? DEFAULT_IMPORT_RETRY_DELAY_MS;
  const autoReload = options?.autoReload ?? true;

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await importer();
    } catch (err) {
      lastError = err;
      if (!isChunkLoadError(err)) {
        throw err;
      }
      if (attempt < retries) {
        await waitMs(retryDelayMs);
        continue;
      }
    }
  }

  if (autoReload && isChunkLoadError(lastError)) {
    const triggered = await recoverFromChunkLoadError(lastError);
    if (triggered) {
      // Hold React.Suspense in its fallback while the browser navigates to the fresh build.
      return new Promise<T>(() => {});
    }
  }

  throw lastError;
}

export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>
): LazyExoticComponent<T> {
  return React.lazy(() => importWithRetry(importer));
}

export function installChunkErrorRecovery(): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  cleanupChunkRecoveryQueryParam();

  const onPreloadError = (event: Event) => {
    const preloadEvent = event as Event & { payload?: unknown };
    const payload = preloadEvent.payload ?? new Error('vite:preloadError');
    if (canAutoReloadForChunkError()) {
      event.preventDefault();
      void recoverFromChunkLoadError(payload);
    }
  };

  window.addEventListener('vite:preloadError', onPreloadError);
  return () => {
    window.removeEventListener('vite:preloadError', onPreloadError);
  };
}

export function __resetChunkRecoveryStateForTests(): void {
  reloadInFlight = null;
}
