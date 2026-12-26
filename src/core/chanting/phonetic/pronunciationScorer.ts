/**
 * src/core/chanting/phonetic/pronunciationScorer.ts
 *
 * Post-line pronunciation assessment ("句末精评"):
 *  - 37-phone articulatory forced alignment over the finished line
 *  - Hybrid multi-frame GOP + Alignment-Free CTC-GOP (Interspeech 2025) catching
 *    dropped cluster consonants (e.g. `jva -> ja`, `tre -> te`) and phonological confusions
 *  - Physical acoustic Sanskrit diagnostics:
 *      * Voiceless (`ʰ / h / x`) AND voiced breathy (`ɦ / ʰ / h`) aspiration
 *      * Adaptive physical vowel duration ratio (long vs line short-vowel baseline) + `ː`
 *      * Retroflex vs dental (`ʈ/t`, `ɖ/d`, `ɳ/n`, `ʂ/s`) and voicing (`b/p`, `d/t`, `g/k`)
 *  - Concrete Mandarin articulatory coaching tips (`tipZh`) for every diagnosed issue
 *
 * Standards:
 *   - 'auto'            : dynamically resolves against detected reading style (梵音 / 拼读 / 古汉).
 *   - 'any-column'      : accept whichever column the practitioner read (拼读 / 古汉 / IAST).
 *   - 'sanskrit-strict' : only the IAST (Sanskrit) reading is accepted; all feature checks apply.
 *   - 'iast' / 'modern' / 'classical' : explicit column standard.
 */

import {
  TOKEN_ASPIRATION,
  TOKEN_BREATHY_H,
  TOKEN_CLASS,
  TOKEN_LENGTH,
  TOKEN_VELAR_X,
  TOKEN_VOICELESS_H,
  TRACK_PHONE_COUNT,
  ZIPA_TOKENS,
  ZIPA_VOCAB_SIZE,
  greedyDecodeTokens,
  isTrackVowel,
  tokenId,
  tokenMatrixToTrackMatrix,
} from './phoneInventory';
import type { PhoneSpec, PronSource, PronVariant, SyllablePronunciation } from './pronunciationLexicon';
import {
  OnlineReadingStyleDetector,
  ctcForwardFineLogProb,
  type DetectedReadingStyle,
} from './readingStyleDetector';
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

export type PronunciationStandard =
  | 'auto'
  | 'any-column'
  | 'sanskrit-strict'
  | 'iast'
  | 'modern'
  | 'classical';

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
  /** Concrete articulatory / mouth-position coaching guidance */
  tipZh?: string;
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
  /** Effective reading style used for scoring (especially informative under 'auto' standard) */
  detectedStyle?: DetectedReadingStyle;
}

