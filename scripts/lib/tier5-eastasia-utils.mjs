/**
 * scripts/lib/tier5-eastasia-utils.mjs
 *
 * Shared utilities for Milestone M2 (Category II: East Asia — DB23, DB24, DB25):
 *  - Deterministic disk caching under data/raw/tier5/eastasia/
 *  - Polite concurrency pool + exponential backoff retry
 *  - Universal philological & Unicode hygiene sanitizer
 *    (targeted BMP CJK Compat NFKC only, PUA & lone surrogate stripping, HTML entity decoding)
 *  - Byte-aware auto-splitter (15 MiB) & hard < 18 MiB file-size guard
 *  - Taishō scripture number -> canonical CBETA ID mapper
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '../..');
export const RAW_CACHE_ROOT = path.join(REPO_ROOT, 'data/raw/tier5/eastasia');
export const PUBLIC_TIER5_DIR = path.join(REPO_ROOT, 'public/data/tier5');
export const GENERATED_TS_DIR = path.join(REPO_ROOT, 'src/data/generated');

export const SPLIT_THRESHOLD_BYTES = 15 * 1024 * 1024; // 15 MiB auto-split threshold
export const HARD_MAX_FILE_BYTES = 18 * 1024 * 1024; // 18 MiB hard upper limit

export const DEFAULT_UA =
  'SarvaDharaniKosa/2.0 (Scholarly Buddhist Corpus Archiver; +https://github.com/fabushiios/sarva-dharani-kosa)';
export const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getProbeDateUtc() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Polite bounded-concurrency worker pool preserving output order.
 */
export async function runPool(items, concurrency, workerFn, delayMs = 0) {
  const results = new Array(items.length);
  let nextIdx = 0;

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await workerFn(items[idx], idx);
      if (delayMs > 0 && nextIdx < items.length) {
        await sleep(delayMs);
      }
    }
  }

  const count = Math.max(1, Math.min(concurrency, items.length || 1));
  await Promise.all(Array.from({ length: count }, () => worker()));
  return results;
}

/**
 * Fetch with AbortController timeout and exponential backoff retry.
 */
export async function fetchWithRetry(url, opts = {}) {
  const {
    retries = 4,
    timeoutMs = 25000,
    baseDelayMs = 700,
    headers = {},
    method = 'GET',
    body = undefined,
    allowNonOk = false,
  } = opts;

  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method,
        body,
        headers: {
          'User-Agent': DEFAULT_UA,
          ...headers,
        },
        signal: controller.signal,
        redirect: 'follow',
      });
      clearTimeout(timer);

      const contentType = res.headers.get('content-type') || '';
      const text = await res.text();
      const responseHeaders = Object.fromEntries(res.headers.entries());

      const isRetryableStatus = res.status === 429 || res.status === 408 || res.status >= 500;
      if (res.ok || (!isRetryableStatus && (allowNonOk || (res.status >= 400 && res.status < 500)))) {
        return {
          ok: res.ok,
          status: res.status,
          contentType,
          headers: responseHeaders,
          text,
        };
      }

      if (res.status === 429 && attempt < retries) {
        const retryAfterSec = Number(res.headers.get('retry-after') || 0);
        const waitMs = retryAfterSec > 0 ? retryAfterSec * 1000 + 500 : 12000 * attempt;
        await sleep(waitMs);
        continue;
      }

      lastErr = new Error(`HTTP ${res.status} for ${url}`);
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }

    if (attempt < retries) {
      const wait = baseDelayMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250);
      await sleep(wait);
    }
  }

  if (allowNonOk && lastErr) {
    return {
      ok: false,
      status: Number(String(lastErr.message).match(/HTTP (\d+)/)?.[1] || 0),
      contentType: '',
      headers: {},
      text: '',
    };
  }
  throw lastErr || new Error(`Failed to fetch ${url}`);
}

/**
 * Disk-cached text fetcher under data/raw/tier5/eastasia/<cacheRelPath>.
 */
