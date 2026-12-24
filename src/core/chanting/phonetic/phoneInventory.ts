/**
 * src/core/chanting/phonetic/phoneInventory.ts
 *
 * Unified phone layer shared by every script column (悉昙 / IAST / 拼读 / 古汉).
 *
 * Two resolutions are exposed on top of the ZIPA multilingual IPA vocabulary (127 CTC tokens):
 *  - FINE tokens (raw IPA characters) are used for pronunciation scoring & diagnosis
 *    (retroflex vs dental, aspiration `ʰ`, vowel length `ː`, voicing ...).
 *  - COARSE classes (17 articulatory buckets) are used for real-time position tracking, so that
 *    accent/dialect differences (Mandarin unvoiced `d`=[t], Sanskrit `v`≈[w], n/ŋ merging ...)
 *    never stall the karaoke cursor. Coarse class posteriors are log-sum-exp over member tokens.
 */

/** Exact ZIPA `tokens.txt` order (anyspeech/zipa-small-crctc-500k). Index == CTC output id. */
export const ZIPA_TOKENS: readonly string[] = [
  '<blk>', '<sos/eos>', '<unk>', '▁', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l',
  'm', 'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z', 'æ', 'ç', 'ð', 'ø', 'ħ',
  'ŋ', 'œ', 'ǀ', 'ǁ', 'ǂ', 'ǃ', 'ɐ', 'ɑ', 'ɒ', 'ɓ', 'ɔ', 'ɕ', 'ɖ', 'ɗ', 'ɘ', 'ə', 'ɛ', 'ɜ', 'ɞ',
  'ɟ', 'ɠ', 'ɢ', 'ɣ', 'ɤ', 'ɥ', 'ɦ', 'ɧ', 'ɨ', 'ɪ', 'ɬ', 'ɭ', 'ɮ', 'ɯ', 'ɰ', 'ɱ', 'ɲ', 'ɳ', 'ɴ',
  'ɵ', 'ɶ', 'ɸ', 'ɹ', 'ɺ', 'ɻ', 'ɽ', 'ɾ', 'ʀ', 'ʁ', 'ʂ', 'ʃ', 'ʄ', 'ʈ', 'ʉ', 'ʊ', 'ʋ', 'ʌ', 'ʍ',
  'ʎ', 'ʏ', 'ʐ', 'ʑ', 'ʒ', 'ʔ', 'ʕ', 'ʘ', 'ʙ', 'ʛ', 'ʜ', 'ʝ', 'ʟ', 'ʡ', 'ʢ', 'ʰ', 'ʲ', 'ʷ', 'ʼ',
  'ː', '˞', 'ˠ', 'ˤ', '\u0303', '\u031a', '\u0325', '\u0329', '\u032a', '\u0334', '\u033a', 'β',
  'θ', 'χ', 'ᶑ', 'ⱱ',
];

export const ZIPA_VOCAB_SIZE = ZIPA_TOKENS.length; // 127
export const ZIPA_BLANK_ID = 0;

const TOKEN_ID = new Map<string, number>(ZIPA_TOKENS.map((t, i) => [t, i]));

export function tokenId(tok: string): number {
  const id = TOKEN_ID.get(tok);
  if (id === undefined) throw new Error(`Unknown ZIPA token: ${tok}`);
  return id;
}

export const TOKEN_ASPIRATION = tokenId('ʰ');
export const TOKEN_LENGTH = tokenId('ː');
export const TOKEN_NASALIZED = tokenId('\u0303');

/** Coarse articulatory classes used by the real-time tracker. */
export const PhoneClass = {
  Blank: 0,
  A: 1,
  E: 2,
  I: 3,
  O: 4,
  U: 5,
  P: 6,
  T: 7,
  K: 8,
  C: 9,
  S: 10,
  H: 11,
  F: 12,
  V: 13,
  M: 14,
  N: 15,
  L: 16,
} as const;
export type PhoneClassId = (typeof PhoneClass)[keyof typeof PhoneClass];
export const PHONE_CLASS_COUNT = 17;

export const PHONE_CLASS_LABELS: readonly string[] = [
  '∅', 'a', 'e', 'i', 'o', 'u', 'p', 't', 'k', 'c', 's', 'h', 'f', 'v', 'm', 'n', 'l',
];

