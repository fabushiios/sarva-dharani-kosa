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
  'images.lib.cam.ac.uk',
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
  'kotenseki.nijl.ac.jp',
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

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_DEV_PROXY_REDIRECTS = 5;

function validateDevSourceProxyUrl(
  rawUrl: string,
  allowedHosts: Set<string>
): { ok: true; url: URL } | { ok: false; status: number; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, status: 400, error: 'Invalid target URL' };
  }
  const isHttpProto = parsed.protocol === 'http:' || parsed.protocol === 'https:';
  if (!isHttpProto) {
    return { ok: false, status: 400, error: 'Unsupported protocol' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, status: 400, error: 'Credentials not permitted' };
  }
  const host = parsed.hostname.toLowerCase();
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':') || host.startsWith('[')) {
    return { ok: false, status: 403, error: 'Direct IP addresses are not allowed' };
  }
  const isStdPort =
    !parsed.port ||
    (parsed.protocol === 'http:' && parsed.port === '80') ||
    (parsed.protocol === 'https:' && parsed.port === '443');
  if (!isStdPort) {
    return { ok: false, status: 403, error: 'Non-standard ports are not allowed' };
  }
  if (!allowedHosts.has(host)) {
    return { ok: false, status: 403, error: `Host not allowed: ${host}` };
  }
  return { ok: true, url: parsed };
}

