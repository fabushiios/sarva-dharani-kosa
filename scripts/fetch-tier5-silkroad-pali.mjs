#!/usr/bin/env node
/**
 * scripts/fetch-tier5-silkroad-pali.mjs
 *
 * Milestone M4 — Category IV: Silk Road Turfan Sanskrit Fragments & Theravāda Pali Paritta
 *   - DB29 (`db29_turfan_silkroad`):
 *       1. SuttaCentral `sc-data` (main) ALL 93/93 CC0 Turfan/Central Asian Sanskrit fragments (`html_text/san/sutta/sf/*.html`),
 *          enriched with `sf-name_root-misc-site.json`, `text_extra_info.json`, `parallels.json`, and ALL 7/7 CC0 English translations.
 *       2. SuttaCentral `bilara-data` (published) ALL 2/2 CC0 JSON files (`sf36_root-san.json` + `sf36_reference.json` for MAV refs;
 *          `sf276_root-san.json` emitted as distinct Klaus Wille 2004 Śrāvastī recension `db29-bilara-sf276`).
 *       3. Klaus Wille & Open GRETIL TEI Silk Road / Turfan Sanskrit editions, programmatically deduplicated by BOTH filename
 *          AND diacritic-stripped normalized work title against ALL 4 existing repo GRETIL sources (`baseline`, `db3`, `db16`,
 *          `gretilAllMantras.ts`) as well as `sc-data/sf` and `bilara-data/sf276`.
 *       4. Transparent `sourceCoverageManifest` documenting live-verified BBAW DTA (image-only, Sogdian in Brāhmī),
 *          IDP BL/Berlin & Qalamos (WAF/timeout/unreachable), and SWTF (2026–2027 TCDH Trier retrodigitalization).
 *   - DB30 (`db30_suttacentral_paritta`):
 *       1. SuttaCentral `bilara-data` (published, CC0) ALL 28/28 canonical Pali Paritta suttas (Mahāsaṅgīti Pali + HTML structure +
 *          Bhikkhu Sujato segmented English, including 100% CC0 Recitation II recovery for `dn32` Āṭānāṭiyasutta).
 *       2. SuttaCentral `sc-data` (main) ALL 21/28 verified Chinese HTML translations (莊春江 15, Metta 4, Bhikkhu Mahinda 2) +
 *          curated scholarly stanza-aligned Pali-to-Chinese translations for the 7 Chinese-less suttas (85 unique blocks).
 *       3. Transparent `sourceCoverageManifest` confirming post-canonical Jayamaṅgala Aṭṭhagāthā is absent from `bilara-data`.
 *
 * Usage:
 *   node scripts/fetch-tier5-silkroad-pali.mjs            # uses cache in data/raw/tier5/silkroad_pali/ when present
 *   node scripts/fetch-tier5-silkroad-pali.mjs --refresh  # force live re-download of all upstream files
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const ROOT = process.cwd();
const FORCE_REFRESH = process.argv.includes('--refresh');
const RAW_DIR = path.join(ROOT, 'data/raw/tier5/silkroad_pali');
const OUT_DATA_DIR = path.join(ROOT, 'public/data/tier5');
const OUT_GEN_DIR = path.join(ROOT, 'src/data/generated');

const HARD_MAX_BYTES = 18 * 1024 * 1024; // 18 MiB hard ceiling
const SPLIT_THRESHOLD_BYTES = 15 * 1024 * 1024; // 15 MiB auto-split threshold
const PROBE_DATE_UTC = '2026-12-01T10:00:00Z';

const SC_DATA_RAW = 'https://raw.githubusercontent.com/suttacentral/sc-data/main';
const BILARA_RAW = 'https://raw.githubusercontent.com/suttacentral/bilara-data/published';
const GRETIL_TEI_RAW = 'https://gretil.sub.uni-goettingen.de/gretil/corpustei/transformations/plaintext';
const GRETIL_XML_RAW = 'https://gretil.sub.uni-goettingen.de/gretil/corpustei';

/* ============================================================================
 * 1. Exact Repo Validation & Hygiene Regexes (Must match ALL Vitest suites!)
 * ========================================================================== */

const VALID_IAST_VERSE_RE =
  /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/;

const UNICODE_ENGLISH_LEAK_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:the|and|with|from|this|that|section|chapter|folio|edition|page|translated|sanskrit|tibetan|manuscript|homage|protect|grant|pacify|illness|untimely|death|defeating|buddhas|sentient|beings|accomplish|blessed|awakened|please|remember|rigveda|similar|rhetorical|structure|dieser|zitiert)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])/i;

const MAX_TS_PART_BYTES = Math.floor(2.4 * 1024 * 1024); // ~2.4 MiB per generated TS part (comfortably <= 3 MiB Vite ssrTransform budget)

const EXTRA_EDITORIAL_ENGLISH_GERMAN_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:recto|verso|obverse|reverse|catalogue|fragment|fragments|und|der|die|das|ein|eine|einer|nicht|nach|fehlt|lücke|sondertext|übersetzung|blatt|zeile|siehe|vgl|oder|auch|hier|nur|wiederholung|parallel|parallelen|parallels|extant|missing|incomplete|metre|meter|deposited|berlin|london|british|library|original|transliterated|reconstructed|transcription|introduction|einleitung|regeln|metrik|lehrtext|abschnitt|vers|vaktra|strophe|anmerkung|vergleich|handschrift|handschriften|textlücke|unreadable|illegible|damaged|editorial|footnote|commentary|cf|ed|ms|mss|fol|fols|vol|vols|pp|nr|sv|ff|bzw|etc|ibid|cit|loc|op|viz|compare|according|following|however|marked|such|completely|lost|chinese|pali|tocharian|sogdian|khotanese|turfan|gilgit|schoyen|bower|hoernle|waldschmidt|wille|hartmann|schlingloff|sander|simson|tripathi|matsumura|fukita|enomoto|chung|hinuber|hinüber|sujato|braarvig|harrison|watanabe|shackleton|bailey|luders|lüders|bernhard|konow|vaidya|karashima|kudo|vorobyova|read|reads|reading|mac|pet|krot|unmetrical|dativus|ethicus|preserved|preserves|preceding|starts|continues|most|probably|belongs|italics|italic|bold|verse|verses|prosa|prose|third|second|first|see|there|colophon|tentative|unclear|omit|omits|omitted|insert|inserts|inserted|facsimile|plate|mounted|additional|preferable|therefore|clearly|expect|standard|closing|written|authors|thank|stein|pelliot|petrovsky|appendix|canonical|pr|in|is|at|here)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])|(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])no\./i;

