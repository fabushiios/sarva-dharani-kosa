#!/usr/bin/env node
/**
 * Category V Deep Expansion — DB14 (University of Tokyo Sanskrit Manuscripts, All 525 MSS)
 *
 * Fetches ALL 525 IIIF manifests from University of Tokyo General Library Sanskrit MSS
 * (https://dzkimgs.l.u-tokyo.ac.jp/iiif/skt2020/collection3.json), parses IIIF v2 canvases &
 * both top-level and composite `item*_(title|rubric|finalRubric|explicit)` metadata, applies a
 * hardened philological Matsunami IAST sanitizer, deduplicates cleanly against read-only baseline
 * `public/data/tier4/db14_utokyo_skt.json`, and emits:
 *   - Raw cache: `data/raw/tier5/cat5/db14/collection3.json` + 525 `ms_<slug>.json`
 *   - Compiled JSON(s): `public/data/tier5/cat5_db14_utokyo_ext*.json` (< 18 MiB, split @ 15 MiB)
 *   - Lossless TS projection(s): `src/data/generated/category5Db14*.ts` (< 18 MiB, split @ 15 MiB)
 *
 * Conforms strictly to `.agents/teamwork/sub_orch_m5_cat5_deep/SCOPE.md` §A and §B.4.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const COLLECTION_URL = 'https://dzkimgs.l.u-tokyo.ac.jp/iiif/skt2020/collection3.json';
const RAW_CACHE_DIR = path.join(REPO_ROOT, 'data', 'raw', 'tier5', 'cat5', 'db14');
const BASELINE_DB14_JSON = path.join(REPO_ROOT, 'public', 'data', 'tier4', 'db14_utokyo_skt.json');
const PUBLIC_TIER5_DIR = path.join(REPO_ROOT, 'public', 'data', 'tier5');
const GENERATED_TS_DIR = path.join(REPO_ROOT, 'src', 'data', 'generated');

const SPLIT_THRESHOLD_BYTES = 15 * 1024 * 1024;
const HARD_MAX_BYTES = 18 * 1024 * 1024;

const FETCH_CONCURRENCY = 8;
const FETCH_TIMEOUT_MS = 30_000;
const FETCH_MAX_RETRIES = 5;

const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
};

/* ============================================================================
 * Strict Philological & Data Hygiene Regexes (Aligned With All 6 Unit Suites)
 * ========================================================================== */

const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u;
const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const BMP_COMPAT_RE = /[\uF900-\uFAFF]/;
const UNRESOLVED_GAIJI_RE = /#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/;

const VALID_IAST_VERSE_RE =
  /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/;

const NOTO_SANS_SIDDHAM_VALID_RE = /^[\u{11580}-\u{115B5}\u{115B8}-\u{115DD} ]+$/u;

const UNICODE_ENGLISH_LEAK_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:the|and|with|from|this|that|section|chapter|folio|edition|page|translated|sanskrit|tibetan|manuscript|homage|protect|grant|pacify|illness|untimely|death|defeating|buddhas|sentient|beings|accomplish|blessed|awakened|please|remember|rigveda|similar|rhetorical|structure|dieser|zitiert)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])/i;

const ENGLISH_PROSE_STOPWORD_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:the|from|and|with|your|you|this|that|into|upon|within|between|without|through|throughout|them|who|every|whatever|protect|grant|peace|pacify|illness|untimely|death|wrong|path|perils|unpleasing|mind|license|website|copyright|owners|seize|pull|bind|kill|spirits|summon|burn|blaze|move|shake|accept|flower|evildoers|noose|implore|wherever|arisen|practitioner|commands|charnel|grounds|pleasure|delights|worshiped|adorned|defeating|homage|perfect|buddhas|just|like|have|well-being|look|save|emancipate|sufferings|sentient|beings|please|enter|control|entire|remain|flow|toss|lotus|water|holder|treasury|unfold|expand|throne|purity|purify|accomplishment|remember|discord|sow|similar|rhetorical|structure|dieser|zitiert|zweite)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])/i;

// Carefully excludes valid Sanskrit words (`buddha`, `bodhisattva`, `tantra`, `sutra`, `mitra`, `same`, `no`)
const UTOKYO_EDITORIAL_ENGLISH_RE =
  /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])(?:see\s+nos?\.?|contents|note\s+book|for\s+details|here\s+ends|not\s+completed|then\s+follows|commencing|different\s+from|leaf\s+of\s+paper|belongs?\s+to|no\s+date|rest\s+(?:are|is)\s+missing|wogihara|eggeling|bendall|matsunami|catalogue|catalog|manuscripts?|leaves|folios?|written\s+by|missing|incomplete|incomplete\.|same\s+as|cf\.|v\.l\.|etc\.?|follows|following|begins|ends|after\s+gāthās|not\s+clear|wanting|illegible|damaged|blank|collated|edited|published|appendix|fragment|fragments|verses?\s+only|lines?\s+missing|no\s+title|untitled|see\s+above|see\s+below)(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ])/i;

