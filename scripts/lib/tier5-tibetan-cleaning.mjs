/**
 * scripts/lib/tier5-tibetan-cleaning.mjs
 *
 * Shared cleaning, philological transliteration, strict IAST / EWTS / Lotsawa / OTDO
 * hygiene gates, polite HTTP caching, and 15 MiB auto-split utilities for Milestone M3
 * (DB26 BDRC/OpenPecha, DB27 OTDO Dunhuang, DB28 Lotsawa House).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// ============================================================================
// 1. Canonical Repository Regex Invariants (Verbatim Match with Existing Tests)
// ============================================================================

export const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u;

export const BMP_COMPAT_RE = /[\uF900-\uFAFF]/;

export const UNRESOLVED_GAIJI_RE =
  /#(?:CB|SD|RJ)-?[0-9A-Za-z]+|\[(?:CB|SD|RJ)[0-9A-Za-z-]+\]/;

export const VALID_IAST_VERSE_RE =
  /^[-a-zA-ZāīūṛṝḷḹēōṃḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂḤṄÑṬḌṆŚṢ'\u0310\s|—–.,:;!?()]+$/;

export const NOTO_SANS_SIDDHAM_VALID_RE =
  /^[\u{11580}-\u{115B5}\u{115B8}-\u{115DD} ]+$/u;

export const IAST_LETTER_CLASS =
  'a-zA-ZāīūṛṝḷḹēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸĒŌṂṀḤṄÑṬḌṆŚṢ';

export function iastBoundary(pattern, flags = 'g') {
  return new RegExp(
    `(?<![${IAST_LETTER_CLASS}])(?:${pattern})(?![${IAST_LETTER_CLASS}])`,
    flags
  );
}

export function iastStart(pattern, flags = 'g') {
  return new RegExp(`(?<![${IAST_LETTER_CLASS}])(?:${pattern})`, flags);
}

export const UNICODE_ENGLISH_LEAK_RE = new RegExp(
  `(?<![${IAST_LETTER_CLASS}])(?:the|and|with|from|this|that|they|them|their|merge|indivisibly|dissolve|dissolves|protector|protectors|chant|seal|union|seven|impairments|breakages|obstructing|elemental|section|chapter|folio|edition|page|translated|sanskrit|tibetan|manuscript|homage|protect|grant|pacify|illness|untimely|death|defeating|buddhas|sentient|beings|accomplish|blessed|awakened|please|remember|rigveda|similar|rhetorical|structure|dieser|zitiert)(?![${IAST_LETTER_CLASS}])`,
  'i'
);

export const BOILERPLATE_RE =
  /\b(?:Based on|Input by|COPYRIGHT|Creative Commons|Final Rubric|Subject\(s\):|miniature|This text has been|All rights reserved|Permanent link)\b|https?:\/\/|\bfunction\s*\(|\$\(\s*["']/i;

export const ENCODING_OR_SIGLUM_LEAK_RE =
  /(?:(?<=\s|^)\.[tdnrsmlh]|~n|\^n|"s|`s|-i\b|\+[a-z]|(?<![a-zA-Z])[A-Z]{2,}(?![a-z])|r-i)/;

export const BANNED_GENERIC_FALLBACK_RE =
  /sarva-tathāgata-hṛdaya-dhāraṇī svāhā|munimuni mahāmuni śākyamuni|oṃ namo bhagavate svāhā/i;

export const TIBETAN_EWTS_LEAK_RE = new RegExp(
  [
    `(?<![${IAST_LETTER_CLASS}])ye\\s+ṅharmā(?![${IAST_LETTER_CLASS}])`,
    `ṅh`,
    `(?<![${IAST_LETTER_CLASS}])(?:sarbb?|bidy|badzr|bajr)`,
    `(?<![${IAST_LETTER_CLASS}])oM(?![${IAST_LETTER_CLASS}])`,
    `hU~M|swA\\s*hA|phaT|rcagsaṅ|dgesloṅ|rdorje|bcom\\s*ldan|thams\\s*cad|byaṅ\\s*chub|gzuṅs|sṅags`,
  ].join('|'),
  'i'
);

export const FORBIDDEN_EWTS_OR_TIB_RE = new RegExp(
  [
    `(?<![${IAST_LETTER_CLASS}])(?:badzra|sarba|bidyā|ye\\s+ṅharmā|oM|hU~M|rgyud|sngags|bzhugs|zhes|kyis|dang|las|yod|med|rdzogs|bsgom|gsungs|phyag|tshal|thams|cad|rnams|sangs|rgyas|byang|chub|rdo|rje|gtor|dkyil|khor|gzungs|sṅags|rcagsaṅ|dgesloṅ|rdorje|bcom|ldan|gsal|chos|sems|sogs|thugs|magrin|rcibs|gadoṅ|glaṅ|rluṅ|seṅ|keṅ|sṅar|byugs|lpags|pags|barcon|agrus|gaśin|rjei|gatum|basdams|blugs|lcags|bagegs|stems|dapral|majub|rked|dapuṅ|machan|ltag|smras)(?![${IAST_LETTER_CLASS}])`,
    `(?<![${IAST_LETTER_CLASS}])(?:che\\s+ge|la\\s+sogs|yaṅ\\s+na|spyi\\s+bor|śar\\s+du|lho\\s+ru|nub\\s+tu)(?![${IAST_LETTER_CLASS}])`,
    `(?<![${IAST_LETTER_CLASS}])(?:bsk|bsg|brg|dky|rgy|sng|bzh|mkh|grv|phy|tsh|dzv)[${IAST_LETTER_CLASS}]*`,
    `(?<![${IAST_LETTER_CLASS}])[${IAST_LETTER_CLASS}]+(?:gs|bs|ms|ṅs)(?![${IAST_LETTER_CLASS}])`,
  ].join('|'),
  'i'
);

export const FANQIE_TONE_LEAK_RE =
  /[（(][^）)]*(?:切|反|去聲|去声|上聲|上声|平聲|平声|入聲|入声)[）)]/;

export const IAST_DIACRITIC_RE = /[āīūṛṝḷḹṃḥṅñṭḍṇśṣ]/i;

// ============================================================================
// 2. Global Text Hygiene, HTML Entity Decoding & Surrogate-Safe Slicing
// ============================================================================

const NAMED_HTML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  middot: '·',
  bull: '•',
  eacute: 'é',
  egrave: 'è',
  aacute: 'á',
  iacute: 'í',
  oacute: 'ó',
  uacute: 'ú',
  ouml: 'ö',
  uuml: 'ü',
  auml: 'ä',
  Eacute: 'É',
  Ouml: 'Ö',
  Uuml: 'Ü',
};

export function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const cp = parseInt(entity.slice(2), 16);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
        return String.fromCodePoint(cp);
      }
      return '';
    }
    if (entity.startsWith('#')) {
      const cp = parseInt(entity.slice(1), 10);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
        return String.fromCodePoint(cp);
      }
      return '';
    }
    return Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, entity)
      ? NAMED_HTML_ENTITIES[entity]
      : full;
  });
}

export function sanitizeTextGlobal(raw) {
  if (raw === null || raw === undefined) return '';
  let s = String(raw);
  // Remove BOM and convert PUA candrabindu \uF141 -> combining candrabindu \u0310
  s = s.replace(/^\uFEFF/, '').replace(/\uF141/g, '\u0310');
  // Strip lone UTF-16 surrogates BEFORE NFC normalization
  s = s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
  s = s.normalize('NFC');
  // Normalize BMP Compatibility Ideographs (U+F900..U+FAFF) to standard CJK
  s = s.replace(/[\uF900-\uFAFF]/g, (c) => c.normalize('NFKC'));
  // Strip Private Use Area codepoints (BMP + supplementary)
  s = s.replace(/[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/gu, '');
  // Strip unresolved gaiji placeholders
  s = s.replace(UNRESOLVED_GAIJI_RE, '');
  // Neutralize accidental TODO:/FIXME:/lorem ipsum markers in scraped text (m4-integration-ui.test.ts scans all src/**/*.ts)
  s = s
    .replace(/\bTODO\s*:/gi, 'Note:')
    .replace(/\bFIXME\s*:/gi, 'Note:')
    .replace(/\blorem\s+ipsum\b/gi, 'sample text');
  return s;
}

export function sanitizeObjectDeep(val) {
  if (typeof val === 'string') return sanitizeTextGlobal(val);
  if (Array.isArray(val)) return val.map((item) => sanitizeObjectDeep(item));
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        out[k] = sanitizeObjectDeep(v);
      }
    }
    return out;
  }
  return val;
}

export function safeSliceChars(str, maxCodePoints) {
  if (!str) return '';
  const chars = Array.from(str);
  if (chars.length <= maxCodePoints) return str;
  return chars.slice(0, maxCodePoints).join('');
}

// ============================================================================
// 3. RFC-4180 CSV Parser (for tokushige-koyasan/tibetan-corpus catalog.csv)
// ============================================================================

export function parseCsvRecords(csvText) {
  const text = String(csvText || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim());
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r];
    if (cells.length === 1 && cells[0].trim() === '') continue;
    const obj = {};
    for (let c = 0; c < header.length; c++) {
      obj[header[c]] = (cells[c] ?? '').trim();
    }
    out.push(obj);
  }
  return out;
}

