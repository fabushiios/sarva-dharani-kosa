/**
 * src/core/sanskrit/transliterator.ts
 *
 * Deterministic Sanskrit Multi-Script Transliteration Engine
 * Converts standard IAST (International Alphabet of Sanskrit Transliteration) into:
 * 1. Devanāgarī (天城文 Unicode U+0900..U+097F)
 * 2. Siddhaṃ (悉昙梵字 Unicode U+11580..U+115FF)
 * 3. IPA (International Phonetic Alphabet 国际音标)
 */

// Devanāgarī (U+0900..U+097F) mapping tables

const DEVANAGARI_INDEPENDENT_VOWELS: Record<string, string> = {
  a: 'अ',
  ā: 'आ',
  i: 'इ',
  ī: 'ई',
  u: 'उ',
  ū: 'ऊ',
  ṛ: 'ऋ',
  ṝ: 'ॠ',
  ḷ: 'ऌ',
  ḹ: 'ॡ',
  e: 'ए',
  ai: 'ऐ',
  o: 'ओ',
  au: 'औ',
};

const DEVANAGARI_MATRAS: Record<string, string> = {
  a: '',
  ā: 'ा',
  i: 'ि',
  ī: 'ी',
  u: 'ु',
  ū: 'ू',
  ṛ: 'ृ',
  ṝ: 'ॄ',
  ḷ: 'ॢ',
  ḹ: 'ॣ',
  e: 'े',
  ai: 'ै',
  o: 'ो',
  au: 'ौ',
};

const DEVANAGARI_CONSONANTS: Record<string, string> = {
  k: 'क',
  kh: 'ख',
  g: 'ग',
  gh: 'घ',
  ṅ: 'ङ',
  c: 'च',
  ch: 'छ',
  j: 'ज',
  jh: 'झ',
  ñ: 'ञ',
  ṭ: 'ट',
  ṭh: 'ठ',
  ḍ: 'ड',
  ḍh: 'ढ',
  ṇ: 'ण',
  t: 'त',
  th: 'थ',
  d: 'द',
  dh: 'ध',
  n: 'न',
  p: 'प',
  ph: 'फ',
  b: 'ब',
  bh: 'भ',
  m: 'म',
  y: 'य',
  r: 'र',
  l: 'ल',
  v: 'व',
  ś: 'श',
  ṣ: 'ष',
  s: 'स',
  h: 'ह',
  ḻ: 'ळ',
};

const DEVANAGARI_VIRAMA = '्';

// Siddhaṃ Unicode Block (U+11580..U+115FF)
const SIDDHAM_INDEPENDENT_VOWELS: Record<string, string> = {
  a: '𑖀',
  ā: '𑖁',
  i: '𑖂',
  ī: '𑖃',
  u: '𑖄',
  ū: '𑖅',
  ṛ: '𑖆',
  ṝ: '𑖇',
  ḷ: '𑖈',
  ḹ: '𑖉',
  e: '𑖊',
  ai: '𑖋',
  o: '𑖌',
  au: '𑖍',
};

const SIDDHAM_MATRAS: Record<string, string> = {
  a: '',
  ā: '𑖯',
  i: '𑖰',
  ī: '𑖱',
  u: '𑖲',
  ū: '𑖳',
  ṛ: '𑖴',
  ṝ: '𑖵',
  // Unicode Standard Ch. 15 (Siddham): U+115B6..U+115B7 are reserved;
  // post-consonantal vocalic ḷ / ḹ are represented as virāma + la + vocalic r/rr sign
  ḷ: '𑖿𑖩𑖴',
  ḹ: '𑖿𑖩𑖵',
  e: '𑖸',
  ai: '𑖹',
  o: '𑖺',
  au: '𑖻',
};

const SIDDHAM_CONSONANTS: Record<string, string> = {
  k: '𑖎',
  kh: '𑖏',
  g: '𑖐',
  gh: '𑖑',
  ṅ: '𑖒',
  c: '𑖓',
  ch: '𑖔',
  j: '𑖕',
  jh: '𑖖',
  ñ: '𑖗',
  ṭ: '𑖘',
  ṭh: '𑖙',
  ḍ: '𑖚',
  ḍh: '𑖛',
  ṇ: '𑖜',
  t: '𑖝',
  th: '𑖞',
  d: '𑖟',
  dh: '𑖠',
  n: '𑖡',
  p: '𑖢',
  ph: '𑖣',
  b: '𑖤',
  bh: '𑖥',
  m: '𑖦',
  y: '𑖧',
  r: '𑖨',
  l: '𑖩',
  v: '𑖪',
  ś: '𑖫',
  ṣ: '𑖬',
  s: '𑖭',
  h: '𑖮',
  ḻ: '𑖩',
};

const SIDDHAM_VIRAMA = '𑖿';

const DEVANAGARI_TO_IAST_VOWELS: Record<string, string> = Object.fromEntries(
  Object.entries(DEVANAGARI_INDEPENDENT_VOWELS).map(([iast, deva]) => [deva, iast])
);

const DEVANAGARI_TO_IAST_MATRAS: Record<string, string> = Object.fromEntries(
  Object.entries(DEVANAGARI_MATRAS)
    .filter(([, deva]) => deva.length > 0)
    .map(([iast, deva]) => [deva, iast])
);

const DEVANAGARI_TO_IAST_CONSONANTS: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(DEVANAGARI_CONSONANTS).map(([iast, deva]) => [deva, iast])
  ),
  ळ: 'ḻ',
  // Precomposed NFC Devanāgarī nukta consonants (U+0929, U+0931, U+0934 do not decompose under NFC)
  ऩ: 'n',
  ऱ: 'r',
  ऴ: 'ḻ',
};

const SIDDHAM_TO_IAST_VOWELS: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(SIDDHAM_INDEPENDENT_VOWELS).map(([iast, sid]) => [sid, iast])
  ),
  // Unicode 8.0 Siddhaṃ alternate independent vowels (U+115D8..U+115DB)
  '\u{115D8}': 'i',
  '\u{115D9}': 'i',
  '\u{115DA}': 'ī',
  '\u{115DB}': 'u',
};

const SIDDHAM_TO_IAST_MATRAS: Record<string, string> = {
  '𑖯': 'ā',
  '𑖰': 'i',
  '𑖱': 'ī',
  '𑖲': 'u',
  '𑖳': 'ū',
  '𑖴': 'ṛ',
  '𑖵': 'ṝ',
  '𑖸': 'e',
  '𑖹': 'ai',
  '𑖺': 'o',
  '𑖻': 'au',
  '\u{115DC}': 'u',
  '\u{115DD}': 'ū',
};

const SIDDHAM_TO_IAST_CONSONANTS: Record<string, string> = Object.fromEntries(
  Object.entries(SIDDHAM_CONSONANTS)
    .filter(([iast]) => iast !== 'ḻ')
    .map(([iast, sid]) => [sid, iast])
);

/**
 * Convert embedded Devanāgarī script (U+0900..U+097F) to standard IAST
 */
export function devanagariToIast(text: string): string {
  // Strip Vedic accents (U+0951..U+0954), abbreviation sign (U+0970), and ZWJ/ZWNJ BEFORE lookahead
  // so sequences like `क\u0951ा` cleanly resolve to `kā` instead of `kaा`.
  const norm = text
    .normalize('NFC')
    .replace(/[\u0951-\u0954\u0970\u200c\u200d]/g, '');
  let out = '';
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch >= '\u0966' && ch <= '\u096F') {
      out += String(ch.charCodeAt(0) - 0x0966);
      continue;
    }
    const next = norm[i + 1];
    if (DEVANAGARI_TO_IAST_CONSONANTS[ch]) {
      out += DEVANAGARI_TO_IAST_CONSONANTS[ch];
      if (next === DEVANAGARI_VIRAMA) {
        i++;
      } else if (next && DEVANAGARI_TO_IAST_MATRAS[next]) {
        out += DEVANAGARI_TO_IAST_MATRAS[next];
        i++;
      } else if (next === '\u093C') {
        // Combining Nukta (NFC decomposes U+0958..U+095F into base + U+093C)
        i++;
        const afterNukta = norm[i + 1];
        if (afterNukta === DEVANAGARI_VIRAMA) {
          i++;
        } else if (afterNukta && DEVANAGARI_TO_IAST_MATRAS[afterNukta]) {
          out += DEVANAGARI_TO_IAST_MATRAS[afterNukta];
          i++;
        } else {
          out += 'a';
        }
      } else {
        out += 'a';
      }
    } else if (DEVANAGARI_TO_IAST_VOWELS[ch]) {
      out += DEVANAGARI_TO_IAST_VOWELS[ch];
    } else if (ch === 'ं') {
      out += 'ṃ';
    } else if (ch === 'ः') {
      out += 'ḥ';
    } else if (ch === 'ँ') {
      out += i > 0 && norm[i - 1] === DEVANAGARI_VIRAMA ? '\u0310' : 'm\u0310';
    } else if (ch === 'ऽ') {
      out += "'";
    } else if (ch === 'ॐ') {
      out += 'oṃ';
    } else if (ch === '॥') {
      out += ' || ';
    } else if (ch === '।') {
      out += ' | ';
    } else if (ch !== '\u093C' && ch !== DEVANAGARI_VIRAMA) {
      out += ch;
    }
  }
  return out;
}

