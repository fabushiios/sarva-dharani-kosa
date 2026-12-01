/**
 * Shared E2E Test Harness for `tests/e2e/merits_and_translations/`.
 *
 * Pure Static Pre-Built Database architecture (NO live runtime `/api/translate`):
 *  - Canonical repo/cache path constants
 *  - Cached gzipped JSON loaders for local CBETA corpus & merits-index-v2
 *  - ESM `opencc-js` Traditional <-> Simplified converter & quote matcher
 *  - Graceful `tsx/esm/api` `tsImport` wrapper with isolated browser global mocking
 *  - Deterministic pre-baked static translation DB discovery & shard integrity inspectors (NEVER fabricates fake packs!)
 *  - 27-world-language Unicode script, Abrahamic distortion, and dhāraṇī validators
 *  - RuntimeContext managing lazy zero-side-effect static_server + single pooled Playwright Chromium worker
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

import {
  ABRAHAMIC_CONCEPT_RE,
  ABRAHAMIC_PROPER_NOUN_RE,
  LANGUAGE_SCRIPT_RULES,
} from './gold_benchmark.mjs';
import { PlaywrightClient } from './playwright_client.mjs';
import { startStaticServer } from './static_server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = path.resolve(__dirname, '../../../..');
export const DIST_DIR = path.join(REPO_ROOT, 'dist');
export const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
export const CORPUS_DIR = path.join(PUBLIC_DIR, 'corpus');
export const BUILD_TRANSLATIONS_DIR = path.join(REPO_ROOT, 'build', 'translations');
export const REPO_CACHE_TRANSLATIONS_DIR = path.join(REPO_ROOT, '.cache', 'translations');
export const CACHE_TRANSLATIONS_ROOT_DIR = path.join(os.homedir(), '.cache', 'sarva-translations');
export const CACHE_TRANSLATIONS_DIR = path.join(os.homedir(), '.cache', 'sarva-translations', 'translations');
export const CANON_TRANSLATIONS_DIR = path.join(os.homedir(), '.cache', 'sarva-canon', 'translations');
export const CANON_CACHE_DIR = '/home/antigravity/.cache/sarva-canon/canon';
export const HF_CDN_TRANSLATIONS_BASE =
  'https://huggingface.co/bhrum108/sarva-dharani-kosa-tts/resolve/main/translations';

// In-memory memoization caches for read-only artifacts
const canonCache = new Map();
let meritsV2Cache = undefined;
let meritsPatchCache = undefined;
let openccT2S = null;
let resolvedTranslationsSourceCache = undefined;
const translationManifestCache = new Map();
const translationFileCache = new Map();
const translationShardMetaCache = new Map();
let tsImportBustSeq = 0;

export async function getT2SConverter() {
  if (!openccT2S) {
    const OpenCC = await import('opencc-js');
    const Converter = OpenCC.Converter || OpenCC.default?.Converter;
    assert.ok(typeof Converter === 'function', 'opencc-js Converter export unavailable');
    openccT2S = Converter({ from: 't', to: 'cn' });
  }
  return openccT2S;
}

export async function toSimplified(text) {
  if (!text) return '';
  const conv = await getT2SConverter();
  return conv(String(text));
}

/**
 * CBETA Kangxi / Buddhist orthography variants left unconverted by opencc-js t->cn.
 * Mirrors production meritHighlighter.ts variant folding so valid Simplified quotes match CBETA verbatim.
 */
const CBETA_VARIANT_MAP = new Map([
  ['呪', '咒'],
  ['勅', '敕'],
  ['勑', '敕'],
  ['毘', '毗'],
  ['廻', '回'],
  ['徧', '遍'],
  ['刧', '劫'],
  ['觧', '解'],
  ['玅', '妙'],
  ['虗', '虚'],
  ['甞', '尝'],
  ['麁', '粗'],
  ['麤', '粗'],
  ['瘥', '差'],
  ['婬', '淫'],
  ['覩', '睹'],
  ['辤', '辞'],
  ['墖', '塔'],
  ['眞', '真'],
]);

const CBETA_VARIANT_RE = new RegExp(`[${Array.from(CBETA_VARIANT_MAP.keys()).join('')}]`, 'g');

export function foldCbetaVariants(text) {
  return String(text || '').replace(CBETA_VARIANT_RE, (ch) => CBETA_VARIANT_MAP.get(ch) ?? ch);
}

