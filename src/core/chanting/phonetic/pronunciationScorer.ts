/**
 * src/core/chanting/phonetic/pronunciationScorer.ts
 *
 * Post-line pronunciation assessment ("句末精评"): forced alignment of the finished line against
 * its compiled readings + GOP-style (Goodness of Pronunciation) scoring per phone, with
 * Sanskrit-specific diagnostics (aspiration ʰ, vowel length ː, retroflex, voicing).
 *
 * Standards:
 *   - 'any-column'      : accept whichever column the practitioner read (拼读 / 古汉 / IAST).
 *                          Sanskrit feature checks only fire when the matched reading is IAST-only.
 *   - 'sanskrit-strict' : only the IAST (Sanskrit) reading is accepted; all feature checks apply.
 */

import {
  PHONE_CLASS_COUNT,
  TOKEN_ASPIRATION,
  TOKEN_CLASS,
  TOKEN_LENGTH,
  ZIPA_TOKENS,
  ZIPA_VOCAB_SIZE,
  greedyDecodeTokens,
  tokenMatrixToClassMatrix,
} from './phoneInventory';
import type { PhoneSpec, PronVariant, SyllablePronunciation } from './pronunciationLexicon';
import {
  DEFAULT_DECODER_PARAMS,
  NEG_INF,
  STATE_KIND_JG,
  STATE_KIND_TOKEN,
  buildRecitationGraph,
  garbageEmission,
  viterbiStep,
  type DecoderSyllable,
  type RecitationDecoderParams,
} from './recitationGraph';

export type PronunciationStandard = 'any-column' | 'sanskrit-strict';

export type PronunciationIssueKind =
  | 'substitution'
  | 'aspiration-missing'
  | 'aspiration-extra'
  | 'length-short'
  | 'retroflex'
  | 'voicing'
  | 'mispronounced'
  | 'missed';

export interface PronunciationIssue {
  kind: PronunciationIssueKind;
  /** Expected phone label (IAST / pinyin part) */
  expected: string;
  /** What the recognizer heard instead (IPA), if applicable */
  heard?: string;
  messageZh: string;
}

export type SyllableStatus = 'good' | 'fair' | 'poor' | 'missed';

export interface SyllableScore {
  /** 0-based index within the scored line */
  index: number;
  status: SyllableStatus;
  /** 0..100 */
  score: number;
  /** Reading that matched best (e.g. `tāṃ` or `dang`) and its column */
  reading: string;
  source: PronVariant['source'] | null;
  issues: PronunciationIssue[];
  /** Greedy IPA of what was heard over the syllable's frames */
  heard: string;
  startFrame: number;
  endFrame: number;
}

export interface LineScore {
  syllables: SyllableScore[];
  /** Mean score of pronounced syllables (0..100) */
  accuracy: number;
  /** Share of syllables actually pronounced (0..100) */
  completeness: number;
  /** Combined 0..100 */
  overall: number;
}

export interface LineScoringInput {
  syllables: SyllablePronunciation[];
  /** Row-major (numFrames x 127) ZIPA token log-probs covering the line's audio */
  tokenLogProbs: Float32Array;
  numFrames: number;
  standard?: PronunciationStandard;
  decoderParams?: RecitationDecoderParams;
}

const DENTAL_FOR_RETROFLEX: Record<string, string[]> = {
  ʈ: ['t'],
  ɖ: ['d'],
  ɳ: ['n'],
  ʂ: ['s', 'ʃ'],
};
const VOICED_PAIR: Record<string, string> = { g: 'k', d: 't', ɖ: 'ʈ', b: 'p', ɟ: 'c' };
const VOICELESS_PAIR: Record<string, string> = Object.fromEntries(
  Object.entries(VOICED_PAIR).map(([v, u]) => [u, v])
);

function selectVariants(pron: SyllablePronunciation, standard: PronunciationStandard): PronVariant[] {
  if (standard === 'sanskrit-strict') {
    const strict: PronVariant[] = [];
    for (const v of pron.variants) {
      if (v.source === 'iast') strict.push(v);
      else {
        const eq = v.equivalents?.find((e) => e.source === 'iast');
        if (eq) strict.push({ ...eq, equivalents: undefined });
      }
    }
    if (strict.length > 0) return strict;
  }
  return pron.variants;
}