/**
 * Convert embedded Siddhaṃ script (U+11580..U+115FF) to standard IAST
 */
export function siddhamToIast(text: string): string {
  const len = text.length;
  let out = '';
  // Fast codepoint iteration without allocating Array.from(text)
  const readCp = (pos: number): { ch: string; cp: number; step: number } => {
    const cp = text.codePointAt(pos) ?? 0;
    const step = cp > 0xffff ? 2 : 1;
    const ch = step === 2 ? text.slice(pos, pos + 2) : text[pos];
    return { ch, cp, step };
  };

  let prevWasVirama = false;
  let i = 0;
  while (i < len) {
    const cur = readCp(i);
    const ch = cur.ch;
    const consIast = SIDDHAM_TO_IAST_CONSONANTS[ch];
    if (consIast) {
      out += consIast;
      let lookPos = i + cur.step;
      let skippedNukta = false;
      if (lookPos < len && text.codePointAt(lookPos) === 0x115c0) {
        lookPos += 2;
        skippedNukta = true;
      }
      if (lookPos < len) {
        const nextCp = text.codePointAt(lookPos) ?? 0;
        if (nextCp === 0x115bf) {
          // Check virāma + la (U+115A9) + vocalic r/rr sign (U+115B4/U+115B5)
          const p1 = lookPos + 2;
          const p2 = p1 + 2;
          if (p2 < len && text.codePointAt(p1) === 0x115a9) {
            const m2 = text.codePointAt(p2);
            if (m2 === 0x115b4 || m2 === 0x115b5) {
              out += m2 === 0x115b4 ? 'ḷ' : 'ḹ';
              i = p2 + 2;
              prevWasVirama = false;
              continue;
            }
          }
          i = lookPos + 2;
          prevWasVirama = true;
          continue;
        }
        const nextStep = nextCp > 0xffff ? 2 : 1;
        const nextCh = nextStep === 2 ? text.slice(lookPos, lookPos + 2) : text[lookPos];
        const matraIast = SIDDHAM_TO_IAST_MATRAS[nextCh];
        if (matraIast) {
          out += matraIast;
          i = lookPos + nextStep;
          prevWasVirama = false;
          continue;
        }
      }
      out += 'a';
      i = skippedNukta ? lookPos : i + cur.step;
      prevWasVirama = false;
    } else if (SIDDHAM_TO_IAST_VOWELS[ch]) {
      out += SIDDHAM_TO_IAST_VOWELS[ch];
      i += cur.step;
      prevWasVirama = false;
    } else if (cur.cp === 0x115bc) {
      out += prevWasVirama ? '\u0310' : 'm\u0310';
      i += cur.step;
      prevWasVirama = false;
    } else if (cur.cp === 0x115bd) {
      out += 'ṃ';
      i += cur.step;
      prevWasVirama = false;
    } else if (cur.cp === 0x115be) {
      out += 'ḥ';
      i += cur.step;
      prevWasVirama = false;
    } else if (cur.cp === 0x115c3) {
      out += ' || ';
      i += cur.step;
      prevWasVirama = false;
    } else if (cur.cp === 0x115c2) {
      out += ' | ';
      i += cur.step;
      prevWasVirama = false;
    } else if (cur.cp === 0x115c4 || cur.cp === 0x115c5) {
      out += ' ';
      i += cur.step;
      prevWasVirama = false;
    } else {
      prevWasVirama = cur.cp === 0x115bf;
      if (cur.cp < 0x11580 || cur.cp > 0x115ff) {
        out += ch;
      }
      i += cur.step;
    }
  }
  return out;
}

const IPA_MAP: Record<string, string> = {
  a: 'ɐ',
  ā: 'ɑː',
  i: 'ɪ',
  ī: 'iː',
  u: 'ʊ',
  ū: 'uː',
  ṛ: 'r̩',
  ṝ: 'r̩ː',
  ḷ: 'l̩',
  ḹ: 'l̩ː',
  e: 'eː',
  ai: 'ɐi̯',
  o: 'oː',
  au: 'ɐu̯',
  k: 'k',
  kh: 'kʰ',
  g: 'ɡ',
  gh: 'ɡʱ',
  ṅ: 'ŋ',
  c: 't͡ɕ',
  ch: 't͡ɕʰ',
  j: 'd͡ʑ',
  jh: 'd͡ʑʱ',
  ñ: 'ɲ',
  ṭ: 'ʈ',
  ṭh: 'ʈʰ',
  ḍ: 'ɖ',
  ḍh: 'ɖʱ',
  ṇ: 'ɳ',
  t: 't̪',
  th: 't̪ʰ',
  d: 'd̪',
  dh: 'd̪ʱ',
  n: 'n̪',
  p: 'p',
  ph: 'pʰ',
  b: 'b',
  bh: 'bʱ',
  m: 'm',
  y: 'j',
  r: 'ɾ',
  l: 'l',
  v: 'ʋ',
  ś: 'ɕ',
  ṣ: 'ʂ',
  s: 's',
  h: 'ɦ',
  ḻ: 'ɭ',
  ṃ: 'm',
  ṁ: 'm',
  ḥ: 'h',
};

// ============================================================================
// O(1) CharCode FSM Tables & Bounded LRU Caches
// ============================================================================

export const IAST_VOWEL_ORDER = [
  'a', 'ā', 'i', 'ī', 'u', 'ū', 'ṛ', 'ṝ', 'ḷ', 'ḹ', 'e', 'ai', 'o', 'au',
] as const;

export const IAST_CONS_ORDER = [
  'k', 'kh', 'g', 'gh', 'ṅ',
  'c', 'ch', 'j', 'jh', 'ñ',
  'ṭ', 'ṭh', 'ḍ', 'ḍh', 'ṇ',
  't', 'th', 'd', 'dh', 'n',
  'p', 'ph', 'b', 'bh', 'm',
  'y', 'r', 'l', 'v', 'ś', 'ṣ', 's', 'h', 'ḻ',
] as const;

// Lookup table for charCode < 0x1E70:
//   >= 0: vowel ID in IAST_VOWEL_ORDER (0..13)
//   <= -10: consonant ID -(val + 10) in IAST_CONS_ORDER (0..33)
//   -1: non-phoneme character
export const IAST_TOKEN_TABLE_MAX = 0x1e70;
export const IAST_CHAR_TO_TOKEN = new Int8Array(IAST_TOKEN_TABLE_MAX).fill(-1);
export const IAST_CONS_CAN_ASPIRATE = new Uint8Array(IAST_CONS_ORDER.length);

for (let idx = 0; idx < IAST_VOWEL_ORDER.length; idx++) {
  const tok = IAST_VOWEL_ORDER[idx];
  if (tok.length === 1) {
    IAST_CHAR_TO_TOKEN[tok.charCodeAt(0)] = idx;
  }
}
for (let idx = 0; idx < IAST_CONS_ORDER.length; idx++) {
  const tok = IAST_CONS_ORDER[idx];
  if (tok.length === 1) {
    IAST_CHAR_TO_TOKEN[tok.charCodeAt(0)] = -(idx + 10);
  } else if (tok.length === 2 && tok.charCodeAt(1) === 104 /* 'h' */) {
    IAST_CONS_CAN_ASPIRATE[idx - 1] = 1;
  }
}

const DEVA_VOWEL_IND_U16 = new Uint16Array(
  IAST_VOWEL_ORDER.map((v) => DEVANAGARI_INDEPENDENT_VOWELS[v].charCodeAt(0))
);
const DEVA_MATRA_U16 = new Uint16Array(
  IAST_VOWEL_ORDER.map((v) => (DEVANAGARI_MATRAS[v].length > 0 ? DEVANAGARI_MATRAS[v].charCodeAt(0) : 0))
);
const DEVA_CONS_U16 = new Uint16Array(
  IAST_CONS_ORDER.map((c) => DEVANAGARI_CONSONANTS[c].charCodeAt(0))
);

