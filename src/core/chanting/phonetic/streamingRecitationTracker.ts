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
import { PHONE_CLASS_COUNT } from './phoneInventory';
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
  acceptThreshold: 2.3,
  confirmSyllables: 2,
  tokenFloor: 0.13,
  gapSpeechThreshold: 4.5,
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
}

/** Viterbi scores plus per-path tokens (syllable acceptance bookkeeping). */
class Lattice {
  alpha: Float64Array;
  /** Sum of finished phone scores of the syllable in progress (starts at -variantCost) */
  sum: Float64Array;
  /** Best frame score of the phone in progress (token states only) */
  tok: Float64Array;
  /** Syllables accepted along this path (prefix length) */
  good: Int32Array;
  /** Accepted syllables in a row since the last rejected one */
  run: Int32Array;

  constructor(n: number) {
    this.alpha = new Float64Array(n).fill(NEG_INF);
    this.sum = new Float64Array(n);
    this.tok = new Float64Array(n);
    this.good = new Int32Array(n);
    this.run = new Int32Array(n);
  }

  copyFrom(o: Lattice, lo = 0, hi = o.alpha.length): void {
    this.alpha.set(o.alpha.subarray(lo, hi), lo);
    this.sum.set(o.sum.subarray(lo, hi), lo);
    this.tok.set(o.tok.subarray(lo, hi), lo);
    this.good.set(o.good.subarray(lo, hi), lo);
    this.run.set(o.run.subarray(lo, hi), lo);
  }
}

/** Extra mismatch penalty when a phone's best frame clearly lost to a competing phone class. */
function penalizePhoneScore(tokScore: number): number {
  return tokScore < -1.8 ? tokScore + (tokScore + 1.8) * 0.75 : tokScore;
}

/** Length-calibrated acceptance threshold (tighter on 1-phone & 2-phone syllables to reject TV chatter). */
function syllableAcceptThreshold(len: number, baseAccept: number): number {
  if (len <= 1) return -Math.min(1.1, baseAccept * 0.52);
  return -(baseAccept + Math.min(1.8, Math.max(0, len - 2) * 0.6));
}

/** Max syllables an unaccepted path (`syl - good`) may drift ahead before being pruned. */
const MAX_UNCONFIRMED_SPAN = 5;
/** Max deficit (nats) the live cursor junction `JB_C` may fall behind unaccepted ahead-of-cursor paths. */
const UNACCEPTED_CURSOR_FLOOR = 4.5;