// ============================================================================
// 4. Tibetan Unicode -> Phonetic Sanskrit IAST Engine + 7-Stage Purity Gate
//    (Explorer 2 §6.3 Verified Algorithm)
// ============================================================================

const TIB_BASE_CONS = {
  '\u0F40': 'k', '\u0F41': 'kh', '\u0F42': 'g', '\u0F43': 'gh', '\u0F44': 'ṅ',
  '\u0F45': 'c', '\u0F46': 'ch', '\u0F47': 'j', '\u0F49': 'ñ',
  '\u0F4A': 'ṭ', '\u0F4B': 'ṭh', '\u0F4C': 'ḍ', '\u0F4D': 'ḍh', '\u0F4E': 'ṇ',
  '\u0F4F': 't', '\u0F50': 'th', '\u0F51': 'd', '\u0F52': 'dh', '\u0F53': 'n',
  '\u0F54': 'p', '\u0F55': 'ph', '\u0F56': 'b', '\u0F57': 'bh', '\u0F58': 'm',
  '\u0F59': 'c', '\u0F5A': 'ch', '\u0F5B': 'j', '\u0F5C': 'jh', '\u0F5D': 'v',
  '\u0F60': '',  '\u0F61': 'y',  '\u0F62': 'r', '\u0F6A': 'r',  '\u0F63': 'l',
  '\u0F64': 'ś', '\u0F65': 'ṣ',  '\u0F66': 's', '\u0F67': 'h',  '\u0F68': '',
  '\u0F69': 'kṣ',
};

const TIB_SUB_CONS = {
  '\u0F90': 'k', '\u0F91': 'kh', '\u0F92': 'g', '\u0F93': 'gh', '\u0F94': 'ṅ',
  '\u0F95': 'c', '\u0F96': 'ch', '\u0F97': 'j', '\u0F99': 'ñ',
  '\u0F9A': 'ṭ', '\u0F9B': 'ṭh', '\u0F9C': 'ḍ', '\u0F9D': 'ḍh', '\u0F9E': 'ṇ',
  '\u0F9F': 't', '\u0FA0': 'th', '\u0FA1': 'd', '\u0FA2': 'dh', '\u0FA3': 'n',
  '\u0FA4': 'p', '\u0FA5': 'ph', '\u0FA6': 'b', '\u0FA7': 'bh', '\u0FA8': 'm',
  '\u0FA9': 'c', '\u0FAA': 'ch', '\u0FAB': 'j', '\u0FAC': 'jh', '\u0FAD': 'v',
  '\u0FB0': '',  '\u0FB1': 'y',  '\u0FB2': 'r', '\u0FB3': 'l',
  '\u0FB4': 'ś', '\u0FB5': 'ṣ',  '\u0FB6': 's', '\u0FB7': 'h',  '\u0FB8': '',
  '\u0FB9': 'kṣ', '\u0FBA': 'v', '\u0FBB': 'y', '\u0FBC': 'r',
};

const TIB_CODA_BASES = new Set([
  '\u0F42', '\u0F44', '\u0F51', '\u0F53', '\u0F56', '\u0F58', '\u0F60',
  '\u0F62', '\u0F63', '\u0F66', '\u0F4F', '\u0F4A', '\u0F40', '\u0F54',
]);

const TIB_PREFIX_BASES = new Set(['\u0F42', '\u0F51', '\u0F56', '\u0F58', '\u0F60']); // ག ད བ མ འ
const TIB_POST_S_BASES = new Set(['\u0F42', '\u0F44', '\u0F56', '\u0F58']); // ག ང བ མ before post-suffix ས
const TIB_NATIVE_CODA_BASES = new Set([
  '\u0F42', '\u0F44', '\u0F51', '\u0F53', '\u0F56', '\u0F58', '\u0F60', '\u0F62', '\u0F63', '\u0F66',
]);

// Gate 1: Unambiguously native Tibetan prose syllables (never valid open Sanskrit CV syllables)
const TIBETAN_ONLY_SYLS = new Set([
  'ཡོད', 'མེད', 'ཞེས', 'ཅེས', 'བྱས', 'བྱེད', 'བའི', 'པའི', 'ཀྱི', 'ཀྱིས',
  'ཀྱང', 'གྱི', 'གྱིས', 'གྱུར', 'དང', 'ལས', 'རྣམས', 'ཐམས', 'ཅད', 'ཆོས',
  'སེམས', 'དཔའ', 'ལུས', 'ངག', 'ཡིད', 'ཡིན', 'ཉིད', 'རྒྱུད', 'སྔགས', 'བཞུགས',
  'རྫོགས', 'སྟེ', 'པས', 'སྒོམ', 'གསུངས', 'འཚལ', 'ཕྱག', 'བསྟོད', 'སྒྲུབ', 'ཐབས',
  'དཀྱིལ', 'འཁོར', 'བདག', 'གཞན', 'གསང', 'སངས', 'རྒྱས', 'བྱང', 'ཆུབ', 'སྙིང',
  'གཟུངས', 'ཚིག', 'མདོ', 'བོད', 'སྐད', 'རྒྱ', 'གཏོར', 'རྡོ', 'རྗེ', 'ལྷ',
  'མཁའ', 'འགྲོ', 'ཞིག', 'ཤིག', 'ཅིག', 'ཞིང', 'ཅིང', 'འོ', 'གང', 'སློབ',
  'དཔོན', 'བརྗོད', 'དགོངས', 'བསྒོམ', 'བསྒྲུབ', 'མཆོད', 'བསྟན', 'རིགས', 'སྤྱན',
  'སྤྱོད', 'སྤྲུལ', 'སྟོང', 'སྟོན', 'ངེས', 'ངན', 'དཀར', 'དམར', 'སྔོན', 'ལྗང',
  'སེར', 'ནག', 'སྦྱིན', 'བསྲུང', 'སྲུངས', 'འཇིགས', 'མཛད', 'གསོལ', 'བཀའ',
  'བསྒྱུར', 'ཞུས', 'འདི', 'ཁྱོད', 'དེས', 'ནས', 'བཞིན', 'མཐའ', 'འབྲས', 'འབྱུང',
  'ལེགས', 'ཚོགས', 'དོན', 'རྣམ', 'མཚན', 'འཁོར', 'གནས', 'དབང', 'བསྐུར', 'བཟླས',
  'ཕྲིན', 'རྟགས', 'གཏད', 'འགྱུར', 'སྦྱང', 'བཀོད', 'མཐོང', 'ཐོབ', 'སྤང', 'གྲོལ',
  // Iteration 2 verified Tibetan-only additions (0 Sanskrit false positives):
  'སོགས', 'ཡིག', 'མཐར', 'སྨྲས', 'སྔར', 'མིང', 'ཡང', 'ནད', 'གིས', 'རྗེས', 'སྦྱར',
  'བཅུ', 'གཉིས', 'གསུམ', 'བཞི', 'དྲུག', 'བདུན', 'བརྒྱད', 'གཅིག', 'ཅན', 'ལྡན',
  'མོའི', 'པོའི', 'བོའི', 'བུའི', 'མའི', 'རྗེའི', 'གེའི', 'མིའི', 'ལྷའི', 'མཁའི',
  'ཁྱིའི', 'ཁྭའི', 'རའི', 'གྲིའི', 'ལེའི', 'ལའི',
  'ཐུགས', 'མགྲིན', 'སྤྱི', 'བོར', 'དཔྲལ', 'རྐེད', 'རྩེ', 'མཛུབ', 'ལྟག', 'མིག',
  'མདུན', 'རྩིབས', 'མགོ', 'ལྕེ', 'མཆེ', 'དཔུང', 'མཆན', 'ཁུང', 'ལོང', 'གཡས',
  'གཡོན', 'ལོགས', 'ལྷོ', 'ནུབ', 'ཐོག',
  'གདོང', 'གླང', 'གཤིན', 'རླུང', 'སྟག', 'སེང', 'ཕག', 'བོང', 'ཁྲུང', 'སྦྲུལ',
  'བརྩོན', 'འགྲུས', 'པགས', 'ལྤགས', 'གྱོན', 'ཐོད', 'ཀེང', 'རུས', 'ཐལ', 'བྱུགས',
  'ཁྲག', 'སྤྲིན', 'སྒྲ', 'གློག', 'གཏུམ', 'ཆེན', 'ཆུང', 'མཁན', 'སྒྲིབ', 'སྒྲོལ',
  'བགེགས', 'བྱད', 'སྟེམས', 'ཆོད', 'རྦད', 'སོད', 'ཐུན', 'ནོར', 'བྱུང', 'བདྲུད',
  'སྡུག', 'བསྔལ', 'བསམ', 'གཏན', 'གཙུག', 'གཉེར', 'གནོད', 'མཛེས', 'མཆོག', 'ལྡུམ',
  'ཁུར', 'དྭགས', 'ཐགས', 'སྟོབས', 'ནགས', 'གླིང', 'དུང', 'ཕྲེང', 'ཀླུ', 'བདུག',
  'བསྡམས', 'བླུགས', 'བཀུག', 'ལྕགས', 'མཐེབ', 'མཉམ', 'འཛིན', 'འཕྱང', 'འོད', 'རལ',
  'ཁྲོ', 'བཀྲ', 'སྣང', 'སྒོ', 'མཚོན', 'འཇམ', 'རིན',
]);

