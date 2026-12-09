/**
 * src/core/sanskrit/prosody.ts
 *
 * Sanskrit Śikṣā & Chandas (Prosody / Meter) Analysis Engine
 * Segments Sanskrit IAST verses into Akṣaras / phonological syllables,
 * determines Guru (— Heavy, 2 Mātrā) vs Laghu (⌣ Light, 1 Mātrā) prosodic weight,
 * preserves word/compound/danda structural metadata for Sandhi & phonetic coarticulation,
 * detects phonetic articulation features, and computes acoustic formant targets.
 */

import {
  cleanEditorialIast,
  IAST_CHAR_TO_TOKEN,
  IAST_CONS_CAN_ASPIRATE,
  IAST_CONS_ORDER,
  IAST_TOKEN_TABLE_MAX,
  IAST_VOWEL_ORDER,
  iastToDevanagariCleaned,
  iastToIpaCleaned,
  iastToSiddhamCleaned,
  normalizeForeignSanskritLoans,
} from './transliterator';

export type ProsodicWeight = 'guru' | 'laghu';

export interface PhoneticFeatureBadge {
  code: 'retroflex' | 'aspirated' | 'breathy' | 'conjunct' | 'anusvara' | 'visarga' | 'long-vowel';
  labelZh: string;
  tipZh: string;
}

export interface SyllableAnalysis {
  index: number;
  iast: string;
  devanagari: string;
  siddham: string;
  ipa: string;
  vowel: string;
  weight: ProsodicWeight;
  matraCount: 0 | 1 | 2;
  weightReasonZh: string;
  features: PhoneticFeatureBadge[];
  formantHz: { f1: number; f2: number };
  // Phonological structure & word-boundary metadata for context-aware Sandhi
  onset?: string[];
  modifiers?: string[];
  coda?: string[];
  wordIndex?: number;
  subwordIndex?: number;
  wordIast?: string;
  isWordStart?: boolean;
  isWordEnd?: boolean;
  hyphenBefore?: boolean;
  dandaBefore?: '|' | '||';
  dandaAfter?: '|' | '||';
}

const LONG_VOWELS = new Set(['ā', 'ī', 'ū', 'ṝ', 'ḹ', 'e', 'ai', 'o', 'au']);
const RETROFLEX_CONS_SET = new Set(['ṭ', 'ṭh', 'ḍ', 'ḍh', 'ṇ', 'ṣ', 'ḻ']);
const ASPIRATED_CONS_SET = new Set(['kh', 'ch', 'ṭh', 'th', 'ph']);
const BREATHY_CONS_SET = new Set(['gh', 'jh', 'ḍh', 'dh', 'bh']);

const DEFAULT_FORMANT = { f1: 650, f2: 1200 };
const EMPTY_FEATURES: PhoneticFeatureBadge[] = [];

const BADGE_RETROFLEX: PhoneticFeatureBadge = {
  code: 'retroflex',
  labelZh: '卷舌顶音',
  tipZh: '舌尖向上卷起抵住硬腭顶部（Mūrdhanya），切勿发成普通平舌齿音',
};
const BADGE_ASPIRATED: PhoneticFeatureBadge = {
  code: 'aspirated',
  labelZh: '清送气音',
  tipZh: '强送气清塞音（Mahāprāṇa），h 表强烈气流而非独立擦音',
};
const BADGE_BREATHY: PhoneticFeatureBadge = {
  code: 'breathy',
  labelZh: '浊送气音',
  tipZh: '声带振动同时送出深沉气息（Ghoṣavat Mahāprāṇa），如 bha/dha/gha',
};
const BADGE_ANUSVARA: PhoneticFeatureBadge = {
  code: 'anusvara',
  labelZh: '随韵空点 (ṃ)',
  tipZh: '鼻腔共鸣收尾（Anusvāra），随后续辅音部位同化为 ŋ/ɲ/ɳ/n/m',
};
const BADGE_CANDRABINDU: PhoneticFeatureBadge = {
  code: 'anusvara',
  labelZh: '仰月空点 (m̐)',
  tipZh: '仰月鼻化共鸣收尾（Candrabindu / Anunāsika），元音与鼻音圆融摄持',
};
const BADGE_VISARGA: PhoneticFeatureBadge = {
  code: 'visarga',
  labelZh: '止韵涅槃点 (ḥ)',
  tipZh: '元音后伴随清脆喉部送气收尾（Visarga）',
};

