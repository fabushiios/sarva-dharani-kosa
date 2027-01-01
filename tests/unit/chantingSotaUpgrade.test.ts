import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChantingBottomControls } from '../../src/components/chanting/ChantingBottomControls';
import { DouyinMantraTheater } from '../../src/components/theater/DouyinMantraTheater';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import {
  DEFAULT_CHANTING_SETTINGS,
  buildProgressFromCount,
  getMandarinPinyinsForChar,
} from '../../src/core/chanting/chantingAlignmentEngine';
import {
  AcousticSpeechGate,
  GATE_SAMPLE_RATE,
  fuseSpeechProbability,
} from '../../src/core/chanting/phonetic/acousticSpeechGate';
import {
  TRACK_PHONE_COUNT,
  TrackPhone,
  ZIPA_VOCAB_SIZE,
  tokenId,
  tokenMatrixToTrackMatrix,
} from '../../src/core/chanting/phonetic/phoneInventory';
import { PhoneticChantSession } from '../../src/core/chanting/phonetic/phoneticChantSession';
import {
  collectTrackVariants,
  compileSyllablePronunciation,
  type LexiconSyllableInput,
} from '../../src/core/chanting/phonetic/pronunciationLexicon';
import { scoreLinePronunciation } from '../../src/core/chanting/phonetic/pronunciationScorer';
import {
  OnlineReadingStyleDetector,
  readingStyleLabelZh,
} from '../../src/core/chanting/phonetic/readingStyleDetector';
import { buildRecitationGraph, type DecoderSyllable } from '../../src/core/chanting/phonetic/recitationGraph';
import {
  CAMPPLUS_SAMPLE_RATE,
  SpeakerVerifier,
} from '../../src/core/chanting/phonetic/speakerVerifier';
import { ZipaStreamingFrontend } from '../../src/core/chanting/phonetic/streamingFrontend';
import { StreamingRecitationTracker } from '../../src/core/chanting/phonetic/streamingRecitationTracker';
import type { DharaniEntry, ScriptVisibilityConfig } from '../../src/types/kosaTypes';

const syl = (iast: string, phonetic: string, classical: string): LexiconSyllableInput => ({
  iastRaw: iast,
  modernCoreChars: [],
  modernSubChars: [],
  modernRaw: phonetic,
  classicalChars: Array.from(classical),
});

function synthTokens(
  tokens: Array<string | null>,
  opts: { dur?: number; gap?: number; lead?: number; tail?: number; hotProb?: number } = {}
) {
  const dur = opts.dur ?? 2;
  const gap = opts.gap ?? 2;
  const lead = opts.lead ?? 4;
  const tail = opts.tail ?? 16;
  const hotProb = opts.hotProb ?? 0.92;
  const rows: Float32Array[] = [];
  const makeBlank = () => {
    const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-11);
    r[0] = -0.02;
    return r;
  };
  const makeHot = (tok: string) => {
    const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(Math.log((1 - hotProb) / (ZIPA_VOCAB_SIZE - 1)));
    r[0] = -5.0;
    r[tokenId(tok)] = Math.log(hotProb);
    return r;
  };
  for (let i = 0; i < lead; i++) rows.push(makeBlank());
  for (const t of tokens) {
    if (t === null) {
      for (let i = 0; i < Math.max(4, gap * 2); i++) rows.push(makeBlank());
      continue;
    }
    for (let d = 0; d < dur; d++) rows.push(makeHot(t));
    for (let g = 0; g < gap; g++) rows.push(makeBlank());
  }
  for (let i = 0; i < tail; i++) rows.push(makeBlank());
  const data = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
  rows.forEach((r, i) => data.set(r, i * ZIPA_VOCAB_SIZE));
  return { data, numFrames: rows.length };
}

function synthHarmonicVoice(durationSec: number, f0Hz: number, targetRms: number): Float32Array {
  const n = Math.round(durationSec * GATE_SAMPLE_RATE);
  const out = new Float32Array(n);
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const t = i / GATE_SAMPLE_RATE;
    const env = Math.min(1, i / 160, (n - 1 - i) / 160);
    const s =
      1.0 * Math.sin(2 * Math.PI * f0Hz * t) +
      0.85 * Math.sin(2 * Math.PI * f0Hz * 2 * t) +
      0.65 * Math.sin(2 * Math.PI * f0Hz * 3 * t) +
      0.4 * Math.sin(2 * Math.PI * f0Hz * 4 * t) +
      0.2 * Math.sin(2 * Math.PI * f0Hz * 5 * t);
    out[i] = s * env;
    sumSq += out[i] * out[i];
  }
  const rms = Math.sqrt(sumSq / Math.max(1, n));
  const scale = rms > 1e-8 ? targetRms / rms : 0;
  for (let i = 0; i < n; i++) out[i] *= scale;
  return out;
}