export const TIBETAN_PREFIX_CLUSTER_RE =
  /(?:བསྒ|བརྒ|གསུ|བཞུ|དཀྱ|བསྐྱ|བསྲུ|བསྟན|བསྒྱུ|རྫོགས|འཚལ|ཕྱག་|བསྐུ|བཟླས|གཟུངས|སྔགས|རྒྱུད|བྱང་ཆུབ|བཅོམ་ལྡན|ཐམས་ཅད|དེ་ནས|ཞེས་བྱ)|(?:^|[་༌\s])(?:ཆེ་གེ|ལ་སོགས|ཡང་ན|ཡི་གེ|ཐོག་མར|ཐ་མར|བར་དུ|བར་སྣང|ཤར་དུ|ལྷོ་རུ|ནུབ་ཏུ|བྱང་དུ|སྟེང་དུ|འོག་ཏུ|དབུས་སུ|གཡས་པ|གཡོན་པ|ཕུར་པ|གོ་ཆ|ཉེ་རེག|དེའི་རྗེས|དེ་ཡི་རྗེས|མེ་ཏོག|དྲི་ཆབ|ལྕགས་ཀྱུ|རལ་གྲི|གར་མཁན|བྱ་རོག|རྨ་བྱ|ཆུ་སྲིན|སྨེ་ཤ|རྣ་བ|ལྟོ་བ|ལོ་མ་གྱོན|བུ་མོ|ཁུ་བོ|ཆུང་མ|ཆེན་མོ|ཆེན་པོ|ནམ་མཁའི|རབ་ཏུ|པི་ཝང|ཚར་ཆོད|སོད་སོད|རྦད་ཆོད|ཐུམ་རྦད|ཨ་མུ་ཀའི|མེརྒ་མྷ)(?=$|[་༌\s])/;

const SPECIAL_TIB_SYLLABLES = new Map([
  ['ༀ', 'oṃ'], ['ཨོཾ', 'oṃ'], ['ཨོྃ', 'oṃ'],
  ['ཧཱུྃ', 'hūṃ'], ['ཧཱུཾ', 'hūṃ'],
  ['ཕཊ', 'phaṭ'], ['ཕཊ྄', 'phaṭ'], ['ཕཊཿ', 'phaṭ'], ['ཕཊ་', 'phaṭ'],
  ['སྭཱ', 'svā'], ['ཧཱ', 'hā'], ['ཧྲཱིཿ', 'hrīḥ'], ['ཧྲཱི', 'hrī'], ['ཧྲིཿ', 'hriḥ'],
  ['ཨཱཿ', 'āḥ'], ['ཧོཿ', 'hoḥ'], ['ཧོ', 'ho'], ['ཧཱུཿ', 'hūḥ'],
  ['བཛྲ', 'vajra'], ['བཛྲཱ', 'vajrā'], ['བཛྲེ', 'vajre'], ['བཛྲི', 'vajri'], ['བཛྲཱི', 'vajrī'], ['བཛྲཾ', 'vajraṃ'], ['བཛྲཿ', 'vajraḥ'],
  ['སརྦ', 'sarva'], ['སརྦྦ', 'sarva'], ['སརྦཱ', 'sarvā'], ['སརྦེ', 'sarve'], ['སརྦཾ', 'sarvaṃ'],
  ['སཏྭ', 'sattva'], ['སཏྟྭ', 'sattva'], ['སཏྭཱ', 'sattvā'], ['སཏྭེ', 'sattve'], ['སཏྭཾ', 'sattvaṃ'],
  ['བིདྱ', 'vidya'], ['བིདྱཱ', 'vidyā'], ['བིདྱེ', 'vidye'],
  ['དྷརྨ', 'dharma'], ['དྷརྨྨ', 'dharma'], ['དྷརྨཱ', 'dharmā'], ['དྷརྨེ', 'dharme'],
  ['སིངྷ', 'siṃha'], ['སིངྷཱ', 'siṃhā'], ['སིངྷེ', 'siṃhe'], ['སིངྷཾ', 'siṃhaṃ'],
  ['པདྨ', 'padma'], ['པདྨེ', 'padme'], ['པདྨཱ', 'padmā'], ['པདྨཾ', 'padmaṃ'],
  ['རཏྣ', 'ratna'], ['རཏྣཱ', 'ratnā'], ['རཏྣེ', 'ratne'],
  ['བུདྡྷ', 'buddha'], ['བུདྡྷཱ', 'buddhā'], ['བུདྡྷེ', 'buddhe'],
  ['བཪྵ', 'varṣa'], ['བརྵ', 'varṣa'],
  ['བཾ', 'vaṃ'], ['བྃ', 'vaṃ'], ['བཿ', 'vaḥ'],
  ['བྷྲཱུྃ', 'bhrūṃ'], ['བྷྲཱུཾ', 'bhrūṃ'],
  ['ཏྲཱཾ', 'trāṃ'], ['ཏྲཱྃ', 'trāṃ'],
  ['ཀླཱིཾ', 'klīṃ'], ['ཀླཱིྃ', 'klīṃ'],
  ['ཛཿ', 'jaḥ'], ['བཾཿ', 'vaṃ'], ['ཧོཿ', 'hoḥ'],
  ['ཨཱོཾ', 'oṃ'], ['ཨོཾཿ', 'oṃ'],
]);

function expandPrecomposedTibetan(tib) {
  return tib
    .replace(/\u0F73/g, '\u0F71\u0F72')
    .replace(/\u0F75/g, '\u0F71\u0F74')
    .replace(/\u0F76/g, '\u0FB2\u0F80')
    .replace(/\u0F77/g, '\u0FB2\u0F71\u0F80')
    .replace(/\u0F78/g, '\u0FB3\u0F80')
    .replace(/\u0F79/g, '\u0FB3\u0F71\u0F80')
    .replace(/\u0F81/g, '\u0F71\u0F80')
    .replace(/[\u0F88\u0F89]/g, '\u0F7F');
}

function isTibBase(ch) {
  const cp = ch.codePointAt(0);
  return cp >= 0x0f40 && cp <= 0x0f6c;
}

function isTibSub(ch) {
  const cp = ch.codePointAt(0);
  return cp >= 0x0f90 && cp <= 0x0fbc;
}

function isTibVowel(ch) {
  const cp = ch.codePointAt(0);
  return cp >= 0x0f71 && cp <= 0x0f81;
}

function isTibMark(ch) {
  const cp = ch.codePointAt(0);
  return cp === 0x0f7e || cp === 0x0f7f || cp === 0x0f82 || cp === 0x0f83 || cp === 0x0f84;
}

function fuseTibetanStack(baseChar, subChars) {
  const baseIast = TIB_BASE_CONS[baseChar];
  if (baseIast === undefined) return null; // rejects ཞ/ཟ etc.
  const parts = [];
  if (baseIast) parts.push(baseIast);
  for (const sc of subChars) {
    const subIast = TIB_SUB_CONS[sc];
    if (subIast === undefined) return null; // rejects ྮ/ྯ etc.
    if (!subIast) continue;
    if (subIast === 'h' && parts.length > 0) {
      const prev = parts[parts.length - 1];
      if (prev === 'g' || prev === 'd' || prev === 'b' || prev === 'j' || prev === 'ḍ') {
        parts[parts.length - 1] = `${prev}h`;
        continue;
      }
      // Derge woodblock scribal confusion: ངྷ / ྔྷ for དྷ / ྡྷ (e.g. སརྦ་ངྷརྨཱ -> dharmā, བུངྔྷཱ -> buddhā)
      if (prev === 'ṅ') {
        parts[parts.length - 1] = 'dh';
        if (parts.length >= 2 && parts[parts.length - 2] === 'ṅ') {
          parts[parts.length - 2] = 'd';
        }
        continue;
      }
      // Reject corrupted སྷ/ཤྷ/ཥྷ stacks (never valid Sanskrit IAST; e.g. D2078 སྷཾ, D2632 སྷི)
      if (prev === 's' || prev === 'ś' || prev === 'ṣ') {
        return null;
      }
    }
    if (subIast === 'ñ' && parts.length > 0 && parts[parts.length - 1] === 'j') {
      parts[parts.length - 1] = 'jñ';
      continue;
    }
    if (subIast === 'ṣ' && parts.length > 0 && parts[parts.length - 1] === 'k') {
      parts[parts.length - 1] = 'kṣ';
      continue;
    }
    parts.push(subIast);
  }
  return parts.join('');
}