const SIDDHAM_HI = 0xd805;
const SID_VOWEL_IND_LO = new Uint16Array(
  IAST_VOWEL_ORDER.map((v) => SIDDHAM_INDEPENDENT_VOWELS[v].charCodeAt(1))
);
// 0 = inherent 'a' (empty), 1 = ḷ (𑖿𑖩𑖴), 2 = ḹ (𑖿𑖩𑖵), else low surrogate of single Siddhaṃ matra
const SID_MATRA_LO = new Uint16Array(
  IAST_VOWEL_ORDER.map((v) => {
    const m = SIDDHAM_MATRAS[v];
    if (m.length === 0) return 0;
    if (m.length === 2) return m.charCodeAt(1);
    return v === 'ḷ' ? 1 : 2;
  })
);
const SID_CONS_LO = new Uint16Array(
  IAST_CONS_ORDER.map((c) => SIDDHAM_CONSONANTS[c].charCodeAt(1))
);

const IPA_VOWEL_ARR = IAST_VOWEL_ORDER.map((v) => IPA_MAP[v]);
const IPA_CONS_ARR = IAST_CONS_ORDER.map((c) => IPA_MAP[c]);

let scratchU16 = new Uint16Array(16384);
function getScratchU16(minCap: number): Uint16Array {
  if (scratchU16.length < minCap) {
    scratchU16 = new Uint16Array(Math.max(minCap, scratchU16.length * 2));
  }
  return scratchU16;
}

function u16SliceToString(buf: Uint16Array, len: number): string {
  if (len === 0) return '';
  if (len <= 4096) {
    return String.fromCharCode.apply(null, buf.subarray(0, len) as unknown as number[]);
  }
  let out = '';
  for (let off = 0; off < len; off += 4096) {
    const end = off + 4096 < len ? off + 4096 : len;
    out += String.fromCharCode.apply(null, buf.subarray(off, end) as unknown as number[]);
  }
  return out;
}