describe('SOTA Upgrade: 37-Phone Soft-Confusion Inventory & Per-Source Lexicon', () => {
  it('preserves voicing, retroflex, and r/l contrasts with mode-calibrated soft penalties and unsmoothed Blank', () => {
    // Emit crisp dental [t]
    const row = new Float32Array(ZIPA_VOCAB_SIZE).fill(-12);
    row[0] = -4.5;
    row[tokenId('t')] = -0.05;

    const flow = tokenMatrixToTrackMatrix(row, 1, 'flow');
    const strict = tokenMatrixToTrackMatrix(row, 1, 'strict');

    expect(flow.length).toBe(TRACK_PHONE_COUNT);
    // Exact dental T wins over retroflex TT in every mode
    expect(flow[TrackPhone.T]).toBeGreaterThan(flow[TrackPhone.TT]);
    expect(strict[TrackPhone.T]).toBeGreaterThan(strict[TrackPhone.TT]);
    // Strict mode penalizes dental->retroflex mismatch substantially more than flow mode
    const flowGap = flow[TrackPhone.T] - flow[TrackPhone.TT];
    const strictGap = strict[TrackPhone.T] - strict[TrackPhone.TT];
    expect(strictGap).toBeGreaterThan(flowGap * 2.5);
    // Blank (0) is NEVER smoothed with non-blank phones (identical across raw/flow/strict)
    const raw = tokenMatrixToTrackMatrix(row, 1, null);
    expect(flow[TrackPhone.Blank]).toBeCloseTo(raw[TrackPhone.Blank], 6);
    expect(strict[TrackPhone.Blank]).toBeCloseTo(raw[TrackPhone.Blank], 6);
    expect(flow[TrackPhone.Blank]).toBeLessThan(-4.0);
  });

  it('preserves distinct per-source variants even when coarse classes collide (ṭa / 达 / 怛, ra / 啦 / 囉)', () => {
    const taPron = compileSyllablePronunciation(syl('ṭa', '达', '怛'), getMandarinPinyinsForChar);
    expect(taPron.variantsBySource?.iast[0].phones[0].track).toBe(TrackPhone.TT);
    expect(taPron.variantsBySource?.phonetic[0].phones[0].track).toBe(TrackPhone.T);
    expect(taPron.variantsBySource?.classical[0].phones[0].track).toBe(TrackPhone.T);

    const raPron = compileSyllablePronunciation(syl('ra', '啦', '囉'), getMandarinPinyinsForChar);
    expect(raPron.variantsBySource?.iast[0].phones[0].track).toBe(TrackPhone.R);
    expect(raPron.variantsBySource?.phonetic[0].phones[0].track).toBe(TrackPhone.L);

    const trackVars = collectTrackVariants(raPron);
    expect(trackVars.some((v) => v.classes[0] === TrackPhone.R && (v.sourceMask & 1) !== 0)).toBe(true);
    expect(trackVars.some((v) => v.classes[0] === TrackPhone.L && (v.sourceMask & 2) !== 0)).toBe(true);
  });
});

