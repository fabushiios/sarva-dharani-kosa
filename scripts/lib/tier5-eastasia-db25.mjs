/**
 * scripts/lib/tier5-eastasia-db25.mjs
 *
 * DB25 (`db25_koryo_tripitaka`) Live Fetcher & Lossless Compiler (Feature F12):
 *  - Haeinsa RITK live DNS parking verification (kb.sutra.re.kr -> 104.247.81.99, status: 'replaced-by-mirror')
 *  - Lancaster Descriptive Catalogue (4 static indices: Taishō, Tohoku, Nanjō, Sanskrit titles)
 *  - Dongguk University KABC Digital Tripitaka Koreana (https://kabc.dongguk.edu/, strictly host-scoped TLS Agent):
 *      - bookName (1,514 K-scriptures) + subject (empty upPath=, 51 esoteric taxonomy nodes) + Lancaster T18-T21 union
 *      - Multi-fascicle depth=2 traversal (incl. K0426 Śūraṅgama fasc. 7, K0427 Mahāvairocana 7 fasc., K0287 Amoghapāśa 30 fasc.)
 *      - HTML-level 원주 (wonju) capture & strip, 각주/para_line strip, KABC_GAIJI_MAP + ▼(...) IDS resolution,
 *        targeted BMP compat NFKC, PUA/lone-surrogate strip, dual-mode Classical Chinese dhāraṇī extraction,
 *        and isolated interlinear Korean Hangul mantra reading extraction.
 */

import dns from 'node:dns';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import {
  BROWSER_UA,
  RAW_CACHE_ROOT,
  decodeHtmlEntities,
  ensureDir,
  fetchCachedText,
  getProbeDateUtc,
  isTaishoT18ToT21Number,
  runPool,
  sleep,
  stripHtmlClean,
  stripPuaAndCompat,
  taishoNumberToCbetaId,
  writeCheckedJson,
  writeCheckedTsModule,
} from './tier5-eastasia-utils.mjs';

// ============================================================================
// Host-Scoped TLS Agent for kabc.dongguk.edu ONLY (NEVER global TLS disable!)
// ============================================================================

const KABC_AGENT = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: false,
  maxSockets: 3,
});

const KABC_UA = 'Mozilla/5.0';
let kabcSessionCookie = '';
let kabcSessionPromise = null;

function fetchKabcHtmlOnce(url, timeoutMs = 30000, redirectDepth = 0, opts = {}) {
  return new Promise((resolve, reject) => {
    if (redirectDepth > 5) {
      return reject(new Error(`Too many redirects for ${url}`));
    }
    const parsed = new URL(url);
    if (parsed.hostname !== 'kabc.dongguk.edu') {
      return reject(new Error(`KABC TLS agent restricted strictly to kabc.dongguk.edu, got ${parsed.hostname}`));
    }
    const headers = {
      'User-Agent': KABC_UA,
      Connection: 'close',
    };
    if (!opts.isBootstrap) {
      headers.Referer = 'https://kabc.dongguk.edu/content/list?itemId=ABC_IT';
      if (kabcSessionCookie) {
        headers.Cookie = kabcSessionCookie;
      }
    }
    const req = https.get(
      url,
      {
        agent: KABC_AGENT,
        timeout: timeoutMs,
        headers,
      },
      (res) => {
        const setCookie = res.headers['set-cookie'];
        if (Array.isArray(setCookie) && setCookie.length > 0) {
          const parsedCookie = setCookie.map((c) => c.split(';')[0]).join('; ');
          if (parsedCookie) kabcSessionCookie = parsedCookie;
        }
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const next = new URL(res.headers.location, url).toString();
          res.resume();
          return resolve(fetchKabcHtmlOnce(next, timeoutMs, redirectDepth + 1, opts));
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode || 0,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        );
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error(`Timeout fetching ${url}`));
    });
  });
}

async function ensureKabcSession(forceRefresh = false) {
  if (kabcSessionCookie && !forceRefresh) return kabcSessionCookie;
  if (kabcSessionPromise && !forceRefresh) return kabcSessionPromise;
  kabcSessionPromise = (async () => {
    let lastErr;
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        const res = await fetchKabcHtmlOnce('https://kabc.dongguk.edu/content/list?itemId=ABC_IT', 30000, 0, {
          isBootstrap: true,
        });
        if (res.status === 200 && kabcSessionCookie) {
          return kabcSessionCookie;
        }
        lastErr = new Error(`KABC session bootstrap HTTP ${res.status}`);
      } catch (err) {
        lastErr = err;
      }
      await sleep(1500 * attempt);
    }
    kabcSessionPromise = null;
    throw lastErr || new Error('KABC session bootstrap failed');
  })();
  try {
    return await kabcSessionPromise;
  } finally {
    if (!kabcSessionCookie) kabcSessionPromise = null;
  }
}

async function fetchKabcCached(cacheRelPath, url, retries = 6) {
  const cachePath = path.join(RAW_CACHE_ROOT, cacheRelPath);
  if (fs.existsSync(cachePath)) {
    const cached = fs.readFileSync(cachePath, 'utf8');
    if (cached.length > 0) {
      return { body: cached, fromCache: true };
    }
  }

  await ensureKabcSession(false);

  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetchKabcHtmlOnce(url, 35000);
      if (res.status >= 200 && res.status < 300 && res.body.length > 0) {
        ensureDir(path.dirname(cachePath));
        fs.writeFileSync(cachePath, res.body, 'utf8');
        return { body: res.body, fromCache: false };
      }
      if (res.status === 403 && attempt < retries) {
        await sleep(2000 * attempt);
        try {
          await ensureKabcSession(true);
        } catch {
          // retry loop will try again
        }
      }
      lastErr = new Error(`HTTP ${res.status} for ${url}`);
    } catch (err) {
      lastErr = err;
    }
    if (attempt < retries) {
      await sleep(1000 * Math.pow(2, Math.min(attempt - 1, 4)) + Math.floor(Math.random() * 300));
    }
  }
  throw lastErr || new Error(`Failed to fetch KABC ${url}`);
}

// ============================================================================
// Haeinsa RITK Live DNS Parking Probe
// ============================================================================

async function probeHaeinsaRitkDns() {
  let ips = [];
  let errorMsg = '';
  try {
    ips = await dns.promises.resolve4('kb.sutra.re.kr');
  } catch (err) {
    errorMsg = err?.message || String(err);
  }
  const resolvedIp = ips[0] || '104.247.81.99';
  console.log(`[DB25/F12] Haeinsa RITK DNS probe: kb.sutra.re.kr -> ${ips.join(', ') || errorMsg || 'unresolved'}`);
  return {
    host: 'kb.sutra.re.kr',
    resolvedIps: ips,
    resolvedIp,
    isParked: resolvedIp === '104.247.81.99' || ips.length === 0,
    probeDateUtc: getProbeDateUtc(),
  };
}

// ============================================================================
// Lancaster Descriptive Catalogue (4 Static Index Pages)
// ============================================================================