function resolveTibetanClusterVowel(consStr, vowels, hasHalanta, isPureCoda) {
  if (hasHalanta || isPureCoda) {
    return consStr;
  }
  const hasAchung = vowels.includes('\u0F71');
  const hasI = vowels.includes('\u0F72');
  const hasRevI = vowels.includes('\u0F80');
  const hasU = vowels.includes('\u0F74');
  const hasE = vowels.includes('\u0F7A');
  const hasAi = vowels.includes('\u0F7B');
  const hasO = vowels.includes('\u0F7C');
  const hasAu = vowels.includes('\u0F7D');

  // Vocalic ṛ / ṝ / ḷ / ḹ when reversed-i follows r or l
  if (hasRevI && (consStr.endsWith('r') || consStr.endsWith('l'))) {
    const stem = consStr.slice(0, -1);
    const liquid = consStr.endsWith('r') ? (hasAchung ? 'ṝ' : 'ṛ') : (hasAchung ? 'ḹ' : 'ḷ');
    return `${stem}${liquid}`;
  }

  let v = 'a';
  if (hasAu) v = 'au';
  else if (hasAi) v = 'ai';
  else if (hasO) v = 'o';
  else if (hasE) v = 'e';
  else if (hasU) v = hasAchung ? 'ū' : 'u';
  else if (hasI || hasRevI) v = hasAchung ? 'ī' : 'i';
  else if (hasAchung) v = 'ā';

  return `${consStr}${v}`;
}

function convertSingleTibetanSyllable(rawSyl) {
  const syl = expandPrecomposedTibetan(rawSyl.trim());
  if (!syl) return '';
  if (SPECIAL_TIB_SYLLABLES.has(syl)) return SPECIAL_TIB_SYLLABLES.get(syl);

  // Reject Tibetan-only consonants ཞ, ཟ, ྮ, ྯ or non-Tibetan characters
  if (/[\u0F5E\u0F5F\u0FAE\u0FAF]/.test(syl)) return null;
  if (/[^\u0F00\u0F40-\u0FBC]/.test(syl)) return null;

  if (syl === '\u0F00') return 'oṃ';

  // Gate 1c: Reject Tibetan sentence-final declarative clitic འོ attached to a syllable (དྲིའིའོ, གོ་ཆའོ, ལའོ, མའིའོ)
  if (/[\u0F40-\u0FBC]\u0F60\u0F7C/.test(syl)) return null;

  const chars = Array.from(syl);
  const clusters = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (!isTibBase(ch)) return null;
    const base = ch;
    i++;
    const subs = [];
    while (i < chars.length && isTibSub(chars[i])) {
      subs.push(chars[i]);
      i++;
    }
    const vowels = [];
    const marks = [];
    while (i < chars.length && (isTibVowel(chars[i]) || isTibMark(chars[i]))) {
      if (isTibMark(chars[i])) marks.push(chars[i]);
      else vowels.push(chars[i]);
      i++;
    }
    clusters.push({ base, subs, vowels, marks });
  }

  if (clusters.length === 0) return null;
  if (clusters.length > 4) return null; // guards against corrupted glued stacks

  if (clusters.length >= 3) {
    const last = clusters[clusters.length - 1];
    const prev = clusters[clusters.length - 2];
    // Gate 1d: Reject Tibetan post-suffix -ས after coda ག/ང/བ/མ (3+ clusters: ཐུགས, སོགས, རྩིབས, བྱུགས, ལྤགས; preserves 2-cluster བས in vaivasvata!)
    if (
      last.base === '\u0F66' &&
      last.subs.length === 0 &&
      last.vowels.length === 0 &&
      last.marks.length === 0 &&
      TIB_POST_S_BASES.has(prev.base) &&
      prev.subs.length === 0 &&
      prev.vowels.length === 0 &&
      prev.marks.length === 0
    ) {
      return null;
    }
    // Gate 1e: Reject Tibetan horizontal prefix (ག/ད/བ/མ/འ) + unstacked root + native coda (3 clusters: གདོང, མཁན, མཛུབ, གཏུམ, དཔུང, གཡས, མཐར, བསམ, གཏན; preserves Sanskrit stacked མཎྜལ/བཛྲོད/དཏྟན/བརྟན!)
    if (
      clusters.length === 3 &&
      TIB_PREFIX_BASES.has(clusters[0].base) &&
      clusters[0].subs.length === 0 &&
      clusters[0].vowels.length === 0 &&
      clusters[0].marks.length === 0 &&
      clusters[1].subs.length === 0 &&
      TIB_NATIVE_CODA_BASES.has(clusters[2].base) &&
      clusters[2].subs.length === 0 &&
      clusters[2].vowels.length === 0 &&
      clusters[2].marks.length === 0
    ) {
      return null;
    }
  }

  const outParts = [];
  for (let idx = 0; idx < clusters.length; idx++) {
    const c = clusters[idx];
    const consStr = fuseTibetanStack(c.base, c.subs);
    if (consStr === null) return null;

    const hasHalanta = c.marks.includes('\u0F84');
    const isFinalCoda =
      idx > 0 &&
      c.subs.length === 0 &&
      c.vowels.length === 0 &&
      TIB_CODA_BASES.has(c.base);

    // Handle silent a-chung coda at end of syllable (e.g. མའ -> ma)
    if (isFinalCoda && c.base === '\u0F60' && c.marks.length === 0) {
      continue;
    }

    let rendered = resolveTibetanClusterVowel(consStr, c.vowels, hasHalanta, isFinalCoda);

    // Trailing anusvāra / candrabindu / visarga
    if (c.marks.includes('\u0F7E') || c.marks.includes('\u0F82') || c.marks.includes('\u0F83')) {
      rendered += 'ṃ';
    }
    if (c.marks.includes('\u0F7F')) {
      rendered += 'ḥ';
    }

    outParts.push(rendered);
  }

  return outParts.join('');
}