export async function fetchCachedText(cacheRelPath, url, opts = {}) {
  const cachePath = path.join(RAW_CACHE_ROOT, cacheRelPath);
  const metaPath = `${cachePath}.meta.json`;
  const { forceRefresh = false, validate = null, ...fetchOpts } = opts;

  if (!forceRefresh && fs.existsSync(cachePath)) {
    const cached = fs.readFileSync(cachePath, 'utf8');
    if (!validate || validate(cached)) {
      let headers = {};
      if (fs.existsSync(metaPath)) {
        try {
          headers = JSON.parse(fs.readFileSync(metaPath, 'utf8')).headers || {};
        } catch {
          headers = {};
        }
      }
      return { text: cached, headers, fromCache: true, status: 200 };
    }
  }

  const res = await fetchWithRetry(url, fetchOpts);
  if (!res.ok && !fetchOpts.allowNonOk) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  if (validate && !validate(res.text)) {
    throw new Error(`Validation failed for ${url} (contentType=${res.contentType}, len=${res.text.length})`);
  }

  ensureDir(path.dirname(cachePath));
  fs.writeFileSync(cachePath, res.text, 'utf8');
  if (opts.saveHeaders) {
    fs.writeFileSync(
      metaPath,
      JSON.stringify({ url, status: res.status, contentType: res.contentType, headers: res.headers }),
      'utf8'
    );
  }
  return { text: res.text, headers: res.headers, fromCache: false, status: res.status, contentType: res.contentType };
}

/**
 * Disk-cached JSON fetcher with optional SPA HTML fallback detection.
 */
export async function fetchCachedJson(cacheRelPath, url, opts = {}) {
  const { guardSpaHtml = false, ...rest } = opts;
  const res = await fetchCachedText(cacheRelPath, url, {
    ...rest,
    headers: {
      Accept: 'application/json',
      ...(rest.headers || {}),
    },
    validate: (text) => {
      const trimmed = text.trimStart();
      if (!trimmed) return false;
      if (guardSpaHtml && trimmed.startsWith('<')) return false;
      try {
        JSON.parse(trimmed);
        return true;
      } catch {
        return false;
      }
    },
  });
  return {
    data: JSON.parse(res.text),
    headers: res.headers,
    fromCache: res.fromCache,
    status: res.status,
  };
}

// ============================================================================
// Universal Philological & Unicode Hygiene Sanitizer
// ============================================================================

const NAMED_HTML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  bull: '•',
  deg: '°',
  plusmn: '±',
  times: '×',
  copy: '©',
  reg: '®',
  ntilde: 'ñ',
  Ntilde: 'Ñ',
  uuml: 'ü',
  Uuml: 'Ü',
  ouml: 'ö',
  Ouml: 'Ö',
  auml: 'ä',
  Auml: 'Ä',
  iuml: 'ï',
  Iuml: 'Ï',
  eacute: 'é',
  Eacute: 'É',
  egrave: 'è',
  Egrave: 'È',
  ecirc: 'ê',
  Ecirc: 'Ê',
  aacute: 'á',
  Aacute: 'Á',
  agrave: 'à',
  Agrave: 'À',
  acirc: 'â',
  Acirc: 'Â',
  oacute: 'ó',
  Oacute: 'Ó',
  ograve: 'ò',
  Ograve: 'Ò',
  ocirc: 'ô',
  Ocirc: 'Ô',
  uacute: 'ú',
  Uacute: 'Ú',
  ugrave: 'ù',
  Ugrave: 'Ù',
  ucirc: 'û',
  Ucirc: 'Û',
  iacute: 'í',
  Iacute: 'Í',
  igrave: 'ì',
  Igrave: 'Ì',
  icirc: 'î',
  Icirc: 'Î',
  ccedil: 'ç',
  Ccedil: 'Ç',
  oslash: 'ø',
  Oslash: 'Ø',
  aelig: 'æ',
  AElig: 'Æ',
  oelig: 'œ',
  OElig: 'Œ',
  szlig: 'ß',
};

export function decodeHtmlEntities(input) {
  if (!input) return '';
  let current = String(input);
  for (let pass = 0; pass < 3; pass++) {
    const next = current.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z][a-zA-Z0-9]+));/g, (full, hex, dec, named) => {
      if (hex) {
        const cp = parseInt(hex, 16);
        if (cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
          return String.fromCodePoint(cp);
        }
        return '';
      }
      if (dec) {
        const cp = parseInt(dec, 10);
        if (cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
          return String.fromCodePoint(cp);
        }
        return '';
      }
      if (named && Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, named)) {
        return NAMED_HTML_ENTITIES[named];
      }
      return full;
    });
    if (next === current) break;
    current = next;
  }
  return current;
}

// 12 codepoints in U+FA0E..U+FA29 that Unicode leaves untouched under NFKC (notably 﨑 U+FA11)
const NON_NFKC_CJK_COMPAT_MAP = {
  '\uFA0E': '娀',
  '\uFA0F': '祐',
  '\uFA11': '崎',
  '\uFA13': '槇',
  '\uFA14': '欅',
  '\uFA1F': '臈',
  '\uFA21': '德',
  '\uFA23': '埆',
  '\uFA24': '枩',
  '\uFA27': '鍄',
  '\uFA28': '鈩',
  '\uFA29': '鮗',
};

