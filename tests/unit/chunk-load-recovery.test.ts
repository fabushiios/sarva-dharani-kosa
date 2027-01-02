import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_GUARD_KEY,
  CHUNK_RELOAD_PARAM,
  __resetChunkRecoveryStateForTests,
  buildCacheBustReloadUrl,
  canAutoReloadForChunkError,
  cleanupChunkRecoveryQueryParam,
  importWithRetry,
  installChunkErrorRecovery,
  isChunkLoadError,
  recoverFromChunkLoadError,
} from '../../src/core/network/chunkLoadRecovery';

const ROOT = path.resolve(__dirname, '../..');

function createMockSessionStorage() {
  const store = new Map<string, string>();
  return {
    getItem: vi.fn((k: string) => store.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => {
      store.set(k, v);
    }),
    removeItem: vi.fn((k: string) => {
      store.delete(k);
    }),
    clear: vi.fn(() => {
      store.clear();
    }),
    store,
  };
}

function createMockBrowser(initialHref = 'https://beta.sarva-dharani-kosa.pages.dev/?tab=ai#top') {
  const parsed = new URL(initialHref);
  const listeners = new Map<string, Set<EventListener>>();
  const sessionStorage = createMockSessionStorage();
  const deletedCacheEntries: string[] = [];
  const swMessages: unknown[] = [];
  const swUpdate = vi.fn(async () => {});

  const location = {
    href: parsed.toString(),
    origin: parsed.origin,
    pathname: parsed.pathname,
    search: parsed.search,
    hash: parsed.hash,
    replace: vi.fn((next: string) => {
      const nextUrl = new URL(next, parsed.origin);
      location.href = nextUrl.toString();
      location.origin = nextUrl.origin;
      location.pathname = nextUrl.pathname;
      location.search = nextUrl.search;
      location.hash = nextUrl.hash;
    }),
    reload: vi.fn(),
  };

  const history = {
    state: { test: true },
    replaceState: vi.fn((_state: unknown, _title: string, nextUrl?: string | URL | null) => {
      if (nextUrl) {
        const u = new URL(String(nextUrl), location.origin);
        location.href = u.toString();
        location.pathname = u.pathname;
        location.search = u.search;
        location.hash = u.hash;
      }
    }),
  };

  const caches = {
    keys: vi.fn(async () => ['sarva-sw-runtime-v145', 'sarva-sw-static-v145', 'sarva-canon-v1']),
    open: vi.fn(async (name: string) => ({
      delete: vi.fn(async (key: string) => {
        deletedCacheEntries.push(`${name}:${key}`);
        return true;
      }),
    })),
  };

  const windowObj = {
    location,
    history,
    sessionStorage,
    caches,
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: EventListener) => {
      listeners.get(type)?.delete(fn);
    }),
    dispatchEvent: vi.fn((evt: Event) => {
      const set = listeners.get(evt.type);
      if (set) {
        for (const fn of set) fn(evt);
      }
      return !evt.defaultPrevented;
    }),
  };

  const navigatorObj = {
    onLine: true,
    serviceWorker: {
      controller: {
        postMessage: vi.fn((msg: unknown) => {
          swMessages.push(msg);
        }),
      },
      getRegistration: vi.fn(async () => ({ update: swUpdate })),
    },
  };

  return {
    windowObj,
    navigatorObj,
    location,
    history,
    sessionStorage,
    caches,
    deletedCacheEntries,
    swMessages,
    swUpdate,
  };
}