// Word boundary ASCII lookup tables matching WORD_BOUNDARY_BEFORE_RE & WORD_BOUNDARY_AFTER_RE
const WORD_BOUNDARY_BEFORE_RE = /[\s|/.,;!—–\-(\[:"'‘“]/;
const WORD_BOUNDARY_AFTER_RE = /[\s|/.,;!—–\-)\]:"'’”]/;

const WB_BEFORE_ASCII = new Uint8Array(128);
const WB_AFTER_ASCII = new Uint8Array(128);
for (let c = 0; c < 128; c++) {
  const ch = String.fromCharCode(c);
  if (WORD_BOUNDARY_BEFORE_RE.test(ch)) WB_BEFORE_ASCII[c] = 1;
  if (WORD_BOUNDARY_AFTER_RE.test(ch)) WB_AFTER_ASCII[c] = 1;
}

function isWordBoundaryBeforeCode(code: number): boolean {
  if (code < 128) return WB_BEFORE_ASCII[code] === 1;
  if (code === 0x2014 || code === 0x2013 || code === 0x2018 || code === 0x201c || code === 0x00a0 || code === 0x3000) {
    return true;
  }
  return WORD_BOUNDARY_BEFORE_RE.test(String.fromCharCode(code));
}

function isWordBoundaryAfterCode(code: number): boolean {
  if (code < 128) return WB_AFTER_ASCII[code] === 1;
  if (code === 0x2014 || code === 0x2013 || code === 0x2019 || code === 0x201d || code === 0x00a0 || code === 0x3000) {
    return true;
  }
  return WORD_BOUNDARY_AFTER_RE.test(String.fromCharCode(code));
}

// Fast-path NFC-safe & editorial-free character table for cleanEditorialIast & prepIastForFsm.
// Bit 1: editorial-clean & NFC-safe.
// Bit 2: also lowercase & free of foreign loan chars (ḷöäùźńfwzqx).
const FAST_TABLE_MAX = 0x2020;
const CLEAN_FAST_FLAGS = new Uint8Array(FAST_TABLE_MAX);
for (let c = 0x41; c <= 0x5a; c++) CLEAN_FAST_FLAGS[c] = 1; // A-Z (clean, but uppercase)
for (let c = 0x61; c <= 0x7a; c++) CLEAN_FAST_FLAGS[c] = 3; // a-z (clean + lowercase)
// Clear bit 2 for ASCII foreign loan chars f, w, z, q, x
for (const ch of 'fwzqx') {
  CLEAN_FAST_FLAGS[ch.charCodeAt(0)] = 1;
}
for (const ch of "!'(),-./:;?|`~]}>") {
  CLEAN_FAST_FLAGS[ch.charCodeAt(0)] = 3;
}
for (const ch of "āīūṛṝḹḻṅñṭḍṇśṣṃṁḥ’‘–—") {
  CLEAN_FAST_FLAGS[ch.charCodeAt(0)] = 3;
}
// ḷ is clean & lowercase, but needs foreign-loan check (ḷ before vowel -> ḻ)
CLEAN_FAST_FLAGS['ḷ'.charCodeAt(0)] = 1;
for (const ch of "ĀĪŪṚṜḶḸḺṄÑṬḌṆŚṢṂṀḤ") {
  CLEAN_FAST_FLAGS[ch.charCodeAt(0)] = 1;
}

function fastCleanEditorialIast(raw: string): string | null {
  const len = raw.length;
  if (len === 0) return '';
  let start = 0;
  while (start < len && raw.charCodeAt(start) === 32) start++;
  let end = len;
  while (end > start && raw.charCodeAt(end - 1) === 32) end--;
  if (start === end) return '';
  let prevSpace = false;
  for (let i = start; i < end; i++) {
    const code = raw.charCodeAt(i);
    if (code === 32) {
      if (prevSpace) return null;
      prevSpace = true;
      continue;
    }
    prevSpace = false;
    if (code >= FAST_TABLE_MAX || (CLEAN_FAST_FLAGS[code] & 1) === 0) {
      return null;
    }
  }
  return start === 0 && end === len ? raw : raw.slice(start, end);
}

function prepIastForFsm(rawInput: string): string {
  const len = rawInput.length;
  if (len === 0) return '';
  let start = 0;
  while (start < len && rawInput.charCodeAt(start) === 32) start++;
  let end = len;
  while (end > start && rawInput.charCodeAt(end - 1) === 32) end--;
  if (start === end) return '';
  let prevSpace = false;
  let allLowerNoLoan = true;
  let allClean = true;
  for (let i = start; i < end; i++) {
    const code = rawInput.charCodeAt(i);
    if (code === 32) {
      if (prevSpace) {
        allClean = false;
        break;
      }
      prevSpace = true;
      continue;
    }
    prevSpace = false;
    const f = code < FAST_TABLE_MAX ? CLEAN_FAST_FLAGS[code] : 0;
    if ((f & 1) === 0) {
      allClean = false;
      break;
    }
    if ((f & 2) === 0) {
      allLowerNoLoan = false;
    }
  }
  if (allClean) {
    const trimmed = start === 0 && end === len ? rawInput : rawInput.slice(start, end);
    return allLowerNoLoan ? trimmed : normalizeForeignSanskritLoans(trimmed.toLowerCase());
  }
  return normalizeForeignSanskritLoans(cleanEditorialIast(rawInput).toLowerCase());
}

const TRANS_LRU_MAX = 4096;
const TRANS_LRU_REFRESH_THRESHOLD = 3072;
const TRANS_LRU_MAX_KEY_LEN = 16384;

const devaCache = new Map<string, string>();
const siddhamCache = new Map<string, string>();
const ipaCache = new Map<string, string>();

function lruGet(cache: Map<string, string>, key: string): string | undefined {
  const hit = cache.get(key);
  if (hit !== undefined) {
    if (cache.size > TRANS_LRU_REFRESH_THRESHOLD) {
      cache.delete(key);
      cache.set(key, hit);
    }
    return hit;
  }
  return undefined;
}

function lruSet(cache: Map<string, string>, key: string, value: string): void {
  if (key.length > TRANS_LRU_MAX_KEY_LEN) return;
  if (cache.size >= TRANS_LRU_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

function appendIpaNasalization(out: string): string {
  const len = out.length;
  if (len === 0) return 'ɐ\u0303';
  const last = out.charCodeAt(len - 1);
  if (last === 32 || last === 9 || last === 10 || last === 13 || last === 124 /* | */ || last === 0x2016 /* ‖ */) {
    return `${out}ɐ\u0303`;
  }
  if (last === 0x02d0 /* ː */) {
    return `${out.slice(0, -1)}\u0303ː`;
  }
  if (len >= 2 && last === 0x032f /* ◌̯ */) {
    const prev = out.charCodeAt(len - 2);
    if (prev === 105 /* i */ || prev === 117 /* u */) {
      return `${out.slice(0, -2)}\u0303${out.slice(-2)}`;
    }
  }
  return `${out}\u0303`;
}

const EDITORIAL_DEVANAGARI_RE = /[\u0900-\u097F]/;
const EDITORIAL_SIDDHAM_RE = /[\u{11580}-\u{115FF}]/u;
const EDITORIAL_CANDRABINDU_RE = /[\u0310\u0901]/;
const EDITORIAL_CTRL_RE = /[\x00-\x1f\x7f\u00AD]/;
const EDITORIAL_DIGIT_RE = /\d/;
const EDITORIAL_SYMBOL_RE = /[@#*+$^&%=_\\§"“”«»]/;
const EDITORIAL_O_BAR_RE = /[ōŌ]/;
const EDITORIAL_E_BAR_RE = /[ēĒ]/;
const EDITORIAL_MULTI_WS_RE = /\s{2,}|[^\S ]/;

/**
 * Clean GRETIL / SARIT / manuscript editorial brackets & apparatus while normalizing
 * embedded Devanāgarī / Siddhaṃ / Candrabindu (`m̐`, `U+0310`) into pure Sanskrit IAST.
 */
export function cleanEditorialIast(raw: string): string {
  if (!raw) return '';
  const fast = fastCleanEditorialIast(raw);
  if (fast !== null) return fast;

  let s = raw.normalize('NFC');
  if (EDITORIAL_CTRL_RE.test(s)) {
    s = s.replace(/[\x00-\x1f\x7f\u00AD]/g, ' ');
  }

  if (EDITORIAL_DEVANAGARI_RE.test(s)) {
    s = s.replace(/[\u0900-\u097F\u200c\u200d]+/g, (m) => devanagariToIast(m));
  }
  if (EDITORIAL_SIDDHAM_RE.test(s)) {
    s = s.replace(/[\u{11580}-\u{115FF}]+/gu, (m) => siddhamToIast(m));
  }

  // Canonicalize Candrabindu (`m̐`, `ṃ̐`, `ṁ̐`, `ँ`, or post-vocalic `\u0310` as in `hū̐`)
  // while preserving post-consonantal anunāsika (e.g. `tāl̐`, `y̐`, `v̐`).
  if (EDITORIAL_CANDRABINDU_RE.test(s)) {
    s = s
      .replace(/[mṃṁ]\u0310/gi, 'm\u0310')
      .replace(/\u0901/g, 'm\u0310')
      .replace(/([aāiīuūṛṝḷḹeēoō])\u0310/gi, '$1m\u0310');
  }

  if (s.indexOf('\\') !== -1) {
    s = s
      .replace(/\\var\{[^}]*(?:\}|$)/g, '')
      .replace(/\\[A-Za-z]+\s*\}?/g, '');
  }
  if (s.indexOf('{') !== -1) {
    s = s.replace(/\{\\[^}\s]*\}?/g, '');
  }
  if (s.indexOf('<') !== -1) {
    s = s.replace(/<<[^>]*>>/g, '');
  }
  if (s.indexOf('@') !== -1) {
    s = s.replace(/@[^@]*@@/g, '');
  }
  if (s.indexOf('〚') !== -1) {
    s = s.replace(/〚[^〛]*〛/g, '');
  }
  const hasDigit = EDITORIAL_DIGIT_RE.test(s);
  if (hasDigit) {
    s = s.replace(/\bCMP\d+\.\d+\/?/g, '');
    if (s.indexOf('_') !== -1) {
      s = s.replace(/\(?\b[A-Z][A-Za-z0-9]{1,8}_\d+(?:\.\d+)*\b\)?/g, '');
    }
  }
  if (s.indexOf('[') !== -1) {
    s = s.replace(
      /\[(?:\s*\d+[rv]\d*\s*|\s*fol\.[^\]]*|\s*p\.[^\]]*|\s*missing\b[^\]]*|\s*lacuna\b[^\]]*|\s*explicit\b[^\]]*|\s*illegible\b[^\]]*|\s*\?+\s*|\s*\.+\s*)\]/gi,
      ''
    );
  }
  if (hasDigit && s.indexOf('ñ') !== -1) {
    s = s.replace(/ñ\d+\.\d+/g, '');
  }
  if (s.indexOf('[') !== -1) {
    s = s.replace(/\[([^\]]*)\]/g, '$1');
  }
  if (s.indexOf('{') !== -1) {
    s = s.replace(/\{([^}]*)\}/g, '');
  }
  if (s.indexOf('<') !== -1) {
    s = s.replace(/<([^>]*)>/g, '$1');
  }
  if (hasDigit && s.indexOf('2') !== -1) {
    s = s.replace(
      /(^|[^|/\d\s]\s+|\s+)([a-zA-ZāīūṛṝḷḹḻēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸḺĒŌṂṀḤṄÑṬḌṆŚṢ'\u0310]{2,})\s+2(?!\s*\|\|)(?=\s*(?:[|/,;.]|$|\s+[a-zA-ZāīūṛṝḷḹḻēōṃṁḥṅñṭḍṇśṣĀĪŪṚṜḶḸḺĒŌṂṀḤṄÑṬḌṆŚṢ]))/g,
      (match, lead: string, word: string) =>
        /^(?:svāhā|svaha|namaḥ|namo|oṃ|hūṃ|phaṭ|vauṣaṭ)$/i.test(word) ? match : `${lead}${word} ${word}`
    );
  }
  if (EDITORIAL_SYMBOL_RE.test(s)) {
    s = s.replace(/[@#*+$^&%=_\\§"“”«»]/g, ' ');
  }
  if (EDITORIAL_O_BAR_RE.test(s)) {
    s = s.replace(/[ōŌ]/g, 'o');
  }
  if (EDITORIAL_E_BAR_RE.test(s)) {
    s = s.replace(/[ēĒ]/g, 'e');
  }
  if (EDITORIAL_MULTI_WS_RE.test(s)) {
    s = s.replace(/\s+/g, ' ');
  }
  return s.trim();
}

const FOREIGN_LOAN_GUARD_RE = /[ḷöäùźńfwzqx]/;

export function normalizeForeignSanskritLoans(lowerIast: string): string {
  if (!FOREIGN_LOAN_GUARD_RE.test(lowerIast)) {
    return lowerIast;
  }
  return lowerIast
    .replace(/ḷ(?=[aāiīuūṛṝeoēō])/g, 'ḻ')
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

/**
 * Internal O(L) Devanāgarī FSM for already-cleaned, lowercased, loan-normalized IAST.
 */
export function iastToDevanagariCleaned(input: string): string {
  const len = input.length;
  if (len === 0) return '';
  const buf = getScratchU16(len * 2 + 2);
  let outLen = 0;
  let i = 0;
  let afterConsonant = false;

  while (i < len) {
    const c0 = input.charCodeAt(i);
    const c1 = i + 1 < len ? input.charCodeAt(i + 1) : 0;

    // Sacred Om ligature at word boundary (`om̐`, `oṃ`, `oṁ`, `om`)
    if (c0 === 111 /* 'o' */ && (i === 0 || isWordBoundaryBeforeCode(input.charCodeAt(i - 1)))) {
      let omLen = 0;
      if (c1 === 109 /* 'm' */) {
        omLen = i + 2 < len && input.charCodeAt(i + 2) === 0x0310 ? 3 : 2;
      } else if (c1 === 0x1e43 /* 'ṃ' */ || c1 === 0x1e41 /* 'ṁ' */) {
        omLen = 2;
      }
      if (omLen > 0) {
        const afterIdx = i + omLen;
        if (afterIdx >= len || isWordBoundaryAfterCode(input.charCodeAt(afterIdx))) {
          buf[outLen++] = 0x0950; // ॐ
          i += omLen;
          afterConsonant = false;
          continue;
        }
      }
    }

    // Punctuation & Dandas
    if (c0 === 124 /* '|' */ || c0 === 47 /* '/' */) {
      if (afterConsonant) {
        buf[outLen++] = 0x094d; // ्
        afterConsonant = false;
      }
      if (c1 === c0) {
        buf[outLen++] = 0x0965; // ॥
        i += 2;
      } else {
        buf[outLen++] = 0x0964; // ।
        i += 1;
      }
      continue;
    }

    // Avagraha
    if (c0 === 39 /* "'" */ || c0 === 0x2019 /* '’' */) {
      if (afterConsonant) {
        buf[outLen++] = 0x094d;
        afterConsonant = false;
      }
      buf[outLen++] = 0x093d; // ऽ
      i += 1;
      continue;
    }

    // Post-consonantal anunāsika (`l̐`, `y̐`, `v̐` -> `ल्ँ`)
    if (c0 === 0x0310) {
      if (afterConsonant) {
        buf[outLen++] = 0x094d;
        afterConsonant = false;
      }
      buf[outLen++] = 0x0901; // ँ
      i += 1;
      continue;
    }

    // Candrabindu (`m̐`), Anusvāra (`ṃ`/`ṁ`), & Visarga (`ḥ`)
    // If preceded directly by a bare consonant with no vowel (e.g. `kṃ`), close with virāma first
    // so an inherent `a` is never fabricated.
    if (c0 === 109 /* 'm' */ && c1 === 0x0310) {
      if (afterConsonant) {
        buf[outLen++] = 0x094d;
        afterConsonant = false;
      }
      buf[outLen++] = 0x0901; // ँ
      i += 2;
      continue;
    }
    if (c0 === 0x1e43 /* 'ṃ' */ || c0 === 0x1e41 /* 'ṁ' */) {
      if (afterConsonant) {
        buf[outLen++] = 0x094d;
        afterConsonant = false;
      }
      buf[outLen++] = 0x0902; // ं
      i += 1;
      continue;
    }
    if (c0 === 0x1e25 /* 'ḥ' */) {
      if (afterConsonant) {
        buf[outLen++] = 0x094d;
        afterConsonant = false;
      }
      buf[outLen++] = 0x0903; // ः
      i += 1;
      continue;
    }

    // O(1) Vowel / Consonant lookup
    const tok = c0 < IAST_TOKEN_TABLE_MAX ? IAST_CHAR_TO_TOKEN[c0] : -1;
    if (tok >= 0) {
      let vid = tok;
      if (vid === 0 /* 'a' */) {
        if (c1 === 105 /* 'i' */) {
          vid = 11; // 'ai'
          i += 2;
        } else if (c1 === 117 /* 'u' */) {
          vid = 13; // 'au'
          i += 2;
        } else {
          i += 1;
        }
      } else {
        i += 1;
      }
      if (afterConsonant) {
        const m = DEVA_MATRA_U16[vid];
        if (m !== 0) buf[outLen++] = m;
        afterConsonant = false;
      } else {
        buf[outLen++] = DEVA_VOWEL_IND_U16[vid];
      }
      continue;
    }

    if (tok <= -10) {
      let cid = -(tok + 10);
      if (c1 === 104 /* 'h' */ && IAST_CONS_CAN_ASPIRATE[cid]) {
        cid += 1;
        i += 2;
      } else {
        i += 1;
      }
      if (afterConsonant) {
        buf[outLen++] = 0x094d;
      }
      buf[outLen++] = DEVA_CONS_U16[cid];
      afterConsonant = true;
      continue;
    }

    // Whitespace or other character
    if (afterConsonant) {
      buf[outLen++] = 0x094d;
      afterConsonant = false;
    }
    buf[outLen++] = c0;
    i += 1;
  }

  if (afterConsonant) {
    buf[outLen++] = 0x094d;
  }

  return u16SliceToString(buf, outLen);
}

/**
 * Convert IAST string to Devanāgarī script
 */
export function iastToDevanagari(rawInput: string): string {
  if (!rawInput) return '';
  const cached = lruGet(devaCache, rawInput);
  if (cached !== undefined) return cached;

  const input = prepIastForFsm(rawInput);
  const out = iastToDevanagariCleaned(input);
  lruSet(devaCache, rawInput, out);
  return out;
}

/**
 * Internal O(L) Siddhaṃ FSM for already-cleaned, lowercased, loan-normalized IAST.
 */
export function iastToSiddhamCleaned(rawCleaned: string): string {
  // Collapse numbered verse separators (`| 2 |`, `|| 2 ||`) to double-daṇḍa so dropping ASCII digits
  // (absent from NotoSansSiddham cmap) never produces duplicated adjacent daṇḍas (`𑗂 𑗂`).
  const input =
    rawCleaned.indexOf('|') !== -1
      ? rawCleaned.replace(/\|{1,2}\s*\d+\s*\|{1,2}/g, ' || ')
      : rawCleaned;
  const len = input.length;
  if (len === 0) return '';
  const buf = getScratchU16(len * 6 + 8);
  let outLen = 0;
  let i = 0;
  let afterConsonant = false;
  let hasCarrier = false;
  let pendingSpace = false;

  while (i < len) {
    const c0 = input.charCodeAt(i);
    const c1 = i + 1 < len ? input.charCodeAt(i + 1) : 0;

    // Sacred Om at word boundary: canonicalize standalone ASCII `om` -> `𑖌𑖽` (`oṃ`),
    // matching `iastToDevanagari` ('ॐ') and `iastToSiddhamUnicode` ('𑖌𑖽').
    if (
      c0 === 111 /* 'o' */ &&
      c1 === 109 /* 'm' */ &&
      (i === 0 || isWordBoundaryBeforeCode(input.charCodeAt(i - 1))) &&
      (i + 2 >= len || isWordBoundaryAfterCode(input.charCodeAt(i + 2)))
    ) {
      if (afterConsonant) {
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = 0xddbf;
        afterConsonant = false;
      }
      if (pendingSpace) {
        buf[outLen++] = 32;
        pendingSpace = false;
      }
      buf[outLen++] = SIDDHAM_HI;
      buf[outLen++] = 0xdd8c; // 𑖌
      buf[outLen++] = SIDDHAM_HI;
      buf[outLen++] = 0xddbd; // 𑖽
      hasCarrier = true;
      i += 2;
      continue;
    }

    // Punctuation & Siddham Dandas
    if (c0 === 124 /* '|' */ || c0 === 47 /* '/' */) {
      if (afterConsonant) {
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = 0xddbf;
        afterConsonant = false;
      }
      if (outLen > 0) {
        buf[outLen++] = 32;
      }
      pendingSpace = true;
      buf[outLen++] = SIDDHAM_HI;
      if (c1 === c0) {
        buf[outLen++] = 0xddc3; // 𑗃
        i += 2;
      } else {
        buf[outLen++] = 0xddc2; // 𑗂
        i += 1;
      }
      hasCarrier = false;
      continue;
    }

    // Avagraha (silent elision in Siddhaṃ orthography; if elided `a` directly precedes a combining
    // modifier like `'ṃśukādyā` after whitespace, restore carrier `𑖀` so no orphaned dotted-circle appears)
    if (c0 === 39 /* "'" */ || c0 === 0x2019 /* '’' */) {
      if (afterConsonant) {
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = 0xddbf;
        afterConsonant = false;
      }
      if (
        !hasCarrier &&
        ((c1 === 109 /* 'm' */ && i + 2 < len && input.charCodeAt(i + 2) === 0x0310) ||
          c1 === 0x1e43 /* 'ṃ' */ ||
          c1 === 0x1e41 /* 'ṁ' */ ||
          c1 === 0x1e25 /* 'ḥ' */ ||
          c1 === 0x0310)
      ) {
        if (pendingSpace) {
          buf[outLen++] = 32;
          pendingSpace = false;
        }
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = 0xdd80; // 𑖀
        hasCarrier = true;
      }
      i += 1;
      continue;
    }

    // Post-consonantal anunāsika (`l̐`, `y̐`, `v̐` -> `𑖩𑖿𑖼`)
    if (c0 === 0x0310) {
      if (afterConsonant) {
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = 0xddbf;
        afterConsonant = false;
      }
      if (hasCarrier) {
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = 0xddbc; // 𑖼
      }
      i += 1;
      continue;
    }

    // Candrabindu (`m̐` -> U+115BC 𑖼), Anusvāra (`ṃ`/`ṁ` -> U+115BD 𑖽), & Visarga (`ḥ` -> U+115BE 𑖾)
    if (c0 === 109 /* 'm' */ && c1 === 0x0310) {
      if (afterConsonant) {
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = 0xddbf;
        afterConsonant = false;
      }
      if (hasCarrier) {
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = 0xddbc; // 𑖼
      }
      i += 2;
      continue;
    }
    if (c0 === 0x1e43 /* 'ṃ' */ || c0 === 0x1e41 /* 'ṁ' */) {
      if (afterConsonant) {
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = 0xddbf;
        afterConsonant = false;
      }
      if (hasCarrier) {
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = 0xddbd; // 𑖽
      }
      i += 1;
      continue;
    }
    if (c0 === 0x1e25 /* 'ḥ' */) {
      if (afterConsonant) {
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = 0xddbf;
        afterConsonant = false;
      }
      if (hasCarrier) {
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = 0xddbe; // 𑖾
      }
      i += 1;
      continue;
    }

    // O(1) Vowel / Consonant lookup
    const tok = c0 < IAST_TOKEN_TABLE_MAX ? IAST_CHAR_TO_TOKEN[c0] : -1;
    if (tok >= 0) {
      let vid = tok;
      if (vid === 0 /* 'a' */) {
        if (c1 === 105 /* 'i' */) {
          vid = 11; // 'ai'
          i += 2;
        } else if (c1 === 117 /* 'u' */) {
          vid = 13; // 'au'
          i += 2;
        } else {
          i += 1;
        }
      } else {
        i += 1;
      }
      if (afterConsonant) {
        const m = SID_MATRA_LO[vid];
        if (m === 1) {
          // ḷ: 𑖿𑖩𑖴
          buf[outLen++] = SIDDHAM_HI;
          buf[outLen++] = 0xddbf;
          buf[outLen++] = SIDDHAM_HI;
          buf[outLen++] = 0xdda9;
          buf[outLen++] = SIDDHAM_HI;
          buf[outLen++] = 0xddb4;
        } else if (m === 2) {
          // ḹ: 𑖿𑖩𑖵
          buf[outLen++] = SIDDHAM_HI;
          buf[outLen++] = 0xddbf;
          buf[outLen++] = SIDDHAM_HI;
          buf[outLen++] = 0xdda9;
          buf[outLen++] = SIDDHAM_HI;
          buf[outLen++] = 0xddb5;
        } else if (m !== 0) {
          buf[outLen++] = SIDDHAM_HI;
          buf[outLen++] = m;
        }
        afterConsonant = false;
      } else {
        if (pendingSpace) {
          buf[outLen++] = 32;
          pendingSpace = false;
        }
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = SID_VOWEL_IND_LO[vid];
      }
      hasCarrier = true;
      continue;
    }

    if (tok <= -10) {
      let cid = -(tok + 10);
      if (c1 === 104 /* 'h' */ && IAST_CONS_CAN_ASPIRATE[cid]) {
        cid += 1;
        i += 2;
      } else {
        i += 1;
      }
      if (afterConsonant) {
        buf[outLen++] = SIDDHAM_HI;
        buf[outLen++] = 0xddbf;
      } else if (pendingSpace) {
        buf[outLen++] = 32;
        pendingSpace = false;
      }
      buf[outLen++] = SIDDHAM_HI;
      buf[outLen++] = SID_CONS_LO[cid];
      afterConsonant = true;
      hasCarrier = true;
      continue;
    }

    // Word/compound separators, punctuation, or unmapped characters -> close virāma & emit clean space
    if (afterConsonant) {
      buf[outLen++] = SIDDHAM_HI;
      buf[outLen++] = 0xddbf;
      afterConsonant = false;
    }
    if (outLen > 0) {
      pendingSpace = true;
    }
    hasCarrier = false;
    i += 1;
  }

  if (afterConsonant) {
    buf[outLen++] = SIDDHAM_HI;
    buf[outLen++] = 0xddbf;
  }

  return u16SliceToString(buf, outLen);
}

/**
 * Convert IAST string to Siddhaṃ script (Unicode U+11580..U+115FF).
 * Every emitted codepoint is strictly within NotoSansSiddham-Regular.woff2's mapped cmap
 * (`U+11580..U+115B5`, `U+115B8..U+115DD`, and `U+0020` space), guaranteeing zero `.notdef` tofu boxes.
 */
export function iastToSiddham(rawInput: string): string {
  if (!rawInput) return '';
  const cached = lruGet(siddhamCache, rawInput);
  if (cached !== undefined) return cached;

  const input = prepIastForFsm(rawInput);
  const out = iastToSiddhamCleaned(input);
  lruSet(siddhamCache, rawInput, out);
  return out;
}

/**
 * Internal O(L) IPA FSM for already-cleaned, lowercased, loan-normalized IAST.
 */
export function iastToIpaCleaned(input: string): string {
  const len = input.length;
  let out = '';
  let i = 0;

  while (i < len) {
    const c0 = input.charCodeAt(i);
    const c1 = i + 1 < len ? input.charCodeAt(i + 1) : 0;

    if (c0 === 124 /* '|' */ || c0 === 47 /* '/' */) {
      if (c1 === c0) {
        out += ' ‖ ';
        i += 2;
      } else {
        out += ' | ';
        i += 1;
      }
      continue;
    }

    if (c0 === 39 /* "'" */ || c0 === 0x2019 /* '’' */) {
      i += 1;
      continue;
    }

    // Post-consonantal anunāsika (`l̐`, `y̐`, `v̐` -> `l̃`) or Candrabindu (`m̐` -> vowel nasalization `ɐ̃`, `ũː`, `õː`)
    if (c0 === 0x0310) {
      out = appendIpaNasalization(out);
      i += 1;
      continue;
    }
    if (c0 === 109 /* 'm' */ && c1 === 0x0310) {
      out = appendIpaNasalization(out);
      i += 2;
      continue;
    }

    // Anusvāra (`ṃ`/`ṁ`):
    // - Word-final `ṃ` (including standalone labial bījas `oṃ`, `hūṃ`, `bhrūṃ`, `trūṃ`) ALWAYS stays labial `[m]`.
    // - Pāṇini 8.4.58 parasavarṇa applies strictly word-internally (including `oṃkāra` -> `[ŋ]`, `hūṃkāra` -> `[ŋ]`).
    // - Word-internal `ṃ` before sibilants/spirants/semivowels nasalizes the preceding vowel (`[◌̃]`).
    if (c0 === 0x1e43 /* 'ṃ' */ || c0 === 0x1e41 /* 'ṁ' */) {
      if (i + 1 >= len || isWordBoundaryAfterCode(c1)) {
        out += 'm';
      } else {
        switch (c1) {
          case 107: // k / kh
          case 103: // g / gh
          case 0x1e45: // ṅ
            out += 'ŋ';
            break;
          case 99: // c / ch
          case 106: // j / jh
          case 0x00f1: // ñ
            out += 'ɲ';
            break;
          case 0x1e6d: // ṭ / ṭh
          case 0x1e0d: // ḍ / ḍh
          case 0x1e47: // ṇ
            out += 'ɳ';
            break;
          case 116: // t / th
          case 100: // d / dh
          case 110: // n
            out += 'n̪';
            break;
          case 112: // p / ph
          case 98: // b / bh
          case 109: // m
            out += 'm';
            break;
          default:
            out = appendIpaNasalization(out);
            break;
        }
      }
      i += 1;
      continue;
    }

    if (c0 === 0x1e25 /* 'ḥ' */) {
      out += 'h';
      i += 1;
      continue;
    }

    const tok = c0 < IAST_TOKEN_TABLE_MAX ? IAST_CHAR_TO_TOKEN[c0] : -1;
    if (tok >= 0) {
      let vid = tok;
      if (vid === 0 /* 'a' */) {
        if (c1 === 105 /* 'i' */) {
          vid = 11;
          i += 2;
        } else if (c1 === 117 /* 'u' */) {
          vid = 13;
          i += 2;
        } else {
          i += 1;
        }
      } else {
        i += 1;
      }
      out += IPA_VOWEL_ARR[vid];
      continue;
    }

    if (tok <= -10) {
      let cid = -(tok + 10);
      if (c1 === 104 /* 'h' */ && IAST_CONS_CAN_ASPIRATE[cid]) {
        cid += 1;
        i += 2;
      } else {
        i += 1;
      }
      out += IPA_CONS_ARR[cid];
      continue;
    }

    out += input[i];
    i += 1;
  }

  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Convert IAST string to International Phonetic Alphabet (IPA)
 */
export function iastToIpa(rawInput: string): string {
  if (!rawInput) return '';
  const cached = lruGet(ipaCache, rawInput);
  if (cached !== undefined) return cached;

  const input = prepIastForFsm(rawInput);
  const out = iastToIpaCleaned(input);
  lruSet(ipaCache, rawInput, out);
  return out;
}

/**
 * Strip diacritics for fuzzy / diacritic-insensitive search
 */
export function stripDiacritics(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Sanskrit & Siddhaṃ Varṇamālā (51-Letter Canonical Alphabet Matrix: 17 Vowels/Modifiers + 34 Consonants)
 * Used in the Phonetics & Siddhaṃ Academy module
 */
export interface VarnamalaLetter {
  iast: string;
  devanagari: string;
  siddham: string;
  ipa: string;
  tangTranslitZh: string;
  articulationPlaceZh: string;
  articulationMethodZh: string;
  bijaMeaningZh: string;
}

export const SIDDHAM_VARNAMALA_VOWELS: VarnamalaLetter[] = [
  { iast: 'a', devanagari: 'अ', siddham: '𑖀', ipa: 'ɐ', tangTranslitZh: '阿 (短)', articulationPlaceZh: '喉音 (Kaṇṭhya)', articulationMethodZh: '短元音 (Hrasva · 1拍)', bijaMeaningZh: '本不生际，一切法本初门' },
  { iast: 'ā', devanagari: 'आ', siddham: '𑖁', ipa: 'ɑː', tangTranslitZh: '阿 (长引)', articulationPlaceZh: '喉音 (Kaṇṭhya)', articulationMethodZh: '长元音 (Dīrgha · 2拍)', bijaMeaningZh: '远离诸法寂静行相门' },
  { iast: 'i', devanagari: 'इ', siddham: '𑖂', ipa: 'ɪ', tangTranslitZh: '伊 (短)', articulationPlaceZh: '腭音 (Tālavya)', articulationMethodZh: '短元音 (Hrasva · 1拍)', bijaMeaningZh: '诸法根不可得门' },
  { iast: 'ī', devanagari: 'ई', siddham: '𑖃', ipa: 'iː', tangTranslitZh: '伊 (长引)', articulationPlaceZh: '腭音 (Tālavya)', articulationMethodZh: '长元音 (Dīrgha · 2拍)', bijaMeaningZh: '定慧自在清净门' },
  { iast: 'u', devanagari: 'उ', siddham: '𑖄', ipa: 'ʊ', tangTranslitZh: '坞 (短)', articulationPlaceZh: '唇音 (Oṣṭhya)', articulationMethodZh: '短元音 (Hrasva · 1拍)', bijaMeaningZh: '譬喻不可得门' },
  { iast: 'ū', devanagari: 'ऊ', siddham: '𑖅', ipa: 'uː', tangTranslitZh: '污 (长引)', articulationPlaceZh: '唇音 (Oṣṭhya)', articulationMethodZh: '长元音 (Dīrgha · 2拍)', bijaMeaningZh: '损减不可得门' },
  { iast: 'ṛ', devanagari: 'ऋ', siddham: '𑖆', ipa: 'r̩', tangTranslitZh: '哩 (弹舌短)', articulationPlaceZh: '顶音/卷舌 (Mūrdhanya)', articulationMethodZh: '卷舌成音节元音 (1拍)', bijaMeaningZh: '神通变化远离门' },
  { iast: 'ṝ', devanagari: 'ॠ', siddham: '𑖇', ipa: 'r̩ː', tangTranslitZh: '哩 (弹舌长)', articulationPlaceZh: '顶音/卷舌 (Mūrdhanya)', articulationMethodZh: '长卷舌元音 (2拍)', bijaMeaningZh: '类例不可得门' },
  { iast: 'ḷ', devanagari: 'ऌ', siddham: '𑖈', ipa: 'l̩', tangTranslitZh: '里 (边音短)', articulationPlaceZh: '齿音 (Dantya)', articulationMethodZh: '齿边成音节元音 (1拍)', bijaMeaningZh: '一切法相染着不可得门' },
  { iast: 'ḹ', devanagari: 'ॡ', siddham: '𑖉', ipa: 'l̩ː', tangTranslitZh: '里 (边音长)', articulationPlaceZh: '齿音 (Dantya)', articulationMethodZh: '长齿边成音节元音 (2拍)', bijaMeaningZh: '世间流转相断灭门' },
  { iast: 'e', devanagari: 'ए', siddham: '𑖊', ipa: 'eː', tangTranslitZh: '翳 (长)', articulationPlaceZh: '喉腭合音 (Kaṇṭhatālavya)', articulationMethodZh: '复合长元音 (Guṇa · 2拍)', bijaMeaningZh: '求不可得门' },
  { iast: 'ai', devanagari: 'ऐ', siddham: '𑖋', ipa: 'ɐi̯', tangTranslitZh: '爱 (二合长)', articulationPlaceZh: '喉腭合音 (Kaṇṭhatālavya)', articulationMethodZh: '强化复合元音 (Vṛddhi · 2拍)', bijaMeaningZh: '大威德自在门' },
  { iast: 'o', devanagari: 'ओ', siddham: '𑖌', ipa: 'oː', tangTranslitZh: '污/奥 (长)', articulationPlaceZh: '喉唇合音 (Kaṇṭhoṣṭhya)', articulationMethodZh: '复合长元音 (Guṇa · 2拍)', bijaMeaningZh: '瀑流远离门' },
  { iast: 'au', devanagari: 'औ', siddham: '𑖍', ipa: 'ɐu̯', tangTranslitZh: '奥 (二合长)', articulationPlaceZh: '喉唇合音 (Kaṇṭhoṣṭhya)', articulationMethodZh: '强化复合元音 (Vṛddhi · 2拍)', bijaMeaningZh: '化生不可得门' },
  { iast: 'aṃ', devanagari: 'अं', siddham: '𑖀𑖽', ipa: 'ɐm', tangTranslitZh: '暗 (空点)', articulationPlaceZh: '鼻音随韵 (Anusvāra)', articulationMethodZh: '菩提点 U+115BD · 重音 (Guru)', bijaMeaningZh: '发菩提心究竟空性门' },
  { iast: 'am̐', devanagari: 'अँ', siddham: '𑖀𑖼', ipa: 'ɐ̃', tangTranslitZh: '仰月空点', articulationPlaceZh: '鼻化仰月点 (Candrabindu)', articulationMethodZh: '大空智点 U+115BC · 重音 (Guru)', bijaMeaningZh: '大空智月轮摄持一切三昧门' },
  { iast: 'aḥ', devanagari: 'अः', siddham: '𑖀𑖾', ipa: 'ɐh', tangTranslitZh: '恶 (涅槃点)', articulationPlaceZh: '喉擦止韵 (Visarga)', articulationMethodZh: '涅槃点 U+115BE · 重音 (Guru)', bijaMeaningZh: '大般涅槃寂灭门' },
];

export interface VargaRow {
  vargaNameZh: string;
  vargaNameSanskrit: string;
  placeZh: string;
  letters: VarnamalaLetter[];
}

export const SIDDHAM_CONSONANT_VARGAS: VargaRow[] = [
  {
    vargaNameZh: '牙音/喉音部 (迦字门)',
    vargaNameSanskrit: 'Ka-varga (Kaṇṭhya)',
    placeZh: '舌根抵软腭 (Velar)',
    letters: [
      { iast: 'ka', devanagari: 'क', siddham: '𑖎', ipa: 'kɐ', tangTranslitZh: '迦', articulationPlaceZh: '喉/软腭', articulationMethodZh: '清不送气', bijaMeaningZh: '一切法作业不可得 (Kārya)' },
      { iast: 'kha', devanagari: 'ख', siddham: '𑖏', ipa: 'kʰɐ', tangTranslitZh: '佉', articulationPlaceZh: '喉/软腭', articulationMethodZh: '清送气 (Mahāprāṇa)', bijaMeaningZh: '一切法等虚空不可得 (Kha)' },
      { iast: 'ga', devanagari: 'ग', siddham: '𑖐', ipa: 'ɡɐ', tangTranslitZh: '誐', articulationPlaceZh: '喉/软腭', articulationMethodZh: '浊不送气 (Ghoṣavat)', bijaMeaningZh: '一切法行不可得 (Gati)' },
      { iast: 'gha', devanagari: 'घ', siddham: '𑖑', ipa: 'ɡʱɐ', tangTranslitZh: '伽', articulationPlaceZh: '喉/软腭', articulationMethodZh: '浊送气 (气息音)', bijaMeaningZh: '一切法合集不可得 (Ghana)' },
      { iast: 'ṅa', devanagari: 'ङ', siddham: '𑖒', ipa: 'ŋɐ', tangTranslitZh: '仰', articulationPlaceZh: '喉/软腭', articulationMethodZh: '鼻音 (Anunāsika)', bijaMeaningZh: '一切法支分不可得 (Aṅga)' },
    ],
  },
  {
    vargaNameZh: '硬腭部 (遮字门)',
    vargaNameSanskrit: 'Ca-varga (Tālavya)',
    placeZh: '舌面抵硬腭 (Palatal)',
    letters: [
      { iast: 'ca', devanagari: 'च', siddham: '𑖓', ipa: 't͡ɕɐ', tangTranslitZh: '遮', articulationPlaceZh: '硬腭', articulationMethodZh: '清不送气', bijaMeaningZh: '一切法离一切迁变 (Cyuti)' },
      { iast: 'cha', devanagari: 'छ', siddham: '𑖔', ipa: 't͡ɕʰɐ', tangTranslitZh: '车', articulationPlaceZh: '硬腭', articulationMethodZh: '清送气', bijaMeaningZh: '一切法影像不可得 (Chāyā)' },
      { iast: 'ja', devanagari: 'ज', siddham: '𑖕', ipa: 'd͡ʑɐ', tangTranslitZh: '惹', articulationPlaceZh: '硬腭', articulationMethodZh: '浊不送气', bijaMeaningZh: '一切法生不可得 (Jāti)' },
      { iast: 'jha', devanagari: 'झ', siddham: '𑖖', ipa: 'd͡ʑʱɐ', tangTranslitZh: '社', articulationPlaceZh: '硬腭', articulationMethodZh: '浊送气', bijaMeaningZh: '一切法战敌不可得 (Jhamalla)' },
      { iast: 'ña', devanagari: 'ञ', siddham: '𑖗', ipa: 'ɲɐ', tangTranslitZh: '若', articulationPlaceZh: '硬腭', articulationMethodZh: '鼻音', bijaMeaningZh: '一切法智不可得 (Jñāna)' },
    ],
  },
  {
    vargaNameZh: '顶音/卷舌部 (吒字门)',
    vargaNameSanskrit: 'Ṭa-varga (Mūrdhanya)',
    placeZh: '舌尖卷起抵上颚顶 (Retroflex)',
    letters: [
      { iast: 'ṭa', devanagari: 'ट', siddham: '𑖘', ipa: 'ʈɐ', tangTranslitZh: '吒', articulationPlaceZh: '上颚顶', articulationMethodZh: '卷舌清不送气', bijaMeaningZh: '一切法慢不可得 (Ṭaṅka)' },
      { iast: 'ṭha', devanagari: 'ठ', siddham: '𑖙', ipa: 'ʈʰɐ', tangTranslitZh: '侘', articulationPlaceZh: '上颚顶', articulationMethodZh: '卷舌清送气', bijaMeaningZh: '一切法长养不可得 (Viṭhapana)' },
      { iast: 'ḍa', devanagari: 'ड', siddham: '𑖚', ipa: 'ɖɐ', tangTranslitZh: '荼/拏', articulationPlaceZh: '上颚顶', articulationMethodZh: '卷舌浊不送气', bijaMeaningZh: '一切法怨对不可得 (Ḍamara)' },
      { iast: 'ḍha', devanagari: 'ढ', siddham: '𑖛', ipa: 'ɖʱɐ', tangTranslitZh: '荼', articulationPlaceZh: '上颚顶', articulationMethodZh: '卷舌浊送气', bijaMeaningZh: '一切法执持不可得' },
      { iast: 'ṇa', devanagari: 'ण', siddham: '𑖜', ipa: 'ɳɐ', tangTranslitZh: '拏 (鼻)', articulationPlaceZh: '上颚顶', articulationMethodZh: '卷舌鼻音', bijaMeaningZh: '一切法诤不可得 (Raṇa)' },
    ],
  },
  {
    vargaNameZh: '舌音/齿音部 (多字门)',
    vargaNameSanskrit: 'Ta-varga (Dantya)',
    placeZh: '舌尖抵上齿背 (Dental)',
    letters: [
      { iast: 'ta', devanagari: 'त', siddham: '𑖝', ipa: 't̪ɐ', tangTranslitZh: '多/怛', articulationPlaceZh: '上齿背', articulationMethodZh: '齿清不送气', bijaMeaningZh: '一切法如如不可得 (Tathatā)' },
      { iast: 'tha', devanagari: 'थ', siddham: '𑖞', ipa: 't̪ʰɐ', tangTranslitZh: '他', articulationPlaceZh: '上齿背', articulationMethodZh: '齿清送气', bijaMeaningZh: '一切法住处不可得 (Sthāna)' },
      { iast: 'da', devanagari: 'द', siddham: '𑖟', ipa: 'd̪ɐ', tangTranslitZh: '娜/达', articulationPlaceZh: '上齿背', articulationMethodZh: '齿浊不送气', bijaMeaningZh: '一切法施不可得 (Dāna)' },
      { iast: 'dha', devanagari: 'ध', siddham: '𑖠', ipa: 'd̪ʱɐ', tangTranslitZh: '陀/驮', articulationPlaceZh: '上齿背', articulationMethodZh: '齿浊送气', bijaMeaningZh: '一切法法界不可得 (Dharma)' },
      { iast: 'na', devanagari: 'न', siddham: '𑖡', ipa: 'n̪ɐ', tangTranslitZh: '曩/那', articulationPlaceZh: '上齿背', articulationMethodZh: '齿鼻音', bijaMeaningZh: '一切法名相不可得 (Nāma)' },
    ],
  },
  {
    vargaNameZh: '唇音部 (波字门)',
    vargaNameSanskrit: 'Pa-varga (Oṣṭhya)',
    placeZh: '双唇闭合 (Labial)',
    letters: [
      { iast: 'pa', devanagari: 'प', siddham: '𑖢', ipa: 'pɐ', tangTranslitZh: '波/钵', articulationPlaceZh: '双唇', articulationMethodZh: '唇清不送气', bijaMeaningZh: '一切法第一义谛不可得 (Paramārtha)' },
      { iast: 'pha', devanagari: 'फ', siddham: '𑖣', ipa: 'pʰɐ', tangTranslitZh: '颇/发', articulationPlaceZh: '双唇', articulationMethodZh: '唇清送气', bijaMeaningZh: '一切法不坚如聚沫 (Phena)' },
      { iast: 'ba', devanagari: 'ब', siddham: '𑖤', ipa: 'bɐ', tangTranslitZh: '跋/婆', articulationPlaceZh: '双唇', articulationMethodZh: '唇浊不送气', bijaMeaningZh: '一切法缚不可得 (Bandhana)' },
      { iast: 'bha', devanagari: 'भ', siddham: '𑖥', ipa: 'bʱɐ', tangTranslitZh: '婆/薄', articulationPlaceZh: '双唇', articulationMethodZh: '唇浊送气', bijaMeaningZh: '一切法有不可得 (Bhava)' },
      { iast: 'ma', devanagari: 'म', siddham: '𑖦', ipa: 'mɐ', tangTranslitZh: '摩/莽', articulationPlaceZh: '双唇', articulationMethodZh: '唇鼻音', bijaMeaningZh: '一切法吾我不可得 (Mama)' },
    ],
  },
  {
    vargaNameZh: '半元音、擦音与终结合字遍口部 (也/奢/乞洒字门)',
    vargaNameSanskrit: 'Antaḥstha, Ūṣman & Kṣa',
    placeZh: '硬腭 · 卷舌 · 齿 · 唇齿 · 声门 · 复辅音终结字',
    letters: [
      { iast: 'ya', devanagari: 'य', siddham: '𑖧', ipa: 'jɐ', tangTranslitZh: '野/耶', articulationPlaceZh: '硬腭', articulationMethodZh: '半元音 (Antaḥstha)', bijaMeaningZh: '一切法乘不可得 (Yāna)' },
      { iast: 'ra', devanagari: 'र', siddham: '𑖨', ipa: 'ɾɐ', tangTranslitZh: '啰 (弹舌)', articulationPlaceZh: '顶音/卷舌', articulationMethodZh: '半元音闪音 · 唐注「转舌呼」', bijaMeaningZh: '一切法离诸尘染 (Rajas)' },
      { iast: 'la', devanagari: 'ल', siddham: '𑖩', ipa: 'lɐ', tangTranslitZh: '逻', articulationPlaceZh: '齿边音', articulationMethodZh: '半元音', bijaMeaningZh: '一切法相不可得 (Lakṣaṇa)' },
      { iast: 'va', devanagari: 'व', siddham: '𑖪', ipa: 'ʋɐ', tangTranslitZh: '嚩 (无可反)', articulationPlaceZh: '唇齿近音', articulationMethodZh: '半元音', bijaMeaningZh: '一切法语言道断 (Vāc)' },
      { iast: 'śa', devanagari: 'श', siddham: '𑖫', ipa: 'ɕɐ', tangTranslitZh: '奢/舍', articulationPlaceZh: '硬腭擦音', articulationMethodZh: '舌面清擦音 (似汉语 x)', bijaMeaningZh: '一切法本性寂静 (Śānti)' },
      { iast: 'ṣa', devanagari: 'ष', siddham: '𑖬', ipa: 'ʂɐ', tangTranslitZh: '沙/瑟', articulationPlaceZh: '卷舌擦音', articulationMethodZh: '卷舌清擦音 (似汉语 sh)', bijaMeaningZh: '一切法性钝无执 (Ṣaṇḍha)' },
      { iast: 'sa', devanagari: 'स', siddham: '𑖭', ipa: 'sɐ', tangTranslitZh: '娑/萨', articulationPlaceZh: '齿擦音', articulationMethodZh: '舌尖清擦音 (似汉语 s)', bijaMeaningZh: '一切法一切谛不可得 (Satya)' },
      { iast: 'ha', devanagari: 'ह', siddham: '𑖮', ipa: 'ɦɐ', tangTranslitZh: '贺/诃', articulationPlaceZh: '喉浊擦音', articulationMethodZh: '带音喉擦音', bijaMeaningZh: '一切法因不可得 (Hetu)' },
      { iast: 'kṣa', devanagari: 'क्ष', siddham: '𑖎𑖿𑖬', ipa: 'kʂɐ', tangTranslitZh: '乞洒/叉', articulationPlaceZh: '喉+卷舌复辅音', articulationMethodZh: '合体终结字母 (50音末字)', bijaMeaningZh: '一切法尽诸漏障究竟寂灭 (Kṣaya)' },
    ],
  },
];
