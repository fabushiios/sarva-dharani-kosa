/**
 * tests/e2e/heirloom_translations/lib/frontend_runtime.mjs
 *
 * Node-side opaque-box frontend runtime driver for Sarva-Dhāraṇī-Kośa E2E tests:
 * - Live `src/*.ts(x)` loading via `tsx/esm/api` `tsImport` with monotonic cache busting.
 * - Browser-faithful `CacheStorage` mock (`keys()` -> real `Request[]` with `.url`,
 *   `match`/`put`/`delete` accepting `Request | string`, Response cloning).
 * - Scoped `withBrowserGlobals(...)` restoring all globals cleanly in `finally`.
 * - Direct `functions/hf-cdn/[[path]].js` `onRequest()` driver capturing exact upstream
 *   `fetch(url, init)` arguments (including Cloudflare `init.cf`).
 * - React SSR helpers (`renderCanonTextView`, `renderInlineOriginalTextPanel`) via
 *   `react-dom/server` `renderToStaticMarkup`.
 * - Comment-stripping deterministic CSS rule & custom-property inspector.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { REPO_ROOT } from './harness.mjs';

let importBustSeq = 0;

/**
 * Dynamically import a TypeScript / TSX / JS module from the repository using `tsx/esm/api`.
 * When `fresh` is `true` (default), appends a monotonic `?e2e_bust=<seq>` query string so
 * module-level caches/singletons are completely isolated per test.
 */
export async function importSrcModule(relOrAbsPath, { fresh = true } = {}) {
  const absPath = path.isAbsolute(relOrAbsPath)
    ? relOrAbsPath
    : path.resolve(REPO_ROOT, relOrAbsPath);
  const { tsImport } = await import('tsx/esm/api');
  const fileUrl = pathToFileURL(absPath).href;
  const specifier = fresh ? `${fileUrl}?e2e_bust=${++importBustSeq}` : fileUrl;
  return tsImport(specifier, import.meta.url);
}

/**
 * Create a gzipped HTTP `Response` matching static CDN / HF Hub delivery
 * (raw gzip bytes, `Content-Type: application/gzip`, no `Content-Encoding` header).
 */
export function makeGzipJsonResponse(obj, status = 200, extraHeaders = {}) {
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'));
  return new Response(gz, {
    status,
    headers: {
      'Content-Type': 'application/gzip',
      'Content-Length': String(gz.length),
      ...extraHeaders,
    },
  });
}

/**
 * Normalize a CacheStorage key (`Request | URL | string`) into a canonical pathname+search key
 * so `match`, `put`, `delete`, and `keys()` behave identically to Chromium's CacheStorage.
 */
function normalizeCacheKey(reqOrKey) {
  let raw = '';
  if (typeof reqOrKey === 'string') {
    raw = reqOrKey;
  } else if (reqOrKey instanceof URL) {
    raw = `${reqOrKey.pathname}${reqOrKey.search}`;
  } else if (reqOrKey && typeof reqOrKey.url === 'string') {
    raw = reqOrKey.url;
  } else {
    raw = String(reqOrKey ?? '');
  }

  if (/^https?:\/\//i.test(raw)) {
    const u = new URL(raw);
    return `${u.pathname}${u.search}`;
  }
  return raw.startsWith('/') ? raw : `/${raw}`;
}

/**
 * Create a browser-faithful in-memory `CacheStorage` mock.
 *
 * Guarantees:
 * - `cache.keys()` returns `Promise<Request[]>` where every element is a real `Request`
 *   instance (`new Request('http://127.0.0.1' + key)`).
 * - `cache.match/put/delete` accept BOTH `Request` instances and string paths/URLs.
 * - Responses are cloned on both `put` and `match` so repeated reads never lock streams.
 */