const CLASS_MEMBERS: Record<number, string> = {
  [PhoneClass.A]: 'aæɐɑɒɶʌ',
  [PhoneClass.E]: 'eɛəɘɜɞɤœø',
  [PhoneClass.I]: 'iɪɨyʏjʝɥ',
  [PhoneClass.O]: 'oɔɵ',
  [PhoneClass.U]: 'uʊʉɯɰwʍ',
  [PhoneClass.P]: 'pbɓʙ',
  [PhoneClass.T]: 'tdʈɖɗᶑθð',
  [PhoneClass.K]: 'kg', // uvular/implosive qɢɠʛ (cough/click bursts) folded into Blank
  [PhoneClass.C]: 'cɟʄ',
  [PhoneClass.S]: 'szʃʒɕʑʂʐçɧɬɮ',
  [PhoneClass.H]: 'hɦxɣ', // pharyngeal/epiglottal/uvular χħʜʕʢʡ (cough/throat-clearing) folded into Blank
  [PhoneClass.F]: 'fɸ',
  [PhoneClass.V]: 'vʋβⱱ',
  [PhoneClass.M]: 'mɱ',
  [PhoneClass.N]: 'nŋɲɳɴ',
  [PhoneClass.L]: 'lrɾɹɻɭɽʀʁɺʎʟ',
};

/** token id -> coarse class (everything unlisted — modifiers, clicks, ʔ, ▁ — folds into Blank). */
export const TOKEN_CLASS: Uint8Array = (() => {
  const arr = new Uint8Array(ZIPA_VOCAB_SIZE);
  for (const [clsStr, members] of Object.entries(CLASS_MEMBERS)) {
    for (const ch of Array.from(members)) {
      const id = TOKEN_ID.get(ch);
      if (id !== undefined) arr[id] = Number(clsStr);
    }
  }
  return arr;
})();

const _classMaxes = new Float64Array(PHONE_CLASS_COUNT);
const _classSums = new Float64Array(PHONE_CLASS_COUNT);

/**
 * Collapses one frame of ZIPA token log-probs (length 127) into coarse class log-probs
 * (length 17) via log-sum-exp. Writes into `out` at `outOffset`.
 */
export function tokenFrameToClassFrame(
  tokenLogProbs: Float32Array,
  tokenOffset: number,
  out: Float32Array,
  outOffset: number
): void {
  const maxes = _classMaxes;
  const sums = _classSums;
  maxes.fill(-Infinity);
  sums.fill(0);
  for (let t = 0; t < ZIPA_VOCAB_SIZE; t++) {
    const c = TOKEN_CLASS[t];
    const v = tokenLogProbs[tokenOffset + t];
    if (v > maxes[c]) maxes[c] = v;
  }
  for (let t = 0; t < ZIPA_VOCAB_SIZE; t++) {
    const c = TOKEN_CLASS[t];
    sums[c] += Math.exp(tokenLogProbs[tokenOffset + t] - maxes[c]);
  }
  for (let c = 0; c < PHONE_CLASS_COUNT; c++) {
    out[outOffset + c] = maxes[c] === -Infinity ? -1e9 : maxes[c] + Math.log(sums[c]);
  }
}

/** Converts a (T x 127) token log-prob matrix into a (T x 17) class log-prob matrix. */
export function tokenMatrixToClassMatrix(tokenLogProbs: Float32Array, numFrames: number): Float32Array {
  const out = new Float32Array(numFrames * PHONE_CLASS_COUNT);
  for (let f = 0; f < numFrames; f++) {
    tokenFrameToClassFrame(tokenLogProbs, f * ZIPA_VOCAB_SIZE, out, f * PHONE_CLASS_COUNT);
  }
  return out;
}

/** Greedy CTC decode of a token log-prob matrix to an IPA string (debug / diagnostics). */
export function greedyDecodeTokens(
  tokenLogProbs: Float32Array,
  startFrame: number,
  endFrame: number
): string {
  let prev = -1;
  let out = '';
  for (let f = startFrame; f < endFrame; f++) {
    let best = 0;
    let bestV = -Infinity;
    const off = f * ZIPA_VOCAB_SIZE;
    for (let t = 0; t < ZIPA_VOCAB_SIZE; t++) {
      const v = tokenLogProbs[off + t];
      if (v > bestV) {
        bestV = v;
        best = t;
      }
    }
    if (best !== prev && best > 3) out += ZIPA_TOKENS[best];
    prev = best;
  }
  return out;
}
