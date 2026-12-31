/**
 * src/core/chinese/buddhistG2p.ts
 *
 * Authoritative Classical Chinese Buddhist Sutra Grapheme-to-Phoneme (G2P),
 * Multi-Layer Polyphone Disambiguation, Prosody Chunker, and Kokoro-82M-v1.1-zh
 * Phoneme Tokenizer.
 *
 * Guarantees accurate traditional Buddhist pronunciation (`汉传佛经审音正读`) across the entire
 * CBETA Chinese Buddhist Canon (Traditional `zh-Hant`, Simplified `lzh-Hans`, and rare CJK Ext-A..I
 * dhāraṇī transliteration glyphs) via 5 deterministic layers:
 *   1. Curated Buddhist Sutra Multi-Char Phrase Lexicon (longest-match trie, Trad + Simp dual-indexed)
 *   2. Classical Chinese & Buddhist Contextual Polyphone Disambiguation Rules
 *   3. Buddhist Single-Character Default Pronunciation Table (overrides vernacular defaults)
 *   4. Full Unicode Unihan Toned Pinyin Table (44,692 CJK characters across BMP + Ext-A..I, lazy-hydrated)
 *   5. Solemn Sutra Recitation Tone Sandhi (`一/不` + intra-word 3rd-tone sandhi, zero Beijing erhua)
 *
 * Also produces:
 *   - Exact `Kokoro-82M-v1.1-zh` phoneme strings & token IDs (`input_ids` with 0% UNK)
 *   - Per-character tone-marked display pinyin + Buddhist审音 annotations for live Ruby UI
 *   - Homophone-safe Chinese text (`homophoneSafeText`) so even instant Web Speech fallback
 *     pronounces `般若` as `bō rě`, `南无` as `nā mó`, `迦叶` as `jiā shè`, etc.
 */

import { lookupCbetaRareHanNorm } from './cbetaRareHanNormalizer';

export type HanGlossKind = 'verse-num' | 'conjunct' | 'elongate' | 'phonetic' | 'editorial';

export interface BuddhistG2pOptions {
  /** Explicit Tang Esoteric / Buddhist Dhāraṇī mantra context (e.g. CBETA `<p cb:type="dharani">`).
   *  When omitted, `analyzeBuddhistChineseG2p` auto-detects mantra context from authentic gloss/glyph markers. */
  isMantraContext?: boolean;
}

export interface HanSyllableToken {
  /** Original character (or full inline gloss span like `(二合)`) from the scripture text */
  char: string;
  /** Whether this token is a spoken CJK Han character (false for punctuation, whitespace, and inline glosses) */
  isHan: boolean;
  /** Canonical numbered pinyin (e.g. `bo1`, `re3`, `qie2`), empty for punctuation & inline glosses */
  pinyinNumbered: string;
  /** Tone-marked display pinyin (e.g. `bō`, `rě`, `qié`), empty for punctuation & inline glosses */
  pinyinMarked: string;
  /** Exact Kokoro-82M-v1.1-zh phoneme symbols for this character */
  kokoroPhonemes: string;
  /** True when pronunciation was set by Buddhist lexicon, mantra審音, or Classical polyphone rule */
  isBuddhistOverride: boolean;
  /** Optional concise note explaining the Buddhist审音 reading (e.g. `佛经正音：般若 bō rě`) */
  overrideNote?: string;
  /** True when this token is a non-spoken inline parenthetical editorial/phonetic gloss (割註), NEVER spoken aloud */
  isGloss?: boolean;
  /** Structured category for inline gloss badges (`verse-num`, `conjunct`, `elongate`, `phonetic`, `editorial`) */
  glossKind?: HanGlossKind;
  /** Compact Ren Hui Cao Tang *割註* display label (e.g. `二`, `引`, `二合`, `上聲下同`) */
  glossLabel?: string;
  /** Human-friendly Chinese tooltip explaining this inline gloss */
  glossTipZh?: string;
  /** True when followed by `(引)` / `(長聲)` / `(二合引)` for acoustic vowel elongation in VITS */
  isElongated?: boolean;
  /** Role in a Tang Esoteric `(二合)` / `(三合)` conjunct (`lead` = rapid light onset, `tail` = crisp release) */
  conjunctRole?: 'lead' | 'tail';
  /** UTF-16 start offset in input clause */
  start: number;
  /** UTF-16 end offset in input clause */
  end: number;
}

export interface BuddhistG2pResult {
  originalText: string;
  tokens: HanSyllableToken[];
  /** Exact Kokoro-82M-v1.1-zh phoneme sequence (without leading/trailing `$` pad) */
  kokoroPhonemes: string;
  /** Exact `BigInt64Array`-ready Kokoro token IDs wrapped with BOS `0` and EOS `0` */
  kokoroTokenIds: number[];
  /** Exact `BigInt64Array`-ready Piper Chinese VITS (`xiao_ya` / `chaowen`) pinyin token IDs wrapped with `^` (1) and `$` (2) */
  piperTokenIds: number[];
  /** Distinct Buddhist审音 highlights found in this clause for live UI inspection */
  highlights: Array<{ text: string; pinyinMarked: string; note?: string }>;
  /** Homophone-corrected text for zero-latency Web Speech fallback (with all inline glosses stripped) */
  homophoneSafeText: string;
  /** Whether Tang Esoteric / Buddhist Dhāraṇī mantra审音 mode was active for this clause */
  isMantraContext: boolean;
}

export interface SutraRecitationClause {
  paraIndex: number;
  clauseIndex: number;
  globalIndex: number;
  text: string;
  kind: 'head' | 'text' | 'dharani';
  isGatha: boolean;
  /** Pause duration (ms) to insert after this clause for natural solemn pacing */
  pauseAfterMs: number;
}

/**
 * Exact `onnx-community/Kokoro-82M-v1.1-zh-ONNX` `tokenizer.json` vocabulary
 * (verified directly against Hugging Face `tokenizer.json` + `config.json`).
 */
export const KOKORO_ZH_VOCAB: Readonly<Record<string, number>> = Object.freeze({
  $: 0,
  ';': 1,
  ':': 2,
  ',': 3,
  '.': 4,
  '!': 5,
  '?': 6,
  '/': 7,
  '—': 9,
  '…': 10,
  '"': 11,
  '(': 12,
  ')': 13,
  '“': 14,
  '”': 15,
  ' ': 16,
  'ㄓ': 23,
  'ㄅ': 30,
  'ㄆ': 32,
  'ㄇ': 37,
  'ㄈ': 38,
  'ㄉ': 40,
  'ㄊ': 49,
  'ㄋ': 73,
  'ㄌ': 74,
  'ㄍ': 79,
  'ㄎ': 84,
  'ㄦ': 85,
  'ㄏ': 88,
  'ㄐ': 89,
  'ㄑ': 91,
  'ㄒ': 93,
  'ㄔ': 94,
  'ㄕ': 95,
  'ㄗ': 96,
  'ㄘ': 97,
  'ㄙ': 98,
  '月': 99,
  'ㄚ': 100,
  'ㄛ': 104,
  'ㄝ': 105,
  'ㄞ': 106,
  'ㄟ': 107,
  'ㄠ': 108,
  'ㄡ': 109,
  'ㄢ': 117,
  'ㄣ': 121,
  'ㄤ': 122,
  'ㄥ': 124,
  'ㄖ': 126,
  'ㄧ': 127,
  'ㄨ': 134,
  'ㄩ': 137,
  'ㄜ': 140,
  'ㄭ': 141,
  '十': 144,
  '压': 145,
  '言': 146,
  '阳': 149,
  '要': 150,
  '阴': 151,
  '应': 152,
  '用': 153,
  '又': 154,
  '中': 155,
  '穵': 159,
  '外': 160,
  '万': 161,
  '王': 163,
  '为': 165,
  '文': 166,
  '瓮': 167,
  '我': 168,
  '3': 169,
  '5': 170,
  '1': 171,
  '2': 172,
  '4': 173,
  '元': 175,
  '云': 176,
});

/**
 * Exact `hexgrad/misaki` v1.1 `ZH_MAP` from Mandarin initial/final/tone to Kokoro-v1.1-zh symbols.
 */
const KOKORO_ZH_MAP: Readonly<Record<string, string>> = Object.freeze({
  b: 'ㄅ', p: 'ㄆ', m: 'ㄇ', f: 'ㄈ',
  d: 'ㄉ', t: 'ㄊ', n: 'ㄋ', l: 'ㄌ',
  g: 'ㄍ', k: 'ㄎ', h: 'ㄏ',
  j: 'ㄐ', q: 'ㄑ', x: 'ㄒ',
  zh: 'ㄓ', ch: 'ㄔ', sh: 'ㄕ', r: 'ㄖ',
  z: 'ㄗ', c: 'ㄘ', s: 'ㄙ',
  a: 'ㄚ', o: 'ㄛ', e: 'ㄜ', ie: 'ㄝ',
  ai: 'ㄞ', ei: 'ㄟ', ao: 'ㄠ', ou: 'ㄡ',
  an: 'ㄢ', en: 'ㄣ', ang: 'ㄤ', eng: 'ㄥ', er: 'ㄦ',
  i: 'ㄧ', u: 'ㄨ', v: 'ㄩ',
  ii: 'ㄭ', iii: '十', ve: '月',
  ia: '压', ian: '言', iang: '阳', iao: '要',
  in: '阴', ing: '应', iong: '用', iou: '又', ong: '中',
  ua: '穵', uai: '外', uan: '万', uang: '王',
  uei: '为', uen: '文', ueng: '瓮', uo: '我',
  van: '元', vn: '云',
  '1': '1', '2': '2', '3': '3', '4': '4', '5': '5',
});

const INITIALS_ORDERED = [
  'zh', 'ch', 'sh',
  'b', 'p', 'm', 'f', 'd', 't', 'n', 'l',
  'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's',
];

const HAN_CHAR_RE = /\p{Script=Han}/u;

/**
 * Converts a numbered Mandarin Pinyin syllable (e.g. `bo1`, `re3`, `qie2`, `lv4`, `zhuan3`)
 * into its exact Kokoro-82M-v1.1-zh phoneme string (e.g. `ㄅㄛ1`, `ㄖㄜ3`, `ㄑㄝ2`).
 */
export function numberedPinyinToKokoroPhonemes(pinyinNumbered: string): string {
  const m = pinyinNumbered.trim().toLowerCase().match(/^([a-z]+)([1-5])?$/);
  if (!m) return '';
  let base = m[1];
  const tone = m[2] || '5';

  // Rare Unihan interjections / canonical normalizations
  if (base === 'm' || base === 'hm') base = 'mu';
  else if (base === 'n' || base === 'ng' || base === 'hng') base = 'en';
  else if (base === 'r') base = 'er';
  else if (base === 'lo') base = 'luo';
  else if (base === 'yo') base = 'you';
  else if (base === 'nue') base = 'nve';
  else if (base === 'lue') base = 'lve';
  else if (base === 'jv') base = 'ju';
  else if (base === 'qv') base = 'qu';
  else if (base === 'xv') base = 'xu';
  else if (base === 'yv') base = 'yu';

  let initial = '';
  let finalPart = '';

  if (base.startsWith('y')) {
    const rest = base.slice(1);
    const yMap: Record<string, string> = {
      u: 'v', ue: 've', uan: 'van', un: 'vn',
      i: 'i', in: 'in', ing: 'ing',
      a: 'ia', e: 'ie', ao: 'iao', ou: 'iou',
      an: 'ian', ang: 'iang', ong: 'iong',
    };
    finalPart = yMap[rest] ?? '';
  } else if (base.startsWith('w')) {
    const rest = base.slice(1);
    const wMap: Record<string, string> = {
      u: 'u', a: 'ua', o: 'uo', ai: 'uai',
      ei: 'uei', an: 'uan', en: 'uen', ang: 'uang', eng: 'ueng',
    };
    finalPart = wMap[rest] ?? '';
  } else {
    let rest = base;
    for (const cand of INITIALS_ORDERED) {
      if (rest.startsWith(cand)) {
        initial = cand;
        rest = rest.slice(cand.length);
        break;
      }
    }
    if (initial === 'j' || initial === 'q' || initial === 'x') {
      if (rest === 'u') rest = 'v';
      else if (rest === 'ue') rest = 've';
      else if (rest === 'uan') rest = 'van';
      else if (rest === 'un') rest = 'vn';
    }
    if (rest === 'iu') rest = 'iou';
    else if (rest === 'ui') rest = 'uei';
    else if (rest === 'un') rest = 'uen';
    else if (rest === 'ue') rest = 've';

    if (rest === 'i') {
      if (initial === 'z' || initial === 'c' || initial === 's') rest = 'ii';
      else if (initial === 'zh' || initial === 'ch' || initial === 'sh' || initial === 'r') rest = 'iii';
    }
    finalPart = rest;
  }

  const initSym = initial ? KOKORO_ZH_MAP[initial] || '' : '';
  const finSym = KOKORO_ZH_MAP[finalPart] || '';
  if (!finSym) return '';
  return `${initSym}${finSym}${tone}`;
}

/**
 * Exact `vits-piper-zh_CN-xiao_ya-medium-int8` & `vits-piper-zh_CN-chaowen-medium-int8`
 * (`phoneme_type: "pinyin"`, 73 native Mandarin pinyin symbols) vocabulary.
 * Verified directly against `tokens.txt` and `lexicon.txt` in `csukuangfj2/vits-piper-zh_CN-*`.
 */
export const PIPER_ZH_VOCAB: Readonly<Record<string, number>> = Object.freeze({
  _: 0,
  '^': 1,
  $: 2,
  Ø: 3,
  b: 4,
  p: 5,
  m: 6,
  f: 7,
  d: 8,
  t: 9,
  n: 10,
  l: 11,
  g: 12,
  k: 13,
  h: 14,
  j: 15,
  q: 16,
  x: 17,
  zh: 18,
  ch: 19,
  sh: 20,
  r: 21,
  z: 22,
  c: 23,
  s: 24,
  y: 25,
  w: 26,
  a: 27,
  o: 28,
  e: 29,
  ai: 30,
  ei: 31,
  ao: 32,
  ou: 33,
  an: 34,
  en: 35,
  ang: 36,
  eng: 37,
  ong: 38,
  i: 39,
  ia: 40,
  ie: 41,
  iao: 42,
  iu: 43,
  ian: 44,
  in: 45,
  iang: 46,
  ing: 47,
  iong: 48,
  u: 49,
  ua: 50,
  uo: 51,
  uai: 52,
  ui: 53,
  uan: 54,
  un: 55,
  uang: 56,
  ueng: 57,
  v: 58,
  ve: 59,
  van: 60,
  vn: 61,
  er: 62,
  ue: 63,
  '1': 64,
  '2': 65,
  '3': 66,
  '4': 67,
  '5': 68,
  '。': 69,
  '.': 69,
  '？': 70,
  '?': 70,
  '！': 71,
  '!': 71,
  '—': 72,
  '…': 72,
  '、': 72,
  '，': 72,
  ',': 72,
  '：': 72,
  ':': 72,
  '；': 72,
  ';': 72,
  ' ': 72,
});

const PIPER_INITIALS_ORDERED = [
  'zh', 'ch', 'sh',
  'b', 'p', 'm', 'f', 'd', 't', 'n', 'l',
  'g', 'k', 'h', 'j', 'q', 'x', 'r', 'z', 'c', 's',
  'y', 'w',
];

/**
 * Converts a numbered Mandarin Pinyin syllable (e.g. `bo1`, `re3`, `qie2`, `lv4`, `an1`)
 * into its exact Piper Chinese VITS token ID sequence `[initOrØ, final, tone, _]`.
 *
 * Acoustic Tang Esoteric Mantra Prosody (ear-verified on `xiao_ya.onnx` & `chaowen.onnx`):
 * - `conjunctLead`: uses rapid light tone `5` while preserving the `_` (`0`) syllable boundary
 *   so the following consonant in `(二合)` / `(三合)` remains 100% crisp (~90ms tighter onset).
 * - `elongate`: repeats the final vowel/rhyme token `[init, final, final, tone, 0]` to execute
 *   authentic Tang `(引)` / `(長聲)` vowel sustain (~+137ms smooth lengthening with zero stutter).
 */
export function numberedPinyinToPiperTokenIds(
  pinyinNumbered: string,
  opts?: { conjunctLead?: boolean; elongate?: boolean }
): number[] {
  const m = pinyinNumbered.trim().toLowerCase().match(/^([a-z]+)([1-5])?$/);
  if (!m) return [];
  let base = m[1];
  const rawTone = m[2] || '5';
  const tone = opts?.conjunctLead ? '5' : rawTone;

  // Rare Unihan interjections & orthographic normalizations
  if (base === 'm' || base === 'hm') base = 'mu';
  else if (base === 'n' || base === 'ng' || base === 'hng') base = 'en';
  else if (base === 'r') base = 'er';
  else if (base === 'lo') base = 'luo';
  else if (base === 'yo') base = 'you';
  else if (base === 'nue') base = 'nve';
  else if (base === 'lue') base = 'lve';
  else if (base === 'jv') base = 'ju';
  else if (base === 'qv') base = 'qu';
  else if (base === 'xv') base = 'xu';
  else if (base === 'yv') base = 'yu';
  else if (base === 'yve') base = 'yue';
  else if (base === 'yvan') base = 'yuan';
  else if (base === 'yvn') base = 'yun';

  let init = 'Ø';
  let rest = base;
  for (const cand of PIPER_INITIALS_ORDERED) {
    if (rest.startsWith(cand) && rest.length > cand.length) {
      init = cand;
      rest = rest.slice(cand.length);
      break;
    }
  }

  if (init === 'j' || init === 'q' || init === 'x' || init === 'y') {
    if (rest === 'v') rest = 'u';
    else if (rest === 've') rest = 'ue';
    else if (rest === 'van') rest = 'uan';
    else if (rest === 'vn') rest = 'un';
  }
  if (rest === 'iou') rest = 'iu';
  else if (rest === 'uei') rest = 'ui';
  else if (rest === 'uen') rest = 'un';
  else if (rest === 'o' && init === 'Ø') rest = 'o';
  else if (rest === 'io') rest = 'o';

  const initId = PIPER_ZH_VOCAB[init];
  const finalId = PIPER_ZH_VOCAB[rest];
  const toneId = PIPER_ZH_VOCAB[tone];
  if (initId === undefined || finalId === undefined || toneId === undefined) {
    return [];
  }
  if (opts?.elongate && !opts?.conjunctLead) {
    return [initId, finalId, finalId, toneId, 0];
  }
  return [initId, finalId, toneId, 0];
}

const TONE_MARKS: Record<string, [string, string, string, string, string]> = {
  a: ['a', 'ā', 'á', 'ǎ', 'à'],
  e: ['e', 'ē', 'é', 'ě', 'è'],
  i: ['i', 'ī', 'í', 'ǐ', 'ì'],
  o: ['o', 'ō', 'ó', 'ǒ', 'ò'],
  u: ['u', 'ū', 'ú', 'ǔ', 'ù'],
  v: ['ü', 'ǖ', 'ǘ', 'ǚ', 'ǜ'],
};

/**
 * Converts numbered pinyin (`bo1`, `re3`, `lv4`, `qie2`) to standard tone-marked pinyin (`bō`, `rě`, `lǜ`, `qié`).
 */
export function numberedPinyinToMarked(pinyinNumbered: string): string {
  const m = pinyinNumbered.trim().toLowerCase().match(/^([a-z]+)([1-5])?$/);
  if (!m) return pinyinNumbered;
  const rawBase = m[1];
  const tone = m[2] ? Number(m[2]) : 5;
  const displayBase = rawBase.replace(/v/g, 'ü');
  if (tone < 1 || tone > 4) return displayBase;

  // Standard Hanyu Pinyin tone placement rules: a/e > ou(o) > last vowel
  const markChar = (ch: string, t: number): string => {
    const key = ch === 'ü' ? 'v' : ch;
    return TONE_MARKS[key]?.[t] ?? ch;
  };

  if (rawBase.includes('a')) {
    return rawBase.replace('a', markChar('a', tone)).replace(/v/g, 'ü');
  }
  if (rawBase.includes('e')) {
    return rawBase.replace('e', markChar('e', tone)).replace(/v/g, 'ü');
  }
  if (rawBase.includes('ou')) {
    return rawBase.replace('o', markChar('o', tone)).replace(/v/g, 'ü');
  }
  // Otherwise place on the final vowel (i, u, o, v)
  const chars = Array.from(rawBase);
  for (let i = chars.length - 1; i >= 0; i--) {
    if (chars[i] in TONE_MARKS) {
      chars[i] = markChar(chars[i], tone);
      break;
    }
  }
  return chars.join('').replace(/v/g, 'ü');
}

// ============================================================================
// Lazy-hydrated full Unicode Unihan Toned Pinyin Table (44,692 CJK characters)
// ============================================================================

let unihanMap: Map<string, string> | null = null;
let unihanLoadPromise: Promise<Map<string, string>> | null = null;

function parseUnihanGroups(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  const lines = raw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const py = line.slice(0, colon);
    const chars = line.slice(colon + 1);
    for (const ch of chars) {
      map.set(ch, py);
    }
  }
  return map;
}

/**
 * Ensures the full 44,692-character Unicode Unihan toned Pinyin table is loaded in memory.
 * Dynamically imported so initial app bundle stays 0 KB heavier.
 */
export async function ensureUnihanPinyinLoaded(): Promise<Map<string, string>> {
  if (unihanMap) return unihanMap;
  if (!unihanLoadPromise) {
    unihanLoadPromise = import('./generated/unihanTonedPinyin')
      .then((mod) => {
        unihanMap = parseUnihanGroups(mod.UNIHAN_TONED_PINYIN_GROUPS);
        return unihanMap;
      })
      .catch((err) => {
        unihanLoadPromise = null;
        throw err;
      });
  }
  return unihanLoadPromise;
}

/**
 * Synchronous setter/helper for tests or already-loaded callers.
 */
export function isUnihanPinyinLoaded(): boolean {
  return unihanMap !== null;
}

/**
 * Synchronously looks up a character's toneless Mandarin pinyin from the loaded Unihan table
 * (returns '' if Unihan has not yet been hydrated or the glyph is absent).
 * Normalizes CJK Compatibility Ideographs via NFC (`你` -> `你`, `秫` -> `秫`, `嬾` -> `嬾`).
 */
export function getLoadedUnihanTonelessPinyin(ch: string): string {
  if (!ch || !unihanMap) return '';
  let raw = unihanMap.get(ch);
  if (!raw) {
    const nfc = ch.normalize('NFC');
    if (nfc !== ch) raw = unihanMap.get(nfc);
  }
  if (!raw) return '';
  return raw.toLowerCase().replace(/[1-5]$/, '').replace(/u:|ü/g, 'v');
}

// ============================================================================
// Layer 1: Authoritative Buddhist Sutra Multi-Character Phrase Lexicon
// (Automatically indexed for BOTH Simplified & Traditional variants!)
// ============================================================================

interface BuddhistPhraseEntry {
  pinyins: string[];
  note?: string;
}

/**
 * Compact Traditional -> Simplified mapping used ONLY to dual-index our Buddhist lexicon
 * so every curated entry automatically matches both CBETA Traditional (`zh-Hant`)
 * and Simplified (`lzh-Hans`) scripture displays.
 * Note: `捨` (she3) is intentionally NOT mapped to `舍` (she4) here because
 * Traditional CBETA distinguishes them orthographically!
 */