export function createMockCacheStorage(initialBuckets = {}) {
  /** @type {Map<string, Map<string, Response>>} */
  const buckets = new Map();
  /** @type {string[]} */
  const deletedBuckets = [];

  for (const [bucketName, entries] of Object.entries(initialBuckets)) {
    const store = new Map();
    if (entries instanceof Map) {
      for (const [k, v] of entries.entries()) {
        store.set(normalizeCacheKey(k), v instanceof Response ? v.clone() : makeGzipJsonResponse(v));
      }
    } else if (entries && typeof entries === 'object') {
      for (const [k, v] of Object.entries(entries)) {
        store.set(normalizeCacheKey(k), v instanceof Response ? v.clone() : makeGzipJsonResponse(v));
      }
    }
    buckets.set(bucketName, store);
  }

  function getOrCreateBucket(name) {
    let store = buckets.get(name);
    if (!store) {
      store = new Map();
      buckets.set(name, store);
    }
    return store;
  }

  const caches = {
    async open(bucketName) {
      const store = getOrCreateBucket(String(bucketName));
      return {
        async match(reqOrKey) {
          const key = normalizeCacheKey(reqOrKey);
          const hit = store.get(key);
          return hit ? hit.clone() : undefined;
        },
        async put(reqOrKey, response) {
          const key = normalizeCacheKey(reqOrKey);
          store.set(key, response.clone());
        },
        async delete(reqOrKey) {
          const key = normalizeCacheKey(reqOrKey);
          return store.delete(key);
        },
        async keys() {
          return Array.from(store.keys()).map((k) => new Request(`http://127.0.0.1${k}`));
        },
      };
    },
    async has(bucketName) {
      return buckets.has(String(bucketName));
    },
    async delete(bucketName) {
      const name = String(bucketName);
      deletedBuckets.push(name);
      return buckets.delete(name);
    },
    async keys() {
      return Array.from(buckets.keys());
    },
  };

  return {
    caches,
    buckets,
    deletedBuckets,
    getBucketKeys(bucketName) {
      const store = buckets.get(String(bucketName));
      return store ? Array.from(store.keys()) : [];
    },
    seedJsonGz(bucketName, key, obj) {
      const store = getOrCreateBucket(String(bucketName));
      store.set(normalizeCacheKey(key), makeGzipJsonResponse(obj));
    },
  };
}

/**
 * Create an in-memory `Storage` (`localStorage`) mock.
 */