describe('SOTA Upgrade: Online Reading-Style Auto-Detection (Sanskrit vs 拼读 vs 古汉)', () => {
  const DIAGNOSTIC_LINE: LexiconSyllableInput[] = [
    syl('bhū', '布', '沒'),    // iast: b u | phonetic: p u | classical: m o
    syl('ra', '啦', '囉'),     // iast: r a | phonetic: l a | classical: l u o
    syl('bhe', '贝', '鞞'),    // iast: b e | phonetic: p e i | classical: p i
    syl('ṭī', '蒂', '致'),     // iast: ʈ i | phonetic: t i | classical: ʈ ʂ ɨ
    syl('a', '阿', '阿'),      // non-diagnostic: all identical
  ];
  const prons = DIAGNOSTIC_LINE.map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));

  it('locks onto Sanskrit when chanting IAST and suppresses classical bias', () => {
    const det = new OnlineReadingStyleDetector({ iast: true, phonetic: true, classical: false });
    const inputs: Array<[number, string[]]> = [
      [0, ['b', 'u']],
      [1, ['r', 'a']],
      [2, ['b', 'e']],
      [3, ['ʈ', 'i']],
    ];
    for (const [idx, toks] of inputs) {
      const { data, numFrames } = synthTokens(toks, { lead: 2, tail: 2, gap: 1 });
      det.observeSyllable(prons[idx], data, 0, numFrames);
    }
    const snap = det.getSnapshot();
    expect(snap.style).toBe('sanskrit');
    expect(snap.locked).toBe(true);
    expect(readingStyleLabelZh(snap.style)).toBe('梵音');
    const bias = det.getStyleCostBias();
    expect(bias.iast).toBeCloseTo(0, 4);
    expect(bias.classical).toBeGreaterThan(0.8);
  });

  it('auto-detects Classical Han even when the Classical Han UI layer is OFF (hidden)', () => {
    const det = new OnlineReadingStyleDetector({ iast: true, phonetic: true, classical: false });
    // Before speech, hidden classical has a gentle negative prior
    expect(det.getSnapshot().style).not.toBe('classical');

    // User knows the mantra by heart in 古汉: 沒(mo) 囉(luo) 鞞(pi) 致(ʈʂɨ)
    const classicalInputs: Array<[number, string[]]> = [
      [0, ['m', 'o']],
      [1, ['l', 'u', 'o']],
      [2, ['p', 'i']],
      [3, ['ʈ', 'ʂ', 'ɨ']],
    ];
    for (const [idx, toks] of classicalInputs) {
      const { data, numFrames } = synthTokens(toks, { lead: 2, tail: 2, gap: 1 });
      det.observeSyllable(prons[idx], data, 0, numFrames);
    }
    const snap = det.getSnapshot();
    expect(snap.style).toBe('classical');
    expect(snap.locked).toBe(true);
    const bias = det.getStyleCostBias();
    expect(bias.classical).toBeCloseTo(0, 4);
    expect(bias.iast).toBeGreaterThan(0.5);

    // Non-diagnostic syllable (`a` = 阿 = 阿) must NOT erode the classical lock
    const { data: aData, numFrames: aN } = synthTokens(['a'], { lead: 2, tail: 2 });
    const afterA = det.observeSyllable(prons[4], aData, 0, aN);
    expect(afterA.style).toBe('classical');
    expect(afterA.diagnosticCount).toBe(snap.diagnosticCount);
  });

  it('auto-detects Modern Phonetic (拼读) and adapts smoothly on mid-sutra switch', () => {
    const det = new OnlineReadingStyleDetector({ iast: true, phonetic: true, classical: false });
    // First chant in 拼读: 布(pu) 啦(la) 贝(pei) 蒂(ti)
    const modernInputs: Array<[number, string[]]> = [
      [0, ['p', 'u']],
      [1, ['l', 'a']],
      [2, ['p', 'e', 'i']],
      [3, ['t', 'i']],
    ];
    for (const [idx, toks] of modernInputs) {
      const { data, numFrames } = synthTokens(toks, { lead: 2, tail: 2, gap: 1 });
      det.observeSyllable(prons[idx], data, 0, numFrames);
    }
    expect(det.getSnapshot().style).toBe('modern');

    // Mid-sutra switch to 古汉: 沒(mo) 囉(luo) 鞞(pi) 致(ʈʂɨ)
    const switchInputs: Array<[number, string[]]> = [
      [0, ['m', 'o']],
      [1, ['l', 'u', 'o']],
      [2, ['p', 'i']],
      [3, ['ʈ', 'ʂ', 'ɨ']],
    ];
    for (const [idx, toks] of switchInputs) {
      const { data, numFrames } = synthTokens(toks, { lead: 2, tail: 2, gap: 1 });
      det.observeSyllable(prons[idx], data, 0, numFrames);
    }
    expect(det.getSnapshot().style).toBe('classical');
  });
});

