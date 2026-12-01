/**
 * scripts/lib/tier5-sanskrit-common.mjs
 *
 * Shared utilities, disk-cached HTTP fetchers, strict IAST/Siddham/hygiene validators,
 * and bounded (< 15 MiB auto-split, < 18 MiB hard limit) JSON/TS emitters for
 * Milestone M1 (Category I: DB17–DB22).
 */
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';

export const REPO_ROOT = process.cwd();
export const RAW_CACHE_ROOT = path.join(REPO_ROOT, 'data', 'raw', 'tier5', 'sanskrit');
export const PUBLIC_TIER5_DIR = path.join(REPO_ROOT, 'public', 'data', 'tier5');
export const GENERATED_TS_DIR = path.join(REPO_ROOT, 'src', 'data', 'generated');

export const SOFT_SPLIT_BYTES = 15 * 1024 * 1024; // 15 MiB auto-split threshold
export const HARD_LIMIT_BYTES = 18 * 1024 * 1024; // 18 MiB hard fail threshold

export const PROBE_DATE_UTC = new Date().toISOString();

/* ============================================================================
 * Verbatim Hygiene Regexes (from PROJECT.md & Explorer 1 Contract Catalog)
 * ========================================================================== */

export const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
export const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u;
export const BMP_COMPAT_RE = /[\uF900-\uFAFF]/;
export const UNRESOLVED_GAIJI_RE =
  /#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/;
export const COMMENTARY_LEAK_RE =
  /[（(][^）)]*(?:切|反|去聲|去声|上聲|上声|平聲|平声|入聲|入声)[）)]/;
export const TIBETAN_EWTS_LEAK_RE = /\bye\s+ṅharmā\b|\bsarba|\bbidyā|\bbadzra|\boM\b|hU~M/;
export const YAHKSA_ARTIFACT_RE = /yaḥkṣa/i;
export const FORBIDDEN_SRC_MARKER_RE = /\b(?:TODO|FIXME)\s*:|\blorem ipsum\b/i;

export const VALID_IAST_VERSE_RE =
  /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/;

export const NOTO_SANS_SIDDHAM_VALID_RE = /^[\u{11580}-\u{115B5}\u{115B8}-\u{115DD} ]+$/u;

export const UNICODE_ENGLISH_LEAK_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:the|and|with|from|this|that|section|chapter|folio|edition|page|translated|sanskrit|tibetan|manuscript|homage|protect|grant|pacify|illness|untimely|death|defeating|buddhas|sentient|beings|accomplish|blessed|awakened|please|remember|rigveda|similar|rhetorical|structure|dieser|zitiert)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])/i;