export function createMockLocalStorage(initial = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [String(k), String(v)]));
  return {
    get length() {
      return map.size;
    },
    getItem(key) {
      const k = String(key);
      return map.has(k) ? map.get(k) : null;
    },
    setItem(key, val) {
      map.set(String(key), String(val));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    clear() {
      map.clear();
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
  };
}

/**
 * Run an async or sync callback with scoped browser globals (`fetch`, `caches`,
 * `localStorage`, `window`) and guaranteed restoration in `finally`.
 */
export async function withBrowserGlobals(opts = {}, fn) {
  const saved = {
    fetch: Object.getOwnPropertyDescriptor(globalThis, 'fetch'),
    caches: Object.getOwnPropertyDescriptor(globalThis, 'caches'),
    localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
  };

  const cacheHarness = opts.caches ? { caches: opts.caches } : createMockCacheStorage(opts.initialCaches);
  const localStorageMock =
    opts.localStorage || createMockLocalStorage(opts.initialLocalStorage || {});
  const fetchMock = opts.fetchImpl || opts.fetch || globalThis.fetch;

  const windowObj = {
    caches: cacheHarness.caches,
    localStorage: localStorageMock,
    location: { origin: 'http://127.0.0.1', href: 'http://127.0.0.1/', pathname: '/', search: '' },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true;
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    ...(opts.windowExtra || {}),
  };

  const setGlobal = (name, value) => {
    Object.defineProperty(globalThis, name, {
      value,
      configurable: true,
      writable: true,
    });
  };

  try {
    if (fetchMock) setGlobal('fetch', fetchMock);
    setGlobal('caches', cacheHarness.caches);
    setGlobal('localStorage', localStorageMock);
    setGlobal('window', windowObj);
    return await fn({
      caches: cacheHarness.caches,
      cacheHarness,
      localStorage: localStorageMock,
      window: windowObj,
    });
  } finally {
    for (const [name, desc] of Object.entries(saved)) {
      if (desc) {
        Object.defineProperty(globalThis, name, desc);
      } else {
        delete globalThis[name];
      }
    }
  }
}

/**
 * Directly invoke the Cloudflare Pages Edge Function `functions/hf-cdn/[[path]].js`
 * `onRequest()` with an intercepted upstream `fetch`, returning full response &
 * captured `{ url, init }` upstream calls (including Cloudflare `init.cf`).
 */
export async function invokeHfCdnFunction(
  url,
  { method = 'GET', paramsPath, headers = {}, upstreamFetch } = {},
) {
  const fnPath = path.resolve(REPO_ROOT, 'functions/hf-cdn/[[path]].js');
  const mod = await import(`${pathToFileURL(fnPath).href}?e2e_bust=${++importBustSeq}`);
  if (typeof mod.onRequest !== 'function') {
    throw new Error('functions/hf-cdn/[[path]].js does not export onRequest()');
  }

  const upstreamCalls = [];
  const defaultUpstream = async () =>
    new Response(zlib.gzipSync(Buffer.from('{"ok":true}', 'utf8')), {
      status: 200,
      headers: { 'Content-Type': 'application/gzip' },
    });

  const savedFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: async (upUrl, init) => {
      upstreamCalls.push({ url: String(upUrl), init: init ? { ...init } : undefined });
      const handler = upstreamFetch || defaultUpstream;
      return handler(String(upUrl), init);
    },
  });

  try {
    const reqUrl = new URL(url, 'https://sarvakosa.com');
    const derivedPath = reqUrl.pathname
      .replace(/^\/hf-cdn\/?/, '')
      .split('/')
      .filter(Boolean);
    const context = {
      request: new Request(reqUrl.href, { method, headers }),
      params: {
        path: paramsPath !== undefined ? paramsPath : derivedPath,
      },
    };
    const resp = await mod.onRequest(context);
    const bodyBuffer = Buffer.from(await resp.arrayBuffer());
    const headerObj = {};
    for (const [k, v] of resp.headers.entries()) {
      headerObj[k.toLowerCase()] = v;
    }
    return {
      status: resp.status,
      ok: resp.ok,
      headers: headerObj,
      rawHeaders: resp.headers,
      bodyBuffer,
      bodyText: bodyBuffer.toString('utf8'),
      upstreamCalls,
    };
  } finally {
    if (savedFetch) {
      Object.defineProperty(globalThis, 'fetch', savedFetch);
    } else {
      delete globalThis.fetch;
    }
  }
}

// ==============================================================================
// React SSR Helpers (CanonTextView & InlineOriginalTextPanel)
// ==============================================================================

/**
 * Build a valid `CanonCatalogItem` prop matching `src/services/canon/canonService.ts`.
 */
export function makeCanonCatalogItem(canonDoc, overrides = {}) {
  const totalChars = canonDoc.paragraphs.reduce((acc, [, t]) => acc + String(t || '').length, 0);
  const dharaniCount = canonDoc.paragraphs.filter(([k]) => k === 'd').length;
  return {
    id: canonDoc.id,
    collection: canonDoc.collection || /^([A-Z]{1,3})\d/.exec(canonDoc.id)?.[1] || 'T',
    vol: canonDoc.vol || 'T19',
    title: canonDoc.title,
    byline: canonDoc.byline || '',
    chars: totalChars,
    dharani: dharaniCount,
    hasDharani: dharaniCount > 0,
    entryIds: [],
    ...overrides,
  };
}

/**
 * Build a valid `DharaniEntry` prop for `InlineOriginalTextPanel` matching `src/core/types.ts`
 * (including `provenance.cbetaId` required by `collectEntrySources`).
 */