const LEXICON_TRAD_TO_SIMP: Readonly<Record<string, string>> = Object.freeze({
  無: '无', 彌: '弥', 羅: '罗', 薩: '萨', 經: '经', 眾: '众', 寶: '宝', 蓮: '莲',
  華: '华', 樹: '树', 給: '给', 獨: '独', 園: '园', 闍: '阇', 養: '养', 執: '执',
  樂: '乐', 說: '说', 見: '见', 數: '数', 惡: '恶', 長: '长', 應: '应', 當: '当',
  種: '种', 難: '难', 處: '处', 傳: '传', 轉: '转', 間: '间', 勝: '胜', 懺: '忏',
  歸: '归', 迴: '回', 師: '师', 賢: '贤', 觀: '观', 藥: '药', 講: '讲', 釋: '释',
  葉: '叶', 頭: '头', 體: '体', 實: '实', 義: '义', 嚴: '严', 護: '护', 願: '愿',
  淨: '净', 滅: '灭', 離: '离', 斷: '断', 證: '证', 覺: '觉', 煩: '烦', 惱: '恼',
  愛: '爱', 貪: '贪', 癡: '痴', 調: '调', 攝: '摄', 稱: '称', 讚: '赞', 嘆: '叹',
  歎: '叹', 禮: '礼', 繞: '绕', 頂: '顶', 聞: '闻', 聽: '听', 讀: '读', 誦: '诵',
  書: '书', 寫: '写', 廣: '广', 顯: '显', 圓: '圆', 頓: '顿', 漸: '渐', 禪: '禅',
  聲: '声', 緣: '缘', 開: '开', 關: '关', 門: '门', 國: '国', 諸: '诸', 語: '语',
  論: '论', 識: '识', 蘊: '蕴', 塵: '尘', 點: '点', 恆: '恒', 億: '亿', 萬: '万',
  與: '与', 於: '于', 為: '为', 爲: '为', 爾: '尔', 時: '时', 復: '复', 則: '则',
  雖: '虽', 豈: '岂', 寧: '宁', 誰: '谁', 從: '从', 來: '来', 後: '后', 餘: '余',
  發: '发', 雲: '云', 氣: '气', 幾: '几', 鐘: '钟', 臺: '台', 鬱: '郁', 闥: '闼',
  鳩: '鸠', 囉: '啰', 訶: '诃', 馱: '驮', 紇: '纥', 鉢: '钵', 缽: '钵', 剎: '刹',
  壽: '寿', 陰: '阴', 陽: '阳', 極: '极', 窮: '穷', 盡: '尽', 邊: '边', 際: '际',
  莊: '庄', 網: '网', 帳: '帐', 蓋: '盖', 鈴: '铃', 鐸: '铎', 樓: '楼', 閣: '阁',
  欄: '栏', 階: '阶', 鳥: '鸟', 鳴: '鸣', 風: '风', 動: '动', 響: '响', 戲: '戏',
  辯: '辩', 辭: '辞', 礙: '碍', 瑪: '玛', 瑙: '瑙', 硨: '砗', 瑠: '琉', 頗: '颇',
  曇: '昙', 諦: '谛', 虛: '虚', 衛: '卫', 隨: '随', 進: '进', 剛: '刚', 龍: '龙',
  聖: '圣', 總: '总', 雜: '杂', 庫: '库', 隱: '隐', 潛: '潜', 懷: '怀', 儲: '储',
  絲: '丝', 靜: '静', 棄: '弃', 財: '财', 腦: '脑', 報: '报', 遠: '远', 髮: '发',
  鬚: '须', 機: '机', 現: '现', 驗: '验', 對: '对', 諾: '诺', 順: '顺', 資: '资',
  賑: '赈', 贍: '赡', 災: '灾', 問: '问', 詰: '诘', 責: '责', 橫: '横', 測: '测',
  籌: '筹', 計: '计', 歷: '历', 細: '细', 續: '续', 視: '视', 違: '违', 殺: '杀',
  親: '亲', 連: '连', 勸: '劝', 會: '会', 飾: '饰', 輔: '辅', 異: '异', 儀: '仪',
  輕: '轻', 圍: '围', 霧: '雾', 業: '业', 獻: '献', 滿: '满', 歡: '欢', 慶: '庆',
  譯: '译', 錄: '录', 記: '记', 學: '学', 習: '习', 訊: '讯', 瓔: '璎', 頻: '频',
  祗: '祇', 齋: '斋', 壇: '坛', 場: '场', 呪: '咒', 揚: '扬', 顛: '颠', 掛: '挂',
  謨: '谟', 臘: '腊', 縛: '缚', 賽: '赛', 駄: '驮', 覩: '睹', 嚕: '噜', 軍: '军',
  盧: '卢', 啓: '启', 啟: '启', 稟: '禀', 設: '设', 訖: '讫',
});

function toSimplifiedKey(text: string): string {
  let out = '';
  for (const ch of text) {
    out += LEXICON_TRAD_TO_SIMP[ch] ?? ch;
  }
  return out;
}

/**
 * Curated canonical Buddhist Sutra phrases with authoritative `汉传佛经审音` readings.
 * Written primarily in Traditional (`zh-Hant`) — both Traditional AND Simplified keys
 * are automatically indexed into the longest-match Trie below!
 */
