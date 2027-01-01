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
export const TOKEN_BREATHY_H = tokenId('ɦ');
export const TOKEN_VOICELESS_H = tokenId('h');
export const TOKEN_VELAR_X = tokenId('x');

/** Coarse articulatory classes (17 buckets, legacy/backward-compatible). */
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
  [PhoneClass.I]: 'iɪɨɯyʏjʝɥ',
  [PhoneClass.O]: 'oɔɵ',
  [PhoneClass.U]: 'uʊʉɰwʍ',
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

// ---------------------------------------------------------------------------------------------
// 37-Phone Fine Articulatory Tracking Inventory + PanPhon-Inspired Soft-Confusion Projection
// ---------------------------------------------------------------------------------------------

/**
 * Fine articulatory phone set (37 classes) used by the 2.0 streaming tracker and style detector.
 * Preserves Sanskrit/Mandarin contrasts (voicing p/b t/d k/g, retroflex ʈ/ɖ/ɳ/ʂ, r/l, v/w, s/ʃ/ʂ)
 * while mode-calibrated soft confusion prevents accent stalls.
 */
export const TrackPhone = {
  Blank: 0,
  // Vowels (1..9)
  A: 1,
  AA: 2,
  E: 3,
  SCHWA: 4,
  I: 5,
  Y: 6,
  APICAL_I: 7,
  O: 8,
  U: 9,
  // Stops (10..19)
  P: 10,
  B: 11,
  T: 12,
  D: 13,
  TT: 14, // retroflex ʈ
  DD: 15, // retroflex ɖ
  K: 16,
  G: 17,
  C: 18,
  J: 19,
  // Fricatives & sibilants (20..26)
  S: 20,
  Z: 21,
  SH: 22,  // palatal/postalveolar ʃ ɕ
  SSH: 23, // retroflex ʂ
  ZH: 24,  // voiced sibilants ʒ ʑ ʐ
  F: 25,
  H: 26,
  // Nasals (27..31)
  M: 27,
  N: 28,
  NG: 29,
  NY: 30, // palatal ɲ
  NN: 31, // retroflex ɳ
  // Liquids & glides (32..36)
  R: 32,
  L: 33,
  V: 34,
  W: 35,
  J_GLIDE: 36,
} as const;
export type TrackPhoneId = (typeof TrackPhone)[keyof typeof TrackPhone];
export const TRACK_PHONE_COUNT = 37;

export function isTrackVowel(tp: number): boolean {
  return tp >= TrackPhone.A && tp <= TrackPhone.U;
}

const TRACK_PHONE_MEMBERS: Record<number, string> = {
  [TrackPhone.A]: 'aæɐʌɶ',
  [TrackPhone.AA]: 'ɑɒ',
  [TrackPhone.E]: 'eɛœø',
  [TrackPhone.SCHWA]: 'əɤɘɜɞ',
  [TrackPhone.I]: 'iɪ',
  [TrackPhone.Y]: 'yʏɥ',
  [TrackPhone.APICAL_I]: 'ɨʉɯ',
  [TrackPhone.O]: 'oɔɵ',
  [TrackPhone.U]: 'uʊɰ',
  [TrackPhone.P]: 'p',
  [TrackPhone.B]: 'bɓʙ',
  [TrackPhone.T]: 'tθ',
  [TrackPhone.D]: 'dðɗ',
  [TrackPhone.TT]: 'ʈ',
  [TrackPhone.DD]: 'ɖᶑ',
  [TrackPhone.K]: 'k',
  [TrackPhone.G]: 'g',
  [TrackPhone.C]: 'c',
  [TrackPhone.J]: 'ɟʄ',
  [TrackPhone.S]: 'sɬ',
  [TrackPhone.Z]: 'zɮ',
  [TrackPhone.SH]: 'ʃɕçɧ',
  [TrackPhone.SSH]: 'ʂ',
  [TrackPhone.ZH]: 'ʒʑʐ',
  [TrackPhone.F]: 'fɸ',
  [TrackPhone.H]: 'hɦxɣ',
  [TrackPhone.M]: 'mɱ',
  [TrackPhone.N]: 'n',
  [TrackPhone.NG]: 'ŋɴ',
  [TrackPhone.NY]: 'ɲ',
  [TrackPhone.NN]: 'ɳ',
  [TrackPhone.R]: 'rɾɹɻɽʀʁɺ',
  [TrackPhone.L]: 'lɭʎʟ',
  [TrackPhone.V]: 'vʋβⱱ',
  [TrackPhone.W]: 'wʍ',
  [TrackPhone.J_GLIDE]: 'jʝ',
};