export async function normalizeForQuoteMatch(text) {
  const simp = await toSimplified(foldCbetaVariants(String(text || '')));
  return foldCbetaVariants(simp)
    .replace(/[\s\u3000]+/g, '')
    .replace(/[「」『』《》〈〉（）()【】\[\]“”‘’"'，,。\.、；;：:！？!?—\-…·]/g, '')
    .toLowerCase();
}

export async function quoteMatchesParagraph(paraText, quote) {
  if (!paraText || !quote) return false;
  if (paraText.includes(quote)) return true;
  const normPara = await normalizeForQuoteMatch(paraText);
  const normQuote = await normalizeForQuoteMatch(quote);
  if (!normQuote) return false;
  return normPara.includes(normQuote);
}

export function readGzipJson(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Required file not found: ${path.relative(REPO_ROOT, filePath)}`);
  }
  const raw = fs.readFileSync(filePath);
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    return JSON.parse(zlib.gunzipSync(raw).toString('utf8'));
  }
  return JSON.parse(raw.toString('utf8'));
}

export function gzipBuffer(data) {
  const raw = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(JSON.stringify(data), 'utf8');
  return new Uint8Array(zlib.gzipSync(raw));
}

export function getCollectionFromCanonId(canonId) {
  const m = String(canonId).match(/^([A-Za-z]+)/);
  if (!m) throw new Error(`Cannot derive CBETA collection from canonId: ${canonId}`);
  return m[1];
}

export function loadCanonScripture(canonId) {
  if (canonCache.has(canonId)) return canonCache.get(canonId);
  const col = getCollectionFromCanonId(canonId);
  const filePath = path.join(CANON_CACHE_DIR, 'cbeta', col, `${canonId}.json.gz`);
  const parsed = readGzipJson(filePath);
  canonCache.set(canonId, parsed);
  return parsed;
}

export function loadCanonCatalog() {
  if (canonCache.has('__catalog__')) return canonCache.get('__catalog__');
  const parsed = readGzipJson(path.join(CANON_CACHE_DIR, 'catalog.json.gz'));
  canonCache.set('__catalog__', parsed);
  return parsed;
}

export function loadMeritsV2Index() {
  if (meritsV2Cache !== undefined) {
    if (meritsV2Cache instanceof Error) throw meritsV2Cache;
    return meritsV2Cache;
  }
  const filePath = path.join(CORPUS_DIR, 'merits-index-v2.json.gz');
  try {
    const parsed = readGzipJson(filePath);
    meritsV2Cache = parsed;
    return parsed;
  } catch (err) {
    meritsV2Cache = err;
    throw err;
  }
}

export function loadMeritsCatalogPatch() {
  if (meritsPatchCache !== undefined) {
    if (meritsPatchCache instanceof Error) throw meritsPatchCache;
    return meritsPatchCache;
  }
  const filePath = path.join(CORPUS_DIR, 'merits-catalog-patch.json.gz');
  try {
    const raw = readGzipJson(filePath);
    const entries = raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object'
      ? raw.entries
      : raw;
    meritsPatchCache = { raw, entries };
    return meritsPatchCache;
  } catch (err) {
    meritsPatchCache = err;
    throw err;
  }
}

/**
 * Schema alias helpers reconciling v1/v2 field naming per Contract 1.
 */
export function getProfileSummaryZh(profile) {
  if (!profile || typeof profile !== 'object') return '';
  return String(profile.summaryZh ?? profile.shortSummaryZh ?? '').trim();
}

export function getProfileModel(profile) {
  if (!profile || typeof profile !== 'object') return '';
  return String(profile.model ?? profile.modelUsed ?? '').trim();
}

export function lookupMeritEntry(v2Index, id, cbetaId = null) {
  const entries = v2Index?.entries;
  if (!entries || typeof entries !== 'object') return null;
  if (entries[id]) return entries[id];
  if (entries[`canon:${id}`]) return entries[`canon:${id}`];
  const stripped = String(id).replace(/^canon-scripture-/, '');
  if (entries[`canon:${stripped}`]) return entries[`canon:${stripped}`];
  if (cbetaId && entries[`canon:${cbetaId}`]) return entries[`canon:${cbetaId}`];
  return null;
}

/**
 * Import a real TypeScript module from `src/` via `tsx/esm/api` without crashing the runner.
 */
export async function importTsModule(relPathFromRepo, { fresh = false } = {}) {
  const absPath = path.join(REPO_ROOT, relPathFromRepo);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Target TypeScript module does not exist yet: ${relPathFromRepo}`);
  }
  const { tsImport } = await import('tsx/esm/api');
  const fileUrl = pathToFileURL(absPath).href + (fresh ? `?e2e_bust=${++tsImportBustSeq}` : '');
  return tsImport(fileUrl, import.meta.url);
}

/**
 * Discover exported language catalog array from `languageCatalog.ts` opaque-box.
 */
export function findExportedLanguageCatalog(mod) {
  for (const [, val] of Object.entries(mod)) {
    if (
      Array.isArray(val) &&
      val.length >= 10 &&
      val.every((item) => item && typeof item === 'object' && ('code' in item || 'id' in item))
    ) {
      return val;
    }
  }
  throw new Error(
    `No language catalog array export found in languageCatalog.ts (exports: ${Object.keys(mod).join(', ')})`,
  );
}

/**
 * Opaque-box signature adapter for M5's static translation loader.
 * Contract 2 locks the JSON schema and CDN paths, not whether M5 accepts
 * `(canonId: string, lang)`, `(canonDoc, lang)`, or `(lang, canonId)`.
 * Preserves real 404/null results and avoids spurious extra fetches.
 */