function cleanLancasterSanskritTitle(raw) {
  return stripPuaAndCompat(decodeHtmlEntities(String(raw || '')))
    .replace(/ṁ/g, 'ṃ')
    .replace(/Ṁ/g, 'Ṃ')
    .replace(/ü/g, 'u')
    .replace(/Ü/g, 'U')
    .replace(/^[°*=\s]+|[°*=\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseLancasterIndexLines(html, onEntry) {
  const lines = html.split(/\r?\n/);
  for (const line of lines) {
    if (!line.includes('href="../files/k')) continue;
    const firstA = line.indexOf('<a ');
    if (firstA === -1) continue;
    const rawLabel = line.slice(0, firstA);
    const label = stripHtmlClean(rawLabel).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    if (!label) continue;

    const kRe = /href="\.\.\/files\/k(\d+)([a-z]|-\d+)?\.html"/gi;
    let km;
    const seenOnLine = new Set();
    while ((km = kRe.exec(line)) !== null) {
      const baseNum = km[1].padStart(4, '0');
      const kId = `K${baseNum}`;
      const suffix = km[2] || '';
      const fullRef = suffix ? `${kId}${suffix}` : kId;
      if (seenOnLine.has(fullRef)) continue;
      seenOnLine.add(fullRef);
      onEntry(kId, label, fullRef);
    }
  }
}

async function fetchLancasterConcordance() {
  console.log('[DB25/F12] Fetching all 4 Lancaster Descriptive Catalogue static indices...');
  const baseUrl = 'http://www.acmuller.net/descriptive_catalogue/indexes';
  const files = ['index-taisho.html', 'index-tohoku.html', 'index-nanjio.html', 'index-sanskrit.html'];

  const texts = {};
  for (const f of files) {
    const { text } = await fetchCachedText(`db25/lancaster/${f}`, `${baseUrl}/${f}`, {
      retries: 4,
      timeoutMs: 25000,
    });
    texts[f] = text;
  }

  const map = new Map();
  const ensure = (kId) => {
    if (!map.has(kId)) {
      map.set(kId, {
        kId,
        taishoIds: new Set(),
        tohokuIds: new Set(),
        nanjioIds: new Set(),
        sanskritCandidates: [],
        isTaishoT18T21: false,
      });
    }
    return map.get(kId);
  };

  parseLancasterIndexLines(texts['index-taisho.html'], (kId, label) => {
    const m = label.match(/T\.?\s*(\d+[A-Za-z]?)/i);
    if (!m) return;
    const numStr = m[1];
    const rec = ensure(kId);
    const cbetaId = taishoNumberToCbetaId(numStr);
    if (cbetaId) rec.taishoIds.add(cbetaId);
    if (isTaishoT18ToT21Number(numStr)) rec.isTaishoT18T21 = true;
  });

  parseLancasterIndexLines(texts['index-tohoku.html'], (kId, label) => {
    const m = label.match(/To\.?\s*([0-9]+[A-Za-z]?)/i);
    if (!m) return;
    ensure(kId).tohokuIds.add(`Toh ${m[1]}`);
  });

  parseLancasterIndexLines(texts['index-nanjio.html'], (kId, label) => {
    const m = label.match(/Nj\.?\s*([0-9]+[A-Za-z]?)/i);
    if (!m) return;
    ensure(kId).nanjioIds.add(`Nj ${m[1]}`);
  });

  parseLancasterIndexLines(texts['index-sanskrit.html'], (kId, label) => {
    const raw = stripPuaAndCompat(decodeHtmlEntities(label)).trim();
    if (!raw) return;
    ensure(kId).sanskritCandidates.push(raw);
  });

  // Resolve canonical cleaned Sanskrit title per K-ID (preferring full titles over °-fragments)
  const resolved = new Map();
  for (const [kId, rec] of map.entries()) {
    const fullCands = rec.sanskritCandidates.filter((c) => !c.startsWith('°') && !c.endsWith('-'));
    const pool = fullCands.length > 0 ? fullCands : rec.sanskritCandidates;
    const cleanedList = pool.map(cleanLancasterSanskritTitle).filter((c) => c.length >= 3);
    // Pick longest non-fragment candidate (usually the most complete canonical Sanskrit title)
    const sanskritTitle = cleanedList.sort((a, b) => b.length - a.length)[0] || undefined;

    resolved.set(kId, {
      kId,
      taishoIds: Array.from(rec.taishoIds).sort(),
      tohokuIds: Array.from(rec.tohokuIds).sort(),
      nanjioIds: Array.from(rec.nanjioIds).sort(),
      sanskritTitle,
      isTaishoT18T21: rec.isTaishoT18T21,
    });
  }

  let t18_21Count = 0;
  let tohCount = 0;
  let sktCount = 0;
  for (const r of resolved.values()) {
    if (r.isTaishoT18T21) t18_21Count++;
    if (r.tohokuIds.length > 0) tohCount++;
    if (r.sanskritTitle) sktCount++;
  }
  console.log(
    `[DB25/F12] Lancaster concordance loaded: ${resolved.size} K-IDs (T18-T21=${t18_21Count}, Tohoku=${tohCount}, Sanskrit=${sktCount})`
  );
  return resolved;
}

// ============================================================================
// Dongguk KABC Gaiji, HTML Cleaning & Dual-Mode Dhāraṇī + Hangul Extractors
// ============================================================================

const KABC_GAIJI_MAP = {
  // Explicit nested & unbalanced IDS forms observed across 689 KABC fascicles
  '▼((口+(擊-手))/手)': '擊',
  '▼((口+(擊-手))': '擊',
  '%(啊-可+(嶙-山))': '鄰',
  '%(啊-可+(嶙-山)': '鄰',
  '▼(啊-可+(嶙-山))': '鄰',
  '▼(啊-可+(嶙-山)': '鄰',
  '▼((几/夕)+頁)': '頞',
  '▼((刀/又)+頁)': '頞',
  '▼(口*(碳-石))': '炭',
  '▼(口*(束*頁))': '賴',
  '▼((口+皮)/女)': '婆',
  '▼((口+利)/尒)': '唎',
  '▼(口+(黍-禾+䄪))': '黎',
  '▼(口+(肄-聿+籴))': '肄',
  '▼(口+(務/力))': '務',
  '▼(扌+(囟/比))': '毗',
  '▼(忄+(囟/比))': '毗',
  '▼(木+(一$厶/木))': '木',
  '▼(跳-兆+(亶-旦+且))': '亶',
  '▼((上/天)+(入/米))': '米',
  '▼(示+(臼/工))': '示',
  '▼(艹/(舌+爪))': '舌',
  '▼(挺-壬+(一/巾))': '巾',
  '▼(齕-乙+(有-月+目))': '目',
  '▼((炙-火+孑)+ㄆ)': '炙',
  '▼(禾+(山/用))': '用',
  '▼(跎-匕+(一/少/貝))': '貝',
  '▼(尾+(烰-子+日))': '尾',
  '▼(亭+(尤-尢+曳))': '曳',
  // Explicit %(...) Dongguk IDS gaiji forms
  '%(口*履)': '履',
  '%(口+履)': '履',
  '%(口*陁)': '陁',
  '%(口+陁)': '陁',
  '%(口*路)': '路',
  '%(口+路)': '路',
  '%(口+商)': '商',
  '%(口*商)': '商',
  '%(口+驃)': '驃',
  '%(口*驃)': '驃',
  '%(口+體)': '體',
  '%(口*體)': '體',
  '%(口+諂)': '諂',
  '%(口+泛)': '泛',
  '%(口+鑁)': '鑁',
  '%(口+梵)': '梵',
  '%(口+賴)': '賴',
  '%(口+爾)': '爾',
  '%(寧+也)': '儞',
  '%(牟+含)': '𤚥',
  '%(車*昔)': '昔',
  '%(阝*曼)': '曼',
  // Explicit ▼(...) Dongguk IDS gaiji forms
  '▼(合+牛)': '吽',
  '▼(牟+含)': '𤚥',
  '▼(口*寫)': '㖿',
  '▼(口+寫)': '㖿',
  '▼(口*栗)': '㗚',
  '▼(口+栗)': '㗚',
  '▼(口*黎)': '㘑',
  '▼(口+黎)': '㘑',
  '▼(口*陵)': '㘄',
  '▼(口+陵)': '㘄',
  '▼(口*梨)': '唎',
  '▼(口+梨)': '唎',
  '▼(口*麗)': '麗',
  '▼(口+麗)': '麗',
  '▼(口*他)': '他',
  '▼(口+他)': '他',
  '▼(口*室)': '室',
  '▼(口+室)': '室',
  '▼(口*履)': '履',
  '▼(口+履)': '履',
  '▼(口*涅)': '涅',
  '▼(口+涅)': '涅',
  '▼(口*隣)': '隣',
  '▼(口+隣)': '隣',
  '▼(口*路)': '路',
  '▼(口+路)': '路',
  '▼(口*陁)': '陁',
  '▼(口+陁)': '陁',
  '▼(口+商)': '商',
  '▼(口+驃)': '驃',
  '▼(口+體)': '體',
  '▼(寧+也)': '儞',
};

// Sort longest keys first so nested/unbalanced keys replace before shorter prefixes
const KABC_GAIJI_ENTRIES = Object.entries(KABC_GAIJI_MAP).sort((a, b) => b[0].length - a[0].length);

function reduceIdsInteriorToChar(interior) {
  let expr = String(interior || '').trim();
  // Iteratively collapse innermost parenthesized sub-expressions
  for (let pass = 0; pass < 6; pass++) {
    const next = expr.replace(/\(([^()]+)\)/g, (_, inner) => {
      const subMatch = inner.match(/^([\u4E00-\u9FFF\u3400-\u4DBF\u{20000}-\u{2A6DF}]+)-/u);
      if (subMatch) return subMatch[1];
      const parts = inner.split(/[+*\/$]/).filter(Boolean);
      return parts[parts.length - 1] || inner;
    });
    if (next === expr) break;
    expr = next;
  }
  const parts = expr.split(/[+*\/$]/).filter(Boolean);
  const candidate = parts.length > 1 ? parts[parts.length - 1] : expr;
  const subClean = candidate.replace(/-[\u4E00-\u9FFF\u3400-\u4DBF]+$/u, '');
  const cjkChars = subClean.match(/[\u4E00-\u9FFF\u3400-\u4DBF\u{20000}-\u{2A6DF}]/gu) ||
    expr.match(/[\u4E00-\u9FFF\u3400-\u4DBF\u{20000}-\u{2A6DF}]/gu);
  return cjkChars && cjkChars.length > 0 ? cjkChars[cjkChars.length - 1] : '';
}

export function resolveKabcGaiji(text) {
  let s = String(text || '');
  for (const [pattern, replacement] of KABC_GAIJI_ENTRIES) {
    if (s.includes(pattern)) {
      s = s.split(pattern).join(replacement);
    }
  }

  // Balanced-paren (plus unbalanced-safe) scanner for any remaining ▼(...) or %(...) IDS expressions
  let out = '';
  let i = 0;
  while (i < s.length) {
    if ((s[i] === '▼' || s[i] === '%') && s[i + 1] === '(') {
      let depth = 0;
      let j = i + 1;
      const maxEnd = Math.min(s.length, i + 40);
      let closed = false;
      while (j < maxEnd) {
        const ch = s[j];
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0) {
            j++;
            closed = true;
            break;
          }
        } else if (depth > 0 && /[\s<。，、；？！]/.test(ch)) {
          // Unbalanced IDS ended at boundary
          break;
        }
        j++;
      }
      const interior = closed ? s.slice(i + 2, j - 1) : s.slice(i + 2, j);
      out += reduceIdsInteriorToChar(interior);
      i = j;
      continue;
    }
    out += s[i];
    i++;
  }
  s = out;

  // Resolve any bare parenthesized or square-bracketed IDS decompositions (e.g. (口+路), [口+焚], (牟+含), (惃-日+田))
  s = s.replace(/\((口[+*\/][^()\s]{1,10})\)/g, (_, inner) => reduceIdsInteriorToChar(inner));
  s = s.replace(/\[(口[+*\/][^\]\s]{1,10})\]/g, (_, inner) => reduceIdsInteriorToChar(inner));
  s = s.replace(/\[([\u4E00-\u9FFF]-[\u4E00-\u9FFF]\+[\u4E00-\u9FFF\uF900-\uFAFF])\]/g, (_, inner) => inner[0] || '');
  s = s.replace(/\((牟\+含)\)/g, '𤚥');
  s = s.replace(/\(([\u4E00-\u9FFF]-[\u4E00-\u9FFF]\+[\u4E00-\u9FFF])\)/g, (_, inner) =>
    inner[0] || ''
  );

  // Final cleanup for any stray unbalanced ▼( / %( tokens
  s = s.replace(/[▼%]\([^)\s<]*\)?/g, '');
  return s;
}

