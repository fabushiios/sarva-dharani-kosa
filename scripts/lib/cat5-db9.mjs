#!/usr/bin/env node
/**
 * F21 — Category V Deep Expansion: DB9 rKTs Derge Kangyur Tantra (Toh 360–845)
 *
 * Acquires CC0-1.0 `tokushige-koyasan/tibetan-corpus` (shallow sparse clone of
 * `catalog.csv`, `texts/kangyur`, `texts_wylie/kangyur`) and fetches rKTs
 * `D/D.xml` + `general/standard.xml` sequentially (concurrency = 1).
 *
 * Filters strictly to `section === 'kangyur'` and `360 <= tohNum <= 845`
 * (497 works including 11 sub-letter works D460a..D842a; ZERO overlap with
 * baseline Zungdu D846–D1108 in `public/data/tier23/db9_rkts.json`).
 *
 * Slices each file strictly between `{D<id>}` and the next `{D<otherId>}`,
 * converts directly from Tibetan Unicode (avoiding `texts_wylie`'s 780 `\uXXXX`
 * bugs) with Derge `ངྷ→དྷ` correction and `b→v` restoration, and validates EVERY
 * `hasCleanSanskritIast: true` snippet in-process against BOTH real TypeScript
 * Siddhaṃ transliterators (`src/core/sanskrit/transliterator.ts#iastToSiddham`
 * and `src/core/transliterator.ts#iastToSiddhamUnicode`) via `tsx/esm/api`.
 *
 * Emits:
 * - Raw cache:       data/raw/tier5/cat5/db9/**
 * - Compiled JSON:   public/data/tier5/cat5_db9_rkts_tantra_ext*.json (auto-split @ 15 MiB, < 18 MiB)
 * - Lossless TS:     src/data/generated/category5Db9*.ts (auto-split @ 15 MiB, < 18 MiB)
 *
 * Exports:
 * - buildCat5Db9(options?: { useCache?: boolean }): Promise<Cat5Db9Meta>
 */

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const RAW_DIR = path.join(REPO_ROOT, 'data/raw/tier5/cat5/db9');
const CORPUS_REPO_DIR = path.join(RAW_DIR, 'tibetan-corpus');
const D_XML_PATH = path.join(RAW_DIR, 'D.xml');
const STANDARD_XML_PATH = path.join(RAW_DIR, 'standard.xml');
const OUT_JSON_DIR = path.join(REPO_ROOT, 'public/data/tier5');
const OUT_TS_DIR = path.join(REPO_ROOT, 'src/data/generated');

const TIBETAN_CORPUS_GIT_URL = 'https://github.com/tokushige-koyasan/tibetan-corpus.git';
const RKTS_D_XML_URL = 'http://www.rkts.org/rkts1/data/collections/D/D.xml';
const RKTS_STANDARD_XML_URL = 'http://www.rkts.org/rkts1/data/general/standard.xml';

const SPLIT_THRESHOLD_BYTES = 15 * 1024 * 1024; // 15 MiB
const HARD_CEILING_BYTES = 18 * 1024 * 1024; // 18 MiB
const SINGLE_RECORD_MAX_BYTES = 14 * 1024 * 1024; // 14 MiB
const ENVELOPE_RESERVE_BYTES = 64 * 1024; // 64 KiB

// ============================================================================
// 1. Lazy Loader for Real Repository TypeScript Siddhaṃ Transliterators
// ============================================================================

let _realTransliteratorsPromise = null;

export function loadRealTransliterators() {
  if (!_realTransliteratorsPromise) {
    _realTransliteratorsPromise = Promise.all([
      tsImport('../../src/core/sanskrit/transliterator.ts', import.meta.url),
      tsImport('../../src/core/transliterator.ts', import.meta.url),
    ]).then(([primaryMod, m1Mod]) => ({
      iastToSiddham: primaryMod.iastToSiddham,
      iastToSiddhamUnicode: m1Mod.iastToSiddhamUnicode,
    }));
  }
  return _realTransliteratorsPromise;
}

// ============================================================================
// 2. Verbatim Repo Hygiene & Validation Regexes
// ============================================================================

const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u;
const BMP_COMPAT_RE = /[\uF900-\uFAFF]/;
const UNRESOLVED_GAIJI_RE = /#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/;
const FORBIDDEN_MARKER_RE = /\b(?:TODO|FIXME)\s*:|\blorem ipsum\b/i;

const VALID_IAST_VERSE_RE =
  /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/;
const HAS_SANSKRIT_LETTER_RE =
  /[a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ]/;
const NOTO_SANS_SIDDHAM_VALID_RE = /^[\u{11580}-\u{115B5}\u{115B8}-\u{115DD} ]+$/u;

const UNICODE_ENGLISH_LEAK_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:the|and|with|from|this|that|section|chapter|folio|edition|page|translated|sanskrit|tibetan|manuscript|homage|protect|grant|pacify|illness|untimely|death|defeating|buddhas|sentient|beings|accomplish|blessed|awakened|please|remember|rigveda|similar|rhetorical|structure|dieser|zitiert)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])/i;

const ENCODING_SIGLUM_LEAK_RE =
  /(?:(?<=\s|^)\.[tdnrsmlh]|~n|\^n|"s|`s|-i\b|\+[a-z]|(?<![a-zA-Z])[A-Z]{2,}(?![a-z])|r-i)/;

const BOILERPLATE_RE =
  /\b(?:Based on|Input by|COPYRIGHT|Creative Commons|Final Rubric|Subject\(s\):|miniature|This text has been|All rights reserved|Permanent link)\b|https?:\/\/|\bfunction\s*\(|\$\(\s*["']/i;

const BANNED_GENERIC_FALLBACK_RE =
  /sarva-tathāgata-hṛdaya-dhāraṇī svāhā|munimuni mahāmuni śākyamuni|oṃ namo bhagavate svāhā/i;

const CASE_SENSITIVE_EWTS_RE =
  /(?:oM|hU~M|swA|phaT|r-i|l-i|\+[a-z]|(?<![a-zA-Z])[A-Z]{2,}(?![a-z])|~n|\^n|(?<=\s|^)\.[tdnrsmlh]|"s|`s|-i\b)/;

const CASE_INSENSITIVE_EWTS_RE =
  /\bye\s+ṅharmā\b|\bsarba|\bbidyā|\bbadzra|\bbajra|\byaḥkṣa|ṅh|ḥḥ|ṃṃ|āā|īī|ūū/i;

const TIB_ROMAN_LEAK_RE =
  /(?<![a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])(?:rdo|rje|rdorje|rgyud|sngags|sṅags|gzungs|gzuṅs|zhes|byas|byed|rnams|thams|cad|chos|sems|sangs|saṅs|rgyas|byang|byaṅ|chub|snying|sñiṅ|bcom|ldan|gsungs|gsuṅs|brjod|bsgom|bskyed|srungs|sruṅs|sruṅ|shig|zhig|zhing|kyi|kyis|kyang|kyaṅ|gyi|gyis|gyur|dang|daṅ|yaṅ|rluṅ|rlung|steṅ|steng|phyag|phyed|mchod|dkyil|bdag|skad|tshe|grangs|graṅs|stobs|khro|khros|khrod|rims|smras|spyan|spyod|sprul|sprin|stong|stoṅ|ston|nges|ṅes|ngan|ṅan|rnal|mkha|gshegs|phags|bzhin|tshogs|tshig|tshul|snang|snaṅ|bsgrub|sgrub|rtog|dngos|dṅos|dpal|gtor|phrin|dbang|dbaṅ|rdzogs|nyon|ñon|mongs|moṅs|zhabs|zhal|khrag|dkar|dmar|sngon|sṅon|sṅa|sṅo|ljang|ljaṅ|lha|lhas|lhan|lho|lhor|śar\s+du|nub\s+tu|seṅ\s+ge|yi\s+ges?|sbyin|sbyor|sbyoṅ|sbyong|skye|skyes|skyed|dz|zh|yin|yis|gis|gayas|gayon|gayo|gayel|baskum|basdu|bargyan|rkaṅ|rduṅ|sdom|spel|rtag|ltuṅ|sgrol|sgeg|spyaṅ|byuṅ|byis|srin|rdeg|lṅas|rcen|grul|gyen|dapral|lte|khyed|khyod|khyad|phyes|brud|grib|rcom|drag|mig|thod\s+par|na\s+mor|na\s+mos|na\s+moṅ|na\s+mon|na\s+mod|ga\s+pur)(?![a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])/i;

const IMPOSSIBLE_CLUSTER_RE = /[kgṅcjñṭḍṇtdnpbmyrlvśṣsh]{7,}/i;

function stripPuaCompatSurrogates(raw) {
  if (!raw) return '';
  return String(raw)
    .normalize('NFC')
    .replace(/\uF141/g, '\u0310')
    .replace(/[\uF900-\uFAFF]/g, (c) => c.normalize('NFKC'))
    .replace(/[\uF900-\uFAFF]/g, '')
    .replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u00AD\u200B-\u200D\u2028\u2029\uFEFF]/g, '')
    .trim();
}

function assertBaseHygiene(str, label) {
  if (typeof str !== 'string') return;
  if (LONE_SURROGATE_RE.test(str)) throw new Error(`Lone surrogate leak in ${label}`);
  if (PUA_RE.test(str)) throw new Error(`PUA leak in ${label}: ${str.slice(0, 80)}`);
  if (BMP_COMPAT_RE.test(str)) throw new Error(`BMP compat leak in ${label}: ${str.slice(0, 80)}`);
  if (UNRESOLVED_GAIJI_RE.test(str)) throw new Error(`Gaiji tag leak in ${label}: ${str.slice(0, 80)}`);
  if (FORBIDDEN_MARKER_RE.test(str)) throw new Error(`Forbidden TODO/FIXME/lorem marker in ${label}`);
}

// ============================================================================
// 3. Acquisition: Sparse Git Clone + Sequential rKTs XML Fetch
// ============================================================================

function ensureTibetanCorpusClone(useCache) {
  const catalogFile = path.join(CORPUS_REPO_DIR, 'catalog.csv');
  const sampleText = path.join(CORPUS_REPO_DIR, 'texts/kangyur/D0360.txt');
  const sampleWylie = path.join(CORPUS_REPO_DIR, 'texts_wylie/kangyur/D0360.txt');

  if (
    useCache &&
    fsSync.existsSync(catalogFile) &&
    fsSync.existsSync(sampleText) &&
    fsSync.existsSync(sampleWylie)
  ) {
    console.log('[cat5-db9] Reusing cached tokushige-koyasan/tibetan-corpus sparse clone.');
    return;
  }

  if (fsSync.existsSync(CORPUS_REPO_DIR)) {
    fsSync.rmSync(CORPUS_REPO_DIR, { recursive: true, force: true });
  }
  fsSync.mkdirSync(RAW_DIR, { recursive: true });

  console.log('[cat5-db9] Shallow sparse-cloning CC0 tokushige-koyasan/tibetan-corpus...');
  execFileSync(
    'git',
    ['clone', '--depth', '1', '--filter=blob:none', '--sparse', TIBETAN_CORPUS_GIT_URL, CORPUS_REPO_DIR],
    { stdio: 'inherit' }
  );
  execFileSync(
    'git',
    ['-C', CORPUS_REPO_DIR, 'sparse-checkout', 'set', 'texts/kangyur', 'texts_wylie/kangyur'],
    { stdio: 'inherit' }
  );
}

async function fetchUrlSequentialWithRetry(url, destPath, useCache) {
  if (useCache && fsSync.existsSync(destPath)) {
    const stat = fsSync.statSync(destPath);
    if (stat.size > 1024) {
      console.log(`[cat5-db9] Reusing cached ${path.basename(destPath)} (${stat.size.toLocaleString()} bytes).`);
      return fs.readFile(destPath, 'utf8');
    }
  }

  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90000);
    try {
      console.log(`[cat5-db9] Fetching ${url} (attempt ${attempt}/4)...`);
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'sarva-dharani-kosa-cat5-db9/1.0' },
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      const text = await res.text();
      if (text.length < 1024) throw new Error(`Truncated XML response (${text.length} chars) from ${url}`);
      await fs.writeFile(destPath, text, 'utf8');
      console.log(`[cat5-db9] Cached ${path.basename(destPath)} (${Buffer.byteLength(text, 'utf8').toLocaleString()} bytes).`);
      return text;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < 4) {
        const waitMs = 1500 * Math.pow(2, attempt - 1);
        console.warn(`[cat5-db9] Retry after ${waitMs}ms: ${err.message}`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }
  throw lastErr;
}

// ============================================================================
// 4. CSV & rKTs XML Parsers
// ============================================================================

function parseCsvLine(line) {
  const fields = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        fields.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
  }
  fields.push(cur);
  return fields;
}

function parseCatalogCsv(rawCsv) {
  const lines = rawCsv.split(/\r?\n/).filter((l) => l.length > 0);
  const headers = parseCsvLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = parseCsvLine(lines[i]);
    const obj = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = vals[j] ?? '';
    }
    rows.push(obj);
  }
  return rows;
}

function decodeXmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function extractXmlTag(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? decodeXmlEntities(m[1]).replace(/<[^>]+>/g, '').trim() : '';
}

function parseDXml(xmlStr) {
  const map = new Map();
  let totalRangeItems = 0;
  for (const m of xmlStr.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const block = m[1];
    const ref = extractXmlTag(block, 'ref');
    if (!ref) continue;
    const cat = extractXmlTag(block, 'cat');
    const rkts = extractXmlTag(block, 'rkts');
    const vol = extractXmlTag(block, 'vol');
    const sec = extractXmlTag(block, 'sec');
    const tib = extractXmlTag(block, 'tib');

    const dm = ref.match(/^D(\d+)([a-zA-Z]?)$/);
    if (dm) {
      const n = Number(dm[1]);
      if (n >= 360 && n <= 845 && cat === 'K') totalRangeItems++;
    }

    if (!map.has(ref)) {
      map.set(ref, { ref, cat, rkts, vol, sec, tib });
    }
  }
  return { dMap: map, dRangeItemsCount: totalRangeItems };
}

function parseStandardXmlKangyur(xmlStr) {
  // CRITICAL: filter STRICTLY to rktsTyp === 'K' so Bon ('B') / Tengyur ('T') IDs never collide!
  const kMap = new Map();
  for (const m of xmlStr.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const block = m[1];
    const rktsTyp = extractXmlTag(block, 'rktsTyp');
    if (rktsTyp !== 'K') continue;
    const rkts = extractXmlTag(block, 'rkts');
    if (!rkts) continue;
    const skt = extractXmlTag(block, 'skt');
    const skt1 = extractXmlTag(block, 'skt1');
    const tib = extractXmlTag(block, 'tib');
    if (!kMap.has(rkts) || (!kMap.get(rkts).skt && skt)) {
      kMap.set(rkts, { rkts, skt, skt1, tib });
    }
  }
  return kMap;
}

// ============================================================================
// 5. Stage 1 & Stage 2: Exact Work-Boundary Slicing & Mantra Segmentation
// ============================================================================