// Authoritative verified CBETA P5 / Morohashi / Taishō Unicode gaiji mappings
// (ONLY 100%-verified Unicode codepoints; unmapped private SAT MT*/HNG*/HD-IB-* glyph codes map cleanly to '□')
const SAT_CBETA_GAIJI_MAP = {
  M048697: '\u{2A628}', // 𪘨 — CBETA T20n1115 (CB00600, 觀自在菩薩阿摩𪘨法)
  T075586: '颰', // U+98B0 — CBETA T01n0020 / T21n1378A / T21n1378B (玄師颰陀所説神呪經)
  M067838: '辯', // U+8FAF — CBETA T19n0959 (CB00003 norm, 辯弘) / T85n2857 / T85n2862
  M067301: '\u{2DBA8}', // 𭮨 — CBETA T46n1955 (CB00142, 道𭮨)
  'I-CB01261': '胝', // U+80DD — CBETA CB01261 norm (七倶胝佛母, 毗倶胝菩薩)
  'I-CB02338': '\u{2848C}', // 𨒌 — CBETA CB02338 (次迦栴𨒌擁)
  'I-CB01524': '肥', // U+80A5 — CBETA CB01524 norm (肥者耶)
};

/**
 * Resolve SAT / Morohashi / CBETA / HNG gaiji entity codes (&M...;, &T...;, &I-CB...;, &MT...;, &HNG...;, HD-IB-...).
 * Maps verified CBETA/Unicode codes to their exact characters and replaces unmapped private SAT glyph codes
 * cleanly with the standard philological lacuna box '□' (U+25A1) — never leaving raw entity markup or guessing kanji.
 */
export function resolveSatCbetaGaiji(input) {
  if (input === null || input === undefined) return '';
  return String(input)
    .replace(/&(I-CB\d+|MT\d+|HNG[0-9-]+|T\d{4,}|M\d{4,})[;；]?/g, (_, code) =>
      Object.prototype.hasOwnProperty.call(SAT_CBETA_GAIJI_MAP, code) ? SAT_CBETA_GAIJI_MAP[code] : '□'
    )
    .replace(/HD-IB-[0-9A-F]{4}/g, '□');
}

/**
 * Strip PUA, lone UTF-16 surrogates, zero-width controls, unresolved #CB/#SD/#RJ tags,
 * resolve SAT/Morohashi/CBETA/HNG gaiji entities, and normalize ONLY BMP CJK Compatibility Ideographs
 * (U+F900..U+FAFF) via NFKC + explicit mapping for the 12 non-NFKC U+FA0E..U+FA29 codepoints
 * (preserving fullwidth punctuation!).
 */
export function stripPuaAndCompat(input) {
  if (input === null || input === undefined) return '';
  return resolveSatCbetaGaiji(String(input))
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '')
    .replace(/[\uFEFF\u00AD\u200B-\u200D]/g, '')
    .replace(/#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/g, '')
    .replace(/[\uF900-\uFAFF]/g, (c) => NON_NFKC_CJK_COMPAT_MAP[c] || c.normalize('NFKC'))
    .normalize('NFC')
    .replace(/[\uF900-\uFAFF]/g, (c) => NON_NFKC_CJK_COMPAT_MAP[c] || c.normalize('NFKC'))
    .replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '');
}