export class StreamingRecitationTracker {
  readonly graph: RecitationGraph;
  readonly params: TrackerParams;
  private store = new FrameMatrixStore(PHONE_CLASS_COUNT);
  private committed: Lattice;
  private work: Lattice;
  private work2: Lattice;
  private arg: Int32Array;
  private perKScratch: Float64Array;
  private prefixMaxScratch: Float64Array;
  /** Length of the line ending at global syllable count `k` (0 if `k` is not a line boundary). */
  private readonly lineEndLen: Int32Array;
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
    this.params = { ...DEFAULT_TRACKER_PARAMS, ...params };
    this.logFloor = Math.log(Math.max(1e-6, this.params.tokenFloor));
    this.committed = new Lattice(graph.numStates);
    this.work = new Lattice(graph.numStates);
    this.work2 = new Lattice(graph.numStates);
    this.arg = new Int32Array(graph.numStates);
    const maxSpan = this.params.lookaheadSyllables + this.params.lookbehindSyllables + 2;
    this.perKScratch = new Float64Array(maxSpan);
    this.prefixMaxScratch = new Float64Array(maxSpan);
    this.lineEndLen = new Int32Array(graph.numSyllables + 1);
    if (lineStarts && lineStarts.length >= 2) {
      for (let i = 0; i + 1 < lineStarts.length; i++) {
        const start = lineStarts[i];
        const end = lineStarts[i + 1];
        if (end > start && end <= graph.numSyllables) {
          this.lineEndLen[end] = end - start;
        }
      }
    }
    if (graph.numSyllables > 0 && this.lineEndLen[graph.numSyllables] === 0) {
      this.lineEndLen[graph.numSyllables] = graph.numSyllables;
    }
    this.resetAt(0, 0);
  }

  get completed(): number {
    return this.displayedCompleted;
  }

  /** (Re)anchors the cursor at syllable `syllable` starting from global frame `frame`. */
  resetAt(syllable: number, frame: number): void {
    const k = Math.max(0, Math.min(this.graph.numSyllables, syllable));
    const c = this.committed;
    c.alpha.fill(NEG_INF);
    const jb = this.graph.sylStart[k];
    for (const s of [jb, jb + 1]) {
      c.alpha[s] = 0;
      c.sum[s] = 0;
      c.tok[s] = 0;
      c.good[s] = k;
      c.run[s] = 0;
    }
    this.committedFrame = Math.max(frame, 0);
    this.activeLo = k;
    this.displayedCompleted = k;
    this.forcedAcceptedUpTo = k;
    this.lastFill = 0;
  }

  private activeRange(): { sLo: number; sHi: number; kLo: number; kHi: number } {
    const g = this.graph;
    const kLo = Math.max(0, this.activeLo - this.params.lookbehindSyllables);
    const kHi = Math.min(g.numSyllables, this.activeLo + this.params.lookaheadSyllables);
    return { sLo: g.sylStart[kLo], sHi: g.sylStart[kHi + 1], kLo, kHi };
  }

  /** Propagates per-path tokens along the argmax predecessors of one Viterbi step. */
  private passTokens(cur: Lattice, nxt: Lattice, arr: Float32Array, off: number, sLo: number, sHi: number): void {
    const g = this.graph;
    const { kind, syl, label, chainLen, variantCost, emptyOk } = g;
    const arg = this.arg;
    const baseAccept = this.params.acceptThreshold;
    const confirm = this.params.confirmSyllables;
    const gapThresh = -this.params.gapSpeechThreshold;
    const forcedGood = this.forcedAcceptedUpTo;
    // best non-blank class of this frame
    let nb = NEG_INF;
    for (let c = 1; c < PHONE_CLASS_COUNT; c++) if (arr[off + c] > nb) nb = arr[off + c];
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
      const pJunction = pk === STATE_KIND_JB || pk === STATE_KIND_JG;
      let sum: number;
      let tok = 0;
      let good: number;
      let run: number;

      if (kd === STATE_KIND_JB || kd === STATE_KIND_JG) {
        if (p === s || (pJunction && pSyl === k)) {
          sum = cur.sum[p];
          good = k >= forcedGood ? Math.max(cur.good[p], forcedGood) : cur.good[p];
          run = cur.run[p];
        } else if (pk === STATE_KIND_TOKEN) {
          // finished syllable pSyl (= k - 1) through its last phone
          const score = cur.sum[p] + penalizePhoneScore(cur.tok[p]);
          const len = chainLen[p];
          const sylTheta = syllableAcceptThreshold(len, baseAccept);
          const prevGood = pSyl >= forcedGood ? Math.max(cur.good[p], forcedGood) : cur.good[p];
          // Once the practitioner has already cleanly chanted >=1 syllable, a crisp >=3-phone
          // syllable (e.g. `tvā`, `ṣāṃ`, `nāṃ`, `svā`) recovers immediately after a gap/retry,
          // while k=0 / prevGood=0 still requires >=4 phones so TV chatter never starts a line.
          const strongMatch =
            (len >= 4 && score >= -1.0) || (prevGood >= 1 && len >= 3 && score >= -1.1);
          [good, run] = finalize(score >= sylTheta, prevGood, cur.run[p], pSyl, confirm, strongMatch);
          sum = 0;
        } else {
          // junction k-1 -> junction k: syllable skipped / abandoned
          const prevGood = pSyl >= forcedGood ? Math.max(cur.good[p], forcedGood) : cur.good[p];
          [good, run] = finalize(emptyOk[pSyl] === 1, prevGood, cur.run[p], pSyl, confirm, false);
          sum = 0;
        }
        // Track recent unexplained speech at ALL junctions (including k = 0) with calibrated decay:
        // short 200-500 ms TV/dialogue pauses keep gap memory active so stray single syllables never
        // advance one-by-one, while genuine 1-1.5 s human retry pauses clear cleanly without 5s lockouts.
        if (blank < -0.7) {
          sum = Math.max(-22, sum + blank + 0.7);
          if (sum < gapThresh && run > 0) {
            run = 0;
          }
        } else {
          sum = Math.min(0, sum + 0.24);
        }
      } else {
        // token or intra-blank of syllable k
        if (p === s) {
          sum = cur.sum[p];
          tok = cur.tok[p];
          good = cur.good[p];
          run = cur.run[p];
        } else if (pSyl === k && !pJunction) {
          // next position inside the same chain: flush the finished phone
          sum = cur.sum[p] + (pk === STATE_KIND_TOKEN ? penalizePhoneScore(cur.tok[p]) : 0);
          tok = NEG_INF;
          good = cur.good[p];
          run = cur.run[p];
        } else if (pJunction) {
          sum = -variantCost[s];
          tok = NEG_INF;
          good = pSyl >= forcedGood ? Math.max(cur.good[p], forcedGood) : cur.good[p];
          // Recent unexplained speech before this syllable (including at k = 0 during TV/chatter)
          // requires either 2 consecutive accepted syllables or a crisp strongMatch.
          run = cur.sum[p] < gapThresh ? -1 : cur.run[p];
        } else {
          // last phone of syllable k-1 directly into the first phone of k
          const score = cur.sum[p] + penalizePhoneScore(cur.tok[p]);
          const len = chainLen[p];
          const sylTheta = syllableAcceptThreshold(len, baseAccept);
          const prevGood = pSyl >= forcedGood ? Math.max(cur.good[p], forcedGood) : cur.good[p];
          const strongMatch =
            (len >= 4 && score >= -1.0) || (prevGood >= 1 && len >= 3 && score >= -1.1);
          [good, run] = finalize(score >= sylTheta, prevGood, cur.run[p], pSyl, confirm, strongMatch);
          sum = -variantCost[s];
          tok = NEG_INF;
        }
        if (kd === STATE_KIND_TOKEN) {
          const v = arr[off + label[s]];
          const f = Math.min(v - nb, v - floor, 0);
          if (f > tok) tok = f;
        } else {
          // intra-syllable blank: genuine within-syllable transition is blank-dominated (blank >= -0.7).
          // Cap each single frame at 1.45 nats so 1 brief aspiration/coarticulation frame (e.g. `t [h] v a`)
          // survives, while >= 2 frames of a wrong phone or unrelated speech ("t [i e n x] a") is rejected.
          let intraPen = 0;
          if (blank < -0.7) {
            intraPen += -(blank + 0.7);
          }
          if (nb > blank) {
            intraPen += (nb - blank) * 0.8;
          }
          if (intraPen > 0) {
            sum -= Math.min(1.45, intraPen);
          }
        }
      }
      nxt.sum[s] = sum;
      nxt.tok[s] = tok;
      nxt.good[s] = good;
      nxt.run[s] = run;
    }
  }

  private runFrames(alpha: Lattice, scratch: Lattice, fromFrame: number, toFrame: number): Lattice {
    const g = this.graph;
    const { sLo, sHi } = this.activeRange();
    let cur = alpha;
    let nxt = scratch;
    const midPen = this.params.garbagePenalty + (this.params.midGarbageExtra ?? 0);
    const useUniformGarb = midPen === this.params.garbagePenalty;
    const curCursor = this.displayedCompleted;
    const cursorJb = curCursor < g.numSyllables ? g.sylStart[curCursor] : -1;
    const cursorJg = cursorJb >= 0 ? cursorJb + 1 : -1;

    for (let f = fromFrame; f < toFrame; f++) {
      const { arr, off } = this.store.view(f);
      const garb = garbageEmission(arr, off, this.params.garbagePenalty);
      const midGarb = useUniformGarb ? garb : garbageEmission(arr, off, midPen);
      const mx = viterbiStep(g, cur.alpha, nxt.alpha, arr, off, garb, sLo, sHi, this.arg, 0, midGarb);
      this.passTokens(cur, nxt, arr, off, sLo, sHi);

      const a = nxt.alpha;
      const goodArr = nxt.good;
      const sylArr = g.syl;

      // 1. Prune runaway unaccepted drift (`syl - good > MAX_UNCONFIRMED_SPAN`) so repeating a
      //    stuck syllable or hearing off-script speech can NEVER march bestState 10-40 syllables
      //    ahead into future lines and permanently deadlock the tracker.
      let mxUnaccAhead = NEG_INF;
      let mxAccAhead = NEG_INF;
      for (let s = sLo; s < sHi; s++) {
        let v = a[s];
        if (v <= NEG_INF / 2) continue;
        if (sylArr[s] - goodArr[s] > MAX_UNCONFIRMED_SPAN) {
          a[s] = NEG_INF;
          continue;
        }
        if (mx > NEG_INF / 2) {
          v -= mx;
          a[s] = v;
        }
        if (sylArr[s] > curCursor) {
          if (goodArr[s] > curCursor) {
            if (v > mxAccAhead) mxAccAhead = v;
          } else if (v > mxUnaccAhead) {
            mxUnaccAhead = v;
          }
        }
      }

      // 2. Anti-deadlock live cursor floor: when `cursorJb` has already been reached and ONLY
      //    unaccepted hypotheses (`good <= curCursor`) sit ahead of it, never let `JB_C`/`JG_C`
      //    sink > 4.5 nats below them. Any clean retry of syllable C immediately overtakes stale
      //    unaccepted mass at `JG_{C+1}` while Gate 1 (1.2) and silent-tail (2.7) stay untouched
      //    and TV chatter is pulled BACKWARD toward C (never forward).
      if (
        cursorJb >= sLo &&
        cursorJg < sHi &&
        mxUnaccAhead > NEG_INF / 2 &&
        mxUnaccAhead > mxAccAhead &&
        (a[cursorJb] > NEG_INF / 2 || a[cursorJg] > NEG_INF / 2)
      ) {
        const floorAlpha = mxUnaccAhead - UNACCEPTED_CURSOR_FLOOR;
        if (a[cursorJb] < floorAlpha) {
          a[cursorJb] = floorAlpha;
          goodArr[cursorJb] = Math.max(goodArr[cursorJb], curCursor);
          nxt.run[cursorJb] = 0;
        }
        if (a[cursorJg] < floorAlpha) {
          a[cursorJg] = floorAlpha;
          goodArr[cursorJg] = Math.max(goodArr[cursorJg], curCursor);
          nxt.run[cursorJg] = 0;
        }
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
  ingest(startFrame: number, classFrames: Float32Array, numFrames: number, commitBefore: number): TrackerUpdate {
    if (numFrames > 0) {
      this.store.write(startFrame, classFrames, numFrames);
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
      this.store.dropBefore(Math.max(0, this.committedFrame - 50));
    }

    // 2. Provisional decode of the tail
    this.work2.copyFrom(this.committed);
    const tail = this.runFrames(this.work2, this.work, this.committedFrame, latest);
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
    // Never move the beam past the cursor: unaccepted hypotheses must stay revisable.
    let newLo = Math.min(g.syl[bestState], this.displayedCompleted);
    for (let s = sLo; s < sHi; s++) {
      if (a[s] > best - 25 && g.syl[s] < newLo) newLo = g.syl[s];
    }
    if (newLo > this.activeLo) {
      // Clear states that fall out of the beam
      const oldLo = Math.max(0, this.activeLo - this.params.lookbehindSyllables);
      const nextLo = Math.max(0, newLo - this.params.lookbehindSyllables);
      a.fill(NEG_INF, g.sylStart[oldLo], g.sylStart[nextLo]);
      this.activeLo = newLo;
    }
  }

  /** Checks whether all trailing frames in `[latest - count, latest)` are blank-dominated. */
  private hasSilentTail(latest: number, count: number): boolean {
    const start = latest - count;
    if (start < this.store.firstFrame) return false;
    for (let f = start; f < latest; f++) {
      const { arr, off } = this.store.view(f);
      if (arr[off] < -0.7) return false;
    }
    return true;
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
    let best = NEG_INF;
    let bestState = -1;
    for (let s = sLo; s < sHi; s++) {
      const v = alpha[s];
      if (v <= NEG_INF / 2) continue;
      const sylCount = stateCompletedCount(g, s);
      if (sylCount < minK) continue;
      const k = sylCount - kLo;
      if (v > perK[k]) perK[k] = v;
      if (v > best) {
        best = v;
        bestState = s;
      }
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
    let fill = this.lastFill;
    if (bestState >= 0) {
      bestCompleted = stateCompletedCount(g, bestState);
      // prefixMax[i] = max(perK[minK-kLo .. i]) — stale hypotheses behind displayedCompleted
      // must never block advancement on repeated phrases (e.g. "prabhe prabhe").
      let prefix = NEG_INF;
      prefixMax.fill(NEG_INF, 0, span);
      const startI = Math.max(0, minK - kLo);
      for (let i = startI; i < span; i++) {
        prefix = Math.max(prefix, perK[i]);
        prefixMax[i] = prefix;
      }
      for (let P = bestCompleted; P > this.displayedCompleted; P--) {
        const below = P - kLo - 1 >= startI ? prefixMax[P - kLo - 1] : NEG_INF;
        if (best - below >= this.params.advanceMarginNats) {
          decided = P;
          break;
        }
      }
      // gate 2: never pass the best path's accepted prefix — except at clean silent pauses where
      // Viterbi confirms a line-ending or final weak syllable (never leaving the practitioner
      // trapped on the last syllable waiting for a line flip, while TV chatter still stays at 0).
      let allowed = lat.good[bestState];
      const lineLenAtBest = bestCompleted <= g.numSyllables ? this.lineEndLen[bestCompleted] : 0;
      const isLineBoundary = lineLenAtBest > 0;
      const silentTail10 = this.hasSilentTail(latest, 10);

      // If Gate 2 ALREADY accepted up to a line boundary and the user paused cleanly (>= 200 ms),
      // accept a gentler Gate 1 margin (>= 0.5 nats) so an accepted final syllable never freezes.
      if (isLineBoundary && allowed >= bestCompleted && decided < bestCompleted && silentTail10) {
        const below = bestCompleted - kLo - 1 >= startI ? prefixMax[bestCompleted - kLo - 1] : NEG_INF;
        if (best - below >= 0.5) {
          decided = bestCompleted;
        }
      }

      const bestIsJunction = g.kind[bestState] === STATE_KIND_JB || g.kind[bestState] === STATE_KIND_JG;
      const cleanJunction = !bestIsJunction || lat.sum[bestState] >= -this.params.gapSpeechThreshold;
      const gap = bestCompleted - allowed;
      if (decided > allowed && silentTail10 && gap >= 1 && gap <= 2) {
        const below = bestCompleted - kLo - 1 >= startI ? prefixMax[bestCompleted - kLo - 1] : NEG_INF;
        const margin = best - below;
        const finalAcceptedRun = lat.run[bestState] >= 1;
        const softJunction =
          cleanJunction ||
          (isLineBoundary &&
            allowed >= 2 &&
            this.hasSilentTail(latest, 16) &&
            (!bestIsJunction || lat.sum[bestState] >= -this.params.gapSpeechThreshold * 2));

        // Subcase 1: Single final syllable held back only by post-gap run=-1 (`finalAcceptedRun`)
        // or weak phone GOP at a clean silent pause (works for 1-syl `oṃ`, 2-syl `svā hā`, and longer lines).
        const singleFinalEligible =
          gap === 1 &&
          softJunction &&
          (allowed >= 2 ||
            (isLineBoundary && lineLenAtBest <= 2 && allowed >= 1) ||
            (isLineBoundary && lineLenAtBest === 1 && finalAcceptedRun));

        // Subcase 2: Penultimate syllable was weak (`kṛ`) followed by a CLEANLY ACCEPTED line-end
        // syllable (`tvā`, `finalAcceptedRun`), then user paused waiting for the line to flip.
        const penultWeakLineEndEligible =
          gap === 2 && isLineBoundary && allowed >= 2 && finalAcceptedRun && cleanJunction;

        const requiredMargin =
          singleFinalEligible && finalAcceptedRun && isLineBoundary && allowed >= 1
            ? this.params.advanceMarginNats
            : this.params.advanceMarginNats + 1.5;

        if ((singleFinalEligible || penultWeakLineEndEligible) && margin >= requiredMargin) {
          allowed = bestCompleted;
          this.forcedAcceptedUpTo = Math.max(this.forcedAcceptedUpTo, allowed);
        }
      }
      decided = Math.max(this.displayedCompleted, Math.min(decided, allowed));

      // Auto-advance over trailing/adjacent unpronounceable `emptyOk` syllables (punctuation leftovers)
      // so an empty final token never stalls at zero Viterbi margin.
      while (decided < g.numSyllables && g.emptyOk[decided] === 1 && decided > this.displayedCompleted) {
        decided++;
        this.forcedAcceptedUpTo = Math.max(this.forcedAcceptedUpTo, decided);
      }

      fill = bestCompleted > decided ? 0.95 : stateSyllableFill(g, bestState);
    }
    if (decided > this.displayedCompleted) {
      this.displayedCompleted = decided;
      this.lastFill = 0;
    }
    if (bestCompleted >= this.displayedCompleted) {
      this.lastFill = Math.max(this.lastFill, fill);
    }

    // Voicing: any of the last 8 frames with non-blank mass dominating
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
    };
  }
}

/** Updates (accepted prefix, accepted run) when syllable `k` is finished along a path. */
function finalize(
  accepted: boolean,
  good: number,
  run: number,
  k: number,
  confirm: number,
  strongMatch = false
): [number, number] {
  if (!accepted) return [good, 0];
  if (run < 0) {
    if (strongMatch && k <= good) return [k + 1, 1];
    return [good, 1];
  }
  const r = run + 1;
  const badGap = k - r + 1 - good;
  if (badGap <= 0) return [k + 1, r];
  return [r >= Math.max(confirm, badGap + 1) ? k + 1 : good, r];
}
