/**
 * tests/e2e/heirloom_translations/lib/mock_cdn_server.mjs
 *
 * Ephemeral `127.0.0.1:0` static translation CDN & release-bundle HTTP server.
 *
 * Features:
 * - Serves direct-root translation trees (`manifest.json.gz`, `<lang>/<col>/<id>.json.gz`)
 *   and packaged `.tar.gz` release bundles (for `scripts/deploy-hf-and-cf.sh`).
 * - Supports live `setRootDir(dir)` / `setVersionDir(dir)` hot-swap for
 *   `v1.0.0 -> v1.1.0` upgrade testing.
 * - Supports programmable route overrides (HTML SPA 200 trap, 404, 500, custom headers).
 * - Records every incoming request in `server.requests`.
 * - Strictly bound to `127.0.0.1:0` with `closeAllConnections()` teardown.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const DEFAULT_CORS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range, Accept',
});

function guessContentType(filePath) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tar.gz') || lower.endsWith('.json.gz') || lower.endsWith('.gz')) {
    return 'application/gzip';
  }
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.html')) return 'text/html; charset=utf-8';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) {
    return 'application/javascript; charset=utf-8';
  }
  if (lower.endsWith('.css')) return 'text/css; charset=utf-8';
  return 'application/octet-stream';
}

function matchesRoute(matcher, reqInfo) {
  if (typeof matcher === 'function') return Boolean(matcher(reqInfo));
  if (matcher instanceof RegExp) return matcher.test(reqInfo.pathname) || matcher.test(reqInfo.url);
  if (typeof matcher === 'string') {
    return reqInfo.pathname === matcher || reqInfo.pathname.startsWith(matcher);
  }
  return false;
}

/**
 * Start an ephemeral static CDN HTTP server bound strictly to `127.0.0.1:0`.
 *
 * Options:
 * - `rootDir`: directory to serve files from (mutable via `setRootDir`)
 * - `stripPrefixes`: path prefixes stripped before looking up in `rootDir`
 *   (default `['/hf-cdn/translations', '/translations']`)
 * - `defaultHeaders`: extra default response headers
 */
export async function startMockCdnServer(options = {}) {
  let rootDir = options.rootDir ? path.resolve(options.rootDir) : null;
  const stripPrefixes = Array.isArray(options.stripPrefixes)
    ? [...options.stripPrefixes]
    : ['/hf-cdn/translations', '/translations'];
  const defaultHeaders = { ...DEFAULT_CORS, ...(options.defaultHeaders || {}) };

  const requests = [];
  const routeOverrides = [];

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const reqInfo = {
      method,
      url: req.url || '/',
      pathname: urlObj.pathname,
      search: urlObj.search,
      query: Object.fromEntries(urlObj.searchParams.entries()),
      timestamp: new Date().toISOString(),
      status: 200,
    };

    if (method === 'OPTIONS') {
      reqInfo.status = 204;
      requests.push(reqInfo);
      res.writeHead(204, defaultHeaders);
      res.end();
      return;
    }

    // Check programmable route overrides first (most-recent wins or FIFO in registration order)
    for (const entry of routeOverrides) {
      if (matchesRoute(entry.matcher, reqInfo)) {
        try {
          const spec =
            typeof entry.handler === 'function' ? await entry.handler(reqInfo, req) : entry.handler;
          const status = Number(spec?.status ?? 200);
          const headers = { ...defaultHeaders, ...(spec?.headers || {}) };
          const bodyBuf =
            spec?.body === undefined || spec?.body === null
              ? Buffer.alloc(0)
              : Buffer.isBuffer(spec.body)
                ? spec.body
                : Buffer.from(String(spec.body), 'utf8');
          if (!('Content-Length' in headers) && !('content-length' in headers)) {
            headers['Content-Length'] = String(bodyBuf.length);
          }
          reqInfo.status = status;
          requests.push(reqInfo);
          res.writeHead(status, headers);
          res.end(method === 'HEAD' ? undefined : bodyBuf);
          return;
        } catch (err) {
          reqInfo.status = 500;
          requests.push(reqInfo);
          res.writeHead(500, { ...defaultHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(`Mock CDN override error: ${String(err)}`);
          return;
        }
      }
    }

    if (method !== 'GET' && method !== 'HEAD') {
      reqInfo.status = 405;
      requests.push(reqInfo);
      res.writeHead(405, defaultHeaders);
      res.end();
      return;
    }

    if (!rootDir) {
      reqInfo.status = 404;
      requests.push(reqInfo);
      res.writeHead(404, { ...defaultHeaders, 'Content-Type': 'text/plain' });
      res.end('No rootDir configured');
      return;
    }

    let rel = urlObj.pathname;
    for (const prefix of stripPrefixes) {
      if (rel === prefix || rel.startsWith(`${prefix}/`)) {
        rel = rel.slice(prefix.length) || '/';
        break;
      }
    }
    try {
      rel = decodeURIComponent(rel);
    } catch {
      reqInfo.status = 400;
      requests.push(reqInfo);
      res.writeHead(400, defaultHeaders);
      res.end('Bad URI encoding');
      return;
    }

    const cleanRel = rel.replace(/^\/+/, '');
    const candidate = path.resolve(rootDir, cleanRel);
    const rootWithSep = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
    if (candidate !== rootDir && !candidate.startsWith(rootWithSep)) {
      reqInfo.status = 403;
      requests.push(reqInfo);
      res.writeHead(403, defaultHeaders);
      res.end('Forbidden');
      return;
    }

    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
      reqInfo.status = 404;
      requests.push(reqInfo);
      res.writeHead(404, { ...defaultHeaders, 'Content-Type': 'text/plain' });
      res.end(`Not found: ${cleanRel}`);
      return;
    }

    const data = fs.readFileSync(candidate);
    const headers = {
      ...defaultHeaders,
      'Content-Type': guessContentType(candidate),
      'Content-Length': String(data.length),
      'Cache-Control': 'no-store',
    };
    reqInfo.status = 200;
    requests.push(reqInfo);
    res.writeHead(200, headers);
    res.end(method === 'HEAD' ? undefined : data);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    server,
    port,
    baseUrl,
    requests,

    getRootDir() {
      return rootDir;
    },

    setRootDir(newDir) {
      rootDir = newDir ? path.resolve(newDir) : null;
    },

    /** Alias for `setRootDir(newDir)` for version-upgrade readability. */
    setVersionDir(newDir) {
      rootDir = newDir ? path.resolve(newDir) : null;
    },

    setRouteOverride(matcher, handlerOrSpec) {
      routeOverrides.push({ matcher, handler: handlerOrSpec });
    },

    /** Convenience helper: respond 200 `text/html` SPA fallback for matching paths. */
    setHtmlSpaTrap(matcher) {
      routeOverrides.push({
        matcher,
        handler: {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
          body: '<!doctype html><html><head><title>SPA</title></head><body><div id="root"></div></body></html>',
        },
      });
    },

    clearRouteOverrides() {
      routeOverrides.length = 0;
    },

    resetRequests() {
      requests.length = 0;
    },

    async close() {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
