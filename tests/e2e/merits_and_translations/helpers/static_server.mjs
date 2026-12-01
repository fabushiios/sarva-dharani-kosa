/**
 * Ephemeral-port (127.0.0.1:0) zero-side-effect static HTTP server for E2E UI tests.
 *
 * Serves compiled `dist/` identically to HF Static Space without spawning
 * `backend/tts_server.py` or touching `public/audio/cache/`. Maps:
 *   - `/canon/*` & `/hf-cdn/canon/*` -> local real CBETA cache (`/home/antigravity/.cache/sarva-canon/canon/`)
 *   - `/translations/*` & `/hf-cdn/translations/*` -> ONLY real resolved local static translations dir (else 404; NEVER fabricated)
 *   - `/corpus/*` & `/hf-cdn/corpus/*` -> `dist/corpus/`
 *
 * Pure Static Database architecture: intentionally exposes NO live `/api/translate` endpoint.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.gz': 'application/gzip',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon',
};

function safeJoin(rootDir, relPath) {
  const cleaned = path.posix.normalize('/' + relPath).replace(/^\/+/, '');
  const full = path.resolve(rootDir, cleaned);
  const rootResolved = path.resolve(rootDir);
  if (full !== rootResolved && !full.startsWith(rootResolved + path.sep)) {
    return null;
  }
  return full;
}

function sendFile(res, filePath, extraHeaders = {}) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_MAP[ext] || 'application/octet-stream';
  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(stat.size),
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache',
    ...extraHeaders,
  });
  fs.createReadStream(filePath).pipe(res);
}

function send404(res, msg = 'Not Found') {
  res.writeHead(404, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(msg);
}

export async function startStaticServer({
  distDir,
  canonCacheDir,
  translationsDir = null,
}) {
  const indexHtml = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexHtml)) {
    throw new Error(
      `dist/index.html not found at ${indexHtml}. Run 'npm run build' before executing browser E2E tests.`,
    );
  }

  let currentTranslationsDir = translationsDir;

  const server = http.createServer((req, res) => {
    try {
      const rawUrl = String(req.url || '/');
      const rawPathOnly = rawUrl.split(/[?#]/, 1)[0];

      // Inspect raw URL BEFORE new URL(...) normalization so traversal probes return 403/400 (never 200 SPA fallback)
      if (
        /(^|\/)\.\.(\/|$)/.test(rawPathOnly) ||
        /%2e%2e/i.test(rawPathOnly) ||
        /%2e\./i.test(rawPathOnly) ||
        /\.%2e/i.test(rawPathOnly) ||
        /%00|\x00/.test(rawPathOnly) ||
        /\\|%5c/i.test(rawPathOnly)
      ) {
        res.writeHead(403, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        });
        res.end('Forbidden: path traversal rejected');
        return;
      }

      let decodedRawPath;
      try {
        decodedRawPath = decodeURIComponent(rawPathOnly);
      } catch {
        res.writeHead(400, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        });
        res.end('Bad Request: malformed URI encoding');
        return;
      }

      if (
        /(^|\/)\.\.(\/|$)/.test(decodedRawPath) ||
        decodedRawPath.includes('\x00') ||
        decodedRawPath.includes('\\')
      ) {
        res.writeHead(403, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        });
        res.end('Forbidden: path traversal rejected');
        return;
      }

      const parsed = new URL(rawUrl, 'http://127.0.0.1');
      let pathname;
      try {
        pathname = decodeURIComponent(parsed.pathname);
      } catch {
        res.writeHead(400, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        });
        res.end('Bad Request: malformed URI encoding');
        return;
      }

      // 1. /canon/* and /hf-cdn/canon/* -> local real CBETA cache
      for (const prefix of ['/hf-cdn/canon/', '/canon/']) {
        if (pathname.startsWith(prefix)) {
          const rel = pathname.slice(prefix.length);
          const full = safeJoin(canonCacheDir, rel);
          if (full && fs.existsSync(full) && fs.statSync(full).isFile()) {
            sendFile(res, full);
            return;
          }
          send404(res, `Canon file not found: ${rel}`);
          return;
        }
      }

      // 2. /translations/* and /hf-cdn/translations/* -> ONLY real resolved local static translations dir (NEVER fabricated!)
      for (const prefix of ['/hf-cdn/translations/', '/translations/']) {
        if (pathname.startsWith(prefix)) {
          if (!currentTranslationsDir) {
            send404(res, 'Local static translations directory not present');
            return;
          }
          const rel = pathname.slice(prefix.length);
          const full = safeJoin(currentTranslationsDir, rel);
          if (full && fs.existsSync(full) && fs.statSync(full).isFile()) {
            sendFile(res, full);
            return;
          }
          send404(res, `Static translation shard not found: ${rel}`);
          return;
        }
      }

      // 3. /hf-cdn/corpus/* -> dist/corpus/*
      if (pathname.startsWith('/hf-cdn/corpus/')) {
        const rel = pathname.slice('/hf-cdn/'.length);
        const full = safeJoin(distDir, rel);
        if (full && fs.existsSync(full) && fs.statSync(full).isFile()) {
          sendFile(res, full);
          return;
        }
        send404(res, `Corpus artifact not found in dist/: ${rel}`);
        return;
      }

      // 4. Static files in dist/
      const targetRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const candidate = safeJoin(distDir, targetRel);
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        sendFile(res, candidate);
        return;
      }

      // 5. Do NOT return HTML SPA fallback for missing data/API/asset files
      if (
        pathname.startsWith('/assets/') ||
        pathname.startsWith('/corpus/') ||
        pathname.startsWith('/hf-cdn/') ||
        pathname.startsWith('/qa-api/') ||
        pathname.startsWith('/api/') ||
        /\.(json|gz|js|css|wasm|onnx|woff2?|png|svg|ico)$/i.test(pathname)
      ) {
        send404(res, `Asset not found: ${pathname}`);
        return;
      }

      // 6. SPA HTML fallback for app navigation paths
      sendFile(res, indexHtml);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Static server error: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    port,
    baseUrl,
    setTranslationsDir(dir) {
      currentTranslationsDir = dir;
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