export async function invokeTranslationLoader(loader, canon, lang, fetchedUrls = null) {
  const canonId = typeof canon === 'string' ? canon : String(canon?.id || '');
  const fnSrc = String(loader);
  const paramMatch =
    fnSrc.match(/^(?:async\s+)?([A-Za-z_$][\w$]*)\s*=>/) ||
    fnSrc.match(/^[^(=>{]*\(([^)]*)\)/);
  const firstParam = (paramMatch?.[1] || '').split(',')[0].replace(/=.*$/, '').replace(/[{}()\s]/g, '').trim();

  let candidates;
  if (/^(lang|targetLang|langCode|locale)/i.test(firstParam)) {
    candidates = [
      [lang, canonId],
      [canonId, lang],
      [canon, lang],
    ];
  } else if (/^(canon|doc|scripture|text|file|source)/i.test(firstParam) && !/id$/i.test(firstParam)) {
    candidates = [
      [canon, lang],
      [canonId, lang],
      [lang, canonId],
    ];
  } else {
    candidates = [
      [canonId, lang],
      [canon, lang],
      [lang, canonId],
    ];
  }

  const unwrapTranslation = (v) => {
    if (!v || typeof v !== 'object') return null;
    for (const cand of [v, v.data, v.translation, v.file, v.result]) {
      if (
        cand &&
        typeof cand === 'object' &&
        (Array.isArray(cand.paragraphs) || typeof cand.title === 'string')
      ) {
        return cand;
      }
    }
    return null;
  };

  let lastErr = null;
  let lastRes = undefined;
  const canonicalPathFragment = `${lang}/`;
  const canonicalIdFragment = `${canonId}.json.gz`;

  for (const args of candidates) {
    const startIdx = Array.isArray(fetchedUrls) ? fetchedUrls.length : 0;
    try {
      const res = await loader(...args);
      lastRes = res;
      const unwrapped = unwrapTranslation(res);
      if (unwrapped) {
        return unwrapped;
      }
      const recent = Array.isArray(fetchedUrls) ? fetchedUrls.slice(startIdx) : [];
      const madeWellFormedRequest = recent.some(
        (u) => u.includes(canonicalPathFragment) && u.includes(canonicalIdFragment),
      );
      if (madeWellFormedRequest) {
        return res;
      }
      if (
        res &&
        typeof res === 'object' &&
        (res.available === false ||
          res.status === 'unavailable' ||
          res.status === 'not-found' ||
          res.status === 'error')
      ) {
        return res;
      }
    } catch (err) {
      lastErr = err;
      const recent = Array.isArray(fetchedUrls) ? fetchedUrls.slice(startIdx) : [];
      const madeWellFormedRequest = recent.some(
        (u) => u.includes(canonicalPathFragment) && u.includes(canonicalIdFragment),
      );
      if (madeWellFormedRequest) {
        throw err;
      }
      // Only fall through to next candidate on argument-shape TypeError/RangeError
      if (!(err instanceof TypeError || /cannot read|invalid|undefined|not a string|match/i.test(String(err?.message || '')))) {
        throw err;
      }
    }
  }

  if (lastRes !== undefined) return lastRes;
  if (lastErr) throw lastErr;
  return null;
}

/**
 * Create an in-memory Web CacheStorage mock compliant with Browser `window.caches`.
 */
export function createMockCacheStorage(initialBuckets = {}) {
  const buckets = new Map();
  const openedBuckets = [];
  const deletedBuckets = [];

  for (const [bucketName, entries] of Object.entries(initialBuckets)) {
    const store = new Map();
    for (const [key, val] of Object.entries(entries)) {
      store.set(key, val);
    }
    buckets.set(bucketName, store);
  }

  function makeResponseFromStored(stored) {
    if (stored instanceof Response) {
      return stored.clone();
    }
    if (stored && typeof stored === 'object' && stored.body !== undefined) {
      return new Response(stored.body, {
        status: stored.status ?? 200,
        headers: stored.headers ?? { 'Content-Type': 'application/octet-stream' },
      });
    }
    return new Response(stored, { status: 200 });
  }

  const cacheStorage = {
    openedBuckets,
    deletedBuckets,
    buckets,
    async open(name) {
      openedBuckets.push(name);
      if (!buckets.has(name)) {
        buckets.set(name, new Map());
      }
      const store = buckets.get(name);
      return {
        async match(req) {
          const key = typeof req === 'string' ? req : req?.url || String(req);
          if (!store.has(key)) return undefined;
          return makeResponseFromStored(store.get(key));
        },
        async put(req, resp) {
          const key = typeof req === 'string' ? req : req?.url || String(req);
          const buf = new Uint8Array(await resp.clone().arrayBuffer());
          const headers = {};
          resp.headers.forEach((v, k) => {
            headers[k] = v;
          });
          store.set(key, { body: buf, status: resp.status, headers });
        },
        async delete(req) {
          const key = typeof req === 'string' ? req : req?.url || String(req);
          return store.delete(key);
        },
        async keys() {
          return Array.from(store.keys());
        },
      };
    },
    async delete(name) {
      deletedBuckets.push(name);
      return buckets.delete(name);
    },
    async has(name) {
      return buckets.has(name);
    },
    async keys() {
      return Array.from(buckets.keys());
    },
  };

  return cacheStorage;
}

export function createMockLocalStorage(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  return {
    store,
    getItem(k) {
      return store.has(String(k)) ? store.get(String(k)) : null;
    },
    setItem(k, v) {
      store.set(String(k), String(v));
    },
    removeItem(k) {
      store.delete(String(k));
    },
    clear() {
      store.clear();
    },
    get length() {
      return store.size;
    },
    key(i) {
      return Array.from(store.keys())[i] ?? null;
    },
  };
}

/**
 * Execute an async function with temporary scoped browser globals (`window`, `caches`, `localStorage`, `fetch`).
 */
export async function withMockBrowserEnv({ fetchImpl, initialCaches = {}, initialLocalStorage = {} }, fn) {
  const prevWindow = globalThis.window;
  const prevCaches = globalThis.caches;
  const prevLocalStorage = globalThis.localStorage;
  const prevFetch = globalThis.fetch;

  const mockCaches = createMockCacheStorage(initialCaches);
  const mockLocalStorage = createMockLocalStorage(initialLocalStorage);
  const mockWindow = {
    caches: mockCaches,
    localStorage: mockLocalStorage,
    location: {
      origin: 'http://127.0.0.1:4173',
      hostname: '127.0.0.1',
      protocol: 'http:',
      href: 'http://127.0.0.1:4173/',
    },
  };

  globalThis.window = mockWindow;
  globalThis.caches = mockCaches;
  globalThis.localStorage = mockLocalStorage;
  if (fetchImpl) {
    globalThis.fetch = fetchImpl;
  }

  try {
    return await fn({ caches: mockCaches, localStorage: mockLocalStorage, window: mockWindow });
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;

    if (prevCaches === undefined) delete globalThis.caches;
    else globalThis.caches = prevCaches;

    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLocalStorage;

    globalThis.fetch = prevFetch;
  }
}

/**
 * Deterministic local static translations dir discovery (does not hit network; returns null if absent).
 * Mirrors vite.config.ts getLocalTranslationDirs() path parity.
 */
export function findLocalTranslationsDir() {
  const candidates = [
    process.env.SARVA_TRANSLATIONS_DIR ? path.resolve(process.env.SARVA_TRANSLATIONS_DIR) : null,
    BUILD_TRANSLATIONS_DIR,
    REPO_CACHE_TRANSLATIONS_DIR,
    CACHE_TRANSLATIONS_ROOT_DIR,
    CACHE_TRANSLATIONS_DIR,
    CANON_TRANSLATIONS_DIR,
  ].filter(Boolean);

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'manifest.json.gz'))) {
      return dir;
    }
  }
  return null;
}

