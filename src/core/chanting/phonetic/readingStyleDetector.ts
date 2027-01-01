/**
 * src/core/chanting/phonetic/readingStyleDetector.ts
 *
 * Online Bayesian reading-style detector that infers in real time whether the practitioner
 * is chanting Sanskrit (IAST 梵音), Modern Phonetic Chinese (梵音拼读), or Classical Chinese
 * transliteration (古汉音译) — even when a script layer (such as 古汉) is hidden on screen.
 *
 * How it works:
 *  - On each confirmed syllable's local ZIPA 127-dim IPA frame span `[startFrame, endFrame)`,
 *    we compute the exact CTC forward log-likelihood for each column's fine-phone variants
 *    (`variantsBySource.iast` vs `.phonetic` vs `.classical`).
 *  - Non-diagnostic syllables (where columns sound nearly identical, spread < 0.35 nats) are
 *    ignored so they never dilute accumulated evidence.
 *  - Diagnostic syllables (e.g. `bhe`/贝/鞞, `ra`/啦/囉, `bhū`/部/沒, `ṭa`/达/怛) update a
 *    decayed Bayesian posterior (`gamma = 0.86`) so mid-sutra style switches lock on within
 *    2–4 syllables.
 *  - Produces:
 *      1. Dynamic Viterbi variant cost biases (`getStyleCostBias()`) that suppress interference
 *         from inactive columns without ever blocking a genuine mid-session switch.
 *      2. Resolved scoring standard (`sanskrit` | `modern` | `classical`) for `'auto'` mode.
 */

import { ZIPA_BLANK_ID, ZIPA_VOCAB_SIZE } from './phoneInventory';
import type { PhoneSpec, PronSource, PronVariant, SyllablePronunciation } from './pronunciationLexicon';

export type DetectedReadingStyle = 'sanskrit' | 'modern' | 'classical';

export interface VisibleStyleSources {
  iast: boolean;
  phonetic: boolean;
  classical: boolean;
}

export interface ReadingStyleSnapshot {
  /** Currently inferred dominant reading style */
  style: DetectedReadingStyle;
  /** Corresponding lexicon source (`iast` | `phonetic` | `classical`) */
  source: PronSource;
  /** Posterior probability of the dominant style (0..1) */
  confidence: number;
  /** Full posterior distribution across the three columns */
  probs: Record<PronSource, number>;
  /** Number of acoustically diagnostic syllables observed so far */
  diagnosticCount: number;
  /** True once acoustic evidence has confidently locked onto a style */
  locked: boolean;
}

export function sourceToReadingStyle(source: PronSource): DetectedReadingStyle {
  if (source === 'iast') return 'sanskrit';
  if (source === 'classical') return 'classical';
  return 'modern';
}

export function readingStyleLabelZh(style: DetectedReadingStyle): string {
  if (style === 'sanskrit') return '梵音';
  if (style === 'classical') return '古汉';
  return '拼读';
}

const NEG_INF = -1e30;
const SOURCES: readonly PronSource[] = ['iast', 'phonetic', 'classical'];

function logAddExp(a: number, b: number): number {
  if (a <= NEG_INF * 0.5) return b;
  if (b <= NEG_INF * 0.5) return a;
  return a > b ? a + Math.log1p(Math.exp(b - a)) : b + Math.log1p(Math.exp(a - b));
}

function framePhoneLogProb(
  tokenLogProbs: Float32Array,
  frameOffset: number,
  fineIds: readonly number[]
): number {
  if (fineIds.length === 0) return NEG_INF;
  let maxV = -Infinity;
  for (let i = 0; i < fineIds.length; i++) {
    const v = tokenLogProbs[frameOffset + fineIds[i]];
    if (v > maxV) maxV = v;
  }
  if (!Number.isFinite(maxV)) return NEG_INF;
  let sum = 0;
  for (let i = 0; i < fineIds.length; i++) {
    sum += Math.exp(tokenLogProbs[frameOffset + fineIds[i]] - maxV);
  }
  return maxV + Math.log(sum);
}

/**
 * Exact CTC forward log-likelihood `log P(phones | tokenLogProbs[startFrame..endFrame))`
 * over ZIPA's 127-token posterior matrix.
 */