describe('SOTA Upgrade: Disfluency Self-Repeat Arcs & Sentence-End (ka) Non-Deadlock', () => {
  // Exact verse 181 from user's screenshot: `a bhe de jva li tā ta ṭa ka`
  const VERSE_181: LexiconSyllableInput[] = [
    syl('a', '阿', '阿'),
    syl('bhe', '贝', '鞞'),
    syl('de', '德', '第'),
    syl('jva', '₍吉₎瓦', '惹嚩'),
    syl('li', '利', '利'),
    syl('tā', '达', '多'),
    syl('ta', '达', '怛'),
    syl('ṭa', '达', '吒'),
    syl('ka', '嘎', '迦'),
  ];

  it('absorbs mid-line syllable repetitions without tripping chatter breaker and finishes line-ending ka cleanly', () => {
    const completedLines: number[] = [];
    const scoredLines: Array<{ overall: number; detectedStyle?: string }> = [];
    const session = new PhoneticChantSession(
      [VERSE_181],
      getMandarinPinyinsForChar,
      {
        onLineCompleted: (e) => completedLines.push(e.lineIdx),
        onLineScored: (e) =>
          scoredLines.push({ overall: e.score.overall, detectedStyle: e.score.detectedStyle }),
      },
      { standard: 'auto', visibleSources: { iast: true, phonetic: true, classical: false } }
    );

    // Chant verse 181 with a stutter/repeat on `ṭa` (repeated twice!) followed by final `ka`
    const tokens: Array<string | null> = [
      'a',
      'b', 'ɦ', 'e',
      'd', 'e',
      'ɟ', 'v', 'a',
      'l', 'i',
      't', 'a', 'ː',
      't', 'a',
      'ʈ', 'a',
      // Repeat `ṭa` twice (hesitation/retry) before saying final `ka`:
      'ʈ', 'a',
      'ʈ', 'a',
      'k', 'a',
    ];
    const { data, numFrames } = synthTokens(tokens, { dur: 2, gap: 2, lead: 4, tail: 16 });
    const sp = new Float32Array(numFrames).fill(0.92);
    for (let f = 0; f < numFrames; f += 16) {
      const n = Math.min(16, numFrames - f);
      session.ingest({
        startFrame: f,
        numFrames: n,
        tokenLogProbs: data.subarray(f * ZIPA_VOCAB_SIZE, (f + n) * ZIPA_VOCAB_SIZE),
        commitBefore: f + n,
        inferenceMs: 12,
        audioEndFrame: f + n,
        speechProbs: sp.subarray(f, f + n),
      });
    }
    session.finish();

    expect(completedLines).toEqual([0]);
    expect(session.getDiagnostics().chatterBreakerActive).toBe(false);
    expect(scoredLines.length).toBe(1);
    expect(scoredLines[0].overall).toBeGreaterThanOrEqual(75);
  });

  it('builds valid self-repeat states inside [sylStart[k], sylStart[k+1]) without disturbing sylStart invariants', () => {
    const prons = VERSE_181.slice(0, 3).map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));
    const dec: DecoderSyllable[] = prons.map((p) => ({ variants: collectTrackVariants(p) }));
    const g = buildRecitationGraph(dec, {
      garbagePenalty: 1.8,
      skipCost: 8,
      mispronounceCost: 6,
      blankScale: 1,
      syllableCost: 0,
      intraBlankLoopCost: 0.15,
      midGarbageExtra: 0,
      numClasses: TRACK_PHONE_COUNT,
      enableRepeatArcs: true,
      repeatCost: 1.1,
    });
    expect(g.numSyllables).toBe(3);
    expect(g.sylStart.length).toBe(5);
    expect(g.sylStart[4]).toBe(g.numStates);
    // Repeat states exist at k >= 1 and carry syl === k
    let repCount = 0;
    for (let s = 0; s < g.numStates; s++) {
      if (g.isRepeat[s] === 1) {
        repCount++;
        expect(g.syl[s]).toBeGreaterThanOrEqual(1);
      }
    }
    expect(repCount).toBeGreaterThan(0);

    // Ensure tracker initializes cleanly with repeat-enabled 37-phone graph
    const tracker = new StreamingRecitationTracker(g);
    expect(tracker.completed).toBe(0);
  });
});