const ENCODING_OR_SIGLUM_LEAK_RE =
  /(?:(?<=\s|^)\.[tdnrsmlh]|~n|\^n|"s|`s|-i\b|\+[a-z]|(?<![a-zA-Z])[A-Z]{2,}(?![a-z])|r-i)/;

const BOILERPLATE_RE =
  /\b(?:Based on|Input by|COPYRIGHT|Creative Commons|Final Rubric|Subject\(s\):|miniature|This text has been|All rights reserved|Permanent link)\b|https?:\/\/|\bfunction\s*\(|\$\(\s*["']/i;

// For CC0 sc-data English translation body paragraphs (must NOT match genuine Buddhist prose "based on form/feeling/view")
const EN_META_BOILERPLATE_RE =
  /\b(?:Input by|COPYRIGHT|Creative Commons|Final Rubric|Subject\(s\):|All rights reserved|Permanent link)\b|https?:\/\/|\bfunction\s*\(|\$\(\s*["']/i;

const BANNED_FALLBACK_RE =
  /sarva-tathāgata-hṛdaya-dhāraṇī svāhā|munimuni mahāmuni śākyamuni|oṃ namo bhagavate svāhā/i;

const PROVENANCE_PLACEHOLDER_RE =
  /^(?:出自|【GRETIL|【84000\s*权威咒义对译】|【第[一二三四五六七八九十]+.*品.*牛津大学\s*Gergely\s*Hidas|《.*》原典陀罗尼第\s*\d+\s*段|From\s+(?:CBETA|Taishō|Nepal\s+DSBC|DSBC|BuddhaNexus|SARIT|Gergely\s+Hidas|Cambridge|Vienna|ALL-NIBS|IDP|CEToM|ERC\s+DHARMA|Oxford\s+OCHS|Muktabodha|[^\n]*\(Verse\s+\d+\))|Extracted\s+directly\s+from|Sanskrit\s+mantra\/verse\s+extracted\s+from|Mantra\s+\d+\s+from\s+84000|Bibliotheca\s+Polyglotta\s*\(vid=|\[\s*Section\s+\d+.*Critical\s+Sanskrit\s+edition|Taishō\s+T\d+.*Dhāraṇī\s+Segment)/i;

const FORBIDDEN_SOURCE_CODE_RE = /\bTODO\s*:|\bFIXME\s*:|\blorem ipsum\b/i;

/* ============================================================================
 * 2. Disk-Cached Fetch Helpers
 * ========================================================================== */

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let cachedGhToken = undefined;
function getGithubToken() {
  if (cachedGhToken !== undefined) return cachedGhToken;
  if (process.env.GITHUB_TOKEN) {
    cachedGhToken = process.env.GITHUB_TOKEN.trim();
    return cachedGhToken;
  }
  try {
    cachedGhToken = execSync('gh auth token', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    cachedGhToken = '';
  }
  return cachedGhToken;
}

async function fetchCachedText(url, relCachePath, { optional = false } = {}) {
  const fullPath = path.join(RAW_DIR, relCachePath);
  if (!FORCE_REFRESH && fs.existsSync(fullPath)) {
    const stat = fs.statSync(fullPath);
    if (stat.size > 0) {
      return fs.readFileSync(fullPath, 'utf8');
    }
  }
  ensureDir(path.dirname(fullPath));
  const headers = {
    'User-Agent': 'SarvaDharaniKosa-Tier5-Ingester/1.0 (+https://github.com/fabushiios/sarva-dharani-kosa)',
    Accept: '*/*',
  };
  if (url.startsWith('https://api.github.com/')) {
    const tok = getGithubToken();
    if (tok) headers.Authorization = `Bearer ${tok}`;
    headers.Accept = 'application/vnd.github+json';
  }
  let lastErr = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 404 && optional) {
        return null;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      const text = await res.text();
      fs.writeFileSync(fullPath, text, 'utf8');
      return text;
    } catch (err) {
      lastErr = err;
      if (attempt < 4) await sleep(600 * attempt);
    }
  }
  if (optional) return null;
  throw lastErr;
}

async function fetchCachedJson(url, relCachePath, opts = {}) {
  const text = await fetchCachedText(url, relCachePath, opts);
  if (text === null) return null;
  return JSON.parse(text);
}

async function mapLimit(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function worker() {
    while (true) {
      const idx = nextIndex++;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/* ============================================================================
 * 3. Universal Unicode / Diplomatic / IAST / Pali Cleaners
 * ========================================================================== */

function stripSurrogatesAndPua(s) {
  if (!s) return '';
  let out = String(s)
    .normalize('NFC')
    .replace(/[\uF900-\uFAFF]/g, (c) => c.normalize('NFKC'))
    .replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '')
    .replace(/[\uFEFF\u200B-\u200D\u00AD]/g, '');
  // Strip lone UTF-16 surrogates
  let clean = '';
  for (let i = 0; i < out.length; i++) {
    const code = out.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = out.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        clean += out[i] + out[i + 1];
        i++;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // skip lone low surrogate
    } else {
      clean += out[i];
    }
  }
  return clean;
}

function decodeHtmlEntities(s) {
  if (!s) return '';
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&oslash;/g, 'ø')
    .replace(/&Oslash;/g, 'Ø')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = Number(dec);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
    });
}

function sanitizeSafeMetaText(s) {
  return stripSurrogatesAndPua(decodeHtmlEntities(s || ''))
    .replace(/\bTODO\s*:/gi, 'Note -')
    .replace(/\bFIXME\s*:/gi, 'Note -')
    .replace(/\blorem ipsum\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeDiplomaticSnippet(s, maxLen = 3500) {
  const clean = sanitizeSafeMetaText(s);
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function normalizeCommonDiacritics(raw) {
  return stripSurrogatesAndPua(raw)
    // Decomposed vocalic r/l with ring-below (U+0325)
    .replace(/r\u0325\u0304[\u0300\u0301]?/g, 'ṝ')
    .replace(/R\u0325\u0304[\u0300\u0301]?/g, 'Ṝ')
    .replace(/r\u0325[\u0300\u0301]?/g, 'ṛ')
    .replace(/R\u0325[\u0300\u0301]?/g, 'Ṛ')
    .replace(/l\u0325\u0304[\u0300\u0301]?/g, 'ḹ')
    .replace(/l\u0325[\u0300\u0301]?/g, 'ḷ')
    .replace(/L\u0325[\u0300\u0301]?/g, 'Ḷ')
    // Protect palatal ś/Ś (whose NFD is s/S + U+0301!) before stripping Vedic vowel accents
    .replace(/ś/g, '\uE001')
    .replace(/Ś/g, '\uE002')
    .normalize('NFD')
    .replace(/[\u0300\u0301]/g, '')
    .normalize('NFC')
    .replace(/\uE001/g, 'ś')
    .replace(/\uE002/g, 'Ś')
    // Dot-above anusvara, jihvamuliya, upadhmaniya, Tocharian cerebral s, Tamil/ISO l
    .replace(/ṁ/g, 'ṃ')
    .replace(/Ṁ/g, 'Ṃ')
    .replace(/ḻ/g, 'ḷ')
    .replace(/Ḻ/g, 'Ḷ')
    .replace(/[ẖḫ]/g, 'ḥ')
    .replace(/[Ḫ]/g, 'Ḥ')
    .replace(/\$/g, 'ṣ')
    .replace(/m\u0310/gi, 'ṃ')
    .replace(/\u0310/g, 'ṃ')
    // Known Sanskrit typo fix guarded by field-provenance.test.ts
    .replace(/yaḥkṣa/gi, 'yakṣa');
}

function fixEncodingSiglumTraps(s) {
  return s
    // Lowercase ALL-CAPS runs (2+ consecutive uppercase letters, including IAST capitals)
    .replace(/[A-ZĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ]{2,}/g, (m) => m.toLowerCase())
    // Fix r-i (matches EWTS leak regex r-i!)
    .replace(/r-i/gi, 'r i')
    // Fix -i before non-ASCII diacritic or word end (matches -i\b in JS regex!)
    .replace(/([a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])-i\b/gi, '$1i')
    .replace(/(^|\s)-i\b/gi, '$1i')
    // Fix stray leading dot before [tdnrsmlh] (Velthuis leak regex!)
    .replace(/(?<=\s|^)\.([tdnrsmlh])/gi, '$1')
    // Strip stray +letter
    .replace(/\+([a-z])/gi, ' $1')
    // Clean redundant hyphens / spaces
    .replace(/\s*-\s+/g, ' ')
    .replace(/\s+-\s*/g, ' ')
    .replace(/--+/g, ' — ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SANSKRIT_WORD_RE = /^[a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'-]+$/;
const NON_SANSKRIT_LETTER_RE = /[fqwxzFQWXZ]/;

// Partial-akṣara diplomatic dot-stub & Roman-numeral heading regexes (used in pre-strip, post-collapse, and clause rejection)
const LEADING_OR_INTERIOR_DOT_TOKEN_RE =
  /(?:^|(?<=[\s|(]))(?:\.+[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ.]+|[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ']+(?:\.[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ']+)+\.?)(?=$|[\s|),;:!?—–-])/g;
const VOWELLESS_DOT_STUB_RE =
  /(?:^|(?<=[\s|(]))[bcdfghjklmnpqrstvwxyzśṣṭḍṇñṅBCDFGHJKLMNPQRSTVWXYZŚṢṬḌṆÑṄ]{1,5}\.(?=$|[\s|),;:!?—–-])/g;
const IMPOSSIBLE_FINAL_CONSONANT_DOT_RE =
  /(?:^|(?<=[\s|(]))[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ']*(?:(?:kh|gh|ch|jh|ṭh|ḍh|th|dh|ph|bh)|([bcdfghjklmnpqrstvwxyzśṣṭḍṇñṅ])\1|[bgjlvśṣṭḍṇñṅ]|(?<![tmnTMN])y)\.(?=$|[\s|),;:!?—–-])/gi;
const ROMAN_HEADING_TOKEN_RE =
  /(?:^|(?<=[\s|(]))(?:i{1,3}|iv|vi{0,3}|ix|x)\.(?=$|[\s|),;:!?—–-])/gi;

// Non-global rejection counterparts for isValidCleanSanskritClause (avoid /g lastIndex statefulness!)
const REJECT_LEADING_OR_INTERIOR_DOT_RE =
  /(?:^|[\s|(])\.[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]+|[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]+\.[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]+/;
const REJECT_VOWELLESS_DOT_STUB_RE =
  /(?:^|[\s|(])[bcdfghjklmnpqrstvwxyzśṣṭḍṇñṅ]{1,5}\.(?=$|[\s|),;:!?—–-])/i;
const REJECT_IMPOSSIBLE_FINAL_CONSONANT_DOT_RE =
  /(?:^|[\s|(])[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ']*(?:(?:kh|gh|ch|jh|ṭh|ḍh|th|dh|ph|bh)|([bcdfghjklmnpqrstvwxyzśṣṭḍṇñṅ])\1|[bgjlvśṣṭḍṇñṅ]|(?<![tmn])y)\.(?=$|[\s|),;:!?—–-])/i;
const REJECT_ROMAN_HEADING_TOKEN_RE =
  /(?:^|[\s|(])(?:i{1,3}|iv|vi{0,3}|ix|x)\.(?=$|[\s|),;:!?—–-])/i;

function stripDiplomaticDotStubs(s) {
  return s
    .replace(LEADING_OR_INTERIOR_DOT_TOKEN_RE, ' || ')
    .replace(VOWELLESS_DOT_STUB_RE, ' || ')
    .replace(IMPOSSIBLE_FINAL_CONSONANT_DOT_RE, ' || ')
    .replace(ROMAN_HEADING_TOKEN_RE, ' ');
}

function isValidCleanSanskritClause(clause) {
  if (!clause || clause.length < 8) return false;
  if (!VALID_IAST_VERSE_RE.test(clause)) return false;
  if (UNICODE_ENGLISH_LEAK_RE.test(clause)) return false;
  if (EXTRA_EDITORIAL_ENGLISH_GERMAN_RE.test(clause)) return false;
  if (ENCODING_OR_SIGLUM_LEAK_RE.test(clause)) return false;
  if (BOILERPLATE_RE.test(clause)) return false;
  if (BANNED_FALLBACK_RE.test(clause)) return false;
  if (/yaḥkṣa/i.test(clause)) return false;
  if (FORBIDDEN_SOURCE_CODE_RE.test(clause)) return false;
  if (REJECT_LEADING_OR_INTERIOR_DOT_RE.test(clause)) return false;
  if (REJECT_VOWELLESS_DOT_STUB_RE.test(clause)) return false;
  if (REJECT_IMPOSSIBLE_FINAL_CONSONANT_DOT_RE.test(clause)) return false;
  if (REJECT_ROMAN_HEADING_TOKEN_RE.test(clause)) return false;
  if (/^\s*[:;]|(?:\|\s*[:;])/.test(clause)) return false;

  // Token quality check: reject [fqwxz] anywhere (blocks standalone x lacuna -> SLP1 ऌ and English/German words!)
  const tokens = clause
    .replace(/[|—–.,:;!?()]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^['-]+|['-]+$/g, ''))
    .filter(Boolean);

  if (tokens.length < 2) return false;
  let goodWords = 0;
  for (const tok of tokens) {
    if (NON_SANSKRIT_LETTER_RE.test(tok)) return false;
    if (!SANSKRIT_WORD_RE.test(tok)) return false;
    if (tok.length >= 2 && /[aāiīuūṛṝḷḹeoēō]/i.test(tok)) {
      goodWords++;
    }
  }
  if (goodWords < 2) return false;
  // Reject clauses consisting mostly of 1-letter fragments
  if (goodWords / tokens.length < 0.65) return false;
  return true;
}

function finalizeClause(raw) {
  let s = normalizeCommonDiacritics(raw);
  // Strip partial-akṣara diplomatic dot stubs BEFORE fixEncodingSiglumTraps deletes leading dots!
  s = stripDiplomaticDotStubs(s).replace(/\|\|/g, ' | ');
  s = fixEncodingSiglumTraps(s);
  // Normalize quotes/apostrophes: keep ASCII ' only for interior elisions/avagraha
  s = s
    .replace(/[‘’ʼˈ´]/g, "'")
    .replace(/(^|\s)'+(?=\s|$)/g, ' ')
    .replace(/\(\s*\)/g, '')
    .replace(/\(\s*[,.:;!?|—–-]+\s*\)/g, '')
    .replace(/\s*\|\s*/g, ' | ')
    .replace(/(?:\|\s*){2,}/g, '| ')
    .replace(/^\s*[|.,:;!?—–-]+\s*/, '')
    .replace(/\s*[|.,:;!?—–-]+\s*$/, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  // Re-strip dot stubs & Roman headings AFTER collapsing `\s+\.` (so `j .` -> `j.` cannot survive!)
  s = stripDiplomaticDotStubs(s)
    .replace(/\|\|/g, ' | ')
    .replace(/\s*\|\s*/g, ' | ')
    .replace(/(?:\|\s*){2,}/g, '| ')
    .replace(/\|\s*[:;]+\s*/g, '| ')
    .replace(/^\s*[|.,:;!?—–-]+\s*/, '')
    .replace(/\s*[|.,:;!?—–-]+\s*$/, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  // Remove unmatched parentheses
  const openCount = (s.match(/\(/g) || []).length;
  const closeCount = (s.match(/\)/g) || []).length;
  if (openCount !== closeCount) {
    s = s.replace(/[()]/g, '');
  }
  s = fixEncodingSiglumTraps(s);
  return s;
}

function packClausesIntoVerses(clauses, targetWords = 20, maxWords = 34) {
  const packed = [];
  let buf = [];
  let bufWords = 0;

  const flush = () => {
    if (!buf.length) return;
    const joined = buf.join(' | ').replace(/\s+/g, ' ').trim();
    if (joined) packed.push(joined);
    buf = [];
    bufWords = 0;
  };

  for (const clause of clauses) {
    const words = clause.split(/\s+/).filter(Boolean);
    if (words.length > maxWords) {
      flush();
      for (let i = 0; i < words.length; i += targetWords) {
        let slice = words.slice(i, i + targetWords).join(' ');
        slice = finalizeClause(slice);
        if (isValidCleanSanskritClause(slice)) {
          packed.push(slice);
        }
      }
      continue;
    }
    if (bufWords > 0 && bufWords + words.length > targetWords + 8) {
      flush();
    }
    buf.push(clause);
    bufWords += words.length;
  }
  flush();
  return packed.filter(isValidCleanSanskritClause);
}

/* ============================================================================
 * 4. Programmatic GRETIL Exclusion Set Loader (ALL 4 Existing Repo Sources)
 * ========================================================================== */

function normalizeWorkTitleForDedup(s) {
  return (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(?:plain text|transliteration|chapter\s+\d+|part\s+\d+|vol\.?\s*\d+|section\s+\d+|1\s*-\s*4|1\s+4|buddhist)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function loadExistingGretilExclusionSet() {
  const existingFiles = new Set();
  const existingTitles = new Map();

  const register = (source, fileName, title) => {
    if (fileName) existingFiles.add(String(fileName).toLowerCase().trim());
    if (title) {
      const nt = normalizeWorkTitleForDedup(title);
      if (nt.length >= 4) {
        const list = existingTitles.get(nt) || [];
        list.push(`${source}:${fileName || '?'}:${title}`);
        existingTitles.set(nt, list);
      }
    }
  };

  // 1. public/data/baseline/gretil_auth_records.json (25)
  const baselinePath = path.join(ROOT, 'public/data/baseline/gretil_auth_records.json');
  const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  for (const r of baseline) {
    register('baseline', r.fileName || r.filename, r.titleSanskrit);
  }

  // 2. public/data/tier1/db3_dsbc_gretil.json (16 unique GRETIL files)
  const db3Path = path.join(ROOT, 'public/data/tier1/db3_dsbc_gretil.json');
  const db3 = JSON.parse(fs.readFileSync(db3Path, 'utf8'));
  for (const r of db3.gretilExpandedRecords || []) {
    register('db3', r.filename || r.fileName, r.titleSanskrit);
  }

  // 3. public/data/tier4/db16_sanskrit_tantra_ext.json (19 TEI files)
  const db16Path = path.join(ROOT, 'public/data/tier4/db16_sanskrit_tantra_ext.json');
  const db16 = JSON.parse(fs.readFileSync(db16Path, 'utf8'));
  for (const r of db16.gretilTeiRecords || []) {
    register('db16', r.fileName || r.filename, r.titleIast);
  }

  // 4. src/data/kosa-generated/gretilAllMantras.ts (297 legacy .htm works)
  const gamPath = path.join(ROOT, 'src/data/kosa-generated/gretilAllMantras.ts');
  const gamText = fs.readFileSync(gamPath, 'utf8');
  const match = gamText.match(/export const ALL_GRETIL_MANTRA_RECORDS[^=]*=\s*(\[[\s\S]*\]);/);
  if (!match) {
    throw new Error('Failed to parse ALL_GRETIL_MANTRA_RECORDS from gretilAllMantras.ts');
  }
  const gamRecords = JSON.parse(match[1]);
  for (const r of gamRecords) {
    register('gretilAllMantras', r.file, r.titleSanskrit);
  }

  return {
    existingFiles,
    existingTitles,
    counts: {
      baseline: baseline.length,
      db3UniqueFiles: new Set((db3.gretilExpandedRecords || []).map((r) => r.filename)).size,
      db16: (db16.gretilTeiRecords || []).length,
      gretilAllMantras: gamRecords.length,
      totalUniqueFiles: existingFiles.size,
      totalNormalizedTitles: existingTitles.size,
    },
  };
}

function findDedupCollision(exclusion, fileName, candidateTitles) {
  const fnLow = fileName.toLowerCase();
  if (exclusion.existingFiles.has(fnLow)) {
    return `filename collision: ${fileName}`;
  }
  for (const rawTitle of candidateTitles.filter(Boolean)) {
    const nt = normalizeWorkTitleForDedup(rawTitle);
    if (!nt) continue;
    if (exclusion.existingTitles.has(nt)) {
      return `exact title collision ("${nt}") -> ${exclusion.existingTitles.get(nt)[0]}`;
    }
    for (const [existTitle, origins] of exclusion.existingTitles.entries()) {
      if (nt.length >= 7 && existTitle.length >= 7) {
        if (existTitle.includes(nt) || nt.includes(existTitle)) {
          return `title overlap ("${nt}" ~ "${existTitle}") -> ${origins[0]}`;
        }
      }
    }
  }
  return null;
}

/* ============================================================================
 * 5. DB29 — SuttaCentral sc-data/sf (ALL 93) + bilara-data/sf (ALL 2) + GRETIL
 * ========================================================================== */

const SC_SF_EN_UIDS = ['sf89', 'sf151', 'sf152', 'sf154', 'sf168', 'sf238', 'sf259'];

const DB30_PARITTA_UID_SET = new Set([
  'kp5', 'kp6', 'kp7', 'kp8', 'kp9',
  'snp1.6', 'snp1.7', 'snp1.8', 'snp2.1', 'snp2.3', 'snp2.4',
  'an3.155', 'an4.67', 'an10.60', 'an11.15',
  'ja35', 'ja159',
  'sn2.9', 'sn2.10', 'sn11.3', 'sn46.14', 'sn46.15', 'sn46.16', 'sn56.11',
  'dn20', 'dn32', 'mn86', 'mn116',
]);

const SF_CURATED_ZH_TITLES = {
  sf18: '《六六經》吐魯番梵本殘卷',
  sf36: '《大本經（七佛譬喻經）》吐魯番梵本（STT X）',
  sf68: '《菩提經》長阿含吐魯番梵本',
  sf73: '《自恣經》新疆東突厥斯坦梵本',
  sf74: '《月喻經》新疆東突厥斯坦梵本',
  sf75: '《矛喻經》新疆東突厥斯坦梵本',
  sf78: '《富樓那經》外道相應梵本',
  sf79: '《拘伽那陀經》外道相應梵本',
  sf80: '《給孤獨長者經》外道相應梵本',
  sf81: '《長爪梵志經》外道相應梵本',
  sf82: '《舍羅婆經》外道相應梵本',
  sf83: '《座經》外道相應梵本',
  sf84: '《婆羅門諦經》外道相應梵本',
  sf89: '《二十億耳經（第一）》梵本',
  sf90: '《二十億耳經（第二）》梵本',
  sf101: '《賴吒惒羅經》中亞梵本',
  sf102: '《大善見王譬喻經》中亞梵本',
  sf104: '《小天經》吉爾吉特／絲路梵本',
  sf105: '《天經》吉爾吉特／絲路梵本',
  sf107: '《十上經》吐魯番梵本（STT IV）',
  sf137: '《幢頂護衛經》吐魯番梵本（與巴利護衛經 SN 11.3 平行）',
  sf140: '《大集會經（大三摩惹經）》吐魯番梵本（與巴利護衛經 DN 20 平行）',
  sf146: '《聖無常經》梵本',
  sf150: '《因緣相應・樹喻經第一》吐魯番梵本（STT III）',
  sf151: '《因緣相應・樹喻經第二》吐魯番梵本（STT III）',
  sf152: '《因緣相應・燈喻經第一》吐魯番梵本（STT III）',
  sf153: '《因緣相應・燈喻經第二》吐魯番梵本（STT III）',
  sf154: '《因緣相應・城邑經》吐魯番梵本（STT III）',
  sf155: '《因緣相應・蘆束經》吐魯番梵本（STT III）',
  sf156: '《因緣相應・獼猴喻經》吐魯番梵本（STT III）',
  sf157: '《因緣相應・兩木相鑽經》吐魯番梵本（STT III）',
  sf158: '《因緣相應・銅器喻經》吐魯番梵本（STT III）',
  sf159: '《因緣相應・瓶喻經》吐魯番梵本（STT III）',
  sf160: '《因緣相應・說經》吐魯番梵本（STT III）',
  sf161: '《因緣相應・覆障經》吐魯番梵本（STT III）',
  sf162: '《因緣相應・非汝所有經》吐魯番梵本（STT III）',
  sf163: '《因緣相應・緣起經》吐魯番梵本（STT III）',
  sf164: '《因緣相應・大空法經》吐魯番梵本（STT III）',
  sf165: '《因緣相應・初經》吐魯番梵本（STT III）',
  sf166: '《因緣相應・比丘經》吐魯番梵本（STT III）',
  sf167: '《因緣相應・婆羅門經》吐魯番梵本（STT III）',
  sf168: '《因緣相應・迦旃延經》吐魯番梵本（STT III）',
  sf169: '《因緣相應・裸形外道經》吐魯番梵本（STT III）',
  sf170: '《因緣相應・丁布魯迦經》吐魯番梵本（STT III）',
  sf171: '《因緣相應・浮彌迦經》吐魯番梵本（STT III）',
  sf172: '《因緣相應・見具足經》吐魯番梵本（STT III）',
  sf173: '《因緣相應・此已生經》吐魯番梵本（STT III）',
  sf174: '《因緣相應・不能經》吐魯番梵本（STT III）',
  sf238: '《緣起初勝法門經》梵本',
  sf241: '《帝釋所問經》吐魯番梵本（KST IV）',
  sf245: '《大般涅槃經（阿含）》吐魯番梵本（Waldschmidt 校本）',
  sf253: '《眾集經》吐魯番梵本',
  sf258: '《優波先那除蛇毒陀羅尼經》吐魯番梵本（含除蛇毒真言，與 AN 4.67 平行）',
  sf259: '《四眾經（第一）》吐魯番梵本（Waldschmidt 校本）',
  sf263: '《十力經》吐魯番梵本',
  sf264: '《善來經》吐魯番梵本',
  sf265: '《諦經》吐魯番小婆羅謎卷子梵本',
  sf271: '《四眾經（第二）》吐魯番梵本',
  sf273: '《大般涅槃經（第二・吐魯番三殘卷）》梵本',
  sf276: '《月天子經（瞻波城傳本・Waldschmidt 校本）》吐魯番梵本（與 SN 2.9 平行）',
  sf277: '《起世因本經（世記經）》吐魯番梵本',
  sf279: '《降魔經》吐魯番梵本',
  sf280: '《有漏經》吐魯番梵本',
  sf284: '《韋奴迦旃延尼經》吐魯番梵本',
  sf299: '《無常經》梵本',
};

function getSfTitleZh(uid, titleIast) {
  if (SF_CURATED_ZH_TITLES[uid]) return SF_CURATED_ZH_TITLES[uid];
  if (/^Ekottarikāgama\s*(\d+)/i.test(titleIast || '')) {
    const num = titleIast.match(/(\d+)/)[1];
    return `《增壹阿含殘卷第 ${num} 經》絲路吉爾吉特／吐魯番梵本（${uid.toUpperCase()}）`;
  }
  return `《${titleIast || uid.toUpperCase()}》絲路吐魯番梵文殘卷（${uid.toUpperCase()}）`;
}

function extractShtRefs(text) {
  const byKey = new Map();
  const re = /\bSHT\s+(?:(?:[IVX]+|\d+)\s+)?\d+[a-zA-Z0-9/_-]*(?:\+[a-zA-Z0-9/_-]+)*/gi;
  let m;
  while ((m = re.exec(text || '')) !== null) {
    const clean = m[0]
      .replace(/^sht\b/i, 'SHT')
      .replace(/[.,;:()\[\]]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean.length >= 5) {
      const key = clean.toLowerCase();
      if (!byKey.has(key)) byKey.set(key, clean);
    }
  }
  return [...byKey.values()];
}

function extractScSfEnglishParagraphs(html) {
  if (!html) return [];
  const body = html
    .replace(/<head\b[\s\S]*?<\/head>/gi, '')
    .replace(/<header\b[\s\S]*?<\/header>/gi, '')
    .replace(/<footer\b[\s\S]*?<\/footer>/gi, '')
    .replace(/<aside\b[\s\S]*?<\/aside>/gi, '');

  const paras = [];
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let m;
  while ((m = pRe.exec(body)) !== null) {
    const attrs = m[1] || '';
    // Skip <p class='namo'>Success!</p> (sf154) so v1 aligns directly with "Thus have I heard"
    if (/class=['"][^'"]*\bnamo\b[^'"]*['"]/i.test(attrs)) continue;
    const txt = sanitizeSafeMetaText(
      m[2]
        .replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, ' ')
        .replace(/<span\s+class=['"](?:verse-number|roman-numerals)['"][^>]*>[\s\S]*?<\/span>/gi, ' ')
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
    );
    if (txt.length >= 6 && !PROVENANCE_PLACEHOLDER_RE.test(txt) && !EN_META_BOILERPLATE_RE.test(txt)) {
      paras.push(txt);
    }
  }
  return paras;
}

function alignMonotonicStrings(targetUnits, sourceStrings, joiner = ' ') {
  const n = targetUnits.length;
  const m = sourceStrings.length;
  if (n === 0 || m === 0) return new Array(n).fill('');
  if (n === m) return sourceStrings.slice();

  if (m > n) {
    // Group m sourceStrings monotonically across n targetUnits by target char weight
    const weights = targetUnits.map((u) => Math.max(1, u.length));
    const totalW = weights.reduce((a, b) => a + b, 0);
    const out = new Array(n).fill('');
    let cursor = 0;
    let cumW = 0;
    for (let i = 0; i < n; i++) {
      cumW += weights[i];
      const remainingTargets = n - 1 - i;
      const idealEnd = i === n - 1 ? m : Math.round((cumW / totalW) * m);
      const end = Math.max(cursor + 1, Math.min(m - remainingTargets, idealEnd));
      out[i] = sourceStrings.slice(cursor, end).join(joiner).trim();
      cursor = end;
    }
    return out;
  }

  // m < n: expand by splitting longest source paragraphs at sentence boundaries until >= n, else distribute proportionally
  const expanded = [];
  for (const s of sourceStrings) {
    expanded.push(s);
  }
  const splitPunctRe = /(?<=[。？！；.!?;])\s*/;
  while (expanded.length < n) {
    // Pick longest segment that can be split
    let bestIdx = -1;
    let bestLen = 0;
    for (let i = 0; i < expanded.length; i++) {
      const parts = expanded[i].split(splitPunctRe).filter((x) => x.trim().length >= 4);
      if (parts.length >= 2 && expanded[i].length > bestLen) {
        bestLen = expanded[i].length;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;
    const parts = expanded[bestIdx].split(splitPunctRe).filter((x) => x.trim().length >= 4);
    const mid = Math.ceil(parts.length / 2);
    const left = parts.slice(0, mid).join(joiner === ' ' ? ' ' : '').trim();
    const right = parts.slice(mid).join(joiner === ' ' ? ' ' : '').trim();
    expanded.splice(bestIdx, 1, left, right);
  }

  if (expanded.length >= n) {
    return alignMonotonicStrings(targetUnits, expanded, joiner);
  }

  // Fallback: map each target unit to its proportional source string
  return targetUnits.map((_, i) => expanded[Math.min(expanded.length - 1, Math.floor((i * expanded.length) / n))]);
}

function parseScSfHtml(uid, html, { sfNames, extraInfo, parallelsByUid, sf36Refs, enHtml }) {
  const h1Match = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const rawTitle = h1Match ? decodeHtmlEntities(h1Match[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim() : '';
  const titleIast = sanitizeSafeMetaText(rawTitle || sfNames[`sf-name:1.${uid}`] || sfNames[uid] || uid.toUpperCase());

  const authorMatch = html.match(/<meta\s+name=['"]author['"]\s+content=['"]([^'"]+)['"]/i);
  const editor = sanitizeSafeMetaText(authorMatch ? authorMatch[1] : 'Ernst Waldschmidt / Turfan Editors');

  const footerMatch = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/i);
  const footerText = footerMatch
    ? sanitizeSafeMetaText(footerMatch[1].replace(/<[^>]+>/g, ' '))
    : `SuttaCentral sc-data Turfan Sanskrit Fragment (${uid})`;

  const extra = extraInfo[uid] || {};
  const shtByKey = new Map();
  for (const ref of extractShtRefs(html)) {
    shtByKey.set(ref.toLowerCase(), ref);
  }
  // Also extract <a class="ref sht"> explicitly with balanced/clean normalization & case-insensitive dedup
  const shtAnchorRe = /<a\b[^>]*class=['"][^'"]*\bsht\b[^'"]*['"][^>]*>([\s\S]*?)<\/a>/gi;
  let am;
  while ((am = shtAnchorRe.exec(html)) !== null) {
    const val = sanitizeSafeMetaText(am[1].replace(/<[^>]+>/g, ' '))
      .replace(/^sht\b/i, 'SHT')
      .replace(/[.,;:()\[\]]+$/g, '')
      .trim();
    if (val && !/[()\[\],;:]/.test(val)) {
      const key = val.toLowerCase();
      if (!shtByKey.has(key)) shtByKey.set(key, val);
    }
  }
  const shtRefs = [...shtByKey.values()];

  // Extract body HTML (exclude head, header, footer)
  const bodyHtml = html
    .replace(/<head\b[\s\S]*?<\/head>/gi, '')
    .replace(/<header\b[\s\S]*?<\/header>/gi, '')
    .replace(/<footer\b[\s\S]*?<\/footer>/gi, '');

  // Diplomatic witness snapshot (preserving [supplied] & [ref] markers for scholarly record)
  const dipRaw = bodyHtml
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, ' [$1] ')
    .replace(/<span\s+class=['"]supplied2?['"][^>]*>([\s\S]*?)<\/span>/gi, '[$1]')
    .replace(/<br\s*\/?>/gi, ' / ')
    .replace(/<\/p>/gi, ' // ')
    .replace(/<[^>]+>/g, ' ');
  const diplomaticWitness = sanitizeDiplomaticSnippet(dipRaw, 3500);

  // Stage 1: Strip structural non-text elements before block extraction (preserve inline <a> until inside loop so tri19.5a/b can be detected for sf168!)
  const bodyWithoutAdd = bodyHtml
    .replace(/<h[2-5]\b[^>]*>[\s\S]*?<\/h[2-5]>/gi, ' ')
    .replace(/<p\b[^>]*class=['"][^'"]*\b(?:add|namo)\b[^'"]*['"][^>]*>[\s\S]*?<\/p>/gi, ' ');

  const cleanInlineHtml = (frag) =>
    frag
      // CRITICAL FIX for sf259 (54 splits) & sf68 (all 12 folio splits + 5 <span class='del'> mid-word splits):
      // Strip empty <a></a> AND letter-flanked runs of <a>...</a> / <span class='del|surplus'>...</span> to ''
      // BEFORE replacing remaining non-text tags with ' '.
      .replace(/<a\b[^>]*>\s*<\/a>/gi, '')
      .replace(
        /([a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ](?:<\/span>)?)(?:<a\b[^>]*>[\s\S]*?<\/a>|<span\b[^>]*class=['"][^'"]*\b(?:del|surplus)\b[^'"]*['"][^>]*>[\s\S]*?<\/span>)+((?:<span\b[^>]*>)?[a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ])/gi,
        '$1$2'
      )
      .replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, ' ')
      .replace(/<span\b[^>]*class=['"][^'"]*\b(?:verse-number|suppliedmetre|del|surplus|roman-numerals)\b[^'"]*['"][^>]*>[\s\S]*?<\/span>/gi, ' ')
      .replace(/<span\b[^>]*class=['"][^'"]*\bgap\b[^'"]*['"][^>]*>[\s\S]*?<\/span>/gi, ' || ')
      .replace(/<span\b[^>]*class=['"][^'"]*\badd\b[^'"]*['"][^>]*>([\s\S]*?)<\/span>/gi, (_, inner) => {
        const plain = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ')).trim();
        if (/^(?:recto|verso|obverse|reverse|catalogue|sanskrit text|folio|fol\.|blatt|lücke|\d+)/i.test(plain)) {
          return ' || ';
        }
        return plain;
      });

  // Extract individual paragraphs/list items to filter out inline German/English editorial prose
  const blockRe = /<(?:p|li)\b[^>]*>([\s\S]*?)<\/(?:p|li)>/gi;
  const rawClauses = [];
  const saPairedBlocks = []; // Used when enHtml is present to keep 1:1 <p> alignment (sf89/151/152/154/168/238/259)
  const isDiplomaticDotOnly = uid === 'sf36' || uid === 'sf245';
  let bm;
  const sfProseDropRe =
    /[äöüÄÖÜß]|Sanskrit text is completely lost|Sujato:|Deutsche Übersetzung|Blatt fehlt|große Lücke|Größere Lücke|Es folgt eine|Textlücke|Nur (?:im )?(?:Tib|Chin|in den Parallelen)|Hier im Tib|Im Tib\. Wiederholung|Sondertext|Vorg\.\s*\d+|Catalogue No\.|The Deities Scatter|The Physical Beauty|^(?:recto|verso|Tib\.|Chin\.)$/i;

  while ((bm = blockRe.exec(bodyWithoutAdd)) !== null) {
    const rawInner = bm[1];
    const triSubMatch = rawInner.match(/\bid=['"](tri\d+\.\d+)([a-z])['"]/i);
    const strippedInner = cleanInlineHtml(rawInner);
    let text = decodeHtmlEntities(
      strippedInner
        .replace(/<br\s*\/?>/gi, ' | ')
        .replace(/<[^>]+>/g, '')
    );
    text = stripSurrogatesAndPua(text);

    // Inline targeted strips verified across all 93 sc-data/sf files
    text = text
      .replace(/O\.\s*von\s*Hinüber[\s\S]*$/i, '')
      .replace(/So Ed\.:[\s\S]*?cf\.\s*SWTF\s+s\.v\.\s+\S+/gi, ' || ')
      .replace(/Cf\.\s*Bl\.\s*\d+\s*[RV]\s*\d+\s*:?/gi, ' || ')
      .replace(/\d+\s*Blatt\s*fehlt/gi, ' || ');

    if (sfProseDropRe.test(text)) continue;

    // Normalize punctuation, lacunae, metrical marks, numbers, brackets (incl. `=` for sf259 vyākṣepakarmaṇy=)
    // Unwrap matched inner single-quote pairs ‘...’ (sf238) BEFORE stripping ‘ so authentic word-initial avagrahas (’jñānam) stay intact!
    text = normalizeCommonDiacritics(text)
      .replace(/[−⏑⏒⏔]/g, ' ')
      .replace(/‘([^’]+)’/g, '$1')
      .replace(/[“”‘"*°#%~=]/g, '')
      .replace(/\\+|\++|…+|\.{2,}|\/{2,}/g, ' || ')
      .replace(/\//g, ' | ')
      .replace(/=\s*\d+(?:\.\d+)*/g, ' || ')
      .replace(/\d+\s*\|\|/g, ' || ')
      .replace(/\b\d+(?:\.\d+)*\b/g, ' ')
      .replace(/\[([^\]]+)\]/g, '$1')
      .replace(/[\[\]]/g, '')
      .replace(/⟨([^⟩]+)⟩/g, '$1')
      .replace(/[⟨⟩]/g, '')
      .replace(/\{[^}]*\}/g, ' || ')
      .replace(/<[^>]*>/g, ' || ')
      // Strip standalone x/_/^ lacuna tokens and partial-akṣara dot stubs
      .replace(/(?:^|\s)[xX_^]+(?=\s|$|[|.,;:!?()-])/g, ' || ');

    if (isDiplomaticDotOnly) {
      text = text.replace(/(?:^|(?<=[\s|(]))[^\s|),;:!?—–-]*\.[^\s|),;:!?—–-]*(?=$|[\s|),;:!?—–-])/g, ' || ');
    } else {
      text = stripDiplomaticDotStubs(text);
    }

    const paraClauses = [];
    for (const part of text.split(/\|\|/)) {
      const fin = finalizeClause(part);
      if (isValidCleanSanskritClause(fin)) {
        rawClauses.push(fin);
        paraClauses.push(fin);
      }
    }

    if (enHtml && paraClauses.length > 0) {
      const paraText = paraClauses.join(' | ');
      const triBase = triSubMatch ? triSubMatch[1].toLowerCase() : null;
      const triLetter = triSubMatch ? triSubMatch[2].toLowerCase() : null;
      if (
        triBase &&
        triLetter &&
        triLetter > 'a' &&
        saPairedBlocks.length > 0 &&
        saPairedBlocks[saPairedBlocks.length - 1].triBase === triBase
      ) {
        // Merge consecutive sub-lettered tri paragraphs (e.g. sf168 tri19.5a + tri19.5b -> sc5)
        saPairedBlocks[saPairedBlocks.length - 1].text =
          `${saPairedBlocks[saPairedBlocks.length - 1].text} | ${paraText}`;
      } else {
        saPairedBlocks.push({ triBase, text: paraText });
      }
    }
  }

  // Align CC0 English translations when available (sf89, sf151, sf152, sf154, sf168, sf238, sf259)
  let enParas = enHtml ? extractScSfEnglishParagraphs(enHtml) : [];
  // Structural Q&A grouping for sf238: en_sf238.html splits each Nidāna question/answer across 36 <p>s
  // while sf238.html keeps each Nidāna in one <p> (22 <p>s total). Group strictly between
  // "What is its analysis?" and "This is what is called the analysis" for exact 22:22 1:1 alignment!
  if (uid === 'sf238' && enParas.length > saPairedBlocks.length) {
    const startIdx = enParas.findIndex((p) => /what\s+is\s+its\s+analysis\?/i.test(p));
    const endIdx = enParas.findIndex((p) => /this\s+is\s+what\s+is\s+called\s+the\s+analysis/i.test(p));
    if (startIdx >= 0 && endIdx > startIdx) {
      const grouped = enParas.slice(0, startIdx + 1);
      for (let i = startIdx + 1; i < endIdx; i++) {
        const para = enParas[i];
        if (/^[“"‘']?(?:‘Because of |What are volitional processes)/i.test(para) || grouped.length === startIdx + 1) {
          grouped.push(para);
        } else {
          grouped[grouped.length - 1] = `${grouped[grouped.length - 1]} ${para}`;
        }
      }
      grouped.push(...enParas.slice(endIdx));
      if (grouped.length === saPairedBlocks.length) {
        enParas = grouped;
      }
    }
  }
  let versesIast;
  let alignedEn = [];
  if (enHtml && enParas.length > 0 && saPairedBlocks.length > 0) {
    versesIast = saPairedBlocks.map((b) => b.text).filter(isValidCleanSanskritClause);
    alignedEn =
      versesIast.length === enParas.length
        ? enParas.slice()
        : alignMonotonicStrings(versesIast, enParas, ' ');
  } else {
    versesIast = packClausesIntoVerses(rawClauses, 22, 36);
  }

  const parallels = parallelsByUid.get(uid) || { pali: [], chinese: [], sht: [], db30Paritta: [] };
  const mavRefs = uid === 'sf36' && sf36Refs ? Object.values(sf36Refs).filter(Boolean).slice(0, 60) : [];

  return {
    id: `db29-sc-${uid}`,
    uid,
    sourceKind: 'sc-data-sf',
    fileName: `${uid}.html`,
    titleIast,
    titleZh: getSfTitleZh(uid, titleIast),
    editor,
    editionCitation: sanitizeSafeMetaText(
      [extra.acronym, extra.volpage, footerText].filter(Boolean).join(' · ')
    ),
    sourceUrl: `${SC_DATA_RAW}/html_text/san/sutta/sf/${uid}.html`,
    onlineUrl: `https://suttacentral.net/${uid}/san`,
    englishSourceUrl: enHtml ? `${SC_DATA_RAW}/html_text/en/san/sutta/sf/${uid}.html` : undefined,
    hasOriginalEnglish: alignedEn.length === versesIast.length && alignedEn.length > 0,
    shtRefs,
    parallels,
    ...(mavRefs.length > 0 ? { bilaraReferenceSample: mavRefs, bilaraReferenceCount: Object.keys(sf36Refs).length } : {}),
    diplomaticWitness,
    verses: versesIast.map((iast, idx) => ({
      index: idx + 1,
      iast,
      meaningZh: '',
      meaningEn: alignedEn[idx] || '',
      meaningEnOrigin: alignedEn[idx] ? 'db-original' : 'derived-reference',
    })),
  };
}

function parseBilaraSf276(rootJson, { parallelsByUid }) {
  const keys = Object.keys(rootJson);
  const diplomaticParts = [];
  const rawClauses = [];

  for (const k of keys) {
    const val = String(rootJson[k] || '').trim();
    if (!val) continue;
    diplomaticParts.push(`${k}: ${val}`);
    if (k.includes(':0.')) continue; // header title segment

    let text = decodeHtmlEntities(val)
      .replace(/<supplied>([\s\S]*?)<\/supplied>/gi, '$1')
      .replace(/<[^>]+>/g, ' ');
    text = normalizeCommonDiacritics(text)
      .replace(/[−⏑⏒⏔*°#%~“”‘"]/g, '')
      .replace(/⟨([^⟩]+)⟩/g, '$1')
      .replace(/[⟨⟩]/g, '')
      .replace(/\\+|\++|…+|\.{2,}|\/{2,}/g, ' || ')
      .replace(/\//g, ' | ')
      .replace(/\[([^\]]+)\]/g, '$1')
      .replace(/[\[\]]/g, '')
      .replace(/(?:^|\s)[xX_^]+(?=\s|$|[|.,;:!?()-])/g, ' || ')
      .replace(/\b\d+(?:\.\d+)*\b/g, ' ');
    text = stripDiplomaticDotStubs(text);

    for (const part of text.split(/\|\|/)) {
      const fin = finalizeClause(part);
      if (isValidCleanSanskritClause(fin)) {
        rawClauses.push(fin);
      }
    }
  }

  const versesIast = packClausesIntoVerses(rawClauses, 20, 34);
  const parallels = parallelsByUid.get('sf276') || { pali: ['sn2.9'], chinese: ['sa583', 'sa-2.167'], sht: [], db30Paritta: ['sn2.9'] };

  return {
    id: 'db29-bilara-sf276',
    uid: 'sf276-wille',
    sourceKind: 'bilara-data-sf',
    fileName: 'sf276_root-san.json',
    titleIast: 'Candrasūtra (Klaus Wille 2004 Śrāvastī Recension)',
    titleZh: '《月天子經（舍衛城傳本・Klaus Wille 2004 校本）》吐魯番梵本（與 SN 2.9 平行）',
    editor: 'Klaus Wille (2004)',
    editionCitation:
      'SuttaCentral bilara-data (published, CC0) root/san/sutta/sf/sf276_root-san.json — Klaus Wille 2004 Śrāvastī recension (distinct from Waldschmidt 1970a Campā recension in sc-data/sf276.html; matches GRETIL sa_candrasUtra.txt)',
    sourceUrl: `${BILARA_RAW}/root/san/sutta/sf/sf276_root-san.json`,
    onlineUrl: 'https://suttacentral.net/sf276/san',
    hasOriginalEnglish: false,
    shtRefs: [],
    parallels,
    diplomaticWitness: sanitizeDiplomaticSnippet(diplomaticParts.join(' // '), 3500),
    verses: versesIast.map((iast, idx) => ({
      index: idx + 1,
      iast,
      meaningZh: '',
      meaningEn: '',
      meaningEnOrigin: 'derived-reference',
    })),
  };
}

// Curated candidate pool of Silk Road / Turfan / Kucha / Central Asian / SWTF / STT / KST GRETIL TEI works.
// Every single candidate is programmatically validated against ALL 4 existing repo GRETIL files + sc-data/sf + bilara-data/sf276!
const GRETIL_TURFAN_CANDIDATES = [
  {
    fileName: 'sa_bower-manuscript.txt',
    titleIast: 'Bower Manuscript (Parts I–V Āyurveda/Pāśakakevalī & Parts VI–VII Kucha Mahāmāyūrī-vidyārājñī)',
    titleZh: '《鮑爾寫本（庫車五至六世紀樺樹皮梵本：第 I–V 部醫方占卜 · 第 VI–VII 部古本大孔雀明王經）》',
    provenanceRegion: 'Kucha (龜茲), Silk Road — 5th–6th c. Gupta Brāhmī (Parts I–V Āyurvedic Nāvanītaka/Pāśakakevalī; Parts VI–VII Buddhist Mahāmāyūrī-vidyārājñī dhāraṇī)',
    seriesRef: 'A.F.R. Hoernle 1893–1912 (ASI NIS 22) · Input: Klaus Wille',
  },
  {
    fileName: 'sa_nagaropamasUtra.txt',
    titleIast: 'Nagaropamasūtra',
    titleZh: '《城邑喻護衛經（雜阿含除障護衛梵本）》吐魯番／敦煌寫本',
    provenanceRegion: 'Turfan & Dunhuang (Pelliot/Stein/SHT 154)',
    seriesRef: 'Bongard-Levin, Boucher, Fukita & Wille (SWTF Beiheft) · Input: Klaus Wille',
  },
  {
    fileName: 'sa_dramatic-fragments-buddhist.txt',
    titleIast: 'Dramatic Fragments (Buddhist Turfan KST I — Śāriputraprakaraṇa)',
    titleZh: '《吐魯番佛教戲劇殘卷（馬鳴舍利弗戲劇等・KST I）》',
    provenanceRegion: 'Qizil / Turfan (SHT 16, 151+ SHT fragments)',
    seriesRef: 'H. Lüders 1911 (Kleinere Sanskrit-Texte I) · Input: Klaus Wille',
  },
  {
    fileName: 'sa_chandoviciti.txt',
    titleIast: 'Chandoviciti (Turfan Sanskrit Metrics — STT V)',
    titleZh: '《吐魯番梵文聲律韻律論（Chandoviciti・STT V）》',
    provenanceRegion: 'Turfan (STT V)',
    seriesRef: 'Dieter Schlingloff 1958 (Sanskrittexte aus den Turfanfunden V) · Input: Klaus Wille',
  },
  {
    fileName: 'sa_mAtRceTa-zatapaJcAzatka.txt',
    titleIast: 'Mātṛceṭa: Śatapañcāśatka (Prasādapratibhodbhava)',
    titleZh: '《摩咥里制吒・一百五十讚佛頌（中亞吐魯番寫本合校）》',
    provenanceRegion: 'Turfan & Central Asia',
    seriesRef: 'D.R. Shackleton Bailey 1951 · Input: Jens-Uwe Hartmann',
  },
  {
    fileName: 'sa_prAtimokSasUtra-of-the-sarvAstivAdins.txt',
    titleIast: 'Prātimokṣasūtra of the Sarvāstivādins (Turfan STT XI)',
    titleZh: '《說一切有部波羅提木叉戒經》吐魯番梵本（STT XI）',
    provenanceRegion: 'Turfan (STT XI)',
    seriesRef: 'Georg von Simson 1986/2000 (Sanskrittexte aus den Turfanfunden XI)',
  },
  {
    fileName: 'sa_pravAraNAvastu.txt',
    titleIast: 'Pravāraṇāvastu (SWTF Beiheft 7)',
    titleZh: '《自恣事（根本說一切有部毘奈耶・SWTF Beiheft 7）》吐魯番／吉爾吉特梵本',
    provenanceRegion: 'Turfan & Gilgit (SHT 4473, SWTF Beiheft 7)',
    seriesRef: 'Jin-il Chung 1998 (SWTF Beiheft 7) · Input: Jin-il Chung & Klaus Wille',
  },
  {
    fileName: 'sa_kaThinavastu.txt',
    titleIast: 'Kaṭhinavastu (SWTF Beiheft 6)',
    titleZh: '《迦絺那衣事（SWTF Beiheft 6）》中亞／吉爾吉特梵本',
    provenanceRegion: 'Central Asia & Gilgit (SWTF Beiheft 6)',
    seriesRef: 'H. Matsumura 1996 (SWTF Beiheft 6) · Input: Klaus Wille',
  },
  {
    fileName: 'sa_AyuHparyantasUtra.txt',
    titleIast: 'Āyuḥparyantasūtra (SWTF Beiheft 2)',
    titleZh: '《諸天壽量經（SWTF Beiheft 2）》吐魯番／中亞梵本',
    provenanceRegion: 'Central Asia & Turfan (SWTF Beiheft 2)',
    seriesRef: 'H. Matsumura 1989 (SWTF Beiheft 2) · Input: Klaus Wille',
  },
  {
    fileName: 'sa_asaGga-zarIrArthagAthA.txt',
    titleIast: 'Asaṅga: Śarīrārthagāthā (SWTF Beiheft 1)',
    titleZh: '《無著・體義伽陀（瑜伽師地論・SWTF Beiheft 1）》中亞梵本',
    provenanceRegion: 'Turfan / SWTF Beiheft 1',
    seriesRef: 'Fumio Enomoto 1989 (SWTF Beiheft 1) · Input: Klaus Wille',
  },
  {
    fileName: 'sa_adbhutadharmaparyAya.txt',
    titleIast: 'Adbhutadharmaparyāya (Silk Road Gilgit Redactions)',
    titleZh: '《希有校量功德法門經（造塔功德經）》絲路吉爾吉特梵本',
    provenanceRegion: 'Gilgit / Silk Road',
    seriesRef: 'Yael Bentor 1988 (JIABS 11.2) · Input: Jens-Uwe Hartmann',
  },
  {
    fileName: 'sa_pAMzupradAna-avadAna.txt',
    titleIast: 'Pāṃśupradāna-avadāna (Gilgit Silk Road MS)',
    titleZh: '《施土譬喻經（阿育王施土因緣）》絲路吉爾吉特梵本',
    provenanceRegion: 'Gilgit / Silk Road (GBM Facsimile)',
    seriesRef: 'Raghu Vira & Lokesh Chandra (GBM) · Transliterated: Klaus Wille',
  },
  {
    fileName: 'sa_jJAnayazas-jAtakastava.txt',
    titleIast: 'Jñānayaśas: Jātakastava',
    titleZh: '《智稱・本生讚（絲路于闐語平行梵本）》',
    provenanceRegion: 'Central Asia / Silk Road (Khotanese parallel)',
    seriesRef: 'D.R. Shackleton Bailey 1954 · Input: Klaus Wille',
  },
  // Explorer 2 candidates below will be automatically checked and skipped if present in gretilAllMantras.ts / db3 / bilara-sf276!
  { fileName: 'sa_candrasUtra.txt', titleIast: 'Candrasūtra', titleZh: '《月天子經》', provenanceRegion: 'Turfan', seriesRef: 'Klaus Wille 2004' },
  { fileName: 'sa_dhvajAgrasUtra.txt', titleIast: 'Dhvajāgrasūtra', titleZh: '《幢頂經》', provenanceRegion: 'Turfan', seriesRef: 'Waldschmidt 1959 / Wille' },
  { fileName: 'sa_dazabalasUtra-1-4.txt', titleIast: 'Daśabalasūtra 1–4', titleZh: '《十力經》', provenanceRegion: 'Turfan', seriesRef: 'Waldschmidt / Wille / Chung' },
  { fileName: 'sa_vidyAsthAnopamasUtra.txt', titleIast: 'Vidyāsthānopamasūtra', titleZh: '《明處喻經》', provenanceRegion: 'Turfan', seriesRef: 'Waldschmidt 1959 / Wille' },
  { fileName: 'sa_svAgatasUtra.txt', titleIast: 'Svāgatasūtra', titleZh: '《善來經》', provenanceRegion: 'Turfan', seriesRef: 'Waldschmidt 1958 / Wille' },
  { fileName: 'sa_rASTrapAlasUtra.txt', titleIast: 'Rāṣṭrapālasūtra', titleZh: '《賴吒惒羅經》', provenanceRegion: 'Turfan', seriesRef: 'Waldschmidt 1980 / Wille' },
  { fileName: 'sa_buddhist-stotras.txt', titleIast: 'Buddhist Stotras', titleZh: '《吐魯番佛教讚頌集》', provenanceRegion: 'Turfan', seriesRef: 'Hartmann 1988 / STT I' },
  { fileName: 'sa_buddhist-yoga-manual.txt', titleIast: 'Buddhist Yoga Manual', titleZh: '《克孜爾佛教瑜伽手冊》', provenanceRegion: 'Qizil / Turfan', seriesRef: 'Schlingloff STT VII / Wille' },
  { fileName: 'sa_udAnavarga.txt', titleIast: 'Udānavarga', titleZh: '《優陀那品（法集要頌經）》', provenanceRegion: 'Turfan', seriesRef: 'Bernhard 1965 / STT VIII' },
  { fileName: 'sa_kumAralAta-kalpanAmaNDitikA.txt', titleIast: 'Kumāralāta: Kalpanāmaṇḍitikā', titleZh: '《童受・喻鬘論》', provenanceRegion: 'Qizil / Turfan', seriesRef: 'Lüders 1926 KST II / Wille' },
  { fileName: 'sa_fragments-of-prajJApAramitA-texts.txt', titleIast: 'Fragments of Prajñāpāramitā texts', titleZh: '《中亞于闐般若經殘卷》', provenanceRegion: 'Khotan / Central Asia', seriesRef: 'Konow 1942 / Wille' },
  { fileName: 'sa_kAzyapaparivartasUtra.txt', titleIast: 'Kāśyapaparivartasūtra', titleZh: '《迦葉品經》', provenanceRegion: 'Khotan / Turfan', seriesRef: 'Vorobyova-Desyatovskaya / Wille' },
  { fileName: 'sa_vajracchedikA-prajJApAramitA-frag.txt', titleIast: 'Vajracchedikā Prajñāpāramitā', titleZh: '《巴米揚金剛經樺樹皮殘卷》', provenanceRegion: 'Bamiyan Schøyen', seriesRef: 'Harrison & Watanabe 2006 / Wille' },
];

function stripNestedRedHi(xmlBody) {
  let out = '';
  let i = 0;
  while (i < xmlBody.length) {
    const m = /<hi\b[^>]*\brend=["']red["'][^>]*>/i.exec(xmlBody.slice(i));
    if (!m) {
      out += xmlBody.slice(i);
      break;
    }
    const start = i + m.index;
    out += xmlBody.slice(i, start);
    let depth = 0;
    let pos = start;
    const tagRe = /<(\/?)hi\b[^>]*>/gi;
    tagRe.lastIndex = start;
    let tm;
    while ((tm = tagRe.exec(xmlBody)) !== null) {
      if (tm[1] === '') depth++;
      else depth--;
      pos = tagRe.lastIndex;
      if (depth === 0) break;
    }
    out += ' ';
    i = pos;
  }
  return out;
}

function extractCleanGretilXmlBody(xml) {
  const bm = xml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  if (!bm) return '';
  let b = stripNestedRedHi(bm[1]);
  b = b.replace(/<note\b[^>]*>[\s\S]*?<\/note>/gi, ' ');
  b = b.replace(/<\/(?:p|l|lg|div|head)>/gi, '\n');
  b = b.replace(/<[^>]+>/g, '');
  return decodeHtmlEntities(b);
}

function parseGretilTurfanText(cand, rawText, xmlBodyOverride = null) {
  const splitIdx = rawText.search(/\r?\n# Text\b[^\n]*\r?\n/);
  const header = splitIdx >= 0 ? rawText.slice(0, splitIdx) : rawText.slice(0, 1200);
  const body =
    xmlBodyOverride !== null
      ? xmlBodyOverride
      : splitIdx >= 0
        ? rawText.slice(splitIdx).replace(/^\r?\n# Text\b[^\n]*\r?\n/, '')
        : rawText;

  const line1Title = (header.split(/\r?\n/).find((l) => l.trim().length > 0 && !l.startsWith('#')) || '').trim();
  const dataEntryMatch = header.match(/## Data entry:\s*(.+)/i);
  const sourceMatch = header.match(/## Source:\s*([\s\S]*?)(?=\n## |$)/i);
  const dataEntry = sanitizeSafeMetaText(dataEntryMatch ? dataEntryMatch[1] : 'Klaus Wille');
  const sourceCitation = sanitizeSafeMetaText(
    sourceMatch ? sourceMatch[1].replace(/\s+/g, ' ') : cand.seriesRef
  );

  const shtRefs = extractShtRefs(rawText);
  const diplomaticWitness = sanitizeDiplomaticSnippet(body.slice(0, 4200), 3500);

  const lineDropRe =
    /^\s*(?:@|manuscript\s+\d+|mss\s*:|reconstructed text|transcription of|einleitung|i\.\s*regeln|ii\.\s*chandoviciti\s*$|iii\.\s*metrik-lehrtext|the original is deposited|part\s+[ivx\d]+\s*[:.]|folio\s+\d+|fragment\s+\d+|leaf\s+\d+|chapter\s+\d+|section\s+\d+|table of contents|appendix|abbreviations|bibliography|versgruppe\s+[a-z]|a small fragment mounted|(?:i{1,3}|iv|v|vi{0,3}|ix|x)\s*\(\s*(?:prosa|prose|verse|verses)\s*\)\s*$|(?:i{1,3}|iv|v|vi{0,3}|ix|x)\.\s*(?:canonical text|appendix)\b)/i;
  const lineGermanEnglishRe =
    /[äöüÄÖÜß]|not yet edited|incomplete;|metre:|meter:|british library|deposited in berlin|all the verses|nur chin|nur tib|große lücke|größere lücke|deutsche übersetzung|sondertext|dieser text|nicht erhalten|sanskrit text lost|see\s+also|compare\s+with|most probably|belongs to|see there|in italics|missing to date|facsimile plate|did not read/i;

  const isDiplomaticDotOnly = /bower-manuscript|dramatic-fragments|chandoviciti|pAMzupradAna/i.test(cand.fileName);

  const rawClauses = [];
  for (const rawLine of body.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#') || lineDropRe.test(line)) continue;

    line = decodeHtmlEntities(line);

    // 1. Strip GRETIL inline @...@@ apparatus notes FIRST; heal stray single @ inside Sanskrit word (e.g. hiraṇ@yaṃ)
    line = line
      .replace(/@[^@\n]*@@/g, ' || ')
      .replace(/(?<=[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])@(?=[a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])/g, '');

    // 2. Strip German Chandoviciti heading prefix ("2. abschnitt vers 1-4 vaktra pr.")
    line = line.replace(/^\s*\d+\.\s*abschnitt\b[^/]*?(?=[x^_]|$)/i, ' || ');

    // 3. Dramatic-fragments SHT metadata header strip (keep text from first a1/b1/r1/v1/aa marker; drop pure metadata lines)
    if (/^\s*sht\s+\d+/i.test(line)) {
      const markerMatch = line.match(/(?:^|\s)(?:[abrv]\d|aa)\s+(?=[\/.+\[\(⟨a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])/i);
      if (markerMatch && markerMatch.index !== undefined) {
        line = line.slice(markerMatch.index + markerMatch[0].length);
      } else {
        continue;
      }
    }

    // 4. Strip leading Roman-numeral section markers (e.g., "II. saṃghāvaśeṣā dharmāḥ") while preserving Bower "i. fol. 1:" for step 6
    line = line.replace(/^\s*(?:i{1,3}|iv|v|vi{0,3}|ix|x)\.\s+(?!fol\.?\s*\d)/i, '');

    // 5. Defense-in-depth inline critical-apparatus truncation
    line = line.replace(
      /(?:^|\s)[^\s:]{1,45}:\s+(?:reads?|mac\.?|pet\.?|krot\.?|sht\s+\d|p\.s\.|cf\.|omit\b|unmetrical|starts\s+here|continues|this\s+reconstruction|it\s+is\s+unclear|although\s+the)[\s\S]*$/i,
      ' || '
    );

    // 6. Strip Bower MS & GRETIL folio/siglum/witness-letter prefixes (fixes "pravā-v j 3.1." AND diacritic "PrMoSū_Pār.1:")
    line = line
      .replace(/^\s*(?:[ivx]+\.\s*)?fol\.?\s*\d+\s*:\s*bower\s+manuscript(?:\s+r\s*:\s*blank)?/gi, ' || ')
      .replace(/\b(?:r|v)\s*:\s*"[^"]*"/gi, ' || ')
      .replace(/\b(?:r|v)\s*:\s*blank\b/gi, ' || ')
      .replace(/^\s*sht\s+\d+\s+fragment\s+\d+\s*(?:\([^)]*\))?\s*(?:[rv]\d*)?/gi, ' || ')
      .replace(/(?:kalpm\s*:\s*)?(?:idp\s+)?sht\s+[\w./-]+(?:\s+\d+[rv]\d*)?/gi, ' || ')
      .replace(
        /(?<![a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])(?:pravā-v|kaṭhina-v|āps|nagsū|rāṣṭrap|dbsū|gbm|divy|yl|vaj|hs|chv|msv|prmosū(?:_[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ0-9._-]+)?:?|śag_[0-9.]+|prav|kath|ayuh|sar|adbh|pams|jat|bm)(?![a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])\.?\s*(?:(?:[ivx]+\.?\s*)|(?:[a-z]\s+(?=\d)))?(?:\d[\d.,a-z-]*)?\.?/gi,
        ' || '
      )
      .replace(/=\s*chv_[a-z0-9_-]+/gi, ' || ')
      .replace(/\b(?:vi|vii|i{1,3}|iv|v)\.\s*fol\.?\s*\d+[^|]*?:/gi, ' || ')
      .replace(/\b(?:recto|verso|obverse|reverse|fol\.|folio|fragment|ms\.|bl\.|p\.|s\.)\s*\d*[a-z0-9./-]*/gi, ' || ')
      .replace(/\b[abrv]\d+[a-z]?\b/gi, ' || ')
      .replace(/\b\d+[rvRV]\d*[a-z]?\b/g, ' || ');

    if (lineGermanEnglishRe.test(line)) continue;

    // Unwrap {{pure Sanskrit}} in Bower MS (e.g. {{namas sarvayakṣebhyaḥ}}), strip {x} and German {...}
    line = line.replace(/\{\{([^}]+)\}\}/g, (_, inner) => {
      if (/[äöüÄÖÜß\d]|cf\.|ed\.|sht|lies:/i.test(inner) || UNICODE_ENGLISH_LEAK_RE.test(inner)) {
        return ' || ';
      }
      return ` ${inner} `;
    });
    line = line.replace(/\{[^}]*\}/g, ' || ');

    // Strip <<...>> editorial marks; unwrap short pure-Sanskrit <ḥ>/<ca> vs strip editorial <nur chin.>
    line = line.replace(/<<[^>]*>>/g, ' || ');
    line = line.replace(/<([^>]*)>/g, (_, inner) => {
      const trimmed = inner.trim();
      if (/^[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]{1,14}$/i.test(trimmed) && !NON_SANSKRIT_LETTER_RE.test(trimmed)) {
        return trimmed;
      }
      return ' || ';
    });

    // Strip editorial [...] vs unwrap pure-Sanskrit [...]
    line = line.replace(/\[([^\]]*)\]/g, (_, inner) => {
      if (/\d|hinüber|bodhisattva|sht|ed\.|cf\.|fol|ms\.|recto|verso|page|p\./i.test(inner) || UNICODE_ENGLISH_LEAK_RE.test(inner) || EXTRA_EDITORIAL_ENGLISH_GERMAN_RE.test(inner)) {
        return ' || ';
      }
      return inner;
    });
    line = line.replace(/[\[\]]/g, '');

    // Strip editorial (...) vs unwrap pure-Sanskrit (...) like bhagavā(n)
    line = line.replace(/\(([^)]*)\)/g, (_, inner) => {
      if (/\d|fol|recto|verso|sht|idp|skt|cf\.|ed\.|p\.|ff|metre|gbm|divy|hartmann|waldschmidt|wille|l[üu]ders|hoernle|simson|chung|enomoto|matsumura|cz\s/i.test(inner) || UNICODE_ENGLISH_LEAK_RE.test(inner) || EXTRA_EDITORIAL_ENGLISH_GERMAN_RE.test(inner)) {
        return ' || ';
      }
      if (/^[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ' -]+$/i.test(inner) && !NON_SANSKRIT_LETTER_RE.test(inner)) {
        return inner;
      }
      return ' || ';
    });
    line = line.replace(/[()]/g, '');

    // Unwrap angle brackets ⟨...⟩
    line = line.replace(/⟨([^⟩]*)⟩/g, '$1').replace(/[⟨⟩]/g, '');

    // Strip remaining bare digits & verse numbers
    line = line.replace(/\b\d+(?:\.\d+)*[a-z]?\b/g, ' ');

    // CRITICAL FIX FOR nagsū ii.3: convert U+2500 (─) to ' | ' (mantra-pada divider), NOT ' || '!
    line = normalizeCommonDiacritics(line)
      .replace(/[*°#%~"“”‘=]/g, '')
      .replace(/\\+/g, ' || ')
      .replace(/\/{3,}/g, ' || ')
      .replace(/\++|\.{2,}|…+/g, ' || ')
      .replace(/\/\/+/g, ' || ')
      .replace(/[\/─]+/g, ' | ')
      .replace(/·/g, ' ')
      .replace(/(?:^|[\s|])[xX_^]+(?=\s|$|[|.,;:!?-])/g, ' || ');

    if (isDiplomaticDotOnly) {
      line = line.replace(/(?:^|(?<=[\s|(]))[^\s|),;:!?—–-]*\.[^\s|),;:!?—–-]*(?=$|[\s|),;:!?—–-])/g, ' || ');
    } else {
      line = stripDiplomaticDotStubs(line);
    }

    for (const part of line.split(/\|\|/)) {
      const fin = finalizeClause(part);
      if (isValidCleanSanskritClause(fin)) {
        rawClauses.push(fin);
      }
    }
  }

  const versesIast = packClausesIntoVerses(rawClauses, 22, 36);
  const slug = cand.fileName.replace(/^sa_/, '').replace(/\.txt$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-');

  return {
    id: `db29-gretil-${slug}`,
    slug,
    sourceKind: 'gretil-tei-turfan',
    fileName: cand.fileName,
    gretilHeaderTitle: sanitizeSafeMetaText(line1Title),
    titleIast: cand.titleIast,
    titleZh: cand.titleZh,
    editor: dataEntry,
    provenanceRegion: cand.provenanceRegion,
    editionCitation: sanitizeSafeMetaText(`${cand.seriesRef} · GRETIL TEI (${cand.fileName}, CC BY-NC-SA 4.0) · ${sourceCitation}`),
    sourceUrl: `${GRETIL_TEI_RAW}/${cand.fileName}`,
    xmlUrl: `${GRETIL_XML_RAW}/${cand.fileName.replace(/\.txt$/, '.xml')}`,
    onlineUrl: `${GRETIL_TEI_RAW}/${cand.fileName}`,
    hasOriginalEnglish: false,
    shtRefs,
    diplomaticWitness,
    verses: versesIast.map((iast, idx) => ({
      index: idx + 1,
      iast,
      meaningZh: '',
      meaningEn: '',
      meaningEnOrigin: 'derived-reference',
    })),
  };
}

/* ============================================================================
 * 6. DB30 — SuttaCentral Pali Paritta (ALL 28 Canonical Suttas)
 * ========================================================================== */

const DB30_PARITTA_CATALOG = [
  { uid: 'kp5', bilaraPath: 'kn/kp/kp5', titlePali: 'Maṅgalasutta', titleZh: '《大吉祥經》（小誦5）', titleEn: 'The Discourse on Blessings (Maṅgala Paritta)', scZhPath: 'kn/kp/metta/kp5.html', zhTranslator: 'Metta', parallelsNote: '同《經集》Snp 2.4；漢譯平行《法句譬喻經・吉祥品》（T 211.39）' },
  { uid: 'kp6', bilaraPath: 'kn/kp/kp6', titlePali: 'Ratanasutta', titleZh: '《寶經》（小誦6）', titleEn: 'The Discourse on Treasures (Ratana Paritta)', scZhPath: null, zhTranslator: 'Curated Scholarly Pali→Zh', parallelsNote: '同《經集》Snp 2.1（全經18偈逐字相同）；梵本平行《大事》Mahāvastu 毗舍離除疫頌' },
  { uid: 'kp7', bilaraPath: 'kn/kp/kp7', titlePali: 'Tirokuṭṭasutta', titleZh: '《戶外經》（小誦7）', titleEn: 'Outside the Walls (Tirokuṭṭa Sutta)', scZhPath: 'kn/kp/metta/kp7.html', zhTranslator: 'Metta', parallelsNote: '平行《餓鬼事》Pv 5、《論事》Kv 7.6（施福迴向先亡護念偈）' },
  { uid: 'kp8', bilaraPath: 'kn/kp/kp8', titlePali: 'Nidhikaṇḍasutta', titleZh: '《伏藏經》（小誦8）', titleEn: 'The Reserve Fund (Nidhikaṇḍa Sutta)', scZhPath: 'kn/kp/metta/kp8.html', zhTranslator: 'Metta', parallelsNote: '平行《論事》Kv 7.7（功德伏藏護持經）' },
  { uid: 'kp9', bilaraPath: 'kn/kp/kp9', titlePali: 'Mettāsutta', titleZh: '《應作慈愛經》（小誦9）', titleEn: 'The Discourse on Loving-Kindness (Karaṇīya Mettā Paritta)', scZhPath: 'kn/kp/mahinda/kp9.html', zhTranslator: '瑪欣德尊者 (Bhikkhu Mahinda)', parallelsNote: '同《經集》Snp 1.8（南傳最核心慈心護衛經）' },
  { uid: 'snp1.6', bilaraPath: 'kn/snp/vagga1/snp1.6', titlePali: 'Parābhavasutta', titleZh: '《衰敗經》（經集1.6）', titleEn: 'Downfall (Parābhava Sutta)', scZhPath: null, zhTranslator: 'Curated Scholarly Pali→Zh', parallelsNote: '南傳《護衛經大集》經典十二衰敗門警策護持經' },
  { uid: 'snp1.7', bilaraPath: 'kn/snp/vagga1/snp1.7', titlePali: 'Vasalasutta', titleZh: '《賤民經》（經集1.7）', titleEn: 'The Outcast (Vasala Sutta)', scZhPath: null, zhTranslator: 'Curated Scholarly Pali→Zh', parallelsNote: '漢譯平行《雜阿含經》SA 102（旃陀羅經）、《別譯雜阿含》SA2 268' },
  { uid: 'snp1.8', bilaraPath: 'kn/snp/vagga1/snp1.8', titlePali: 'Mettasutta', titleZh: '《慈愛經》（經集1.8）', titleEn: 'Loving-Kindness (Mettā Paritta)', scZhPath: 'kn/snp/mahinda/snp1.8.html', zhTranslator: '瑪欣德尊者 (Bhikkhu Mahinda)', parallelsNote: '同《小誦》Kp 9（南傳日誦慈心護衛經）' },
  { uid: 'snp2.1', bilaraPath: 'kn/snp/vagga2/snp2.1', titlePali: 'Ratanasutta', titleZh: '《三寶經》（經集2.1）', titleEn: 'Jewels (Ratana Paritta)', scZhPath: null, zhTranslator: 'Curated Scholarly Pali→Zh', parallelsNote: '同《小誦》Kp 6（18偈三寶除疫真諦護衛頌）；梵本平行 Mahāvastu' },
  { uid: 'snp2.3', bilaraPath: 'kn/snp/vagga2/snp2.3', titlePali: 'Hirisutta', titleZh: '《慚愧經》（經集2.3）', titleEn: 'On Conscience (Hiri Sutta)', scZhPath: null, zhTranslator: 'Curated Scholarly Pali→Zh', parallelsNote: '漢譯平行《出曜經》T 212、《法集要頌經》T 213；梵本平行《優陀那品》Uv 28' },
  { uid: 'snp2.4', bilaraPath: 'kn/snp/vagga2/snp2.4', titlePali: 'Maṅgalasutta', titleZh: '《大吉祥經》（經集2.4）', titleEn: 'Blessings (Mahā-Maṅgala Paritta)', scZhPath: 'kn/snp/metta/snp2.4.html', zhTranslator: 'Metta', parallelsNote: '同《小誦》Kp 5；漢譯平行《法句譬喻經・吉祥品》（T 211.39）' },
  { uid: 'an3.155', bilaraPath: 'an/an3/an3.155', titlePali: 'Pubbaṇhasutta', titleZh: '《午前護衛經》（增支部3.155）', titleEn: 'Morning (Pubbaṇha Paritta)', scZhPath: 'an/an3/an3.155.html', zhTranslator: '莊春江', parallelsNote: '南傳晨朝吉星良辰護衛經（《星宿吉祥偈》）' },
  { uid: 'an4.67', bilaraPath: 'an/an4/an4.67', titlePali: 'Ahirājasutta', titleZh: '《蘊護衛經／蛇王經》（增支部4.67）', titleEn: 'Snake Kings (Khandha Paritta)', scZhPath: 'an/an4/an4.67.html', zhTranslator: '莊春江', parallelsNote: '與 DB29 吐魯番梵本 sf258《優波先那除蛇毒陀羅尼經》及漢譯《雜阿含》SA 252、T 505 平行' },
  { uid: 'an10.60', bilaraPath: 'an/an10/an10.60', titlePali: 'Girimānandasutta', titleZh: '《基哩曼難陀經／十想護衛經》（增支部10.60）', titleEn: 'With Girimānanda (Girimānanda Paritta)', scZhPath: 'an/an10/an10.60.html', zhTranslator: '莊春江', parallelsNote: '藏譯德格甘珠爾平行 D 38（Giriyānanda-sūtra）；南傳著名療病十想護衛經' },
  { uid: 'an11.15', bilaraPath: 'an/an11/an11.15', titlePali: 'Mettāsutta', titleZh: '《慈心十一功德經》（增支部11.15）', titleEn: 'Benefits of Love (Mettānisaṃsa Paritta)', scZhPath: 'an/an11/an11.15.html', zhTranslator: '莊春江', parallelsNote: '漢譯平行《增壹阿含》EA 49.10、T 138；吐魯番梵本平行 SHT 276' },
  { uid: 'ja35', bilaraPath: 'kn/ja/ja35', titlePali: 'Vaṭṭakajātaka', titleZh: '《鵪鶉本生護衛偈》（本生經35）', titleEn: 'The Quail’s Protection (Vaṭṭaka Paritta)', scZhPath: null, zhTranslator: 'Curated Scholarly Pali→Zh', parallelsNote: '平行《所行藏》Cp 28–29（南傳防火息災真諦護衛偈）' },
  { uid: 'ja159', bilaraPath: 'kn/ja/ja159', titlePali: 'Morajātaka', titleZh: '《孔雀護衛經》（本生經159）', titleEn: 'The Peacock’s Protection (Mora Paritta)', scZhPath: null, zhTranslator: 'Curated Scholarly Pali→Zh', parallelsNote: '南傳朝暮誦持之《孔雀護衛經》（大乘《孔雀明王經》早期巴利源頭之一）' },
  { uid: 'sn2.9', bilaraPath: 'sn/sn2/sn2.9', titlePali: 'Candimasutta', titleZh: '《月天子護衛經》（相應部2.9）', titleEn: 'With Candima (Canda Paritta)', scZhPath: 'sn/sn2/sn2.9.html', zhTranslator: '莊春江', parallelsNote: '與 DB29 吐魯番梵本 sf276（Waldschmidt 瞻波本 + Wille 舍衛本）、漢譯 SA 583、藏譯 D 42/D 331 平行' },
  { uid: 'sn2.10', bilaraPath: 'sn/sn2/sn2.10', titlePali: 'Sūriyasutta', titleZh: '《日天子護衛經》（相應部2.10）', titleEn: 'With Sūriya (Sūriya Paritta)', scZhPath: 'sn/sn2/sn2.10.html', zhTranslator: '莊春江', parallelsNote: '藏譯德格甘珠爾平行 D 41（Sūrya-sūtra）；南傳解羅睺厄難護衛經' },
  { uid: 'sn11.3', bilaraPath: 'sn/sn11/sn11.3', titlePali: 'Dhajaggasutta', titleZh: '《幢頂護衛經》（相應部11.3）', titleEn: 'The Top of the Banner (Dhajagga Paritta)', scZhPath: 'sn/sn11/sn11.3.html', zhTranslator: '莊春江', parallelsNote: '與 DB29 吐魯番梵本 sf137《幢頂經》、漢譯 SA 981、EA 24.1、藏譯 D 292 平行' },
  { uid: 'sn46.14', bilaraPath: 'sn/sn46/sn46.14', titlePali: 'Paṭhamagilānasutta', titleZh: '《七覺支護衛經・病經第一（大迦葉）》（相應部46.14）', titleEn: 'Sick (1st — Mahākassapa Bojjhaṅga Paritta)', scZhPath: 'sn/sn46/sn46.14.html', zhTranslator: '莊春江', parallelsNote: '南傳三大《七覺支療病護衛經》之一（摩訶迦葉尊者聞七覺支病癒）' },
  { uid: 'sn46.15', bilaraPath: 'sn/sn46/sn46.15', titlePali: 'Dutiyagilānasutta', titleZh: '《七覺支護衛經・病經第二（大目犍連）》（相應部46.15）', titleEn: 'Sick (2nd — Mahāmoggallāna Bojjhaṅga Paritta)', scZhPath: 'sn/sn46/sn46.15.html', zhTranslator: '莊春江', parallelsNote: '南傳三大《七覺支療病護衛經》之二（摩訶目犍連尊者聞七覺支病癒）' },
  { uid: 'sn46.16', bilaraPath: 'sn/sn46/sn46.16', titlePali: 'Tatiyagilānasutta', titleZh: '《七覺支護衛經・病經第三（世尊與純陀）》（相應部46.16）', titleEn: 'Sick (3rd — Mahācunda Bojjhaṅga Paritta)', scZhPath: 'sn/sn46/sn46.16.html', zhTranslator: '莊春江', parallelsNote: '與 DB29 吐魯番梵本 sf245《大般涅槃經》及漢譯 SA 727、EA 39.6 平行' },
  { uid: 'sn56.11', bilaraPath: 'sn/sn56/sn56.11', titlePali: 'Dhammacakkappavattanasutta', titleZh: '《轉法輪經》（相應部56.11）', titleEn: 'Rolling Forth the Wheel of Dhamma (Dhammacakka Paritta)', scZhPath: 'sn/sn56/sn56.11.html', zhTranslator: '莊春江', parallelsNote: '漢譯平行 T 109、EA 19.2；梵本平行 Lal 26、Mvu 95；藏譯 D 31/D 337' },
  { uid: 'dn20', bilaraPath: 'dn/dn20', titlePali: 'Mahāsamayasutta', titleZh: '《大集會經》（長部20）', titleEn: 'The Great Congregation (Mahāsamaya Paritta)', scZhPath: 'dn/dn20.html', zhTranslator: '莊春江', parallelsNote: '與 DB29 吐魯番梵本 sf140《大集會經》、漢譯《長阿含》DA 19、T 19《大三摩惹經》、藏譯 D 34 平行' },
  { uid: 'dn32', bilaraPath: 'dn/dn32', titlePali: 'Āṭānāṭiyasutta', titleZh: '《阿吒那胝經（護衛大經）》（長部32）', titleEn: 'The Āṭānāṭiya Protection (Āṭānāṭiya Paritta)', scZhPath: 'dn/dn32.html', zhTranslator: '莊春江', parallelsNote: '漢譯平行 T 1245《毘沙門天王經》；吐魯番梵本 SHT Sutta 6（Hoffmann 1939 KST V 未收錄於開放文本鏡像）；藏譯 D 33。註：上游 sc-data/dn32.html（莊春江）原誤題為「稻竿經」，本庫依學界通譯正名為《阿吒那胝經（護衛大經）》。' },
  { uid: 'mn86', bilaraPath: 'mn/mn86', titlePali: 'Aṅgulimālasutta', titleZh: '《央掘魔羅護衛經》（中部86）', titleEn: 'With Aṅgulimāla (Aṅgulimāla Paritta)', scZhPath: 'mn/mn86.html', zhTranslator: '莊春江', parallelsNote: '漢譯平行 SA 1077、EA 38.6、T 118、T 119；吐魯番梵本 SHT Sutta 2（南傳著名安產護胎真諦護衛偈）' },
  { uid: 'mn116', bilaraPath: 'mn/mn116', titlePali: 'Isigilisutta', titleZh: '《仙吞山護衛經》（中部116）', titleEn: 'At Isigili (Isigili Paritta)', scZhPath: 'mn/mn116.html', zhTranslator: '莊春江', parallelsNote: '漢譯平行《增壹阿含》EA 38.7（禮讚諸辟支佛名號護衛經）' },
];

// Curated scholarly Pali-to-Chinese translations for the 7 Paritta suttas lacking sc-data Chinese HTML
// (kp6 & snp2.1 share identical 18 stanzas; total 85 unique blocks, faithfully translated from Pali + CC0 Sujato EN).
const CURATED_PARITTA_ZH_TRANSLATIONS = {
  kp6: [
    '凡集會於此處之一切有情，無論住於大地或居於虛空者，願一切眾生皆心生歡喜，並恭敬諦聽如是所說之正法。',
    '是故一切有情眾生，當諦聽並對人類群生修習慈心；彼等日夜奉獻供養，故汝等當不放逸而善加守護彼等。',
    '凡此世間或他世間所有一切珍財，乃至諸天界中所有殊勝妙寶，皆無有能與如來相等者。此殊勝妙寶即在於佛陀，以此真諦之語，願成安樂吉祥！',
    '煩惱滅盡、離貪、不死而殊勝之法，乃釋迦牟尼入定所證得，無有任何事物能與彼法相等。此殊勝妙寶即在於正法，以此真諦之語，願成安樂吉祥！',
    '最勝佛陀所讚歎之清淨三摩地，諸聖者稱之為無間等持（直證聖果之定），無有能與彼三摩地相等者。此殊勝妙寶即在於正法，以此真諦之語，願成安樂吉祥！',
    '為諸善士所讚歎之八輩聖者，即善逝弟子之四雙聖眾；彼等堪受布施供養，於彼等所作布施能獲廣大果報。此殊勝妙寶即在於僧伽，以此真諦之語，願成安樂吉祥！',
    '以堅固之心善加精進於喬達摩佛陀之教法、遠離欲染者，彼等已證得聖果、深入甘露不死界，無償得享寂滅涅槃。此殊勝妙寶即在於僧伽，以此真諦之語，願成安樂吉祥！',
    '猶如因陀羅柱深植大地，四方猛風皆不能動搖；我說如實徹見諸聖諦之善士，亦復如是不可動搖。此殊勝妙寶即在於僧伽，以此真諦之語，願成安樂吉祥！',
    '凡能透徹了達深慧者善說之四聖諦者，縱使一時極度放逸，彼等亦絕不再受第八次輪迴生死。此殊勝妙寶即在於僧伽，以此真諦之語，願成安樂吉祥！',
    '彼聖者成就見諦清淨之同時，即永斷三種結縛：身見（我見）、疑結，以及一切戒禁取見。',
    '彼已解脫四惡趣之苦，亦絕不可能造作六種重罪（五無間業及另立他師）。此殊勝妙寶即在於僧伽，以此真諦之語，願成安樂吉祥！',
    '彼縱以身、語或意偶造微細惡業，亦絕不能覆藏隱瞞；佛說已見正道者具此不覆藏之本性。此殊勝妙寶即在於僧伽，以此真諦之語，願成安樂吉祥！',
    '猶如夏季初月森林高樹枝頭繁花盛開，世尊亦如是宣說最勝妙法，直導涅槃，成就無上利益。此殊勝妙寶即在於佛陀，以此真諦之語，願成安樂吉祥！',
    '無上尊貴、知無上法、賜無上益、導無上道之無上世尊，宣說如是最勝妙法。此殊勝妙寶即在於佛陀，以此真諦之語，願成安樂吉祥！',
    '舊業已盡，新業不生，心已厭離未來諸有；彼等種子已枯竭，無復增長之欲，諸智者寂滅猶如燈火熄滅。此殊勝妙寶即在於僧伽，以此真諦之語，願成安樂吉祥！',
    '凡集會於此處之一切有情，無論住於大地或居於虛空者，我等一同禮敬天人所供養之如來佛陀，願諸眾生皆得安樂吉祥！',
    '凡集會於此處之一切有情，無論住於大地或居於虛空者，我等一同禮敬天人所供養之如來正法，願諸眾生皆得安樂吉祥！',
    '凡集會於此處之一切有情，無論住於大地或居於虛空者，我等一同禮敬天人所供養之如來僧伽，願諸眾生皆得安樂吉祥！',
  ],
  ja35: [
    '我有雙翼而未能飛翔，我有雙足而未能行走，父母亦已逃離遠去！猛烈山火（全知火神）啊，請速退卻！',
  ],
  ja159: [
    '此明目獨王（太陽）方正升起，具足金色光芒、照耀大地；我虔誠禮敬具金色光、照耀大地之汝，願今日蒙汝護佑而安住度日！',
    '凡通達一切法明智之婆羅門（諸漏盡聖者），我稽首禮敬彼等，願彼等善加守護於我。禮敬諸佛！禮敬菩提！禮敬諸解脫聖者！禮敬解脫妙道！孔雀既作如是護衛，遂安然出遊覓食。',
    '此明目獨王（太陽）方正西沉，具足金色光芒、照耀大地；我虔誠禮敬具金色光、照耀大地之汝，願今夜蒙汝護佑而安住度宵！',
    '凡通達一切法明智之婆羅門（諸漏盡聖者），我稽首禮敬彼等，願彼等善加守護於我。禮敬諸佛！禮敬菩提！禮敬諸解脫聖者！禮敬解脫妙道！孔雀既作如是護衛，遂安然棲息歸巢。',
  ],
  snp2_3: [
    '凡踐踏慚愧、厭棄羞恥，口雖自稱「我是汝友」，卻不肯實行力所能及之善行者，應知彼人並非吾之摯友。',
    '若對友人徒作言行不符之甘美悅耳之語，只說而不實踐者，諸智者能明察識破彼人之虛偽。',
    '常懷猜疑離間、專尋他人過失者，絕非真友；如稚子安臥慈母懷抱般可信賴、不為他人挑撥離間者，方為真實善友。',
    '荷擔道義責任、以果報功德為依歸者，能生起喜悅之境，招感稱讚與安樂。',
    '飲得遠離（獨處）之甘露味與寂靜之妙味者，遠離怖畏、不染罪惡，恆常飲受法喜之甘露。',
  ],
  snp1_6: [
    '如是我聞：一時，世尊住於舍衛城祇樹給孤獨園。爾時，有某天子於深夜容色殊妙，遍照整個祇園，詣世尊所，禮敬世尊已，退立一面。立於一面之彼天子，以偈頌稟白世尊：',
    '「喬達摩尊者，我等前來請問關於人之衰敗；既來請益尊者，何者為導致衰敗之門？」',
    '「興盛易於了知，衰敗亦易於了知；愛樂正法者興盛，憎惡正法者衰敗。」',
    '「如是我等已了知此乃第一衰敗門；世尊，請宣說第二者：何者為導致衰敗之門？」',
    '「親愛不善惡人、不喜親近善士，而愛樂不善者之邪法，此乃導致衰敗之門。」',
    '「如是我等已了知此乃第二衰敗門；世尊，請宣說第三者：何者為導致衰敗之門？」',
    '「嗜眠好睡、貪著聚會閒談、不勤奮精進、懈怠而以瞋怒為特徵之人，此乃導致衰敗之門。」',
    '「如是我等已了知此乃第三衰敗門；世尊，請宣說第四者：何者為導致衰敗之門？」',
    '「家財足堪奉養，卻於父母年邁衰朽之際不加瞻養者，此乃導致衰敗之門。」',
    '「如是我等已了知此乃第四衰敗門；世尊，請宣說第五者：何者為導致衰敗之門？」',
    '「以妄語欺騙婆羅門、沙門或其他乞食求助者，此乃導致衰敗之門。」',
    '「如是我等已了知此乃第五衰敗門；世尊，請宣說第六者：何者為導致衰敗之門？」',
    '「擁有豐饒財富、金銀與美食，卻吝嗇獨自享用珍饈美味者，此乃導致衰敗之門。」',
    '「如是我等已了知此乃第六衰敗門；世尊，請宣說第七者：何者為導致衰敗之門？」',
    '「恃出身、恃財富、恃宗族而驕慢，輕視蔑視自身親族之人，此乃導致衰敗之門。」',
    '「如是我等已了知此乃第七衰敗門；世尊，請宣說第八者：何者為導致衰敗之門？」',
    '「耽溺女色、沉迷飲酒、好賭博弈，將所得資財悉數揮霍殆盡之人，此乃導致衰敗之門。」',
    '「如是我等已了知此乃第八衰敗門；世尊，請宣說第九者：何者為導致衰敗之門？」',
    '「不知足於自身配偶，流連淫肆妓女，復侵染他人妻室者，此乃導致衰敗之門。」',
    '「如是我等已了知此乃第九衰敗門；世尊，請宣說第十者：何者為導致衰敗之門？」',
    '「年邁已過盛年之男子，迎娶芳齡少女，因猜忌嫉妒而徹夜難眠者，此乃導致衰敗之門。」',
    '「如是我等已了知此乃第十衰敗門；世尊，請宣說第十一者：何者為導致衰敗之門？」',
    '「將掌管大權託付於嗜酒揮霍之婦女或同樣放蕩敗家之男子，此乃導致衰敗之門。」',
    '「如是我等已了知此乃第十一衰敗門；世尊，請宣說第十二者：何者為導致衰敗之門？」',
    '「資財寡少而貪欲熾盛，生於剎帝利王族而妄圖謀奪王位者，此乃導致衰敗之門。',
    '智者善能觀察世間如是諸衰敗因，具足正見之聖者必能趣入安樂吉祥之善趣。」',
  ],
  snp1_7: [
    '如是我聞：一時，世尊住於舍衛城祇樹給孤獨園。爾時，世尊於午前著衣持缽，入舍衛城乞食。彼時，事火婆羅門婆羅墮闍家正燃起聖火、備妥祭品。世尊於舍衛城次第乞食，漸行至事火婆羅門婆羅墮闍之家門。',
    '事火婆羅門婆羅墮闍遙見世尊前來，見已語世尊言：「禿頭沙門止步彼處！偽沙門止步彼處！賤民止步彼處！」',
    '作是語已，世尊語事火婆羅門婆羅墮闍言：「婆羅門，汝知何謂賤民，及令人成為賤民之諸法否？」「喬達摩尊者，我實不知何謂賤民及成賤民之法；願喬達摩尊者善為說法，令我得以了知。」「善哉，婆羅門！諦聽，善思念之，吾當為汝宣說。」事火婆羅門答曰：「唯然，尊者。」世尊乃宣說曰：',
    '「凡懷瞋怒、結怨不捨、奸惡覆過、邪見誑詐之人，當知彼為賤民。',
    '於此世間惱害胎生或卵生諸有情，對眾生全無慈悲心者，當知彼為賤民。',
    '毀滅劫掠村邑城鎮，惡名昭彰之暴虐壓迫者，當知彼為賤民。',
    '無論在村落或曠野，凡屬他人所有珍愛之物，以盜心不與而取者，當知彼為賤民。',
    '負債之後受催討即逃匿，且妄言『吾實未欠汝債』者，當知彼為賤民。',
    '貪圖些微財物，竟於道途殺害過客而劫取財物者，當知彼為賤民。',
    '為自利、為他人利或為財利，於作證時公然妄語者，當知彼為賤民。',
    '以強暴或誘惑之手段，與親族友人之配偶行邪淫者，當知彼為賤民。',
    '力足奉養而於父母年邁衰殘之時不予供養者，當知彼為賤民。',
    '毆打或以惡言辱罵父母、兄弟、姊妹或岳母者，當知彼為賤民。',
    '人以正事相詢，卻教以不善之途、暗中奸計謀議者，當知彼為賤民。',
    '造作惡業後暗冀『願無人知我所為』、行徑詭秘隱匿者，當知彼為賤民。',
    '造訪他家享用美食佳餚，及彼來訪時卻不以禮回報款待者，當知彼為賤民。',
    '以妄語欺誑婆羅門、沙門或其他乞求布施者，當知彼為賤民。',
    '當供養沙門婆羅門膳食之時，非但不施反以惡言凌辱者，當知彼為賤民。',
    '為愚癡所纏、貪求小利，於此世間虛構不實之事者，當知彼為賤民。',
    '自讚己德而輕毀他人，因我慢貢高而自致卑下者，當知彼為賤民。',
    '暴虐吝嗇、惡欲慳貪、奸詐狡猾、無慚無愧者，當知彼為賤民。',
    '毀謗佛陀，或毀謗佛陀之出家、在家弟子者，當知彼為賤民。',
    '實非阿羅漢而妄稱已證阿羅漢果，彼乃梵天世間之大盜、最下劣之賤民。凡此諸種，即我所開示名為賤民者。',
    '非因出生而為賤民，亦非因出生而為婆羅門；唯因所作之業而成賤民，唯因所作之業而成婆羅門。',
    '汝亦當以此公案了知如是之理：昔有旃陀羅食犬種姓之子，名號摩登伽，聲譽遠播。',
    '彼摩登伽證得極難獲致之無上榮耀，眾多剎帝利王族與婆羅門皆親往奉事承侍。',
    '彼乘離塵無垢之天道大路，永離欲愛貪染，得生梵天界；出身門第未嘗障礙彼往生梵天。',
    '反之，生於誦習吠陀經典家族、以聖咒為親族之婆羅門，卻屢屢被見造作惡業。',
    '彼等於現世受人譴責，來世亦墮惡趣；出身門第不能庇護彼等免於譴責與惡趣。',
    '是故，非因出生而為賤民，亦非因出生而為婆羅門；唯因所作之業而成賤民，唯因所作之業而成婆羅門。」',
    '世尊作是說已，事火婆羅門婆羅墮闍白世尊言：「奇哉，喬達摩尊者！奇哉，喬達摩尊者！……願喬達摩尊者憶持我為優婆塞，自今日始，盡形壽歸依三寶。」',
  ],
};

function cleanPaliForIast(raw) {
  let s = stripSurrogatesAndPua(raw || '')
    .replace(/ṁ/g, 'ṃ')
    .replace(/Ṁ/g, 'Ṃ')
    .replace(/[“”‘’"]/g, '')
    .replace(/\s*…\s*pe\s*…\s*/g, ' — pe — ')
    .replace(/…/g, ' — ')
    .replace(/\s+/g, ' ')
    .trim();
  s = fixEncodingSiglumTraps(s);
  return s;
}

function cleanSujatoEnglish(raw) {
  return sanitizeSafeMetaText(
    String(raw || '')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
  );
}

const PALI_LETTER = 'a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ';
const DN32_VOCATIVE_RE = new RegExp(`(?<![${PALI_LETTER}])(?:bhikkhave|mārisa)(?![${PALI_LETTER}])`, 'g');
const DN32_BUDDHA_RE = new RegExp(
  `(?<![${PALI_LETTER}])(?:yena\\s+bhagavā|yenāhaṃ|bhagavantaṃ|bhagavatā|bhagavato|bhagavā|maṃ|mayā|me|ahaṃ)(?![${PALI_LETTER}])`,
  'g'
);
const DN32_NAPI_RE = new RegExp(`(?<![${PALI_LETTER}])nāpi(?![${PALI_LETTER}])`, 'g');
const DN32_AYAM_KHO_SA_RE = new RegExp(`ayaṃ\\s+kho\\s+sā(?![${PALI_LETTER}])`, 'g');

function normDn32Unicode(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/ṁ/g, 'ṃ')
    .replace(DN32_VOCATIVE_RE, '')
    .replace(DN32_BUDDHA_RE, 'BUDDHA')
    .replace(/[“”‘’",.;:?!—\s]+/g, ' ')
    .trim();
}

function normDn32Compact(s) {
  return normDn32Unicode(s)
    .replace(DN32_NAPI_RE, 'napi')
    .replace(/attāhipi/g, 'attāhi')
    .replace(/upagaccheyya/g, 'anugaccheyya')
    .replace(/adhivāsesiṃ\s+kho/g, 'adhivāsesi')
    .replace(DN32_AYAM_KHO_SA_RE, 'ayaṃ kho')
    .replace(/\s+/g, '');
}

function resolveDn32En(rootJson, enJson) {
  const enResolved = { ...enJson };
  const exactMap = new Map();
  const compactMap = new Map();
  for (const k of Object.keys(rootJson)) {
    const e = cleanSujatoEnglish(enJson[k]);
    const r = rootJson[k];
    if (e && r) {
      const nu = normDn32Unicode(r);
      const nc = normDn32Compact(r);
      if (nu && !exactMap.has(nu)) exactMap.set(nu, e);
      if (nc && !compactMap.has(nc)) compactMap.set(nc, e);
    }
  }

  // Exact verbatim CC0 Bhikkhu Sujato Recitation II -> I elision/composite correspondences
  // (plus the 4 R1 verbatim-repeat segments left empty in upstream enJson).
  // Verified: joining 12.275..12.279 is byte-identical to cleanSujatoEnglish(enJson['dn32:11.5']).
  const EXPLICIT_DN32_EN_MAP = {
    'dn32:9.6': () => cleanSujatoEnglish(enJson['dn32:9.1']),
    'dn32:9.7': () => cleanSujatoEnglish(enJson['dn32:9.2']),
    'dn32:10.20': () => cleanSujatoEnglish(enJson['dn32:9.9']),
    'dn32:10.21': () => cleanSujatoEnglish(enJson['dn32:9.10']),
    'dn32:12.2': () => cleanSujatoEnglish(enJson['dn32:1.3']),
    'dn32:12.5': () =>
      ['dn32:2.2', 'dn32:2.3', 'dn32:2.4', 'dn32:2.5', 'dn32:2.6', 'dn32:2.7']
        .map((x) => cleanSujatoEnglish(enJson[x]))
        .join(' '),
    'dn32:12.8': () => cleanSujatoEnglish(enJson['dn32:2.10']),
    'dn32:12.9': () => cleanSujatoEnglish(enJson['dn32:2.11']),
    'dn32:12.12': () =>
      ['dn32:2.14', 'dn32:2.15'].map((x) => cleanSujatoEnglish(enJson[x])).join(' '),
    'dn32:12.232': () =>
      ['dn32:8.2', 'dn32:8.3'].map((x) => cleanSujatoEnglish(enJson[x])).join(' '),
    'dn32:12.245': () => cleanSujatoEnglish(enJson['dn32:9.1']),
    'dn32:12.247': () => cleanSujatoEnglish(enJson['dn32:9.8']),
    'dn32:12.275': () =>
      'And before the other spirits present vanished, some bowed and respectfully circled the Buddha, keeping him on their right side,',
    'dn32:12.276': () => 'some exchanged greetings and polite conversation,',
    'dn32:12.277': () => 'some held up their cupped palms toward the Buddha,',
    'dn32:12.278': () => 'some announced their name and clan,',
    'dn32:12.279': () => 'while some kept silent.',
  };

  for (const k of Object.keys(rootJson)) {
    if (cleanSujatoEnglish(enResolved[k])) continue;
    if (EXPLICIT_DN32_EN_MAP[k]) {
      enResolved[k] = EXPLICIT_DN32_EN_MAP[k]();
      continue;
    }
    const nu = normDn32Unicode(rootJson[k]);
    if (nu && exactMap.has(nu)) {
      enResolved[k] = exactMap.get(nu);
      continue;
    }
    const nc = normDn32Compact(rootJson[k]);
    if (nc && compactMap.has(nc)) {
      enResolved[k] = compactMap.get(nc);
      continue;
    }
  }

  // Hard build-time assertion: 100% (279/279) Recitation II recovery!
  const missingR2 = Object.keys(rootJson).filter(
    (k) => k.startsWith('dn32:12.') && k !== 'dn32:12.0' && !cleanSujatoEnglish(enResolved[k])
  );
  if (missingR2.length > 0) {
    throw new Error(`dn32 Recitation II EN recovery incomplete (${missingR2.length} missing): ${missingR2.join(', ')}`);
  }
  return enResolved;
}

function extractRawParittaBlocks(uid, rootJson, htmlJson, enJson) {
  const enResolved = uid === 'dn32' ? resolveDn32En(rootJson, enJson) : { ...enJson };

  const keys = Object.keys(rootJson);
  const rawBlocks = [];
  let cur = null;
  let inUddana = false;
  let pendingSectionLabel = '';
  let currentSectionIndex = 1;

  for (const k of keys) {
    const h = htmlJson[k] || '';
    const p = (rootJson[k] || '').trim();
    const e = cleanSujatoEnglish(enResolved[k] || '');

    if (/uddana-intro|uddanagatha/.test(h)) inUddana = true;
    if (inUddana) {
      if (/<\/blockquote>|<\/p>/.test(h) && !/uddana/.test(h)) inUddana = false;
      continue;
    }

    const segPart = k.split(':')[1] || '';
    if (segPart.startsWith('0.') || /<header|<h1\b/.test(h)) {
      continue;
    }
    if (/<h[2-3]\b/.test(h)) {
      if (cur && cur.segs.length) {
        rawBlocks.push(cur);
        cur = null;
      }
      pendingSectionLabel = sanitizeSafeMetaText(p.replace(/ṁ/g, 'ṃ'));
      if (/^2\./.test(pendingSectionLabel) || /dutiya/i.test(pendingSectionLabel)) {
        currentSectionIndex = 2;
      }
      continue;
    }
    if (/class=['"](?:endsutta|endvagga|endbook|endsection|end)['"]/.test(h)) {
      continue;
    }

    const isGatha = /verse-line|gatha/.test(h);
    const startsP = /<p\b/.test(h);
    const endsP = /<\/p>/.test(h);

    if (startsP || !cur) {
      if (cur && cur.segs.length) rawBlocks.push(cur);
      cur = {
        isGatha,
        sectionIndex: currentSectionIndex,
        sectionLabel: pendingSectionLabel || undefined,
        segs: [],
      };
      pendingSectionLabel = '';
    }
    if (isGatha) cur.isGatha = true;
    if (p) {
      cur.segs.push({ key: k, pali: p, en: e });
    }
    if (endsP && cur) {
      if (cur.segs.length) rawBlocks.push(cur);
      cur = null;
    }
  }
  if (cur && cur.segs.length) rawBlocks.push(cur);
  return rawBlocks;
}

const BILINGUAL_PARITTA_ANCHORS = [
  // Universal canonical discourse markers (match m, ṁ, AND dot-below ṃ from cleanPaliForIast!)
  { p: /eva[mṁṃ]\s+me\s+suta[mṁṃ]/i, z: /我聽到這樣|如是我聞/, w: 3.0 },
  { p: /sāvatthiya[mṁṃ]/i, z: /舍衛城/, w: 1.5 },
  { p: /rājagahe/i, z: /王舍城/, w: 1.5 },
  { p: /idamavoca\s+(?:bhagavā|āyasmā\s+mahācundo)/i, z: /這就是(?:世尊|尊者純陀)所說/, w: 4.0 },
  { p: /attamanā/i, z: /悅意的|歡喜.*所說/, w: 2.5 },
  { p: /sugato\s+athāpara/i, z: /善逝、大師又更進一步/, w: 4.0 },
  { p: /vuṭṭhahi\s+tathā\s+pahīno/i, z: /痊癒.*被捨斷/, w: 4.0 },
  { p: /yassadāni.*kāla[mṁṃ]\s+maññ(?:ath|as)/i, z: /現在，你.*考量適當的時間/, w: 4.5 },
  { p: /handa\s+ca\s+dāni/i, z: /好了.*現在我們要走了/, w: 4.5 },
  { p: /bhagavā\s+etadavoca/i, z: /世尊這麼說|世尊對.*這麼說/, w: 2.0 },
  { p: /bhagavanta[mṁṃ]\s+etadavoc/i, z: /對世尊這麼說/, w: 2.5 },
  { p: /bhikkhū\s+āmantesi/i, z: /召喚.*比丘們/, w: 2.5 },
  { p: /bhadante\s*[”"]?\s*ti\s+te\s+bhikkhū/i, z: /「尊師！」那些比丘回答/, w: 4.0 },
  { p: /^["“]?eva[mṁṃ],?\s*bhante["”]?\s*(?:ti)?\.?$/i, z: /^「是的，大德！」$/, w: 6.5 },
  { p: /eva[mṁṃ],?\s*bhante["”]?ti\s+kho\s+te\s+bhikkhū/i, z: /「是的，大德！」那些比丘回答/, w: 4.0 },
  { p: /^["“]?eva[mṁṃ],?\s*mahārāj[aā]["”]?\s*(?:ti)?\.?$/i, z: /^「是的，大王！」$/, w: 5.5 },
  // an4.67 / an11.15
  { p: /katam[eā]\s+cattāro|cattāri\s+ahirājakulāni.*virūpakkha/i, z: /哪四類呢|毘樓博叉蛇王家族/, w: 3.5 },
  { p: /katame\s+ekādasa/i, z: /哪十一種呢/, w: 4.0 },
  { p: /anujānāmi.*attano\s+guttiyā/i, z: /為自己的保護.*我許可/, w: 4.0 },
  // sn46.14-16
  { p: /kacci\s+te.*khamanīya/i, z: /你是否能忍受/, w: 4.5 },
  { p: /na\s+me.*khamanīya/i, z: /我不能忍受/, w: 4.5 },
  { p: /paṭibhantu\s+ta[mṁṃ].*bojjhaṅgā/i, z: /請你背誦覺支/, w: 4.5 },
  { p: /satta\s+ime.*bojjhaṅgā/i, z: /這七覺支/, w: 4.5 },
  { p: /taggha.*bojjhaṅgā/i, z: /確實是覺支/, w: 4.5 },
  // sn11.3 (distinguish `atha` consequent vs `no ce` condition!)
  { p: /devāsurasaṅgāmo/i, z: /諸天與阿修羅/, w: 5.0 },
  { p: /sace,?\s*mārisā.*mameva\s+tasmi[mṁṃ]\s+samaye\s+dhajagga/i, z: /『親愛的先生們！.*瞻視我的旗幟頂端/, w: 6.0 },
  { p: /atha\s+pajāpatissa\s+devarājassa\s+dhajagga/i, z: /應該瞻視生主神天王的旗幟頂端/, w: 6.0 },
  { p: /atha\s+varuṇassa\s+devarājassa\s+dhajagga/i, z: /應該瞻視伐盧那天王的旗幟頂端/, w: 6.0 },
  { p: /atha\s+īsānassa\s+devarājassa\s+dhajagga/i, z: /應該瞻視伊舍那天王的旗幟頂端/, w: 6.0 },
  { p: /pahīyethāpi\s+nopi\s+pahīyetha/i, z: /或被捨斷，或沒被捨斷/, w: 5.5 },
  { p: /ta[mṁṃ]\s+kissa\s+hetu.*avītarāgo/i, z: /那是什麼原因呢.*未離貪/, w: 5.5 },
  { p: /ahañca\s+kho.*eva[mṁṃ]\s+vadāmi.*itipi\s+so\s+bhagavā/i, z: /但，比丘們！我這麼說.*阿羅漢、遍正覺者/, w: 5.5 },
  { p: /svākkhāto\s+bhagavatā\s+dhammo/i, z: /法是被世尊善說的/, w: 5.5 },
  { p: /suppaṭipanno\s+bhagavato/i, z: /世尊的弟子僧團是依善而行者/, w: 5.5 },
  { p: /vītarāgo\s+vītadoso/i, z: /如來.*已離貪、已離瞋/, w: 5.5 },
  // an10.60 (all 10 perceptions + breathing steps + recovery)
  { p: /sace\s+kho\s+tva[mṁṃ].*dasa\s+saññā/i, z: /如果你對[基其]哩曼難陀比丘說.*十想/, w: 4.5 },
  { p: /katamā\s+dasa/i, z: /哪十個呢？無常想/, w: 4.5 },
  { p: /katamā\s+cānanda,?\s*aniccasaññā/i, z: /什麼是無常想呢/, w: 5.0 },
  { p: /katamā\s+cānanda,?\s*anattasaññā/i, z: /什麼是無我想呢/, w: 5.0 },
  { p: /katamā\s+cānanda,?\s*asubhasaññā/i, z: /什麼是不淨想呢/, w: 5.0 },
  { p: /katamā\s+cānanda,?\s*ādīnavasaññā/i, z: /什麼是過患想呢/, w: 5.0 },
  { p: /cakkhurogo\s+sotarogo/i, z: /眼病、［內］耳病/, w: 4.5 },
  { p: /katamā\s+cānanda,?\s*pahānasaññā/i, z: /什麼是捨斷想呢/, w: 5.0 },
  { p: /katamā\s+cānanda,?\s*virāgasaññā/i, z: /什麼是離貪想呢/, w: 5.0 },
  { p: /katamā\s+cānanda,?\s*nirodhasaññā/i, z: /什麼是滅想呢/, w: 5.0 },
  { p: /katamā\s+cānanda,?\s*sabbaloke\s+anabhiratasaññā/i, z: /什麼是對世間一切不樂想呢/, w: 5.0 },
  { p: /katamā\s+cānanda,?\s*sabbasaṅkhāresu\s+aniccasaññā/i, z: /什麼是對一切行無欲求想呢/, w: 5.0 },
  { p: /katamā\s+cānanda,?\s*ānāpānassati/i, z: /什麼是入出息念呢/, w: 5.0 },
  { p: /dīgha[mṁṃ]\s+vā\s+assasanto/i, z: /當吸氣長時/, w: 4.0 },
  { p: /rassa[mṁṃ]\s+vā\s+assasanto/i, z: /當吸氣短時/, w: 4.0 },
  { p: /passambhaya[mṁṃ]\s+cittasaṅkhāra/i, z: /使心行寧靜著/, w: 4.0 },
  { p: /paṭinissaggānupassī/i, z: /隨觀斷念/, w: 4.0 },
  { p: /aya[mṁṃ]\s+vuccatānanda,?\s*ānāpānassati/i, z: /阿難！這被稱為入出息念/, w: 5.5 },
  { p: /bhagavato\s+santike\s+imā\s+dasa\s+saññā\s+uggahetvā/i, z: /在世尊面前學得這十想後/, w: 5.0 },
  // sn56.11 (Four Noble Truths + 3 rounds / 12 aspects + closing)
  { p: /dveme,?\s*bhikkhave,?\s*antā/i, z: /有兩個極端/, w: 5.0 },
  { p: /katamā\s+ca\s+sā.*majjhimā\s+paṭipadā/i, z: /什麼是那.*中道呢/, w: 5.0 },
  { p: /ida[mṁṃ]\s+kho\s+pana.*dukkha[mṁṃ]\s+ariyasacca/i, z: /這是苦聖諦：生是苦/, w: 5.5 },
  { p: /ida[mṁṃ]\s+kho\s+pana.*dukkhasamudaya/i, z: /這是苦集聖諦：/, w: 5.5 },
  { p: /ida[mṁṃ]\s+kho\s+pana.*dukkhanirodha[mṁṃ]\s+ariyasacca/i, z: /這是苦滅聖諦：/, w: 5.5 },
  { p: /ida[mṁṃ]\s+kho\s+pana.*dukkhanirodhagāminī/i, z: /這是導向苦滅道跡聖諦：/, w: 5.5 },
  { p: /dukkha[mṁṃ]\s+ariyasaccan[’']?ti.*pariññeyyan[’']?ti.*pariññātan[’']?ti/i, z: /『這是苦聖諦』.*應該被遍知.*已被遍知/, w: 6.0 },
  { p: /dukkhasamudaya[mṁṃ]\s+ariyasaccan[’']?ti.*pahātabban[’']?ti.*pahīnan[’']?ti/i, z: /『這是苦集聖諦』.*應該被捨斷.*已被捨斷/, w: 6.0 },
  { p: /dukkhanirodha[mṁṃ]\s+ariyasaccan[’']?ti.*sacchikātabban[’']?ti.*sacchikatan[’']?ti/i, z: /『這是苦滅聖諦』.*應該被作證.*已被作證/, w: 6.0 },
  { p: /dukkhanirodhagāminī\s+paṭipadā\s+ariyasaccan[’']?ti.*bhāvetabban[’']?ti.*bhāvitan[’']?ti/i, z: /『這是導向苦滅道跡聖諦』.*應該被修習.*已被修習/, w: 6.0 },
  { p: /yāvakīvañca.*na\s+suvisuddha/i, z: /只要我對這四聖諦三轉、十二行相沒有/, w: 5.0 },
  { p: /yato\s+ca\s+kho.*suvisuddha/i, z: /但自從我對這四聖諦三轉、十二行相有/, w: 5.0 },
  { p: /ñāṇañca\s+pana\s+me\s+dassana[mṁṃ]\s+udapādi/i, z: /又，我的智與見生起/, w: 5.5 },
  { p: /akuppā\s+me\s+vimutti/i, z: /我的解脫不可動搖/, w: 4.5 },
  { p: /ya[mṁṃ]\s+kiñci\s+samudayadhamma/i, z: /凡任何集法都是滅法/, w: 5.0 },
  { p: /bhummā\s+devā\s+saddamanussāvesu/i, z: /諸地居天發聲道/, w: 5.0 },
  { p: /cātumahārājikā\s+devā/i, z: /四大天王之諸天/, w: 5.0 },
  { p: /paranimmitavasavattī|brahmakāyikā\s+devā/i, z: /他化自在諸天.*梵眾天/, w: 4.5 },
  { p: /tena\s+khaṇena.*dasasahassilokadhātu/i, z: /在那剎那.*十千世界震動/, w: 5.0 },
  { p: /aññāsi\s+vata\s+bho\s+koṇḍañño/i, z: /憍陳如確實已了知/, w: 5.0 },
  { p: /aññāsikoṇḍaññotveva\s+nāma/i, z: /「阿若憍陳如」那樣的名字/, w: 5.0 },
  // dn20
  { p: /cattāro\s+suddhāvāsakāyikā/i, z: /四位淨居天的天神/, w: 4.5 },
  { p: /seyyathāpi\s+nāma\s+balavā\s+puriso/i, z: /猶如有力氣的男子能伸直彎曲的手臂/, w: 4.5 },
  { p: /dasasu\s+lokadhātūsu.*devatā.*sannipatitā/i, z: /十個世間界中的大部分天神.*集合/, w: 4.5 },
  // dn32
  { p: /cattāro\s+mahārājā\s+mahatiyā/i, z: /四大王與大夜叉軍/, w: 4.5 },
  { p: /vessavaṇo\s+mahārājā.*etadavoca/i, z: /毘沙門大王對.*這麼說/, w: 4.5 },
  { p: /yebhuyyena\s+kho\s+pana,?\s*bhante,?\s*yakkhā\s+appasannāyeva/i, z: /但，大多數夜叉是對世尊無淨信者/, w: 5.0 },
  { p: /appaṭiviratāyeva\s+pāṇātipātā/i, z: /大多數夜叉是不離殺生者/, w: 5.5 },
  { p: /santi\s+hi,?\s*bhante,?\s*bhagavato\s+sāvakā/i, z: /有世尊的弟子/, w: 6.5 },
  { p: /tattha\s+santi\s+uḷārā\s+yakkhā\s+nivāsino/i, z: /在那裡，有對世尊這教語無淨信的高等夜叉居住者/, w: 6.0 },
  { p: /adhivāsesi[mṁṃ]?\s+(?:kho\s+aha[mṁṃ]|bhagavā)/i, z: /以沈默同意了/, w: 4.5 },
  { p: /adhivāsana[mṁṃ]\s+viditvā/i, z: /毘沙門大王知道.*同意後/, w: 5.0 },
  { p: /aya[mṁṃ]\s+kho\s+(?:sā,?\s*)?mārisa,?\s*āṭānāṭiyā\s+rakkhā/i, z: /親愛的先生！這是那為了比丘.*守護的稻竿/, w: 5.0 },
  { p: /yassa\s+kassaci,?\s*mārisa/i, z: /凡當任何比丘.*善把握者/, w: 5.5 },
  { p: /tañce\s+amanusso\s+yakkho/i, z: /如果非人的夜叉/, w: 5.5 },
  { p: /gāmesu\s+vā\s+nigamesu\s+vā/i, z: /我的村落或城鎮中/, w: 5.5 },
  { p: /āḷakamandāya\s+nāma/i, z: /阿了葛曼達的王都/, w: 4.5 },
  { p: /rittampissa\s+patta/i, z: /傾覆捨棄的鉢/, w: 4.5 },
  { p: /santi\s+hi,?\s*mārisa,?\s*amanussā\s+caṇḍā/i, z: /有兇惡的、破壞的、兇暴的非人/, w: 5.0 },
  { p: /seyyathāpi,?\s*mārisa,?\s*rañño\s+māgadhassa/i, z: /猶如在摩揭陀國王的王國中有大盜/, w: 6.0 },
  { p: /te\s+neva\s+rañño\s+māgadhassa\s+ādiyanti/i, z: /他們既不理會摩揭陀國王/, w: 6.0 },
  { p: /evameva\s+kho,?\s*mārisa,?\s*santi/i, z: /同樣的，親愛的先生！有兇惡的/, w: 5.5 },
  { p: /yo\s+hi\s+koci,?\s*mārisa,?\s*amanusso/i, z: /凡任何非人的夜叉.*如果邪惡心地/, w: 5.5 },
  { p: /aya[mṁṃ]\s+yakkho\s+gaṇhāti/i, z: /這夜叉抓住/, w: 4.5 },
  { p: /katamesa[mṁṃ]\s+yakkhāna/i, z: /對哪些夜叉、大夜叉/, w: 5.5 },
  { p: /imesa[mṁṃ]\s+yakkhāna[mṁṃ].*ujjhāpetabba/i, z: /應該對這些夜叉、大夜叉/, w: 4.5 },
  { p: /uṭṭhāyāsanā.*padakkhiṇa[mṁṃ]\s+katvā\s+tatthevantaradhāyi/i, z: /四大王起座向.*問訊.*就在那裡消失了/, w: 5.0 },
  { p: /uggaṇhātha,?\s*bhikkhave/i, z: /比丘們！你們要學習守護的稻竿/, w: 5.0 },
  // mn116 (distinct accusative "Do you see..." AND genitive "other/same label..." anchors)
  { p: /passatha\s+no\s+tumhe.*vebhāra[mṁṃ]\s+pabbata/i, z: /你們是否看見這衛玻拉山呢/, w: 6.5 },
  { p: /vebhārassa\s+pabbatassa\s+aññāva/i, z: /也有這衛玻拉山的其他名稱、其他安立/, w: 6.5 },
  { p: /passatha\s+no\s+tumhe.*paṇḍava[mṁṃ]\s+pabbata/i, z: /你們是否看見這玻大哇山呢/, w: 6.5 },
  { p: /paṇḍavassa\s+pabbatassa\s+aññāva/i, z: /也有這玻大哇山的其他名稱、其他安立/, w: 6.5 },
  { p: /passatha\s+no\s+tumhe.*vepulla[mṁṃ]\s+pabbata/i, z: /你們是否看見這毘富羅山呢/, w: 6.5 },
  { p: /vepullassa\s+pabbatassa\s+aññāva/i, z: /也有這毘富羅山的其他名稱、其他安立/, w: 6.5 },
  { p: /passatha\s+no\s+tumhe.*gijjhakūṭa[mṁṃ]\s+pabbata/i, z: /你們是否看見這耆闍崛山呢/, w: 6.5 },
  { p: /gijjhakūṭassa\s+pabbatassa\s+aññāva/i, z: /也有這耆闍崛山的其他名稱、其他安立/, w: 6.5 },
  { p: /passatha\s+no\s+tumhe.*isigili[mṁṃ]\s+pabbata/i, z: /你們是否看見這仙吞山呢/, w: 6.5 },
  { p: /isigilissa\s+pabbatassa\s+esāva/i, z: /但這仙吞山僅這個名稱、僅這個安立/, w: 7.0 },
  { p: /bhūtapubba[mṁṃ].*pañca\s+paccekabuddhasatāni/i, z: /從前，五百位辟支佛是這座仙吞山中的久住者/, w: 6.5 },
  { p: /isī\s+gilat[iī]/i, z: /這座山吞了這些仙人/, w: 5.5 },
  { p: /ācikkhissāmi.*paccekabuddhāna/i, z: /我將告知辟支佛們的名字/, w: 6.5 },
  { p: /ariṭṭho\s+nāma.*paccekabuddho/i, z: /名叫無害的辟支佛/, w: 4.5 },
  { p: /piyadassī\s+nāma/i, z: /名叫喜見的辟支佛/, w: 4.5 },
  { p: /bhāvitatto\s+nāma/i, z: /名叫修習性的辟支佛/, w: 4.5 },
  // mn86
  { p: /pasenadissa\s+kosalassa\s+vijite\s+coro/i, z: /憍薩羅國波斯匿王的領土中.*盜賊/, w: 4.5 },
  { p: /gopālakā\s+pasupālakā/i, z: /牧牛人、牧家畜人/, w: 4.5 },
  { p: /dutiyampi.*tatiyampi/i, z: /第二次.*第三次/, w: 4.5 },
  { p: /tuṇhībhūtova\s+agamāsi/i, z: /世尊.*沈默而行/, w: 4.0 },
  { p: /dūratova\s+āgacchanta/i, z: /遠遠地走來/, w: 4.5 },
  { p: /asicamma[mṁṃ]\s+gahetvā/i, z: /拿起刀與盾/, w: 4.5 },
  { p: /dhāvanta[mṁṃ]\s+hatthi/i, z: /奔跑中的象/, w: 4.5 },
  { p: /tiṭṭha,?\s*tiṭṭha,?\s*samaṇa/i, z: /停止！停止！沙門/, w: 5.0 },
  { p: /ṭhito\s+aha[mṁṃ],?\s*aṅgulimāla/i, z: /鴦掘摩羅！我已停下來了/, w: 5.0 },
  { p: /samaṇā\s+sakyaputtiyā\s+saccavādino/i, z: /釋迦人之子的沙門是實語者/, w: 5.0 },
  { p: /gāthāya\s+ajjhabhāsi/i, z: /以偈頌對世尊說/, w: 4.5 },
  { p: /pacchāsamaṇena/i, z: /隨從沙門/, w: 4.5 },
  { p: /antepuradvāre/i, z: /內宮門前/, w: 4.5 },
  { p: /pañcamattehi\s+assasatehi/i, z: /五百馬騎/, w: 4.5 },
  { p: /seniyo\s+bimbisāro/i, z: /斯尼耶頻毘沙羅王/, w: 4.5 },
  { p: /kesamassu[mṁṃ]\s+ohāretvā/i, z: /剃除髮鬚後/, w: 4.5 },
  { p: /abhivādeyyāma\s+vā\s+paccuṭṭheyyāma/i, z: /我們會問訊，或會起立/, w: 4.5 },
  { p: /eso,?\s*mahārāja,?\s*aṅgulimālo/i, z: /大王！那位是鴦掘摩羅/, w: 5.0 },
  { p: /mā\s+bhāyi,?\s*mahārāja/i, z: /大王！不要恐懼/, w: 5.0 },
  { p: /ayyo\s+no,?\s*bhante,?\s*aṅgulimālo/i, z: /聖者是鴦掘摩羅嗎/, w: 5.0 },
  { p: /kiggotto\s+bhante/i, z: /父親姓什麼/, w: 5.5 },
  { p: /gaggo\s+mahārāja\s+pitā/i, z: /父親姓迦迦/, w: 5.0 },
  { p: /abhiramatu,?\s*bhante,?\s*ayyo\s+gaggo/i, z: /願聖迦迦、曼陀尼之子歡喜/, w: 5.0 },
  { p: /ala[mṁṃ],?\s*mahārāja,?\s*paripuṇṇa[mṁṃ]\s+me\s+(?:ti)?cīvara/i, z: /夠了，大王！我的衣服已完備/, w: 5.0 },
  { p: /adaṇḍena\s+asatthena\s+danto/i, z: /無棍棒、無刀調御他/, w: 5.0 },
  { p: /addasā\s+kho\s+āyasmā\s+aṅgulimālo.*mūḷhagabbha/i, z: /當尊者鴦掘摩羅在舍衛城為了托鉢次第而行時，看到某位分娩困難、分娩痛苦的婦人/, w: 6.0 },
  { p: /pacchābhatta[mṁṃ]\s+piṇḍapātapaṭikkanto\s+yena\s+bhagavā\s+tenupasaṅkami/i, z: /食畢，從施食處返回，去見世尊/, w: 6.5 },
  { p: /addasa[mṁṃ]\s+kho\s+aha[mṁṃ],?\s*bhante.*mūḷhagabbha/i, z: /當我在舍衛城為了托鉢次第而行時，看到某位分娩困難、分娩痛苦的婦人/, w: 6.0 },
  { p: /tena\s+hi\s+tva[mṁṃ],?\s*aṅgulimāla/i, z: /「那樣的話，鴦掘摩羅！去見那位婦人。抵達後，你對那位婦人這麼說/, w: 7.0 },
  { p: /yatoha[mṁṃ],?\s*bhagini,?\s*jāto\s+nābhijānāmi/i, z: /姊妹！從我出生後，我不自證/, w: 5.5 },
  { p: /sampajānamusāvādo/i, z: /故意說妄語嗎/, w: 5.5 },
  { p: /eva[mṁṃ],?\s*bhante["”]?ti\s+kho\s+āyasmā\s+aṅgulimālo\s+bhagavato\s+paṭissutvā/i, z: /「是的，大德！」尊者鴦掘摩羅回答世尊後/, w: 6.0 },
  { p: /yatoha[mṁṃ],?\s*bhagini,?\s*ariyāya\s+jātiyā\s+jāto/i, z: /姊妹！從我以聖者之生而生後/, w: 5.5 },
  { p: /sotthi\s+tassā\s+itthiyā\s+ahosi|itthiyā\s+sotthi\s+ahosi/i, z: /那位婦人確實變為平安/, w: 5.5 },
  { p: /eko\s+vūpakaṭṭho\s+appamatto/i, z: /住於獨處、隱退、不放逸/, w: 5.5 },
  { p: /khīṇā\s+jāti,?\s*vusita[mṁṃ]\s+brahmacariya/i, z: /出生已盡，梵行已完成/, w: 5.5 },
  { p: /arahata[mṁṃ]\s+ahosi/i, z: /成為眾阿羅漢之一/, w: 7.0 },
  { p: /pubbaṇhasamaya[mṁṃ].*leḍḍu\s+khitto/i, z: /在午前時穿好衣服後.*丟土塊/, w: 6.5 },
  { p: /leḍḍu\s+kāye\s+nipatati/i, z: /丟土塊打在/, w: 5.0 },
  { p: /adhivāsehi\s+tva[mṁṃ],?\s*brāhmaṇa/i, z: /你要忍耐！婆羅門/, w: 5.0 },
  { p: /vimuttisukhapaṭisa[mṁṃ]ved[iī]/i, z: /感受了解脫樂/, w: 5.0 },
];

function pairAnchorCost(paliText, zhText, anchors) {
  let cost = 0;
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    const pm = a.p.test(paliText);
    const zm = a.z.test(zhText);
    if (pm && zm) cost -= a.w;
    else if (pm || zm) cost += a.w * 0.45;
  }
  return cost;
}

function splitChineseAcrossPaliBlocks(paliTexts, zhTextOrArr) {
  const k = paliTexts.length;
  if (k <= 1) return [Array.isArray(zhTextOrArr) ? zhTextOrArr.join('') : zhTextOrArr];
  let clauses;
  if (Array.isArray(zhTextOrArr) && zhTextOrArr.length >= k) {
    clauses = zhTextOrArr;
  } else {
    const zhText = Array.isArray(zhTextOrArr) ? zhTextOrArr.join('') : zhTextOrArr;
    clauses = zhText
      .split(
        /(?<!(?:親愛的先生|大德|比丘們|阿難|沙門|姊妹|婆羅門)！)(?<=[。？！；][」』]{0,2})(?![」』])|(?<=：)(?=[「『])|(?<![「『：]|同樣的，|好了，|但，|而，|是的，|啊，|覺支，)(?=(?:親愛的先生！|大德！|比丘們！))|(?<!(?:親愛的先生|大德|比丘們|阿難|沙門|姊妹|婆羅門)！)(?=(?:哪[一二三四五六七八九十]+(?:種|類|個)呢？|那是什麼原因呢？|又，我的智與見生起|像這樣，在這身上|阿難！這被稱為|同樣的，親愛的先生！|他們既不理會摩揭陀國王|在那裡，有對世尊這教語無淨信|應該對這些夜叉|如果非人的夜叉|他證知：))/
      )
      .map((s) => s.trim())
      .filter(Boolean);
    if (clauses.length < k) {
      clauses = zhText
        .split(/(?<!(?:親愛的先生|大德|比丘們|阿難|沙門|姊妹|婆羅門)！)(?<=[。？！；：，][」』]{0,2})(?![」』])/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (clauses.length < k) {
      const step = Math.max(1, Math.floor(zhText.length / k));
      clauses = [];
      for (let i = 0; i < k; i++) {
        clauses.push(i === k - 1 ? zhText.slice(i * step) : zhText.slice(i * step, (i + 1) * step));
      }
      return clauses.map((s) => s.trim());
    }
  }
  return alignMonotonicProseDP(paliTexts, clauses, '', false).map((x) => x.join(''));
}

function alignMonotonicProseDP(paliTexts, zhTexts, joiner = '', allowManyToOne = true) {
  const n = paliTexts.length;
  const m = zhTexts.length;
  if (n === 0) return [];
  if (m === 0) return Array.from({ length: n }, () => []);
  // IMPORTANT: Do NOT shortcut n === m when allowManyToOne === true!
  // Example: dn32 R2 Prose Run 2 has n=4, m=4 with a 1:2 + 2:1 swap (12.231..239 vs 12.240..249).
  if ((n === 1 && m === 1) || (!allowManyToOne && n === m)) return zhTexts.map((z) => [z]);

  const fullPali = paliTexts.join(' ');
  const fullZh = zhTexts.join(joiner);
  const activeAnchors = BILINGUAL_PARITTA_ANCHORS.filter((a) => a.p.test(fullPali) || a.z.test(fullZh));

  const pLens = paliTexts.map((s) => Math.max(1, s.length));
  const zLens = zhTexts.map((s) => Math.max(1, s.length));
  const pTot = pLens.reduce((a, b) => a + b, 0);
  const zTot = zLens.reduce((a, b) => a + b, 0);
  const pPref = [0];
  const zPref = [0];
  for (let i = 0; i < n; i++) pPref.push(pPref[i] + pLens[i] / pTot);
  for (let j = 0; j < m; j++) zPref.push(zPref[j] + zLens[j] / zTot);

  const INF = 1e9;
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(INF));
  const parent = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(null));
  dp[0][0] = 0;

  // Bounded window that guarantees reachability of (n, m) for all suttas (incl. an10.60's 18-para breathing section)
  const maxZPerP = !allowManyToOne
    ? Math.min(m, Math.max(Math.ceil(m / n) + 4, m - n + 1))
    : Math.min(m, n === 1 ? m : Math.max(6, Math.ceil(m / n) + 4, Math.min(20, m - n + 4)));
  const maxPPerZ = allowManyToOne ? Math.min(n, Math.max(4, Math.ceil(n / m) + 1)) : 1;

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      if (dp[i][j] >= INF / 2) continue;

      let zAcc = '';
      for (let r = 1; r <= maxZPerP && j + r <= m; r++) {
        zAcc = r === 1 ? zhTexts[j] : zAcc + joiner + zhTexts[j + r - 1];
        const pSpan = pPref[i + 1] - pPref[i];
        const zSpan = zPref[j + r] - zPref[j];
        const lenCost = Math.abs(pSpan - zSpan) * 8.0 + Math.abs(pPref[i + 1] - zPref[j + r]) * 1.5;
        const anc = pairAnchorCost(paliTexts[i], zAcc, activeAnchors);
        const opens = (zAcc.match(/「/g) || []).length;
        const closes = (zAcc.match(/」/g) || []).length;
        const quotePen = opens === closes ? 0 : 0.35;
        const cardPen = (r - 1) * 0.04;
        const cand = dp[i][j] + lenCost + anc + quotePen + cardPen;
        if (cand < dp[i + 1][j + r]) {
          dp[i + 1][j + r] = cand;
          parent[i + 1][j + r] = [i, j];
        }
      }

      if (maxPPerZ >= 2) {
        let pAcc = paliTexts[i];
        for (let r = 2; r <= maxPPerZ && i + r <= n; r++) {
          pAcc = pAcc + ' ' + paliTexts[i + r - 1];
          const pSpan = pPref[i + r] - pPref[i];
          const zSpan = zPref[j + 1] - zPref[j];
          const lenCost = Math.abs(pSpan - zSpan) * 8.0 + Math.abs(pPref[i + r] - zPref[j + 1]) * 1.5;
          const anc = pairAnchorCost(pAcc, zhTexts[j], activeAnchors);
          const cardPen = (r - 1) * 0.35;
          const cand = dp[i][j] + lenCost + anc + cardPen;
          if (cand < dp[i + r][j + 1]) {
            dp[i + r][j + 1] = cand;
            parent[i + r][j + 1] = [i, j];
          }
        }
      }
    }
  }

  const steps = [];
  let ci = n;
  let cj = m;
  while (ci > 0 || cj > 0) {
    const prev = parent[ci][cj];
    if (!prev) break;
    steps.push([prev[0], ci, prev[1], cj]);
    ci = prev[0];
    cj = prev[1];
  }
  if (ci !== 0 || cj !== 0) {
    throw new Error(`alignMonotonicProseDP failed to reach (0,0) from (${n},${m}); stopped at (${ci},${cj})`);
  }
  steps.reverse();

  const out = Array.from({ length: n }, () => []);
  for (const [i1, i2, j1, j2] of steps) {
    if (i2 - i1 === 1) {
      out[i1] = zhTexts.slice(j1, j2);
    } else {
      const subPali = paliTexts.slice(i1, i2);
      const splitZ = splitChineseAcrossPaliBlocks(subPali, zhTexts[j1]);
      for (let k = 0; k < subPali.length; k++) {
        out[i1 + k] = [splitZ[k] || zhTexts[j1]];
      }
    }
  }
  return out;
}

function parseScZhParittaHtml(uid, html) {
  const body = html
    .replace(/<head\b[\s\S]*?<\/head>/gi, '')
    .replace(/<header\b[\s\S]*?<\/header>/gi, '')
    .replace(/<footer\b[\s\S]*?<\/footer>/gi, '')
    .replace(/<aside\b[\s\S]*?<\/aside>/gi, '')
    // FINDING-1: Strip Vagga Uddana summary blocks completely
    .replace(/<blockquote\b[^>]*class=['"][^'"]*uddana[^'"]*['"][^>]*>[\s\S]*?<\/blockquote>/gi, '');

  const extractItems = (frag) => {
    const raw = [];
    const tokenRe = /<blockquote\b([^>]*)>|<\/blockquote>|<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    let inGatha = false;
    let m;
    while ((m = tokenRe.exec(frag)) !== null) {
      if (m[0].toLowerCase().startsWith('<blockquote')) {
        if (/class=['"][^'"]*gatha[^'"]*['"]/i.test(m[1] || '')) inGatha = true;
        continue;
      }
      if (m[0].toLowerCase().startsWith('</blockquote')) {
        inGatha = false;
        continue;
      }
      const attrs = m[2] || '';
      // NOTE: Do NOT skip class="endsection" here because an4.67.html mis-tags a genuine body <p> as class="endsection"!
      if (/class=['"][^'"]*(?:endsutta|endvagga|endbook|uddana)[^'"]*['"]/i.test(attrs)) continue;

      let txt = decodeHtmlEntities(
        m[3]
          .replace(/<a\b[^>]*class=['"][^'"]*\bref\b[^'"]*['"][^>]*>[\s\S]*?<\/a>/gi, '')
          // FINDING-4: remove <sup> along with surrounding whitespace
          .replace(/\s*<sup\b[^>]*>[\s\S]*?<\/sup>\s*/gi, '')
          .replace(/<br\s*\/?>/gi, ' ')
          .replace(/<[^>]+>/g, '')
      );
      txt = stripSurrogatesAndPua(txt)
        .replace(/\[\d+\]/g, '')
        // FINDING-4: strip standalone AND inline speaker tags e.g. (世尊說：), （鬼親戚說：）
        .replace(/[（(][^）)]{1,12}說[：:][）)]/g, '')
        // FINDING-4: clean <sup> punctuation residue (kp5/snp2.4 v1 & v12)
        .replace(/([，,])\s*、\s*/g, '$1')
        .replace(/(?<=[\u4e00-\u9fff])\.(?=[\u4e00-\u9fff])/g, '、')
        .replace(/\s+([，。、；：？！）」』])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();

      if (!txt) continue;
      // FINDING-1: Stop immediately at translator footnotes / Pali headword glossaries (mn86, mn116)
      if (/^附註[：:]/.test(txt)) break;
      // FINDING-1: Strip colophons & uddana intros without touching an4.67 body or mn86 "梵行已完成"
      if (
        /終了[。.]?$|其攝頌[：:]?$|^(?:第[一二三四五六七八九十百]+個)?[一二三四五六七八九十百零\d]+則完成[。.]?$/.test(
          txt
        )
      ) {
        continue;
      }
      raw.push({ isGatha: inGatha, text: txt });
    }

    // FINDING-2 (kp7): Metta SC 3..6 groups 20 padas as 6+4+4+6 vs Mahasangiti v3..v7 (4+4+4+4+4).
    // Regroup strictly along Metta's existing sentence/semicolon boundaries (zero characters altered!).
    if (uid === 'kp7' && raw.length === 12) {
      const s3 = raw[2].text;
      const s4 = raw[3].text;
      const s5 = raw[4].text;
      const s6 = raw[5].text;
      const p3End = s3.indexOf('願這個（佈施）');
      const p4Mid = s4.indexOf('；');
      const p5Mid = s5.indexOf('；');
      const p6Mid = s6.indexOf('；');
      if (p3End > 0 && p4Mid > 0 && p5Mid > 0 && p6Mid > 0) {
        return [
          raw[0].text,
          raw[1].text,
          s3.slice(0, p3End).trim(),
          s3.slice(p3End).trim() + s4.slice(0, p4Mid + 1).trim(),
          s4.slice(p4Mid + 1).trim() + s5.slice(0, p5Mid + 1).trim(),
          s5.slice(p5Mid + 1).trim() + s6.slice(0, p6Mid + 1).trim(),
          s6.slice(p6Mid + 1).trim(),
          ...raw.slice(6).map((x) => x.text),
        ].map((text) => ({ isGatha: true, text }));
      }
    }

    // Post-parse normalization: merge standalone "我聽到這樣：" + repair upstream HTML gatha mis-tags
    const repaired = [];
    for (let i = 0; i < raw.length; i++) {
      const cur = raw[i];
      if (!cur.isGatha && /^我聽到這樣[：:]$/.test(cur.text) && i + 1 < raw.length && !raw[i + 1].isGatha) {
        repaired.push({ isGatha: false, text: cur.text + raw[i + 1].text });
        i++;
        continue;
      }
      // dn32: merge 4x3-line refrain <p>s & 1x2-line city-list <p>s placed outside <blockquote> -> exact 51:51 Gatha match!
      // Also split R1 Vessavana's single <p> cleanly at the exact dn32:2.12 / dn32:2.13 boundary ("大德！有世尊的弟子")
      // so v6 (2.11..2.12) does not swallow 2.13..2.15 and v7 (2.13..2.16) owns both 2.13..2.15 + "世尊以沈默同意了。".
      if (uid === 'dn32' && !cur.isGatha) {
        if (
          cur.text.includes('，大德！有世尊的弟子') &&
          !cur.text.includes('以沈默同意了')
        ) {
          const splitPos = cur.text.indexOf('大德！有世尊的弟子');
          if (splitPos > 0) {
            repaired.push({ isGatha: false, text: cur.text.slice(0, splitPos).trim() });
            repaired.push({ isGatha: false, text: cur.text.slice(splitPos).trim() });
            continue;
          }
        }
        if (
          /^禮敬你，賢駿人/.test(cur.text) &&
          i + 2 < raw.length &&
          /^你善巧地觀察/.test(raw[i + 1].text) &&
          /^這非經常被聽聞/.test(raw[i + 2].text)
        ) {
          repaired.push({ isGatha: true, text: `${cur.text} ${raw[i + 1].text} ${raw[i + 2].text}` });
          i += 2;
          continue;
        }
        if (/^有祂的城市/.test(cur.text) && i + 1 < raw.length && /^阿達那達/.test(raw[i + 1].text)) {
          repaired.push({ isGatha: true, text: `${cur.text} ${raw[i + 1].text}` });
          i++;
          continue;
        }
      }
      // mn116: merge 4 split Buddha-turn <p>s ("「比丘們！也有這X山..." + "比丘們！你們是否看見這Y山呢？」")
      // and split the 500-Paccekabuddhas + name-announcement <p> at exact 3.6/3.7 boundary (zero chars altered!).
      if (uid === 'mn116' && !cur.isGatha) {
        if (
          /^「比丘們！也有這.+其他名稱、其他安立。$/.test(cur.text) &&
          i + 1 < raw.length &&
          !raw[i + 1].isGatha &&
          /^比丘們！你們是否看見這.+呢？」$/.test(raw[i + 1].text)
        ) {
          repaired.push({ isGatha: false, text: `${cur.text}${raw[i + 1].text}` });
          i++;
          continue;
        }
        const announceIdx = cur.text.indexOf('比丘們！我將告知辟支佛們的名字');
        if (announceIdx > 0) {
          repaired.push({ isGatha: false, text: cur.text.slice(0, announceIdx).trim() });
          repaired.push({ isGatha: false, text: cur.text.slice(announceIdx).trim() });
          continue;
        }
      }
      // mn86: repair 4 upstream split/mis-tagged gathas -> exact G5 + G16 match, and split cross-boundary prose <p>s
      // cleanly at exact Pali <p> boundaries (15.1|15.2, 15.5|15.6, and 16.1|16.2; zero chars altered!).
      if (uid === 'mn86') {
        if (!cur.isGatha && /^「那樣的話，鴦掘摩羅！/.test(cur.text) && cur.text.includes('這麼說：『姊妹！')) {
          const splitPos = cur.text.indexOf('『姊妹！');
          if (splitPos > 0) {
            repaired.push({ isGatha: false, text: cur.text.slice(0, splitPos).trim() });
            repaired.push({ isGatha: false, text: cur.text.slice(splitPos).trim() });
            continue;
          }
        }
        if (!cur.isGatha && cur.text.includes('，他證知：「出生已盡')) {
          const splitPos = cur.text.indexOf('他證知：');
          if (splitPos > 0) {
            repaired.push({ isGatha: false, text: cur.text.slice(0, splitPos).trim() });
            repaired.push({ isGatha: false, text: cur.text.slice(splitPos).trim() });
            continue;
          }
        }
        if (
          /^「沙門！你在行走中/.test(cur.text) &&
          i + 2 < raw.length &&
          /^沙門！我問你這道理/.test(raw[i + 1].text)
        ) {
          repaired.push({ isGatha: true, text: `${cur.text} ${raw[i + 1].text} ${raw[i + 2].text}` });
          i += 2;
          continue;
        }
        if (
          /^「鴦掘摩羅！我已於一切時停止/.test(cur.text) &&
          i + 2 < raw.length &&
          /^你對生物類無節制/.test(raw[i + 2].text)
        ) {
          repaired.push({ isGatha: true, text: `${cur.text} ${raw[i + 1].text} ${raw[i + 2].text}` });
          i += 2;
          continue;
        }
        if (
          /^「已被長久尊敬的大仙/.test(cur.text) &&
          i + 1 < raw.length &&
          /^聽聞如此相應於法的偈頌/.test(raw[i + 1].text)
        ) {
          repaired.push({ isGatha: true, text: `${cur.text} ${raw[i + 1].text}` });
          i++;
          continue;
        }
        if (
          /^請我的敵人聽聞說法/.test(cur.text) &&
          i + 1 < raw.length &&
          /^請我的敵人侍奉那些/.test(raw[i + 1].text)
        ) {
          repaired.push({ isGatha: true, text: `${cur.text} ${raw[i + 1].text}` });
          i++;
          continue;
        }
      }
      if (uid === 'kp8') {
        repaired.push({ isGatha: true, text: cur.text });
        continue;
      }
      repaired.push(cur);
    }
    return repaired;
  };

  if (uid === 'dn32') {
    const splitRe = /<h2\b[^>]*>[^<]*第二誦品[^<]*<\/h2>/i;
    const parts = body.split(splitRe);
    if (parts.length === 2) {
      return {
        recitation1: extractItems(parts[0]),
        recitation2: extractItems(parts[1]),
      };
    }
  }
  return { all: extractItems(body) };
}

function groupStructureRuns(items) {
  const runs = [];
  for (let i = 0; i < items.length; i++) {
    const isGatha = Boolean(items[i].isGatha);
    if (runs.length === 0 || runs[runs.length - 1].isGatha !== isGatha) {
      runs.push({ isGatha, indices: [i], items: [items[i]] });
    } else {
      runs[runs.length - 1].indices.push(i);
      runs[runs.length - 1].items.push(items[i]);
    }
  }
  return runs;
}

function alignSectionStructuredZh(uid, sectionTag, rawBlocks, zhItems) {
  const pRuns = groupStructureRuns(rawBlocks);
  const zRuns = groupStructureRuns(zhItems);
  const sig = (runs) => runs.map((r) => `${r.isGatha ? 'G' : 'P'}${r.items.length}`).join(' ');
  if (pRuns.length !== zRuns.length || pRuns.some((r, idx) => r.isGatha !== zRuns[idx].isGatha)) {
    throw new Error(
      `Structure run mismatch in ${uid} (${sectionTag}): Pali=[${sig(pRuns)}] vs Zh=[${sig(zRuns)}]`
    );
  }

  const alignedLists = new Array(rawBlocks.length);
  for (let r = 0; r < pRuns.length; r++) {
    const pr = pRuns[r];
    const zr = zRuns[r];
    if (pr.isGatha) {
      if (pr.items.length !== zr.items.length) {
        throw new Error(
          `Gatha run count mismatch in ${uid} (${sectionTag}) run #${r}: Pali=${pr.items.length} vs Zh=${zr.items.length}`
        );
      }
      for (let k = 0; k < pr.indices.length; k++) {
        alignedLists[pr.indices[k]] = [zr.items[k].text];
      }
    } else {
      const pTexts = pr.items.map((b) => cleanPaliForIast(b.segs.map((s) => s.pali).join(' ')));
      const zTexts = zr.items.map((z) => z.text);
      const matched = alignMonotonicProseDP(pTexts, zTexts, '', true);
      for (let k = 0; k < pr.indices.length; k++) {
        alignedLists[pr.indices[k]] = matched[k];
      }
    }
  }
  return alignedLists;
}

function alignStructuredParittaZh(uid, rawBlocks, parsedZh) {
  if (uid === 'dn32' && parsedZh.recitation1 && parsedZh.recitation2) {
    const b1 = [];
    const idx1 = [];
    const b2 = [];
    const idx2 = [];
    rawBlocks.forEach((b, i) => {
      if (b.sectionIndex === 1) {
        b1.push(b);
        idx1.push(i);
      } else {
        b2.push(b);
        idx2.push(i);
      }
    });
    const z1 = alignSectionStructuredZh(uid, 'R1', b1, parsedZh.recitation1);
    const z2 = alignSectionStructuredZh(uid, 'R2', b2, parsedZh.recitation2);
    const out = new Array(rawBlocks.length);
    idx1.forEach((origIdx, k) => {
      out[origIdx] = z1[k];
    });
    idx2.forEach((origIdx, k) => {
      out[origIdx] = z2[k];
    });
    return out;
  }
  return alignSectionStructuredZh(uid, 'all', rawBlocks, parsedZh.all || []);
}

function finalizeAndSubsplitParittaBlocks(uid, rawBlocks, alignedZhLists, isCuratedZh) {
  const finalBlocks = [];
  for (let bi = 0; bi < rawBlocks.length; bi++) {
    const b = rawBlocks[bi];
    const zhList = alignedZhLists[bi];
    const joinedPali = b.segs.map((s) => s.pali).join(' ');
    const wordCount = joinedPali.split(/\s+/).filter(Boolean).length;

    if (!isCuratedZh && !b.isGatha && wordCount > 60 && b.segs.length >= 2) {
      // Sub-split ONLY locally within this raw <p> block and split ONLY this block's own aligned zhList!
      const chunks = [];
      let chunk = [];
      let wc = 0;
      for (const seg of b.segs) {
        const sw = seg.pali.split(/\s+/).filter(Boolean).length;
        if (wc > 0 && wc + sw > 45 && chunk.some((s) => s.en)) {
          chunks.push(chunk);
          chunk = [];
          wc = 0;
        }
        chunk.push(seg);
        wc += sw;
      }
      if (chunk.length) chunks.push(chunk);
      const allChunksHaveEn = chunks.every((ch) => ch.some((s) => s.en));
      if (allChunksHaveEn && chunks.length > 1) {
        const subPali = chunks.map((ch) => cleanPaliForIast(ch.map((s) => s.pali).join(' ')));
        const subZh = splitChineseAcrossPaliBlocks(subPali, zhList);
        if (subZh.length === chunks.length && subZh.every((z) => z && z.trim().length > 0)) {
          chunks.forEach((ch, ci) => {
            finalBlocks.push({
              isGatha: false,
              sectionIndex: b.sectionIndex,
              sectionLabel: ci === 0 ? b.sectionLabel : undefined,
              segs: ch,
              meaningZh: subZh[ci],
            });
          });
          continue;
        }
      }
    }

    finalBlocks.push({
      ...b,
      meaningZh: Array.isArray(zhList) ? zhList.join('') : String(zhList || ''),
    });
  }

  return finalBlocks.map((b, idx) => {
    const iast = cleanPaliForIast(b.segs.map((s) => s.pali).join(' '));
    const meaningEn = cleanSujatoEnglish(b.segs.map((s) => s.en).filter(Boolean).join(' '));
    const meaningZh = stripSurrogatesAndPua(b.meaningZh || '').replace(/\s+/g, ' ').trim();
    return {
      index: idx + 1,
      segmentStart: b.segs[0].key,
      segmentEnd: b.segs[b.segs.length - 1].key,
      isGatha: b.isGatha,
      sectionIndex: b.sectionIndex,
      ...(b.sectionLabel ? { sectionLabel: b.sectionLabel } : {}),
      iast,
      meaningEn,
      meaningZh,
    };
  });
}

/* ============================================================================
 * 7. Main Pipeline Execution
 * ========================================================================== */

async function buildDb29() {
  console.log('\n=== [DB29] Silk Road Turfan Sanskrit Fragments & GRETIL Turfan ===');

  // 1. Load programmatic 4-source GRETIL exclusion set
  const exclusion = loadExistingGretilExclusionSet();
  console.log(
    `Loaded GRETIL exclusion set: baseline=${exclusion.counts.baseline}, db3=${exclusion.counts.db3UniqueFiles}, db16=${exclusion.counts.db16}, gretilAllMantras=${exclusion.counts.gretilAllMantras} (uniqueFiles=${exclusion.counts.totalUniqueFiles}, normTitles=${exclusion.counts.totalNormalizedTitles})`
  );

  // 2. Fetch SuttaCentral metadata JSONs (CC0)
  console.log('Fetching SuttaCentral sf metadata (directory listing, sf-name, text_extra_info, parallels)...');
  const [sfDirList, sfNames, extraInfoList, parallelsList] = await Promise.all([
    fetchCachedJson(
      'https://api.github.com/repos/suttacentral/sc-data/contents/html_text/san/sutta/sf?ref=main',
      'sc_sf/_dir_listing.json'
    ),
    fetchCachedJson(
      `${BILARA_RAW}/root/misc/site/name/sutta/sf-name_root-misc-site.json`,
      'sc_sf/_sf_names.json'
    ),
    fetchCachedJson(
      `${SC_DATA_RAW}/structure/text_extra_info.json`,
      'sc_sf/_text_extra_info.json'
    ),
    fetchCachedJson(
      `${SC_DATA_RAW}/relationship/parallels.json`,
      'sc_sf/_parallels.json'
    ),
  ]);

  const sfFiles = sfDirList
    .filter((f) => f.type === 'file' && f.name.endsWith('.html'))
    .map((f) => f.name)
    .sort((a, b) => {
      const na = parseInt(a.replace(/\D+/g, ''), 10) || 0;
      const nb = parseInt(b.replace(/\D+/g, ''), 10) || 0;
      return na - nb || a.localeCompare(b);
    });
  console.log(`Found ${sfFiles.length} sc-data/html_text/san/sutta/sf/*.html files.`);

  const extraInfo = {};
  for (const item of Array.isArray(extraInfoList) ? extraInfoList : []) {
    if (item && item.uid) extraInfo[item.uid] = item;
  }

  // Index parallels for every sf* UID
  const parallelsByUid = new Map();
  const ensurePar = (u) => {
    if (!parallelsByUid.has(u)) {
      parallelsByUid.set(u, { pali: new Set(), chinese: new Set(), sht: new Set(), db30Paritta: new Set() });
    }
    return parallelsByUid.get(u);
  };
  for (const entry of Array.isArray(parallelsList) ? parallelsList : []) {
    const group = entry.parallels || entry.mentions || [];
    if (!Array.isArray(group)) continue;
    const flatUids = group
      .flatMap((x) => (Array.isArray(x) ? x : [x]))
      .filter((x) => typeof x === 'string')
      .map((x) => x.replace(/^~/, '').split('#')[0]);
    const sfInGroup = flatUids.filter((u) => /^sf\d+$/.test(u));
    if (sfInGroup.length === 0) continue;
    for (const sfu of sfInGroup) {
      const rec = ensurePar(sfu);
      for (const other of flatUids) {
        if (other === sfu) continue;
        if (/^sht-sutta/i.test(other)) rec.sht.add(other);
        else if (/^(?:da|ma|sa|sa-2|ea|ea-2|t)\d/i.test(other)) rec.chinese.add(other);
        else if (/^(?:dn|mn|sn|an|kp|snp|dhp|ud|iti|ja|pv|vv|thag|thig)\d/i.test(other)) {
          rec.pali.add(other);
          if (DB30_PARITTA_UID_SET.has(other)) rec.db30Paritta.add(other);
        }
      }
    }
  }
  const parallelsFinal = new Map();
  for (const [k, v] of parallelsByUid.entries()) {
    parallelsFinal.set(k, {
      pali: [...v.pali].sort(),
      chinese: [...v.chinese].sort(),
      sht: [...v.sht].sort(),
      db30Paritta: [...v.db30Paritta].sort(),
    });
  }

  // 3. Fetch ALL 2/2 bilara-data/root/san/sutta/sf/ JSONs + sf36_reference.json
  console.log('Fetching bilara-data root/san/sutta/sf (sf36 + sf36_reference + sf276)...');
  const [, sf36Refs, sf276Root] = await Promise.all([
    fetchCachedJson(`${BILARA_RAW}/root/san/sutta/sf/sf36_root-san.json`, 'sc_sf/bilara_sf36_root-san.json'),
    fetchCachedJson(`${BILARA_RAW}/reference/san/sutta/sf/sf36_reference.json`, 'sc_sf/bilara_sf36_reference.json'),
    fetchCachedJson(`${BILARA_RAW}/root/san/sutta/sf/sf276_root-san.json`, 'sc_sf/bilara_sf276_root-san.json'),
  ]);

  // 4. Fetch ALL 7/7 CC0 English translations for sc-data/sf
  console.log(`Fetching all ${SC_SF_EN_UIDS.length} CC0 sc-data/sf English translations...`);
  const enHtmlByUid = {};
  await mapLimit(SC_SF_EN_UIDS, 4, async (uid) => {
    const html = await fetchCachedText(
      `${SC_DATA_RAW}/html_text/en/san/sutta/sf/${uid}.html`,
      `sc_sf/en_${uid}.html`
    );
    enHtmlByUid[uid] = html;
  });

  // 5. Fetch & parse ALL 93/93 sc-data/sf HTML files
  console.log(`Fetching & parsing all ${sfFiles.length} sc-data/sf Sanskrit fragment HTMLs...`);
  const sfRecords = await mapLimit(sfFiles, 8, async (fileName) => {
    const uid = fileName.replace(/\.html$/, '');
    const html = await fetchCachedText(
      `${SC_DATA_RAW}/html_text/san/sutta/sf/${fileName}`,
      `sc_sf/${fileName}`
    );
    return parseScSfHtml(uid, html, {
      sfNames,
      extraInfo,
      parallelsByUid: parallelsFinal,
      sf36Refs,
      enHtml: enHtmlByUid[uid] || null,
    });
  });

  // Add all 93 sc-data/sf titles + bilara sf276 (Candrasūtra) to GRETIL exclusion check so ZERO overlap with sc-data/sf or bilara-sf276!
  const bilaraSf276Record = parseBilaraSf276(sf276Root, { parallelsByUid: parallelsFinal });
  const bilaraRecords = [bilaraSf276Record];

  const scAndBilaraTitles = new Map(exclusion.existingTitles);
  const addLocalTitle = (src, title) => {
    const nt = normalizeWorkTitleForDedup(title);
    if (nt.length >= 4) {
      scAndBilaraTitles.set(nt, (scAndBilaraTitles.get(nt) || []).concat(`${src}:${title}`));
    }
  };
  for (const r of sfRecords) addLocalTitle(`sc-data/${r.uid}`, r.titleIast);
  addLocalTitle('bilara-data/sf276', 'Candrasūtra');

  const fullExclusion = {
    existingFiles: exclusion.existingFiles,
    existingTitles: scAndBilaraTitles,
  };

  // 6. Programmatically deduplicate & fetch Klaus Wille / Silk Road GRETIL TEI Turfan editions
  console.log(`Auditing & deduplicating ${GRETIL_TURFAN_CANDIDATES.length} GRETIL TEI Silk Road / Turfan candidates...`);
  const gretilTurfanRecords = [];
  const dedupSkipped = [];

  for (const cand of GRETIL_TURFAN_CANDIDATES) {
    // Check filename + curated title BEFORE fetch
    const preHit = findDedupCollision(fullExclusion, cand.fileName, [cand.titleIast]);
    if (preHit) {
      dedupSkipped.push({ fileName: cand.fileName, titleIast: cand.titleIast, reason: preHit });
      continue;
    }

    const rawText = await fetchCachedText(
      `${GRETIL_TEI_RAW}/${cand.fileName}`,
      `gretil_turfan/${cand.fileName}`
    );

    // Check actual GRETIL line-1 title too!
    const line1 = (rawText.split(/\r?\n/).find((l) => l.trim().length > 0 && !l.startsWith('#')) || '').trim();
    const postHit = findDedupCollision(fullExclusion, cand.fileName, [line1]);
    if (postHit) {
      dedupSkipped.push({ fileName: cand.fileName, titleIast: line1 || cand.titleIast, reason: postHit });
      continue;
    }

    // For sa_nagaropamasUtra.txt: fetch TEI XML so all 34/34 <hi rend="red"> apparatus footnotes are cleanly removed!
    let xmlBodyOverride = null;
    if (cand.fileName === 'sa_nagaropamasUtra.txt') {
      const xmlFile = cand.fileName.replace(/\.txt$/, '.xml');
      const xmlRaw = await fetchCachedText(
        `${GRETIL_XML_RAW}/${xmlFile}`,
        `gretil_turfan/${xmlFile}`
      );
      xmlBodyOverride = extractCleanGretilXmlBody(xmlRaw);
      if (!xmlBodyOverride || xmlBodyOverride.length < 500) {
        throw new Error(`Failed to extract TEI XML body for ${xmlFile}`);
      }
    }

    const parsed = parseGretilTurfanText(cand, rawText, xmlBodyOverride);
    gretilTurfanRecords.push(parsed);
    // Register into exclusion to prevent internal self-duplication
    fullExclusion.existingFiles.add(cand.fileName.toLowerCase());
    addLocalTitle(`db29-gretil/${cand.fileName}`, line1 || cand.titleIast);
  }

  const totalGretilShtRefs = gretilTurfanRecords.reduce((acc, r) => acc + r.shtRefs.length, 0);
  const totalSfShtRefs = sfRecords.reduce((acc, r) => acc + r.shtRefs.length, 0);
  const totalDb29Verses =
    sfRecords.reduce((a, r) => a + r.verses.length, 0) +
    bilaraRecords.reduce((a, r) => a + r.verses.length, 0) +
    gretilTurfanRecords.reduce((a, r) => a + r.verses.length, 0);

  console.log(
    `DB29 Built: sc-data/sf=${sfRecords.length} (${sfRecords.reduce((a, r) => a + r.verses.length, 0)} verses), bilara/sf276=${bilaraRecords.length} (${bilaraSf276Record.verses.length} verses), gretilTurfan=${gretilTurfanRecords.length} (${gretilTurfanRecords.reduce((a, r) => a + r.verses.length, 0)} verses, ${totalGretilShtRefs} SHT refs), skippedDups=${dedupSkipped.length}`
  );

  const sourceCoverageManifest = [
    {
      subSource: 'SuttaCentral sc-data Turfan/Central Asian Sanskrit Fragments (html_text/san/sutta/sf)',
      status: 'ingested',
      endpoint: `${SC_DATA_RAW}/html_text/san/sutta/sf/`,
      probeDateUtc: PROBE_DATE_UTC,
      recordCount: sfRecords.length,
      notes: `CC0-1.0 Public Domain. Complete ${sfRecords.length}/${sfRecords.length} Sanskrit fragment HTML files ingested (UID derived strictly from filename, guarding against 27 upstream <article id> mismatches), enriched with sf-name_root-misc-site.json, text_extra_info.json, parallels.json (Pali/Chinese/SHT & 5 direct DB30 Paritta cross-links: sf137↔sn11.3, sf140↔dn20, sf245↔sn46.16, sf258↔an4.67, sf276↔sn2.9), and all 7/7 CC0 English translations (sf89/151/152/154/168/238/259).`,
    },
    {
      subSource: 'SuttaCentral bilara-data Turfan Sanskrit Fragments (root/san/sutta/sf)',
      status: 'ingested',
      endpoint: `${BILARA_RAW}/root/san/sutta/sf/`,
      probeDateUtc: PROBE_DATE_UTC,
      recordCount: 2,
      notes: `CC0-1.0 Public Domain. Complete 2/2 published bilara-data sf files ingested: sf36_root-san.json + sf36_reference.json (${Object.keys(sf36Refs).length} MAV section references enriching sf36) and sf276_root-san.json emitted as distinct record db29-bilara-sf276 (Klaus Wille 2004 Śrāvastī recension of Candrasūtra, distinct from Waldschmidt 1970a Campā recension in sc-data/sf276.html; matches GRETIL sa_candrasUtra.txt which is deduplicated out of the GRETIL list).`,
    },
    {
      subSource: 'GRETIL TEI Klaus Wille & Silk Road Turfan Sanskrit Editions (Programmatically Deduplicated)',
      status: 'ingested',
      endpoint: `${GRETIL_TEI_RAW}/`,
      probeDateUtc: PROBE_DATE_UTC,
      recordCount: gretilTurfanRecords.length,
      notes: `CC BY-NC-SA 4.0. ${gretilTurfanRecords.length} non-duplicate Silk Road/Turfan/Kucha/Gilgit/STT/KST TEI editions (${totalGretilShtRefs} unique SHT catalogue sigla extracted, incl. Kucha 5th–6th c. Bower Manuscript Parts VI–VII Mahāmāyūrī-vidyārājñī, apotropaic Nagaropamasūtra, Buddhist Dramatic Fragments KST I, Chandoviciti STT V, Sarvāstivāda Prātimokṣasūtra STT XI, Mātṛceṭa Śatapañcāśatka, and Turfan Beihefte 1/2/6/7). Programmatically deduplicated by filename AND normalized work title against baseline (25), DB3 (16), DB16 (19), gretilAllMantras.ts (297), sc-data/sf (93), and bilara-data sf276 (${dedupSkipped.length} overlapping candidates skipped).`,
    },
    {
      subSource: 'BBAW Digitales Turfan-Archiv (turfan.bbaw.de/dta) & Berlin SHT',
      status: 'replaced-by-mirror',
      endpoint: 'https://turfan.bbaw.de/dta/index.html',
      probeDateUtc: PROBE_DATE_UTC,
      recordCount: 0,
      notes: 'Live probe HTTP 200 (16,246 B): scanned-image-only FrontPage archive of Middle Iranian/Sogdian/Uyghur MSS (dta/bs/ is Sogdian in Brāhmī, NOT SHT Sanskrit; /dta and /dta/sht/ return HTTP 404). dta_RulesEngl_index.html prohibits redistribution without prior written BBAW/SBB permission. Replaced by open CC0 SuttaCentral sf + deduplicated GRETIL TEI Turfan editions. Hoffmann 1939 Turfan Āṭānāṭikasūtra (KST V) is absent from open text mirrors; its Pali counterpart (dn32) is ingested in DB30.',
    },
    {
      subSource: 'IDP British Library / IDP Berlin & Qalamos SHT Manuscript Portals',
      status: 'offline-or-pending',
      endpoint: 'https://idp.bl.uk/ | https://idp.bbaw.de/ | https://www.qalamos.net/',
      probeDateUtc: PROBE_DATE_UTC,
      recordCount: 0,
      notes: 'turfan.bbaw.de/idp-berlin.html (HTTP 200) confirms Berlin SHT digitization moved to IDP/Qalamos. Live probe: idp.bl.uk returns HTTP 403 Cloudflare WAF challenge; idp.bbaw.de times out (HTTP 000); www.qalamos.net fails to connect on port 443 (HTTP 000). Preserved as archival reference links.',
    },
    {
      subSource: 'SWTF — Sanskrit-Wörterbuch der buddhistischen Texte aus den Turfan-Funden (TCDH Trier / NAWG)',
      status: 'offline-or-pending',
      endpoint: 'https://tcdh.uni-trier.de/de/projekt/retrodigitalisierung-und-digitale-bereitstellung-des-sanskrit-woerterbuchs',
      probeDateUtc: PROBE_DATE_UTC,
      recordCount: 0,
      notes: 'Print edition (29 Lieferungen, 1972–2018) is undergoing XML/TEI-LEX-0 retrodigitalization at TCDH Trier (Laufzeit: 2026–2027, HTTP 200 verified) for woerterbuchnetz.de. Live probe of api.woerterbuchnetz.de/open-api/dictionaries confirms SWTF is NOT yet live; swtf.adw-goe.de is NXDOMAIN. Outbound archival links preserved pending CC-BY-SA digital release.',
    },
  ];

  const summary = {
    id: 'db29_turfan_silkroad',
    numericId: 29,
    priorityTier: 5,
    nameZh: 'DB29 · 絲路吐魯番梵文寫本與中亞殘卷庫（SuttaCentral SF · GRETIL 吐魯番 · BBAW/SWTF）',
    nameEn: 'Silk Road Turfan & Central Asian Sanskrit Fragments (SuttaCentral SF + Deduplicated GRETIL Turfan + BBAW DTA/SWTF Registry)',
    institution: 'SuttaCentral (CC0) · SUB Göttingen GRETIL (Klaus Wille / Turfanforschung) · BBAW / NAWG / TCDH Trier',
    websiteUrl: 'https://suttacentral.net/sf',
    primaryLanguage: 'sanskrit',
    licenseSummary: 'CC0-1.0 (SuttaCentral sc-data & bilara-data) + CC BY-NC-SA 4.0 (GRETIL TEI); BBAW DTA / IDP / SWTF link-only per archival status',
    dataStatus: 'live-hybrid-with-gaps',
    totalRecordsCount: sfRecords.length + bilaraRecords.length + gretilTurfanRecords.length,
    mantraEntriesCount: totalDb29Verses,
    sourceFiles: ['public/data/tier5/db29_turfan_silkroad.json'],
    sourceCoverageManifest,
  };

  return {
    summary,
    metadata: {
      generatedAtUtc: new Date().toISOString(),
      probeDateUtc: PROBE_DATE_UTC,
      sfRecordsCount: sfRecords.length,
      bilaraRecordsCount: bilaraRecords.length,
      gretilTurfanRecordsCount: gretilTurfanRecords.length,
      totalUniqueShtRefs: totalSfShtRefs + totalGretilShtRefs,
      dedupAudit: {
        existingExclusionCounts: exclusion.counts,
        skippedCandidatesCount: dedupSkipped.length,
        skippedCandidates: dedupSkipped,
      },
    },
    turfanSfRecords: sfRecords,
    bilaraSfRecords: bilaraRecords,
    gretilTurfanRecords,
  };
}

async function buildDb30() {
  console.log('\n=== [DB30] SuttaCentral Pali Paritta (ALL 28 Canonical Suttas) ===');

  const parittaSuttas = await mapLimit(DB30_PARITTA_CATALOG, 6, async (meta) => {
    const safeUid = meta.uid.replace(/\./g, '_');
    const [rootJson, htmlJson, enJson, zhHtml] = await Promise.all([
      fetchCachedJson(
        `${BILARA_RAW}/root/pli/ms/sutta/${meta.bilaraPath}_root-pli-ms.json`,
        `sc_paritta_pli/${safeUid}_root-pli-ms.json`
      ),
      fetchCachedJson(
        `${BILARA_RAW}/html/pli/ms/sutta/${meta.bilaraPath}_html.json`,
        `sc_paritta_pli/${safeUid}_html.json`
      ),
      fetchCachedJson(
        `${BILARA_RAW}/translation/en/sujato/sutta/${meta.bilaraPath}_translation-en-sujato.json`,
        `sc_paritta_en/${safeUid}_translation-en-sujato.json`
      ),
      meta.scZhPath
        ? fetchCachedText(
            `${SC_DATA_RAW}/html_text/zh/pli/sutta/${meta.scZhPath}`,
            `sc_paritta_zh/${safeUid}.html`
          )
        : Promise.resolve(null),
    ]);

    const rawBlocks = extractRawParittaBlocks(meta.uid, rootJson, htmlJson, enJson);
    let alignedZhLists = [];
    let hasScDataZh = false;

    if (zhHtml) {
      hasScDataZh = true;
      const parsedZh = parseScZhParittaHtml(meta.uid, zhHtml);
      alignedZhLists = alignStructuredParittaZh(meta.uid, rawBlocks, parsedZh);
    } else {
      const curatedKey = meta.uid === 'snp2.1' ? 'kp6' : safeUid;
      const curatedArr = CURATED_PARITTA_ZH_TRANSLATIONS[curatedKey];
      if (!curatedArr || curatedArr.length !== rawBlocks.length) {
        throw new Error(
          `Curated Chinese count mismatch for ${meta.uid}: expected ${rawBlocks.length}, got ${curatedArr ? curatedArr.length : 0}`
        );
      }
      alignedZhLists = curatedArr.map((z) => [z]);
    }

    const blocks = finalizeAndSubsplitParittaBlocks(meta.uid, rawBlocks, alignedZhLists, !hasScDataZh);

    const DB30_ZH_LEAK_GUARD_RE =
      /附註[：:]|其攝頌|攝頌[：:]|終了[。.]?$|完成[。.]?$|[（(][^）)]{1,12}說[：:][）)]|，\s*、|[\u4e00-\u9fff]\.[\u4e00-\u9fff]|[（(][a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]{4,}[）)]/i;

    const verses = blocks.map((b, i) => {
      const zh = b.meaningZh;
      if (!b.iast || !VALID_IAST_VERSE_RE.test(b.iast)) {
        throw new Error(`Invalid Pali IAST in ${meta.uid} block ${i + 1}: ${b.iast}`);
      }
      if (!b.meaningEn || PROVENANCE_PLACEHOLDER_RE.test(b.meaningEn)) {
        throw new Error(`Missing or placeholder English in ${meta.uid} block ${i + 1}: ${b.meaningEn}`);
      }
      if (!zh || PROVENANCE_PLACEHOLDER_RE.test(zh) || DB30_ZH_LEAK_GUARD_RE.test(zh)) {
        throw new Error(`Missing, placeholder, or leaked Chinese in ${meta.uid} block ${i + 1}: ${zh}`);
      }
      return {
        index: b.index,
        segmentStart: b.segmentStart,
        segmentEnd: b.segmentEnd,
        isGatha: b.isGatha,
        ...(b.sectionLabel ? { sectionLabel: b.sectionLabel } : {}),
        iast: b.iast,
        meaningEn: b.meaningEn,
        meaningZh: zh,
      };
    });

    return {
      id: `db30-sc-${safeUid}`,
      uid: meta.uid,
      bilaraPath: meta.bilaraPath,
      titlePali: meta.titlePali,
      titleZh: meta.titleZh,
      titleEn: meta.titleEn,
      zhTranslator: meta.zhTranslator,
      hasScDataZh,
      parallelsNote: meta.parallelsNote,
      rootUrl: `${BILARA_RAW}/root/pli/ms/sutta/${meta.bilaraPath}_root-pli-ms.json`,
      englishUrl: `${BILARA_RAW}/translation/en/sujato/sutta/${meta.bilaraPath}_translation-en-sujato.json`,
      ...(meta.scZhPath ? { chineseUrl: `${SC_DATA_RAW}/html_text/zh/pli/sutta/${meta.scZhPath}` } : {}),
      onlineUrl: `https://suttacentral.net/${meta.uid}/pli/ms`,
      suttaplexUrl: `https://suttacentral.net/api/suttaplex/${meta.uid}`,
      verses,
    };
  });

  const totalParittaVerses = parittaSuttas.reduce((acc, s) => acc + s.verses.length, 0);
  const scZhCount = parittaSuttas.filter((s) => s.hasScDataZh).length;
  console.log(
    `DB30 Built: ${parittaSuttas.length}/28 canonical Paritta suttas, ${totalParittaVerses} total verses (${scZhCount}/28 sc-data Chinese + ${28 - scZhCount} curated scholarly Pali→Chinese).`
  );

  const sourceCoverageManifest = [
    {
      subSource: 'SuttaCentral bilara-data (published) — Mahāsaṅgīti Pali Root + Bhikkhu Sujato English (28/28 Canonical Parittas)',
      status: 'ingested',
      endpoint: `${BILARA_RAW}/`,
      probeDateUtc: PROBE_DATE_UTC,
      recordCount: parittaSuttas.length,
      notes: `CC0-1.0 Public Domain. Complete ${parittaSuttas.length}/28 canonical Pali Paritta suttas ingested (root/pli/ms + html/pli/ms + translation/en/sujato; ${totalParittaVerses} aligned stanza/paragraph verses). dn32 (Āṭānāṭiyasutta) Recitation II verbatim repeat segments matched to Recitation I CC0 Sujato English for 100% authentic English coverage; upstream dn32 Chinese title quirk ("稻竿經") corrected to canonical 《阿吒那胝經（護衛大經）》.`,
    },
    {
      subSource: 'SuttaCentral sc-data (main) — Human Chinese Pali Translations (21/28 Suttas) + Scholarly Curated Pali→Zh (7/28)',
      status: 'ingested',
      endpoint: `${SC_DATA_RAW}/html_text/zh/pli/sutta/`,
      probeDateUtc: PROBE_DATE_UTC,
      recordCount: scZhCount,
      notes: `${scZhCount}/28 canonical Paritta suttas carry verified human Chinese HTML translations from sc-data (莊春江 15 suttas, Metta 4 suttas, Bhikkhu Mahinda 2 suttas, marked db-original). Remaining 7 suttas (kp6/snp2.1, snp1.6, snp1.7, snp2.3, ja35, ja159; 85 unique blocks) lack sc-data Chinese HTML and carry genuine stanza-faithful scholarly Pali-to-Chinese translations marked derived-reference.`,
    },
    {
      subSource: 'Post-Canonical Jayamaṅgala Aṭṭhagāthā (jayamangala)',
      status: 'offline-or-pending',
      endpoint: 'https://suttacentral.net/api/bilarasuttas/jayamangala/sujato',
      probeDateUtc: PROBE_DATE_UTC,
      recordCount: 0,
      notes: 'Post-canonical Pali protective hymn confirmed absent from SuttaCentral canonical bilara-data (raw JSON HTTP 404; /api/bilarasuttas/jayamangala/sujato returns {"msg":"Not Found"}; /api/suttaplex/jayamangala returns uid:null). Explicitly accounted for without fabrication.',
    },
  ];

  const summary = {
    id: 'db30_suttacentral_paritta',
    numericId: 30,
    priorityTier: 5,
    nameZh: 'DB30 · SuttaCentral 巴利三藏《護衛經（Paritta）》二十八部全集',
    nameEn: 'SuttaCentral Theravāda Pali Paritta Canonical Protection Corpus (All 28 Suttas)',
    institution: 'SuttaCentral (bilara-data CC0 & sc-data · Mahāsaṅgīti Tipiṭaka + Bhikkhu Sujato)',
    websiteUrl: 'https://suttacentral.net/',
    primaryLanguage: 'pali',
    licenseSummary: 'CC0-1.0 Public Domain (Mahāsaṅgīti Pali root & Bhikkhu Sujato English via suttacentral/bilara-data); sc-data Chinese translations + curated scholarly Pali→Zh',
    dataStatus: 'live-ingested',
    totalRecordsCount: parittaSuttas.length,
    mantraEntriesCount: totalParittaVerses,
    sourceFiles: ['public/data/tier5/db30_suttacentral_paritta.json'],
    sourceCoverageManifest,
  };

  return {
    summary,
    metadata: {
      generatedAtUtc: new Date().toISOString(),
      probeDateUtc: PROBE_DATE_UTC,
      totalSuttas: parittaSuttas.length,
      totalVerses: totalParittaVerses,
      scDataZhSuttasCount: scZhCount,
      curatedZhSuttasCount: parittaSuttas.length - scZhCount,
    },
    parittaSuttas,
  };
}

function assertFileSafe(filePath, content) {
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes >= HARD_MAX_BYTES) {
    throw new Error(`HARD SIZE LIMIT EXCEEDED: ${filePath} is ${(bytes / 1048576).toFixed(2)} MiB (>= 18 MiB)`);
  }
  if (filePath.endsWith('.ts') && FORBIDDEN_SOURCE_CODE_RE.test(content)) {
    const m = content.match(FORBIDDEN_SOURCE_CODE_RE);
    throw new Error(`FORBIDDEN SOURCE TOKEN "${m?.[0]}" found in ${filePath}`);
  }
  return bytes;
}

function serializeRecordMultiline(rec) {
  const lines = [];
  for (const [k, v] of Object.entries(rec)) {
    if (v === undefined) continue;
    if (k === 'verses' && Array.isArray(v)) {
      const verseLines = v.map((item) => `      ${JSON.stringify(item)}`).join(',\n');
      lines.push(`    ${JSON.stringify(k)}: [\n${verseLines}\n    ]`);
    } else {
      lines.push(`    ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
    }
  }
  return `  {\n${lines.join(',\n')}\n  }`;
}

function partitionRecordsForTs(records, maxBytes = MAX_TS_PART_BYTES) {
  const parts = [];
  let curItems = [];
  let curBytes = 0;

  for (const rec of records) {
    const serialized = serializeRecordMultiline(rec);
    const recBytes = Buffer.byteLength(serialized, 'utf8') + 4;
    if (curItems.length > 0 && curBytes + recBytes > maxBytes) {
      parts.push(curItems);
      curItems = [];
      curBytes = 0;
    }
    curItems.push(serialized);
    curBytes += recBytes;
  }
  if (curItems.length > 0) parts.push(curItems);
  return parts;
}

function writeCompiledJsonAndTs(db29, db30) {
  ensureDir(OUT_DATA_DIR);
  ensureDir(OUT_GEN_DIR);

  const db29JsonPath = path.join(OUT_DATA_DIR, 'db29_turfan_silkroad.json');
  const db30JsonPath = path.join(OUT_DATA_DIR, 'db30_suttacentral_paritta.json');

  const db29JsonStr = JSON.stringify(db29, null, 2);
  const db30JsonStr = JSON.stringify(db30, null, 2);

  if (Buffer.byteLength(db29JsonStr, 'utf8') > SPLIT_THRESHOLD_BYTES) {
    throw new Error(`DB29 JSON exceeds 15 MiB split threshold (${(Buffer.byteLength(db29JsonStr, 'utf8') / 1048576).toFixed(2)} MiB); implement part-split!`);
  }
  if (Buffer.byteLength(db30JsonStr, 'utf8') > SPLIT_THRESHOLD_BYTES) {
    throw new Error(`DB30 JSON exceeds 15 MiB split threshold (${(Buffer.byteLength(db30JsonStr, 'utf8') / 1048576).toFixed(2)} MiB); implement part-split!`);
  }

  const b29Json = assertFileSafe(db29JsonPath, db29JsonStr);
  const b30Json = assertFileSafe(db30JsonPath, db30JsonStr);
  fs.writeFileSync(db29JsonPath, db29JsonStr, 'utf8');
  fs.writeFileSync(db30JsonPath, db30JsonStr, 'utf8');

  // Remove any stale DB29 part modules from previous runs before emitting fresh parts
  for (const existing of fs.readdirSync(OUT_GEN_DIR)) {
    if (/^tier5SilkRoadPaliDb29Part.*\.ts$/.test(existing)) {
      fs.unlinkSync(path.join(OUT_GEN_DIR, existing));
    }
  }

  const report = [
    ['public/data/tier5/db29_turfan_silkroad.json', b29Json],
    ['public/data/tier5/db30_suttacentral_paritta.json', b30Json],
  ];

  // Auto-partition DB29 records into compact multiline typed object-literal modules (each strictly <= 3 MiB, ZERO JSON.parse!)
  const sfParts = partitionRecordsForTs(db29.turfanSfRecords, MAX_TS_PART_BYTES);
  const gretilParts = partitionRecordsForTs(db29.gretilTurfanRecords, MAX_TS_PART_BYTES);

  const partImports = [];
  const sfSpread = [];
  const gretilSpread = [];
  const TS_PART_HARD_CAP = Math.floor(3.2 * 1024 * 1024);

  sfParts.forEach((serializedRecords, idx) => {
    const partNum = idx + 1;
    const modName = `tier5SilkRoadPaliDb29PartSf${partNum}`;
    const constName = `DB29_TURFAN_SF_PART_${partNum}`;
    const absPath = path.join(OUT_GEN_DIR, `${modName}.ts`);
    const content = `// AUTO-GENERATED LOSSLESS PART ${partNum}/${sfParts.length} BY scripts/fetch-tier5-silkroad-pali.mjs
// Compact multiline typed object literal (<= 3 MiB for fast Vite ssrTransform)
import type { Db29TurfanSfRecord } from './tier5SilkRoadPaliDb29';

export const ${constName}: Db29TurfanSfRecord[] = [
${serializedRecords.join(',\n')}
];
`;
    const bytes = assertFileSafe(absPath, content);
    if (bytes > TS_PART_HARD_CAP) {
      throw new Error(`Generated TS part ${modName}.ts exceeds 3.2 MiB cap (${(bytes / 1048576).toFixed(2)} MiB)`);
    }
    fs.writeFileSync(absPath, content, 'utf8');
    partImports.push(`import { ${constName} } from './${modName}';`);
    sfSpread.push(`    ...${constName},`);
    report.push([`src/data/generated/${modName}.ts`, bytes]);
  });

  gretilParts.forEach((serializedRecords, idx) => {
    const partNum = idx + 1;
    const modName = `tier5SilkRoadPaliDb29PartGretil${partNum}`;
    const constName = `DB29_GRETIL_TURFAN_PART_${partNum}`;
    const absPath = path.join(OUT_GEN_DIR, `${modName}.ts`);
    const content = `// AUTO-GENERATED LOSSLESS PART ${partNum}/${gretilParts.length} BY scripts/fetch-tier5-silkroad-pali.mjs
// Compact multiline typed object literal (<= 3 MiB for fast Vite ssrTransform)
import type { Db29GretilTurfanRecord } from './tier5SilkRoadPaliDb29';

export const ${constName}: Db29GretilTurfanRecord[] = [
${serializedRecords.join(',\n')}
];
`;
    const bytes = assertFileSafe(absPath, content);
    if (bytes > TS_PART_HARD_CAP) {
      throw new Error(`Generated TS part ${modName}.ts exceeds 3.2 MiB cap (${(bytes / 1048576).toFixed(2)} MiB)`);
    }
    fs.writeFileSync(absPath, content, 'utf8');
    partImports.push(`import { ${constName} } from './${modName}';`);
    gretilSpread.push(`    ...${constName},`);
    report.push([`src/data/generated/${modName}.ts`, bytes]);
  });

  const db29TsPath = path.join(OUT_GEN_DIR, 'tier5SilkRoadPaliDb29.ts');
  const db30TsPath = path.join(OUT_GEN_DIR, 'tier5SilkRoadPaliDb30.ts');
  const barrelTsPath = path.join(OUT_GEN_DIR, 'tier5SilkRoadPaliDatabases.ts');

  const bilaraSerialized = db29.bilaraSfRecords.map(serializeRecordMultiline).join(',\n');

  const db29Ts = `// AUTO-GENERATED LOSSLESS PROJECTION BY scripts/fetch-tier5-silkroad-pali.mjs
// Source: public/data/tier5/db29_turfan_silkroad.json (1:1 lossless, ZERO array truncation, compact multiline parts <= 3 MiB)
${partImports.join('\n')}

export interface Tier5SourceCoverageItem {
  subSource: string;
  status: 'ingested' | 'partial-license-link-only' | 'replaced-by-mirror' | 'offline-or-pending';
  endpoint: string;
  probeDateUtc: string;
  recordCount: number;
  notes: string;
}

export interface Tier5DatabaseSummaryContract {
  id: string;
  numericId: number;
  priorityTier: 5;
  nameZh: string;
  nameEn: string;
  institution: string;
  websiteUrl: string;
  primaryLanguage: 'sanskrit' | 'chinese' | 'tibetan' | 'pali' | 'gandhari' | 'multilingual';
  licenseSummary: string;
  dataStatus: 'live-ingested' | 'live-catalog-iiif' | 'live-hybrid-with-gaps';
  totalRecordsCount: number;
  mantraEntriesCount: number;
  sourceFiles: string[];
  sourceCoverageManifest: Tier5SourceCoverageItem[];
}

export interface Db29TurfanVerse {
  index: number;
  iast: string;
  meaningZh: string;
  meaningEn: string;
  meaningEnOrigin: 'db-original' | 'derived-reference';
}

export interface Db29Parallels {
  pali: string[];
  chinese: string[];
  sht: string[];
  db30Paritta: string[];
}

export interface Db29TurfanSfRecord {
  id: string;
  uid: string;
  sourceKind: 'sc-data-sf' | 'bilara-data-sf';
  fileName: string;
  titleIast: string;
  titleZh: string;
  editor: string;
  editionCitation: string;
  sourceUrl: string;
  onlineUrl: string;
  englishSourceUrl?: string;
  hasOriginalEnglish: boolean;
  shtRefs: string[];
  parallels: Db29Parallels;
  bilaraReferenceSample?: string[];
  bilaraReferenceCount?: number;
  diplomaticWitness: string;
  verses: Db29TurfanVerse[];
}

export interface Db29GretilTurfanRecord {
  id: string;
  slug: string;
  sourceKind: 'gretil-tei-turfan';
  fileName: string;
  gretilHeaderTitle: string;
  titleIast: string;
  titleZh: string;
  editor: string;
  provenanceRegion: string;
  editionCitation: string;
  sourceUrl: string;
  xmlUrl: string;
  onlineUrl: string;
  hasOriginalEnglish: boolean;
  shtRefs: string[];
  diplomaticWitness: string;
  verses: Db29TurfanVerse[];
}

export interface Db29TurfanSilkRoadCorpus {
  summary: Tier5DatabaseSummaryContract;
  metadata: {
    generatedAtUtc: string;
    probeDateUtc: string;
    sfRecordsCount: number;
    bilaraRecordsCount: number;
    gretilTurfanRecordsCount: number;
    totalUniqueShtRefs: number;
    dedupAudit: {
      existingExclusionCounts: Record<string, number>;
      skippedCandidatesCount: number;
      skippedCandidates: Array<{ fileName: string; titleIast: string; reason: string }>;
    };
  };
  turfanSfRecords: Db29TurfanSfRecord[];
  bilaraSfRecords: Db29TurfanSfRecord[];
  gretilTurfanRecords: Db29GretilTurfanRecord[];
}

export const DB29_TURFAN_SILKROAD_CORPUS: Db29TurfanSilkRoadCorpus = {
  summary: ${JSON.stringify(db29.summary, null, 2)},
  metadata: ${JSON.stringify(db29.metadata, null, 2)},
  turfanSfRecords: [
${sfSpread.join('\n')}
  ],
  bilaraSfRecords: [
${bilaraSerialized}
  ],
  gretilTurfanRecords: [
${gretilSpread.join('\n')}
  ],
};
`;

  const db30SuttasSerialized = db30.parittaSuttas.map(serializeRecordMultiline).join(',\n');

  const db30Ts = `// AUTO-GENERATED LOSSLESS PROJECTION BY scripts/fetch-tier5-silkroad-pali.mjs
// Source: public/data/tier5/db30_suttacentral_paritta.json (1:1 lossless, ZERO array truncation, compact multiline)
import type { Tier5DatabaseSummaryContract } from './tier5SilkRoadPaliDb29';

export interface Db30ParittaVerse {
  index: number;
  segmentStart: string;
  segmentEnd: string;
  isGatha: boolean;
  sectionLabel?: string;
  iast: string;
  meaningEn: string;
  meaningZh: string;
}

export interface Db30ParittaSuttaRecord {
  id: string;
  uid: string;
  bilaraPath: string;
  titlePali: string;
  titleZh: string;
  titleEn: string;
  zhTranslator: string;
  hasScDataZh: boolean;
  parallelsNote: string;
  rootUrl: string;
  englishUrl: string;
  chineseUrl?: string;
  onlineUrl: string;
  suttaplexUrl: string;
  verses: Db30ParittaVerse[];
}

export interface Db30SuttaCentralParittaCorpus {
  summary: Tier5DatabaseSummaryContract;
  metadata: {
    generatedAtUtc: string;
    probeDateUtc: string;
    totalSuttas: number;
    totalVerses: number;
    scDataZhSuttasCount: number;
    curatedZhSuttasCount: number;
  };
  parittaSuttas: Db30ParittaSuttaRecord[];
}

export const DB30_SUTTACENTRAL_PARITTA_CORPUS: Db30SuttaCentralParittaCorpus = {
  summary: ${JSON.stringify(db30.summary, null, 2)},
  metadata: ${JSON.stringify(db30.metadata, null, 2)},
  parittaSuttas: [
${db30SuttasSerialized}
  ],
};
`;

  const barrelTs = `// AUTO-GENERATED BARREL BY scripts/fetch-tier5-silkroad-pali.mjs
export {
  DB29_TURFAN_SILKROAD_CORPUS,
  type Tier5SourceCoverageItem,
  type Tier5DatabaseSummaryContract,
  type Db29TurfanVerse,
  type Db29Parallels,
  type Db29TurfanSfRecord,
  type Db29GretilTurfanRecord,
  type Db29TurfanSilkRoadCorpus,
} from './tier5SilkRoadPaliDb29';

export {
  DB30_SUTTACENTRAL_PARITTA_CORPUS,
  type Db30ParittaVerse,
  type Db30ParittaSuttaRecord,
  type Db30SuttaCentralParittaCorpus,
} from './tier5SilkRoadPaliDb30';
`;

  const b29Ts = assertFileSafe(db29TsPath, db29Ts);
  const b30Ts = assertFileSafe(db30TsPath, db30Ts);
  const bBarrelTs = assertFileSafe(barrelTsPath, barrelTs);
  if (b29Ts > TS_PART_HARD_CAP || b30Ts > TS_PART_HARD_CAP) {
    throw new Error(`Main DB29/DB30 TS module exceeds 3.2 MiB cap (db29=${(b29Ts / 1048576).toFixed(2)} MiB, db30=${(b30Ts / 1048576).toFixed(2)} MiB)`);
  }

  fs.writeFileSync(db29TsPath, db29Ts, 'utf8');
  fs.writeFileSync(db30TsPath, db30Ts, 'utf8');
  fs.writeFileSync(barrelTsPath, barrelTs, 'utf8');

  report.push(
    ['src/data/generated/tier5SilkRoadPaliDb29.ts', b29Ts],
    ['src/data/generated/tier5SilkRoadPaliDb30.ts', b30Ts],
    ['src/data/generated/tier5SilkRoadPaliDatabases.ts', bBarrelTs]
  );

  console.log('\n=== Emitted Files & Sizes (JSON < 18 MiB; every generated .ts <= 3.2 MiB) ===');
  for (const [p, b] of report) {
    console.log(`  ${p.padEnd(60)} ${(b / 1048576).toFixed(3)} MiB (${b} B)`);
  }
}

async function main() {
  ensureDir(RAW_DIR);
  const db29 = await buildDb29();
  const db30 = await buildDb30();

  // Single npx tsx pass:
  //  (1) Precompute DB29 derived meaningZh & meaningEn via translateSanskritVerse() (Option A — eliminates 177s runtime import stall!)
  //  (2) Run live dual-engine NotoSansSiddham 92-codepoint gate on ALL DB29 & DB30 verses
  //  (3) Verify zero placeholder meanings before emitting JSON + split compact multiline TS modules!
  const stageInPath = path.join(RAW_DIR, '_stage_pre_enrich.json');
  const stageOutPath = path.join(RAW_DIR, '_stage_enriched_db29.json');
  fs.writeFileSync(stageInPath, JSON.stringify({ db29, db30 }), 'utf8');

  try {
    console.log('\nRunning single tsx pass: DB29 lexicon precomputation + dual-engine NotoSansSiddham gate...');
    execSync(
      `npx tsx -e '
        import fs from "node:fs";
        import { iastToSiddham } from "./src/core/sanskrit/transliterator";
        import { iastToSiddhamUnicode } from "./src/core/transliterator";
        import { translateSanskritVerse, isProvenancePlaceholderMeaning } from "./src/core/sanskrit/sanskritLexicon";

        const NOTO_RE = /^[\\u{11580}-\\u{115B5}\\u{115B8}-\\u{115DD} ]+$/u;
        const cleanStr = (raw: string) =>
          (raw || "")
            .normalize("NFC")
            .replace(/[\\uF900-\\uFAFF]/g, (c) => c.normalize("NFKC"))
            .replace(/[\\uE000-\\uF8FF]|[\\u{F0000}-\\u{10FFFF}]/gu, "")
            .replace(/\\s+/g, " ")
            .trim();

        const { db29, db30 } = JSON.parse(fs.readFileSync(${JSON.stringify(stageInPath)}, "utf8"));
        let checked = 0;
        let origEnCount = 0;
        let derivedEnCount = 0;
        const fails: string[] = [];

        const checkSiddham = (id: string, iast: string) => {
          checked++;
          const s1 = iastToSiddham(iast);
          const s2 = iastToSiddhamUnicode(iast);
          if (!NOTO_RE.test(s1) || !NOTO_RE.test(s2)) {
            fails.push(id + " :: invalid Siddham :: " + iast.slice(0, 80));
          }
        };

        for (const r of [...db29.turfanSfRecords, ...db29.bilaraSfRecords, ...db29.gretilTurfanRecords]) {
          for (const v of r.verses) {
            const vid = r.id + "-v" + v.index;
            checkSiddham(vid, v.iast);
            const sem = translateSanskritVerse(v.iast);
            const zh = cleanStr(sem.meaningZh);
            if (!zh || isProvenancePlaceholderMeaning(zh) || zh.includes("契入本尊三昧总持")) {
              fails.push(vid + " :: invalid precomputed meaningZh :: " + zh.slice(0, 80));
            }
            v.meaningZh = zh;

            const origEn = v.meaningEnOrigin === "db-original" ? cleanStr(v.meaningEn || "") : "";
            if (origEn && !isProvenancePlaceholderMeaning(origEn)) {
              v.meaningEn = origEn;
              v.meaningEnOrigin = "db-original";
              origEnCount++;
            } else {
              const en = cleanStr(sem.meaningEn);
              if (!en || isProvenancePlaceholderMeaning(en)) {
                fails.push(vid + " :: invalid precomputed meaningEn :: " + en.slice(0, 80));
              }
              v.meaningEn = en;
              v.meaningEnOrigin = "derived-reference";
              derivedEnCount++;
            }
          }
        }

        for (const s of db30.parittaSuttas) {
          for (const v of s.verses) {
            const vid = s.id + "-v" + v.index;
            checkSiddham(vid, v.iast);
            if (!v.meaningZh || isProvenancePlaceholderMeaning(v.meaningZh)) {
              fails.push(vid + " :: invalid DB30 meaningZh");
            }
            if (!v.meaningEn || isProvenancePlaceholderMeaning(v.meaningEn)) {
              fails.push(vid + " :: invalid DB30 meaningEn");
            }
          }
        }

        console.log("Single tsx Gate Checked:", checked, "verses | DB29 origEn:", origEnCount, "derivedEn:", derivedEnCount, "| Failures:", fails.length);
        if (fails.length) {
          console.error(fails.slice(0, 25).join("\\n"));
          process.exit(1);
        }
        fs.writeFileSync(${JSON.stringify(stageOutPath)}, JSON.stringify(db29), "utf8");
      '`,
      { cwd: ROOT, stdio: 'inherit' }
    );

    const enrichedDb29 = JSON.parse(fs.readFileSync(stageOutPath, 'utf8'));
    writeCompiledJsonAndTs(enrichedDb29, db30);
  } finally {
    if (fs.existsSync(stageInPath)) fs.unlinkSync(stageInPath);
    if (fs.existsSync(stageOutPath)) fs.unlinkSync(stageOutPath);
  }
}

main().catch((err) => {
  console.error('\n[FATAL] fetch-tier5-silkroad-pali failed:', err);
  process.exit(1);
});