export function makeDharaniEntryForCanon(canonDoc, overrides = {}) {
  const firstDharani = canonDoc.paragraphs.find(([k]) => k === 'd')?.[1] || '唵阿謨伽尾嚧左曩吽';
  const defaultProv = {
    cbetaId: canonDoc.id,
    taishoVol: canonDoc.vol || 'T19',
    translator: canonDoc.byline || '唐 不空譯',
    dynasty: '唐',
    sourceUrl: `https://cbetaonline.dila.edu.tw/zh/${canonDoc.id}`,
    rawSnippet: firstDharani.slice(0, 48),
  };
  return {
    id: `canon-scripture-${canonDoc.id}`,
    titleZh: canonDoc.title,
    titleSanskrit: 'Mahābhiṣeka-raśmi-dhāraṇī',
    category: '大陀罗尼',
    tradition: '汉传密教',
    aliases: [],
    tags: ['陀罗尼'],
    summary: canonDoc.title,
    provenance: {
      ...defaultProv,
      ...(overrides.provenance || {}),
    },
    verses: [],
    ...overrides,
    ...(overrides.provenance ? { provenance: { ...defaultProv, ...overrides.provenance } } : {}),
  };
}

/**
 * Build a valid `UniversalLoadedSource` prop (`initialLoadedSource`) for `InlineOriginalTextPanel`
 * matching `src/services/sources/universalSourceService.ts`.
 */
export function makeUniversalLoadedSource(canonDoc, overrides = {}) {
  const { paragraphs: overrideParas, ...rest } = overrides;
  const sourceParas = overrideParas || canonDoc.paragraphs;
  return {
    title: canonDoc.title,
    byline: canonDoc.byline ?? '',
    lang: 'zh-Hant',
    paragraphs: sourceParas.map((p) => {
      if (Array.isArray(p)) {
        const [k, t] = p;
        return {
          kind: k === 'h' ? 'head' : k === 'd' ? 'dharani' : 'text',
          text: t,
        };
      }
      return p;
    }),
    ...rest,
  };
}

/**
 * Render `CanonTextView` via `react-dom/server` `renderToStaticMarkup`.
 */
export async function renderCanonTextView(props) {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { CanonTextView } = await importSrcModule('src/components/catalog/CanonLibrary.tsx', {
    fresh: false,
  });

  return withBrowserGlobals({}, () =>
    renderToStaticMarkup(
      React.createElement(CanonTextView, {
        entries: [],
        onClose: () => {},
        ...props,
      }),
    ),
  );
}

/**
 * Render `InlineOriginalTextPanel` via `react-dom/server` `renderToStaticMarkup`.
 */
export async function renderInlineOriginalTextPanel(props) {
  const React = (await import('react')).default;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { InlineOriginalTextPanel } = await importSrcModule(
    'src/components/reader/InlineOriginalTextPanel.tsx',
    { fresh: false },
  );

  return withBrowserGlobals({}, () =>
    renderToStaticMarkup(React.createElement(InlineOriginalTextPanel, props)),
  );
}

// ==============================================================================
// Deterministic CSS Rule & Token Inspector
// ==============================================================================

/**
 * Strip CSS block comments accurately while preserving quoted string literals.
 */
