/**
 * src/core/chanting/phonetic/streamingRecitationTracker.ts
 *
 * Streaming read-along tracker over the text-constrained recitation graph.
 *
 * The acoustic model runs on overlapping sliding windows, so posteriors of recent frames are
 * revised as more right-context arrives. The tracker therefore keeps:
 *   - a COMMITTED Viterbi lattice at frame `committedFrame` (frames before it are final), and
 *   - re-decodes the short provisional tail on every update (cheap: ~100 frames x active states).
 *
 * Two independent gates must agree before the cursor moves:
 *
 * 1. Score margin: the best hypothesis that has completed >= P syllables beats every hypothesis
 *    that completed < P by at least `advanceMarginNats`.
 *
 * 2. Per-path syllable acceptance (token passing): along every Viterbi path we carry a GOP-style
 *    score of the syllable being chanted — for each phone, the best frame of
 *        min(logP(phone) - logP(best competing phone), logP(phone) - log(tokenFloor))
 *    summed over the phones minus the pronunciation-variant cost. A syllable is ACCEPTED when its
 *    score >= -acceptThreshold. A rejected, skipped or abandoned (garbage) syllable is only
 *    accepted retroactively once `confirmSyllables` accepted syllables follow it. The cursor never
 *    passes the best path's accepted prefix.
 *
 * Gate 2 is what stops "global Viterbi" from marching through the text on unrelated speech: a
 * few chance matches can no longer pay for a run of mismatched syllables.
 */

import { FrameMatrixStore } from './frameMatrixStore';
import {
  PHONE_CLASS_COUNT,
  PhoneClass,
  TRACK_PHONE_COUNT,
  TRACK_TO_COARSE_CLASS,
  isTrackVowel,
} from './phoneInventory';

export const VAD_NON_SPEECH_THRESHOLD = 0.25;
export const VAD_BLANK_FLOOR_LOGPROB = -0.02; // ≈ P(blank) = 0.98
export const VAD_NON_BLANK_FLOOR_LOGPROB = -9.0; // ≈ P(cls) = 1.2e-4

/**
 * Pure function: returns a copy of `classFrames` (numFrames x numClasses log-probs)
 * with non-speech frames (`speechProb < threshold`) smoothly attenuated toward <blank> (class 0).
 * If `speechProbs` is omitted, returns `classFrames` unchanged (100% backward compatible).
 */
export function applySpeechMaskToClassMatrix(
  classFrames: Float32Array,
  speechProbs: Float32Array | undefined,
  numFrames: number,
  threshold = VAD_NON_SPEECH_THRESHOLD,
  numClasses = PHONE_CLASS_COUNT
): Float32Array {
  if (!speechProbs || numFrames <= 0) return classFrames;
  const out = new Float32Array(classFrames.length);
  for (let f = 0; f < numFrames; f++) {
    const rawP = f < speechProbs.length ? speechProbs[f] : 1.0;
    const p = Number.isFinite(rawP) ? Math.max(0, Math.min(1, rawP)) : 1.0;
    const base = f * numClasses;
    if (p >= threshold) {
      out.set(classFrames.subarray(base, base + numClasses), base);
      continue;
    }
    const keep = threshold > 0 ? p / threshold : 0;
    const drop = 1 - keep;
    const origBlank = classFrames[base];
    out[base] = origBlank * keep + VAD_BLANK_FLOOR_LOGPROB * drop;
    for (let c = 1; c < numClasses; c++) {
      const orig = classFrames[base + c];
      out[base + c] = Math.min(orig, orig * keep + VAD_NON_BLANK_FLOOR_LOGPROB * drop);
    }
  }
  return out;
}

function isVowelLabel(lab: number, numClasses: number): boolean {
  return numClasses === TRACK_PHONE_COUNT ? isTrackVowel(lab) : lab >= PhoneClass.A && lab <= PhoneClass.U;
}

export const NEAR_FIELD_MIN_REF_RMS = 0.035;
export const NEAR_FIELD_RATIO_LOW = 0.16;
export const NEAR_FIELD_RATIO_HIGH = 0.27;
export const NEAR_FIELD_FLOOR_GAIN = 0.10;
export const CHATTER_BREAKER_FRAMES = 45; // ~0.9 s of unexplained voiced chatter
export const CHATTER_SILENT_DECAY = 0.25; // slow decay so 200 ms breaths never erase chatter debt
export const CHATTER_CLEAN_PAUSE_FRAMES = 30; // ~0.6 s continuous clean silence signals chatter ended
export const CHATTER_CLEAN_PAUSE_DECAY = 12.0; // guaranteed disarm within ~800 ms clean pause even from max cap