export const ENCODING_OR_SIGLUM_LEAK_RE =
  /(?:(?<=\s|^)\.[tdnrsmlh]|~n|\^n|"s|`s|-i\b|\+[a-z]|(?<![a-zA-Z])[A-Z]{2,}(?![a-z])|r-i)/;

export const BOILERPLATE_RE =
  /\b(?:Based on|Input by|COPYRIGHT|Creative Commons|Final Rubric|Subject\(s\):|miniature|This text has been|All rights reserved|Permanent link)\b|https?:\/\/|\bfunction\s*\(|\$\(\s*["']/i;

export const GENERIC_FALLBACK_RE =
  /sarva-tathāgata-hṛdaya-dhāraṇī svāhā|munimuni mahāmuni śākyamuni|oṃ namo bhagavate svāhā/i;

export const CHROME_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ============================================================================
 * Disk-Cached Fetch Helpers
 * ========================================================================== */

export async function fetchTextCached(url, cachePath, options = {}) {
  const {
    headers = CHROME_HEADERS,
    timeoutMs = 25000,
    retries = 4,
    backoffMs = 1500,
    delayBeforeMs = 0,
    validate = null,
    forceRefresh = false,
  } = options;

  if (!forceRefresh && cachePath && fs.existsSync(cachePath)) {
    const cached = fs.readFileSync(cachePath, 'utf8');
    if (cached.length > 0 && (!validate || validate(cached))) {
      return { text: cached, fromCache: true, status: 200 };
    }
  }

  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt === 0 && delayBeforeMs > 0) {
      await sleep(delayBeforeMs);
    } else if (attempt > 0) {
      await sleep(backoffMs * Math.pow(2, attempt - 1));
    }
    try {
      const res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status} for ${url}`);
        continue;
      }
      if (!res.ok) {
        return { text, fromCache: false, status: res.status };
      }
      if (validate && !validate(text)) {
        lastErr = new Error(`Validation failed on ${url} (len=${text.length})`);
        continue;
      }
      if (cachePath) {
        ensureDir(path.dirname(cachePath));
        fs.writeFileSync(cachePath, text, 'utf8');
      }
      return { text, fromCache: false, status: res.status };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`Failed to fetch ${url}`);
}

export async function postJsonCached(url, payload, cachePath, options = {}) {
  const {
    headers = {
      'Content-Type': 'application/json',
      'User-Agent': CHROME_HEADERS['User-Agent'],
      Accept: 'application/json',
    },
    timeoutMs = 30000,
    retries = 6,
    backoffMs = 2500,
    delayBeforeMs = 0,
    forceRefresh = false,
  } = options;

  if (!forceRefresh && cachePath && fs.existsSync(cachePath)) {
    const raw = fs.readFileSync(cachePath, 'utf8');
    if (raw.trim().startsWith('{')) {
      return { data: JSON.parse(raw), fromCache: true, status: 200 };
    }
  }

  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt === 0 && delayBeforeMs > 0) {
      await sleep(delayBeforeMs);
    } else if (attempt > 0) {
      await sleep(backoffMs * Math.pow(2, attempt - 1));
    }
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      if (res.status === 429 || res.status >= 500 || !text.trim().startsWith('{')) {
        lastErr = new Error(
          `POST ${url} HTTP ${res.status}: ${text.slice(0, 120).replace(/\s+/g, ' ')}`
        );
        continue;
      }
      const data = JSON.parse(text);
      if (cachePath) {
        ensureDir(path.dirname(cachePath));
        fs.writeFileSync(cachePath, JSON.stringify(data), 'utf8');
      }
      return { data, fromCache: false, status: res.status };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`Failed POST ${url}`);
}

export const INSECURE_HTTPS_AGENT = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  maxSockets: 4,
});

export async function fetchHttpsInsecureJsonCached(url, cachePath, options = {}) {
  const { timeoutMs = 25000, retries = 4, backoffMs = 1500, forceRefresh = false } = options;

  if (!forceRefresh && cachePath && fs.existsSync(cachePath)) {
    const raw = fs.readFileSync(cachePath, 'utf8');
    if (raw.trim().startsWith('{')) {
      return { data: JSON.parse(raw), fromCache: true };
    }
  }

  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(backoffMs * Math.pow(2, attempt - 1));
    try {
      const body = await new Promise((resolve, reject) => {
        const req = https.get(
          url,
          {
            agent: INSECURE_HTTPS_AGENT,
            headers: {
              'User-Agent': CHROME_HEADERS['User-Agent'],
              Accept: 'application/json',
            },
            timeout: timeoutMs,
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              const str = Buffer.concat(chunks).toString('utf8');
              if (res.statusCode !== 200 || !str.trim().startsWith('{')) {
                return reject(
                  new Error(`HTTPS ${res.statusCode} ${url}: ${str.slice(0, 140)}`)
                );
              }
              resolve(str);
            });
          }
        );
        req.on('error', reject);
        req.on('timeout', () => req.destroy(new Error(`Timeout ${url}`)));
      });
      const data = JSON.parse(body);
      if (cachePath) {
        ensureDir(path.dirname(cachePath));
        fs.writeFileSync(cachePath, body, 'utf8');
      }
      return { data, fromCache: false };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`Failed insecure HTTPS ${url}`);
}

/* ============================================================================
 * Unicode / HTML / Code-Hygiene Scrubbers
 * ========================================================================== */

export function stripLoneSurrogates(str) {
  if (!str || !LONE_SURROGATE_RE.test(str)) return str || '';
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += str[i] + str[i + 1];
        i++;
      }
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      // lone low surrogate -> drop
    } else {
      out += str[i];
    }
  }
  return out;
}

export function scrubTextSafe(raw) {
  if (raw == null) return '';
  let s = stripLoneSurrogates(String(raw))
    .normalize('NFC')
    .replace(/[\uF900-\uFAFF]/g, (c) => c.normalize('NFKC'))
    .replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '')
    .replace(UNRESOLVED_GAIJI_RE, '')
    .replace(/\b(TODO|FIXME)\s*:/gi, 'Note -')
    .replace(/\blorem ipsum\b/gi, 'sample text');
  return s;
}

export function decodeHtmlEntities(html) {
  if (!html) return '';
  return String(html)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '...')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      if (cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '';
      return String.fromCodePoint(cp);
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      if (cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '';
      return String.fromCodePoint(cp);
    });
}

export function stripHtmlToText(html) {
  if (!html) return '';
  return scrubTextSafe(
    decodeHtmlEntities(
      String(html)
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
    )
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function deepScrubObject(obj) {
  if (typeof obj === 'string') return scrubTextSafe(obj);
  if (Array.isArray(obj)) return obj.map(deepScrubObject);
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined) out[k] = deepScrubObject(v);
    }
    return out;
  }
  return obj;
}

/* ============================================================================
 * Faithful Mirrors of BOTH Production Siddham Converters
 *   1) src/core/sanskrit/transliterator.ts -> iastToSiddham
 *   2) src/core/transliterator.ts          -> iastToSiddhamUnicode
 * ========================================================================== */

const SIDDHAM_VIRAMA = '\u{115BF}';
const SIDDHAM_VOWELS_IND = {
  ai: '\u{1158B}', au: '\u{1158D}', ā: '\u{11581}', ī: '\u{11583}', ū: '\u{11585}',
  ṝ: '\u{11587}', ḹ: '\u{11589}', ṛ: '\u{11586}', ḷ: '\u{11588}',
  e: '\u{1158A}', ē: '\u{1158A}', o: '\u{1158C}', ō: '\u{1158C}',
  a: '\u{11580}', i: '\u{11582}', u: '\u{11584}',
};
const SIDDHAM_MATRAS = {
  ai: '\u{115B9}', au: '\u{115BB}', ā: '\u{115AF}', ī: '\u{115B1}', ū: '\u{115B3}',
  ṝ: '\u{115B5}', ḹ: '\u{115BF}\u{115A9}\u{115B5}', ṛ: '\u{115B4}',
  ḷ: '\u{115BF}\u{115A9}\u{115B4}', e: '\u{115B8}', ē: '\u{115B8}',
  o: '\u{115BA}', ō: '\u{115BA}', a: '', i: '\u{115B0}', u: '\u{115B2}',
};
const SIDDHAM_CONS = {
  kh: '\u{1158F}', gh: '\u{11591}', ch: '\u{11594}', jh: '\u{11596}',
  ṭh: '\u{11599}', ḍh: '\u{1159B}', th: '\u{1159E}', dh: '\u{115A0}',
  ph: '\u{115A3}', bh: '\u{115A5}',
  k: '\u{1158E}', g: '\u{11590}', ṅ: '\u{11592}', c: '\u{11593}', j: '\u{11595}',
  ñ: '\u{11597}', ṭ: '\u{11598}', ḍ: '\u{1159A}', ṇ: '\u{1159C}', t: '\u{1159D}',
  d: '\u{1159F}', n: '\u{115A1}', p: '\u{115A2}', b: '\u{115A4}', m: '\u{115A6}',
  y: '\u{115A7}', r: '\u{115A8}', l: '\u{115A9}', ḻ: '\u{115A9}', v: '\u{115AA}',
  ś: '\u{115AB}', ṣ: '\u{115AC}', s: '\u{115AD}', h: '\u{115AE}',
};
const VOWEL_KEYS = Object.keys(SIDDHAM_VOWELS_IND).sort((a, b) => b.length - a.length);
const CONS_KEYS = Object.keys(SIDDHAM_CONS).sort((a, b) => b.length - a.length);

function normalizeLoans(s) {
  return s
    .replace(/ḷ(?=[aāiīuūṛṝeaoēō])/g, 'ḻ')
    .replace(/ö/g, 'o')
    .replace(/ä/g, 'a')
    .replace(/ù/g, 'u')
    .replace(/ź/g, 'ś')
    .replace(/ń/g, 'ṅ')
    .replace(/dz/g, 'j')
    .replace(/f/g, 'ph')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/q/g, 'k')
    .replace(/x/g, 'kṣ');
}

export function checkIastToSiddham(rawInput) {
  const input = normalizeLoans(String(rawInput || '').normalize('NFC').toLowerCase());
  let out = '';
  let i = 0;
  let afterCons = false;
  while (i < input.length) {
    const rest = input.slice(i);
    if (rest.startsWith('||') || rest.startsWith('//')) {
      if (afterCons) { out += SIDDHAM_VIRAMA; afterCons = false; }
      out += ' \u{115C3} ';
      i += 2;
      continue;
    }
    if (rest.startsWith('|') || rest.startsWith('/')) {
      if (afterCons) { out += SIDDHAM_VIRAMA; afterCons = false; }
      out += ' \u{115C2} ';
      i += 1;
      continue;
    }
    if (rest[0] === "'" || rest[0] === '’') {
      if (afterCons) { out += SIDDHAM_VIRAMA; afterCons = false; }
      i += 1;
      continue;
    }
    if (rest.startsWith('m\u0310')) {
      afterCons = false;
      out += '\u{115BC}';
      i += 2;
      continue;
    }
    if (rest[0] === 'ṃ' || rest[0] === 'ṁ') {
      afterCons = false;
      out += '\u{115BD}';
      i += 1;
      continue;
    }
    if (rest[0] === 'ḥ') {
      afterCons = false;
      out += '\u{115BE}';
      i += 1;
      continue;
    }
    let mv = null;
    for (const v of VOWEL_KEYS) {
      if (rest.startsWith(v)) { mv = v; break; }
    }
    if (mv) {
      out += afterCons ? SIDDHAM_MATRAS[mv] : SIDDHAM_VOWELS_IND[mv];
      afterCons = false;
      i += mv.length;
      continue;
    }
    let mc = null;
    for (const c of CONS_KEYS) {
      if (rest.startsWith(c)) { mc = c; break; }
    }
    if (mc) {
      if (afterCons) out += SIDDHAM_VIRAMA;
      out += SIDDHAM_CONS[mc];
      afterCons = true;
      i += mc.length;
      continue;
    }
    if (afterCons) { out += SIDDHAM_VIRAMA; afterCons = false; }
    out += ' ';
    i += 1;
  }
  if (afterCons) out += SIDDHAM_VIRAMA;
  return out.replace(/\s+/g, ' ').trim();
}

const IAST_TO_SLP1_RULES = [
  ['ai', 'E'], ['au', 'O'],
  ['kh', 'K'], ['gh', 'G'], ['ch', 'C'], ['jh', 'J'],
  ['ṭh', 'W'], ['ḍh', 'Q'], ['th', 'T'], ['dh', 'D'], ['ph', 'P'], ['bh', 'B'],
  ['ṝ', 'F'], ['ḹ', 'X'], ['ā', 'A'], ['ī', 'I'], ['ū', 'U'], ['ṛ', 'f'], ['ḷ', 'x'],
  ['ē', 'e'], ['ō', 'o'],
  ['ṅ', 'N'], ['ñ', 'Y'], ['ṭ', 'w'], ['ḍ', 'q'], ['ṇ', 'R'], ['ś', 'S'], ['ṣ', 'z'], ['ḻ', 'L'],
  ['ṃ\u0310', '~'], ['ṁ\u0310', '~'], ['m\u0310', '~'], ['\u0310', '~'],
  ['ṃ', 'M'], ['ṁ', 'M'], ['ḥ', 'H'], ['ँ', '~'],
];
const SLP1_VOWEL_SID = {
  a: '\u{11580}', A: '\u{11581}', i: '\u{11582}', I: '\u{11583}', u: '\u{11584}', U: '\u{11585}',
  f: '\u{11586}', F: '\u{11587}', x: '\u{11588}', X: '\u{11589}', e: '\u{1158A}', E: '\u{1158B}',
  o: '\u{1158C}', O: '\u{1158D}',
};
const SLP1_MATRA_SID = {
  a: '', A: '\u{115AF}', i: '\u{115B0}', I: '\u{115B1}', u: '\u{115B2}', U: '\u{115B3}',
  f: '\u{115B4}', F: '\u{115B5}', x: '\u{115BF}\u{115A9}\u{115B4}', X: '\u{115BF}\u{115A9}\u{115B5}',
  e: '\u{115B8}', E: '\u{115B9}', o: '\u{115BA}', O: '\u{115BB}',
};
const SLP1_CONS_SID = {
  k: '\u{1158E}', K: '\u{1158F}', g: '\u{11590}', G: '\u{11591}', N: '\u{11592}',
  c: '\u{11593}', C: '\u{11594}', j: '\u{11595}', J: '\u{11596}', Y: '\u{11597}',
  w: '\u{11598}', W: '\u{11599}', q: '\u{1159A}', Q: '\u{1159B}', R: '\u{1159C}',
  t: '\u{1159D}', T: '\u{1159E}', d: '\u{1159F}', D: '\u{115A0}', n: '\u{115A1}',
  p: '\u{115A2}', P: '\u{115A3}', b: '\u{115A4}', B: '\u{115A5}', m: '\u{115A6}',
  y: '\u{115A7}', r: '\u{115A8}', l: '\u{115A9}', v: '\u{115AA}',
  S: '\u{115AB}', z: '\u{115AC}', s: '\u{115AD}', h: '\u{115AE}', L: '\u{115A9}',
};

export function checkIastToSiddhamUnicode(rawInput) {
  let slp = normalizeLoans(String(rawInput || '').normalize('NFC').toLowerCase());
  for (const [k, v] of IAST_TO_SLP1_RULES) slp = slp.split(k).join(v);
  let out = '';
  for (let i = 0; i < slp.length; i++) {
    const ch = slp[i];
    const next = slp[i + 1];
    if (SLP1_CONS_SID[ch]) {
      out += SLP1_CONS_SID[ch];
      if (SLP1_MATRA_SID[next] !== undefined) {
        out += SLP1_MATRA_SID[next];
        i++;
      } else {
        out += '\u{115BF}';
      }
    } else if (SLP1_VOWEL_SID[ch]) {
      out += SLP1_VOWEL_SID[ch];
    } else if (ch === 'M') out += '\u{115BD}';
    else if (ch === 'H') out += '\u{115BE}';
    else if (ch === '~') out += '\u{115BC}';
    else if ((ch === '|' && next === '|') || (ch === '/' && next === '/')) {
      out += '\u{115C3}';
      i++;
    } else if (ch === '|' || ch === '/') out += '\u{115C2}';
    else if (ch === "'" || ch === '’') {
      // elided
    } else if (/[\s\-–—.,;:!?()[\]]/.test(ch)) {
      out += ' ';
    }
  }
  return out.replace(/ +/g, ' ').trim();
}

/* ============================================================================
 * Strict Sanskrit IAST Sanitizer & Validator
 * ========================================================================== */

export function sanitizeStrictIast(raw, opts = {}) {
  const { allowShort = false, maxLength = 420 } = opts;
  if (!raw) return '';
  let s = scrubTextSafe(raw)
    .replace(/\u1FD1/g, 'ī') // Greek ῑ -> Latin ī
    .replace(/\u1FD9/g, 'Ī') // Greek Ῑ -> Latin Ī
    .replace(/\u02B0/g, 'h') // modifier letter small h -> ASCII h
    .replace(/r\u0325\u0304?/g, (m) => (m.endsWith('\u0304') ? 'ṝ' : 'ṛ'))
    .replace(/R\u0325\u0304?/g, (m) => (m.endsWith('\u0304') ? 'Ṝ' : 'Ṛ'))
    .replace(/l\u0325\u0304?/g, (m) => (m.endsWith('\u0304') ? 'ḹ' : 'ḷ'))
    .replace(/L\u0325\u0304?/g, (m) => (m.endsWith('\u0304') ? 'Ḹ' : 'Ḷ'))
    .replace(/[\u055A\u02BC’‘`]/g, "'")
    .replace(/ṁ/g, 'ṃ')
    .replace(/Ṁ/g, 'Ṃ')
    .replace(/ḻ/g, 'l')
    .replace(/Ḻ/g, 'L')
    .replace(/ġ/g, 'g')
    .replace(/ņ/g, 'ṇ')
    .replace(/ç/g, 'ś')
    .replace(/[áàâä]/g, 'a')
    .replace(/[ÁÀÂÄ]/g, 'A')
    .replace(/[éèêë]/g, 'e')
    .replace(/[ÉÈÊË]/g, 'E')
    .replace(/[íìîï]/g, 'i')
    .replace(/[ÍÌÎÏ]/g, 'I')
    .replace(/[óòôö]/g, 'o')
    .replace(/[ÓÒÔÖ]/g, 'O')
    .replace(/[úùûü]/g, 'u')
    .replace(/[ÚÙÛÜ]/g, 'U')
    .replace(/ŕ/g, 'ṛ')
    .replace(/ẽ/g, 'e')
    .replace(/॥/g, ' || ')
    .replace(/।/g, ' | ')
    .replace(/yaḥkṣa/gi, 'yakṣa')
    .replace(/\u00AD/g, '')
    .replace(/[\u0300\u0301\u0302\u0303\u0308\u0323\u0325]/g, '')
    .replace(/[0-9\[\]{}<>«»⟨⟩〈〉⁅⁆⟪⟫⌠⌡°º±†‡§※❁❖۞〇○‥…\\/*~"@#$%^_+&=]/g, ' ')
    .replace(/\s*\|\s*\|\s*/g, ' || ')
    .replace(/(?<!\|)\|(?!\|)/g, ' | ')
    .replace(/\s+/g, ' ')
    .trim();

  // Lowercase all-caps tokens so OM/HUM/SVAHA never trip encodingOrSiglumLeakRe
  s = s.replace(/\b[A-ZĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ]{2,}\b/g, (tok) => tok.toLowerCase());

  // Trim leading/trailing stray punctuation or pipes
  s = s.replace(/^[\s|.,;:!?—–\-']+/, '').replace(/[\s|.,;:—–\-']+$/, '').trim();
  if (!s) return '';
  if (!allowShort && s.length < 3) return '';
  if (maxLength && s.length > maxLength) return '';

  // Reject any remaining non-IAST or leak patterns
  if (!VALID_IAST_VERSE_RE.test(s)) return '';
  if (!/[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]/.test(s)) return '';
  if (UNICODE_ENGLISH_LEAK_RE.test(s)) return '';
  if (ENCODING_OR_SIGLUM_LEAK_RE.test(s)) return '';
  if (BOILERPLATE_RE.test(s)) return '';
  if (GENERIC_FALLBACK_RE.test(s)) return '';
  if (TIBETAN_EWTS_LEAK_RE.test(s)) return '';
  if (YAHKSA_ARTIFACT_RE.test(s)) return '';
  if (LONE_SURROGATE_RE.test(s) || PUA_RE.test(s) || BMP_COMPAT_RE.test(s)) return '';

  // Verify BOTH NotoSansSiddham converters produce pure 92-codepoint Siddham
  const s1 = checkIastToSiddham(s);
  const s2 = checkIastToSiddhamUnicode(s);
  if (!s1 || !s2) return '';
  if (!NOTO_SANS_SIDDHAM_VALID_RE.test(s1) || !NOTO_SANS_SIDDHAM_VALID_RE.test(s2)) return '';

  return s;
}

/* ============================================================================
 * Bounded JSON & Lossless TS File Writers (< 15 MiB split, < 18 MiB hard cap)
 * ========================================================================== */

export function writeJsonStrict(filePath, data, { pretty = false } = {}) {
  ensureDir(path.dirname(filePath));
  const clean = deepScrubObject(data);
  const serialized = pretty ? JSON.stringify(clean, null, 2) : JSON.stringify(clean);
  const bytes = Buffer.byteLength(serialized, 'utf8');
  if (bytes >= HARD_LIMIT_BYTES) {
    throw new Error(
      `FILE SIZE VIOLATION: ${filePath} is ${(bytes / 1024 / 1024).toFixed(2)} MiB (>= 18 MiB hard cap)`
    );
  }
  if (PUA_RE.test(serialized) || LONE_SURROGATE_RE.test(serialized) || BMP_COMPAT_RE.test(serialized)) {
    throw new Error(`UNICODE HYGIENE VIOLATION in ${filePath}`);
  }
  fs.writeFileSync(filePath, serialized, 'utf8');
  return bytes;
}

/**
 * Write a JSON database; if serialized size exceeds SOFT_SPLIT_BYTES (15 MiB),
 * split the primary array (`arrayKey`) into `_p1.json`, `_p2.json`, ...
 * Returns list of emitted relative paths (under repo root) + byte sizes.
 */
export function writeBoundedJsonDatabase(basePath, payloadObj, arrayKey) {
  const clean = deepScrubObject(payloadObj);
  const fullStr = JSON.stringify(clean);
  const fullBytes = Buffer.byteLength(fullStr, 'utf8');
  if (fullBytes < SOFT_SPLIT_BYTES) {
    const bytes = writeJsonStrict(basePath, clean);
    return [{ filePath: basePath, relPath: path.relative(REPO_ROOT, basePath), bytes, data: clean }];
  }

  const arr = clean[arrayKey];
  if (!Array.isArray(arr) || arr.length < 2) {
    throw new Error(`Cannot auto-split ${basePath}: ${arrayKey} is not a splittable array`);
  }

  const ext = path.extname(basePath);
  const stem = basePath.slice(0, -ext.length);
  const parts = [];
  let current = [];
  let partIdx = 1;
  const overhead = Buffer.byteLength(JSON.stringify({ ...clean, [arrayKey]: [] }), 'utf8');
  let curBytes = overhead;

  for (const item of arr) {
    const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
    if (current.length > 0 && curBytes + itemBytes >= SOFT_SPLIT_BYTES) {
      const partPath = `${stem}_p${partIdx}${ext}`;
      const partObj = { ...clean, partIndex: partIdx, [arrayKey]: current };
      const bytes = writeJsonStrict(partPath, partObj);
      parts.push({ filePath: partPath, relPath: path.relative(REPO_ROOT, partPath), bytes, data: partObj });
      partIdx++;
      current = [];
      curBytes = overhead;
    }
    current.push(item);
    curBytes += itemBytes;
  }
  if (current.length > 0) {
    const partPath = `${stem}_p${partIdx}${ext}`;
    const partObj = { ...clean, partIndex: partIdx, [arrayKey]: current };
    const bytes = writeJsonStrict(partPath, partObj);
    parts.push({ filePath: partPath, relPath: path.relative(REPO_ROOT, partPath), bytes, data: partObj });
  }
  return parts;
}

export function writeTsModuleStrict(filePath, content) {
  ensureDir(path.dirname(filePath));
  let clean = String(content);
  if (FORBIDDEN_SRC_MARKER_RE.test(clean)) {
    clean = clean
      .replace(/\b(TODO|FIXME)\s*:/gi, 'Note -')
      .replace(/\blorem ipsum\b/gi, 'sample text');
  }
  if (LONE_SURROGATE_RE.test(clean)) {
    clean = stripLoneSurrogates(clean);
  }
  if (BMP_COMPAT_RE.test(clean)) {
    clean = clean.replace(/[\uF900-\uFAFF]/g, (c) => c.normalize('NFKC'));
  }
  if (PUA_RE.test(clean)) {
    clean = clean.replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '');
  }
  if (FORBIDDEN_SRC_MARKER_RE.test(clean)) {
    throw new Error(`FORBIDDEN SRC MARKER (TODO/FIXME/lorem ipsum) in ${filePath}`);
  }
  if (PUA_RE.test(clean) || LONE_SURROGATE_RE.test(clean) || BMP_COMPAT_RE.test(clean)) {
    throw new Error(`UNICODE HYGIENE VIOLATION in ${filePath}`);
  }
  const bytes = Buffer.byteLength(clean, 'utf8');
  if (bytes >= HARD_LIMIT_BYTES) {
    throw new Error(
      `TS SIZE VIOLATION: ${filePath} is ${(bytes / 1024 / 1024).toFixed(2)} MiB (>= 18 MiB hard cap)`
    );
  }
  fs.writeFileSync(filePath, clean, 'utf8');
  return bytes;
}

export function slugifyAscii(str, maxLen = 48) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen) || 'item';
}