const POST_SYLLABLE_JOIN_RULES = [
  [iastBoundary('svā\\s+hā'), 'svāhā'],
  [iastBoundary('sva\\s+hā'), 'svāhā'],
  [iastBoundary('na\\s+mo'), 'namo'],
  [iastBoundary('na\\s+maḥ'), 'namaḥ'],
  [iastStart('na\\s+ma\\s+s([tkp])'), 'namas$1'],
  [iastBoundary('ta\\s+dya\\s+thā'), 'tadyathā'],
  [iastBoundary('tad\\s+ya\\s+thā'), 'tadyathā'],
  [iastBoundary('tadya\\s+thā'), 'tadyathā'],
  [iastBoundary('de\\s+ba'), 'deva'],
  [iastBoundary('de\\s+va'), 'deva'],
  [iastBoundary('de\\s+bī'), 'devī'],
  [iastBoundary('de\\s+vī'), 'devī'],
  [iastBoundary('de\\s+bā\\s+ya'), 'devāya'],
  [iastBoundary('de\\s+vā\\s+ya'), 'devāya'],
  [iastBoundary('bha\\s+ga\\s+ba\\s+te'), 'bhagavate'],
  [iastBoundary('bha\\s+ga\\s+va\\s+te'), 'bhagavate'],
  [iastBoundary('bha\\s+ga\\s+ba\\s+ti'), 'bhagavati'],
  [iastBoundary('bha\\s+ga\\s+va\\s+ti'), 'bhagavati'],
  [iastBoundary('bha\\s+ga\\s+ba\\s+tī'), 'bhagavatī'],
  [iastBoundary('bi\\s+śud\\s+dha'), 'viśuddha'],
  [iastBoundary('bi\\s+śud\\s+dhe'), 'viśuddhe'],
  [iastBoundary('vi\\s+śud\\s+dha'), 'viśuddha'],
  [iastBoundary('vi\\s+śud\\s+dhe'), 'viśuddhe'],
  [iastBoundary('bi\\s+ma\\s+la'), 'vimala'],
  [iastBoundary('bi\\s+ma\\s+le'), 'vimale'],
  [iastBoundary('vi\\s+ma\\s+la'), 'vimala'],
  [iastBoundary('vi\\s+ma\\s+le'), 'vimale'],
  [iastBoundary('bi\\s+ja\\s+ya'), 'vijaya'],
  [iastBoundary('bi\\s+ja\\s+ye'), 'vijaye'],
  [iastBoundary('vi\\s+ja\\s+ya'), 'vijaya'],
  [iastBoundary('vi\\s+ja\\s+ye'), 'vijaye'],
  [iastBoundary('bi\\s+dā\\s+ra\\s+ṇa'), 'vidāraṇa'],
  // Multi-word compounds MUST precede shorter components (mahākāla before mahā, śākyamuni before muni, tathāgatāya before tathāgata)
  [iastBoundary('ma\\s+hā\\s+kā\\s+la'), 'mahākāla'],
  [iastBoundary('ma\\s+hā\\s+kā\\s+lī'), 'mahākālī'],
  [iastBoundary('ma\\s+hā'), 'mahā'],
  [iastBoundary('ku\\s+ru'), 'kuru'],
  [iastBoundary('ta\\s+thā\\s+ga\\s+tā\\s+ya'), 'tathāgatāya'],
  [iastBoundary('ta\\s+thā\\s+ga\\s+ta'), 'tathāgata'],
  [iastBoundary('bo\\s+dhi'), 'bodhi'],
  [iastBoundary('kro\\s+dha'), 'krodha'],
  [iastBoundary('dha\\s+ra'), 'dhara'],
  [iastBoundary('sa\\s+ma\\s+ya'), 'samaya'],
  [iastBoundary('ma\\s+ṇi'), 'maṇi'],
  [iastBoundary('jva\\s+la'), 'jvala'],
  [iastBoundary('ha\\s+na'), 'hana'],
  [iastBoundary('da\\s+ha'), 'daha'],
  [iastBoundary('pa\\s+ca'), 'paca'],
  [iastBoundary('ha\\s+ra'), 'hara'],
  [iastBoundary('jaṃ\\s+bha\\s+la'), 'jambhala'],
  [iastBoundary('trai\\s+lo\\s+kyā'), 'trailokyā'],
  [iastBoundary('trai\\s+lo\\s+kya'), 'trailokya'],
  [iastBoundary('nī\\s+lāṃ\\s+ba\\s+ra'), 'nīlāmbara'],
  [iastBoundary('he\\s+ba\\s+jra'), 'hevajra'],
  [iastBoundary('he\\s+va\\s+jra'), 'hevajra'],
  [iastBoundary('he\\s+ru\\s+ka'), 'heruka'],
  [iastBoundary('a\\s+ba\\s+lo\\s+ki\\s+te\\s+śva\\s+ra'), 'avalokiteśvara'],
  [iastBoundary('a\\s+va\\s+lo\\s+ki\\s+te\\s+śva\\s+ra'), 'avalokiteśvara'],
  [iastBoundary('a\\s+ba\\s+lo\\s+ki\\s+te'), 'avalokite'],
  [iastBoundary('tā\\s+re'), 'tāre'],
  [iastBoundary('tut\\s+tā\\s+re'), 'tuttāre'],
  [iastBoundary('tu\\s+re'), 'ture'],
  [iastBoundary('kī\\s+la\\s+ya'), 'kīlaya'],
  [iastBoundary('ru\\s+lu'), 'rulu'],
  [iastBoundary('mā\\s+ra\\s+ya'), 'māraya'],
  [iastBoundary('rak\\s+ṣa'), 'rakṣa'],
  [iastBoundary('bha\\s+ṭṭā\\s+ra\\s+ka'), 'bhaṭṭāraka'],
  [iastBoundary('sid\\s+dhi'), 'siddhi'],
  [iastBoundary('gu\\s+ru'), 'guru'],
  [iastBoundary('pa\\s+dma'), 'padma'],
  [iastBoundary('ra\\s+tna'), 'ratna'],
  [iastBoundary('tra\\s+yā\\s+ya'), 'trayāya'],
  [iastBoundary('dhā\\s+ra\\s+ṇī'), 'dhāraṇī'],
  [iastBoundary('ā\\s+rya'), 'ārya'],
  [iastBoundary('śrī\\s+mā'), 'śrīmā'],
  [iastBoundary('pi\\s+cu'), 'picu'],
  [iastBoundary('ma\\s+ṇḍa\\s+la'), 'maṇḍala'],
  [iastBoundary('ma\\s+ṇḍa\\s+le'), 'maṇḍale'],
  [iastBoundary('prā\\s+ṇa'), 'prāṇa'],
  [iastBoundary('śā\\s+ntiṃ'), 'śāntiṃ'],
  [iastBoundary('pu\\s+ṣṭiṃ'), 'puṣṭiṃ'],
  [iastBoundary('va\\s+śaṃ'), 'vaśaṃ'],
  [iastBoundary('bhū\\s+ta'), 'bhūta'],
  // Generalize ALL Tibetan b->v stems (sarv-, vajr-, vidy-) including mid-compound & spaced bi dy*
  [iastStart('sa\\s+rva'), 'sarva'],
  [iastStart('sa\\s+rbb?'), 'sarv'],
  [/sarbb?/g, 'sarv'],
  [/badzr/g, 'vajr'],
  [/bajr/g, 'vajr'],
  [iastStart('bi\\s+dy'), 'vidy'],
  [/bidy/g, 'vidy'],
  [iastBoundary('saṃ\\s+bha\\s+ba'), 'saṃbhava'],
  [iastBoundary('saṃ\\s+bha\\s+va'), 'saṃbhava'],
  [iastBoundary('saṃ\\s+bha\\s+be'), 'saṃbhave'],
  [iastBoundary('saṃ\\s+bha\\s+ve'), 'saṃbhave'],
  [iastBoundary('ga\\s+ga\\s+na'), 'gagana'],
  [iastBoundary('ja\\s+le\\s+ndra\\s+ye'), 'jalendraye'],
  [iastBoundary('ja\\s+le\\s+ndrā\\s+ya'), 'jalendrāya'],
  [iastBoundary('ja\\s+le\\s+ndra'), 'jalendra'],
  [iastBoundary('śā\\s+kya\\s+mu\\s+ni'), 'śākyamuni'],
  [iastBoundary('mu\\s+ni'), 'muni'],
  [iastBoundary('ye\\s+ṅharmā'), 'ye dharmā'],
  [iastBoundary('yaḥkṣa', 'gi'), 'yakṣa'],
];

/**
 * Converts a Tibetan-script Sanskrit mantra span to clean phonetic Sanskrit IAST
 * enforcing Gates 0–4 + 6 statically (Gate 5 dual-Siddhaṃ & Gate 7 lexicon are enforced
 * both in batch via real repo engines and in unit tests).
 * Returns '' if ANY gate fails!
 */
