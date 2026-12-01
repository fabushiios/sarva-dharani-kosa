#!/usr/bin/env node
/**
 * F18 — Category V Deep Expansion: DB13 Kanripo Japanese Taishō T75–T84 Full Multi-Roll Ingestion
 *
 * Crawls `kanripo/KR-Catalog/master/KR/KR6t.txt` (all 360 T75–T84 works) and every live
 * `bkkbooks/KR6t*` repository on branch `main` via `{krId}.manifest.yaml`, deduplicating
 * dynamically against `public/data/tier4/db13_jp_mikkyo_siddham.json` (skipping single-roll
 * baseline works completely; skipping roll 1 of multi-roll baseline works and ingesting rolls 2..N;
 * ingesting rolls 1..N of all non-baseline live works).
 *
 * Emits:
 * - Raw cache:       data/raw/tier5/cat5/db13/**
 * - Compiled JSON:   public/data/tier5/cat5_db13_kanripo_ext*.json (auto-split @ 15 MiB, < 18 MiB)
 * - Lossless TS:     src/data/generated/category5Db13*.ts (auto-split @ 15 MiB, < 18 MiB)
 *
 * Exports:
 * - buildCat5Db13(options?: { useCache?: boolean }): Promise<Cat5Db13Meta>
 */

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const RAW_DIR = path.join(REPO_ROOT, 'data/raw/tier5/cat5/db13');
const MANIFESTS_DIR = path.join(RAW_DIR, 'manifests');
const ROLLS_DIR = path.join(RAW_DIR, 'rolls');
const BASELINE_DB13_PATH = path.join(REPO_ROOT, 'public/data/tier4/db13_jp_mikkyo_siddham.json');
const OUT_JSON_DIR = path.join(REPO_ROOT, 'public/data/tier5');
const OUT_TS_DIR = path.join(REPO_ROOT, 'src/data/generated');

const KR6T_CATALOG_URL = 'https://raw.githubusercontent.com/kanripo/KR-Catalog/master/KR/KR6t.txt';
const FETCH_CONCURRENCY = 24;
const SPLIT_THRESHOLD_BYTES = 15 * 1024 * 1024; // 15 MiB
const HARD_CEILING_BYTES = 18 * 1024 * 1024; // 18 MiB
const SINGLE_RECORD_MAX_BYTES = 14 * 1024 * 1024; // 14 MiB
const ENVELOPE_RESERVE_BYTES = 64 * 1024; // 64 KiB

// ============================================================================
// 1. Strict Classical Chinese Hygiene & Safety Assertions
// ============================================================================

// Unicode's 12 CJK Unified Ideographs inside U+F900..U+FAFF do NOT decompose under NFKC!
// Live audit verified U+FA1F (﨟 -> 臈, e.g. 上﨟) occurs 45 times across 20 Kanripo T75-T84 rolls.
const COMPAT_UNIFIED_MAP = {
  '\uFA0E': '磀',
  '\uFA0F': '嗀',
  '\uFA11': '崎',
  '\uFA13': '䶤',
  '\uFA14': '櫸',
  '\uFA1F': '臈',
  '\uFA21': '甗',
  '\uFA23': '鷠',
  '\uFA24': '鿄',
  '\uFA27': '鿅',
  '\uFA28': '鿆',
  '\uFA29': '鿇',
};

const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u;
const BMP_COMPAT_RE = /[\uF900-\uFAFF]/;
const UNRESOLVED_GAIJI_RE = /#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]|&KR[0-9A-Za-z]+;/;
const ZH_COMMENTARY_LEAK_RE = /[（(][^）)]*(?:切|反|去聲|去声|上聲|上声|平聲|平声|入聲|入声)[）)]/;
const ELLIPSIS_RE = /\.\.\.|…/;
const FORBIDDEN_MARKER_RE = /\b(?:TODO|FIXME)\s*:|\blorem ipsum\b/i;

export function cleanKanripoText(raw) {
  if (!raw) return '';
  let s = String(raw)
    .normalize('NFC')
    // 1. Resolve non-NFKC unified-in-compat codepoints FIRST, then NFKC all U+F900..U+FAFF, then hard-strip any residual
    .replace(/[\uFA0E\uFA0F\uFA11\uFA13\uFA14\uFA1F\uFA21\uFA23\uFA24\uFA27\uFA28\uFA29]/g, (c) => COMPAT_UNIFIED_MAP[c] || '')
    .replace(/[\uF900-\uFAFF]/g, (c) => c.normalize('NFKC'))
    .replace(/[\uF900-\uFAFF]/g, '')
    // 2. Strip PUA (BMP + Plane 15/16), lone UTF-16 surrogates, control chars, BOM/ZWSP
    .replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u00AD\u200B-\u200D\u2028\u2029\uFEFF]/g, '')
    // 3. Strip gaiji entities and CBETA/Siddham/Ranjana tags
    .replace(/&[A-Za-z0-9_-]+;/g, '')
    .replace(/#(?:CB|SD|RJ)-?[0-9A-Za-z]+/g, '')
    .replace(/\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/g, '')
    // 4. Strip parenthetical fanqie / tone / chanting commentary (Traditional + Simplified + 〔〕)
    .replace(
      /[（(〔][^）)〕]*(?:切|反|去聲|去声|上聲|上声|平聲|平声|入聲|入声|二合|三合|四合|引|長|彈舌|轉舌|重呼|輕呼|鼻聲|短呼)[）)〕]/g,
      ''
    )
    // 5. Strip editorial brackets, pilcrows, quotes, and ellipses
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[¶「」『』…]/g, '')
    .replace(/\.{3,}/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Collapse all inter-hanzi whitespace cleanly (loop until fixed point)
  let prev;
  do {
    prev = s;
    s = s.replace(/([\u4e00-\u9fff\u3400-\u4dbf])\s+([\u4e00-\u9fff\u3400-\u4dbf])/g, '$1$2');
  } while (s !== prev);

  return s.trim();
}

function assertCleanString(str, contextLabel) {
  if (typeof str !== 'string') return;
  if (LONE_SURROGATE_RE.test(str)) throw new Error(`Lone surrogate leak in ${contextLabel}`);
  if (PUA_RE.test(str)) throw new Error(`PUA leak in ${contextLabel}: ${str.slice(0, 80)}`);
  if (BMP_COMPAT_RE.test(str)) throw new Error(`BMP compat (U+F900..FAFF) leak in ${contextLabel}: ${str.slice(0, 80)}`);
  if (UNRESOLVED_GAIJI_RE.test(str)) throw new Error(`Unresolved gaiji tag in ${contextLabel}: ${str.slice(0, 80)}`);
  if (ZH_COMMENTARY_LEAK_RE.test(str)) throw new Error(`Fanqie/tone commentary leak in ${contextLabel}: ${str.slice(0, 80)}`);
  if (ELLIPSIS_RE.test(str)) throw new Error(`Ellipsis leak in ${contextLabel}: ${str.slice(0, 80)}`);
  if (FORBIDDEN_MARKER_RE.test(str)) throw new Error(`Forbidden TODO/FIXME/lorem marker in ${contextLabel}`);
}

function sliceCodepoints(str, start, end) {
  return Array.from(str).slice(start, end).join('');
}

// ============================================================================
// 2. Network & Caching Utilities
// ============================================================================

async function fetchTextWithRetry(url, { timeoutMs = 25000, retries = 3 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'sarva-dharani-kosa-cat5-db13/1.0' },
      });
      clearTimeout(timer);
      if (res.status === 404) {
        return { ok: false, status: 404, text: '' };
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      const text = await res.text();
      return { ok: true, status: res.status, text };
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt - 1)));
      }
    }
  }
  throw lastErr;
}

