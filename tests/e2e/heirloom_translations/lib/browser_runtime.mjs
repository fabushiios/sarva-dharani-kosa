/**
 * tests/e2e/heirloom_translations/lib/browser_runtime.mjs
 *
 * Lazy one-shot in-memory `esbuild` bundler (`write: false`) + ephemeral
 * `127.0.0.1:0` harness HTTP server + pooled JSON-RPC client to `browser_worker.py`.
 *
 * Guarantees:
 * - ZERO writes to repository (`esbuild` builds strictly in memory).
 * - Always bundles live `src/` (`CanonTextView`, `InlineOriginalTextPanel`,
 *   `scriptureTranslationService.ts`) and serves live `src/styles/*.css`.
 * - Launches Chromium lazily on first browser test, reuses across browser tests
 *   with fresh per-test `BrowserContext` isolation, and tears down cleanly in
 *   `close()` and on process exit/signals.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { PYTHON_BIN, REPO_ROOT } from './harness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = path.join(__dirname, 'browser_worker.py');

const ALLOWED_STYLES = new Set([
  'tokens.css',
  'base.css',
  'components.css',
  'originalReader.css',
  'reader.css',
  'layout.css',
]);

async function buildInMemoryBrowserBundle() {
  const esbuild = await import('esbuild');
  const entrySource = `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { CanonTextView } from './src/components/catalog/CanonLibrary.tsx';
    import { InlineOriginalTextPanel } from './src/components/reader/InlineOriginalTextPanel.tsx';
    import * as translationService from './src/services/translations/scriptureTranslationService.ts';

    let currentRoot = null;

    function mount(componentName, props = {}, options = {}) {
      if (options.theme) {
        document.documentElement.setAttribute('data-theme', String(options.theme));
      } else if (!document.documentElement.getAttribute('data-theme')) {
        document.documentElement.setAttribute('data-theme', 'light');
      }

      const container = document.getElementById('e2e-root');
      if (!container) throw new Error('Missing #e2e-root container');
      if (currentRoot) {
        try { currentRoot.unmount(); } catch {}
        currentRoot = null;
      }
      currentRoot = createRoot(container);

      const safeProps = { ...props };
      let Component = null;
      if (componentName === 'CanonTextView') {
        Component = CanonTextView;
        if (typeof safeProps.onClose !== 'function') safeProps.onClose = () => {};
        if (!Array.isArray(safeProps.entries)) safeProps.entries = [];
      } else if (componentName === 'InlineOriginalTextPanel') {
        Component = InlineOriginalTextPanel;
      } else {
        throw new Error('Unknown component: ' + componentName);
      }

      currentRoot.render(React.createElement(Component, safeProps));
      return true;
    }

    function unmount() {
      if (currentRoot) {
        try { currentRoot.unmount(); } catch {}
        currentRoot = null;
      }
      return true;
    }

    window.__HEIRLOOM_E2E__ = {
      React,
      createRoot,
      CanonTextView,
      InlineOriginalTextPanel,
      translationService,
      mount,
      unmount,
    };
  `;

  try {
    const result = await esbuild.build({
      stdin: {
        contents: entrySource,
        resolveDir: REPO_ROOT,
        loader: 'tsx',
        sourcefile: 'heirloom_e2e_virtual_entry.tsx',
      },
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: ['es2022'],
      jsx: 'automatic',
      sourcemap: false,
      minify: false,
      loader: {
        '.css': 'empty',
        '.svg': 'dataurl',
        '.png': 'dataurl',
        '.woff2': 'dataurl',
      },
      define: {
        'process.env.NODE_ENV': '"production"',
        'import.meta.env.BASE_URL': '"/"',
        'import.meta.env.DEV': 'false',
        'import.meta.env.PROD': 'true',
        'import.meta.env.MODE': '"test"',
      },
    });

    if (!result.outputFiles || result.outputFiles.length === 0) {
      throw new Error('esbuild produced no in-memory output files');
    }
    return Buffer.from(result.outputFiles[0].contents);
  } finally {
    if (typeof esbuild.stop === 'function') {
      await esbuild.stop().catch(() => {});
    }
  }
}

const HARNESS_HTML = `<!doctype html>
<html lang="zh-Hans" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Heirloom E2E Browser Harness</title>
  <link rel="stylesheet" href="/_e2e/styles/tokens.css" />
  <link rel="stylesheet" href="/_e2e/styles/base.css" />
  <link rel="stylesheet" href="/_e2e/styles/components.css" />
  <link rel="stylesheet" href="/_e2e/styles/originalReader.css" />
</head>
<body>
  <div id="e2e-root" style="max-width: 960px; margin: 0 auto; padding: 16px;"></div>
  <script src="/_e2e/bundle.js"></script>
</body>
</html>
`;

export class BrowserRuntime {
  constructor() {
    this._bundleBuf = null;
    this._server = null;
    this._port = 0;
    this._baseUrl = '';
    this._workerProc = null;
    this._rl = null;
    this._pending = new Map();
    this._reqSeq = 0;
    this._startPromise = null;
    this._closed = false;
    this._translationsDir = null;
    this._translationsFailStatus = null;
    this._cdnRequests = [];
    this._workerStderr = [];
  }

  get baseUrl() {
    return this._baseUrl;
  }

  get harnessUrl() {
    return `${this._baseUrl}/_e2e/harness.html`;
  }

  /** Set mutable directory served under `/hf-cdn/translations/*` & `/translations/*`. */
  setTranslationsDir(dir, { failStatus = null } = {}) {
    this._translationsDir = dir ? path.resolve(dir) : null;
    this._translationsFailStatus = failStatus;
  }

  getCdnRequests() {
    return [...this._cdnRequests];
  }

  resetCdnRequests() {
    this._cdnRequests.length = 0;
  }

  /** Lazily build in-memory bundle, start local HTTP server, and launch Chromium worker once. */
  async ensureStarted() {
    if (this._workerProc && this._server && this._bundleBuf) {
      return this;
    }
    if (this._startPromise) {
      return this._startPromise;
    }
    this._closed = false;
    this._startPromise = this._startInternal().catch(async (err) => {
      await this.close();
      throw err;
    });
    try {
      await this._startPromise;
      return this;
    } finally {
      this._startPromise = null;
    }
  }

  /** Alias matching `harness.mjs` (`rt.ensureReady()`). */
  async ensureReady() {
    return this.ensureStarted();
  }

  async _startInternal() {
    if (!this._bundleBuf) {
      this._bundleBuf = await buildInMemoryBrowserBundle();
    }

    if (!this._server) {
      this._server = http.createServer((req, res) => {
        const method = req.method || 'GET';
        const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = urlObj.pathname;

        if (pathname === '/_e2e/harness.html') {
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(HARNESS_HTML);
          return;
        }

        if (pathname === '/_e2e/bundle.js') {
          res.writeHead(200, {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(this._bundleBuf);
          return;
        }

        if (pathname.startsWith('/_e2e/styles/')) {
          const name = path.basename(pathname);
          if (!ALLOWED_STYLES.has(name)) {
            res.writeHead(404);
            res.end('Unknown stylesheet');
            return;
          }
          const cssPath = path.join(REPO_ROOT, 'src', 'styles', name);
          if (!fs.existsSync(cssPath)) {
            res.writeHead(404);
            res.end('Stylesheet not found');
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'text/css; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(fs.readFileSync(cssPath));
          return;
        }

        if (pathname.startsWith('/hf-cdn/translations/') || pathname.startsWith('/translations/')) {
          const rec = {
            method,
            url: req.url || pathname,
            pathname,
            search: urlObj.search,
            query: Object.fromEntries(urlObj.searchParams.entries()),
            status: 200,
          };

          if (this._translationsFailStatus) {
            rec.status = this._translationsFailStatus;
            this._cdnRequests.push(rec);
            res.writeHead(this._translationsFailStatus, { 'Content-Type': 'text/plain' });
            res.end(`Simulated failure ${this._translationsFailStatus}`);
            return;
          }

          if (!this._translationsDir) {
            rec.status = 404;
            this._cdnRequests.push(rec);
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('No translations dir mounted');
            return;
          }

          const rel = pathname.replace(/^\/(?:hf-cdn\/)?translations\/+/, '');
          const candidate = path.resolve(this._translationsDir, rel);
          const rootWithSep = this._translationsDir.endsWith(path.sep)
            ? this._translationsDir
            : `${this._translationsDir}${path.sep}`;
          if (
            !candidate.startsWith(rootWithSep) ||
            !fs.existsSync(candidate) ||
            !fs.statSync(candidate).isFile()
          ) {
            rec.status = 404;
            this._cdnRequests.push(rec);
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end(`Not found: ${rel}`);
            return;
          }

          const data = fs.readFileSync(candidate);
          rec.status = 200;
          this._cdnRequests.push(rec);
          res.writeHead(200, {
            'Content-Type': rel.endsWith('.gz') ? 'application/gzip' : 'application/json',
            'Content-Length': String(data.length),
            'Cache-Control': 'no-store',
          });
          res.end(method === 'HEAD' ? undefined : data);
          return;
        }

        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end(`Not found: ${pathname}`);
      });

      await new Promise((resolve, reject) => {
        this._server.once('error', reject);
        this._server.listen(0, '127.0.0.1', () => {
          this._server.removeListener('error', reject);
          resolve();
        });
      });

      const addr = this._server.address();
      this._port = typeof addr === 'object' && addr ? addr.port : 0;
      this._baseUrl = `http://127.0.0.1:${this._port}`;
    }

    if (!this._workerProc) {
      await this._spawnWorker();
    }
  }

  async _spawnWorker() {
    this._workerStderr = [];
    const proc = spawn(PYTHON_BIN, [WORKER_SCRIPT], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        PYTHONDONTWRITEBYTECODE: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    this._workerProc = proc;

    proc.stderr.on('data', (chunk) => {
      this._workerStderr.push(chunk.toString('utf8'));
    });

    const rl = readline.createInterface({ input: proc.stdout });
    this._rl = rl;

    await new Promise((resolve, reject) => {
      let readySettled = false;
      const timer = setTimeout(() => {
        if (!readySettled) {
          readySettled = true;
          reject(
            new Error(
              `Timed out waiting for browser_worker.py ready signal. stderr:\n${this._workerStderr.join('')}`,
            ),
          );
        }
      }, 30000);

      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg;
        try {
          msg = JSON.parse(trimmed);
        } catch {
          return;
        }
        if (msg.ready === true && !readySettled) {
          readySettled = true;
          clearTimeout(timer);
          resolve();
          return;
        }
        if (msg.id !== undefined && msg.id !== null) {
          const waiter = this._pending.get(msg.id);
          if (waiter) {
            this._pending.delete(msg.id);
            clearTimeout(waiter.timer);
            if (msg.ok) {
              waiter.resolve(msg);
            } else {
              waiter.reject(new Error(msg.error || `browser_worker error: ${trimmed}`));
            }
          }
        }
      });

      proc.once('exit', (code, signal) => {
        if (!readySettled) {
          readySettled = true;
          clearTimeout(timer);
          reject(
            new Error(
              `browser_worker.py exited before ready (code=${code}, signal=${signal}). stderr:\n${this._workerStderr.join('')}`,
            ),
          );
        }
        for (const [id, waiter] of this._pending.entries()) {
          this._pending.delete(id);
          clearTimeout(waiter.timer);
          waiter.reject(
            new Error(`browser_worker.py exited unexpectedly (code=${code}, signal=${signal})`),
          );
        }
        this._workerProc = null;
        this._rl = null;
      });
    });
  }

  /** Send a JSON-RPC command to the pooled Playwright worker. */
  send(cmd, params = {}, timeoutMs = 25000) {
    if (!this._workerProc || this._workerProc.exitCode !== null) {
      return Promise.reject(new Error('BrowserRuntime worker is not running'));
    }
    const id = ++this._reqSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`BrowserRuntime command '${cmd}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this._pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({ id, cmd, params }) + '\n';
      this._workerProc.stdin.write(payload, 'utf8');
    });
  }

  /**
   * Mount a live React reader component (`CanonTextView` or `InlineOriginalTextPanel`)
   * in real headless Chromium with real repo CSS, run optional interactive search /
   * clipboard copy / custom callbacks, and collect computed styles & geometry.
   */
  async renderComponentAndMeasure(componentName, props, options = {}) {
    await this.ensureStarted();
    const theme = options.theme || 'light';
    const rejectClipboard = Boolean(options.rejectClipboard);
    const measureSelectors = Array.isArray(options.measureSelectors)
      ? options.measureSelectors
      : [
          '.canon-text-body p',
          '.scripture-bilingual-col p',
          '.inline-orig-p',
          '.scripture-dharani-phonetics',
        ];

    await this.send('new_context', {
      url: this.harnessUrl,
      waitUntil: 'load',
      rejectClipboard,
      viewport: options.viewport || { width: 1280, height: 900 },
    });

    try {
      // Mount live React component inside Chromium
      await this.send('eval_js', {
        expr: `async ({ componentName, props, theme }) => {
          if (!window.__HEIRLOOM_E2E__) throw new Error('__HEIRLOOM_E2E__ missing');
          window.__HEIRLOOM_E2E__.mount(componentName, props, { theme });
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          return true;
        }`,
        arg: { componentName, props, theme },
      });

      const helpers = {
        evalJs: async (expr, arg) => {
          const res = await this.send('eval_js', arg !== undefined ? { expr, arg } : { expr });
          return res.value;
        },
        fill: (selector, value, opts = {}) =>
          this.send('fill', { selector, value, ...opts }),
        click: (selector, opts = {}) =>
          this.send('click', { selector, ...opts }),
        getDiagnostics: () => this.send('get_diagnostics'),
        setTheme: async (newTheme) => {
          const res = await this.send('eval_js', {
            expr: `async (t) => {
              document.documentElement.setAttribute('data-theme', t);
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              return document.documentElement.getAttribute('data-theme');
            }`,
            arg: String(newTheme),
          });
          return res.value;
        },
      };

      // Optional built-in search interaction
      if (typeof options.searchQuery === 'string') {
        const searchSel =
          options.searchSelector ||
          (componentName === 'CanonTextView'
            ? '.canon-text-search-input'
            : '.inline-original-search-input');
        await helpers.fill(searchSel, options.searchQuery);
      }

      // Optional built-in clipboard copy click
      if (options.clickCopy) {
        const copySel = options.copySelector || 'button:has-text("复制")';
        await helpers.click(copySel);
      }

      let customResult = null;
      if (typeof options.afterMount === 'function') {
        customResult = await options.afterMount(helpers);
      }

      // Measure computed styles, heights, attributes, and phonetics cards
      const snapshot = (
        await this.send('eval_js', {
          expr: `(selectors) => {
            const root = document.getElementById('e2e-root');
            const measurements = {};
            for (const sel of selectors) {
              const els = Array.from(root.querySelectorAll(sel));
              measurements[sel] = {
                count: els.length,
                items: els.map((el) => {
                  const cs = window.getComputedStyle(el);
                  const rect = el.getBoundingClientRect();
                  return {
                    tag: el.tagName.toLowerCase(),
                    className: el.className || '',
                    whiteSpace: cs.whiteSpace,
                    backgroundColor: cs.backgroundColor,
                    color: cs.color,
                    fontSize: cs.fontSize,
                    lineHeight: cs.lineHeight,
                    width: rect.width,
                    height: rect.height,
                    lang: el.getAttribute('lang'),
                    dir: el.getAttribute('dir'),
                    dataParaIdx: el.getAttribute('data-para-idx') ?? el.getAttribute('data-orig-para'),
                    dataDharaniPhonetics: el.getAttribute('data-dharani-phonetics'),
                    text: (el.textContent || '').trim(),
                  };
                }),
              };
            }
            const transBody = root.querySelector('.scripture-translated-body');
            const phoneticsCards = Array.from(root.querySelectorAll('.scripture-dharani-phonetics')).map((el) => ({
              paraIndex: el.getAttribute('data-dharani-phonetics'),
              backgroundColor: window.getComputedStyle(el).backgroundColor,
              text: (el.textContent || '').trim(),
              html: el.innerHTML,
            }));
            const provenanceEl = root.querySelector('.scripture-translation-provenance');
            return {
              html: root.innerHTML,
              theme: document.documentElement.getAttribute('data-theme'),
              bodyAttrs: transBody
                ? {
                    lang: transBody.getAttribute('lang'),
                    dir: transBody.getAttribute('dir'),
                    scriptureLang: transBody.getAttribute('data-scripture-lang'),
                  }
                : null,
              provenanceText: provenanceEl ? (provenanceEl.textContent || '').trim() : '',
              phoneticsCards,
              measurements,
            };
          }`,
          arg: measureSelectors,
        })
      ).value;

      const diag = await this.send('get_diagnostics');

      return {
        ...snapshot,
        clipboardLog: diag.clipboardLog || [],
        consoleErrors: diag.consoleErrors || [],
        pageErrors: diag.pageErrors || [],
        customResult,
      };
    } finally {
      await this.send('close_context').catch(() => {});
    }
  }

  /**
   * Execute a real Chromium `window.caches` version-upgrade scenario (`v1Dir -> v2Dir`)
   * using live bundled `src/services/translations/scriptureTranslationService.ts`.
   */
  async runCacheUpgradeScenario({
    v1Dir,
    v2Dir,
    scriptureId = 'T20n1153',
    lang = 'en',
    testOfflineAfterUpgrade = false,
  }) {
    await this.ensureStarted();
    this.resetCdnRequests();
    this.setTranslationsDir(v1Dir);

    await this.send('new_context', {
      url: this.harnessUrl,
      waitUntil: 'load',
    });

    try {
      // Step 1: Load v1 manifest + shard into real Chromium window.caches
      const step1 = (
        await this.send('eval_js', {
          expr: `async ({ scriptureId, lang }) => {
            const svc = window.__HEIRLOOM_E2E__.translationService;
            await svc.clearTranslationCaches();
            svc.resetTranslationServiceState();
            const manifest = await svc.loadTranslationManifest();
            const res = await svc.loadScriptureTranslation(scriptureId, lang);
            const cache = await window.caches.open(svc.TRANSLATIONS_CACHE_BUCKET);
            const keys = (await cache.keys()).map((r) => new URL(r.url).pathname + new URL(r.url).search);
            return {
              bucket: svc.TRANSLATIONS_CACHE_BUCKET,
              manifestVersion: manifest?.version ?? null,
              result: res,
              cacheKeys: keys.sort(),
            };
          }`,
          arg: { scriptureId, lang },
        })
      ).value;
      const step1Requests = this.getCdnRequests();

      // Step 2: Hot-swap served dataset to v2Dir & reload session
      this.resetCdnRequests();
      this.setTranslationsDir(v2Dir);
      const step2 = (
        await this.send('eval_js', {
          expr: `async ({ scriptureId, lang }) => {
            const svc = window.__HEIRLOOM_E2E__.translationService;
            svc.resetTranslationServiceState();
            const manifest = await svc.loadTranslationManifest();
            const res = await svc.loadScriptureTranslation(scriptureId, lang);
            const cache = await window.caches.open(svc.TRANSLATIONS_CACHE_BUCKET);
            const keys = (await cache.keys()).map((r) => new URL(r.url).pathname + new URL(r.url).search);
            return {
              manifestVersion: manifest?.version ?? null,
              result: res,
              cacheKeys: keys.sort(),
            };
          }`,
          arg: { scriptureId, lang },
        })
      ).value;
      const step2Requests = this.getCdnRequests();

      // Optional Step 3: Simulate complete network failure and confirm v2 offline resilience
      let step3Offline = null;
      if (testOfflineAfterUpgrade) {
        this.resetCdnRequests();
        this.setTranslationsDir(null, { failStatus: 503 });
        step3Offline = (
          await this.send('eval_js', {
            expr: `async ({ scriptureId, lang }) => {
              const svc = window.__HEIRLOOM_E2E__.translationService;
              svc.resetTranslationServiceState();
              const manifest = await svc.loadTranslationManifest();
              const res = await svc.loadScriptureTranslation(scriptureId, lang);
              return {
                manifestVersion: manifest?.version ?? null,
                result: res,
              };
            }`,
            arg: { scriptureId, lang },
          })
        ).value;
      }

      const diag = await this.send('get_diagnostics');
      return {
        step1,
        step1Requests,
        step2,
        step2Requests,
        step3Offline,
        consoleErrors: diag.consoleErrors || [],
        pageErrors: diag.pageErrors || [],
      };
    } finally {
      this.setTranslationsDir(null);
      await this.send('close_context').catch(() => {});
    }
  }

  /** Cleanly shut down Chromium worker & local HTTP server (zero orphan processes). */
  async close() {
    this._closed = true;
    this.setTranslationsDir(null);

    if (this._workerProc) {
      const proc = this._workerProc;
      try {
        if (proc.exitCode === null) {
          let shutdownTimer;
          await Promise.race([
            this.send('shutdown', {}, 4000).catch(() => {}),
            new Promise((r) => {
              shutdownTimer = setTimeout(r, 4000);
              shutdownTimer.unref();
            }),
          ]);
          if (shutdownTimer) clearTimeout(shutdownTimer);
        }
      } catch {
        // Ignore shutdown RPC error if already closing
      }
      try {
        proc.stdin.end();
      } catch {
        // Ignore
      }
      if (proc.exitCode === null) {
        const killGroup = (sig) => {
          if (proc.pid) {
            try {
              process.kill(-proc.pid, sig);
              return;
            } catch {}
          }
          try {
            proc.kill(sig);
          } catch {}
        };
        await new Promise((resolve) => {
          const killer = setTimeout(() => {
            if (proc.exitCode === null) {
              try {
                proc.kill('SIGTERM');
              } catch {}
              setTimeout(() => {
                if (proc.exitCode === null) {
                  killGroup('SIGKILL');
                }
                resolve();
              }, 1200).unref();
            } else {
              resolve();
            }
          }, 1500);
          killer.unref();
          proc.once('exit', () => {
            clearTimeout(killer);
            resolve();
          });
        });
      }
      if (this._rl) {
        try {
          this._rl.close();
        } catch {}
        this._rl = null;
      }
      this._workerProc = null;
    }

    if (this._server) {
      const srv = this._server;
      this._server = null;
      if (typeof srv.closeAllConnections === 'function') {
        srv.closeAllConnections();
      }
      await new Promise((resolve) => srv.close(() => resolve()));
    }
  }

  /** Synchronous last-resort teardown safe for Node `process.on('exit')`. */
  forceKillSync() {
    const proc = this._workerProc;
    if (proc && proc.pid && proc.exitCode === null) {
      try {
        process.kill(-proc.pid, 'SIGKILL');
      } catch {
        try {
          proc.kill('SIGKILL');
        } catch {}
      }
    }
    this._workerProc = null;
  }
}

let sharedBrowserRuntime = null;

export function getSharedBrowserRuntime() {
  if (!sharedBrowserRuntime) {
    sharedBrowserRuntime = new BrowserRuntime();
  }
  return sharedBrowserRuntime;
}

export async function closeSharedBrowserRuntime() {
  if (sharedBrowserRuntime) {
    const rt = sharedBrowserRuntime;
    sharedBrowserRuntime = null;
    await rt.close();
  }
}

export function forceKillSharedBrowserRuntimeSync() {
  if (sharedBrowserRuntime) {
    sharedBrowserRuntime.forceKillSync();
    sharedBrowserRuntime = null;
  }
}