const VOWEL_FORMANTS: Record<string, { f1: number; f2: number }> = {
  a: { f1: 680, f2: 1250 },
  ā: { f1: 750, f2: 1180 },
  i: { f1: 320, f2: 2150 },
  ī: { f1: 280, f2: 2300 },
  u: { f1: 350, f2: 880 },
  ū: { f1: 300, f2: 800 },
  ṛ: { f1: 460, f2: 1450 },
  ṝ: { f1: 460, f2: 1450 },
  ḷ: { f1: 420, f2: 1500 },
  ḹ: { f1: 420, f2: 1500 },
  e: { f1: 430, f2: 1950 },
  ai: { f1: 580, f2: 1750 },
  o: { f1: 450, f2: 920 },
  au: { f1: 600, f2: 1020 },
};

/**
 * Rising-sonority 2-consonant Sanskrit Akṣara onset clusters (kept together intervocalically,
 * while triggering Pāṇini 1.4.11 `saṃyoge guru` positional heaviness on preceding short vowels).
 *
 * Includes:
 * - Inseparable ligatures: kṣ, jñ
 * - Stop / Aspirate / Sibilant + r (excluding rr)
 * - Stop / Aspirate / Sibilant + l (excluding rl, ll)
 * - Stop / Nasal / Sibilant / Aspirate / Glide + y (excluding ry, yy — `r+y` splits as Vr-yV)
 * - Stop / Nasal / Sibilant / Aspirate + v (excluding rv, vv — `r+v` splits as Vr-vV)
 */
const RISING_SONORITY_ONSET_PAIRS = new Set([
  // Inseparable ligatures
  'kṣ', 'jñ',
  // + r
  'kr', 'khr', 'gr', 'ghr', 'jr', 'ṭr', 'ṭhr', 'ḍr', 'ḍhr',
  'tr', 'thr', 'dr', 'dhr', 'pr', 'phr', 'br', 'bhr', 'mr',
  'vr', 'śr', 'sr', 'hr',
  // + l
  'kl', 'khl', 'gl', 'pl', 'phl', 'bl', 'bhl', 'ml', 'śl', 'sl', 'hl',
  // + y (note: 'ry' and 'yy' intentionally excluded so ār-ya, vai-ḍūr-ya split cleanly)
  'ky', 'khy', 'gy', 'ghy', 'cy', 'chy', 'jy', 'jhy',
  'ṭy', 'ṭhy', 'ḍy', 'ḍhy', 'ṇy',
  'ty', 'thy', 'dy', 'dhy', 'ny',
  'py', 'phy', 'by', 'bhy', 'my',
  'ly', 'vy', 'śy', 'ṣy', 'sy', 'hy',
  // + v (note: 'rv' and 'vv' intentionally excluded so sar-va splits cleanly)
  'kv', 'khv', 'gv', 'ghv', 'cv', 'chv', 'jv',
  'ṭv', 'ḍv', 'tv', 'thv', 'dv', 'dhv', 'nv',
  'bhv', 'śv', 'ṣv', 'sv', 'hv',
  // Sibilant / Aspirate + Nasal (rising sonority: fricative < nasal < vowel; keeps ṣṇī, śmi, sma intact)
  'śm', 'śn', 'ṣṇ', 'ṣm', 'sm', 'sn', 'hm', 'hn',
]);

/**
 * Rising-sonority 3-consonant Sanskrit Akṣara onset clusters
 */
const RISING_SONORITY_ONSET_TRIPLES = new Set([
  'kṣṇ', 'kṣm', 'kṣv', 'kṣy', 'jñy',
  'str', 'sthy', 'sthr', 'sphr', 'sphy',
  'ṣṭr', 'ṣṭhr', 'ṣṭy', 'ṣṭhy',
  'try', 'dry', 'dhry', 'kry', 'gry', 'pry', 'bhry', 'śry',
]);

interface PhonemeToken {
  type: 'C' | 'V' | 'M'; // Consonant, Vowel, Modifier (ṃ/ḥ)
  val: string;
}