export interface LineScoringInput {
  syllables: SyllablePronunciation[];
  /** Row-major (numFrames x 127) ZIPA token log-probs covering the line's audio */
  tokenLogProbs: Float32Array;
  numFrames: number;
  standard?: PronunciationStandard;
  decoderParams?: RecitationDecoderParams;
  /** Optional per-frame post-HPF RMS aligned with tokenLogProbs (enhances physical duration estimation) */
  frameRms?: Float32Array;
  /** Optional online-detected reading style from PhoneticChantSession when `standard === 'auto'` */
  resolvedStyle?: DetectedReadingStyle;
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

const CONFUSION_TOKEN_IDS = new Map<string, number[]>([
  ['ʈ', [tokenId('t'), tokenId('d')]],
  ['ɖ', [tokenId('d'), tokenId('t')]],
  ['ɳ', [tokenId('n')]],
  ['ʂ', [tokenId('s'), tokenId('ʃ')]],
  ['b', [tokenId('p')]],
  ['d', [tokenId('t')]],
  ['g', [tokenId('k')]],
  ['ɟ', [tokenId('c'), tokenId('t')]],
  ['p', [tokenId('b')]],
  ['t', [tokenId('d')]],
  ['k', [tokenId('g')]],
  ['r', [tokenId('l')]],
]);

function sourceForStandard(
  standard: PronunciationStandard,
  resolvedStyle?: DetectedReadingStyle
): PronSource | null {
  if (standard === 'any-column') return null;
  if (standard === 'auto') {
    if (!resolvedStyle) return null;
    if (resolvedStyle === 'sanskrit') return 'iast';
    if (resolvedStyle === 'classical') return 'classical';
    return 'phonetic';
  }
  if (standard === 'modern') return 'phonetic';
  if (standard === 'classical') return 'classical';
  return 'iast';
}

export function selectVariants(
  pron: SyllablePronunciation,
  standard: PronunciationStandard,
  resolvedStyle?: DetectedReadingStyle
): PronVariant[] {
  const targetSource = sourceForStandard(standard, resolvedStyle);
  if (!targetSource) return pron.variants;

  // Prefer fine-articulatory per-source variants when compiled (preserves retroflex/voicing/r-l cleanly)
  const bySource = pron.variantsBySource?.[targetSource];
  if (bySource && bySource.length > 0) {
    return bySource;
  }

  const filtered: PronVariant[] = [];
  for (const v of pron.variants) {
    if (v.source === targetSource) {
      filtered.push(v);
    } else {
      const eq = v.equivalents?.find((e) => e.source === targetSource);
      if (eq) filtered.push({ ...eq, equivalents: undefined });
    }
  }
  return filtered.length > 0 ? filtered : pron.variants;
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

function phoneScoreFromGop(gop: number, trackLp: number): number {
  const s = 100 * Math.exp(0.55 * Math.max(gop, -12)) * Math.exp(0.45 * Math.min(0, trackLp));
  return Math.max(0, Math.min(100, s));
}

function inferStyleFromLineAudio(
  syllables: SyllablePronunciation[],
  lp: Float32Array,
  numFrames: number
): DetectedReadingStyle {
  if (syllables.length === 0 || numFrames < 4) return 'sanskrit';
  const detector = new OnlineReadingStyleDetector(
    { iast: true, phonetic: true, classical: true },
    { hiddenPriorPenalty: 0 }
  );
  // Uniform rough partition as quick offline fallback when caller did not pass resolvedStyle
  const span = Math.max(2, Math.floor(numFrames / syllables.length));
  for (let i = 0; i < syllables.length; i++) {
    const s = Math.max(0, i * span - 2);
    const e = Math.min(numFrames, (i + 1) * span + 2);
    detector.observeSyllable(syllables[i], lp, s, e);
  }
  return detector.getSnapshot().style;
}

function buildCoachingTip(kind: PronunciationIssueKind, spec?: PhoneSpec): string {
  switch (kind) {
    case 'retroflex':
      return '卷舌音：舌尖向后上方轻卷抵硬腭前部再弹开，区别于平舌音';
    case 'voicing':
      return spec?.voiced
        ? '浊音：发音瞬间声带震动（轻触喉结有震感），不要读成清音'
        : '清音：声带不震动，干脆轻爆破即可';
    case 'aspiration-missing':
      return spec?.voiced
        ? '浊送气音：声带震动的同时从胸腔送出一股暖气（如 bh = b + 浊气 ɦ）'
        : '清送气音：爆破时明显呼出一股气流（类似汉语 p/t/k）';
    case 'length-short':
      return '长元音：气息沉稳拖长约两拍（短元音的两倍时长）';
    case 'substitution':
      return '对比标准示范音，留意该音节的声母口型与元音饱满度';
    case 'mispronounced':
    case 'missed':
      return '可点击下方「听标准示范」放慢语速跟读一遍';
    default:
      return '对照示范音微调口型与气息即可';
  }
}

/** Forced alignment + hybrid Alignment-Free CTC-GOP & physical Sanskrit scoring of one completed line. */
export function scoreLinePronunciation(input: LineScoringInput): LineScore {
  const rawStandard = input.standard ?? 'any-column';
  const { tokenLogProbs: lp, numFrames, frameRms } = input;
  const K = input.syllables.length;

  let detectedStyle: DetectedReadingStyle | undefined = input.resolvedStyle;
  if (rawStandard === 'auto' && !detectedStyle && numFrames > 0 && K > 0) {
    detectedStyle = inferStyleFromLineAudio(input.syllables, lp, numFrames);
  } else if (rawStandard === 'sanskrit-strict' || rawStandard === 'iast') {
    detectedStyle = 'sanskrit';
  } else if (rawStandard === 'modern') {
    detectedStyle = 'modern';
  } else if (rawStandard === 'classical') {
    detectedStyle = 'classical';
  }

  const effectiveStandard: PronunciationStandard =
    rawStandard === 'auto'
      ? detectedStyle === 'sanskrit'
        ? 'iast'
        : detectedStyle === 'classical'
          ? 'classical'
          : 'modern'
      : rawStandard;

  const baseParams = input.decoderParams ?? DEFAULT_DECODER_PARAMS;
  const params: RecitationDecoderParams = {
    ...baseParams,
    numClasses: TRACK_PHONE_COUNT,
    enableRepeatArcs: false,
  };
  const variantSets = input.syllables.map((p) => selectVariants(p, effectiveStandard));
  const decSyllables: DecoderSyllable[] = variantSets.map((vs) => ({
    variants: vs.map((v) => ({ classes: v.phones.map((p) => p.track), cost: v.cost })),
  }));
  const g = buildRecitationGraph(decSyllables, params);
  const softMode = effectiveStandard === 'sanskrit-strict' ? 'strict' : 'balanced';
  const trackLp = tokenMatrixToTrackMatrix(lp, numFrames, softMode);

  const emptyResult = (): LineScore => ({
    syllables: variantSets.map((_, i) => ({
      index: i,
      status: 'missed',
      score: 0,
      reading: '',
      source: null,
      issues: [{ kind: 'missed', expected: '', messageZh: '未检测到念诵', tipZh: buildCoachingTip('missed') }],
      heard: '',
      startFrame: 0,
      endFrame: 0,
    })),
    accuracy: 0,
    completeness: 0,
    overall: 0,
    detectedStyle,
  });
  if (numFrames <= 0 || K === 0) return emptyResult();

  // ---- 37-phone Viterbi alignment with backpointers over the whole line graph
  const S = g.numStates;
  const back = new Int32Array(numFrames * S);
  let prev = new Float64Array(S).fill(NEG_INF);
  let next = new Float64Array(S);
  prev[g.sylStart[0]] = 0;
  prev[g.sylStart[0] + 1] = 0;
  for (let f = 0; f < numFrames; f++) {
    const off = f * TRACK_PHONE_COUNT;
    const garb = garbageEmission(trackLp, off, params.garbagePenalty, TRACK_PHONE_COUNT);
    viterbiStep(g, prev, next, trackLp, off, garb, 0, S, back, f * S);
    const t = prev;
    prev = next;
    next = t;
  }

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

  // ---- Estimate line-level adaptive short-vowel duration baseline (for physical long-vowel check)
  let lineRmsMedian = 0;
  if (frameRms && frameRms.length > 0) {
    const voicedRms: number[] = [];
    for (let f = 0; f < Math.min(numFrames, frameRms.length); f++) {
      if (frameRms[f] > 0.008) voicedRms.push(frameRms[f]);
    }
    if (voicedRms.length > 0) {
      voicedRms.sort((a, b) => a - b);
      lineRmsMedian = voicedRms[Math.floor(voicedRms.length * 0.5)];
    }
  }

  const measureVowelDurFrames = (frames: number[], nextPhoneStart: number, segEnd: number): number => {
    if (frames.length === 0) return 0;
    const f0 = frames[0];
    const f1 = Math.min(numFrames, Math.max(frames[frames.length - 1] + 1, nextPhoneStart, segEnd));
    if (frameRms && lineRmsMedian > 0) {
      const rmsFloor = lineRmsMedian * 0.35;
      let active = 0;
      for (let f = f0; f < Math.min(f1, frameRms.length); f++) {
        if (frameRms[f] >= rmsFloor) active += 1;
      }
      return Math.max(frames.length, active);
    }
    return frames.length;
  };

  const shortVowelDurs: number[] = [];
  for (let k = 0; k < K; k++) {
    const seg = segs[k];
    if (!seg) continue;
    const variant = variantSets[k][seg.variant];
    const tokenStarts = variant.phones.map((_, idx) => seg.tokFrames[idx]?.[0] ?? -1);
    variant.phones.forEach((spec, idx) => {
      if (isTrackVowel(spec.track) && !spec.long) {
        const frames = seg.tokFrames[idx] ?? [];
        const nextStart = tokenStarts.slice(idx + 1).find((x) => x >= 0) ?? seg.last + 1;
        const dur = measureVowelDurFrames(frames, nextStart, seg.last + 1);
        if (dur > 0) shortVowelDurs.push(dur);
      }
    });
  }
  shortVowelDurs.sort((a, b) => a - b);
  const shortVowelMedian =
    shortVowelDurs.length >= 2 ? shortVowelDurs[Math.floor(shortVowelDurs.length * 0.5)] : 0;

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
            ? {
                kind: 'mispronounced',
                expected: variantSets[k][0]?.text ?? '',
                heard,
                messageZh: `念错：听起来像「${heard}」`,
                tipZh: buildCoachingTip('mispronounced'),
              }
            : {
                kind: 'missed',
                expected: variantSets[k][0]?.text ?? '',
                messageZh: '漏念',
                tipZh: buildCoachingTip('missed'),
              },
        ],
        heard,
        startFrame: gf[0] ?? 0,
        endFrame: (gf[gf.length - 1] ?? -1) + 1,
      });
      continue;
    }

    const variant = variantSets[k][seg.variant];
    const sanskritChecks =
      effectiveStandard === 'sanskrit-strict' ||
      effectiveStandard === 'iast' ||
      (effectiveStandard === 'any-column' &&
        variant.source === 'iast' &&
        !(variant.equivalents ?? []).some((e) => e.source !== 'iast'));

    const issues: PronunciationIssue[] = [];
    const phoneScores: number[] = [];
    const segEnd = seg.last + 1;
    const tokenStarts = variant.phones.map((_, i) => seg.tokFrames[i]?.[0] ?? -1);

    // Alignment-Free CTC-GOP canonical log-likelihood over the syllable window
    const ctcStart = Math.max(0, seg.first - 2);
    const ctcEnd = Math.min(numFrames, segEnd + 2);
    const canRunCtcGop = ctcEnd - ctcStart >= variant.phones.length && variant.phones.length >= 1;
    const llCanonical = canRunCtcGop
      ? ctcForwardFineLogProb(lp, ctcStart, ctcEnd, variant.phones)
      : NEG_INF;

    variant.phones.forEach((spec: PhoneSpec, i) => {
      const frames = seg.tokFrames[i] ?? [];
      if (frames.length === 0) {
        phoneScores.push(0);
        return;
      }

      const accepted = new Set(spec.fine);
      if (effectiveStandard === 'any-column') {
        for (const eq of variant.equivalents ?? []) {
          for (const t of eq.phones[i]?.fine ?? []) accepted.add(t);
        }
      }

      // Multi-frame GOP: evaluate every aligned frame of this phone and average top-2 frames
      // so a mispronounced vowel cannot cheat off a single 20 ms formant transition frame.
      let bestFrameScore = -1;
      let secondFrameScore = -1;
      let fStar = frames[0];
      let bestFrameTrackLp = -Infinity;
      let bestGop = -Infinity;
      let bestHeardTok = -1;

      for (const f of frames) {
        const off = f * ZIPA_VOCAB_SIZE;
        let pAcc = NEG_INF;
        for (const t of accepted) pAcc = Math.max(pAcc, lp[off + t]);
        let pBest = NEG_INF;
        let hTok = -1;
        for (let t = 4; t < ZIPA_VOCAB_SIZE; t++) {
          if (TOKEN_CLASS[t] === 0) continue;
          if (lp[off + t] > pBest) {
            pBest = lp[off + t];
            hTok = t;
          }
        }
        const tLp = trackLp[f * TRACK_PHONE_COUNT + spec.track];
        const fGop = pAcc - pBest;
        const fScore = phoneScoreFromGop(fGop, tLp);
        if (fScore > bestFrameScore) {
          secondFrameScore = bestFrameScore;
          bestFrameScore = fScore;
        } else if (fScore > secondFrameScore) {
          secondFrameScore = fScore;
        }
        if (tLp > bestFrameTrackLp) {
          bestFrameTrackLp = tLp;
          fStar = f;
          bestGop = fGop;
          bestHeardTok = hTok;
        }
      }

      let pScore =
        frames.length >= 2 && secondFrameScore >= 0
          ? 0.6 * bestFrameScore + 0.4 * secondFrameScore
          : Math.max(0, bestFrameScore);

      // Alignment-Free CTC-GOP deletion & phonological-confusion check (Interspeech 2025):
      // Catches dropped consonants in clusters (e.g. `jva -> ja`, `tre -> te`) and frame-jittered
      // retroflex/voicing substitutions that single-frame alignment can miss.
      let ctcConfusionHeard: string | null = null;
      if (canRunCtcGop && llCanonical > NEG_INF * 0.5) {
        // 1. Deletion check (multi-phone syllables): does omitting phone `i` improve CTC likelihood?
        if (variant.phones.length >= 2 && !isTrackVowel(spec.track)) {
          const withoutI = variant.phones.filter((_, idx) => idx !== i);
          const llDel = ctcForwardFineLogProb(lp, ctcStart, ctcEnd, withoutI);
          const delMargin = llDel - llCanonical;
          if (delMargin > 1.2) {
            pScore = Math.min(pScore, Math.max(15, 65 - delMargin * 14));
          }
        }
        // 2. Substitution check against phonological confusion partners
        if (sanskritChecks) {
          const primaryTok = ZIPA_TOKENS[spec.fine[0] ?? 0];
          const confIds = CONFUSION_TOKEN_IDS.get(primaryTok);
          if (confIds && confIds.length > 0) {
            let bestAltMargin = 0;
            let bestAltTok = -1;
            for (const altId of confIds) {
              if (accepted.has(altId)) continue;
              const altPhones = variant.phones.slice();
              altPhones[i] = { ...spec, fine: [altId] };
              const llAlt = ctcForwardFineLogProb(lp, ctcStart, ctcEnd, altPhones);
              const margin = llAlt - llCanonical;
              if (margin > bestAltMargin) {
                bestAltMargin = margin;
                bestAltTok = altId;
              }
            }
            if (bestAltTok >= 0 && bestAltMargin > 1.1) {
              ctcConfusionHeard = ZIPA_TOKENS[bestAltTok];
              pScore = Math.min(pScore, Math.max(25, 82 - bestAltMargin * 10));
            }
          }
        }
      }

      phoneScores.push(pScore);

      const heardTok = bestHeardTok;
      const heard = ctcConfusionHeard ?? (heardTok >= 0 ? ZIPA_TOKENS[heardTok] : '');
      const hasSubEvidence =
        ctcConfusionHeard !== null || (heardTok >= 0 && !accepted.has(heardTok) && bestGop < -1.0);

      if (hasSubEvidence && heard) {
        const expectedFine = spec.fine.map((t) => ZIPA_TOKENS[t]);
        const retroDental = expectedFine.flatMap((e) => DENTAL_FOR_RETROFLEX[e] ?? []);
        if (sanskritChecks && spec.retroflex && retroDental.includes(heard)) {
          issues.push({
            kind: 'retroflex',
            expected: spec.label,
            heard,
            messageZh: `「${spec.label}」需卷舌，听起来像 ${heard}`,
            tipZh: buildCoachingTip('retroflex', spec),
          });
        } else if (sanskritChecks && spec.voiced === true && expectedFine.some((e) => VOICED_PAIR[e] === heard)) {
          issues.push({
            kind: 'voicing',
            expected: spec.label,
            heard,
            messageZh: `「${spec.label}」应为浊音，听起来像清音 ${heard}`,
            tipZh: buildCoachingTip('voicing', spec),
          });
        } else if (sanskritChecks && spec.voiced === false && expectedFine.some((e) => VOICELESS_PAIR[e] === heard)) {
          issues.push({
            kind: 'voicing',
            expected: spec.label,
            heard,
            messageZh: `「${spec.label}」应为清音，听起来像浊音 ${heard}`,
            tipZh: buildCoachingTip('voicing', spec),
          });
        } else if (heardTok >= 0 && TOKEN_CLASS[heardTok] !== spec.cls && bestGop < -1.0) {
          issues.push({
            kind: 'substitution',
            expected: spec.label,
            heard,
            messageZh: `「${spec.label}」听起来像 ${heard}`,
            tipZh: buildCoachingTip('substitution', spec),
          });
        }
      }

      if (sanskritChecks) {
        const nextStart = tokenStarts.slice(i + 1).find((x) => x >= 0) ?? segEnd;
        const winEnd = Math.min(numFrames, Math.max(nextStart, frames[frames.length - 1] + 1) + 2);
        const winStart = Math.max(0, Math.min(fStar, frames[0]));
        if (spec.aspirated) {
          // Voiced aspirates (bh/dh/gh/ḍh/jh) release breathy [ɦ] or [ʰ]/[h];
          // Voiceless aspirates (kh/th/ph/ṭh/ch) release [ʰ], [h], or velar [x].
          const aspLp = spec.voiced
            ? Math.max(
                maxLogProbInRange(lp, TOKEN_BREATHY_H, winStart, winEnd),
                maxLogProbInRange(lp, TOKEN_ASPIRATION, winStart, winEnd),
                maxLogProbInRange(lp, TOKEN_VOICELESS_H, winStart, winEnd)
              )
            : Math.max(
                maxLogProbInRange(lp, TOKEN_ASPIRATION, winStart, winEnd),
                maxLogProbInRange(lp, TOKEN_VOICELESS_H, winStart, winEnd),
                maxLogProbInRange(lp, TOKEN_VELAR_X, winStart, winEnd)
              );
          if (aspLp < -3.5) {
            issues.push({
              kind: 'aspiration-missing',
              expected: spec.label,
              messageZh: `「${spec.label}」送气不足`,
              tipZh: buildCoachingTip('aspiration-missing', spec),
            });
          }
        }
        if (spec.long) {
          const lenLp = maxLogProbInRange(lp, TOKEN_LENGTH, winStart, winEnd);
          const durFrames = measureVowelDurFrames(frames, nextStart, segEnd);
          const physicallyLong =
            (shortVowelMedian > 0 && durFrames >= shortVowelMedian * 1.45) ||
            (shortVowelMedian === 0 && Boolean(frameRms) && durFrames >= 8);
          if (lenLp < -3.8 && !physicallyLong) {
            issues.push({
              kind: 'length-short',
              expected: spec.label,
              messageZh: `「${spec.label}」是长音，应拖长`,
              tipZh: buildCoachingTip('length-short', spec),
            });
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

  const pronounced = results.filter((r) => r.status !== 'missed');
  const accuracy = pronounced.length ? pronounced.reduce((a, r) => a + r.score, 0) / pronounced.length : 0;
  const completeness =
    (100 * results.filter((r) => r.status !== 'missed' && r.issues.every((i) => i.kind !== 'mispronounced')).length) / K;
  const overall = Math.round(accuracy * 0.7 + completeness * 0.3);
  return {
    syllables: results,
    accuracy: Math.round(accuracy),
    completeness: Math.round(completeness),
    overall,
    detectedStyle,
  };
}