describe('SOTA Upgrade: Deep Chanting F0, Soft RMS Leveler & CAM++ Multi-Prototype Adaptation', () => {
  it('captures deep male chanting down to 72 Hz and protects monotone periodic vowels when Silero VAD dips', () => {
    const gate = new AcousticSpeechGate();
    gate.pushPcm(new Float32Array(Math.round(0.16 * GATE_SAMPLE_RATE)));
    gate.pushPcm(synthHarmonicVoice(0.28, 72, 0.045));
    const probs = gate.sampleSpeechProbs(0, gate.processedFrames);
    const maxProb = Math.max(...Array.from(probs.subarray(10)));
    expect(maxProb).toBeGreaterThanOrEqual(0.70);

    // Monotone harmonic vowel (ac=0.78) passes even when conversational Silero VAD dips to 0.22
    expect(fuseSpeechProbability(0.78, 0.22)).toBeGreaterThanOrEqual(0.55);
    // Impulse click & cough vetoes remain strictly enforced
    expect(fuseSpeechProbability(0.02, 0.85)).toBeLessThan(0.25);
    expect(fuseSpeechProbability(0.12, 0.70)).toBeLessThan(0.25);
  });

  it('Soft RMS Leveler boosts quiet mic fbank energy while keeping raw frameRms untouched', async () => {
    let seenMaxFbank = -Infinity;
    const makeFrontend = (enableSoftLeveler: boolean) =>
      new ZipaStreamingFrontend(
        async (feats, numFeatFrames) => {
          let maxV = -Infinity;
          for (let i = 0; i < feats.length; i++) if (feats[i] > maxV) maxV = feats[i];
          seenMaxFbank = maxV;
          const numOutFrames = Math.max(1, Math.floor((numFeatFrames - 7) / 2));
          return { logProbs: new Float32Array(numOutFrames * ZIPA_VOCAB_SIZE), numOutFrames };
        },
        { enableSpeechGate: true, enableSoftLeveler }
      );

    const quietVoice = synthHarmonicVoice(0.4, 150, 0.015);
    const feRaw = makeFrontend(false);
    feRaw.pushPcm(quietVoice);
    const chRaw = await feRaw.step(false);
    const fbankRaw = seenMaxFbank;

    const feLvl = makeFrontend(true);
    feLvl.pushPcm(quietVoice);
    const chLvl = await feLvl.step(false);
    const fbankLvl = seenMaxFbank;

    // Leveled voiced Mel bins get ~+12 dB (2 * ln(4) ≈ +2.77 nats log-power) boost
    expect(fbankLvl).toBeGreaterThan(fbankRaw + 2.0);
    // Raw frameRms reported for near-field energy gating must stay identical
    expect(chLvl?.frameRms?.[2]).toBeCloseTo(chRaw?.frameRms?.[2] ?? 0, 5);
    expect(chLvl?.levelerGain ?? 1).toBeGreaterThan(2.0);
  });

  it('CAM++ SpeakerVerifier accumulates short confirmed spans (<0.7s), learns a 2nd vocal register, and respects quiet bypass', async () => {
    const embReg1 = new Float32Array(192);
    embReg1[0] = 10;
    const embReg2 = new Float32Array(192);
    embReg2[0] = 5;
    embReg2[1] = 8.66; // cosine ~0.50 with embReg1 (deep chest chanting shift)
    const embBg = new Float32Array(192);
    embBg[2] = 10; // orthogonal background speaker (cos = 0)

    let activeEmb = embReg1;
    const sv = new SpeakerVerifier(async () => activeEmb.slice());

    // Initial enroll: 1.0 s of register 1
    sv.pushPcm(new Float32Array(CAMPPLUS_SAMPLE_RATE).fill(0.05));
    expect(await sv.enrollFromFrameRange(0, 50)).toBe(true);
    expect(sv.prototypeCount).toBe(1);

    // Feed three short 0.36 s confirmed spans in register 2 (each < 0.7s — previously ignored forever!)
    activeEmb = embReg2;
    sv.pushPcm(new Float32Array(Math.round(1.5 * CAMPPLUS_SAMPLE_RATE)).fill(0.05));
    await sv.enrollFromFrameRange(50, 68);  // 0.36 s
    await sv.enrollFromFrameRange(68, 86);  // 0.36 s
    await sv.enrollFromFrameRange(86, 104); // 0.36 s -> total >= 0.85 s triggers adaptation!
    expect(sv.prototypeCount).toBe(2);

    // Register 2 now verifies with cosine ~1.0 (gain = 1.0)
    const cosReg2 = await sv.verifyUpToFrame(104);
    expect(cosReg2).toBeGreaterThan(0.95);
    expect(sv.latestGain).toBeCloseTo(1.0, 4);

    // Background speaker is still crushed
    activeEmb = embBg;
    sv.pushPcm(new Float32Array(CAMPPLUS_SAMPLE_RATE).fill(0.04));
    const cosBg = await sv.verifyUpToFrame(154);
    expect(cosBg).toBeLessThan(0.15);
    expect(sv.latestGain).toBeLessThanOrEqual(0.10);

    // Quiet solo mode bypasses speaker gating cleanly
    sv.setEnabled(false);
    expect(sv.sampleSpeakerGains(130, 20)).toBeUndefined();
    expect(sv.latestGain).toBe(1.0);
  });
});