/**
 * Deterministic multi-location pre-built static translation DB discovery (NEVER fabricates fake packs!).
 * Priority: SARVA_TRANSLATIONS_DIR -> build/translations/ -> .cache/translations -> ~/.cache/sarva-translations -> ~/.cache/sarva-translations/translations -> ~/.cache/sarva-canon/translations -> HF Model Hub CDN.
 */
export async function resolveTranslationsSource() {
  if (resolvedTranslationsSourceCache !== undefined) {
    if (resolvedTranslationsSourceCache instanceof Error) throw resolvedTranslationsSourceCache;
    return resolvedTranslationsSourceCache;
  }

  const localDir = findLocalTranslationsDir();
  if (localDir) {
    resolvedTranslationsSourceCache = { kind: 'local', dir: localDir };
    return resolvedTranslationsSourceCache;
  }

  const checked = [
    process.env.SARVA_TRANSLATIONS_DIR || '(SARVA_TRANSLATIONS_DIR unset)',
    BUILD_TRANSLATIONS_DIR,
    REPO_CACHE_TRANSLATIONS_DIR,
    CACHE_TRANSLATIONS_ROOT_DIR,
    CACHE_TRANSLATIONS_DIR,
    CANON_TRANSLATIONS_DIR,
  ];

  if (process.env.SARVA_OFFLINE_E2E !== '1') {
    const cdnUrl = `${HF_CDN_TRANSLATIONS_BASE}/manifest.json.gz`;
    checked.push(cdnUrl);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      const resp = await fetch(cdnUrl, { method: 'GET', signal: controller.signal });
      clearTimeout(timer);
      if (resp.ok) {
        const buf = Buffer.from(await resp.arrayBuffer());
        const manifest = buf[0] === 0x1f && buf[1] === 0x8b
          ? JSON.parse(zlib.gunzipSync(buf).toString('utf8'))
          : JSON.parse(buf.toString('utf8'));
        translationManifestCache.set('cdn', manifest);
        resolvedTranslationsSourceCache = { kind: 'cdn', baseUrl: HF_CDN_TRANSLATIONS_BASE };
        return resolvedTranslationsSourceCache;
      }
    } catch {
      // Fall through to clean failure below
    }
  }

  const err = new Error(
    `Pre-built static translation database (manifest.json.gz) not found in any canonical location. Checked: ${checked.join(' | ')}`,
  );
  resolvedTranslationsSourceCache = err;
  throw err;
}