const DOUBLE_DANDA_PURE_RE = /^(?:\|\||\/\/|॥)$/;
const SINGLE_DANDA_PURE_RE = /^(?:\||\/|।|—|–)$/;
const PAUSE_PURE_RE = /^[,;!?]+$/;
const LEAD_DOUBLE_DANDA_RE = /^(?:\|\||\/\/|॥)+/;
const LEAD_SINGLE_DANDA_RE = /^(?:\||\/|।)+/;
const TRAIL_DOUBLE_DANDA_RE = /(?:\|\||\/\/|॥)+$/;
const TRAIL_SINGLE_DANDA_RE = /(?:\||\/|।)+$/;
const TRAIL_PAUSE_RE = /[,;!?]+$/;
const STRIP_WORD_PUNCT_RE = /[.,:;!?()[\]\d'’]+/g;
const SUBWORD_SPLIT_RE = /[-—–]+/;
const HAS_HYPHEN_RE = /[-—–]/;
const HAS_VOWEL_RE = /[aāiīuūṛṝḷḹeo]/;
const NEEDS_TOKEN_NORM_RE = /[A-ZĀĪŪṚṜḶḸḺĒŌṂṀḤṄÑṬḌṆŚṢēō\s\u0300-\u030f\u0311-\u036f\u0900-\u097F\uD800-\uDFFF]/;

function tokenizeCleanedLowerSubword(s: string): PhonemeToken[] {
  const len = s.length;
  const tokens: PhonemeToken[] = [];
  let i = 0;

  while (i < len) {
    const c0 = s.charCodeAt(i);
    const c1 = i + 1 < len ? s.charCodeAt(i + 1) : 0;

    if (c1 === 0x0310 && (c0 === 109 /* 'm' */ || c0 === 0x1e43 /* 'ṃ' */ || c0 === 0x1e41 /* 'ṁ' */)) {
      tokens.push({ type: 'M', val: 'm\u0310' });
      i += 2;
      continue;
    }
    if (c0 === 0x0310 || c0 === 0x0901 /* 'ँ' */) {
      const prevTok = tokens[tokens.length - 1];
      tokens.push({ type: 'M', val: prevTok && prevTok.type === 'C' ? '\u0310' : 'm\u0310' });
      i += 1;
      continue;
    }
    if (c0 === 0x1e43 /* 'ṃ' */ || c0 === 0x1e41 /* 'ṁ' */ || c0 === 0x1e25 /* 'ḥ' */) {
      tokens.push({ type: 'M', val: c0 === 0x1e25 ? 'ḥ' : 'ṃ' });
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
      tokens.push({ type: 'V', val: IAST_VOWEL_ORDER[vid] });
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
      tokens.push({ type: 'C', val: IAST_CONS_ORDER[cid] });
      continue;
    }

    i += 1;
  }

  return tokens;
}

export function tokenizeWordPhonemes(word: string): PhonemeToken[] {
  if (!word) return [];
  let s = word;
  if (NEEDS_TOKEN_NORM_RE.test(s)) {
    s = s.normalize('NFC').toLowerCase().trim();
    if (s.indexOf('ē') !== -1) s = s.replace(/ē/g, 'e');
    if (s.indexOf('ō') !== -1) s = s.replace(/ō/g, 'o');
  }
  s = normalizeForeignSanskritLoans(s);
  return tokenizeCleanedLowerSubword(s);
}

export interface RawSyllable {
  onset: string[];
  vowel: string;
  modifiers: string[];
  coda: string[];
  wordIndex: number;
  subwordIndex: number;
  wordIast: string;
  isWordStart: boolean;
  isWordEnd: boolean;
  hyphenBefore: boolean;
  dandaBefore?: '|' | '||';
  dandaAfter?: '|' | '||';
  pauseAfter?: boolean;
}

function syllabifySingleSubword(
  subword: string,
  wordIndex: number,
  subwordIndex: number,
  wordIast: string,
  hyphenBefore: boolean
): RawSyllable[] {
  const tokens = tokenizeCleanedLowerSubword(normalizeForeignSanskritLoans(subword));
  if (tokens.length === 0) return [];

  const syllables: RawSyllable[] = [];
  let i = 0;

  while (i < tokens.length) {
    const cluster: string[] = [];
    while (i < tokens.length && tokens[i].type === 'C') {
      cluster.push(tokens[i].val);
      i++;
    }

    if (i < tokens.length && tokens[i].type === 'V') {
      const vowel = tokens[i].val;
      i++;
      const modifiers: string[] = [];
      while (i < tokens.length && tokens[i].type === 'M') {
        modifiers.push(tokens[i].val);
        i++;
      }

      let onset = cluster;
      if (syllables.length > 0 && cluster.length >= 2) {
        const prevSyl = syllables[syllables.length - 1];
        if (prevSyl.modifiers.length === 0) {
          const cLen = cluster.length;
          const lastThree =
            cLen >= 3 ? cluster[cLen - 3] + cluster[cLen - 2] + cluster[cLen - 1] : '';
          const lastTwo = cluster[cLen - 2] + cluster[cLen - 1];

          if (cLen >= 3 && RISING_SONORITY_ONSET_TRIPLES.has(lastThree)) {
            // Note: intervocalic 'str' / 'ṣṭr' splits sibilant to coda (śās-tra, rāṣ-ṭra)
            // whereas after nasal (man-tra, daṃ-ṣṭrā) or kṣm/kṣṇ keeps valid onset
            if ((lastThree === 'str' || lastThree === 'ṣṭr') && cLen === 3) {
              prevSyl.coda.push(cluster[0]);
              onset = cluster.slice(1);
            } else {
              for (let k = 0; k < cLen - 3; k++) prevSyl.coda.push(cluster[k]);
              onset = cluster.slice(cLen - 3);
            }
          } else if (RISING_SONORITY_ONSET_PAIRS.has(lastTwo)) {
            // Note: in 'samyak' ('sam-' prefix + 'yak'), keep 'sam-yak' if followed by coda/sibilant,
            // or split 'm+y' only when 'sam-' prefix is detected at start of subword ('samyak...')
            if (
              cLen === 2 &&
              lastTwo === 'my' &&
              syllables.length === 1 &&
              subword.startsWith('samyak')
            ) {
              prevSyl.coda.push(cluster[0]);
              onset = [cluster[1]];
            } else {
              for (let k = 0; k < cLen - 2; k++) prevSyl.coda.push(cluster[k]);
              onset = cluster.slice(cLen - 2);
            }
          } else {
            for (let k = 0; k < cLen - 1; k++) prevSyl.coda.push(cluster[k]);
            onset = [cluster[cLen - 1]];
          }
        }
      }

      syllables.push({
        onset,
        vowel,
        modifiers,
        coda: [],
        wordIndex,
        subwordIndex,
        wordIast,
        isWordStart: false,
        isWordEnd: false,
        hyphenBefore: syllables.length === 0 && hyphenBefore,
      });
    } else if (cluster.length > 0) {
      // Word-final consonant(s) (e.g. "nam", "phaṭ", "buddhānām", "samyak", "sattvāṃś")
      if (syllables.length > 0) {
        const lastSyl = syllables[syllables.length - 1];
        for (let k = 0; k < cluster.length; k++) lastSyl.coda.push(cluster[k]);
        while (i < tokens.length && tokens[i].type === 'M') {
          lastSyl.modifiers.push(tokens[i].val);
          i++;
        }
      } else {
        // Standalone vowelless consonant(s) (e.g. `ṭ`, `k`, `y̐`, `v̐`): preserve empty vowel and any trailing modifier
        const trailingMods: string[] = [];
        while (i < tokens.length && tokens[i].type === 'M') {
          trailingMods.push(tokens[i].val);
          i++;
        }
        syllables.push({
          onset: cluster,
          vowel: '',
          modifiers: trailingMods,
          coda: [],
          wordIndex,
          subwordIndex,
          wordIast,
          isWordStart: false,
          isWordEnd: false,
          hyphenBefore,
        });
      }
    } else {
      i++;
    }
  }

  return syllables;
}

function syllabifyVerseRaw(rawIast: string): RawSyllable[] {
  const cleaned = cleanEditorialIast(rawIast);
  if (!cleaned) return [];
  const spaceTokens = cleaned.split(' ');

  const rawSyllables: RawSyllable[] = [];
  let wordCounter = 0;
  let subwordCounter = 0;
  let pendingDandaBefore: '|' | '||' | undefined;

  for (let tIdx = 0; tIdx < spaceTokens.length; tIdx++) {
    const trimmed = spaceTokens[tIdx];
    if (!trimmed) continue;

    // Pure danda / punctuation token
    if (DOUBLE_DANDA_PURE_RE.test(trimmed)) {
      if (rawSyllables.length > 0) {
        rawSyllables[rawSyllables.length - 1].dandaAfter = '||';
      } else {
        pendingDandaBefore = '||';
      }
      continue;
    }
    if (SINGLE_DANDA_PURE_RE.test(trimmed)) {
      if (rawSyllables.length > 0) {
        if (!rawSyllables[rawSyllables.length - 1].dandaAfter) {
          rawSyllables[rawSyllables.length - 1].dandaAfter = '|';
        }
      } else {
        pendingDandaBefore = '|';
      }
      continue;
    }
    if (PAUSE_PURE_RE.test(trimmed)) {
      if (rawSyllables.length > 0) {
        rawSyllables[rawSyllables.length - 1].pauseAfter = true;
      }
      continue;
    }

    // Check leading or trailing danda attached to word token
    let tokCore = trimmed;
    let attachedBefore: '|' | '||' | undefined = pendingDandaBefore;
    let attachedAfter: '|' | '||' | undefined;

    const firstCh = tokCore.charCodeAt(0);
    if (firstCh === 124 || firstCh === 47 || firstCh === 0x0964 || firstCh === 0x0965) {
      if (LEAD_DOUBLE_DANDA_RE.test(tokCore)) {
        attachedBefore = '||';
        tokCore = tokCore.replace(LEAD_DOUBLE_DANDA_RE, '');
      } else if (LEAD_SINGLE_DANDA_RE.test(tokCore)) {
        attachedBefore = '|';
        tokCore = tokCore.replace(LEAD_SINGLE_DANDA_RE, '');
      }
    }

    if (tokCore.length > 0) {
      const lastCh = tokCore.charCodeAt(tokCore.length - 1);
      if (lastCh === 124 || lastCh === 47 || lastCh === 0x0964 || lastCh === 0x0965) {
        if (TRAIL_DOUBLE_DANDA_RE.test(tokCore)) {
          attachedAfter = '||';
          tokCore = tokCore.replace(TRAIL_DOUBLE_DANDA_RE, '');
        } else if (TRAIL_SINGLE_DANDA_RE.test(tokCore)) {
          attachedAfter = '|';
          tokCore = tokCore.replace(TRAIL_SINGLE_DANDA_RE, '');
        }
      }
    }
    const hasTrailingPause = tokCore.length > 0 && TRAIL_PAUSE_RE.test(tokCore);

    // Strip editorial digits/brackets/punctuation; strip word-internal avagraha so attached sandhi
    // like `śiro'rtiṃ` or `so'ham` syllabifies naturally (`śi-ror-tiṃ`, `so-ham`), while keeping `-` as subword hyphen.
    const cleanWordDisplay = tokCore.replace(STRIP_WORD_PUNCT_RE, '').trim();
    if (!cleanWordDisplay) {
      if (attachedAfter && rawSyllables.length > 0) {
        rawSyllables[rawSyllables.length - 1].dandaAfter = attachedAfter;
      }
      if (hasTrailingPause && rawSyllables.length > 0) {
        rawSyllables[rawSyllables.length - 1].pauseAfter = true;
      }
      continue;
    }

    pendingDandaBefore = undefined;
    const cleanWordLower = cleanWordDisplay.toLowerCase();
    const hadExplicitHyphen = HAS_HYPHEN_RE.test(cleanWordLower);
    const subParts = hadExplicitHyphen
      ? cleanWordLower.split(SUBWORD_SPLIT_RE).filter(Boolean)
      : [cleanWordLower];

    if (subParts.length === 0) continue;

    const currentWordIdx = wordCounter++;
    const wordStartSylIdx = rawSyllables.length;

    for (let sIdx = 0; sIdx < subParts.length; sIdx++) {
      let sub = subParts[sIdx];
      // Vowelless external yaṇ-sandhi clitic after elided vowel (e.g. `'py` from `api`, `'tv` from `tu`)
      if (!HAS_VOWEL_RE.test(sub)) {
        if (sub.endsWith('y') && sub.length > 1) {
          sub = sub.slice(0, -1) + 'i';
        } else if (sub.endsWith('v') && sub.length > 1) {
          sub = sub.slice(0, -1) + 'u';
        }
      }
      const subSyls = syllabifySingleSubword(
        sub,
        currentWordIdx,
        subwordCounter++,
        cleanWordLower,
        sIdx > 0 && hadExplicitHyphen
      );
      for (let k = 0; k < subSyls.length; k++) {
        rawSyllables.push(subSyls[k]);
      }
    }

    if (rawSyllables.length > wordStartSylIdx) {
      rawSyllables[wordStartSylIdx].isWordStart = true;
      rawSyllables[rawSyllables.length - 1].isWordEnd = true;
      if (attachedBefore) {
        rawSyllables[wordStartSylIdx].dandaBefore = attachedBefore;
      }
      if (attachedAfter) {
        rawSyllables[rawSyllables.length - 1].dandaAfter = attachedAfter;
      }
      if (hasTrailingPause) {
        rawSyllables[rawSyllables.length - 1].pauseAfter = true;
      }
    }
  }

  return rawSyllables;
}

// Per-syllable script caches (only ~2,000 unique Sanskrit syllables exist across the entire corpus!)
const SYL_SCRIPT_CACHE_MAX = 4096;
const sylDevaCache = new Map<string, string>();
const sylSiddhamCache = new Map<string, string>();
const sylIpaCache = new Map<string, string>();

function getCachedSylScript(
  cache: Map<string, string>,
  key: string,
  compute: (s: string) => string
): string {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const val = compute(key);
  if (cache.size >= SYL_SCRIPT_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, val);
  return val;
}

const PROSODY_LRU_MAX = 2048;
const PROSODY_LRU_REFRESH = 1536;
const PROSODY_LRU_MAX_KEY = 16384;
const prosodyFullCache = new Map<string, SyllableAnalysis[]>();
const prosodyLightCache = new Map<string, SyllableAnalysis[]>();

function prosodyLruGet(
  cache: Map<string, SyllableAnalysis[]>,
  key: string
): SyllableAnalysis[] | undefined {
  const hit = cache.get(key);
  if (hit !== undefined) {
    if (cache.size > PROSODY_LRU_REFRESH) {
      cache.delete(key);
      cache.set(key, hit);
    }
    return hit;
  }
  return undefined;
}

function prosodyLruSet(
  cache: Map<string, SyllableAnalysis[]>,
  key: string,
  val: SyllableAnalysis[]
): void {
  if (key.length > PROSODY_LRU_MAX_KEY) return;
  if (cache.size >= PROSODY_LRU_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, val);
}

function buildSyllableIast(syl: RawSyllable): string {
  const hasPostCodaAnunasika = syl.coda.length > 0 && syl.modifiers.includes('\u0310');
  let preCodaModsStr = '';
  if (syl.modifiers.length > 0) {
    if (hasPostCodaAnunasika) {
      for (let i = 0; i < syl.modifiers.length; i++) {
        if (syl.modifiers[i] !== '\u0310') preCodaModsStr += syl.modifiers[i];
      }
    } else {
      preCodaModsStr = syl.modifiers.length === 1 ? syl.modifiers[0] : syl.modifiers.join('');
    }
  }
  const onsetStr =
    syl.onset.length === 0 ? '' : syl.onset.length === 1 ? syl.onset[0] : syl.onset.join('');
  const codaStr =
    syl.coda.length === 0 ? '' : syl.coda.length === 1 ? syl.coda[0] : syl.coda.join('');
  return onsetStr + syl.vowel + preCodaModsStr + codaStr + (hasPostCodaAnunasika ? '\u0310' : '');
}

/**
 * Lightweight prosodic syllabifier used by `generateVerseChinesePhonetics` and streaming
 * syllable counters: computes exact syllable boundaries, phonological structure, and Guru/Laghu
 * weights while skipping per-syllable Devanāgarī, Siddhaṃ, IPA, and UI badge allocations.
 */
export function analyzeProsodyLight(rawIast: string): SyllableAnalysis[] {
  if (!rawIast) return [];
  const cached = prosodyLruGet(prosodyLightCache, rawIast);
  if (cached !== undefined) return cached;

  const rawSyllables = syllabifyVerseRaw(rawIast);
  const len = rawSyllables.length;
  const out = new Array<SyllableAnalysis>(len);

  for (let idx = 0; idx < len; idx++) {
    const syl = rawSyllables[idx];
    const nextSyl = idx + 1 < len ? rawSyllables[idx + 1] : undefined;
    const acrossPause = Boolean(syl.dandaAfter || syl.pauseAfter || nextSyl?.dandaBefore);
    const nextOnsetCount = !acrossPause && nextSyl ? nextSyl.onset.length : 0;
    const iastSyl = buildSyllableIast(syl);

    const isVowelless = !syl.vowel;
    const isLongVowel = !isVowelless && LONG_VOWELS.has(syl.vowel);
    const hasModifier = syl.modifiers.length > 0;
    const isResyllabifiedSingleCoda =
      syl.isWordEnd &&
      syl.coda.length === 1 &&
      !acrossPause &&
      Boolean(nextSyl && nextSyl.onset.length === 0 && nextSyl.vowel.length > 0);
    const hasCoda = syl.coda.length > 0 && !isResyllabifiedSingleCoda;
    const beforeConjunct = nextOnsetCount >= 2;

    let weight: ProsodicWeight = 'laghu';
    let matraCount: 0 | 1 | 2 = 1;
    if (isVowelless) {
      matraCount = 0;
    } else if (isLongVowel || hasModifier || hasCoda || beforeConjunct) {
      weight = 'guru';
      matraCount = 2;
    }

    out[idx] = {
      index: idx + 1,
      iast: iastSyl,
      devanagari: '',
      siddham: '',
      ipa: '',
      vowel: syl.vowel,
      weight,
      matraCount,
      weightReasonZh: '',
      features: EMPTY_FEATURES,
      formantHz: VOWEL_FORMANTS[syl.vowel] || DEFAULT_FORMANT,
      onset: syl.onset,
      modifiers: syl.modifiers,
      coda: syl.coda,
      wordIndex: syl.wordIndex,
      subwordIndex: syl.subwordIndex,
      wordIast: syl.wordIast,
      isWordStart: syl.isWordStart,
      isWordEnd: syl.isWordEnd,
      hyphenBefore: syl.hyphenBefore,
      dandaBefore: syl.dandaBefore,
      dandaAfter: syl.dandaAfter,
    };
  }

  prosodyLruSet(prosodyLightCache, rawIast, out);
  return out;
}

/**
 * Segment a Sanskrit IAST verse into syllables (Akṣaras) respecting word, compound,
 * and danda boundaries, and compute Śikṣā prosodic weights.
 */
export function analyzeSanskritProsody(rawIast: string): SyllableAnalysis[] {
  if (!rawIast) return [];
  const cached = prosodyLruGet(prosodyFullCache, rawIast);
  if (cached !== undefined) return cached;

  const rawSyllables = syllabifyVerseRaw(rawIast);
  const len = rawSyllables.length;
  const out = new Array<SyllableAnalysis>(len);

  for (let idx = 0; idx < len; idx++) {
    const syl = rawSyllables[idx];
    const nextSyl = idx + 1 < len ? rawSyllables[idx + 1] : undefined;
    // Positional Guru (saṃyogapūrva) applies within words and across continuous sandhi (unless separated by danda or punctuation pause)
    const acrossPause = Boolean(syl.dandaAfter || syl.pauseAfter || nextSyl?.dandaBefore);
    const nextOnsetCount = !acrossPause && nextSyl ? nextSyl.onset.length : 0;

    const iastSyl = buildSyllableIast(syl);

    // Restrict Pāṇini 8.4.58 Anusvāra IPA assimilation strictly to word-internal syllables
    // so standalone labial bījas (`oṃ`, `hūṃ`, `bhrūṃ`, `trūṃ`) never assimilate across spaces.
    const sameWordNext =
      !acrossPause && !syl.isWordEnd && Boolean(nextSyl && nextSyl.wordIndex === syl.wordIndex);
    const nextConsHint =
      sameWordNext && nextSyl && nextSyl.onset.length > 0 ? nextSyl.onset[0] : '';
    let ipaRaw: string;
    if (syl.modifiers.includes('ṃ') && syl.coda.length === 0 && nextConsHint) {
      const combinedIpa = getCachedSylScript(sylIpaCache, `${iastSyl}${nextConsHint}`, iastToIpaCleaned);
      const nextIpaLen = getCachedSylScript(sylIpaCache, nextConsHint, iastToIpaCleaned).length;
      ipaRaw = combinedIpa.slice(0, Math.max(1, combinedIpa.length - nextIpaLen));
    } else {
      ipaRaw = getCachedSylScript(sylIpaCache, iastSyl, iastToIpaCleaned);
    }

    const isVowelless = !syl.vowel;
    const isLongVowel = !isVowelless && LONG_VOWELS.has(syl.vowel);
    const hasModifier = syl.modifiers.length > 0;
    // In Pāṇinian Chandas (1.4.10–11), a short-vowel syllable ending in a single word-final
    // consonant immediately followed by a word-initial vowel (e.g. `punar api`, `tad eva`)
    // resyllabifies as CV-CV across sandhi and stays Laghu (light).
    const isResyllabifiedSingleCoda =
      syl.isWordEnd &&
      syl.coda.length === 1 &&
      !acrossPause &&
      Boolean(nextSyl && nextSyl.onset.length === 0 && nextSyl.vowel.length > 0);
    const hasCoda = syl.coda.length > 0 && !isResyllabifiedSingleCoda;
    const beforeConjunct = nextOnsetCount >= 2;

    let weight: ProsodicWeight = 'laghu';
    let matraCount: 0 | 1 | 2 = 1;
    let weightReasonZh = '短元音开音节 · 轻音 (Laghu, 1拍)';

    if (isVowelless) {
      weight = 'laghu';
      matraCount = 0;
      weightReasonZh = '纯辅音止韵 (Halanta · 无独立元音，0拍)';
    } else if (isLongVowel) {
      weight = 'guru';
      matraCount = 2;
      weightReasonZh = `含自然长元音 "${syl.vowel}" · 重音 (Dīrgha Guru, 2拍)`;
    } else if (hasModifier) {
      weight = 'guru';
      matraCount = 2;
      weightReasonZh = `含随韵/止韵 (${syl.modifiers.join('')}) · 重音 (Guru, 2拍)`;
    } else if (hasCoda) {
      weight = 'guru';
      matraCount = 2;
      weightReasonZh = `闭音节收尾 (-${syl.coda.join('')}) · 重音 (Guru, 2拍)`;
    } else if (beforeConjunct) {
      weight = 'guru';
      matraCount = 2;
      weightReasonZh = `后接双辅音丛 (${nextSyl!.onset.join('')}-) · 位置重音 (Saṃyogapūrva Guru, 2拍)`;
    }

    const features: PhoneticFeatureBadge[] = [];
    let hasRetroflex = syl.vowel === 'ṛ' || syl.vowel === 'ṝ';
    let hasAspirated = false;
    let hasBreathy = false;
    for (let k = 0; k < syl.onset.length; k++) {
      const c = syl.onset[k];
      if (!hasRetroflex && RETROFLEX_CONS_SET.has(c)) hasRetroflex = true;
      if (!hasAspirated && ASPIRATED_CONS_SET.has(c)) hasAspirated = true;
      if (!hasBreathy && BREATHY_CONS_SET.has(c)) hasBreathy = true;
    }
    for (let k = 0; k < syl.coda.length; k++) {
      const c = syl.coda[k];
      if (!hasRetroflex && RETROFLEX_CONS_SET.has(c)) hasRetroflex = true;
      if (!hasAspirated && ASPIRATED_CONS_SET.has(c)) hasAspirated = true;
      if (!hasBreathy && BREATHY_CONS_SET.has(c)) hasBreathy = true;
    }

    if (isLongVowel) {
      features.push({
        code: 'long-vowel',
        labelZh: '长元音 (引)',
        tipZh: `自然长元音 "${syl.vowel}"（Dīrgha，唐注「引」），需稳满延长两拍 (2 Mātrā)`,
      });
    }
    if (hasRetroflex) features.push(BADGE_RETROFLEX);
    if (hasAspirated) features.push(BADGE_ASPIRATED);
    if (hasBreathy) features.push(BADGE_BREATHY);
    if (syl.onset.length >= 2) {
      features.push({
        code: 'conjunct',
        labelZh: '二合/多合音',
        tipZh: `唐代注「二合」(${syl.onset.join('+')})：前辅音无元音过渡，紧接后辅音急速连读`,
      });
    }
    if (hasModifier) {
      if (syl.modifiers.includes('ṃ')) {
        features.push(BADGE_ANUSVARA);
      } else if (syl.modifiers.includes('m\u0310')) {
        features.push(BADGE_CANDRABINDU);
      }
      if (syl.modifiers.includes('ḥ')) {
        features.push(BADGE_VISARGA);
      }
    }

    out[idx] = {
      index: idx + 1,
      iast: iastSyl,
      devanagari: getCachedSylScript(sylDevaCache, iastSyl, iastToDevanagariCleaned),
      siddham: getCachedSylScript(sylSiddhamCache, iastSyl, iastToSiddhamCleaned),
      ipa: ipaRaw,
      vowel: syl.vowel,
      weight,
      matraCount,
      weightReasonZh,
      features,
      formantHz: VOWEL_FORMANTS[syl.vowel] || DEFAULT_FORMANT,
      onset: syl.onset,
      modifiers: syl.modifiers,
      coda: syl.coda,
      wordIndex: syl.wordIndex,
      subwordIndex: syl.subwordIndex,
      wordIast: syl.wordIast,
      isWordStart: syl.isWordStart,
      isWordEnd: syl.isWordEnd,
      hyphenBefore: syl.hyphenBefore,
      dandaBefore: syl.dandaBefore,
      dandaAfter: syl.dandaAfter,
    };
  }

  prosodyLruSet(prosodyFullCache, rawIast, out);
  return out;
}