async function mapConcurrent(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function runner() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runner());
  await Promise.all(workers);
  return results;
}

// ============================================================================
// 3. Catalog (KR6t.txt) & bkkbooks YAML Parsers
// ============================================================================

function parseKr6tCatalog(rawText) {
  const blocks = rawText.split(/(?=^\*\*\* KR6t)/m).slice(1);
  const works = [];
  for (const block of blocks) {
    const firstNewline = block.indexOf('\n');
    const headerLine = (firstNewline >= 0 ? block.slice(0, firstNewline) : block).trim();
    const hm = headerLine.match(/^\*\*\*\s+(KR6t\d+)\s+(.*)$/);
    if (!hm) continue;
    const krId = hm[1];
    const rest = hm[2].trim();
    const dashIdx = rest.indexOf('--');
    const rawTitle = (dashIdx >= 0 ? rest.slice(0, dashIdx) : rest).trim();
    const rawAuthor = (dashIdx >= 0 ? rest.slice(dashIdx + 2) : '').trim();

    // Parse ONLY the FIRST :PROPERTIES: ... :END: block (never cross into **** 人物 or :RELATED:)
    const propMatch = block.match(/:PROPERTIES:\r?\n([\s\S]*?)\r?\n:END:/);
    if (!propMatch) continue;
    const extraMatch = propMatch[1].match(/^:EXTRA_ID:\s*T:(T(\d{2})n\d+[A-Za-z]?)\s*$/m);
    if (!extraMatch) continue;

    const taishoId = extraMatch[1];
    const volNum = Number(extraMatch[2]);
    if (volNum < 75 || volNum > 84) continue;

    let category;
    if (volNum >= 75 && volNum <= 79) category = 'mikkyo-t75-79';
    else if (volNum === 84) category = 'siddham-shomyo-t84';
    else category = 'other-t80-83';

    works.push({
      krId,
      taishoId,
      taishoVol: `T${String(volNum).padStart(2, '0')}`,
      rawTitle,
      rawAuthor,
      category,
    });
  }
  return works.sort((a, b) => a.krId.localeCompare(b.krId));
}

function parseManifestParts(yamlStr) {
  const sec = yamlStr.match(/^assets:\r?\n[ \t]+parts:\r?\n((?:[ \t]+-\s+\{[^\n]+\}\r?\n?)+)/m);
  if (!sec) return [];
  const parts = [];
  for (const line of sec[1].trim().split(/\r?\n/)) {
    const m = line.match(/seq:\s*(\d+),\s*filename:\s*['"]?([^\s,'"}]+)['"]?/);
    if (m) parts.push({ seq: Number(m[1]), filename: m[2] });
  }
  return parts.sort((a, b) => a.seq - b.seq);
}

