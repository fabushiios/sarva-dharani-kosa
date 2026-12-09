/**
 * src/core/transliterator.ts
 * Multi-Script Transliteration Engine (Devanāgarī ↔ IAST ↔ SLP1 ↔ Unicode Siddhaṃ ↔ Tibetan EWTS ↔ IPA)
 * Ported from sanskrit_phonetic_engine.html (Module 1, lines 322–517) and extended with
 * Unicode Siddhaṃ (U+11580–U+115FF), Tibetan EWTS/Wylie → IAST, and IPA generation.
 */

import { CONS_MATRIX, VOWEL_IPA_MAP } from '../data/siddhamMatrix';
import type { SyllableAnalysis, LineAnalysis } from '../types/dharani';

export type { SyllableAnalysis, LineAnalysis };
export type InputMode = 'smart' | 'strict' | 'slp1';

export const DEVA_TO_SLP1: Record<string, string> = {
  // 14 Independent Vowels
  'अ': 'a', 'आ': 'A', 'इ': 'i', 'ई': 'I', 'उ': 'u', 'ऊ': 'U',
  'ऋ': 'f', 'ॠ': 'F', 'ऌ': 'x', 'ॡ': 'X', 'ए': 'e', 'ऐ': 'E', 'ओ': 'o', 'औ': 'O',
  // 13 Dependent Vowel Signs (Matras)
  'ा': 'A', 'ि': 'i', 'ी': 'I', 'ु': 'u', 'ू': 'U',
  'ृ': 'f', 'ॄ': 'F', 'ॢ': 'x', 'ॣ': 'X', 'े': 'e', 'ै': 'E', 'ो': 'o', 'ौ': 'O',
  // Modifiers & Symbols
  'ं': 'M', 'ः': 'H', 'ँ': '~', 'ऽ': "'", 'ॐ': 'oM', '।': '|', '॥': '||',
  '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9',
  // 34 Consonants
  'क': 'k', 'ख': 'K', 'ग': 'g', 'घ': 'G', 'ङ': 'N',
  'च': 'c', 'छ': 'C', 'ज': 'j', 'झ': 'J', 'ञ': 'Y',
  'ट': 'w', 'ठ': 'W', 'ड': 'q', 'ढ': 'Q', 'ण': 'R',
  'त': 't', 'थ': 'T', 'द': 'd', 'ध': 'D', 'न': 'n',
  'प': 'p', 'फ': 'P', 'ब': 'b', 'भ': 'B', 'म': 'm',
  'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v',
  'श': 'S', 'ष': 'z', 'स': 's', 'ह': 'h', 'ळ': 'L',
  // Precomposed NFC Devanāgarī nukta consonants
  'ऩ': 'n', 'ऱ': 'r', 'ऴ': 'L'
};

const DEVA_CONSONANTS = new Set('कखगघङचछजझञटठडढणतथदधनपफबभमयरलवशषसहळऩऱऴ'.split(''));
const DEVA_MATRAS = new Set('ािीुूृॄॢॣेैोौ'.split(''));

export function devanagariToSlp1(text: string): string {
  // Strip Vedic accents (U+0951..U+0954), abbreviation sign (U+0970), & ZWJ/ZWNJ before lookahead so `क\u0951ा` -> `kA`
  const norm = text
    .normalize('NFC')
    .replace(/[\u0951-\u0954\u0970\u200c\u200d]/g, '');
  let out = '';
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    const next = norm[i + 1];
    if (DEVA_CONSONANTS.has(ch)) {
      out += DEVA_TO_SLP1[ch];
      if (next === '्') {
        i++; // Virāma suppresses inherent 'a'
      } else if (DEVA_MATRAS.has(next)) {
        out += DEVA_TO_SLP1[next];
        i++;
      } else if (next === '़') {
        // Combining Nukta (NFC decomposes U+0958..U+095F into base + U+093C)
        i++;
        const afterNukta = norm[i + 1];
        if (afterNukta === '्') {
          i++;
        } else if (DEVA_MATRAS.has(afterNukta)) {
          out += DEVA_TO_SLP1[afterNukta];
          i++;
        } else {
          out += 'a';
        }
      } else {
        out += 'a';
      }
    } else if (DEVA_TO_SLP1[ch] !== undefined) {
      out += DEVA_TO_SLP1[ch];
    } else if (ch !== '्' && ch !== '़') {
      out += ch;
    }
  }
  return out;
}

export const IAST_TO_SLP1_RULES: Array<[string, string]> = [
  ['ai', 'E'], ['au', 'O'],
  ['kh', 'K'], ['gh', 'G'], ['ch', 'C'], ['jh', 'J'],
  ['ṭh', 'W'], ['ḍh', 'Q'], ['th', 'T'], ['dh', 'D'], ['ph', 'P'], ['bh', 'B'],
  ['ṝ', 'F'], ['ḹ', 'X'], ['ā', 'A'], ['ī', 'I'], ['ū', 'U'], ['ṛ', 'f'], ['ḷ', 'x'],
  ['ē', 'e'], ['ō', 'o'],
  ['ṅ', 'N'], ['ñ', 'Y'], ['ṭ', 'w'], ['ḍ', 'q'], ['ṇ', 'R'], ['ś', 'S'], ['ṣ', 'z'], ['ḻ', 'L'],
  ['ṃ\u0310', '~'], ['ṁ\u0310', '~'], ['m\u0310', '~'], ['\u0310', '~'],
  ['ṃ', 'M'], ['ṁ', 'M'], ['ḥ', 'H'], ['ँ', '~']
];

export const ROUGH_ENGLISH_WORD_MAP: Record<string, string> = {
  'om': 'oṃ', 'aum': 'oṃ', 'hum': 'hūṃ', 'hrim': 'hrīṃ', 'hreem': 'hrīṃ', 'hrih': 'hrīḥ',
  'shrim': 'śrīṃ', 'shreem': 'śrīṃ', 'srim': 'śrīṃ', 'klim': 'klīṃ', 'kleem': 'klīṃ',
  'aim': 'aiṃ', 'krim': 'krīṃ', 'kreem': 'krīṃ', 'strim': 'strīṃ', 'bhrum': 'bhrūṃ', 'tram': 'trāṃ',
  'svaha': 'svāhā', 'swaha': 'svāhā', 'namah': 'namaḥ', 'namaha': 'namaḥ',
  'phat': 'phaṭ', 'vashat': 'vaṣaṭ', 'vasat': 'vaṣaṭ', 'vaushat': 'vauṣaṭ',
  'shanti': 'śāntiḥ', 'shantih': 'śāntiḥ', 'santi': 'śāntiḥ',
  'mani': 'maṇi', 'padme': 'padme', 'tare': 'tāre', 'tuttare': 'tuttāre', 'ture': 'ture',
  'shiva': 'śiva', 'shivaya': 'śivāya', 'krishna': 'kṛṣṇa', 'rama': 'rāma',
  'gayatri': 'gāyatrī', 'mantra': 'mantra', 'dharma': 'dharma', 'karma': 'karma',
  'buddha': 'buddha', 'bodhi': 'bodhi', 'sattva': 'sattva', 'bhagavate': 'bhagavate',
  'vasudevaya': 'vāsudevāya', 'narayanaya': 'nārāyaṇāya', 'ganeshaya': 'gaṇeśāya',
  'shri': 'śrī', 'sri': 'śrī', 'hridaya': 'hṛdaya', 'amrita': 'amṛta',
  'prajna': 'prajñā', 'paramita': 'pāramitā', 'avalokiteshvara': 'avalokiteśvara',
  'gate': 'gate', 'paragate': 'pāragate', 'parasamgate': 'pārasaṃgate', 'trayaya': 'trayāya'
};