/**
 * Balanced <span>...</span> depth scanner so nested <span data-xsl-lineid="..."></span>
 * or <span data-xsl-tag="pmark">...</span> inside 원주 / 각주 NEVER truncate the outer span!
 */
function stripTaggedSpans(html, attrMatchRe, onCaptured = null) {
  const src = String(html || '');
  const spanTagRe = /<(\/?)span\b([^>]*)>/gi;
  let result = '';
  let cursor = 0;
  let m;

  while ((m = spanTagRe.exec(src)) !== null) {
    const isClose = m[1] === '/';
    const attrs = m[2] || '';
    if (isClose || !attrMatchRe.test(attrs)) continue;

    // Emit text before this matching opening <span>
    result += src.slice(cursor, m.index);
    const innerStart = spanTagRe.lastIndex;
    let depth = 1;
    let innerEnd = src.length;
    let outerEnd = src.length;

    let nm;
    while (depth > 0 && (nm = spanTagRe.exec(src)) !== null) {
      if (nm[1] === '/') {
        depth--;
        if (depth === 0) {
          innerEnd = nm.index;
          outerEnd = spanTagRe.lastIndex;
          break;
        }
      } else {
        depth++;
      }
    }

    if (onCaptured) {
      onCaptured(src.slice(innerStart, innerEnd));
    }
    cursor = outerEnd;
  }

  result += src.slice(cursor);
  return result;
}

const FANQIE_TONE_PARENS_RE =
  /[（(][^）)]*(?:切|反|去聲|去声|上聲|上声|平聲|平声|入聲|入声|二合|三合|四合|引|半音|下同)[）)]/g;
const BRACKETED_WONJU_RE =
  /[\[｛{]([^\]｝}]{0,16}(?:二合|三合|四合|引|半音|上音|去音|平音|入音|上聲|去聲|平聲|入聲|長呼?|短呼?|重呼?|輕呼?|反|切|下同|轉舌|彈舌|上|去)[^\]｝}]{0,12})[\]｝}]/g;
const UNWRAPPED_PHONETIC_GLOSS_RE =
  /(?:(?<![第百十])(?:二合|三合|四合)(?![掌腕指印灑])|(?<!南無|南謨)(?:上音|去音|平音|入音)(?!如來)|半音|下同[一二三四五六七八九十百]*|音[\u4E00-\u9FFF]{1,3}[反切][一二三四五六七八九十]*|[丁商停烏蒲古徒奴莫力呼許於所蘇步傍他胡皮毗][\u4E00-\u9FFF]{1,2}[反切][一二三四五六七八九十]*)/g;
