/**
 * src/core/chanting/phonetic/recitationGraph.ts
 *
 * Text-constrained CTC decoding graph for read-along tracking ("已知文本跟读"), the same family
 * of technique used by Google Read Along / Microsoft Reading Coach / pronunciation assessment
 * engines: instead of open-vocabulary dictation, the decoder may only
 *   - follow the known syllable sequence (any compiled column reading),
 *   - absorb non-matching speech / noise into per-junction GARBAGE (filler) states,
 *   - give up on a mispronounced syllable (garbage -> next junction, moderate penalty),
 *   - skip a syllable silently (blank -> next junction, high penalty).
 *
 * Layout (topologically ordered; state index ranges are contiguous per syllable):
 *
 *   [JB_0, JG_0, chains of syl 0] [JB_1, JG_1, chains of syl 1] ... [JB_K, JG_K]
 *
 *   JB_k = junction blank before syllable k (k syllables completed)
 *   JG_k = junction garbage before syllable k
 *   chain = T_0 B_1 T_1 B_2 T_2 ... (CTC tokens T with optional intra blanks B)
 *
 * All transitions are frame-to-frame (`alpha_t(s) = emit_t(s) + max_pred(alpha_{t-1}(p) - cost)`),
 * so the graph has no epsilon arcs and a step is a single linear sweep.
 */

import { PHONE_CLASS_COUNT, TRACK_PHONE_COUNT, TRACK_TO_COARSE_CLASS } from './phoneInventory';

export interface DecoderVariant {
  classes: number[];
  cost: number;
  /** Optional bitmask of PronSource bits (1=iast, 2=phonetic, 4=classical; 0 = unbiased) */
  sourceMask?: number;
}

export interface DecoderSyllable {
  variants: DecoderVariant[];
}

export interface RecitationDecoderParams {
  /** Penalty (nats/frame) of explaining a speech peak with the garbage filler instead of the text */
  garbagePenalty: number;
  /** Cost of silently skipping one syllable (blank -> next junction) */
  skipCost: number;
  /** Cost of abandoning one mispronounced syllable (garbage -> next junction) */
  mispronounceCost: number;
  /** Multiplier on blank log-prob for in-text blank states (>1 stops blanks from swallowing phone spikes) */
  blankScale: number;
  /** Cost of entering any syllable's phone chain (insertion penalty vs. garbage) */
  syllableCost: number;
  /** Per-frame cost of lingering in a blank INSIDE a syllable (duration model: a syllable's
   *  phones are contiguous, long pauses only happen at syllable junctions) */
  intraBlankLoopCost: number;
  /** Extra garbage penalty (nats/frame) for mid-line junctions (0 < k < K). Kept at 0 by default
   *  so JG_0 / JG_K never become absorbing sinks that starve mid-line hypotheses during retries,
   *  hesitations, or repeated syllables; false advances on unrelated speech are gated by per-path
   *  GOP token acceptance and decaying junction gap checks. */
  midGarbageExtra: number;
  /** Feature dimension of emission frames (17 coarse PhoneClass or 37 fine TrackPhone) */
  numClasses?: number;
  /** Enables Interspeech-2023-style Disfluency self-repeat absorption chains at each junction k >= 1 */
  enableRepeatArcs?: boolean;
  /** Entry cost (nats) of repeating the immediately preceding syllable without advancing cursor */
  repeatCost?: number;
  /** Optional global syllable indices where each line begins (for line-restart arcs & cross-line skip blocking) */
  lineStarts?: ArrayLike<number>;
  /** Enables backward restart arcs from mid-line junctions k to JB_{lineStart} (default false) */
  enableLineRestartArcs?: boolean;
  /** Entry cost (nats) of restarting the current line from its first syllable (default 1.8) */
  lineRestartCost?: number;
}