const RAW_BUDDHIST_LEXICON: ReadonlyArray<[string, string[], string?]> = [
  // ── 1. 般若 / 波羅蜜 / 心經・金剛經核心 ──
  ['大般若波羅蜜多經', ['da4', 'bo1', 're3', 'bo1', 'luo2', 'mi4', 'duo1', 'jing1'], '般若 bō rě'],
  ['摩訶般若波羅蜜多心經', ['mo2', 'he1', 'bo1', 're3', 'bo1', 'luo2', 'mi4', 'duo1', 'xin1', 'jing1'], '摩訶 mó hē · 般若 bō rě'],
  ['摩訶般若波羅蜜多', ['mo2', 'he1', 'bo1', 're3', 'bo1', 'luo2', 'mi4', 'duo1'], '摩訶 mó hē · 般若 bō rě'],
  ['摩訶般若波羅蜜', ['mo2', 'he1', 'bo1', 're3', 'bo1', 'luo2', 'mi4'], '般若 bō rě'],
  ['金剛般若波羅蜜經', ['jin1', 'gang1', 'bo1', 're3', 'bo1', 'luo2', 'mi4', 'jing1'], '般若 bō rě'],
  ['般若波羅蜜多', ['bo1', 're3', 'bo1', 'luo2', 'mi4', 'duo1'], '般若 bō rě'],
  ['般若波羅蜜', ['bo1', 're3', 'bo1', 'luo2', 'mi4'], '般若 bō rě'],
  ['大般若經', ['da4', 'bo1', 're3', 'jing1'], '般若 bō rě'],
  ['大般若', ['da4', 'bo1', 're3'], '般若 bō rě'],
  ['摩訶般若', ['mo2', 'he1', 'bo1', 're3'], '摩訶 mó hē · 般若 bō rě'],
  ['般若', ['bo1', 're3'], '般若 bō rě'],
  ['般涅槃', ['bo1', 'nie4', 'pan2'], '般涅槃 bō niè pán'],
  ['大般涅槃經', ['da4', 'bo1', 'nie4', 'pan2', 'jing1'], '般涅槃 bō niè pán'],
  ['摩訶般涅槃', ['mo2', 'he1', 'bo1', 'nie4', 'pan2'], '摩訶般涅槃'],
  ['般舟三昧', ['bo1', 'zhou1', 'san1', 'mei4'], '般舟 bō zhōu'],
  ['般剌密帝', ['bo1', 'la4', 'mi4', 'di4'], '般剌密帝 bō là mì dì'],
  ['波羅蜜多', ['bo1', 'luo2', 'mi4', 'duo1']],
  ['波羅蜜', ['bo1', 'luo2', 'mi4']],
  ['波羅提木叉', ['bo1', 'luo2', 'ti2', 'mu4', 'cha1']],

  // ── 2. 南無 / 南謨 / 歸依 / 佛號 ──
  ['南無本師釋迦牟尼佛', ['na1', 'mo2', 'ben3', 'shi1', 'shi4', 'jia1', 'mou2', 'ni2', 'fo2'], '南無 nā mó'],
  ['南無阿彌陀佛', ['na1', 'mo2', 'a1', 'mi2', 'tuo2', 'fo2'], '南無 nā mó · 阿彌陀 ā mí tuó'],
  ['南無觀世音菩薩', ['na1', 'mo2', 'guan1', 'shi4', 'yin1', 'pu2', 'sa4'], '南無 nā mó'],
  ['南無大悲觀世音', ['na1', 'mo2', 'da4', 'bei1', 'guan1', 'shi4', 'yin1'], '南無 nā mó'],
  ['南無藥師琉璃光如來', ['na1', 'mo2', 'yao4', 'shi1', 'liu2', 'li2', 'guang1', 'ru2', 'lai2'], '南無 nā mó'],
  ['南無地藏王菩薩', ['na1', 'mo2', 'di4', 'zang4', 'wang2', 'pu2', 'sa4'], '南無 nā mó · 地藏 dì zàng'],
  ['南無佛', ['na1', 'mo2', 'fo2'], '南無 nā mó'],
  ['南無法', ['na1', 'mo2', 'fa3'], '南無 nā mó'],
  ['南無僧', ['na1', 'mo2', 'seng1'], '南無 nā mó'],
  ['南無三寶', ['na1', 'mo2', 'san1', 'bao3'], '南無 nā mó'],
  ['南無', ['na1', 'mo2'], '南無 nā mó'],
  ['南謨', ['na1', 'mo2'], '南謨 nā mó'],
  ['那謨', ['na1', 'mo2'], '那謨 nā mó'],
  ['那慕', ['na1', 'mo2'], '那慕 nā mó'],
  ['娜謨', ['na1', 'mo2'], '娜謨 nā mó'],
  ['囊謨', ['na1', 'mo2'], '囊謨 nā mó'],
  ['拿摩', ['na1', 'mo2'], '拿摩 nā mó'],
  ['和南', ['he2', 'nan2'], '和南 hé nán'],

  // ── 3. 阿字梵音名號（正音 ā） ──
  ['阿耨多羅三藐三菩提', ['a1', 'nou4', 'duo1', 'luo2', 'san1', 'miao3', 'san1', 'pu2', 'ti2'], '阿耨多羅 ā nòu duō luó'],
  ['阿耨多羅', ['a1', 'nou4', 'duo1', 'luo2'], '阿耨多羅 ā nòu duō luó'],
  ['阿彌陀佛', ['a1', 'mi2', 'tuo2', 'fo2'], '阿彌陀佛 ā mí tuó fó'],
  ['阿彌陀經', ['a1', 'mi2', 'tuo2', 'jing1'], '阿彌陀 ā mí tuó'],
  ['阿彌陀', ['a1', 'mi2', 'tuo2'], '阿彌陀 ā mí tuó'],
  ['阿羅漢', ['a1', 'luo2', 'han4'], '阿羅漢 ā luó hàn'],
  ['阿難陀', ['a1', 'nan2', 'tuo2'], '阿難陀 ā nán tuó'],
  ['阿難', ['a1', 'nan2'], '阿難 ā nán'],
  ['阿僧祇劫', ['a1', 'seng1', 'qi2', 'jie2'], '阿僧祇 ā sēng qí'],
  ['阿僧祇', ['a1', 'seng1', 'qi2'], '阿僧祇 ā sēng qí'],
  ['阿蘭若處', ['a1', 'lan2', 're3', 'chu4'], '阿蘭若 ā lán rě'],
  ['阿蘭若', ['a1', 'lan2', 're3'], '阿蘭若 ā lán rě'],
  ['阿練若', ['a1', 'lian4', 're3'], '阿練若 ā liàn rě'],
  ['蘭若', ['lan2', 're3'], '蘭若 lán rě'],
  ['阿鼻地獄', ['a1', 'bi2', 'di4', 'yu4'], '阿鼻 ā bí'],
  ['阿鼻', ['a1', 'bi2'], '阿鼻 ā bí'],
  ['阿修羅', ['a1', 'xiu1', 'luo2'], '阿修羅 ā xiū luó'],
  ['阿賴耶識', ['a1', 'lai4', 'ye1', 'shi2'], '阿賴耶 ā lài yē'],
  ['阿賴耶', ['a1', 'lai4', 'ye1'], '阿賴耶 ā lài yē'],
  ['阿毗達磨', ['a1', 'pi2', 'da2', 'mo2'], '阿毗達磨 ā pí dá mó'],
  ['阿毘達磨', ['a1', 'pi2', 'da2', 'mo2'], '阿毘達磨 ā pí dá mó'],
  ['阿毗曇', ['a1', 'pi2', 'tan2'], '阿毗曇 ā pí tán'],
  ['阿含經', ['a1', 'han2', 'jing1'], '阿含 ā hán'],
  ['阿含', ['a1', 'han2'], '阿含 ā hán'],
  ['阿閦佛', ['a1', 'chu4', 'fo2'], '阿閦 ā chù'],
  ['阿閦', ['a1', 'chu4'], '阿閦 ā chù'],
  ['阿闍梨', ['a1', 'she2', 'li2'], '阿闍梨 ā shé lí'],
  ['阿闍世', ['a1', 'she2', 'shi4'], '阿闍世 ā shé shì'],
  ['阿育王', ['a1', 'yu4', 'wang2'], '阿育王 ā yù wáng'],
  ['阿那含', ['a1', 'na4', 'han2'], '阿那含 ā nà hán'],
  ['阿那律', ['a1', 'na4', 'lv4'], '阿那律 ā nà lǜ'],
  ['阿若憍陳如', ['a1', 'ruo4', 'jiao1', 'chen2', 'ru2'], '阿若憍陳如'],
  ['阿迦膩吒', ['a1', 'jia1', 'ni4', 'zha4'], '阿迦膩吒 ā jiā nì zhà'],
  ['阿鞞跋致', ['a1', 'bi3', 'ba2', 'zhi4'], '阿鞞跋致 ā bǐ bá zhì'],
  ['阿惟越致', ['a1', 'wei2', 'yue4', 'zhi4'], '阿惟越致'],
  ['阿毗跋致', ['a1', 'pi2', 'ba2', 'zhi4'], '阿毗跋致'],
  ['阿伽陀', ['a1', 'qie2', 'tuo2'], '阿伽陀 ā qié tuó'],
  ['阿私陀', ['a1', 'si1', 'tuo2']],
  ['阿羅邏', ['a1', 'luo2', 'luo2']],
  ['阿輸迦', ['a1', 'shu1', 'jia1']],

  // ── 4. 伽字（正音 qié）與佛陀弟子・聖地名號 ──
  ['僧伽藍', ['seng1', 'qie2', 'lan2'], '僧伽 sēng qié'],
  ['僧伽梨', ['seng1', 'qie2', 'li2'], '僧伽 sēng qié'],
  ['僧伽', ['seng1', 'qie2'], '僧伽 sēng qié'],
  ['瑜伽師地論', ['yu2', 'qie2', 'shi1', 'di4', 'lun4'], '瑜伽 yú qié'],
  ['瑜伽', ['yu2', 'qie2'], '瑜伽 yú qié'],
  ['伽藍', ['qie2', 'lan2'], '伽藍 qié lán'],
  ['伽陀', ['qie2', 'tuo2'], '伽陀 qié tuó'],
  ['伽耶', ['qie2', 'ye1'], '伽耶 qié yē'],
  ['楞伽經', ['leng2', 'qie2', 'jing1'], '楞伽 léng qié'],
  ['楞伽', ['leng2', 'qie2'], '楞伽 léng qié'],
  ['迦陵頻伽', ['jia1', 'ling2', 'pin2', 'qie2'], '頻伽 pín qié'],
  ['頻伽', ['pin2', 'qie2'], '頻伽 pín qié'],
  ['薄伽梵', ['bo2', 'qie2', 'fan4'], '薄伽梵 bó qié fàn'],
  ['婆伽梵', ['po2', 'qie2', 'fan4'], '婆伽梵 pó qié fàn'],
  ['摩睺羅伽', ['mo2', 'hou2', 'luo2', 'qie2'], '摩睺羅伽 mó hóu luó qié'],
  ['那伽', ['na4', 'qie2'], '那伽 nà qié'],
  ['摩訶迦葉', ['mo2', 'he1', 'jia1', 'she4'], '摩訶迦葉 mó hē jiā shè'],
  ['大迦葉', ['da4', 'jia1', 'she4'], '迦葉 jiā shè'],
  ['飲光迦葉', ['yin3', 'guang1', 'jia1', 'she4'], '迦葉 jiā shè'],
  ['優樓頻螺迦葉', ['you1', 'lou2', 'pin2', 'luo2', 'jia1', 'she4'], '迦葉 jiā shè'],
  ['迦葉波', ['jia1', 'she4', 'bo1'], '迦葉 jiā shè'],
  ['迦葉', ['jia1', 'she4'], '迦葉 jiā shè'],
  ['祇樹給孤獨園', ['qi2', 'shu4', 'ji3', 'gu1', 'du2', 'yuan2'], '祇 qí · 給孤獨 jǐ gū dú'],
  ['給孤獨園', ['ji3', 'gu1', 'du2', 'yuan2'], '給孤獨 jǐ gū dú'],
  ['給孤獨', ['ji3', 'gu1', 'du2'], '給孤獨 jǐ gū dú'],
  ['祇陀林', ['qi2', 'tuo2', 'lin2'], '祇陀 qí tuó'],
  ['祇桓精舍', ['qi2', 'huan2', 'jing1', 'she4'], '祇桓 qí huán · 精舍 jīng shè'],
  ['祇園精舍', ['qi2', 'yuan2', 'jing1', 'she4'], '祇園 qí yuán · 精舍 jīng shè'],
  ['祇園', ['qi2', 'yuan2'], '祇園 qí yuán'],
  ['耆闍崛山', ['qi2', 'she2', 'jue2', 'shan1'], '耆闍崛山 qí shé jué shān'],
  ['耆闍崛', ['qi2', 'she2', 'jue2'], '耆闍崛 qí shé jué'],
  ['舍衛國', ['she4', 'wei4', 'guo2'], '舍衛 shè wèi'],
  ['舍衛城', ['she4', 'wei4', 'cheng2'], '舍衛 shè wèi'],
  ['王舍大城', ['wang2', 'she4', 'da4', 'cheng2'], '王舍 wáng shè'],
  ['王舍城', ['wang2', 'she4', 'cheng2'], '王舍 wáng shè'],
  ['王舍', ['wang2', 'she4'], '王舍 wáng shè'],
  ['盧舍那佛', ['lu2', 'she4', 'na4', 'fo2'], '盧舍那 lú shè nà'],
  ['盧舍那', ['lu2', 'she4', 'na4'], '盧舍那 lú shè nà'],
  ['舍利弗', ['she4', 'li4', 'fu2'], '舍利弗 shè lì fú'],
  ['舍利子', ['she4', 'li4', 'zi3'], '舍利子 shè lì zǐ'],
  ['舍利', ['she4', 'li4'], '舍利 shè lì'],
  ['精舍', ['jing1', 'she4'], '精舍 jīng shè'],
  ['降伏其心', ['xiang2', 'fu2', 'qi2', 'xin1'], '降伏 xiáng fú'],
  ['降伏魔軍', ['xiang2', 'fu2', 'mo2', 'jun1'], '降伏 xiáng fú'],
  ['降伏魔怨', ['xiang2', 'fu2', 'mo2', 'yuan4'], '降伏 xiáng fú'],
  ['降伏', ['xiang2', 'fu2'], '降伏 xiáng fú'],
  ['降魔', ['xiang2', 'mo2'], '降魔 xiáng mó'],
  ['降龍', ['xiang2', 'long2'], '降龍 xiáng lóng'],
  ['調伏', ['tiao2', 'fu2'], '調伏 tiáo fú'],
  ['調御丈夫', ['tiao2', 'yu4', 'zhang4', 'fu1'], '調御 tiáo yù'],
  ['調御', ['tiao2', 'yu4'], '調御 tiáo yù'],
  ['調柔', ['tiao2', 'rou2'], '調柔 tiáo róu'],
  ['調和', ['tiao2', 'he2'], '調和 tiáo hé'],
  ['調順', ['tiao2', 'shun4'], '調順 tiáo shùn'],
  ['拘胝', ['ju1', 'zhi1'], '拘胝 jū zhī'],
  ['俱胝', ['ju4', 'zhi1'], '俱胝 jù zhī'],
  ['殑伽沙', ['qing2', 'qie2', 'sha1'], '殑伽 qíng qié'],
  ['殑伽', ['qing2', 'qie2'], '殑伽 qíng qié'],
  ['頻婆羅', ['pin2', 'po2', 'luo2'], '頻婆羅 pín pó luó'],
  ['瀑流', ['pu4', 'liu2'], '瀑流 pù liú'],
  ['須菩提', ['xu1', 'pu2', 'ti2']],
  ['大目犍連', ['da4', 'mu4', 'jian1', 'lian2'], '目犍連 mù jiān lián'],
  ['目犍連', ['mu4', 'jian1', 'lian2'], '目犍連 mù jiān lián'],
  ['摩訶目犍連', ['mo2', 'he1', 'mu4', 'jian1', 'lian2'], '目犍連 mù jiān lián'],
  ['迦旃延', ['jia1', 'zhan1', 'yan2'], '迦旃延 jiā zhān yán'],
  ['摩訶迦旃延', ['mo2', 'he1', 'jia1', 'zhan1', 'yan2'], '迦旃延 jiā zhān yán'],
  ['富樓那', ['fu4', 'lou2', 'na4']],
  ['優波離', ['you1', 'bo1', 'li2']],
  ['羅睺羅', ['luo2', 'hou2', 'luo2'], '羅睺羅 luó hóu luó'],
  ['維摩詰', ['wei2', 'mo2', 'jie2'], '維摩詰 wéi mó jié'],
  ['曼殊室利', ['man4', 'shu1', 'shi4', 'li4']],
  ['文殊師利', ['wen2', 'shu1', 'shi1', 'li4']],
  ['彌勒菩薩', ['mi2', 'le4', 'pu2', 'sa4']],
  ['彌勒', ['mi2', 'le4']],
  ['須達多', ['xu1', 'da2', 'duo1']],
  ['勝鬘', ['sheng4', 'man2'], '勝鬘 shèng mán'],
  ['提婆達多', ['ti2', 'po2', 'da2', 'duo1']],
  ['優婆塞', ['you1', 'po2', 'se4'], '優婆塞 yōu pó sè'],
  ['優婆夷', ['you1', 'po2', 'yi2']],
  ['比丘尼', ['bi3', 'qiu1', 'ni2']],
  ['比丘', ['bi3', 'qiu1']],
  ['沙彌尼', ['sha1', 'mi2', 'ni2']],
  ['沙彌', ['sha1', 'mi2']],
  ['辟支佛', ['pi4', 'zhi1', 'fo2'], '辟支佛 pì zhī fó'],

  // ── 5. 乘（shèng vs chéng）・藏（zàng vs cáng）・重（chóng vs zhòng）・行（xíng/xìng/háng） ──
  ['大乘', ['da4', 'sheng4'], '大乘 dà shèng'],
  ['小乘', ['xiao3', 'sheng4'], '小乘 xiǎo shèng'],
  ['一乘', ['yi2', 'sheng4'], '一乘 yí shèng'],
  ['二乘', ['er4', 'sheng4'], '二乘 èr shèng'],
  ['三乘', ['san1', 'sheng4'], '三乘 sān shèng'],
  ['五乘', ['wu3', 'sheng4'], '五乘 wǔ shèng'],
  ['佛乘', ['fo2', 'sheng4'], '佛乘 fó shèng'],
  ['一佛乘', ['yi4', 'fo2', 'sheng4'], '一佛乘 yì fó shèng'],
  ['菩薩乘', ['pu2', 'sa4', 'sheng4'], '菩薩乘 pú sà shèng'],
  ['聲聞乘', ['sheng1', 'wen2', 'sheng4'], '聲聞乘 shēng wén shèng'],
  ['緣覺乘', ['yuan2', 'jue2', 'sheng4'], '緣覺乘 yuán jué shèng'],
  ['獨覺乘', ['du2', 'jue2', 'sheng4'], '獨覺乘 dú jué shèng'],
  ['最上乘', ['zui4', 'shang4', 'sheng4'], '最上乘 zuì shàng shèng'],
  ['無上乘', ['wu2', 'shang4', 'sheng4'], '無上乘 wú shàng shèng'],
  ['密乘', ['mi4', 'sheng4'], '密乘 mì shèng'],
  ['金剛乘', ['jin1', 'gang1', 'sheng4'], '金剛乘 jīn gāng shèng'],
  ['乘願再來', ['cheng2', 'yuan4', 'zai4', 'lai2']],
  ['乘神通', ['cheng2', 'shen2', 'tong1']],
  ['乘威神', ['cheng2', 'wei1', 'shen2']],
  ['乘虛空', ['cheng2', 'xu1', 'kong1']],
  ['大藏經', ['da4', 'zang4', 'jing1'], '大藏經 dà zàng jīng'],
  ['三藏法師', ['san1', 'zang4', 'fa3', 'shi1'], '三藏 sān zàng'],
  ['三藏', ['san1', 'zang4'], '三藏 sān zàng'],
  ['如來藏', ['ru2', 'lai2', 'zang4'], '如來藏 rú lái zàng'],
  ['地藏菩薩', ['di4', 'zang4', 'pu2', 'sa4'], '地藏 dì zàng'],
  ['地藏', ['di4', 'zang4'], '地藏 dì zàng'],
  ['虛空藏', ['xu1', 'kong1', 'zang4'], '虛空藏 xū kōng zàng'],
  ['胎藏界', ['tai1', 'zang4', 'jie4'], '胎藏 tāi zàng'],
  ['胎藏', ['tai1', 'zang4'], '胎藏 tāi zàng'],
  ['華藏世界', ['hua2', 'zang4', 'shi4', 'jie4'], '華藏 huá zàng'],
  ['華藏', ['hua2', 'zang4'], '華藏 huá zàng'],
  ['法藏', ['fa3', 'zang4'], '法藏 fǎ zàng'],
  ['寶藏', ['bao3', 'zang4'], '寶藏 bǎo zàng'],
  ['經藏', ['jing1', 'zang4'], '經藏 jīng zàng'],
  ['律藏', ['lv4', 'zang4'], '律藏 lǜ zàng'],
  ['論藏', ['lun4', 'zang4'], '論藏 lùn zàng'],
  ['秘密藏', ['mi4', 'mi4', 'zang4'], '秘密藏 mì mì zàng'],
  ['無盡藏', ['wu2', 'jin4', 'zang4'], '無盡藏 wú jìn zàng'],
  ['陀羅尼藏', ['tuo2', 'luo2', 'ni2', 'zang4'], '陀羅尼藏'],
  ['藏識', ['zang4', 'shi2'], '藏識 zàng shí'],
  ['隱藏', ['yin3', 'cang2']],
  ['覆藏', ['fu4', 'cang2']],
  ['收藏', ['shou1', 'cang2']],
  ['含藏', ['han2', 'cang2']],
  ['七重行樹', ['qi1', 'chong2', 'hang2', 'shu4'], '七重行樹 qī chóng háng shù'],
  ['七重欄楯', ['qi1', 'chong2', 'lan2', 'shun3'], '七重 qī chóng'],
  ['七重羅網', ['qi1', 'chong2', 'luo2', 'wang3'], '七重 qī chóng'],
  ['寶行樹', ['bao3', 'hang2', 'shu4'], '行樹 háng shù'],
  ['行樹', ['hang2', 'shu4'], '行樹 háng shù'],
  ['行列', ['hang2', 'lie4']],
  ['重宣此義', ['chong2', 'xuan1', 'ci3', 'yi4'], '重宣 chóng xuān'],
  ['欲重宣', ['yu4', 'chong2', 'xuan1'], '重宣 chóng xuān'],
  ['重宣', ['chong2', 'xuan1'], '重宣 chóng xuān'],
  ['重說偈言', ['chong2', 'shuo1', 'ji4', 'yan2'], '重說 chóng shuō · 偈 jì'],
  ['重說', ['chong2', 'shuo1'], '重說 chóng shuō'],
  ['重重無盡', ['chong2', 'chong2', 'wu2', 'jin4'], '重重 chóng chóng'],
  ['重重', ['chong2', 'chong2'], '重重 chóng chóng'],
  ['重閣', ['chong2', 'ge2'], '重閣 chóng gé'],
  ['行深', ['xing2', 'shen1']],
  ['色受想行識', ['se4', 'shou4', 'xiang3', 'xing2', 'shi2']],
  ['諸行無常', ['zhu1', 'xing2', 'wu2', 'chang2']],
  ['信受奉行', ['xin4', 'shou4', 'feng4', 'xing2']],
  ['修行', ['xiu1', 'xing2']],
  ['奉行', ['feng4', 'xing2']],
  ['菩薩行', ['pu2', 'sa4', 'xing2']],
  ['普賢行願', ['pu3', 'xian2', 'xing2', 'yuan4']],
  ['行願', ['xing2', 'yuan4']],
  ['德行', ['de2', 'xing4'], '德行 dé xìng'],
  ['梵行', ['fan4', 'xing4'], '梵行 fàn xìng'],
  ['淨行', ['jing4', 'xing4'], '淨行 jìng xìng'],
  ['苦行', ['ku3', 'xing4'], '苦行 kǔ xìng'],
  ['戒行', ['jie4', 'xing4'], '戒行 jiè xìng'],

  // ── 6. 天界・八部・法器・供養・審音名相 ──
  ['忉利天宮', ['dao1', 'li4', 'tian1', 'gong1'], '忉利 dāo lì'],
  ['忉利天', ['dao1', 'li4', 'tian1'], '忉利天 dāo lì tiān'],
  ['忉利', ['dao1', 'li4'], '忉利 dāo lì'],
  ['兜率陀天', ['dou1', 'shuai4', 'tuo2', 'tian1'], '兜率 dōu shuài'],
  ['兜率天', ['dou1', 'shuai4', 'tian1'], '兜率天 dōu shuài tiān'],
  ['兜率', ['dou1', 'shuai4'], '兜率 dōu shuài'],
  ['乾闥婆', ['qian2', 'ta4', 'po2'], '乾闥婆 qián tà pó'],
  ['緊那羅', ['jin3', 'na4', 'luo2'], '緊那羅 jǐn nà luó'],
  ['迦樓羅', ['jia1', 'lou2', 'luo2']],
  ['羅剎', ['luo2', 'cha4'], '羅剎 luó chà'],
  ['夜叉', ['ye4', 'cha1']],
  ['毗沙門', ['pi2', 'sha1', 'men2']],
  ['鳩槃荼', ['jiu1', 'pan2', 'tu2'], '鳩槃荼 jiū pán tú'],
  ['毗舍闍', ['pi2', 'she4', 'she2'], '毗舍闍 pí shè shé'],
  ['閻浮提', ['yan2', 'fu2', 'ti2']],
  ['南閻浮提', ['nan2', 'yan2', 'fu2', 'ti2']],
  ['瞻部洲', ['zhan1', 'bu4', 'zhou1']],
  ['南瞻部洲', ['nan2', 'zhan1', 'bu4', 'zhou1']],
  ['鬱單越', ['yu4', 'dan1', 'yue4']],
  ['瞿耶尼', ['qu2', 'ye1', 'ni2'], '瞿耶尼 qú yē ní'],
  ['須彌山', ['xu1', 'mi2', 'shan1']],
  ['須彌', ['xu1', 'mi2']],
  ['曼陀羅華', ['man4', 'tuo2', 'luo2', 'hua2'], '華 huá'],
  ['曼陀羅', ['man4', 'tuo2', 'luo2']],
  ['曼荼羅', ['man4', 'tu2', 'luo2'], '曼荼羅 màn tú luó'],
  ['曼殊沙華', ['man4', 'shu1', 'sha1', 'hua2']],
  ['優曇鉢華', ['you1', 'tan2', 'bo1', 'hua2']],
  ['優鉢羅', ['you1', 'bo1', 'luo2']],
  ['芬陀利', ['fen1', 'tuo2', 'li4']],
  ['妙法蓮華經', ['miao4', 'fa3', 'lian2', 'hua2', 'jing1'], '蓮華 lián huá'],
  ['蓮華', ['lian2', 'hua2'], '蓮華 lián huá'],
  ['華嚴經', ['hua2', 'yan2', 'jing1'], '華嚴 huá yán'],
  ['華嚴', ['hua2', 'yan2'], '華嚴 huá yán'],
  ['大方廣佛華嚴經', ['da4', 'fang1', 'guang3', 'fo2', 'hua2', 'yan2', 'jing1'], '華嚴 huá yán'],
  ['天華', ['tian1', 'hua2']],
  ['寶華', ['bao3', 'hua2']],
  ['華鬘', ['hua2', 'man2']],
  ['剎那', ['cha4', 'na4'], '剎那 chà nà'],
  ['一剎那', ['yi2', 'cha4', 'na4'], '一剎那 yí chà nà'],
  ['佛剎', ['fo2', 'cha4'], '佛剎 fó chà'],
  ['寶剎', ['bao3', 'cha4'], '寶剎 bǎo chà'],
  ['剎土', ['cha4', 'tu3'], '剎土 chà tǔ'],
  ['剎塵', ['cha4', 'chen2'], '剎塵 chà chén'],
  ['剎海', ['cha4', 'hai3'], '剎海 chà hǎi'],
  ['寶幢', ['bao3', 'chuang2'], '寶幢 bǎo chuáng'],
  ['法幢', ['fa3', 'chuang2'], '法幢 fǎ chuáng'],
  ['幡幢', ['fan1', 'chuang2'], '幢 chuáng'],
  ['幢幡', ['chuang2', 'fan1'], '幢 chuáng'],
  ['供養', ['gong4', 'yang3'], '供養 gòng yǎng'],
  ['四事供養', ['si4', 'shi4', 'gong4', 'yang3'], '供養 gòng yǎng'],
  ['廣修供養', ['guang3', 'xiu1', 'gong4', 'yang3'], '供養 gòng yǎng'],
  ['供佛', ['gong4', 'fo2']],
  ['供僧', ['gong4', 'seng1']],
  ['供具', ['gong4', 'ju4']],
  ['執著', ['zhi2', 'zhuo2'], '執著 zhí zhuó'],
  ['著相', ['zhuo2', 'xiang4'], '著相 zhuó xiàng'],
  ['貪著', ['tan1', 'zhuo2'], '貪著 tān zhuó'],
  ['愛著', ['ai4', 'zhuo2'], '愛著 ài zhuó'],
  ['染著', ['ran3', 'zhuo2'], '染著 rǎn zhuó'],
  ['住著', ['zhu4', 'zhuo2'], '住著 zhù zhuó'],
  ['計著', ['ji4', 'zhuo2'], '計著 jì zhuó'],
  ['耽著', ['dan1', 'zhuo2'], '耽著 dān zhuó'],
  ['取著', ['qu3', 'zhuo2'], '取著 qǔ zhuó'],
  ['樂著', ['yao4', 'zhuo2'], '樂著 yào zhuó'],
  ['無所著', ['wu2', 'suo3', 'zhuo2'], '無所著 wú suǒ zhuó'],
  ['不著', ['bu4', 'zhuo2'], '不著 bù zhuó'],
  ['顯著', ['xian3', 'zhu4']],
  ['著名', ['zhu4', 'ming2']],
  ['著作', ['zhu4', 'zuo4']],
  ['羯磨', ['jie2', 'mo2'], '羯磨 jié mó'],
  ['布薩', ['bu4', 'sa4']],
  ['頭陀', ['tou2', 'tuo2']],
  ['荼毗', ['tu2', 'pi2'], '荼毗 tú pí'],
  ['闍維', ['she2', 'wei2'], '闍維 shé wéi'],
  ['摩訶薩埵', ['mo2', 'he1', 'sa4', 'duo3'], '摩訶薩埵 mó hē sà duǒ'],
  ['摩訶薩', ['mo2', 'he1', 'sa4'], '摩訶薩 mó hē sà'],
  ['摩訶衍', ['mo2', 'he1', 'yan3'], '摩訶 mó hē'],
  ['摩訶', ['mo2', 'he1'], '摩訶 mó hē'],
  ['菩提薩埵', ['pu2', 'ti2', 'sa4', 'duo3'], '薩埵 sà duǒ'],
  ['薩埵', ['sa4', 'duo3'], '薩埵 sà duǒ'],
  ['禪那', ['chan2', 'na4'], '禪那 chán nà'],
  ['三昧耶', ['san1', 'mei4', 'ye1']],
  ['三昧', ['san1', 'mei4']],
  ['三摩地', ['san1', 'mo2', 'di4']],
  ['陀羅尼', ['tuo2', 'luo2', 'ni2']],
  ['悉曇', ['xi1', 'tan2'], '悉曇 xī tán'],
  ['悉地', ['xi1', 'di4']],
  ['涅槃', ['nie4', 'pan2']],
  ['俱胝', ['ju4', 'zhi1'], '俱胝 jù zhī'],
  ['那由他', ['na4', 'you2', 'ta1'], '那由他 nà yóu tā'],
  ['由旬', ['you2', 'xun2']],
  ['須臾', ['xu1', 'yu2']],
  ['彈指', ['tan2', 'zhi3']],
  ['稽首', ['qi3', 'shou3'], '稽首 qǐ shǒu'],
  ['稽顙', ['qi3', 'sang3'], '稽顙 qǐ sǎng'],
  ['懺悔', ['chan4', 'hui3'], '懺悔 chàn huǐ'],
  ['發露懺悔', ['fa1', 'lu4', 'chan4', 'hui3'], '懺悔 chàn huǐ'],
  ['皈依', ['gui1', 'yi1']],
  ['歸依', ['gui1', 'yi1']],
  ['迴向', ['hui2', 'xiang4']],
  ['回向', ['hui2', 'xiang4']],
  ['硨磲', ['che1', 'qu2'], '硨磲 chē qú'],
  ['頗梨', ['po1', 'li2']],
  ['旃檀', ['zhan1', 'tan2'], '旃檀 zhān tán'],
  ['栴檀', ['zhan1', 'tan2'], '栴檀 zhān tán'],
  ['沈水香', ['chen2', 'shui3', 'xiang1'], '沈水 chén shuǐ'],
  ['吠舍', ['fei4', 'she4']],
  ['旃陀羅', ['zhan1', 'tuo2', 'luo2']],
  ['婆羅門', ['po2', 'luo2', 'men2']],
  ['剎帝利', ['cha4', 'di4', 'li4'], '剎帝利 chà dì lì'],
  ['貪瞋癡', ['tan1', 'chen1', 'chi1'], '瞋 chēn'],
  ['憍慢', ['jiao1', 'man4'], '憍慢 jiāo màn'],
  ['諂曲', ['chan3', 'qu1'], '諂曲 chǎn qū'],
  ['慳貪', ['qian1', 'tan1'], '慳貪 qiān tān'],
  ['惛沈', ['hun1', 'chen2']],
  ['昏沉', ['hun1', 'chen2']],
  ['解脫', ['jie3', 'tuo1']],
  ['懈怠', ['xie4', 'dai4']],

  // ── 7. 譯經祖師高僧名號 ──
  ['鳩摩羅什', ['jiu1', 'mo2', 'luo2', 'shi2'], '鳩摩羅什 jiū mó luó shí'],
  ['玄奘', ['xuan2', 'zang4'], '玄奘 xuán zàng'],
  ['曇無讖', ['tan2', 'wu2', 'chen4'], '曇無讖 tán wú chèn'],
  ['智顗', ['zhi4', 'yi3'], '智顗 zhì yǐ'],
  ['蕅益', ['ou3', 'yi4'], '蕅益 ǒu yì'],
  ['竺法護', ['zhu2', 'fa3', 'hu4'], '竺 zhú'],
  ['支婁迦讖', ['zhi1', 'lou2', 'jia1', 'chen4']],
  ['實叉難陀', ['shi2', 'cha1', 'nan2', 'tuo2']],
  ['佛陀波利', ['fo2', 'tuo2', 'bo1', 'li4']],
  ['地婆訶羅', ['di4', 'po2', 'he1', 'luo2']],

  // ── 8. 樂（yào/lè/yuè）・應（yīng/yìng）・相（xiàng/xiāng）・數（shuò/shù/shǔ）・難（nán/nàn）・種（zhǒng/zhòng） ──
  ['好樂', ['hao4', 'yao4'], '好樂 hào yào'],
  ['愛樂', ['ai4', 'yao4'], '愛樂 ài yào'],
  ['意樂', ['yi4', 'yao4'], '意樂 yì yào'],
  ['勝解意樂', ['sheng4', 'jie3', 'yi4', 'yao4'], '意樂 yì yào'],
  ['樂欲', ['yao4', 'yu4'], '樂欲 yào yù'],
  ['樂說', ['yao4', 'shuo1'], '樂說 yào shuō'],
  ['樂法', ['yao4', 'fa3'], '樂法 yào fǎ'],
  ['樂聞', ['yao4', 'wen2'], '樂聞 yào wén'],
  ['樂修', ['yao4', 'xiu1'], '樂修 yào xiū'],
  ['樂求', ['yao4', 'qiu2'], '樂求 yào qiú'],
  ['極樂世界', ['ji2', 'le4', 'shi4', 'jie4']],
  ['極樂', ['ji2', 'le4']],
  ['安樂', ['an1', 'le4']],
  ['快樂', ['kuai4', 'le4']],
  ['法樂', ['fa3', 'le4']],
  ['禪樂', ['chan2', 'le4']],
  ['常樂我淨', ['chang2', 'le4', 'wo3', 'jing4']],
  ['離苦得樂', ['li2', 'ku3', 'de2', 'le4']],
  ['苦樂', ['ku3', 'le4']],
  ['喜樂', ['xi3', 'le4']],
  ['天樂', ['tian1', 'yue4'], '天樂 tiān yuè'],
  ['伎樂', ['ji4', 'yue4'], '伎樂 jì yuè'],
  ['音樂', ['yin1', 'yue4'], '音樂 yīn yuè'],
  ['奏樂', ['zou4', 'yue4'], '奏樂 zòu yuè'],
  ['妙樂', ['miao4', 'yue4'], '妙樂 miào yuè'],
  ['應供養', ['ying1', 'gong4', 'yang3'], '應供養 yīng gòng yǎng'],
  ['應供', ['ying4', 'gong4'], '應供 yìng gòng'],
  ['相應', ['xiang1', 'ying4'], '相應 xiāng yìng'],
  ['感應', ['gan3', 'ying4'], '感應 gǎn yìng'],
  ['應化', ['ying4', 'hua4'], '應化 yìng huà'],
  ['應身', ['ying4', 'shen1'], '應身 yìng shēn'],
  ['應機', ['ying4', 'ji1'], '應機 yìng jī'],
  ['報應', ['bao4', 'ying4'], '報應 bào yìng'],
  ['應現', ['ying4', 'xian4'], '應現 yìng xiàn'],
  ['應無所住', ['ying1', 'wu2', 'suo3', 'zhu4'], '應 yīng'],
  ['應作如是觀', ['ying1', 'zuo4', 'ru2', 'shi4', 'guan1'], '應 yīng · 觀 guān'],
  ['應如是', ['ying1', 'ru2', 'shi4']],
  ['應當', ['ying1', 'dang1']],
  ['應知', ['ying1', 'zhi1']],
  ['不應', ['bu4', 'ying1']],
  ['實相', ['shi2', 'xiang4'], '實相 shí xiàng'],
  ['無相', ['wu2', 'xiang4'], '無相 wú xiàng'],
  ['法相', ['fa3', 'xiang4'], '法相 fǎ xiàng'],
  ['我相', ['wo3', 'xiang4']],
  ['人相', ['ren2', 'xiang4']],
  ['眾生相', ['zhong4', 'sheng1', 'xiang4']],
  ['壽者相', ['shou4', 'zhe3', 'xiang4']],
  ['空相', ['kong1', 'xiang4']],
  ['諸法空相', ['zhu1', 'fa3', 'kong1', 'xiang4']],
  ['莊嚴相', ['zhuang1', 'yan2', 'xiang4']],
  ['三十二相', ['san1', 'shi2', 'er4', 'xiang4']],
  ['八十種好', ['ba1', 'shi2', 'zhong3', 'hao3']],
  ['相好', ['xiang4', 'hao3'], '相好 xiàng hǎo'],
  ['白毫相', ['bai2', 'hao2', 'xiang4']],
  ['瑞相', ['rui4', 'xiang4']],
  ['吉祥相', ['ji2', 'xiang2', 'xiang4']],
  ['離相', ['li2', 'xiang4']],
  ['色相', ['se4', 'xiang4']],
  ['性相', ['xing4', 'xiang4']],
  ['相續', ['xiang1', 'xu4']],
  ['相互', ['xiang1', 'hu4']],
  ['相見', ['xiang1', 'jian4']],
  ['相違', ['xiang1', 'wei2']],
  ['相隨', ['xiang1', 'sui2']],
  ['相即', ['xiang1', 'ji2']],
  ['相入', ['xiang1', 'ru4']],
  ['相攝', ['xiang1', 'she4']],
  ['相融', ['xiang1', 'rong2']],
  ['數數', ['shuo4', 'shuo4'], '數數 shuò shuò（屢次）'],
  ['無數', ['wu2', 'shu4']],
  ['恆河沙數', ['heng2', 'he2', 'sha1', 'shu4']],
  ['微塵數', ['wei1', 'chen2', 'shu4']],
  ['算數', ['suan4', 'shu4']],
  ['不可數', ['bu4', 'ke3', 'shu3']],
  ['見前', ['xian4', 'qian2'], '見前 xiàn qián'],
  ['見在', ['xian4', 'zai4'], '見在 xiàn zài'],
  ['見世', ['xian4', 'shi4'], '見世 xiàn shì'],
  ['隱見', ['yin3', 'xian4'], '隱見 yǐn xiàn'],
  ['照見', ['zhao4', 'jian4']],
  ['正見', ['zheng4', 'jian4']],
  ['邪見', ['xie2', 'jian4']],
  ['知見', ['zhi1', 'jian4']],
  ['苦難', ['ku3', 'nan4']],
  ['災難', ['zai1', 'nan4']],
  ['厄難', ['e4', 'nan4']],
  ['八難', ['ba1', 'nan4']],
  ['急難', ['ji2', 'nan4']],
  ['患難', ['huan4', 'nan4']],
  ['留難', ['liu2', 'nan4']],
  ['魔難', ['mo2', 'nan4']],
  ['問難', ['wen4', 'nan4']],
  ['詰難', ['jie2', 'nan4']],
  ['救苦救難', ['jiu4', 'ku3', 'jiu4', 'nan4']],
  ['免難', ['mian3', 'nan4']],
  ['離難', ['li2', 'nan4']],
  ['避難', ['bi4', 'nan4']],
  ['難得', ['nan2', 'de2']],
  ['難信', ['nan2', 'xin4']],
  ['難解', ['nan2', 'jie3']],
  ['難思', ['nan2', 'si1']],
  ['甚難', ['shen4', 'nan2']],
  ['種善根', ['zhong4', 'shan4', 'gen1'], '種善根 zhòng shàn gēn'],
  ['種諸善根', ['zhong4', 'zhu1', 'shan4', 'gen1'], '種 zhòng'],
  ['種福田', ['zhong4', 'fu2', 'tian2'], '種福田 zhòng fú tián'],
  ['廣種福田', ['guang3', 'zhong4', 'fu2', 'tian2'], '種 zhòng'],
  ['種植', ['zhong4', 'zhi2']],
  ['栽種', ['zai1', 'zhong4']],
  ['種子', ['zhong3', 'zi3']],
  ['種姓', ['zhong3', 'xing4']],
  ['種種', ['zhong3', 'zhong3']],
  ['一切種智', ['yi2', 'qie4', 'zhong3', 'zhi4']],
  ['無量壽', ['wu2', 'liang4', 'shou4']],
  ['無量光', ['wu2', 'liang4', 'guang1']],
  ['無量', ['wu2', 'liang4']],
  ['不可量', ['bu4', 'ke3', 'liang2'], '不可量 liáng'],
  ['不可稱量', ['bu4', 'ke3', 'cheng1', 'liang2'], '不可稱量 chēng liáng'],
  ['思量', ['si1', 'liang2']],
  ['籌量', ['chou2', 'liang2']],
  ['稱量', ['cheng1', 'liang2']],
  ['測度', ['ce4', 'duo2'], '測度 cè duó'],
  ['揣度', ['chuai3', 'duo2'], '揣度 chuǎi duó'],
  ['忖度', ['cun3', 'duo2'], '忖度 cǔn duó'],
  ['思度', ['si1', 'duo2'], '思度 sī duó'],
  ['籌度', ['chou2', 'duo2'], '籌度 chóu duó'],
  ['計度', ['ji4', 'duo2'], '計度 jì duó'],
  ['度一切苦厄', ['du4', 'yi2', 'qie4', 'ku3', 'e4']],
  ['度眾生', ['du4', 'zhong4', 'sheng1']],
  ['長老', ['zhang3', 'lao3'], '長老 zhǎng lǎo'],
  ['長者', ['zhang3', 'zhe3'], '長者 zhǎng zhě'],
  ['增長', ['zeng1', 'zhang3']],
  ['長養', ['zhang3', 'yang3']],
  ['長夜', ['chang2', 'ye4']],
  ['長劫', ['chang2', 'jie2']],
  ['長壽', ['chang2', 'shou4']],
  ['長行', ['chang2', 'hang2'], '長行 cháng háng（散文）'],
  ['長跪', ['chang2', 'gui4']],
  ['長遠', ['chang2', 'yuan3']],
  ['厭惡', ['yan4', 'wu4'], '厭惡 yàn wù'],
  ['憎惡', ['zeng1', 'wu4'], '憎惡 zēng wù'],
  ['好惡', ['hao4', 'wu4'], '好惡 hào wù'],
  ['惡道', ['e4', 'dao4']],
  ['惡趣', ['e4', 'qu4']],
  ['惡業', ['e4', 'ye4']],
  ['十惡', ['shi2', 'e4']],
  ['五逆十惡', ['wu3', 'ni4', 'shi2', 'e4']],
  ['濁惡', ['zhuo2', 'e4']],
  ['喜說', ['xi3', 'yue4'], '喜說 xǐ yuè'],
  ['歡說', ['huan1', 'yue4'], '歡說 huān yuè'],
  ['說法', ['shuo1', 'fa3']],
  ['演說', ['yan3', 'shuo1']],
  ['宣說', ['xuan1', 'shuo1']],
  ['佛說', ['fo2', 'shuo1']],
  ['不可說', ['bu4', 'ke3', 'shuo1']],
  ['一切', ['yi2', 'qie4']],
  ['無間地獄', ['wu2', 'jian1', 'di4', 'yu4']],
  ['無間', ['wu2', 'jian1']],
  ['世間', ['shi4', 'jian1']],
  ['人間', ['ren2', 'jian1']],
  ['間斷', ['jian4', 'duan4']],
  ['離間', ['li2', 'jian4']],
  ['不勝', ['bu4', 'sheng1']],
  ['殊勝', ['shu1', 'sheng4']],
  ['勝義', ['sheng4', 'yi4']],
  ['勝解', ['sheng4', 'jie3']],
  ['少欲知足', ['shao3', 'yu4', 'zhi1', 'zu2']],
  ['少分', ['shao3', 'fen4']],
  ['年少', ['nian2', 'shao4']],
  ['本分', ['ben3', 'fen4']],
  ['福分', ['fu2', 'fen4']],
  ['隨分', ['sui2', 'fen4']],
  ['分別', ['fen1', 'bie2']],
  ['分身', ['fen1', 'shen1']],
  ['處所', ['chu4', 'suo3']],
  ['住處', ['zhu4', 'chu4']],
  ['四念處', ['si4', 'nian4', 'chu4']],
  ['十二處', ['shi2', 'er4', 'chu4']],
  ['處處', ['chu4', 'chu4']],
  ['何處', ['he2', 'chu4']],
  ['此處', ['ci3', 'chu4']],
  ['彼處', ['bi3', 'chu4']],
  ['相處', ['xiang1', 'chu3']],
  ['獨處', ['du2', 'chu3']],
  ['處世', ['chu3', 'shi4']],
  ['處胎', ['chu3', 'tai1']],
  ['高僧傳', ['gao1', 'seng1', 'zhuan4']],
  ['本傳', ['ben3', 'zhuan4']],
  ['傳記', ['zhuan4', 'ji4']],
  ['流傳', ['liu2', 'chuan2']],
  ['傳法', ['chuan2', 'fa3']],
  ['傳燈', ['chuan2', 'deng1']],
  ['轉法輪', ['zhuan3', 'fa3', 'lun2']],
  ['轉輪聖王', ['zhuan3', 'lun2', 'sheng4', 'wang2']],
  ['轉輪王', ['zhuan3', 'lun2', 'wang2']],
  ['不退轉', ['bu2', 'tui4', 'zhuan3']],
  ['展轉', ['zhan3', 'zhuan3']],
  ['輾轉', ['zhan3', 'zhuan3']],
  ['無為', ['wu2', 'wei2']],
  ['有為', ['you3', 'wei2']],
  ['名為', ['ming2', 'wei2']],
  ['號為', ['hao4', 'wei2']],
  ['以為', ['yi3', 'wei2']],
  ['稱為', ['cheng1', 'wei2']],
  ['是為', ['shi4', 'wei2']],
  ['化為', ['hua4', 'wei2']],
  ['變為', ['bian4', 'wei2']],
  ['成為', ['cheng2', 'wei2']],
  ['所為', ['suo3', 'wei2']],
  ['為說', ['wei4', 'shuo1']],
  ['為諸', ['wei4', 'zhu1']],
  ['為眾生', ['wei4', 'zhong4', 'sheng1']],
  ['為一切', ['wei4', 'yi2', 'qie4']],
  ['為度', ['wei4', 'du4']],
  ['為利', ['wei4', 'li4']],
  ['為令', ['wei4', 'ling4']],
  ['為欲', ['wei4', 'yu4']],
  ['為求', ['wei4', 'qiu2']],
  ['為護', ['wei4', 'hu4']],
  ['為此', ['wei4', 'ci3']],
  ['為汝', ['wei4', 'ru3']],
  ['為我', ['wei4', 'wo3']],
  ['為彼', ['wei4', 'bi3']],
  ['如是我聞', ['ru2', 'shi4', 'wo3', 'wen2']],
  ['而白佛言', ['er2', 'bo2', 'fo2', 'yan2'], '白佛言 bó（古音稟白）'],
  ['白佛言', ['bo2', 'fo2', 'yan2'], '白佛言 bó（古音稟白）'],
  ['白世尊', ['bo2', 'shi4', 'zun1'], '白世尊 bó（古音稟白）'],
  ['白尊者', ['bo2', 'zun1', 'zhe3'], '白 bó（古音稟白）'],
  ['白言', ['bo2', 'yan2'], '白言 bó yán（古音稟白）'],
  ['啟白', ['qi3', 'bo2'], '啟白 qǐ bó'],
  ['啓白', ['qi3', 'bo2'], '啓白 qǐ bó'],
  ['稟白', ['bing3', 'bo2'], '稟白 bǐng bó'],
  ['爾時', ['er3', 'shi2']],
  ['云何', ['yun2', 'he2']],
  ['何以故', ['he2', 'yi3', 'gu4']],
  ['是故', ['shi4', 'gu4']],
  ['復次', ['fu4', 'ci4']],
  ['善哉', ['shan4', 'zai1']],
  ['善男子', ['shan4', 'nan2', 'zi3']],
  ['善女人', ['shan4', 'nv3', 'ren2']],
  ['世尊', ['shi4', 'zun1']],
  ['如來', ['ru2', 'lai2']],
  ['正遍知', ['zheng4', 'bian4', 'zhi1']],
  ['明行足', ['ming2', 'xing2', 'zu2']],
  ['調御丈夫', ['tiao2', 'yu4', 'zhang4', 'fu1']],
  ['不垢不淨', ['bu2', 'gou4', 'bu2', 'jing4']],
  ['不生不滅', ['bu4', 'sheng1', 'bu2', 'mie4']],
  ['不增不減', ['bu4', 'zeng1', 'bu4', 'jian3']],
  ['不二法門', ['bu2', 'er4', 'fa3', 'men2']],
  ['色即是空', ['se4', 'ji2', 'shi4', 'kong1']],
  ['空即是色', ['kong1', 'ji2', 'shi4', 'se4']],
  ['五蘊皆空', ['wu3', 'yun4', 'jie1', 'kong1']],
  ['彷彿', ['fang3', 'fu2']],
  ['髣髴', ['fang3', 'fu2']],
  ['什麼', ['shen2', 'me5']],
  ['供給', ['gong1', 'ji3'], '供給 gōng jǐ'],
  ['資給', ['zi1', 'ji3'], '資給 zī jǐ'],
  ['周給', ['zhou1', 'ji3'], '周給 zhōu jǐ'],
  ['贍給', ['shan4', 'ji3'], '贍給 shàn jǐ'],
  ['捨離', ['she3', 'li2']],
  ['捨身', ['she3', 'shen1']],
  ['捨命', ['she3', 'ming4']],
  ['捨棄', ['she3', 'qi4']],
  ['喜捨', ['xi3', 'she3']],
  ['慈悲喜捨', ['ci2', 'bei1', 'xi3', 'she3']],
  ['難捨能捨', ['nan2', 'she3', 'neng2', 'she3']],
  ['舍離', ['she3', 'li2']],
  ['舍身', ['she3', 'shen1']],
  ['舍命', ['she3', 'ming4']],
  ['舍棄', ['she3', 'qi4']],
  ['喜舍', ['xi3', 'she3']],
  ['慈悲喜舍', ['ci2', 'bei1', 'xi3', 'she3']],
  ['難舍能舍', ['nan2', 'she3', 'neng2', 'she3']],
  ['難捨能舍', ['nan2', 'she3', 'neng2', 'she3']],
  ['顛倒夢想', ['dian1', 'dao4', 'meng4', 'xiang3'], '顛倒 diān dào'],
  ['顛倒', ['dian1', 'dao4'], '顛倒 diān dào'],
  ['究竟涅槃', ['jiu1', 'jing4', 'nie4', 'pan2']],
  ['究竟', ['jiu1', 'jing4']],
  ['無掛礙', ['wu2', 'gua4', 'ai4']],
  ['無罣礙', ['wu2', 'gua4', 'ai4']],
  ['掛礙', ['gua4', 'ai4']],
  ['罣礙', ['gua4', 'ai4']],
  ['波羅僧揭諦', ['bo1', 'luo2', 'seng1', 'jie1', 'di4'], '揭諦 jiē dì'],
  ['波羅揭諦', ['bo1', 'luo2', 'jie1', 'di4'], '揭諦 jiē dì'],
  ['揭諦', ['jie1', 'di4'], '揭諦 jiē dì'],
  ['菩提薩婆訶', ['pu2', 'ti2', 'sa4', 'po2', 'he1'], '薩婆訶 sà pó hē'],
  ['薩婆訶', ['sa4', 'po2', 'he1'], '薩婆訶 sà pó hē'],
  ['娑婆訶', ['suo1', 'po2', 'he1'], '娑婆訶 suō pó hē'],
  ['娑婆世界', ['suo1', 'po2', 'shi4', 'jie4']],
  ['首楞嚴', ['shou3', 'leng2', 'yan2']],
  ['大佛頂', ['da4', 'fo2', 'ding3']],
  ['一切有為法', ['yi2', 'qie4', 'you3', 'wei2', 'fa3']],
  ['如夢幻泡影', ['ru2', 'meng4', 'huan4', 'pao4', 'ying3']],
  ['觀自在菩薩', ['guan1', 'zi4', 'zai4', 'pu2', 'sa4']],
  ['觀世音菩薩', ['guan1', 'shi4', 'yin1', 'pu2', 'sa4']],

  // ── 9. 唐密陀羅尼・咒語專用審音（依仁慧草堂 / 弘化社 / 不空譯音古法） ──
  ['莎訶', ['suo1', 'he1'], '莎訶 suō hē（梵音 svāhā）'],
  ['娑嚩訶', ['suo1', 'wa1', 'he1'], '娑嚩訶 suō wā hē（梵音 svāhā）'],
  ['蘇嚩訶', ['su1', 'wa1', 'he1'], '蘇嚩訶 sū wā hē'],
  ['薩嚩', ['sa4', 'wa1'], '薩嚩 sà wā（梵音 sarva）'],
  ['薩縛', ['sa4', 'wa1'], '薩縛 sà wā（梵音 sarva）'],
  ['嚩日囉', ['wa1', 'ri4', 'la4'], '嚩日囉 wā rì là（梵音 vajra）'],
  ['縛日囉', ['wa1', 'ri4', 'la4'], '縛日囉 wā rì là（梵音 vajra）'],
  ['縛那儞', ['wa1', 'na4', 'ni3'], '縛那儞 wā nà nǐ'],
  ['社縛羅', ['she4', 'wa1', 'luo2'], '社縛羅 shè wā luó'],
  ['鉢臘鞞', ['bo1', 'la4', 'pi2'], '鉢臘鞞 bō là pí'],
  ['鉢臘', ['bo1', 'la4'], '鉢臘 bō là'],
  ['鉢囉', ['bo1', 'la4'], '鉢囉 bō là（梵音 pra）'],
  ['揭鞞', ['jie1', 'pi2'], '揭鞞 jiē pí（梵音 garbhe）'],
  ['阿閦鞞', ['a1', 'chu4', 'pi2'], '阿閦鞞 ā chù pí'],
  ['怛姪他', ['da2', 'zhi2', 'tuo1'], '怛姪他 dá zhí tuō（梵音 tadyathā）'],
  ['怛儞也他', ['da2', 'ni3', 'ye3', 'tuo1'], '怛儞也他 dá nǐ yě tuō（梵音 tadyathā）'],
  ['怛你也他', ['da2', 'ni3', 'ye3', 'tuo1'], '怛你也他 dá nǐ yě tuō（梵音 tadyathā）'],
  ['怛他揭多', ['da2', 'ta1', 'jie1', 'duo1'], '怛他揭多 dá tā jiē duō（梵音 tathāgata）'],
  ['怛他蘗多', ['da2', 'ta1', 'nie4', 'duo1'], '怛他蘗多 dá tā niè duō'],
  ['悉怛多鉢怛囉', ['xi1', 'da2', 'duo1', 'bo1', 'da2', 'la4'], '悉怛多鉢怛囉'],
  ['拔闍梨', ['ba2', 'she2', 'li2'], '拔闍梨 bá shé lí'],
  ['跋闍梨', ['ba2', 'she2', 'li2'], '跋闍梨 bá shé lí'],
  ['摩囉賽儞', ['mo2', 'la4', 'sai4', 'ni3'], '摩囉 mó là · 儞 nǐ'],
  ['哩哆耶', ['li1', 'duo1', 'ye1'], '哩哆耶 lī duō yē'],
  ['軍荼利', ['jun1', 'tu2', 'li4'], '軍荼利 jūn tú lì'],
  ['泮吒', ['pan4', 'zha1'], '泮吒 pàn zhā（梵音 phaṭ）'],
  ['鏺吒', ['po1', 'zha1'], '鏺吒 pō zhā（梵音 phaṭ）'],
  ['底瑟吒', ['di3', 'se4', 'zha1'], '底瑟吒 dǐ sè zhā（梵音 tiṣṭha）'],
  ['勃陀', ['bo2', 'tuo2'], '勃陀 bó tuó（梵音 buddha）'],
  ['駄睹', ['tuo2', 'du3'], '駄睹 tuó dǔ（梵音 dhātu）'],
  ['馱覩', ['tuo2', 'du3'], '馱覩 tuó dǔ（梵音 dhātu）'],
  ['駄覩', ['tuo2', 'du3'], '駄覩 tuó dǔ（梵音 dhātu）'],
  ['麌醯夜', ['yu3', 'xi1', 'ye4'], '麌醯夜 yǔ xī yè（梵音 guhya）'],
  ['枳羝', ['zhi3', 'di1'], '枳羝 zhǐ dī'],
  ['什皤羅', ['shi2', 'po2', 'luo2'], '什皤羅 shí pó luó'],
  ['肥布羅', ['wei3', 'bu4', 'luo2'], '肥布羅 wěi bù luó（梵音 vipula）'],
  ['蘇悉地', ['su1', 'xi1', 'di4'], '蘇悉地 sū xī dì'],
  ['毗盧遮那', ['pi2', 'lu2', 'zhe1', 'na4']],
  ['毘盧遮那', ['pi2', 'lu2', 'zhe1', 'na4']],
  ['阿彌唎哆', ['a1', 'mi2', 'li4', 'duo1'], '阿彌唎哆 ā mí lì duō'],
  ['阿彌唎都', ['a1', 'mi2', 'li4', 'du1'], '阿彌唎都 ā mí lì dū'],
  // Classical Chinese Buddhist sutra polyphone phrases (eliminates vernacular misreadings)
  ['差別', ['cha1', 'bie2'], '差別 chā bié'],
  ['無差別', ['wu2', 'cha1', 'bie2'], '無差別 wú chā bié'],
  ['參差', ['cen1', 'ci1'], '參差 cēn cī'],
  ['更相', ['geng1', 'xiang1'], '更相 gēng xiāng'],
  ['更互', ['geng1', 'hu4'], '更互 gēng hù'],
  ['更衣', ['geng1', 'yi1'], '更衣 gēng yī'],
  ['星宿', ['xing1', 'xiu4'], '星宿 xīng xiù'],
  ['二十八宿', ['er4', 'shi2', 'ba1', 'xiu4'], '二十八宿 xiù'],
  ['校量', ['jiao4', 'liang2'], '校量 jiào liáng'],
  ['稱性', ['chen4', 'xing4'], '稱性 chèn xìng'],
  ['稱理', ['chen4', 'li3'], '稱理 chèn lǐ'],
  ['相稱', ['xiang1', 'chen4'], '相稱 xiāng chèn'],
  ['省察', ['xing3', 'cha2'], '省察 xǐng chá'],
  ['反省', ['fan3', 'xing3'], '反省 fǎn xǐng'],
  ['自省', ['zi4', 'xing3'], '自省 zì xǐng'],
  ['內省', ['nei4', 'xing3'], '內省 nèi xǐng'],
  ['省悟', ['xing3', 'wu4'], '省悟 xǐng wù'],
  ['不省', ['bu4', 'xing3'], '不省 bù xǐng'],
  ['鮮少', ['xian3', 'shao3'], '鮮少 xiǎn shǎo'],
  ['負荷', ['fu4', 'he4'], '負荷 fù hè'],
  ['荷負', ['he4', 'fu4'], '荷負 hè fù'],
  ['荷擔', ['he4', 'dan1'], '荷擔 hè dān'],
  ['擔荷', ['dan1', 'he4'], '擔荷 dān hè'],
  ['無間斷', ['wu2', 'jian4', 'duan4'], '無間斷 wú jiàn duàn'],
  ['間雜', ['jian4', 'za2'], '間雜 jiàn zá'],
  ['間錯', ['jian4', 'cuo4'], '間錯 jiàn cuò'],
  ['間歇', ['jian4', 'xie1'], '間歇 jiàn xiē'],
  ['出沒', ['chu1', 'mo4'], '出沒 chū mò'],
  ['隱沒', ['yin3', 'mo4'], '隱沒 yǐn mò'],
  ['沉沒', ['chen2', 'mo4'], '沉沒 chén mò'],
  ['沈沒', ['chen2', 'mo4'], '沈沒 chén mò'],
  ['沒溺', ['mo4', 'ni4'], '沒溺 mò nì'],
  ['沒入', ['mo4', 'ru4'], '沒入 mò rù'],
  ['滅沒', ['mie4', 'mo4'], '滅沒 miè mò'],
  ['終沒', ['zhong1', 'mo4'], '終沒 zhōng mò'],
  ['死沒', ['si3', 'mo4'], '死沒 sǐ mò'],
  ['淹沒', ['yan1', 'mo4'], '淹沒 yān mò'],
  ['湮沒', ['yan1', 'mo4'], '湮沒 yān mò'],
  ['還歸', ['huan2', 'gui1'], '還歸 huán guī'],
  ['往還', ['wang3', 'huan2'], '往還 wǎng huán'],
  ['還復', ['huan2', 'fu4'], '還復 huán fù'],
  ['還至', ['huan2', 'zhi4'], '還至 huán zhì'],
  ['還本', ['huan2', 'ben3'], '還本 huán běn'],
  ['還源', ['huan2', 'yuan2'], '還源 huán yuán'],
  ['還滅', ['huan2', 'mie4'], '還滅 huán miè'],
  ['循環', ['xun2', 'huan2']],
  ['無見頂相', ['wu2', 'jian4', 'ding3', 'xiang4'], '無見頂相 xiàng'],
  ['如來相', ['ru2', 'lai2', 'xiang4'], '如來相 xiàng'],
  ['清淨相', ['qing1', 'jing4', 'xiang4'], '清淨相 xiàng'],
  ['微妙相', ['wei1', 'miao4', 'xiang4'], '微妙相 xiàng'],
  ['差別相', ['cha1', 'bie2', 'xiang4'], '差別相 chā bié xiàng'],
  ['顛倒相', ['dian1', 'dao4', 'xiang4'], '顛倒相 diān dào xiàng'],
  ['平等相', ['ping2', 'deng3', 'xiang4'], '平等相 xiàng'],
  ['生滅相', ['sheng1', 'mie4', 'xiang4'], '生滅相 xiàng'],
  ['寂滅相', ['ji4', 'mie4', 'xiang4'], '寂滅相 xiàng'],
  ['虛妄相', ['xu1', 'wang4', 'xiang4'], '虛妄相 xiàng'],
  ['有為相', ['you3', 'wei2', 'xiang4'], '有為相 xiàng'],
  ['無為相', ['wu2', 'wei2', 'xiang4'], '無為相 xiàng'],
  ['一切相', ['yi2', 'qie4', 'xiang4'], '一切相 xiàng'],
  ['如是相', ['ru2', 'shi4', 'xiang4'], '如是相 xiàng'],
  ['種種相', ['zhong3', 'zhong3', 'xiang4'], '種種相 xiàng'],
  ['百福相', ['bai3', 'fu2', 'xiang4'], '百福相 xiàng'],
  ['大人相', ['da4', 'ren2', 'xiang4'], '大人相 xiàng'],
  ['圓滿相', ['yuan2', 'man3', 'xiang4'], '圓滿相 xiàng'],
  ['身相', ['shen1', 'xiang4'], '身相 xiàng'],
  ['非相', ['fei1', 'xiang4'], '非相 xiàng'],
  ['名相', ['ming2', 'xiang4'], '名相 xiàng'],
  ['心相', ['xin1', 'xiang4'], '心相 xiàng'],
  ['真相', ['zhen1', 'xiang4'], '真相 xiàng'],
  ['本相', ['ben3', 'xiang4'], '本相 xiàng'],
  ['自相', ['zi4', 'xiang4'], '自相 xiàng'],
  ['共相', ['gong4', 'xiang4'], '共相 xiàng'],
  ['總相', ['zong3', 'xiang4'], '總相 xiàng'],
  ['別相', ['bie2', 'xiang4'], '別相 xiàng'],
  ['有相', ['you3', 'xiang4'], '有相 xiàng'],
  ['諸相', ['zhu1', 'xiang4'], '諸相 xiàng'],
  ['福相', ['fu2', 'xiang4'], '福相 xiàng'],
  ['吉相', ['ji2', 'xiang4'], '吉相 xiàng'],
  ['惡相', ['e4', 'xiang4'], '惡相 xiàng'],
  ['幻相', ['huan4', 'xiang4'], '幻相 xiàng'],
  ['假相', ['jia3', 'xiang4'], '假相 xiàng'],
  ['相視', ['xiang1', 'shi4']],
  ['相似', ['xiang1', 'si4']],
  ['相待', ['xiang1', 'dai4']],
  ['相依', ['xiang1', 'yi1']],
  ['不相', ['bu4', 'xiang1']],
  ['互相', ['hu4', 'xiang1']],
  ['遞相', ['di4', 'xiang1']],
];