describe('SOTA Upgrade: Alignment-Free CTC-GOP & Physical Sanskrit Scorer', () => {
  it('fires Sanskrit checks in auto mode when Sanskrit is detected, accepts breathy ɦ, and honors physical vowel duration ratio', () => {
    const line = [
      syl('bhe', '贝', '鞞'),
      syl('ta', '达', '怛'),
      syl('tā', '达', '多'),
      syl('ṭa', '达', '吒'),
    ];
    const prons = line.map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));

    const rows: Float32Array[] = [];
    const rmsArr: number[] = [];
    const pushBlank = (n: number) => {
      for (let i = 0; i < n; i++) {
        const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-11);
        r[0] = -0.02;
        rows.push(r);
        rmsArr.push(0.002);
      }
    };
    const pushTok = (tok: string, n: number) => {
      for (let i = 0; i < n; i++) {
        const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-11);
        r[0] = -5.0;
        r[tokenId(tok)] = -0.05;
        rows.push(r);
        rmsArr.push(0.08);
      }
    };

    pushBlank(3);
    pushTok('b', 2); pushTok('ɦ', 2); pushTok('e', 6); pushBlank(2); // bhe (breathy ɦ + physically long e)
    pushTok('t', 2); pushTok('a', 3); pushBlank(2);                   // ta (short a = 3 frames)
    pushTok('t', 2); pushTok('a', 8); pushBlank(2);                   // tā (long a = 8 frames, NO ː token)
    pushTok('t', 2); pushTok('a', 3); pushBlank(6);                   // ṭa mispronounced as dental t

    const data = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
    rows.forEach((r, i) => data.set(r, i * ZIPA_VOCAB_SIZE));

    const score = scoreLinePronunciation({
      syllables: prons,
      tokenLogProbs: data,
      numFrames: rows.length,
      frameRms: Float32Array.from(rmsArr),
      standard: 'auto',
      resolvedStyle: 'sanskrit',
    });

    expect(score.detectedStyle).toBe('sanskrit');
    // Voiced breathy [ɦ] satisfied `bh` aspiration check!
    expect(score.syllables[0].issues.some((i) => i.kind === 'aspiration-missing')).toBe(false);
    // Physical vowel duration ratio (8 vs 3 frames) satisfied `tā` length check without `ː`!
    expect(score.syllables[2].issues.some((i) => i.kind === 'length-short')).toBe(false);
    // Dental [t] on `ṭa` MUST fire retroflex check with concrete mouth-position coaching `tipZh`!
    const retroIssue = score.syllables[3].issues.find((i) => i.kind === 'retroflex');
    expect(retroIssue).toBeDefined();
    expect(retroIssue?.tipZh).toBeTruthy();
  });

  it('catches dropped cluster consonant (jva -> ja) via Alignment-Free CTC-GOP deletion check', () => {
    const prons = [compileSyllablePronunciation(syl('jva', '₍吉₎瓦', '惹嚩'), getMandarinPinyinsForChar)];
    const full = synthTokens(['ɟ', 'v', 'a'], { dur: 3, gap: 1, lead: 2, tail: 6 });
    const dropped = synthTokens(['ɟ', 'a'], { dur: 3, gap: 1, lead: 2, tail: 6 });

    const scoreFull = scoreLinePronunciation({
      syllables: prons,
      tokenLogProbs: full.data,
      numFrames: full.numFrames,
      standard: 'sanskrit-strict',
    });
    const scoreDropped = scoreLinePronunciation({
      syllables: prons,
      tokenLogProbs: dropped.data,
      numFrames: dropped.numFrames,
      standard: 'sanskrit-strict',
    });
    expect(scoreFull.syllables[0].score).toBeGreaterThan(scoreDropped.syllables[0].score + 15);
  });
});