export const DEFAULT_DECODER_PARAMS: RecitationDecoderParams = {
  garbagePenalty: 1.8,
  skipCost: 8,
  mispronounceCost: 6,
  // Scale CTC blank log-prob uniformly on JB, INTRA_BLANK, and JG's blank branch:
  // on silence (`p(blk) >= 0.98`, `log p ≈ -0.01`), `1.7 * log p` is virtually identical,
  // whereas on 40–70% speech transition frames where posterior splits across phones
  // (`blk=0.43, m=0.15, n=0.13`), JB/JG can no longer outscore the winning speech phone
  // or swallow soft syllables (`mu`, `hu`) before they enter the syllable chain.
  blankScale: 1.7,
  syllableCost: 0,
  intraBlankLoopCost: 0.15,
  midGarbageExtra: 0,
  numClasses: PHONE_CLASS_COUNT,
  enableRepeatArcs: false,
  repeatCost: 1.1,
  enableLineRestartArcs: false,
  lineRestartCost: 2.0,
};

export const STATE_KIND_JB = 0;
export const STATE_KIND_JG = 1;
export const STATE_KIND_TOKEN = 2;
export const STATE_KIND_INTRA_BLANK = 3;

export const NEG_INF = -1e30;

const MAX_REPEAT_VARIANTS = 2;

function isPrefixOrEqualClasses(
  prefix: readonly number[],
  target: readonly number[],
  coarseMap?: Uint8Array
): boolean {
  if (prefix.length === 0 || prefix.length > target.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    const a = coarseMap ? coarseMap[prefix[i]] : prefix[i];
    const b = coarseMap ? coarseMap[target[i]] : target[i];
    if (a !== b) return false;
  }
  return true;
}

export interface RecitationGraph {
  numSyllables: number;
  numStates: number;
  /** Number of emission classes per frame (17 for coarse PhoneClass, 37 for fine TrackPhone) */
  numClasses: number;
  /** True when dynamic single-anchor mid-line restart arcs are enabled on this graph */
  hasLineRestartArcs?: boolean;
  /** -1 garbage, 0 blank, 1..(numClasses-1) phone class */
  label: Int8Array;
  kind: Uint8Array;
  /** 1 for Disfluency self-repeat absorption states (do not advance cursor or count as chatter) */
  isRepeat: Uint8Array;
  /** Bitmask of PronSource bits (1=iast, 2=phonetic, 4=classical) on entry token states (0 elsewhere) */
  sourceMask: Uint8Array;
  /** Syllable index the state belongs to (junction k -> k) */
  syl: Int32Array;
  /** Variant index within its syllable (-1 for junctions / repeat chains) */
  variant: Int16Array;
  /** Token position within variant chain (-1 for junctions; intra blank B_i -> i - 0.5 encoded as i) */
  tokPos: Int16Array;
  /** Chain length (tokens) of the state's variant (0 for junctions) */
  chainLen: Int16Array;
  /** CSR incoming arcs (self loops implicit) */
  inStart: Int32Array;
  inFrom: Int32Array;
  inCost: Float32Array;
  /** sylStart[k] = index of JB_k (k in 0..K); sylStart[K + 1] = numStates */
  sylStart: Int32Array;
  /** Multiplier applied to blank emissions of in-text blank states */
  blankScale: number;
  /** Self-loop cost per state */
  loopCost: Float32Array;
  /** Pronunciation-variant cost of token / intra-blank states (0 for junctions) */
  variantCost: Float32Array;
  /** emptyOk[k] = 1 when syllable k may legitimately be silent (no readable phones) */
  emptyOk: Uint8Array;
}