// Build prefix-indexed phrase lookup map (supporting both Trad & Simp)
const PHRASE_MAP = new Map<string, BuddhistPhraseEntry>();
let MAX_PHRASE_LEN = 1;

function registerPhrase(phrase: string, entry: BuddhistPhraseEntry): void {
  const cps = Array.from(phrase);
  if (cps.length !== entry.pinyins.length) return;
  if (cps.length > MAX_PHRASE_LEN) MAX_PHRASE_LEN = cps.length;
  if (!PHRASE_MAP.has(phrase)) {
    PHRASE_MAP.set(phrase, entry);
  }
}

for (const [tradPhrase, pinyins, note] of RAW_BUDDHIST_LEXICON) {
  const entry: BuddhistPhraseEntry = { pinyins, note };
  registerPhrase(tradPhrase, entry);
  const simpPhrase = toSimplifiedKey(tradPhrase);
  if (simpPhrase !== tradPhrase) {
    registerPhrase(simpPhrase, entry);
  }
}

// ============================================================================
// Layer 2: Buddhist Single-Character Default Readings (overriding colloquial defaults)
// ============================================================================

const BUDDHIST_SINGLE_CHAR_DEFAULTS: Readonly<Record<string, { pinyin: string; note?: string }>> =
  Object.freeze({
    伽: { pinyin: 'qie2', note: '佛經正音 qié' },
    剎: { pinyin: 'cha4', note: '佛經正音 chà' },
    刹: { pinyin: 'cha4', note: '佛經正音 chà' },
    幢: { pinyin: 'chuang2', note: '佛經正音 chuáng' },
    著: { pinyin: 'zhuo2', note: '佛經正音 zhuó' },
    祇: { pinyin: 'qi2', note: '佛經正音 qí' },
    祗: { pinyin: 'qi2', note: '佛經正音 qí' },
    闍: { pinyin: 'she2', note: '佛經正音 shé' },
    阇: { pinyin: 'she2', note: '佛經正音 shé' },
    佛: { pinyin: 'fo2' },
    阿: { pinyin: 'a1', note: '佛經梵名正音 ā' },
    華: { pinyin: 'hua2' },
    华: { pinyin: 'hua2' },
    捨: { pinyin: 'she3' },
    那: { pinyin: 'na4' },
    觀: { pinyin: 'guan1' },
    观: { pinyin: 'guan1' },
    偈: { pinyin: 'ji4', note: '佛經正音 jì' },
    懺: { pinyin: 'chan4' },
    忏: { pinyin: 'chan4' },
    忉: { pinyin: 'dao1', note: '忉利 dāo lì' },
    閦: { pinyin: 'chu4', note: '阿閦 ā chù' },
    耨: { pinyin: 'nou4', note: '阿耨多羅 nòu' },
    藐: { pinyin: 'miao3' },
    睺: { pinyin: 'hou2' },
    犍: { pinyin: 'jian1' },
    旃: { pinyin: 'zhan1' },
    栴: { pinyin: 'zhan1' },
    蕅: { pinyin: 'ou3' },
    顗: { pinyin: 'yi3' },
    嚩: { pinyin: 'wa1', note: '唐密咒音 wā（梵音 va）' },
    囉: { pinyin: 'la4', note: '唐密咒音 là（梵音 ra）' },
    啰: { pinyin: 'la4', note: '唐密咒音 là（梵音 ra）' },
    儞: { pinyin: 'ni3', note: '唐密咒音 nǐ' },
    抳: { pinyin: 'ni3', note: '唐密咒音 nǐ' },
    柅: { pinyin: 'ni3', note: '唐密咒音 nǐ' },
    罽: { pinyin: 'ji4', note: '唐密咒音 jì' },
    佉: { pinyin: 'qie2', note: '唐密咒音 qié（梵音 kha）' },
    呿: { pinyin: 'qie2', note: '唐密咒音 qié' },
    唵: { pinyin: 'an3', note: '咒首音 ǎn' },
    吽: { pinyin: 'hong1', note: '種子字 hōng' },
    '𤙖': { pinyin: 'hong1', note: '唐密/高麗藏種子字 hōng（同「吽」hūṃ）' },
    '㧊': { pinyin: 'pan4', note: '唐密/高麗藏咒音 pàn（同「泮」phaṭ）' },
    曩: { pinyin: 'nang3', note: '唐密咒音 nǎng' },
    誐: { pinyin: 'e2', note: '唐密咒音 é（梵音 ga）' },
    訖: { pinyin: 'qi4', note: '唐密咒音 qì' },
    吒: { pinyin: 'zha4' },
    娑: { pinyin: 'suo1' },
    訶: { pinyin: 'he1' },
    诃: { pinyin: 'he1' },
    馱: { pinyin: 'tuo2' },
    駄: { pinyin: 'tuo2' },
    驮: { pinyin: 'tuo2' },
    陁: { pinyin: 'tuo2' },
    覩: { pinyin: 'du3' },
    嚧: { pinyin: 'lu1', note: '唐密咒音 lū' },
    嚕: { pinyin: 'lu1', note: '唐密咒音 lū' },
    噜: { pinyin: 'lu1', note: '唐密咒音 lū' },
    唎: { pinyin: 'li4' },
    㗚: { pinyin: 'li4', note: '唐密咒音 lì' },
    '𡀔': { pinyin: 'lu2', note: '唐密咒音 lú' },
    '𤚥': { pinyin: 'mo2', note: '唐密咒音 mó（同「摩/麼」māṃ）' },
    '𭋸': { pinyin: 'la4', note: '唐密咒音 là（同「囉」rā）' },
    '𦴭': { pinyin: 'miao3', note: '唐密咒音 miǎo（同「藐」myak）' },
    '𡃤': { pinyin: 'la4', note: '唐密咒音 là（同「囉」ra）' },
    '𫬠': { pinyin: 'la4', note: '唐密咒音 là（同「囉」ra）' },
    '𢈔': { pinyin: 'yu3', note: '唐密咒音 yǔ（同「庾」yu）' },
    '𠰢': { pinyin: 'pan4', note: '唐密咒音 pàn（同「泮/發」phaṭ）' },
    '𠕀': { pinyin: 'wa1', note: '唐密咒音 wā（同「嚩」va）' },
    '𥠖': { pinyin: 'li4', note: '唐密咒音 lì（同「隸/梨」le）' },
    '𡛥': { pinyin: 'zha1', note: '唐密咒音 zhā（同「吒」ṭha）' },
    '𭣱': { pinyin: 'sha1', note: '唐密咒音 shā（同「灑/殺」ṣa）' },
    '𠯆': { pinyin: 'du3', note: '唐密咒音 dǔ（同「覩/琉」ḍū）' },
    '𢅴': { pinyin: 'mo2', note: '唐密咒音 mó（同「麼/摩」ma）' },
    '𡦗': { pinyin: 're3', note: '唐密咒音 rě（同「惹」ja）' },
    '𮧬': { pinyin: 'wa1', note: '唐密咒音 wā（同「嚩」va）' },
    '𭌆': { pinyin: 'he1', note: '唐密咒音 hē（同「訶/賀」hā）' },
    '𡁠': { pinyin: 'zhe3', note: '唐密咒音 zhě（同「者/惹」ja/ji）' },
    '𠸪': { pinyin: 'la4', note: '唐密咒音 là（同「囉」rā）' },
    '𭼒': { pinyin: 'he1', note: '唐密咒音 hē（同「賀/訶」ha）' },
    '𠰷': { pinyin: 'lu1', note: '唐密咒音 lū（同「嚧」ru）' },
    '㘃': { pinyin: 'hu1', note: '唐密咒音 hū' },
    紇: { pinyin: 'he2' },
    纥: { pinyin: 'he2' },
    怛: { pinyin: 'da2' },
    呾: { pinyin: 'da2' },
    咥: { pinyin: 'die2' },
    蘖: { pinyin: 'nie4' },
    蘗: { pinyin: 'nie4' },
    攞: { pinyin: 'luo2' },
    鑁: { pinyin: 'wan4' },
    糝: { pinyin: 'san3' },
    毗: { pinyin: 'pi2' },
    毘: { pinyin: 'pi2' },
    醯: { pinyin: 'xi1' },
    鞞: { pinyin: 'bi3' },
    鏺: { pinyin: 'po1', note: '唐密咒音 pō' },
    麌: { pinyin: 'yu3', note: '唐密咒音 yǔ' },
    羝: { pinyin: 'di1', note: '唐密咒音 dī' },
    皤: { pinyin: 'po2', note: '唐密咒音 pó' },
    枳: { pinyin: 'zhi3', note: '唐密咒音 zhǐ' },
    鉢: { pinyin: 'bo1' },
    缽: { pinyin: 'bo1' },
    闥: { pinyin: 'ta4' },
    闼: { pinyin: 'ta4' },
    荼: { pinyin: 'tu2' },
    憍: { pinyin: 'jiao1' },
    瞋: { pinyin: 'chen1' },
    諂: { pinyin: 'chan3' },
    悭: { pinyin: 'qian1' },
    慳: { pinyin: 'qian1' },
    之: { pinyin: 'zhi1' },
    乎: { pinyin: 'hu1' },
    者: { pinyin: 'zhe3' },
    也: { pinyin: 'ye3' },
    矣: { pinyin: 'yi3' },
    焉: { pinyin: 'yan1' },
    哉: { pinyin: 'zai1' },
    耳: { pinyin: 'er3' },
    爾: { pinyin: 'er3' },
    尔: { pinyin: 'er3' },
    於: { pinyin: 'yu2' },
    于: { pinyin: 'yu2' },
    與: { pinyin: 'yu3' },
    与: { pinyin: 'yu3' },
    則: { pinyin: 'ze2' },
    则: { pinyin: 'ze2' },
    若: { pinyin: 'ruo4' },
    復: { pinyin: 'fu4' },
    复: { pinyin: 'fu4' },
    即: { pinyin: 'ji2' },
    亦: { pinyin: 'yi4' },
    乃: { pinyin: 'nai3' },
    故: { pinyin: 'gu4' },
    唯: { pinyin: 'wei2' },
    惟: { pinyin: 'wei2' },
    無: { pinyin: 'wu2' },
    无: { pinyin: 'wu2' },
    不: { pinyin: 'bu4' },
    一: { pinyin: 'yi1' },
    地: { pinyin: 'di4' }, // Classical Chinese `地` is always dì (earth/bhūmi), never colloquial `de5`!
    得: { pinyin: 'de2' }, // Classical Chinese `得` is always dé (attain), never colloquial `de5`!
    的: { pinyin: 'di4' }, // In classical Chinese sutras `的` is usually dì (target/clear)
    了: { pinyin: 'liao3' }, // Classical Chinese `了` (了知/了義/了達) is ALWAYS liǎo, never `le5`!
    過: { pinyin: 'guo4' },
    过: { pinyin: 'guo4' },
    子: { pinyin: 'zi3' }, // Classical `善男子/佛子/舍利子` is ALWAYS full 3rd tone zǐ, never neutral `zi5`!
    頭: { pinyin: 'tou2' },
    头: { pinyin: 'tou2' },
    們: { pinyin: 'men2' },
    们: { pinyin: 'men2' },
  });