describe('SOTA Upgrade: Default Classical Layer OFF, Smart Auto Standard & Confirmed Counter UX', () => {
  const MOCK_SCRIPT_CONFIG: ScriptVisibilityConfig = {
    showFullCombinedSummary: true,
    showSiddham: true,
    showDevanagari: false,
    showIast: true,
    showModernPhoneticZh: true,
    showClassicalZh: false,
    showIpa: false,
    showProsodyMeter: false,
    showMeaningZh: false,
    showMeaningEn: false,
    showWordGloss: false,
    showRainbowLineGuide: false,
    hideDerivedReference: false,
    showPhoneticIastBracket: false,
  };

  const IDLE_PLAYBACK = {
    isPlaying: false,
    currentVerseIndex: 0,
    currentSyllableIndex: 0,
    rate: 1.0,
    loopVerse: false,
    autoScroll: true,
    mode: 'neural-vits-48k' as const,
    voice: 'male' as const,
    omDroneActive: false,
    onnxStatus: 'idle' as const,
  };

  const BASE_ENTRY = FIRST_SCREEN_CORPUS[0];

  const SANSKRIT_ENTRY: DharaniEntry = {
    ...BASE_ENTRY,
    id: 'test-sanskrit-181',
    titleZh: '测试梵文陀罗尼',
    verses: [
      {
        ...BASE_ENTRY.verses[0],
        id: 'v1',
        index: 1,
        siddhamOriginal: '𑖀 𑖥𑖸 𑖟𑖸',
        devanagariOriginal: '',
        iast: 'a bhe de',
        modernPhoneticZh: '阿 · 贝 · 德',
        classicalTranslitZh: '阿鞞第',
        meaningZh: '无畏',
      },
    ],
  };

  const PURE_CHINESE_ENTRY: DharaniEntry = {
    ...BASE_ENTRY,
    id: 'test-han-sutra',
    titleZh: '测试纯汉文佛经',
    verses: [
      {
        ...BASE_ENTRY.verses[0],
        id: 'v1',
        index: 1,
        siddhamOriginal: '',
        devanagariOriginal: '',
        iast: '',
        modernPhoneticZh: '',
        classicalTranslitZh: '觀自在菩薩行深般若波羅蜜多時',
        meaningZh: '',
      },
    ],
  };

  const makeTheaterProps = (entry: DharaniEntry) => ({
    activeEntry: entry,
    allEntries: [entry],
    canonCatalog: [],
    dbCounts: new Map(),
    activeDatabaseId: 'all' as const,
    onSelectDatabaseId: () => {},
    onSelectEntry: () => {},
    bookmarkedIds: new Set<string>(),
    onToggleBookmark: () => {},
    scriptConfig: MOCK_SCRIPT_CONFIG,
    onScriptConfigChange: () => {},
    playbackState: IDLE_PLAYBACK as never,
    onStopPlayback: () => {},
    onPlaySingleSyllable: () => {},
    onRequestShare: () => {},
    onSelectSearchSuggestion: () => {},
    onSubmitFullSearch: () => {},
    onSwitchToScriptorium: () => {},
    onAskBuddhistAiFull: () => {},
    theme: 'dark' as const,
    onToggleTheme: () => {},
    initialViewMode: 'fullscreen' as const,
    overrideStageLayoutMode: 'parallel' as const,
  });

  it('defaults chanting settings to auto smart style detection, flow practice mode, and auto noise defense', () => {
    expect(DEFAULT_CHANTING_SETTINGS.pronunciationStandard).toBe('auto');
    expect(DEFAULT_CHANTING_SETTINGS.practiceMode).toBe('flow');
    expect(DEFAULT_CHANTING_SETTINGS.noiseDefense).toBe('auto');
  });

  it('defaults Classical Han display layer to OFF on Sanskrit dhāraṇīs while keeping pure-Chinese sutras visible', () => {
    const sanskritHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, makeTheaterProps(SANSKRIT_ENTRY))
    );
    // Classical Han toggle is OFF in the switch rail, active layers are siddham+phonetic+iast
    expect(sanskritHtml).toContain('id="theater-layer-toggle-classical" type="button" role="switch" aria-checked="false"');
    expect(sanskritHtml).toContain('data-active-layers="siddham,phonetic,iast"');
    // Inside the lyrics stage viewport itself, Siddhaṃ + 拼读 + IAST render and Classical Han (`鞞`) does NOT
    const sanskritViewport = sanskritHtml.slice(
      sanskritHtml.indexOf('id="theater-mv-lyrics-viewport"'),
      sanskritHtml.indexOf('class="theater-desktop-nav-arrows"')
    );
    expect(sanskritViewport).toContain('data-layer="phonetic"');
    expect(sanskritViewport).toContain('bhe');
    expect(sanskritViewport).not.toContain('data-layer="classical"');
    expect(sanskritViewport).not.toContain('鞞');

    const chineseHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, makeTheaterProps(PURE_CHINESE_ENTRY))
    );
    // Pure-Chinese sutra automatically displays Classical Han text inside the lyrics stage!
    const chineseViewport = chineseHtml.slice(
      chineseHtml.indexOf('id="theater-mv-lyrics-viewport"'),
      chineseHtml.indexOf('class="theater-desktop-nav-arrows"')
    );
    expect(chineseViewport).toContain('data-active-layers="classical"');
    expect(chineseViewport).toContain('data-layer="classical"');
    expect(chineseViewport).toContain('<rt');
    expect(
      chineseViewport.replace(/<rt[^>]*>[\s\S]*?<\/rt>/g, '').replace(/<[^>]+>/g, '')
    ).toContain('觀自在菩薩');
  });

  it('renders smart auto standard, practice mode, noise defense, and separates confirmedCount from active highlight', () => {
    const html = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        theme: 'dark',
        phase: 'listening',
        settings: DEFAULT_CHANTING_SETTINGS,
        onUpdateSettings: () => {},
        phoneModelStatus: { state: 'ready', loadMs: 800, backend: 'webgpu' },
        verseNumber: 1,
        totalVerses: 5,
        segmentIdx: 0,
        segmentCount: 1,
        completedSyllables: 8,
        totalSyllables: 9,
        elapsedSec: 12,
        hasRecordedAudio: true,
        isFinalizingExport: false,
        canStepPrev: false,
        canStepNext: true,
        onStartOrPause: () => {},
        onFinishAndExport: () => {},
        onStepPrev: () => {},
        onStepNext: () => {},
        onResetLine: () => {},
        isBrowserFullscreen: false,
        onToggleBrowserFullscreen: () => {},
        settingsOpen: true,
      })
    );
    expect(html).toContain('智能识音（自动匹配梵音 / 拼读 / 古汉）');
    expect(html).toContain('流畅持诵');
    expect(html).toContain('梵音正音');
    expect(html).toContain('抗干扰');
    expect(html).toContain('纯净独诵');
    expect(html).toContain('(8/9)');

    // Verify buildProgressFromCount separates confirmedCount (2) from active highlight (3)
    const target = {
      segmentKey: 'v1:0',
      verseIdx: 0,
      segmentIdx: 0,
      segmentCount: 1,
      trackingMode: 'syllable' as const,
      units: [
        {
          sylIndex: 1,
          modernCoreChars: ['阿'],
          modernSubChars: [],
          classicalChars: ['阿'],
          corePinyins: ['a'],
          subPinyins: [],
          classicalPinyins: ['a'],
          iastNorm: 'a',
          iastRaw: 'a',
          displayByLayer: { siddham: '𑖀', devanagari: '', iast: 'a', phonetic: '阿', classical: '阿', meaning: '' },
          weight: 'laghu' as const,
        },
        {
          sylIndex: 2,
          modernCoreChars: ['贝'],
          modernSubChars: [],
          classicalChars: ['鞞'],
          corePinyins: ['bei'],
          subPinyins: [],
          classicalPinyins: ['pi'],
          iastNorm: 'bhe',
          iastRaw: 'bhe',
          displayByLayer: { siddham: '𑖥𑖸', devanagari: '', iast: 'bhe', phonetic: '贝', classical: '鞞', meaning: '' },
          weight: 'guru' as const,
        },
        {
          sylIndex: 3,
          modernCoreChars: ['德'],
          modernSubChars: [],
          classicalChars: ['第'],
          corePinyins: ['de'],
          subPinyins: [],
          classicalPinyins: ['di'],
          iastNorm: 'de',
          iastRaw: 'de',
          displayByLayer: { siddham: '𑖟𑖸', devanagari: '', iast: 'de', phonetic: '德', classical: '第', meaning: '' },
          weight: 'guru' as const,
        },
      ],
    };
    const prog = buildProgressFromCount(target, 3, { confirmedCount: 2, activeSyllableFill: 0.45 });
    expect(prog.completedCount).toBe(3); // 3rd syllable actively sweeping
    expect(prog.confirmedCount).toBe(2); // counter truthfully shows 2/3 until 3rd confirms!
  });
});