const CORE_LRU_MAX = 4096;
const CORE_LRU_REFRESH_THRESHOLD = 3072;
const CORE_LRU_MAX_KEY_LEN = 16384;

function coreLruGet(cache: Map<string, string>, key: string): string | undefined {
  const hit = cache.get(key);
  if (hit !== undefined) {
    if (cache.size > CORE_LRU_REFRESH_THRESHOLD) {
      cache.delete(key);
      cache.set(key, hit);
    }
    return hit;
  }
  return undefined;
}

function coreLruSet(cache: Map<string, string>, key: string, value: string): void {
  if (key.length > CORE_LRU_MAX_KEY_LEN) return;
  if (cache.size >= CORE_LRU_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

const slp1StrictCache = new Map<string, string>();
const slp1SmartCache = new Map<string, string>();

const CORE_FOREIGN_LOAN_RE = /[ḷöäùźńfwzqx]/;

// O(1) charCode -> single-char SLP1 code unit for IAST_TO_SLP1_RULES (BMP <= 0x1E70)
const SLP1_SINGLE_U16 = new Uint16Array(0x1e70);
const SLP1_SINGLE_PAIRS: Array<[number, number]> = [
  [0x1e5d, 70],  // ṝ -> F
  [0x1e39, 88],  // ḹ -> X
  [0x0101, 65],  // ā -> A
  [0x012b, 73],  // ī -> I
  [0x016b, 85],  // ū -> U
  [0x1e5b, 102], // ṛ -> f
  [0x1e37, 120], // ḷ -> x
  [0x0113, 101], // ē -> e
  [0x014d, 111], // ō -> o
  [0x1e45, 78],  // ṅ -> N
  [0x00f1, 89],  // ñ -> Y
  [0x1e6d, 119], // ṭ -> w
  [0x1e0d, 113], // ḍ -> q
  [0x1e47, 82],  // ṇ -> R
  [0x015b, 83],  // ś -> S
  [0x1e63, 122], // ṣ -> z
  [0x1e3b, 76],  // ḻ -> L
  [0x0310, 126], // combining candrabindu -> ~
  [0x1e43, 77],  // ṃ -> M
  [0x1e41, 77],  // ṁ -> M
  [0x1e25, 72],  // ḥ -> H
  [0x0901, 126], // ँ -> ~
];
for (const [src, dst] of SLP1_SINGLE_PAIRS) {
  SLP1_SINGLE_U16[src] = dst;
}

let slp1Scratch = new Uint16Array(4096);
function scanIastToSlp1SinglePass(s: string): string {
  const len = s.length;
  if (slp1Scratch.length < len) {
    slp1Scratch = new Uint16Array(Math.max(len, slp1Scratch.length * 2));
  }
  const buf = slp1Scratch;
  let outLen = 0;
  let i = 0;
  while (i < len) {
    const c0 = s.charCodeAt(i);
    const c1 = i + 1 < len ? s.charCodeAt(i + 1) : 0;

    if (c0 === 97 /* 'a' */) {
      if (c1 === 105 /* 'i' */) {
        buf[outLen++] = 69; // E
        i += 2;
        continue;
      }
      if (c1 === 117 /* 'u' */) {
        buf[outLen++] = 79; // O
        i += 2;
        continue;
      }
      buf[outLen++] = 97;
      i += 1;
      continue;
    }

    if (c1 === 104 /* 'h' */) {
      switch (c0) {
        case 107: buf[outLen++] = 75; i += 2; continue; // kh -> K
        case 103: buf[outLen++] = 71; i += 2; continue; // gh -> G
        case 99: buf[outLen++] = 67; i += 2; continue;  // ch -> C
        case 106: buf[outLen++] = 74; i += 2; continue; // jh -> J
        case 0x1e6d: buf[outLen++] = 87; i += 2; continue; // ṭh -> W
        case 0x1e0d: buf[outLen++] = 81; i += 2; continue; // ḍh -> Q
        case 116: buf[outLen++] = 84; i += 2; continue; // th -> T
        case 100: buf[outLen++] = 68; i += 2; continue; // dh -> D
        case 112: buf[outLen++] = 80; i += 2; continue; // ph -> P
        case 98: buf[outLen++] = 66; i += 2; continue;  // bh -> B
      }
    }

    if (c1 === 0x0310 && (c0 === 109 /* 'm' */ || c0 === 0x1e43 /* 'ṃ' */ || c0 === 0x1e41 /* 'ṁ' */)) {
      buf[outLen++] = 126; // ~
      i += 2;
      continue;
    }

    if (c0 >= 128 && c0 < 0x1e70) {
      const mapped = SLP1_SINGLE_U16[c0];
      if (mapped !== 0) {
        buf[outLen++] = mapped;
        i += 1;
        continue;
      }
    }

    buf[outLen++] = c0;
    i += 1;
  }
  if (outLen <= 4096) {
    return String.fromCharCode.apply(null, buf.subarray(0, outLen) as unknown as number[]);
  }
  let out = '';
  for (let off = 0; off < outLen; off += 4096) {
    const end = off + 4096 < outLen ? off + 4096 : outLen;
    out += String.fromCharCode.apply(null, buf.subarray(off, end) as unknown as number[]);
  }
  return out;
}

// Fast check: returns 0 if already NFC & lowercase, bit 1 if needs NFC, bit 2 if needs toLowerCase
function scanCaseAndNfcFlags(s: string): number {
  let flags = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 128) {
      if (c >= 65 && c <= 90) flags |= 2;
    } else {
      if (c >= 0x0300 && c <= 0x036f) {
        flags |= 1;
      } else if (c >= 0x0900 && c <= 0x097f) {
        flags |= 1;
      } else if (c >= 0xd800 && c <= 0xdfff) {
        flags |= 1;
      } else if (c < 0x2000) {
        // Check if it's an uppercase Latin / IAST character (safe over-approximation: check if not in known lowercase IAST)
        if (SLP1_SINGLE_U16[c] === 0) {
          flags |= 3; // could be uppercase or non-NFC Latin
        }
      }
    }
  }
  return flags;
}