function parseRollYaml(yamlStr) {
  // Anchor strictly on `body:\n  text:` (never match `front:\n  text: ''`)
  const bm = yamlStr.match(/^body:\r?\n[ \t]+text:[ \t]*(.*)$/m);
  let text = bm ? bm[1].trim() : '';
  if (text === "''" || text === '""') {
    text = '';
  } else if (text.startsWith("'") && text.endsWith("'")) {
    text = text.slice(1, -1).replace(/''/g, "'");
  } else if (text.startsWith('"') && text.endsWith('"')) {
    try {
      text = JSON.parse(text);
    } catch {
      text = text.slice(1, -1);
    }
  }
  const markersIdx = yamlStr.indexOf('\n  markers:');
  const markersHead = markersIdx >= 0 ? yamlStr.slice(markersIdx, markersIdx + 1200) : '';
  const idMatch =
    markersHead.match(/type:\s*['"]?tls:div-start['"]?[^\n]*?\bid:\s*['"]?([A-Za-z0-9_.-]+)['"]?/) ||
    markersHead.match(/type:\s*['"]?tls:head['"]?[^\n]*?\bid:\s*['"]?([A-Za-z0-9_.-]+)['"]?/) ||
    markersHead.match(/\bid:\s*['"]?([A-Za-z0-9_.-]+)['"]?/);
  const titleMatch = yamlStr.match(/^metadata:\r?\n[ \t]+title:[ \t]*(.*)$/m);
  let metaTitle = titleMatch ? titleMatch[1].trim().replace(/^['"]|['"]$/g, '') : '';
  return {
    bodyText: text,
    lineRef: idMatch ? idMatch[1] : undefined,
    metaTitle,
  };
}

// Verified catalog title/author fixes for the 5 quirky KR6t.txt entries
const TITLE_OVERRIDES = {
  KR6t0146: '大經要義抄注解', // KR6t.txt header broke as `zhu--`
  KR6t0261: '夢窓國師語録', // KR6t.txt had `夢√國師語録`, roll-1 metadata has `夢窓國師語録`
  KR6t0427: '音律菁花集', // KR6t.txt had `頼驗]集`, roll-1 metadata has `音律菁花[var. 頼驗]集`
};

const AUTHOR_OVERRIDES = {
  KR6t0385: '親鸞', // KR6t.txt had trailing `]`
  KR6t0397: '11–12世紀佚名', // KR6t.txt had Hōbōgirin French century note `11e-12es`
};

function resolveWorkTitleAndAuthor(work, firstMetaTitle) {
  let title = TITLE_OVERRIDES[work.krId];
  if (!title) {
    const raw = work.rawTitle || '';
    const hasCorruption = /[√\]]/.test(raw) || /^[a-zA-Z0-9\s-]+$/.test(raw);
    if (hasCorruption && firstMetaTitle) {
      title = firstMetaTitle.replace(/\[var\.[^\]]*\]/g, '');
    } else {
      title = raw || (firstMetaTitle || '').replace(/\[var\.[^\]]*\]/g, '');
    }
  }
  title = cleanKanripoText(title);

  let author = AUTHOR_OVERRIDES[work.krId];
  if (author === undefined) {
    author = (work.rawAuthor || '').replace(/[[\]]/g, '').trim();
  }
  author = cleanKanripoText(author);

  return {
    titleZh: title || work.taishoId,
    authorOrPeriod: author || undefined,
  };
}

// ============================================================================
// 4. 3-Stage Prose-Boundary-Aware Mantra / Dhāraṇī / Siddhaṃ-Treatise Extractor
// ============================================================================

const PROSE_SPLIT_RE =
  /(?:云云|私云|疏云|經云|軌云|記云|師云|本云|或云|又云|或本|問曰|答曰|問藏|御口|義釋|次結|由結|次至|次當|次誦|真言曰|心真言曰|陀羅尼曰|神呪曰|心呪曰|呪曰|密言曰|明曰|經曰|論曰|疏曰|師曰|頌曰|偈曰|又曰|胎藏曰|又言|又印|印言|翻經院説|私師説|師説|小野內供|小野説|若有|若人|若欲|所以|故知|所謂|是名|名為|是也|等是|之時|字時|字音|誠知|作印|結印|內縛|外縛|怒目|嗔目|視右|視左|見右|見左|以二手|二手|右手|左手|二拳|左拳|右拳|又定拳風舒小屈|定拳|舒小屈|二頭指|二中指|二大指|合掌|菩薩言|佛告|世尊|爾時|如是|復次|一切衆生|當願|此真言|此呪|誦此|功德|壇場|壇中|曼荼羅|印相|大日經|儀軌|行法|已上|可見|真言|陀羅尼|如來|菩薩|明王|金剛|天女|凡二合|於其上|轉聲|呼之|文等|開示悟入|三身|正法|白蓮華|虛空性|發歡喜|擁護|堅固|離塵|清淨|智慧|精進|慈悲|衆生|諸佛|一切法|不可得|本不生|渡水呪|解閻魔王呪|降三世小呪事|降三世|部主|除蓋障|心地神呪|北斗小呪|小呪|大呪|上呪|法界塔婆印|智拳印|金掌印|施無畏印|五股印|五古印|悲生眼印|普通印|普印|結內縛印|先印|諸天|讃諸天|世天|風天|西北|東北|西南|東南|選去|臨時|明終|文缺|或作|又或説|或讃|或讚|(?<=紇利)讃|打(?=唵|南無)|梵號|東昻|(?<=娑縛)軫|伴僧同|二十位結|二十位|後加持|正念誦|大日本尊|本尊|童子|甘露明|普賢延命|消災延命|報身|化身|置書|置額|開心|北方|東方|西方|南方|東惡|武曲星|祿存星|破軍星|廉貞星|文曲星|巨門星|貪狼星|亢宿|箕宿|柳宿|張宿|軫宿|氐宿|馬宿|靈告嶽|除棄也|五色佛頂|台藏義出息|中間呪放|始呪放|一句一轉也|尊主|尊上|體性也|灌頂也|覺義|執也密|摧破|一切惡|諸穢惡|無盡|超越|地輪|風輪|火輪|水輪|力音中[含合]|水也|甚也|助聲也|略抄|通佛|有歸|無量|不空|觀音歸命同|[一二三四五六七八九十百千]+[遍返反]|鑁字)/gu;

// Non-overlapping Mikkyō phonetic/tone note atoms (never match bare phrase numerals like 二/三 after 引!)
const OPT_NOTE_1 =
  '(?:[二三四]引?合|[去上平入][聲音]呼?|[輕重長短半鼻漢起][音聲]|[急短長重輕]呼|[引去上平入輕舌])?';
const OPT_NOTE_2 =
  '(?:[二三四]引?合|[去上平入][聲音]呼?|[輕重長短半鼻漢起][音聲]|[急短長重輕]呼|[引去上平入輕舌]){0,2}';

// Run full SVAHA_END BEFORE SHORT_END so `唵...吽莎訶` is NEVER truncated at `吽`!
// Include 婆嚩訶/婆婆呵 (requiring middle 嚩/縛/婆 so 婆訶膩=vahanī never matches) and 裟婆呵.
// Exempt 鉢底 (svāhāpati) after svāhā, and allow optional trailing svāhā after phaṭ (e.g. 唵發吒娑縛二合賀).
const SVAHA_ONLY_PAT = `(?:[娑沙莎薩蘇嘙裟]${OPT_NOTE_1}[嚩縛婆波]?${OPT_NOTE_2}[賀訶呵](?!鉢底)${OPT_NOTE_2}|婆${OPT_NOTE_1}[嚩縛婆]${OPT_NOTE_2}[賀訶呵](?!鉢底)${OPT_NOTE_2})`;
const PHAT_END_PAT = `(?:[吽𤙖]${OPT_NOTE_1}[泮半發撥鏺𠷑][吒咤咜]${OPT_NOTE_2}|[泮半發撥][吒咤咜]${OPT_NOTE_2})(?:${SVAHA_ONLY_PAT})?`;
const SVAHA_END_PAT = `(?:${SVAHA_ONLY_PAT}|${PHAT_END_PAT})`;
const SHORT_END_PAT = `(?:[吽𤙖鑁唅欠惡]${OPT_NOTE_1})+`;

const START_PAT =
  '(?:烏?唵|嗡|曩[莫謨]|南[麼無謨莫]|那[謨摩麼]|娜[莫謨]|怛[姪你儞爾多](?:[也野]|二合){0,2}他|跢姪他|歸命)';
const AUTHENTIC_START_PAT =
  '(?:烏?唵|嗡|[曩囊][莫謨麼摩南喃]|南[麼無謨莫摩磨]|那[謨摩麼莫]|娜[莫謨摩麼]|[怛跢多坦][姪你儞爾多](?:[也野]|二合){0,2}他|歸命)';

const INTRO_RE = new RegExp(
  '(?:真言曰|心真言曰|陀羅尼曰|神呪曰|心呪曰|呪曰|密言曰|明曰)([^\\s]{3,140})',
  'gu'
);
const SVAHA_TAIL_RE = new RegExp(`^(.{1,135}?${SVAHA_END_PAT})`, 'u');
const SHORT_TAIL_RE = new RegExp(`^(.{2,60}?${SHORT_END_PAT})`, 'u');
const CHUNK_SVAHA_RE = new RegExp(`${START_PAT}.{1,125}?${SVAHA_END_PAT}`, 'gu');
const CHUNK_SHORT_OM_RE = new RegExp(`烏?唵.{1,28}?${SHORT_END_PAT}`, 'gu');

const AUTHENTIC_START_RE = new RegExp(`^${AUTHENTIC_START_PAT}`, 'u');
const START_FIND_RE = new RegExp(START_PAT, 'u');
const SVAHA_ONLY_RE = new RegExp(SVAHA_ONLY_PAT, 'gu');
const PASS3_HAS_SVAHA_RE = new RegExp(SVAHA_END_PAT, 'u');

// Split adjacent complete mantras that terminate in non-svāhā endings before a second 唵 or 歸命
// (preserves authentic single mantras with internal 唵 after 他/喃, e.g., 怛姪他唵..., 曩莫三曼多沒馱喃唵...)
const MULTI_MANTRA_SPLIT_RE =
  /(?<=[吽𤙖鑁欠惡](?:[二三四]合|引|入|短)?)(?=唵)|(?<=穆三|怛落入|紇里入|㘕|劍|擬入|紇里吒|弱)(?=唵)|(?<=吽|吒|唵|奄)(?=歸命)/u;

// Leading Chinese ritual/mudrā/count/title prefixes that can appear right after 真言曰/明曰/呪曰
const PASS1_LEADING_PREFIX_RE =
  /^(?:(?:或?[一二三四五六七八九十百千]+[遍返反])?(?:不動|北斗小呪|小呪|大呪|略抄|通佛|普印|普通印|五股印|五古印|種子外五古印|悲生眼印加兩眼|南胎藏界外縛五股印明|在十二天軌|通用諸宿曜等|薩埵地心品|有經|二手外縛二中指立合如針|加兩眼|外縛|內縛))+/u;

// Bare Kanripo-flattened inline fanqie & tone/voice commentary notes (distinct from traditional 二合/三合/四合/引)
const BARE_FANQIE_TONE_RE =
  /(?:同反(?:引?(?:後同|下同|同上|同下))?|[\u4e00-\u9fff\u3400-\u4dbf]{2}反(?:下同|後同|同上|同下|準上|下準|上下同)?|(?:[一二三四]字皆)?(?:彈舌重呼|彈舌呼|彈舌|轉舌呼|轉舌)(?:下同|後同|同上|同下|準上|下準|上下同|同)?|(?:上聲呼|去聲呼|平聲呼|入聲呼|上聲|去聲|平聲|入聲|上声|去声|平声|入声|長聲|短聲|上音|去音|平音|入音|半音|半聲|長音|短音|輕音|重音|鼻音|鼻聲|漢音|起音|急音|急呼|短呼|長呼|重呼|輕呼|平去|呼之)(?:下同|後同|同上|同下|準上|下準|上下同|同)?|下同|後同|同上|同下|準上|下準|上下同|同前|種子)/gu;

const INLINE_PHONETIC_MARK_RE =
  /(?:[二三四]引?合|引[二三]?合?|去音|上音|平音|入音|去聲|上聲|平聲|入聲|長聲|短聲|輕音|重音|半音|半聲|起音|急音|彈舌|轉舌|引)/g;

const COMMENTARY_OPEN_RE = /^唵(?:音|字|聲|此|是|者|等|為|云|謂|名|即|并|並)/;
const COMMENTARY_INLINE_RE =
  /(?:反字|字者|喉音|唇音|舌音|齒音|牙音|脣內|唇內|三內|增加句|歸命句|息災|增益|方形|寶珠|獨古|如文|口決|二十一遍|臨時加|明終加|文缺|梵號|世天|佛眼|吉祥白衣觀音|諸大曜|定拳|舒小屈|小野説|西北風天|除蓋障|又或説|或讃|迦(?:上聲)?佉|遮車惹社|渡水呪|解閻魔王呪|尊主|尊上|體性也|灌頂也|覺義|是我|普佛|先垂二拳|二拳|左拳|右拳|地輪|風輪|火輪|水輪|無盡|超越|一切惡|諸穢惡|滅惡|法界塔婆印|智拳印|金掌印|伴僧同|或作|讃諸天|壇中有|選去|除棄也|五色佛頂|台藏義出息|執也密|摧破|力音中[含合]|水也|甚也|助聲也|中間呪放|始呪放|一句一轉也|消災延命|普賢延命|種縛賢住|印言|翻經院説|師説|小野內供|右弱|吞攝|乃至|人二句|寶唵|蓮花唵|羯磨唵|無量|不空|怨家|驚覺三界|摧伏|恐婦怖|禁止|破壞降伏|觀音歸命同|至于)/;

// Reject Chinese-prose "惡" ("evil") endings (while preserving authentic Sanskrit aḥ: 阿阿暗惡, 薩怛嚩惡, etc.)
const PROSE_E_END_RE = /(?:一切|諸|穢|滅|除|斷|去|罪|業|重|有|者|加|東)惡(?:[二三四]引?合|引|去|上|平|入|輕)?$/u;

// Reject bare numeral-only placeholder tails like 那摩二十一莎訶 or 唵二十一遍莎訶
const NUMERAL_STUB_RE = /^(?:烏?唵|那摩|南無|曩莫|歸命)[一二三四五六七八九十百千]+(?:[娑沙莎薩蘇嘙][嚩縛婆波]?[賀訶呵]|吽|惡)$/u;

// Strict Classical Chinese prose function chars (deliberately excludes 也=ya, 者=ca, 曰 in 縛曰羅=vajra, 入 in 入嚩囉=jvala)
const PROSE_FUNC_CHAR_RE = /[之乎矣焉哉則而於與以為爲其此彼若即故云問答次謂名并並及]/;

const DHARANI_START_RE = /^(?:怛[姪你儞爾多](?:[也野]|二合){0,2}他|跢姪他|多姪他|坦儞也(?:二合)?他|南麼三曼多|曩莫三曼多|曩謨三曼多)/;

// Curated Tang/Mikkyō Sanskrit phonetic transliteration character set (Amoghavajra, Śubhākarasiṃha, Vajrabodhi, Xuanzang, Kūkai)
const TRANSLIT_CHARS = new Set(
  Array.from(
    '唵嗡烏阿啊遏頞伊夷醫壹宇塢優鬱曳翳愛污奧暗惡盎啞菴' +
      '曩南那娜拿拏莫麼謨摩無歸命三曼多哆伐折囉羅邏蘿洛樂勒藍覽楞陵盧魯露嚕路律攞㘕𡀔𡀩' +
      '娑沙莎薩蘇素塞悉室瑟施尸舍奢捨赦釋設攝鑠灑濕𭋏裟' +
      '縛嚩婆波播鉢跛跋梵鑁般班半伴泮畔叛發撥鏺𠷑布步補普菩蒲薄鉢' +
      '賀訶呵哈唅悍汗漢憾含吽𤙖虎戶呼護唬虛許醯奚喜戲熙系係欠牽紇仡訖屈乞掘鶴' +
      '吒咤咜姹茶荼陀佗度都達怛跢他拖特底帝提諦弟地丁頂擔膽耽但旦彈壇檀探貪坦曇談譚馱暏' +
      '尼儞你泥禰寧能奴努怒女涅捏膩𩕳抳' +
      '迦伽嘎葛羯揭結傑計繼契憩溪雞吉急訖橘居具俱矩拘句瞿求球究九鳩甘敢監紺建健乾見軍君郡群蘖誐哦抧' +
      '者遮折哲支只脂祇旨指止制際祭齊濟質姪秩窒朱主珠周洲戰詹占瞻真珍震振軫左佐' +
      '若惹壤弱熱日曰入如汝乳儒潤' +
      '毗毘鼻比秘避備畢必弼筆寶報辨便邊遍變賓頻品稟崩朋棚鉢' +
      '尾微末抹沒冒牟某母姆目木沐牧門悶滿漫曼慢忙芒莽蒙夢明冥銘鳴米彌弭密蜜覓迷謎美梅媒買邁忙糝' +
      '也耶夜野藥約亦益譯易弋意異藝裔由油游遊猶有右佑幼優憂延演衍厭閻焰鹽音陰因印咽央映應英焰' +
      '吠味未衛魏韋違圍維惟唯位畏胃威王往旺亡望忘妄文聞溫萬腕晚碗彎灣' +
      '沒馱薩埵怛他揭多母陀羅三昧耶曼荼羅菩提涅槃般若波羅蜜多尸羅羼提毗梨耶禪那陀羅尼悉地悉達底瑟吒底瑟咜社耶戰荼利摩利支' +
      '殺煞紗砂山刪杉衫扇善單膳閃陝傷商賞上尚燒紹哨舌折蛇設社射涉身申神審甚腎深沈升生聲勝聖繩師獅施詩失石時食實識使始士市示世勢逝適手首守受授壽書舒殊輸熟暑鼠署樹束述術霜雙爽水睡順瞬' +
      '力立栗歷曆利痢例麗戾勵裂列烈獵林臨琳鄰鱗吝令靈零陵凌嶺領六陸錄鹿祿路露盧爐蘆虜滷律慮綠略掠倫輪論龍隆籠樓漏' +
      '驅區軀曲去趣取娶度渡杜肚堵賭督毒獨讀篤頓盾敦墩鈍東冬董懂動洞凍豆斗抖陡兜短斷段緞端鍛對隊堆兌' +
      '黎曬戴努秫戍佩沫奔灑赦儒詭'
  )
);

function computeTranslitDensity(seg) {
  const base = seg.replace(INLINE_PHONETIC_MARK_RE, '');
  const chars = Array.from(base);
  if (chars.length === 0) return 0;
  let hits = 0;
  for (const ch of chars) {
    if (TRANSLIT_CHARS.has(ch)) hits++;
  }
  return hits / chars.length;
}

// Detect whether a snippet crosses a completed svāhā boundary into trailing prose or a second mantra.
// Allows authentic internal Sanskrit: 娑賀娑羅 (sahasra), 薩訶波羅, 娑嚩二合訶鉢底 (svāhāpati), and phaṭ+svāhā (發吒娑嚩賀).
function hasInternalSvaha(seg) {
  SVAHA_ONLY_RE.lastIndex = 0;
  let m;
  while ((m = SVAHA_ONLY_RE.exec(seg)) !== null) {
    const endIdx = m.index + m[0].length;
    if (endIdx >= seg.length) continue;
    const after = seg.slice(endIdx);
    if (m.index === 0 && /^娑羅/.test(after)) continue;
    if (/^波羅/.test(after)) continue;
    if (/^鉢底/.test(after)) continue;
    if (/^(?:[二三四]引?合|引|去|上|平|入|輕)+$/.test(after)) continue;
    return true;
  }
  return false;
}

function cleanMantraTranslitZh(seg) {
  let out = seg.replace(BARE_FANQIE_TONE_RE, '');
  // Normalize 引聲 -> 引 (keep Mikkyō length mark, strip prose 聲)
  out = out.replace(/引聲/gu, '引');
  // Clean stray single-char 舌 left right before 引/底/賀/多 in 娑嚩舌引賀引, 靺禪舌底, or 摩儞舌多
  out = out.replace(/([嚩縛婆禪儞])舌(?=[引底賀訶呵多])/gu, '$1');
  return cleanKanripoText(out);
}

function validateMantraSnippet(raw) {
  const preClean = cleanKanripoText(raw);
  if (!preClean) return null;
  if (COMMENTARY_OPEN_RE.test(preClean)) return null;
  if (COMMENTARY_INLINE_RE.test(preClean)) return null;
  if (PROSE_E_END_RE.test(preClean)) return null;
  if (NUMERAL_STUB_RE.test(preClean)) return null;
  if (PROSE_FUNC_CHAR_RE.test(preClean)) return null;
  if (hasInternalSvaha(preClean)) return null;

  const seg = cleanMantraTranslitZh(preClean);
  const cps = Array.from(seg);
  if (cps.length < 3 || cps.length > 140) return null;
  if (cps.length < 5 && !/^(?:烏?唵|嗡)/.test(seg)) return null;
  if (COMMENTARY_OPEN_RE.test(seg)) return null;
  if (COMMENTARY_INLINE_RE.test(seg)) return null;
  if (PROSE_E_END_RE.test(seg)) return null;
  if (NUMERAL_STUB_RE.test(seg)) return null;
  if (PROSE_FUNC_CHAR_RE.test(seg)) return null;
  if (hasInternalSvaha(seg)) return null;
  // Require majority Han characters (reject Latin/numeric noise)
  const hanCount = (seg.match(/[\u3400-\u9fff\u{20000}-\u{2A6DF}]/gu) || []).length;
  if (hanCount / cps.length < 0.85) return null;
  const density = computeTranslitDensity(seg);
  if (density < 0.55) return null;
  return seg;
}

function classifyMantraKind(seg) {
  if (Array.from(seg).length >= 24 || DHARANI_START_RE.test(seg)) {
    return 'dharani';
  }
  return 'mantra';
}

function trimPass1LeadingPrefix(tail) {
  let t = tail.replace(PASS1_LEADING_PREFIX_RE, '');
  if (!AUTHENTIC_START_RE.test(t)) {
    const sm = START_FIND_RE.exec(t);
    if (sm && sm.index > 0 && sm.index <= 25) {
      const pre = t.slice(0, sm.index);
      if (/[遍返反印呪咒品軌經抄佛手縛指針眼動通用宿曜等種子界古股或南胎藏北]/u.test(pre)) {
        t = t.slice(sm.index);
      }
    }
  }
  return t;
}

function extractMantrasFromRoll(bodyText, roll, lineRef) {
  const cleanBody = cleanKanripoText(bodyText);
  if (!cleanBody) return [];

  const found = [];
  const seenLocal = new Set();

  const pushCandidate = (rawSeg) => {
    const valid = validateMantraSnippet(rawSeg);
    if (!valid || seenLocal.has(valid)) return;
    seenLocal.add(valid);
    found.push({
      roll,
      ...(lineRef ? { lineRef } : {}),
      classicalTranslitZh: valid,
      kind: classifyMantraKind(valid),
    });
  };

  // Pass 1: Intro-anchored (`真言曰`, `陀羅尼曰`, `呪曰`, etc.) — SVAHA_END first, then SHORT_END
  for (const m of cleanBody.matchAll(INTRO_RE)) {
    const rawTail = trimPass1LeadingPrefix(m[1]);
    const tail = rawTail.split(PROSE_SPLIT_RE)[0].split(MULTI_MANTRA_SPLIT_RE)[0];
    if (!tail) continue;
    const sv = tail.match(SVAHA_TAIL_RE);
    if (sv) {
      pushCandidate(sv[1]);
      continue;
    }
    const sh = tail.match(SHORT_TAIL_RE);
    if (sh) {
      pushCandidate(sh[1]);
    }
  }

  // Pre-split body on unambiguous prose/commentary & multi-mantra boundaries
  const chunks = cleanBody
    .split(PROSE_SPLIT_RE)
    .flatMap((c) => c.split(MULTI_MANTRA_SPLIT_RE));

  // Pass 2: Chunk SVAHA_END
  for (const chunk of chunks) {
    if (chunk.length < 4) continue;
    for (const m of chunk.matchAll(CHUNK_SVAHA_RE)) {
      pushCandidate(m[0]);
    }
  }

  // Pass 3: Chunk short 唵 mantra (reject if contains OR is contained by an existing Pass-1/2 hit, or contains SVAHA_END)
  const existingPass12 = found.map((f) => f.classicalTranslitZh);
  for (const chunk of chunks) {
    if (chunk.length < 3) continue;
    for (const m of chunk.matchAll(CHUNK_SHORT_OM_RE)) {
      if (PASS3_HAS_SVAHA_RE.test(m[0])) continue;
      const cand = validateMantraSnippet(m[0]);
      if (!cand || seenLocal.has(cand)) continue;
      if (PASS3_HAS_SVAHA_RE.test(cand)) continue;
      if (existingPass12.some((e) => e.includes(cand) || cand.includes(e))) continue;
      seenLocal.add(cand);
      found.push({
        roll,
        ...(lineRef ? { lineRef } : {}),
        classicalTranslitZh: cand,
        kind: classifyMantraKind(cand),
      });
    }
  }

  return found;
}

const SIDDHAM_TOPIC_RE = /(?:悉曇|梵字|摩多|體文|十八章|五十字|聲明|種子|阿字|吽字)/;

function extractSiddhamTreatiseSnippets(rollsData, maxSnippets = 3) {
  const snippets = [];
  const seen = new Set();
  for (const r of rollsData) {
    if (snippets.length >= maxSnippets) break;
    const cleanBody = cleanKanripoText(r.bodyText);
    if (!cleanBody) continue;
    const idx = cleanBody.search(SIDDHAM_TOPIC_RE);
    if (idx < 0) continue;
    const cps = Array.from(cleanBody);
    // Find codepoint index corresponding to match
    const matchCpIdx = Array.from(cleanBody.slice(0, idx)).length;
    const start = Math.max(0, matchCpIdx - 20);
    const seg = cps.slice(start, start + 180).join('').trim();
    if (seg.length < 20 || seen.has(seg)) continue;
    seen.add(seg);
    snippets.push({
      roll: r.seq,
      ...(r.lineRef ? { lineRef: r.lineRef } : {}),
      classicalTranslitZh: seg,
      kind: 'siddham-treatise',
    });
  }
  return snippets;
}

// ============================================================================
// 5. Synchronized 15 MiB UTF-8 Auto-Split Writer (JSON + Lossless TS)
// ============================================================================

function guardHugeRecords(records) {
  const out = [];
  for (const rec of records) {
    const rawBytes = Buffer.byteLength(JSON.stringify(rec), 'utf8');
    if (rawBytes <= SINGLE_RECORD_MAX_BYTES || !Array.isArray(rec.mantras) || rec.mantras.length <= 1) {
      out.push(rec);
      continue;
    }
    const baseShellBytes = Buffer.byteLength(JSON.stringify({ ...rec, mantras: [] }), 'utf8') + 256;
    let bucket = [];
    let bucketBytes = baseShellBytes;
    let segIdx = 1;
    const flush = () => {
      if (bucket.length === 0) return;
      out.push({
        ...rec,
        id: `${rec.id}-seg${segIdx++}`,
        mantras: bucket,
      });
      bucket = [];
      bucketBytes = baseShellBytes;
    };
    for (const m of rec.mantras) {
      const mBytes = Buffer.byteLength(JSON.stringify(m), 'utf8') + 2;
      if (bucket.length > 0 && bucketBytes + mBytes > SINGLE_RECORD_MAX_BYTES) {
        flush();
      }
      bucket.push(m);
      bucketBytes += mBytes;
    }
    flush();
  }
  return out;
}

function partitionEntriesByUtf8Bytes(records, metaOverheadBytes) {
  const safeRecords = guardHugeRecords(records);
  const effectiveMax = SPLIT_THRESHOLD_BYTES - Math.max(ENVELOPE_RESERVE_BYTES, metaOverheadBytes + 8192);
  if (safeRecords.length === 0) return { safeRecords, chunks: [[]] };

  const chunks = [];
  let cur = [];
  let curBytes = 0;
  for (const rec of safeRecords) {
    const lineBytes = Buffer.byteLength(JSON.stringify(rec), 'utf8') + 2;
    if (cur.length > 0 && curBytes + lineBytes > effectiveMax) {
      chunks.push(cur);
      cur = [];
      curBytes = 0;
    }
    cur.push(rec);
    curBytes += lineBytes;
  }
  if (cur.length > 0) chunks.push(cur);
  return { safeRecords, chunks };
}

const DB13_TYPES_TS = `export interface Cat5Db13MantraSnippet {
  roll: number;
  lineRef?: string;
  classicalTranslitZh: string;
  kind: 'dharani' | 'mantra' | 'siddham-treatise';
}

export interface Cat5Db13Record {
  id: string;
  krId: string;
  taishoId: string;
  taishoVol: string;
  titleZh: string;
  authorOrPeriod?: string;
  category: 'mikkyo-t75-79' | 'siddham-shomyo-t84' | 'other-t80-83';
  totalRolls: number;
  rollsScanned: number[];
  isMultiRollExtensionOfBaseline: boolean;
  sourceUrl: string;
  manifestUrl: string;
  excerptZh?: string;
  mantras: Cat5Db13MantraSnippet[];
}

export interface Cat5Db13Meta {
  targetDatabaseId: 'db13_jp_mikkyo_siddham';
  totalCatalogWorks: number;
  liveReposCrawled: number;
  missingRepos404: string[];
  totalRollsScanned: number;
  baselineWorksDeduped: number;
  addedEntriesCount: number;
  totalMantrasCount: number;
  sourceFiles: string[];
  probeDateUtc: string;
  notes: string;
}
`;

async function cleanupStaleOutputs(keepJsonBasenames, keepTsBasenames) {
  if (fsSync.existsSync(OUT_JSON_DIR)) {
    for (const f of await fs.readdir(OUT_JSON_DIR)) {
      if (/^cat5_db13_kanripo_ext(?:_p\d+)?\.json$/.test(f) && !keepJsonBasenames.has(f)) {
        await fs.unlink(path.join(OUT_JSON_DIR, f));
      }
    }
  }
  if (fsSync.existsSync(OUT_TS_DIR)) {
    for (const f of await fs.readdir(OUT_TS_DIR)) {
      if (/^category5Db13(?:Types|Part\d+)?\.ts$/.test(f) && !keepTsBasenames.has(f)) {
        await fs.unlink(path.join(OUT_TS_DIR, f));
      }
    }
  }
}

async function emitSynchronizedDb13Outputs(records, metaDraft) {
  await fs.mkdir(OUT_JSON_DIR, { recursive: true });
  await fs.mkdir(OUT_TS_DIR, { recursive: true });

  const metaOverheadBytes = Buffer.byteLength(JSON.stringify(metaDraft), 'utf8') + 4096;
  const { safeRecords, chunks } = partitionEntriesByUtf8Bytes(records, metaOverheadBytes);
  const totalParts = chunks.length;

  const jsonRelPaths =
    totalParts === 1
      ? ['public/data/tier5/cat5_db13_kanripo_ext.json']
      : chunks.map((_, i) => `public/data/tier5/cat5_db13_kanripo_ext_p${i + 1}.json`);

  const meta = {
    ...metaDraft,
    addedEntriesCount: safeRecords.length,
    totalMantrasCount: safeRecords.reduce((acc, r) => acc + r.mantras.length, 0),
    sourceFiles: jsonRelPaths,
  };

  const manifest = jsonRelPaths.map((jsonPath) => ({
    jsonPath,
    contentKeys: ['entries'],
  }));

  const writtenFiles = [];
  const keepJsonBasenames = new Set();
  const keepTsBasenames = new Set();

  // 1. Write JSON part(s)
  for (let i = 0; i < totalParts; i++) {
    const relPath = jsonRelPaths[i];
    const absPath = path.join(REPO_ROOT, relPath);
    keepJsonBasenames.add(path.basename(relPath));
    const lines = chunks[i].map((r) => JSON.stringify(r)).join(',\n');
    const content = `{\n  "meta": ${JSON.stringify(meta)},\n  "part": ${i + 1},\n  "totalParts": ${totalParts},\n  "entries": [\n${lines}\n  ]\n}\n`;
    await fs.writeFile(absPath, content, 'utf8');
    writtenFiles.push(absPath);
  }

  // 2. Write TS projection (single file if 1 chunk, Types + Part1..K + Barrel if > 1 chunk)
  if (totalParts === 1) {
    const tsPath = path.join(OUT_TS_DIR, 'category5Db13.ts');
    keepTsBasenames.add('category5Db13.ts');
    const lines = chunks[0].map((r) => JSON.stringify(r)).join(',\n');
    const tsContent =
      `/* eslint-disable */\n` +
      `// Auto-generated by scripts/lib/cat5-db13.mjs — DO NOT EDIT MANUALLY.\n\n` +
      DB13_TYPES_TS +
      `\nexport const CAT5_DB13_META: Cat5Db13Meta = ${JSON.stringify(meta, null, 2)};\n\n` +
      `export const CAT5_DB13_ENTRIES: Cat5Db13Record[] = [\n${lines}\n];\n\n` +
      `export const CAT5_DB13_JSON_MANIFEST: Array<{ jsonPath: string; contentKeys: string[] }> = ${JSON.stringify(manifest, null, 2)};\n`;
    await fs.writeFile(tsPath, tsContent, 'utf8');
    writtenFiles.push(tsPath);
  } else {
    const typesPath = path.join(OUT_TS_DIR, 'category5Db13Types.ts');
    keepTsBasenames.add('category5Db13Types.ts');
    await fs.writeFile(
      typesPath,
      `/* eslint-disable */\n// Auto-generated by scripts/lib/cat5-db13.mjs — DO NOT EDIT MANUALLY.\n\n${DB13_TYPES_TS}`,
      'utf8'
    );
    writtenFiles.push(typesPath);

    const partImports = [];
    const partSpreads = [];
    for (let i = 0; i < totalParts; i++) {
      const partNum = i + 1;
      const partFile = `category5Db13Part${partNum}.ts`;
      const partPath = path.join(OUT_TS_DIR, partFile);
      keepTsBasenames.add(partFile);
      const constName = `CAT5_DB13_ENTRIES_P${partNum}`;
      const lines = chunks[i].map((r) => JSON.stringify(r)).join(',\n');
      const partContent =
        `/* eslint-disable */\n` +
        `// Auto-generated by scripts/lib/cat5-db13.mjs — DO NOT EDIT MANUALLY.\n` +
        `import type { Cat5Db13Record } from './category5Db13Types';\n\n` +
        `export const ${constName}: Cat5Db13Record[] = [\n${lines}\n];\n`;
      await fs.writeFile(partPath, partContent, 'utf8');
      writtenFiles.push(partPath);
      partImports.push(`import { ${constName} } from './category5Db13Part${partNum}';`);
      partSpreads.push(`  ...${constName},`);
    }

    const barrelPath = path.join(OUT_TS_DIR, 'category5Db13.ts');
    keepTsBasenames.add('category5Db13.ts');
    const barrelContent =
      `/* eslint-disable */\n` +
      `// Auto-generated by scripts/lib/cat5-db13.mjs — DO NOT EDIT MANUALLY.\n` +
      `import type { Cat5Db13Meta, Cat5Db13Record } from './category5Db13Types';\n` +
      `${partImports.join('\n')}\n\n` +
      `export type { Cat5Db13MantraSnippet, Cat5Db13Record, Cat5Db13Meta } from './category5Db13Types';\n\n` +
      `export const CAT5_DB13_META: Cat5Db13Meta = ${JSON.stringify(meta, null, 2)};\n\n` +
      `export const CAT5_DB13_ENTRIES: Cat5Db13Record[] = [\n${partSpreads.join('\n')}\n];\n\n` +
      `export const CAT5_DB13_JSON_MANIFEST: Array<{ jsonPath: string; contentKeys: string[] }> = ${JSON.stringify(manifest, null, 2)};\n`;
    await fs.writeFile(barrelPath, barrelContent, 'utf8');
    writtenFiles.push(barrelPath);
  }

  await cleanupStaleOutputs(keepJsonBasenames, keepTsBasenames);

  // Hard file-size ceiling guard (< 18 MiB)
  for (const filePath of writtenFiles) {
    const stat = fsSync.statSync(filePath);
    if (stat.size >= HARD_CEILING_BYTES) {
      throw new Error(
        `DB13 file size ceiling violated (${stat.size} bytes >= 18 MiB): ${path.relative(REPO_ROOT, filePath)}`
      );
    }
  }

  return { meta, writtenFiles };
}

// ============================================================================
// 6. Main Builder Export
// ============================================================================

export async function buildCat5Db13(options = { useCache: true }) {
  const useCache = options?.useCache !== false;
  const probeDateUtc = new Date().toISOString().slice(0, 10);

  await fs.mkdir(MANIFESTS_DIR, { recursive: true });
  await fs.mkdir(ROLLS_DIR, { recursive: true });

  console.log('[cat5-db13] Starting Kanripo T75–T84 full multi-roll build...');

  // 1. Dynamically load baseline DB13 Kanripo records for deduplication
  const baselineJson = JSON.parse(await fs.readFile(BASELINE_DB13_PATH, 'utf8'));
  const baselineKrIds = new Set(
    (baselineJson.kanripoRecords || []).map((r) => r.krId).filter(Boolean)
  );
  console.log(`[cat5-db13] Dynamically loaded ${baselineKrIds.size} baseline DB13 Kanripo IDs.`);

  // 2. Fetch & cache KR6t.txt catalog
  const catalogPath = path.join(RAW_DIR, 'KR6t.txt');
  let catalogRaw;
  if (useCache && fsSync.existsSync(catalogPath)) {
    catalogRaw = await fs.readFile(catalogPath, 'utf8');
  } else {
    const res = await fetchTextWithRetry(KR6T_CATALOG_URL);
    if (!res.ok) throw new Error(`Failed to fetch KR6t.txt: HTTP ${res.status}`);
    catalogRaw = res.text;
    await fs.writeFile(catalogPath, catalogRaw, 'utf8');
  }

  const catalogWorks = parseKr6tCatalog(catalogRaw);
  console.log(`[cat5-db13] Parsed ${catalogWorks.length} catalog works in T75–T84.`);

  // 3. Crawl all 360 bkkbooks/{krId}/main/{krId}.manifest.yaml files
  const manifestResults = await mapConcurrent(catalogWorks, FETCH_CONCURRENCY, async (work) => {
    const manifestUrl = `https://raw.githubusercontent.com/bkkbooks/${work.krId}/main/${work.krId}.manifest.yaml`;
    const livePath = path.join(MANIFESTS_DIR, `${work.krId}.manifest.yaml`);
    const missPath = path.join(MANIFESTS_DIR, `${work.krId}.404`);

    if (useCache && fsSync.existsSync(livePath)) {
      const yaml = await fs.readFile(livePath, 'utf8');
      return { work, manifestUrl, live: true, parts: parseManifestParts(yaml) };
    }
    if (useCache && fsSync.existsSync(missPath)) {
      return { work, manifestUrl, live: false, parts: [] };
    }

    const res = await fetchTextWithRetry(manifestUrl);
    if (!res.ok && res.status === 404) {
      await fs.writeFile(missPath, `HTTP 404\n${manifestUrl}\n`, 'utf8');
      if (fsSync.existsSync(livePath)) await fs.unlink(livePath);
      return { work, manifestUrl, live: false, parts: [] };
    }
    if (!res.ok) {
      throw new Error(`Unexpected HTTP ${res.status} for ${manifestUrl}`);
    }
    await fs.writeFile(livePath, res.text, 'utf8');
    if (fsSync.existsSync(missPath)) await fs.unlink(missPath);
    return { work, manifestUrl, live: true, parts: parseManifestParts(res.text) };
  });

  const missingRepos404 = [];
  const liveEntries = [];
  for (const r of manifestResults) {
    if (!r.live) {
      missingRepos404.push(r.work.krId);
    } else {
      liveEntries.push(r);
    }
  }
  console.log(
    `[cat5-db13] Live repos: ${liveEntries.length}, genuine 404 repos: ${missingRepos404.length}.`
  );

  // 4. Plan roll downloads with strict baseline deduplication
  let baselineSingleRollSkipped = 0;
  let baselineMultiRollExtended = 0;
  const workPlans = [];
  const rollTasks = [];

  for (const item of liveEntries) {
    const { work, manifestUrl, parts } = item;
    const totalRolls = parts.length;
    const isBaseline = baselineKrIds.has(work.krId);

    if (isBaseline && totalRolls <= 1) {
      baselineSingleRollSkipped++;
      continue;
    }

    let targetParts;
    let isMultiRollExtensionOfBaseline = false;
    if (isBaseline && totalRolls >= 2) {
      baselineMultiRollExtended++;
      isMultiRollExtensionOfBaseline = true;
      targetParts = parts.filter((p) => p.seq >= 2);
    } else {
      targetParts = parts;
    }

    const plan = {
      work,
      manifestUrl,
      totalRolls,
      isMultiRollExtensionOfBaseline,
      targetParts,
      rollsData: new Array(targetParts.length),
    };
    workPlans.push(plan);

    for (let idx = 0; idx < targetParts.length; idx++) {
      const part = targetParts[idx];
      rollTasks.push({ plan, idx, part });
    }
  }

  console.log(
    `[cat5-db13] Fetching/loading ${rollTasks.length} rolls across ${workPlans.length} works (baseline deduped: ${baselineSingleRollSkipped} single-roll skipped + ${baselineMultiRollExtended} multi-roll extended rolls 2..N)...`
  );

  // 5. Fetch & cache all target roll YAMLs
  let rollsLoaded = 0;
  await mapConcurrent(rollTasks, FETCH_CONCURRENCY, async ({ plan, idx, part }) => {
    const krId = plan.work.krId;
    const rollUrl = `https://raw.githubusercontent.com/bkkbooks/${krId}/main/${part.filename}`;
    const localPath = path.join(ROLLS_DIR, part.filename);

    let yamlStr;
    if (useCache && fsSync.existsSync(localPath)) {
      yamlStr = await fs.readFile(localPath, 'utf8');
    } else {
      const res = await fetchTextWithRetry(rollUrl);
      if (!res.ok) {
        throw new Error(`Failed to fetch roll ${rollUrl}: HTTP ${res.status}`);
      }
      yamlStr = res.text;
      await fs.writeFile(localPath, yamlStr, 'utf8');
    }

    const parsed = parseRollYaml(yamlStr);
    plan.rollsData[idx] = {
      seq: part.seq,
      filename: part.filename,
      bodyText: parsed.bodyText,
      lineRef: parsed.lineRef,
      metaTitle: parsed.metaTitle,
    };
    rollsLoaded++;
    if (rollsLoaded % 250 === 0 || rollsLoaded === rollTasks.length) {
      console.log(`[cat5-db13] Rolls loaded: ${rollsLoaded}/${rollTasks.length}`);
    }
  });

  // 6. Extract mantras, dhāraṇīs, siddhaṃ-treatise passages, and assemble records
  const records = [];
  const emptyBodyWorks = [];
  const seenRecordIds = new Set();

  for (const plan of workPlans) {
    const { work, manifestUrl, totalRolls, isMultiRollExtensionOfBaseline, rollsData } = plan;
    const rollsScanned = rollsData.map((r) => r.seq);
    const firstNonEmptyRoll = rollsData.find((r) => cleanKanripoText(r.bodyText).length > 0);

    if (!firstNonEmptyRoll) {
      emptyBodyWorks.push(`${work.krId} (${work.taishoId})`);
      continue;
    }

    const firstMetaTitle = rollsData.find((r) => r.metaTitle)?.metaTitle || '';
    const { titleZh, authorOrPeriod } = resolveWorkTitleAndAuthor(work, firstMetaTitle);

    // Extract & deduplicate mantras across all scanned rolls
    const mantras = [];
    const seenMantras = new Set();
    for (const r of rollsData) {
      const rollHits = extractMantrasFromRoll(r.bodyText, r.seq, r.lineRef);
      for (const hit of rollHits) {
        if (seenMantras.has(hit.classicalTranslitZh)) continue;
        seenMantras.add(hit.classicalTranslitZh);
        mantras.push(hit);
      }
    }

    // Category inclusion rules per SCOPE.md & Explorer 1 §4.3
    let excerptZh;
    if (work.category === 'other-t80-83') {
      if (mantras.length === 0) continue;
    } else if (work.category === 'siddham-shomyo-t84') {
      if (mantras.length < 3) {
        const cleanOpen = cleanKanripoText(firstNonEmptyRoll.bodyText);
        excerptZh = sliceCodepoints(cleanOpen, 0, 260);
        const treatiseSnippets = extractSiddhamTreatiseSnippets(rollsData, 3);
        for (const s of treatiseSnippets) mantras.push(s);
      }
    } else {
      // mikkyo-t75-79: emit ALL non-empty live works
      if (mantras.length === 0) {
        const cleanOpen = cleanKanripoText(firstNonEmptyRoll.bodyText);
        excerptZh = sliceCodepoints(cleanOpen, 0, 260);
        const treatiseSnippets = extractSiddhamTreatiseSnippets(rollsData, 2);
        for (const s of treatiseSnippets) mantras.push(s);
      }
    }

    const id = `cat5-db13-${work.taishoId}`;
    if (seenRecordIds.has(id)) {
      throw new Error(`Duplicate DB13 record id detected: ${id}`);
    }
    seenRecordIds.add(id);

    const firstRollFile = rollsData[0].filename;
    const sourceUrl = `https://raw.githubusercontent.com/bkkbooks/${work.krId}/main/${firstRollFile}`;

    const record = {
      id,
      krId: work.krId,
      taishoId: work.taishoId,
      taishoVol: work.taishoVol,
      titleZh,
      ...(authorOrPeriod ? { authorOrPeriod } : {}),
      category: work.category,
      totalRolls,
      rollsScanned,
      isMultiRollExtensionOfBaseline,
      sourceUrl,
      manifestUrl,
      ...(excerptZh ? { excerptZh } : {}),
      mantras,
    };

    // Strict post-clean hygiene verification on every field of every emitted record
    assertCleanString(record.id, `${id}.id`);
    assertCleanString(record.titleZh, `${id}.titleZh`);
    if (record.authorOrPeriod) assertCleanString(record.authorOrPeriod, `${id}.authorOrPeriod`);
    if (record.excerptZh) assertCleanString(record.excerptZh, `${id}.excerptZh`);
    for (let i = 0; i < record.mantras.length; i++) {
      const m = record.mantras[i];
      assertCleanString(m.classicalTranslitZh, `${id}.mantras[${i}].classicalTranslitZh`);
      if (m.lineRef) assertCleanString(m.lineRef, `${id}.mantras[${i}].lineRef`);
      if ('iast' in m) throw new Error(`Forbidden fabricated iast property on DB13 snippet in ${id}`);
    }

    records.push(record);
  }

  const byCat = { 'mikkyo-t75-79': 0, 'siddham-shomyo-t84': 0, 'other-t80-83': 0 };
  for (const r of records) byCat[r.category]++;

  const baselineWorksDeduped = baselineSingleRollSkipped + baselineMultiRollExtended;
  const notes = cleanKanripoText(
    `Full Kanripo T75-T84 multi-roll crawl across ${catalogWorks.length} KR6t catalog works ` +
      `(${liveEntries.length} live bkkbooks repos, ${missingRepos404.length} genuine upstream 404 B..G sibling repos). ` +
      `Baseline DB13 roll-1 deduplication: ${baselineWorksDeduped} works ` +
      `(${baselineSingleRollSkipped} single-roll skipped entirely; ${baselineMultiRollExtended} multi-roll extended across rolls 2..N). ` +
      `Emitted works by category: mikkyo-t75-79=${byCat['mikkyo-t75-79']}, siddham-shomyo-t84=${byCat['siddham-shomyo-t84']}, other-t80-83=${byCat['other-t80-83']}. ` +
      `Empty-body live works skipped transparently: ${emptyBodyWorks.length > 0 ? emptyBodyWorks.join(', ') : 'none'}. ` +
      `Zero fabricated Sanskrit IAST; U+FA1F mapped to 臈 before NFKC + zero U+F900..U+FAFF.`
  );
  assertCleanString(notes, 'meta.notes');

  const metaDraft = {
    targetDatabaseId: 'db13_jp_mikkyo_siddham',
    totalCatalogWorks: catalogWorks.length,
    liveReposCrawled: liveEntries.length,
    missingRepos404,
    totalRollsScanned: rollTasks.length,
    baselineWorksDeduped,
    addedEntriesCount: records.length,
    totalMantrasCount: records.reduce((acc, r) => acc + r.mantras.length, 0),
    sourceFiles: [],
    probeDateUtc,
    notes,
  };

  const { meta, writtenFiles } = await emitSynchronizedDb13Outputs(records, metaDraft);

  console.log('[cat5-db13] Build complete!');
  console.log(JSON.stringify(meta, null, 2));
  for (const fp of writtenFiles) {
    const sz = fsSync.statSync(fp).size;
    console.log(`  emitted: ${path.relative(REPO_ROOT, fp)} (${sz.toLocaleString()} bytes)`);
  }

  return meta;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const useCache = !process.argv.includes('--no-cache');
  buildCat5Db13({ useCache }).catch((err) => {
    console.error('[cat5-db13] FATAL:', err);
    process.exit(1);
  });
}