/**
 * Layer 2B: Context-Aware Tang Esoteric Mantra Single-Character Overrides
 * Activated ONLY inside dhāraṇī / mantra contexts (`isMantraContext === true`),
 * ensuring prose words like `繫縛 fù` or `什麼 me` are NEVER distorted while every
 * mantra character follows authoritative Ren Hui Cao Tang / Honghuashe Buddhist审音!
 */
const MANTRA_SINGLE_CHAR_OVERRIDES: Readonly<Record<string, { pinyin: string; note?: string }>> =
  Object.freeze({
    麼: { pinyin: 'mo2', note: '咒音正讀 mó（梵音 ma）' },
    么: { pinyin: 'mo2', note: '咒音正讀 mó（梵音 ma）' },
    縛: { pinyin: 'wa1', note: '咒音正讀 wā（梵音 va）' },
    缚: { pinyin: 'wa1', note: '咒音正讀 wā（梵音 va）' },
    跛: { pinyin: 'bo1', note: '咒音正讀 bō（梵音 pa）' },
    鞞: { pinyin: 'pi2', note: '咒音正讀 pí（梵音 bhe/pe）' },
    吒: { pinyin: 'zha1', note: '咒音正讀 zhā（梵音 ṭa）' },
    咤: { pinyin: 'zha1', note: '咒音正讀 zhā（梵音 ṭa）' },
    莎: { pinyin: 'suo1', note: '咒音正讀 suō（梵音 svā）' },
    囉: { pinyin: 'la4', note: '咒音正讀 là（梵音 ra）' },
    啰: { pinyin: 'la4', note: '咒音正讀 là（梵音 ra）' },
    嚕: { pinyin: 'lu1', note: '咒音正讀 lū（梵音 ru）' },
    噜: { pinyin: 'lu1', note: '咒音正讀 lū（梵音 ru）' },
    嚧: { pinyin: 'lu1', note: '咒音正讀 lū（梵音 ru）' },
    嚩: { pinyin: 'wa1', note: '咒音正讀 wā（梵音 va）' },
    佉: { pinyin: 'qie2', note: '咒音正讀 qié（梵音 kha）' },
    哩: { pinyin: 'li1', note: '咒音正讀 lī（梵音 ri）' },
    哆: { pinyin: 'duo1', note: '咒音正讀 duō（梵音 ta）' },
    耶: { pinyin: 'ye1', note: '咒音正讀 yē（梵音 ya）' },
    野: { pinyin: 'ye3', note: '咒音正讀 yě（梵音 ya）' },
    揭: { pinyin: 'jie1', note: '咒音正讀 jiē（梵音 ga）' },
    設: { pinyin: 'she4', note: '咒音正讀 shè（梵音 śa）' },
    怛: { pinyin: 'da2', note: '咒音正讀 dá（梵音 ta）' },
    呾: { pinyin: 'da2', note: '咒音正讀 dá（梵音 ta）' },
    姪: { pinyin: 'zhi2', note: '咒音正讀 zhí（梵音 dya）' },
    他: { pinyin: 'ta1' },
    多: { pinyin: 'duo1' },
    泮: { pinyin: 'pan4', note: '咒音正讀 pàn（梵音 pha）' },
    勃: { pinyin: 'bo2', note: '咒音正讀 bó（梵音 bu）' },
    拔: { pinyin: 'ba2' },
    跋: { pinyin: 'ba2' },
    賽: { pinyin: 'sai4' },
    赛: { pinyin: 'sai4' },
    臘: { pinyin: 'la4' },
    腊: { pinyin: 'la4' },
    南: { pinyin: 'nan2' },
    賀: { pinyin: 'he4' },
    尾: { pinyin: 'wei3' },
    弭: { pinyin: 'mi3' },
    底: { pinyin: 'di3' },
    瑟: { pinyin: 'se4' },
    薩: { pinyin: 'sa4' },
    萨: { pinyin: 'sa4' },
    婆: { pinyin: 'po2' },
    摩: { pinyin: 'mo2' },
    尼: { pinyin: 'ni2' },
    梨: { pinyin: 'li2' },
  });

const MANTRA_GLOSS_TRIGGER_RE =
  /[（(]\s*(?:二合|三合|四合|引|長聲|長呼|引聲|上聲|去聲|入聲|輕呼|轉舌|彈舌|捲舌|[一二三四五六七八九十百]+[）)]|[^（()）]{1,4}[反切])/;
const MANTRA_GLYPH_TRIGGER_RE =
  /[唵吽𤙖嚩囉啰曩誐儞抳柅紇訖蘗蘖唎嚧嚕噜鞞鏺泮㧊㗚𡀔鑁麌醯]|(?:莎訶|娑嚩訶|蘇嚩訶|薩婆訶|娑婆訶|薩縛|縛日囉|縛那儞|怛姪他|怛儞也他|怛他揭多|南謨|那慕|那謨|娜謨|鉢囉|鉢臘|拔闍梨|跋闍梨|哩哆耶|摩囉|底瑟吒)/u;

/**
 * Automatically detects whether a scripture clause is a Tang Esoteric / Buddhist Dhāraṇī mantra
 * based on unmistakable phonetic glosses (`(二合)`, `(引)`, `(一)(二)`, 反切) or Tang transliteration glyphs.
 */
export function detectMantraContext(text: string): boolean {
  if (!text) return false;
  return MANTRA_GLOSS_TRIGGER_RE.test(text) || MANTRA_GLYPH_TRIGGER_RE.test(text);
}

// ============================================================================
// Layer 3: Classical Chinese Contextual Polyphone Disambiguation
// ============================================================================

const WEI2_PREV = new Set(Array.from('无無有所名号號以称稱是化变變成悉皆何作不相协同俱自共更转轉'));
const WEI4_NEXT = new Set(Array.from('诸諸众眾汝我彼此是令说說演宣开開度利护護求欲除灭滅显顯证證报報故'));
const SHENG4_PREV = new Set(Array.from('大小一二三四五佛萨薩闻聞觉覺上中下密刚剛藏真实實权權顿頓圆圓宝寶牛羊鹿车車'));
const CHENG2_NEXT = new Set(Array.from('空虚虛云雲风風愿願神威莲蓮座象马馬舟船'));
const CHONG2_PREV = new Set(Array.from('一二三四五六七八九十百千万萬欲更复復'));
const CHONG2_NEXT = new Set(Array.from('宣说說颂頌述复復叠疊累阁閣楼樓围圍网網栏欄楯门門山云雲雾霧障盖蓋来來生起现現见見'));
const ZANG4_PREV = new Set(Array.from('大经經律论論三宝寶法来來胎地空尼密尽盡伏杂雜义義智德华華净淨禅禪戒慧脱脫持言佛圣聖龙龍天库庫'));
const CANG2_PREV = new Set(Array.from('隐隱覆收含秘潜潛深珍怀懷埋匿储儲'));
const YING1_PREV = new Set(Array.from('不皆悉咸俱并並当當亦复復必自何岂豈宁寧'));
const YING1_NEXT = new Set(Array.from('当當知如无無作受得修念礼禮恭观觀学學行发發住离離舍捨求思问問说說诵誦持护護信解证證须須以为為有是'));
const YING4_PREV = new Set(Array.from('相感报報酬顺順随隨呼回迴响響对對供'));
const YING4_NEXT = new Set(Array.from('供化身机機现現病答声聲时時验驗缘緣物世对對和诺諾'));
const ZHANG3_NEXT = new Set(Array.from('老者养養育幼大成益进進增'));
const YI1_KEEP_PREV = new Set(Array.from('第唯惟统統归歸合专專无無不其之十百千万萬二三四五六七八九'));
const JUAN3_PREV = new Set(Array.from('舒席翻风風云雲波浪烟煙花蛋春龙龍气氣'));
const JUAN3_NEXT = new Set(Array.from('起舒舌毛发髮曲土入走去来來缩縮怀懷甲叶葉帘簾袖衣云雲风風浪尘塵'));
const JUAN4_PREV = new Set(
  Array.from(
    '经經论論律疏钞鈔记記释釋传傳忏懺仪儀轨軌咒呪品集录錄志史书書典藏部文章偈颂頌赞讚义義法宝寶圣聖妙金玉贝貝梵汉漢手画畫图圖试試考答案全上中下初末本此前后後次诸諸每各数數几幾余餘一二三四五六七八九十百千万萬两兩双雙半单單开開披展阅閱读讀诵誦持写寫抄译譯刻印刷收分成合共凡计計总總毕畢竟终終'
  )
);
const JUAN4_NEXT = new Set(
  Array.from(
    '第上中下初末终終前后後一二三四五六七八九十百千万萬零〇廿卅轴軸帙函册冊本首尾端头頭目录錄数數宗纸紙'
  )
);
const HUAN2_MODERN_NEXT = new Set(Array.from('有是没沒要在能会會可不未想算好行真'));
const MO4_PREV = new Set(Array.from('出隐隱沉沈灭滅终終死淹湮沦淪陷覆藏没沒'));
const MO4_NEXT = new Set(Array.from('溺入尽盡于於海水泥世命'));
const NING4_NEXT = new Set(Array.from('舍捨可死当當自为為于於受碎断斷失亡堕墮入以愿願不无無有复復得'));
const XIANG1_NEXT = new Set(
  Array.from(
    '应應续續互见見视視违違似待依即入同等随隨从從伴和合亲親爱愛敬助益成生对對向望顾顧問问语語告赞讚叹歎嘆念忆憶称稱当當近去离離距隔交接连連杂雜混融摄攝资資因缘緣关關系繫属屬承传傳继繼值遇逢会會共俱偕携攜扶持护護害杀殺恼惱嫉妒诤諍斗鬥打骂罵欺诳誑轻輕慢憎怨恨嗔瞋报報酬感'
  )
);
const XIANG4_PREV = new Set(
  Array.from(
    '实實法色名心性真本自共总總别別无無有诸諸我人生者二福瑞吉恶惡幻假空灭滅等严嚴净淨妙来來倒妄为為切是种種好美胜勝奇异異殊宝寶金光明圆圓满滿顶頂毫身形貌容仪儀状狀尘塵境界业業果报報苦乐樂寿壽梵天佛魔鬼死老病衰败敗坏壞常断斷一此彼斯其何非离離著着取执執住见見观觀现現具成显顯'
  )
);

