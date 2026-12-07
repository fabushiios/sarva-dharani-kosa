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

export function iastToSlp1(chunk: string, mode: InputMode = 'strict'): string {
  if (mode === 'slp1') {
    return chunk;
  }
  let s = chunk.normalize('NFC').toLowerCase();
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
  // In Sanskrit phonotactics (Pāṇini 6.1.77), vocalic `ḷ` (ऌ) never precedes a vowel;
  // `ḷ` immediately before a vowel is Vedic retroflex lateral `ळ` (`L` in SLP1).
  s = s.replace(/ḷ(?=[aāiīuūṛṝeoēō])/g, 'ḻ');
  // Normalize non-IAST Latin loan chars BEFORE SLP1 substitution so 'f','w','z','q','x' never collide with SLP1 codes
  s = s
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
  for (const [iast, slp] of IAST_TO_SLP1_RULES) {
    s = s.split(iast).join(slp);
  }
  return s;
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
  return slp
    .split('')
    .map((c) => SLP1_TO_IAST[c] ?? c)
    .join('');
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
    const pair = slp.slice(i, i + 2);
    if ((pair === 'oM' || pair === 'o~') && !prevIsLetter && !nextIsLetter) {
      out += 'ॐ';
      i++;
      continue;
    }
    const ch = slp[i];
    const next = slp[i + 1];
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

const EWTS_SYLLABLE_REPLACEMENTS: Array<[RegExp, string]> = [
  [/badz\+?ra/g, 'vajra'],
  [/badz\+?r/g, 'vajr'],
  [/pad\+ma/g, 'padma'],
  [/rat\+na/g, 'ratna'],
  [/sat\+?wa/g, 'sattva'],
  [/sar\+?ba/g, 'sarva'],
  [/sar\+?wa/g, 'sarva'],
  [/\bsa\s+rba\b/g, 'sarva'],
  [/b\+?w/g, 'v'],
  [/swA/g, 'svā'],
  [/swa/g, 'sva'],
  [/ts\+tsh/g, 'cch'],
  [/ts\+ts/g, 'cc'],
  [/dz\+dz/g, 'jj'],
  [/dz\+ny/g, 'jñ'],
  [/j\+ny/g, 'jñ'],
  [/b\+h/g, 'bh'],
  [/d\+h/g, 'dh'],
  [/g\+h/g, 'gh'],
  [/dz\+h/g, 'jh'],
  [/j\+h/g, 'jh'],
  [/D\+h/g, 'ḍh'],
  [/Dh/g, 'ḍh'],
  [/T\+h/g, 'ṭh'],
  [/Th/g, 'ṭh'],
  [/k\+Sh/g, 'kṣ'],
  [/k\+SH/g, 'kṣ'],
  [/tsh/g, 'ch'],
  [/ts/g, 'c'],
  [/dz/g, 'j'],
  [/Sh/g, 'ṣ'],
  [/SH/g, 'ṣ'],
  [/sh/g, 'ś'],
  [/~n/g, 'ñ'],
  [/ny/g, 'ñ'],
  [/ng/g, 'ṅ'],
  [/r-i/g, 'ṛ'],
  [/r-I/g, 'ṝ'],
  [/l-i/g, 'ḷ'],
  [/l-I/g, 'ḹ'],
  [/~M`/g, 'm\u0310'],
  [/~M/g, 'ṃ'],
  [/~m/g, 'ṃ'],
  [/M/g, 'ṃ'],
  [/H/g, 'ḥ'],
  [/T/g, 'ṭ'],
  [/D/g, 'ḍ'],
  [/N/g, 'ṇ'],
  [/A/g, 'ā'],
  [/I/g, 'ī'],
  [/U/g, 'ū'],
  [/E/g, 'ai'],
  [/O/g, 'au'],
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
  [/\+/g, ''],
  [/w/g, 'v']
];

const EWTS_MULTI_SYLLABLE_COALESCENCE: Array<[RegExp, string]> = [
  [/(?<=^|\s)bho\s+dha\s+ra(?=\s|$)/gi, 'bhodhara'],
  [/(?<=^|\s)u\s+cchuṣma(?=\s|$)/gi, 'ucchuṣma'],
  [/(?<=^|\s)kro\s+dha(?=\s|$)/gi, 'krodha'],
  [/(?<=^|\s)svā\s+hā(?=\s|$)/gi, 'svāhā'],
  [/(?<=^|\s)ma\s+hā(?=\s|$)/gi, 'mahā'],
  [/(?<=^|\s)me\s+ru(?=\s|$)/gi, 'meru'],
  [/(?<=^|\s)śi\s+khar(?=\s|$)/gi, 'śikhar'],
  [/(?<=^|\s)śi\s+kha\s+ra(?=\s|$)/gi, 'śikhara'],
  [/(?<=^|\s)kū\s+ṭa\s+gā\s+ra(?=\s|$)/gi, 'kūṭagāra'],
  [/(?<=^|\s)dhā\s+ra\s+ṇī(?=\s|$)/gi, 'dhāraṇī'],
  [/(?<=^|\s)ta\s+dya\s+thā(?=\s|$)/gi, 'tadyathā'],
  [/(?<=^|\s)bha\s+ga\s+va\s+te(?=\s|$)/gi, 'bhagavate'],
  [/(?<=^|\s)bha\s+ga\s+vā\s+n(?=\s|$)/gi, 'bhagavān'],
  [/(?<=^|\s)ta\s+thā\s+ga\s+ta(?=\s|$)/gi, 'tathāgata'],
  [/(?<=^|\s)bo\s+dhi\s+sa\s+ttva(?=\s|$)/gi, 'bodhisattva'],
  [/(?<=^|\s)bo\s+dhi\s+sattva(?=\s|$)/gi, 'bodhisattva'],
  [/(?<=^|\s)bo\s+dhi(?=\s|$)/gi, 'bodhi'],
  [/(?<=^|\s)na\s+mo(?=\s|$)/gi, 'namo'],
  [/(?<=^|\s)na\s+maḥ(?=\s|$)/gi, 'namaḥ'],
  [/(?<=^|\s)sa\s+man\s+ta(?=\s|$)/gi, 'samanta'],
  [/(?<=^|\s)a\s+mo\s+gha(?=\s|$)/gi, 'amogha'],
  [/(?<=^|\s)u\s*ṣṇī\s*ṣa(?=\s|$)/gi, 'uṣṇīṣa'],
  [/(?<=^|\s)uṣ\s*ṇī\s*ṣa(?=\s|$)/gi, 'uṣṇīṣa'],
  [/(?<=^|\s)pa\s+dma(?=\s|$)/gi, 'padma'],
  [/(?<=^|\s)pad\s+ma(?=\s|$)/gi, 'padma'],
  [/(?<=^|\s)pa\s+dme(?=\s|$)/gi, 'padme'],
  [/(?<=^|\s)pad\s+me(?=\s|$)/gi, 'padme'],
  [/(?<=^|\s)ma\s+ṇi(?=\s|$)/gi, 'maṇi'],
  [/(?<=^|\s)hṛ\s+da\s+ya(?=\s|$)/gi, 'hṛdaya'],
  [/(?<=^|\s)ma\s+ntra(?=\s|$)/gi, 'mantra'],
  [/(?<=^|\s)man\s+tra(?=\s|$)/gi, 'mantra'],
  [/(?<=^|\s)vi\s+dyā(?=\s|$)/gi, 'vidyā'],
  [/(?<=^|\s)bi\s+dyā(?=\s|$)/gi, 'vidyā'],
  [/(?<=^|\s)bi\s+ja\s+ya(?=\s|$)/gi, 'vijaya'],
  [/(?<=^|\s)bi\s+ja\s+yā(?=\s|$)/gi, 'vijayā'],
  [/(?<=^|\s)bi\s+ja\s+yā\s+yai(?=\s|$)/gi, 'vijayāyai'],
  [/(?<=^|\s)bā\s+rā\s+hī(?=\s|$)/gi, 'vārāhī'],
  [/(?<=^|\s)bi\s+dā\s+ra\s+ṇa(?=\s|$)/gi, 'vidāraṇa'],
  [/(?<=^|\s)bi\s+ma\s+la(?=\s|$)/gi, 'vimala'],
  [/(?<=^|\s)bi\s+ma\s+le(?=\s|$)/gi, 'vimale'],
  [/(?<=^|\s)a\s+ba\s+lo\s+ki\s+te(?=\s|$)/gi, 'avalokite'],
  [/(?<=^|\s)bau\s+ṣaṭ(?=\s|$)/gi, 'vauṣaṭ'],
  [/(?<=^|\s)sū\s+tra(?=\s|$)/gi, 'sūtra'],
  [/(?<=^|\s)nā\s+ma(?=\s|$)/gi, 'nāma'],
  [/(?<=^|\s)sar\s+va(?=\s|$)/gi, 'sarva'],
  [/(?<=^|\s)vaj\s+ra(?=\s|$)/gi, 'vajra']
];

export function ewtsToIast(ewtsText: string): string {
  // Step 1: Strip folio/line headers, @#*/ markers, rgya gar skad du/, and shads
  let s = ewtsText
    .replace(/^\d+'?[ab]\d+\([^)]*\):\s*/g, '')
    .replace(/^[@#*!\s/]+/g, '')
    .replace(/^rgya\s+gar\s+skad\s+du\s*\/?\s*/i, '')
    .replace(/\/+/g, ' ')
    .trim();

  // Step 2: Apply syllable-level EWTS → IAST rules
  for (const [pattern, replacement] of EWTS_SYLLABLE_REPLACEMENTS) {
    s = s.replace(pattern, replacement);
  }
  // Strip any remaining leading apostrophe (a-chung before initial vowel)
  s = s.replace(/(^|\s)'([aiuāīūṛṝḷḹeao])/g, '$1$2');

  // Step 3: Coalesce multi-syllable Sanskrit words separated by Tibetan tsheg spaces
  s = s.replace(/\s+/g, ' ').trim();
  for (const [pattern, replacement] of EWTS_MULTI_SYLLABLE_COALESCENCE) {
    s = s.replace(pattern, replacement);
  }

  return s.replace(/\s+/g, ' ').trim();
}

/* ============================================================================
 * IPA Phonetic Transcription (`slp1ToIpa` & `iastToIpa`)
 * ========================================================================== */

function appendSlpIpaNasal(out: string): string {
  if (!out || /[\s|‖]$/.test(out)) return `${out}ɐ\u0303`;
  if (out.endsWith('ː')) {
    return `${out.slice(0, -1)}\u0303ː`;
  }
  if (out.endsWith('i̯') || out.endsWith('u̯')) {
    return `${out.slice(0, -2)}\u0303${out.slice(-2)}`;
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
  return slp1ToIpa(iastToSlp1(iast, 'strict'));
}