async function pipeRemoteUrlToResponse(
  upstreamUrl: string,
  res: http.ServerResponse,
  extraResponseHeaders?: Record<string, string>,
  method: 'GET' | 'HEAD' = 'GET',
  allowedRedirectHosts?: Set<string>
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    let currentUrl = upstreamUrl;
    let upstreamResp: Response | null = null;

    if (allowedRedirectHosts) {
      for (let hop = 0; hop <= MAX_DEV_PROXY_REDIRECTS; hop++) {
        upstreamResp = await fetch(currentUrl, {
          method,
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            Accept: 'text/html,application/xhtml+xml,application/xml,application/json,text/plain,*/*',
          },
        });
        if (!REDIRECT_STATUSES.has(upstreamResp.status)) {
          break;
        }
        const location = upstreamResp.headers.get('location');
        if (!location) {
          break;
        }
        await upstreamResp.body?.cancel?.().catch(() => {});
        if (hop === MAX_DEV_PROXY_REDIRECTS) {
          res.statusCode = 502;
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'Too many upstream redirects' }));
          return;
        }
        let nextResolved: string;
        try {
          nextResolved = new URL(location, currentUrl).toString();
        } catch {
          res.statusCode = 502;
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'Invalid upstream redirect location' }));
          return;
        }
        const hopCheck = validateDevSourceProxyUrl(nextResolved, allowedRedirectHosts);
        if (!hopCheck.ok) {
          res.statusCode = hopCheck.status;
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: `Redirect target blocked: ${hopCheck.error}` }));
          return;
        }
        currentUrl = hopCheck.url.toString();
      }
    } else {
      upstreamResp = await fetch(currentUrl, {
        method,
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml,application/json,text/plain,*/*',
        },
      });
    }

    if (!upstreamResp) {
      throw new Error('No upstream response');
    }

    res.statusCode = upstreamResp.status;
    res.setHeader('Access-Control-Allow-Origin', '*');
    const ct = upstreamResp.headers.get('content-type');
    if (ct) {
      res.setHeader('Content-Type', ct);
    }
    if (extraResponseHeaders) {
      for (const [hdrKey, hdrVal] of Object.entries(extraResponseHeaders)) {
        res.setHeader(hdrKey, hdrVal);
      }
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
  } catch {
    res.statusCode = 502;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Upstream proxy failed' }));
  } finally {
    clearTimeout(timer);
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

function isPathInsideRoot(rootDir: string, candidatePath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  return (
    resolvedCandidate === resolvedRoot ||
    resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)
  );
}

function attachApiMiddleware(
  middlewares: {
    use: (
      fn: (
        req: http.IncomingMessage,
        res: http.ServerResponse,
        next: (err?: unknown) => void
      ) => void
    ) => void;
  },
  options: { spawnPythonTts: boolean } = { spawnPythonTts: true }
) {
  if (options.spawnPythonTts) {
    ensurePythonTtsServerRunning();
    const watchdog = setInterval(ensurePythonTtsServerRunning, 5000);
    watchdog.unref?.();
  }

  middlewares.use((req, res, next) => {
    const rawUrl = req.url || '';
    const qIdx = rawUrl.indexOf('?');
    const pathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
    const search = qIdx === -1 ? '' : rawUrl.slice(qIdx);
    const searchParams = new URLSearchParams(search);

    // 0a. Static Cloudflare Pages assets mirror for local dev/preview:
    //     /ort-static/*, /models-static/*, /corpus/canon-catalog.json.gz
    if (pathname.startsWith('/ort-static/')) {
      const file = pathname.slice('/ort-static/'.length);
      const allowedOrt = new Set([
        'ort.min.js',
        'ort-wasm-simd-threaded.mjs',
        'ort-wasm-simd-threaded.wasm',
        'ort-wasm-simd-threaded.jsep.mjs',
        'ort-wasm-simd-threaded.jsep.wasm',
      ]);
      if (allowedOrt.has(file)) {
        const localOrt = path.join(process.cwd(), 'node_modules', 'onnxruntime-web', 'dist', file);
        if (fs.existsSync(localOrt)) {
          const buf = fs.readFileSync(localOrt);
          res.statusCode = 200;
          res.setHeader(
            'Content-Type',
            file.endsWith('.wasm') ? 'application/wasm' : 'application/javascript; charset=utf-8'
          );
          res.setHeader('Content-Length', String(buf.length));
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          res.end(req.method === 'HEAD' ? undefined : buf);
          return;
        }
      }
    }

    if (pathname.startsWith('/models-static/')) {
      const rel = pathname.slice('/models-static/'.length);
      const allowedModels = new Set([
        'vocabs.json',
        'onnx_mobile/sa.onnx',
        'onnx_mobile/sa_female.onnx',
      ]);
      if (allowedModels.has(rel)) {
        const localModel = path.join(process.cwd(), 'models', 'ninada', ...rel.split('/'));
        if (fs.existsSync(localModel)) {
          const buf = fs.readFileSync(localModel);
          res.statusCode = 200;
          res.setHeader(
            'Content-Type',
            rel.endsWith('.json') ? 'application/json; charset=utf-8' : 'application/octet-stream'
          );
          res.setHeader('Content-Length', String(buf.length));
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          res.end(req.method === 'HEAD' ? undefined : buf);
          return;
        }
      }
    }

    if (pathname === '/corpus/canon-catalog.json.gz') {
      const candidates = [
        path.join(process.cwd(), 'data', 'seo-canon-catalog.json.gz'),
        path.join(process.cwd(), 'public', 'seo', 'canon-catalog.json.gz'),
      ];
      const found = candidates.find((p) => fs.existsSync(p));
      if (found) {
        const buf = fs.readFileSync(found);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/gzip');
        res.setHeader('Content-Length', String(buf.length));
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
        res.end(req.method === 'HEAD' ? undefined : buf);
        return;
      }
    }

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

    // 0b. /ort-cdn/* dev/preview proxy for onnxruntime-web JS/WASM assets (matches Cloudflare Pages Function)
    if (pathname.startsWith('/ort-cdn/')) {
      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.statusCode = 405;
        res.setHeader('Allow', 'GET, HEAD');
        res.end('Method Not Allowed');
        return;
      }
      const rawFile = pathname.slice('/ort-cdn/'.length);
      if (
        !rawFile ||
        rawFile.includes('/') ||
        rawFile.includes('\\') ||
        rawFile.includes('%') ||
        rawFile.includes('..') ||
        !/^[a-zA-Z0-9._-]+\.(?:js|mjs|wasm)$/.test(rawFile)
      ) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Invalid /ort-cdn asset path' }));
        return;
      }
      const contentType = rawFile.endsWith('.wasm')
        ? 'application/wasm'
        : 'application/javascript; charset=utf-8';
      void pipeRemoteUrlToResponse(
        `https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/${rawFile}`,
        res,
        {
          'Content-Type': contentType,
          'X-Content-Type-Options': 'nosniff',
        },
        method === 'HEAD' ? 'HEAD' : 'GET'
      );
      return;
    }

    // 0c. /zh-tts-cdn/* dev/preview proxy for lightweight 18.6MB Chinese VITS ONNX models (matches Cloudflare Pages Function)
    if (pathname.startsWith('/zh-tts-cdn/')) {
      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.statusCode = 405;
        res.setHeader('Allow', 'GET, HEAD');
        res.end('Method Not Allowed');
        return;
      }
      const rawRel = pathname.slice('/zh-tts-cdn/'.length).replace(/^\/+|\/+$/g, '');
      const ZH_VITS_UPSTREAM_MAP: Record<string, string> = {
        'xiao_ya.onnx':
          'https://huggingface.co/csukuangfj2/vits-piper-zh_CN-xiao_ya-medium-int8/resolve/main/zh_CN-xiao_ya-medium.onnx',
        'chaowen.onnx':
          'https://huggingface.co/csukuangfj2/vits-piper-zh_CN-chaowen-medium-int8/resolve/main/zh_CN-chaowen-medium.onnx',
      };
      const upstream = ZH_VITS_UPSTREAM_MAP[rawRel];
      if (!upstream) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Invalid /zh-tts-cdn asset path' }));
        return;
      }
      void pipeRemoteUrlToResponse(
        upstream,
        res,
        {
          'X-Content-Type-Options': 'nosniff',
        },
        method === 'HEAD' ? 'HEAD' : 'GET'
      );
      return;
    }

    // 1. /hf-cdn/* dev/preview proxy (local build/public first, then HF Hub CDN)
    if (pathname.startsWith('/hf-cdn/')) {
      const rel = pathname.slice('/hf-cdn/'.length);
      if (rel.startsWith('translations/')) {
        serveTranslationsAsset(rel.slice('translations/'.length), search, req, res);
        return;
      }
      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.statusCode = 405;
        res.setHeader('Allow', 'GET, HEAD');
        res.end('Method Not Allowed');
        return;
      }
      const safeRel = sanitizeRelativeAssetPath(rel);
      if (!safeRel) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Invalid /hf-cdn asset path' }));
        return;
      }
      const buildRoot = path.join(process.cwd(), 'build');
      const publicRoot = path.join(process.cwd(), 'public');
      const localBuildCanon = safeRel.startsWith('canon/')
        ? path.resolve(buildRoot, safeRel)
        : '';
      const localPublic = path.resolve(publicRoot, safeRel);
      const chosenLocal =
        localBuildCanon &&
        isPathInsideRoot(buildRoot, localBuildCanon) &&
        fs.existsSync(localBuildCanon)
          ? localBuildCanon
          : isPathInsideRoot(publicRoot, localPublic) && fs.existsSync(localPublic)
          ? localPublic
          : '';
      if (chosenLocal && fs.statSync(chosenLocal).isFile()) {
        const buf = fs.readFileSync(chosenLocal);
        res.statusCode = 200;
        res.setHeader(
          'Content-Type',
          chosenLocal.endsWith('.gz') ? 'application/gzip' : 'application/json; charset=utf-8'
        );
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Length', String(buf.length));
        res.end(method === 'HEAD' ? undefined : buf);
        return;
      }
      const encodedRel = safeRel
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      void pipeRemoteUrlToResponse(
        `${HF_UPSTREAM_BASE}/${encodedRel}${search}`,
        res,
        undefined,
        method === 'HEAD' ? 'HEAD' : 'GET'
      );
      return;
    }

    // 2. /canon/* dev/preview proxy (serves local build/canon or proxies HF Hub canon/)
    if (pathname.startsWith('/canon/')) {
      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.statusCode = 405;
        res.setHeader('Allow', 'GET, HEAD');
        res.end('Method Not Allowed');
        return;
      }
      const safeRel = sanitizeRelativeAssetPath(pathname.slice('/canon/'.length));
      if (!safeRel) {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Invalid /canon asset path' }));
        return;
      }
      const buildCanonRoot = path.join(process.cwd(), 'build', 'canon');
      const publicCanonRoot = path.join(process.cwd(), 'public', 'canon');
      const localBuild = path.resolve(buildCanonRoot, safeRel);
      const localPublic = path.resolve(publicCanonRoot, safeRel);
      const chosen =
        isPathInsideRoot(buildCanonRoot, localBuild) && fs.existsSync(localBuild)
          ? localBuild
          : isPathInsideRoot(publicCanonRoot, localPublic) && fs.existsSync(localPublic)
          ? localPublic
          : '';
      if (chosen && fs.statSync(chosen).isFile()) {
        const buf = fs.readFileSync(chosen);
        res.statusCode = 200;
        res.setHeader(
          'Content-Type',
          chosen.endsWith('.gz') ? 'application/gzip' : 'application/json; charset=utf-8'
        );
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Length', String(buf.length));
        res.end(method === 'HEAD' ? undefined : buf);
        return;
      }
      const encodedRel = safeRel
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      void pipeRemoteUrlToResponse(
        `${HF_UPSTREAM_BASE}/canon/${encodedRel}${search}`,
        res,
        undefined,
        method === 'HEAD' ? 'HEAD' : 'GET'
      );
      return;
    }

    // 2b. /translations/* dev/preview proxy (local .cache/staging first, then HF Hub translations/)
    if (pathname.startsWith('/translations/')) {
      serveTranslationsAsset(pathname.slice('/translations/'.length), search, req, res);
      return;
    }

    // 3. /source-proxy/* allowlisted external database CORS & HTTP->HTTPS gateway
    if (pathname.startsWith('/source-proxy/')) {
      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.statusCode = 405;
        res.setHeader('Allow', 'GET, HEAD');
        res.end('Method Not Allowed');
        return;
      }
      const targetParam = searchParams.get('url');
      let targetUrlStr = targetParam || '';
      if (!targetUrlStr) {
        const rest = pathname.slice('/source-proxy/'.length);
        const matchProto = rest.match(/^(https?)\/(.+)$/i);
        if (matchProto) {
          targetUrlStr = `${matchProto[1].toLowerCase()}://${matchProto[2]}${search}`;
        }
      }
      const initialCheck = validateDevSourceProxyUrl(targetUrlStr, ALLOWED_SOURCE_PROXY_HOSTS);
      if (!initialCheck.ok) {
        res.statusCode = initialCheck.status;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: initialCheck.error }));
        return;
      }
      void pipeRemoteUrlToResponse(
        initialCheck.url.toString(),
        res,
        {
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Content-Type-Options': 'nosniff',
        },
        method === 'HEAD' ? 'HEAD' : 'GET',
        ALLOWED_SOURCE_PROXY_HOSTS
      );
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
        res.setHeader('Vary', 'Accept-Encoding');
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
      name: 'sarva-cf-web-analytics',
      transformIndexHtml(html: string): string {
        if (process.env.VITEST) return html;
        const token = String(
          process.env.VITE_CF_WEB_ANALYTICS_TOKEN || process.env.CF_WEB_ANALYTICS_TOKEN || ''
        ).trim();
        if (!/^[a-zA-Z0-9_-]{16,64}$/.test(token)) return html;
        if (/cloudflareinsights\.com\/beacon\.min\.js/i.test(html)) return html;
        const snippet = `<script defer type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='${JSON.stringify({ token })}'></script>`;
        return /<\/body>/i.test(html)
          ? html.replace(/<\/body>/i, `    ${snippet}\n  </body>`)
          : `${html}\n${snippet}`;
      },
    },
    {
      name: 'sanskrit-48khz-vits-api-and-gzip',
      configureServer(server) {
        attachApiMiddleware(server.middlewares, {
          spawnPythonTts: process.env.SARVA_SKIP_PYTHON_TTS !== '1',
        });
      },
      configurePreviewServer(server) {
        // Avoid spawning orphaned detached Python TTS daemons during `vite preview` / E2E tests
        // unless explicitly opted in via SARVA_PREVIEW_SPAWN_TTS=1.
        attachApiMiddleware(server.middlewares, {
          spawnPythonTts: process.env.SARVA_PREVIEW_SPAWN_TTS === '1',
        });
      },
      closeBundle() {
        if (process.env.VITEST) return;
        const distDir = path.join(process.cwd(), 'dist');

        // 1. Prune unreferenced non-tier5 build/test-only files from dist/data/ (public/data/ stays intact on disk).
        //    Keep:
        //      - The 11 runtime-fetched tier1/tier23/tier4 JSON files used by universalSourceService.ts
        //      - All tier5/*.json files (includes the 9 runtime-fetched tier5 JSON files + satisfies
        //        tests/e2e/tier5-comprehensive/tier3-cross-feature.mjs:1306-1309; deploy scripts further
        //        filter uploads to the exact 20 runtime files).
        const RUNTIME_NON_TIER5_DATA_KEEP = new Set<string>([
          'tier1/db1_fangshan.json',
          'tier1/db3_dsbc_gretil.json',
          'tier23/db7_cudl_hidas.json',
          'tier23/db8_polyglotta.json',
          'tier23/db10_all_nibs.json',
          'tier23/db11_idp_dunhuang.json',
          'tier23/db12_muktabodha_ochs.json',
          'tier4/db13_jp_mikkyo_siddham.json',
          'tier4/db14_utokyo_skt.json',
          'tier4/db15_shingon_visiblemantra.json',
          'tier4/db16_sanskrit_tantra_ext.json',
        ]);
        const distDataDir = path.join(distDir, 'data');
        if (fs.existsSync(distDataDir)) {
          let prunedDataCount = 0;
          let prunedDataBytes = 0;
          const pruneDataWalk = (dir: string) => {
            for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
              const full = path.join(dir, ent.name);
              if (ent.isDirectory()) {
                pruneDataWalk(full);
                try {
                  if (fs.readdirSync(full).length === 0) {
                    fs.rmdirSync(full);
                  }
                } catch {
                  // ignore rmdir error
                }
              } else if (ent.isFile()) {
                const rel = path.relative(distDataDir, full).replace(/\\/g, '/');
                const keep =
                  RUNTIME_NON_TIER5_DATA_KEEP.has(rel) ||
                  (rel.startsWith('tier5/') && rel.endsWith('.json')) ||
                  (rel.startsWith('baseline/gretil/') && rel.endsWith('.htm'));
                if (!keep) {
                  try {
                    const sz = fs.statSync(full).size;
                    fs.unlinkSync(full);
                    prunedDataCount += 1;
                    prunedDataBytes += sz;
                  } catch {
                    // ignore unlink error
                  }
                }
              }
            }
          };
          try {
            pruneDataWalk(distDataDir);
            if (prunedDataCount > 0) {
              console.log(
                `[bundle-opt] Pruned ${prunedDataCount} unreferenced non-tier5 dist/data/ files (${(prunedDataBytes / 1024 / 1024).toFixed(2)} MiB saved); kept runtime tier1/23/4 + tier5/*.json + baseline/gretil/*.htm.`
              );
            }
          } catch {
            // ignore prune error
          }
        }

        // 2. Prune redundant uncompressed dist/corpus/*.json files whenever a .json.gz twin exists
        //    (keep manifest.json uncompressed for direct inspection & legacy fallback)
        const distCorpusDir = path.join(distDir, 'corpus');
        if (fs.existsSync(distCorpusDir)) {
          let prunedCount = 0;
          let prunedBytes = 0;
          for (const entry of fs.readdirSync(distCorpusDir)) {
            if (!entry.endsWith('.json') || entry === 'manifest.json') continue;
            const fullPath = path.join(distCorpusDir, entry);
            const gzTwin = `${fullPath}.gz`;
            try {
              if (fs.existsSync(gzTwin)) {
                const stat = fs.statSync(fullPath);
                fs.unlinkSync(fullPath);
                prunedCount += 1;
                prunedBytes += stat.size;
              }
            } catch {
              // ignore stat/unlink error
            }
          }
          if (prunedCount > 0) {
            console.log(
              `[bundle-opt] Pruned ${prunedCount} redundant uncompressed dist/corpus/*.json twins (${(prunedBytes / 1024 / 1024).toFixed(1)} MiB saved); keeping .json.gz + manifest.json.`
            );
          }
        }

        // 2b. Bundle static Cloudflare Pages assets for 0-Worker-invocation delivery & Mainland China reliability:
        //     - /ort-static/* (onnxruntime-web 1.20.1 JS/MJS/WASM, max 20.66 MiB < 25 MiB cap)
        //     - /models-static/* (vocabs.json + onnx_mobile/sa.onnx + sa_female.onnx, max 21.69 MiB < 25 MiB cap)
        //     - /corpus/canon-catalog.json.gz (~200 KiB static catalog replacing /hf-cdn/canon/catalog.json.gz)
        if (fs.existsSync(distDir)) {
          const ortSrcDir = path.join(process.cwd(), 'node_modules', 'onnxruntime-web', 'dist');
          const ortFiles = [
            'ort.min.js',
            'ort-wasm-simd-threaded.mjs',
            'ort-wasm-simd-threaded.wasm',
            'ort-wasm-simd-threaded.jsep.mjs',
            'ort-wasm-simd-threaded.jsep.wasm',
          ];
          if (fs.existsSync(ortSrcDir)) {
            const distOrtDir = path.join(distDir, 'ort-static');
            fs.mkdirSync(distOrtDir, { recursive: true });
            let copiedOrt = 0;
            for (const f of ortFiles) {
              const src = path.join(ortSrcDir, f);
              if (fs.existsSync(src)) {
                fs.copyFileSync(src, path.join(distOrtDir, f));
                copiedOrt += 1;
              }
            }
            if (copiedOrt > 0) {
              console.log(
                `[bundle-opt] Bundled ${copiedOrt} static onnxruntime-web@1.20.1 runtime files into dist/ort-static/ (0 Worker invocations).`
              );
            }
          }

          const modelSrcDir = path.join(process.cwd(), 'models', 'ninada');
          const staticModelRels = [
            'vocabs.json',
            'onnx_mobile/sa.onnx',
            'onnx_mobile/sa_female.onnx',
          ];
          if (fs.existsSync(modelSrcDir)) {
            const distModelDir = path.join(distDir, 'models-static');
            let copiedModels = 0;
            for (const rel of staticModelRels) {
              const src = path.join(modelSrcDir, ...rel.split('/'));
              if (fs.existsSync(src)) {
                const dst = path.join(distModelDir, ...rel.split('/'));
                fs.mkdirSync(path.dirname(dst), { recursive: true });
                fs.copyFileSync(src, dst);
                copiedModels += 1;
              }
            }
            if (copiedModels > 0) {
              console.log(
                `[bundle-opt] Bundled ${copiedModels} static Ninada VITS ONNX assets into dist/models-static/ (0 Worker invocations).`
              );
            }
          }

          const canonCatSrc = [
            path.join(process.cwd(), 'data', 'seo-canon-catalog.json.gz'),
            path.join(process.cwd(), 'public', 'seo', 'canon-catalog.json.gz'),
          ].find((p) => fs.existsSync(p));
          if (canonCatSrc) {
            const distCorpusOut = path.join(distDir, 'corpus');
            fs.mkdirSync(distCorpusOut, { recursive: true });
            fs.copyFileSync(canonCatSrc, path.join(distCorpusOut, 'canon-catalog.json.gz'));
            console.log(
              '[bundle-opt] Bundled static dist/corpus/canon-catalog.json.gz (0 Worker invocations).'
            );
          }
        }

        // 3. Emit Cloudflare Pages _headers with HTTP 103 Early Hints + aggressive immutable edge caching + SEO/GEO discovery
        if (fs.existsSync(distDir)) {
          const earlyHintLinks: string[] = [];
          const builtIndexPath = path.join(distDir, 'index.html');
          if (fs.existsSync(builtIndexPath)) {
            const builtHtml = fs.readFileSync(builtIndexPath, 'utf8');
            const cssMatches = Array.from(
              builtHtml.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="(\/assets\/[^"]+\.css)"/g)
            );
            for (const m of cssMatches) {
              earlyHintLinks.push(`  Link: <${m[1]}>; rel=preload; as=style`);
            }
            const entryJsMatches = Array.from(
              builtHtml.matchAll(/<script[^>]+type="module"[^>]+src="(\/assets\/[^"]+\.js)"/g)
            );
            for (const m of entryJsMatches) {
              earlyHintLinks.push(`  Link: <${m[1]}>; rel=preload; as=script; crossorigin`);
            }
            const preloadJsMatches = Array.from(
              builtHtml.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="(\/assets\/[^"]+\.js)"/g)
            );
            for (const m of preloadJsMatches) {
              earlyHintLinks.push(`  Link: <${m[1]}>; rel=preload; as=script; crossorigin`);
            }
          }
          earlyHintLinks.push(
            '  Link: </fonts/NotoSansSiddham-Regular.woff2>; rel=preload; as=font; type=font/woff2; crossorigin'
          );

          const headersContent = [
            '/*',
            '  X-Content-Type-Options: nosniff',
            '  Referrer-Policy: strict-origin-when-cross-origin',
            '/',
            '  Cache-Control: public, max-age=0, must-revalidate',
            '  CDN-Cache-Control: public, max-age=0, must-revalidate',
            '  Access-Control-Allow-Origin: *',
            '  Timing-Allow-Origin: *',
            ...earlyHintLinks,
            '  Link: <https://sarvakosa.com/llms.txt>; rel="alternate"; type="text/markdown", <https://sarvakosa.com/sitemap.xml>; rel="sitemap"; type="application/xml"',
            '/index.html',
            '  Cache-Control: public, max-age=0, must-revalidate',
            '  CDN-Cache-Control: public, max-age=0, must-revalidate',
            '  Access-Control-Allow-Origin: *',
            '  Timing-Allow-Origin: *',
            ...earlyHintLinks,
            '  Link: <https://sarvakosa.com/llms.txt>; rel="alternate"; type="text/markdown", <https://sarvakosa.com/sitemap.xml>; rel="sitemap"; type="application/xml"',
            '/edge-probe.json',
            '  Cache-Control: public, max-age=0, s-maxage=3600',
            '  CDN-Cache-Control: public, max-age=3600',
            '  Access-Control-Allow-Origin: *',
            '  Timing-Allow-Origin: *',
            '/edge-routing.json',
            '  Cache-Control: public, max-age=300, s-maxage=1800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=1800, stale-while-revalidate=86400',
            '  Access-Control-Allow-Origin: *',
            '  Timing-Allow-Origin: *',
            '/sw.js',
            '  ! Cache-Control',
            '  Cache-Control: public, max-age=0, must-revalidate',
            '/assets/*',
            '  Cache-Control: public, max-age=31536000, immutable',
            '  CDN-Cache-Control: public, max-age=31536000, immutable',
            '  Access-Control-Allow-Origin: *',
            '  Timing-Allow-Origin: *',
            '/fonts/*',
            '  Cache-Control: public, max-age=31536000, immutable',
            '  CDN-Cache-Control: public, max-age=31536000, immutable',
            '  Access-Control-Allow-Origin: *',
            '  Timing-Allow-Origin: *',
            '/ort-static/*',
            '  Cache-Control: public, max-age=31536000, immutable',
            '  CDN-Cache-Control: public, max-age=31536000, immutable',
            '  Access-Control-Allow-Origin: *',
            '  Timing-Allow-Origin: *',
            '/models-static/*',
            '  Cache-Control: public, max-age=31536000, immutable',
            '  CDN-Cache-Control: public, max-age=31536000, immutable',
            '  Access-Control-Allow-Origin: *',
            '  Timing-Allow-Origin: *',
            '/audio/*',
            '  Cache-Control: public, max-age=31536000, immutable',
            '  CDN-Cache-Control: public, max-age=31536000, immutable',
            '  Access-Control-Allow-Origin: *',
            '  Timing-Allow-Origin: *',
            '/corpus/*.gz',
            '  Cache-Control: public, max-age=31536000, immutable',
            '  CDN-Cache-Control: public, max-age=31536000, immutable',
            '  Access-Control-Allow-Origin: *',
            '  Timing-Allow-Origin: *',
            '/corpus/*.json',
            '  Cache-Control: public, max-age=31536000, immutable',
            '  CDN-Cache-Control: public, max-age=31536000, immutable',
            '  Access-Control-Allow-Origin: *',
            '  Timing-Allow-Origin: *',
            '/corpus/canon-catalog.json.gz',
            '  ! Cache-Control',
            '  ! CDN-Cache-Control',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/corpus/merits-buckets/*.gz',
            '  ! Cache-Control',
            '  ! CDN-Cache-Control',
            '  Cache-Control: public, max-age=604800, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/corpus/merits-buckets/manifest.json.gz',
            '  ! Cache-Control',
            '  ! CDN-Cache-Control',
            '  Cache-Control: public, max-age=300, s-maxage=1800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=1800, stale-while-revalidate=86400',
            '/corpus/manifest.json',
            '  ! Cache-Control',
            '  ! CDN-Cache-Control',
            '  Cache-Control: public, max-age=300, s-maxage=1800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=1800, stale-while-revalidate=86400',
            '/corpus/manifest.json.gz',
            '  ! Cache-Control',
            '  ! CDN-Cache-Control',
            '  Cache-Control: public, max-age=300, s-maxage=1800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=1800, stale-while-revalidate=86400',
            '/corpus/merits-index-v2.json.gz',
            '  ! Cache-Control',
            '  ! CDN-Cache-Control',
            '  Cache-Control: public, max-age=300, s-maxage=1800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=1800, stale-while-revalidate=86400',
            '/corpus/merits-catalog-patch.json.gz',
            '  ! Cache-Control',
            '  ! CDN-Cache-Control',
            '  Cache-Control: public, max-age=300, s-maxage=1800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=1800, stale-while-revalidate=86400',
            '/corpus/merits-meta-v2.json.gz',
            '  ! Cache-Control',
            '  ! CDN-Cache-Control',
            '  Cache-Control: public, max-age=300, s-maxage=1800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=1800, stale-while-revalidate=86400',
            '/corpus/merits-stems-v2.json.gz',
            '  ! Cache-Control',
            '  ! CDN-Cache-Control',
            '  Cache-Control: public, max-age=300, s-maxage=1800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=1800, stale-while-revalidate=86400',
            '/data/*',
            '  Cache-Control: public, max-age=86400, s-maxage=604800, stale-while-revalidate=604800',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=604800',
            '  Access-Control-Allow-Origin: *',
            '  Timing-Allow-Origin: *',
            '/seo/*',
            '  Cache-Control: public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '/about',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/ai',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/faq',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/phonetics',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/topic',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/topic/*',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/databases',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/databases/*',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/merits',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/merits/*',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/canon',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/canon/*',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/dharani',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/dharani/*',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/sutra',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/sutra/*',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/glossary',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/glossary/*',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '/sitemap.xml',
            '  Cache-Control: public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
            '  CDN-Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '/sitemap-*.xml',
            '  Cache-Control: public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
            '  CDN-Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '/robots.txt',
            '  Cache-Control: public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
            '  CDN-Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '/feed.xml',
            '  Cache-Control: public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
            '  CDN-Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '/llms.txt',
            '  Cache-Control: public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
            '  CDN-Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '  Access-Control-Allow-Origin: *',
            '/llms-full.txt',
            '  Cache-Control: public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
            '  CDN-Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '  Access-Control-Allow-Origin: *',
            '/.well-known/*',
            '  Cache-Control: public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
            '  CDN-Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '  Access-Control-Allow-Origin: *',
            '/openapi.json',
            '  Cache-Control: public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
            '  CDN-Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '  Access-Control-Allow-Origin: *',
            '/*.md',
            '  Cache-Control: public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400',
            '  CDN-Cache-Control: public, max-age=604800, stale-while-revalidate=86400',
            '  Access-Control-Allow-Origin: *',
            '/manifest.webmanifest',
            '  Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '/og-image.svg',
            '  Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '/og-image.png',
            '  Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '/apple-touch-icon.png',
            '  Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '/icon-*.png',
            '  Cache-Control: public, max-age=86400, stale-while-revalidate=604800',
            '',
          ].join('\n');
          fs.writeFileSync(path.join(distDir, '_headers'), headersContent, 'utf8');
        }
      },
    },
    {
      name: 'emit-spa-shell-manifest',
      apply: 'build',
      closeBundle() {
        const distDir = path.resolve(__dirname, 'dist');
        const indexPath = path.join(distDir, 'index.html');
        if (!fs.existsSync(indexPath)) return;
        const html = fs.readFileSync(indexPath, 'utf8');
        const scripts = [
          ...html.matchAll(/<script\b[^>]*type=["']module["'][^>]*src=["'](\/assets\/[^"']+)["'][^>]*>/gi),
        ].map((m) => m[1]);
        const styles = [
          ...html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'](\/assets\/[^"']+)["'][^>]*>/gi),
        ].map((m) => m[1]);
        const preloads = [
          ...html.matchAll(/<link\b[^>]*rel=["']modulepreload["'][^>]*href=["'](\/assets\/[^"']+)["'][^>]*>/gi),
        ].map((m) => m[1]);
        const unique = (arr: string[]) => Array.from(new Set(arr));
        const seoDir = path.join(distDir, 'seo');
        fs.mkdirSync(seoDir, { recursive: true });
        fs.writeFileSync(
          path.join(seoDir, 'spa-shell-manifest.json'),
          JSON.stringify(
            {
              scripts: unique(scripts),
              styles: unique(styles),
              preloads: unique(preloads),
            },
            null,
            2
          ),
          'utf8'
        );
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
          if (normId.includes('/node_modules/@breezystack/lamejs/')) {
            return 'vendor-lamejs';
          }
          if (normId.includes('/node_modules/wasm-media-encoders/')) {
            return 'vendor-mp3-wasm';
          }
          if (
            normId.includes('/node_modules/react/') ||
            normId.includes('/node_modules/react-dom/') ||
            normId.includes('/node_modules/scheduler/')
          ) {
            return 'vendor-react';
          }
          if (normId.includes('/node_modules/lucide-react/')) {
            return 'vendor-icons';
          }
          if (normId.includes('/node_modules/')) {
            return 'vendor';
          }
          if (normId.includes('/src/core/chanting/phonetic/programmaticAcousticWeights')) {
            return 'chanting-acoustic-weights';
          }
          if (normId.includes('/src/services/audio/programmaticSanskritWeights')) {
            return 'sanskrit-tts-weights';
          }
          if (
            normId.includes('/src/services/audio/nativeHanMatchaEngine') ||
            normId.includes('/src/services/audio/vitsSimdWasm') ||
            normId.includes('/src/core/chinese/hanMatchaVocab')
          ) {
            return 'han-matcha-native';
          }
          if (
            normId.includes('/src/core/sanskrit/hanMantraReconstructor') ||
            normId.includes('/src/core/sanskrit/hanPhonologyModel') ||
            normId.includes('/src/core/sanskrit/sanskritPhoneticBlueprint')
          ) {
            return 'han-mantra-reconstructor';
          }
          if (
            normId.includes('/src/core/search/cjkFold') ||
            normId.includes('/src/core/search/cjkVariantTable') ||
            normId.includes('/src/core/search/generated/cjkVariantFold') ||
            normId.includes('/src/core/search/generated/cjkPhoneticFold')
          ) {
            return 'core-cjk-fold';
          }
          if (
            normId.includes('/src/core/sanskrit/sanskritLexicon') ||
            normId.includes('/src/core/sanskrit/wordGlossBuilder') ||
            normId.endsWith('/src/core/sanskrit/phoneticMapper.ts') ||
            normId.includes('/src/data/generated/sanskritCoreLexicon')
          ) {
            return 'core-lexicon';
          }
          // Pin core Sanskrit runtime modules into their own lightweight chunk so Rollup
          // NEVER hoists `transliterator.ts` / `prosody.ts` / `phoneticMapper.ts` into any
          // 8-16 MB `corpus-*` data chunk on initial page load.
          if (normId.includes('/src/core/sanskrit/transliterator')) {
            return 'core-transliterator';
          }
          if (
            normId.includes('/src/core/sanskrit/') ||
            normId.includes('/src/data/lazyWordGlossRegistry') ||
            normId.includes('/src/data/lazyVerseProto')
          ) {
            return 'core-sanskrit';
          }
          if (
            normId.includes('/src/data/firstScreenCorpusData') ||
            normId.endsWith('/src/data/firstScreenCorpus.ts')
          ) {
            return 'first-screen-data';
          }
          const isDataModule = normId.includes('/src/data/');
          if (!isDataModule) {
            return undefined;
          }
          if (normId.includes('tier1Databases')) {
            return 'corpus-tier1';
          }
          if (normId.includes('tier23Databases')) {
            return 'corpus-tier23';
          }
          if (normId.includes('tier4Databases')) {
            return 'corpus-tier4';
          }
          if (normId.includes('category5Db') || normId.includes('category5-deep-expansion')) {
            return 'corpus-cat5';
          }
          if (normId.includes('tier5Sanskrit') || normId.includes('tier5-sanskrit')) {
            return 'corpus-tier5-sanskrit';
          }
          if (normId.includes('tier5EastAsia') || normId.includes('tier5-eastasia')) {
            return 'corpus-tier5-eastasia';
          }
          if (normId.includes('tier5Tibetan') || normId.includes('tier5-tibetan')) {
            return 'corpus-tier5-tibetan';
          }
          if (normId.includes('tier5SilkRoadPali') || normId.includes('tier5-silkroad-pali')) {
            return 'corpus-tier5-silkroad-pali';
          }
          if (normId.includes('cbetaAuthRecords')) {
            return 'corpus-cbeta';
          }
          if (normId.includes('gretilAllMantras') || normId.includes('gretilAuthRecords')) {
            return 'corpus-gretil';
          }
          if (normId.includes('taishoMikkyoIndex')) {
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
