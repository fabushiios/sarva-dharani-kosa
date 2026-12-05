import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';

const TARGET_SAMPLE_RATE = 48000;
const PYTHON_TTS_PORT = 8765;
const LOCAL_QA_PORT = 7860;
const HF_UPSTREAM_BASE = 'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main';
const DEFAULT_QA_SPACE_ID =
  process.env.HF_QA_SPACE_ID || 'bhrum108/sarva-dharani-kosa-buddhist-qa';
const DEFAULT_HF_QA_ORIGIN =
  process.env.HF_QA_API_URL ||
  `https://${DEFAULT_QA_SPACE_ID.trim().replace(/\//g, '-').toLowerCase()}.hf.space`;

const ALLOWED_SOURCE_PROXY_HOSTS = new Set<string>([
  'raw.githubusercontent.com',
  'github.com',
  'archive.org',
  'cbdata.dila.edu.tw',
  'cbetaonline.dila.edu.tw',
  'www.dsbcproject.org',
  'dsbcproject.org',
  'gretil.sub.uni-goettingen.de',
  'dharmamitra.org',
  'www2.hf.uio.no',
  'polyglotta.uio.no',
  'www.rkts.org',
  'rkts.org',
  'www.istb.univie.ac.at',
  'publicapi.asianlegacylibrary.org',
  'idp.bbaw.de',
  'turfan.bbaw.de',
  'cetom.univie.ac.at',
  'services.cudl.lib.cam.ac.uk',
  'cudl.lib.cam.ac.uk',
  'ochs-database.netlify.app',
  'dzkimgs.l.u-tokyo.ac.jp',
  '21dzk.l.u-tokyo.ac.jp',
  'tripitaka.l.u-tokyo.ac.jp',
  'iiif.dl.itc.u-tokyo.ac.jp',
  'da.dl.itc.u-tokyo.ac.jp',
  'imgsrv.dhii.jp',
  'asvin.dhii.jp',
  'visiblemantra.org',
  'huggingface.co',
  'hf-mirror.com',
  'catalogue.ngmcp.uni-hamburg.de',
  'www-archiv.fdm.uni-hamburg.de',
  'titus.uni-frankfurt.de',
  'www.sanskrit-lexicon.uni-koeln.de',
  'www.itlr.net',
  'sanskrit-linguistics.org',
  'www.sanskrit-linguistics.org',
  'gandhari.org',
  'sanskritdocuments.org',
  'kokusho.nijl.ac.jp',
  'www.dl.ndl.go.jp',
  'dl.ndl.go.jp',
  'rmda.kulib.kyoto-u.ac.jp',
  'dsr.nii.ac.jp',
  'app.toyobunko-lab.jp',
  'toyo-bunko.repo.nii.ac.jp',
  'da.library.ryukoku.ac.jp',
  'kabc.dongguk.edu',
  'www.acmuller.net',
  'ldspdi.bdrc.io',
  'purl.bdrc.io',
  'iiifpres.bdrc.io',
  'iiif.bdrc.io',
  'library.bdrc.io',
  'otdo.aa-ken.jp',
  'gallica.bnf.fr',
  'data.idp.bl.uk',
  'www.lotsawahouse.org',
  'lotsawahouse.org',
  'suttacentral.net',
]);

let ttsChildProcess: ChildProcess | null = null;
let lastSpawnAttemptMs = 0;

function ensurePythonTtsServerRunning() {
  const now = Date.now();
  if (ttsChildProcess && ttsChildProcess.exitCode === null && !ttsChildProcess.killed) {
    return;
  }
  if (now - lastSpawnAttemptMs < 3000) {
    return;
  }
  lastSpawnAttemptMs = now;

  const venvPython = path.join(process.cwd(), '.venv', 'bin', 'python');
  const pythonBin = fs.existsSync(venvPython) ? venvPython : 'python3';
  const scriptPath = path.join(process.cwd(), 'backend', 'tts_server.py');
  if (!fs.existsSync(scriptPath)) return;

  try {
    const child = spawn(pythonBin, [scriptPath], {
      cwd: process.cwd(),
      stdio: 'ignore',
      detached: true,
    });
    child.unref();
    ttsChildProcess = child;
    child.on('exit', () => {
      if (ttsChildProcess === child) {
        ttsChildProcess = null;
      }
    });
  } catch {
    // ignore spawn error
  }
}