export function stripCssComments(cssText) {
  let out = '';
  let i = 0;
  const n = cssText.length;
  let quote = null;

  while (i < n) {
    const ch = cssText[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < n) {
        out += cssText[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && cssText[i + 1] === '*') {
      // Preserve newlines so line numbers stay accurate!
      i += 2;
      while (i < n && !(cssText[i] === '*' && cssText[i + 1] === '/')) {
        if (cssText[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function parseRuleList(cssNoComments, rulesOut = []) {
  let i = 0;
  const n = cssNoComments.length;

  while (i < n) {
    // Skip whitespace
    while (i < n && /\s/.test(cssNoComments[i])) i += 1;
    if (i >= n) break;

    // Read prelude up to '{' or ';'
    const preludeStart = i;
    let quote = null;
    while (i < n) {
      const ch = cssNoComments[i];
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        i += 1;
        continue;
      }
      if (ch === '{' || ch === ';') break;
      i += 1;
    }
    if (i >= n) break;

    const prelude = cssNoComments.slice(preludeStart, i).trim();
    if (cssNoComments[i] === ';') {
      i += 1;
      continue;
    }

    // Consume balanced '{ ... }'
    i += 1;
    const bodyStart = i;
    let depth = 1;
    quote = null;
    while (i < n && depth > 0) {
      const ch = cssNoComments[i];
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
      i += 1;
    }
    const body = cssNoComments.slice(bodyStart, i);
    i += 1; // consume closing '}'

    if (prelude.startsWith('@media') || prelude.startsWith('@supports') || prelude.startsWith('@layer')) {
      parseRuleList(body, rulesOut);
      continue;
    }
    if (prelude.startsWith('@')) {
      continue;
    }

    const declarations = {};
    for (const decl of body.split(';')) {
      const trimmed = decl.trim();
      if (!trimmed) continue;
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx <= 0) continue;
      const prop = trimmed.slice(0, colonIdx).trim().toLowerCase();
      const val = trimmed.slice(colonIdx + 1).trim();
      declarations[prop] = val;
    }
    const selectors = prelude
      .split(',')
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    rulesOut.push({
      selector: prelude.replace(/\s+/g, ' ').trim(),
      selectors,
      declarations,
      rawBlock: body,
    });
  }

  return rulesOut;
}

/**
 * Parse a repository CSS file (stripping comments) into structured rules and query helpers.
 */
export function inspectCssRules(relOrAbsCssPath) {
  const absPath = path.isAbsolute(relOrAbsCssPath)
    ? relOrAbsCssPath
    : path.resolve(REPO_ROOT, relOrAbsCssPath);
  const raw = fs.readFileSync(absPath, 'utf8');
  const cleaned = stripCssComments(raw);
  const rules = parseRuleList(cleaned, []);

  return {
    filePath: absPath,
    cleaned,
    rules,
    findRulesMatching(selectorMatcher) {
      return rules.filter((r) =>
        r.selectors.some((sel) =>
          selectorMatcher instanceof RegExp
            ? selectorMatcher.test(sel)
            : sel === selectorMatcher || sel.includes(String(selectorMatcher)),
        ),
      );
    },
    getPropertyValuesForSelector(exactSelector, propName) {
      const normalized = exactSelector.replace(/\s+/g, ' ').trim();
      const prop = propName.toLowerCase();
      return rules
        .filter((r) => r.selectors.includes(normalized) && prop in r.declarations)
        .map((r) => r.declarations[prop]);
    },
  };
}

/**
 * Find all non-comment `var(--<name>...)` usages in a CSS file.
 */
export function findCssVarUsages(relOrAbsCssPath, varName) {
  const absPath = path.isAbsolute(relOrAbsCssPath)
    ? relOrAbsCssPath
    : path.resolve(REPO_ROOT, relOrAbsCssPath);
  const normalizedVar = varName.startsWith('--') ? varName : `--${varName}`;
  const cleaned = stripCssComments(fs.readFileSync(absPath, 'utf8'));
  const escaped = normalizedVar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`var\\(\\s*${escaped}(?:\\s*,[^)]*)?\\)`, 'g');

  const matches = [];
  const lines = cleaned.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    let m;
    while ((m = re.exec(lines[i])) !== null) {
      matches.push({
        file: absPath,
        line: i + 1,
        match: m[0],
        lineText: lines[i].trim(),
      });
    }
  }
  return matches;
}

/**
 * List all defined CSS custom properties (`--foo`) in a stylesheet (e.g. `src/styles/tokens.css`).
 */
export function listDefinedCssVars(relOrAbsCssPath = 'src/styles/tokens.css') {
  const { rules } = inspectCssRules(relOrAbsCssPath);
  const defined = new Set();
  for (const r of rules) {
    for (const prop of Object.keys(r.declarations)) {
      if (prop.startsWith('--')) defined.add(prop);
    }
  }
  return defined;
}