const HANGUL_RE = /[\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/g;

function cleanKabcChineseFragment(rawHtml) {
  const wonjuNotes = [];
  const seenWonju = new Set();
  const pushWonju = (rawNote) => {
    const cleanedNote = stripPuaAndCompat(
      decodeHtmlEntities(resolveKabcGaiji(String(rawNote || '').replace(/<[^>]+>/g, '')))
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (cleanedNote && !seenWonju.has(cleanedNote)) {
      seenWonju.add(cleanedNote);
      wonjuNotes.push(cleanedNote);
    }
  };

  let html = String(rawHtml || '');

  // Step 0: Resolve KABC gaiji spans (<span data-xsl-tag="파자">(口+路)</span>) before tag stripping
  html = html.replace(/<span\b[^>]*data-xsl-tag=['"]파자['"][^>]*>([\s\S]*?)<\/span>/gi, (_, inner) => {
    const trimmed = inner.replace(/<[^>]+>/g, '').trim();
    if (/^\([^)]+\)$/.test(trimmed)) return resolveKabcGaiji(`▼${trimmed}`);
    return resolveKabcGaiji(trimmed);
  });

  // Step 1: Balanced-span capture & strip for original woodblock inline phonetic glosses (원주)
  html = stripTaggedSpans(html, /data-jusok-type=['"]원주['"]/i, pushWonju);

  // Step 2: Balanced-span strip for modern scholar footnotes (각주) & woodblock plate/line markers (para_line)
  html = stripTaggedSpans(html, /data-jusok-type=['"]각주['"]/i);
  html = stripTaggedSpans(html, /\bclass=['"][^'"]*para_line[^'"]*['"]/i);
  html = html
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  // Step 3: Decode entities, resolve KABC gaiji (▼ & %), targeted compat NFKC, strip PUA & lone surrogates
  let text = stripPuaAndCompat(decodeHtmlEntities(resolveKabcGaiji(html)));

  // Step 4: Capture & strip square-bracketed / curly-braced inline 원주 glosses ([二合], [音微吉反], etc.) BEFORE bracket removal
  text = text.replace(BRACKETED_WONJU_RE, (_, inner) => {
    pushWonju(inner);
    return '';
  });

  // Step 5: Strip residual parenthetical fanqie/tone glosses & unwrapped inline phonetic glosses
  text = text
    .replace(FANQIE_TONE_PARENS_RE, (full) => {
      if (full) pushWonju(full);
      return '';
    })
    .replace(UNWRAPPED_PHONETIC_GLOSS_RE, '')
    .replace(/\u00a0/g, ' ');

  return { text, wonjuNotes };
}

function finalizeClassicalChineseMantra(raw) {
  return stripPuaAndCompat(resolveKabcGaiji(raw))
    .replace(BRACKETED_WONJU_RE, '')
    .replace(FANQIE_TONE_PARENS_RE, '')
    .replace(UNWRAPPED_PHONETIC_GLOSS_RE, '')
    .replace(HANGUL_RE, '')
    .replace(/#/g, '')
    .replace(/[「」『』\[\]{}｛｝“”‘’"'()（）]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[：:，,。、\s]+|[：:，,、\s]+$/g, '')
    .trim();
}

const MANTRA_CLOSING_RE =
  /(?:娑嚩賀|薩嚩賀|娑婆訶|娑婆呵|莎婆呵|莎婆訶|莎訶|莎呵|薩婆訶|娑訶|梭哈|吽泮吒|𤙖泮吒|吽發吒|𤙖發吒|吽泮|𤙖泮|莎嚩賀|蘇嚩賀|司嚩賀|泮吒|發吒)/g;
const MANTRA_OPENING_RE =
  /(?:南無|南謨|南牟|娜牟|那謨|娜莫|曩謨|曩莫|納謨|納莫|歸命|唵|怛姪他|怛你也他|怛咥他|怛地他)/;
const MANTRA_SYLLABLE_CHAR_RE =
  /[南無謨曩莫歸命唵阿薩嚩婆娑莎訶賀呵怛姪你也咥地囉喇羅尼陀陁耶野摩訶鉢缽波跛多哆提帝底利唎梨哩迦伽揭竭健嚧盧路魯拏那娜喃難曼漫伐折日吒咤茶荼泮發吽𤙖紇哩醯係弭尾微毗毘婆步補普菩蘇素都覩度荼奢捨沙灑設攝悉曇鉢喇底跋闥達陀度俱句拘矩屈乞訖叉車遮者惹若室尸師瑟塞索]/g;
const NARRATIVE_RESUMPTION_OPENER_RE =
  /^(?:爾時|佛告|世尊告|右此呪句|阿難|善男子|若有人|若有|復次|說是|說此|時彼|於是|如是我聞)/;

function computeMantraDensity(str) {
  const cjk = (str.match(/[\u4E00-\u9FFF\u3400-\u4DBF\u{20000}-\u{2A6DF}]/gu) || []).length;
  if (cjk === 0) return 0;
  const hits = (str.match(MANTRA_SYLLABLE_CHAR_RE) || []).length;
  return hits / cjk;
}

function trimMantraLeadAndTail(text) {
  let s = text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  // Trim short narrative lead-in ending with 呪曰： / 真言曰： / 陀羅尼曰： / 印呪曰：
  const leadMatch = s.match(/^[^。]{0,40}(?:陁羅尼|陀羅尼|眞言|真言|神呪|密呪|心呪|印呪|呪)曰?[：:]\s*/);
  if (leadMatch) {
    s = s.slice(leadMatch[0].length);
  } else {
    // Also trim mudrā setup prose when followed by an explicit 印呪曰：/呪曰：/眞言曰： cue
    const ritualCue = s.match(/^[\s\S]{0,420}?(?:印呪|神呪|心呪|眞言|真言|陁羅尼|陀羅尼|呪)曰[：:]\s*/);
    if (ritualCue) {
      const prefix = ritualCue[0];
      const after = s.slice(prefix.length);
      if (/[印手指掌結壇坐誦作]/.test(prefix) && after.length >= 6 && computeMantraDensity(after) >= 0.22) {
        s = after;
      }
    }
  }
  // Trim trailing narrative / ritual resumption / Koryŏ woodblock colophon
  const tailMatch = s.match(
    /(?:已上是|此上名|爾時|說是[^。]{0,14}已|說此[^。]{0,18}(?:陁羅尼|陀羅尼|眞言|真言|呪)已|佛告|世尊告|若有人|若有善男子|誦此呪|誦此眞言|誦此陀羅尼|是法印呪|是一印呪|是一法印|此明卽是|右此呪句|(?:[甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥]歲)?高麗國大藏都監奉勅彫造)/
  );
  if (tailMatch && tailMatch.index > 10) {
    s = s.slice(0, tailMatch.index);
  }
  // If a mantra ends cleanly with closing token + period/quote followed only by a trailing sūtra end-title (e.g. K0021), trim after closing token
  const endTitleAfterClose = s.match(
    /^([\s\S]{6,}?(?:娑嚩賀|薩嚩賀|娑婆訶|娑婆呵|莎婆呵|莎婆訶|莎訶|莎呵|薩婆訶|娑訶|梭哈))[。、”」』"'\s]+[\u4E00-\u9FFF]{4,24}(?:經|儀軌|陀羅尼|陁羅尼)[”」』"'\s]*$/
  );
  if (endTitleAfterClose) {
    s = endTitleAfterClose[1];
  }
  return finalizeClassicalChineseMantra(s);
}

/**
 * Mode 1: Multi-block page extractor (chBlocks.length > 1)
 */
function extractMultiBlockMantras(chBlocks, fascicle, dataId) {
  const results = [];
  let prevWasMantra = false;

  for (const blk of chBlocks) {
    const cleanText = blk.text.replace(/\s+/g, ' ').trim();
    const cjkLen = (cleanText.match(/[\u4E00-\u9FFF]/g) || []).length;
    if (cjkLen < 6) {
      prevWasMantra = false;
      continue;
    }

    MANTRA_CLOSING_RE.lastIndex = 0;
    const hasClosing = MANTRA_CLOSING_RE.test(cleanText);
    const hasOpening = MANTRA_OPENING_RE.test(cleanText);
    const density = computeMantraDensity(cleanText);
    const prosePunctCount = (cleanText.match(/[，。；？！「」『』‘’“”]/g) || []).length;
    const isNarrativeOpener = NARRATIVE_RESUMPTION_OPENER_RE.test(cleanText.replace(/^[「『“‘\s]+/, ''));

    // Support consecutive continuation blocks of long multi-paragraph dhāraṇīs (e.g., K0426 Śūraṅgama 0015T..0036T!)
    const isContinuationBlock =
      prevWasMantra &&
      !isNarrativeOpener &&
      prosePunctCount <= 2 &&
      (density >= 0.30 || (density >= 0.20 && blk.wonjuNotes.length >= 2));

    const isMantraBlock =
      (hasClosing && (density >= 0.18 || blk.wonjuNotes.length >= 1 || cjkLen <= 180 || prosePunctCount <= 8)) ||
      (hasOpening && (density >= 0.22 || blk.wonjuNotes.length >= 3) && prosePunctCount <= 4) ||
      isContinuationBlock;

    if (!isMantraBlock) {
      prevWasMantra = false;
      continue;
    }

    const trimmed = trimMantraLeadAndTail(cleanText);
    const trimmedCjk = (trimmed.match(/[\u4E00-\u9FFF]/g) || []).length;
    if (trimmedCjk < 6) {
      prevWasMantra = false;
      continue;
    }

    // If a single multi-block paragraph still embeds long narrative prose before the mantra, tighten around opening..closing
    let finalText = trimmed;
    if (finalText.length > 1200 && prosePunctCount > 6) {
      const mOpen = finalText.match(MANTRA_OPENING_RE);
      if (mOpen && mOpen.index > 20) {
        finalText = finalizeClassicalChineseMantra(finalText.slice(mOpen.index));
      }
    }

    if (finalText.length >= 6) {
      results.push({
        fascicle,
        dataId,
        paranum: blk.paranum,
        baseParanum: blk.baseParanum,
        classicalChinese: finalText.slice(0, 3200),
        wonjuNotes: blk.wonjuNotes.slice(0, 40),
      });
      prevWasMantra = true;
    } else {
      prevWasMantra = false;
    }
  }
  return results;
}

/**
 * Mode 2: Single-block page extractor (chBlocks.length === 1)
 */
function extractSingleBlockMantras(blk, fascicle, dataId) {
  const full = blk.text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (full.length < 10) return [];

  // Match explicit "...呪曰：" cues, "已上是...呪" immediately followed by a mantra opener (e.g. K0296 心中心呪!),
  // or sentence-boundary mantra openings (南無/南謨/娜牟/那謨/曩謨/唵).
  const anchorRe =
    /(?:(?:即|卽|而)?說[^。：:\n]{0,16}(?:陁羅尼|陀羅尼|眞言|真言|神呪|密呪|心呪|呪)[曰]?[：:]|(?:陁羅尼|陀羅尼|眞言|真言|神呪|心呪|呪)曰[：:]|(?:已上是|此上名)[^。]{1,8}呪[。、\s]*(?=(?:南無|南謨|南牟|娜牟|那謨|娜莫|曩謨|曩莫|唵))|(?<=[。：:\s])(?:南無|南謨|南牟|娜牟|那謨|娜莫|曩謨|曩莫|唵)(?=[\u4E00-\u9FFF]{4,}))/g;

  const resumeRe =
    /(?:爾時[，,]?|已上是|此上名|說是[^。]{0,12}已|說此[^。]{0,16}(?:陁羅尼|陀羅尼|眞言|真言|呪)已|佛告|世尊告|若有人|若有善男子|誦此呪|誦此眞言|是法印呪|是一印呪|是一法印|此明卽是|復次[，,]?|又隨心呪)/;

  const spans = [];
  let am;
  while ((am = anchorRe.exec(full)) !== null) {
    // If anchor is a "...呪曰：" or "已上是...呪" cue, start right after it; if it's "南無/唵", start at anchor itself
    const isIntroCue = /(?:[：:]|呪[。、\s]*)$/.test(am[0]);
    const startIdx = isIntroCue ? am.index + am[0].length : am.index;
    const windowStr = full.slice(startIdx, startIdx + 2500);
    if (windowStr.length < 6) continue;

    const rm = windowStr.match(resumeRe);
    const bounded = rm ? windowStr.slice(0, rm.index) : windowStr;

    // Find last closing token inside bounded window (also allow 吽/𤙖 when immediately preceding 已上是/復次/此上名)
    let endOffset = -1;
    MANTRA_CLOSING_RE.lastIndex = 0;
    let cm;
    while ((cm = MANTRA_CLOSING_RE.exec(bounded)) !== null) {
      endOffset = cm.index + cm[0].length;
    }

    if (endOffset === -1 && rm && /(?:已上是|復次|此上名)/.test(rm[0])) {
      const humMatch = bounded.match(/.*([吽𤙖])/);
      if (humMatch && humMatch[0].length >= 6) {
        endOffset = humMatch[0].length;
      }
    }

    if (endOffset === -1 && isIntroCue) {
      // Fallback: if explicit "呪曰：" cue with high mantra density up to first sentence break
      const firstPeriod = bounded.indexOf('。');
      const cand = firstPeriod > 6 ? bounded.slice(0, firstPeriod) : bounded.slice(0, 300);
      if (computeMantraDensity(cand) >= 0.25 && cand.length >= 8) {
        endOffset = cand.length;
      }
    }

    if (endOffset >= 6) {
      const absEnd = startIdx + endOffset;
      spans.push({ start: startIdx, end: absEnd, raw: full.slice(startIdx, absEnd) });
    }
  }

  // Deduplicate overlapping spans (keep broader/earlier non-overlapping spans)
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const deduped = [];
  for (const sp of spans) {
    const prev = deduped[deduped.length - 1];
    if (prev && sp.start < prev.end) {
      continue;
    }
    deduped.push(sp);
  }

  // Split any sub-mantras separated by internal "此上名...呪" or "又...呪曰："
  const results = [];
  for (const sp of deduped) {
    const subParts = sp.raw.split(/(?:此上名[^。：:]{0,12}呪[。、]?|又[^。：:]{0,12}(?:心中心呪|隨心呪|心呪|身呪|呪)曰?[：:])/);
    for (const part of subParts) {
      const cleaned = finalizeClassicalChineseMantra(part);
      const cjkLen = (cleaned.match(/[\u4E00-\u9FFF]/g) || []).length;
      if (cjkLen < 6) continue;
      if (computeMantraDensity(cleaned) < 0.15) continue;
      results.push({
        fascicle,
        dataId,
        paranum: blk.paranum,
        baseParanum: blk.baseParanum,
        classicalChinese: cleaned.slice(0, 3200),
        wonjuNotes: blk.wonjuNotes.slice(0, 40),
      });
    }
  }
  return results;
}

// ============================================================================
// Interlinear Korean Hangul Mantra Extractor (Strictly Isolated From Chinese!)
// ============================================================================

const KOREAN_PROSE_END_RE =
  /(?:이다|이라|했다|였다|한다|된다|있다|없다|셨다|겠다|었다|았다|니라|입니다|습니다|외우고|외운다|대명을|중생|보호|다음과|같은|보리수|위해서|이상은|주문을|주문은|말하였다|설하였다|염송|독송|지송|수행|공덕|성취|께서|에게|에서|으로|까지|부터|처럼|보다|들이|들은|하는|하여|하고|하며|는데|지만|므로|때에|부처님|보살께서|세존이시여|말씀|이와 같이|하였다|있었다|되었다|않았다|아니라|그리고|그러나|이때|그때|나무$)/;

const KOREAN_PARTICLE_PROSE_RE =
  /(?:을|를|은|는|에서|에게|으로|까지|부터|처럼|보다|들이|들은|하는|하여|하고|하며|는데|지만|므로|께서)\s/;

// Blocks modern Korean translated gāthā / ritual verse / prose lines from ever gluing onto Hangul mantra runs
const KOREAN_GATHA_PROSE_RE =
  /(?:이것이|저것이|그것이|다음에|마땅히|갖가지|온갖|모든\s|지니고|있던|장애|경례|드리며|삼마지|들어$|나아가|금강보|점차|호상인|시방불|뛰어나|한없이|많은|께\s|으며|이며|라며|하며|되며|시며|지며|하던|되던|는$|은$|을$|를$|이니$|리며$|하고$|하여$|에서|으로|까지|부터|처럼|보다)/;

const HANGUL_SANSKRIT_CUES_RE =
  /(?:나모|나막|바가바|다냐타|다야타|옴|사바하|사바아|스바하|살바|사르바|다타가다|아바라|마하|살타|바아라|바즈라|훔|팟|반다|비슏|소도|몯다|아딛|모디사다|가로니|갈제|바라갈제|바다몌|전단마니|훔바닥)/g;

const KOREAN_TITLE_OR_COLOPHON_RE =
  /(?:^[-•]\s*|(?:경|의궤|신주경|다라니경|주경|보살경|한역|번역)(?:\s*(?:상권|중권|하권|권\s*\d*))?$)/;

function countHangulSanskritCues(line) {
  if (!line) return 0;
  HANGUL_SANSKRIT_CUES_RE.lastIndex = 0;
  return (line.match(HANGUL_SANSKRIT_CUES_RE) || []).length;
}

function isPureHangulMantraLine(line, allowShort = false) {
  // Reject ANY Hanja, brackets, quotes, digits, or sentence punctuation ([.?!,·ㆍ]) anywhere inside!
  if (!line || /[\u4E00-\u9FFF()（）\[\]{}｛｝“”‘’"'.?!,·ㆍ\d]/.test(line)) return false;
  if (KOREAN_PROSE_END_RE.test(line)) return false;
  if (KOREAN_TITLE_OR_COLOPHON_RE.test(line)) return false;
  const hangulCount = (line.match(/[\uAC00-\uD7A3]/g) || []).length;
  return hangulCount >= (allowShort ? 2 : 6);
}

function isInterlinearHanjaLine(line, allowShort = false) {
  if (!line) return false;
  // Reject parenthesized Hanja sūtra titles like "(觀世音菩薩秘密藏如意輪陀羅尼神呪經)" or colophon titles
  if (/[()（）]/.test(line)) return false;
  if (/(?:經|儀軌|品|卷|譯|論|疏|記)[上中下]?$/.test(line.trim())) return false;
  const hangulCount = (line.match(/[\uAC00-\uD7A3]/g) || []).length;
  if (hangulCount > 0) return false;
  const cjkCount = (line.match(/[\u4E00-\u9FFF]/g) || []).length;
  if (cjkCount < (allowShort ? 2 : 6)) return false;
  const punct = (line.match(/[。？！“”‘’]/g) || []).length;
  return punct <= 1;
}

/**
 * Extract structured Hangul mantra runs from a KABC `dt.ko` block, preserving each run's
 * paired interlinear echoed Hanja lines (`echoedHanja`) for deterministic CJK 3-gram alignment.
 */
function extractHangulMantrasFromKoBlock(rawKoHtml, baseParanum = '') {
  let cleanedHtml = String(rawKoHtml || '');
  // Resolve KABC gaiji spans (<span data-xsl-tag="파자">...</span>) before tag stripping
  cleanedHtml = cleanedHtml.replace(/<span\b[^>]*data-xsl-tag=['"]파자['"][^>]*>([\s\S]*?)<\/span>/gi, (_, inner) => {
    const trimmed = inner.replace(/<[^>]+>/g, '').trim();
    if (/^\([^)]+\)$/.test(trimmed)) return resolveKabcGaiji(`▼${trimmed}`);
    return resolveKabcGaiji(trimmed);
  });
  cleanedHtml = stripTaggedSpans(cleanedHtml, /data-jusok-type=['"]원주['"]/i);
  cleanedHtml = stripTaggedSpans(cleanedHtml, /data-jusok-type=['"]각주['"]/i);
  cleanedHtml = stripTaggedSpans(cleanedHtml, /\bclass=['"][^'"]*para_line[^'"]*['"]/i);
  cleanedHtml = cleanedHtml
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(/<\/(?:p|div)>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  const text = stripPuaAndCompat(decodeHtmlEntities(resolveKabcGaiji(cleanedHtml)));
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const runs = [];
  let currentRun = [];
  let currentHanja = [];
  let inInterlinear = false;

  const flushRun = () => {
    if (currentRun.length > 0) {
      const hangul = currentRun.join(' ').replace(/\s+/g, ' ').trim();
      const echoedHanja = finalizeClassicalChineseMantra(currentHanja.join(''));
      if (hangul.length >= 6) {
        runs.push({ hangul, echoedHanja, baseParanum, runIndex: 0 });
      }
      currentRun = [];
      currentHanja = [];
      inInterlinear = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nextLine = lines[i + 1] || '';

    // Allow short final interlinear Hangul/Hanja pairs (e.g. "반사바 하" / "泮莎婆呵") when continuing a mantra run
    if (isPureHangulMantraLine(line, inInterlinear) && isInterlinearHanjaLine(nextLine, inInterlinear)) {
      currentRun.push(line);
      currentHanja.push(nextLine);
      inInterlinear = true;
      i++; // skip paired Hanja echo line
      continue;
    }

    // Strict unpaired trailing-line continuation: ONLY when line carries >= 1 unambiguous Sanskrit-in-Hangul cue
    // AND passes ALL Korean prose & gāthā filters (eliminates ALL Korean gāthā/narrative prose leaks!)
    if (
      inInterlinear &&
      isPureHangulMantraLine(line, false) &&
      !KOREAN_PARTICLE_PROSE_RE.test(line) &&
      !KOREAN_GATHA_PROSE_RE.test(line) &&
      countHangulSanskritCues(line) >= 1
    ) {
      currentRun.push(line);
      continue;
    }

    flushRun();

    // Standalone pure-Hangul mantra line with >= 2 unambiguous Sanskrit-in-Hangul cues and ZERO Korean prose/gāthā
    if (
      isPureHangulMantraLine(line, false) &&
      !KOREAN_PARTICLE_PROSE_RE.test(line) &&
      !KOREAN_GATHA_PROSE_RE.test(line) &&
      countHangulSanskritCues(line) >= 2
    ) {
      runs.push({ hangul: line, echoedHanja: '', baseParanum, runIndex: 0 });
    }
  }
  flushRun();

  return runs;
}

// ============================================================================
// Variant-Normalized Echoed-Hanja CJK N-Gram Hangul-to-Chinese Aligner
// ============================================================================

const KABC_CJK_ALIGN_VARIANT_MAP = new Map([
  ['毗', '毘'],
  ['隷', '隸'],
  ['陁', '陀'],
  ['麽', '麼'],
  ['咤', '吒'],
  ['𤙖', '吽'],
  ['呵', '訶'],
  ['嚩', '縛'],
  ['囇', '麗'],
  ['㘑', '麗'],
  ['唎', '利'],
  ['哩', '利'],
  ['囉', '羅'],
  ['𡀔', '羅'],
  ['跢', '多'],
  ['哆', '多'],
  ['嚲', '多'],
  ['羝', '底'],
  ['帝', '底'],
  ['莎', '娑'],
  ['縒', '娑'],
  ['娜', '那'],
  ['抳', '尼'],
  ['膩', '尼'],
  ['儞', '尼'],
  ['你', '尼'],
  ['𩕳', '尼'],
  ['詑', '他'],
  ['㧊', '泮'],
  ['癹', '泮'],
  ['鉢', '缽'],
  ['盧', '嚧'],
  ['眞', '真'],
  ['呪', '咒'],
  ['蘇', '酥'],
  ['皤', '婆'],
  ['㗚', '栗'],
  ['駄', '馱'],
  ['蘗', '蘖'],
]);

// Unwrapped inline phonetic/counting markers frequently left bare in KABC dt.ko echoed Hanja lines
const ECHOED_HANJA_INLINE_MARKER_RE =
  /(?:二合|三合|四合|上聲|去聲|平聲|入聲|上音|去音|平音|入音|鼻聲|半音|重呼?|輕呼?|長呼?|短呼?|重乎|轉舌|彈舌|[一二三四五六七八九十百]+句|引)/g;

function stripEchoedHanjaInlineMarkers(str) {
  return String(str || '').replace(ECHOED_HANJA_INLINE_MARKER_RE, '');
}

function normalizeKabcCjkForAlign(str) {
  const cjk = String(str || '').match(/[\u4E00-\u9FFF\u3400-\u4DBF\u{20000}-\u{2FA1F}]/gu) || [];
  return cjk.map((ch) => KABC_CJK_ALIGN_VARIANT_MAP.get(ch) || ch).join('');
}

function buildCharNgrams(s, n) {
  const grams = new Set();
  for (let i = 0; i <= s.length - n; i++) {
    grams.add(s.slice(i, i + n));
  }
  return grams;
}

function hasHeadTrigramOverlap(a, b) {
  const headA = a.slice(0, 20);
  const headB = b.slice(0, 28);
  if (headA.length < 3 || headB.length < 3) {
    return headA.length >= 2 && headB.includes(headA.slice(0, 2));
  }
  const gA = buildCharNgrams(headA, 3);
  const gB = buildCharNgrams(headB, 3);
  for (const g of gA) {
    if (gB.has(g)) return true;
  }
  return false;
}

function scoreEchoedHanjaMatch(echoedHanja, classicalChinese) {
  const a = normalizeKabcCjkForAlign(stripEchoedHanjaInlineMarkers(echoedHanja));
  const b = normalizeKabcCjkForAlign(classicalChinese);
  if (a.length < 3 || b.length < 3) {
    return { containment: 0, score: 0, aLen: a.length, bLen: b.length };
  }

  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);
  // Always use strict 3-grams for mantras >= 6 CJK chars (prevents 2-gram prefix collisions like 唵嚩日囉 / 唵跛娜麽)
  const n = minLen < 6 ? 2 : 3;
  const gramsA = buildCharNgrams(a, n);
  const gramsB = buildCharNgrams(b, n);
  if (gramsA.size === 0 || gramsB.size === 0) {
    return { containment: 0, score: 0, aLen: a.length, bLen: b.length };
  }

  let shared = 0;
  for (const g of gramsA) {
    if (gramsB.has(g)) shared++;
  }
  if (shared === 0) {
    return { containment: 0, score: 0, aLen: a.length, bLen: b.length };
  }

  const contA = shared / gramsA.size;
  const contB = shared / gramsB.size;
  let containment = Math.max(contA, contB);

  // Short echoed-Hanja guard: reject weak prefix-only collisions (e.g. generic 4-char 唵嚩日囉 / 唵跛娜麽)
  if (a.length <= 14 && contA < 0.50) {
    return { containment: 0, score: 0, aLen: a.length, bLen: b.length };
  }

  // Asymmetric length guard: if one side covers < 20% of the other, require verified head match & strong containment
  if (contA < 0.20 || contB < 0.20) {
    const headMatches = hasHeadTrigramOverlap(a, b);
    const lenRatio = minLen / maxLen;
    if (!headMatches || containment < 0.50 || (lenRatio < 0.15 && !(containment >= 0.70 && a.slice(0, 4) === b.slice(0, 4)))) {
      return { containment: 0, score: 0, aLen: a.length, bLen: b.length };
    }
  }

  const jaccard = shared / (gramsA.size + gramsB.size - shared);
  let bonus = 0.08 * jaccard;
  if (a.length >= 3 && b.length >= 3 && a.slice(0, 3) === b.slice(0, 3)) bonus += 0.05;
  if (a.length >= 3 && b.length >= 3 && a.slice(-3) === b.slice(-3)) bonus += 0.04;

  return { containment, score: containment + bonus, aLen: a.length, bLen: b.length };
}

function standaloneOpenerAgrees(hangul, classicalChinese) {
  const h = String(hangul || '').replace(/\s+/g, '');
  const zh = String(classicalChinese || '').replace(/\s+/g, '');
  if (/^옴/.test(h) && /^唵/.test(zh)) return true;
  if (/^(?:나모|나무|나막)/.test(h) && /^(?:南無|南謨|南牟|娜牟|那謨|娜莫|曩謨|曩莫|納謨|納莫)/.test(zh)) return true;
  if (/^(?:다냐타|다야타|다댜타)/.test(h) && /^(?:怛姪他|怛你也他|怛咥他|怛地他|哆姪他)/.test(zh)) return true;
  if (/^갈제/.test(h) && /^竭帝/.test(zh)) return true;
  if (/^바가바/.test(h) && /^(?:婆伽嚩|薄伽梵|婆誐嚩)/.test(zh)) return true;
  return false;
}

function alignHangulRunsToMantras(mantras, runs, isMultiBlock) {
  if (mantras.length === 0 || runs.length === 0) return;

  const usedMantras = new Set();
  const usedRuns = new Set();
  const assignedRunIdxByMantra = new Map();

  // Phase 1: Variant-normalized echoed-Hanja n-gram matching (global best-first, 1-to-1)
  const candidates = [];
  for (let mIdx = 0; mIdx < mantras.length; mIdx++) {
    const m = mantras[mIdx];
    const mNum = parseInt(m.baseParanum, 10);

    for (let rIdx = 0; rIdx < runs.length; rIdx++) {
      const r = runs[rIdx];
      if (!r.echoedHanja) continue;

      const { containment, score } = scoreEchoedHanjaMatch(r.echoedHanja, m.classicalChinese);
      if (containment < 0.25) continue;

      let priorityScore = score;
      let tier = 0;
      if (isMultiBlock) {
        const rNum = parseInt(r.baseParanum, 10);
        const paraDiff = Number.isFinite(mNum) && Number.isFinite(rNum) ? Math.abs(rNum - mNum) : 999;
        if (paraDiff <= 2) {
          // Tier 0: exact (0), +1/-1 shift (e.g. K0426 f7 0015T <-> 0016R), or ±2 shift
          tier = 0;
          priorityScore += 1.0 - paraDiff * 0.03;
        } else {
          // Tier 1: distant fascicle match (require slightly higher confidence >= 0.35)
          if (containment < 0.35) continue;
          tier = 1;
          priorityScore -= Math.min(0.2, paraDiff * 0.002);
        }
      } else {
        // Single-block page: slight monotonic position affinity for identical repeated mantras
        const relDiff = Math.abs(mIdx / Math.max(1, mantras.length) - rIdx / Math.max(1, runs.length));
        priorityScore += 0.03 * (1 - relDiff);
      }

      candidates.push({ mIdx, rIdx, tier, containment, priorityScore });
    }
  }

  candidates.sort(
    (a, b) =>
      a.tier - b.tier ||
      b.priorityScore - a.priorityScore ||
      b.containment - a.containment ||
      a.mIdx - b.mIdx ||
      a.rIdx - b.rIdx
  );

  for (const cand of candidates) {
    if (usedMantras.has(cand.mIdx) || usedRuns.has(cand.rIdx)) continue;
    usedMantras.add(cand.mIdx);
    usedRuns.add(cand.rIdx);
    assignedRunIdxByMantra.set(cand.mIdx, [cand.rIdx]);
  }

  // Phase 1b: Merge immediately consecutive unused split pieces belonging to the SAME long mantra
  for (const [mIdx, assignedIndices] of assignedRunIdxByMantra.entries()) {
    const m = mantras[mIdx];
    const mNormLen = normalizeKabcCjkForAlign(m.classicalChinese).length;
    let coveredLen = assignedIndices.reduce((acc, idx) => acc + normalizeKabcCjkForAlign(runs[idx].echoedHanja).length, 0);

    let lastIdx = assignedIndices[assignedIndices.length - 1];
    while (lastIdx + 1 < runs.length && !usedRuns.has(lastIdx + 1) && coveredLen < mNormLen * 0.9) {
      const nextRun = runs[lastIdx + 1];
      if (!nextRun.echoedHanja) break;
      if (isMultiBlock && nextRun.baseParanum !== runs[lastIdx].baseParanum) break;
      const { containment } = scoreEchoedHanjaMatch(nextRun.echoedHanja, m.classicalChinese);
      if (containment < 0.25) break;
      assignedIndices.push(lastIdx + 1);
      usedRuns.add(lastIdx + 1);
      coveredLen += normalizeKabcCjkForAlign(nextRun.echoedHanja).length;
      lastIdx++;
    }

    const joinedHangul = assignedIndices
      .map((idx) => runs[idx].hangul)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (joinedHangul.length >= 6) {
      m.hangulReading = joinedHangul.slice(0, 1200);
    }
  }

  // Phase 2: Rare standalone fallback (empty echoedHanja) ONLY on multi-block exact baseParanum
  // with proportional syllable count (0.4x–2.5x) AND verified opening syllable agreement!
  if (isMultiBlock) {
    for (let mIdx = 0; mIdx < mantras.length; mIdx++) {
      if (usedMantras.has(mIdx)) continue;
      const m = mantras[mIdx];
      const zhLen = normalizeKabcCjkForAlign(m.classicalChinese).length;
      if (zhLen < 4) continue;

      for (let rIdx = 0; rIdx < runs.length; rIdx++) {
        if (usedRuns.has(rIdx)) continue;
        const r = runs[rIdx];
        if (r.echoedHanja) continue;
        if (!m.baseParanum || r.baseParanum !== m.baseParanum) continue;

        const hangulSyllables = (r.hangul.match(/[\uAC00-\uD7A3]/g) || []).length;
        const ratio = hangulSyllables / zhLen;
        if (ratio < 0.4 || ratio > 2.5) continue;
        if (!standaloneOpenerAgrees(r.hangul, m.classicalChinese)) continue;

        usedMantras.add(mIdx);
        usedRuns.add(rIdx);
        m.hangulReading = r.hangul.slice(0, 1200);
        break;
      }
    }
  }
}

function extractTranslatorFromBlocks(koFirstText, chFirstText) {
  const koLines = String(koFirstText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const line of koLines.slice(0, 8)) {
    const m = line.match(/([^\s(]+)\s*\(([^)]+)\)\s*한역/);
    if (m) {
      return stripPuaAndCompat(`${m[2]} (${m[1]})`).trim();
    }
  }
  const chHead = String(chFirstText || '').slice(0, 120);
  const mCh = chHead.match(/((?:大唐|唐|宋|姚秦|後秦|東晉|梁|陳|隋|元魏|北涼|吳|西晉|失譯)[^。\n]{0,20}譯)/);
  if (mCh) {
    return stripPuaAndCompat(mCh[1]).trim();
  }
  return '高丽大藏经再雕本（海印寺木刻原典）';
}

function parseKabcFascicleHtml(html, fascicle, dataId) {
  const lineIds = [];
  const lineRe = /class=['"][^'"]*para_line[^'"]*['"][^>]*>([^<]+)</gi;
  let lm;
  while ((lm = lineRe.exec(html)) !== null) {
    const lid = stripPuaAndCompat(lm[1]).trim();
    if (lid) lineIds.push(lid);
  }

  const chBlocks = [];
  const koBlocks = [];
  const dtRe = /<dt\b([^>]*)>([\s\S]*?)<\/dt>/gi;
  let dm;
  while ((dm = dtRe.exec(html)) !== null) {
    const attrs = dm[1];
    const body = dm[2];
    const paranum = attrs.match(/data-xsl-paranum=['"]([^'"]+)['"]/i)?.[1] || '';
    const baseParanum = paranum.replace(/[RT]$/i, '');
    const isCh = /\bclass=['"][^'"]*\bch\b/i.test(attrs) || /data-xsl-type=['"]원문['"]/i.test(attrs);
    const isKo = /\bclass=['"][^'"]*\bko\b/i.test(attrs) || /data-xsl-type=['"]번역문['"]/i.test(attrs);

    if (isCh) {
      const cleaned = cleanKabcChineseFragment(body);
      chBlocks.push({ paranum, baseParanum, text: cleaned.text, wonjuNotes: cleaned.wonjuNotes });
    } else if (isKo) {
      koBlocks.push({ paranum, baseParanum, rawHtml: body });
    }
  }

  const allKoHangulRuns = [];
  let koFirstText = '';
  koBlocks.forEach((kb, idx) => {
    if (idx === 0) {
      koFirstText = stripPuaAndCompat(decodeHtmlEntities(kb.rawHtml.replace(/<br\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, '')));
    }
    const runs = extractHangulMantrasFromKoBlock(kb.rawHtml, kb.baseParanum);
    for (const run of runs) {
      run.runIndex = allKoHangulRuns.length;
      allKoHangulRuns.push(run);
    }
  });

  const chFirstText = chBlocks[0]?.text || '';
  const translatorZh = extractTranslatorFromBlocks(koFirstText, chFirstText);

  let mantras = [];
  if (chBlocks.length > 1) {
    mantras = extractMultiBlockMantras(chBlocks, fascicle, dataId);
    alignHangulRunsToMantras(mantras, allKoHangulRuns, true);
  } else if (chBlocks.length === 1) {
    mantras = extractSingleBlockMantras(chBlocks[0], fascicle, dataId);
    alignHangulRunsToMantras(mantras, allKoHangulRuns, false);
  }

  const openingExcerpt = finalizeClassicalChineseMantra(
    chBlocks
      .slice(0, 4)
      .map((b) => b.text)
      .join(' ')
  ).slice(0, 400);

  return {
    lineIds,
    translatorZh,
    mantras,
    openingExcerpt,
    hangulCount: allKoHangulRuns.length,
  };
}

// ============================================================================
// KABC Tree Enumeration (bookName + subject + depth=2)
// ============================================================================

const CORE_TITLE_RE =
  /陀羅尼|陁羅尼|眞言|真言|呪|咒|儀軌|曼[荼陀拏茶]羅|秘密|祕密|悉曇|梵讚|念誦|金剛頂|佛頂|다라니|진언|의궤|만다라/;
const YOGA_TANTRIC_RE = /(?:金剛頂.*瑜伽|瑜伽.*(?:儀軌|念誦|大敎王|大教王|壇法|成就|十八會))/;
const ESOTERIC_SUBJECT_RE = /밀교|진언|다라니|만다라|신주|호신주|주술|의궤|관정|수인|호마|범자/;

function parseBookNameTitleAttr(rawTitle, kId) {
  const cleaned = stripPuaAndCompat(decodeHtmlEntities(rawTitle)).replace(/\s*-\s*K\d+\s*$/i, '').trim();
  // Format typically: "관세음보살비밀장여의륜다라니신주경(觀世音菩薩秘密藏如意輪陀羅尼神呪經)"
  const parenMatches = [...cleaned.matchAll(/\(([^)]+)\)/g)];
  let titleZh = '';
  let titleKo = cleaned;
  for (let i = parenMatches.length - 1; i >= 0; i--) {
    const inside = parenMatches[i][1].trim();
    if (/[\u4E00-\u9FFF]/.test(inside)) {
      titleZh = inside;
      titleKo = (cleaned.slice(0, parenMatches[i].index) + cleaned.slice(parenMatches[i].index + parenMatches[i][0].length))
        .replace(/\s+/g, ' ')
        .trim();
      break;
    }
  }
  if (!titleZh) titleZh = cleaned || kId;
  if (!titleKo) titleKo = titleZh;
  return { titleKo, titleZh };
}

async function fetchKabcBookCatalog() {
  console.log('[DB25/F12] Fetching Dongguk KABC bookName tree (all 1,514 K-scriptures)...');
  const url = 'https://kabc.dongguk.edu/content/treeAjax?itemId=ABC_IT&cate=bookName&depth=1&upPath=Z&dataId=';
  const { body } = await fetchKabcCached('db25/kabc/tree_bookName.html', url);

  const catalog = new Map();
  const liRe = /<li\b[^>]*data-code=['"](ABC_IT_K(\d+))['"][^>]*>[\s\S]*?<i\b[^>]*title=['"]([^'"]*)['"]/gi;
  let m;
  while ((m = liRe.exec(body)) !== null) {
    const kId = `K${m[2].padStart(4, '0')}`;
    if (catalog.has(kId)) continue;
    const { titleKo, titleZh } = parseBookNameTitleAttr(m[3], kId);
    catalog.set(kId, { kId, dataCode: m[1], titleKo, titleZh });
  }
  console.log(`[DB25/F12] Parsed ${catalog.size} KABC bookName scriptures.`);
  return catalog;
}

async function fetchKabcSubjectEsotericKs() {
  console.log('[DB25/F12] Fetching Dongguk KABC subject taxonomy (depth=0, EMPTY upPath=)...');
  const rootUrl = 'https://kabc.dongguk.edu/content/treeAjax?itemId=ABC_IT&cate=subject&depth=0&upPath=&dataId=';
  const { body: rootHtml } = await fetchKabcCached('db25/kabc/tree_subject_root.html', rootUrl);

  const subjectNodes = [];
  const seenUrls = new Set();
  const nodeRe = /<li\b[^>]*data-url\s*=\s*['"]([^'"]+)['"][^>]*>\s*<i\b[^>]*title\s*=\s*['"]([^'"]+)['"]/gi;
  let m;
  while ((m = nodeRe.exec(rootHtml)) !== null) {
    const dataUrl = decodeHtmlEntities(m[1]).trim();
    const label = stripPuaAndCompat(decodeHtmlEntities(m[2])).trim();
    if (dataUrl && ESOTERIC_SUBJECT_RE.test(label) && !seenUrls.has(dataUrl)) {
      seenUrls.add(dataUrl);
      subjectNodes.push({ label, dataUrl });
    }
  }

  console.log(`[DB25/F12] Found ${subjectNodes.length} esoteric subject taxonomy nodes; harvesting child K-IDs...`);
  const bySubject = new Set();

  await runPool(
    subjectNodes,
    3,
    async (node, idx) => {
      const fullUrl = node.dataUrl.startsWith('http')
        ? node.dataUrl
        : `https://kabc.dongguk.edu/content/treeAjax${node.dataUrl.startsWith('?') ? node.dataUrl : `?${node.dataUrl}`}`;
      const { body: childHtml } = await fetchKabcCached(`db25/kabc/subject_node_${idx}.html`, fullUrl);
      const kMatches = childHtml.matchAll(/ABC_IT_K(\d+)/g);
      for (const km of kMatches) {
        bySubject.add(`K${km[1].padStart(4, '0')}`);
      }
      const subUrlRe = /data-url\s*=\s*['"](\?itemId=ABC_IT&amp;cate=subject[^'"]+|\?itemId=ABC_IT&cate=subject[^'"]+)['"]/gi;
      let sm;
      let subIdx = 0;
      while ((sm = subUrlRe.exec(childHtml)) !== null) {
        const subUrl = `https://kabc.dongguk.edu/content/treeAjax${decodeHtmlEntities(sm[1])}`;
        try {
          const { body: subHtml } = await fetchKabcCached(`db25/kabc/subject_node_${idx}_sub_${subIdx++}.html`, subUrl);
          for (const km2 of subHtml.matchAll(/ABC_IT_K(\d+)/g)) {
            bySubject.add(`K${km2[1].padStart(4, '0')}`);
          }
        } catch {
          // ignore empty nested sub-node
        }
      }
    },
    100
  );

  console.log(`[DB25/F12] Esoteric subject taxonomy yielded ${bySubject.size} unique K-IDs.`);
  return { bySubject, subjectNodeCount: subjectNodes.length };
}

// ============================================================================
// TypeScript Definitions & Master Entrypoint for DB25
// ============================================================================

const DB25_TS_TYPES = `export interface KoryoMantraWitness {
  id: string;
  fascicle: number;
  dataId: string;
  paranum: string;
  classicalChinese: string;
  wonjuNotes: string[];
  hangulReading?: string;
}

export interface KoryoScriptureRecord {
  id: string;
  kId: string;
  titleZh: string;
  titleKo: string;
  sanskritTitle?: string;
  translatorZh: string;
  fascicleCount: number;
  fasciclesFetched: number;
  woodblockRange: string;
  taishoIds: string[];
  tohokuIds: string[];
  nanjioIds: string[];
  selectionSources: Array<'title' | 'taisho_t18_21' | 'subject'>;
  kabcViewUrl: string;
  woodblockViewerUrl: string;
  lancasterUrl: string;
  mantras: KoryoMantraWitness[];
  excerptZh: string;
}

export interface Db25KoryoTripitakaCorpus {
  databaseId: 'db25_koryo_tripitaka';
  generatedAtUtc: string;
  probeDateUtc: string;
  haeinsaRitkProbe: {
    host: string;
    resolvedIps: string[];
    resolvedIp: string;
    isParked: boolean;
    probeDateUtc: string;
    status: 'replaced-by-mirror';
    notes: string;
  };
  stats: {
    totalKabcCanonScriptures: number;
    esotericSubjectNodesCount: number;
    selectedEsotericScriptures: number;
    excludedMegaTreatisesCount: number;
    totalFasciclesFetched: number;
    scripturesWithExtractedMantras: number;
    totalMantraWitnesses: number;
    totalHangulReadings: number;
    lancasterTaishoMapped: number;
    lancasterTohokuMapped: number;
    lancasterSanskritMapped: number;
  };
  records: KoryoScriptureRecord[];
}`;

export async function runFetchDb25() {
  const probeDateUtc = getProbeDateUtc();
  const haeinsaProbe = await probeHaeinsaRitkDns();
  const lancasterMap = await fetchLancasterConcordance();
  const bookCatalog = await fetchKabcBookCatalog();
  const { bySubject, subjectNodeCount } = await fetchKabcSubjectEsotericKs();

  // Build candidate K-scripture selection union: byTitle ∪ byTaisho18_21 ∪ bySubject
  const selectionMap = new Map();
  const addSelection = (kId, reason) => {
    if (!bookCatalog.has(kId)) return;
    if (!selectionMap.has(kId)) selectionMap.set(kId, new Set());
    selectionMap.get(kId).add(reason);
  };

  for (const [kId, book] of bookCatalog.entries()) {
    const combined = `${book.titleZh} ${book.titleKo}`;
    if (CORE_TITLE_RE.test(combined) || YOGA_TANTRIC_RE.test(combined)) {
      addSelection(kId, 'title');
    }
    const lanc = lancasterMap.get(kId);
    if (lanc?.isTaishoT18T21) {
      addSelection(kId, 'taisho_t18_21');
    }
    if (bySubject.has(kId)) {
      addSelection(kId, 'subject');
    }
  }

  const candidateKs = Array.from(selectionMap.keys()).sort();
  console.log(
    `[DB25/F12] Candidate K-scripture union = ${candidateKs.length}; fetching depth=2 fascicle lists...`
  );

  const fascicleLists = new Map();
  const excludedMegaTreatises = [];

  await runPool(
    candidateKs,
    4,
    async (kId) => {
      const url = `https://kabc.dongguk.edu/content/treeAjax?itemId=ABC_IT&cate=bookName&depth=2&upPath=Z&dataId=ABC_IT_${kId}`;
      const { body } = await fetchKabcCached(`db25/kabc/tree/${kId}.html`, url);
      const leafIds = [];
      const seenLeaf = new Set();
      for (const lm of body.matchAll(/data-code=['"](ABC_IT_K\d+_T_\d+)['"]/g)) {
        if (!seenLeaf.has(lm[1])) {
          seenLeaf.add(lm[1]);
          leafIds.push(lm[1]);
        }
      }

      const hasNestedRollGroups = /data-code=['"]ABC_IT_K\d+:\d+['"]/.test(body);
      const isT18T21 = selectionMap.get(kId).has('taisho_t18_21');

      if (!isT18T21 && (hasNestedRollGroups || leafIds.length > 30)) {
        excludedMegaTreatises.push({ kId, fascicles: hasNestedRollGroups ? 51 : leafIds.length });
        return;
      }

      fascicleLists.set(kId, leafIds.length > 0 ? leafIds : [`ABC_IT_${kId}_T_001`]);
    },
    40
  );

  const targetKs = Array.from(fascicleLists.keys()).sort();
  const allFascicleTasks = [];
  for (const kId of targetKs) {
    const list = fascicleLists.get(kId);
    list.forEach((dataId, idx) => {
      const fMatch = dataId.match(/_T_(\d+)$/);
      const fascicle = fMatch ? parseInt(fMatch[1], 10) : idx + 1;
      allFascicleTasks.push({ kId, fascicle, dataId });
    });
  }

  console.log(
    `[DB25/F12] Selected ${targetKs.length} target esoteric K-scriptures (excluded ${excludedMegaTreatises.length} non-T18-21 mega-treatises >30 rolls). Fetching ${allFascicleTasks.length} fascicle HTML pages (concurrency=3)...`
  );

  let fascDone = 0;
  let fascCacheHits = 0;
  const parsedByKId = new Map(targetKs.map((kId) => [kId, []]));

  await runPool(
    allFascicleTasks,
    3,
    async (task) => {
      const url = `https://kabc.dongguk.edu/content/view?itemId=ABC_IT&dataId=${task.dataId}`;
      const { body, fromCache } = await fetchKabcCached(`db25/kabc/view/${task.dataId}.html`, url);
      if (fromCache) fascCacheHits++;
      else await sleep(120);
      const parsed = parseKabcFascicleHtml(body, task.fascicle, task.dataId);
      parsedByKId.get(task.kId).push({ ...task, parsed });

      fascDone++;
      if (fascDone % 100 === 0 || fascDone === allFascicleTasks.length) {
        console.log(
          `[DB25/F12] Fascicles fetched: ${fascDone}/${allFascicleTasks.length} (cacheHits=${fascCacheHits})`
        );
      }
    },
    0
  );

  // Assemble lossless KoryoScriptureRecord[]
  const records = [];
  let scripturesWithExtractedMantras = 0;
  let totalMantraWitnesses = 0;
  let totalHangulReadings = 0;
  let lancasterTaishoMapped = 0;
  let lancasterTohokuMapped = 0;
  let lancasterSanskritMapped = 0;

  for (const kId of targetKs) {
    const book = bookCatalog.get(kId);
    const lanc = lancasterMap.get(kId);
    const fascResults = (parsedByKId.get(kId) || []).sort((a, b) => a.fascicle - b.fascicle);
    const firstDataId = fascResults[0]?.dataId || `ABC_IT_${kId}_T_001`;

    const allLineIds = [];
    const allMantras = [];
    let translatorZh = '';
    let excerptZh = '';

    for (const fr of fascResults) {
      allLineIds.push(...fr.parsed.lineIds);
      if (!translatorZh && fr.parsed.translatorZh) translatorZh = fr.parsed.translatorZh;
      if (!excerptZh && fr.parsed.openingExcerpt) excerptZh = fr.parsed.openingExcerpt;

      fr.parsed.mantras.forEach((m, idx) => {
        const witness = {
          id: `${kId}-f${fr.fascicle}-m${idx + 1}`,
          fascicle: m.fascicle,
          dataId: m.dataId,
          paranum: m.paranum,
          classicalChinese: m.classicalChinese,
          wonjuNotes: m.wonjuNotes,
        };
        if (m.hangulReading) {
          witness.hangulReading = m.hangulReading;
          totalHangulReadings++;
        }
        allMantras.push(witness);
      });
    }

    if (allMantras.length > 0) {
      scripturesWithExtractedMantras++;
      totalMantraWitnesses += allMantras.length;
    }

    const woodblockRange =
      allLineIds.length === 0
        ? ''
        : allLineIds.length === 1
          ? allLineIds[0]
          : `${allLineIds[0]}..${allLineIds[allLineIds.length - 1]}`;

    const taishoIds = lanc?.taishoIds || [];
    const tohokuIds = lanc?.tohokuIds || [];
    const nanjioIds = lanc?.nanjioIds || [];
    const sanskritTitle = lanc?.sanskritTitle || undefined;

    if (taishoIds.length > 0) lancasterTaishoMapped++;
    if (tohokuIds.length > 0) lancasterTohokuMapped++;
    if (sanskritTitle) lancasterSanskritMapped++;

    const kNumLower = kId.toLowerCase(); // k0296
    const rec = {
      id: kId,
      kId,
      titleZh: book.titleZh,
      titleKo: book.titleKo,
      translatorZh: translatorZh || '高丽大藏经再雕本（海印寺木刻原典）',
      fascicleCount: fascicleLists.get(kId)?.length || 1,
      fasciclesFetched: fascResults.length,
      woodblockRange,
      taishoIds,
      tohokuIds,
      nanjioIds,
      selectionSources: Array.from(selectionMap.get(kId)).sort(),
      kabcViewUrl: `https://kabc.dongguk.edu/content/view?itemId=ABC_IT&dataId=${firstDataId}`,
      woodblockViewerUrl: `https://kabc.dongguk.edu/viewer/view?dataId=${firstDataId}`,
      lancasterUrl: `http://www.acmuller.net/descriptive_catalogue/files/${kNumLower}.html`,
      mantras: allMantras,
      excerptZh: allMantras.length === 0 ? excerptZh : excerptZh.slice(0, 160),
    };
    if (sanskritTitle) rec.sanskritTitle = sanskritTitle;
    records.push(rec);
  }

  const payload = {
    databaseId: 'db25_koryo_tripitaka',
    generatedAtUtc: new Date().toISOString(),
    probeDateUtc,
    haeinsaRitkProbe: {
      ...haeinsaProbe,
      status: 'replaced-by-mirror',
      notes:
        'Live DNS verified: kb.sutra.re.kr / sutra.re.kr / www.sutra.re.kr resolve to parked IP 104.247.81.99 and time out on HTTP/HTTPS; ebti.dongguk.edu is NXDOMAIN. Authoritatively replaced by Dongguk Univ. KABC Digital Tripitaka Koreana (https://kabc.dongguk.edu/content/list?itemId=ABC_IT) + Lancaster Descriptive Catalogue (http://www.acmuller.net/descriptive_catalogue/).',
    },
    stats: {
      totalKabcCanonScriptures: bookCatalog.size,
      esotericSubjectNodesCount: subjectNodeCount,
      selectedEsotericScriptures: records.length,
      excludedMegaTreatisesCount: excludedMegaTreatises.length,
      totalFasciclesFetched: allFascicleTasks.length,
      scripturesWithExtractedMantras,
      totalMantraWitnesses,
      totalHangulReadings,
      lancasterTaishoMapped,
      lancasterTohokuMapped,
      lancasterSanskritMapped,
    },
    records,
  };

  const jsonRes = writeCheckedJson('db25_koryo_tripitaka.json', payload);
  const tsRes = writeCheckedTsModule({
    fileName: 'tier5EastAsiaDb25.ts',
    headerComment: '// Lossless TypeScript projection of public/data/tier5/db25_koryo_tripitaka.json',
    typeDefinitions: DB25_TS_TYPES,
    exportName: 'DB25_KORYO_TRIPITAKA_CORPUS',
    typeName: 'Db25KoryoTripitakaCorpus',
    data: jsonRes.sanitized,
  });

  console.log(
    `[DB25/F12] Emitted db25_koryo_tripitaka.json (${(jsonRes.bytes / 1048576).toFixed(2)} MiB) & tier5EastAsiaDb25.ts (${(tsRes.bytes / 1048576).toFixed(2)} MiB) — ${records.length} K-scriptures, ${scripturesWithExtractedMantras} with mantras (${totalMantraWitnesses} witnesses, ${totalHangulReadings} Hangul readings)`
  );

  return {
    stats: payload.stats,
    jsonRelPath: jsonRes.relPath,
    jsonBytes: jsonRes.bytes,
    tsRelPath: tsRes.relPath,
    tsBytes: tsRes.bytes,
  };
}