function sliceAndCleanWork(rawText, unpaddedId) {
  // 1. Slice strictly between `{${unpaddedId}}` and next `{D<otherId>}` (ignoring `{Dxxx-N}` chapter tags)
  const startTag = `{${unpaddedId}}`;
  const startIdx = rawText.indexOf(startTag);
  let slice = startIdx >= 0 ? rawText.slice(startIdx + startTag.length) : rawText;

  const boundaryRe = /\{D(\d+[a-zA-Z]?)\}/g;
  let m;
  while ((m = boundaryRe.exec(slice)) !== null) {
    const foundId = `D${m[1]}`;
    if (foundId !== unpaddedId) {
      slice = slice.slice(0, m.index);
      break;
    }
  }

  // 2. Strip chapter markers `{Dxxx-N}`, volume/folio/page brackets `[V:077]`, `[1b.1]`, `[2a]`
  slice = slice
    .replace(/\{D\d+[a-zA-Z]?-\d+\}/g, '')
    .replace(/\[(?:V:\d+|\d+[ab](?:\.\d+)?)\]/g, '');

  // 3. Resolve Pedurma apparatus `{a,b}` and `(a,b)` -> keep second (corrected) reading `$1`
  for (let pass = 0; pass < 2; pass++) {
    slice = slice.replace(/[{(][^,})]*,([^})]*)[})]/g, '$1');
  }

  // 4. Strip ornaments, numerals, placeholders, editorial brackets, join lines seamlessly
  slice = slice
    .replace(/[༄༅༈༑༠-༩x`()[\]{}]/g, '')
    .replace(/\r?\n+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // 5. Strip opening `རྒྱ་གར་སྐད་དུ། ... བོད་སྐད་དུ། <Tibetan title>།` within first 600 chars ONLY
  const head = slice.slice(0, 600);
  const bodIdx = head.indexOf('བོད་སྐད་དུ');
  if (bodIdx >= 0) {
    const afterBod = slice.slice(bodIdx);
    const shadIdx = afterBod.indexOf('།');
    if (shadIdx >= 0 && shadIdx <= 250) {
      // Advance past the Tibetan title's closing shad(s)
      const rest = afterBod.slice(shadIdx + 1);
      const nextShadIdx = rest.indexOf('།');
      if (nextShadIdx >= 0 && nextShadIdx <= 220) {
        slice = rest.slice(nextShadIdx + 1).replace(/^[།༎༔\s]+/, '');
      } else {
        slice = rest.replace(/^[།༎༔\s]+/, '');
      }
    }
  }

  return stripPuaCompatSurrogates(slice);
}

// CRITICAL: STRICTLY exclude native Tibetan vowels 0F72 (ི), 0F74 (ུ), 0F7A (ེ), 0F7C (ོ)!
const SANSKRIT_MARK_RE =
  /[\u0F00\u0F4A-\u0F4E\u0F52\u0F57\u0F65\u0F69\u0F71\u0F73\u0F75-\u0F79\u0F7B\u0F7D-\u0F85\u0F9A-\u0F9E\u0FB5\u0FB7\u0FB9]/;

const SANSKRIT_STACK_RE =
  /བཛྲ|པདྨ|རཏྣ|སརྦ|སཏྭ|ཏདྱ|སྭ|ཀྵ|ཛྙ|ཏྲ|པྲ|དྷ|བྷ|གྷ|ཛྷ|ཌྷ|ངྷ|ཙྪ|སྥ|ནྟ|མྦ|ཎྜ|ཏྟ|དྡ|ཀྐ|པྤ|ཏྨ|དྨ|ཕཊ|ཥཊ|བཽ|མྱཀ|ཨུཏྤ/;

const TIB_ONLY_CHARS_RE = /[\u0F5E\u0F5F\u0F60\u0FAE\u0FAF\u0F88\u0F89\u0F8D\u0F8E]/;
const TIB_PALATAL_RE = /[ཅཆཇྕྖྗ]/;
const TIB_POST_SUFFIX_RE = /(?:གས|ངས|བས|མས)$/;
const TIB_PREFIX_STRUCT_RE =
  /^(?:གཡ|བས[\u0F90\u0F92\u0F94\u0F99\u0FA1\u0FA3\u0FA9]|བར[\u0F90\u0F92\u0F94\u0F97\u0F99\u0FA3]|བལ[\u0F9F\u0FA1]|ག[ཅཉཏདནཙཞཟཤས]|ད[ཀགངཔབམ]|བ[ཀགཅཏདནཙཞཟཤས]|མ[ཁགངཆཇཉཏཐདནཚཛ]|འ[ཁགཆཇཐདཕབཚཛ])[\u0FAD\u0FB1\u0FB2\u0FB3]?[\u0F72\u0F74\u0F7A\u0F7C]?[གངདནབམའརལས]?[སད]?$/;

// Unmistakably Tibetan syllables (NEVER include simple CV or Sanskrit-colliding syllables like བུ/པོ/སོ/དམ/རྨི/བས/པས/ནས/ལས!)
const TIBETAN_DEFINITE_SYLS = new Set([
  'ཞེས', 'ཅེས', 'ཤེས', 'བྱས', 'བྱེད', 'བྱའོ', 'པའི', 'བའི', 'ཀྱི', 'ཀྱིས', 'ཀྱང', 'གྱི', 'གྱིས', 'གྱུར',
  'དང', 'ཡང', 'རྣམས', 'ཐམས', 'ཅད', 'ཆོས', 'སེམས', 'སྔགས', 'གཟུངས', 'རྒྱུད', 'མདོ', 'སངས', 'རྒྱས', 'བྱང', 'ཆུབ',
  'སྙིང', 'རྡོ', 'རྗེ', 'བཅོམ', 'ལྡན', 'འདས', 'གསུངས', 'བརྗོད', 'བསྒོམ', 'བསྐྱེད', 'སྲུངས', 'སྲུང', 'ཤིག', 'ཅིག',
  'ཞིག', 'ཞིང', 'ཅིང', 'ཤིང', 'ཕྱག', 'ཕྱེད', 'མཆོད', 'དཀྱིལ', 'འཁོར', 'བདག', 'སྐད', 'བོད', 'རྒྱ', 'གཤེགས', 'འཕགས',
  'བཞིན', 'ཚོགས', 'ཚིག', 'ཚུལ', 'སྣང', 'སྒྲུབ', 'བསྒྲུབ', 'རྟོག', 'དངོས', 'དཔལ', 'གཏོར', 'ཕྲིན', 'དབང', 'རྫོགས',
  'ཁྲོ', 'ཁྲོས', 'ཁྲོད', 'ཀླུ', 'སྔོན', 'སྔ', 'སྔོ', 'སྤྲིན', 'སྤྱན', 'སྤྱོད', 'སྤྱོན', 'སྤྱི', 'སྤྲུལ',
  'སྟོང', 'སྟོན', 'རྣལ', 'འབྱོར', 'མཁའ', 'འགྲོ', 'རླུང', 'རང', 'ནང', 'ཁང', 'སྦྱར', 'སྦྱིན', 'སྦྱོར', 'སྦྱོང',
  'སྐྱེ', 'སྐྱེས', 'སྒྲ', 'སྒྲོགས', 'སྤངས', 'སྟེང', 'ལྷ', 'ལྷན', 'ཡིག', 'སྟེ', 'སོགས', 'གྲོང', 'ཁྱེར',
  'རྒྱལ', 'བློ', 'གྲོས', 'བསྟན', 'བཤད', 'གཞན', 'འདི', 'དེའི', 'འོད', 'ཟེར',
  'འབར', 'འཇིག', 'འཇིགས', 'འཇོམས', 'འཕྲོ', 'འཕྲོག', 'འཁྲུགས', 'འགྱུར', 'འབྱུང', 'འཚལ', 'འཛིན', 'འདོད', 'འདུལ',
  'བཟུང', 'བཟླས', 'བསྲུང', 'བསྐོར', 'བསྟོད', 'བསྒྱུར', 'བསྡུས', 'བཀོད', 'བཀའ', 'བཀྲ', 'བགེགས', 'བགྱི', 'བགྱིད',
  'བཏགས', 'བཏབ', 'བཏུད', 'བདེ', 'བདུད', 'བདུན', 'བརྟན', 'བརྟག', 'བརླབ', 'བསམ', 'བསོད', 'བསླབ', 'བཞུགས',
  'བཞི', 'བཞག', 'གཅིག', 'གཉིས', 'གསུམ', 'གནས', 'གནོད', 'གསོལ', 'གསལ', 'གསང', 'གཙོ', 'གཟིགས', 'གཞོན', 'གཞི',
  'དཀར', 'དམར', 'དགའ', 'དགེ', 'དགོངས', 'དགོས', 'དགྲ', 'དཔེ', 'དཔུང', 'དབུ', 'དབུས', 'དམིགས', 'དམག',
  'མགོན', 'མགྲིན', 'མངོན', 'མཚན', 'མཚོ', 'མཚོན', 'མཐའ', 'མཐོང', 'མཐུ', 'མདུན', 'མཛད', 'མཛེས', 'མཉམ', 'མཉེས',
  'རིགས', 'རིམས', 'རྒྱན', 'རྒྱབ', 'རྒྱུ', 'རྒྱུན', 'རྒྱུས', 'རྟགས', 'རྟེན', 'རྣམ', 'རྩ', 'རྩེ',
  'ལུས', 'ངག', 'ཡིད', 'སྐུ', 'གསུང', 'ཐུགས', 'ཉོན', 'མོངས', 'ཉིད', 'ཉིན', 'ཞབས', 'ཞལ', 'ཁྲག', 'ལྗང',
  'ཕྱོགས', 'ཚེ', 'གྲངས', 'སྟོབས', 'སྨྲས', 'ངེས', 'ངན', 'ཕྱིར', 'ཕྱི', 'ནོར', 'རིན', 'ཆེན', 'མིང', 'དོན',
  'ཚད', 'མེད', 'ཡོད', 'མིན', 'མཉན', 'ལེགས', 'ལེའུ', 'དེས', 'ལྔ', 'དྲུག',
  'བརྒྱད', 'དགུ', 'བཅུ', 'བརྒྱ', 'ཁྲི', 'འབུམ', 'སྒོ', 'སྒོམ', 'སྒྲིབ', 'སྐབས', 'སྐལ', 'སྐུལ', 'སྐྱོབ',
  'སྐྱོང', 'སྐྲག', 'སྤོས', 'སྤོང', 'སྦས', 'སྦེད', 'སྨན', 'སྨོན', 'སྲོག', 'སྲེག', 'སློབ', 'སླར', 'སློང',
  'ཡིན', 'ཡིས', 'གིས', 'གཡས', 'གཡོན', 'གཡོ', 'གཡེལ', 'བསྐུམ', 'བསྡུ', 'བརྒྱན', 'རྐང', 'རྡུང',
  'སྡོམ', 'སྤེལ', 'རྟག', 'ལྟུང', 'སྐྱེད', 'ཕྱེས', 'དྲན', 'རེག', 'བྲུད', 'སྒྲོལ', 'སྒེག', 'སྤྱང',
  'ཉལ', 'ཁྱེད', 'ཁྱོད', 'ཁྱད', 'གྲིབ', 'ཐོག', 'ཐོབ', 'རྩོམ', 'རིང', 'པོར', 'དྲང', 'བྱུང',
  'ལྷས', 'སྲིན', 'ལྟེ', 'དཔྲལ', 'མིག', 'དྲག', 'བྱིས', 'རྡེག', 'ལྔས', 'རྩེན', 'གྲུལ', 'བུམ',
  'གྱེན', 'སེལ', 'ཐལ', 'མྱུ', 'རལ', 'རིམ', 'མོང', 'སོང', 'བྲིས', 'ངམ', 'འོ', 'ངོ',
  'ལྷོ', 'ལྷོར', 'གེས', 'ནུབ', 'སེང',
]);

// Tibetan prose bigrams (NOTE: deliberately excludes "གི|ནི" which matches Sanskrit kuruṃgini in D536!)
const TIBETAN_BIGRAMS = new Set([
  'ཡི|གེ', 'ཡི|གེས', 'ཡི|གེར', 'གི|ཡི', 'དེ|ནས', 'དེ|ལ', 'དེ|ནི', 'འདི|ནི', 'བྱ|བ', 'བྱ|སྟེ', 'དང|པོ', 'སྙིང|པོ',
  'རིན|ཆེན', 'བླ|མ', 'སྔགས|སོ', 'སྔགས|ནི', 'ལ|སོགས', 'པར|བྱ', 'བར|བྱ', 'ས|བོན',
  'གོ|ཆ', 'དུ|སྦྱར', 'ལས|ནི', 'དེ|དག', 'གང|གི', 'གང|དག', 'མི|འགྱུར', 'མ|ལུས',
  'སོ|སོར', 'རབ|ཏུ', 'ཡོངས|སུ', 'མངོན|པར', 'རྣམ|པར', 'ལེགས|པར', 'ཤིན|ཏུ', 'མཆོག|ཏུ',
  'ཀུན|ཏུ', 'ཐམས|ཅད', 'འདི|སྐད', 'དུས|གཅིག', 'དེ|ཚེ', 'དེ|བཞིན', 'ཇི|ལྟར', 'དེ|ལྟར',
  'འདི|ལྟར', 'གལ|ཏེ', 'ཅི|སྟེ', 'དེ|ཕྱིར', 'འདི|ནས', 'དེ|ཡི', 'དེ|ཡིས', 'གང|ཞིག',
  'ལས|བྱུང', 'ལྷས|བྱིན', 'རིམ|པས', 'རྟག|ཏུ', 'དྲག|ཏུ', 'དྲག|པོ', 'ཐ|མར', 'ཐོད|པར',
  'ལྟེ|བར', 'ཕྲག|གཡས', 'རྐང|པ', 'རྐང|གཡས', 'ག|པུར', 'སེར|ཏེ', 'ཡིན|ཏེ', 'པ|ཡིན',
  'བ|ཡིན', 'དུག|སེལ', 'ཐལ|མོ', 'གྲུལ|བུམ', 'ལག|ན', 'རལ|གྲི', 'མྱུ|གུ', 'གྱེན|དུ',
  'དུ|ལྟ', 'དག|ཕཊ', 'ལཾ|ནི', 'མི|གཡོ', 'སེན|མོ', 'ཁ|དོག', 'པོ|ལ',
  'ཤར|དུ', 'ལྷོ|རུ', 'ནུབ|ཏུ', 'བྱང|དུ', 'དབུས|སུ', 'སྟེང|དུ', 'འོག|ཏུ',
  'སེང|གེ', 'ལྷ|མོ', 'ལྷ|མོས', 'མེ|ལྷ',
]);

const MANTRA_OPENER_RE =
  /^(?:ༀ|ཨོ[ཾྃ]|ཏ་?དྱ་?ཐཱ(?=[་༌\s]|$)|ཏད་ཐྱ་ཏ(?=[་༌\s]|$)|ན་མཿ|ན་མོ(?:(?=[་༌\s]|$)|[྅ཿ]|ར?ཏྣ|སྟ)|ཡེ་[དང]ྷརྨཱ|ཨཱཿ\s*ཧཱུ|ཛཿ་?ཧཱུ[ྃཾ]|ཧཱུ[ྃཾ]་?ཧཱུ[ྃཾ])/;

const INLINE_OPENER_RE =
  /(?<=^|[་༌\s])(?:ༀ|ཨོ[ཾྃ]|ཏ་?དྱ་?ཐཱ(?=[་༌\s]|$)|ན་མཿ|ན་མོ(?:(?=[་༌\s]|$)|[྅ཿ]|ར?ཏྣ|སྟ)|ཡེ་[དང]ྷརྨཱ)/;

const NAMO_SKT_LEXEME_RE =
  /བུདྡྷ|དྷརྨ|སངྒྷ|སཾ་?གྷ|རཏྣ|སརྦ|བྷ་?ག|ཏ་?ཐཱ|མཉྫུ|ཨཱརྱ|ཤཱཀྱ|བཛྲ|པདྨ|གུ་?རུ|ལོ་?ཀེ|ཨ་?མི་?ཏ|མཻ་?ཏྲེ|བཻ་?ཤྲ|མ་?ཎི|ཏཱ་?ར|དེ་?བ|པྲ་?མོ|ཙ་?མུན|གཽ་?རི|ཙཽ་?རི|ཙནྜ|ན་?ཏ་?ཀུ|སམྱཀ|ཨརྷ/;

const BARE_OPENER_ONLY_RE = /^(?:ཏ་?དྱ་?ཐཱ|ཏད་ཐྱ་ཏ|ན་མ[ོཿ])$/;
const BARE_TERMINATOR_ONLY_RE = /^(?:སྭཱ?་?ཧཱ|བཽ་?ཥཊ|བ་?ཥཊ)$/;
const TIB_DATIVE_SVAHA_RE = /^(?:མེ|ས|ཉི་མ|ཟླ་བ|ཆུ|རླུང|ཤ་བ་རི|ཨརྠ་ཤ་བ་རི)་ལ་སྭཱ?་?ཧཱ$/;

const MANTRA_TERMINATOR_RE =
  /(?:སྭཱ་?ཧཱ|སྭ་ཧཱ|ཧཱུ[ྃཾ]|ཕཊ|བཽ་?ཥཊ|བ་?ཥཊ|ཧོཿ|ཨཱཿ|ན་?མཿ|ཧཾ|ཧྃ|ཨཿ|ཕྲེཾ|ཁཾ|བྃ|ཏྲཱཾ|ཧྲཱིཿ)$/;

const TIB_FINAL_PARTICLE_RE = /^(?:ནོ|ཏོ|སོ|འོ|གོ|ངོ|དོ|བོ|མོ|རོ|ལོ|ནི|དང|ལས|ནས)$/;

function isSanskritStrongSyl(syl) {
  if (TIBETAN_DEFINITE_SYLS.has(syl)) return false;
  return SANSKRIT_MARK_RE.test(syl) || SANSKRIT_STACK_RE.test(syl);
}

function isTibetanDefiniteSyl(syl) {
  if (!syl) return false;
  if (TIB_ONLY_CHARS_RE.test(syl)) return true;
  if (TIBETAN_DEFINITE_SYLS.has(syl)) return true;
  if (SANSKRIT_MARK_RE.test(syl)) return false;
  if (isSanskritStrongSyl(syl)) return false;
  if (TIB_PALATAL_RE.test(syl)) return true;
  if (syl.length >= 3 && TIB_POST_SUFFIX_RE.test(syl)) return true;
  if (syl.length >= 3 && TIB_PREFIX_STRUCT_RE.test(syl)) return true;
  return false;
}

function splitTibetanSyllables(clause) {
  return clause
    .split(/[་༌\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function findFirstTibetanBigram(syls) {
  for (let i = 0; i < syls.length - 1; i++) {
    if (TIBETAN_BIGRAMS.has(`${syls[i]}|${syls[i + 1]}`)) return i;
  }
  return -1;
}

function analyzeClause(rawClause) {
  let text = rawClause.replace(/^[་༌\s]+|[་༌\s]+$/g, '').trim();
  if (!text) return null;

  let trimmedLead = false;
  let trimmedTail = false;

  // 1. Trim leading Tibetan prose before inline mantra opener
  if (!MANTRA_OPENER_RE.test(text)) {
    const inlineMatch = text.match(INLINE_OPENER_RE);
    if (inlineMatch && inlineMatch.index > 0) {
      const prefix = text.slice(0, inlineMatch.index).trim();
      const prefixSyls = splitTibetanSyllables(prefix);
      const hasTibPrefix =
        prefixSyls.some((s) => isTibetanDefiniteSyl(s)) || findFirstTibetanBigram(prefixSyls) >= 0;
      const tailCandidate = text.slice(inlineMatch.index).replace(/^[་༌\s]+/, '').trim();
      const tailSyls = splitTibetanSyllables(tailCandidate);
      const tailSkt = tailSyls.filter((s) => isSanskritStrongSyl(s)).length;
      const prefixLastTwo = prefixSyls.slice(-2).join('|');
      const isLetterGlossLead =
        (prefixLastTwo === 'ཡི|གེ' || prefixLastTwo === 'ས་|བོན' || prefixLastTwo === 'ས|བོན') &&
        !MANTRA_TERMINATOR_RE.test(tailCandidate) &&
        tailSkt <= 1;
      const isTibGenitiveTail =
        !MANTRA_TERMINATOR_RE.test(tailCandidate) &&
        tailSkt <= 1 &&
        tailSyls.length <= 3 &&
        /^(?:ཡི|ཡིས|གི|གིས|ནི|ཏེ|སྟེ|ལ|དུ|ཏུ|རུ|སུ|ལས|ནས)$/.test(tailSyls[tailSyls.length - 1] || '');
      if (hasTibPrefix && !isLetterGlossLead && !isTibGenitiveTail) {
        text = tailCandidate;
        trimmedLead = true;
      }
    }
  }

  // 2. Trim trailing Tibetan quote/commentary tail directly attached without a shad
  let syls = splitTibetanSyllables(text);
  if (syls.length >= 3) {
    let cutIdx = -1;
    for (let i = 1; i < syls.length; i++) {
      if (syls[i] === 'ཞེས' || syls[i] === 'ཅེས' || syls[i] === 'ཤེས') {
        const leftSyls = syls.slice(0, i);
        const leftJoined = leftSyls.join('་');
        const leftSkt = leftSyls.filter((s) => isSanskritStrongSyl(s)).length;
        if (MANTRA_TERMINATOR_RE.test(leftJoined) || leftSkt >= 2) {
          cutIdx = i;
          break;
        }
      }
      const isBigramStart = i + 1 < syls.length && TIBETAN_BIGRAMS.has(`${syls[i]}|${syls[i + 1]}`);
      if ((isTibetanDefiniteSyl(syls[i]) || isBigramStart) && i >= 2) {
        const leftSyls = syls.slice(0, i);
        const leftJoined = leftSyls.join('་');
        if (MANTRA_TERMINATOR_RE.test(leftJoined)) {
          cutIdx = i;
          break;
        }
      }
    }
    if (cutIdx > 0) {
      syls = syls.slice(0, cutIdx);
      text = syls.join('་');
      trimmedTail = true;
    }
  }

  if (syls.length === 0) return null;

  let tibCnt = 0;
  let sktCnt = 0;
  for (const s of syls) {
    if (isTibetanDefiniteSyl(s)) tibCnt++;
    if (isSanskritStrongSyl(s)) sktCnt++;
  }
  const bigram = findFirstTibetanBigram(syls);
  const startsOpener = MANTRA_OPENER_RE.test(text);
  const endsTerm = MANTRA_TERMINATOR_RE.test(text);
  const endsTibFinal = TIB_FINAL_PARTICLE_RE.test(syls[syls.length - 1]);

  return {
    text,
    syls,
    tibCnt,
    sktCnt,
    bigram,
    startsOpener,
    endsTerm,
    endsTibFinal,
    trimmedLead,
    trimmedTail,
  };
}

function isShortOmProseMention(c) {
  if (c.syls.length < 2) return false;
  const BIJA_SYL_RE = /^(?:ༀ|ཨོ[ཾྃ]|ཧཱུ[ྃཾ]|ཨཱཿ|ཕཊ|ཛཿ|ཧོཿ|བ[ཾྃ]|ཏྲཱ[ཾྃ]|ཧྲཱིཿ)$/;
  if (!BIJA_SYL_RE.test(c.syls[0])) return false;
  let k = 1;
  while (k < c.syls.length && BIJA_SYL_RE.test(c.syls[k])) k++;
  if (k >= c.syls.length) return false;
  const nextSyl = c.syls[k];
  const lastSyl = c.syls[c.syls.length - 1];
  if (/^(?:ཡིན|ཡིས|གིས|སེར|ཞེས|ཅེས|ཞེ|དང)$/.test(nextSyl)) return true;
  if (/^(?:ནི|ལ|གི|ནས|ལས|སོ|ཏེ|དེ|དུ)$/.test(nextSyl)) {
    if (c.syls.length <= 3) return true;
    if (!c.endsTerm && c.sktCnt <= 1) return true;
    if (c.syls.length <= 8 && /^(?:ཡིན|ནི|ཏེ|སྟེ|པ|བ|པར|བར|པས|བས|ངོ|འོ|སིཧླ)$/.test(lastSyl)) return true;
  }
  return false;
}

function extractTibetanMantraSpans(cleanedWorkText) {
  const rawClauses = cleanedWorkText.split(/[།༎༔]+/);
  const clauses = [];
  for (const rc of rawClauses) {
    const c = analyzeClause(rc);
    if (c) clauses.push(c);
  }

  const spans = [];
  const seen = new Set();

  let i = 0;
  while (i < clauses.length) {
    const c = clauses[i];
    const cleanOpenerStart =
      c.startsOpener &&
      c.tibCnt === 0 &&
      c.bigram === -1 &&
      c.syls.length >= 2 &&
      !isShortOmProseMention(c);

    const cleanTermStart =
      c.endsTerm &&
      c.tibCnt === 0 &&
      c.bigram === -1 &&
      c.sktCnt >= 2 &&
      c.syls.length >= 2 &&
      !isShortOmProseMention(c) &&
      !TIB_DATIVE_SVAHA_RE.test(c.text);

    const mixedDharaniStart =
      c.startsOpener && c.endsTerm && c.sktCnt >= 6 && c.tibCnt <= 2;

    if (!cleanOpenerStart && !cleanTermStart && !mixedDharaniStart) {
      i++;
      continue;
    }

    const parts = [c.text];
    let totalLen = c.text.length;
    let lastClause = c;
    let j = i + 1;

    if (!c.trimmedTail && !mixedDharaniStart) {
      while (j < clauses.length) {
        const next = clauses[j];
        if (totalLen + next.text.length + 2 > 650) break;
        if ((lastClause.endsTerm || !c.startsOpener) && next.startsOpener) break;
        const isDharaniPrelude =
          /^(?:ཏ་?དྱ་?ཐཱ|ཏད་ཐྱ་ཏ|ན་མ[ོཿ])/.test(c.text) ||
          /(?:^|[་༌\s])(?:ཏ་?དྱ་?ཐཱ|ཏད་ཐྱ་ཏ)$/.test(lastClause.text);
        if (/^(?:ༀ|ཨོ[ཾྃ])/.test(next.text) && !/^(?:ༀ|ཨོ[ཾྃ])/.test(c.text) && !isDharaniPrelude) break;
        if (next.trimmedLead) break;
        if (next.tibCnt > 0 || next.bigram >= 0) break;
        if (isShortOmProseMention(next) || TIB_DATIVE_SVAHA_RE.test(next.text)) break;
        if (next.sktCnt === 0 && next.endsTibFinal) break;
        if (next.sktCnt === 0 && next.syls.length > 5 && !next.endsTerm) break;

        parts.push(next.text);
        totalLen += next.text.length + 2;
        lastClause = next;
        j++;
        if (next.trimmedTail) break;
      }
    }

    while (
      parts.length > 1 &&
      BARE_OPENER_ONLY_RE.test(parts[parts.length - 1])
    ) {
      parts.pop();
      j--;
      lastClause = clauses[j - 1];
    }

    const joined = parts.join('། ').trim();
    const allSyls = parts.flatMap((p) => splitTibetanSyllables(p));
    const sktTotal = allSyls.filter((s) => isSanskritStrongSyl(s)).length;
    const startsNamo = /^ན་མོ/.test(c.text);

    // Require genuine mantra evidence: never bare opener/terminator, never sktTotal === 0,
    // and for ན་མོ-opened clauses without terminator require sktTotal >= 2 OR (sktTotal >= 1 + canonical Sanskrit lexeme).
    const namoNonTermOk =
      sktTotal >= 2 || (sktTotal >= 1 && NAMO_SKT_LEXEME_RE.test(joined) && !lastClause.endsTibFinal);
    const nonNamoOpenerOk = !startsNamo && sktTotal >= 1 && (sktTotal >= 2 || allSyls.length >= 3);
    const hasEvidence =
      allSyls.length >= 2 &&
      sktTotal >= 1 &&
      !BARE_OPENER_ONLY_RE.test(joined) &&
      !BARE_TERMINATOR_ONLY_RE.test(joined) &&
      (lastClause.endsTerm || (c.startsOpener && (startsNamo ? namoNonTermOk : nonNamoOpenerOk)));

    if (hasEvidence && !seen.has(joined)) {
      seen.add(joined);
      spans.push(joined);
    }

    i = j;
  }

  return spans;
}

// ============================================================================
// 6. Stage 3A: Clean Deterministic Tibetan Unicode -> EWTS (Zero \uXXXX Bugs)
// ============================================================================

const BASE_TO_EWTS = {
  '\u0F40': 'k', '\u0F41': 'kh', '\u0F42': 'g', '\u0F43': 'g+h', '\u0F44': 'ng',
  '\u0F45': 'c', '\u0F46': 'ch', '\u0F47': 'j', '\u0F49': 'ny',
  '\u0F4A': 'T', '\u0F4B': 'Th', '\u0F4C': 'D', '\u0F4D': 'D+h', '\u0F4E': 'N',
  '\u0F4F': 't', '\u0F50': 'th', '\u0F51': 'd', '\u0F52': 'd+h', '\u0F53': 'n',
  '\u0F54': 'p', '\u0F55': 'ph', '\u0F56': 'b', '\u0F57': 'b+h', '\u0F58': 'm',
  '\u0F59': 'ts', '\u0F5A': 'tsh', '\u0F5B': 'dz', '\u0F5C': 'dz+h', '\u0F5D': 'w',
  '\u0F5E': 'zh', '\u0F5F': 'z', '\u0F60': "'", '\u0F61': 'y', '\u0F62': 'r',
  '\u0F63': 'l', '\u0F64': 'sh', '\u0F65': 'Sh', '\u0F66': 's', '\u0F67': 'h',
  '\u0F68': '', '\u0F69': 'k+Sh', '\u0F6A': 'R', '\u0F6B': 'k', '\u0F6C': 'r',
};

const SUB_TO_EWTS = {
  '\u0F90': 'k', '\u0F91': 'kh', '\u0F92': 'g', '\u0F93': 'g+h', '\u0F94': 'ng',
  '\u0F95': 'c', '\u0F96': 'ch', '\u0F97': 'j', '\u0F99': 'ny',
  '\u0F9A': 'T', '\u0F9B': 'Th', '\u0F9C': 'D', '\u0F9D': 'D+h', '\u0F9E': 'N',
  '\u0F9F': 't', '\u0FA0': 'th', '\u0FA1': 'd', '\u0FA2': 'd+h', '\u0FA3': 'n',
  '\u0FA4': 'p', '\u0FA5': 'ph', '\u0FA6': 'b', '\u0FA7': 'b+h', '\u0FA8': 'm',
  '\u0FA9': 'ts', '\u0FAA': 'tsh', '\u0FAB': 'dz', '\u0FAC': 'dz+h', '\u0FAD': 'w',
  '\u0FAE': 'zh', '\u0FAF': 'z', '\u0FB0': "'", '\u0FB1': 'y', '\u0FB2': 'r',
  '\u0FB3': 'l', '\u0FB4': 'sh', '\u0FB5': 'Sh', '\u0FB6': 's', '\u0FB7': 'h',
  '\u0FB8': 'a', '\u0FB9': 'k+Sh', '\u0FBA': 'W', '\u0FBB': 'Y', '\u0FBC': 'R',
};

function isBaseCons(cp) {
  return cp >= 0x0f40 && cp <= 0x0f6c;
}
function isSubCons(cp) {
  return cp >= 0x0f90 && cp <= 0x0fbc;
}
function isModMark(cp) {
  return cp >= 0x0f71 && cp <= 0x0f85;
}

function parseTibetanClusters(syl) {
  const clusters = [];
  let i = 0;
  while (i < syl.length) {
    const ch = syl[i];
    const cp = ch.codePointAt(0);
    if (ch === '\u0F85') {
      clusters.push({ standaloneAvagraha: true });
      i++;
      continue;
    }
    if (!isBaseCons(cp)) return null;
    const base = ch;
    i++;
    const subs = [];
    while (i < syl.length && isSubCons(syl.codePointAt(i))) {
      subs.push(syl[i]);
      i++;
    }
    const mods = [];
    while (i < syl.length && isModMark(syl.codePointAt(i))) {
      mods.push(syl[i]);
      i++;
    }
    clusters.push({ base, subs, mods });
  }
  return clusters;
}

function tibetanUnicodeToEwts(tibetanText) {
  const pre = tibetanText.replace(/\u0F00/g, 'ཨོཾ');
  const tokens = pre.split(/([།༎༔]+|[་༌\s]+)/);
  const out = [];

  for (const tok of tokens) {
    if (!tok) continue;
    if (/^[།]+$/.test(tok)) {
      out.push(tok.length >= 2 ? ' // ' : ' / ');
      continue;
    }
    if (/^[༎]+$/.test(tok)) {
      out.push(' // ');
      continue;
    }
    if (/^[༔]+$/.test(tok)) {
      out.push(' : ');
      continue;
    }
    if (/^[་༌\s]+$/.test(tok)) {
      out.push(' ');
      continue;
    }

    const clusters = parseTibetanClusters(tok);
    if (!clusters) {
      // Fallback character-level safe EWTS (zero \uXXXX escapes!)
      let safe = '';
      for (const ch of tok) {
        if (BASE_TO_EWTS[ch] !== undefined) safe += BASE_TO_EWTS[ch];
        else if (SUB_TO_EWTS[ch] !== undefined) safe += '+' + SUB_TO_EWTS[ch];
        else if (ch === '\u0F71') safe += 'A';
        else if (ch === '\u0F72') safe += 'i';
        else if (ch === '\u0F74') safe += 'u';
        else if (ch === '\u0F7A') safe += 'e';
        else if (ch === '\u0F7B') safe += 'ai';
        else if (ch === '\u0F7C') safe += 'o';
        else if (ch === '\u0F7D') safe += 'au';
        else if (ch === '\u0F7E') safe += 'M';
        else if (ch === '\u0F7F') safe += 'H';
        else if (ch === '\u0F80') safe += '-i';
        else if (ch === '\u0F83' || ch === '\u0F82') safe += '~M';
        else if (ch === '\u0F85') safe += '&';
      }
      if (safe) out.push(safe);
      continue;
    }

    let sylOut = '';
    for (let idx = 0; idx < clusters.length; idx++) {
      const cl = clusters[idx];
      if (cl.standaloneAvagraha) {
        sylOut += '&';
        continue;
      }
      let cons = BASE_TO_EWTS[cl.base] ?? '';
      for (const s of cl.subs) {
        const subStr = SUB_TO_EWTS[s] ?? '';
        cons += cons ? `+${subStr}` : subStr;
      }

      const modSet = new Set(cl.mods);
      const hasLongA = modSet.has('\u0F71');
      const hasExplicitVowel =
        hasLongA ||
        modSet.has('\u0F72') ||
        modSet.has('\u0F73') ||
        modSet.has('\u0F74') ||
        modSet.has('\u0F75') ||
        modSet.has('\u0F76') ||
        modSet.has('\u0F77') ||
        modSet.has('\u0F78') ||
        modSet.has('\u0F79') ||
        modSet.has('\u0F7A') ||
        modSet.has('\u0F7B') ||
        modSet.has('\u0F7C') ||
        modSet.has('\u0F7D') ||
        modSet.has('\u0F80') ||
        modSet.has('\u0F81');
      const hasModifier =
        modSet.has('\u0F7E') ||
        modSet.has('\u0F7F') ||
        modSet.has('\u0F82') ||
        modSet.has('\u0F83') ||
        modSet.has('\u0F85');
      const prevHadAnusvaraOrVisarga =
        idx > 0 &&
        clusters[idx - 1].mods &&
        clusters[idx - 1].mods.some((m) => m === '\u0F7E' || m === '\u0F7F' || m === '\u0F82' || m === '\u0F83');

      const isCoda =
        clusters.length >= 2 &&
        idx === clusters.length - 1 &&
        cl.subs.length === 0 &&
        !hasExplicitVowel &&
        !hasModifier &&
        cl.base !== '\u0F68' &&
        !prevHadAnusvaraOrVisarga;

      let vowel = '';
      if (modSet.has('\u0F84')) {
        vowel = '?';
      } else if (modSet.has('\u0F76')) {
        vowel = 'r-i';
      } else if (modSet.has('\u0F77')) {
        vowel = 'r-I';
      } else if (modSet.has('\u0F78')) {
        vowel = 'l-i';
      } else if (modSet.has('\u0F79')) {
        vowel = 'l-I';
      } else if (modSet.has('\u0F81') || (hasLongA && modSet.has('\u0F80'))) {
        vowel = '-I';
      } else if (modSet.has('\u0F80')) {
        vowel = '-i';
      } else if (modSet.has('\u0F7B')) {
        vowel = 'ai';
      } else if (modSet.has('\u0F7D')) {
        vowel = 'au';
      } else if (modSet.has('\u0F73') || (hasLongA && modSet.has('\u0F72'))) {
        vowel = 'I';
      } else if (modSet.has('\u0F75') || (hasLongA && modSet.has('\u0F74'))) {
        vowel = 'U';
      } else if (modSet.has('\u0F72')) {
        vowel = 'i';
      } else if (modSet.has('\u0F74')) {
        vowel = 'u';
      } else if (modSet.has('\u0F7A')) {
        vowel = 'e';
      } else if (modSet.has('\u0F7C')) {
        vowel = 'o';
      } else if (hasLongA) {
        vowel = 'A';
      } else if (!isCoda) {
        vowel = 'a';
      }

      let tail = '';
      if (modSet.has('\u0F83') || modSet.has('\u0F82')) tail += '~M';
      if (modSet.has('\u0F7E')) tail += 'M';
      if (modSet.has('\u0F7F')) tail += 'H';
      if (modSet.has('\u0F85')) tail += '&';

      sylOut += cons + vowel + tail;
    }
    out.push(sylOut);
  }

  return stripPuaCompatSurrogates(out.join('').replace(/\s+/g, ' ').replace(/\s+\/\s*$/, '').trim());
}

// ============================================================================
// 7. Stage 3B & Stage 4: Direct Tibetan Unicode -> Strict Pure Sanskrit IAST
// ============================================================================

const BASE_TO_IAST = {
  '\u0F40': 'k', '\u0F41': 'kh', '\u0F42': 'g', '\u0F44': 'ṅ',
  '\u0F45': 'c', '\u0F46': 'ch', '\u0F47': 'j', '\u0F49': 'ñ',
  '\u0F4A': 'ṭ', '\u0F4B': 'ṭh', '\u0F4C': 'ḍ', '\u0F4E': 'ṇ',
  '\u0F4F': 't', '\u0F50': 'th', '\u0F51': 'd', '\u0F53': 'n',
  '\u0F54': 'p', '\u0F55': 'ph', '\u0F56': 'b', '\u0F58': 'm',
  '\u0F59': 'c', '\u0F5A': 'ch', '\u0F5B': 'j', '\u0F5D': 'v',
  '\u0F61': 'y', '\u0F62': 'r', '\u0F63': 'l',
  '\u0F64': 'ś', '\u0F65': 'ṣ', '\u0F66': 's', '\u0F67': 'h',
  '\u0F68': '', '\u0F6B': 'k', '\u0F6C': 'r',
};

const SUB_TO_IAST = {
  '\u0F90': 'k', '\u0F91': 'kh', '\u0F92': 'g', '\u0F94': 'ṅ',
  '\u0F95': 'c', '\u0F96': 'ch', '\u0F97': 'j', '\u0F99': 'ñ',
  '\u0F9A': 'ṭ', '\u0F9B': 'ṭh', '\u0F9C': 'ḍ', '\u0F9E': 'ṇ',
  '\u0F9F': 't', '\u0FA0': 'th', '\u0FA1': 'd', '\u0FA3': 'n',
  '\u0FA4': 'p', '\u0FA5': 'ph', '\u0FA6': 'b', '\u0FA8': 'm',
  '\u0FA9': 'c', '\u0FAA': 'ch', '\u0FAB': 'j', '\u0FAD': 'v',
  '\u0FB1': 'y', '\u0FB2': 'r', '\u0FB3': 'l',
  '\u0FB4': 'ś', '\u0FB5': 'ṣ', '\u0FB6': 's', '\u0FB7': 'h',
  '\u0FB8': '',
};

const REVERSED_I_R_CONS = new Set(['dh', 'm', 'ḍ', 'bh', 'k', 'h', 'p', 't', 'g', 'v', 'b', 'n', 's', 'ś', 'c', 'j']);

function preDecomposeTibetanSanskrit(tib) {
  return tib
    // 1. U+0F00 -> ཨོཾ
    .replace(/\u0F00/g, 'ཨོཾ')
    // 2. Precomposed voiced aspirates & kṣ (base + subjoined)
    .replace(/\u0F43/g, '\u0F42\u0FB7')
    .replace(/\u0F4D/g, '\u0F4C\u0FB7')
    .replace(/\u0F52/g, '\u0F51\u0FB7')
    .replace(/\u0F57/g, '\u0F56\u0FB7')
    .replace(/\u0F5C/g, '\u0F5B\u0FB7')
    .replace(/\u0F69/g, '\u0F40\u0FB5')
    .replace(/\u0F93/g, '\u0F92\u0FB7')
    .replace(/\u0F9D/g, '\u0F9C\u0FB7')
    .replace(/\u0FA2/g, '\u0FA1\u0FB7')
    .replace(/\u0FA7/g, '\u0FA6\u0FB7')
    .replace(/\u0FAC/g, '\u0FAB\u0FB7')
    .replace(/\u0FB9/g, '\u0F90\u0FB5')
    // 3. Precomposed Sanskrit vowels
    .replace(/\u0F73/g, '\u0F71\u0F72')
    .replace(/\u0F75/g, '\u0F71\u0F74')
    .replace(/\u0F76/g, '\u0FB2\u0F80')
    .replace(/\u0F77/g, '\u0FB2\u0F71\u0F80')
    .replace(/\u0F78/g, '\u0FB3\u0F80')
    .replace(/\u0F79/g, '\u0FB3\u0F71\u0F80')
    .replace(/\u0F81/g, '\u0F71\u0F80')
    // 4. Fixed-form letters -> canonical
    .replace(/\u0F6A/g, '\u0F62')
    .replace(/\u0FBA/g, '\u0FAD')
    .replace(/\u0FBB/g, '\u0FB1')
    .replace(/\u0FBC/g, '\u0FB2')
    // 5. Derge woodblock scribal `ངྷ -> དྷ` & `ྔྷ -> ྡྷ` fix (eliminates ye ṅharmā, boṅhi, ṅhāraṇī!)
    .replace(/\u0F44\u0FB7/g, '\u0F51\u0FB7')
    .replace(/\u0F94\u0FB7/g, '\u0FA1\u0FB7')
    // 6. Missing tsheg after visarga/anusvāra before new base consonant, preserving དུཿཁ (duḥkha) unsplit!
    .replace(/(?<!དུ)([\u0F7E\u0F7F\u0F82\u0F83])(?=[\u0F40-\u0F6C])/g, '$1་')
    .replace(/(དུ\u0F7F)(?=[\u0F40-\u0F6C])(?!ཁ)/g, '$1་');
}

function convertTibetanSyllableToIast(syl) {
  // Reject Tibetan-only letters & Jihvāmūlīya/Upadhmānīya commentarial glyphs
  if (TIB_ONLY_CHARS_RE.test(syl)) return null;

  const clusters = parseTibetanClusters(syl);
  if (!clusters || clusters.length === 0) return null;

  let out = '';
  for (let idx = 0; idx < clusters.length; idx++) {
    const cl = clusters[idx];
    if (cl.standaloneAvagraha) {
      out += "'";
      continue;
    }

    const baseStr = BASE_TO_IAST[cl.base];
    if (baseStr === undefined) return null;

    let cons = baseStr;
    for (const s of cl.subs) {
      if (s === '\u0FB7') {
        if (cons.endsWith('ṅ')) {
          cons = cons.slice(0, -1) + 'dh';
        } else if (/(?:g|d|b|j|ḍ)$/.test(cons)) {
          cons += 'h';
        } else {
          cons += 'h';
        }
      } else {
        const subStr = SUB_TO_IAST[s];
        if (subStr === undefined) return null;
        cons += subStr;
      }
    }

    const modSet = new Set(cl.mods);
    const hasLongA = modSet.has('\u0F71');
    const hasExplicitVowel =
      hasLongA ||
      modSet.has('\u0F72') ||
      modSet.has('\u0F74') ||
      modSet.has('\u0F7A') ||
      modSet.has('\u0F7B') ||
      modSet.has('\u0F7C') ||
      modSet.has('\u0F7D') ||
      modSet.has('\u0F80');
    const hasModifier =
      modSet.has('\u0F7E') ||
      modSet.has('\u0F7F') ||
      modSet.has('\u0F82') ||
      modSet.has('\u0F83') ||
      modSet.has('\u0F85');
    const prevHadAnusvaraOrVisarga =
      idx > 0 &&
      clusters[idx - 1].mods &&
      clusters[idx - 1].mods.some((m) => m === '\u0F7E' || m === '\u0F7F' || m === '\u0F82' || m === '\u0F83');

    const isCoda =
      clusters.length >= 2 &&
      idx === clusters.length - 1 &&
      cl.subs.length === 0 &&
      !hasExplicitVowel &&
      !hasModifier &&
      cl.base !== '\u0F68' &&
      !prevHadAnusvaraOrVisarga;

    let vowel = '';
    if (modSet.has('\u0F84')) {
      vowel = '';
    } else if (modSet.has('\u0F80')) {
      if (cons.endsWith('r')) {
        cons = cons.slice(0, -1);
        vowel = hasLongA ? 'ṝ' : 'ṛ';
      } else if (cons.endsWith('l')) {
        cons = cons.slice(0, -1);
        vowel = hasLongA ? 'ḹ' : 'ḷ';
      } else if (hasLongA) {
        vowel = 'ī';
      } else if (REVERSED_I_R_CONS.has(cons)) {
        vowel = 'ṛ';
      } else {
        vowel = 'i';
      }
    } else if (modSet.has('\u0F7B')) {
      vowel = 'ai';
    } else if (modSet.has('\u0F7D')) {
      vowel = 'au';
    } else if (hasLongA && modSet.has('\u0F72')) {
      vowel = 'ī';
    } else if (hasLongA && modSet.has('\u0F74')) {
      vowel = 'ū';
    } else if (modSet.has('\u0F72')) {
      vowel = 'i';
    } else if (modSet.has('\u0F74')) {
      vowel = 'u';
    } else if (modSet.has('\u0F7A')) {
      vowel = 'e';
    } else if (modSet.has('\u0F7C')) {
      vowel = 'o';
    } else if (hasLongA) {
      vowel = 'ā';
    } else if (!isCoda) {
      vowel = 'a';
    }

    let tail = '';
    if (modSet.has('\u0F7E') || modSet.has('\u0F82') || modSet.has('\u0F83')) tail += 'ṃ';
    if (modSet.has('\u0F7F')) tail += 'ḥ';
    if (modSet.has('\u0F85')) tail += " '";

    out += cons + vowel + tail;
  }

  return out;
}

// Heal split Sanskrit clusters across tsheg BEFORE b->v restoration!
const HEAL_CLUSTER_RE =
  /([aāiīuūṛṝḷeo])\s+(rba|rva|rbb|rvv|rma|rmm|rbha|rta|rtt|rdha|rṇa|rṇṇ|rya|ryy|rga|rca|rja|rśa|rṣa|dma|dme|dmā|dmo|tna|tma|tmā|tva|tba|ttva|ttba|tvā|nta|nti|ntu|nte|nto|ntā|ndha|ndhi|nda|ndi|ndu|nde|ṇḍa|ṇḍi|ṇḍu|ṇḍe|mbha|mba|mbi|mpa|ṣṭa|ṣṭi|ṣṭu|ṣṭe|ṣṭha|ṣṭhi|ṣṇa|ṣṇī|ṣṇu|ddha|ddhi|ddho|ddhā|ddhe|ghna|gna|gni|gne|ccha|cche|kya|tya|dya|pya|bya|mya|vya|śya|ṣya|sya|jra|jre|jrā|jri|jro)/g;

const HEAL_EXPLICIT_PAIRS = [
  [/\bsa\s+rba/g, 'sarba'],
  [/\bsa\s+rva/g, 'sarva'],
  [/\bpa\s+dm([aeāo])/g, 'padm$1'],
  [/\bra\s+tn([aeāo])/g, 'ratn$1'],
  [/\bsa\s+ma\s+nt([aeāo])/g, 'samant$1'],
  [/\bā\s+tm([aeāo])/g, 'ātm$1'],
  [/\bspha\s+ra\s+ṇa/g, 'spharaṇa'],
  [/\bta\s+dya\s+thā/g, 'tadyathā'],
  [/\bsvā\s+hā/g, 'svāhā'],
  [/\bsva\s+bhā\s+b/g, 'svabhāb'],
  [/\bsva\s+bha\s+b/g, 'svabhab'],
  [/\bsva\s+bhā\s+v/g, 'svabhāv'],
  [/\bsva\s+bha\s+v/g, 'svabhav'],
  [/\bduḥ\s+kha\s*cche\s*da/g, 'duḥkhaccheda'],
  [/\bduḥ\s+kha/g, 'duḥkha'],
  [/\b([yrc]a|da|pa|bha|bhī|mo|śi|dī|su|vi|bi|a)\s+kṣ([aāiīuūeo])/g, '$1kṣ$2'],
  [/\bba\s+jr([aāiīuūeo])/g, 'bajr$1'],
  [/\bbi\s+dy([aāiīuūeo])/g, 'bidy$1'],
  [/\bbi\s+śuddh/g, 'biśuddh'],
  [/\bbi\s+śodh/g, 'biśodh'],
  [/\bśud\s+dh/g, 'śuddh'],
  [/\bbo\s+dhi/g, 'bodhi'],
  [/\bci\s+tta/g, 'citta'],
  [/\bjñā\s+na/g, 'jñāna'],
  [/\bma\s+ñju\s+śrī/g, 'mañjuśrī'],
  [/\bma\s+ñju/g, 'mañju'],
  [/\bsa\s+t+v([aāiīuūeo])/g, 'sattv$1'],
  [/\bsa\s+t+b([aāiīuūeo])/g, 'sattb$1'],
  [/\bu\s+ṣṇī\s+ṣa/g, 'uṣṇīṣa'],
  [/\bu\s+tpa/g, 'utpa'],
  [/\bmu\s+khaṃ/g, 'mukhaṃ'],
  [/\ba\s+kā\s+ro/g, 'akāro'],
  [/\bbai\s+ro\s+ca\s+n/g, 'bairocan'],
  [/\bvai\s+ro\s+ca\s+n/g, 'vairocan'],
  [/\bpra\s+bha\s+b/g, 'prabhab'],
  [/\bpra\s+bha\s+v/g, 'prabhav'],
];

const POST_SANSKRIT_RULES = [
  // 1. Coalesce English-stopword syllable collisions (a the -> athe, ba the -> bathe)
  [/([aāiīuūṛṝḷeo])\s+(the|and|with|from|this|that|page)(?=\s|$|\|)/g, '$1$2'],
  // 2. Folio-break yaḥkṣa -> yakṣa
  [/yaḥkṣa/g, 'yakṣa'],
  // 3. Simplify Derge post-r geminates
  [/sar(?:bb|vv)/g, 'sarv'],
  [/dharmm/g, 'dharm'],
  [/karmm/g, 'karm'],
  [/mūrtt/g, 'mūrt'],
  [/vīryy/g, 'vīry'],
  [/bīryy/g, 'vīry'],
  [/sūryy/g, 'sūry'],
  [/āryy/g, 'āry'],
  [/pūr(?:bb|vv)/g, 'pūrv'],
  [/varṇṇ/g, 'varṇ'],
  [/barṇṇ/g, 'varṇ'],
  [/vartt/g, 'vart'],
  [/bartt/g, 'vart'],
  [/kīrtt/g, 'kīrt'],
  [/pūrṇṇ/g, 'pūrṇ'],
  [/garbbh/g, 'garbh'],
  // 4. Canonical Tibetan b -> v Sanskrit restorations
  [/\bbajr/g, 'vajr'],
  [/bajr/g, 'vajr'],
  [/\bsarb/g, 'sarv'],
  [/sarb/g, 'sarv'],
  [/sattb/g, 'sattv'],
  [/satb/g, 'sattv'],
  [/bhagab/g, 'bhagav'],
  [/svabhāb/g, 'svabhāv'],
  [/svabhab/g, 'svabhav'],
  [/\bbhā\s*ba(?=\s|$|\|)/g, 'bhāva'],
  [/\bbhāb/g, 'bhāv'],
  [/\bbidy/g, 'vidy'],
  [/bidy/g, 'vidy'],
  [/\bbi(śuddh|śodh|mal|pul|jay|nāś|dhvaṃs|dār|ghn|kram|śv|rūp|sphur|bhūṣ|hār|kar|kṛt|gata|tark|dīp|nāyak|bhāv|mukti|mokṣ|rāj|locan|vajr|śeṣ|sarg|star|stīr|smay|hat)/g, 'vi$1'],
  [/abalokit/g, 'avalokit'],
  [/(pra|saṃ|ud|su|vi)bhab/g, '$1bhav'],
  [/bhairab/g, 'bhairav'],
  [/nibār/g, 'nivār'],
  [/nirbāṇ/g, 'nirvāṇ'],
  [/pūrb/g, 'pūrv'],
  [/\bbardh/g, 'vardh'],
  [/\bbart/g, 'vart'],
  [/\bbarṇ/g, 'varṇ'],
  [/\bbarṣ/g, 'varṣ'],
  [/\bbāgīśvar/g, 'vāgīśvar'],
  [/\bbāsin/g, 'vāsin'],
  [/\bbāhin/g, 'vāhin'],
  [/\bbādī/g, 'vādī'],
  [/\bbārāh/g, 'vārāh'],
  [/\bbairocan/g, 'vairocan'],
  [/\bbaśaṃ/g, 'vaśaṃ'],
  [/\bbe\s+ga/g, 'vega'],
  [/\bjaḥ\s+hūṃ\s+baṃ\s+hoḥ/g, 'jaḥ hūṃ vaṃ hoḥ'],
  [/\bde\s+byai/g, 'devyai'],
  [/\bde\s+ba(?=\s|$|\|)/g, 'deva'],
  [/\bde\s+b([āīeoy])/g, 'dev$1'],
  [/\bbau\s*ṣaṭ/g, 'vauṣaṭ'],
  [/\bba\s*ṣaṭ/g, 'vaṣaṭ'],
  [/\bebaṃ/g, 'evaṃ'],
  [/\bebam(?=\s|$|\|)/g, 'evam'],
  [/\bhy\s*a\s*ba\s*dat/g, 'hy avadat'],
  [/\bbī\s*ra(?=\s|$|\|)/g, 'vīra'],
  [/\bbī\s*re/g, 'vīre'],
  [/\bsa\s+ma\s+ye/g, 'samaye'],
  [/\bsa\s+ma\s+ya/g, 'samaya'],
  [/\bma\s+hā(?=\s|$|\|)/g, 'mahā'],
  [/\bna\s+mo(?=\s|$|\|)/g, 'namo'],
  [/\bna\s+maḥ/g, 'namaḥ'],
  [/\bta\s+thā\s+ga\s+ta/g, 'tathāgata'],
  [/\bbo\s+dhi\s+sa\s+ttva/g, 'bodhisattva'],
  [/\bbo\s+dhi\s+ci\s+tta/g, 'bodhicitta'],
  [/\bma\s+hā\s+sa\s+ttva/g, 'mahāsattva'],
  [/\bbha\s+ga\s+ba\s+te/g, 'bhagavate'],
  [/\bbha\s+ga\s+ba\s+tī/g, 'bhagavatī'],
  [/\bbha\s+ga\s+bā\s*n(?=\s|$|\|)/g, 'bhagavān'],
  [/\bbha\s+ga\s+bā\s+na(?=\s|$|\|)/g, 'bhagavāna'],
  [/\bbha\s+ga\s+va\s+te/g, 'bhagavate'],
  [/\bbha\s+ga\s+va\s+tī/g, 'bhagavatī'],
  [/\bbha\s+ga\s+vā\s+n/g, 'bhagavān'],
  [/\bbā\s*gī\s*śva/g, 'vāgīśva'],
  [/\bsu\s*bi\s*śud\s*dh/g, 'suviśuddh'],
  [/\bsarva\s+bid(?=\s|$|\|)/g, 'sarvavid'],
  [/\bbha\s+ba(?=\s|$|\|)/g, 'bhava'],
  [/\bma\s+ṇi(?=\s|$|\|)/g, 'maṇi'],
  [/\bhṛ\s+da\s+ya/g, 'hṛdaya'],
  [/\bdhā\s+ra\s+ṇī/g, 'dhāraṇī'],
  [/\ba\s+mo\s+gha/g, 'amogha'],
  [/\bśū\s+nya\s+tā/g, 'śūnyatā'],
  [/\bpra\s+jñā/g, 'prajñā'],
  [/\bdhā\s+tu/g, 'dhātu'],
  [/\bpū\s+jā/g, 'pūjā'],
  [/\bpū\s+ja(?=\s|$|\|)/g, 'pūja'],
  [/\ba\s+haṃ(?=\s|$|\|)/g, 'ahaṃ'],
  [/\bme\s+gha/g, 'megha'],
  [/\bsa\s+mu\s+dra/g, 'samudra'],
  [/\bā\s*tma\s*ko\s*'\s*haṃ/g, "ātmako 'haṃ"],
  [/\bśu\s*ddho\s*'\s*haṃ/g, "śuddho 'haṃ"],
  [/\bmū\s+rta\s+ye/g, 'mūrtaye'],
  [/\bvā\s+gī\s+śva\s+ra/g, 'vāgīśvara'],
  [/\ba\s+ra\s+pa\s+ca\s+nā\s+ya/g, 'arapacanāya'],
  [/\bkā\s+ya/g, 'kāya'],
  [/\ba\s+mṛ\s+ta/g, 'amṛta'],
  [/\bśā\s+ntiṃ/g, 'śāntiṃ'],
  [/\bpu\s+ṣṭiṃ/g, 'puṣṭiṃ'],
  [/\bma\s+ṇḍa\s+la/g, 'maṇḍala'],
  [/\bku\s+ru(?=\s|$|\|)/g, 'kuru'],
  [/\bra\s+kṣa(?=\s|$|\|)/g, 'rakṣa'],
  [/\bti\s+ṣṭha(?=\s|$|\|)/g, 'tiṣṭha'],
  [/\bjva\s+la(?=\s|$|\|)/g, 'jvala'],
  [/\bha\s+na(?=\s|$|\|)/g, 'hana'],
  [/\bda\s+ha(?=\s|$|\|)/g, 'daha'],
  [/\bpa\s+ca(?=\s|$|\|)/g, 'paca'],
  [/\bmā\s+ra\s+ya/g, 'māraya'],
  [/\btā\s+re(?=\s|$|\|)/g, 'tāre'],
  [/\btu\s+ttā\s+re/g, 'tuttāre'],
  [/\btu\s+re(?=\s|$|\|)/g, 'ture'],
  [/\bki\s+li(?=\s|$|\|)/g, 'kili'],
  [/\bmi\s+li(?=\s|$|\|)/g, 'mili'],
  [/\bhi\s+li(?=\s|$|\|)/g, 'hili'],
  [/\bki\s+ṭi(?=\s|$|\|)/g, 'kiṭi'],
  [/\bcu\s+lu(?=\s|$|\|)/g, 'culu'],
  [/\bhu\s+lu(?=\s|$|\|)/g, 'hulu'],
  [/\bmu\s+lu(?=\s|$|\|)/g, 'mulu'],
  [/\bgi\s+ri(?=\s|$|\|)/g, 'giri'],
  [/\bdha\s+ra(?=\s|$|\|)/g, 'dhara'],
  [/\bta\s+ra(?=\s|$|\|)/g, 'tara'],
  [/\bca\s+la(?=\s|$|\|)/g, 'cala'],
  [/\bka\s+ra(?=\s|$|\|)/g, 'kara'],
  [/\bbha\s+ra(?=\s|$|\|)/g, 'bhara'],
  [/\bsa\s+ra(?=\s|$|\|)/g, 'sara'],
  [/\bma\s+ra(?=\s|$|\|)/g, 'mara'],
  [/\bpi\s+cu(?=\s|$|\|)/g, 'picu'],
  [/\bpha\s+ṭ(?=\s|$|\|)/g, 'phaṭ'],
  [/\bko\s+'\s*haṃ/g, "ko 'haṃ"],
  [/\bho\s+'\s*haṃ/g, "ho 'haṃ"],
  [/\bdho\s+'\s*haṃ/g, "dho 'haṃ"],
  [/\bṅh/g, 'dh'],
];

function tibetanSanskritToIastRaw(tibetanText) {
  const pre = preDecomposeTibetanSanskrit(tibetanText);
  const clauses = pre.split(/[།༎༔]+/).map((c) => c.trim()).filter(Boolean);
  const outClauses = [];

  for (const clause of clauses) {
    const syls = splitTibetanSyllables(clause);
    if (syls.length === 0) continue;
    const iastSyls = [];
    for (const s of syls) {
      if (isTibetanDefiniteSyl(s)) return null;
      const conv = convertTibetanSyllableToIast(s);
      if (conv === null) return null;
      if (conv.length > 0) iastSyls.push(conv);
    }
    if (iastSyls.length > 0) {
      outClauses.push(iastSyls.join(' '));
    }
  }

  if (outClauses.length === 0) return null;
  let iast = outClauses.join(' | ').toLowerCase();

  // Order CRITICAL:
  // Step 1: Heal split consonant clusters (2 passes) BEFORE b -> v restoration
  for (let pass = 0; pass < 2; pass++) {
    iast = iast.replace(HEAL_CLUSTER_RE, '$1$2');
    for (const [re, rep] of HEAL_EXPLICIT_PAIRS) {
      iast = iast.replace(re, rep);
    }
  }

  // Step 2: Canonical Sanskrit restorations & English-stopword coalescence
  for (const [re, rep] of POST_SANSKRIT_RULES) {
    iast = iast.replace(re, rep);
  }

  // Step 3: Final cluster heal + whitespace/avagraha normalization
  iast = iast
    .replace(HEAL_CLUSTER_RE, '$1$2')
    .replace(/([aāiīuūṛṝḷeo])\s+(the|and|with|from|this|that|page)(?=\s|$|\|)/g, '$1$2')
    .replace(/\s*'\s*/g, " '")
    .replace(/\s*\|\s*/g, ' | ')
    .replace(/\s+/g, ' ')
    .replace(/^\|\s*|\s*\|$/g, '')
    .trim();

  return stripPuaCompatSurrogates(iast);
}

function validateCleanSanskritIast(candidate, { iastToSiddham, iastToSiddhamUnicode }) {
  if (!candidate || candidate.length < 4) return false;
  if (!HAS_SANSKRIT_LETTER_RE.test(candidate)) return false;
  if (!VALID_IAST_VERSE_RE.test(candidate)) return false;
  if (/[fqwxzFQWXZ]/.test(candidate)) return false;
  if (LONE_SURROGATE_RE.test(candidate)) return false;
  if (PUA_RE.test(candidate)) return false;
  if (BMP_COMPAT_RE.test(candidate)) return false;
  if (UNRESOLVED_GAIJI_RE.test(candidate)) return false;
  if (FORBIDDEN_MARKER_RE.test(candidate)) return false;
  if (CASE_SENSITIVE_EWTS_RE.test(candidate)) return false;
  if (ENCODING_SIGLUM_LEAK_RE.test(candidate)) return false;
  if (CASE_INSENSITIVE_EWTS_RE.test(candidate)) return false;
  if (UNICODE_ENGLISH_LEAK_RE.test(candidate)) return false;
  if (BOILERPLATE_RE.test(candidate)) return false;
  if (BANNED_GENERIC_FALLBACK_RE.test(candidate)) return false;
  if (TIB_ROMAN_LEAK_RE.test(candidate)) return false;
  if (IMPOSSIBLE_CLUSTER_RE.test(candidate)) return false;

  // Real dual-engine NotoSansSiddham 92-codepoint verification IN-PROCESS!
  const sid1 = iastToSiddham(candidate);
  if (!sid1 || !NOTO_SANS_SIDDHAM_VALID_RE.test(sid1)) return false;
  const sid2 = iastToSiddhamUnicode(candidate);
  if (!sid2 || !NOTO_SANS_SIDDHAM_VALID_RE.test(sid2)) return false;

  return true;
}

// ============================================================================
// 8. Synchronized 15 MiB UTF-8 Auto-Split Writer (JSON + Lossless TS)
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

const DB9_TYPES_TS = `export interface Cat5Db9MantraSnippet {
  tibetanText: string;
  wylieText?: string;
  iast: string;
  hasCleanSanskritIast: boolean;
}

export interface Cat5Db9Record {
  id: string;
  tohId: string;
  tohNum: number;
  rktsId?: string;
  section: string;
  dergeVol?: string;
  titleBo: string;
  titleWylie: string;
  titleSkt?: string;
  sourceUrl: string;
  rktsUrl: string;
  mantras: Cat5Db9MantraSnippet[];
}

export interface Cat5Db9Meta {
  targetDatabaseId: 'db9_rkts';
  totalTohRangeWorks: number;
  tibetanCorpusFilesScanned: number;
  rktsXmlMatchedCount: number;
  addedEntriesCount: number;
  totalVersesCount: number;
  versesWithCleanIastCount: number;
  sourceFiles: string[];
  probeDateUtc: string;
  notes: string;
}
`;

async function cleanupStaleOutputs(keepJsonBasenames, keepTsBasenames) {
  if (fsSync.existsSync(OUT_JSON_DIR)) {
    for (const f of await fs.readdir(OUT_JSON_DIR)) {
      if (/^cat5_db9_rkts_tantra_ext(?:_p\d+)?\.json$/.test(f) && !keepJsonBasenames.has(f)) {
        await fs.unlink(path.join(OUT_JSON_DIR, f));
      }
    }
  }
  if (fsSync.existsSync(OUT_TS_DIR)) {
    for (const f of await fs.readdir(OUT_TS_DIR)) {
      if (/^category5Db9(?:Types|Part\d+)?\.ts$/.test(f) && !keepTsBasenames.has(f)) {
        await fs.unlink(path.join(OUT_TS_DIR, f));
      }
    }
  }
}

async function emitSynchronizedDb9Outputs(records, metaDraft) {
  await fs.mkdir(OUT_JSON_DIR, { recursive: true });
  await fs.mkdir(OUT_TS_DIR, { recursive: true });

  const metaOverheadBytes = Buffer.byteLength(JSON.stringify(metaDraft), 'utf8') + 4096;
  const { safeRecords, chunks } = partitionEntriesByUtf8Bytes(records, metaOverheadBytes);
  const totalParts = chunks.length;

  const jsonRelPaths =
    totalParts === 1
      ? ['public/data/tier5/cat5_db9_rkts_tantra_ext.json']
      : chunks.map((_, i) => `public/data/tier5/cat5_db9_rkts_tantra_ext_p${i + 1}.json`);

  let totalVersesCount = 0;
  let versesWithCleanIastCount = 0;
  for (const r of safeRecords) {
    totalVersesCount += r.mantras.length;
    for (const m of r.mantras) {
      if (m.hasCleanSanskritIast) versesWithCleanIastCount++;
    }
  }

  const meta = {
    ...metaDraft,
    addedEntriesCount: safeRecords.length,
    totalVersesCount,
    versesWithCleanIastCount,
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
    const tsPath = path.join(OUT_TS_DIR, 'category5Db9.ts');
    keepTsBasenames.add('category5Db9.ts');
    const lines = chunks[0].map((r) => JSON.stringify(r)).join(',\n');
    const tsContent =
      `/* eslint-disable */\n` +
      `// Auto-generated by scripts/lib/cat5-db9.mjs — DO NOT EDIT MANUALLY.\n\n` +
      DB9_TYPES_TS +
      `\nexport const CAT5_DB9_META: Cat5Db9Meta = ${JSON.stringify(meta, null, 2)};\n\n` +
      `export const CAT5_DB9_ENTRIES: Cat5Db9Record[] = [\n${lines}\n];\n\n` +
      `export const CAT5_DB9_JSON_MANIFEST: Array<{ jsonPath: string; contentKeys: string[] }> = ${JSON.stringify(manifest, null, 2)};\n`;
    await fs.writeFile(tsPath, tsContent, 'utf8');
    writtenFiles.push(tsPath);
  } else {
    const typesPath = path.join(OUT_TS_DIR, 'category5Db9Types.ts');
    keepTsBasenames.add('category5Db9Types.ts');
    await fs.writeFile(
      typesPath,
      `/* eslint-disable */\n// Auto-generated by scripts/lib/cat5-db9.mjs — DO NOT EDIT MANUALLY.\n\n${DB9_TYPES_TS}`,
      'utf8'
    );
    writtenFiles.push(typesPath);

    const partImports = [];
    const partSpreads = [];
    for (let i = 0; i < totalParts; i++) {
      const partNum = i + 1;
      const partFile = `category5Db9Part${partNum}.ts`;
      const partPath = path.join(OUT_TS_DIR, partFile);
      keepTsBasenames.add(partFile);
      const constName = `CAT5_DB9_ENTRIES_P${partNum}`;
      const lines = chunks[i].map((r) => JSON.stringify(r)).join(',\n');
      const partContent =
        `/* eslint-disable */\n` +
        `// Auto-generated by scripts/lib/cat5-db9.mjs — DO NOT EDIT MANUALLY.\n` +
        `import type { Cat5Db9Record } from './category5Db9Types';\n\n` +
        `export const ${constName}: Cat5Db9Record[] = [\n${lines}\n];\n`;
      await fs.writeFile(partPath, partContent, 'utf8');
      writtenFiles.push(partPath);
      partImports.push(`import { ${constName} } from './category5Db9Part${partNum}';`);
      partSpreads.push(`  ...${constName},`);
    }

    const barrelPath = path.join(OUT_TS_DIR, 'category5Db9.ts');
    keepTsBasenames.add('category5Db9.ts');
    const barrelContent =
      `/* eslint-disable */\n` +
      `// Auto-generated by scripts/lib/cat5-db9.mjs — DO NOT EDIT MANUALLY.\n` +
      `import type { Cat5Db9Meta, Cat5Db9Record } from './category5Db9Types';\n` +
      `${partImports.join('\n')}\n\n` +
      `export type { Cat5Db9MantraSnippet, Cat5Db9Record, Cat5Db9Meta } from './category5Db9Types';\n\n` +
      `export const CAT5_DB9_META: Cat5Db9Meta = ${JSON.stringify(meta, null, 2)};\n\n` +
      `export const CAT5_DB9_ENTRIES: Cat5Db9Record[] = [\n${partSpreads.join('\n')}\n];\n\n` +
      `export const CAT5_DB9_JSON_MANIFEST: Array<{ jsonPath: string; contentKeys: string[] }> = ${JSON.stringify(manifest, null, 2)};\n`;
    await fs.writeFile(barrelPath, barrelContent, 'utf8');
    writtenFiles.push(barrelPath);
  }

  await cleanupStaleOutputs(keepJsonBasenames, keepTsBasenames);

  for (const filePath of writtenFiles) {
    const stat = fsSync.statSync(filePath);
    if (stat.size >= HARD_CEILING_BYTES) {
      throw new Error(
        `DB9 file size ceiling violated (${stat.size} bytes >= 18 MiB): ${path.relative(REPO_ROOT, filePath)}`
      );
    }
  }

  return { meta, writtenFiles };
}