export function ctcForwardFineLogProb(
  tokenLogProbs: Float32Array,
  startFrame: number,
  endFrame: number,
  phones: readonly PhoneSpec[]
): number {
  const T = endFrame - startFrame;
  const L = phones.length;
  if (L === 0 || T <= 0 || T < L) return NEG_INF;

  const S = 2 * L + 1; // [blk, p0, blk, p1, ..., blk]
  let prev = new Float64Array(S).fill(NEG_INF);
  let curr = new Float64Array(S).fill(NEG_INF);

  const off0 = startFrame * ZIPA_VOCAB_SIZE;
  prev[0] = tokenLogProbs[off0 + ZIPA_BLANK_ID];
  prev[1] = framePhoneLogProb(tokenLogProbs, off0, phones[0].fine);

  for (let t = 1; t < T; t++) {
    const off = (startFrame + t) * ZIPA_VOCAB_SIZE;
    const blkLp = tokenLogProbs[off + ZIPA_BLANK_ID];
    curr.fill(NEG_INF);

    for (let s = 0; s < S; s++) {
      let acc = prev[s];
      if (s > 0) acc = logAddExp(acc, prev[s - 1]);
      if ((s & 1) === 1 && s >= 3) {
        const curPhone = phones[(s - 1) >> 1];
        const prevPhone = phones[(s - 3) >> 1];
        // CTC allows skipping intermediate blank when adjacent phones are distinct
        if (curPhone.track !== prevPhone.track) {
          acc = logAddExp(acc, prev[s - 2]);
        }
      }
      if (acc <= NEG_INF * 0.5) continue;
      const emit = (s & 1) === 0 ? blkLp : framePhoneLogProb(tokenLogProbs, off, phones[(s - 1) >> 1].fine);
      curr[s] = acc + emit;
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return logAddExp(prev[S - 1], prev[S - 2]);
}

function getSourceVariants(pron: SyllablePronunciation, source: PronSource): PronVariant[] {
  if (pron.variantsBySource) {
    return pron.variantsBySource[source] ?? [];
  }
  const out: PronVariant[] = [];
  for (const v of pron.variants) {
    if (v.source === source) out.push(v);
    if (v.equivalents) {
      for (const eq of v.equivalents) {
        if (eq.source === source) out.push(eq);
      }
    }
  }
  out.sort((a, b) => a.cost - b.cost);
  return out;
}

export interface ReadingStyleDetectorConfig {
  /** Exponential forgetting factor per diagnostic syllable (0.86 => ~5-syllable half-life) */
  decay: number;
  /** Minimum log-likelihood spread across columns to count as acoustically diagnostic */
  minDiagnosticSpread: number;
  /** Cap per-syllable log-likelihood penalty so one noisy syllable cannot hijack the lock */
  maxStepDelta: number;
  /** Floor on decayed log-evidence so switching styles mid-sutra remains fast */
  logFloor: number;
  /** Gentle initial log-prior penalty for script layers hidden in the UI */
  hiddenPriorPenalty: number;
}

export const DEFAULT_STYLE_DETECTOR_CONFIG: ReadingStyleDetectorConfig = {
  decay: 0.86,
  minDiagnosticSpread: 0.38,
  maxStepDelta: 3.6,
  logFloor: -8.5,
  hiddenPriorPenalty: -0.55,
};

export class OnlineReadingStyleDetector {
  private readonly cfg: ReadingStyleDetectorConfig;
  private visible: VisibleStyleSources;
  private logEv: Record<PronSource, number> = { iast: 0, phonetic: 0, classical: -0.55 };
  private observedCounts: Record<PronSource, number> = { iast: 0, phonetic: 0, classical: 0 };
  private diagnosticCount = 0;

  constructor(
    visibleSources: VisibleStyleSources = { iast: true, phonetic: true, classical: false },
    config: Partial<ReadingStyleDetectorConfig> = {}
  ) {
    this.cfg = { ...DEFAULT_STYLE_DETECTOR_CONFIG, ...config };
    this.visible = { ...visibleSources };
    this.applyInitialPrior();
  }

  private applyInitialPrior(): void {
    const p = this.cfg.hiddenPriorPenalty;
    this.logEv = {
      iast: this.visible.iast ? 0 : p,
      phonetic: this.visible.phonetic ? 0 : p,
      classical: this.visible.classical ? 0 : p,
    };
    this.normalizeLogEv();
  }

  /** Updates UI visibility hints (only shifts the prior before acoustic lock is established). */
  setVisibleSources(visibleSources: VisibleStyleSources): void {
    this.visible = { ...visibleSources };
    if (this.diagnosticCount === 0) {
      this.applyInitialPrior();
    }
  }

  reset(visibleSources?: VisibleStyleSources): void {
    if (visibleSources) this.visible = { ...visibleSources };
    this.diagnosticCount = 0;
    this.observedCounts = { iast: 0, phonetic: 0, classical: 0 };
    this.applyInitialPrior();
  }

  /**
   * Observes one confirmed syllable's ZIPA posterior window and updates the Bayesian style state.
   * Returns the updated snapshot.
   */
  observeSyllable(
    pron: SyllablePronunciation,
    tokenLogProbs: Float32Array,
    startFrame: number,
    endFrame: number
  ): ReadingStyleSnapshot {
    const totalFrames = Math.floor(tokenLogProbs.length / ZIPA_VOCAB_SIZE);
    const sF = Math.max(0, Math.min(totalFrames, startFrame));
    const eF = Math.max(sF, Math.min(totalFrames, endFrame));
    if (eF - sF < 2) return this.getSnapshot();

    const scores: Partial<Record<PronSource, number>> = {};
    const minPhonesBySrc: Partial<Record<PronSource, number>> = {};
    let available = 0;
    let bestScore = NEG_INF;
    let worstScore = Infinity;
    const winFrames = eF - sF;

    for (const src of SOURCES) {
      const vars = getSourceVariants(pron, src).slice(0, 4);
      if (vars.length === 0) continue;
      let minPhones = Infinity;
      let srcBest = NEG_INF;
      for (const v of vars) {
        if (v.phones.length > 0 && v.phones.length < minPhones) {
          minPhones = v.phones.length;
        }
        if (v.cost > 1.3 && srcBest > NEG_INF * 0.5) continue;
        const ll = ctcForwardFineLogProb(tokenLogProbs, sF, eF, v.phones);
        if (ll <= NEG_INF * 0.5) continue;
        const adjusted = ll - 0.18 * v.cost;
        if (adjusted > srcBest) srcBest = adjusted;
      }
      if (minPhones < Infinity) minPhonesBySrc[src] = minPhones;
      // If a column has valid variants but the local fast-chanting window is shorter than its
      // shortest phone sequence (e.g. 2-char 古汉 `喝囉`/`怛那` needing 4-5 frames inside a 4-frame
      // burst), do not let shorter-phone columns win a fake comparison on this truncated slice.
      if (srcBest <= NEG_INF * 0.5 && minPhones > winFrames && minPhones < Infinity) {
        return this.getSnapshot();
      }
      if (srcBest > NEG_INF * 0.5) {
        scores[src] = srcBest;
        available += 1;
        if (srcBest > bestScore) bestScore = srcBest;
        if (srcBest < worstScore) worstScore = srcBest;
      }
    }

    // If one column maps multiple Han characters (e.g. 3-char `喝囉怛` = 6 phones) to a single
    // 2-3 phone Sanskrit/Modern syllable, a narrow/fast slice (< minPhones * 2) systematically
    // under-scores the longer-phone column. Treat such asymmetric slices as non-diagnostic.
    let shortestMinPhones = Infinity;
    for (const src of SOURCES) {
      const mp = minPhonesBySrc[src];
      if (mp !== undefined && mp < shortestMinPhones) shortestMinPhones = mp;
    }
    for (const src of SOURCES) {
      const mp = minPhonesBySrc[src];
      if (mp !== undefined && mp >= shortestMinPhones + 2 && winFrames < mp * 2) {
        return this.getSnapshot();
      }
    }

    if (available < 2 || bestScore - worstScore < this.cfg.minDiagnosticSpread) {
      return this.getSnapshot();
    }

    // Decayed Bayesian update over available sources.
    // Unobserved sources (e.g. a hidden script column with empty classicalChars) must NEVER
    // drift upward past observed sources merely because decay shrinks negative logEv toward 0
    // while observed sources incur negative deltas. Track the observed sources' max shift and
    // cap never-observed sources at the best observed source plus their visibility prior.
    const { decay, maxStepDelta, logFloor, hiddenPriorPenalty } = this.cfg;
    let maxObsBefore = NEG_INF;
    let maxObsAfter = NEG_INF;
    for (const src of SOURCES) {
      const sc = scores[src];
      if (sc === undefined) continue;
      if (this.logEv[src] > maxObsBefore) maxObsBefore = this.logEv[src];
      const delta = Math.max(-maxStepDelta, Math.min(0, sc - bestScore));
      const updated = Math.max(logFloor, this.logEv[src] * decay + delta);
      this.logEv[src] = updated;
      this.observedCounts[src] += 1;
      if (updated > maxObsAfter) maxObsAfter = updated;
    }
    const obsShift =
      maxObsBefore > NEG_INF * 0.5 ? Math.min(0, maxObsAfter - maxObsBefore * decay) : 0;
    for (const src of SOURCES) {
      if (scores[src] !== undefined) continue;
      let nextVal = Math.max(logFloor, this.logEv[src] * decay + obsShift);
      if (this.observedCounts[src] === 0 && maxObsAfter > NEG_INF * 0.5) {
        const cap = maxObsAfter + (this.visible[src] ? 0 : hiddenPriorPenalty);
        if (nextVal > cap) nextVal = cap;
      }
      this.logEv[src] = nextVal;
    }
    this.normalizeLogEv();
    this.diagnosticCount += 1;
    return this.getSnapshot();
  }

  /**
   * Computes current posterior probabilities and dominant detected style.
   */
  getSnapshot(): ReadingStyleSnapshot {
    const maxL = Math.max(this.logEv.iast, this.logEv.phonetic, this.logEv.classical);
    const eI = Math.exp(this.logEv.iast - maxL);
    const eP = Math.exp(this.logEv.phonetic - maxL);
    const eC = Math.exp(this.logEv.classical - maxL);
    const Z = eI + eP + eC || 1;
    const probs: Record<PronSource, number> = {
      iast: eI / Z,
      phonetic: eP / Z,
      classical: eC / Z,
    };

    // Tie-break preference: visible sources first, then iast > phonetic > classical
    let bestSrc: PronSource = 'iast';
    let bestP = -1;
    for (const src of SOURCES) {
      const p = probs[src];
      if (p > bestP + 1e-6) {
        bestP = p;
        bestSrc = src;
      }
    }

    return {
      style: sourceToReadingStyle(bestSrc),
      source: bestSrc,
      confidence: bestP,
      probs,
      diagnosticCount: this.diagnosticCount,
      locked: this.diagnosticCount >= 2 && bestP >= 0.58,
    };
  }

  /**
   * Returns soft Viterbi variant cost penalties (in nats, >= 0) per source.
   * Dominant style pays `0`; competing styles pay a bounded soft penalty (`<= 1.5` nats) so
   * hidden columns do not interfere while a genuine mid-sutra style switch still succeeds immediately.
   */
  getStyleCostBias(): Record<PronSource, number> {
    const snap = this.getSnapshot();
    const { probs, diagnosticCount } = snap;
    // Before acoustic evidence arrives, apply only a light prior against hidden columns
    if (diagnosticCount === 0) {
      return {
        iast: this.visible.iast ? 0 : 0.45,
        phonetic: this.visible.phonetic ? 0 : 0.45,
        classical: this.visible.classical ? 0 : 0.65,
      };
    }

    // Soft negative-log-posterior bias, capped so switching visible styles stays instantaneous,
    // while hidden Classical Han is suppressed strongly once Sanskrit/Modern chanting is confirmed.
    const maxP = Math.max(probs.iast, probs.phonetic, probs.classical, 1e-4);
    const suppressHiddenClassical =
      !this.visible.classical && diagnosticCount >= 2 && probs.classical < 0.08 && snap.source !== 'classical';
    const rawBias = (src: PronSource): number => {
      if (src === 'classical' && suppressHiddenClassical) {
        return 4.0;
      }
      const ratio = Math.max(probs[src], 1e-4) / maxP;
      const cap = this.visible[src] ? 1.15 : 1.5;
      const b = Math.min(cap, -0.55 * Math.log(ratio));
      // Keep Sanskrit & Modern Phonetic gently coupled when either leads (closely related readings)
      if (
        (snap.source === 'iast' && src === 'phonetic') ||
        (snap.source === 'phonetic' && src === 'iast')
      ) {
        return Math.min(0.55, b);
      }
      return b;
    };

    return {
      iast: rawBias('iast'),
      phonetic: rawBias('phonetic'),
      classical: rawBias('classical'),
    };
  }

  private normalizeLogEv(): void {
    const maxL = Math.max(this.logEv.iast, this.logEv.phonetic, this.logEv.classical);
    this.logEv.iast = Math.max(this.cfg.logFloor, this.logEv.iast - maxL);
    this.logEv.phonetic = Math.max(this.cfg.logFloor, this.logEv.phonetic - maxL);
    this.logEv.classical = Math.max(this.cfg.logFloor, this.logEv.classical - maxL);
  }
}