/** token id -> 37-class fine articulatory phone (cough/click/modifier tokens fold into Blank). */
export const TOKEN_TRACK_PHONE: Uint8Array = (() => {
  const arr = new Uint8Array(ZIPA_VOCAB_SIZE);
  for (const [idStr, members] of Object.entries(TRACK_PHONE_MEMBERS)) {
    for (const ch of Array.from(members)) {
      const tid = TOKEN_ID.get(ch);
      if (tid !== undefined) arr[tid] = Number(idStr);
    }
  }
  return arr;
})();

/** Maps a fine TrackPhone (0..36) back to its coarse PhoneClass (0..16). */
export const TRACK_TO_COARSE_CLASS: Uint8Array = (() => {
  const map = new Uint8Array(TRACK_PHONE_COUNT);
  for (let t = 0; t < ZIPA_VOCAB_SIZE; t++) {
    const tp = TOKEN_TRACK_PHONE[t];
    if (tp > 0 && map[tp] === 0) {
      map[tp] = TOKEN_CLASS[t];
    }
  }
  return map;
})();

export type SoftConfusionMode = 'flow' | 'balanced' | 'strict';

interface SoftNeighbor {
  src: number;
  penalty: number;
}

/**
 * Sparse articulatory neighborhood table: for each target phone `p`, lists phonetically close
 * observed phones `src` and their substitution penalty (in nats).
 * - `flow`: gentle penalties (never stalls on Chinese/accented chanting, still disambiguates tā/ta/ṭa)
 * - `balanced`: moderate penalties (default for Auto / Modern / Classical)
 * - `strict`: steep penalties for voicing/retroflex/liquid errors (Sanskrit Coach mode)
 */