export async function loadTranslationManifest() {
  const src = await resolveTranslationsSource();
  if (src.kind === 'local') {
    const key = `local:${src.dir}`;
    if (!translationManifestCache.has(key)) {
      translationManifestCache.set(key, readGzipJson(path.join(src.dir, 'manifest.json.gz')));
    }
    return translationManifestCache.get(key);
  }
  if (!translationManifestCache.has('cdn')) {
    const resp = await fetch(`${src.baseUrl}/manifest.json.gz`);
    assert.ok(resp.ok, `CDN manifest fetch failed: HTTP ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    const manifest = buf[0] === 0x1f && buf[1] === 0x8b
      ? JSON.parse(zlib.gunzipSync(buf).toString('utf8'))
      : JSON.parse(buf.toString('utf8'));
    translationManifestCache.set('cdn', manifest);
  }
  return translationManifestCache.get('cdn');
}

/**
 * Inspect raw bytes, gzip header, size, non-HTML integrity, and parsed JSON of a single static shard.
 */
export async function inspectTranslationShard(lang, canonId) {
  const cacheKey = `${lang}:${canonId}`;
  if (translationShardMetaCache.has(cacheKey)) {
    return translationShardMetaCache.get(cacheKey);
  }
  const src = await resolveTranslationsSource();
  const col = getCollectionFromCanonId(canonId);
  const rel = `${lang}/${col}/${canonId}.json.gz`;

  let rawBuf;
  let contentType = 'application/gzip';
  if (src.kind === 'local') {
    const absPath = path.join(src.dir, rel);
    assert.ok(fs.existsSync(absPath), `Static translation shard missing on disk: ${rel}`);
    rawBuf = fs.readFileSync(absPath);
  } else {
    const url = `${src.baseUrl}/${rel}`;
    const resp = await fetch(url);
    assert.ok(resp.ok, `Static translation shard HTTP ${resp.status} for ${rel}`);
    contentType = (resp.headers.get('content-type') || '').toLowerCase();
    assert.ok(!contentType.includes('text/html'), `Static translation shard ${rel} returned text/html instead of gzip JSON`);
    rawBuf = Buffer.from(await resp.arrayBuffer());
  }

  assert.ok(rawBuf.length > 0, `Static translation shard ${rel} is 0 bytes`);
  assert.ok(rawBuf.length <= 24 * 1024 * 1024, `Static translation shard ${rel} exceeds 24 MiB (${rawBuf.length} bytes)`);
  const isGzip = rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b;
  assert.ok(isGzip, `Static translation shard ${rel} is missing gzip magic header (0x1f 0x8b)`);

  const text = zlib.gunzipSync(rawBuf).toString('utf8');
  assert.ok(!text.trimStart().startsWith('<'), `Static translation shard ${rel} decompressed to HTML`);
  const parsed = JSON.parse(text);

  const meta = { rel, byteLength: rawBuf.length, isGzip, parsed };
  translationShardMetaCache.set(cacheKey, meta);
  translationFileCache.set(cacheKey, parsed);
  return meta;
}

export async function loadTranslationFile(lang, canonId) {
  const cacheKey = `${lang}:${canonId}`;
  if (translationFileCache.has(cacheKey)) {
    return translationFileCache.get(cacheKey);
  }
  const meta = await inspectTranslationShard(lang, canonId);
  return meta.parsed;
}

/**
 * Verify local static translations directory respects HF Model Hub < 10,000 files/folder and < 24 MiB/file hygiene.
 */
export function inspectLocalTranslationsFolderHygiene(rootDir) {
  const maxPerFolder = 10000;
  const maxFileBytes = 24 * 1024 * 1024;
  let folderCount = 0;
  let fileCount = 0;
  const stack = [rootDir];
  while (stack.length > 0) {
    const cur = stack.pop();
    folderCount++;
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    const directFiles = entries.filter((e) => e.isFile());
    assert.ok(
      directFiles.length < maxPerFolder,
      `Folder ${path.relative(rootDir, cur) || '.'} has ${directFiles.length} files (>= HF Hub ${maxPerFolder} limit)`,
    );
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.isFile()) {
        fileCount++;
        const sz = fs.statSync(full).size;
        assert.ok(sz > 0, `0-byte file in static translations DB: ${path.relative(rootDir, full)}`);
        assert.ok(sz <= maxFileBytes, `Oversized >24 MiB file in static translations DB: ${path.relative(rootDir, full)} (${sz} bytes)`);
      }
    }
  }
  return { folderCount, fileCount };
}

/**
 * Extract concatenated prose (`kind === 't'`) text from a translation or canon file.
 */
export function extractProseText(doc) {
  return (doc.paragraphs || [])
    .filter((p) => Array.isArray(p) && p[0] === 't' && typeof p[1] === 'string')
    .map((p) => p[1].trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * Validate native Unicode script ratios, markers, mojibake, and CJK leakage for any of the 28 pre-baked languages.
 */
export function validateScriptForLanguage(lang, text) {
  const rule = LANGUAGE_SCRIPT_RULES[lang];
  assert.ok(rule, `No script validation rule defined for language '${lang}'`);
  assert.ok(typeof text === 'string' && text.trim().length > 0, `Empty translated text for '${lang}'`);
  assert.ok(!text.includes('\uFFFD'), `Mojibake replacement char U+FFFD detected in '${lang}' text`);

  const nonSpace = text.replace(/\s+/g, '');
  const letters = text.match(/\p{L}/gu) || [];
  const matches = text.match(rule.charRegex) || [];
  const denom = rule.baseMode === 'nonSpace' ? nonSpace.length : letters.length;
  assert.ok(denom > 0, `No countable characters in '${lang}' text`);
  const ratio = matches.length / denom;

  assert.ok(
    ratio >= rule.minRatio,
    `[${lang}] Native ${rule.scriptName} ratio ${(ratio * 100).toFixed(1)}% < required ${(rule.minRatio * 100).toFixed(1)}% (matches=${matches.length}/${denom})`,
  );

  if (rule.markerRegex) {
    assert.ok(
      rule.markerRegex.test(text),
      `[${lang}] Expected target-language markers (${rule.markerRegex}) not found in translated prose`,
    );
  }

  if (rule.cjkLeakMax < 1.0) {
    const hanChars = text.match(/[\u4E00-\u9FFF]/g) || [];
    const cjkRatio = hanChars.length / Math.max(1, nonSpace.length);
    assert.ok(
      cjkRatio <= rule.cjkLeakMax,
      `[${lang}] Classical Chinese CJK leakage detected: ${(cjkRatio * 100).toFixed(2)}% > max ${(rule.cjkLeakMax * 100).toFixed(2)}%`,
    );
  }

  return { ratio, matchCount: matches.length, denom };
}

/**
 * Rejects literal prose translations or hallucinated narrative glosses inside kind === 'd' dhāraṇī blocks.
 */
const DHARANI_PROSE_HALLUCINATION_RE =
  /gone\s+beyond|going\s+beyond|gone\s+utterly\s+beyond|enlightenment,\s*hail|awakening,\s*hail|\b(tail|womb|pull|pulled|pulling)\b|的意思是|含义是|翻译为|这段咒语|这段真言|大意是|意为[：:]|译意[：:]/i;

const IAST_APPENDED_PROSE_RE =
  /\b(means|literally|translated\s+as|this\s+mantra|the\s+meaning|all\s+beings|whoever\s+recites)\b/i;

/**
 * Validate Xuanzang 五不翻 verbatim dhāraṇī preservation on genuine `kind === 'd'` paragraphs.
 * Accepts:
 *  - Verbatim Chinese phonetic preservation (exact or wrapped, verifying head + middle + tail & >= 70% length)
 *  - Attested 84000-standard IAST Sanskrit transliteration matched to the canonical opening
 * Rejects:
 *  - Truncated prefix-only copies + hallucinated prose
 *  - Literal English/Chinese prose translations appended to phonetic or IAST mantras
 */
export async function validateDharaniPreservation(canonParaText, translatedParaText, canonDharaniList = []) {
  assert.ok(
    typeof translatedParaText === 'string' && translatedParaText.trim().length > 0,
    'Translated dhāraṇī paragraph must not be empty',
  );
  assert.ok(
    !DHARANI_PROSE_HALLUCINATION_RE.test(translatedParaText),
    `Dhāraṇī paragraph contains literal prose translation / hallucination violating Xuanzang 五不翻!\n  Got: ${translatedParaText.slice(0, 160)}`,
  );

  const normCanon = await normalizeForQuoteMatch(canonParaText);
  const normTrans = await normalizeForQuoteMatch(translatedParaText);

  if (normCanon && normTrans.includes(normCanon)) {
    return { preservedBy: 'verbatim-phonetic' };
  }

  // Wrapped or inline-note-normalized phonetic preservation: verify head, mid (for long mantras), tail & proportional length >= 70%
  const canonNoNotes = String(canonParaText || '').replace(/[（(][^）)]{1,16}[）)]/g, '');
  const normCanonNoNotes = await normalizeForQuoteMatch(canonNoNotes);
  for (const baseNorm of [normCanon, normCanonNoNotes]) {
    if (!baseNorm || baseNorm.length < 12) continue;
    const anchorLen = Math.min(24, Math.max(10, Math.floor(baseNorm.length / 3)));
    const head = baseNorm.slice(0, anchorLen);
    const tail = baseNorm.slice(-anchorLen);
    const mid =
      baseNorm.length >= 100
        ? baseNorm.slice(Math.floor(baseNorm.length / 2) - 10, Math.floor(baseNorm.length / 2) + 10)
        : null;
    if (
      normTrans.includes(head) &&
      normTrans.includes(tail) &&
      (!mid || normTrans.includes(mid)) &&
      normTrans.length >= Math.floor(baseNorm.length * 0.7)
    ) {
      return { preservedBy: 'verbatim-phonetic-wrapped' };
    }
  }

  // Reject English narrative glosses or appended Chinese literal glosses inside IAST-only branches
  const trimmedTrans = translatedParaText.trim();
  const hasAppendedProse = IAST_APPENDED_PROSE_RE.test(translatedParaText);
  const hasChineseGloss = /[\u4E00-\u9FFF]{4,}/.test(translatedParaText);
  const tokenCount = trimmedTrans.split(/\s+/).filter(Boolean).length;
  const isLongDharani = normCanonNoNotes.length >= 200;
  const minIastLen = isLongDharani
    ? Math.min(120, Math.floor(normCanonNoNotes.length * 0.35))
    : Math.max(30, Math.floor(normCanonNoNotes.length * 0.5));
  const tailHalf = trimmedTrans.slice(Math.floor(trimmedTrans.length / 2));
  const IAST_CLOSING_MARKER_RE =
    /(?:^|[\s([{"'「『“‘—\-])(sv[aā]h[aā]|h[uū][mṃ]|pha[tṭ]|nama[hḥ])(?=$|[\s.,;:!?)\]}"'」』”’—\-])/i;
  const hasClosingMarker = IAST_CLOSING_MARKER_RE.test(tailHalf);

  const iastCandidates = (canonDharaniList || [])
    .map((d) => (typeof d === 'string' ? d : d?.iast || d?.sanskrit || ''))
    .filter((s) => s && s.length >= 10);
  const transLower = translatedParaText.toLowerCase();
  for (const cand of iastCandidates) {
    const prefix = cand.toLowerCase().slice(0, Math.min(24, cand.length));
    const minCandLen = Math.min(minIastLen, Math.floor(cand.trim().length * 0.5));
    if (
      !hasAppendedProse &&
      !hasChineseGloss &&
      transLower.includes(prefix) &&
      trimmedTrans.length >= minCandLen &&
      (!isLongDharani || hasClosingMarker)
    ) {
      return { preservedBy: 'attested-iast' };
    }
  }

  if (!hasAppendedProse && !hasChineseGloss) {
    // Heart Sūtra mantra (T08n0251[14]) — require full mantra, not a truncated prefix
    if (
      /gate\s+gate\s+p[aā]ragate/i.test(translatedParaText) &&
      /p[aā]rasa[mṃ]gate/i.test(translatedParaText) &&
      /(?:^|[\s([{"'「『“‘—\-])bodhi(?=$|[\s.,;:!?)\]}"'」』”’—\-])/i.test(translatedParaText) &&
      /(?:^|[\s([{"'「『“‘—\-])sv[aā]h[aā](?=$|[\s.,;:!?)\]}"'」』”’—\-])/i.test(translatedParaText) &&
      /揭帝揭帝/.test(canonParaText)
    ) {
      return { preservedBy: 'attested-heart-sutra-iast' };
    }
    // Oṃ ... hūṃ/phaṭ/svāhā mantras (T20n1153[45..48] etc.) — avoid ASCII \b after diacritics & reject trivial "Oṃ svāhā"
    if (
      /(?:^|[\s([{"'「『“‘—\-])o[mṃ]\s+/i.test(translatedParaText) &&
      /(?:^|[\s([{"'「『“‘—\-])(sv[aā]h[aā]|h[uū][mṃ]|pha[tṭ])(?=$|[\s.,;:!?)\]}"'」』”’—\-])/i.test(translatedParaText) &&
      trimmedTrans.length >= 30 &&
      tokenCount >= 5 &&
      /^[「『"'\s]*唵/.test(canonParaText)
    ) {
      return { preservedBy: 'attested-om-mantra-iast' };
    }
    // Uṣṇīṣavijayā & Bhagavate mantras (T19n0967[21,38,39], T08n0235[131])
    if (
      /(?:^|[\s([{"'「『“‘—\-])namo\s+bhagavate(?=$|[\s.,;:!?)\]}"'」』”’—\-])/i.test(translatedParaText) &&
      trimmedTrans.length >= minIastLen &&
      hasClosingMarker &&
      /曩謨.{0,8}婆誐嚩帝|那[莫謨].{0,6}[薄婆]伽跋帝/.test(canonParaText)
    ) {
      return { preservedBy: 'attested-bhagavate-iast' };
    }
    // Great Compassion Dhāraṇī (T20n1060[53])
    if (
      /(?:^|[\s([{"'「『“‘—\-])namo\s+ratnatray[aā]ya(?=$|[\s.,;:!?)\]}"'」』”’—\-])/i.test(translatedParaText) &&
      trimmedTrans.length >= minIastLen &&
      hasClosingMarker &&
      /南無喝囉怛那/.test(canonParaText)
    ) {
      return { preservedBy: 'attested-ratnatraya-iast' };
    }
    // Mahāpratisarā & Namo Buddhāya dhāraṇīs (T20n1153[30,62,68,69], T20n1060[130])
    if (
      /(?:^|[\s([{"'「『“‘—\-])(nama[hḥ]\s+sarva|namo\s+buddh[aā]ya|namo\s+buddha)/i.test(translatedParaText) &&
      trimmedTrans.length >= minIastLen &&
      hasClosingMarker &&
      /曩[莫謨]薩嚩|曩謨.{0,8}母馱|南無勃陀/.test(canonParaText)
    ) {
      return { preservedBy: 'attested-dharani-iast' };
    }
    // Amitābha Rebirth Dhāraṇī (T12n0366[25])
    if (
      /(?:^|[\s([{"'「『“‘—\-])namo\s+amit[aā]bh[aā]ya(?=$|[\s.,;:!?)\]}"'」』”’—\-])/i.test(translatedParaText) &&
      trimmedTrans.length >= minIastLen &&
      hasClosingMarker &&
      /南無阿彌多婆夜/.test(canonParaText)
    ) {
      return { preservedBy: 'attested-amitabha-iast' };
    }
  }

  assert.fail(
    `Dhāraṇī paragraph was NOT preserved verbatim/IAST!\n  Canon: ${canonParaText.slice(0, 120)}\n  Got:   ${translatedParaText.slice(0, 120)}`,
  );
}

/**
 * Validate Academic Vernacular Chinese (`zh-modern`) prose fidelity against Classical `lzh`.
 * Converts BOTH sides to Simplified before computing bigram divergence and verifies
 * zh-modern is genuinely Simplified (< 2% Traditional-variant diff rate) with modern vernacular particles.
 */
export async function validateZhModernFidelity(lzhProse, zhModernProse) {
  validateScriptForLanguage('zh-modern', zhModernProse);

  const conv = await getT2SConverter();
  const lzhSimp = (await toSimplified(lzhProse)).replace(/\s+/g, '');
  const modClean = zhModernProse.replace(/\s+/g, '');
  const modSimp = (await toSimplified(zhModernProse)).replace(/\s+/g, '');

  // Ensure zh-modern is genuinely Simplified Chinese (not raw Traditional CBETA copied verbatim)
  const modHanChars = modClean.match(/[\u4E00-\u9FFF]/g) || [];
  assert.ok(modHanChars.length > 0, 'zh-modern prose contains no Han characters');
  const charDiffCache = new Map();
  let tradDiffCount = 0;
  for (const ch of modHanChars) {
    let isTrad = charDiffCache.get(ch);
    if (isTrad === undefined) {
      isTrad = conv(ch) !== ch;
      charDiffCache.set(ch, isTrad);
    }
    if (isTrad) tradDiffCount++;
  }
  const tradDiffRate = tradDiffCount / modHanChars.length;
  assert.ok(
    tradDiffRate < 0.02,
    `zh-modern Traditional-variant diff rate ${(tradDiffRate * 100).toFixed(2)}% >= 2.00% (${tradDiffCount}/${modHanChars.length} Han chars) — appears to contain unconverted Traditional Classical text`,
  );

  const lenRatio = modSimp.length / Math.max(1, lzhSimp.length);
  assert.ok(
    lenRatio >= 0.95 && lenRatio <= 3.5,
    `zh-modern length ratio ${lenRatio.toFixed(2)} outside academic non-omission bounds [0.95, 3.50]`,
  );

  const bigrams = (s) => {
    const set = new Set();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const b1 = bigrams(lzhSimp);
  const b2 = bigrams(modSimp);
  let inter = 0;
  for (const bg of b1) if (b2.has(bg)) inter++;
  const union = b1.size + b2.size - inter;
  const divergence = union > 0 ? 1 - inter / union : 0;

  assert.ok(
    divergence >= 0.25,
    `zh-modern bigram divergence ${(divergence * 100).toFixed(1)}% < 25% — appears to be raw Classical Chinese copy rather than vernacular translation`,
  );

  return { lenRatio, divergence, tradDiffRate };
}

export function validateNoAbrahamicDistortion(enText, contextLabel = 'en') {
  const m = enText.match(ABRAHAMIC_PROPER_NOUN_RE) || enText.match(ABRAHAMIC_CONCEPT_RE);
  assert.ok(
    !m,
    `[${contextLabel}] Abrahamic lexical distortion detected ('${m?.[0]}') violating BDK/84000/Wisdom academic standard`,
  );
}

/**
 * Assert that a captured browser or fetch request list made ZERO live `/api/translate` requests.
 */
export function assertZeroLiveTranslateCalls(requests, label = 'static-db') {
  const urls = (requests || []).map((r) => (typeof r === 'string' ? r : String(r?.url || '')));
  const liveCalls = urls.filter((u) => /\/api\/translate(\b|\?|\/|$)/i.test(u));
  assert.equal(
    liveCalls.length,
    0,
    `[${label}] Pure Static Database violation: detected ${liveCalls.length} live runtime /api/translate request(s): ${JSON.stringify(liveCalls)}`,
  );
}

/**
 * Shared test execution runtime managing lazy zero-side-effect static server
 * and single pooled Playwright Chromium browser worker.
 */
export class RuntimeContext {
  constructor() {
    this.staticServer = null;
    this.playwright = null;
    this.cleanedUp = false;
  }

  async getStaticServer() {
    if (!this.staticServer) {
      this.staticServer = await startStaticServer({
        distDir: DIST_DIR,
        canonCacheDir: CANON_CACHE_DIR,
        translationsDir: findLocalTranslationsDir(),
      });
    }
    return this.staticServer;
  }

  async getBrowser() {
    if (!this.playwright) {
      this.playwright = new PlaywrightClient();
    }
    await this.playwright.ensureStarted();
    return this.playwright;
  }

  async cleanup() {
    if (this.cleanedUp) return;
    this.cleanedUp = true;

    if (this.playwright) {
      try {
        await this.playwright.shutdown();
      } catch {}
      this.playwright = null;
    }

    if (this.staticServer) {
      try {
        await this.staticServer.close();
      } catch {}
      this.staticServer = null;
    }
  }
}