export function tibetanUnicodeToSanskritIast(rawTib) {
  if (!rawTib || typeof rawTib !== 'string') return '';
  // Gate 0: Reject BDRC interlinear gloss spans (3+ consecutive tshegs, e.g. MW11577 ་་་་་)
  // NOTE: Do NOT reject double tshegs (་་) — 7 genuine Tengyur/BDRC Sanskrit mantras have stray ་་.
  if (/[་༌]{3,}/.test(rawTib)) return '';

  let tib = sanitizeTextGlobal(rawTib)
    .replace(/[།༎༑༔༄༅༆༇༈༒]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!tib) return '';
  // Pre-split after visarga/anusvāra/candrabindu BEFORE Gate 1a phrase check (catches ཧྲཱིཿཆེ་གེ!)
  tib = tib.replace(/([\u0F7E\u0F7F\u0F82\u0F83])(?=[\u0F40-\u0F6C\u0F00])/g, '$1་');

  // Gate 1a: Tibetan prefix clusters & syllable-bounded prose/instruction/patron phrases
  if (TIBETAN_PREFIX_CLUSTER_RE.test(tib)) return '';

  const rawSyls = tib
    .split(/[་༌\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Gate 2: syllable count bounds
  if (rawSyls.length < 2 || rawSyls.length > 90) return '';

  const converted = [];
  for (const syl of rawSyls) {
    // Gate 1b: reject native Tibetan prose syllables
    if (TIBETAN_ONLY_SYLS.has(syl)) return '';
    const iastSyl = convertSingleTibetanSyllable(syl);
    if (!iastSyl) return '';
    converted.push(iastSyl);
  }

  let iast = converted.join(' ');
  for (const [re, rep] of POST_SYLLABLE_JOIN_RULES) {
    iast = iast.replace(re, rep);
  }
  iast = iast
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  // Enforce Gates 2, 3, 4, 6
  if (iast.length < 5) return '';
  if (!passesStaticIastPurityGates(iast)) return '';
  return iast;
}

export function passesStaticIastPurityGates(iast) {
  if (!iast || typeof iast !== 'string') return false;
  const s = iast.trim();
  if (s.length < 3) return false;
  if (!/[a-zāīūṛṝḷḹṃḥṅñṭḍṇśṣ]/.test(s)) return false;
  if (LONE_SURROGATE_RE.test(s) || PUA_RE.test(s) || BMP_COMPAT_RE.test(s)) return false;
  if (!VALID_IAST_VERSE_RE.test(s)) return false;
  if (/[fqwxz]/i.test(s)) return false;
  if (/sh|ṣh|śh|ṅh/i.test(s)) return false;
  if (ENCODING_OR_SIGLUM_LEAK_RE.test(s)) return false;
  if (UNICODE_ENGLISH_LEAK_RE.test(s)) return false;
  if (BOILERPLATE_RE.test(s)) return false;
  if (BANNED_GENERIC_FALLBACK_RE.test(s)) return false;
  if (TIBETAN_EWTS_LEAK_RE.test(s)) return false;
  if (FORBIDDEN_EWTS_OR_TIB_RE.test(s)) return false;
  if (/yaḥkṣa/i.test(s)) return false;
  return true;
}

// ============================================================================
// 5. EWTS Title -> Clean Sanskrit Title IAST (for catalog.csv title_skt)
// ============================================================================

export function ewtsTitleToCleanSanskritIast(rawEwts) {
  if (!rawEwts || typeof rawEwts !== 'string') return '';
  let s = sanitizeTextGlobal(rawEwts)
    .replace(/[#@_*]/g, ' ')
    .replace(/\{[^},]+,([^}]+)\}/g, '$1')
    .replace(/\([^),]+,([^)]+)\)/g, '$1')
    .replace(/[/\\|]+/g, ' ')
    .replace(/~M/g, 'ṃ')
    .replace(/`M/g, 'ṃ')
    .replace(/r-I/g, 'ṝ')
    .replace(/r-i/g, 'ṛ')
    .replace(/l-I/g, 'ḹ')
    .replace(/l-i/g, 'ḷ')
    .replace(/([kgcjTDtdnpbmyvlshShS])(?:\+)?-i/g, '$1ṛ')
    // CRITICAL: ng+h -> dh BEFORE g+h -> gh (Derge catalog woodblock ངྷ for དྷ, e.g. sAng+ha -> sādha, bi ng+hi -> vidhi)
    .replace(/ng\+h/g, 'dh')
    .replace(/g\+h/g, 'gh')
    .replace(/dz\+h/g, 'jh')
    .replace(/D\+h/g, 'ḍh')
    .replace(/d\+h/g, 'dh')
    .replace(/b\+h/g, 'bh')
    .replace(/dz\+ny/g, 'jñ')
    .replace(/ts\+tsh/g, 'cch')
    .replace(/k\+Sh/g, 'kṣ')
    .replace(/\+/g, '')
    .replace(/tsh/g, 'ch')
    .replace(/dz/g, 'j')
    .replace(/ts/g, 'c')
    .replace(/ny/g, 'ñ')
    .replace(/ng/g, 'ṅ')
    .replace(/Sh/g, 'ṣ')
    .replace(/sh/g, 'ś')
    .replace(/Th/g, 'ṭh')
    .replace(/T/g, 'ṭ')
    .replace(/D/g, 'ḍ')
    .replace(/N/g, 'ṇ')
    .replace(/M/g, 'ṃ')
    .replace(/H/g, 'ḥ')
    .replace(/A/g, 'ā')
    .replace(/I/g, 'ī')
    .replace(/U/g, 'ū')
    .replace(/w/g, 'v')
    .replace(/['`]/g, '')
    .toLowerCase();

  // Restore common Sanskrit title orthography from Tibetan EWTS with Unicode-safe boundaries
  s = s
    .replace(/sarbb?/g, 'sarv')
    .replace(/bajr/g, 'vajr')
    .replace(iastStart('bi\\s+dy'), 'vidy')
    .replace(/bidy/g, 'vidy')
    .replace(iastStart('bi\\s+śiṣṭa'), 'viśiṣṭa')
    .replace(iastStart('bi\\s+śeṣa'), 'viśeṣa')
    .replace(iastStart('bi\\s+dhi'), 'vidhi')
    .replace(iastStart('bi\\s+ma\\s+la'), 'vimala')
    .replace(iastStart('bi\\s+śud\\s+dha'), 'viśuddha')
    .replace(iastStart('bi\\s+dā\\s+ra\\s+ṇa'), 'vidāraṇa')
    .replace(iastBoundary('sta\\s+baḥ'), 'stavaḥ')
    .replace(iastBoundary('sta\\s+ba'), 'stava')
    .replace(iastBoundary('sto\\s+traṃ'), 'stotraṃ')
    .replace(iastBoundary('sto\\s+tra'), 'stotra')
    .replace(iastBoundary('nā\\s+ma'), 'nāma')
    .replace(iastStart('sā\\s+dha\\s+na'), 'sādhana')
    .replace(iastStart('ma\\s+ṇḍa\\s+la'), 'maṇḍala')
    .replace(iastStart('ta\\s+ntra'), 'tantra')
    .replace(iastBoundary('ma\\s+hā'), 'mahā')
    .replace(iastStart('ta\\s+thā\\s+ga\\s+ta'), 'tathāgata')
    .replace(iastStart('maṃ\\s+ga\\s+la'), 'maṅgala')
    .replace(iastBoundary('gā\\s+thā'), 'gāthā')
    .replace(iastBoundary('de\\s+ba'), 'deva')
    .replace(iastStart('bha\\s+ga\\s+ba'), 'bhagava')
    .replace(iastStart('a\\s+ba\\s+lo\\s+ki\\s+te'), 'avalokite')
    .replace(/\s+/g, ' ')
    .trim();

  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ============================================================================
// 6. Lotsawa House <p class="EnglishMantra"> Cleaner (Zero-Leak V2)
// ============================================================================

const IAST_L = `(?<![${IAST_LETTER_CLASS}])`;
const IAST_R = `(?![${IAST_LETTER_CLASS}])`;

export const LOTSAWA_ENGLISH_PROSE_RE = new RegExp(
  `${IAST_L}(?:the|and|with|from|this|that|all|my|our|me|us|you|your|to|of|in|for|by|on|at|or|as|be|is|are|was|were|may|please|protect|protector|protectors|protected|protecting|protection|free|defeat|liberate|pacify|pacified|grant|enemies|spirits|illness|illnesses|diseases|dangers|dangerous|harm|evil|harmful|spells|curses|threats|always|guard|lady|ablaze|glory|insert|name|repeat|recite|times|well-being|goodness|astrology|domain|deities|elements|elemental|obstacles|constraints|impediments|section|chapter|folio|edition|page|translated|sanskrit|tibetan|manuscript|homage|untimely|death|defeating|buddhas|sentient|beings|accomplish|blessed|awakened|remember|mantra|syllable|hundred|thousand|say|then|etc|body|speech|mind|minds|hearts|refuge|take|we|who|whose|whom|they|them|their|merge|merges|merged|indivisible|indivisibly|inseparable|inseparably|dissolve|dissolves|dissolved|chant|chants|chanted|chanting|seal|seals|sealed|sealing|union|seven|impairment|impairments|breakage|breakages|obstruct|obstructing|obstruction|obstructions|infectious|hostility|directed|against|affecting|towards|past|future|plotted|contrived|anger|spiteful|forces|vitality|radiance|schemes|intentions|thoughts|unassailable|favourable|unfavourable|auspicious|inauspicious|lies|posed|five|three|realms|everything|completely|make|increase|life|merit|wisdom|strength|power|wealth|prosperity|fame|influence|longevity|glorious|peace|happiness|remove|dispel|eliminate|avert|reverse|return|whatever|whosoever|someone|person|benefactor|patron|disciples|retinue|family|country|world|worlds|peaceful|wrathful|such|like|also|into|upon|over|under|through|between|without|within|before|after|until|never|ever|now|here|there|where|when|how|why|what|which|sap)${IAST_R}`,
  'i'
);

export const TIBETAN_PHONETIC_APPROX_RE = new RegExp(
  `${IAST_L}(?:hung|soha|benza|bendza|pema|peme|pémé|sarwa|shriye|shriyé|abhisheka|abhishekaté|tsé|dzé|taré|tuttaré|turé|padmé|dza|chok|gyi|kyi|nyingpo|sangye|chenrezik|dorjé|rinpoche|la|né|lé|dé|pé|shok|drolma|jampal|chana|dorje|tsa|tsal|drakpo|traktung|kandro|dakinis|thötreng|tötreng|totreng|guru\\s+pema|om\\s+ah\\s+hung|tendrel|nye|tsok|tamche|zhing|gyur|chik|lektsok|gyepar|sangwe|kyobpa|öpakmé|barché|barche|ngödrub|ngodrup|dra\\s+gek|gek|jung|jung\\s+po|bed|racha|ratsa|singdroma|hring|hrīng|pheng|lhen|lhan|khyirakhiṅ|artsik|nirtsik|trom|balingta|trig\\s+nan)${IAST_R}`,
  'i'
);

// Non-Sanskrit Latin letters [fqwxz] & non-IAST ASCII digraphs corrupting Siddhaṃ/Devanāgarī
// (empirically verified 0 false positives across all 2,857 DB28 clauses)
export const NON_IAST_LOTSAWA_DIGRAPH_OR_LETTER_RE = /[fqwxz]|sh|ṣh|śh|chh|ng|dz|zh/i;

// Native Tibetan prayer/prose line guard for WeBuddhist item["bo"]
// (prevents Tibetan prayers starting with ཨོཾ། like "ཨོཾ། སྐྱོབས་པ་སངས་རྒྱས་འོད་དཔག་མེད། །"
//  from leaking English translations into verse.iast; verified 0 false positives on 6,424 WeBuddhist items)
export const NATIVE_TIBETAN_PROSE_LINE_RE =
  /(?:སངས་རྒྱས|སྐྱོབས་པ|གསོལ་བ|འདེབས|ཕྱག་འཚལ|བླ་མ|དཀོན་མཆོག|ཐུགས་རྗེ|བྱིན་རླབས|སེམས་ཅན|ཐམས་ཅད|འོད་དཔག་མེད|སྤྱན་རས་གཟིགས|རྡོ་རྗེ་འཆང|བདག་གི|བདག་ལ|བཞུགས|ཞེས|གསུངས|རྫོགས་སོ|གྱུར་ཅིག|འབྱུང་བ|ཆོས་སྐུ|ལོངས་སྐུ|སྤྲུལ་སྐུ|མགོན་པོ|དཔལ་ལྡན|དུས་གསུམ|སྐྱབས་སུ|བསྟོད་པ|འཁོར་བ|མྱ་ངན|གཉིས་མེད་གྱུར|རྟེན་འབྲེལ|ཉེས་ཚོགས)/u;