function buildSoftNeighbors(mode: SoftConfusionMode): SoftNeighbor[][] {
  const scale = mode === 'flow' ? 0.72 : mode === 'strict' ? 2.4 : 1.0;
  const vowelScale = mode === 'flow' ? 0.75 : mode === 'strict' ? 1.55 : 1.0;
  const table: SoftNeighbor[][] = Array.from({ length: TRACK_PHONE_COUNT }, () => []);

  const link = (a: number, b: number, basePen: number, isVowel = false) => {
    const pen = basePen * (isVowel ? vowelScale : scale);
    table[a].push({ src: b, penalty: pen });
    table[b].push({ src: a, penalty: pen });
  };
  const directed = (target: number, obs: number, basePen: number, isVowel = false) => {
    table[target].push({ src: obs, penalty: basePen * (isVowel ? vowelScale : scale) });
  };

  // Vowel allophony (short/long quality, schwa reduction, Mandarin apical/rounded vowels)
  link(TrackPhone.A, TrackPhone.AA, 0.12, true);
  link(TrackPhone.A, TrackPhone.SCHWA, 0.35, true);
  link(TrackPhone.AA, TrackPhone.SCHWA, 0.55, true);
  link(TrackPhone.E, TrackPhone.SCHWA, 0.28, true);
  // 1-hop I <- E handles Southern/Cantonese-accented Mandarin [t̪e] for 帝/ti without
  // opening a 2-hop I <- E <- SCHWA backdoor onto 德 [tɤ] or letting [i] (吉) match [e/ai] (斋).
  directed(TrackPhone.I, TrackPhone.E, 0.85, true);
  link(TrackPhone.I, TrackPhone.Y, 0.55, true);
  link(TrackPhone.I, TrackPhone.APICAL_I, 0.32, true);
  link(TrackPhone.I, TrackPhone.J_GLIDE, 0.25, true);
  link(TrackPhone.Y, TrackPhone.J_GLIDE, 0.45, true);
  link(TrackPhone.SCHWA, TrackPhone.APICAL_I, 0.45, true);
  link(TrackPhone.O, TrackPhone.U, 1.05, true);
  link(TrackPhone.U, TrackPhone.W, 0.25, true);
  link(TrackPhone.Y, TrackPhone.U, 0.85, true);
  link(TrackPhone.Y, TrackPhone.W, 0.85, true);

  // Stop voicing pairs (Mandarin unaspirated b/d/g often surface as voiceless p/t/k in IPA)
  link(TrackPhone.P, TrackPhone.B, 0.28);
  link(TrackPhone.T, TrackPhone.D, 0.28);
  link(TrackPhone.TT, TrackPhone.DD, 0.32);
  link(TrackPhone.K, TrackPhone.G, 0.28);
  link(TrackPhone.C, TrackPhone.J, 0.35);

  // Dental <-> Retroflex (key Sanskrit contrast: small penalty in flow, large in strict!)
  link(TrackPhone.TT, TrackPhone.T, 0.38);
  link(TrackPhone.DD, TrackPhone.D, 0.38);
  directed(TrackPhone.TT, TrackPhone.D, 0.65);
  directed(TrackPhone.DD, TrackPhone.T, 0.65);

  // One-directional velar-from-dental burst tolerance: short Mandarin unaspirated velar stops
  // (`gā / ka` after coronals `n`/`l`) occasionally surface as dental `[t]` in the compact model.
  // Penalty 3.05 (2.20 in flow, 3.05 balanced, 7.32 strict) stays strictly BELOW Gate 2 (-1.90)
  // and mid-line silentTail (-2.15), so wrong `ta` on `ka` (and `ka` on `ta`) still never advance
  // standalone, while connected mid-line and line-final `ka` recover cleanly without stalling.
  directed(TrackPhone.K, TrackPhone.T, 3.05);
  directed(TrackPhone.G, TrackPhone.T, 3.05);
  directed(TrackPhone.G, TrackPhone.D, 3.05);

  // Note: palatal stops C/J are intentionally NOT linked to dental stops T/D so
  // dental syllables (`ti/te/ta`) never falsely match palatal/affricate syllables (`ji/cai/ca`).

  // Sibilants: s / z / ś(ʃ,ɕ) / ṣ(ʂ) / zh(ʒ,ʐ) (covers Southern Mandarin flat/retroflex merger)
  link(TrackPhone.S, TrackPhone.Z, 0.35);
  link(TrackPhone.SH, TrackPhone.SSH, 0.28);
  link(TrackPhone.SH, TrackPhone.ZH, 0.55);
  link(TrackPhone.SSH, TrackPhone.ZH, 0.55);
  link(TrackPhone.ZH, TrackPhone.Z, 0.55); // Mandarin r [ʐ] frequently transcribed as voiced alveolar [z]
  link(TrackPhone.S, TrackPhone.SH, 0.55);
  link(TrackPhone.S, TrackPhone.SSH, 0.55);

  // Nasals: n / ŋ / ɲ / ɳ (coronal/velar codas merge naturally; labial m stays strictly distinct!)
  link(TrackPhone.N, TrackPhone.NG, 0.22);
  link(TrackPhone.N, TrackPhone.NY, 0.32);
  link(TrackPhone.N, TrackPhone.NN, 0.38);
  link(TrackPhone.NG, TrackPhone.NY, 0.50);
  link(TrackPhone.NG, TrackPhone.NN, 0.50);
  link(TrackPhone.M, TrackPhone.N, 2.80);
  link(TrackPhone.M, TrackPhone.NG, 2.80);

  // Liquids & Southern Mandarin coronal liquid/nasal allophony (`l <-> n` 1-hop; M stays separated!)
  link(TrackPhone.R, TrackPhone.L, 0.50);
  link(TrackPhone.L, TrackPhone.N, 0.62);
  link(TrackPhone.R, TrackPhone.ZH, 0.50); // Mandarin r [ʐ] <-> [ɻ/r]
  directed(TrackPhone.R, TrackPhone.Z, 0.65); // 1-hop only: [z] supports R without opening R <- S
  link(TrackPhone.V, TrackPhone.W, 0.22);
  link(TrackPhone.V, TrackPhone.U, 0.45);
  link(TrackPhone.V, TrackPhone.F, 2.20);
  link(TrackPhone.P, TrackPhone.F, 2.80);
  link(TrackPhone.F, TrackPhone.H, 2.80);
  directed(TrackPhone.S, TrackPhone.F, 1.85);
  directed(TrackPhone.H, TrackPhone.K, 1.55);

  return table;
}