async function pipeRemoteUrlToResponse(
  upstreamUrl: string,
  res: http.ServerResponse,
  extraHeaders?: Record<string, string>,
  method: 'GET' | 'HEAD' = 'GET'
) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    const upstreamResp = await fetch(upstreamUrl, {
      method,
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml,application/json,text/plain,*/*',
        ...extraHeaders,
      },
    });
    clearTimeout(timer);

    res.statusCode = upstreamResp.status;
    res.setHeader('Access-Control-Allow-Origin', '*');
    const ct = upstreamResp.headers.get('content-type');
    if (ct) {
      res.setHeader('Content-Type', ct);
    }
    if (upstreamResp.ok) {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    }
    if (method === 'HEAD') {
      const cl = upstreamResp.headers.get('content-length');
      if (cl) {
        res.setHeader('Content-Length', cl);
      }
      res.end();
      return;
    }
    const buf = Buffer.from(await upstreamResp.arrayBuffer());
    res.end(buf);
  } catch (err) {
    res.statusCode = 502;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: `Upstream proxy failed: ${String(err)}` }));
  }
}

function tryLocalQaBackendFirst(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  targetPathAndSearch: string,
  bodyBuf: Buffer | null,
  onRemoteFallback: () => void
) {
  const cleanHeaders: Record<string, string> = {
    host: `127.0.0.1:${LOCAL_QA_PORT}`,
    accept: String(req.headers['accept'] || 'text/event-stream, application/json'),
  };
  if (req.headers['content-type']) {
    cleanHeaders['content-type'] = String(req.headers['content-type']);
  }
  if (bodyBuf) {
    cleanHeaders['content-length'] = String(bodyBuf.length);
  }

  const localReq = http.request(
    {
      hostname: '127.0.0.1',
      port: LOCAL_QA_PORT,
      path: targetPathAndSearch,
      method: req.method || 'GET',
      headers: cleanHeaders,
      timeout: 1200,
    },
    (localRes) => {
      if ((localRes.statusCode || 500) >= 500) {
        localRes.resume();
        onRemoteFallback();
        return;
      }
      res.statusCode = localRes.statusCode || 200;
      for (const [k, v] of Object.entries(localRes.headers)) {
        if (v !== undefined) {
          res.setHeader(k, v as string | string[]);
        }
      }
      localRes.pipe(res);
    }
  );

  localReq.on('error', () => onRemoteFallback());
  localReq.on('timeout', () => {
    localReq.destroy();
    onRemoteFallback();
  });

  if (bodyBuf && bodyBuf.length > 0) {
    localReq.write(bodyBuf);
  }
  localReq.end();
}

async function pipeRemoteQaRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  targetPathAndSearch: string,
  rawBody: Buffer | null
) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 95000);
    const upstreamResp = await fetch(
      `${DEFAULT_HF_QA_ORIGIN.replace(/\/+$/, '')}${targetPathAndSearch}`,
      {
        method: req.method || 'GET',
        headers: {
          ...(req.headers['content-type']
            ? { 'Content-Type': String(req.headers['content-type']) }
            : {}),
          Accept: String(req.headers['accept'] || 'text/event-stream, application/json'),
        },
        body: rawBody ? new Uint8Array(rawBody) : undefined,
        redirect: 'follow',
        signal: controller.signal,
      }
    );
    clearTimeout(timer);

    res.statusCode = upstreamResp.status;
    res.setHeader('Access-Control-Allow-Origin', '*');
    const ct = upstreamResp.headers.get('content-type') || 'application/json; charset=utf-8';
    res.setHeader('Content-Type', ct);
    if (ct.includes('text/event-stream')) {
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
    }

    if (upstreamResp.body) {
      const reader = upstreamResp.body.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          res.write(Buffer.from(value));
        }
      }
      res.end();
      return;
    }

    res.end(Buffer.from(await upstreamResp.arrayBuffer()));
  } catch (err) {
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(
      JSON.stringify({
        error: 'Buddhist Q&A Space unreachable',
        detail: String(err),
      })
    );
  }
}

function proxyToPythonTtsBackend(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  bodyBuf: Buffer | null,
  onFallback: () => void,
  retryCount = 0
) {
  ensurePythonTtsServerRunning();
  const cleanHeaders: Record<string, string> = {
    host: `127.0.0.1:${PYTHON_TTS_PORT}`,
    accept: String(req.headers['accept'] || 'application/json'),
  };
  if (req.headers['content-type']) {
    cleanHeaders['content-type'] = String(req.headers['content-type']);
  }
  if (bodyBuf) {
    cleanHeaders['content-length'] = String(bodyBuf.length);
  }

  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port: PYTHON_TTS_PORT,
      path: req.url || '/',
      method: req.method || 'GET',
      headers: cleanHeaders,
      timeout: 30000,
    },
    (proxyRes) => {
      if ((proxyRes.statusCode || 500) >= 500) {
        proxyRes.resume();
        if (retryCount < 6) {
          setTimeout(() => {
            proxyToPythonTtsBackend(req, res, bodyBuf, onFallback, retryCount + 1);
          }, 500);
          return;
        }
        onFallback();
        return;
      }
      res.statusCode = proxyRes.statusCode || 200;
      for (const [k, v] of Object.entries(proxyRes.headers)) {
        if (v !== undefined) {
          res.setHeader(k, v as string | string[]);
        }
      }
      proxyRes.pipe(res);
    }
  );

  proxyReq.on('error', () => {
    ensurePythonTtsServerRunning();
    if (retryCount < 24) {
      setTimeout(() => {
        proxyToPythonTtsBackend(req, res, bodyBuf, onFallback, retryCount + 1);
      }, 500);
      return;
    }
    onFallback();
  });
  proxyReq.on('timeout', () => {
    proxyReq.destroy();
    onFallback();
  });

  if (bodyBuf && bodyBuf.length > 0) {
    proxyReq.write(bodyBuf);
  }
  proxyReq.end();
}

function getLocalTranslationDirs(): string[] {
  const dirs: string[] = [];
  const envDir = process.env.SARVA_TRANSLATIONS_DIR?.trim();
  if (envDir) {
    dirs.push(envDir);
  }
  dirs.push(
    path.join(process.cwd(), 'build', 'translations'),
    path.join(process.cwd(), '.cache', 'translations'),
    path.join(os.homedir(), '.cache', 'sarva-translations'),
    path.join(os.homedir(), '.cache', 'sarva-canon', 'translations'),
    path.join(process.cwd(), 'public', 'translations')
  );
  return dirs;
}

function sanitizeRelativeAssetPath(rawRel: string): string | null {
  if (!rawRel || rawRel.startsWith('/') || rawRel.includes('\\') || /[\x00-\x1f\x7f]/.test(rawRel)) {
    return null;
  }
  const rawParts = rawRel.split('/');
  if (rawParts.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawRel);
  } catch {
    return null;
  }
  if (
    !decoded ||
    decoded.startsWith('/') ||
    decoded.includes('\\') ||
    decoded.includes('%') ||
    /[\x00-\x1f?#\x7f]/.test(decoded)
  ) {
    return null;
  }
  const segments = decoded.split('/');
  if (segments.length === 0 || segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return null;
  }
  return segments.join('/');
}

function resolveLocalTranslationFile(safeRel: string): string | null {
  for (const baseDir of getLocalTranslationDirs()) {
    if (!fs.existsSync(baseDir)) continue;
    try {
      const resolvedBase = path.resolve(baseDir);
      const candidate = path.resolve(resolvedBase, safeRel);
      if (!candidate.startsWith(resolvedBase + path.sep)) continue;
      if (!fs.existsSync(candidate)) continue;
      if (!fs.statSync(candidate).isFile()) continue;
      const realBase = fs.realpathSync(resolvedBase);
      const realCandidate = fs.realpathSync(candidate);
      if (!realCandidate.startsWith(realBase + path.sep)) continue;
      return realCandidate;
    } catch {
      continue;
    }
  }
  return null;
}

function serveTranslationsAsset(
  rawRel: string,
  search: string,
  req: http.IncomingMessage,
  res: http.ServerResponse
) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range, Accept');
    res.end();
    return;
  }
  if (method !== 'GET' && method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Allow', 'GET, HEAD, OPTIONS');
    res.end(JSON.stringify({ error: `Method not allowed: ${method}` }));
    return;
  }

  const safeRel = sanitizeRelativeAssetPath(rawRel);
  if (!safeRel) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(JSON.stringify({ error: 'Invalid translations asset path' }));
    return;
  }

  const chosen = resolveLocalTranslationFile(safeRel);
  if (chosen) {
    const buf = fs.readFileSync(chosen);
    res.statusCode = 200;
    res.setHeader(
      'Content-Type',
      chosen.endsWith('.gz') ? 'application/gzip' : 'application/json; charset=utf-8'
    );
    res.setHeader('Content-Length', String(buf.length));
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(method === 'HEAD' ? undefined : buf);
    return;
  }

  const encodedRel = safeRel.split('/').map(encodeURIComponent).join('/');
  void pipeRemoteUrlToResponse(
    `${HF_UPSTREAM_BASE}/translations/${encodedRel}${search}`,
    res,
    undefined,
    method
  );
}

function attachApiMiddleware(middlewares: {
  use: (
    fn: (
      req: http.IncomingMessage,
      res: http.ServerResponse,
      next: (err?: unknown) => void
    ) => void
  ) => void;
}) {
  ensurePythonTtsServerRunning();
  const watchdog = setInterval(ensurePythonTtsServerRunning, 5000);
  watchdog.unref?.();

  middlewares.use((req, res, next) => {
    const rawUrl = req.url || '';
    const qIdx = rawUrl.indexOf('?');
    const pathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
    const search = qIdx === -1 ? '' : rawUrl.slice(qIdx);
    const searchParams = new URLSearchParams(search);

    // 0. /qa-api/* MITRA-Qwen3.5 Buddhist Sutra Q&A Streaming Gateway
    if (pathname.startsWith('/qa-api/')) {
      const stripped = pathname.slice('/qa-api'.length) || '/';
      const targetPathAndSearch = `${stripped}${search}`;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(Buffer.from(c)));
        req.on('end', () => {
          const buf = Buffer.concat(chunks);
          tryLocalQaBackendFirst(req, res, targetPathAndSearch, buf, () => {
            void pipeRemoteQaRequest(req, res, targetPathAndSearch, buf);
          });
        });
        return;
      }
      tryLocalQaBackendFirst(req, res, targetPathAndSearch, null, () => {
        void pipeRemoteQaRequest(req, res, targetPathAndSearch, null);
      });
      return;
    }

    // 1. /hf-cdn/* dev/preview proxy (local build/public first, then HF Hub CDN)
    if (pathname.startsWith('/hf-cdn/')) {
      const rel = pathname.slice('/hf-cdn/'.length);
      if (rel.startsWith('translations/')) {
        serveTranslationsAsset(rel.slice('translations/'.length), search, req, res);
        return;
      }
      const localBuildCanon = rel.startsWith('canon/')
        ? path.join(process.cwd(), 'build', rel)
        : '';
      const localPublic = path.join(process.cwd(), 'public', rel);
      const chosenLocal =
        localBuildCanon && fs.existsSync(localBuildCanon)
          ? localBuildCanon
          : fs.existsSync(localPublic)
          ? localPublic
          : '';
      if (chosenLocal && fs.statSync(chosenLocal).isFile()) {
        res.statusCode = 200;
        res.setHeader(
          'Content-Type',
          chosenLocal.endsWith('.gz') ? 'application/gzip' : 'application/json; charset=utf-8'
        );
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.end(fs.readFileSync(chosenLocal));
        return;
      }
      void pipeRemoteUrlToResponse(`${HF_UPSTREAM_BASE}/${rel}${search}`, res);
      return;
    }

    // 2. /canon/* dev/preview proxy (serves local build/canon or proxies HF Hub canon/)
    if (pathname.startsWith('/canon/')) {
      const rel = pathname.slice('/canon/'.length);
      const localBuild = path.join(process.cwd(), 'build', 'canon', rel);
      const localPublic = path.join(process.cwd(), 'public', 'canon', rel);
      const chosen = fs.existsSync(localBuild)
        ? localBuild
        : fs.existsSync(localPublic)
        ? localPublic
        : '';
      if (chosen && fs.statSync(chosen).isFile()) {
        res.statusCode = 200;
        res.setHeader(
          'Content-Type',
          chosen.endsWith('.gz') ? 'application/gzip' : 'application/json; charset=utf-8'
        );
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.end(fs.readFileSync(chosen));
        return;
      }
      void pipeRemoteUrlToResponse(`${HF_UPSTREAM_BASE}/canon/${rel}${search}`, res);
      return;
    }

    // 2b. /translations/* dev/preview proxy (local .cache/staging first, then HF Hub translations/)
    if (pathname.startsWith('/translations/')) {
      serveTranslationsAsset(pathname.slice('/translations/'.length), search, req, res);
      return;
    }

    // 3. /source-proxy/* allowlisted external database CORS & HTTP->HTTPS gateway
    if (pathname.startsWith('/source-proxy/')) {
      const targetParam = searchParams.get('url');
      let targetUrlStr = targetParam || '';
      if (!targetUrlStr) {
        const rest = pathname.slice('/source-proxy/'.length);
        const matchProto = rest.match(/^(https?)\/(.+)$/i);
        if (matchProto) {
          targetUrlStr = `${matchProto[1].toLowerCase()}://${matchProto[2]}${search}`;
        }
      }
      try {
        const targetParsed = new URL(targetUrlStr);
        if (!ALLOWED_SOURCE_PROXY_HOSTS.has(targetParsed.hostname.toLowerCase())) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: `Host not in allowlist: ${targetParsed.hostname}` }));
          return;
        }
        void pipeRemoteUrlToResponse(targetParsed.toString(), res);
      } catch {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Invalid target URL for /source-proxy' }));
      }
      return;
    }

    if (pathname === '/api/health') {
      proxyToPythonTtsBackend(req, res, null, () => {
        const payload = JSON.stringify({
          status: 'starting',
          engine: 'ninada-vits-sanskrit-48khz',
          sampleRate: TARGET_SAMPLE_RATE,
          spriteReady: true,
          spriteCount: 612,
          modelsLoaded: [
            'sa_studio_male',
            'sa_studio_female',
            'sa_mobile_male',
            'sa_mms_16k',
          ],
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(payload);
      });
      return;
    }

    if (pathname.startsWith('/api/tts/cache/')) {
      proxyToPythonTtsBackend(req, res, null, () => {
        res.statusCode = 404;
        res.end('Not found');
      });
      return;
    }

    if (pathname === '/audio/siddham_sprite_manifest.json') {
      const localManifest = path.join(
        process.cwd(),
        'public',
        'audio',
        'siddham_sprite_manifest.json'
      );
      if (fs.existsSync(localManifest)) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(fs.readFileSync(localManifest));
        return;
      }
      res.statusCode = 404;
      res.end('Not found');
      return;
    }

    if (pathname.startsWith('/api/corpus/')) {
      const shardName = path.basename(pathname.slice('/api/corpus/'.length));
      const localShard = path.join(process.cwd(), 'public', 'corpus', shardName);
      if (fs.existsSync(localShard)) {
        res.statusCode = 200;
        res.setHeader(
          'Content-Type',
          shardName.endsWith('.gz') ? 'application/gzip' : 'application/json; charset=utf-8'
        );
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.end(fs.readFileSync(localShard));
        return;
      }
      res.statusCode = 404;
      res.end('Not found');
      return;
    }

    if (pathname === '/api/search') {
      proxyToPythonTtsBackend(req, res, null, () => {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(
          JSON.stringify({
            query: searchParams.get('q') || '',
            totalMatched: 0,
            matchedEntryIds: [],
            results: [],
            engine: 'sarva-dharani-cloud-search-v2',
          })
        );
      });
      return;
    }

    if (pathname.startsWith('/api/syllable/')) {
      proxyToPythonTtsBackend(req, res, null, () => {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Neural VITS backend warming up' }));
      });
      return;
    }

    if (pathname === '/api/tts') {
      if (req.method === 'POST') {
        const bodyChunks: Buffer[] = [];
        req.on('data', (c) => bodyChunks.push(Buffer.from(c)));
        req.on('end', () => {
          const rawBody = Buffer.concat(bodyChunks);
          proxyToPythonTtsBackend(req, res, rawBody, () => {
            res.statusCode = 503;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: 'Neural VITS backend warming up' }));
          });
        });
        return;
      }

      proxyToPythonTtsBackend(req, res, null, () => {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Neural VITS backend warming up' }));
      });
      return;
    }

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    const chunks: Buffer[] = [];

    res.write = function (chunk: unknown, ...args: unknown[]) {
      if (res.headersSent) {
        return (origWrite as (...a: unknown[]) => boolean)(chunk, ...args);
      }
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      return true;
    } as typeof res.write;

    res.end = function (chunk?: unknown, ...args: unknown[]) {
      if (res.headersSent) {
        return (origEnd as (...a: unknown[]) => unknown)(chunk, ...args);
      }
      if (chunk && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      let fullBuf = Buffer.concat(chunks);
      const contentType = String(res.getHeader('Content-Type') || '');

      if (contentType.includes('javascript') && fullBuf.length > 30_000) {
        const str = fullBuf.toString('utf8');
        const idx = str.lastIndexOf('//# sourceMappingURL=data:');
        if (idx !== -1) {
          fullBuf = Buffer.from(str.slice(0, idx), 'utf8');
        }
      }

      const acceptEncoding = String(req.headers['accept-encoding'] || '');
      const existingEncoding = res.getHeader('Content-Encoding');
      if (
        !existingEncoding &&
        acceptEncoding.includes('gzip') &&
        fullBuf.length > 8_192 &&
        (contentType.includes('javascript') ||
          contentType.includes('text/html') ||
          contentType.includes('text/css') ||
          contentType.includes('application/json'))
      ) {
        const gz = zlib.gzipSync(fullBuf);
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(gz.length));
        return origEnd(gz);
      }

      if (chunks.length > 0) {
        res.setHeader('Content-Length', String(fullBuf.length));
        return origEnd(fullBuf);
      }
      return (origEnd as (...a: unknown[]) => unknown)(chunk, ...args);
    } as typeof res.end;

    next();
  });
}

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'sanskrit-48khz-vits-api-and-gzip',
      configureServer(server) {
        attachApiMiddleware(server.middlewares);
      },
      configurePreviewServer(server) {
        attachApiMiddleware(server.middlewares);
      },
      closeBundle() {
        const distCorpusDir = path.join(process.cwd(), 'dist', 'corpus');
        const pruneJsonMinBytes = 512 * 1024;
        if (fs.existsSync(distCorpusDir)) {
          for (const entry of fs.readdirSync(distCorpusDir)) {
            if (!entry.endsWith('.json')) continue;
            const fullPath = path.join(distCorpusDir, entry);
            const gzTwin = `${fullPath}.gz`;
            try {
              const stat = fs.statSync(fullPath);
              if (stat.size > pruneJsonMinBytes && fs.existsSync(gzTwin)) {
                fs.unlinkSync(fullPath);
                console.log(
                  `[cloudflare-pages] Pruned redundant uncompressed shard dist/corpus/${entry} (${(stat.size / 1024 / 1024).toFixed(1)} MiB); keeping ${entry}.gz + HF CDN fallback.`
                );
              }
            } catch {
              // ignore stat/unlink error
            }
          }
        }

        const distDir = path.join(process.cwd(), 'dist');
        if (fs.existsSync(distDir)) {
          const headersContent = [
            '/',
            '  Cache-Control: public, max-age=0, must-revalidate',
            '  X-Content-Type-Options: nosniff',
            '  Link: </fonts/NotoSansSiddham-Regular.woff2>; rel=preload; as=font; crossorigin',
            '/*.html',
            '  Cache-Control: public, max-age=0, must-revalidate',
            '  X-Content-Type-Options: nosniff',
            '  Link: </fonts/NotoSansSiddham-Regular.woff2>; rel=preload; as=font; crossorigin',
            '/sanskrit_phonetic_engine.html',
            '  Cache-Control: public, max-age=3600, stale-while-revalidate=86400',
            '  X-Content-Type-Options: nosniff',
            '/sw.js',
            '  Cache-Control: no-cache, max-age=0, must-revalidate',
            '  X-Content-Type-Options: nosniff',
            '/assets/*',
            '  Cache-Control: public, max-age=31536000, immutable',
            '  X-Content-Type-Options: nosniff',
            '  Timing-Allow-Origin: *',
            '/fonts/*',
            '  Cache-Control: public, max-age=31536000, immutable',
            '  Access-Control-Allow-Origin: *',
            '  Timing-Allow-Origin: *',
            '/corpus/*.gz',
            '  Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '  Access-Control-Allow-Origin: *',
            '  X-Content-Type-Options: nosniff',
            '  Timing-Allow-Origin: *',
            '/corpus/*.json',
            '  Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '  Access-Control-Allow-Origin: *',
            '  X-Content-Type-Options: nosniff',
            '  Timing-Allow-Origin: *',
            '/data/*',
            '  Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '  Access-Control-Allow-Origin: *',
            '  X-Content-Type-Options: nosniff',
            '  Timing-Allow-Origin: *',
            '',
          ].join('\n');
          fs.writeFileSync(path.join(distDir, '_headers'), headersContent, 'utf8');
        }
      },
    },
  ],
  base: '/',
  publicDir: 'public',
  css: {
    devSourcemap: false,
  },
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normId = id.replace(/\\/g, '/');

          // Split third-party libraries cleanly so dynamic-only libs (lamejs, opencc-js)
          // are NEVER merged into the eager vendor chunk loaded on initial page paint.
          if (normId.includes('/node_modules/')) {
            if (normId.includes('/@breezystack/lamejs/')) {
              return 'vendor-lamejs';
            }
            if (normId.includes('/opencc-js/')) {
              return 'vendor-opencc';
            }
            if (
              normId.includes('/react/') ||
              normId.includes('/react-dom/') ||
              normId.includes('/scheduler/')
            ) {
              return 'vendor-react';
            }
            if (normId.includes('/lucide-react/')) {
              return 'vendor-icons';
            }
            return undefined;
          }

          // Keep shared runtime/core utilities cleanly separated from multi-MiB corpus-* chunks
          // so Rollup NEVER hoists helpers (e.g. fieldProvenance, transliterator) into corpus-*
          // and forces multi-MiB eager modulepreloads in dist/index.html!
          if (normId.includes('/src/data/generated/sanskritCoreLexicon')) {
            return 'lexicon-core';
          }
          if (normId.includes('/src/core/search/generated/cjkPhoneticFold')) {
            return 'cjk-phonetic-fold';
          }
          if (normId.includes('/src/core/sanskrit/')) {
            return 'core-sanskrit';
          }
          if (normId.includes('/src/data/firstScreenCorpus')) {
            return 'first-screen-corpus';
          }
          if (normId.includes('/src/core/links/meritWikiLinkEngine')) {
            return 'merit-wikilinks';
          }
          if (
            normId.includes('/src/services/corpus/') ||
            normId.includes('/src/core/provenance/') ||
            normId.includes('/src/core/databases/') ||
            normId.includes('/src/core/dom/') ||
            normId.includes('/src/core/sources/') ||
            normId.includes('/src/core/links/') ||
            normId.includes('/src/core/catalog/') ||
            normId.includes('/src/core/search/') ||
            normId.includes('/src/core/translations/languageMeta')
          ) {
            return 'core-runtime';
          }

          // Strict path matching for generated static corpus datasets only
          if (normId.includes('/src/data/generated/tier1Databases')) {
            return 'corpus-tier1';
          }
          if (normId.includes('/src/data/generated/tier23Databases')) {
            return 'corpus-tier23';
          }
          if (normId.includes('/src/data/generated/tier4Databases') || normId.includes('/src/data/kosa-corpus/tier4-databases')) {
            return 'corpus-tier4';
          }
          if (normId.includes('/src/data/generated/category5Db') || normId.includes('/src/data/kosa-corpus/category5-deep-expansion')) {
            return 'corpus-cat5';
          }
          if (normId.includes('/src/data/generated/tier5Sanskrit') || normId.includes('/src/data/kosa-corpus/tier5-sanskrit')) {
            return 'corpus-tier5-sanskrit';
          }
          if (normId.includes('/src/data/generated/tier5EastAsia') || normId.includes('/src/data/kosa-corpus/tier5-eastasia')) {
            return 'corpus-tier5-eastasia';
          }
          if (normId.includes('/src/data/generated/tier5Tibetan') || normId.includes('/src/data/kosa-corpus/tier5-tibetan')) {
            return 'corpus-tier5-tibetan';
          }
          if (normId.includes('/src/data/generated/tier5SilkRoadPali') || normId.includes('/src/data/kosa-corpus/tier5-silkroad-pali')) {
            return 'corpus-tier5-silkroad-pali';
          }
          if (normId.includes('/src/data/generated/cbetaAuthRecords') || normId.includes('/src/data/kosa-generated/cbetaAuthRecords')) {
            return 'corpus-cbeta';
          }
          if (normId.includes('/src/data/generated/gretilAllMantras') || normId.includes('/src/data/generated/gretilAuthRecords') || normId.includes('/src/data/kosa-generated/gretil')) {
            return 'corpus-gretil';
          }
          if (normId.includes('/src/data/kosa-generated/taishoMikkyoIndex')) {
            return 'corpus-taisho';
          }
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
    sourcemapIgnoreList: () => true,
    watch: {
      ignored: [
        '**/.gemini/**',
        '**/.agents/**',
        '**/.cache/**',
        '**/build/**',
        '**/data/**',
        '**/dist/**',
        '**/models/**',
        '**/hf-buddhist-qa-space/**',
      ],
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
  },
});