export function iastToSlp1(chunk: string, mode: InputMode = 'strict'): string {
  if (mode === 'slp1') {
    return chunk;
  }
  if (!chunk) return '';

  const cache = mode === 'strict' ? slp1StrictCache : slp1SmartCache;
  const cached = coreLruGet(cache, chunk);
  if (cached !== undefined) return cached;

  const flags = scanCaseAndNfcFlags(chunk);
  let s = (flags & 1) !== 0 ? chunk.normalize('NFC') : chunk;
  if ((flags & 2) !== 0) {
    s = s.toLowerCase();
  }
  if (mode === 'smart') {
    s = s.replace(/[a-zāīūṛṝḷḹḻṅñṭḍṇśṣṃṁḥ']+/g, (word) => {
      if (ROUGH_ENGLISH_WORD_MAP[word]) return ROUGH_ENGLISH_WORD_MAP[word];
      if (!/[āīūṛṝḷḹḻṅñṭḍṇśṣṃṁḥ]/.test(word)) {
        return word
          .replace(/shh/g, 'ṣ')
          .replace(/ksh/g, 'kṣ')
          .replace(/sh/g, 'ś')
          .replace(/aa/g, 'ā')
          .replace(/ee/g, 'ī')
          .replace(/oo/g, 'ū');
      }
      return word;
    });
  }
  if (CORE_FOREIGN_LOAN_RE.test(s)) {
    // In Sanskrit phonotactics (Pāṇini 6.1.77), vocalic `ḷ` (ऌ) never precedes a vowel;
    // `ḷ` immediately before a vowel is Vedic retroflex lateral `ळ` (`L` in SLP1).
    s = s
      .replace(/ḷ(?=[aāiīuūṛṝeoēō])/g, 'ḻ')
      // Normalize non-IAST Latin loan chars BEFORE SLP1 substitution so 'f','w','z','q','x' never collide with SLP1 codes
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
  const result = scanIastToSlp1SinglePass(s);
  coreLruSet(cache, chunk, result);
  return result;
}

/* ============================================================================
 * Unicode Siddhaṃ (U+11580..U+115FF) ↔ SLP1 Mapping Tables
 * ========================================================================== */

const SLP1_VOWEL_TO_SIDDHAM: Record<string, string> = {
  'a': '\u{11580}', // 𑖀
  'A': '\u{11581}', // 𑖁
  'i': '\u{11582}', // 𑖂
  'I': '\u{11583}', // 𑖃
  'u': '\u{11584}', // 𑖄
  'U': '\u{11585}', // 𑖅
  'f': '\u{11586}', // 𑖆
  'F': '\u{11587}', // 𑖇
  'x': '\u{11588}', // 𑖈
  'X': '\u{11589}', // 𑖉
  'e': '\u{1158A}', // 𑖊
  'E': '\u{1158B}', // 𑖋
  'o': '\u{1158C}', // 𑖌
  'O': '\u{1158D}'  // 𑖍
};

const SLP1_MATRA_TO_SIDDHAM: Record<string, string> = {
  'a': '',
  'A': '\u{115AF}', // 𑖯
  'i': '\u{115B0}', // 𑖰
  'I': '\u{115B1}', // 𑖱
  'u': '\u{115B2}', // 𑖲
  'U': '\u{115B3}', // 𑖳
  'f': '\u{115B4}', // 𑖴
  'F': '\u{115B5}', // 𑖵
  'x': '\u{115BF}\u{115A9}\u{115B4}', // virāma + la + vocalic r sign (since U+115B6 is reserved)
  'X': '\u{115BF}\u{115A9}\u{115B5}', // virāma + la + vocalic rr sign
  'e': '\u{115B8}', // 𑖸
  'E': '\u{115B9}', // 𑖹
  'o': '\u{115BA}', // 𑖺
  'O': '\u{115BB}'  // 𑖻
};

const SLP1_CONS_TO_SIDDHAM: Record<string, string> = {
  'k': '\u{1158E}', 'K': '\u{1158F}', 'g': '\u{11590}', 'G': '\u{11591}', 'N': '\u{11592}',
  'c': '\u{11593}', 'C': '\u{11594}', 'j': '\u{11595}', 'J': '\u{11596}', 'Y': '\u{11597}',
  'w': '\u{11598}', 'W': '\u{11599}', 'q': '\u{1159A}', 'Q': '\u{1159B}', 'R': '\u{1159C}',
  't': '\u{1159D}', 'T': '\u{1159E}', 'd': '\u{1159F}', 'D': '\u{115A0}', 'n': '\u{115A1}',
  'p': '\u{115A2}', 'P': '\u{115A3}', 'b': '\u{115A4}', 'B': '\u{115A5}', 'm': '\u{115A6}',
  'y': '\u{115A7}', 'r': '\u{115A8}', 'l': '\u{115A9}', 'v': '\u{115AA}',
  'S': '\u{115AB}', 'z': '\u{115AC}', 's': '\u{115AD}', 'h': '\u{115AE}', 'L': '\u{115A9}'
};

const SIDDHAM_VOWEL_TO_SLP1: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(SLP1_VOWEL_TO_SIDDHAM).map(([k, v]) => [v, k])
  ),
  // Unicode 8.0 Siddhaṃ alternate independent vowels (U+115D8..U+115DB)
  '\u{115D8}': 'i',
  '\u{115D9}': 'i',
  '\u{115DA}': 'I',
  '\u{115DB}': 'u'
};

const SIDDHAM_MATRA_TO_SLP1: Record<string, string> = {
  '\u{115AF}': 'A',
  '\u{115B0}': 'i',
  '\u{115B1}': 'I',
  '\u{115B2}': 'u',
  '\u{115B3}': 'U',
  '\u{115B4}': 'f',
  '\u{115B5}': 'F',
  '\u{115B8}': 'e',
  '\u{115B9}': 'E',
  '\u{115BA}': 'o',
  '\u{115BB}': 'O',
  // Fallback for alternative Siddham vowel combinations
  '\u{115DC}': 'u',
  '\u{115DD}': 'U'
};

const SIDDHAM_CONS_TO_SLP1: Record<string, string> = {};
for (const [k, v] of Object.entries(SLP1_CONS_TO_SIDDHAM)) {
  if (k !== 'L') {
    SIDDHAM_CONS_TO_SLP1[v] = k;
  }
}

const SIDDHAM_MOD_TO_SLP1: Record<string, string> = {
  '\u{115BC}': '~', // 𑖼 Candrabindu
  '\u{115BD}': 'M', // 𑖽 Anusvāra
  '\u{115BE}': 'H', // 𑖾 Visarga
  '\u{115C2}': '|', // 𑗂 Daṇḍa
  '\u{115C3}': '||' // 𑗃 Double Daṇḍa
};

export function slp1ToSiddhamUnicode(slp: string): string {
  const prepped = slp.replace(/\|{1,2}\s*\d+\s*\|{1,2}/g, ' || ');
  let out = '';
  const hasCarrier = () => out.length > 0 && !/[\s\u{115C2}\u{115C3}]$/u.test(out);
  for (let i = 0; i < prepped.length; i++) {
    const ch = prepped[i];
    const next = prepped[i + 1];
    if (SLP1_CONS_TO_SIDDHAM[ch]) {
      out += SLP1_CONS_TO_SIDDHAM[ch];
      if (SLP1_MATRA_TO_SIDDHAM[next] !== undefined) {
        out += SLP1_MATRA_TO_SIDDHAM[next];
        i++;
      } else {
        out += '\u{115BF}'; // 𑖿 Virāma
      }
    } else if (SLP1_VOWEL_TO_SIDDHAM[ch]) {
      out += SLP1_VOWEL_TO_SIDDHAM[ch];
    } else if (ch === 'M') {
      if (hasCarrier()) out += '\u{115BD}';
    } else if (ch === 'H') {
      if (hasCarrier()) out += '\u{115BE}';
    } else if (ch === '~') {
      if (hasCarrier()) out += '\u{115BC}';
    } else if ((ch === '|' && next === '|') || (ch === '/' && next === '/')) {
      out += '\u{115C3}';
      i++;
    } else if (ch === '|' || ch === '/') {
      out += '\u{115C2}';
    } else if (ch === "'" || ch === '’') {
      // Avagraha is silent/unwritten in classical Siddhaṃ orthography;
      // if elided `a` directly precedes a combining modifier after whitespace, restore `𑖀` carrier
      if (!hasCarrier() && (next === 'M' || next === 'H' || next === '~')) {
        out += '\u{11580}';
      }
    } else if (/[\s\-–—.,;:!?()[\]]/.test(ch)) {
      out += ' ';
    } else {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp >= 0x11580 && cp <= 0x115dd && cp !== 0x115b6 && cp !== 0x115b7) {
        out += ch;
      }
    }
  }
  return out.replace(/ +/g, ' ').trim();
}