// ============================================================================
// 9. Main Builder Export
// ============================================================================

export async function buildCat5Db9(options = { useCache: true }) {
  const useCache = options?.useCache !== false;
  const probeDateUtc = new Date().toISOString().slice(0, 10);

  await fs.mkdir(RAW_DIR, { recursive: true });
  console.log('[cat5-db9] Starting rKTs Derge Kangyur Tantra (Toh 360–845) build...');

  // 1. Load REAL TypeScript Siddhaṃ transliterators in-process via tsx/esm/api
  const transliterators = await loadRealTransliterators();
  console.log('[cat5-db9] Loaded live TS transliterators (iastToSiddham + iastToSiddhamUnicode).');

  // 2. Acquire tokushige-koyasan/tibetan-corpus sparse clone
  ensureTibetanCorpusClone(useCache);

  // 3. Fetch rKTs D.xml and standard.xml SEQUENTIALLY (concurrency = 1)
  const dXmlRaw = await fetchUrlSequentialWithRetry(RKTS_D_XML_URL, D_XML_PATH, useCache);
  const standardXmlRaw = await fetchUrlSequentialWithRetry(RKTS_STANDARD_XML_URL, STANDARD_XML_PATH, useCache);

  // 4. Parse catalog.csv, D.xml, and standard.xml (strictly rktsTyp === 'K')
  const catalogRaw = await fs.readFile(path.join(CORPUS_REPO_DIR, 'catalog.csv'), 'utf8');
  const allRows = parseCatalogCsv(catalogRaw);
  const { dMap, dRangeItemsCount } = parseDXml(dXmlRaw);
  const stdKMap = parseStandardXmlKangyur(standardXmlRaw);

  const targetRows = [];
  for (const row of allRows) {
    if (row.section !== 'kangyur') continue;
    const m = (row.id || '').match(/^D(\d+)([a-zA-Z]?)$/);
    if (!m) continue;
    const tohNum = Number(m[1]);
    const suffix = m[2] || '';
    if (tohNum < 360 || tohNum > 845) continue;
    targetRows.push({ row, tohNum, suffix });
  }
  targetRows.sort((a, b) => a.tohNum - b.tohNum || a.suffix.localeCompare(b.suffix));

  console.log(
    `[cat5-db9] Filtered ${targetRows.length} Derge Kangyur Tantra works in Toh 360–845 (D.xml range items: ${dRangeItemsCount}, standard.xml K* entries: ${stdKMap.size}).`
  );

  // 5. Process all 497 works
  const records = [];
  const seenIds = new Set();
  let filesScanned = 0;
  let rktsXmlMatchedCount = 0;
  let dXmlUniqueMatched = 0;
  let sktTitleMatchedCount = 0;
  let totalSnippets = 0;
  let cleanIastSnippets = 0;
  let tibetanOnlySnippets = 0;

  for (const { row, tohNum, suffix } of targetRows) {
    const paddedTohId = `D${String(tohNum).padStart(4, '0')}${suffix}`;
    const dItem = dMap.get(row.id);
    if (dItem) dXmlUniqueMatched++;

    const rktsNum = (dItem?.rkts || (row.rkts_id || '').replace(/^rkts:/i, '')).trim();
    const rktsId = rktsNum ? `K${rktsNum}` : undefined;
    const stdItem = rktsNum ? stdKMap.get(rktsNum) : undefined;
    if (stdItem || dItem) rktsXmlMatchedCount++;

    const section = stripPuaCompatSurrogates(dItem?.sec || 'rgyud');
    const dergeVol = row.vol_start
      ? row.vol_end && row.vol_end !== row.vol_start
        ? `D-vol.${row.vol_start}-${row.vol_end}`
        : `D-vol.${row.vol_start}`
      : dItem?.vol || undefined;

    const titleBo = stripPuaCompatSurrogates(row.title_tib || '');
    const titleWylie = stripPuaCompatSurrogates(row.title_wylie || dItem?.tib || stdItem?.tib || '');

    // Authoritative IAST title from standard.xml <skt> ONLY (fix K675 stray `+`; NEVER emit raw EWTS catalog.csv title_skt!)
    let titleSkt;
    if (stdItem?.skt) {
      const cleanedSkt = stripPuaCompatSurrogates(
        stdItem.skt.replace(/\+/g, '').replace(/\s+/g, ' ').trim()
      );
      if (cleanedSkt) {
        titleSkt = cleanedSkt;
        sktTitleMatchedCount++;
      }
    }

    const relTextPath = row.path || `kangyur/${paddedTohId}.txt`;
    const absTextPath = path.join(CORPUS_REPO_DIR, 'texts', relTextPath);
    if (!fsSync.existsSync(absTextPath)) {
      throw new Error(`Missing Tibetan corpus text file: ${absTextPath}`);
    }

    const rawText = await fs.readFile(absTextPath, 'utf8');
    filesScanned++;

    const cleanedWork = sliceAndCleanWork(rawText, row.id);
    const mantraTibSpans = extractTibetanMantraSpans(cleanedWork);
    if (mantraTibSpans.length === 0) continue;

    const mantras = [];
    for (const tibSpan of mantraTibSpans) {
      const tibetanText = stripPuaCompatSurrogates(tibSpan);
      if (!tibetanText) continue;
      const wylieText = tibetanUnicodeToEwts(tibetanText);
      const rawIast = tibetanSanskritToIastRaw(tibetanText);
      const isClean = rawIast ? validateCleanSanskritIast(rawIast, transliterators) : false;

      totalSnippets++;
      if (isClean) cleanIastSnippets++;
      else tibetanOnlySnippets++;

      const snippet = {
        tibetanText,
        ...(wylieText ? { wylieText } : {}),
        iast: isClean ? rawIast : '',
        hasCleanSanskritIast: isClean,
      };
      assertBaseHygiene(snippet.tibetanText, `${paddedTohId}.tibetanText`);
      if (snippet.wylieText) assertBaseHygiene(snippet.wylieText, `${paddedTohId}.wylieText`);
      assertBaseHygiene(snippet.iast, `${paddedTohId}.iast`);
      mantras.push(snippet);
    }

    if (mantras.length === 0) continue;

    const id = `cat5-db9-${paddedTohId}`;
    if (seenIds.has(id)) throw new Error(`Duplicate DB9 record ID: ${id}`);
    seenIds.add(id);

    const record = {
      id,
      tohId: paddedTohId,
      tohNum,
      ...(rktsId ? { rktsId } : {}),
      section,
      ...(dergeVol ? { dergeVol } : {}),
      titleBo,
      titleWylie,
      ...(titleSkt ? { titleSkt } : {}),
      sourceUrl: `https://github.com/tokushige-koyasan/tibetan-corpus/blob/main/texts/${relTextPath}`,
      rktsUrl: rktsNum
        ? `https://www.istb.univie.ac.at/kanjur/rktsneu/verif/verif3.php?id=${rktsNum}`
        : RKTS_D_XML_URL,
      mantras,
    };

    assertBaseHygiene(record.id, `${id}.id`);
    assertBaseHygiene(record.titleBo, `${id}.titleBo`);
    assertBaseHygiene(record.titleWylie, `${id}.titleWylie`);
    if (record.titleSkt) assertBaseHygiene(record.titleSkt, `${id}.titleSkt`);

    records.push(record);
  }

  const pureTibetanNoMantraWorks = filesScanned - records.length;
  const emptyTitleBoCount = records.filter((r) => !r.titleBo).length;
  const notes = stripPuaCompatSurrogates(
    `Full Derge Kangyur Tantra Toh 360-845 ingestion from CC0 tokushige-koyasan/tibetan-corpus ` +
      `(${targetRows.length} works incl. 11 sub-letter works D460a-D842a; 0 overlap with baseline Zungdu D846-D1108). ` +
      `rKTs XML join: ${rktsXmlMatchedCount}/${targetRows.length} matched standard.xml K* (${dXmlUniqueMatched} unique D.xml refs across ${dRangeItemsCount} D.xml items; ${sktTitleMatchedCount} authoritative IAST <skt> titles; ${emptyTitleBoCount} short dhāraṇī works lack upstream catalog.csv title_tib and opening བོད་སྐད་དུ། headers (titleBo="", 100% populated titleWylie)). ` +
      `Mantra yield: ${records.length} mantra-bearing tantras (${pureTibetanNoMantraWorks} pure-Tibetan works without inline mantras), ` +
      `${totalSnippets} snippets (${cleanIastSnippets} dual-engine NotoSansSiddham-verified clean IAST, ${tibetanOnlySnippets} Tibetan-only witnesses with iast=""). ` +
      `Direct Unicode conversion supports both single-codepoint Tibetan ༀ (U+0F00) and decomposed ཨོཾ/ཨོྃ (upstream Kangyur files use decomposed forms with 0 raw U+0F00), with Derge ངྷ->དྷ fix, clean 1:1 EWTS wylieText (zero texts_wylie \\uXXXX bugs), strict work-boundary slicing.`
  );
  assertBaseHygiene(notes, 'meta.notes');

  const metaDraft = {
    targetDatabaseId: 'db9_rkts',
    totalTohRangeWorks: targetRows.length,
    tibetanCorpusFilesScanned: filesScanned,
    rktsXmlMatchedCount,
    addedEntriesCount: records.length,
    totalVersesCount: totalSnippets,
    versesWithCleanIastCount: cleanIastSnippets,
    sourceFiles: [],
    probeDateUtc,
    notes,
  };

  const { meta, writtenFiles } = await emitSynchronizedDb9Outputs(records, metaDraft);

  console.log('[cat5-db9] Build complete!');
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
  buildCat5Db9({ useCache }).catch((err) => {
    console.error('[cat5-db9] FATAL:', err);
    process.exit(1);
  });
}
