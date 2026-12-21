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
  advanceMarginNats: 1.6,
  lookaheadSyllables: 40,
  lookbehindSyllables: 0,
  acceptThreshold: 2.5,
  confirmSyllables: 2,
  tokenFloor: 0.15,
  gapSpeechThreshold: 6.0,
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

export class StreamingRecitationTracker {
  readonly graph: RecitationGraph;
  readonly params: TrackerParams;
  private store = new FrameMatrixStore(PHONE_CLASS_COUNT);
  private committed: Lattice;
  private work: Lattice;
  private work2: Lattice;
  private arg: Int32Array;
  private committedFrame = 0;
  private activeLo = 0;
  private displayedCompleted = 0;
  private lastFill = 0;
  private readonly logFloor: number;

  constructor(graph: RecitationGraph, params: Partial<TrackerParams> = {}) {
    this.graph = graph;
    this.params = { ...DEFAULT_TRACKER_PARAMS, ...params };
    this.logFloor = Math.log(Math.max(1e-6, this.params.tokenFloor));
    this.committed = new Lattice(graph.numStates);
    this.work = new Lattice(graph.numStates);
    this.work2 = new Lattice(graph.numStates);
    this.arg = new Int32Array(graph.numStates);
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
    const { kind, syl, label, variantCost, emptyOk } = g;
    const arg = this.arg;
    const theta = -this.params.acceptThreshold;
    const confirm = this.params.confirmSyllables;
    const gapThresh = -this.params.gapSpeechThreshold;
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
          good = cur.good[p];
          run = cur.run[p];
        } else if (pk === STATE_KIND_TOKEN) {
          // finished syllable pSyl (= k - 1) through its last phone
          const score = cur.sum[p] + cur.tok[p];
          [good, run] = finalize(score >= theta, cur.good[p], cur.run[p], pSyl, confirm);
          sum = 0;
        } else {
          // junction k-1 -> junction k: syllable skipped / abandoned
          [good, run] = finalize(emptyOk[pSyl] === 1, cur.good[p], cur.run[p], pSyl, confirm);
          sum = 0;
        }
        // At mid-line junctions (k > 0), accumulate unexplained speech (silence has blank ≈ 0).
        if (k > 0 && blank < -0.7) {
          sum += blank + 0.7;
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
          sum = cur.sum[p] + (pk === STATE_KIND_TOKEN ? cur.tok[p] : 0);
          tok = NEG_INF;
          good = cur.good[p];
          run = cur.run[p];
        } else if (pJunction) {
          sum = -variantCost[s];
          tok = NEG_INF;
          good = cur.good[p];
          // Large burst of unexplained speech before this syllable breaks any clean run
          // and prevents a single chance match after the gap from advancing `good`.
          run = pSyl > 0 && cur.sum[p] < gapThresh ? -1 : cur.run[p];
        } else {
          // last phone of syllable k-1 directly into the first phone of k
          const score = cur.sum[p] + cur.tok[p];
          [good, run] = finalize(score >= theta, cur.good[p], cur.run[p], pSyl, confirm);
          sum = -variantCost[s];
          tok = NEG_INF;
        }
        if (kd === STATE_KIND_TOKEN) {
          const v = arr[off + label[s]];
          const f = Math.min(v - nb, v - floor, 0);
          if (f > tok) tok = f;
        } else {
          // intra-syllable blank: silence / light transition has blank > -1.2; a strong unexpected
          // phone swallowed inside a syllable (e.g. "m [o r] a") is penalized here.
          if (blank < -1.2) sum += blank + 1.2;
        }
      }
      nxt.sum[s] = sum;
      nxt.tok[s] = tok;
      nxt.good[s] = good;
      nxt.run[s] = run;
    }
  }

  private runFrames(alpha: Lattice, scratch: Lattice, fromFrame: number, toFrame: number): Lattice {
    const { sLo, sHi } = this.activeRange();
    let cur = alpha;
    let nxt = scratch;
    const midPen = this.params.garbagePenalty + (this.params.midGarbageExtra ?? 0);
    for (let f = fromFrame; f < toFrame; f++) {
      const { arr, off } = this.store.view(f);
      const garb = garbageEmission(arr, off, this.params.garbagePenalty);
      const midGarb = garbageEmission(arr, off, midPen);
      const mx = viterbiStep(this.graph, cur.alpha, nxt.alpha, arr, off, garb, sLo, sHi, this.arg, 0, midGarb);
      this.passTokens(cur, nxt, arr, off, sLo, sHi);
      // normalize to keep numbers bounded
      if (mx > NEG_INF / 2) {
        const a = nxt.alpha;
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
  ingest(startFrame: number, classFrames: Float32Array, numFrames: number, commitBefore: number): TrackerUpdate {
    this.store.write(startFrame, classFrames, numFrames);
    const latest = this.store.length;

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

  private decide(lat: Lattice, latest: number): TrackerUpdate {
    const g = this.graph;
    const alpha = lat.alpha;
    const { sLo, sHi, kLo, kHi } = this.activeRange();
    const span = kHi - kLo + 1;
    const perK = new Float64Array(span).fill(NEG_INF);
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
      const prefixMax = new Float64Array(span).fill(NEG_INF);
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
      // gate 2: never pass the best path's accepted prefix — except when the user already
      // chanted >= 3 accepted syllables, stopped speaking (>= 200 ms silence), and Viterbi
      // strongly confirms one final weak/post-gap syllable (so a mumbled line-ending syllable
      // completes the line and gets scored instead of stalling forever).
      let allowed = lat.good[bestState];
      if (decided > allowed && allowed >= 3 && bestCompleted === allowed + 1 && latest >= 10) {
        let silentTail = true;
        for (let f = latest - 10; f < latest; f++) {
          const { arr, off } = this.store.view(f);
          if (arr[off] < -0.7) {
            silentTail = false;
            break;
          }
        }
        const below = bestCompleted - kLo - 1 >= startI ? prefixMax[bestCompleted - kLo - 1] : NEG_INF;
        if (silentTail && best - below >= this.params.advanceMarginNats + 1.5) {
          allowed = bestCompleted;
        }
      }
      decided = Math.max(this.displayedCompleted, Math.min(decided, allowed));
      fill = bestCompleted > decided ? 0.95 : stateSyllableFill(g, bestState);
    }
    if (decided > this.displayedCompleted) {
      this.displayedCompleted = decided;
      this.lastFill = 0;
    }
    if (bestCompleted === this.displayedCompleted) {
      this.lastFill = Math.max(this.lastFill, fill);
    }

    // Voicing: any of the last 8 frames with non-blank mass dominating
    let voiced = false;
    for (let f = Math.max(this.committedFrame, latest - 8); f < latest; f++) {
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
function finalize(accepted: boolean, good: number, run: number, k: number, confirm: number): [number, number] {
  if (!accepted) return [good, 0];
  if (run < 0) return [good, 1];
  const r = run + 1;
  const badGap = k - r + 1 - good;
  if (badGap <= 0) return [k + 1, r];
  return [r >= Math.max(confirm, badGap + 1) ? k + 1 : good, r];
}