const SOFT_NEIGHBORS_CACHE: Record<SoftConfusionMode, SoftNeighbor[][]> = {
  flow: buildSoftNeighbors('flow'),
  balanced: buildSoftNeighbors('balanced'),
  strict: buildSoftNeighbors('strict'),
};

const _classMaxes = new Float64Array(PHONE_CLASS_COUNT);
const _classSums = new Float64Array(PHONE_CLASS_COUNT);
const _trackMaxes = new Float64Array(TRACK_PHONE_COUNT);
const _trackSums = new Float64Array(TRACK_PHONE_COUNT);
const _trackRaw = new Float32Array(TRACK_PHONE_COUNT);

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

/**
 * Collapses one frame of ZIPA token log-probs (length 127) into 37-phone articulatory log-probs
 * with optional sparse PanPhon-inspired soft-confusion smoothing (`mode`).
 * Blank (index 0) is NEVER smoothed with non-blank phones.
 */
export function tokenFrameToTrackFrame(
  tokenLogProbs: Float32Array,
  tokenOffset: number,
  out: Float32Array,
  outOffset: number,
  mode: SoftConfusionMode | null = 'balanced'
): void {
  const maxes = _trackMaxes;
  const sums = _trackSums;
  maxes.fill(-Infinity);
  sums.fill(0);
  for (let t = 0; t < ZIPA_VOCAB_SIZE; t++) {
    const tp = TOKEN_TRACK_PHONE[t];
    const v = tokenLogProbs[tokenOffset + t];
    if (v > maxes[tp]) maxes[tp] = v;
  }
  for (let t = 0; t < ZIPA_VOCAB_SIZE; t++) {
    const tp = TOKEN_TRACK_PHONE[t];
    sums[tp] += Math.exp(tokenLogProbs[tokenOffset + t] - maxes[tp]);
  }
  const raw = _trackRaw;
  for (let p = 0; p < TRACK_PHONE_COUNT; p++) {
    raw[p] = maxes[p] === -Infinity ? -1e9 : maxes[p] + Math.log(sums[p]);
  }
  out[outOffset] = raw[0];
  if (!mode) {
    for (let p = 1; p < TRACK_PHONE_COUNT; p++) out[outOffset + p] = raw[p];
    return;
  }
  const neighbors = SOFT_NEIGHBORS_CACHE[mode];
  for (let p = 1; p < TRACK_PHONE_COUNT; p++) {
    let best = raw[p];
    const ns = neighbors[p];
    for (let i = 0; i < ns.length; i++) {
      const cand = raw[ns[i].src] - ns[i].penalty;
      if (cand > best) best = cand;
    }
    out[outOffset + p] = best;
  }
}

/** Converts a (T x 127) token log-prob matrix into a (T x 37) soft-articulatory log-prob matrix. */
export function tokenMatrixToTrackMatrix(
  tokenLogProbs: Float32Array,
  numFrames: number,
  mode: SoftConfusionMode | null = 'balanced'
): Float32Array {
  const out = new Float32Array(numFrames * TRACK_PHONE_COUNT);
  for (let f = 0; f < numFrames; f++) {
    tokenFrameToTrackFrame(tokenLogProbs, f * ZIPA_VOCAB_SIZE, out, f * TRACK_PHONE_COUNT, mode);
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