export function stripHtmlClean(input) {
  if (!input) return '';
  const withoutTags = String(input)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\b[^>]*>/gi, ' ')
    .replace(/<\/(?:p|div|li|tr|dd|dt|h[1-6])>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  return stripPuaAndCompat(decodeHtmlEntities(withoutTags))
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeSanskritTitleDiacritics(input) {
  return stripPuaAndCompat(decodeHtmlEntities(String(input || '')))
    .replace(/ṁ/g, 'ṃ')
    .replace(/Ṁ/g, 'Ṃ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Recursively apply stripPuaAndCompat to every string value in any JSON-serializable structure.
 */
export function sanitizeDeep(value) {
  if (typeof value === 'string') {
    return stripPuaAndCompat(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDeep(item));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = sanitizeDeep(v);
      }
    }
    return out;
  }
  return value;
}

// ============================================================================
// Byte-Size Guard, Auto-Splitter & File Writers
// ============================================================================

export function assertUnderMaxBytes(filePath, maxBytes = HARD_MAX_FILE_BYTES) {
  const size = fs.statSync(filePath).size;
  if (size >= maxBytes) {
    throw new Error(
      `HARD SIZE GUARD FAILED: ${filePath} is ${size} bytes (${(size / (1024 * 1024)).toFixed(2)} MiB), >= limit ${(maxBytes / (1024 * 1024)).toFixed(2)} MiB!`
    );
  }
  return size;
}

export function splitItemsByByteBudget(items, maxBytes = SPLIT_THRESHOLD_BYTES, overheadBytes = 128 * 1024) {
  const chunks = [];
  let current = [];
  let currentBytes = overheadBytes;

  for (const item of items) {
    const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
    if (current.length > 0 && currentBytes + itemBytes > maxBytes) {
      chunks.push(current);
      current = [item];
      currentBytes = overheadBytes + itemBytes;
    } else {
      current.push(item);
      currentBytes += itemBytes;
    }
  }
  if (current.length > 0 || chunks.length === 0) {
    chunks.push(current);
  }
  return chunks;
}

export function writeCheckedJson(fileName, data) {
  ensureDir(PUBLIC_TIER5_DIR);
  const sanitized = sanitizeDeep(data);
  const absPath = path.join(PUBLIC_TIER5_DIR, fileName);
  const serialized = JSON.stringify(sanitized);
  fs.writeFileSync(absPath, serialized, 'utf8');
  const bytes = assertUnderMaxBytes(absPath, HARD_MAX_FILE_BYTES);
  return {
    fileName,
    relPath: `public/data/tier5/${fileName}`,
    absPath,
    bytes,
    sanitized,
  };
}

export function writeCheckedTsModule({ fileName, headerComment, typeDefinitions, exportName, typeName, data }) {
  ensureDir(GENERATED_TS_DIR);
  const sanitized = sanitizeDeep(data);
  const rawJson = JSON.stringify(sanitized);
  const chunkSize = 8192;
  const lineLiterals = [];
  for (let i = 0; i < rawJson.length; i += chunkSize) {
    lineLiterals.push(
      JSON.stringify(rawJson.slice(i, i + chunkSize))
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029')
    );
  }
  const absPath = path.join(GENERATED_TS_DIR, fileName);
  const content = [
    '/* eslint-disable */',
    '// Auto-generated by scripts/fetch-tier5-eastasia.mjs — DO NOT EDIT MANUALLY.',
    headerComment,
    '',
    typeDefinitions.trim(),
    '',
    `export const ${exportName}: ${typeName} = JSON.parse([`,
    lineLiterals.join(',\n'),
    `].join("")) as ${typeName};`,
    '',
  ].join('\n');
  fs.writeFileSync(absPath, content, 'utf8');
  const bytes = assertUnderMaxBytes(absPath, HARD_MAX_FILE_BYTES);
  return {
    fileName,
    relPath: `src/data/generated/${fileName}`,
    absPath,
    bytes,
  };
}

// ============================================================================
// Taishō Number -> Canonical CBETA ID Helper
// ============================================================================

const TAISHO_VOLUME_RANGES = [
  [1, 1, 99],
  [2, 100, 151],
  [3, 152, 191],
  [4, 192, 219],
  [5, 220, 220],
  [8, 221, 261],
  [9, 262, 278],
  [10, 279, 309],
  [11, 310, 320],
  [12, 321, 396],
  [13, 397, 424],
  [14, 425, 584],
  [15, 585, 655],
  [16, 656, 720],
  [17, 721, 847],
  [18, 848, 917],
  [19, 918, 1029],
  [20, 1030, 1198],
  [21, 1199, 1420],
  [54, 2121, 2144],
  [75, 2385, 2408],
  [76, 2409, 2410],
  [77, 2411, 2460],
  [78, 2461, 2509],
  [79, 2510, 2539],
  [84, 2701, 2731],
];

/**
 * Convert a Taishō scripture number (e.g. '901', 'T1082', '974A') to canonical CBETA ID
 * (e.g. 'T18n0901', 'T20n1082', 'T19n0974A') when in verified volume ranges, else 'T{num}'.
 */
export function taishoNumberToCbetaId(raw) {
  const m = String(raw || '').trim().match(/^T?\s*(\d+)([A-Za-z]?)$/);
  if (!m) return '';
  const num = parseInt(m[1], 10);
  const suffix = (m[2] || '').toUpperCase();
  const pad4 = String(num).padStart(4, '0');
  for (const [vol, start, end] of TAISHO_VOLUME_RANGES) {
    if (num >= start && num <= end) {
      return `T${String(vol).padStart(2, '0')}n${pad4}${suffix}`;
    }
  }
  return `T${pad4}${suffix}`;
}

export function isTaishoT18ToT21Number(raw) {
  const m = String(raw || '').trim().match(/^T?\s*(\d+)/);
  if (!m) return false;
  const num = parseInt(m[1], 10);
  return num >= 848 && num <= 1420;
}