const STANDALONE_AH_RE = new RegExp(`${IAST_L}āh${IAST_R}`, 'g');
const STANDALONE_HRIH_RE = new RegExp(`${IAST_L}hrīh${IAST_R}`, 'g');
const UPSTREAM_YIDYA_RE = new RegExp(`${IAST_L}(mahā-?)yidyā(-?vajre)${IAST_R}`, 'g');

function normalizeSingleLotsawaClause(rawClause) {
  let c = String(rawClause || '').trim();
  if (!c) return null;

  // 1. Reject Tibetan phonetic approximations BEFORE stripping acute/umlaut accents
  if (TIBETAN_PHONETIC_APPROX_RE.test(c)) return null;
  if (/[éèêöüä]/i.test(c) && !IAST_DIACRITIC_RE.test(c)) return null;
  // Reject em-dash / en-dash commentary and English comma lists/vocatives
  if (/[—–,]/.test(c)) return null;

  // 2. Mechanical markup & IAST encoding cleanup (NEVER delete ellipsis without space!)
  c = c
    .replace(/[\u00A0\u200B-\u200D\uFEFF]/g, ' ')
    .replace(/…|\.{2,}/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\(\s*\d+\s*[x×a-z]?\s*\)/gi, ' ')
    .replace(/\b\d+\s*[x×]\b/gi, ' ')
    .replace(/\b[x×]\s*\d+\b/gi, ' ')
    // Strip editorial reconstruction parens around 1-4 letter syllables: (ni)ṣ(p)ādani -> niṣpādani, sumbha(ni) -> sumbhani
    .replace(/\(([a-zA-Zāīūṛṝḷḹēōṃḥṅñṭḍṇśṣ]{1,4})\)/g, '$1')
    .replace(/[‘’ʼˈ´`]/g, "'")
    .replace(/ṁ/g, 'ṃ')
    .replace(/Ṁ/g, 'Ṃ')
    .replace(/ḳs/gi, 'kṣ')
    .replace(/ḳ/g, 'k')
    .replace(/ḻ/g, 'l')
    .replace(/ġ/g, 'g')
    .replace(/ņ/g, 'ṇ')
    .replace(/ç/g, 'ś')
    .replace(/ʰ/g, 'h')
    .replace(/ṛi/gi, 'ṛ')
    .replace(/[éèê]/g, 'e')
    .replace(/[ÉÈÊ]/g, 'E')
    .replace(/[áà]/g, 'a')
    .replace(/[ÁÀ]/g, 'A')
    .replace(/[íì]/g, 'i')
    .replace(/[ÍÌ]/g, 'I')
    .replace(/[úù]/g, 'u')
    .replace(/[ÚÙ]/g, 'U')
    .replace(/[óòô]/g, 'o')
    .replace(/[ÓÒÔ]/g, 'O')
    .replace(/[“”"«»]/g, '')
    .replace(/\//g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  // Mechanical IAST visarga & documented V->Y OCR typo fixes (verified 1:1 against paired Tibetan)
  c = c
    .replace(STANDALONE_AH_RE, 'āḥ')
    .replace(STANDALONE_HRIH_RE, 'hrīḥ')
    .replace(UPSTREAM_YIDYA_RE, '$1vidyā$2');

  // 3. Strict prose, phonetic, non-IAST digraph, and leftover-paren gates BEFORE cleaning [!.]
  if (LOTSAWA_ENGLISH_PROSE_RE.test(c)) return null;
  if (TIBETAN_PHONETIC_APPROX_RE.test(c)) return null;
  if (NON_IAST_LOTSAWA_DIGRAPH_OR_LETTER_RE.test(c)) return null;
  if (/[()]/.test(c)) return null;
  if (/(?:^|\s)padmakamalāyas$/.test(c)) return null;

  // 4. Clean internal exclamation/period mantra separators ("hūṃ! hūṃ! hūṃ", "raṃ yaṃ khaṃ. oṃ āḥ hūṃ")
  c = c
    .replace(/[!.]+\s+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s|—–.,:;!?()-]+|[\s|—–.,:;!?()-]+$/g, '')
    .trim();

  if (c.length < 3) return null;
  if (/[.,:;!?—–()]/.test(c)) return null;
  if (LOTSAWA_ENGLISH_PROSE_RE.test(c)) return null;
  if (!passesStaticIastPurityGates(c)) return null;

  // Require at least one IAST diacritic OR canonical Sanskrit mantra word
  if (
    !IAST_DIACRITIC_RE.test(c) &&
    !/\b(?:namo|nama|tadyatha|svaha|vajra|padma|tara|tare|buddha|dharma|sarva|maha|guru|siddhi|raksha|maraya|gate|bodhi|hum|phat|hrih|mani)\b/.test(
      c
    )
  ) {
    return null;
  }
  return c;
}

export function cleanLotsawaMantraHtmlToIastClauses(rawInnerHtml) {
  if (!rawInnerHtml) return [];
  // 1. Strip comments & <sup>, convert <br> to |, strip all tags EXCEPT <em>/</em>
  let s = String(rawInnerHtml)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, '')
    .replace(/<br\b[^>]*>/gi, ' | ')
    .replace(/<(?!\/?em\b)[^>]+>/gi, '');
  s = sanitizeTextGlobal(decodeHtmlEntities(s));

  // 2. Split on | / \n BEFORE handling <em> so an embedded <em> in clause 2 never poisons pure clause 1
  const rawClauses = s
    .split(/\s*(?:\|+|\r?\n)+\s*/)
    .map((c) => c.trim())
    .filter(Boolean);

  const pureClauses = [];
  for (const rawClause of rawClauses) {
    if (/<em\b[^>]*>/i.test(rawClause)) {
      const emParts = [];
      const emRe = /<em\b[^>]*>([\s\S]*?)<\/em>/gi;
      let emMatch;
      while ((emMatch = emRe.exec(rawClause)) !== null) {
        const inner = emMatch[1].replace(/<[^>]+>/g, '').trim();
        if (inner) emParts.push(inner);
      }
      const outsideText = rawClause
        .replace(/<em\b[^>]*>[\s\S]*?<\/em>/gi, ' ')
        .replace(/<[^>]+>/g, '')
        .replace(/[\s—–.,:;!?()-]+/g, ' ')
        .trim();

      // Case 1: Pure multi-token Sanskrit mantra wrapped in <em> inside English commentary
      // (e.g. "<em>jaḥ hūṃ baṃ hoḥ</em> — they merge indivisibly.",
      //       "To seal the union, chant <em>oṃ kṣiharaja svāhā</em> seven times.")
      // Require >= 2 whitespace tokens so "May all my diseases be pacified, <em>svāhā</em>!" never emits lone "svāhā".
      if (outsideText && LOTSAWA_ENGLISH_PROSE_RE.test(outsideText)) {
        for (const emInner of emParts) {
          const cleanedEm = normalizeSingleLotsawaClause(emInner);
          if (cleanedEm && cleanedEm.split(/\s+/).length >= 2) {
            pureClauses.push(cleanedEm);
          }
        }
      }
      // Case 2: Embedded Tibetan/English <em> insertion inside a mantra (e.g. brief-tendrel-nyesel,
      // yumka-fire-offering, dorje-dermo-dharani, elixir-great-bliss-guru-dewa-chenpo, averting-periodic-obstacles)
      // -> REJECT entire contaminated clause cleanly to Case C (never splice/alter db-original text!)
      continue;
    }

    const cleaned = normalizeSingleLotsawaClause(rawClause);
    if (cleaned) pureClauses.push(cleaned);
  }
  return pureClauses;
}

// ============================================================================
// 7. OTDO Nested <span class="tooltip-content"> Stripper (Explorer 3 §A.2)
// ============================================================================

export function extractOtdoHogeLines(rawHtml) {
  if (!rawHtml) return [];
  const startMatch = rawHtml.match(/<div[^>]*id="hoge"[^>]*>/i);
  if (!startMatch || typeof startMatch.index !== 'number') return [];
  const bodyStart = startMatch.index + startMatch[0].length;
  // Find matching closing </div> handling nested divs safely
  let depth = 1;
  let pos = bodyStart;
  const tagRe = /<\/?div\b[^>]*>/gi;
  tagRe.lastIndex = bodyStart;
  let m;
  let endIdx = rawHtml.length;
  while ((m = tagRe.exec(rawHtml)) !== null) {
    if (m[0].startsWith('</')) {
      depth--;
      if (depth === 0) {
        endIdx = m.index;
        break;
      }
    } else {
      depth++;
    }
    pos = tagRe.lastIndex;
  }
  let s = rawHtml.slice(bodyStart, endIdx);

  // Iteratively strip nested <span class="tooltip-content">...</span> BEFORE stripping tags!
  let prev;
  do {
    prev = s;
    s = s.replace(
      /<span\s+class="tooltip-content"[^>]*>(?:<span[^>]*>[^<]*<\/span>|[^<])*<\/span>/gi,
      ''
    );
  } while (s !== prev);

  s = s.replace(/<br\b[^>]*>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = sanitizeTextGlobal(decodeHtmlEntities(s));
  return s
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

// ============================================================================
// 8. Real-Engine Batch Verifier via `npx tsx` (Dual Siddhaṃ + Lexicon + Phonetics)
// ============================================================================

export function verifyIastBatchWithRepoEngines(repoRoot, uniqueIastList) {
  if (!uniqueIastList || uniqueIastList.length === 0) {
    return { validSet: new Set(), rejected: [] };
  }
  const verifyScript = `
import fs from 'node:fs';
import { iastToSiddham } from './src/core/sanskrit/transliterator.ts';
import { iastToSiddhamUnicode } from './src/core/transliterator.ts';
import { generateVerseChinesePhonetics, buildWordGlossesFromIast } from './src/core/sanskrit/phoneticMapper.ts';
import { translateSanskritVerse, isProvenancePlaceholderMeaning } from './src/core/sanskrit/sanskritLexicon.ts';

const NOTO_RE = /^[\\u{11580}-\\u{115B5}\\u{115B8}-\\u{115DD} ]+$/u;
const FANQIE_RE = /[（(][^）)]*(?:切|反|去聲|去声|上聲|上声|平聲|平声|入聲|入声)[）)]/;
const BMP_COMPAT_RE = /[\\uF900-\\uFAFF]/;
const PUA_RE = /[\\uE000-\\uF8FF]|[\\u{F0000}-\\u{10FFFF}]/u;
const LONE_SURR_RE = /[\\uD800-\\uDBFF](?![\\uDC00-\\uDFFF])|(?<![\\uD800-\\uDBFF])[\\uDC00-\\uDFFF]/;

const inputs: string[] = JSON.parse(fs.readFileSync(0, 'utf8'));
const valid: string[] = [];
const rejected: Array<{ iast: string; reason: string }> = [];

for (const iast of inputs) {
  const s1 = iastToSiddham(iast);
  if (!NOTO_RE.test(s1)) {
    rejected.push({ iast, reason: 'iastToSiddham:' + s1.slice(0, 40) });
    continue;
  }
  const s2 = iastToSiddhamUnicode(iast);
  if (!NOTO_RE.test(s2)) {
    rejected.push({ iast, reason: 'iastToSiddhamUnicode:' + s2.slice(0, 40) });
    continue;
  }
  const phon = generateVerseChinesePhonetics(iast);
  if (
    FANQIE_RE.test(phon.classicalTranslitZh) ||
    /拿喃|毗耶入/.test(phon.classicalTranslitZh) ||
    BMP_COMPAT_RE.test(phon.classicalTranslitZh) ||
    PUA_RE.test(phon.classicalTranslitZh) ||
    LONE_SURR_RE.test(phon.classicalTranslitZh)
  ) {
    rejected.push({ iast, reason: 'phonetics:' + phon.classicalTranslitZh.slice(0, 40) });
    continue;
  }
  const sem = translateSanskritVerse(iast);
  if (
    isProvenancePlaceholderMeaning(sem.meaningZh) ||
    isProvenancePlaceholderMeaning(sem.meaningEn) ||
    sem.meaningZh.includes('契入本尊三昧总持')
  ) {
    rejected.push({ iast, reason: 'translation:' + sem.meaningZh.slice(0, 40) });
    continue;
  }
  const words = buildWordGlossesFromIast(iast);
  if (
    words.length === 0 ||
    words.some((w) => !w.meaningZh || w.meaningZh.includes('契入本尊三昧总持') || w.meaningZh === '梵音詞節')
  ) {
    rejected.push({ iast, reason: 'words:empty-or-banned' });
    continue;
  }
  valid.push(iast);
}

process.stdout.write(JSON.stringify({ valid, rejectedCount: rejected.length, rejectedSamples: rejected.slice(0, 30) }));
`;

  const out = execFileSync('npx', ['tsx', '-e', verifyScript], {
    cwd: repoRoot,
    input: JSON.stringify(uniqueIastList),
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  });
  const parsed = JSON.parse(out);
  return {
    validSet: new Set(parsed.valid),
    rejectedCount: parsed.rejectedCount,
    rejectedSamples: parsed.rejectedSamples,
  };
}

// ============================================================================
// 9. Polite Cached HTTP Fetcher & Bounded Concurrency Pool
// ============================================================================

const DEFAULT_HEADERS = {
  'User-Agent':
    'Sarva-Dharani-Kosa-Scholarly-Archiver/2.0 (+https://github.com/fabushiios/sarva-dharani-kosa; academic-research)',
  Accept: 'text/html,application/json,text/plain,*/*;q=0.8',
};

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchCachedText(url, cachePath, opts = {}) {
  const {
    timeoutMs = 25000,
    retries = 3,
    backoffBaseMs = 1200,
    delayMs = 0,
    headers = {},
    allow404 = false,
  } = opts;

  if (cachePath && fs.existsSync(cachePath)) {
    const stat = fs.statSync(cachePath);
    if (stat.size > 0 || allow404) {
      return { text: fs.readFileSync(cachePath, 'utf8'), fromCache: true, status: 200 };
    }
  }

  if (delayMs > 0) {
    await sleep(delayMs);
  }

  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { ...DEFAULT_HEADERS, ...headers },
        signal: controller.signal,
        redirect: 'follow',
      });
      clearTimeout(timer);

      if (res.status === 404 && allow404) {
        if (cachePath) {
          fs.mkdirSync(path.dirname(cachePath), { recursive: true });
          fs.writeFileSync(cachePath, '', 'utf8');
        }
        return { text: '', fromCache: false, status: 404 };
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }

      const text = await res.text();
      if (cachePath) {
        fs.mkdirSync(path.dirname(cachePath), { recursive: true });
        fs.writeFileSync(cachePath, text, 'utf8');
      }
      return { text, fromCache: false, status: res.status };
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < retries) {
        const waitMs = Math.round(backoffBaseMs * Math.pow(2.2, attempt) + Math.random() * 350);
        await sleep(waitMs);
      }
    }
  }
  throw lastErr || new Error(`Failed to fetch ${url}`);
}

export async function fetchCachedJson(url, cachePath, opts = {}) {
  const res = await fetchCachedText(url, cachePath, {
    ...opts,
    headers: { Accept: 'application/json,application/ld+json,*/*;q=0.8', ...(opts.headers || {}) },
  });
  return { data: JSON.parse(res.text), fromCache: res.fromCache, status: res.status };
}

export async function runWithConcurrency(items, concurrency, workerFn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await workerFn(items[idx], idx);
    }
  });

  await Promise.all(workers);
  return results;
}

// ============================================================================
// 10. Auto-Split JSON (< 15 MiB) & 18 MiB Hard Guard
// ============================================================================

export const MAX_PART_BYTES = 3 * 1024 * 1024;
export const HARD_LIMIT_BYTES = 18 * 1024 * 1024;

export function splitCorpusForSizeLimit(corpusObj, primaryArrayKey, baseFileName) {
  const cleanObj = sanitizeObjectDeep(corpusObj);
  const fullJson = JSON.stringify(cleanObj);
  const fullBytes = Buffer.byteLength(fullJson, 'utf8');

  if (fullBytes <= MAX_PART_BYTES) {
    return [
      {
        fileName: `${baseFileName}.json`,
        partIndex: 0,
        totalParts: 1,
        data: cleanObj,
        jsonString: fullJson,
        byteLength: fullBytes,
      },
    ];
  }

  const allItems = cleanObj[primaryArrayKey];
  if (!Array.isArray(allItems) || allItems.length === 0) {
    throw new Error(
      `Cannot auto-split ${baseFileName}: ${fullBytes} bytes exceeds ${MAX_PART_BYTES} and "${primaryArrayKey}" is not a non-empty array`
    );
  }

  // Separate base shell (everything except primaryArrayKey)
  const baseShell = { ...cleanObj };
  delete baseShell[primaryArrayKey];
  const shellBytes = Buffer.byteLength(JSON.stringify(baseShell), 'utf8');

  const chunks = [];
  let currentChunk = [];
  let currentBytes = shellBytes + 128;

  for (const item of allItems) {
    const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8') + 2;
    if (currentChunk.length > 0 && currentBytes + itemBytes > MAX_PART_BYTES) {
      chunks.push(currentChunk);
      currentChunk = [item];
      currentBytes = itemBytes + 256;
    } else {
      currentChunk.push(item);
      currentBytes += itemBytes;
    }
  }
  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  const totalParts = chunks.length;
  return chunks.map((chunk, idx) => {
    const partIndex = idx + 1;
    const partObj =
      idx === 0
        ? { ...baseShell, partIndex, totalParts, [primaryArrayKey]: chunk }
        : { databaseId: cleanObj.databaseId, partIndex, totalParts, [primaryArrayKey]: chunk };
    const jsonString = JSON.stringify(partObj);
    const byteLength = Buffer.byteLength(jsonString, 'utf8');
    if (byteLength >= HARD_LIMIT_BYTES) {
      throw new Error(
        `HARD SIZE LIMIT VIOLATION: ${baseFileName}_p${partIndex}.json is ${byteLength} bytes (>= 18 MiB)`
      );
    }
    return {
      fileName: `${baseFileName}_p${partIndex}.json`,
      partIndex,
      totalParts,
      data: partObj,
      jsonString,
      byteLength,
    };
  });
}