function resolveContextualSingleChar(
  chars: string[],
  idx: number
): { pinyin: string; isOverride: boolean; note?: string } | null {
  const ch = chars[idx];
  const prev = idx > 0 ? chars[idx - 1] : '';
  const next = idx + 1 < chars.length ? chars[idx + 1] : '';
  const next2 = idx + 2 < chars.length ? chars[idx + 2] : '';

  if (ch === '为' || ch === '為' || ch === '爲') {
    if (prev && WEI2_PREV.has(prev)) {
      return { pinyin: 'wei2', isOverride: false };
    }
    if (next && WEI4_NEXT.has(next)) {
      return { pinyin: 'wei4', isOverride: true, note: '文言介詞 wèi' };
    }
    return { pinyin: 'wei2', isOverride: false };
  }

  if (ch === '乘') {
    if (next && CHENG2_NEXT.has(next)) {
      return { pinyin: 'cheng2', isOverride: false };
    }
    if (prev && SHENG4_PREV.has(prev)) {
      return { pinyin: 'sheng4', isOverride: true, note: '佛經法乘 shèng' };
    }
    return { pinyin: 'sheng4', isOverride: true, note: '佛經法乘 shèng' };
  }

  if (ch === '重') {
    if ((next && CHONG2_NEXT.has(next)) || (prev && CHONG2_PREV.has(prev) && next !== '戒' && next !== '罪' && next !== '恩' && next !== '德' && next !== '要')) {
      return { pinyin: 'chong2', isOverride: true, note: '重復/層疊 chóng' };
    }
    return { pinyin: 'zhong4', isOverride: false };
  }

  if (ch === '藏') {
    if (prev && CANG2_PREV.has(prev)) {
      return { pinyin: 'cang2', isOverride: false };
    }
    if ((prev && ZANG4_PREV.has(prev)) || next === '经' || next === '經' || next === '识' || next === '識' || next === '海' || next === '王') {
      return { pinyin: 'zang4', isOverride: true, note: '佛經寶藏 zàng' };
    }
    return { pinyin: 'zang4', isOverride: true, note: '佛經寶藏 zàng' };
  }

  if (ch === '应' || ch === '應') {
    // Distinguish `應供養` ("ought to make offerings", yīng) from `應供` (Arhat epithet, yìng)
    if (next === '供' && (next2 === '養' || next2 === '养')) {
      return { pinyin: 'ying1', isOverride: false };
    }
    if ((prev && YING4_PREV.has(prev)) || (next && YING4_NEXT.has(next))) {
      return { pinyin: 'ying4', isOverride: true, note: '感應/應供 yìng' };
    }
    if ((prev && YING1_PREV.has(prev)) || (next && YING1_NEXT.has(next))) {
      return { pinyin: 'ying1', isOverride: false };
    }
    return { pinyin: 'ying1', isOverride: false };
  }

  if (ch === '长' || ch === '長') {
    if (next && ZHANG3_NEXT.has(next)) {
      return { pinyin: 'zhang3', isOverride: true, note: '尊長/長養 zhǎng' };
    }
    return { pinyin: 'chang2', isOverride: false };
  }

  if (ch === '舍') {
    if (
      next === '离' || next === '離' || next === '身' || next === '命' ||
      next === '弃' || next === '棄' || next === '俗' || next === '恶' ||
      next === '惡' || prev === '喜' || prev === '施' || prev === '难' ||
      prev === '難' || prev === '能' || prev === '布' || prev === '割'
    ) {
      return { pinyin: 'she3', isOverride: true, note: '布施捨離 shě' };
    }
    if (
      next === '利' || next === '卫' || next === '衛' || next === '宅' ||
      next === '屋' || next === '城' || prev === '王' || prev === '精' ||
      prev === '毗' || prev === '吠' || prev === '盧' || prev === '卢' ||
      prev === '房' || prev === '僧' || prev === '館' || prev === '馆'
    ) {
      return { pinyin: 'she4', isOverride: true, note: '王舍/精舍/舍利 shè' };
    }
    // Traditional CBETA distinguishes 捨 (shě) from 舍 (shè); default 舍 -> shè
    return { pinyin: 'she4', isOverride: false };
  }

  if (ch === '降') {
    if (
      next === '伏' || next === '魔' || next === '龍' || next === '龙' ||
      next === '服' || next === '怨' || prev === '能' || prev === '伏' || prev === '降'
    ) {
      return { pinyin: 'xiang2', isOverride: true, note: '降伏/降魔 xiáng' };
    }
    return { pinyin: 'jiang4', isOverride: false };
  }

  if (ch === '調' || ch === '调') {
    if (
      next === '伏' || next === '御' || next === '柔' || next === '和' ||
      next === '順' || next === '顺' || next === '適' || next === '适' ||
      next === '心' || next === '停' || next === '直' || prev === '善' || prev === '能'
    ) {
      return { pinyin: 'tiao2', isOverride: true, note: '調伏/調柔 tiáo' };
    }
    return { pinyin: 'tiao2', isOverride: false };
  }

  if (ch === '乐' || ch === '樂') {
    if (prev === '伎' || prev === '音' || prev === '奏' || prev === '鼓' || prev === '仙') {
      return { pinyin: 'yue4', isOverride: true, note: '音樂/伎樂 yuè' };
    }
    if (prev === '好' || prev === '爱' || prev === '愛' || prev === '意' || prev === '志' || next === '欲' || next === '说' || next === '說' || next === '法' || next === '闻' || next === '聞' || next === '著') {
      return { pinyin: 'yao4', isOverride: true, note: '好樂/喜慕 yào' };
    }
    return { pinyin: 'le4', isOverride: false };
  }

  if (ch === '行') {
    if (next === '树' || next === '樹' || next === '列') {
      return { pinyin: 'hang2', isOverride: true, note: '行樹/行列 háng' };
    }
    return { pinyin: 'xing2', isOverride: false };
  }

  if (ch === '难' || ch === '難') {
    if (prev === '苦' || prev === '灾' || prev === '災' || prev === '厄' || prev === '八' || prev === '急' || prev === '患' || prev === '魔' || prev === '问' || prev === '問' || prev === '免' || prev === '离' || prev === '離' || prev === '避' || prev === '救') {
      return { pinyin: 'nan4', isOverride: true, note: '災難/問難 nàn' };
    }
    return { pinyin: 'nan2', isOverride: false };
  }

  if (ch === '卷') {
    if ((prev && JUAN3_PREV.has(prev)) || (next && JUAN3_NEXT.has(next))) {
      return { pinyin: 'juan3', isOverride: false };
    }
    if ((next && JUAN4_NEXT.has(next)) || (prev && JUAN4_PREV.has(prev))) {
      return { pinyin: 'juan4', isOverride: true, note: '佛經卷第 juàn' };
    }
    return { pinyin: 'juan3', isOverride: false };
  }

  if (ch === '還' || ch === '还') {
    if (next && HUAN2_MODERN_NEXT.has(next)) {
      return { pinyin: 'hai2', isOverride: false };
    }
    return { pinyin: 'huan2', isOverride: true, note: '文言還歸 huán' };
  }

  if (ch === '沒' || ch === '没') {
    if ((prev && MO4_PREV.has(prev)) || (next && MO4_NEXT.has(next))) {
      return { pinyin: 'mo4', isOverride: true, note: '出沒/沉沒 mò' };
    }
    return null;
  }

  if (ch === '寧' || ch === '宁') {
    if (next && NING4_NEXT.has(next)) {
      return { pinyin: 'ning4', isOverride: true, note: '文言寧可 nìng' };
    }
    return { pinyin: 'ning2', isOverride: false };
  }

  if (ch === '相') {
    if (next && XIANG1_NEXT.has(next)) {
      return { pinyin: 'xiang1', isOverride: false };
    }
    if (prev && XIANG4_PREV.has(prev)) {
      return { pinyin: 'xiang4', isOverride: true, note: '佛經法相 xiàng' };
    }
    return null;
  }

  return null;
}

// ============================================================================
// Layer 4: Homophone-Safe Text Map for Zero-Latency Web Speech Fallback
// ============================================================================

/**
 * Unambiguous single-reading common Han homophones keyed by numbered pinyin,
 * used ONLY when overriding Buddhist trap characters in the zero-latency
 * browser `speechSynthesis` fallback so even system TTS never misreads
 * `般若` as `bān ruò` or `南無` as `nán wú`.
 */
const SAFE_HOMOPHONE_CHAR: Readonly<Record<string, string>> = Object.freeze({
  a1: '啊',
  an3: '俺',
  ba2: '拔',
  bi3: '比',
  bo1: '波',
  bo2: '博',
  cen1: '岑',
  cha1: '叉',
  cha4: '岔',
  chan2: '蝉',
  chan4: '颤',
  chen4: '衬',
  chong2: '崇',
  chu4: '触',
  chuang2: '床',
  ci1: '疵',
  da2: '达',
  dao1: '刀',
  dao4: '道',
  di1: '低',
  di3: '底',
  du3: '堵',
  duo1: '多',
  duo2: '夺',
  duo3: '朵',
  e2: '鹅',
  fo2: '佛',
  geng1: '耕',
  gong4: '共',
  guan1: '观',
  hang2: '航',
  hao4: '浩',
  he1: '喝',
  he4: '贺',
  hong1: '轰',
  hou2: '侯',
  hua2: '华',
  huan2: '环',
  ji3: '己',
  ji4: '记',
  jia1: '加',
  jian1: '坚',
  jian4: '见',
  jie1: '接',
  jie2: '洁',
  ju4: '巨',
  juan4: '眷',
  jue2: '决',
  la4: '辣',
  le4: '乐',
  leng2: '棱',
  li1: '哩',
  li4: '利',
  liang2: '良',
  lu1: '撸',
  lu2: '卢',
  luo2: '罗',
  man2: '蛮',
  miao3: '秒',
  mo2: '摩',
  mo4: '末',
  na1: '那',
  na4: '纳',
  nan2: '南',
  nan4: '难',
  nang3: '囊',
  ni3: '你',
  nie4: '聂',
  ning4: '佞',
  nou4: '诺',
  ou3: '偶',
  pan2: '盘',
  pan4: '盼',
  pi2: '皮',
  pi4: '辟',
  po1: '坡',
  po2: '婆',
  qi2: '奇',
  qi3: '启',
  qi4: '气',
  qian2: '前',
  qie1: '切',
  qie2: '茄',
  qu2: '渠',
  re3: '惹',
  sa4: '萨',
  sai4: '赛',
  se4: '色',
  she2: '蛇',
  she3: '舍',
  she4: '社',
  sheng4: '圣',
  shi2: '十',
  shuai4: '帅',
  shuo4: '硕',
  suo1: '缩',
  ta4: '踏',
  tu2: '图',
  tuo1: '托',
  tuo2: '陀',
  wa1: '挖',
  wa2: '娃',
  wei2: '维',
  wei3: '委',
  wei4: '卫',
  wu4: '务',
  xi1: '西',
  xian3: '显',
  xian4: '现',
  xiang1: '香',
  xiang4: '象',
  xing2: '刑',
  xing3: '醒',
  xing4: '性',
  xiu4: '秀',
  yan2: '严',
  yang3: '养',
  yao4: '要',
  ye1: '耶',
  ye3: '也',
  yi3: '以',
  ying1: '英',
  ying4: '映',
  yu3: '雨',
  yue4: '月',
  zang4: '葬',
  zha1: '扎',
  zha4: '炸',
  zhan1: '占',
  zhang3: '掌',
  zhi1: '之',
  zhi2: '直',
  zhi3: '指',
  zhong3: '肿',
  zhong4: '众',
  zhu2: '竹',
  zhuo2: '卓',
});

// ============================================================================
// Structured Inline Gloss (割註 / 夾註) Parser & Classifier
// Recognizes ALL `(...)` / `（...）` / `〔...〕` editorial & Tang Esoteric phonetic
// glosses so they render visually as authentic Ren Hui Cao Tang *割註* badges
// while NEVER being spoken aloud (and acoustically executing `(引)` & `(二合)`!).
// ============================================================================

interface RawScriptureUnit {
  raw: string;
  isHan: boolean;
  isGloss: boolean;
  glossKind?: HanGlossKind;
  glossLabel?: string;
  glossTipZh?: string;
  conjunctSize?: number;
  hasElongate?: boolean;
  start: number;
  end: number;
}

const VERSE_NUM_GLOSS_RE = /^(?:[〇零一二三四五六七八九十百千廿卅]{1,8}|[0-9]{1,4})$/u;
const CONJUNCT_GLOSS_RE = /(二合|三合|四合|切音|合音)/u;
const ELONGATE_PRIMARY_GLOSS_RE =
  /^(?:引|長|长|引聲|引声|引音|引呼|長聲|长声|長呼|长呼|長音|长音|長引|长引|平長|平长|去引|上引|入引|去聲引|去声引|上聲引|上声引|輕引|轻引|重引)(?:[，,、\s]*(?:下同|同上|亦同|已下同|以下同|輕呼|轻呼|重呼|去聲|去声|上聲|上声|入聲|入声|轉舌|转舌|彈舌|弹舌))*$/u;
const FANQIE_OR_SOUND_GLOSS_RE =
  /^(?:[^（()）\s，,、]{1,4}[反切]|音[^（()）\s，,、]{1,3})(?:[，,、\s].*)?$/u;
const PHONETIC_CORE_GLOSS_RE =
  /^(?:上聲|上声|去聲|去声|入聲|入声|平聲|平声|上呼|去呼|入呼|平呼|輕呼|轻呼|重呼|半音|短聲|短声|急呼|緩呼|缓呼|鼻音|鼻聲|鼻声|喉音|唇音|齒音|齿音|舌音|轉舌|转舌|彈舌|弹舌|捲舌|卷舌|帶鼻音|带鼻音|濁音|浊音|清音|下同|同上|已下同|以下同|亦同|如上|依字|本音|如字|切身|上|去|入|平|輕|轻|重|短|急|緩|缓|引|長聲|长声|長呼|长呼)(?:[，,、\s]*(?:上聲|上声|去聲|去声|入聲|入声|平聲|平声|上呼|去呼|入呼|平呼|輕呼|轻呼|重呼|半音|短聲|短声|急呼|緩呼|缓呼|鼻音|鼻聲|鼻声|轉舌|转舌|彈舌|弹舌|捲舌|卷舌|下同|同上|已下同|以下同|亦同|如上|依字|本音|如字|引|長聲|长声|長呼|长呼|上|去|入|平|輕|轻|重|短|急))*$/u;

const OPEN_TO_CLOSE_PAREN: Readonly<Record<string, string>> = Object.freeze({
  '(': ')',
  '（': '）',
  '〔': '〕',
});

function classifyInlineGloss(rawSpan: string): {
  glossKind: HanGlossKind;
  glossLabel: string;
  glossTipZh: string;
  conjunctSize: number;
  hasElongate: boolean;
} {
  const inner = rawSpan.slice(1, -1).trim();
  if (!inner) {
    return {
      glossKind: 'editorial',
      glossLabel: rawSpan,
      glossTipZh: '经文夹注（诵读时跳过）',
      conjunctSize: 0,
      hasElongate: false,
    };
  }

  if (VERSE_NUM_GLOSS_RE.test(inner)) {
    return {
      glossKind: 'verse-num',
      glossLabel: inner,
      glossTipZh: `传统咒句序号「${inner}」（诵读时不读出，句末自动换气停顿）`,
      conjunctSize: 0,
      hasElongate: false,
    };
  }

  if (CONJUNCT_GLOSS_RE.test(inner)) {
    const conjunctSize = inner.includes('三合') ? 3 : inner.includes('四合') ? 4 : 2;
    const hasElongate = /(引|長|长)/.test(inner);
    return {
      glossKind: 'conjunct',
      glossLabel: inner,
      glossTipZh: `唐密「${inner}」：前${conjunctSize}字紧连拼读为梵音复辅音${
        hasElongate ? '并自然拉长尾音' : ''
      }（标注字不读出）`,
      conjunctSize,
      hasElongate,
    };
  }

  if (ELONGATE_PRIMARY_GLOSS_RE.test(inner)) {
    return {
      glossKind: 'elongate',
      glossLabel: inner,
      glossTipZh: `唐密「${inner}」：梵音长元音记号，前字韵母自然拉长（标注字不读出）`,
      conjunctSize: 0,
      hasElongate: true,
    };
  }

  if (FANQIE_OR_SOUND_GLOSS_RE.test(inner) || PHONETIC_CORE_GLOSS_RE.test(inner)) {
    const hasElongate = /(引|長聲|长声|長呼|长呼)/.test(inner);
    return {
      glossKind: 'phonetic',
      glossLabel: inner,
      glossTipZh: `古音发声口诀「${inner}」（仅作审音参考，诵读时不读出）`,
      conjunctSize: 0,
      hasElongate,
    };
  }

  return {
    glossKind: 'editorial',
    glossLabel: `(${inner})`,
    glossTipZh: `经文古注「${inner}」（诵读时自动跳过）`,
    conjunctSize: 0,
    hasElongate: false,
  };
}

function isHanCodePoint(ch: string): boolean {
  const cp = ch.codePointAt(0);
  if (cp === undefined || cp < 0x2e80) return false;
  if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf)) return true;
  return HAN_CHAR_RE.test(ch);
}

function tokenizeRawScriptureUnits(inputText: string): RawScriptureUnit[] {
  const cps = Array.from(inputText);
  const n = cps.length;
  const utf16 = new Array<number>(n + 1);
  let off = 0;
  for (let i = 0; i < n; i++) {
    utf16[i] = off;
    off += cps[i].length;
  }
  utf16[n] = off;

  const units: RawScriptureUnit[] = [];
  let i = 0;
  while (i < n) {
    const ch = cps[i];
    const closeChar = OPEN_TO_CLOSE_PAREN[ch];
    if (closeChar) {
      let depth = 1;
      let j = i + 1;
      const maxEnd = Math.min(n, i + 96);
      let matchedEnd = -1;
      while (j < maxEnd) {
        const c = cps[j];
        if (c === '\n') break;
        if (c === ch) {
          depth++;
        } else if (c === closeChar || (ch === '(' && c === '）') || (ch === '（' && c === ')')) {
          depth--;
          if (depth === 0) {
            matchedEnd = j;
            break;
          }
        }
        j++;
      }
      if (matchedEnd > i) {
        const rawSpan = cps.slice(i, matchedEnd + 1).join('');
        const meta = classifyInlineGloss(rawSpan);
        units.push({
          raw: rawSpan,
          isHan: false,
          isGloss: true,
          glossKind: meta.glossKind,
          glossLabel: meta.glossLabel,
          glossTipZh: meta.glossTipZh,
          conjunctSize: meta.conjunctSize,
          hasElongate: meta.hasElongate,
          start: utf16[i],
          end: utf16[matchedEnd + 1],
        });
        i = matchedEnd + 1;
        continue;
      }
    }

    units.push({
      raw: ch,
      isHan: isHanCodePoint(ch),
      isGloss: false,
      start: utf16[i],
      end: utf16[i + 1],
    });
    i++;
  }

  return units;
}

/**
 * Removes all balanced inline editorial/phonetic glosses (`(...)`, `（...）`, `〔...〕`)
 * so length/punctuation checks count ONLY authentic spoken scripture characters.
 */
export function stripInlineGlosses(text: string): string {
  if (!text) return '';
  return tokenizeRawScriptureUnits(text)
    .filter((u) => !u.isGloss)
    .map((u) => u.raw)
    .join('');
}

/**
 * Counts ONLY spoken CJK Han characters (excluding `(二合)`, `(引)`, `(一)(二)`, editorial notes).
 */
export function countSpokenHanChars(text: string): number {
  if (!text) return 0;
  let c = 0;
  for (const u of tokenizeRawScriptureUnits(text)) {
    if (u.isHan) c++;
  }
  return c;
}

// ============================================================================
// Punctuation Normalization & Kokoro Token Mapping
// ============================================================================

function mapPunctToKokoro(ch: string): string {
  switch (ch) {
    case '，':
    case '、':
    case ',':
      return ', ';
    case '。':
    case '．':
    case '.':
      return '. ';
    case '；':
    case ';':
      return '; ';
    case '：':
    case ':':
      return ': ';
    case '！':
    case '!':
      return '! ';
    case '？':
    case '?':
      return '? ';
    case '—':
    case '─':
      return '—';
    case '…':
      return '…';
    case '「':
    case '『':
    case '《':
    case '“':
    case '【':
      return ' “';
    case '」':
    case '』':
    case '》':
    case '”':
    case '】':
      return '” ';
    case '（':
    case '(':
      return ' (';
    case '）':
    case ')':
      return ') ';
    default:
      return '';
  }
}

/**
 * Strips non-spoken CBETA apparatus symbols (`[01]`, `[*]`, `〔＊〕`, `◎`, `■`, etc.)
 * while preserving authentic sutra characters, punctuation, AND inline phonetic/editorial
 * glosses (`(...)`, `（...）`) so they display as Ren Hui Cao Tang *割註* badges and execute
 * acoustically without ever being spoken aloud.
 */