const BOILERPLATE_RE =
  /\b(?:Based on|Input by|COPYRIGHT|Creative Commons|Final Rubric|Subject\(s\):|miniature|This text has been|All rights reserved|Permanent link)\b|https?:\/\/|\bfunction\s*\(|\$\(\s*["']/i;

const NON_SANSKRIT_BOILERPLATE_RE =
  /\b(?:no\s+data\s+available|this\s+gretil\s+text|based\s+on\s+the\s+ed|bsed\s+on\s+the\s+ed|input\s+by\s+|copyright\s+and\s+terms|creative\s+commons|all\s+rights\s+reserved|this\s+text\s+has\s+been\s+prepared|text\s+converted\s+to\s+unicode|this\s+file\s+is\s+to\s+be\s+used|pagination\s+of|sutra\s+section,\s*text\s+no|www\.uwest\.edu|gretil\.sub\.uni-goettingen\.de|permanent\s+link\s+http|permlink\.php|diacritica-help|multibyte\s+sequence|^s\.n\.\s*book\s*links|source\s*:\s*hidas|tibetan\s*:\s*d\s*\d+|nak\s+accession\s+number|^cf\.\s*nbt|^ms\s*:\s*atha\s*\?|elder,\s*g\.r\.|the\s+saṃpuṭa\s+tantra\s*:\s*edition|unpublished\s+ph\.\s*d\.|this\s+mantra\s+is\s+also\s+found\s+in|bhaiṣajya\s+vastu\s+from\s+vinaya\s+vastu|dutt\s+supplies|better\s+understand|dissolved\s+from\s+here|derived\s+from\s+rudrapriya|and\s+rigveda|ist\s+auch\s+als|zitiert\s+in|bźin\s+du\s+spyod)\b|^end\s+of\s+file$|^mpvv\s*=|^##\s*=|^§\s*=/i;

const ENCODING_SIGLUM_LEAK_RE =
  /(?:(?<=\s|^)\.[tdnrsmlh]|~n|\^n|"s|`s|-i\b|\+[a-z]|(?<![a-zA-Z])[A-Z]{2,}(?![a-z])|r-i)/;

const EWTS_LEAK_RE =
  /\bye\s+ṅharmā\b|\bsarba|\bbidyā|\bbadzra/i;
const EWTS_CASE_LEAK_RE = /\boM\b|hU~M|\bswA\b|\bphaT\b/;

const BANNED_FALLBACK_RE =
  /sarva-tathāgata-hṛdaya-dhāraṇī svāhā|munimuni mahāmuni śākyamuni|oṃ namo bhagavate svāhā/i;

const SANSKRIT_LETTER_CLASS = 'a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ';
const SANSKRIT_WORD_3_RE = new RegExp(`[${SANSKRIT_LETTER_CLASS}]{3,}`);
const SANSKRIT_VOWEL_RE = /[aāiīuūṛṝḷḹeēoō]/i;
const SANSKRIT_DIACRITIC_RE = /[āīūṛṝḷḹṃḥṅñṭḍṇśṣ]/i;
const CANONICAL_SANSKRIT_RUBRIC_RE =
  /(?<![a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])(?:oṃ|om|namo|namaḥ|namas|iti|atha|evaṃ|evam|svasti|śubhaṃ|śubham|samāpta|samapta|siddham|buddha|dharma|saṃgha|tadyathā|svāhā|hūṃ|vajra|mahā|sarva|bhagav[aā]|tathāgata|bodhisattva|stotra|tantra|sūtra|dhāraṇī|mantra|paṭala|parivarta)(?![a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])/i;

/* ============================================================================
 * Built-in Dual NotoSansSiddham 92-Codepoint Mirror (Production Parity Gate)
 * ========================================================================== */

const SIDDHAM_VIRAMA = '\u{115BF}';
const SIDDHAM_INDEP_VOWELS = {
  ai: '\u{1158B}',
  au: '\u{1158D}',
  ā: '\u{11581}',
  ī: '\u{11583}',
  ū: '\u{11585}',
  ṝ: '\u{11587}',
  ḹ: '\u{11589}',
  ṛ: '\u{11586}',
  ḷ: '\u{11588}',
  a: '\u{11580}',
  i: '\u{11582}',
  u: '\u{11584}',
  e: '\u{1158A}',
  o: '\u{1158C}',
};
const SIDDHAM_MATRAS = {
  ai: '\u{115B9}',
  au: '\u{115BB}',
  ā: '\u{115AF}',
  ī: '\u{115B1}',
  ū: '\u{115B3}',
  ṝ: '\u{115B5}',
  ḹ: '\u{115BF}\u{115A9}\u{115B5}',
  ṛ: '\u{115B4}',
  ḷ: '\u{115BF}\u{115A9}\u{115B4}',
  a: '',
  i: '\u{115B0}',
  u: '\u{115B2}',
  e: '\u{115B8}',
  o: '\u{115BA}',
};
const SIDDHAM_CONSONANTS = {
  kh: '\u{1158F}',
  gh: '\u{11591}',
  ch: '\u{11594}',
  jh: '\u{11596}',
  ṭh: '\u{11599}',
  ḍh: '\u{1159B}',
  th: '\u{1159E}',
  dh: '\u{115A0}',
  ph: '\u{115A3}',
  bh: '\u{115A5}',
  k: '\u{1158E}',
  g: '\u{11590}',
  ṅ: '\u{11592}',
  c: '\u{11593}',
  j: '\u{11595}',
  ñ: '\u{11597}',
  ṭ: '\u{11598}',
  ḍ: '\u{1159A}',
  ṇ: '\u{1159C}',
  t: '\u{1159D}',
  d: '\u{1159F}',
  n: '\u{115A1}',
  p: '\u{115A2}',
  b: '\u{115A4}',
  m: '\u{115A6}',
  y: '\u{115A7}',
  r: '\u{115A8}',
  l: '\u{115A9}',
  ḻ: '\u{115A9}',
  v: '\u{115AA}',
  ś: '\u{115AB}',
  ṣ: '\u{115AC}',
  s: '\u{115AD}',
  h: '\u{115AE}',
};
const VOWEL_KEYS = Object.keys(SIDDHAM_INDEP_VOWELS).sort((a, b) => b.length - a.length);
const CONSONANT_KEYS = Object.keys(SIDDHAM_CONSONANTS).sort((a, b) => b.length - a.length);

function iastToSiddhamStrictMirror(rawInput) {
  let input = String(rawInput || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/ē/g, 'e')
    .replace(/ō/g, 'o')
    .replace(/ḷ(?=[aāiīuūṛṝeo])/g, 'ḻ')
    .replace(/f/g, 'ph')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/q/g, 'k')
    .replace(/x/g, 'kṣ');

  let out = '';
  let i = 0;
  let afterConsonant = false;

  while (i < input.length) {
    const rest = input.slice(i);
    if (rest.startsWith('||') || rest.startsWith('//')) {
      if (afterConsonant) {
        out += SIDDHAM_VIRAMA;
        afterConsonant = false;
      }
      out += ' \u{115C3} ';
      i += 2;
      continue;
    }
    if (rest.startsWith('|') || rest.startsWith('/')) {
      if (afterConsonant) {
        out += SIDDHAM_VIRAMA;
        afterConsonant = false;
      }
      out += ' \u{115C2} ';
      i += 1;
      continue;
    }
    if (rest[0] === "'" || rest[0] === '’') {
      if (afterConsonant) {
        out += SIDDHAM_VIRAMA;
        afterConsonant = false;
      }
      i += 1;
      continue;
    }
    if (rest.startsWith('m\u0310')) {
      afterConsonant = false;
      out += '\u{115BC}';
      i += 2;
      continue;
    }
    if (rest[0] === 'ṃ' || rest[0] === 'ṁ') {
      afterConsonant = false;
      out += '\u{115BD}';
      i += 1;
      continue;
    }
    if (rest[0] === 'ḥ') {
      afterConsonant = false;
      out += '\u{115BE}';
      i += 1;
      continue;
    }

    let matchedVowel = null;
    for (const v of VOWEL_KEYS) {
      if (rest.startsWith(v)) {
        matchedVowel = v;
        break;
      }
    }
    if (matchedVowel) {
      if (afterConsonant) {
        out += SIDDHAM_MATRAS[matchedVowel];
        afterConsonant = false;
      } else {
        out += SIDDHAM_INDEP_VOWELS[matchedVowel];
      }
      i += matchedVowel.length;
      continue;
    }

    let matchedConsonant = null;
    for (const c of CONSONANT_KEYS) {
      if (rest.startsWith(c)) {
        matchedConsonant = c;
        break;
      }
    }
    if (matchedConsonant) {
      if (afterConsonant) {
        out += SIDDHAM_VIRAMA;
      }
      out += SIDDHAM_CONSONANTS[matchedConsonant];
      afterConsonant = true;
      i += matchedConsonant.length;
      continue;
    }

    if (afterConsonant) {
      out += SIDDHAM_VIRAMA;
      afterConsonant = false;
    }
    out += ' ';
    i += 1;
  }

  if (afterConsonant) {
    out += SIDDHAM_VIRAMA;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/* ============================================================================
 * Universal String & Matsunami IAST Sanitization Helpers
 * ========================================================================== */

function decodeHtmlEntities(str) {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      if (cp < 0x20 || (cp >= 0xd800 && cp <= 0xf8ff) || cp >= 0xf0000) return ' ';
      return String.fromCodePoint(cp);
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      if (cp < 0x20 || (cp >= 0xd800 && cp <= 0xf8ff) || cp >= 0xf0000) return ' ';
      return String.fromCodePoint(cp);
    });
}

function cleanMetaString(raw) {
  if (raw == null) return '';
  let s = String(raw).normalize('NFC');
  s = decodeHtmlEntities(s);
  s = s.replace(/<[^>]+>/g, ' ');
  s = s.replace(/\uF141/g, '\u0310');
  s = s.replace(/[\uF900-\uFAFF]/g, (c) => c.normalize('NFKC'));
  s = s.replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '');
  s = s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
  s = s.replace(UNRESOLVED_GAIJI_RE, '');
  s = s.replace(/[\x00-\x1f\x7f\uFEFF\u00AD\u200B-\u200D]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function extractIiifText(val) {
  if (val == null) return '';
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) {
    return val.map(extractIiifText).filter(Boolean).join(' ');
  }
  if (typeof val === 'object') {
    if (Array.isArray(val.en) && val.en.length > 0) return val.en.map(extractIiifText).join(' ');
    if (Array.isArray(val.none) && val.none.length > 0) return val.none.map(extractIiifText).join(' ');
    for (const v of Object.values(val)) {
      const txt = extractIiifText(v);
      if (txt) return txt;
    }
  }
  return String(val);
}

const SANSKRIT_LIKE_CHAR_RE = /[a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣâîûêôĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢÂÎÛÊÔ]/;
const BOLD_SANSKRIT_OPENING_RE =
  /^(?:\(\d+[ab]\d*\)\s*)?(?:o[mṃṁ](?=\s|$)|namaḥ|namo|iti\s+śrī)/i;
const BOLD_EDITORIAL_KEYWORD_RE =
  /\b(?:See\s+No\.?|Note\s+Book|Matsunami|Here\s+ends|Contents|For\s+details|Begins|Ends|Wogihara|Bendall|Eggeling|Mitra|manuscript|leaf|folio)\b/i;
const BRACKET_ENGLISH_ABBR_RE =
  /^(?:ed|no|cf|id|ms|p|f|v|new|red|see|end|fol|or|sic|om|add|var|ff|ch|pt|pp)$/i;

/**
 * When stripping an inline `<b>...</b>` or editorial `(...)` tag sandwiched directly between
 * Sanskrit letters (e.g. `na(for na)ra-siṃho`, `nānā-śā(163b1)stra`) or between a Sanskrit letter
 * and a compound hyphen (e.g. `vācya-(1b2)mānaṃ`, `ārya-kāra-cakra<b>...</b>-mahāyāna-sūtra`),
 * return `''` so the surrounding word/compound is never split; otherwise return `' '`.
 */
function inlineStripReplacement(str, offset, fullLen) {
  const prevCh = offset > 0 ? str[offset - 1] : '';
  const nextCh = offset + fullLen < str.length ? str[offset + fullLen] : '';
  const prevSkt = SANSKRIT_LIKE_CHAR_RE.test(prevCh);
  const nextSkt = SANSKRIT_LIKE_CHAR_RE.test(nextCh);
  if ((prevSkt && nextSkt) || (prevSkt && nextCh === '-') || (prevCh === '-' && nextSkt)) {
    return '';
  }
  return ' ';
}

/**
 * Hardened philological Matsunami IAST sanitizer for University of Tokyo Sanskrit MSS.
 * Returns empty string if input has no authentic Sanskrit or fails ANY hygiene/Siddhaṃ gate.
 */
function sanitizeUtokyoSanskritIast(raw) {
  if (!raw || typeof raw !== 'string') return '';

  // Step 0: NFC + decode entities + remove PUA/compat/surrogates/gaiji/control chars
  let s = raw.normalize('NFC');
  s = decodeHtmlEntities(s);
  s = s.replace(/\uF141/g, '\u0310');
  s = s.replace(/[\uF900-\uFAFF]/g, (c) => c.normalize('NFKC'));
  s = s.replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '');
  s = s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
  s = s.replace(UNRESOLVED_GAIJI_RE, '');
  s = s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uFEFF\u00AD\u200B-\u200D]/g, ' ');

  // Step 1: Surgical <b>...</b> handling
  // Unwrap ONLY when inner text (after stripping leading [...]) begins with authentic Sanskrit
  // opening (recovers MS 0470 & MS 0488); remove all other <b>...</b> editorial blocks cleanly
  // (joining without space when sandwiched between Sanskrit letters or a Sanskrit letter and '-').
  s = s.replace(/<b\b[^>]*>([\s\S]*?)<\/b>/gi, (full, innerRaw, offset, str) => {
    const inner = innerRaw.replace(/<[^>]+>/g, ' ').trim();
    const innerNoLead = inner.replace(/^(?:\[[^\]]*\]\s*)+/, '').trim();
    if (
      innerNoLead &&
      BOLD_SANSKRIT_OPENING_RE.test(innerNoLead) &&
      !BOLD_EDITORIAL_KEYWORD_RE.test(innerNoLead)
    ) {
      return ` ${inner} `;
    }
    return inlineStripReplacement(str, offset, full.length);
  });
  // Unclosed <b...> tail (e.g. MS 0443)
  s = s.replace(/<b\b[^>]*>[^<]*$/gi, ' ');
  // Any remaining HTML tags
  s = s.replace(/<[^>]+>/g, ' ');

  // Step 2: Strip unbolded Matsunami editorial prefixes, cross-references, and Latin `etc.`
  s = s.replace(/\bFor\s+details,?\s+see\s+Matsunami'?s?\s+Note\s+Book[^|]*/gi, ' ');
  s = s.replace(/\bSee\s+Nos?\.?\s*[\dA-Za-z.,\s/-]*(?:\.|$)/gi, ' ');
  s = s.replace(/\bThe\s+rest\s+(?:are|is)\s+missing\.?/gi, ' ');
  s = s.replace(
    /\b(?:Final\s+Rubric|Ends?|Begins?|Contents?|Text|Comm\.?|Incipit|Explicit|Colophon|Rubric)\s*:\s*[-–—]*/gi,
    ' '
  );
  s = s.replace(
    /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ])etc\.?(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ])/gi,
    ' '
  );

  // Step 3: Brackets [...], {...}, and Parentheses (...)
  // Remove curly editorial braces
  s = s.replace(/\{[^}]*\}/g, ' ');

  // Unwrap 1-3 char pure Sanskrit letter/avagraha restorations inside [...], strip all other [...]
  s = s.replace(/\[([^\]]*)\]/g, (full, innerRaw, offset, str) => {
    const inner = innerRaw.trim();
    if (
      inner.length >= 1 &&
      inner.length <= 3 &&
      /^[a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣâîûêô']+$/.test(inner) &&
      !BRACKET_ENGLISH_ABBR_RE.test(inner)
    ) {
      const prevCh = offset > 0 ? str[offset - 1] : '';
      const nextCh = offset + full.length < str.length ? str[offset + full.length] : '';
      if (SANSKRIT_LIKE_CHAR_RE.test(prevCh) || SANSKRIT_LIKE_CHAR_RE.test(nextCh)) {
        return inner;
      }
      return ` ${inner} `;
    }
    return ' ';
  });
  // Unclosed [...] tail (e.g. MS 0443)
  s = s.replace(/\[[^\]]*$/g, ' ');

  // Strip simple editorial punctuation parens first (resolves nested (? Written vajratvā(?))
  s = s.replace(/\(\s*[!?>=.,;:\s]+\s*\)/g, '');
  // Strip malformed unclosed (? Written ...
  s = s.replace(/\(\s*\?\s*written[^|)]*\)?/gi, ' ');

  // Multi-pass parenthesis cleaner (preserving inline word/compound joins across stripped notes)
  for (let pass = 0; pass < 2; pass++) {
    s = s.replace(/\(\s*[!?>=.,;:\s]+\s*\)/g, '');
    s = s.replace(/\(\s*[!?]\s*[^()]*?\)/g, (full, offset, str) =>
      inlineStripReplacement(str, offset, full.length)
    );
    // Folio markers: (1b1), (8,2), (a5), (b5), (146b-last), (Last folio a4), (259a3, Paper, new.), (p. 25, 1.)
    s = s.replace(
      /\(\s*(?:(?:last\s+)?(?:folio|fol\.?|leaf|p\.|pp\.)\s*)?\d+[a-zA-Z0-9.,\s/-]*\)/gi,
      (full, offset, str) => inlineStripReplacement(str, offset, full.length)
    );
    s = s.replace(/\(\s*(?:last\s+folio\s+)?[ab]\d+\s*\)/gi, (full, offset, str) =>
      inlineStripReplacement(str, offset, full.length)
    );
    s = s.replace(/\(\s*\d+\s*,\s*\d+\s*\)/g, (full, offset, str) =>
      inlineStripReplacement(str, offset, full.length)
    );
    // Editorial notes inside parens
    s = s.replace(
      /\([^()]*?(?:\d|\?|!|=|\b(?:written|read|reads|or|for|sic|see|cf|ed|ms|mss|no\.|nos\.|var|om|add|corr|lacuna|missing|blank|folio|folios|fol|leaf|leaves|last\s+folio|side|line|lines|paper|new|note\s+book|matsunami|wogihara|bendall|mitra|text|comm|corrupt|illegible|damaged|wanting|unclear|rest\s+are|end\s+of)\b)[^()]*?\)/gi,
      (full, offset, str) => inlineStripReplacement(str, offset, full.length)
    );
    // Unwrap pure Sanskrit letter/syllable/phrase restorations: (d), (da), (r), (ḥ), (oṃ na),
    // and longer diacritic-bearing Sanskrit restorations like (nama āryaprajñāpāramitāyai || nirvi)kalpe (MS 0049)
    s = s.replace(
      /\(\s*([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣâîûêô'\s|-]{1,48})\s*\)/g,
      (full, innerRaw, offset, str) => {
        const inner = innerRaw.trim();
        if (!inner) return ' ';
        if (BRACKET_ENGLISH_ABBR_RE.test(inner) || /^or\b/i.test(inner)) {
          return ' ';
        }
        if (
          UNICODE_ENGLISH_LEAK_RE.test(inner) ||
          ENGLISH_PROSE_STOPWORD_RE.test(inner) ||
          UTOKYO_EDITORIAL_ENGLISH_RE.test(inner)
        ) {
          return ' ';
        }
        const words = inner.split(/\s+/).filter(Boolean);
        const hasSktDiacritic = /[āīūṛṝḷḹṃṁḥṅñṭḍṇśṣâîûêô]/i.test(inner);
        const isShortSingleOrPair = words.length <= 2 && inner.length <= 16;
        if (!isShortSingleOrPair && !hasSktDiacritic) {
          return ' ';
        }
        const prevCh = offset > 0 ? str[offset - 1] : '';
        const nextCh = offset + full.length < str.length ? str[offset + full.length] : '';
        if (SANSKRIT_LIKE_CHAR_RE.test(prevCh) || SANSKRIT_LIKE_CHAR_RE.test(nextCh)) {
          return inner;
        }
        return ` ${inner} `;
      }
    );
  }
  // Strip any remaining parenthesized editorial remnants and unbalanced parens
  s = s.replace(/\([^()]*\)/g, (full, offset, str) =>
    inlineStripReplacement(str, offset, full.length)
  );
  s = s.replace(/[()]/g, ' ');

  // Step 4: Join word-continuation '=' between two Sanskrit letters (e.g. prakā=śate -> prakāśate)
  s = s.replace(
    /([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣâîûêô])\s*=\s*([a-zA-Zāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣâîûêô])/g,
    '$1$2'
  );

  // Step 5: Exact orthographic normalization to strict pure IAST
  // 5a. Decomposed combining marks
  s = s
    .replace(/r\u0325\u0304[\u0300\u0301]?/g, 'ṝ')
    .replace(/R\u0325\u0304[\u0300\u0301]?/g, 'Ṝ')
    .replace(/r\u0325[\u0300\u0301]?/g, 'ṛ')
    .replace(/R\u0325[\u0300\u0301]?/g, 'Ṛ')
    .replace(/l\u0325[\u0300\u0301]?/g, 'ḷ')
    .replace(/L\u0325[\u0300\u0301]?/g, 'Ḷ')
    .replace(/m\u0307/g, 'ṃ')
    .replace(/M\u0307/g, 'Ṃ')
    .replace(/n\u0307/g, 'ṅ')
    .replace(/N\u0307/g, 'Ṅ')
    .replace(/[\u0300\u0301]/g, '');

  // 5b. Matsunami sandhi circumflexes (preserve long vowels!)
  s = s
    .replace(/â/g, 'ā')
    .replace(/Â/g, 'Ā')
    .replace(/î/g, 'ī')
    .replace(/Î/g, 'Ī')
    .replace(/û/g, 'ū')
    .replace(/Û/g, 'Ū')
    .replace(/ê/g, 'e')
    .replace(/Ê/g, 'E')
    .replace(/ô/g, 'o')
    .replace(/Ô/g, 'O');

  // 5c. Cedilla & Matsunami OCR non-IAST typos (run BEFORE lowercasing!)
  s = s
    .replace(/ṁ/g, 'ṃ')
    .replace(/Ṁ/g, 'Ṃ')
    .replace(/ŗ/g, 'ṛ')
    .replace(/Ŗ/g, 'Ṛ')
    .replace(/ņ/g, 'ṇ')
    .replace(/Ņ/g, 'Ṇ')
    .replace(/ń/g, 'ṅ')
    .replace(/Ń/g, 'Ṅ')
    .replace(/ş/g, 'ṣ')
    .replace(/Ş/g, 'Ṣ')
    .replace(/ţ/g, 'ṭ')
    .replace(/Ţ/g, 'Ṭ')
    .replace(/ḑ/g, 'ḍ')
    .replace(/Ḑ/g, 'Ḍ')
    .replace(/ç/g, 'ś')
    .replace(/Ç/g, 'Ś')
    .replace(/z/g, 'ś')
    .replace(/Z/g, 'Ś')
    .replace(/ḻ/g, 'l')
    .replace(/Ḻ/g, 'L')
    .replace(/ġ/g, 'g')
    .replace(/Ġ/g, 'G')
    .replace(/ḳs/g, 'kṣ')
    .replace(/ḳ/g, 'k')
    .replace(/ạ/g, 'a');

  // Matsunami uppercase OCR diacritic & cluster fixes (BEFORE lowercasing)
  s = s
    .replace(/paṭalaH\b/g, 'paṭalaḥ')
    .replace(/pūraN(?=[a-zāīūṛṝḷḹeo])/g, 'pūraṇ')
    .replace(/\bsarIra(?=ṃ|\b)/g, 'sarīra')
    .replace(/\bpraṇIpatya\b/g, 'praṇipatya')
    // Visarga `ḥ` cannot appear between stop consonant and vowel; Matsunami OCR typo for `h` (MS 0081 `ṣaṣṭḥaṃ`)
    .replace(/([kgcjṭḍtdpb])ḥ([aāiīuūṛṝḷḹeo])/gi, '$1h$2')
    // Double nasal typo `mṃ` after vowel -> `ṃ` (MS 0057 `'yamṃ`)
    .replace(/([aāiīuūṛṝḷḹeo])mṃ(?=$|[\s|.,;:!?—–-])/gi, '$1ṃ')
    // Trailing OCR `q` (MS 0445 `śrutamq` -> `śrutam`)
    .replace(/([a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])q(?=$|[\s|.,;:!?—–-])/gi, '$1');

  // Strip ASCII lacuna markers `X` / `x` (MS 0176 `pauṣa X X śubham`, MS 0185 `kṣāṇīx`, `lorvvarī x āvī`)
  s = s
    .replace(/(^|\s)[xX]+(?=\s|$)/g, ' ')
    .replace(/([a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])[xX]+(?=$|[\s|.,;:!?—–-])/g, '$1')
    .replace(/[xX]+/g, ' ');

  // 5d. Other Latin accents
  s = s
    .replace(/[áàä]/g, 'a')
    .replace(/[ÁÀÄ]/g, 'A')
    .replace(/[íìï]/g, 'i')
    .replace(/[ÍÌÏ]/g, 'I')
    .replace(/[úùü]/g, 'u')
    .replace(/[ÚÙÜ]/g, 'U')
    .replace(/[éèë]/g, 'e')
    .replace(/[ÉÈË]/g, 'E')
    .replace(/[óòö]/g, 'o')
    .replace(/[ÓÒÖ]/g, 'O');

  // 5e. Quotes, candrabindu & folio-break yaḥkṣa fix
  s = s
    .replace(/[’‘ʼˈ´]/g, "'")
    .replace(/[mṃṁ]\u0310/g, 'ṃ')
    .replace(/([aāiīuūṛṝḷḹeēoō])\u0310/gi, '$1ṃ')
    .replace(/\u0310/g, '')
    .replace(/yaḥkṣa/gi, 'yakṣa');

  // Convert Devanāgarī dandas before stripping
  s = s.replace(/॥/g, ' || ').replace(/।/g, ' | ');

  // Reject EWTS case-sensitive leaks BEFORE lowercasing
  if (EWTS_CASE_LEAK_RE.test(s)) return '';

  // Step 6: Expand scribal repetition numerals 2/3 BEFORE stripping digits (e.g. hūṃ 3 phaṭ 3)
  // 6a. Explicit clitic phrase: "namo 'stu 3" -> "namo 'stu namo 'stu namo 'stu" (MS 0058)
  s = s.replace(
    /(^|[\s|—–])(namo\s+'stu)\s+([23])(?=$|[\s|.,;!?—–-])/gi,
    (_, pre, phrase, n) => pre + Array(Number(n)).fill(phrase).join(' ')
  );
  // 6b. Nepalese triple-śrī honorific fused to a preceding prefix (e.g. "prathama-saṃśrī 3" -> "prathama-saṃśrī śrī śrī", MS 0500)
  s = s.replace(
    /(^|[\s|—–])([a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ-]+?)(śrī)\s+([23])(?=$|[\s|.,;!?—–-])/gi,
    (_, pre, prefix, sri, n) => `${pre}${prefix}${sri} ${Array(Number(n) - 1).fill(sri).join(' ')}`
  );
  // 6c. General single/compound word repetition (must start with a Sanskrit letter, never leading apostrophe)
  s = s.replace(
    /(^|[\s|—–])([a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ][a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ'-]{1,})\s+([23])(?=$|[\s|.,;!?—–-])/g,
    (_, pre, w, n) => pre + Array(Number(n)).fill(w).join(' ')
  );

  // Step 7: Strip unparenthesized folio markers, convert verse-number & double-slash dandas,
  // then strip puṣpikā, ellipses, lacuna, Japanese, digits, symbols
  // Bare folio markers like `8b2` (MS 0148#v2) MUST be stripped before digits!
  s = s.replace(/(?:^|(?<=[\s>|]))\d+[ab]\d*(?=$|[\s|.,;:!?])/gi, ' ');
  // Verse-number dandas: `|1|`, `|2|`, `||14||` -> ` || ` (MS 0377, 0458, 0059)
  s = s.replace(/\|{1,2}\s*\d+\s*\|{1,2}/g, ' || ');
  // Double-slash danda: `mahāśramaṇa// śubha` -> `mahāśramaṇa || śubha` (MS 0080)
  s = s.replace(/\/\//g, ' || ');
  s = s.replace(/\|\|\s*[○※]\s*\|\|/g, ' || ');
  s = s.replace(/[○※…×°゜=§"/0-9@#$%^&*_+\~\\«»„“”•·∙●▪◦¦†‡©®™।॥\[\]{}<>]/g, ' ');
  s = s.replace(/\.{2,}/g, ' ');
  s = s.replace(/-{2,}/g, ' ');
  // Re-strip standalone Latin editorial `etc.` if newly exposed next to stripped punctuation/digits
  s = s.replace(
    /(?<![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ])etc\.?(?![a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ])/gi,
    ' '
  );
  // Collapse stray spaces around single compound hyphens attached to Sanskrit letters (e.g. `ekāneka- vyuparati`, `catuḥ -ṣaṣṭitamaḥ`)
  s = s.replace(
    /([a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ'])\s+-([a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ'])/g,
    '$1-$2'
  );
  s = s.replace(
    /([a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ'])-\s+([a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ'])/g,
    '$1-$2'
  );
  // Strip stray standalone modifier tokens (`ṃ`/`ḥ`) left by lacunae (e.g. MS 0437#v3 `nāmāṣṭāviṃ ḥ`)
  s = s.replace(/(^|\s)[ṃḥ](?=$|[\s|.,;:!?])/g, ' ');

  // Step 8: Normalize dandas cleanly to fixed point WITHOUT splitting ||
  s = s.replace(/:+\s*\|\|/g, ' ||');
  s = s.replace(/\|{2,}/g, ' || ');
  s = s.replace(/(?<!\|)\|(?!\|)/g, ' | ');
  s = s.replace(/\s+/g, ' ');
  let prevDanda;
  do {
    prevDanda = s;
    s = s.replace(/\|{3,}/g, '||');
    s = s.replace(/(?<!\|)\|\s+\|(?!\|)/g, '||');
    s = s.replace(/(?:\|\|\s+)+\|\|/g, '||');
    s = s.replace(/(?<!\|)\|\s+\|\|/g, '||');
    s = s.replace(/\|\|\s+\|(?!\|)/g, '||');
    s = s.replace(/\s+/g, ' ');
  } while (s !== prevDanda);

  // Step 9: Uniformly lowercase standard Sanskrit IAST & neutralize ALL encodingOrSiglumLeakRe traps
  s = s.toLowerCase();
  s = s.replace(/r-i/g, 'r i');
  s = s.replace(/-i(?=$|[^a-zA-Z])/g, ' i');
  s = s.replace(/(^|\s)\.([a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ])/g, '$1$2');

  // Clean stray punctuation, edge symbols & bare lone trailing single '|' (keeping valid '||')
  s = s.replace(/(^|\s)[-':;.!?]+(?=\s|$)/g, ' ');
  s = s.replace(/\s+([.,;:!?])/g, '$1');
  s = s.replace(/\s+/g, ' ').trim();
  let prevEdge;
  do {
    prevEdge = s;
    s = s.replace(/^[\s|.,;:!?—–-]+/, '').replace(/[\s.,;:!?—–-]+$/, '').trim();
    s = s.replace(/(?<!\|)\|\s*$/, '').trim();
  } while (s !== prevEdge);

  // Step 10: Enforce ALL hard gates
  if (s.length < 6) return '';
  // Reject bare date-only stubs left after stripping era numerals (e.g. MS 0129 "saṃvat 888")
  if (/^(?:saṃvat|samvat|miti|saṃvat\s+miti)$/i.test(s)) return '';
  if (!SANSKRIT_WORD_3_RE.test(s)) return '';
  if (!SANSKRIT_VOWEL_RE.test(s)) return '';
  if (!SANSKRIT_DIACRITIC_RE.test(s) && !CANONICAL_SANSKRIT_RUBRIC_RE.test(s)) return '';
  if (!VALID_IAST_VERSE_RE.test(s)) return '';
  // Strict zero non-Sanskrit Latin letters [fqwxz] & zero uppercase in emitted IAST
  if (/[fqwxzFQWXZ]/.test(s)) return '';
  if (/[A-ZĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ]/.test(s)) return '';
  // Strict zero split/triple/trailing-lone dandas, dangling hyphens, or standalone modifiers
  if (/\|\s+\||\|{3,}|(?<!\|)\|\s*$/.test(s)) return '';
  if (/(?:^|\s)[ṃḥ](?=$|[\s|.,;:!?])/.test(s)) return '';
  if (/-\s+[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ']|[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ']\s+-/.test(s)) return '';
  if (PUA_RE.test(s) || LONE_SURROGATE_RE.test(s) || BMP_COMPAT_RE.test(s) || UNRESOLVED_GAIJI_RE.test(s)) {
    return '';
  }
  if (UNICODE_ENGLISH_LEAK_RE.test(s)) return '';
  if (ENGLISH_PROSE_STOPWORD_RE.test(s)) return '';
  if (UTOKYO_EDITORIAL_ENGLISH_RE.test(s)) return '';
  if (BOILERPLATE_RE.test(s) || NON_SANSKRIT_BOILERPLATE_RE.test(s)) return '';
  if (ENCODING_SIGLUM_LEAK_RE.test(s)) return '';
  if (EWTS_LEAK_RE.test(s) || EWTS_CASE_LEAK_RE.test(s)) return '';
  if (BANNED_FALLBACK_RE.test(s)) return '';
  if (/yaḥkṣa/i.test(s)) return '';

  // Dual NotoSansSiddham 92-codepoint gate
  const sid = iastToSiddhamStrictMirror(s);
  if (!sid || !NOTO_SANS_SIDDHAM_VALID_RE.test(sid)) return '';

  return s;
}

function verseFingerprint(iast) {
  return String(iast || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]/g, '');
}

function overlapsBaseline(fp, baseFingerprints) {
  if (!fp) return true;
  if (baseFingerprints.has(fp)) return true;
  for (const bfp of baseFingerprints) {
    if (fp.length >= 12 && bfp.length >= 12) {
      if (fp.includes(bfp) || bfp.includes(fp)) return true;
    }
  }
  return false;
}

/* ============================================================================
 * Resilient Live Fetch + Raw Disk Cache (`data/raw/tier5/cat5/db14/`)
 * ========================================================================== */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonWithCache(url, cachePath, useCache) {
  if (useCache && fs.existsSync(cachePath)) {
    try {
      const raw = fs.readFileSync(cachePath, 'utf8');
      return JSON.parse(raw);
    } catch {
      // Corrupted cache entry; fall through to re-fetch live
    }
  }

  let lastErr = null;
  for (let attempt = 1; attempt <= FETCH_MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        headers: DEFAULT_HEADERS,
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
        if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          err.nonRetryable = true;
        }
        throw err;
      }
      const text = await res.text();
      const parsed = JSON.parse(text);
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(cachePath, text, 'utf8');
      return parsed;
    } catch (err) {
      lastErr = err;
      if (err?.nonRetryable) {
        throw err;
      }
      if (attempt < FETCH_MAX_RETRIES) {
        const delayMs = 500 * Math.pow(2, attempt - 1);
        await sleep(delayMs);
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(
    `Failed to fetch ${url} after ${FETCH_MAX_RETRIES} attempts: ${lastErr?.message || lastErr}`
  );
}

async function mapConcurrentStrict(items, limit, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;

  async function runWorker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = [];
  const count = Math.min(limit, items.length);
  for (let i = 0; i < count; i++) {
    workers.push(runWorker());
  }
  await Promise.all(workers);
  return results;
}

/* ============================================================================
 * IIIF v2/v3 & Composite `item*_*` Metadata Parser
 * ========================================================================== */

function parseManifestMetadata(manifest, colItem, slug) {
  const manifestUrl = colItem.id;
  const viewerUrl = `https://dzkimgs.l.u-tokyo.ac.jp/mirador3/?sideBarPanel=info&manifest=${manifestUrl}`;

  const canvasCount = Array.isArray(manifest?.sequences?.[0]?.canvases)
    ? manifest.sequences[0].canvases.length
    : Array.isArray(manifest?.items)
      ? manifest.items.length
      : 0;

  if (canvasCount <= 0) {
    throw new Error(`Manifest ${slug} (${manifestUrl}) has canvasCount === 0!`);
  }

  const topMeta = {};
  const compositeMap = new Map(); // rawItemId -> { rawItemId, isWrapper, fields: {} }

  for (const pair of manifest?.metadata || []) {
    const label = extractIiifText(pair?.label).trim();
    const value = extractIiifText(pair?.value);
    if (!label) continue;

    const itemMatch = label.match(/^item([^_]*)_(.+)$/);
    if (itemMatch) {
      const rawItemId = itemMatch[1];
      const field = itemMatch[2];
      if (!compositeMap.has(rawItemId)) {
        compositeMap.set(rawItemId, {
          rawItemId,
          isWrapper: rawItemId === '' || rawItemId === '0',
          fields: {},
        });
      }
      compositeMap.get(rawItemId).fields[field] = value;
    } else {
      topMeta[label] = value;
    }
  }

  const colLabelRaw = extractIiifText(colItem.label);
  const colLabel = cleanMetaString(
    colLabelRaw.replace(/\s*\(Matsunami\s+Catalogue\s+[^)]+\)\s*$/i, '')
  );

  const msId = `MS ${slug}`;
  const isCompositeManuscript = compositeMap.size > 0;

  const wrapperItem = [...compositeMap.values()].find((it) => it.isWrapper) || null;
  const nonWrapperItems = [...compositeMap.values()].filter((it) => !it.isWrapper);

  // Assign deterministic 1-based integer itemIndex for non-wrapper composite sub-items:
  // If ALL non-wrapper IDs are unique positive integers, preserve their Matsunami numbers;
  // otherwise assign sequential 1..N ordinals in exact manifest encounter order.
  const allPureUniqueInts =
    nonWrapperItems.length > 0 &&
    nonWrapperItems.every((it) => /^\d+$/.test(it.rawItemId) && Number(it.rawItemId) > 0) &&
    new Set(nonWrapperItems.map((it) => Number(it.rawItemId))).size === nonWrapperItems.length;

  nonWrapperItems.forEach((it, idx) => {
    it.itemIndex = allPureUniqueInts ? Number(it.rawItemId) : idx + 1;
    it.cleanTitle = cleanMetaString(
      it.fields.title ||
        it.fields.title_matsunami ||
        it.fields.title_matswunami ||
        it.fields.title_natsunami ||
        ''
    );
  });

  const itemTitles = isCompositeManuscript
    ? nonWrapperItems.map((it) => it.cleanTitle).filter(Boolean)
    : [];

  let title = '';
  if (isCompositeManuscript) {
    const wrapperTitle = wrapperItem
      ? cleanMetaString(
          wrapperItem.fields.title ||
            wrapperItem.fields.title_matsunami ||
            wrapperItem.fields.title_matswunami ||
            wrapperItem.fields.title_natsunami ||
            ''
        )
      : '';
    title = wrapperTitle || itemTitles.join(' / ') || colLabel || msId;
  } else {
    title =
      cleanMetaString(
        topMeta.title || topMeta.title_matsunami || topMeta.title_matswunami || ''
      ) ||
      colLabel ||
      msId;
  }

  let itemsCount = 1;
  if (isCompositeManuscript) {
    itemsCount = Math.max(nonWrapperItems.length, itemTitles.length, 1);
  } else {
    const textsMatch = String(topMeta.title_matsunami || topMeta.title || '').match(
      /\[(\d+)\s+texts?\.?\]/i
    );
    if (textsMatch) {
      itemsCount = Number(textsMatch[1]);
    }
  }

  const matsunamiNo = cleanMetaString(topMeta.msIdentifier_idno || '') || undefined;
  const script = cleanMetaString(topMeta.scriptDesc || topMeta.bindingDesc || '') || undefined;
  const material = cleanMetaString(topMeta.material || '') || undefined;

  // Extract ALL candidate Sanskrit rubric / finalRubric / explicit verses
  const rawCandidates = [];

  if (!isCompositeManuscript) {
    if (topMeta.rubric) {
      rawCandidates.push({ fieldKind: 'rubric', raw: topMeta.rubric });
    }
    if (topMeta.finalRubric) {
      rawCandidates.push({ fieldKind: 'finalRubric', raw: topMeta.finalRubric });
    }
    if (topMeta.explicit) {
      rawCandidates.push({ fieldKind: 'explicit', raw: topMeta.explicit });
    }
  } else {
    // Check wrapper (itemIndex: 0) first, then all non-wrapper sub-items in encounter order
    const orderedItems = wrapperItem ? [wrapperItem, ...nonWrapperItems] : nonWrapperItems;
    for (const it of orderedItems) {
      const idx = it.isWrapper ? 0 : it.itemIndex;
      const itTitle = it.isWrapper
        ? cleanMetaString(
            it.fields.title ||
              it.fields.title_matsunami ||
              it.fields.title_matswunami ||
              it.fields.title_natsunami ||
              ''
          ) || undefined
        : it.cleanTitle || undefined;

      for (const fieldKind of ['rubric', 'finalRubric', 'explicit']) {
        if (it.fields[fieldKind]) {
          rawCandidates.push({
            itemIndex: idx,
            itemTitle: itTitle,
            fieldKind,
            raw: it.fields[fieldKind],
          });
        }
      }
    }
  }

  // Sanitize and deduplicate within this manuscript
  const seenLocal = new Set();
  const sanitizedVerses = [];
  for (const cand of rawCandidates) {
    const iast = sanitizeUtokyoSanskritIast(cand.raw);
    if (!iast) continue;
    const fp = verseFingerprint(iast);
    if (!fp || seenLocal.has(fp)) continue;
    seenLocal.add(fp);

    const verse = {
      fieldKind: cand.fieldKind,
      iast,
    };
    if (cand.itemIndex !== undefined) {
      verse.itemIndex = cand.itemIndex;
    }
    if (cand.itemTitle) {
      verse.itemTitle = cand.itemTitle;
    }
    sanitizedVerses.push(verse);
  }

  return {
    msId,
    slug,
    title,
    manifestUrl,
    viewerUrl,
    canvasCount,
    matsunamiNo,
    script,
    material,
    isCompositeManuscript,
    itemsCount,
    itemTitles,
    sanitizedVerses,
  };
}

/* ============================================================================
 * Self-Verification & Size-Guarded JSON + Lossless TS Emitter
 * ========================================================================== */

function assertDeepCleanStrings(obj, trail = 'root') {
  if (typeof obj === 'string') {
    if (PUA_RE.test(obj)) {
      throw new Error(`PUA codepoint leaked at ${trail}: ${obj.slice(0, 120)}`);
    }
    if (LONE_SURROGATE_RE.test(obj)) {
      throw new Error(`Lone UTF-16 surrogate leaked at ${trail}`);
    }
    if (BMP_COMPAT_RE.test(obj)) {
      throw new Error(`BMP compatibility ideograph leaked at ${trail}: ${obj.slice(0, 120)}`);
    }
    if (UNRESOLVED_GAIJI_RE.test(obj)) {
      throw new Error(`Unresolved gaiji tag leaked at ${trail}: ${obj.slice(0, 120)}`);
    }
    return;
  }
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      assertDeepCleanStrings(obj[i], `${trail}[${i}]`);
    }
    return;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      assertDeepCleanStrings(v, `${trail}.${k}`);
    }
  }
}

function buildTsInterfacesBlock() {
  return `export interface Cat5Db14RubricVerse {
  itemIndex?: number;
  itemTitle?: string;
  fieldKind: 'rubric' | 'finalRubric' | 'explicit';
  iast: string;
}

export interface Cat5Db14Record {
  id: string;
  msId: string;
  slug: string;
  title: string;
  manifestUrl: string;
  viewerUrl: string;
  canvasCount: number;
  matsunamiNo?: string;
  script?: string;
  material?: string;
  isCompositeManuscript: boolean;
  isCompositeExtensionOfBaseline: boolean;
  itemTitles: string[];
  rubricVerses: Cat5Db14RubricVerse[];
}

export interface Cat5Db14CatalogItem {
  msId: string;
  slug: string;
  title: string;
  manifestUrl: string;
  viewerUrl: string;
  canvasCount: number;
  hasSanskritRubric: boolean;
  itemsCount: number;
  itemTitles: string[];
}

export interface Cat5Db14Meta {
  targetDatabaseId: 'db14_utokyo_skt';
  totalCollectionManifests: number;
  manifestsFetched: number;
  baselineDb14Count: number;
  addedRubricEntriesCount: number;
  compositeItemsRecoveredCount: number;
  untranscribedCatalogOnlyCount: number;
  sourceFiles: string[];
  probeDateUtc: string;
  notes: string;
}`;
}

function cleanupStaleDb14Outputs() {
  if (fs.existsSync(PUBLIC_TIER5_DIR)) {
    for (const f of fs.readdirSync(PUBLIC_TIER5_DIR)) {
      if (/^cat5_db14_utokyo_ext(?:_p\d+)?\.json$/.test(f)) {
        fs.unlinkSync(path.join(PUBLIC_TIER5_DIR, f));
      }
    }
  }
  if (fs.existsSync(GENERATED_TS_DIR)) {
    for (const f of fs.readdirSync(GENERATED_TS_DIR)) {
      if (/^category5Db14(?:Part\d+)?\.ts$/.test(f)) {
        fs.unlinkSync(path.join(GENERATED_TS_DIR, f));
      }
    }
  }
}

function emitJsonAndTsWithAutoSplit(meta, entries, fullCatalog525) {
  fs.mkdirSync(PUBLIC_TIER5_DIR, { recursive: true });
  fs.mkdirSync(GENERATED_TS_DIR, { recursive: true });
  cleanupStaleDb14Outputs();

  const headerComment = `// AUTO-GENERATED by scripts/lib/cat5-db14.mjs — DO NOT EDIT MANUALLY.\n// Lossless 1:1 projection of public/data/tier5/cat5_db14_utokyo_ext*.json\n\n`;
  const singleJsonRel = 'public/data/tier5/cat5_db14_utokyo_ext.json';
  const singleManifest = [{ jsonPath: singleJsonRel, contentKeys: ['entries', 'fullCatalog525'] }];

  const metaSingle = { ...meta, sourceFiles: [singleJsonRel] };
  const singleJsonPayload = JSON.stringify(
    { meta: metaSingle, entries, fullCatalog525 },
    null,
    2
  ) + '\n';

  const singleTsPayload =
    headerComment +
    buildTsInterfacesBlock() +
    `\n\nexport const CAT5_DB14_META: Cat5Db14Meta = ${JSON.stringify(metaSingle, null, 2)};\n\n` +
    `export const CAT5_DB14_ENTRIES: Cat5Db14Record[] = ${JSON.stringify(entries, null, 2)};\n\n` +
    `export const CAT5_DB14_FULL_CATALOG_525: Cat5Db14CatalogItem[] = ${JSON.stringify(fullCatalog525, null, 2)};\n\n` +
    `export const CAT5_DB14_JSON_MANIFEST: Array<{ jsonPath: string; contentKeys: string[] }> = ${JSON.stringify(singleManifest, null, 2)};\n`;

  const singleJsonBytes = Buffer.byteLength(singleJsonPayload, 'utf8');
  const singleTsBytes = Buffer.byteLength(singleTsPayload, 'utf8');

  const emittedFiles = [];

  if (singleJsonBytes < SPLIT_THRESHOLD_BYTES && singleTsBytes < SPLIT_THRESHOLD_BYTES) {
    const jsonAbs = path.join(REPO_ROOT, singleJsonRel);
    const tsAbs = path.join(GENERATED_TS_DIR, 'category5Db14.ts');
    fs.writeFileSync(jsonAbs, singleJsonPayload, 'utf8');
    fs.writeFileSync(tsAbs, singleTsPayload, 'utf8');
    emittedFiles.push(jsonAbs, tsAbs);
    verifyEmittedFileSizes(emittedFiles);
    return {
      finalMeta: metaSingle,
      manifest: singleManifest,
      emittedFiles,
    };
  }

  // Generic 15 MiB auto-split fallback (guarantees every JSON & TS part stays strictly < 18 MiB)
  const catalogBytes = Buffer.byteLength(JSON.stringify(fullCatalog525, null, 2), 'utf8');
  const targetPartBytes = SPLIT_THRESHOLD_BYTES - 512 * 1024;
  const entryChunks = [];
  let curChunk = [];
  let curBytes = catalogBytes;

  for (const rec of entries) {
    const recBytes = Buffer.byteLength(JSON.stringify(rec, null, 2), 'utf8') + 4;
    if (curChunk.length > 0 && curBytes + recBytes > targetPartBytes) {
      entryChunks.push(curChunk);
      curChunk = [];
      curBytes = 0;
    }
    curChunk.push(rec);
    curBytes += recBytes;
  }
  if (curChunk.length > 0 || entryChunks.length === 0) {
    entryChunks.push(curChunk);
  }

  const sourceFiles = entryChunks.map(
    (_, idx) => `public/data/tier5/cat5_db14_utokyo_ext_p${idx + 1}.json`
  );
  const manifest = sourceFiles.map((jsonPath, idx) => ({
    jsonPath,
    contentKeys: idx === 0 ? ['entries', 'fullCatalog525'] : ['entries'],
  }));
  const finalMeta = { ...meta, sourceFiles };

  const partImports = [];
  const spreadParts = [];

  for (let idx = 0; idx < entryChunks.length; idx++) {
    const partNum = idx + 1;
    const jsonAbs = path.join(REPO_ROOT, sourceFiles[idx]);
    const partPayloadObj =
      idx === 0
        ? { meta: finalMeta, entries: entryChunks[idx], fullCatalog525 }
        : { entries: entryChunks[idx] };
    fs.writeFileSync(jsonAbs, JSON.stringify(partPayloadObj, null, 2) + '\n', 'utf8');
    emittedFiles.push(jsonAbs);

    const tsPartName = `category5Db14Part${partNum}.ts`;
    const tsPartAbs = path.join(GENERATED_TS_DIR, tsPartName);
    let tsPartSrc =
      headerComment +
      `import type { Cat5Db14Record${idx === 0 ? ', Cat5Db14CatalogItem' : ''} } from './category5Db14';\n\n` +
      `export const CAT5_DB14_ENTRIES_P${partNum}: Cat5Db14Record[] = ${JSON.stringify(entryChunks[idx], null, 2)};\n`;
    if (idx === 0) {
      tsPartSrc += `\nexport const CAT5_DB14_FULL_CATALOG_525_P1: Cat5Db14CatalogItem[] = ${JSON.stringify(fullCatalog525, null, 2)};\n`;
    }
    fs.writeFileSync(tsPartAbs, tsPartSrc, 'utf8');
    emittedFiles.push(tsPartAbs);

    partImports.push(
      `import { CAT5_DB14_ENTRIES_P${partNum}${idx === 0 ? ', CAT5_DB14_FULL_CATALOG_525_P1' : ''} } from './category5Db14Part${partNum}';`
    );
    spreadParts.push(`...CAT5_DB14_ENTRIES_P${partNum}`);
  }

  const barrelAbs = path.join(GENERATED_TS_DIR, 'category5Db14.ts');
  const barrelSrc =
    headerComment +
    partImports.join('\n') +
    '\n\n' +
    buildTsInterfacesBlock() +
    `\n\nexport const CAT5_DB14_META: Cat5Db14Meta = ${JSON.stringify(finalMeta, null, 2)};\n\n` +
    `export const CAT5_DB14_ENTRIES: Cat5Db14Record[] = [\n  ${spreadParts.join(',\n  ')}\n];\n\n` +
    `export const CAT5_DB14_FULL_CATALOG_525: Cat5Db14CatalogItem[] = CAT5_DB14_FULL_CATALOG_525_P1;\n\n` +
    `export const CAT5_DB14_JSON_MANIFEST: Array<{ jsonPath: string; contentKeys: string[] }> = ${JSON.stringify(manifest, null, 2)};\n`;
  fs.writeFileSync(barrelAbs, barrelSrc, 'utf8');
  emittedFiles.push(barrelAbs);

  verifyEmittedFileSizes(emittedFiles);
  return { finalMeta, manifest, emittedFiles };
}

function verifyEmittedFileSizes(files) {
  for (const absPath of files) {
    const stat = fs.statSync(absPath);
    if (stat.size >= HARD_MAX_BYTES) {
      throw new Error(
        `HARD SIZE LIMIT VIOLATION: ${absPath} is ${stat.size} bytes (>= ${HARD_MAX_BYTES} bytes / 18 MiB)!`
      );
    }
  }
}

/* ============================================================================
 * Main Exported Builder (`SCOPE.md` §A)
 * ========================================================================== */

/**
 * @param {{ useCache?: boolean }} [options]
 * @returns {Promise<import('../../src/data/generated/category5Db14').Cat5Db14Meta>}
 */
export async function buildCat5Db14(options = {}) {
  const { useCache = true } = options || {};
  fs.mkdirSync(RAW_CACHE_DIR, { recursive: true });

  // 1. Load baseline DB14 (READ-ONLY) for exact deduplication
  if (!fs.existsSync(BASELINE_DB14_JSON)) {
    throw new Error(`Baseline DB14 JSON not found at ${BASELINE_DB14_JSON}`);
  }
  const baselineData = JSON.parse(fs.readFileSync(BASELINE_DB14_JSON, 'utf8'));
  const baselineManuscripts = baselineData.manuscripts || [];
  const baselineBySlug = new Map();
  for (const m of baselineManuscripts) {
    const slug = String(m.id || '').replace(/^utokyo-ms-/, '');
    if (!slug) throw new Error(`Invalid baseline manuscript id: ${m.id}`);
    baselineBySlug.set(slug, m);
  }
  if (baselineBySlug.size !== 104) {
    throw new Error(`Expected 104 baseline DB14 MSS, found ${baselineBySlug.size}`);
  }

  // 2. Fetch collection3.json (IIIF v3, 525 items)
  const collectionCachePath = path.join(RAW_CACHE_DIR, 'collection3.json');
  const collectionCacheExisted = useCache && fs.existsSync(collectionCachePath);
  console.log(`[cat5-db14] Loading collection3.json (useCache=${useCache})...`);
  const collection = await fetchJsonWithCache(COLLECTION_URL, collectionCachePath, useCache);
  const probeDateUtc =
    collectionCacheExisted && fs.existsSync(collectionCachePath)
      ? fs.statSync(collectionCachePath).mtime.toISOString()
      : new Date().toISOString();
  const collectionItems = collection?.items || [];
  if (collectionItems.length !== 525) {
    throw new Error(`Expected 525 items in collection3.json, found ${collectionItems.length}`);
  }

  const slugSet = new Set();
  const manifestSpecs = collectionItems.map((colItem, idx) => {
    const url = String(colItem?.id || '');
    const m = url.match(/\/skt2020\/([^/]+)\/manifest\.json$/);
    if (!m) {
      throw new Error(`Item #${idx} manifest URL did not match expected pattern: ${url}`);
    }
    const slug = m[1];
    if (slugSet.has(slug)) {
      throw new Error(`Duplicate slug detected in collection3.json: ${slug}`);
    }
    slugSet.add(slug);
    return { colItem, slug, url };
  });
  if (slugSet.size !== 525) {
    throw new Error(`Expected 525 unique slugs, found ${slugSet.size}`);
  }

  // 3. Fetch ALL 525 manifests into data/raw/tier5/cat5/db14/ms_<slug>.json
  console.log(
    `[cat5-db14] Fetching all 525 manifests (concurrency=${FETCH_CONCURRENCY}, timeout=${FETCH_TIMEOUT_MS}ms, retries=${FETCH_MAX_RETRIES})...`
  );
  let completedCount = 0;
  const manifests = await mapConcurrentStrict(manifestSpecs, FETCH_CONCURRENCY, async (spec) => {
    const cachePath = path.join(RAW_CACHE_DIR, `ms_${spec.slug}.json`);
    const manifest = await fetchJsonWithCache(spec.url, cachePath, useCache);
    completedCount++;
    if (completedCount % 100 === 0 || completedCount === manifestSpecs.length) {
      console.log(`[cat5-db14] Progress: ${completedCount}/${manifestSpecs.length} manifests ready`);
    }
    return { spec, manifest };
  });

  if (manifests.length !== 525) {
    throw new Error(`Expected manifestsFetched === 525, got ${manifests.length}`);
  }

  // 4. Parse all 525 manifests + apply strict baseline deduplication
  const entries = [];
  const fullCatalog525 = [];

  let newNonBaselineSingleCount = 0;
  let newNonBaselineCompositeCount = 0;
  let newNonBaselineVersesCount = 0;
  let compositeVersesRecoveredCount = 0;
  const compositeSubItemsRecoveredSet = new Set();
  let baselineSupplementalRecordsCount = 0;
  let baselineSupplementalVersesCount = 0;
  let untranscribedCatalogOnlyCount = 0;

  for (const { spec, manifest } of manifests) {
    const parsed = parseManifestMetadata(manifest, spec.colItem, spec.slug);
    const baseRec = baselineBySlug.get(parsed.slug);

    if (!baseRec) {
      // Non-baseline MS (421 total)
      const hasRubric = parsed.sanitizedVerses.length > 0;
      fullCatalog525.push({
        msId: parsed.msId,
        slug: parsed.slug,
        title: parsed.title,
        manifestUrl: parsed.manifestUrl,
        viewerUrl: parsed.viewerUrl,
        canvasCount: parsed.canvasCount,
        hasSanskritRubric: hasRubric,
        itemsCount: parsed.itemsCount,
        itemTitles: parsed.itemTitles,
      });

      if (hasRubric) {
        const rec = {
          id: `cat5-db14-ms-${parsed.slug}`,
          msId: parsed.msId,
          slug: parsed.slug,
          title: parsed.title,
          manifestUrl: parsed.manifestUrl,
          viewerUrl: parsed.viewerUrl,
          canvasCount: parsed.canvasCount,
          ...(parsed.matsunamiNo ? { matsunamiNo: parsed.matsunamiNo } : {}),
          ...(parsed.script ? { script: parsed.script } : {}),
          ...(parsed.material ? { material: parsed.material } : {}),
          isCompositeManuscript: parsed.isCompositeManuscript,
          isCompositeExtensionOfBaseline: false,
          itemTitles: parsed.itemTitles,
          rubricVerses: parsed.sanitizedVerses,
        };
        entries.push(rec);

        if (parsed.isCompositeManuscript) {
          newNonBaselineCompositeCount++;
          for (const v of parsed.sanitizedVerses) {
            if (v.itemIndex !== undefined) {
              compositeVersesRecoveredCount++;
              compositeSubItemsRecoveredSet.add(`${parsed.slug}#${v.itemIndex}`);
            }
          }
        } else {
          newNonBaselineSingleCount++;
        }
        newNonBaselineVersesCount += parsed.sanitizedVerses.length;
      } else {
        untranscribedCatalogOnlyCount++;
      }
    } else {
      // Baseline MS (104 total): NEVER duplicate any field already present in baseline!
      fullCatalog525.push({
        msId: parsed.msId,
        slug: parsed.slug,
        title: parsed.title,
        manifestUrl: parsed.manifestUrl,
        viewerUrl: parsed.viewerUrl,
        canvasCount: parsed.canvasCount,
        hasSanskritRubric: true,
        itemsCount: parsed.itemsCount,
        itemTitles: parsed.itemTitles,
      });

      const baseHasRubric = Boolean(String(baseRec.rubricIast || '').trim());
      const baseHasFinalRubric = Boolean(String(baseRec.finalRubricIast || '').trim());
      const baseFingerprints = new Set(
        [
          baseRec.rubricIast,
          baseRec.finalRubricIast,
          ...(Array.isArray(baseRec.sanskritClauses) ? baseRec.sanskritClauses : []),
        ]
          .filter(Boolean)
          .map(verseFingerprint)
          .filter(Boolean)
      );

      const uncapturedVerses = [];
      for (const v of parsed.sanitizedVerses) {
        // Unconditionally skip top-level rubric/finalRubric if already present in baseline
        if (v.itemIndex === undefined && v.fieldKind === 'rubric' && baseHasRubric) continue;
        if (v.itemIndex === undefined && v.fieldKind === 'finalRubric' && baseHasFinalRubric) continue;
        // Skip if fingerprint matches or overlaps any baseline clause
        const fp = verseFingerprint(v.iast);
        if (overlapsBaseline(fp, baseFingerprints)) continue;
        uncapturedVerses.push(v);
      }

      if (uncapturedVerses.length > 0) {
        const rec = {
          id: `cat5-db14-ms-${parsed.slug}`,
          msId: parsed.msId,
          slug: parsed.slug,
          title: parsed.title,
          manifestUrl: parsed.manifestUrl,
          viewerUrl: parsed.viewerUrl,
          canvasCount: parsed.canvasCount,
          ...(parsed.matsunamiNo ? { matsunamiNo: parsed.matsunamiNo } : {}),
          ...(parsed.script ? { script: parsed.script } : {}),
          ...(parsed.material ? { material: parsed.material } : {}),
          isCompositeManuscript: parsed.isCompositeManuscript,
          isCompositeExtensionOfBaseline: true,
          itemTitles: parsed.itemTitles,
          rubricVerses: uncapturedVerses,
        };
        entries.push(rec);
        baselineSupplementalRecordsCount++;
        baselineSupplementalVersesCount += uncapturedVerses.length;
        for (const v of uncapturedVerses) {
          if (v.itemIndex !== undefined) {
            compositeVersesRecoveredCount++;
            compositeSubItemsRecoveredSet.add(`${parsed.slug}#${v.itemIndex}`);
          }
        }
      }
    }
  }

  const newNonBaselineTotalCount = newNonBaselineSingleCount + newNonBaselineCompositeCount;
  const totalRubricVersesCount = newNonBaselineVersesCount + baselineSupplementalVersesCount;
  const compositeItemsRecoveredCount = compositeSubItemsRecoveredSet.size;

  const meta = {
    targetDatabaseId: 'db14_utokyo_skt',
    totalCollectionManifests: 525,
    manifestsFetched: manifests.length,
    baselineDb14Count: baselineBySlug.size,
    addedRubricEntriesCount: entries.length,
    compositeItemsRecoveredCount,
    untranscribedCatalogOnlyCount,
    sourceFiles: ['public/data/tier5/cat5_db14_utokyo_ext.json'],
    probeDateUtc,
    notes: cleanMetaString(
      `525 total = 104 baseline + ${newNonBaselineTotalCount} new non-baseline MSS ` +
        `(${newNonBaselineSingleCount} single + ${newNonBaselineCompositeCount} composite) + ` +
        `${untranscribedCatalogOnlyCount} untranscribed catalog-only; plus ${baselineSupplementalRecordsCount} ` +
        `baseline supplemental records (isCompositeExtensionOfBaseline=true) recovering ` +
        `${baselineSupplementalVersesCount} uncaptured rubric/finalRubric/explicit fields with 0 baseline clause duplication. ` +
        `Total emitted records=${entries.length}, total verses=${totalRubricVersesCount}, ` +
        `composite sub-items recovered=${compositeItemsRecoveredCount} (${compositeVersesRecoveredCount} composite verses).`
    ),
  };

  // 5. Strict Self-Verification Before Emitting (Fail Loudly on Any Violation)
  if (fullCatalog525.length !== 525) {
    throw new Error(`Expected fullCatalog525.length === 525, got ${fullCatalog525.length}`);
  }
  if (
    baselineBySlug.size + newNonBaselineTotalCount + untranscribedCatalogOnlyCount !== 525
  ) {
    throw new Error(
      `Catalog partition mismatch: ${baselineBySlug.size} + ${newNonBaselineTotalCount} + ${untranscribedCatalogOnlyCount} !== 525`
    );
  }
  if (
    fullCatalog525.filter((c) => !c.hasSanskritRubric).length !== untranscribedCatalogOnlyCount
  ) {
    throw new Error('untranscribedCatalogOnlyCount does not match !hasSanskritRubric count!');
  }

  const seenRecordIds = new Set();
  for (const rec of entries) {
    if (!rec.id.startsWith('cat5-db14-ms-')) {
      throw new Error(`Invalid record ID prefix: ${rec.id}`);
    }
    if (seenRecordIds.has(rec.id)) {
      throw new Error(`Duplicate record ID detected: ${rec.id}`);
    }
    seenRecordIds.add(rec.id);

    if (!Array.isArray(rec.rubricVerses) || rec.rubricVerses.length === 0) {
      throw new Error(`Empty rubricVerses on emitted record: ${rec.id}`);
    }
    if (rec.canvasCount <= 0) {
      throw new Error(`canvasCount <= 0 on emitted record: ${rec.id}`);
    }

    const baseRec = baselineBySlug.get(rec.slug);
    if (baseRec && !rec.isCompositeExtensionOfBaseline) {
      throw new Error(`Baseline slug ${rec.slug} emitted without isCompositeExtensionOfBaseline=true`);
    }
    if (!baseRec && rec.isCompositeExtensionOfBaseline) {
      throw new Error(`Non-baseline slug ${rec.slug} emitted with isCompositeExtensionOfBaseline=true`);
    }

    for (const v of rec.rubricVerses) {
      if (!VALID_IAST_VERSE_RE.test(v.iast)) {
        throw new Error(`Invalid IAST on ${rec.id} (${v.fieldKind}): ${v.iast}`);
      }
      if (/[fqwxzFQWXZ]/.test(v.iast)) {
        throw new Error(`Non-Sanskrit [fqwxz] char leaked on ${rec.id} (${v.fieldKind}): ${v.iast}`);
      }
      if (/[A-ZĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ]/.test(v.iast)) {
        throw new Error(`Uppercase letter leaked on ${rec.id} (${v.fieldKind}): ${v.iast}`);
      }
      if (/\|\s+\||\|{3,}|(?<!\|)\|\s*$/.test(v.iast)) {
        throw new Error(`Malformed danda leaked on ${rec.id} (${v.fieldKind}): ${v.iast}`);
      }
      if (/(?:^|\s)[ṃḥ](?=$|[\s|.,;:!?])/.test(v.iast)) {
        throw new Error(`Standalone modifier leaked on ${rec.id} (${v.fieldKind}): ${v.iast}`);
      }
      if (/-\s+[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ']|[a-zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ']\s+-/.test(v.iast)) {
        throw new Error(`Dangling hyphen leaked on ${rec.id} (${v.fieldKind}): ${v.iast}`);
      }
      if (
        UNICODE_ENGLISH_LEAK_RE.test(v.iast) ||
        ENGLISH_PROSE_STOPWORD_RE.test(v.iast) ||
        UTOKYO_EDITORIAL_ENGLISH_RE.test(v.iast) ||
        BOILERPLATE_RE.test(v.iast) ||
        NON_SANSKRIT_BOILERPLATE_RE.test(v.iast) ||
        ENCODING_SIGLUM_LEAK_RE.test(v.iast) ||
        EWTS_LEAK_RE.test(v.iast) ||
        EWTS_CASE_LEAK_RE.test(v.iast) ||
        BANNED_FALLBACK_RE.test(v.iast) ||
        /yaḥkṣa/i.test(v.iast)
      ) {
        throw new Error(`Hygiene gate violation on ${rec.id} (${v.fieldKind}): ${v.iast}`);
      }
      const sid = iastToSiddhamStrictMirror(v.iast);
      if (!sid || !NOTO_SANS_SIDDHAM_VALID_RE.test(sid)) {
        throw new Error(`NotoSansSiddham 92-cp violation on ${rec.id} (${v.fieldKind}): ${v.iast}`);
      }
    }
  }

  assertDeepCleanStrings({ meta, entries, fullCatalog525 });

  // 6. Emit JSON(s) & 1:1 Lossless TS Projection(s) with Auto-Split & < 18 MiB Enforcement
  const { finalMeta, manifest, emittedFiles } = emitJsonAndTsWithAutoSplit(
    meta,
    entries,
    fullCatalog525
  );

  // 7. Verify 1:1 Lossless JSON Round-Trip Parity Across Manifest
  let jsonEntriesTotal = 0;
  let jsonCatalogTotal = 0;
  for (const mEntry of manifest) {
    const parsedJson = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, mEntry.jsonPath), 'utf8')
    );
    if (mEntry.contentKeys.includes('entries')) {
      jsonEntriesTotal += (parsedJson.entries || []).length;
    }
    if (mEntry.contentKeys.includes('fullCatalog525')) {
      jsonCatalogTotal += (parsedJson.fullCatalog525 || []).length;
    }
  }
  if (jsonEntriesTotal !== entries.length || jsonCatalogTotal !== fullCatalog525.length) {
    throw new Error(
      `Lossless manifest mismatch: JSON (${jsonEntriesTotal}, ${jsonCatalogTotal}) vs memory (${entries.length}, ${fullCatalog525.length})`
    );
  }

  console.log(`[cat5-db14] DONE! ${finalMeta.notes}`);
  for (const absPath of emittedFiles) {
    const rel = path.relative(REPO_ROOT, absPath);
    const bytes = fs.statSync(absPath).size;
    console.log(`[cat5-db14] Emitted ${rel}: ${bytes} bytes (${(bytes / 1024).toFixed(1)} KiB)`);
  }

  return finalMeta;
}

// Standalone CLI execution guard (`SCOPE.md` §A): NEVER auto-executes when imported!
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const useCache = !process.argv.includes('--no-cache') && !process.argv.includes('--refresh');
  buildCat5Db14({ useCache }).catch((err) => {
    console.error('[cat5-db14] Build failed:', err);
    process.exit(1);
  });
}