export function iastToSiddhamUnicode(iast: string): string {
  const canonical = (iast || '').replace(
    /(^|[\s|/.,;!—–\-(\[:"'‘“])om(?=[\s|/.,;!—–\-)\]:"'’”]|$)/gi,
    '$1oṃ'
  );
  return slp1ToSiddhamUnicode(inputToSlp1(canonical, 'strict'));
}

export function siddhamUnicodeToSlp1(siddhamText: string): string {
  const chars = Array.from(siddhamText);
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0x115c4 || cp === 0x115c5) {
      out += ' ';
      continue;
    }
    // Skip Siddhaṃ Nukta (U+115C0), Siddham auspicious opening sign (U+115C1 𑗁),
    // section/repetition marks (U+115C6..U+115D7), and stray Virāma (U+115BF)
    if (
      cp === 0x115c0 ||
      cp === 0x115c1 ||
      (cp >= 0x115c6 && cp <= 0x115d7) ||
      cp === 0x115bf
    ) {
      continue;
    }
    const next = chars[i + 1];
    if (SIDDHAM_CONS_TO_SLP1[ch]) {
      out += SIDDHAM_CONS_TO_SLP1[ch];
      // Skip optional combining Nukta U+115C0 before Virāma / Matra
      let lookIdx = i + 1;
      if (chars[lookIdx] === '\u{115C0}') {
        lookIdx++;
      }
      const nextEff = chars[lookIdx];
      // Check for post-consonantal vocalic l/ll sequence: virāma + la + vocalic r/rr sign
      if (
        nextEff === '\u{115BF}' &&
        chars[lookIdx + 1] === '\u{115A9}' &&
        (chars[lookIdx + 2] === '\u{115B4}' || chars[lookIdx + 2] === '\u{115B5}')
      ) {
        out += chars[lookIdx + 2] === '\u{115B4}' ? 'x' : 'X';
        i = lookIdx + 2;
        continue;
      }
      if (nextEff === '\u{115BF}') {
        i = lookIdx; // Virāma
      } else if (nextEff && SIDDHAM_MATRA_TO_SLP1[nextEff]) {
        out += SIDDHAM_MATRA_TO_SLP1[nextEff];
        i = lookIdx;
      } else {
        out += 'a';
        if (lookIdx > i + 1) i = lookIdx - 1;
      }
    } else if (SIDDHAM_VOWEL_TO_SLP1[ch]) {
      out += SIDDHAM_VOWEL_TO_SLP1[ch];
    } else if (SIDDHAM_MOD_TO_SLP1[ch]) {
      out += SIDDHAM_MOD_TO_SLP1[ch];
    } else if (cp >= 0x11580 && cp <= 0x115ff) {
      // Ignore any other unmapped Siddhaṃ symbol instead of leaking into SLP1
      continue;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Segment-safe multi-script → SLP1 converter.
 * Prevents Devanāgarī or Siddhaṃ uppercase SLP1 output from being lowercased by Latin rules.
 */
export function inputToSlp1(text: string, mode: InputMode = 'smart'): string {
  const parts =
    text.match(
      /[\u0900-\u097F\u200c\u200d]+|[\u{11580}-\u{115FF}]+|[^\u0900-\u097F\u200c\u200d\u{11580}-\u{115FF}]+/gu
    ) || [];
  return parts
    .map((part) => {
      if (/[\u0900-\u097F]/.test(part)) {
        return devanagariToSlp1(part);
      }
      if (/[\u{11580}-\u{115FF}]/u.test(part)) {
        return siddhamUnicodeToSlp1(part);
      }
      return iastToSlp1(part, mode);
    })
    .join('');
}

const VALID_SLP1_TOKEN_RE = /^[aAiIuUfFxXeEoOMH~'kKgGNcCjJYwWqQRtTdDnpPbBmyrlvSzshL|.-]+$/;
const IAST_DIACRITIC_OR_COMB_RE = /[āīūṛṝḷḹḻṅñṭḍṇśṣṃṁḥēōöäùźń\u0310ँ]/i;
const IAST_DIGRAPH_RE = /(?:kh|gh|ch|jh|th|dh|ph|bh|sh|ai|au|aa|ee|oo|dz)/i;

/**
 * Deterministically resolves an arbitrary single syllable or mantra string (which may be
 * case-sensitive SLP1 such as `'CO'`, `'kf'`, `'Paw'`, `'BrUM'`, `'DIH'`, `'wa'`, `'qa'`, `'za'`, `'x'`,
 * or IAST such as `'chau'`, `'kṛ'`, `'phaṭ'`, `'bhrūṃ'`, `'am\u0310'`, `'ḷa'`, or Devanāgarī / Siddhaṃ)
 * into canonical SLP1 without corrupting uppercase SLP1 phonemes or Title-Case IAST words.
 */
export function resolveSlp1OrIastToSlp1(raw: string): string {
  const norm = (raw || '').normalize('NFC').trim();
  if (!norm) return '';

  // Native Indic scripts or any IAST diacritic anywhere in the phrase -> standard multi-script IAST/Indic pipeline
  if (
    /[\u0900-\u097F]/.test(norm) ||
    /[\u{11580}-\u{115FF}]/u.test(norm) ||
    IAST_DIACRITIC_OR_COMB_RE.test(norm)
  ) {
    return inputToSlp1(norm, 'smart');
  }

  return norm
    .split(/(\s+)/)
    .map((tok) => {
      if (!tok || /^\s+$/.test(tok)) return tok;
      const lower = tok.toLowerCase();
      if (ROUGH_ENGLISH_WORD_MAP[lower]) {
        return iastToSlp1(ROUGH_ENGLISH_WORD_MAP[lower], 'strict');
      }
      // Post-vocalic SLP1 modifiers M/H/~ can never start a word; lowercase/title-case IAST digraphs are IAST
      if (/^[MH~]/.test(tok) || IAST_DIGRAPH_RE.test(tok)) {
        return iastToSlp1(tok, 'smart');
      }
      // In SLP1, vocalic f/F/x/X never precede another vowel; `sfuta` (`f` + `u`) is foreign Latin for `sphuṭa`
      if (/[fx][aiueo]/i.test(tok)) {
        return iastToSlp1(tok, 'smart');
      }
      // Standard Title-Case IAST/ASCII word (e.g. 'Namo', 'Padma', 'Deva', 'Sutra', 'Tara', 'Pra', 'Jna', 'Sva', 'Avalokita'):
      // Only initial capital followed by >= 2 lowercase non-SLP1-exclusive letters, NOT a Siddhaṃ nasal cluster cell
      const hasSlp1Exclusive = /[fFxXwWqQz~]/.test(tok) || /[A-Z]/.test(tok.slice(1));
      const isSlp1NasalCluster = /^(?:N[kg]|Y[cj]|R[wqtdn])/.test(tok);
      if (
        (!hasSlp1Exclusive &&
          !isSlp1NasalCluster &&
          /^[A-Z][a-z]{2,}$/.test(tok)) ||
        /^[A-Z]{4,}$/.test(tok)
      ) {
        return iastToSlp1(tok, 'smart');
      }
      if (VALID_SLP1_TOKEN_RE.test(tok)) {
        return tok;
      }
      return iastToSlp1(tok, 'smart');
    })
    .join('');
}

const SLP1_TO_IAST: Record<string, string> = {
  'a': 'a', 'A': 'ā', 'i': 'i', 'I': 'ī', 'u': 'u', 'U': 'ū',
  'f': 'ṛ', 'F': 'ṝ', 'x': 'ḷ', 'X': 'ḹ', 'e': 'e', 'E': 'ai', 'o': 'o', 'O': 'au',
  'M': 'ṃ', 'H': 'ḥ', '~': 'm\u0310', "'": "'",
  'k': 'k', 'K': 'kh', 'g': 'g', 'G': 'gh', 'N': 'ṅ',
  'c': 'c', 'C': 'ch', 'j': 'j', 'J': 'jh', 'Y': 'ñ',
  'w': 'ṭ', 'W': 'ṭh', 'q': 'ḍ', 'Q': 'ḍh', 'R': 'ṇ',
  't': 't', 'T': 'th', 'd': 'd', 'D': 'dh', 'n': 'n',
  'p': 'p', 'P': 'ph', 'b': 'b', 'B': 'bh', 'm': 'm',
  'y': 'y', 'r': 'r', 'l': 'l', 'v': 'v',
  'S': 'ś', 'z': 'ṣ', 's': 's', 'h': 'h', 'L': 'ḻ'
};

const SLP1_VOWEL_TO_DEVA: Record<string, string> = {
  'a': 'अ', 'A': 'आ', 'i': 'इ', 'I': 'ई', 'u': 'उ', 'U': 'ऊ',
  'f': 'ऋ', 'F': 'ॠ', 'x': 'ऌ', 'X': 'ॡ', 'e': 'ए', 'E': 'ऐ', 'o': 'ओ', 'O': 'औ'
};

const SLP1_MATRA_TO_DEVA: Record<string, string> = {
  'a': '', 'A': 'ा', 'i': 'ि', 'I': 'ी', 'u': 'ु', 'U': 'ू',
  'f': 'ृ', 'F': 'ॄ', 'x': 'ॢ', 'X': 'ॣ', 'e': 'े', 'E': 'ै', 'o': 'ो', 'O': 'ौ'
};

const SLP1_CONS_TO_DEVA: Record<string, string> = {
  'k': 'क', 'K': 'ख', 'g': 'ग', 'G': 'घ', 'N': 'ङ',
  'c': 'च', 'C': 'छ', 'j': 'ज', 'J': 'झ', 'Y': 'ञ',
  'w': 'ट', 'W': 'ठ', 'q': 'ड', 'Q': 'ढ', 'R': 'ण',
  't': 'त', 'T': 'थ', 'd': 'द', 'D': 'ध', 'n': 'न',
  'p': 'प', 'P': 'फ', 'b': 'ब', 'B': 'भ', 'm': 'म',
  'y': 'य', 'r': 'र', 'l': 'ल', 'v': 'व',
  'S': 'श', 'z': 'ष', 's': 'स', 'h': 'ह', 'L': 'ळ'
};

export function slp1ToIast(slp: string): string {
  let out = '';
  for (let i = 0; i < slp.length; i++) {
    const c = slp[i];
    out += SLP1_TO_IAST[c] ?? c;
  }
  return out;
}

export function slp1ToDevanagari(slp: string): string {
  let out = '';
  for (let i = 0; i < slp.length; i++) {
    const prev = i === 0 ? '' : slp[i - 1];
    const afterOm = slp[i + 2];
    const prevIsLetter = Boolean(
      SLP1_CONS_TO_DEVA[prev] || SLP1_VOWEL_TO_DEVA[prev] || prev === 'M' || prev === 'H' || prev === '~'
    );
    const nextIsLetter = Boolean(
      SLP1_CONS_TO_DEVA[afterOm] ||
        SLP1_VOWEL_TO_DEVA[afterOm] ||
        afterOm === 'M' ||
        afterOm === 'H' ||
        afterOm === '~'
    );
    const ch = slp[i];
    const next = slp[i + 1];
    if (ch === 'o' && (next === 'M' || next === '~') && !prevIsLetter && !nextIsLetter) {
      out += 'ॐ';
      i++;
      continue;
    }
    if (SLP1_CONS_TO_DEVA[ch]) {
      out += SLP1_CONS_TO_DEVA[ch];
      if (SLP1_MATRA_TO_DEVA[next] !== undefined) {
        out += SLP1_MATRA_TO_DEVA[next];
        i++;
      } else {
        out += '्';
      }
    } else if (SLP1_VOWEL_TO_DEVA[ch]) {
      out += SLP1_VOWEL_TO_DEVA[ch];
    } else if (ch === 'M') out += 'ं';
    else if (ch === 'H') out += 'ः';
    else if (ch === '~') out += 'ँ';
    else if (ch === "'") out += 'ऽ';
    else if (ch === '|' && next === '|') {
      out += '॥';
      i++;
    } else if (ch === '|') out += '।';
    else out += ch;
  }
  return out;
}

/* ============================================================================
 * Tibetan Extended Wylie (EWTS) / rKTs Sanskrit → IAST (`ewtsToIast`)
 * ========================================================================== */

const ewtsToIastCache = new Map<string, string>();
const coreIpaCache = new Map<string, string>();

const EWTS_APOSTROPHE_RULES: Array<[RegExp, string]> = [
  [/a'i/g, 'ai'],
  [/a'u/g, 'au'],
  [/a'a/g, 'ā'],
  [/i'i/g, 'ī'],
  [/u'u/g, 'ū'],
  [/(^|\s)'a/g, '$1a'],
  [/([kgṅcjñṭḍṇtdnpbmyrlvśṣsh])'a/g, '$1ā'],
  [/'a/g, 'a'],
  [/'i/g, 'ī'],
  [/'u/g, 'ū'],
];

const EWTS_COALESCE_ENTRIES: Array<[string[], string]> = [
  [['bho', 'dha', 'ra'], 'bhodhara'],
  [['u', 'cchuṣma'], 'ucchuṣma'],
  [['kro', 'dha'], 'krodha'],
  [['svā', 'hā'], 'svāhā'],
  [['ma', 'hā'], 'mahā'],
  [['me', 'ru'], 'meru'],
  [['śi', 'khar'], 'śikhar'],
  [['śi', 'kha', 'ra'], 'śikhara'],
  [['kū', 'ṭa', 'gā', 'ra'], 'kūṭagāra'],
  [['dhā', 'ra', 'ṇī'], 'dhāraṇī'],
  [['ta', 'dya', 'thā'], 'tadyathā'],
  [['bha', 'ga', 'va', 'te'], 'bhagavate'],
  [['bha', 'ga', 'vā', 'n'], 'bhagavān'],
  [['ta', 'thā', 'ga', 'ta'], 'tathāgata'],
  [['bo', 'dhi', 'sa', 'ttva'], 'bodhisattva'],
  [['bo', 'dhi', 'sattva'], 'bodhisattva'],
  [['bo', 'dhi'], 'bodhi'],
  [['na', 'mo'], 'namo'],
  [['na', 'maḥ'], 'namaḥ'],
  [['sa', 'man', 'ta'], 'samanta'],
  [['a', 'mo', 'gha'], 'amogha'],
  // u\s*ṣṇī\s*ṣa and uṣ\s*ṇī\s*ṣa tokenizations
  [['u', 'ṣṇī', 'ṣa'], 'uṣṇīṣa'],
  [['u', 'ṣṇīṣa'], 'uṣṇīṣa'],
  [['uṣṇī', 'ṣa'], 'uṣṇīṣa'],
  [['uṣṇīṣa'], 'uṣṇīṣa'],
  [['uṣ', 'ṇī', 'ṣa'], 'uṣṇīṣa'],
  [['uṣ', 'ṇīṣa'], 'uṣṇīṣa'],
  [['pa', 'dma'], 'padma'],
  [['pad', 'ma'], 'padma'],
  [['pa', 'dme'], 'padme'],
  [['pad', 'me'], 'padme'],
  [['ma', 'ṇi'], 'maṇi'],
  [['hṛ', 'da', 'ya'], 'hṛdaya'],
  [['ma', 'ntra'], 'mantra'],
  [['man', 'tra'], 'mantra'],
  [['vi', 'dyā'], 'vidyā'],
  [['bi', 'dyā'], 'vidyā'],
  [['bi', 'ja', 'ya'], 'vijaya'],
  [['bi', 'ja', 'yā'], 'vijayā'],
  [['bi', 'ja', 'yā', 'yai'], 'vijayāyai'],
  [['bā', 'rā', 'hī'], 'vārāhī'],
  [['bi', 'dā', 'ra', 'ṇa'], 'vidāraṇa'],
  [['bi', 'ma', 'la'], 'vimala'],
  [['bi', 'ma', 'le'], 'vimale'],
  [['a', 'ba', 'lo', 'ki', 'te'], 'avalokite'],
  [['bau', 'ṣaṭ'], 'vauṣaṭ'],
  [['sū', 'tra'], 'sūtra'],
  [['nā', 'ma'], 'nāma'],
  [['sar', 'va'], 'sarva'],
  [['vaj', 'ra'], 'vajra'],
];

const EWTS_COALESCE_BY_FIRST = new Map<string, Array<{ seq: string[]; out: string }>>();
for (const [seq, out] of EWTS_COALESCE_ENTRIES) {
  const first = seq[0];
  let list = EWTS_COALESCE_BY_FIRST.get(first);
  if (!list) {
    list = [];
    EWTS_COALESCE_BY_FIRST.set(first, list);
  }
  list.push({ seq, out });
}

function isAsciiWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

function isAsciiSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

function scanEwtsSyllablesSinglePass(s: string, stripPlusAndMapW: boolean): string {
  const len = s.length;
  let out = '';
  let i = 0;

  while (i < len) {
    const c0 = s.charCodeAt(i);
    const c1 = i + 1 < len ? s.charCodeAt(i + 1) : 0;

    switch (c0) {
      case 98: { // 'b'
        if (c1 === 97 /* 'a' */ && i + 4 < len && s.charCodeAt(i + 2) === 100 && s.charCodeAt(i + 3) === 122) {
          // badz+?ra or badz+?r
          let p = i + 4;
          if (p < len && s.charCodeAt(p) === 43 /* '+' */) p++;
          if (p < len && s.charCodeAt(p) === 114 /* 'r' */) {
            if (p + 1 < len && s.charCodeAt(p + 1) === 97 /* 'a' */) {
              out += 'vajra';
              i = p + 2;
              continue;
            }
            if (p + 2 < len && s.charCodeAt(p + 1) === 45 /* '-' */) {
              const v = s.charCodeAt(p + 2);
              if (v === 105 /* 'i' */) {
                out += 'vajṛ';
                i = p + 3;
                continue;
              }
              if (v === 73 /* 'I' */) {
                out += 'vajṝ';
                i = p + 3;
                continue;
              }
            }
            out += 'vajr';
            i = p + 1;
            continue;
          }
        }
        if (c1 === 119 /* 'w' */) {
          out += 'v';
          i += 2;
          continue;
        }
        if (c1 === 43 /* '+' */ && i + 2 < len) {
          const c2 = s.charCodeAt(i + 2);
          if (c2 === 119 /* 'w' */) {
            out += 'v';
            i += 3;
            continue;
          }
          if (c2 === 104 /* 'h' */) {
            out += 'bh';
            i += 3;
            continue;
          }
        }
        out += 'b';
        i += 1;
        continue;
      }

      case 112: { // 'p'
        if (
          c1 === 97 /* 'a' */ &&
          i + 5 < len &&
          s.charCodeAt(i + 2) === 100 /* 'd' */ &&
          s.charCodeAt(i + 3) === 43 /* '+' */ &&
          s.charCodeAt(i + 4) === 109 /* 'm' */ &&
          s.charCodeAt(i + 5) === 97 /* 'a' */
        ) {
          out += 'padma';
          i += 6;
          continue;
        }
        out += 'p';
        i += 1;
        continue;
      }

      case 114: { // 'r'
        if (
          c1 === 97 /* 'a' */ &&
          i + 5 < len &&
          s.charCodeAt(i + 2) === 116 /* 't' */ &&
          s.charCodeAt(i + 3) === 43 /* '+' */ &&
          s.charCodeAt(i + 4) === 110 /* 'n' */ &&
          s.charCodeAt(i + 5) === 97 /* 'a' */
        ) {
          out += 'ratna';
          i += 6;
          continue;
        }
        if (c1 === 45 /* '-' */ && i + 2 < len) {
          const c2 = s.charCodeAt(i + 2);
          if (c2 === 105 /* 'i' */) {
            out += 'ṛ';
            i += 3;
            continue;
          }
          if (c2 === 73 /* 'I' */) {
            out += 'ṝ';
            i += 3;
            continue;
          }
        }
        out += 'r';
        i += 1;
        continue;
      }

      case 108: { // 'l'
        if (c1 === 45 /* '-' */ && i + 2 < len) {
          const c2 = s.charCodeAt(i + 2);
          if (c2 === 105 /* 'i' */) {
            out += 'ḷ';
            i += 3;
            continue;
          }
          if (c2 === 73 /* 'I' */) {
            out += 'ḹ';
            i += 3;
            continue;
          }
        }
        out += 'l';
        i += 1;
        continue;
      }

      case 115: { // 's'
        if (c1 === 97 /* 'a' */) {
          const c2 = i + 2 < len ? s.charCodeAt(i + 2) : 0;
          if (c2 === 116 /* 't' */) {
            let p = i + 3;
            if (p < len && s.charCodeAt(p) === 43 /* '+' */) p++;
            if (p + 1 < len && s.charCodeAt(p) === 119 /* 'w' */ && s.charCodeAt(p + 1) === 97 /* 'a' */) {
              out += 'sattva';
              i = p + 2;
              continue;
            }
          } else if (c2 === 114 /* 'r' */) {
            let p = i + 3;
            if (p < len && s.charCodeAt(p) === 43 /* '+' */) p++;
            if (
              p + 1 < len &&
              (s.charCodeAt(p) === 98 /* 'b' */ || s.charCodeAt(p) === 119 /* 'w' */) &&
              s.charCodeAt(p + 1) === 97 /* 'a' */
            ) {
              out += 'sarva';
              i = p + 2;
              continue;
            }
          } else if (
            isAsciiSpace(c2) &&
            (i === 0 || !isAsciiWordChar(s.charCodeAt(i - 1)))
          ) {
            let p = i + 2;
            while (p < len && isAsciiSpace(s.charCodeAt(p))) p++;
            if (
              p + 2 < len &&
              s.charCodeAt(p) === 114 /* 'r' */ &&
              s.charCodeAt(p + 1) === 98 /* 'b' */ &&
              s.charCodeAt(p + 2) === 97 /* 'a' */ &&
              (p + 3 >= len || !isAsciiWordChar(s.charCodeAt(p + 3)))
            ) {
              out += 'sarva';
              i = p + 3;
              continue;
            }
          }
        } else if (c1 === 119 /* 'w' */ && i + 2 < len) {
          const c2 = s.charCodeAt(i + 2);
          if (c2 === 65 /* 'A' */) {
            out += 'svā';
            i += 3;
            continue;
          }
          if (c2 === 97 /* 'a' */) {
            out += 'sva';
            i += 3;
            continue;
          }
        } else if (c1 === 104 /* 'h' */) {
          out += 'ś';
          i += 2;
          continue;
        }
        out += 's';
        i += 1;
        continue;
      }

      case 116: { // 't'
        if (c1 === 115 /* 's' */) {
          const c2 = i + 2 < len ? s.charCodeAt(i + 2) : 0;
          if (
            c2 === 43 /* '+' */ &&
            i + 4 < len &&
            s.charCodeAt(i + 3) === 116 /* 't' */ &&
            s.charCodeAt(i + 4) === 115 /* 's' */
          ) {
            if (i + 5 < len && s.charCodeAt(i + 5) === 104 /* 'h' */) {
              out += 'cch';
              i += 6;
              continue;
            }
            out += 'cc';
            i += 5;
            continue;
          }
          if (c2 === 104 /* 'h' */) {
            out += 'ch';
            i += 3;
            continue;
          }
          out += 'c';
          i += 2;
          continue;
        }
        out += 't';
        i += 1;
        continue;
      }

      case 100: { // 'd'
        if (c1 === 122 /* 'z' */) {
          if (i + 2 < len && s.charCodeAt(i + 2) === 43 /* '+' */) {
            const c3 = i + 3 < len ? s.charCodeAt(i + 3) : 0;
            if (c3 === 100 /* 'd' */ && i + 4 < len && s.charCodeAt(i + 4) === 122 /* 'z' */) {
              out += 'jj';
              i += 5;
              continue;
            }
            if (c3 === 110 /* 'n' */ && i + 4 < len && s.charCodeAt(i + 4) === 121 /* 'y' */) {
              out += 'jñ';
              i += 5;
              continue;
            }
            if (c3 === 104 /* 'h' */) {
              out += 'jh';
              i += 4;
              continue;
            }
          }
          out += 'j';
          i += 2;
          continue;
        }
        if (c1 === 43 /* '+' */ && i + 2 < len && s.charCodeAt(i + 2) === 104 /* 'h' */) {
          out += 'dh';
          i += 3;
          continue;
        }
        out += 'd';
        i += 1;
        continue;
      }

      case 106: { // 'j'
        if (c1 === 43 /* '+' */ && i + 2 < len) {
          const c2 = s.charCodeAt(i + 2);
          if (c2 === 110 /* 'n' */ && i + 3 < len && s.charCodeAt(i + 3) === 121 /* 'y' */) {
            out += 'jñ';
            i += 4;
            continue;
          }
          if (c2 === 104 /* 'h' */) {
            out += 'jh';
            i += 3;
            continue;
          }
        }
        out += 'j';
        i += 1;
        continue;
      }

      case 103: { // 'g'
        if (c1 === 43 /* '+' */ && i + 2 < len && s.charCodeAt(i + 2) === 104 /* 'h' */) {
          out += 'gh';
          i += 3;
          continue;
        }
        out += 'g';
        i += 1;
        continue;
      }

      case 68: { // 'D'
        if (c1 === 43 /* '+' */ && i + 2 < len && s.charCodeAt(i + 2) === 104 /* 'h' */) {
          out += 'ḍh';
          i += 3;
          continue;
        }
        if (c1 === 104 /* 'h' */) {
          out += 'ḍh';
          i += 2;
          continue;
        }
        out += 'ḍ';
        i += 1;
        continue;
      }

      case 84: { // 'T'
        if (c1 === 43 /* '+' */ && i + 2 < len && s.charCodeAt(i + 2) === 104 /* 'h' */) {
          out += 'ṭh';
          i += 3;
          continue;
        }
        if (c1 === 104 /* 'h' */) {
          out += 'ṭh';
          i += 2;
          continue;
        }
        out += 'ṭ';
        i += 1;
        continue;
      }

      case 107: { // 'k'
        if (
          c1 === 43 /* '+' */ &&
          i + 3 < len &&
          s.charCodeAt(i + 2) === 83 /* 'S' */ &&
          (s.charCodeAt(i + 3) === 104 /* 'h' */ || s.charCodeAt(i + 3) === 72 /* 'H' */)
        ) {
          out += 'kṣ';
          i += 4;
          continue;
        }
        out += 'k';
        i += 1;
        continue;
      }

      case 83: { // 'S'
        if (c1 === 104 /* 'h' */ || c1 === 72 /* 'H' */) {
          out += 'ṣ';
          i += 2;
          continue;
        }
        out += 'S';
        i += 1;
        continue;
      }

      case 126: { // '~'
        if (c1 === 110 /* 'n' */) {
          out += 'ñ';
          i += 2;
          continue;
        }
        if (c1 === 77 /* 'M' */) {
          if (i + 2 < len && s.charCodeAt(i + 2) === 96 /* '`' */) {
            out += 'm\u0310';
            i += 3;
            continue;
          }
          out += 'ṃ';
          i += 2;
          continue;
        }
        if (c1 === 109 /* 'm' */) {
          out += 'ṃ';
          i += 2;
          continue;
        }
        out += '~';
        i += 1;
        continue;
      }

      case 110: { // 'n'
        if (c1 === 121 /* 'y' */) {
          out += 'ñ';
          i += 2;
          continue;
        }
        if (c1 === 103 /* 'g' */) {
          out += 'ṅ';
          i += 2;
          continue;
        }
        out += 'n';
        i += 1;
        continue;
      }

      case 77: out += 'ṃ'; i += 1; continue; // M
      case 72: out += 'ḥ'; i += 1; continue; // H
      case 78: out += 'ṇ'; i += 1; continue; // N
      case 65: out += 'ā'; i += 1; continue; // A
      case 73: out += 'ī'; i += 1; continue; // I
      case 85: out += 'ū'; i += 1; continue; // U
      case 69: out += 'ai'; i += 1; continue; // E
      case 79: out += 'au'; i += 1; continue; // O
      case 43: // '+'
        if (!stripPlusAndMapW) out += '+';
        i += 1;
        continue;
      case 119: // 'w'
        out += stripPlusAndMapW ? 'v' : 'w';
        i += 1;
        continue;
      default:
        out += s[i];
        i += 1;
        continue;
    }
  }
  return out;
}

function coalesceEwtsMultiSyllables(s: string): string {
  if (!s) return '';
  const words = s.split(' ');
  const wLen = words.length;
  let lowerWords: string[] | null = null;
  let outWords: string[] | null = null;

  for (let i = 0; i < wLen; i++) {
    const wLower = lowerWords ? lowerWords[i] : words[i].toLowerCase();
    const candidates = EWTS_COALESCE_BY_FIRST.get(wLower);
    let matchedSeqLen = 0;
    let matchedOut = '';
    if (candidates) {
      for (let c = 0; c < candidates.length; c++) {
        const rule = candidates[c];
        const rLen = rule.seq.length;
        if (i + rLen > wLen) continue;
        let ok = true;
        for (let k = 1; k < rLen; k++) {
          const wk = lowerWords ? lowerWords[i + k] : words[i + k].toLowerCase();
          if (wk !== rule.seq[k]) {
            ok = false;
            break;
          }
        }
        if (ok) {
          matchedSeqLen = rLen;
          matchedOut = rule.out;
          break;
        }
      }
    }
    if (matchedSeqLen > 0) {
      if (!outWords) {
        outWords = words.slice(0, i);
        if (!lowerWords) {
          lowerWords = words.map((w) => w.toLowerCase());
        }
      }
      outWords.push(matchedOut);
      i += matchedSeqLen - 1;
    } else if (outWords) {
      outWords.push(words[i]);
    }
  }

  return outWords ? outWords.join(' ') : s;
}

export function ewtsToIast(ewtsText: string): string {
  if (!ewtsText) return '';
  const cached = coreLruGet(ewtsToIastCache, ewtsText);
  if (cached !== undefined) return cached;

  // Step 1: Strip folio/line headers, @#*/ markers, rgya gar skad du/, and shads
  let s = ewtsText;
  const firstCode = s.charCodeAt(0);
  if (firstCode >= 48 && firstCode <= 57) {
    s = s.replace(/^\d+'?[ab]\d+\([^)]*\):\s*/g, '');
  }
  const cAfterHeader = s.charCodeAt(0);
  if (
    cAfterHeader === 64 ||
    cAfterHeader === 35 ||
    cAfterHeader === 42 ||
    cAfterHeader === 33 ||
    cAfterHeader === 47 ||
    isAsciiSpace(cAfterHeader)
  ) {
    s = s.replace(/^[@#*!\s/]+/g, '');
  }
  if (s.length >= 14 && (s.charCodeAt(0) === 114 || s.charCodeAt(0) === 82)) {
    s = s.replace(/^rgya\s+gar\s+skad\s+du\s*\/?\s*/i, '');
  }
  if (s.indexOf('/') !== -1) {
    s = s.replace(/\/+/g, ' ');
  }
  s = s.trim();

  // Step 2: Apply syllable-level EWTS → IAST rules in a single O(L) pass
  const hasApostrophe = s.indexOf("'") !== -1;
  s = scanEwtsSyllablesSinglePass(s, !hasApostrophe);
  if (hasApostrophe) {
    for (const [pattern, replacement] of EWTS_APOSTROPHE_RULES) {
      s = s.replace(pattern, replacement);
    }
    if (s.indexOf('+') !== -1) s = s.replace(/\+/g, '');
    if (s.indexOf('w') !== -1) s = s.replace(/w/g, 'v');
    if (s.indexOf("'") !== -1) {
      s = s.replace(/(^|\s)'([aiuāīūṛṝḷḹeao])/g, '$1$2');
    }
  }

  // Step 3: Coalesce multi-syllable Sanskrit words separated by Tibetan tsheg spaces
  s = s.replace(/\s+/g, ' ').trim();
  s = coalesceEwtsMultiSyllables(s);

  coreLruSet(ewtsToIastCache, ewtsText, s);
  return s;
}

/* ============================================================================
 * IPA Phonetic Transcription (`slp1ToIpa` & `iastToIpa`)
 * ========================================================================== */

function appendSlpIpaNasal(out: string): string {
  const len = out.length;
  if (len === 0) return 'ɐ\u0303';
  const last = out.charCodeAt(len - 1);
  if (last === 32 || last === 9 || last === 10 || last === 13 || last === 124 || last === 0x2016) {
    return `${out}ɐ\u0303`;
  }
  if (last === 0x02d0) {
    return `${out.slice(0, -1)}\u0303ː`;
  }
  if (len >= 2 && last === 0x032f) {
    const prev = out.charCodeAt(len - 2);
    if (prev === 105 || prev === 117) {
      return `${out.slice(0, -2)}\u0303${out.slice(-2)}`;
    }
  }
  return `${out}\u0303`;
}

export function slp1ToIpa(slp: string): string {
  let out = '';
  for (let i = 0; i < slp.length; i++) {
    const ch = slp[i];
    const next = slp[i + 1];
    if (CONS_MATRIX[ch]) {
      out += CONS_MATRIX[ch].ipa;
    } else if (VOWEL_IPA_MAP[ch]) {
      out += VOWEL_IPA_MAP[ch];
    } else if (ch === '~') {
      out = appendSlpIpaNasal(out);
    } else if (ch === 'M') {
      const isWordFinal = !next || /[\s|/.,;!—–\-)\]:"'’”]/.test(next);
      if (isWordFinal) {
        out += 'm';
      } else if ('kKgGN'.includes(next)) {
        out += 'ŋ';
      } else if ('cCjJY'.includes(next)) {
        out += 'ɲ';
      } else if ('wWqQR'.includes(next)) {
        out += 'ɳ';
      } else if ('tTdDn'.includes(next)) {
        out += 'n̪';
      } else if ('pPbBm'.includes(next)) {
        out += 'm';
      } else {
        out = appendSlpIpaNasal(out);
      }
    } else if (ch === 'H') {
      out += 'h';
    } else if (ch === "'") {
      // Avagraha marks silent elision of initial 'a' after e/o (e/o already emit 'eː'/'oː')
      continue;
    } else if ((ch === '|' && next === '|') || (ch === '/' && next === '/')) {
      out += '‖';
      i++;
    } else if (ch === '/') {
      out += '|';
    } else {
      out += ch;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

export function iastToIpa(iast: string): string {
  if (!iast) return '';
  const cached = coreLruGet(coreIpaCache, iast);
  if (cached !== undefined) return cached;
  const result = slp1ToIpa(iastToSlp1(iast, 'strict'));
  coreLruSet(coreIpaCache, iast, result);
  return result;
}