describe('chunkLoadRecovery & stale-chunk defenses', () => {
  const originalWindow = globalThis.window;
  const originalNavigator = globalThis.navigator;

  beforeEach(() => {
    __resetChunkRecoveryStateForTests();
  });

  afterEach(() => {
    __resetChunkRecoveryStateForTests();
    vi.useRealTimers();
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      Object.defineProperty(globalThis, 'window', {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
    if (originalNavigator === undefined) {
      delete (globalThis as Record<string, unknown>).navigator;
    } else {
      Object.defineProperty(globalThis, 'navigator', {
        value: originalNavigator,
        configurable: true,
        writable: true,
      });
    }
  });

  function installMockEnv(initialHref?: string) {
    const env = createMockBrowser(initialHref);
    Object.defineProperty(globalThis, 'window', {
      value: env.windowObj,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'navigator', {
      value: env.navigatorObj,
      configurable: true,
      writable: true,
    });
    return env;
  }

  describe('isChunkLoadError', () => {
    it('detects dynamic import, module script, Vite preload, and ChunkLoadError across browsers', () => {
      const positives = [
        new TypeError('Failed to fetch dynamically imported module: https://beta.sarva-dharani-kosa.pages.dev/assets/BuddhistAiQaStudio-CQahsFCh.js'),
        new TypeError('Importing a module script failed.'),
        new Error('error loading dynamically imported module: /assets/App-abc123.js'),
        new Error("Failed to load module script: Expected a JavaScript module script but the server responded with a MIME type of \"text/html\"."),
        new Error('Loading chunk 42 failed.'),
        new Error('Loading CSS chunk main-xyz failed.'),
        new Error('Unable to preload CSS for /assets/App-abc123.css'),
        Object.assign(new Error('boom'), { name: 'ChunkLoadError' }),
      ];
      for (const err of positives) {
        expect(isChunkLoadError(err), String(err)).toBe(true);
      }
    });

    it('does not false-positive on normal JS errors or generic API fetch errors', () => {
      const negatives = [
        new TypeError('Failed to fetch'),
        new Error('Cannot read properties of undefined (reading "verses")'),
        new Error('HTTP 500 Internal Server Error'),
        new SyntaxError('Unexpected token < in JSON'),
        null,
        undefined,
        '',
      ];
      for (const err of negatives) {
        expect(isChunkLoadError(err), String(err)).toBe(false);
      }
    });
  });

  describe('URL helpers', () => {
    it('builds cache-bust reload URL preserving existing query params and hash', () => {
      const result = buildCacheBustReloadUrl(
        'https://beta.sarva-dharani-kosa.pages.dev/?tab=ai&search=test#qa',
        1700000123456
      );
      const u = new URL(result);
      expect(u.origin).toBe('https://beta.sarva-dharani-kosa.pages.dev');
      expect(u.pathname).toBe('/');
      expect(u.searchParams.get('tab')).toBe('ai');
      expect(u.searchParams.get('search')).toBe('test');
      expect(u.searchParams.get(CHUNK_RELOAD_PARAM)).toBe('1700000123456');
      expect(u.hash).toBe('#qa');
    });

    it('strips _r param from URL on boot via history.replaceState without losing ?tab=ai or #hash', () => {
      const env = installMockEnv(
        `https://beta.sarva-dharani-kosa.pages.dev/?tab=ai&${CHUNK_RELOAD_PARAM}=1700000000000#qa`
      );
      cleanupChunkRecoveryQueryParam();
      expect(env.history.replaceState).toHaveBeenCalledTimes(1);
      expect(env.location.search).toBe('?tab=ai');
      expect(env.location.hash).toBe('#qa');
    });
  });

  describe('importWithRetry & recoverFromChunkLoadError', () => {
    it('retries a transient chunk error once and resolves without reloading', async () => {
      const env = installMockEnv();
      const importer = vi
        .fn<() => Promise<{ default: string }>>()
        .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module: /assets/A.js'))
        .mockResolvedValueOnce({ default: 'ok' });

      const mod = await importWithRetry(importer, { retries: 1, retryDelayMs: 0 });
      expect(mod).toEqual({ default: 'ok' });
      expect(importer).toHaveBeenCalledTimes(2);
      expect(env.location.replace).not.toHaveBeenCalled();
    });

    it('does not retry non-chunk runtime errors', async () => {
      const env = installMockEnv();
      const importer = vi.fn(async () => {
        throw new Error('Cannot read properties of null');
      });

      await expect(importWithRetry(importer, { retries: 1, retryDelayMs: 0 })).rejects.toThrow(
        'Cannot read properties of null'
      );
      expect(importer).toHaveBeenCalledTimes(1);
      expect(env.location.replace).not.toHaveBeenCalled();
    });

    it('purges runtime shell caches, reloads with _r, holds Suspense pending, and enforces 60s cooldown', async () => {
      const env = installMockEnv('https://beta.sarva-dharani-kosa.pages.dev/?tab=ai');
      const chunkErr = new TypeError(
        'Failed to fetch dynamically imported module: https://beta.sarva-dharani-kosa.pages.dev/assets/BuddhistAiQaStudio-CQahsFCh.js'
      );
      const importer = vi.fn(async () => {
        throw chunkErr;
      });

      // Race against a microtask yield to verify importWithRetry stays pending while navigating.
      const pendingState = await Promise.race([
        importWithRetry(importer, { retries: 1, retryDelayMs: 0 }).then(() => 'resolved', () => 'rejected'),
        new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 30)),
      ]);

      expect(pendingState).toBe('pending');
      expect(importer).toHaveBeenCalledTimes(2);
      expect(env.location.replace).toHaveBeenCalledTimes(1);
      const reloadedUrl = new URL(env.location.replace.mock.calls[0][0]);
      expect(reloadedUrl.searchParams.get('tab')).toBe('ai');
      expect(reloadedUrl.searchParams.has(CHUNK_RELOAD_PARAM)).toBe(true);
      expect(env.deletedCacheEntries).toContain(
        'sarva-sw-runtime-v145:https://beta.sarva-dharani-kosa.pages.dev/'
      );
      expect(env.deletedCacheEntries).toContain(
        'sarva-sw-runtime-v145:https://beta.sarva-dharani-kosa.pages.dev/index.html'
      );
      expect(env.deletedCacheEntries).toContain(
        'sarva-sw-runtime-v145:https://beta.sarva-dharani-kosa.pages.dev/sanskrit_phonetic_engine.html'
      );
      // Must NOT touch static or app-managed caches
      expect(env.deletedCacheEntries.some((k) => k.startsWith('sarva-sw-static-'))).toBe(false);
      expect(env.deletedCacheEntries.some((k) => k.startsWith('sarva-canon-'))).toBe(false);
      expect(env.swMessages).toContainEqual({ type: 'SARVA_SW_PURGE_SHELL_CACHE' });
      expect(env.swUpdate).toHaveBeenCalledTimes(1);

      // Simulate freshly reloaded tab within 60s cooldown -> must NOT auto-reload again!
      __resetChunkRecoveryStateForTests();
      expect(env.sessionStorage.store.has(CHUNK_RELOAD_GUARD_KEY)).toBe(true);
      expect(canAutoReloadForChunkError()).toBe(false);

      const triggeredAgain = await recoverFromChunkLoadError(chunkErr);
      expect(triggeredAgain).toBe(false);
      await expect(importWithRetry(importer, { retries: 0, retryDelayMs: 0 })).rejects.toThrow(
        'Failed to fetch dynamically imported module'
      );
      expect(env.location.replace).toHaveBeenCalledTimes(1);

      // After cooldown expires -> eligible again
      expect(canAutoReloadForChunkError(Date.now() + CHUNK_RELOAD_COOLDOWN_MS + 1000)).toBe(true);
    });

    it('fails closed when offline or sessionStorage throws', async () => {
      const env = installMockEnv();
      env.navigatorObj.onLine = false;
      expect(canAutoReloadForChunkError()).toBe(false);

      env.navigatorObj.onLine = true;
      env.sessionStorage.getItem.mockImplementation(() => {
        throw new Error('SecurityError');
      });
      expect(canAutoReloadForChunkError()).toBe(false);
      const triggered = await recoverFromChunkLoadError(
        new Error('Failed to fetch dynamically imported module: /assets/X.js')
      );
      expect(triggered).toBe(false);
      expect(env.location.replace).not.toHaveBeenCalled();
    });

    it('handles vite:preloadError via installChunkErrorRecovery', async () => {
      const env = installMockEnv('https://beta.sarva-dharani-kosa.pages.dev/?tab=ai');
      const uninstall = installChunkErrorRecovery();

      const evt = new Event('vite:preloadError', { cancelable: true }) as Event & {
        payload?: unknown;
      };
      evt.payload = new Error('Failed to fetch dynamically imported module: /assets/Old.js');
      env.windowObj.dispatchEvent(evt);

      expect(evt.defaultPrevented).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(env.location.replace).toHaveBeenCalledTimes(1);
      uninstall();
    });
  });

  describe('static architecture invariants', () => {
    it('keeps HTML shell headers non-stale in vite.config.ts', () => {
      const viteCfg = fs.readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
      const headersSection = viteCfg.slice(viteCfg.indexOf('const headersContent = ['));
      const rootBlockMatch = headersSection.match(/'\/',\s*([\s\S]*?)'\/index\.html',\s*([\s\S]*?)'\/edge-probe\.json',/);
      expect(rootBlockMatch).not.toBeNull();
      const rootBlock = rootBlockMatch![1];
      const indexBlock = rootBlockMatch![2];

      for (const block of [rootBlock, indexBlock]) {
        expect(block).toContain('Cache-Control: public, max-age=0, must-revalidate');
        expect(block).toContain('CDN-Cache-Control: public, max-age=0, must-revalidate');
        expect(block).not.toContain('s-maxage=1800');
        expect(block).not.toContain('stale-while-revalidate=86400');
      }
    });

    it('configures sw.js v150 as Network-First for HTML navigation with missing-asset 404 guard', () => {
      const sw = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
      expect(sw).toContain("const SW_VERSION = 'v150'");
      expect(sw).toContain('handleNetworkFirstNavigation');
      expect(sw).not.toContain('handleSwrNavigation');
      expect(sw).toContain('navigationPreload');
      expect(sw).toContain('event.preloadResponse');
      expect(sw).toContain("cache: 'no-cache'");
      expect(sw).toContain('unwrapRedirectedResponse');
      expect(sw).toContain('SARVA_SW_PURGE_SHELL_CACHE');
      expect(sw).toContain('status: 404');
      expect(sw).toContain("'Cache-Control': 'no-store'");
    });

    it('registers sw.js with updateViaCache: none in index.html', () => {
      const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
      expect(indexHtml).toContain("updateViaCache: 'none'");
    });

    it('wires installChunkErrorRecovery, ErrorBoundary recovery, and lazyWithRetry in all 9 split files', () => {
      const mainTsx = fs.readFileSync(path.join(ROOT, 'src/main.tsx'), 'utf8');
      expect(mainTsx).toContain('installChunkErrorRecovery()');

      const eb = fs.readFileSync(path.join(ROOT, 'src/components/common/ErrorBoundary.tsx'), 'utf8');
      expect(eb).toContain('isChunkLoadError');
      expect(eb).toContain('recoverFromChunkLoadError');

      const lazyFiles = [
        'src/App.tsx',
        'src/TheaterFastBoot.tsx',
        'src/TheaterFullRuntime.tsx',
        'src/components/extensibility/CustomDharaniCompiler.tsx',
        'src/components/reader/DharaniReader.tsx',
        'src/components/reader/VerseBlock.tsx',
        'src/components/theater/DouyinMantraTheater.tsx',
        'src/components/theater/MantraWheelSvg.tsx',
        'src/components/theater/TheaterCanonReaderModal.tsx',
      ];
      for (const rel of lazyFiles) {
        const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
        expect(codeOnly, `${rel} should import lazyWithRetry`).toContain('lazyWithRetry(');
        expect(codeOnly, `${rel} should not have bare React.lazy calls`).not.toMatch(/(?<![\w.])lazy\s*\(\s*\(\)/);
      }
    });
  });
});