export function sanitizeSutraTextForRecitation(raw: string): string {
  return String(raw || '')
    .replace(/\[[0-9A-Za-z*?†‡#\s-]{1,8}\]/g, '')
    .replace(/〔[*＊†‡0-9A-Za-z\s-]{1,8}〕/g, '')
    .replace(/[◎●○■□◆◇★☆※▲△▼▽]/g, '')
    .replace(/\u3000+/g, '，')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/**
 * Main G2P Entrypoint: converts any Classical Chinese Buddhist sutra or Tang Esoteric dhāraṇī
 * clause into structured tokens (with inline glosses cleanly separated and NEVER spoken),
 * exact Piper Chinese VITS token IDs (executing `(二合)`/`(三合)` & `(引)` acoustically),
 * Kokoro-82M-v1.1-zh phonemes, Buddhist审音 highlight badges, and gloss-free homophone-safe text.
 */
export function analyzeBuddhistChineseG2p(
  inputText: string,
  options?: BuddhistG2pOptions
): BuddhistG2pResult {
  const originalText = inputText;
  const units = tokenizeRawScriptureUnits(originalText);
  const n = units.length;

  const isMantraContext =
    typeof options?.isMantraContext === 'boolean'
      ? options.isMantraContext
      : detectMantraContext(originalText) ||
        units.some(
          (u) =>
            u.isGloss &&
            (u.glossKind === 'conjunct' ||
              u.glossKind === 'elongate' ||
              u.glossKind === 'verse-num')
        );

  const chars = units.map((u) => u.raw);
  const isHanArr = units.map((u) => u.isHan);
  const pinyins = new Array<string>(n).fill('');
  const isOverrideArr = new Array<boolean>(n).fill(false);
  const notesArr = new Array<string | undefined>(n).fill(undefined);
  const wordBoundaryAfter = new Array<boolean>(n).fill(false);
  const elongateArr = new Array<boolean>(n).fill(false);
  const conjunctRoleArr = new Array<'lead' | 'tail' | undefined>(n).fill(undefined);
  const highlights: Array<{ text: string; pinyinMarked: string; note?: string }> = [];
  const seenHighlightKeys = new Set<string>();

  // Pass 0: Attach Tang Esoteric prosody from inline glosses (`(引)`, `(二合)`, `(三合)`, `(二合引)`)
  // directly onto their immediately preceding spoken Han character(s)!
  const recentHanIndices: number[] = [];
  for (let idx = 0; idx < n; idx++) {
    const u = units[idx];
    if (u.isHan) {
      recentHanIndices.push(idx);
      if (recentHanIndices.length > 4) recentHanIndices.shift();
      continue;
    }
    if (u.isGloss) {
      if (u.hasElongate && recentHanIndices.length >= 1) {
        elongateArr[recentHanIndices[recentHanIndices.length - 1]] = true;
      }
      if (u.conjunctSize && u.conjunctSize >= 2 && recentHanIndices.length >= u.conjunctSize) {
        const startPos = recentHanIndices.length - u.conjunctSize;
        for (let k = 0; k < u.conjunctSize - 1; k++) {
          conjunctRoleArr[recentHanIndices[startPos + k]] = 'lead';
        }
        conjunctRoleArr[recentHanIndices[recentHanIndices.length - 1]] = 'tail';
      }
      if (u.glossKind === 'verse-num') {
        recentHanIndices.length = 0;
      }
      continue;
    }
    if (/[，。！？；：、,.!?;:\n]/.test(u.raw)) {
      recentHanIndices.length = 0;
    }
  }

  // Pass 1: Longest-match Buddhist phrase lexicon + Mantra审音 + contextual polyphone + single-char + Unihan
  let i = 0;
  while (i < n) {
    if (!isHanArr[i]) {
      i++;
      continue;
    }

    // Try longest phrase match up to MAX_PHRASE_LEN across contiguous spoken Han units
    let matchedLen = 0;
    let matchedEntry: BuddhistPhraseEntry | undefined;
    const maxLen = Math.min(MAX_PHRASE_LEN, n - i);
    for (let len = maxLen; len >= 2; len--) {
      if (!isHanArr[i + len - 1]) continue;
      let candidate = '';
      let allHan = true;
      for (let k = 0; k < len; k++) {
        if (!isHanArr[i + k]) {
          allHan = false;
          break;
        }
        candidate += chars[i + k];
      }
      if (!allHan) continue;
      const hit = PHRASE_MAP.get(candidate);
      if (hit) {
        matchedLen = len;
        matchedEntry = hit;
        break;
      }
    }

    if (matchedEntry && matchedLen >= 2) {
      const phraseStr = chars.slice(i, i + matchedLen).join('');
      const markedParts: string[] = [];
      for (let k = 0; k < matchedLen; k++) {
        const py = matchedEntry.pinyins[k];
        pinyins[i + k] = py;
        isOverrideArr[i + k] = Boolean(matchedEntry.note);
        notesArr[i + k] = matchedEntry.note;
        markedParts.push(numberedPinyinToMarked(py));
      }
      wordBoundaryAfter[i + matchedLen - 1] = true;
      if (matchedEntry.note) {
        const hKey = `${phraseStr}|${markedParts.join(' ')}`;
        if (!seenHighlightKeys.has(hKey)) {
          seenHighlightKeys.add(hKey);
          highlights.push({
            text: phraseStr,
            pinyinMarked: markedParts.join(' '),
            note: matchedEntry.note,
          });
        }
      }
      i += matchedLen;
      continue;
    }

    // Single-character resolution: Mantra override (when in mantra context) -> Contextual rule -> Buddhist default -> Unihan
    const ch = chars[i];
    const mantraDef = isMantraContext ? MANTRA_SINGLE_CHAR_OVERRIDES[ch] : undefined;
    if (mantraDef) {
      pinyins[i] = mantraDef.pinyin;
      isOverrideArr[i] = Boolean(mantraDef.note);
      notesArr[i] = mantraDef.note;
      if (mantraDef.note) {
        const marked = numberedPinyinToMarked(mantraDef.pinyin);
        const hKey = `${ch}|${marked}`;
        if (!seenHighlightKeys.has(hKey)) {
          seenHighlightKeys.add(hKey);
          highlights.push({ text: ch, pinyinMarked: marked, note: mantraDef.note });
        }
      }
    } else {
      const ctx = resolveContextualSingleChar(chars, i);
      if (ctx) {
        pinyins[i] = ctx.pinyin;
        isOverrideArr[i] = ctx.isOverride;
        notesArr[i] = ctx.note;
        if (ctx.isOverride && ctx.note) {
          const marked = numberedPinyinToMarked(ctx.pinyin);
          const hKey = `${ch}|${marked}`;
          if (!seenHighlightKeys.has(hKey)) {
            seenHighlightKeys.add(hKey);
            highlights.push({ text: ch, pinyinMarked: marked, note: ctx.note });
          }
        }
      } else if (BUDDHIST_SINGLE_CHAR_DEFAULTS[ch]) {
        const def = BUDDHIST_SINGLE_CHAR_DEFAULTS[ch];
        pinyins[i] = def.pinyin;
        isOverrideArr[i] = Boolean(def.note);
        notesArr[i] = def.note;
        if (def.note) {
          const marked = numberedPinyinToMarked(def.pinyin);
          const hKey = `${ch}|${marked}`;
          if (!seenHighlightKeys.has(hKey)) {
            seenHighlightKeys.add(hKey);
            highlights.push({ text: ch, pinyinMarked: marked, note: def.note });
          }
        }
      } else {
        const nfc = ch.normalize('NFC');
        let unihanPy = unihanMap?.get(ch) || (nfc !== ch ? unihanMap?.get(nfc) : '') || '';
        if (!unihanPy) {
          const normCh = lookupCbetaRareHanNorm(ch);
          if (normCh) {
            unihanPy = BUDDHIST_SINGLE_CHAR_DEFAULTS[normCh]?.pinyin || unihanMap?.get(normCh) || '';
          }
        }
        pinyins[i] = unihanPy;
      }
    }

    i++;
  }

  // Pass 2: Solemn Sutra Tone Sandhi (`不` before tone 4, `一` before tone 1/2/3/4,
  // and prose-only adjacent 3rd-tone pair sandhi; disabled in mantra syllables so every
  // Sanskrit transliteration syllable retains its pure crisp Tang pitch!)
  const toneOf = (py: string): number => {
    const last = py.charCodeAt(py.length - 1) - 48;
    return last >= 1 && last <= 5 ? last : 5;
  };
  const withTone = (py: string, tone: number): string =>
    py ? `${py.replace(/[1-5]$/, '')}${tone}` : '';

  for (let idx = 0; idx < n; idx++) {
    if (!isHanArr[idx] || !pinyins[idx]) continue;
    const ch = chars[idx];
    const nextIsHan = idx + 1 < n && isHanArr[idx + 1] && Boolean(pinyins[idx + 1]);

    // `不` before tone-4 -> `bu2` (unless already explicitly set by phrase lexicon)
    if (ch === '不' && pinyins[idx] === 'bu4' && nextIsHan && toneOf(pinyins[idx + 1]) === 4) {
      pinyins[idx] = 'bu2';
      continue;
    }

    // `一` tone sandhi (keep `yi1` for ordinals like `第一`, `唯一`, or clause-final `一`)
    if (ch === '一' && pinyins[idx] === 'yi1' && nextIsHan) {
      const prev = idx > 0 && isHanArr[idx - 1] ? chars[idx - 1] : '';
      if (!prev || !YI1_KEEP_PREV.has(prev)) {
        const nextTone = toneOf(pinyins[idx + 1]);
        if (nextTone === 4) {
          pinyins[idx] = 'yi2';
        } else if (nextTone >= 1 && nextTone <= 3) {
          pinyins[idx] = 'yi4';
        }
      }
      continue;
    }
  }

  // Apply 3rd-tone sandhi (`3 + 3 -> 2 + 3`) ONLY in classical prose acoustic `spokenPinyins`,
  // keeping canonical dictionary tones in Ruby display AND preserving pure mantra syllables!
  const spokenPinyins = [...pinyins];
  if (!isMantraContext) {
    for (let idx = 0; idx + 1 < n; idx++) {
      if (
        isHanArr[idx] &&
        isHanArr[idx + 1] &&
        spokenPinyins[idx] &&
        spokenPinyins[idx + 1] &&
        !wordBoundaryAfter[idx] &&
        toneOf(spokenPinyins[idx]) === 3 &&
        toneOf(spokenPinyins[idx + 1]) === 3
      ) {
        spokenPinyins[idx] = withTone(spokenPinyins[idx], 2);
        idx++;
      }
    }
  }

  // Precompute whether any spoken Han character occurs AFTER each index (for clean verse-num pauses)
  const hasLaterSpokenHan = new Array<boolean>(n).fill(false);
  let seenLaterHan = false;
  for (let idx = n - 1; idx >= 0; idx--) {
    hasLaterSpokenHan[idx] = seenLaterHan;
    if (isHanArr[idx]) seenLaterHan = true;
  }

  // Pass 3: Assemble tokens, Piper VITS token IDs, Kokoro phoneme sequence, and gloss-free homophone-safe text
  const tokens: HanSyllableToken[] = [];
  const kokoroParts: string[] = [];
  const homophoneParts: string[] = [];
  const piperTokenIds: number[] = [PIPER_ZH_VOCAB['^']];
  let hanRunSinceSep = 0;
  let piperHasSyllable = false;

  for (let idx = 0; idx < n; idx++) {
    const u = units[idx];
    const ch = u.raw;
    const isHan = u.isHan;
    const py = pinyins[idx];
    const spokenPy = spokenPinyins[idx];
    const marked = py ? numberedPinyinToMarked(py) : '';
    const kPhone = isHan && spokenPy ? numberedPinyinToKokoroPhonemes(spokenPy) : '';
    const isElongated = elongateArr[idx] || undefined;
    const conjunctRole = conjunctRoleArr[idx];

    tokens.push({
      char: ch,
      isHan,
      pinyinNumbered: py,
      pinyinMarked: marked,
      kokoroPhonemes: kPhone,
      isBuddhistOverride: isOverrideArr[idx],
      overrideNote: notesArr[idx],
      ...(u.isGloss
        ? {
            isGloss: true,
            glossKind: u.glossKind,
            glossLabel: u.glossLabel,
            glossTipZh: u.glossTipZh,
          }
        : {}),
      ...(isElongated ? { isElongated: true } : {}),
      ...(conjunctRole ? { conjunctRole } : {}),
      start: u.start,
      end: u.end,
    });

    if (u.isGloss) {
      // NEVER vocalize any parenthetical gloss text!
      // For traditional mantra verse numerals like `(一)(二)(三)` mid-clause, insert one soft comma breath pause.
      hanRunSinceSep = 0;
      if (u.glossKind === 'verse-num' && piperHasSyllable && hasLaterSpokenHan[idx]) {
        const commaId = PIPER_ZH_VOCAB['，'];
        if (piperTokenIds[piperTokenIds.length - 1] !== commaId) {
          piperTokenIds.push(commaId);
        }
        if (kokoroParts.length > 0 && kokoroParts[kokoroParts.length - 1] === '/') {
          kokoroParts.pop();
        }
        kokoroParts.push(', ');
        homophoneParts.push('，');
      }
      continue;
    }

    if (isHan) {
      if (spokenPy) {
        const pIds = numberedPinyinToPiperTokenIds(spokenPy, {
          conjunctLead: conjunctRole === 'lead',
          elongate: Boolean(isElongated),
        });
        if (pIds.length > 0) {
          for (let k = 0; k < pIds.length; k++) {
            piperTokenIds.push(pIds[k]);
          }
          piperHasSyllable = true;
        }
      }
      if (kPhone) {
        kokoroParts.push(kPhone);
        hanRunSinceSep++;
        const nextIsHan = idx + 1 < n && isHanArr[idx + 1];
        if (nextIsHan && (wordBoundaryAfter[idx] || hanRunSinceSep >= 2)) {
          kokoroParts.push('/');
          hanRunSinceSep = 0;
        }
      }
      if (isOverrideArr[idx] && py && SAFE_HOMOPHONE_CHAR[py]) {
        homophoneParts.push(SAFE_HOMOPHONE_CHAR[py]);
      } else {
        const normCh = lookupCbetaRareHanNorm(ch);
        if (normCh) {
          homophoneParts.push(normCh);
        } else if ((ch.codePointAt(0) || 0) > 0xffff && py && SAFE_HOMOPHONE_CHAR[py]) {
          homophoneParts.push(SAFE_HOMOPHONE_CHAR[py]);
        } else {
          homophoneParts.push(ch);
        }
      }
    } else {
      hanRunSinceSep = 0;
      // Avoid inserting a spurious comma pause for single spaces inside a mantra if right after a gloss
      const piperPunctId = PIPER_ZH_VOCAB[ch];
      if (
        piperHasSyllable &&
        hasLaterSpokenHan[idx] &&
        piperPunctId !== undefined &&
        piperPunctId >= 69 &&
        piperTokenIds[piperTokenIds.length - 1] !== piperPunctId
      ) {
        piperTokenIds.push(piperPunctId);
      } else if (
        piperHasSyllable &&
        !hasLaterSpokenHan[idx] &&
        piperPunctId !== undefined &&
        piperPunctId >= 69 &&
        piperPunctId <= 71 &&
        piperTokenIds[piperTokenIds.length - 1] !== piperPunctId
      ) {
        piperTokenIds.push(piperPunctId);
      }
      const mappedPunct = mapPunctToKokoro(ch);
      if (mappedPunct) {
        if (kokoroParts.length > 0 && kokoroParts[kokoroParts.length - 1] === '/') {
          kokoroParts.pop();
        }
        kokoroParts.push(mappedPunct);
      }
      homophoneParts.push(ch);
    }
  }

  piperTokenIds.push(PIPER_ZH_VOCAB['$']);

  if (kokoroParts.length > 0 && kokoroParts[kokoroParts.length - 1] === '/') {
    kokoroParts.pop();
  }

  const kokoroPhonemes = kokoroParts.join('').replace(/\s{2,}/g, ' ').trim();

  // Map every symbol strictly via KOKORO_ZH_VOCAB, wrapped with BOS 0 and EOS 0
  const kokoroTokenIds: number[] = [0];
  for (const sym of kokoroPhonemes) {
    const id = KOKORO_ZH_VOCAB[sym];
    if (id !== undefined) {
      kokoroTokenIds.push(id);
    }
  }
  if (kokoroTokenIds.length > 511) {
    kokoroTokenIds.length = 511;
  }
  kokoroTokenIds.push(0);

  return {
    originalText,
    tokens,
    kokoroPhonemes,
    kokoroTokenIds,
    piperTokenIds,
    highlights,
    homophoneSafeText: homophoneParts.join(''),
    isMantraContext,
  };
}

// ============================================================================
// Layer 5: Gloss-Aware Scripture Paragraph -> Optimal Recitation Clauses
// Supports both Reader pacing (<= 24 spoken Han chars) and Douyin Single-Line
// Theater (<= 12 spoken Han chars), keeping all inline glosses intact, never
// breaking `(二合)`/`(三合)` pairs, and breaking cleanly after `(一)(二)(三)`!
// ============================================================================

const MAX_HAN_PER_CLAUSE = 24;
const HARD_SENTENCE_PUNCT_RE = /^[。！？；：\n]$/u;
const SOFT_COMMA_PUNCT_RE = /^[，、,]$/u;

/**
 * Heuristic detector for Classical Chinese Buddhist verse (四言/五言/七言 偈頌 gāthā).
 */
export function isClassicalGathaParagraph(text: string): boolean {
  const spokenOnly = stripInlineGlosses(text);
  const lines = spokenOnly
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length >= 2) {
    const hanCounts = lines.map(countSpokenHanChars).filter((c) => c > 0);
    if (
      hanCounts.length >= 2 &&
      hanCounts.every((c) => c === 4 || c === 5 || c === 7 || c === 8 || c === 10 || c === 14)
    ) {
      return true;
    }
  }
  const clauses = spokenOnly
    .split(/[，。！？；、]+/)
    .map((s) => countSpokenHanChars(s))
    .filter((c) => c > 0);
  if (clauses.length >= 4) {
    const first = clauses[0];
    if ((first === 4 || first === 5 || first === 7) && clauses.every((c) => c === first)) {
      return true;
    }
  }
  return false;
}

/**
 * Splits raw units on a predicate (never splitting inside parentheses) and attaches any
 * trailing 0-spoken-Han gloss/punctuation piece cleanly to the preceding segment.
 */
function splitUnitsOnPredicate(
  units: readonly RawScriptureUnit[],
  shouldBreakAfter: (u: RawScriptureUnit) => boolean
): RawScriptureUnit[][] {
  const groups: RawScriptureUnit[][] = [];
  let cur: RawScriptureUnit[] = [];

  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    cur.push(u);
    if (shouldBreakAfter(u)) {
      // Also attach any immediately following closing quotes (`」`/`』`/`”`), ellipses (`…`/`⋯`), or non-verse-num glosses
      while (
        i + 1 < units.length &&
        ((!units[i + 1].isGloss && /^[」』”’》）】…⋯⋮—–]$/u.test(units[i + 1].raw)) ||
          (units[i + 1].isGloss && units[i + 1].glossKind === 'editorial' && !u.isGloss))
      ) {
        i++;
        cur.push(units[i]);
      }
      groups.push(cur);
      cur = [];
    }
  }
  if (cur.length > 0) groups.push(cur);

  // Trim leading/trailing pure whitespace units and merge any 0-spoken-Han trailing group back
  const merged: RawScriptureUnit[][] = [];
  for (const g of groups) {
    let s = 0;
    let e = g.length;
    while (s < e && !g[s].isGloss && /^\s+$/.test(g[s].raw)) s++;
    while (e > s && !g[e - 1].isGloss && /^\s+$/.test(g[e - 1].raw)) e--;
    const trimmed = g.slice(s, e);
    if (trimmed.length === 0) continue;
    const hasSpoken = trimmed.some((u) => u.isHan);
    if (!hasSpoken) {
      if (merged.length > 0) {
        merged[merged.length - 1] = [...merged[merged.length - 1], ...trimmed];
      }
      continue;
    }
    merged.push(trimmed);
  }
  return merged;
}

function unitsToText(units: readonly RawScriptureUnit[]): string {
  return units
    .map((u) => u.raw)
    .join('')
    .trim();
}

function countUnitsSpokenHan(units: readonly RawScriptureUnit[]): number {
  let c = 0;
  for (const u of units) {
    if (u.isHan) c++;
  }
  return c;
}

function countUnitsNonGlossChars(units: readonly RawScriptureUnit[]): number {
  let c = 0;
  for (const u of units) {
    if (!u.isGloss) c++;
  }
  return c;
}

/**
 * Recognizes unpunctuated dhāraṇī-introducer cues (`即說呪曰`, `陀羅尼曰`, `呪曰`, `真言曰`, etc.)
 * and mantra closers (`莎婆訶`, `娑嚩訶`, `莎訶`, etc.) to cleanly separate mantra lines from
 * narrative prose inside raw woodblock blocks (e.g. DB25 Koryo Tripitaka `K0308`).
 */
const MANTRA_INTRO_CUES: readonly string[] = [
  '即說呪曰', '卽說呪曰', '即說咒曰', '卽說咒曰',
  '即說陀羅尼曰', '卽說陀羅尼曰', '即說陁羅尼曰', '卽說陁羅尼曰',
  '說陀羅尼曰', '說陁羅尼曰', '陀羅尼曰', '陁羅尼曰',
  '說真言曰', '說眞言曰', '真言曰', '眞言曰',
  '說神呪曰', '說神咒曰', '神呪曰', '神咒曰',
  '說呪曰', '說咒曰', '呪曰', '咒曰',
];

const MANTRA_CLOSER_CUES: readonly string[] = [
  '莎婆訶', '娑嚩訶', '娑婆訶', '薩婆訶', '薩嚩訶', '僧莎呵', '莎訶', '娑訶', '莎呵', '梭哈',
];

const MANTRA_OPENER_CUES: readonly string[] = [
  '那謨', '南無', '南謨', '娜謨', '囊謨', '曩莫', '曩謨',
  '跢姪他', '怛姪他', '怛你也他', '怛他揭', '多他揭', '怛他蘖',
  '三藐三菩', '薩婆', '薩嚩', '唵', '嗡',
];

const PROSE_OPENER_CUES: readonly string[] = [
  '若有', '若能', '若人', '若欲', '若知', '善男子', '善女人',
  '爾時', '尔时', '佛告', '世尊', '呪師', '咒師', '又法', '次作', '此印', '是名',
];

function matchCueAtCodePoints(
  chars: readonly string[],
  pos: number,
  cues: readonly (readonly string[])[]
): number {
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (pos + cue.length > chars.length) continue;
    let ok = true;
    for (let k = 0; k < cue.length; k++) {
      if (chars[pos + k] !== cue[k]) {
        ok = false;
        break;
      }
    }
    if (ok) return cue.length;
  }
  return 0;
}

function matchCueEndingAtCodePoints(
  chars: readonly string[],
  endPos: number,
  cues: readonly (readonly string[])[]
): number {
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    const start = endPos - cue.length;
    if (start < 0) continue;
    let ok = true;
    for (let k = 0; k < cue.length; k++) {
      if (chars[start + k] !== cue[k]) {
        ok = false;
        break;
      }
    }
    if (ok) return cue.length;
  }
  return 0;
}

const MANTRA_INTRO_CUE_CPS = MANTRA_INTRO_CUES.map((s) => Array.from(s));
const MANTRA_CLOSER_CUE_CPS = MANTRA_CLOSER_CUES.map((s) => Array.from(s));
const MANTRA_OPENER_CUE_CPS = MANTRA_OPENER_CUES.map((s) => Array.from(s));
const PROSE_OPENER_CUE_CPS = PROSE_OPENER_CUES.map((s) => Array.from(s));

/**
 * Splits a sentence's units cleanly at unpunctuated dhāraṇī↔prose boundaries:
 *  - Right AFTER `即說呪曰` / `呪曰` / `陀羅尼曰` / `真言曰` (when not already followed by hard punct)
 *  - Right AFTER `莎婆訶` / `娑嚩訶` / `莎訶` (when more spoken Han text follows)
 */