export function buildRecitationGraph(
  syllables: DecoderSyllable[],
  params: RecitationDecoderParams = DEFAULT_DECODER_PARAMS
): RecitationGraph {
  const K = syllables.length;
  const numClasses = params.numClasses ?? PHONE_CLASS_COUNT;
  const enableRepeatArcs = params.enableRepeatArcs ?? false;
  const repeatCost = params.repeatCost ?? 1.1;
  const enableLineRestartArcs = params.enableLineRestartArcs ?? false;

  const isLineStart = new Uint8Array(K + 1);
  isLineStart[0] = 1;
  isLineStart[K] = 1;
  if (params.lineStarts && params.lineStarts.length > 0) {
    for (let i = 0; i < params.lineStarts.length; i++) {
      const idx = params.lineStarts[i];
      if (idx >= 0 && idx <= K) isLineStart[idx] = 1;
    }
  }

  const label: number[] = [];
  const kind: number[] = [];
  const isRepeat: number[] = [];
  const sourceMaskArr: number[] = [];
  const sylArr: number[] = [];
  const variantArr: number[] = [];
  const tokPosArr: number[] = [];
  const chainLenArr: number[] = [];
  const varCostArr: number[] = [];
  const edges: { to: number; from: number; cost: number }[] = [];
  const sylStart = new Int32Array(K + 2);

  const addState = (
    lab: number,
    kd: number,
    k: number,
    v: number,
    pos: number,
    len: number,
    vCost = 0,
    rep = 0,
    srcMask = 0
  ): number => {
    label.push(lab);
    kind.push(kd);
    isRepeat.push(rep);
    sourceMaskArr.push(srcMask);
    sylArr.push(k);
    variantArr.push(v);
    tokPosArr.push(pos);
    chainLenArr.push(len);
    varCostArr.push(vCost);
    return label.length - 1;
  };

  // exits of previous syllable: last token states with their class
  let prevExits: { state: number; cls: number }[] = [];
  let prevJB = -1;
  let prevJG = -1;
  let prevEmptyCost = Infinity;

  for (let k = 0; k <= K; k++) {
    sylStart[k] = label.length;
    const jb = addState(0, STATE_KIND_JB, k, -1, -1, 0);
    const jg = addState(-1, STATE_KIND_JG, k, -1, -1, 0);
    edges.push({ to: jb, from: jg, cost: 0 });
    edges.push({ to: jg, from: jb, cost: 0 });
    for (const ex of prevExits) {
      edges.push({ to: jb, from: ex.state, cost: 0 });
      edges.push({ to: jg, from: ex.state, cost: 0 });
    }
    if (prevJB >= 0) {
      // Allow mid-line 1-syllable skip/abandon (or empty syllable), but NEVER skip silently across
      // a line boundary (e.g. skipping the end of line L to jump onto a matching phrase on line L+1).
      const crossingLineBoundary = isLineStart[k] === 1;
      if (!crossingLineBoundary || prevEmptyCost <= 1) {
        edges.push({ to: jb, from: prevJB, cost: Math.min(params.skipCost, prevEmptyCost) });
        edges.push({ to: jg, from: prevJG, cost: Math.min(params.mispronounceCost, prevEmptyCost) });
      }
    }

    // Disfluency self-repeat absorption chains at junction k >= 1:
    // Allows repeating syllable k-1 cleanly (JB_k/JG_k -> repeat_chain(k-1) -> JB_k/JG_k)
    // without moving backward, double-counting, or accumulating garbage/chatter debt.
    // Reduplication guard: omit ALL self-repeat chains at junction `k` whenever canonical variants
    // of syllable `k - 1` match or prefix canonical variants of:
    //   - Period-1 (`A | A`): syllable `k` (e.g. `nā nāṃ`, `ta ta`)
    //   - Period-2 (`A B | A B`): syllable `k + 1` within the same line (e.g. `mu hu | mu hu`,
    //     `ma ra | ma ra`, `gate | gate`), preventing `J_1 -> repeat(A) -> J_1 -> B -> J_2`
    //     from stealing the second half `A_2 B_2` and collapsing Viterbi margin
    //   - Period-3 (`A B C | A B C`): syllable `k + 2` within the same line when `k` also
    //     overlaps `k + 3` (e.g. `oṃ ma ṇi | oṃ ma ṇi`)
    if (enableRepeatArcs && k >= 1) {
      const coarseMap = numClasses === TRACK_PHONE_COUNT ? TRACK_TO_COARSE_CLASS : undefined;
      const canonicalOf = (idx: number) =>
        idx >= 0 && idx < K
          ? syllables[idx].variants.filter((nv) => nv.classes.length > 0 && nv.cost <= 1.0)
          : [];
      const variantsOverlap = (
        a: readonly { classes: number[] }[],
        b: readonly { classes: number[] }[]
      ): boolean =>
        a.some((va) =>
          b.some(
            (vb) =>
              isPrefixOrEqualClasses(va.classes, vb.classes, coarseMap) ||
              isPrefixOrEqualClasses(vb.classes, va.classes, coarseMap)
          )
        );
      const prevCanonical = canonicalOf(k - 1);
      const nextCanonical = canonicalOf(k);
      const sameLineNext2 = k + 1 < K && isLineStart[k] === 0 && isLineStart[k + 1] === 0;
      const sameLineNext3 = sameLineNext2 && k + 2 < K && isLineStart[k + 2] === 0;
      const sameLineNext4 = sameLineNext3 && k + 3 < K && isLineStart[k + 3] === 0;
      const isPeriod1Redup = nextCanonical.length > 0 && variantsOverlap(prevCanonical, nextCanonical);
      const isPeriod2Redup = sameLineNext2 && variantsOverlap(prevCanonical, canonicalOf(k + 1));
      const isPeriod3Redup =
        sameLineNext4 &&
        variantsOverlap(prevCanonical, canonicalOf(k + 2)) &&
        variantsOverlap(nextCanonical, canonicalOf(k + 3));
      const isReduplicatedJunction = isPeriod1Redup || isPeriod2Redup || isPeriod3Redup;
      const prevVars = isReduplicatedJunction
        ? []
        : syllables[k - 1].variants
            .filter((v) => v.classes.length > 0)
            .slice()
            .sort((a, b) => a.cost - b.cost)
            .slice(0, MAX_REPEAT_VARIANTS);
      for (const rv of prevVars) {
        const cls = rv.classes;
        const n = cls.length;
        let prevTok = -1;
        for (let i = 0; i < n; i++) {
          let intra = -1;
          if (i > 0) {
            intra = addState(0, STATE_KIND_INTRA_BLANK, k, -1, i, n, rv.cost, 1, 0);
            edges.push({ to: intra, from: prevTok, cost: 0 });
          }
          const tok = addState(
            cls[i],
            STATE_KIND_TOKEN,
            k,
            -1,
            i,
            n,
            rv.cost,
            1,
            i === 0 ? (rv.sourceMask ?? 0) : 0
          );
          if (i === 0) {
            const entry = repeatCost + rv.cost;
            edges.push({ to: tok, from: jb, cost: entry });
            edges.push({ to: tok, from: jg, cost: entry });
          } else {
            edges.push({ to: tok, from: intra, cost: 0 });
            if (cls[i] !== cls[i - 1]) edges.push({ to: tok, from: prevTok, cost: 0 });
          }
          prevTok = tok;
        }
        if (prevTok >= 0) {
          edges.push({ to: jb, from: prevTok, cost: 0 });
          edges.push({ to: jg, from: prevTok, cost: 0 });
        }
      }
    }

    if (k === K) break;

    const exits: { state: number; cls: number }[] = [];
    const variants = syllables[k].variants;
    prevEmptyCost = Infinity;
    for (const v of variants) if (v.classes.length === 0) prevEmptyCost = Math.min(prevEmptyCost, v.cost);
    variants.forEach((variant, vIdx) => {
      const cls = variant.classes;
      const n = cls.length;
      if (n === 0) return;
      let prevTok = -1;
      for (let i = 0; i < n; i++) {
        let intra = -1;
        if (i > 0) {
          intra = addState(0, STATE_KIND_INTRA_BLANK, k, vIdx, i, n, variant.cost, 0, 0);
          edges.push({ to: intra, from: prevTok, cost: 0 });
        }
        const tok = addState(
          cls[i],
          STATE_KIND_TOKEN,
          k,
          vIdx,
          i,
          n,
          variant.cost,
          0,
          i === 0 ? (variant.sourceMask ?? 0) : 0
        );
        if (i === 0) {
          const entry = variant.cost + (params.syllableCost ?? 0);
          edges.push({ to: tok, from: jb, cost: entry });
          edges.push({ to: tok, from: jg, cost: entry });
          for (const ex of prevExits) {
            if (ex.cls !== cls[0]) edges.push({ to: tok, from: ex.state, cost: entry });
          }
        } else {
          edges.push({ to: tok, from: intra, cost: 0 });
          if (cls[i] !== cls[i - 1]) edges.push({ to: tok, from: prevTok, cost: 0 });
        }
        prevTok = tok;
      }
      exits.push({ state: prevTok, cls: cls[n - 1] });
    });
    prevExits = exits;
    prevJB = jb;
    prevJG = jg;
  }
  const numStates = label.length;
  sylStart[K + 1] = numStates;

  // CSR by destination
  const counts = new Int32Array(numStates + 1);
  for (const e of edges) counts[e.to + 1]++;
  for (let i = 0; i < numStates; i++) counts[i + 1] += counts[i];
  const inStart = counts.slice();
  const fill = counts.slice(0, numStates);
  const inFrom = new Int32Array(edges.length);
  const inCost = new Float32Array(edges.length);
  for (const e of edges) {
    const at = fill[e.to]++;
    inFrom[at] = e.from;
    inCost[at] = e.cost;
  }

  return {
    numSyllables: K,
    numStates,
    numClasses,
    hasLineRestartArcs: enableLineRestartArcs,
    label: Int8Array.from(label),
    kind: Uint8Array.from(kind),
    isRepeat: Uint8Array.from(isRepeat),
    sourceMask: Uint8Array.from(sourceMaskArr),
    syl: Int32Array.from(sylArr),
    variant: Int16Array.from(variantArr),
    tokPos: Int16Array.from(tokPosArr),
    chainLen: Int16Array.from(chainLenArr),
    inStart,
    inFrom,
    inCost,
    sylStart,
    blankScale: params.blankScale ?? 1,
    loopCost: Float32Array.from(kind, (k) => (k === STATE_KIND_INTRA_BLANK ? params.intraBlankLoopCost ?? 0 : 0)),
    variantCost: Float32Array.from(varCostArr),
    emptyOk: Uint8Array.from({ length: K + 1 }, (_, k) =>
      k < K && syllables[k].variants.some((v) => v.classes.length === 0 && v.cost <= 1) ? 1 : 0
    ),
  };
}