function smoothstep01(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Pure helper: computes near-field gain in [NEAR_FIELD_FLOOR_GAIN, 1.0] for each frame using
 * an asymmetric [-4, +9]-frame (-80 ms / +180 ms) local max RMS window so quiet voiceless stop
 * and affricate onsets (p/t/k/ts/tɕ) emitted by ZIPA 60–160 ms before a near-field vowel and
 * natural end-of-breath sentence-final syllables inherit near-field gain while isolated far-field
 * voices (-16 to -18 dB) remain crushed below VAD_NON_SPEECH_THRESHOLD.
 */
export function applyNearFieldRmsGate(
  speechProbs: Float32Array | undefined,
  frameRms: Float32Array | undefined,
  numFrames: number,
  userRefRms: number
): Float32Array | undefined {
  if (!frameRms || numFrames <= 0 || userRefRms < NEAR_FIELD_MIN_REF_RMS) {
    return speechProbs;
  }
  const out = new Float32Array(numFrames);
  const nRms = Math.min(numFrames, frameRms.length);
  for (let f = 0; f < numFrames; f++) {
    const baseSp = speechProbs && f < speechProbs.length ? speechProbs[f] : 1.0;
    const lo = Math.max(0, f - 4);
    const hi = Math.min(nRms - 1, f + 9);
    let localMax = 0;
    for (let j = lo; j <= hi; j++) {
      const r = frameRms[j];
      if (r > localMax) localMax = r;
    }
    const ratio = localMax / userRefRms;
    const gain =
      ratio >= NEAR_FIELD_RATIO_HIGH
        ? 1.0
        : NEAR_FIELD_FLOOR_GAIN +
          (1 - NEAR_FIELD_FLOOR_GAIN) * smoothstep01(NEAR_FIELD_RATIO_LOW, NEAR_FIELD_RATIO_HIGH, ratio);
    out[f] = Math.max(0, Math.min(1, baseSp * gain));
  }
  return out;
}

/**
 * Per-phone CTC frame score: ZIPA CR-CTC is peaky by design, so plosives (b/p/d/t/k/g)
 * and short vowels (u/a/i) legitimately emit single-frame (20 ms) spikes. Never apply a
 * harsh single-frame penalty here; single-frame clicks are blocked by Silero VAD +
 * AcousticSpeechGate + vowel-nucleus presence (`hasVowel`) + `sylVoicedFrames`.
 */
function phoneScoreFromTop2(t1: number, _t2: number): number {
  return t1;
}
import {
  DEFAULT_DECODER_PARAMS,
  NEG_INF,
  STATE_KIND_JB,
  STATE_KIND_JG,
  STATE_KIND_TOKEN,
  garbageEmission,
  stateCompletedCount,
  stateSyllableFill,
  viterbiStep,
  type DynamicRestartArc,
  type RecitationDecoderParams,
  type RecitationGraph,
} from './recitationGraph';

export interface TrackerParams extends RecitationDecoderParams {
  /** Minimum score margin (nats) before the cursor advances */
  advanceMarginNats: number;
  /** Number of syllables ahead of the cursor kept active in the beam */
  lookaheadSyllables: number;
  /** Number of syllables behind the cursor kept active (absorbs repeats) */
  lookbehindSyllables: number;
  /** A syllable is accepted when its GOP-style score >= -acceptThreshold (nats) */
  acceptThreshold: number;
  /** Minimum accepted syllables needed after a rejected one before the rejected one is passed */
  confirmSyllables: number;
  /** Phone posterior floor (probability) a phone must reach on at least one frame */
  tokenFloor: number;
  /** Unexplained speech (nats of non-blank mass) at a mid-line junction that breaks a clean run */
  gapSpeechThreshold: number;
}

export const DEFAULT_TRACKER_PARAMS: TrackerParams = {
  ...DEFAULT_DECODER_PARAMS,
  advanceMarginNats: 1.2,
  lookaheadSyllables: 48,
  lookbehindSyllables: 0,
  acceptThreshold: 2.35,
  confirmSyllables: 2,
  tokenFloor: 0.12,
  gapSpeechThreshold: 5.5,
};

export interface TrackerUpdate {
  /** Global number of syllables confidently completed (monotone non-decreasing) */
  completed: number;
  /** Sub-syllable karaoke fill of syllable `completed` in [0, 1) */
  activeFill: number;
  /** Raw best-hypothesis completed count (may be ahead of `completed` while unconfirmed) */
  bestCompleted: number;
  /** Last frame (global, 20 ms units) included in the decision */
  frame: number;
  /** True when the most recent frames contain speech-like (non-blank) evidence */
  isVoiced: boolean;
  /** Frame span of genuinely accepted chanting speech (omitted on silentTail/no-advance) for speaker enrollment */
  lastAcceptedSpan?: { startFrame: number; endFrame: number };
  /** Newly confirmed syllable span (including frame window) for online reading-style inference */
  confirmedRange?: { prevCompleted: number; newCompleted: number; startFrame: number; endFrame: number };
}

/** Viterbi scores plus per-path tokens (syllable acceptance bookkeeping). */
class Lattice {
  alpha: Float64Array;
  /** Sum of finished phone scores of the syllable in progress (starts at -variantCost - styleBias) */
  sum: Float64Array;
  /** Best frame score of the phone in progress (token states only) */
  tok: Float64Array;
  /** Second-best frame score of the phone in progress (prevents single-frame 20 ms click pass) */
  tok2: Float64Array;
  /** Worst individual finished phone score in the active syllable (prevents strong vowel hiding wrong onset) */
  minTok: Float64Array;
  /** Accumulated unexplained competing-phone speech (nats) swallowed inside the active syllable */
  extraSpeech: Float64Array;
  /** 1 once a vowel phone in the active syllable cleared floor on a voiced frame */
  hasVowel: Uint8Array;
  /** Count of voiced token frames accumulated in the active (or just-finished) syllable */
  sylVoicedFrames: Int32Array;
  /** Acoustic quality of the most recently completed syllable stored on junction states (guards silentTail) */
  lastSylScore: Float64Array;
  lastSylWorstPhone: Float64Array;
  lastSylExtra: Float64Array;
  lastSylHasVowel: Uint8Array;
  /** Syllables accepted along this path (prefix length) */
  good: Int32Array;
  /** Accepted syllables in a row since the last rejected one */
  run: Int32Array;
  /** 1 when the rejected syllable right before a line boundary was genuinely voiced via its token chain (not skipped) */
  lineEndSpokenOk: Uint8Array;
  /** Total Gate-2 accepted syllables strictly ahead of `good` along this path (SPRT fast-chanting evidence) */
  accAhead: Int32Array;
  /** Exact global frame at which this path entered its current line (strictly after previous line's last token) */
  lineEnterFrame: Int32Array;

  constructor(n: number) {
    this.alpha = new Float64Array(n).fill(NEG_INF);
    this.sum = new Float64Array(n);
    this.tok = new Float64Array(n);
    this.tok2 = new Float64Array(n).fill(NEG_INF);
    this.minTok = new Float64Array(n);
    this.extraSpeech = new Float64Array(n);
    this.hasVowel = new Uint8Array(n);
    this.sylVoicedFrames = new Int32Array(n);
    this.lastSylScore = new Float64Array(n).fill(NEG_INF);
    this.lastSylWorstPhone = new Float64Array(n).fill(NEG_INF);
    this.lastSylExtra = new Float64Array(n);
    this.lastSylHasVowel = new Uint8Array(n);
    this.good = new Int32Array(n);
    this.run = new Int32Array(n);
    this.lineEndSpokenOk = new Uint8Array(n);
    this.accAhead = new Int32Array(n);
    this.lineEnterFrame = new Int32Array(n);
  }

  copyFrom(o: Lattice, lo = 0, hi = o.alpha.length): void {
    this.alpha.set(o.alpha.subarray(lo, hi), lo);
    this.sum.set(o.sum.subarray(lo, hi), lo);
    this.tok.set(o.tok.subarray(lo, hi), lo);
    this.tok2.set(o.tok2.subarray(lo, hi), lo);
    this.minTok.set(o.minTok.subarray(lo, hi), lo);
    this.extraSpeech.set(o.extraSpeech.subarray(lo, hi), lo);
    this.hasVowel.set(o.hasVowel.subarray(lo, hi), lo);
    this.sylVoicedFrames.set(o.sylVoicedFrames.subarray(lo, hi), lo);
    this.lastSylScore.set(o.lastSylScore.subarray(lo, hi), lo);
    this.lastSylWorstPhone.set(o.lastSylWorstPhone.subarray(lo, hi), lo);
    this.lastSylExtra.set(o.lastSylExtra.subarray(lo, hi), lo);
    this.lastSylHasVowel.set(o.lastSylHasVowel.subarray(lo, hi), lo);
    this.good.set(o.good.subarray(lo, hi), lo);
    this.run.set(o.run.subarray(lo, hi), lo);
    this.lineEndSpokenOk.set(o.lineEndSpokenOk.subarray(lo, hi), lo);
    this.accAhead.set(o.accAhead.subarray(lo, hi), lo);
    this.lineEnterFrame.set(o.lineEnterFrame.subarray(lo, hi), lo);
  }
}

export class StreamingRecitationTracker {
  readonly graph: RecitationGraph;
  readonly params: TrackerParams;
  private readonly numClasses: number;
  private store: FrameMatrixStore;
  private speechStore = new FrameMatrixStore(1);
  private rmsStore = new FrameMatrixStore(1);
  /** Adaptive primary-speaker reference RMS (0 = cold start; updated only on confirmed chanting) */
  private userRefRms = 0;
  /** Rolling count of unexplained voiced frames since last genuine accepted syllable */
  private chatterFrames = 0;
  /** Consecutive clean silent frames observed by chatter tracker (distinguishes 200 ms breaths from >= 600 ms pauses) */
  private consecutiveSilentFrames = 0;
  /** Last global frame counted into chatterFrames so provisional re-decodes never double-count */
  private lastChatterEvalFrame = 0;
  /** Last global frame at which a genuine syllable was accepted */
  private lastAcceptedFrame = -1;
  /** Last global frame at which the cursor crossed into a new line (scopes brief post-line echo guard) */
  private lastLineCompleteFrame = -1;
  /** Last global frame at which the cursor advanced or was explicitly anchored (tracks true stall duration even when lastAcceptedFrame < 0) */
  private lastProgressFrame = 0;
  /** Dynamic per-source reading-style entry cost biases `[iast, phonetic, classical]` */
  private styleBiases: Float32Array | undefined = undefined;
  /** Noise defense mode: 'auto' enables near-field RMS gate; 'quiet' bypasses it for quiet solo chanting */
  private noiseDefense: 'auto' | 'quiet' = 'auto';
  /** Active practice strictness mode ('flow' vs 'coach') */
  private practiceMode: 'flow' | 'coach' = 'flow';
  /** Base thresholds preserved so practiceMode toggles cleanly without drifting */
  private readonly baseAcceptThreshold: number;
  private readonly baseAdvanceMarginNats: number;
  /** 1 if state's syllable variant contains any vowel class */
  private readonly variantHasVowel: Uint8Array;
  /** 1 if syllable k is the first syllable of a line (blocks cross-line silentTail spillover & anchors line boundaries) */
  private readonly isLineStart: Uint8Array;
  /** Start syllable index of the line containing syllable k */
  private readonly lineStartOfSyl: Int32Array;
  /** End syllable index (exclusive) of the line containing syllable k */
  private readonly lineEndOfSyl: Int32Array;
  /** 1 if syllable k > lineStartOfSyl[k] shares a canonical coarse-phone signature with its line start (reduplicated phrase boundary such as `ki ri | ki ri` or `oṃ | oṃ`) */
  private readonly isReduplicatedRestartPoint: Uint8Array;
  /** Canonical coarse-phone signatures per syllable (used to prevent retry/partial-restart arcs from stealing identical syllables) */
  private readonly sylSigs: Array<Set<string>>;
  /** Next token's phone label inside the same variant chain (0 if final phone or non-token), prevents own-vowel coarticulation from double-penalizing extraSpeech */
  private readonly nextPhoneInChain: Int8Array;
  private committed: Lattice;
  private work: Lattice;
  private work2: Lattice;
  private arg: Int32Array;
  private perKScratch: Float64Array;
  private prefixMaxScratch: Float64Array;
  private committedFrame = 0;
  private activeLo = 0;
  private displayedCompleted = 0;
  /** Syllables already finalized by reset/silent-tail override so subsequent syllables carry no phantom badGap */
  private forcedAcceptedUpTo = 0;
  private lastFill = 0;
  private readonly logFloor: number;

  constructor(
    graph: RecitationGraph,
    params: Partial<TrackerParams> = {},
    lineStarts?: ArrayLike<number>
  ) {
    this.graph = graph;
    this.numClasses = graph.numClasses ?? PHONE_CLASS_COUNT;
    this.store = new FrameMatrixStore(this.numClasses);
    this.params = { ...DEFAULT_TRACKER_PARAMS, ...params };
    this.baseAcceptThreshold = this.params.acceptThreshold;
    this.baseAdvanceMarginNats = this.params.advanceMarginNats;
    this.logFloor = Math.log(Math.max(1e-6, this.params.tokenFloor));
    this.isLineStart = new Uint8Array(graph.numSyllables + 1);
    this.isLineStart[0] = 1;
    this.isLineStart[graph.numSyllables] = 1;
    if (lineStarts && lineStarts.length > 0) {
      for (let i = 0; i < lineStarts.length; i++) {
        const idx = lineStarts[i];
        if (idx >= 0 && idx <= graph.numSyllables) {
          this.isLineStart[idx] = 1;
        }
      }
    }
    this.lineStartOfSyl = new Int32Array(graph.numSyllables + 1);
    let curLs = 0;
    for (let k = 0; k <= graph.numSyllables; k++) {
      if (this.isLineStart[k] === 1) curLs = k;
      this.lineStartOfSyl[k] = curLs;
    }
    this.lineEndOfSyl = new Int32Array(graph.numSyllables + 1);
    let nextLe = graph.numSyllables;
    for (let k = graph.numSyllables; k >= 0; k--) {
      if (k < graph.numSyllables && this.isLineStart[k + 1] === 1) nextLe = k + 1;
      this.lineEndOfSyl[k] = nextLe;
    }
    this.isReduplicatedRestartPoint = new Uint8Array(graph.numSyllables + 1);
    const coarseMap = this.numClasses === TRACK_PHONE_COUNT ? TRACK_TO_COARSE_CLASS : undefined;
    const canonicalSigsForSyl = (sylIdx: number): Set<string> => {
      const byVar = new Map<number, number[]>();
      const s0 = graph.sylStart[sylIdx];
      const s1 = graph.sylStart[sylIdx + 1];
      for (let s = s0; s < s1; s++) {
        if (
          graph.isRepeat[s] === 0 &&
          graph.kind[s] === STATE_KIND_TOKEN &&
          graph.variant[s] >= 0 &&
          graph.variantCost[s] <= 1.0
        ) {
          const v = graph.variant[s];
          let arr = byVar.get(v);
          if (!arr) {
            arr = [];
            byVar.set(v, arr);
          }
          const lab = graph.label[s];
          arr.push(coarseMap && lab > 0 ? coarseMap[lab] : lab);
        }
      }
      const sigs = new Set<string>();
      for (const seq of byVar.values()) {
        if (seq.length > 0) sigs.add(seq.join(','));
      }
      return sigs;
    };
    const sylSigs: Array<Set<string>> = new Array(graph.numSyllables);
    for (let k = 0; k < graph.numSyllables; k++) {
      sylSigs[k] = canonicalSigsForSyl(k);
    }
    this.sylSigs = sylSigs;
    const sigsOverlap = (a: Set<string>, b: Set<string>): boolean => {
      if (a.size === 0 || b.size === 0) return false;
      for (const sig of a) {
        if (b.has(sig)) return true;
      }
      return false;
    };
    for (let k = 0; k < graph.numSyllables; k++) {
      const ls = this.lineStartOfSyl[k];
      if (k <= ls) continue;
      if (!sigsOverlap(sylSigs[k], sylSigs[ls])) continue;
      const le = this.lineEndOfSyl[k];
      // True reduplication boundary: immediate 1-syllable repeat (`oṃ | oṃ`), line-final repeat,
      // or >=2-syllable phrase repeat (`ki ri | ki ri`, `ka ra | ka ra`, `揭諦 | 揭諦`, `七重 | 七重`).
      // Suppress the backward restart arc at `k` AND any earlier mid-line position `ls < m < k`
      // on the same line, so forward chanting into the later repeated phrase is never stolen back
      // to `ls` (non-reduplicated lines keep full mid-line restart absorption).
      if (
        k === ls + 1 ||
        k === le - 1 ||
        (k + 1 < le && ls + 1 < le && sigsOverlap(sylSigs[k + 1], sylSigs[ls + 1]))
      ) {
        for (let m = ls + 1; m <= k; m++) {
          this.isReduplicatedRestartPoint[m] = 1;
        }
      }
    }
    this.nextPhoneInChain = new Int8Array(graph.numStates);
    for (let s = 0; s + 2 < graph.numStates; s++) {
      if (
        graph.isRepeat[s] === 0 &&
        graph.kind[s] === STATE_KIND_TOKEN &&
        graph.tokPos[s] + 1 < graph.chainLen[s] &&
        graph.kind[s + 2] === STATE_KIND_TOKEN &&
        graph.isRepeat[s + 2] === 0 &&
        graph.syl[s + 2] === graph.syl[s] &&
        graph.variant[s + 2] === graph.variant[s] &&
        graph.tokPos[s + 2] === graph.tokPos[s] + 1
      ) {
        this.nextPhoneInChain[s] = graph.label[s + 2];
      }
    }
    this.variantHasVowel = new Uint8Array(graph.numStates);
    for (let k = 0; k < graph.numSyllables; k++) {
      const s0 = graph.sylStart[k];
      const s1 = graph.sylStart[k + 1];
      const vHas = new Map<number, boolean>();
      for (let s = s0; s < s1; s++) {
        if (graph.isRepeat[s] === 0 && graph.kind[s] === STATE_KIND_TOKEN && isVowelLabel(graph.label[s], this.numClasses)) {
          vHas.set(graph.variant[s], true);
        }
      }
      for (let s = s0; s < s1; s++) {
        if (graph.isRepeat[s] === 0 && graph.variant[s] >= 0 && vHas.get(graph.variant[s])) {
          this.variantHasVowel[s] = 1;
        }
      }
    }
    this.committed = new Lattice(graph.numStates);
    this.work = new Lattice(graph.numStates);
    this.work2 = new Lattice(graph.numStates);
    this.arg = new Int32Array(graph.numStates);
    const maxSpan = this.params.lookaheadSyllables + this.params.lookbehindSyllables + 2;
    this.perKScratch = new Float64Array(maxSpan);
    this.prefixMaxScratch = new Float64Array(maxSpan);
    this.resetAt(0, 0);
  }

  get completed(): number {
    return this.displayedCompleted;
  }

  private lastTail: Lattice | null = null;

  get primarySpeakerRefRms(): number {
    return this.userRefRms;
  }

  get isChatterBreakerActive(): boolean {
    return this.chatterFrames >= CHATTER_BREAKER_FRAMES;
  }

  get currentChatterFrames(): number {
    return this.chatterFrames;
  }

  /** Dynamically updates per-source reading-style entry cost biases without rebuilding the graph. */
  setStyleBiases(biases: { iast: number; phonetic: number; classical: number } | null): void {
    if (!biases) {
      this.styleBiases = undefined;
      return;
    }
    if (!this.styleBiases) this.styleBiases = new Float32Array(3);
    this.styleBiases[0] = Math.max(0, biases.iast);
    this.styleBiases[1] = Math.max(0, biases.phonetic);
    this.styleBiases[2] = Math.max(0, biases.classical);
  }

  /** Switches near-field RMS gating on ('auto') or off ('quiet' solo chanting). */
  setNoiseDefense(mode: 'auto' | 'quiet'): void {
    this.noiseDefense = mode;
  }

  /** Switches between forgiving 'flow' chanting and tighter 'coach' pronunciation tracking. */
  setPracticeMode(mode: 'flow' | 'coach'): void {
    this.practiceMode = mode;
    if (mode === 'coach') {
      this.params.acceptThreshold = Math.min(this.baseAcceptThreshold, 1.95);
      this.params.advanceMarginNats = Math.max(this.baseAdvanceMarginNats, 1.25);
    } else {
      this.params.acceptThreshold = Math.max(this.baseAcceptThreshold, 2.35);
      this.params.advanceMarginNats = Math.min(this.baseAdvanceMarginNats, 1.05);
    }
  }

  /** Exports adaptive near-field primary-speaker calibration so window rotations never lose it. */
  exportSpeakerCalibration(): { userRefRms: number; lastAcceptedFrame: number } {
    return { userRefRms: this.userRefRms, lastAcceptedFrame: this.lastAcceptedFrame };
  }

  /** Restores adaptive near-field primary-speaker calibration after a sliding-window rotation. */
  importSpeakerCalibration(cal: { userRefRms: number; lastAcceptedFrame: number }): void {
    if (Number.isFinite(cal.userRefRms) && cal.userRefRms > 0) {
      this.userRefRms = cal.userRefRms;
    }
    if (Number.isFinite(cal.lastAcceptedFrame) && cal.lastAcceptedFrame >= 0) {
      this.lastAcceptedFrame = cal.lastAcceptedFrame;
    }
  }

  /**
   * Returns the exact global frame at which the highest-scoring active Viterbi hypothesis in
   * line `[lineStartSyl, nextLineStartSyl)` entered `lineStartSyl` (strictly after the previous
   * line's last token frame), or `-1` if no active hypothesis currently occupies that line.
   */
  getLineEntryFrame(lineStartSyl: number, nextLineStartSyl: number): number {
    const lat = this.lastTail;
    if (!lat) return -1;
    const g = this.graph;
    const { sLo, sHi } = this.activeRange();
    const clampedStart = Math.max(0, Math.min(g.numSyllables, lineStartSyl));
    const clampedEnd = Math.max(clampedStart, Math.min(g.numSyllables, nextLineStartSyl));
    const sStart = Math.max(sLo, g.sylStart[clampedStart]);
    const sEnd =
      clampedEnd > clampedStart
        ? Math.min(sHi, g.sylStart[clampedEnd])
        : Math.min(sHi, g.sylStart[clampedStart + 1]);
    let bestAlpha = NEG_INF;
    let bestFrame = -1;
    for (let s = sStart; s < sEnd; s++) {
      const a = lat.alpha[s];
      if (a > bestAlpha && a > NEG_INF / 2) {
        bestAlpha = a;
        bestFrame = lat.lineEnterFrame[s];
      }
    }
    return bestFrame;
  }

  /** (Re)anchors the cursor at syllable `syllable` starting from global frame `frame`. */
  resetAt(syllable: number, frame: number): void {
    const k = Math.max(0, Math.min(this.graph.numSyllables, syllable));
    const safeFrame = Math.max(frame, 0);
    const c = this.committed;
    c.alpha.fill(NEG_INF);
    const jb = this.graph.sylStart[k];
    for (const s of [jb, jb + 1]) {
      c.alpha[s] = 0;
      c.sum[s] = 0;
      c.tok[s] = 0;
      c.tok2[s] = NEG_INF;
      c.minTok[s] = 0;
      c.extraSpeech[s] = 0;
      c.hasVowel[s] = 0;
      c.sylVoicedFrames[s] = 0;
      c.lastSylScore[s] = NEG_INF;
      c.lastSylWorstPhone[s] = NEG_INF;
      c.lastSylExtra[s] = 0;
      c.lastSylHasVowel[s] = 0;
      c.good[s] = k;
      c.run[s] = 0;
      c.lineEndSpokenOk[s] = 0;
      c.accAhead[s] = 0;
      c.lineEnterFrame[s] = safeFrame;
    }
    this.committedFrame = safeFrame;
    this.activeLo = this.graph.hasLineRestartArcs ? this.lineStartOfSyl[k] : k;
    this.displayedCompleted = k;
    this.forcedAcceptedUpTo = k;
    this.lastFill = 0;
    this.chatterFrames = 0;
    this.consecutiveSilentFrames = 0;
    this.lastChatterEvalFrame = safeFrame;
    this.lastProgressFrame = safeFrame;
    this.lastLineCompleteFrame = -1;
    this.lastTail = null;
    if (frame <= 0) {
      this.userRefRms = 0;
      this.lastAcceptedFrame = -1;
    }
  }

  private activeRange(): { sLo: number; sHi: number; kLo: number; kHi: number } {
    const g = this.graph;
    const kLo = Math.max(0, this.activeLo - this.params.lookbehindSyllables);
    const kAnchor = Math.max(this.activeLo, this.displayedCompleted);
    const kHi = Math.min(g.numSyllables, kAnchor + this.params.lookaheadSyllables);
    return { sLo: g.sylStart[kLo], sHi: g.sylStart[kHi + 1], kLo, kHi };
  }

  /** Propagates per-path tokens along the argmax predecessors of one Viterbi step. */
  private speechProbAt(f: number): number {
    if (f < this.speechStore.firstFrame || f >= this.speechStore.length) return 1.0;
    const { arr, off } = this.speechStore.view(f);
    const v = arr[off];
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1.0;
  }

  private passTokens(
    cur: Lattice,
    nxt: Lattice,
    arr: Float32Array,
    off: number,
    sLo: number,
    sHi: number,
    sp: number,
    frameIdx: number
  ): void {
    const g = this.graph;
    const { kind, isRepeat, syl, label, chainLen, variantCost, emptyOk, sourceMask } = g;
    const numClasses = this.numClasses;
    const arg = this.arg;
    const baseAccept = this.params.acceptThreshold;
    const singlePhoneAccept = Math.min(baseAccept, 1.5);
    const isCoach = this.practiceMode === 'coach';
    const maxSinglePhoneLoss = isCoach ? 1.45 : 1.90;
    const maxExtraSpeech = isCoach ? 1.50 : 2.20;
    const chatterActive = this.chatterFrames >= CHATTER_BREAKER_FRAMES;
    const maxRej =
      chatterActive || isCoach
        ? 1
        : this.chatterFrames < 25
          ? 5
          : 2;
    const confirm = chatterActive ? Math.max(this.params.confirmSyllables, 3) : this.params.confirmSyllables;
    const gapThresh = -this.params.gapSpeechThreshold;
    const preLineGapThresh = -(this.params.gapSpeechThreshold + 2.0);
    const forcedGood = this.forcedAcceptedUpTo;
    const isLineStart = this.isLineStart;
    const lineStartOfSyl = this.lineStartOfSyl;
    const b0 = this.styleBiases ? this.styleBiases[0] : 0;
    const b1 = this.styleBiases ? this.styleBiases[1] : 0;
    const b2 = this.styleBiases ? this.styleBiases[2] : 0;
    const hasBias = this.styleBiases !== undefined && (b0 > 0 || b1 > 0 || b2 > 0);
    const computeEntryBias = (st: number): number => {
      if (!hasBias) return 0;
      const m = sourceMask[st];
      if (m === 0) return 0;
      let b = Infinity;
      if ((m & 1) !== 0 && b0 < b) b = b0;
      if ((m & 2) !== 0 && b1 < b) b = b1;
      if ((m & 4) !== 0 && b2 < b) b = b2;
      if (b >= Infinity) return 0;
      // Full suppression (>= 2.0, e.g. hidden classical homophone lock-out at 4.0) enforces Gate 2 rejection;
      // soft visible-column preference biases (< 2.0) guide Viterbi without rejecting valid visible columns.
      return b >= 2.0 ? b : b * 0.2;
    };
    // best non-blank class of this frame
    let nb = NEG_INF;
    let bestNbClass = 0;
    for (let c = 1; c < numClasses; c++) {
      const val = arr[off + c];
      if (val > nb) {
        nb = val;
        bestNbClass = c;
      }
    }
    const floor = this.logFloor;
    const blank = arr[off];

    for (let s = sLo; s < sHi; s++) {
      if (nxt.alpha[s] <= NEG_INF / 2) continue;
      const p = arg[s];
      if (p < 0) continue;
      const kd = kind[s];
      const k = syl[s];
      const pk = kind[p];
      const pSyl = syl[p];
      const sRep = isRepeat[s] === 1;
      const pRep = isRepeat[p] === 1;
      const pJunction = pk === STATE_KIND_JB || pk === STATE_KIND_JG;
      let sum: number;
      let tok = 0;
      let tok2 = NEG_INF;
      let minTok = 0;
      let extraSpeech = 0;
      let hasVowel = 0;
      let sylVoiced = 0;
      let lastSylScore = cur.lastSylScore[p];
      let lastSylWorstPhone = cur.lastSylWorstPhone[p];
      let lastSylExtra = cur.lastSylExtra[p];
      let lastSylHasVowel = cur.lastSylHasVowel[p];
      let good: number;
      let run: number;
      let lineEndSpokenOk = cur.lineEndSpokenOk[p];
      let accAhead: number;
      let lineEnter = cur.lineEnterFrame[p];

      if (sRep) {
        // Inside Disfluency self-repeat absorption chain: never advance `good`, never penalize gap `sum`.
        // Only allow self-repeating an actually accepted syllable (`repGood >= k`): otherwise an
        // unconfirmed/rejected hypothesis at k=1 on a 1-phone vowel (`a`) can loop through repeat
        // states on random chatter vowels (`ɔ`/`ɤ`) and bury `JB_0` by 15+ nats.
        const repGood = k >= forcedGood ? Math.max(cur.good[p], forcedGood) : cur.good[p];
        if (repGood < k) {
          nxt.alpha[s] = NEG_INF;
          continue;
        }
        sum = 0;
        sylVoiced = cur.sylVoicedFrames[p];
        good = repGood;
        run = cur.run[p];
        accAhead = cur.accAhead[p];
      } else if (kd === STATE_KIND_JB || kd === STATE_KIND_JG) {
        const isLineRestartEdge = pJunction && pSyl > k;
        if (p === s || (pJunction && pSyl === k) || pRep) {
          // Staying at junction k or cleanly returning from a self-repeat chain of syllable k-1
          sum = pRep ? 0 : cur.sum[p];
          sylVoiced = cur.sylVoicedFrames[p];
          const bumped = k >= forcedGood && cur.good[p] < forcedGood;
          good = bumped ? forcedGood : cur.good[p];
          run = cur.run[p];
          accAhead = bumped ? 0 : cur.accAhead[p];
        } else if (isLineRestartEdge) {
          // Backward retry/restart edge (JB_{pSyl}/JG_{pSyl} -> JB_{k} with pSyl > k):
          // preserve confirmed `good`, NEVER carry unconfirmed ahead progress (> displayedCompleted) backward,
          // and NEVER wipe active unexplained-speech debt (prevents continuous chatter from laundering
          // cur.sum = -18 back to 0 through a stranded ahead-path without a real silence pause).
          sum = Math.min(cur.sum[p], cur.alpha[s] > NEG_INF / 2 ? cur.sum[s] : 0);
          sylVoiced = 0;
          lastSylScore = NEG_INF;
          lastSylWorstPhone = NEG_INF;
          lastSylExtra = 0;
          lastSylHasVowel = 0;
          good = Math.max(forcedGood, Math.min(cur.good[p], this.displayedCompleted));
          run = 0;
          lineEndSpokenOk = 0;
          accAhead = 0;
        } else if (pk === STATE_KIND_TOKEN) {
          // finished syllable pSyl (= k - 1) through its last phone
          const lastPhone = phoneScoreFromTop2(cur.tok[p], cur.tok2[p]);
          const score = cur.sum[p] + lastPhone;
          const worstPhone = Math.min(cur.minTok[p], lastPhone);
          const extra = cur.extraSpeech[p];
          const len = chainLen[p];
          const isSingleSylLine = isLineStart[pSyl] === 1 && isLineStart[pSyl + 1] === 1;
          const sylTheta =
            len <= 1
              ? -singlePhoneAccept
              : -(baseAccept + Math.min(1.35, Math.max(0, len - 2) * 0.5));
          const vowelOk = this.variantHasVowel[p] === 0 || cur.hasVowel[p] === 1;
          const durOk = len >= 2 || !isSingleSylLine || cur.sylVoicedFrames[p] >= 2;
          const segOk = worstPhone >= -maxSinglePhoneLoss && extra <= maxExtraSpeech;
          const accepted = score >= sylTheta && segOk && vowelOk && durOk;
          const strongMatch = !chatterActive && accepted && len >= 3 && score >= -1.2;
          const bumped = pSyl >= forcedGood && cur.good[p] < forcedGood;
          const prevGood = bumped ? forcedGood : cur.good[p];
          const prevAcc = bumped ? 0 : cur.accAhead[p];
          const canBridgeLineEnd = !isCoach && !chatterActive && lineEndSpokenOk === 1;
          [good, run, accAhead] = finalize(
            accepted,
            prevGood,
            cur.run[p],
            prevAcc,
            pSyl,
            confirm,
            isLineStart,
            strongMatch,
            chatterActive,
            maxRej,
            canBridgeLineEnd
          );
          if (good >= k) {
            lineEndSpokenOk = 0;
          } else if (!accepted && isLineStart[k] === 1 && pSyl > lineStartOfSyl[pSyl] && prevGood >= pSyl) {
            lineEndSpokenOk =
              vowelOk &&
              cur.sylVoicedFrames[p] >= 1 &&
              score >= sylTheta - 1.45 &&
              worstPhone >= -2.9 &&
              extra <= maxExtraSpeech + 1.2
                ? 1
                : 0;
          } else if (!accepted) {
            lineEndSpokenOk = 0;
          }
          sylVoiced = cur.sylVoicedFrames[p];
          lastSylScore = score;
          lastSylWorstPhone = worstPhone;
          lastSylExtra = extra;
          lastSylHasVowel = vowelOk ? 1 : 0;
          sum = 0;
          if (isLineStart[k] === 1) lineEnter = frameIdx;
        } else {
          // junction k-1 -> junction k: syllable skipped / abandoned
          const bumped = pSyl >= forcedGood && cur.good[p] < forcedGood;
          const prevGood = bumped ? forcedGood : cur.good[p];
          const prevAcc = bumped ? 0 : cur.accAhead[p];
          [good, run, accAhead] = finalize(
            emptyOk[pSyl] === 1 && !chatterActive,
            prevGood,
            cur.run[p],
            prevAcc,
            pSyl,
            confirm,
            isLineStart,
            false,
            chatterActive,
            maxRej,
            false
          );
          lineEndSpokenOk = 0;
          sylVoiced = 0;
          lastSylScore = NEG_INF;
          lastSylWorstPhone = NEG_INF;
          lastSylExtra = 99;
          lastSylHasVowel = 0;
          sum = 0;
          if (isLineStart[k] === 1) lineEnter = frameIdx;
        }
        // Track recent unexplained speech at junctions (including k === 0 pre-line garbage JG_0!)
        // while decaying fast during silence (+1.8/frame) so any >=100 ms pause resets cleanly.
        if (!pRep) {
          if (sp >= VAD_NON_SPEECH_THRESHOLD && blank < -0.7) {
            sum = Math.max(-18, sum + blank + 0.7);
            const activeGapThresh = k === 0 ? preLineGapThresh : gapThresh;
            if (sum < activeGapThresh && run > 0) {
              run = 0;
            }
          } else {
            // Intra-word CTC <blank> frames during active speech (sp >= 0.45) must NOT erase
            // unexplained speech debt immediately; true acoustic pauses (sp < 0.45) reset fast.
            const decayStep = sp < 0.45 ? 1.8 : blank > -0.05 ? 0.42 : 0.18;
            sum = Math.min(0, sum + decayStep);
          }
        }
      } else {
        // forward token or intra-blank of syllable k
        if (p === s) {
          sum = cur.sum[p];
          tok = cur.tok[p];
          tok2 = cur.tok2[p];
          minTok = cur.minTok[p];
          extraSpeech = cur.extraSpeech[p];
          hasVowel = cur.hasVowel[p];
          sylVoiced = cur.sylVoicedFrames[p];
          good = cur.good[p];
          run = cur.run[p];
          accAhead = cur.accAhead[p];
        } else if (pSyl === k && !pJunction && !pRep) {
          // next position inside the same chain: flush the finished phone
          const finishedPhone = pk === STATE_KIND_TOKEN ? phoneScoreFromTop2(cur.tok[p], cur.tok2[p]) : 0;
          sum = cur.sum[p] + finishedPhone;
          minTok = pk === STATE_KIND_TOKEN ? Math.min(cur.minTok[p], finishedPhone) : cur.minTok[p];
          extraSpeech = cur.extraSpeech[p];
          tok = NEG_INF;
          tok2 = NEG_INF;
          hasVowel = cur.hasVowel[p];
          sylVoiced = cur.sylVoicedFrames[p];
          good = cur.good[p];
          run = cur.run[p];
          accAhead = cur.accAhead[p];
        } else if (pJunction || pRep) {
          sum = -(variantCost[s] + computeEntryBias(s));
          minTok = 0;
          extraSpeech = 0;
          tok = NEG_INF;
          tok2 = NEG_INF;
          hasVowel = 0;
          sylVoiced = 0;
          const bumped = pSyl >= forcedGood && cur.good[p] < forcedGood;
          good = bumped ? forcedGood : cur.good[p];
          accAhead = bumped ? 0 : cur.accAhead[p];
          const activeGapThresh = pSyl === 0 ? preLineGapThresh : gapThresh;
          // Continuous unexplained speech right before this syllable (no silence break) requires
          // either a crisp >=3-phone match at the cursor or 2 consecutive matched syllables (3 if chatterActive).
          // For bare 1-phone vowel syllables (`a`, `ā`, `i`, `u`, `e`, `o`), even a single preceding
          // unexplained onset consonant (e.g. `s` in Chinese `三 [san]` or `t` in `大 [ta]`, leaving
          // `cur.sum[p] < -0.25`) indicates the vowel belongs to a different consonant-initial syllable
          // and must be confirmed by the following syllable before advancing.
          // Likewise, heavily reduced <=2-phone variants (`variantCost >= 0.80`, e.g. bare-vowel `ao` `[ZH, AA]`)
          // immediately after unexplained foreign speech (`cur.sum[p] < -1.8`, e.g. `ʈ` in dictated `这 [ʈ ʂ ə]`)
          // must also require confirmation so unrelated conversation cannot accidentally complete a line.
          const singlePhoneAfterUnexplained = chainLen[s] <= 1 && cur.sum[p] < -0.25;
          const reducedVariantAfterUnexplained =
            variantCost[s] >= 0.80 && chainLen[s] <= 2 && cur.sum[p] < -1.8;
          run =
            !pRep &&
            (cur.sum[p] < activeGapThresh ||
              singlePhoneAfterUnexplained ||
              reducedVariantAfterUnexplained ||
              (chatterActive && cur.run[p] === 0))
              ? chatterActive
                ? -2
                : -1
              : cur.run[p];
        } else {
          // last phone of syllable k-1 directly into the first phone of k
          const lastPhone = phoneScoreFromTop2(cur.tok[p], cur.tok2[p]);
          const score = cur.sum[p] + lastPhone;
          const worstPhone = Math.min(cur.minTok[p], lastPhone);
          const extra = cur.extraSpeech[p];
          const len = chainLen[p];
          const isSingleSylLine = isLineStart[pSyl] === 1 && isLineStart[pSyl + 1] === 1;
          const sylTheta =
            len <= 1
              ? -singlePhoneAccept
              : -(baseAccept + Math.min(1.35, Math.max(0, len - 2) * 0.5));
          const vowelOk = this.variantHasVowel[p] === 0 || cur.hasVowel[p] === 1;
          const durOk = len >= 2 || !isSingleSylLine || cur.sylVoicedFrames[p] >= 2;
          const segOk = worstPhone >= -maxSinglePhoneLoss && extra <= maxExtraSpeech;
          const accepted = score >= sylTheta && segOk && vowelOk && durOk;
          const strongMatch = !chatterActive && accepted && len >= 3 && score >= -1.2;
          const bumped = pSyl >= forcedGood && cur.good[p] < forcedGood;
          const prevGood = bumped ? forcedGood : cur.good[p];
          const prevAcc = bumped ? 0 : cur.accAhead[p];
          const canBridgeLineEnd = !isCoach && !chatterActive && lineEndSpokenOk === 1;
          [good, run, accAhead] = finalize(
            accepted,
            prevGood,
            cur.run[p],
            prevAcc,
            pSyl,
            confirm,
            isLineStart,
            strongMatch,
            chatterActive,
            maxRej,
            canBridgeLineEnd
          );
          if (good >= k) {
            lineEndSpokenOk = 0;
          } else if (!accepted && isLineStart[k] === 1 && pSyl > lineStartOfSyl[pSyl] && prevGood >= pSyl) {
            lineEndSpokenOk =
              vowelOk &&
              cur.sylVoicedFrames[p] >= 1 &&
              score >= sylTheta - 1.45 &&
              worstPhone >= -2.9 &&
              extra <= maxExtraSpeech + 1.2
                ? 1
                : 0;
          } else if (!accepted) {
            lineEndSpokenOk = 0;
          }
          sum = -(variantCost[s] + computeEntryBias(s));
          minTok = 0;
          extraSpeech = 0;
          tok = NEG_INF;
          tok2 = NEG_INF;
          hasVowel = 0;
          sylVoiced = 0;
          lastSylScore = score;
          lastSylWorstPhone = worstPhone;
          lastSylExtra = extra;
          lastSylHasVowel = vowelOk ? 1 : 0;
          if (isLineStart[k] === 1) lineEnter = frameIdx;
        }
        if (kd === STATE_KIND_TOKEN) {
          const lab = label[s];
          const v = arr[off + lab];
          const f = Math.min(v - nb, v - floor, 0);
          if (f > tok) {
            tok2 = tok;
            tok = f;
          } else if (f > tok2) {
            tok2 = f;
          }
          // Penalize unexplained competing speech phones swallowed inside a token state
          // (e.g. `ɕ` in `tɕi` when matching `ti = [T, I]`, or `wɔ tɕi` on `vi = [W, I]`).
          // Only accumulate when the expected phone itself is absent (`v < floor`) AND the
          // competing peak is NOT the syllable's own next phone in the variant chain (e.g. `ɑ`
          // coarticulating onto a soft Mandarin `ɻ` onset in `[R, A, U]`, which already pays
          // its onset margin penalty via `tok` / `minTok` without double-penalizing `extraSpeech`).
          const nextLab = this.nextPhoneInChain[s];
          const isNextChainPhone =
            nextLab > 0 &&
            bestNbClass > 0 &&
            (bestNbClass === nextLab ||
              (numClasses === TRACK_PHONE_COUNT &&
                isTrackVowel(nextLab) &&
                TRACK_TO_COARSE_CLASS[bestNbClass] === TRACK_TO_COARSE_CLASS[nextLab]));
          if (
            !isNextChainPhone &&
            sp >= VAD_NON_SPEECH_THRESHOLD &&
            v < floor &&
            nb > blank + 0.5 &&
            nb - v > 1.2
          ) {
            extraSpeech = Math.min(20, extraSpeech + Math.min(1.35, nb - Math.max(v, blank)));
          }
          const isVoicedFrame = sp >= VAD_NON_SPEECH_THRESHOLD && (blank < -0.7 || v >= floor);
          if (isVoicedFrame) {
            sylVoiced += 1;
            if (isVowelLabel(lab, numClasses) && v >= floor) {
              hasVowel = 1;
            }
          }
        } else {
          // intra-syllable blank: genuine within-syllable transition is blank-dominated (blank >= -0.7).
          // Any unexpected speech phone swallowed inside a syllable (e.g. "t [ɕ] i") is penalized.
          const blankLoss = blank < -0.7 ? blank + 0.7 : 0;
          const compLoss = nb > blank ? -(nb - blank) * 0.55 : 0;
          sum += Math.max(-1.6, blankLoss + compLoss);
          if (nb > blank && sp >= VAD_NON_SPEECH_THRESHOLD && nb > blank + 0.4) {
            extraSpeech = Math.min(20, extraSpeech + Math.min(1.35, nb - blank));
          }
        }
      }
      // Prune unrecoverable ahead-paths based on actual rejected/skipped syllables (`rejAhead > maxRej`)
      // rather than wiping progress on a single fast-speech blur. Under chatter breaker or coach mode,
      // `maxRej === 1` keeps off-script drift strictly pruned to 1 syllable.
      if (!sRep && k > this.displayedCompleted) {
        const spanAhead = Math.max(0, k - good);
        const effAcc = Math.max(accAhead, run > 0 ? run : run <= -3 ? 1 : 0);
        const rejAhead = Math.max(0, spanAhead - effAcc);
        if (rejAhead > maxRej) {
          nxt.alpha[s] = NEG_INF;
          continue;
        }
      }
      nxt.sum[s] = sum;
      nxt.tok[s] = tok;
      nxt.tok2[s] = tok2;
      nxt.minTok[s] = minTok;
      nxt.extraSpeech[s] = extraSpeech;
      nxt.hasVowel[s] = hasVowel;
      nxt.sylVoicedFrames[s] = sylVoiced;
      nxt.lastSylScore[s] = lastSylScore;
      nxt.lastSylWorstPhone[s] = lastSylWorstPhone;
      nxt.lastSylExtra[s] = lastSylExtra;
      nxt.lastSylHasVowel[s] = lastSylHasVowel;
      nxt.good[s] = good;
      nxt.run[s] = run;
      nxt.lineEndSpokenOk[s] = lineEndSpokenOk;
      nxt.accAhead[s] = accAhead;
      nxt.lineEnterFrame[s] = lineEnter;
    }
  }

  private sylSigsOverlap(aIdx: number, bIdx: number): boolean {
    const a = this.sylSigs[aIdx];
    const b = this.sylSigs[bIdx];
    if (!a || !b || a.size === 0 || b.size === 0) return false;
    for (const sig of a) {
      if (b.has(sig)) return true;
    }
    return false;
  }

  /**
   * Builds dynamic backward retry/restart arcs anchored to the active cursor `disp`:
   *   1. Stranded-ahead retry (`JB_k -> JB_disp`, `k > disp`, cost 3.0): if a prior rejected
   *      attempt left Viterbi ahead of `disp` (`JB_{disp+1..}`), repeating the current syllable
   *      immediately re-enters `JB_disp` instead of deadlocking at `JB_{disp+1}` or matching
   *      the next line. Cost 3.0 exceeds every forward margin threshold (<= 2.75) so legitimate
   *      forward advancement and silentTail are never capped.
   *   2. Full line-start restart (`JB_disp -> JB_curLs` at `lineRestartCost`, plus stranded
   *      `JB_k -> JB_curLs` at >= 3.1) when strictly mid-line and non-reduplicated.
   *   3. Long-line mid-phrase partial restart (`JB_disp/JB_k -> JB_m` for recent `curLs < m < disp`
   *      skipping any `m` whose syllable overlaps `disp`), so backing up 2–10 characters on a long
   *      sentence (e.g. `菩薩眷屬圍遶` or `眷屬圍遶`) absorbs cleanly instead of hitting garbage
   *      and tripping the chatter breaker.
   */
  private activeRestartArcsFor(disp: number): DynamicRestartArc[] | undefined {
    const g = this.graph;
    if (!g.hasLineRestartArcs || disp >= g.numSyllables) return undefined;
    const curLs = this.lineStartOfSyl[disp];
    const curLineEnd = this.lineEndOfSyl[disp] ?? g.numSyllables;
    const lineRestartCost = this.params.lineRestartCost ?? 2.0;
    const strandedMax = Math.min(curLineEnd + 2, disp + 4, g.numSyllables);
    const arcs: DynamicRestartArc[] = [];

    // 1. Stranded unconfirmed ahead-path retry back to JB_{disp}
    const dispJB = g.sylStart[disp];
    for (let k = disp + 1; k <= strandedMax; k++) {
      if (k < g.numSyllables && this.sylSigsOverlap(k, disp)) continue;
      arcs.push({ toState: dispJB, fromJB: g.sylStart[k], cost: 3.0 });
    }

    // 2. Full line-start restart + 3. Long-line mid-phrase partial restart (non-reduplicated mid-line)
    if (curLs < disp && this.isReduplicatedRestartPoint[disp] === 0) {
      const curLsJB = g.sylStart[curLs];
      arcs.push({ toState: curLsJB, fromJB: dispJB, cost: lineRestartCost });
      const strandedLineCost = Math.max(3.1, lineRestartCost + 1.1);
      for (let k = disp + 1; k <= strandedMax; k++) {
        arcs.push({ toState: curLsJB, fromJB: g.sylStart[k], cost: strandedLineCost });
      }
      if (disp - curLs >= 3) {
        const midCostFromDisp = lineRestartCost + 0.6;
        const midCostFromStranded = Math.max(3.2, lineRestartCost + 1.2);
        const midStart = Math.max(curLs + 1, disp - 10);
        const midStrandedMax = Math.min(curLineEnd + 1, disp + 2, g.numSyllables);
        for (let m = midStart; m < disp; m++) {
          if (this.sylSigsOverlap(m, disp)) continue;
          const mJB = g.sylStart[m];
          arcs.push({ toState: mJB, fromJB: dispJB, cost: midCostFromDisp });
          for (let k = disp + 1; k <= midStrandedMax; k++) {
            arcs.push({ toState: mJB, fromJB: g.sylStart[k], cost: midCostFromStranded });
          }
        }
      }
    }
    return arcs.length > 0 ? arcs : undefined;
  }

  private runFrames(alpha: Lattice, scratch: Lattice, fromFrame: number, toFrame: number): Lattice {
    const { sLo, sHi } = this.activeRange();
    let cur = alpha;
    let nxt = scratch;
    const numClasses = this.numClasses;
    const midPen = this.params.garbagePenalty + (this.params.midGarbageExtra ?? 0);
    const useUniformGarb = midPen === this.params.garbagePenalty;
    const restartArcs = this.activeRestartArcsFor(this.displayedCompleted);
    const blankScale = this.graph.blankScale;
    for (let f = fromFrame; f < toFrame; f++) {
      const { arr, off } = this.store.view(f);
      const sp = this.speechProbAt(f);
      const spScale = Math.max(0.15, Math.min(1.0, sp));
      const garb = garbageEmission(arr, off, this.params.garbagePenalty * spScale, numClasses, blankScale);
      const midGarb = useUniformGarb
        ? garb
        : garbageEmission(arr, off, midPen * spScale, numClasses, blankScale);
      viterbiStep(
        this.graph,
        cur.alpha,
        nxt.alpha,
        arr,
        off,
        garb,
        sLo,
        sHi,
        this.arg,
        0,
        midGarb,
        this.styleBiases,
        restartArcs
      );
      this.passTokens(cur, nxt, arr, off, sLo, sHi, sp, f);
      // normalize against surviving (non-pruned) states to keep numbers bounded
      const a = nxt.alpha;
      let mx = NEG_INF;
      for (let s = sLo; s < sHi; s++) if (a[s] > mx) mx = a[s];
      if (mx > NEG_INF / 2) {
        for (let s = sLo; s < sHi; s++) if (a[s] > NEG_INF / 2) a[s] -= mx;
      }
      const t = cur;
      cur = nxt;
      nxt = t;
    }
    return cur;
  }

  /**
   * Ingests posteriors for global frames [startFrame, startFrame + numFrames) and commits all
   * frames < `commitBefore` (they will never be revised again). Returns the cursor update.
   */
  ingest(
    startFrame: number,
    classFrames: Float32Array,
    numFrames: number,
    commitBefore: number,
    speechProbs?: Float32Array,
    frameRms?: Float32Array
  ): TrackerUpdate {
    if (numFrames > 0) {
      if (frameRms && frameRms.length >= numFrames) {
        this.rmsStore.write(startFrame, frameRms.subarray(0, numFrames), numFrames);
      }
      // Idle relaxation: if >= 1.5 s (75 frames) elapsed without accepted chanting, relax ref RMS
      // gently toward NEAR_FIELD_MIN_REF_RMS so intentional soft chanting never stalls.
      if (
        this.userRefRms > NEAR_FIELD_MIN_REF_RMS &&
        this.lastAcceptedFrame >= 0 &&
        startFrame - this.lastAcceptedFrame >= 75
      ) {
        this.userRefRms = Math.max(NEAR_FIELD_MIN_REF_RMS, this.userRefRms * 0.94);
      }
      const gatedSpeechProbs =
        this.noiseDefense === 'quiet'
          ? speechProbs
          : applyNearFieldRmsGate(speechProbs, frameRms, numFrames, this.userRefRms);
      const masked = applySpeechMaskToClassMatrix(
        classFrames,
        gatedSpeechProbs,
        numFrames,
        VAD_NON_SPEECH_THRESHOLD,
        this.numClasses
      );
      this.store.write(startFrame, masked, numFrames);
      const spBuf =
        gatedSpeechProbs && gatedSpeechProbs.length >= numFrames
          ? gatedSpeechProbs.subarray(0, numFrames)
          : new Float32Array(numFrames).fill(1.0);
      this.speechStore.write(startFrame, spBuf, numFrames);
    }
    const latest = this.store.length;
    if (latest <= this.store.firstFrame) {
      return {
        completed: this.displayedCompleted,
        activeFill: this.lastFill,
        bestCompleted: this.displayedCompleted,
        frame: latest,
        isVoiced: false,
      };
    }
    if (this.committedFrame < this.store.firstFrame) {
      this.committedFrame = this.store.firstFrame;
    }

    // 1. Commit final frames
    const commitTo = Math.min(commitBefore, latest);
    if (commitTo > this.committedFrame) {
      const { sLo, sHi } = this.activeRange();
      const out = this.runFrames(this.committed, this.work, this.committedFrame, commitTo);
      if (out !== this.committed) this.committed.copyFrom(out, sLo, sHi);
      this.committedFrame = commitTo;
      this.advanceBeam();
      const dropTo = Math.max(0, this.committedFrame - 50);
      this.store.dropBefore(dropTo);
      this.speechStore.dropBefore(dropTo);
      this.rmsStore.dropBefore(dropTo);
    }

    // 2. Provisional decode of the tail
    this.work2.copyFrom(this.committed);
    const tail = this.runFrames(this.work2, this.work, this.committedFrame, latest);
    this.lastTail = tail;
    return this.decide(tail, latest);
  }

  /** Moves the beam's lower edge forward once hypotheses behind the cursor are hopeless. */
  private advanceBeam(): void {
    const g = this.graph;
    const { sLo, sHi } = this.activeRange();
    const a = this.committed.alpha;
    let best = NEG_INF;
    let bestState = -1;
    for (let s = sLo; s < sHi; s++) {
      if (a[s] > best) {
        best = a[s];
        bestState = s;
      }
    }
    if (bestState < 0) return;
    // Never move the beam past the cursor (or past the current line start when line-restart arcs
    // are enabled): unaccepted hypotheses and current-line restart states must stay alive.
    // Once committed bestState and displayedCompleted have both entered the current line, do not
    // let stale hypotheses on already-completed prior lines pin activeLo behind curLineStart.
    const curLineStart = this.lineStartOfSyl[this.displayedCompleted] ?? 0;
    let newLo = Math.min(g.syl[bestState], this.displayedCompleted);
    if (g.hasLineRestartArcs && curLineStart < newLo) {
      newLo = curLineStart;
    }
    const minActiveFloor =
      g.syl[bestState] >= curLineStart && this.displayedCompleted >= curLineStart
        ? curLineStart
        : 0;
    for (let s = sLo; s < sHi; s++) {
      if (a[s] > best - 25 && g.syl[s] >= minActiveFloor && g.syl[s] < newLo) {
        newLo = g.syl[s];
      }
    }
    if (newLo > this.activeLo) {
      // Clear states that fall out of the beam
      const oldLo = Math.max(0, this.activeLo - this.params.lookbehindSyllables);
      const nextLo = Math.max(0, newLo - this.params.lookbehindSyllables);
      a.fill(NEG_INF, g.sylStart[oldLo], g.sylStart[nextLo]);
      this.activeLo = newLo;
    }
  }

  private decide(lat: Lattice, latest: number): TrackerUpdate {
    const g = this.graph;
    const alpha = lat.alpha;
    const { sLo, sHi, kLo, kHi } = this.activeRange();
    const span = kHi - kLo + 1;
    if (this.perKScratch.length < span) {
      this.perKScratch = new Float64Array(span);
      this.prefixMaxScratch = new Float64Array(span);
    }
    const perK = this.perKScratch;
    const prefixMax = this.prefixMaxScratch;
    perK.fill(NEG_INF, 0, span);
    const minK = this.displayedCompleted;
    const curLs = this.lineStartOfSyl[Math.min(g.numSyllables, minK)] ?? 0;
    const allowLineRestartReplay =
      g.hasLineRestartArcs &&
      minK < g.numSyllables &&
      curLs < minK &&
      this.isReduplicatedRestartPoint[minK] === 0;
    let best = NEG_INF;
    let bestState = -1;
    let bestReplay = NEG_INF;
    let bestReplayState = -1;
    for (let s = sLo; s < sHi; s++) {
      const v = alpha[s];
      if (v <= NEG_INF / 2) continue;
      const sylCount = stateCompletedCount(g, s);
      if (sylCount < minK) {
        if (
          allowLineRestartReplay &&
          sylCount >= curLs &&
          g.kind[s] !== STATE_KIND_JG &&
          (lat.run[s] >= 1 ||
            lat.run[s] <= -3 ||
            (g.kind[s] === STATE_KIND_TOKEN && (sylCount === curLs || g.tokPos[s] >= 1))) &&
          v > bestReplay
        ) {
          bestReplay = v;
          bestReplayState = s;
        }
        continue;
      }
      const k = sylCount - kLo;
      if (v > perK[k]) perK[k] = v;
      if (v > best) {
        best = v;
        bestState = s;
      }
    }
    // If the practitioner is actively replaying earlier syllables of the current line (via the
    // dynamic line-start or long-line partial-restart arcs), absorb the replay cleanly without
    // advancing or adding chatter debt. Once >= 2-3 consecutive replay syllables pass Gate 2,
    // disarm any stale chatter breaker so the pending syllable at `minK` completes immediately.
    // Guard against periodic clauses (`七重欄楯七重羅網七重行樹`): if a Gate-2-accepted forward path
    // already progressed past `minK`, require replay to clearly beat forward (`+0.5` nats) before absorbing.
    const hasAcceptedForward =
      bestState >= 0 &&
      stateCompletedCount(g, bestState) > minK &&
      lat.good[bestState] > minK;
    const replayThreshold = hasAcceptedForward ? best + 0.5 : best - 0.1;
    if (
      allowLineRestartReplay &&
      bestReplayState >= 0 &&
      bestReplay > NEG_INF / 2 &&
      bestReplay >= replayThreshold
    ) {
      this.lastFill = 0;
      const replayRun = lat.run[bestReplayState];
      if (replayRun >= 3) {
        this.chatterFrames = 0;
        this.lastChatterEvalFrame = latest;
      } else if (replayRun >= 2) {
        this.chatterFrames = Math.max(0, this.chatterFrames - 6.0);
        this.lastChatterEvalFrame = latest;
      } else {
        // Single isolated syllable match on a mid-line partial target must still pay chatter debt
        // so unrelated conversation cannot evade the chatter breaker by bouncing into random line chars.
        this.accumulateChatterDebt(latest);
      }
      return this.buildUpdate(this.displayedCompleted, latest);
    }
    if (bestState < 0) {
      // Fallback if all mass in the provisional tail sat behind minK
      for (let s = sLo; s < sHi; s++) {
        const v = alpha[s];
        if (v <= NEG_INF / 2) continue;
        const k = stateCompletedCount(g, s) - kLo;
        if (v > perK[k]) perK[k] = v;
        if (v > best) {
          best = v;
          bestState = s;
        }
      }
    }
    let decided = this.displayedCompleted;
    let bestCompleted = this.displayedCompleted;
    let fill = 0;
    const isCoach = this.practiceMode === 'coach';
    if (bestState >= 0) {
      bestCompleted = stateCompletedCount(g, bestState);
      // prefixMax[i] = max(perK[minK-kLo .. i]) — stale hypotheses behind displayedCompleted
      // must never block advancement on repeated phrases (e.g. "prabhe prabhe", "ki ri ki ri"),
      // while an active line-restart hypothesis (which paid lineRestartCost = 2.0) competes directly
      // on non-reduplicated mid-line boundaries so provisional restart flickers cannot advance ahead.
      let prefix = allowLineRestartReplay && bestReplay > NEG_INF / 2 ? bestReplay : NEG_INF;
      prefixMax.fill(NEG_INF, 0, span);
      const startI = Math.max(0, minK - kLo);
      for (let i = startI; i < span; i++) {
        prefix = Math.max(prefix, perK[i]);
        prefixMax[i] = prefix;
      }
      const curLineEnd = this.lineEndOfSyl[Math.min(g.numSyllables, this.displayedCompleted)] ?? g.numSyllables;
      const inPostLineEchoWindow =
        this.lastLineCompleteFrame >= 0 && latest - this.lastLineCompleteFrame <= 8;
      for (let P = bestCompleted; P > this.displayedCompleted; P--) {
        const below = P - kLo - 1 >= startI ? prefixMax[P - kLo - 1] : NEG_INF;
        let reqMargin = this.params.advanceMarginNats;
        if (
          !isCoach &&
          P >= this.displayedCompleted + 2 &&
          P <= curLineEnd &&
          lat.good[bestState] >= P
        ) {
          reqMargin = Math.min(reqMargin, 0.85);
        }
        // Cross-line 1-syllable overshoot guard:
        // Only apply when ACTUALLY crossing from a prior line in the same update (`displayedCompleted < pLs`)
        // OR within the brief 160 ms post-line-completion echo window (`inPostLineEchoWindow`).
        // Never permanently penalize syllable 0 of Line L+1 after the user has cleanly entered that line!
        const pLs = this.lineStartOfSyl[Math.max(0, P - 1)] ?? 0;
        const isFirstSylOfSubsequentLine =
          pLs > 0 &&
          P === pLs + 1 &&
          this.isLineStart[P] === 0 &&
          (this.displayedCompleted < pLs || (inPostLineEchoWindow && bestCompleted === pLs + 1));
        const isSingleSylCrossLineJump =
          P > curLineEnd &&
          this.displayedCompleted < curLineEnd &&
          pLs > 0 &&
          P === pLs + 1 &&
          this.isLineStart[P] === 1;
        if (isFirstSylOfSubsequentLine) {
          const crossingNow = this.displayedCompleted < pLs;
          const crispNextLineOnset =
            lat.sylVoicedFrames[bestState] >= (crossingNow ? 4 : 3) &&
            lat.lastSylHasVowel[bestState] === 1 &&
            lat.lastSylScore[bestState] >= (crossingNow ? -1.0 : -1.15) &&
            lat.lastSylWorstPhone[bestState] >= (crossingNow ? -0.85 : -1.0) &&
            lat.lastSylExtra[bestState] <= (crossingNow ? 0.65 : 0.85);
          if (!crispNextLineOnset) {
            continue;
          }
          reqMargin += crossingNow ? 0.75 : 0.5;
        } else if (isSingleSylCrossLineJump) {
          // Jumping from a prior line directly past a 1-syllable next line (e.g. repeating `hūṃ`
          // and accidentally swallowing `trūṃ`) requires crisp segmental evidence + extra margin.
          const crispSingleSylJump =
            lat.sylVoicedFrames[bestState] >= 3 &&
            lat.lastSylHasVowel[bestState] === 1 &&
            lat.lastSylScore[bestState] >= -0.95 &&
            lat.lastSylWorstPhone[bestState] >= -0.75 &&
            lat.lastSylExtra[bestState] <= 0.65;
          if (!crispSingleSylJump) {
            continue;
          }
          reqMargin += 0.75;
        } else if (P > curLineEnd && this.displayedCompleted < curLineEnd) {
          reqMargin += 0.35;
        }
        if (best - below >= reqMargin) {
          decided = P;
          break;
        }
      }
      // gate 2: never pass the best path's accepted prefix — except when the user already
      // chanted >= 1 accepted syllable ON THIS SAME LINE (never across a line boundary or on a
      // 1-syllable line like `oṃ` / `hūṃ` / `trūṃ`), stopped speaking, and the final syllable
      // passed segmental phone quality + score checks (so a soft/post-gap line-ending syllable like `ka`
      // completes cleanly while genuinely wrong consonants/vowels or hidden-classical homophones are NEVER overridden).
      let allowed = lat.good[bestState];
      let usedSilentTail = false;
      const curLs = this.lineStartOfSyl[this.displayedCompleted] ?? 0;
      if (
        curLineEnd > curLs + 1 &&
        Math.max(this.displayedCompleted, decided, allowed) >= curLs + 2 &&
        this.displayedCompleted < curLineEnd &&
        decided < curLineEnd &&
        this.chatterFrames < CHATTER_BREAKER_FRAMES &&
        latest - this.store.firstFrame >= 8
      ) {
        const jbEnd = g.sylStart[curLineEnd];
        const jgEnd = jbEnd + 1;
        const endState =
          jbEnd >= sLo && jgEnd < sHi
            ? alpha[jgEnd] > alpha[jbEnd]
              ? jgEnd
              : jbEnd
            : jbEnd >= sLo && jbEnd < sHi
              ? jbEnd
              : -1;
        if (
          endState >= 0 &&
          lat.good[endState] >= curLineEnd &&
          alpha[endState] >= best - 1.05 &&
          lat.lastSylHasVowel[endState] === 1 &&
          lat.lastSylScore[endState] >= (isCoach ? -1.25 : -1.75) &&
          lat.lastSylWorstPhone[endState] >= (isCoach ? -1.25 : -1.55) &&
          lat.lastSylExtra[endState] <= (isCoach ? 1.0 : 1.35) &&
          lat.sylVoicedFrames[endState] >= 1
        ) {
          let endSilent = true;
          for (let f = latest - 8; f < latest; f++) {
            const { arr, off } = this.store.view(f);
            if (arr[off] < -0.7) {
              endSilent = false;
              break;
            }
          }
          if (endSilent) {
            bestState = endState;
            bestCompleted = curLineEnd;
            allowed = Math.max(allowed, lat.good[endState]);
            decided = curLineEnd;
            usedSilentTail = true;
          }
        }
      }
      const atMultiSylLineEnd =
        bestCompleted > this.displayedCompleted &&
        curLineEnd > curLs + 1 &&
        Math.max(this.displayedCompleted, decided, allowed) >= curLs + 1 &&
        this.isLineStart[bestCompleted] === 1;
      // If Gate 2 already accepted every syllable through the end of a multi-syllable line
      // (`allowed >= bestCompleted`), allow a >=160 ms silent pause to settle a polyphone/short
      // line-final margin (`>= 0.18` nats) so valid line-ending syllables never hang at K-1/K.
      if (
        decided < bestCompleted &&
        atMultiSylLineEnd &&
        allowed >= bestCompleted &&
        this.chatterFrames < CHATTER_BREAKER_FRAMES &&
        lat.lastSylHasVowel[bestState] === 1 &&
        lat.lastSylWorstPhone[bestState] >= -1.75 &&
        lat.lastSylExtra[bestState] <= 1.75 &&
        lat.sylVoicedFrames[bestState] >= 1 &&
        latest - this.store.firstFrame >= 8
      ) {
        let endSilent = true;
        for (let f = latest - 8; f < latest; f++) {
          const { arr, off } = this.store.view(f);
          if (arr[off] < -0.7) {
            endSilent = false;
            break;
          }
        }
        const below = bestCompleted - kLo - 1 >= startI ? prefixMax[bestCompleted - kLo - 1] : NEG_INF;
        if (endSilent && best - below >= 0.18) {
          decided = bestCompleted;
          usedSilentTail = true;
        }
      }
      // Strictly Gate-2-verified pause settlement (1-syllable bīja lines `oṃ/hūṃ/trūṃ`
      // AND mid-line syllable retries / slow or staccato chanting):
      // When Gate 2 already accepted the syllable(s) with clean segmental fidelity and a >=160 ms
      // silence pause follows, settle with >= 0.40 nat margin (1-syllable bīja) or >= 0.25 nat margin
      // (mid-line in flow mode) so valid syllables never require repeating twice while clicks/coughs/wrong
      // syllables stay strictly blocked.
      const isSingleSylBijaSettle =
        curLineEnd === curLs + 1 &&
        this.displayedCompleted === curLs &&
        bestCompleted >= curLineEnd &&
        allowed >= curLineEnd;
      const isMidLineCrispSettle =
        bestCompleted > this.displayedCompleted &&
        bestCompleted < curLineEnd &&
        this.isLineStart[bestCompleted] === 0 &&
        allowed >= bestCompleted;
      const crispSettleTarget = isSingleSylBijaSettle ? curLineEnd : isMidLineCrispSettle ? bestCompleted : -1;
      if (
        crispSettleTarget > 0 &&
        decided < crispSettleTarget &&
        this.chatterFrames < CHATTER_BREAKER_FRAMES &&
        lat.lastSylHasVowel[bestState] === 1 &&
        lat.lastSylScore[bestState] >= (isSingleSylBijaSettle ? -1.15 : isCoach ? -1.45 : -1.85) &&
        lat.lastSylWorstPhone[bestState] >= (isSingleSylBijaSettle ? -0.85 : isCoach ? -1.40 : -1.65) &&
        lat.lastSylExtra[bestState] <= (isSingleSylBijaSettle ? 0.65 : isCoach ? 0.75 : 1.25) &&
        lat.sylVoicedFrames[bestState] >= (isSingleSylBijaSettle || this.displayedCompleted === curLs ? 2 : 1) &&
        latest - this.store.firstFrame >= 8
      ) {
        let endSilent = true;
        for (let f = latest - 8; f < latest; f++) {
          const { arr, off } = this.store.view(f);
          if (arr[off] < -0.7) {
            endSilent = false;
            break;
          }
        }
        const below = crispSettleTarget - kLo - 1 >= startI ? prefixMax[crispSettleTarget - kLo - 1] : NEG_INF;
        const minPauseMargin = isSingleSylBijaSettle ? 0.40 : isCoach ? 0.35 : 0.25;
        if (endSilent && best - below >= minPauseMargin) {
          decided = crispSettleTarget;
          usedSilentTail = true;
        }
      }
      const isLineFinalOneGap =
        bestCompleted === allowed + 1 &&
        allowed >= 1 &&
        this.isLineStart[allowed] === 0 &&
        this.isLineStart[bestCompleted] === 1;
      const isLineFinalPenultRecovery =
        atMultiSylLineEnd &&
        allowed >= curLs + 2 &&
        ((lat.run[bestState] >= 1 && bestCompleted === allowed + 2) ||
          (this.practiceMode !== 'coach' &&
            lat.run[bestState] >= 2 &&
            bestCompleted === curLineEnd &&
            bestCompleted > allowed + 1 &&
            bestCompleted - allowed <= 4));
      const isLineFinalSyl = isLineFinalOneGap || isLineFinalPenultRecovery;
      const reqSilentFrames = isLineFinalSyl ? 8 : 10; // 160 ms at line end vs 200 ms mid-line
      const maxChatterForTail = isLineFinalSyl ? CHATTER_BREAKER_FRAMES : 25;
      const minVoicedForTail = isLineFinalSyl ? 1 : 2;
      const extraMargin = isLineFinalSyl ? 0.5 : 1.5;
      const tailStart = Math.max(this.store.firstFrame, latest - reqSilentFrames);
      const lastSylAcousticallyOk =
        lat.lastSylHasVowel[bestState] === 1 &&
        lat.lastSylScore[bestState] >=
          (isLineFinalSyl ? -(this.params.acceptThreshold + 0.75) : -this.params.acceptThreshold) &&
        lat.lastSylWorstPhone[bestState] >= (isLineFinalOneGap && curLineEnd - curLs >= 6 ? -2.65 : -2.15) &&
        lat.lastSylExtra[bestState] <= 1.75;
      if (
        lastSylAcousticallyOk &&
        this.chatterFrames < maxChatterForTail &&
        (decided > allowed || (isLineFinalSyl && allowed >= curLs + 1)) &&
        allowed >= 1 &&
        this.isLineStart[allowed] === 0 &&
        (bestCompleted === allowed + 1 || isLineFinalPenultRecovery) &&
        latest - tailStart >= reqSilentFrames
      ) {
        let silentTail = true;
        for (let f = tailStart; f < latest; f++) {
          const { arr, off } = this.store.view(f);
          if (arr[off] < -0.7) {
            silentTail = false;
            break;
          }
        }
        const below = bestCompleted - kLo - 1 >= startI ? prefixMax[bestCompleted - kLo - 1] : NEG_INF;
        if (
          silentTail &&
          lat.sylVoicedFrames[bestState] >= minVoicedForTail &&
          best - below >=
            (isLineFinalOneGap &&
            curLineEnd - curLs >= 4 &&
            Math.max(this.displayedCompleted, allowed) >= curLineEnd - 2
              ? 0.75
              : this.params.advanceMarginNats + extraMargin)
        ) {
          allowed = bestCompleted;
          decided = Math.max(decided, bestCompleted);
          this.forcedAcceptedUpTo = Math.max(this.forcedAcceptedUpTo, allowed);
          usedSilentTail = true;
        }
      }
      decided = Math.max(this.displayedCompleted, Math.min(decided, allowed));
      // Only report 0.95 near-complete fill when Gate 2 ALSO accepted the leading syllable
      // (`allowed > decided`): rejected wrong speech must never paint the next syllable red.
      // Also guard the very first syllable of a subsequent line (`decided > 0 && isLineStart[decided]`)
      // against 1-frame trailing breath/echo from the finished previous line.
      if (bestCompleted > decided && allowed > decided) {
        fill = 0.95;
      } else {
        const rawFill = stateSyllableFill(g, bestState);
        const isNewLineFirstSyl =
          bestCompleted === decided &&
          decided > 0 &&
          this.isLineStart[decided] === 1 &&
          inPostLineEchoWindow;
        fill =
          isNewLineFirstSyl &&
          (lat.sylVoicedFrames[bestState] < 3 ||
            (lat.hasVowel[bestState] === 0 && lat.tok[bestState] < -0.65))
            ? 0
            : rawFill;
      }
      if (decided > this.displayedCompleted) {
        const prevCompleted = this.displayedCompleted;
        const prevAccepted = this.lastAcceptedFrame;
        const prevLineStart = this.lineStartOfSyl[Math.min(g.numSyllables, prevCompleted)] ?? 0;
        const newLineStart = this.lineStartOfSyl[Math.min(g.numSyllables, decided)] ?? 0;
        this.displayedCompleted = decided;
        this.forcedAcceptedUpTo = Math.max(this.forcedAcceptedUpTo, decided);
        this.lastFill = 0;
        this.chatterFrames = 0;
        this.consecutiveSilentFrames = 0;
        this.lastChatterEvalFrame = latest;
        this.lastAcceptedFrame = latest;
        this.lastProgressFrame = latest;
        if (newLineStart > prevLineStart || this.isLineStart[decided] === 1) {
          this.lastLineCompleteFrame = latest;
        }
        const spanStart = Math.max(
          this.store.firstFrame,
          prevAccepted >= 0 ? Math.max(prevAccepted, latest - 60) : Math.max(0, latest - 60)
        );
        const confirmedRange = {
          prevCompleted,
          newCompleted: decided,
          startFrame: spanStart,
          endFrame: latest,
        };
        if (!usedSilentTail) {
          this.updatePrimarySpeakerRefRms(spanStart, latest);
          return this.buildUpdate(bestCompleted, latest, { startFrame: spanStart, endFrame: latest }, confirmedRange);
        }
        return this.buildUpdate(bestCompleted, latest, undefined, confirmedRange);
      } else {
        const evalFrom = Math.max(this.store.firstFrame, this.lastChatterEvalFrame);
        let hasNewVoicedSpeech = false;
        for (let f = evalFrom; f < latest; f++) {
          const { arr, off } = this.store.view(f);
          if (this.speechProbAt(f) >= VAD_NON_SPEECH_THRESHOLD && arr[off] < -0.7) {
            hasNewVoicedSpeech = true;
            break;
          }
        }
        const buildingOnScriptStreak =
          bestCompleted > this.displayedCompleted &&
          (lat.run[bestState] > 0 || lat.run[bestState] <= -3);
        if (lat.run[bestState] >= 3) {
          // 3+ consecutive Gate-2-accepted on-script syllables (e.g. partial retry `眷屬圍` arriving
          // back at `JB_disp`) conclusively prove genuine chanting and disarm the chatter breaker.
          this.chatterFrames = 0;
          this.lastChatterEvalFrame = latest;
        } else if (hasNewVoicedSpeech && (g.isRepeat[bestState] === 1 || buildingOnScriptStreak)) {
          // Legitimate repetition or active on-script confirmation streak under chatter breaker:
          // never charge extra chatter debt for correctly chanted syllables.
          this.chatterFrames = Math.max(0, this.chatterFrames - 0.5);
          this.lastChatterEvalFrame = latest;
        } else {
          this.accumulateChatterDebt(latest);
        }
        // If Viterbi ran ahead on unaccepted syllables (`bestCompleted > displayedCompleted`,
        // `allowed <= displayedCompleted`) and has stalled with a true acoustic silence pause
        // >= 360 ms (`sp < 0.45`), prune the stale ahead-path back to `displayedCompleted` so
        // the user's retry starts cleanly even if the stranded path had `run >= 1` (e.g. a
        // post-gap match at line end or an unconfirmed spill into the next line).
        const stalledFrames = latest - this.lastProgressFrame;
        const canReanchorStalled =
          (lat.run[bestState] <= 0 && stalledFrames >= 35) ||
          (bestCompleted >= curLineEnd && stalledFrames >= 25) ||
          stalledFrames >= 55;
        if (
          bestCompleted > this.displayedCompleted &&
          allowed <= this.displayedCompleted &&
          canReanchorStalled &&
          latest - this.store.firstFrame >= 18
        ) {
          let cleanPause = true;
          for (let f = latest - 18; f < latest; f++) {
            const { arr, off } = this.store.view(f);
            if (this.speechProbAt(f) >= 0.45 || arr[off] < -0.7) {
              cleanPause = false;
              break;
            }
          }
          if (cleanPause) {
            this.reanchorUnconfirmedLattice(Math.max(this.committedFrame, latest - 6));
            bestCompleted = this.displayedCompleted;
            fill = 0;
          }
        }
      }
    }
    this.lastFill = bestCompleted >= this.displayedCompleted ? fill : 0;
    return this.buildUpdate(bestCompleted, latest);
  }

  private reanchorUnconfirmedLattice(atFrame: number): void {
    const k = Math.max(0, Math.min(this.graph.numSyllables, this.displayedCompleted));
    const safeFrame = Math.max(atFrame, 0);
    const c = this.committed;
    c.alpha.fill(NEG_INF);
    const jb = this.graph.sylStart[k];
    for (const s of [jb, jb + 1]) {
      c.alpha[s] = 0;
      c.sum[s] = 0;
      c.tok[s] = 0;
      c.tok2[s] = NEG_INF;
      c.minTok[s] = 0;
      c.extraSpeech[s] = 0;
      c.hasVowel[s] = 0;
      c.sylVoicedFrames[s] = 0;
      c.lastSylScore[s] = NEG_INF;
      c.lastSylWorstPhone[s] = NEG_INF;
      c.lastSylExtra[s] = 0;
      c.lastSylHasVowel[s] = 0;
      c.good[s] = k;
      c.run[s] = 0;
      c.lineEndSpokenOk[s] = 0;
      c.accAhead[s] = 0;
      c.lineEnterFrame[s] = safeFrame;
    }
    this.committedFrame = safeFrame;
    this.activeLo = this.graph.hasLineRestartArcs ? this.lineStartOfSyl[k] : k;
    this.lastProgressFrame = safeFrame;
    this.lastFill = 0;
    this.lastTail = null;
  }

  private buildUpdate(
    bestCompleted: number,
    latest: number,
    lastAcceptedSpan?: { startFrame: number; endFrame: number },
    confirmedRange?: { prevCompleted: number; newCompleted: number; startFrame: number; endFrame: number }
  ): TrackerUpdate {
    let voiced = false;
    const voiceStart = Math.max(this.store.firstFrame, this.committedFrame, latest - 8);
    for (let f = voiceStart; f < latest; f++) {
      const { arr, off } = this.store.view(f);
      if (arr[off] < -0.7) {
        voiced = true;
        break;
      }
    }
    return {
      completed: this.displayedCompleted,
      activeFill: this.lastFill,
      bestCompleted,
      frame: latest,
      isVoiced: voiced,
      ...(lastAcceptedSpan ? { lastAcceptedSpan } : {}),
      ...(confirmedRange ? { confirmedRange } : {}),
    };
  }

  private accumulateChatterDebt(latest: number): void {
    const fromF = Math.max(this.store.firstFrame, this.lastChatterEvalFrame);
    for (let f = fromF; f < latest; f++) {
      const { arr, off } = this.store.view(f);
      const sp = this.speechProbAt(f);
      if (sp >= VAD_NON_SPEECH_THRESHOLD && arr[off] < -0.7) {
        this.consecutiveSilentFrames = 0;
        this.chatterFrames = Math.min(160, this.chatterFrames + 1);
      } else {
        this.consecutiveSilentFrames += 1;
        const decay =
          this.consecutiveSilentFrames >= CHATTER_CLEAN_PAUSE_FRAMES
            ? CHATTER_CLEAN_PAUSE_DECAY
            : CHATTER_SILENT_DECAY;
        this.chatterFrames = Math.max(0, this.chatterFrames - decay);
      }
    }
    this.lastChatterEvalFrame = latest;
  }

  private updatePrimarySpeakerRefRms(startFrame: number, endFrame: number): void {
    const f0 = Math.max(this.rmsStore.firstFrame, this.store.firstFrame, startFrame);
    const f1 = Math.min(this.rmsStore.length, this.store.length, endFrame);
    if (f1 <= f0) return;
    const samples: number[] = [];
    for (let f = f0; f < f1; f++) {
      const sp = this.speechProbAt(f);
      if (sp < 0.45) continue;
      const { arr, off } = this.store.view(f);
      if (arr[off] >= -0.7) continue;
      const { arr: rArr, off: rOff } = this.rmsStore.view(f);
      const r = rArr[rOff];
      if (Number.isFinite(r) && r > 0.005) samples.push(r);
    }
    if (samples.length < 2) return;
    samples.sort((a, b) => a - b);
    const median = samples[Math.floor(samples.length * 0.5)];
    const clamped = Math.max(0.015, Math.min(0.35, median));
    if (this.userRefRms === 0) {
      this.userRefRms = clamped;
    } else if (clamped >= this.userRefRms * 0.28) {
      this.userRefRms = 0.88 * this.userRefRms + 0.12 * clamped;
    }
  }
}

/** Updates (accepted prefix, accepted run, net accepted ahead) when syllable `k` finishes along a path. */
function finalize(
  accepted: boolean,
  good: number,
  run: number,
  accAhead: number,
  k: number,
  confirm: number,
  isLineStart: Uint8Array,
  strongMatch = false,
  chatterActive = false,
  maxRej = 1,
  canBridgeSpokenLineEnd = false
): [number, number, number] {
  if (!accepted) {
    // Rejected/slurred syllable resets the instantaneous consecutive run to 0, while preserving
    // previously accumulated accepted syllables ahead of `good` so fast 6-8 syl/s chanting with
    // occasional compressed syllables does not wipe prior on-script evidence to zero.
    return [good, 0, k >= good ? accAhead : 0];
  }
  // Replaying an already-accepted syllable on a line restart never shrinks `good`.
  if (k < good) {
    if (run === -2) return [good, -3, 0];
    if (run <= -3) return [good, 2, 0];
    return [good, Math.max(1, run + 1), 0];
  }
  if (run < 0) {
    if (run === -2) {
      // Under active chatter breaker (>= 0.9s continuous off-script speech), require 3 consecutive matches:
      // 1st match transitions -2 -> -3; 2nd match transitions -3 -> +2 so the 3rd match has r=3 and badGap=0.
      return [good, -3, 0];
    }
    if (run <= -3) {
      return [good, 2, 0];
    }
    if (!chatterActive && strongMatch && k <= good) return [k + 1, 1, 0];
    return [good, 1, 1];
  }
  const r = run + 1;
  const totalSpan = k + 1 - good;
  const nextAcc = Math.min(totalSpan, accAhead + 1);
  const badGap = k - r + 1 - good;
  if (badGap <= 0) {
    if (chatterActive && totalSpan > 1 && r < confirm) {
      return [good, r, nextAcc];
    }
    return [k + 1, r, 0];
  }
  const rejAhead = Math.max(0, totalSpan - nextAcc);
  if (rejAhead > maxRej) return [good, r, nextAcc];
  const runStart = k - r + 1;
  let crossesLine = false;
  const boundaryEnd = rejAhead >= 2 ? k : runStart;
  for (let s = good + 1; s <= boundaryEnd; s++) {
    if (isLineStart[s] === 1) {
      crossesLine = true;
      break;
    }
  }
  if (crossesLine) {
    // 1. Bridge a genuinely voiced (not skipped) line-final syllable (`canBridgeSpokenLineEnd`)
    //    once >= 3 consecutive clean syllables of the next line confirm continuous recitation.
    if (canBridgeSpokenLineEnd && badGap === 1 && rejAhead === 1 && r >= 3) {
      return [k + 1, r, 0];
    }
    // 2. Strictly block short cross-line skips (r < 5 / nextAcc < 5, e.g. L105 -> L106 4-syl test)
    //    and coach/chatter modes, while letting fast continuous flow chanting catch up once
    //    net accepted syllables clearly outweigh slurred ones (`nextAcc >= max(5, rejAhead + 2) && r >= 2`).
    if (chatterActive || maxRej < 2) return [good, r, nextAcc];
    const reqCrossAcc = Math.max(5, rejAhead + 2);
    if (r >= 2 && nextAcc >= reqCrossAcc) return [k + 1, r, 0];
    return [good, r, nextAcc];
  }
  // Same-line recovery:
  // - Single slurred syllable (rejAhead === 1): confirm after `max(confirm, 2)` consecutive clean syllables.
  // - Multiple fast-speech compressions (rejAhead >= 2 in flow mode): confirm once net accepted syllables
  //   outweigh rejected ones (`nextAcc >= rejAhead + 1`) AND the span closes with >= 2 consecutive clean syllables.
  if (rejAhead <= 1) {
    return r >= Math.max(confirm, 2) ? [k + 1, r, 0] : [good, r, nextAcc];
  }
  return r >= 2 && nextAcc >= rejAhead + 1 ? [k + 1, r, 0] : [good, r, nextAcc];
}