function maxLogProbInRange(
  lp: Float32Array,
  tok: number,
  f0: number,
  f1: number
): number {
  let best = NEG_INF;
  for (let f = f0; f < f1; f++) {
    const v = lp[f * ZIPA_VOCAB_SIZE + tok];
    if (v > best) best = v;
  }
  return best;
}

function phoneScoreFromGop(gop: number, classLp: number): number {
  const s = 100 * Math.exp(0.55 * Math.max(gop, -12)) * Math.exp(0.45 * Math.min(0, classLp));
  return Math.max(0, Math.min(100, s));
}

/** Forced alignment + GOP scoring of one completed line. */
export function scoreLinePronunciation(input: LineScoringInput): LineScore {
  const standard = input.standard ?? 'any-column';
  const params = input.decoderParams ?? DEFAULT_DECODER_PARAMS;
  const { tokenLogProbs: lp, numFrames } = input;
  const K = input.syllables.length;
  const variantSets = input.syllables.map((p) => selectVariants(p, standard));
  const decSyllables: DecoderSyllable[] = variantSets.map((vs) => ({
    variants: vs.map((v) => ({ classes: v.phones.map((p) => p.cls), cost: v.cost })),
  }));
  const g = buildRecitationGraph(decSyllables, params);
  const classLp = tokenMatrixToClassMatrix(lp, numFrames);

  const emptyResult = (): LineScore => ({
    syllables: variantSets.map((_, i) => ({
      index: i,
      status: 'missed',
      score: 0,
      reading: '',
      source: null,
      issues: [{ kind: 'missed', expected: '', messageZh: '未检测到念诵' }],
      heard: '',
      startFrame: 0,
      endFrame: 0,
    })),
    accuracy: 0,
    completeness: 0,
    overall: 0,
  });
  if (numFrames <= 0 || K === 0) return emptyResult();

  // ---- Viterbi with backpointers over the whole line graph
  const S = g.numStates;
  const back = new Int32Array(numFrames * S);
  let prev = new Float64Array(S).fill(NEG_INF);
  let next = new Float64Array(S);
  prev[g.sylStart[0]] = 0;
  prev[g.sylStart[0] + 1] = 0;
  // frame 0 emission applied via a virtual step from the initial vector
  for (let f = 0; f < numFrames; f++) {
    const off = f * PHONE_CLASS_COUNT;
    const garb = garbageEmission(classLp, off, params.garbagePenalty);
    viterbiStep(g, prev, next, classLp, off, garb, 0, S, back, f * S);
    const t = prev;
    prev = next;
    next = t;
  }
  // choose end state: final junction if reasonably good, else the overall best
  const finalJB = g.sylStart[K];
  let endState = prev[finalJB] >= prev[finalJB + 1] ? finalJB : finalJB + 1;
  let overallBest = endState;
  for (let s = 0; s < S; s++) if (prev[s] > prev[overallBest]) overallBest = s;
  if (prev[endState] < prev[overallBest] - 15) endState = overallBest;

  const path = new Int32Array(numFrames);
  let s = endState;
  for (let f = numFrames - 1; f >= 0; f--) {
    path[f] = s;
    const bp = back[f * S + s];
    s = bp >= 0 ? bp : s;
  }

  // ---- Collect per-syllable segments
  interface Seg {
    variant: number;
    tokFrames: number[][];
    first: number;
    last: number;
  }
  const segs: (Seg | null)[] = new Array(K).fill(null);
  const garbFrames: number[][] = Array.from({ length: K + 1 }, () => []);
  for (let f = 0; f < numFrames; f++) {
    const st = path[f];
    const k = g.syl[st];
    const kd = g.kind[st];
    if (kd === STATE_KIND_JG) {
      garbFrames[k].push(f);
      continue;
    }
    if (k >= K || g.variant[st] < 0) continue;
    let seg = segs[k];
    if (!seg) {
      seg = { variant: g.variant[st], tokFrames: [], first: f, last: f };
      segs[k] = seg;
    }
    seg.last = f;
    if (kd === STATE_KIND_TOKEN) {
      const pos = g.tokPos[st];
      (seg.tokFrames[pos] ??= []).push(f);
    }
  }
  const lastReached = (() => {
    let r = -1;
    for (let k = 0; k < K; k++) if (segs[k]) r = k;
    return r;
  })();

  const results: SyllableScore[] = [];
  for (let k = 0; k < K; k++) {
    const seg = segs[k];
    if (!seg) {
      const gf = garbFrames[k];
      const heard = gf.length > 0 ? greedyDecodeTokens(lp, gf[0], gf[gf.length - 1] + 1) : '';
      const spoke = heard.length > 0 && k <= lastReached + 1;
      results.push({
        index: k,
        status: spoke ? 'poor' : 'missed',
        score: 0,
        reading: variantSets[k][0]?.text ?? '',
        source: null,
        issues: [
          spoke
            ? { kind: 'mispronounced', expected: variantSets[k][0]?.text ?? '', heard, messageZh: `念错：听起来像「${heard}」` }
            : { kind: 'missed', expected: variantSets[k][0]?.text ?? '', messageZh: '漏念' },
        ],
        heard,
        startFrame: gf[0] ?? 0,
        endFrame: (gf[gf.length - 1] ?? -1) + 1,
      });
      continue;
    }
    const variant = variantSets[k][seg.variant];
    const sanskritChecks =
      standard === 'sanskrit-strict' ||
      (variant.source === 'iast' && !(variant.equivalents ?? []).some((e) => e.source !== 'iast'));
    const issues: PronunciationIssue[] = [];
    const phoneScores: number[] = [];
    const segEnd = seg.last + 1;
    const tokenStarts = variant.phones.map((_, i) => seg.tokFrames[i]?.[0] ?? -1);

    variant.phones.forEach((spec: PhoneSpec, i) => {
      const frames = seg.tokFrames[i] ?? [];
      if (frames.length === 0) {
        phoneScores.push(0);
        return;
      }
      // peak frame for this phone's class
      let fStar = frames[0];
      for (const f of frames) {
        if (classLp[f * PHONE_CLASS_COUNT + spec.cls] > classLp[fStar * PHONE_CLASS_COUNT + spec.cls]) fStar = f;
      }
      const accepted = new Set(spec.fine);
      if (standard !== 'sanskrit-strict') {
        for (const eq of variant.equivalents ?? []) {
          for (const t of eq.phones[i]?.fine ?? []) accepted.add(t);
        }
      }
      const off = fStar * ZIPA_VOCAB_SIZE;
      let pAcc = NEG_INF;
      for (const t of accepted) pAcc = Math.max(pAcc, lp[off + t]);
      let pBest = NEG_INF;
      let heardTok = -1;
      for (let t = 4; t < ZIPA_VOCAB_SIZE; t++) {
        if (TOKEN_CLASS[t] === 0) continue;
        if (lp[off + t] > pBest) {
          pBest = lp[off + t];
          heardTok = t;
        }
      }
      const gop = pAcc - pBest;
      phoneScores.push(phoneScoreFromGop(gop, classLp[fStar * PHONE_CLASS_COUNT + spec.cls]));

      const heard = heardTok >= 0 ? ZIPA_TOKENS[heardTok] : '';
      if (heardTok >= 0 && !accepted.has(heardTok) && gop < -1.0) {
        const expectedFine = spec.fine.map((t) => ZIPA_TOKENS[t]);
        const retroDental = expectedFine.flatMap((e) => DENTAL_FOR_RETROFLEX[e] ?? []);
        if (sanskritChecks && spec.retroflex && retroDental.includes(heard)) {
          issues.push({ kind: 'retroflex', expected: spec.label, heard, messageZh: `「${spec.label}」需卷舌，听起来像 ${heard}` });
        } else if (sanskritChecks && spec.voiced === true && expectedFine.some((e) => VOICED_PAIR[e] === heard)) {
          issues.push({ kind: 'voicing', expected: spec.label, heard, messageZh: `「${spec.label}」应为浊音，听起来像清音 ${heard}` });
        } else if (sanskritChecks && spec.voiced === false && expectedFine.some((e) => VOICELESS_PAIR[e] === heard)) {
          issues.push({ kind: 'voicing', expected: spec.label, heard, messageZh: `「${spec.label}」应为清音，听起来像浊音 ${heard}` });
        } else if (TOKEN_CLASS[heardTok] !== spec.cls) {
          issues.push({ kind: 'substitution', expected: spec.label, heard, messageZh: `「${spec.label}」听起来像 ${heard}` });
        }
      }

      if (sanskritChecks) {
        const nextStart = tokenStarts.slice(i + 1).find((x) => x >= 0) ?? segEnd;
        const winEnd = Math.min(numFrames, Math.max(nextStart, frames[frames.length - 1] + 1) + 2);
        const winStart = frames[0];
        if (spec.aspirated) {
          const asp = maxLogProbInRange(lp, TOKEN_ASPIRATION, winStart, winEnd);
          if (asp < -3.5) {
            issues.push({ kind: 'aspiration-missing', expected: spec.label, messageZh: `「${spec.label}」送气不足` });
          }
        }
        if (spec.long) {
          const len = maxLogProbInRange(lp, TOKEN_LENGTH, winStart, winEnd);
          if (len < -4.0) {
            issues.push({ kind: 'length-short', expected: spec.label, messageZh: `「${spec.label}」是长音，应拖长` });
          }
        }
      }
    });

    let score = phoneScores.length ? phoneScores.reduce((a, b) => a + b, 0) / phoneScores.length : 0;
    const minPhone = phoneScores.length ? Math.min(...phoneScores) : 0;
    score = Math.min(score, minPhone + 35);
    for (const is of issues) {
      if (is.kind === 'aspiration-missing' || is.kind === 'length-short') score -= 12;
      else if (is.kind === 'retroflex' || is.kind === 'voicing') score -= 8;
    }
    score = Math.max(0, Math.min(100, Math.round(score)));
    const status: SyllableStatus = score >= 80 ? 'good' : score >= 55 ? 'fair' : 'poor';
    results.push({
      index: k,
      status,
      score,
      reading: variant.text,
      source: variant.source,
      issues,
      heard: greedyDecodeTokens(lp, seg.first, segEnd),
      startFrame: seg.first,
      endFrame: segEnd,
    });
  }

  // Measure voiced mid-line non-syllable frames (JB/JG) strictly between the first and last
  // pronounced syllables so unrelated chatter spanning many seconds cannot score 90%+ as "correct".
  let firstPronFrame = numFrames;
  let lastPronFrame = -1;
  let totalSyllableVoiced = 0;
  for (let k = 0; k < K; k++) {
    const seg = segs[k];
    if (!seg) continue;
    if (seg.first < firstPronFrame) firstPronFrame = seg.first;
    if (seg.last > lastPronFrame) lastPronFrame = seg.last;
    for (let f = seg.first; f <= seg.last; f++) {
      if (classLp[f * PHONE_CLASS_COUNT] < -0.7) totalSyllableVoiced++;
    }
  }
  let midLineVoicedGarb = 0;
  if (lastPronFrame > firstPronFrame) {
    for (let f = firstPronFrame; f <= lastPronFrame; f++) {
      const st = path[f];
      const kd = g.kind[st];
      if ((kd === STATE_KIND_JG || g.variant[st] < 0) && classLp[f * PHONE_CLASS_COUNT] < -0.7) {
        midLineVoicedGarb++;
      }
    }
  }

  const pronounced = results.filter((r) => r.status !== 'missed');
  let accuracy = pronounced.length ? pronounced.reduce((a, r) => a + r.score, 0) / pronounced.length : 0;
  const excessGarbThreshold = Math.max(12, K * 4);
  if (midLineVoicedGarb > excessGarbThreshold && totalSyllableVoiced > 0) {
    const garbRatio = midLineVoicedGarb / (midLineVoicedGarb + totalSyllableVoiced);
    if (garbRatio > 0.35) {
      accuracy *= Math.max(0.2, 1 - (garbRatio - 0.3) * 1.5);
    }
  }
  const completeness = (100 * results.filter((r) => r.status !== 'missed' && r.issues.every((i) => i.kind !== 'mispronounced')).length) / K;
  const overall = Math.round(accuracy * 0.7 + completeness * 0.3);
  return {
    syllables: results,
    accuracy: Math.round(accuracy),
    completeness: Math.round(completeness),
    overall,
  };
}