/** Garbage/filler emission: blank-like on silence, `best non-blank - penalty` on speech peaks. */
export function garbageEmission(
  classFrame: Float32Array,
  offset: number,
  penalty: number,
  numClasses = PHONE_CLASS_COUNT,
  blankScale = 1
): number {
  let bestNb = NEG_INF;
  for (let c = 1; c < numClasses; c++) {
    const v = classFrame[offset + c];
    if (v > bestNb) bestNb = v;
  }
  const blank = classFrame[offset];
  return Math.max(blank * blankScale, bestNb - penalty);
}

export interface DynamicRestartArc {
  /** Destination junction blank state (e.g. JB_{curLineStart}, JB_{mid}, or JB_{displayedCompleted}) */
  toState: number;
  /** Source junction blank state (JB_{src}); JG is fromJB + 1 */
  fromJB: number;
  /** Transition penalty in nats */
  cost: number;
}

/**
 * One Viterbi frame step restricted to states [sLo, sHi). States outside the range are treated
 * as -inf. Returns the max alpha (for normalization). Optionally records backpointers, applies
 * dynamic per-source reading-style entry biases (`styleBiases`: `[iast, phonetic, classical]`),
 * and optionally injects dynamic retry/restart arcs (line-start restart, long-line mid-phrase
 * partial restart, and stranded-ahead retry back to the active cursor).
 */