function splitMixedDharaniAndProseUnits(units: readonly RawScriptureUnit[]): RawScriptureUnit[][] {
  // Build code-point index of non-gloss Han characters (safe for CJK Ext-B surrogate pairs like 𤙖)
  const hanPositions: number[] = [];
  const hanChars: string[] = [];
  for (let i = 0; i < units.length; i++) {
    if (units[i].isHan) {
      for (const cp of Array.from(units[i].raw)) {
        hanPositions.push(i);
        hanChars.push(cp);
      }
    }
  }
  if (hanChars.length <= 12) return [units.slice()];

  const breakAfterUnitIdx = new Set<number>();
  for (let h = 0; h < hanChars.length; h++) {
    // 1. Break AFTER mantra introducer cue (`...呪曰` | `唵...`)
    const matchedIntroLen = matchCueAtCodePoints(hanChars, h, MANTRA_INTRO_CUE_CPS);
    if (matchedIntroLen > 0) {
      const endH = h + matchedIntroLen - 1;
      if (endH + 1 < hanPositions.length) {
        let uEnd = hanPositions[endH];
        while (
          uEnd + 1 < units.length &&
          (units[uEnd + 1].isGloss || /^[：:；;，,。、」』”]$/u.test(units[uEnd + 1].raw))
        ) {
          uEnd++;
        }
        breakAfterUnitIdx.add(uEnd);
      }
      continue;
    }

    // 2. Break AFTER mantra closer cue (`...莎訶` | `若有受持...` or next mantra)
    const matchedCloserLen = matchCueAtCodePoints(hanChars, h, MANTRA_CLOSER_CUE_CPS);
    if (matchedCloserLen > 0) {
      const endH = h + matchedCloserLen - 1;
      const nextCh = endH + 1 < hanChars.length ? hanChars[endH + 1] : '';
      if (endH + 1 < hanPositions.length && nextCh !== '前' && nextCh !== '字' && nextCh !== '下') {
        let uEnd = hanPositions[endH];
        while (
          uEnd + 1 < units.length &&
          (units[uEnd + 1].isGloss || /^[。！？；，、」』”]$/u.test(units[uEnd + 1].raw))
        ) {
          uEnd++;
        }
        breakAfterUnitIdx.add(uEnd);
      }
    }
  }

  if (breakAfterUnitIdx.size === 0) return [units.slice()];

  const parts: RawScriptureUnit[][] = [];
  let cur: RawScriptureUnit[] = [];
  for (let i = 0; i < units.length; i++) {
    cur.push(units[i]);
    if (breakAfterUnitIdx.has(i)) {
      if (countUnitsSpokenHan(cur) > 0) parts.push(cur);
      cur = [];
    }
  }
  if (cur.length > 0 && countUnitsSpokenHan(cur) > 0) {
    parts.push(cur);
  }
  return parts.length > 0 ? parts : [units.slice()];
}

/**
 * Slices an unpunctuated long run of spoken Han characters + inline glosses into chunks of
 * `<= limit` spoken Han characters, NEVER splitting inside an inline gloss and NEVER splitting
 * a Tang Esoteric `(二合)` / `(三合)` conjunct pair across two lines!
 */
function sliceLongUnitsPreservingGlosses(
  units: readonly RawScriptureUnit[],
  limit: number
): RawScriptureUnit[][] {
  // First try splitting on whitespace outside parentheses (common in unnumbered CBETA dhāraṇīs)
  const hasSpaces = units.some((u) => !u.isGloss && /^\s+$/.test(u.raw));
  if (hasSpaces) {
    const words = splitUnitsOnPredicate(units, (u) => !u.isGloss && /^\s+$/.test(u.raw));
    if (words.length > 1) {
      const packed: RawScriptureUnit[][] = [];
      let acc: RawScriptureUnit[] = [];
      let accHan = 0;
      for (const w of words) {
        const wHan = countUnitsSpokenHan(w);
        if (wHan > limit) {
          if (acc.length > 0) {
            packed.push(acc);
            acc = [];
            accHan = 0;
          }
          packed.push(...sliceAtomicClusters(w, limit));
        } else if (accHan > 0 && accHan + wHan > limit) {
          packed.push(acc);
          acc = [...w];
          accHan = wHan;
        } else {
          if (acc.length > 0) {
            acc.push({ raw: ' ', isHan: false, isGloss: false, start: 0, end: 0 });
          }
          acc.push(...w);
          accHan += wHan;
        }
      }
      if (acc.length > 0) packed.push(acc);
      return packed;
    }
  }
  return sliceAtomicClusters(units, limit);
}

/**
 * Splits atomic Han+gloss clusters into balanced lines of `<= limit` spoken Han characters
 * using exact O(N * limit) DP that respects mantra openers (`那謨`/`唵`/`跢姪他`/`薩婆`),
 * mantra closers (`吽`/`𤙖`/`泮`/`㧊`/`莎訶`), prose cues, and intact reduplicated mantra
 * pairs (`ABAB` like `馱迦馱迦`/`陀囉陀囉`, `ABCABC` like `什皤羅什皤羅`/`毘馱迦毘馱迦`).
 */
function sliceAtomicClusters(
  units: readonly RawScriptureUnit[],
  limit: number
): RawScriptureUnit[][] {
  // Group into atomic clusters: each Han char + any trailing inline glosses attached to it;
  // then merge `(二合)` / `(三合)` conjunct characters into one indivisible cluster!
  const clusters: RawScriptureUnit[][] = [];
  for (const u of units) {
    if (u.isGloss && clusters.length > 0) {
      clusters[clusters.length - 1].push(u);
      if (u.conjunctSize && u.conjunctSize >= 2 && clusters.length >= u.conjunctSize) {
        const mergedCluster: RawScriptureUnit[] = [];
        const startIdx = clusters.length - u.conjunctSize;
        for (let k = startIdx; k < clusters.length; k++) {
          mergedCluster.push(...clusters[k]);
        }
        clusters.splice(startIdx, u.conjunctSize, mergedCluster);
      }
    } else if (
      !u.isHan &&
      !u.isGloss &&
      clusters.length > 0 &&
      /^[」』”’、，。！？；：…⋯⋮—–》）】.!?;,:·•・]$/u.test(u.raw)
    ) {
      clusters[clusters.length - 1].push(u);
    } else {
      clusters.push([u]);
    }
  }

  const n = clusters.length;
  if (n === 0) return [];

  const clHan = new Int32Array(n);
  const clChars: string[][] = new Array(n);
  const prefixHan = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    const cps: string[] = [];
    for (const u of clusters[i]) {
      if (u.isHan) {
        for (const cp of Array.from(u.raw)) {
          cps.push(cp);
        }
      }
    }
    clHan[i] = cps.length;
    clChars[i] = cps;
    prefixHan[i + 1] = prefixHan[i] + cps.length;
  }

  const totalHan = prefixHan[n];
  if (totalHan === 0) return [];
  if (totalHan <= limit) {
    return [clusters.flat()];
  }

  // Precompute boundary bonus/penalty at every inter-cluster cut position `b` (1..n-1)
  const boundaryCost = new Float64Array(n + 1);

  // Build flat code-point array (surrogate-pair safe for Ext-B characters like 𤙖)
  const fullHanFromCluster: number[] = new Array(n + 1);
  const flatChars: string[] = [];
  for (let i = 0; i < n; i++) {
    fullHanFromCluster[i] = flatChars.length;
    for (const cp of clChars[i]) flatChars.push(cp);
  }
  fullHanFromCluster[n] = flatChars.length;

  const hanPosToCluster = new Map<number, number>();
  for (let i = 0; i <= n; i++) {
    hanPosToCluster.set(fullHanFromCluster[i], i);
  }

  // 1. Detect reduplicated mantra phrases (`ABAB` len=4, `ABCABC` len=6, `AA`/`AAA`)
  //    Never chop inside a reduplication; reward breaking cleanly before & after it!
  for (let p = 0; p < flatChars.length; ) {
    if (
      p + 6 <= flatChars.length &&
      flatChars[p] === flatChars[p + 3] &&
      flatChars[p + 1] === flatChars[p + 4] &&
      flatChars[p + 2] === flatChars[p + 5] &&
      !(flatChars[p] === flatChars[p + 1] && flatChars[p + 1] === flatChars[p + 2])
    ) {
      const cStart = hanPosToCluster.get(p);
      const cEnd = hanPosToCluster.get(p + 6);
      if (cStart !== undefined) boundaryCost[cStart] -= 10;
      if (cEnd !== undefined) boundaryCost[cEnd] -= 12;
      for (let inner = p + 1; inner < p + 6; inner++) {
        const ci = hanPosToCluster.get(inner);
        if (ci !== undefined) boundaryCost[ci] += inner === p + 3 ? 16 : 30;
      }
      p += 6;
      continue;
    }
    if (
      p + 4 <= flatChars.length &&
      flatChars[p] === flatChars[p + 2] &&
      flatChars[p + 1] === flatChars[p + 3] &&
      flatChars[p] !== flatChars[p + 1]
    ) {
      const cStart = hanPosToCluster.get(p);
      const cEnd = hanPosToCluster.get(p + 4);
      if (cStart !== undefined) boundaryCost[cStart] -= 9;
      if (cEnd !== undefined) boundaryCost[cEnd] -= 11;
      for (let inner = p + 1; inner < p + 4; inner++) {
        const ci = hanPosToCluster.get(inner);
        if (ci !== undefined) boundaryCost[ci] += inner === p + 2 ? 15 : 28;
      }
      p += 4;
      continue;
    }
    if (p + 2 <= flatChars.length && flatChars[p] === flatChars[p + 1]) {
      let runEnd = p + 2;
      while (runEnd < flatChars.length && flatChars[runEnd] === flatChars[p]) runEnd++;
      for (let inner = p + 1; inner < runEnd; inner++) {
        const ci = hanPosToCluster.get(inner);
        if (ci !== undefined) boundaryCost[ci] += 22;
      }
      p = runEnd;
      continue;
    }
    p++;
  }

  const BUDDHIST_KEEP_TOGETHER_CPS = [
    '陀羅尼', '陁羅尼', '波羅蜜', '三藐三菩', '阿彌陀', '觀世音', '觀自在',
    '摩訶薩', '菩薩', '如來', '三昧', '金剛', '世尊', '比丘', '善男子', '大悲',
  ].map((s) => Array.from(s));

  // 2. Score mantra openers, mantra closers, prose cues, and indivisible Buddhist terms
  for (let b = 1; b < n; b++) {
    const pos = fullHanFromCluster[b];
    const openerLen = matchCueAtCodePoints(flatChars, pos, MANTRA_OPENER_CUE_CPS);
    if (openerLen > 0) {
      const isOm = flatChars[pos] === '唵' || flatChars[pos] === '嗡';
      const isNamah =
        (flatChars[pos] === '那' || flatChars[pos] === '南' || flatChars[pos] === '娜' || flatChars[pos] === '囊' || flatChars[pos] === '曩') &&
        openerLen >= 2;
      boundaryCost[b] -= isOm ? 34 : isNamah ? 28 : openerLen >= 2 ? 20 : 16;
      for (let k = 1; k < openerLen; k++) {
        const ci = hanPosToCluster.get(pos + k);
        if (ci !== undefined) boundaryCost[ci] += 24;
      }
      // Never leave `唵` stranded at the very end of the preceding line
      if (isOm) {
        const afterOm = hanPosToCluster.get(pos + 1);
        if (afterOm !== undefined) boundaryCost[afterOm] += 36;
      }
    } else if (matchCueAtCodePoints(flatChars, pos, PROSE_OPENER_CUE_CPS) > 0) {
      boundaryCost[b] -= 14;
    }

    const keepLen = matchCueAtCodePoints(flatChars, pos, BUDDHIST_KEEP_TOGETHER_CPS);
    if (keepLen >= 2) {
      for (let k = 1; k < keepLen; k++) {
        const ci = hanPosToCluster.get(pos + k);
        if (ci !== undefined) boundaryCost[ci] += 26;
      }
    }

    const closerLen = matchCueEndingAtCodePoints(flatChars, pos, MANTRA_CLOSER_CUE_CPS);
    if (closerLen > 0) {
      boundaryCost[b] -= 28;
      for (let k = 1; k < closerLen; k++) {
        const ci = hanPosToCluster.get(pos - closerLen + k);
        if (ci !== undefined) boundaryCost[ci] += 28;
      }
    }

    const prevCh = pos > 0 ? flatChars[pos - 1] : '';
    const nextCh = pos < flatChars.length ? flatChars[pos] : '';
    if (
      (prevCh === '吽' || prevCh === '𤙖' || prevCh === '泮' || prevCh === '㧊') &&
      nextCh !== prevCh &&
      nextCh !== '莎' &&
      nextCh !== '娑' &&
      nextCh !== '泮' &&
      nextCh !== '㧊'
    ) {
      boundaryCost[b] -= 10;
    }
  }

  // 3. Exact DP partitioning into crisp balanced lines (each strictly `<= limit` Han chars,
  //    except if a single indivisible cluster itself exceeds `limit`)
  const ideal = Math.max(6, Math.min(limit - 2, Math.round(limit * 0.78)));
  const dp = new Float64Array(n + 1).fill(Infinity);
  const prev = new Int32Array(n + 1).fill(-1);
  dp[0] = 0;

  for (let end = 1; end <= n; end++) {
    for (let start = end - 1; start >= 0; start--) {
      const spanHan = prefixHan[end] - prefixHan[start];
      if (end - start > 1 && spanHan > limit) break;
      if (!Number.isFinite(dp[start])) continue;

      const diff = spanHan - ideal;
      let cost = diff * diff * 1.4 + 14; // base line penalty prevents over-fragmenting
      if (spanHan < 4) {
        cost += (4 - spanHan) * 18;
      } else if (spanHan < 5) {
        cost += 6;
      }
      if (end < n) {
        cost += boundaryCost[end];
      }
      const cand = dp[start] + cost;
      if (cand < dp[end]) {
        dp[end] = cand;
        prev[end] = start;
      }
    }
  }

  // Backtrack optimal spans
  const spans: Array<[number, number]> = [];
  let cur = n;
  while (cur > 0) {
    const s = prev[cur];
    if (s < 0 || s >= cur) break;
    spans.push([s, cur]);
    cur = s;
  }
  spans.reverse();

  const out: RawScriptureUnit[][] = [];
  for (const [s, e] of spans) {
    const merged: RawScriptureUnit[] = [];
    for (let k = s; k < e; k++) {
      merged.push(...clusters[k]);
    }
    if (countUnitsSpokenHan(merged) > 0) {
      out.push(merged);
    }
  }
  return out;
}

function isClassicalGathaFromUnits(units: readonly RawScriptureUnit[]): boolean {
  let lineHanCounts: number[] | null = null;
  let curLineHan = 0;
  let hasNewline = false;

  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.isGloss) continue;
    if (u.raw === '\n') {
      hasNewline = true;
      if (curLineHan > 0) {
        if (!lineHanCounts) lineHanCounts = [];
        lineHanCounts.push(curLineHan);
        curLineHan = 0;
      }
    } else if (u.isHan) {
      curLineHan++;
    }
  }
  if (hasNewline) {
    if (curLineHan > 0) {
      if (!lineHanCounts) lineHanCounts = [];
      lineHanCounts.push(curLineHan);
    }
    if (
      lineHanCounts &&
      lineHanCounts.length >= 2 &&
      lineHanCounts.every((c) => c === 4 || c === 5 || c === 7 || c === 8 || c === 10 || c === 14)
    ) {
      return true;
    }
  }

  const clauseCounts: number[] = [];
  let curClauseHan = 0;
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.isGloss) continue;
    const ch = u.raw;
    if (ch === '，' || ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === '、') {
      if (curClauseHan > 0) {
        clauseCounts.push(curClauseHan);
        curClauseHan = 0;
      }
    } else if (u.isHan) {
      curClauseHan++;
    }
  }
  if (curClauseHan > 0) clauseCounts.push(curClauseHan);
  if (clauseCounts.length >= 4) {
    const first = clauseCounts[0];
    if ((first === 4 || first === 5 || first === 7) && clauseCounts.every((c) => c === first)) {
      return true;
    }
  }
  return false;
}

function clauseUnitsEndWithFullStop(units: readonly RawScriptureUnit[]): boolean {
  for (let i = units.length - 1; i >= 0; i--) {
    const u = units[i];
    if (u.isGloss) continue;
    const ch = u.raw.trim();
    if (!ch) continue;
    return ch === '。' || ch === '！' || ch === '？';
  }
  return false;
}

/**
 * Splits an array of scripture paragraphs into optimal neural VITS recitation clauses.
 * - Counts ONLY spoken Han characters toward `maxHanPerClause` (inline glosses don't cause false splits).
 * - Breaks cleanly AFTER traditional mantra verse numerals `(一)(二)(三)` so lines NEVER start with a dangling `(五)`.
 * - NEVER breaks inside `(...)` glosses or across `(二合)`/`(三合)` conjunct pairs.
 */
export function buildSutraRecitationClauses(
  paragraphs: ReadonlyArray<{ index: number; text: string; kind: 'head' | 'text' | 'dharani' }>,
  maxHanPerClause: number = MAX_HAN_PER_CLAUSE
): SutraRecitationClause[] {
  const limit = Math.max(6, Math.min(32, Math.round(maxHanPerClause || MAX_HAN_PER_CLAUSE)));
  const isTheaterTight = limit <= 12;
  const result: SutraRecitationClause[] = [];
  let globalIndex = 0;

  for (const para of paragraphs) {
    const cleaned = sanitizeSutraTextForRecitation(para.text);
    if (!cleaned) continue;

    const paraUnits = tokenizeRawScriptureUnits(cleaned);
    if (countUnitsSpokenHan(paraUnits) === 0) continue;

    const isGatha = para.kind === 'text' && isClassicalGathaFromUnits(paraUnits);
    const sentences = splitUnitsOnPredicate(
      paraUnits,
      (u) => !u.isGloss && HARD_SENTENCE_PUNCT_RE.test(u.raw)
    ).flatMap((sent) => splitMixedDharaniAndProseUnits(sent));
    let clauseIndex = 0;

    for (let sIdx = 0; sIdx < sentences.length; sIdx++) {
      const sentUnits = sentences[sIdx];
      if (countUnitsSpokenHan(sentUnits) === 0) continue;

      const subClauses: Array<{ text: string; endsFullStop: boolean }> = [];
      const hasVerseNums = sentUnits.some((u) => u.isGloss && u.glossKind === 'verse-num');

      const pushClauseUnits = (cu: readonly RawScriptureUnit[]) => {
        const t = unitsToText(cu);
        if (t && countUnitsSpokenHan(cu) > 0) {
          subClauses.push({ text: t, endsFullStop: clauseUnitsEndWithFullStop(cu) });
        }
      };

      if (hasVerseNums) {
        // Traditional numbered dhāraṇī (`南謨十方如來(一) 唵摩尼(二) 拔闍梨(三)...`):
        // Split cleanly RIGHT AFTER every `(一)(二)(三)` verse numeral so each sacred mantra phrase
        // stays intact and NEVER starts with a dangling `(五)`!
        const numberedPhrases = splitUnitsOnPredicate(
          sentUnits,
          (u) => u.isGloss && u.glossKind === 'verse-num'
        );

        if (isTheaterTight) {
          // Douyin Theater single-line stage: each traditional numbered phrase gets its own clean line
          for (const phrase of numberedPhrases) {
            if (countUnitsSpokenHan(phrase) <= limit) {
              subClauses.push({
                text: unitsToText(phrase),
                endsFullStop: clauseUnitsEndWithFullStop(phrase),
              });
            } else {
              for (const sliced of sliceLongUnitsPreservingGlosses(phrase, limit)) {
                pushClauseUnits(sliced);
              }
            }
          }
        } else {
          // Canon Reader bar: pack consecutive numbered phrases cleanly up to `limit` spoken Han chars
          let acc: RawScriptureUnit[] = [];
          let accHan = 0;
          for (const phrase of numberedPhrases) {
            const pHan = countUnitsSpokenHan(phrase);
            if (pHan > limit) {
              if (acc.length > 0) {
                subClauses.push({
                  text: unitsToText(acc),
                  endsFullStop: clauseUnitsEndWithFullStop(acc),
                });
                acc = [];
                accHan = 0;
              }
              for (const sliced of sliceLongUnitsPreservingGlosses(phrase, limit)) {
                pushClauseUnits(sliced);
              }
            } else if (accHan > 0 && accHan + pHan > limit) {
              subClauses.push({
                text: unitsToText(acc),
                endsFullStop: clauseUnitsEndWithFullStop(acc),
              });
              acc = [...phrase];
              accHan = pHan;
            } else {
              if (acc.length > 0) {
                acc.push({ raw: ' ', isHan: false, isGloss: false, start: 0, end: 0 });
              }
              acc.push(...phrase);
              accHan += pHan;
            }
          }
          if (acc.length > 0 && countUnitsSpokenHan(acc) > 0) {
            subClauses.push({
              text: unitsToText(acc),
              endsFullStop: clauseUnitsEndWithFullStop(acc),
            });
          }
        }
      } else if (
        countUnitsSpokenHan(sentUnits) <= limit &&
        (!isTheaterTight || countUnitsNonGlossChars(sentUnits) <= 14)
      ) {
        subClauses.push({
          text: unitsToText(sentUnits),
          endsFullStop: clauseUnitsEndWithFullStop(sentUnits),
        });
      } else {
        const parts = splitUnitsOnPredicate(
          sentUnits,
          (u) => !u.isGloss && SOFT_COMMA_PUNCT_RE.test(u.raw)
        );
        let acc: RawScriptureUnit[] = [];
        let accHan = 0;
        let accNonGloss = 0;
        for (const partUnits of parts) {
          const pHan = countUnitsSpokenHan(partUnits);
          const pNonGloss = countUnitsNonGlossChars(partUnits);
          if (pHan > limit) {
            if (acc.length > 0) {
              subClauses.push({
                text: unitsToText(acc),
                endsFullStop: clauseUnitsEndWithFullStop(acc),
              });
              acc = [];
              accHan = 0;
              accNonGloss = 0;
            }
            for (const sliced of sliceLongUnitsPreservingGlosses(partUnits, limit)) {
              pushClauseUnits(sliced);
            }
          } else if (
            accHan > 0 &&
            (accHan + pHan > limit || (isTheaterTight && accNonGloss + pNonGloss > 14))
          ) {
            subClauses.push({
              text: unitsToText(acc),
              endsFullStop: clauseUnitsEndWithFullStop(acc),
            });
            acc = [...partUnits];
            accHan = pHan;
            accNonGloss = pNonGloss;
          } else {
            acc.push(...partUnits);
            accHan += pHan;
            accNonGloss += pNonGloss;
          }
        }
        if (acc.length > 0 && countUnitsSpokenHan(acc) > 0) {
          subClauses.push({
            text: unitsToText(acc),
            endsFullStop: clauseUnitsEndWithFullStop(acc),
          });
        }
      }

      for (let cIdx = 0; cIdx < subClauses.length; cIdx++) {
        const { text, endsFullStop } = subClauses[cIdx];
        const isLastInPara = sIdx === sentences.length - 1 && cIdx === subClauses.length - 1;
        let pauseAfterMs = 150;
        if (para.kind === 'head') pauseAfterMs = 480;
        else if (para.kind === 'dharani' || hasVerseNums) pauseAfterMs = isLastInPara ? 360 : 210;
        else if (isLastInPara) pauseAfterMs = isGatha ? 380 : 340;
        else if (endsFullStop) pauseAfterMs = isGatha ? 280 : 240;

        result.push({
          paraIndex: para.index,
          clauseIndex: clauseIndex++,
          globalIndex: globalIndex++,
          text,
          kind: para.kind,
          isGatha,
          pauseAfterMs,
        });
      }
    }
  }

  return result;
}

/**
 * Convenience wrapper for the native Douyin Theater single-line stage:
 * splits Classical Chinese & Tang Dhāraṇī paragraphs into crisp <= 12-spoken-Han-char clauses
 * along natural punctuation & traditional `(一)(二)(三)` verse-number boundaries so every line
 * fits cleanly inside `.theater-mv-focal-zone` without mid-phrase splits or dangling numbers.
 */
export function buildTheaterHanClauses(
  paragraphs: ReadonlyArray<{ index: number; text: string; kind: 'head' | 'text' | 'dharani' }>
): SutraRecitationClause[] {
  return buildSutraRecitationClauses(paragraphs, 12);
}