export function viterbiStep(
  g: RecitationGraph,
  prev: Float64Array,
  next: Float64Array,
  classFrame: Float32Array,
  frameOffset: number,
  garbage: number,
  sLo: number,
  sHi: number,
  backptr?: Int32Array,
  backOffset = 0,
  midGarbage = garbage,
  styleBiases?: Float32Array,
  restartArc?: DynamicRestartArc | readonly DynamicRestartArc[]
): number {
  let frameMax = NEG_INF;
  const { label, kind, syl, numSyllables, inStart, inFrom, inCost, blankScale, loopCost, sourceMask } = g;
  const b0 = styleBiases ? styleBiases[0] : 0;
  const b1 = styleBiases ? styleBiases[1] : 0;
  const b2 = styleBiases ? styleBiases[2] : 0;
  const hasBias = styleBiases !== undefined && (b0 > 0 || b1 > 0 || b2 > 0);
  const restartList: readonly DynamicRestartArc[] | null = !restartArc
    ? null
    : Array.isArray(restartArc)
      ? restartArc.length > 0
        ? restartArc
        : null
      : [restartArc as DynamicRestartArc];
  let minRestartTo = 2147483647;
  let maxRestartTo = -1;
  if (restartList) {
    for (let i = 0; i < restartList.length; i++) {
      const t = restartList[i].toState;
      if (t < minRestartTo) minRestartTo = t;
      if (t > maxRestartTo) maxRestartTo = t;
    }
  }

  for (let s = sLo; s < sHi; s++) {
    let best = prev[s] - loopCost[s];
    let arg = s;
    let entryBias = 0;
    if (hasBias) {
      const m = sourceMask[s];
      if (m !== 0) {
        let b = Infinity;
        if ((m & 1) !== 0 && b0 < b) b = b0;
        if ((m & 2) !== 0 && b1 < b) b = b1;
        if ((m & 4) !== 0 && b2 < b) b = b2;
        if (b < Infinity) entryBias = b;
      }
    }
    const a0 = inStart[s];
    const a1 = inStart[s + 1];
    for (let a = a0; a < a1; a++) {
      const from = inFrom[a];
      if (from < sLo || from >= sHi) continue;
      const v = prev[from] - inCost[a] - entryBias;
      if (v > best) {
        best = v;
        arg = from;
      }
    }
    if (restartList && kind[s] === STATE_KIND_JB && s >= minRestartTo && s <= maxRestartTo) {
      for (let i = 0; i < restartList.length; i++) {
        const arc = restartList[i];
        if (arc.toState !== s) continue;
        const fromJB = arc.fromJB;
        if (fromJB < sLo || fromJB + 1 >= sHi) continue;
        const vJB = prev[fromJB] - arc.cost;
        if (vJB > best) {
          best = vJB;
          arg = fromJB;
        }
        const vJG = prev[fromJB + 1] - arc.cost;
        if (vJG > best) {
          best = vJG;
          arg = fromJB + 1;
        }
      }
    }
    if (best <= NEG_INF / 2) {
      next[s] = NEG_INF;
      if (backptr) backptr[backOffset + s] = -1;
      continue;
    }
    const lab = label[s];
    const emit =
      lab < 0
        ? syl[s] === 0 || syl[s] === numSyllables
          ? garbage
          : midGarbage
        : lab === 0
          ? classFrame[frameOffset] * blankScale
          : classFrame[frameOffset + lab];
    const v = best + emit;
    next[s] = v;
    if (backptr) backptr[backOffset + s] = arg;
    if (v > frameMax) frameMax = v;
  }
  return frameMax;
}

/** Number of syllables completed when the decoder sits in state `s`. */
export function stateCompletedCount(g: RecitationGraph, s: number): number {
  return g.syl[s];
}

/** Sub-syllable karaoke progress [0, 1) for forward token / intra-blank states (0 for junctions & repeats). */
export function stateSyllableFill(g: RecitationGraph, s: number): number {
  if (g.isRepeat[s] === 1) return 0;
  const kd = g.kind[s];
  if (kd === STATE_KIND_JB || kd === STATE_KIND_JG) return 0;
  const n = Math.max(1, g.chainLen[s]);
  const pos = g.tokPos[s];
  return Math.min(0.95, (pos + (kd === STATE_KIND_TOKEN ? 1 : 0.5)) / (n + 0.25));
}
