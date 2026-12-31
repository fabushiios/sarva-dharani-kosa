/**
 * tests/unit/chantingRecitationAccuracy.test.ts
 *
 * End-to-end regression suite locking down the six root causes behind chronic live-chanting
 * stalls ("念到了不走字") and false advances ("音不对又走字"):
 *
 *   1. Pre-vowel voiceless stop & affricate onset protection (AcousticSpeechGate + Near-Field RMS).
 *   2. Fine-articulatory lexicon & phone-confusion precision (V_E split, G_W, 啦/尒/秫嚕,
 *      one-directional I <- E without I <- SCHWA or E <- I, and removal of C <-> T / J <-> D).
 *   3. Segmental Gate-2 verification (worst-phone floor, extra-speech penalty, hidden-classical
 *      suppression + silentTail score guard, Southern/Cantonese-accented Mandarin tolerance).
 *   4. Cross-line skip blocking & single-anchor dynamic mid-line restart absorption (DAG-safe).
 *   5. Unconfirmed active-fill non-latching (rejected syllables never flash 0.95 / paint red).
 *   6. CAM++ SpeakerVerifier borderline single-dip hysteresis with immediate hard-imposter veto.
 */

import { describe, expect, it } from 'vitest';
import { getMandarinPinyinsForChar } from '../../src/core/chanting/chantingAlignmentEngine';
import {
  AcousticSpeechGate,
  GATE_SAMPLE_RATE,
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
import { buildRecitationGraph, type DecoderSyllable } from '../../src/core/chanting/phonetic/recitationGraph';
import { OnlineReadingStyleDetector } from '../../src/core/chanting/phonetic/readingStyleDetector';
import {
  CAMPPLUS_SAMPLE_RATE,
  SpeakerVerifier,
} from '../../src/core/chanting/phonetic/speakerVerifier';
import { scoreLinePronunciation } from '../../src/core/chanting/phonetic/pronunciationScorer';
import {
  StreamingRecitationTracker,
  VAD_NON_SPEECH_THRESHOLD,
  applyNearFieldRmsGate,
} from '../../src/core/chanting/phonetic/streamingRecitationTracker';

const syl = (iast: string, modernRaw: string, classical: string): LexiconSyllableInput => ({
  iastRaw: iast,
  modernCoreChars: [],
  modernSubChars: [],
  modernRaw,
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
    const env = Math.min(1, i / 120, (n - 1 - i) / 120);
    const s =
      1.0 * Math.sin(2 * Math.PI * f0Hz * t) +
      0.8 * Math.sin(2 * Math.PI * f0Hz * 2 * t) +
      0.6 * Math.sin(2 * Math.PI * f0Hz * 3 * t) +
      0.35 * Math.sin(2 * Math.PI * f0Hz * 4 * t);
    out[i] = s * env;
    sumSq += out[i] * out[i];
  }
  const rms = Math.sqrt(sumSq / Math.max(1, n));
  const scale = rms > 1e-8 ? targetRms / rms : 0;
  for (let i = 0; i < n; i++) out[i] *= scale;
  return out;
}

function synthDryNoise(durationSec: number, targetRms: number, seed = 42): Float32Array {
  const n = Math.round(durationSec * GATE_SAMPLE_RATE);
  const out = new Float32Array(n);
  let s = seed >>> 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    s = (1664525 * s + 1013904223) >>> 0;
    const u = (s / 0xffffffff) * 2 - 1;
    out[i] = u;
    sumSq += u * u;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, n));
  const scale = rms > 1e-8 ? targetRms / rms : 0;
  for (let i = 0; i < n; i++) out[i] *= scale;
  return out;
}

function feedSession(
  session: PhoneticChantSession,
  tokens: Array<string | null>,
  startFrame = 0,
  opts: { dur?: number; gap?: number; lead?: number; tail?: number; hotProb?: number; chunk?: number } = {}
): { endFrame: number; completed: number } {
  const { data, numFrames } = synthTokens(tokens, opts);
  const sp = new Float32Array(numFrames).fill(0.92);
  const chunk = opts.chunk ?? 8;
  for (let f = 0; f < numFrames; f += chunk) {
    const n = Math.min(chunk, numFrames - f);
    session.ingest({
      startFrame: startFrame + f,
      numFrames: n,
      tokenLogProbs: data.subarray(f * ZIPA_VOCAB_SIZE, (f + n) * ZIPA_VOCAB_SIZE),
      commitBefore: startFrame + f + n,
      inferenceMs: 10,
      audioEndFrame: startFrame + f + n,
      speechProbs: sp.subarray(f, f + n),
    });
  }
  return { endFrame: startFrame + numFrames, completed: session.getDiagnostics().confirmedGlobal };
}

// Exact Lines 102–106 from the real-world screen recording (F28n1071_pF28p0006a1401)
const LINE_102: LexiconSyllableInput[] = [
  syl('va', '瓦', '嚩'),
  syl('jra', '₍吉₎啦', '日囉'),
  syl('mā', '玛', '麼'),
  syl('le', '雷', '礼'),
  syl('ti', '帝', '底'),
  syl('vi', '维', '尾'),
  syl('śru', '₍希₎鲁', '秫嚕'),
  syl('taṃ', '当', '擔'),
];

const LINE_REPEAT: LexiconSyllableInput[] = [
  syl('ca', '扎', '左'),
  syl('rā', '啦', '囉'),
  syl('ca', '扎', '左'),
  syl('ra', '啦', '囉'),
];

const LINE_105: LexiconSyllableInput[] = [
  syl('mā', '玛', '麼'),
  syl('lā', '啦', '攞'),
  syl('cai', '斋', '載'),
  syl('vā', '瓦', '嚩'),
  syl('pa', '巴', '跛'),
  syl('rā', '啦', '囉'),
  syl('ji', '吉', '尒'),
  syl('ta', '达', '多'),
];

const LINE_106: LexiconSyllableInput[] = [
  syl('va', '瓦', '嚩'),
  syl('jrā', '₍吉₎啦', '日囉'),
  syl('daṇ', '丹', '難'),
  syl('ḍīṃ', '丁', '膩寅'),
];

describe('Root Cause 1: Pre-Vowel Voiceless Stop Protection & Impulse/Cough Rejection', () => {
  it('protects near-silent voiceless stop/affricate frames 100-160 ms before a voiced vowel without letting clicks or dry coughs pass', () => {
    const gate = new AcousticSpeechGate();
    // 1. 300 ms silence (15 frames)
    const sil = new Float32Array(Math.round(0.30 * GATE_SAMPLE_RATE));
    // 2. 120 ms quiet voiceless stop closure (rms ≈ 0.0012, simulating pre-vowel /t/ /ts/ VOT + ZIPA Conv2d shift)
    const stopClosure = synthDryNoise(0.12, 0.0012, 7);
    // 3. 240 ms periodic voiced vowel (F0 = 155 Hz, rms = 0.06)
    const vowel = synthHarmonicVoice(0.24, 155, 0.06);
    // 4. 300 ms trailing silence
    const trail = new Float32Array(Math.round(0.30 * GATE_SAMPLE_RATE));

    const combined = new Float32Array(sil.length + stopClosure.length + vowel.length + trail.length);
    let off = 0;
    combined.set(sil, off); off += sil.length;
    combined.set(stopClosure, off); off += stopClosure.length;
    combined.set(vowel, off); off += vowel.length;
    combined.set(trail, off);

    gate.pushPcm(combined);
    const nFrames = gate.processedFrames;
    // Simulate Silero VAD staying 0 during silence and voiceless stop closure, rising to 0.90 only on vowel
    const vad = new Float32Array(nFrames);
    const vowelStartFrame = Math.round((0.30 + 0.12) / 0.02); // frame 21
    const vowelEndFrame = Math.round((0.30 + 0.12 + 0.24) / 0.02); // frame 33
    for (let f = vowelStartFrame; f < Math.min(nFrames, vowelEndFrame); f++) {
      vad[f] = 0.90;
    }

    const probs = gate.sampleSpeechProbs(0, nFrames, vad);
    // Stop closure frames 15..20 (up to 120 ms before vowelStartFrame=21) must be protected well above VAD threshold
    for (let f = vowelStartFrame - 6; f < vowelStartFrame; f++) {
      expect(probs[f]).toBeGreaterThanOrEqual(0.55);
    }
    // Deep silence far before the vowel (frames 0..8) stays quiet
    expect(probs[4]).toBeLessThan(VAD_NON_SPEECH_THRESHOLD);

    // Isolated 1-frame impulse click with NO following voiced vowel must remain crushed (<= 0.05)
    const clickGate = new AcousticSpeechGate();
    const clickBuf = new Float32Array(Math.round(0.50 * GATE_SAMPLE_RATE));
    clickBuf[Math.round(0.24 * GATE_SAMPLE_RATE)] = 0.9;
    clickBuf[Math.round(0.24 * GATE_SAMPLE_RATE) + 1] = -0.85;
    clickGate.pushPcm(clickBuf);
    const clickProbs = clickGate.sampleSpeechProbs(0, clickGate.processedFrames);
    expect(Math.max(...Array.from(clickProbs))).toBeLessThanOrEqual(0.05);

    // Sustained dry unvoiced noise burst / cough with NO harmonic vowel stays crushed (<= 0.25)
    const coughGate = new AcousticSpeechGate();
    const coughLead = new Float32Array(Math.round(0.24 * GATE_SAMPLE_RATE));
    const coughBurst = synthDryNoise(0.20, 0.08, 99);
    const coughTail = new Float32Array(Math.round(0.24 * GATE_SAMPLE_RATE));
    const coughPcm = new Float32Array(coughLead.length + coughBurst.length + coughTail.length);
    coughPcm.set(coughLead, 0);
    coughPcm.set(coughBurst, coughLead.length);
    coughPcm.set(coughTail, coughLead.length + coughBurst.length);
    coughGate.pushPcm(coughPcm);
    const coughVad = new Float32Array(coughGate.processedFrames).fill(0.30);
    const coughProbs = coughGate.sampleSpeechProbs(0, coughGate.processedFrames, coughVad);
    expect(Math.max(...Array.from(coughProbs))).toBeLessThanOrEqual(0.25);
  });

  it('applyNearFieldRmsGate protects plosives up to +9 frames (180 ms) ahead of near-field vowel while crushing far-field chatter', () => {
    const n = 26;
    const sp = new Float32Array(n).fill(0.90);
    const rms = new Float32Array(n).fill(0.002);
    // Near-field vowel at frames 9..13
    for (let f = 9; f <= 13; f++) rms[f] = 0.11;
    // Far-field speaker at frames 20..25 (-17 dB)
    for (let f = 20; f <= 25; f++) rms[f] = 0.015;

    const gated = applyNearFieldRmsGate(sp, rms, n, 0.11)!;
    // Plosive onset at frame 2 (7 frames = 140 ms before vowel at frame 9) inherits full near-field gain
    expect(gated[2]).toBeCloseTo(0.90, 4);
    // Isolated far-field chatter at frame 22 (> 3 frames after vowel) is crushed below VAD threshold
    expect(gated[22]).toBeLessThan(0.20);
  });
});

describe('Root Cause 2: Lexicon & Phone-Confusion Precision', () => {
  it('splits V_E_FRONT vs V_E_SCHWA, maps zero-onset w- to G_W, removes ra from 啦, and guards 尒 & Ext-B 秫嚕', () => {
    // 雷 (lei) uses front E, while 德 (de) uses SCHWA
    const lei = compileSyllablePronunciation(syl('le', '雷', '麗'), getMandarinPinyinsForChar);
    const leiPh = lei.variantsBySource?.phonetic ?? [];
    expect(leiPh.some((v) => v.phones.some((p) => p.track === TrackPhone.E))).toBe(true);
    const de = compileSyllablePronunciation(syl('te', '德', '德'), getMandarinPinyinsForChar);
    const dePh = de.variantsBySource?.phonetic ?? [];
    expect(dePh[0].phones.some((p) => p.track === TrackPhone.SCHWA)).toBe(true);

    // Zero-onset 瓦/维 use TrackPhone.W
    const wa = compileSyllablePronunciation(syl('va', '瓦', '婆'), getMandarinPinyinsForChar);
    expect((wa.variantsBySource?.phonetic ?? []).some((v) => v.phones[0]?.track === TrackPhone.W)).toBe(true);
    const vi = compileSyllablePronunciation(syl('vi', '维', '尾'), getMandarinPinyinsForChar);
    expect((vi.variantsBySource?.phonetic ?? []).some((v) => v.phones[0]?.track === TrackPhone.W)).toBe(true);

    // 啦 never produces Mandarin 'ra' (ZH A)
    expect(getMandarinPinyinsForChar('啦')).toEqual(['la']);
    const la = compileSyllablePronunciation(syl('ra', '啦', '囉'), getMandarinPinyinsForChar);
    expect((la.variantsBySource?.phonetic ?? []).some((v) => v.phones[0]?.track === TrackPhone.ZH)).toBe(false);

    // 尒 does not emit a degenerate 1-phone vowel-only classical variant on multi-phone syllable `ji`
    const ji = compileSyllablePronunciation(syl('ji', '吉', '尒'), getMandarinPinyinsForChar);
    const jiAll = collectTrackVariants(ji);
    expect(jiAll.some((v) => v.classes.length === 1 && v.classes[0] === TrackPhone.SCHWA)).toBe(false);

    // Unrecognized CJK Ext-B char 秫 in classical 秫嚕 does NOT emit a zero-cost truncated [L, U] variant
    const sru = compileSyllablePronunciation(syl('śru', '₍希₎鲁', '秫嚕'), getMandarinPinyinsForChar);
    const sruCl = sru.variantsBySource?.classical ?? [];
    expect(
      sruCl.some((v) => v.cost < 0.5 && v.phones.length === 2 && v.phones[0].track === TrackPhone.L)
    ).toBe(false);
  });

  it('keeps I <- E strictly one-directional (no I <- SCHWA 2-hop, no E <- I) and blocks C <-> T / J <-> D', () => {
    const makeRow = (tok: string) => {
      const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-12);
      r[0] = -4.5;
      r[tokenId(tok)] = -0.05;
      return r;
    };

    // Observing [e] gently supports target I (Southern Mandarin [t̪e] for 帝/ti)
    const obsE = tokenMatrixToTrackMatrix(makeRow('e'), 1, 'flow');
    expect(obsE[TrackPhone.I]).toBeGreaterThan(-1.0);

    // Observing [i] (吉 tɕi) must NOT softly support target E (prevents 吉 -> 斋 [ts e])
    const obsI = tokenMatrixToTrackMatrix(makeRow('i'), 1, 'flow');
    expect(obsI[TrackPhone.E]).toBeLessThan(-5.0);

    // Observing [ɤ] (德 tɤ) must NOT 2-hop into target I (prevents 德 -> 帝)
    const obsSchwa = tokenMatrixToTrackMatrix(makeRow('ɤ'), 1, 'flow');
    expect(obsSchwa[TrackPhone.I]).toBeLessThan(-5.0);

    // Observing dental [t] or [d] must NOT softly match palatal C / J (prevents 帝 -> 斋)
    const obsT = tokenMatrixToTrackMatrix(makeRow('t'), 1, 'flow');
    expect(obsT[TrackPhone.C]).toBeLessThan(-5.0);
    const obsD = tokenMatrixToTrackMatrix(makeRow('d'), 1, 'flow');
    expect(obsD[TrackPhone.J]).toBeLessThan(-5.0);
  });
});

describe('Root Cause 3: Wrong-Sound Rejection, Hidden-Classical Lockout & Accented Acceptance', () => {
  function runIsolatedSingle(
    target: LexiconSyllableInput,
    spokenTokens: Array<string | null>,
    lockPhoneticFirst = false
  ): number {
    const prefix: LexiconSyllableInput[] = lockPhoneticFirst ? LINE_102.slice(0, 4) : [];
    const line = [...prefix, target, syl('ka', '嘎', '迦')];
    const session = new PhoneticChantSession([line], getMandarinPinyinsForChar, {}, {
      standard: 'auto',
      visibleSources: { iast: true, phonetic: true, classical: false },
    });
    let frame = 0;
    if (lockPhoneticFirst) {
      // Lock phonetic reading style cleanly on L102 prefix (`va jra mā le`)
      const res0 = feedSession(
        session,
        ['w', 'a', null, 't', 'ɕ', 'i', 'l', 'a', null, 'm', 'a', null, 'l', 'e', 'i'],
        frame,
        { tail: 18 }
      );
      frame = res0.endFrame;
      expect(res0.completed).toBe(prefix.length);
      expect(session.getDiagnostics().style.probs.classical).toBeLessThan(0.08);
    }
    const res1 = feedSession(session, spokenTokens, frame, { tail: 24 });
    return res1.completed - prefix.length;
  }

  it('rejects wrong consonants, wrong vowels, extra speech, and hidden-classical homophones (even after silence)', () => {
    const cases: Array<{ name: string; target: LexiconSyllableInput; spoken: string[]; lock?: boolean }> = [
      { name: 'ka on ta', target: syl('ta', '达', '怛'), spoken: ['k', 'a'] },
      { name: 'na on mā', target: syl('mā', '玛', '麼'), spoken: ['n', 'a'] },
      { name: 'fa on pa', target: syl('pa', '巴', '婆'), spoken: ['f', 'a'] },
      { name: 'pa on va (cold start)', target: syl('va', '瓦', '瓦'), spoken: ['p', 'a'] },
      { name: 'tɕi on ti', target: syl('ti', '帝', '底'), spoken: ['t', 'ɕ', 'i'] },
      { name: 'tɤ on ti', target: syl('ti', '帝', '底'), spoken: ['t', 'ɤ'] },
      { name: 'ta on ti', target: syl('ti', '帝', '底'), spoken: ['t', 'a'] },
      { name: 'tu on ti', target: syl('ti', '帝', '底'), spoken: ['t', 'u'] },
      { name: 'wɔ tɕi on vi', target: syl('vi', '维', '尾'), spoken: ['w', 'ɔ', 't', 'ɕ', 'i'] },
      { name: 't e on cai', target: syl('cai', '斋', '載'), spoken: ['t', 'e'] },
      { name: 'tɕi on cai', target: syl('cai', '斋', '載'), spoken: ['t', 'ɕ', 'i'] },
      // Hidden-classical homophones after phonetic style lock (with 24-frame trailing silence testing silentTail guard)
      { name: 'hidden classical 嚩 [p a] on va', target: syl('va', '瓦', '嚩'), spoken: ['p', 'a'], lock: true },
      { name: 'hidden classical 婆 [p o] on va', target: syl('va', '瓦', '婆'), spoken: ['p', 'o'], lock: true },
      { name: 'hidden classical 麼 [m o] on mā', target: syl('mā', '玛', '麼'), spoken: ['m', 'o'], lock: true },
      { name: 'hidden classical 左 [t s u o] on ca', target: syl('ca', '扎', '左'), spoken: ['t', 's', 'u', 'o'], lock: true },
    ];
    for (const c of cases) {
      const adv = runIsolatedSingle(c.target, c.spoken, c.lock ?? false);
      expect(adv, `Expected rejection for ${c.name}`).toBe(0);
    }
  });

  it('accepts authentic Southern/Cantonese-accented Mandarin pronunciations without stalling', () => {
    const cases: Array<{ name: string; target: LexiconSyllableInput; spoken: string[] }> = [
      { name: '[t e] on ti (帝)', target: syl('ti', '帝', '底'), spoken: ['t', 'e'] },
      { name: '[t s a ɪ] on cai (斋)', target: syl('cai', '斋', '載'), spoken: ['t', 's', 'a', 'ɪ'] },
      { name: '[w ɔ] on va (瓦)', target: syl('va', '瓦', '嚩'), spoken: ['w', 'ɔ'] },
      { name: '[l a ɪ] on le (雷)', target: syl('le', '雷', '礼'), spoken: ['l', 'a', 'ɪ'] },
      { name: '[w e] on vi (维)', target: syl('vi', '维', '尾'), spoken: ['w', 'e'] },
      { name: '[t a n] on taṃ (当/丹)', target: syl('taṃ', '当', '擔'), spoken: ['t', 'a', 'n'] },
    ];
    for (const c of cases) {
      const adv = runIsolatedSingle(c.target, c.spoken, false);
      expect(adv, `Expected acceptance for ${c.name}`).toBe(1);
    }
  });
});

describe('Root Cause 4: Cross-Line Skip Blocking & Mid-Line Line-Restart Absorption', () => {
  it('never completes L105 by skipping across the L105 -> L106 line boundary', () => {
    const completedLines: number[] = [];
    const session = new PhoneticChantSession(
      [LINE_105, LINE_106],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completedLines.push(e.lineIdx) },
      { standard: 'auto', visibleSources: { iast: true, phonetic: true, classical: false } }
    );

    // Chant first 7 syllables of L105 (`mā lā cai vā pa rā ji`), omit final `ta`,
    // then chant all of L106 (`va jrā daṇ ḍīṃ`) — must NOT skip `ta` across the line boundary!
    const res = feedSession(session, [
      'm', 'a', null,
      'l', 'a', null,
      't', 's', 'a', 'i', null,
      'w', 'a', null,
      'p', 'a', null,
      'l', 'a', null,
      't', 'ɕ', 'i', null,
      // Jump straight to L106 without saying L105's final `ta`:
      'w', 'a', null,
      't', 'ɕ', 'i', 'l', 'a', null,
      't', 'a', 'n', null,
      't', 'i', 'ŋ',
    ], 0, { tail: 20 });
    session.finish();

    expect(completedLines).toEqual([]);
    expect(res.completed).toBe(LINE_105.length - 1);
  });

  it('absorbs mid-line restart of L102 without falsely advancing onto vi, then completes L102 cleanly', () => {
    const completedLines: number[] = [];
    const session = new PhoneticChantSession(
      [LINE_102, LINE_REPEAT],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completedLines.push(e.lineIdx) },
      { standard: 'auto', visibleSources: { iast: true, phonetic: true, classical: false } }
    );

    // Part 1: Chant `va jra mā le` (syllables 0..3 -> completed = 4)
    const r1 = feedSession(session, [
      'w', 'a', null,
      't', 'ɕ', 'i', 'l', 'a', null,
      'm', 'a', null,
      'l', 'e', 'i',
    ], 0, { tail: 20 });
    expect(r1.completed).toBe(4);

    // Part 2: User restarts L102 from the beginning (`va jra mā le`) — must NOT advance past 4!
    const r2 = feedSession(session, [
      'w', 'a', null,
      't', 'ɕ', 'i', 'l', 'a', null,
      'm', 'a', null,
      'l', 'e', 'i',
    ], r1.endFrame, { tail: 16 });
    expect(r2.completed).toBe(4);
    expect(session.getDiagnostics().chatterBreakerActive).toBe(false);

    // Part 3: User continues `ti [t e] vi [w e] śru [ɕ i l u] taṃ [t a ŋ]` -> completes L102!
    const r3 = feedSession(session, [
      't', 'e', null,
      'w', 'e', null,
      'ɕ', 'i', 'l', 'u', null,
      't', 'a', 'ŋ',
    ], r2.endFrame, { tail: 20 });
    session.finish();

    expect(r3.completed).toBe(LINE_102.length);
    expect(completedLines).toEqual([0]);
  });

  it('allows legitimately repeated adjacent phrases (ca rā ca rā) to advance without getting stuck in restart', () => {
    const completedLines: number[] = [];
    const session = new PhoneticChantSession(
      [LINE_REPEAT],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completedLines.push(e.lineIdx) },
      { standard: 'auto', visibleSources: { iast: true, phonetic: true, classical: false } }
    );

    const r = feedSession(session, [
      't', 'ʂ', 'a', null,
      'l', 'a', null,
      't', 'ʂ', 'a', null,
      'l', 'a',
    ], 0, { tail: 20 });
    session.finish();

    expect(r.completed).toBe(LINE_REPEAT.length);
    expect(completedLines).toEqual([0]);
  });
});

describe('Root Cause 5: Unconfirmed Active-Fill Never Latches Red on Rejected Syllables', () => {
  it('never emits activeFill >= 0.90 when a spoken syllable fails Gate 2 and resets activeFill to 0 in silence', () => {
    const prons = LINE_102.slice(0, 6).map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));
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
      enableLineRestartArcs: true,
      lineStarts: [0],
    });
    const tracker = new StreamingRecitationTracker(g);

    // Complete first 4 syllables (`va jra mā le`)
    const good = synthTokens(['w', 'a', null, 't', 'ɕ', 'i', 'l', 'a', null, 'm', 'a', null, 'l', 'e', 'i'], {
      tail: 16,
    });
    const goodTrack = tokenMatrixToTrackMatrix(good.data, good.numFrames, 'flow');
    const u1 = tracker.ingest(
      0,
      goodTrack,
      good.numFrames,
      good.numFrames,
      new Float32Array(good.numFrames).fill(0.92)
    );
    expect(u1.completed).toBe(4);

    // Speak wrong syllable [t ɤ] (德) against target `ti` (帝), followed by silence
    const wrong = synthTokens(['t', 'ɤ'], { lead: 2, tail: 24 });
    const wrongTrack = tokenMatrixToTrackMatrix(wrong.data, wrong.numFrames, 'flow');
    const sp = new Float32Array(wrong.numFrames).fill(0.92);
    let maxFill = 0;
    let finalFill = 1;
    let finalCompleted = 0;
    for (let f = 0; f < wrong.numFrames; f += 4) {
      const n = Math.min(4, wrong.numFrames - f);
      const u = tracker.ingest(
        good.numFrames + f,
        wrongTrack.subarray(f * TRACK_PHONE_COUNT, (f + n) * TRACK_PHONE_COUNT),
        n,
        good.numFrames + f + n,
        sp.subarray(f, f + n)
      );
      if (u.activeFill > maxFill) maxFill = u.activeFill;
      finalFill = u.activeFill;
      finalCompleted = u.completed;
    }

    expect(finalCompleted).toBe(4);
    expect(maxFill).toBeLessThan(0.90);
    expect(finalFill).toBe(0);
  });
});

describe('Root Cause 6: CAM++ SpeakerVerifier Borderline Single-Dip Hysteresis', () => {
  it('holds protective gain >= 0.75 on a single borderline dip after confident verification, crushes 2 consecutive dips, and immediately crushes hard imposters', async () => {
    const embTarget = new Float32Array(192);
    embTarget[0] = 1.0;

    // Cosine = 0.23 with embTarget (borderline solo-chanting CMN dip observed at t=38.36s)
    const embDip = new Float32Array(192);
    embDip[0] = 0.23;
    embDip[1] = Math.sqrt(1 - 0.23 * 0.23);

    // Cosine = 0.58 with embTarget (confident target speaker)
    const embConfident = new Float32Array(192);
    embConfident[0] = 0.58;
    embConfident[1] = Math.sqrt(1 - 0.58 * 0.58);

    // Cosine = 0.10 with embTarget (unmistakable different speaker <= HARD_IMPOSTER_COS = 0.15)
    const embImposter = new Float32Array(192);
    embImposter[0] = 0.10;
    embImposter[2] = Math.sqrt(1 - 0.10 * 0.10);

    let activeEmb = embTarget;
    const sv = new SpeakerVerifier(async () => activeEmb.slice());

    // 1. Enroll target speaker (1.2 s = 60 frames)
    sv.pushPcm(new Float32Array(Math.round(1.2 * CAMPPLUS_SAMPLE_RATE)).fill(0.05));
    expect(await sv.enrollFromFrameRange(0, 60)).toBe(true);

    // 2. Confident verification hop at frame 85 (cos = 0.58 -> gain = 1.0)
    activeEmb = embConfident;
    sv.pushPcm(new Float32Array(Math.round(0.6 * CAMPPLUS_SAMPLE_RATE)).fill(0.05));
    const c1 = await sv.verifyUpToFrame(85);
    expect(c1).toBeCloseTo(0.58, 2);
    expect(sv.latestGain).toBeCloseTo(1.0, 4);

    // 3. Single borderline dip hop at frame 110 (cos = 0.23) -> protective gain >= 0.75!
    activeEmb = embDip;
    sv.pushPcm(new Float32Array(Math.round(0.6 * CAMPPLUS_SAMPLE_RATE)).fill(0.05));
    const c2 = await sv.verifyUpToFrame(110);
    expect(c2).toBeCloseTo(0.23, 2);
    expect(sv.latestGain).toBeGreaterThanOrEqual(0.75);

    // 4. Sustained 2nd consecutive borderline dip at frame 135 (cos = 0.23) -> crushed!
    sv.pushPcm(new Float32Array(Math.round(0.6 * CAMPPLUS_SAMPLE_RATE)).fill(0.05));
    await sv.verifyUpToFrame(135);
    expect(sv.latestGain).toBeLessThanOrEqual(0.15);

    // 5. Recovery to confident target at frame 160 resets consecutiveLowCount
    activeEmb = embConfident;
    sv.pushPcm(new Float32Array(Math.round(0.6 * CAMPPLUS_SAMPLE_RATE)).fill(0.05));
    await sv.verifyUpToFrame(160);
    expect(sv.latestGain).toBeCloseTo(1.0, 4);

    // 6. Hard imposter (cos = 0.10 <= 0.15) is crushed IMMEDIATELY on the very first hop!
    activeEmb = embImposter;
    sv.pushPcm(new Float32Array(Math.round(0.6 * CAMPPLUS_SAMPLE_RATE)).fill(0.05));
    const cHard = await sv.verifyUpToFrame(185);
    expect(cHard).toBeCloseTo(0.10, 2);
    expect(sv.latestGain).toBeLessThanOrEqual(0.10);
  });
});

describe('Root Cause 7: Reduplicated Lines, Mandarin Velar-Palatalization Gaps & Pause-Tail SV Guard', () => {
  const LINE_KIRI: LexiconSyllableInput[] = [
    syl('ki', '基', '枳'),
    syl('ri', '里', '哩'),
    syl('ki', '基', '枳'),
    syl('ri', '里', '哩'),
  ];

  it('completes reduplicated ki ri ki ri (基 里 基 里) with unpalatalized velar [k] in both modern and auto modes without over-accepting on true palatals/sibilants', () => {
    const utterances: Array<{ name: string; tokens: Array<string | null> }> = [
      { name: 'kilikile', tokens: ['k', 'i', null, 'l', 'i', null, 'k', 'i', null, 'l', 'e'] },
      { name: 'kelekele', tokens: ['k', 'e', null, 'l', 'e', null, 'k', 'e', null, 'l', 'e'] },
      { name: 'keileikele', tokens: ['k', 'e', 'ɪ', null, 'l', 'e', 'ɪ', null, 'k', 'e', null, 'l', 'e'] },
    ];
    for (const standard of ['modern', 'auto'] as const) {
      for (const practiceMode of ['flow', 'coach'] as const) {
        for (const u of utterances) {
          const completedLines: number[] = [];
          let lineScore = 0;
          const session = new PhoneticChantSession(
            [LINE_KIRI],
            getMandarinPinyinsForChar,
            {
              onLineCompleted: (e) => completedLines.push(e.lineIdx),
              onLineScored: (e) => {
                lineScore = e.score.overall;
              },
            },
            {
              standard,
              practiceMode,
              visibleSources: { iast: true, phonetic: true, classical: false },
            }
          );
          const res = feedSession(session, u.tokens, 0, { tail: 20 });
          session.finish();
          expect(res.completed, `${standard}/${practiceMode}/${u.name}`).toBe(4);
          expect(completedLines, `${standard}/${practiceMode}/${u.name}`).toEqual([0]);
          if (u.name === 'kilikile') {
            expect(lineScore, `${standard}/${practiceMode} score on kilikile`).toBeGreaterThanOrEqual(75);
          }
        }
      }
    }

    // Also cover khi/奇, gi/吉, hi/希, hīḥ/希₍希₎, ṅa/昂 in modern mode
    const gapTargets: Array<{ target: LexiconSyllableInput; spoken: string[]; expectAccepted: boolean }> = [
      { target: syl('khi', '奇', '企'), spoken: ['k', 'ʰ', 'i'], expectAccepted: true },
      { target: syl('gi', '吉', '祇'), spoken: ['g', 'i'], expectAccepted: true },
      { target: syl('hi', '希', '醯'), spoken: ['h', 'i'], expectAccepted: true },
      { target: syl('hīḥ', '希₍希₎', '醯'), spoken: ['h', 'i', 'h'], expectAccepted: true },
      { target: syl('ṅa', '昂', '仰'), spoken: ['ŋ', 'a'], expectAccepted: true },
      // Strict IAST-conditioned negative guards: never loosen true palatal `ji` or sibilant `si`
      { target: syl('ji', '吉', '爾'), spoken: ['k', 'i'], expectAccepted: false },
      { target: syl('si', '悉', '悉'), spoken: ['h', 'i'], expectAccepted: false },
    ];
    for (const c of gapTargets) {
      const session = new PhoneticChantSession(
        [[c.target, syl('ra', '啦', '囉')]],
        getMandarinPinyinsForChar,
        {},
        { standard: 'modern', visibleSources: { iast: false, phonetic: true, classical: false } }
      );
      const res = feedSession(session, c.spoken, 0, { tail: 20 });
      expect(res.completed >= 1, `modern gap check ${c.target.iastRaw} (${c.target.modernRaw})`).toBe(c.expectAccepted);
    }
  });

  it('suppresses dynamic line-restart competition at reduplicated boundaries (ki ri | ki ri, oṃ | oṃ) even across a mid-line pause', () => {
    const completedLines: number[] = [];
    const session = new PhoneticChantSession(
      [LINE_KIRI, [syl('oṃ', '唵', '唵'), syl('oṃ', '唵', '唵')]],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completedLines.push(e.lineIdx) },
      { standard: 'auto', visibleSources: { iast: true, phonetic: true, classical: false } }
    );

    // Chant first half `ki ri`, pause 400 ms, then chant second half `ki ri`
    const r1 = feedSession(session, ['k', 'i', null, 'l', 'i'], 0, { tail: 20 });
    expect(r1.completed).toBe(2);
    const r2 = feedSession(session, ['k', 'i', null, 'l', 'i'], r1.endFrame, { tail: 20 });
    expect(r2.completed).toBe(4);

    // Chant 1-syllable immediate reduplication `oṃ | oṃ` with a pause between halves
    const r3 = feedSession(session, ['o', 'm'], r2.endFrame, { dur: 3, tail: 20 });
    expect(r3.completed).toBe(5);
    const r4 = feedSession(session, ['o', 'm'], r3.endFrame, { dur: 3, tail: 20 });
    session.finish();
    expect(r4.completed).toBe(6);
    expect(completedLines).toEqual([0, 1]);
  });

  it('fails open in SpeakerVerifier on <680 ms active fragments and silent recent 240 ms pause tails while still rejecting continuous imposters', async () => {
    const embTarget = new Float32Array(192);
    embTarget[0] = 1.0;
    const embImposter = new Float32Array(192);
    embImposter[1] = 1.0; // cos = 0.0

    let runnerCalls = 0;
    let activeEmb = embTarget;
    const sv = new SpeakerVerifier(async () => {
      runnerCalls += 1;
      return activeEmb.slice();
    });

    // 1. Enroll target speaker on 1.2 s of active speech (frames 0..60)
    sv.pushPcm(new Float32Array(Math.round(1.2 * CAMPPLUS_SAMPLE_RATE)).fill(0.05));
    expect(await sv.enrollFromFrameRange(0, 60)).toBe(true);
    runnerCalls = 0;

    // 2. Push 0.9 s silence + 0.50 s active speech fragment (< 0.68 s active floor) -> fail-open without running CAM++
    activeEmb = embImposter;
    sv.pushPcm(new Float32Array(Math.round(0.9 * CAMPPLUS_SAMPLE_RATE)).fill(0));
    sv.pushPcm(new Float32Array(Math.round(0.50 * CAMPPLUS_SAMPLE_RATE)).fill(0.05));
    const cShort = await sv.verifyUpToFrame(130);
    expect(cShort).toBeNull();
    expect(runnerCalls).toBe(0);
    expect(sv.latestGain).toBeCloseTo(1.0, 4);

    // 3. Push 0.56 s more continuous imposter speech (hop >= 25 frames, total 1.06 s active including recent 240 ms) -> crushed!
    sv.pushPcm(new Float32Array(Math.round(0.56 * CAMPPLUS_SAMPLE_RATE)).fill(0.05));
    const cImp = await sv.verifyUpToFrame(158);
    expect(cImp).toBeCloseTo(0.0, 2);
    expect(runnerCalls).toBe(1);
    expect(sv.latestGain).toBeLessThanOrEqual(0.10);

    // 4. Push 0.56 s pause (hop >= 25 frames, recent 240 ms is silent) -> fails open immediately so stale rejectGain never bleeds into the next retry!
    sv.pushPcm(new Float32Array(Math.round(0.56 * CAMPPLUS_SAMPLE_RATE)).fill(0));
    const cPause = await sv.verifyUpToFrame(186);
    expect(cPause).toBeNull();
    expect(runnerCalls).toBe(1); // did not invoke runner on silent pause tail
    expect(sv.latestGain).toBeCloseTo(1.0, 4);
  });
});

describe('Root Cause 8: Real-Recording Programmatic Recognition Fixes (subscript glides, dark-l trūṃ, soft-nasal extraSpeech, line-final ka)', () => {
  it('preserves distinct TrackPhones (I+J_GLIDE, U+W) in subscript+core syllables and scores ṇyā cleanly', () => {
    const nya = compileSyllablePronunciation(syl('ṇyā', '₍尼₎呀', '涅'), getMandarinPinyinsForChar);
    const nyaPhPaths = (nya.variantsBySource?.phonetic ?? []).map((v) => v.phones.map((p) => p.track));
    // Must preserve uncoalesced [N, I, J_GLIDE, A], fast coalesced [N, I, A], AND weak subscript nasal murmur [M, I, J_GLIDE, A]
    expect(nyaPhPaths).toContainEqual([TrackPhone.N, TrackPhone.I, TrackPhone.J_GLIDE, TrackPhone.A]);
    expect(nyaPhPaths).toContainEqual([TrackPhone.N, TrackPhone.I, TrackPhone.A]);
    expect(nyaPhPaths).toContainEqual([TrackPhone.M, TrackPhone.I, TrackPhone.J_GLIDE, TrackPhone.A]);

    const tya = compileSyllablePronunciation(syl('tyaṅ', '₍蒂₎央', '丁'), getMandarinPinyinsForChar);
    const tyaPaths = (tya.variantsBySource?.phonetic ?? []).map((v) => v.phones.map((p) => p.track));
    expect(tyaPaths).toContainEqual([TrackPhone.T, TrackPhone.I, TrackPhone.J_GLIDE, TrackPhone.A, TrackPhone.NG]);

    const sva = compileSyllablePronunciation(syl('sva', '₍苏₎瓦', '娑'), getMandarinPinyinsForChar);
    const svaPaths = (sva.variantsBySource?.phonetic ?? []).map((v) => v.phones.map((p) => p.track));
    expect(svaPaths).toContainEqual([TrackPhone.S, TrackPhone.U, TrackPhone.W, TrackPhone.A]);

    // End-to-end session on `ru dhi rā hā ri ṇyā`: clean `n i <blk> j a` completes on 1st try AND scores good!
    const line224: LexiconSyllableInput[] = [
      syl('ru', '鲁', '嚧'),
      syl('dhi', '蒂', '地'),
      syl('rā', '啦', '囉'),
      syl('hā', '哈', '訶'),
      syl('ri', '哩', '唎'),
      syl('ṇyā', '₍尼₎呀', '涅'),
    ];
    let nyaScore = 0;
    const completed: number[] = [];
    const session = new PhoneticChantSession(
      [line224],
      getMandarinPinyinsForChar,
      {
        onLineCompleted: (e) => completed.push(e.lineIdx),
        onLineScored: (e) => {
          nyaScore = e.score.syllables[5]?.score ?? 0;
        },
      },
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
    );
    const res = feedSession(
      session,
      ['l', 'u', null, 't', 'i', null, 'l', 'a', null, 'x', 'a', null, 'l', 'i', null, 'n', 'i', 'j', 'a'],
      0,
      { tail: 20 }
    );
    session.finish();
    expect(res.completed).toBe(6);
    expect(completed).toEqual([0]);
    expect(nyaScore).toBeGreaterThanOrEqual(80);

    // Soft subscript nasal-murmur `m i j a` also completes cleanly on 4-phone ₍尼₎呀
    const completed2: number[] = [];
    const session2 = new PhoneticChantSession(
      [line224],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completed2.push(e.lineIdx) },
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
    );
    const res2 = feedSession(
      session2,
      ['l', 'u', null, 't', 'i', null, 'l', 'a', null, 'x', 'a', null, 'l', 'i', null, 'm', 'i', 'j', 'a'],
      0,
      { tail: 20 }
    );
    session2.finish();
    expect(res2.completed).toBe(6);
    expect(completed2).toEqual([0]);
  });

  it('recognizes fast dark-liquid coarticulated trūṃ ([t o ʊ m]) while rejecting hūṃ and oṃ', () => {
    const trum = compileSyllablePronunciation(syl('trūṃ', '₍特₎隆', '南'), getMandarinPinyinsForChar);
    const trumTracks = collectTrackVariants(trum, 24);
    const toum = trumTracks.find(
      (v) =>
        v.classes.length === 4 &&
        v.classes[0] === TrackPhone.T &&
        v.classes[1] === TrackPhone.O &&
        v.classes[2] === TrackPhone.U &&
        v.classes[3] === TrackPhone.M
    );
    expect(toum).toBeDefined();
    expect((toum!.sourceMask & 2) !== 0).toBe(true); // merged into phonetic source (zero styleBias)

    // Positive: fast connected `[t, o, ʊ, m]` completes standalone `trūṃ`
    const donePos: number[] = [];
    const sPos = new PhoneticChantSession(
      [[syl('trūṃ', '₍特₎隆', '南')]],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => donePos.push(e.lineIdx) },
      { standard: 'modern', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
    );
    const rPos = feedSession(sPos, ['t', 'o', 'ʊ', 'm'], 0, { tail: 20 });
    sPos.finish();
    expect(rPos.completed).toBe(1);
    expect(donePos).toEqual([0]);

    // Negative: `hūṃ` (`[x, u, m]`) and `oṃ` (`[o, m]`) must NEVER trigger standalone `trūṃ`
    for (const bad of [['x', 'u', 'm'], ['o', 'm']]) {
      const sNeg = new PhoneticChantSession(
        [[syl('trūṃ', '₍特₎隆', '南')]],
        getMandarinPinyinsForChar,
        {},
        { standard: 'modern', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
      );
      const rNeg = feedSession(sNeg, bad, 0, { tail: 20 });
      sNeg.finish();
      expect(rNeg.completed).toBe(0);
    }
  });

  it('does not double-penalize extraSpeech on soft nasal confusion (m:0.22/n:0.74 on māṃ ma ma)', () => {
    const line186: LexiconSyllableInput[] = [
      syl('māṃ', '芒', '盲'),
      syl('ma', '玛', '摩'),
      syl('ma', '玛', '摩'),
    ];
    const done: number[] = [];
    const session = new PhoneticChantSession(
      [line186],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => done.push(e.lineIdx) },
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
    );
    const makeRow = (probs: Record<string, number>) => {
      const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-11);
      let used = 0;
      for (const [k, p] of Object.entries(probs)) {
        const idx = k === '<blk>' ? 0 : tokenId(k);
        r[idx] = Math.log(p);
        used += p;
      }
      if (!('<blk>' in probs)) r[0] = Math.log(Math.max(0.01, 1 - used));
      return r;
    };
    const blank = () => makeRow({ '<blk>': 0.98 });
    const rows: Float32Array[] = [
      blank(), blank(), blank(),
      // māṃ with soft nasal onset m:0.22 / n:0.74 -> a:0.88 -> m:0.85
      makeRow({ n: 0.74, m: 0.22 }), makeRow({ n: 0.72, m: 0.24 }), blank(),
      makeRow({ a: 0.88 }), makeRow({ a: 0.88 }), blank(),
      makeRow({ m: 0.85 }), makeRow({ m: 0.85 }), blank(), blank(),
      // ma with soft nasal onset m:0.26 / n:0.62 -> a:0.88
      makeRow({ n: 0.62, m: 0.26 }), makeRow({ n: 0.62, m: 0.26 }), blank(),
      makeRow({ a: 0.88 }), makeRow({ a: 0.88 }), blank(), blank(),
      // ma clean m:0.88 -> a:0.88
      makeRow({ m: 0.88 }), makeRow({ m: 0.88 }), blank(),
      makeRow({ a: 0.88 }), makeRow({ a: 0.88 }),
      ...Array.from({ length: 18 }, blank),
    ];
    const data = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
    rows.forEach((r, i) => data.set(r, i * ZIPA_VOCAB_SIZE));
    const sp = new Float32Array(rows.length).fill(0.95);
    session.ingest({
      startFrame: 0,
      numFrames: rows.length,
      tokenLogProbs: data,
      commitBefore: rows.length,
      inferenceMs: 1,
      audioEndFrame: rows.length,
      speechProbs: sp,
    });
    session.finish();
    expect(session.getDiagnostics().confirmedGlobal).toBe(3);
    expect(done).toEqual([0]);
  });

  it('keeps standalone ta-on-ka and ka-on-ta strictly rejected while allowing line-final ka recovery on 6-syl L122', () => {
    // 1. Standalone `ta` on `ka` MUST still be rejected (penalty 2.20 > Gate 2 maxSinglePhoneLoss 1.90)
    const sNeg = new PhoneticChantSession(
      [[syl('ka', '嘎', '迦'), syl('na', '拿', '那')]],
      getMandarinPinyinsForChar,
      {},
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
    );
    const rNeg = feedSession(sNeg, ['t', 'a'], 0, { tail: 24 });
    sNeg.finish();
    expect(rNeg.completed).toBe(0);

    // 2. Line-final `ka` on 6-syllable `sa va jra ka na ka` after 5 clean syllables + crisp vowel `a` + silence completes!
    const line122: LexiconSyllableInput[] = [
      syl('sa', '萨', '薩'),
      syl('va', '瓦', '嚩'),
      syl('jra', '吉啦', '折囉'),
      syl('ka', '嘎', '迦'),
      syl('na', '拿', '那'),
      syl('ka', '嘎', '迦'),
    ];
    const done: number[] = [];
    const sPos = new PhoneticChantSession(
      [line122],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => done.push(e.lineIdx) },
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
    );
    const rPos = feedSession(
      sPos,
      ['s', 'a', null, 'w', 'a', null, 't', 'ɕ', 'i', 'l', 'a', null, 'k', 'a', null, 'n', 'a', null, 't', 'a'],
      0,
      { tail: 20 }
    );
    sPos.finish();
    expect(rPos.completed).toBe(6);
    expect(done).toEqual([0]);
  });
});

describe('Root Cause 9: Mid-Line Isolated Retry Settlement, Zero-Accept Stall Reanchor & Modern Short-a Schwa', () => {
  const LINE_KANAKAMUNAYE: LexiconSyllableInput[] = [
    syl('na', '拿', '那'),
    syl('maḥ', '玛₍赫₎', '謨'),
    syl('ka', '嘎', '迦'),
    syl('na', '拿', '那'),
    syl('ka', '嘎', '迦'),
    syl('mu', '穆', '牟'),
    syl('na', '拿', '尼'),
    syl('ye', '耶', '曳'),
  ];

  const LINE_TATHAGATAYA: LexiconSyllableInput[] = [
    syl('ta', '达', '多'),
    syl('thā', '他', '他'),
    syl('ga', '嘎', '伽'),
    syl('tā', '达', '多'),
    syl('ya', '亚', '耶'),
  ];

  it('settles a strictly Gate-2-verified isolated mid-line retry (`mu`) after a clean pause while rejecting wrong `me`/`tɤ`', () => {
    const makeRow = (hot: Record<string, number>, blankProb = 0.02) => {
      const r = new Float32Array(ZIPA_VOCAB_SIZE);
      let used = blankProb;
      for (const p of Object.values(hot)) used += p;
      const rest = Math.max(1e-6, 1 - used) / (ZIPA_VOCAB_SIZE - 1 - Object.keys(hot).length);
      r.fill(Math.log(rest));
      r[0] = Math.log(blankProb);
      for (const [sym, p] of Object.entries(hot)) r[tokenId(sym)] = Math.log(p);
      return r;
    };
    const makeBlank = () => makeRow({}, 0.98);

    const runRetryAtMu = (speechRows: Float32Array[]) => {
      const session = new PhoneticChantSession(
        [LINE_KANAKAMUNAYE],
        getMandarinPinyinsForChar,
        {},
        { standard: 'modern', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
      );
      session.jumpToSyllable(5, 0); // cursor sits directly on `mu` (index 5 of 8)
      const rows: Float32Array[] = [];
      const sp: number[] = [];
      for (let i = 0; i < 4; i++) {
        rows.push(makeBlank());
        sp.push(0.05);
      }
      for (const r of speechRows) {
        rows.push(r);
        sp.push(0.95);
      }
      for (let i = 0; i < 16; i++) {
        rows.push(makeBlank());
        sp.push(0.05);
      }
      const data = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
      rows.forEach((r, i) => data.set(r, i * ZIPA_VOCAB_SIZE));
      const spArr = Float32Array.from(sp);
      for (let f = 0; f < rows.length; f += 4) {
        const n = Math.min(4, rows.length - f);
        session.ingest({
          startFrame: f,
          numFrames: n,
          tokenLogProbs: data.subarray(f * ZIPA_VOCAB_SIZE, (f + n) * ZIPA_VOCAB_SIZE),
          commitBefore: f + n,
          inferenceMs: 2,
          audioEndFrame: f + n,
          speechProbs: spArr.subarray(f, f + n),
        });
      }
      const completed = session.getDiagnostics().confirmedGlobal;
      session.finish();
      return completed;
    };

    // 1. Crisp isolated `mu` with weak blank competition (e.g. blank still holding 0.40 on phone frames ->
    //    Viterbi margin sits below 1.05 nats, yet Gate 2 accepts `mu` with high segmental fidelity):
    //    must settle cleanly from 5 -> 6 after the 160 ms silence pause.
    const crispMuRows = [
      makeRow({ m: 0.56 }, 0.40),
      makeRow({ m: 0.58 }, 0.38),
      makeRow({ u: 0.54 }, 0.42),
      makeRow({ u: 0.56 }, 0.40),
    ];
    expect(runRetryAtMu(crispMuRows)).toBe(6);

    // 2. Wrong front vowel `me` on `mu` (`穆`) MUST stay strictly rejected at 5
    const wrongMeRows = [
      makeRow({ m: 0.85 }, 0.10),
      makeRow({ m: 0.85 }, 0.10),
      makeRow({ e: 0.88 }, 0.08),
      makeRow({ e: 0.88 }, 0.08),
    ];
    expect(runRetryAtMu(wrongMeRows)).toBe(5);

    // 3. Wrong consonant + vowel `tɤ` on `mu` MUST stay strictly rejected at 5
    const wrongTeRows = [
      makeRow({ t: 0.85 }, 0.10),
      makeRow({ t: 0.85 }, 0.10),
      makeRow({ ɤ: 0.88 }, 0.08),
      makeRow({ ɤ: 0.88 }, 0.08),
    ];
    expect(runRetryAtMu(wrongTeRows)).toBe(5);
  });

  it('reanchors a stalled unconfirmed ahead-path even when lastAcceptedFrame < 0 (immediately after jumpToSyllable)', () => {
    const session = new PhoneticChantSession(
      [LINE_KANAKAMUNAYE],
      getMandarinPinyinsForChar,
      {},
      { standard: 'modern', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
    );
    // Jump directly to `mu` (index 5) -> lastAcceptedFrame is -1 (zero accepted syllables since jump)
    session.jumpToSyllable(5, 0);

    const makeBlank = () => {
      const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-11);
      r[0] = -0.02;
      return r;
    };
    const makeHot = (sym: string, p = 0.90) => {
      const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(Math.log((1 - p - 0.03) / (ZIPA_VOCAB_SIZE - 2)));
      r[0] = Math.log(0.03);
      r[tokenId(sym)] = Math.log(p);
      return r;
    };
    const makeWeakMix = (sym1: string, p1: number, sym2: string, p2: number) => {
      const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(Math.log((1 - p1 - p2 - 0.02) / (ZIPA_VOCAB_SIZE - 3)));
      r[0] = Math.log(0.02);
      r[tokenId(sym1)] = Math.log(p1);
      r[tokenId(sym2)] = Math.log(p2);
      return r;
    };

    const feedFrames = (rows: Float32Array[], speechFlags: number[], startFrame: number) => {
      const data = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
      rows.forEach((r, i) => data.set(r, i * ZIPA_VOCAB_SIZE));
      const sp = Float32Array.from(speechFlags);
      for (let f = 0; f < rows.length; f += 6) {
        const n = Math.min(6, rows.length - f);
        session.ingest({
          startFrame: startFrame + f,
          numFrames: n,
          tokenLogProbs: data.subarray(f * ZIPA_VOCAB_SIZE, (f + n) * ZIPA_VOCAB_SIZE),
          commitBefore: startFrame + f + n,
          inferenceMs: 2,
          audioEndFrame: startFrame + f + n,
          speechProbs: sp.subarray(f, f + n),
        });
      }
      return startFrame + rows.length;
    };

    // 1. User utters a corrupted/mispronounced `m` + very weak `u`/strong `i` on `mu` ->
    //    Viterbi advances its unconfirmed ahead-path (`bestGlobal = 6`), while Gate 2 strictly rejects it
    //    (u loss = log(0.05) - log(0.91) = -2.90 < -1.90 -> `confirmedGlobal` remains 5, `lastAcceptedFrame` = -1).
    const badRows = [
      makeBlank(), makeBlank(),
      makeHot('m', 0.90), makeHot('m', 0.90), makeHot('m', 0.90), makeHot('m', 0.90), makeHot('m', 0.90),
      makeWeakMix('i', 0.91, 'u', 0.05),
      makeBlank(), makeBlank(),
    ];
    let frame = feedFrames(badRows, [0.05, 0.05, 0.95, 0.95, 0.95, 0.95, 0.95, 0.95, 0.04, 0.04], 0);
    expect(session.getDiagnostics().confirmedGlobal).toBe(5);
    expect(session.getDiagnostics().bestGlobal).toBe(6);

    // 2. 1.7 s (85 frames) of clean silence -> must trigger `reanchorUnconfirmedLattice` via `lastProgressFrame`
    //    even though `lastAcceptedFrame` is still -1, pulling `bestGlobal` cleanly back to 5!
    const silRows = Array.from({ length: 85 }, () => makeBlank());
    const silSp = Array.from({ length: 85 }, () => 0.04);
    frame = feedFrames(silRows, silSp, frame);
    expect(session.getDiagnostics().confirmedGlobal).toBe(5);
    expect(session.getDiagnostics().bestGlobal).toBe(5);

    // 3. User now speaks clean isolated `mu` -> must advance cleanly from 5 -> 6 instead of being swallowed as garbage!
    const goodMuRows = [
      makeHot('m', 0.88), makeHot('m', 0.88),
      makeHot('u', 0.90), makeHot('u', 0.90),
      ...Array.from({ length: 14 }, () => makeBlank()),
    ];
    const goodMuSp = [0.95, 0.95, 0.95, 0.95, ...Array.from({ length: 14 }, () => 0.04)];
    feedFrames(goodMuRows, goodMuSp, frame);
    expect(session.getDiagnostics().confirmedGlobal).toBe(6);
    session.finish();
  });

  it('accepts unstressed short-a schwa ([tɤ/kɤ]) in modern 拼读 scoring of tathāgatāya without loosening long ā or front i', () => {
    const compiled = LINE_TATHAGATAYA.map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));

    // Short-a syllables (`ta`, `ga`, `ya`) get low-cost SCHWA variant (0.16) in `phonetic`; long-ā (`thā`, `tā`) do NOT!
    const hasLowCostSchwa = (idx: number) =>
      compiled[idx].variantsBySource!.phonetic.some(
        (v) => v.cost <= 0.35 && v.phones[v.phones.length - 1]?.track === TrackPhone.SCHWA
      );
    expect(hasLowCostSchwa(0)).toBe(true);  // ta (short a)
    expect(hasLowCostSchwa(1)).toBe(false); // thā (long ā)
    expect(hasLowCostSchwa(2)).toBe(true);  // ga (short a)
    expect(hasLowCostSchwa(3)).toBe(false); // tā (long ā)
    expect(hasLowCostSchwa(4)).toBe(true);  // ya (short a)

    // Front vowel `ti` also must NOT receive SCHWA variant
    const tiPron = compileSyllablePronunciation(syl('ti', '帝', '底'), getMandarinPinyinsForChar);
    expect(
      tiPron.variantsBySource!.phonetic.some((v) => v.phones[v.phones.length - 1]?.track === TrackPhone.SCHWA)
    ).toBe(false);

    // Score `tathāgatāya` spoken in natural `modern` style with reduced `tɤ` and `kɤ` on short-a `ta`/`ga`
    const { data, numFrames } = synthTokens(
      ['t', 'ɤ', null, 't', 'a', null, 'k', 'ɤ', null, 't', 'a', null, 'j', 'a'],
      { dur: 3, gap: 2, lead: 2, tail: 6, hotProb: 0.90 }
    );
    const res = scoreLinePronunciation({
      syllables: compiled,
      tokenLogProbs: data,
      numFrames,
      standard: 'modern',
    });
    expect(res.overall).toBeGreaterThanOrEqual(80);
    expect(res.syllables[0].status).toBe('good'); // ta -> [tɤ]
    expect(res.syllables[2].status).toBe('good'); // ga -> [kɤ]
    expect(res.syllables[0].issues).toEqual([]);
    expect(res.syllables[2].issues).toEqual([]);

    // Conversely, speaking `ɤ` on long-ā `thā` + `tā` MUST NOT score as unpenalized `good` on `tā` when wrong vowel is forced
    const tiWrong = synthTokens(['t', 'ɤ'], { dur: 3, gap: 2, lead: 2, tail: 6, hotProb: 0.92 });
    const tiScore = scoreLinePronunciation({
      syllables: [tiPron],
      tokenLogProbs: tiWrong.data,
      numFrames: tiWrong.numFrames,
      standard: 'modern',
    });
    expect(tiScore.syllables[0].status).not.toBe('good');
  });
});

describe('Root Cause 10: Labialized [hu] Onset, Period-2 A-B-A-B Repeat-Chain Guard & Absent Style Source Guard', () => {
  it('adds labialized bilabial fricative [F] onset strictly for h+u/ū (never ha/he/hi/ho or bare u)', () => {
    const huPron = compileSyllablePronunciation(syl('hu', '呼', '護'), getMandarinPinyinsForChar);
    const haPron = compileSyllablePronunciation(syl('ha', '哈', '賀'), getMandarinPinyinsForChar);
    const hePron = compileSyllablePronunciation(syl('he', '嘿', '係'), getMandarinPinyinsForChar);
    const uPron = compileSyllablePronunciation(syl('u', '乌', '烏'), getMandarinPinyinsForChar);

    const hasFOnset = (p: ReturnType<typeof compileSyllablePronunciation>, src: 'iast' | 'phonetic') =>
      (p.variantsBySource?.[src] ?? []).some((v) => v.phones[0]?.track === TrackPhone.F);

    expect(hasFOnset(huPron, 'iast')).toBe(true);
    expect(hasFOnset(huPron, 'phonetic')).toBe(true);
    expect(hasFOnset(haPron, 'iast')).toBe(false);
    expect(hasFOnset(haPron, 'phonetic')).toBe(false);
    expect(hasFOnset(hePron, 'iast')).toBe(false);
    expect(hasFOnset(hePron, 'phonetic')).toBe(false);
    expect(hasFOnset(uPron, 'iast')).toBe(false);
    expect(hasFOnset(uPron, 'phonetic')).toBe(false);
  });

  it('omits ALL self-repeat chains on period-2 A-B-A-B lines (`mu hu mu hu`) so 1st pass completes 4/4 without stealing `A2 B2`', () => {
    const lineMuHu: LexiconSyllableInput[] = [
      syl('mu', '穆', '母'),
      syl('hu', '呼', '護'),
      syl('mu', '穆', '母'),
      syl('hu', '呼', '護'),
    ];
    const decSyls: DecoderSyllable[] = lineMuHu.map((s) => {
      const p = compileSyllablePronunciation(s, getMandarinPinyinsForChar);
      return {
        variants: collectTrackVariants(p),
      };
    });
    const g = buildRecitationGraph(decSyls, {
      numClasses: TRACK_PHONE_COUNT,
      enableRepeatArcs: true,
      lineStarts: [0],
    });
    // Junctions k=1 (after mu1) and k=2 (after hu1) both belong to period-2 `mu hu | mu hu`
    // and must contain ZERO repeat states (including secondary cost > 1.0 variants).
    let repeatAtJ1 = 0;
    let repeatAtJ2 = 0;
    for (let s = 0; s < g.numStates; s++) {
      if (g.isRepeat[s] === 1) {
        if (g.syl[s] === 1) repeatAtJ1++;
        if (g.syl[s] === 2) repeatAtJ2++;
      }
    }
    expect(repeatAtJ1).toBe(0);
    expect(repeatAtJ2).toBe(0);

    // End-to-end 1st-pass completion of `mu hu mu hu` even when `hu` surfaces as bilabial `[ɸ u]`
    const done: number[] = [];
    const sess = new PhoneticChantSession(
      [lineMuHu],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => done.push(e.lineIdx) },
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
    );
    const r = feedSession(sess, ['m', 'u', null, 'ɸ', 'u', null, 'm', 'u', null, 'h', 'u'], 0, {
      dur: 3,
      gap: 2,
      tail: 18,
    });
    sess.finish();
    expect(r.completed).toBe(4);
    expect(done).toEqual([0]);
  });

  it('prevents unobserved hidden `classical` source in OnlineReadingStyleDetector from drifting above observed `iast`/`phonetic`', () => {
    const det = new OnlineReadingStyleDetector({ iast: true, phonetic: true, classical: false });
    // Syllable with NO classicalChars (only iast + phonetic), where phonetic (`啦` = l a) beats iast (`ra` = ɾ a)
    const pronRaNoClassical = compileSyllablePronunciation(
      syl('ra', '啦', ''),
      getMandarinPinyinsForChar
    );
    const { data, numFrames } = synthTokens(['l', 'a'], { dur: 4, gap: 1, lead: 1, tail: 2, hotProb: 0.92 });
    let snap = det.getSnapshot();
    for (let i = 0; i < 6; i++) {
      snap = det.observeSyllable(pronRaNoClassical, data, 0, numFrames);
      expect(snap.source).not.toBe('classical');
      expect(snap.probs.classical).toBeLessThan(0.38);
    }
    expect(snap.source).toBe('phonetic');
    expect(snap.locked).toBe(true);
    expect(det.getStyleCostBias().phonetic).toBeCloseTo(0, 6);
  });
});

describe('Root Cause 11: Bare 1-Phone Vowel Guard, Secondary e->o Guard & Chatter Breaker Recovery', () => {
  const LINE_AKALAM: LexiconSyllableInput[] = [
    syl('a', '阿', '阿'),
    syl('ka', '嘎', '迦'),
    syl('laṃ', '朗', '浪'),
    syl('bṛ', '₍布₎日', '苾哩'),
    syl('tyu', '₍蒂₎尤', '底庾'),
  ];

  it('blocks secondary e->o phantom [K,O] on 嘎 while preserving primary e->o rounding on 德', () => {
    const kaPron = compileSyllablePronunciation(syl('ka', '嘎', '迦'), getMandarinPinyinsForChar);
    const kaPhPaths = (kaPron.variantsBySource?.phonetic ?? []).map((v) => v.phones.map((p) => p.track));
    expect(kaPhPaths).toContainEqual([TrackPhone.K, TrackPhone.A]);
    expect(kaPhPaths).not.toContainEqual([TrackPhone.K, TrackPhone.O]);

    const dePron = compileSyllablePronunciation(syl('de', '德', '第'), getMandarinPinyinsForChar);
    const dePhPaths = (dePron.variantsBySource?.phonetic ?? []).map((v) => v.phones.map((p) => p.track));
    expect(dePhPaths).toContainEqual([TrackPhone.T, TrackPhone.O]);
  });

  it('rejects Chinese 三 (s-a-n) and 不空 (p-u-k-ɔ) on a-ka-laṃ while advancing cleanly on real a-ka-laṃ', () => {
    // 1. Preceding unexplained onset consonant `s` in Chinese `三 [san]` must NOT trigger bare 1-phone `a`
    const sSan = new PhoneticChantSession(
      [LINE_AKALAM],
      getMandarinPinyinsForChar,
      {},
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
    );
    const rSan = feedSession(sSan, ['s', 'a', 'n'], 0, { dur: 2, gap: 0, tail: 20 });
    sSan.finish();
    expect(rSan.completed).toBe(0);

    // 2. Chinese `不空 [p u k ɔ]` must NOT trigger `阿 (o)` or `嘎 (ge->ko)`
    const sBuKong = new PhoneticChantSession(
      [LINE_AKALAM],
      getMandarinPinyinsForChar,
      {},
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
    );
    const rBuKong = feedSession(sBuKong, ['p', 'u', 'k', 'ɔ'], 0, { dur: 2, gap: 0, tail: 20 });
    sBuKong.finish();
    expect(rBuKong.completed).toBe(0);

    // 3. Clean `a ka laṃ` advances 1 -> 2 -> 3 immediately
    const sGood = new PhoneticChantSession(
      [LINE_AKALAM],
      getMandarinPinyinsForChar,
      {},
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
    );
    const rGood = feedSession(sGood, ['a', null, 'k', 'a', null, 'l', 'a', 'n'], 0, { dur: 2, gap: 1, tail: 20 });
    sGood.finish();
    expect(rGood.completed).toBe(3);
  });

  it('unlocks chatter breaker after a clean >= 600ms silence pause AND recovers in exactly 3 syllables when still active', () => {
    const makeRow = (tok: string | null) => {
      const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-11);
      if (!tok) {
        r[0] = -0.02;
      } else {
        r[0] = -5.0;
        r[tokenId(tok)] = -0.05;
      }
      return r;
    };
    const feedRows = (
      session: PhoneticChantSession,
      rows: Float32Array[],
      speechVal: number,
      startFrame: number
    ) => {
      const data = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
      rows.forEach((r, i) => data.set(r, i * ZIPA_VOCAB_SIZE));
      const sp = new Float32Array(rows.length).fill(speechVal);
      for (let f = 0; f < rows.length; f += 4) {
        const n = Math.min(4, rows.length - f);
        session.ingest({
          startFrame: startFrame + f,
          numFrames: n,
          tokenLogProbs: data.subarray(f * ZIPA_VOCAB_SIZE, (f + n) * ZIPA_VOCAB_SIZE),
          commitBefore: startFrame + f + n,
          inferenceMs: 2,
          audioEndFrame: startFrame + f + n,
          speechProbs: sp.subarray(f, f + n),
        });
      }
      return startFrame + rows.length;
    };
    const buildChatter = () => {
      const seq = ['p', 'u', 'k', 'ɔ', 't', 'ɕ', 'i', 'ʂ', 'ɨ', 'w', 'u', 'n', 'ɤ', 'ŋ'];
      const rows: Float32Array[] = [];
      for (let rep = 0; rep < 3; rep++) {
        for (const t of seq) {
          rows.push(makeRow(t), makeRow(t));
        }
      }
      return rows;
    };
    const buildAkalam = () => {
      const rows: Float32Array[] = [];
      const pushSyl = (toks: string[]) => {
        for (const t of toks) rows.push(makeRow(t), makeRow(t), makeRow(null));
        rows.push(makeRow(null), makeRow(null));
      };
      pushSyl(['a']);
      pushSyl(['k', 'a']);
      pushSyl(['l', 'a', 'n']);
      return rows;
    };

    // Case A: Heavy off-script chatter -> 800 ms (40 frames) clean silence pause -> breaker disarms cleanly
    const sPause = new PhoneticChantSession(
      [LINE_AKALAM],
      getMandarinPinyinsForChar,
      {},
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
    );
    let fA = feedRows(sPause, buildChatter(), 0.95, 0);
    expect(sPause.getDiagnostics().chatterBreakerActive).toBe(true);
    expect(sPause.getDiagnostics().confirmedGlobal).toBe(0);
    fA = feedRows(sPause, Array.from({ length: 40 }, () => makeRow(null)), 0.03, fA);
    expect(sPause.getDiagnostics().chatterBreakerActive).toBe(false);
    // Single `a` advances immediately once breaker has disarmed!
    fA = feedRows(sPause, [makeRow('a'), makeRow('a'), makeRow('a'), makeRow(null), makeRow(null)], 0.95, fA);
    feedRows(sPause, Array.from({ length: 12 }, () => makeRow(null)), 0.03, fA);
    expect(sPause.getDiagnostics().confirmedGlobal).toBe(1);
    sPause.finish();

    // Case B: Heavy off-script chatter -> 0 ms pause (breaker STILL active!) -> chanting ONLY 3 syllables
    // `a ka laṃ` unlocks cleanly without requiring a 4th syllable or charging chatter debt on the streak!
    const sNoPause = new PhoneticChantSession(
      [LINE_AKALAM],
      getMandarinPinyinsForChar,
      {},
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: true, phonetic: true, classical: false } }
    );
    let fB = feedRows(sNoPause, buildChatter(), 0.95, 0);
    expect(sNoPause.getDiagnostics().chatterBreakerActive).toBe(true);
    fB = feedRows(sNoPause, buildAkalam(), 0.95, fB);
    feedRows(sNoPause, Array.from({ length: 12 }, () => makeRow(null)), 0.03, fB);
    expect(sNoPause.getDiagnostics().confirmedGlobal).toBe(3);
    sNoPause.finish();
  });

  it('tracks ultra-fast Chinese sutra recitation (Avatamsaka Line 444 -> 445) without mid-sentence stalls, recovers 2-3 slurred syllables in flow mode, bridges spoken line-ends, and keeps pure Chinese prose unbiased', () => {
    const hanLine = (chars: string): LexiconSyllableInput[] =>
      Array.from(chars).map((ch) => ({
        iastRaw: '',
        modernCoreChars: [],
        modernSubChars: [],
        classicalChars: [ch],
      }));

    // Exact sentences from user bug report screenshot (《大方廣佛華嚴經》第 444 句 & 第 445 句)
    const LINE_444 = hanLine('如是等而為上首其數無量'); // 11 syllables
    const LINE_445 = hanLine('皆勤散滅我慢之心'); // 8 syllables

    const makeRow = (hot: string | null, hotProb = 0.88): Float32Array => {
      const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-11);
      if (!hot) {
        r[0] = -0.02;
        return r;
      }
      r.fill(Math.log((1 - hotProb) / (ZIPA_VOCAB_SIZE - 1)));
      r[0] = -4.5;
      r[tokenId(hot)] = Math.log(hotProb);
      return r;
    };

    const feedStream = (
      session: PhoneticChantSession,
      rows: Float32Array[],
      hopFrames = 6
    ) => {
      for (let start = 0; start < rows.length; start += hopFrames) {
        const end = Math.min(rows.length, start + hopFrames);
        const n = end - start;
        const data = new Float32Array(n * ZIPA_VOCAB_SIZE);
        const sp = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          data.set(rows[start + i], i * ZIPA_VOCAB_SIZE);
          sp[i] = rows[start + i][0] < -0.7 ? 0.95 : 0.03;
        }
        session.ingest({
          startFrame: start,
          numFrames: n,
          tokenLogProbs: data,
          commitBefore: Math.max(0, end - 6),
          inferenceMs: 25,
          audioEndFrame: end,
          speechProbs: sp,
        });
      }
    };

    // Fast 10-12 syl/s realizations with zero inter-syllable blanks, coarticulated palatals,
    // syllabic retroflex `而 -> ɻ`, fricative-only affricates, reduced nasal codas, and `數無` glide.
    const pushFastSyl = (rows: Float32Array[], phones: string[], dur = 1) => {
      for (const ph of phones) {
        for (let d = 0; d < dur; d++) rows.push(makeRow(ph));
      }
    };

    const buildFastLine444 = (): Float32Array[] => {
      const rows: Float32Array[] = [makeRow(null), makeRow(null)];
      pushFastSyl(rows, ['ʐ', 'u'], 1); // 如
      pushFastSyl(rows, ['ʂ', 'ɨ'], 1); // 是
      pushFastSyl(rows, ['t', 'ə'], 1); // 等 (fast nasal drop)
      pushFastSyl(rows, ['ɻ'], 2); // 而 (syllabic retroflex)
      pushFastSyl(rows, ['e', 'i'], 1); // 為 (fast glide reduction)
      pushFastSyl(rows, ['ʂ', 'a'], 1); // 上 (fast nasal drop)
      pushFastSyl(rows, ['ʂ', 'o'], 1); // 首
      pushFastSyl(rows, ['ɕ', 'i'], 1); // 其 (fricative-only palatal)
      pushFastSyl(rows, ['ʂ', 'u'], 1); // 數
      pushFastSyl(rows, ['w', 'u'], 1); // 無 (direct 0-blank glide transition after 數)
      pushFastSyl(rows, ['l', 'a'], 1); // 量 (fast palatal+nasal drop)
      return rows;
    };

    const buildFastLine445 = (): Float32Array[] => {
      const rows: Float32Array[] = [];
      pushFastSyl(rows, ['ɕ', 'e'], 1); // 皆 (fricative-only + palatal medial drop)
      pushFastSyl(rows, ['ɕ', 'i'], 1); // 勤 (fricative-only + nasal drop)
      pushFastSyl(rows, ['s', 'a'], 1); // 散 (nasal drop)
      pushFastSyl(rows, ['m', 'e'], 1); // 滅 (fast medial drop)
      pushFastSyl(rows, ['w', 'o'], 1); // 我
      pushFastSyl(rows, ['m', 'a'], 1); // 慢
      pushFastSyl(rows, ['ʂ', 'ɨ'], 1); // 之
      pushFastSyl(rows, ['ɕ', 'i'], 1); // 心
      return rows;
    };

    // Case 1: Ultra-fast Line 444 followed by stopping speech — must complete 11/11 cleanly!
    const completed1: string[] = [];
    const s1 = new PhoneticChantSession(
      [LINE_444, LINE_445],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completed1.push(e.lineTag) },
      {
        standard: 'auto',
        practiceMode: 'flow',
        visibleSources: { iast: true, phonetic: true, classical: false },
      },
      ['line444', 'line445']
    );
    const rows1 = [...buildFastLine444(), ...Array.from({ length: 14 }, () => makeRow(null))];
    feedStream(s1, rows1, 6);
    expect(completed1).toContain('line444');
    expect(s1.getDiagnostics().confirmedGlobal).toBe(11);
    s1.finish();

    // Case 2: Ultra-fast continuous flow Line 444 -> Line 445 with ZERO pause between sentences!
    const completed2: string[] = [];
    const s2 = new PhoneticChantSession(
      [LINE_444, LINE_445],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completed2.push(e.lineTag) },
      {
        standard: 'auto',
        practiceMode: 'flow',
        visibleSources: { iast: true, phonetic: true, classical: false },
      },
      ['line444', 'line445']
    );
    const rows2 = [
      ...buildFastLine444(),
      ...buildFastLine445(),
      ...Array.from({ length: 14 }, () => makeRow(null)),
    ];
    feedStream(s2, rows2, 6);
    expect(completed2).toContain('line444');
    expect(completed2).toContain('line445');
    expect(s2.getDiagnostics().confirmedGlobal).toBe(19);
    s2.finish();

    // Case 3: Mid-sentence fast slur recovery (3 slurred syllables `而為上` after `如是等`)
    //   - `flow` mode recovers cleanly once `首其數無量` follow (no permanent deadlock at `等`!).
    //   - `coach` mode stays strict (`maxBadGap = 1`) and refuses to skip 3 syllables.
    const buildSlurred3Line444 = (): Float32Array[] => {
      const rows: Float32Array[] = [makeRow(null), makeRow(null)];
      pushFastSyl(rows, ['ʐ', 'u'], 2); // 如
      pushFastSyl(rows, ['ʂ', 'ɨ'], 2); // 是
      pushFastSyl(rows, ['t', 'ə', 'ŋ'], 2); // 等
      // 3 fast slurred / mispronounced syllables in place of `而 為 上`
      pushFastSyl(rows, ['p', 'o'], 1);
      pushFastSyl(rows, ['k', 'u'], 1);
      pushFastSyl(rows, ['f', 'i'], 1);
      // Clean remaining 5 syllables `首 其 數 無 量`
      pushFastSyl(rows, ['ʂ', 'o'], 2); // 首
      pushFastSyl(rows, ['t', 'ɕ', 'i'], 1); // 其
      pushFastSyl(rows, ['ʂ', 'u'], 2); // 數
      pushFastSyl(rows, ['w', 'u'], 2); // 無
      pushFastSyl(rows, ['l', 'a', 'ŋ'], 2); // 量
      return [...rows, ...Array.from({ length: 14 }, () => makeRow(null))];
    };
    const completedFlow: string[] = [];
    const sFlow = new PhoneticChantSession(
      [LINE_444, LINE_445],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completedFlow.push(e.lineTag) },
      { standard: 'auto', practiceMode: 'flow' },
      ['line444', 'line445']
    );
    feedStream(sFlow, buildSlurred3Line444(), 6);
    expect(completedFlow).toContain('line444');
    expect(sFlow.getDiagnostics().confirmedGlobal).toBe(11);
    sFlow.finish();

    const completedCoach: string[] = [];
    const sCoach = new PhoneticChantSession(
      [LINE_444, LINE_445],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completedCoach.push(e.lineTag) },
      { standard: 'auto', practiceMode: 'coach' },
      ['line444', 'line445']
    );
    feedStream(sCoach, buildSlurred3Line444(), 6);
    expect(completedCoach).not.toContain('line444');
    expect(sCoach.getDiagnostics().confirmedGlobal).toBeLessThan(11);
    sCoach.finish();

    // Case 4: Spoken-line-end cross-line bridging — user fast-speaks `量` weakly (marginally
    // below threshold on its onset, vowel `a` voiced) and flows directly into `皆勤散滅` on Line 445.
    const buildWeakEndBridge = (): Float32Array[] => {
      const rows: Float32Array[] = [makeRow(null), makeRow(null)];
      pushFastSyl(rows, ['ʐ', 'u'], 2);
      pushFastSyl(rows, ['ʂ', 'ɨ'], 2);
      pushFastSyl(rows, ['t', 'ə'], 2);
      pushFastSyl(rows, ['ɻ'], 2);
      pushFastSyl(rows, ['w', 'e', 'i'], 1);
      pushFastSyl(rows, ['ʂ', 'a'], 2);
      pushFastSyl(rows, ['ʂ', 'o'], 2);
      pushFastSyl(rows, ['ɕ', 'i'], 2);
      pushFastSyl(rows, ['ʂ', 'u'], 2);
      pushFastSyl(rows, ['w', 'u'], 2);
      // Weakly voiced `量`: faint `l` (0.03 -> worstPhone ~ -2.30 < -1.90 Gate-2 floor) +
      // clear `a` (0.65) so token chain is entered & voiced yet marginally below Gate 2, exercising
      // spoken-line-end cross-line bridging when `皆勤散滅` immediately follows.
      const weakL = new Float32Array(ZIPA_VOCAB_SIZE).fill(-11);
      weakL[0] = -1.2;
      weakL[tokenId('l')] = Math.log(0.03);
      weakL[tokenId('a')] = Math.log(0.30);
      rows.push(weakL, makeRow('a', 0.65));
      // Immediately flow into Line 445 (`皆勤散滅...`)
      rows.push(...buildFastLine445(), ...Array.from({ length: 14 }, () => makeRow(null)));
      return rows;
    };
    const completedBridge: string[] = [];
    const sBridge = new PhoneticChantSession(
      [LINE_444, LINE_445],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completedBridge.push(e.lineTag) },
      { standard: 'auto', practiceMode: 'flow' },
      ['line444', 'line445']
    );
    feedStream(sBridge, buildWeakEndBridge(), 6);
    expect(completedBridge).toContain('line444');
    expect(sBridge.getDiagnostics().confirmedGlobal).toBeGreaterThanOrEqual(15);
    sBridge.finish();

    // Case 5: Mixed Sanskrit mantra + pure Classical Chinese sutra window with `classical: false`
    // visible: locking style to Sanskrit on Line 0 must NEVER penalize single-source Chinese Line 1!
    const MANTRA_LINE_0: LexiconSyllableInput[] = [
      syl('va', '哇', '縛'),
      syl('jrā', '渣', '日囉'),
      syl('daṇ', '丹', '彈'),
      syl('ḍīṃ', '丁', '持'),
    ];
    const completedMixed: string[] = [];
    const sMixed = new PhoneticChantSession(
      [MANTRA_LINE_0, LINE_444],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completedMixed.push(e.lineTag) },
      {
        standard: 'auto',
        practiceMode: 'flow',
        visibleSources: { iast: true, phonetic: true, classical: false },
      },
      ['mantra0', 'line444']
    );
    const mixedRows: Float32Array[] = [makeRow(null), makeRow(null)];
    pushFastSyl(mixedRows, ['v', 'a'], 2);
    pushFastSyl(mixedRows, ['ɟ', 'r', 'a'], 2);
    pushFastSyl(mixedRows, ['d', 'a', 'n'], 2);
    pushFastSyl(mixedRows, ['d', 'i', 'n'], 2);
    mixedRows.push(makeRow(null), makeRow(null));
    mixedRows.push(...buildFastLine444(), ...Array.from({ length: 14 }, () => makeRow(null)));
    feedStream(sMixed, mixedRows, 6);
    expect(completedMixed).toContain('mantra0');
    expect(completedMixed).toContain('line444');
    expect(sMixed.getDiagnostics().confirmedGlobal).toBe(15);
    sMixed.finish();

    // Case 6: Ultra-fast 3-line continuous Sanskrit mantra (~10 syl/s, 0 ms pause) testing wide 40-syl lookahead
    const SANSKRIT_3_LINES: LexiconSyllableInput[][] = [
      [syl('ga', '嘎', '揭'), syl('te', '得', '諦'), syl('ga', '嘎', '揭'), syl('te', '得', '諦')],
      [syl('pā', '巴', '波'), syl('ra', '拉', '羅'), syl('ga', '嘎', '揭'), syl('te', '得', '諦')],
      [syl('bo', '波', '菩'), syl('dhi', '提', '提'), syl('svā', '娑', '薩'), syl('hā', '哈', '訶')],
    ];
    const completedSkt: string[] = [];
    const sSkt = new PhoneticChantSession(
      SANSKRIT_3_LINES,
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completedSkt.push(e.lineTag) },
      { standard: 'auto', practiceMode: 'flow' },
      ['skt0', 'skt1', 'skt2']
    );
    const sktRows: Float32Array[] = [makeRow(null), makeRow(null)];
    for (const p of [
      ['k', 'a'], ['t', 'e'], ['k', 'a'], ['t', 'e'],
      ['p', 'a'], ['r', 'a'], ['k', 'a'], ['t', 'e'],
      ['p', 'o'], ['t', 'i'], ['s', 'v', 'a'], ['h', 'a'],
    ]) {
      pushFastSyl(sktRows, p, 1);
    }
    sktRows.push(...Array.from({ length: 14 }, () => makeRow(null)));
    // Feed in one large 1.2s catch-up burst (simulating heavy lag during rapid multi-line burst)
    feedStream(sSkt, sktRows, 60);
    expect(completedSkt.length).toBeGreaterThanOrEqual(1);
    expect(sSkt.getDiagnostics().confirmedGlobal).toBe(12);
    sSkt.finish();
  });
});

describe('Root Cause 12: Zero-Repeat Line Entry, Fast-Chanting SPRT Catch-Up, Ancient Han G2P & Multi-Column 古汉', () => {
  const makeRow = (sym: string | null, p = 0.90) => {
    const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(
      sym ? Math.log((1 - p - 0.03) / (ZIPA_VOCAB_SIZE - 2)) : -11
    );
    r[0] = sym ? Math.log(0.03) : -0.02;
    if (sym) r[tokenId(sym)] = Math.log(p);
    return r;
  };
  const feedSeq = (
    session: PhoneticChantSession,
    sylToks: Array<string[]>,
    startFrame = 0,
    dur = 2,
    gap = 2,
    tail = 14
  ) => {
    const rows: Float32Array[] = [];
    const sp: number[] = [];
    for (let i = 0; i < 4; i++) {
      rows.push(makeRow(null));
      sp.push(0.04);
    }
    for (const toks of sylToks) {
      for (const t of toks) {
        for (let d = 0; d < dur; d++) {
          rows.push(makeRow(t));
          sp.push(0.95);
        }
        rows.push(makeRow(null));
        sp.push(0.8);
      }
      for (let g = 0; g < gap; g++) {
        rows.push(makeRow(null));
        sp.push(0.04);
      }
    }
    for (let i = 0; i < tail; i++) {
      rows.push(makeRow(null));
      sp.push(0.04);
    }
    const data = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
    rows.forEach((r, i) => data.set(r, i * ZIPA_VOCAB_SIZE));
    const spArr = Float32Array.from(sp);
    for (let f = 0; f < rows.length; f += 6) {
      const n = Math.min(6, rows.length - f);
      session.ingest({
        startFrame: startFrame + f,
        numFrames: n,
        tokenLogProbs: data.subarray(f * ZIPA_VOCAB_SIZE, (f + n) * ZIPA_VOCAB_SIZE),
        commitBefore: startFrame + f + n,
        inferenceMs: 1,
        audioEndFrame: startFrame + f + n,
        speechProbs: spArr.subarray(f, f + n),
      });
    }
    return startFrame + rows.length;
  };

  it('resolves rare Tang Esoteric, CJK Ext-B..G, and NFC Compatibility Ideographs for 古汉字 chanting', () => {
    // NFC Compatibility Ideographs (`你` -> 你, `秫` -> 秫, `嬾` -> 嬾)
    expect(getMandarinPinyinsForChar('你')).toContain('ni');
    expect(getMandarinPinyinsForChar('秫')).toContain('shu');
    expect(getMandarinPinyinsForChar('嬾')).toContain('lan');
    // High-frequency CBETA Tang Esoteric Ext-B..G ancient glyphs
    expect(getMandarinPinyinsForChar('𤚥')).toContain('mo');
    expect(getMandarinPinyinsForChar('𦴭')).toContain('miao');
    expect(getMandarinPinyinsForChar('𭋸')).toContain('la');
    expect(getMandarinPinyinsForChar('𤙖')).toContain('hong');
    expect(getMandarinPinyinsForChar('㧊')).toContain('pan');
    expect(getMandarinPinyinsForChar('㗚')).toContain('li');
    expect(getMandarinPinyinsForChar('𡀔')).toContain('lu');
    // Classic Buddhist審音 rare BMP glyphs
    for (const [ch, expected] of [
      ['闍', 'she'],
      ['鞞', 'pi'],
      ['儞', 'ni'],
      ['罽', 'ji'],
      ['佉', 'qie'],
      ['閦', 'chu'],
      ['憍', 'jiao'],
      ['蕅', 'ou'],
      ['顗', 'yi'],
    ] as const) {
      expect(getMandarinPinyinsForChar(ch)).toContain(expected);
    }
  });

  it('maps Mandarin apical ɯ to APICAL_I (此/自/子), links Y <-> J_GLIDE (願/卷/覺), and supports labial o->u (佛/波)', () => {
    // `ɯ` must map to TrackPhone.APICAL_I (never U)
    const obsW = tokenMatrixToTrackMatrix(makeRow('ɯ', 0.92), 1, 'flow');
    expect(obsW[TrackPhone.APICAL_I]).toBeGreaterThan(-0.3);
    expect(obsW[TrackPhone.U]).toBeLessThan(-3.0);

    // `願` (`yuan` -> [j ɛ n]) and `佛` (`fo` -> [f u]) compile low-cost variants
    const yuan = compileSyllablePronunciation(
      { iastRaw: '', modernCoreChars: [], modernSubChars: [], classicalChars: ['願'], classicalPinyins: ['yuan'] },
      getMandarinPinyinsForChar
    );
    const yuanPaths = collectTrackVariants(yuan).map((v) => v.classes);
    expect(yuanPaths).toContainEqual([TrackPhone.J_GLIDE, TrackPhone.E, TrackPhone.N]);

    const fo = compileSyllablePronunciation(
      { iastRaw: '', modernCoreChars: [], modernSubChars: [], classicalChars: ['佛'], classicalPinyins: ['fo'] },
      getMandarinPinyinsForChar
    );
    expect(collectTrackVariants(fo).some((v) => v.cost <= 0.35 && v.classes[1] === TrackPhone.U)).toBe(true);
  });

  it('advances cleanly on syllable 0 of Line 1 on the first pass (no repeat twice) and completes >20-syllable lines without beam starvation', () => {
    const hanLine = (chars: string): LexiconSyllableInput[] =>
      Array.from(chars).map((ch) => ({
        iastRaw: '',
        modernCoreChars: [],
        modernSubChars: [],
        classicalChars: [ch],
      }));
    const l0 = hanLine('波羅蜜多');
    const l1 = hanLine('觀自在菩薩');
    const completedLines: number[] = [];
    const session = new PhoneticChantSession(
      [l0, l1],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completedLines.push(e.lineIdx) },
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: false, phonetic: false, classical: true } }
    );
    let f = feedSeq(session, [['p', 'o'], ['l', 'o'], ['m', 'i'], ['t', 'o']], 0, 2, 2, 16);
    expect(completedLines).toEqual([0]);
    expect(session.getDiagnostics().confirmedGlobal).toBe(4);
    // Speak ONLY syllable 0 of Line 1 (`觀` = [k w a n], short 2-frame onset) ONCE -> must advance immediately to 5!
    feedSeq(session, [['k', 'w', 'a', 'n']], f, 1, 2, 14);
    expect(session.getDiagnostics().confirmedGlobal).toBe(5);
    session.finish();

    // Long 24-syllable single line must complete 24/24 without hitting any activeLo+20 beam ceiling
    const longLine = hanLine('南無波羅南無波羅南無波羅南無波羅南無波羅南無波羅');
    let longDone = false;
    const sLong = new PhoneticChantSession(
      [longLine],
      getMandarinPinyinsForChar,
      { onLineCompleted: () => { longDone = true; } },
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: false, phonetic: false, classical: true } }
    );
    const longToks: string[][] = [];
    for (let r = 0; r < 6; r++) longToks.push(['n', 'a'], ['m', 'o'], ['p', 'o'], ['l', 'o']);
    feedSeq(sLong, longToks, 0, 2, 1, 14);
    expect(longDone).toBe(true);
    expect(sLong.getDiagnostics().confirmedGlobal).toBe(24);
    sLong.finish();
  });

  it('recovers smoothly via SPRT net-accepted evidence during fast slurred chanting & never stalls on reduplicated 揭諦揭諦波羅揭諦', () => {
    const hanLine = (chars: string): LexiconSyllableInput[] =>
      Array.from(chars).map((ch) => ({
        iastRaw: '',
        modernCoreChars: [],
        modernSubChars: [],
        classicalChars: [ch],
      }));
    const l0 = hanLine('行深般若波羅蜜多時');
    const l1 = hanLine('照見五蘊皆空');
    const done: number[] = [];
    const session = new PhoneticChantSession(
      [l0, l1],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => done.push(e.lineIdx) },
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: false, phonetic: false, classical: true } }
    );
    // Simulate fast chanting with interspersed compressed/slurred syllables (`深`, `羅` blurred):
    // OK(行), blur(深), OK(般), OK(若), OK(波), blur(羅), OK(蜜), OK(多), OK(時), OK(照), OK(見), OK(五), OK(蘊), OK(皆), OK(空)
    feedSeq(
      session,
      [
        ['ɕ', 'i', 'ŋ'],
        ['f', 'u'], // slurred 深
        ['p', 'o'],
        ['ʐ', 'o'],
        ['p', 'o'],
        ['k', 'a'], // slurred 羅
        ['m', 'i'],
        ['t', 'o'],
        ['ʂ', 'ɨ'],
        ['ʈ', 'ʂ', 'a', 'u'],
        ['t', 'ɕ', 'j', 'ɛ', 'n'],
        ['w', 'u'],
        ['y', 'n'],
        ['t', 'ɕ', 'j', 'ɛ'],
        ['k', 'o', 'ŋ'],
      ],
      0,
      2,
      1,
      14
    );
    expect(done).toEqual([0, 1]);
    expect(session.getDiagnostics().confirmedGlobal).toBe(15);
    session.finish();

    // Reduplicated mantra line `揭諦揭諦波羅揭諦` must complete 8/8 without restart-arc theft
    const gateLine = hanLine('揭諦揭諦波羅揭諦');
    let gateDone = false;
    const sGate = new PhoneticChantSession(
      [gateLine],
      getMandarinPinyinsForChar,
      { onLineCompleted: () => { gateDone = true; } },
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: false, phonetic: false, classical: true } }
    );
    feedSeq(
      sGate,
      [
        ['t', 'ɕ', 'j', 'ɛ'], ['t', 'i'],
        ['t', 'ɕ', 'j', 'ɛ'], ['t', 'i'],
        ['p', 'o'], ['l', 'o'],
        ['t', 'ɕ', 'j', 'ɛ'], ['t', 'i'],
      ],
      0,
      2,
      1,
      14
    );
    expect(gateDone).toBe(true);
    expect(sGate.getDiagnostics().confirmedGlobal).toBe(8);
    sGate.finish();
  });

  it('guards multi-char 古汉 syllables against short-slice style mis-locking and keeps seamless window rotation monotonic', () => {
    // 3-char classical `喝囉怛` (6 phones) vs 3-phone `rat`: short 5-frame slice must be non-diagnostic
    const det = new OnlineReadingStyleDetector({ iast: true, phonetic: true, classical: true });
    const pron = compileSyllablePronunciation(
      { iastRaw: 'rat', modernCoreChars: ['啦'], modernSubChars: ['特'], classicalChars: ['喝', '囉', '怛'] },
      getMandarinPinyinsForChar
    );
    const shortFrames = new Float32Array(5 * ZIPA_VOCAB_SIZE);
    ['l', 'a', 't', 'a', null].forEach((sym, i) => shortFrames.set(makeRow(sym), i * ZIPA_VOCAB_SIZE));
    const snap = det.observeSyllable(pron, shortFrames, 0, 5);
    expect(snap.diagnosticCount).toBe(0);
    expect(snap.locked).toBe(false);

    // Seamless window rotation (`replaceLines` keeping same line 0) must never rewind confirmed progress
    const hanLine = (chars: string): LexiconSyllableInput[] =>
      Array.from(chars).map((ch) => ({
        iastRaw: '',
        modernCoreChars: [],
        modernSubChars: [],
        classicalChars: [ch],
      }));
    const w0 = [hanLine('觀自在菩薩'), hanLine('照見五蘊皆空')];
    const sRot = new PhoneticChantSession(
      w0,
      getMandarinPinyinsForChar,
      {},
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: false, phonetic: false, classical: true } },
      ['L0', 'L1']
    );
    feedSeq(sRot, [['k', 'w', 'a', 'n'], ['t', 's', 'ɯ'], ['t', 's', 'a', 'i']], 0, 2, 2, 14);
    expect(sRot.getDiagnostics().confirmedGlobal).toBe(3);
    // Rotate window keeping L0 active at index 0 with fresh anchor -> must keep >= 3 confirmed!
    sRot.replaceLines([w0[0], w0[1], hanLine('度一切苦厄')], ['L0', 'L1', 'L2'], sRot.latestFrame, true);
    expect(sRot.getDiagnostics().confirmedGlobal).toBe(3);
    sRot.finish();
  });
});

describe('Root Cause 13: Long-Sentence Retry/Partial-Restart, Mandarin r/ao/Affricate Coverage & Dictation Defense (Avatamsaka L1873)', () => {
  const hanLine = (chars: string): LexiconSyllableInput[] =>
    Array.from(chars).map((ch) => ({
      iastRaw: '',
      modernRaw: '',
      modernCoreChars: [],
      modernSubChars: [],
      classicalChars: [ch],
    }));

  const L1873 = hanLine('與世界海塵數菩薩眷屬圍遶');
  const L1874 = hanLine('來向佛所充滿十方一切虛空');

  const makeRow = (tok: string | null, prob = 0.88): Float32Array => {
    const r = new Float32Array(ZIPA_VOCAB_SIZE);
    if (!tok) {
      r.fill(Math.log(0.02 / (ZIPA_VOCAB_SIZE - 1)));
      r[0] = Math.log(0.98);
    } else {
      r.fill(Math.log((1 - prob) / (ZIPA_VOCAB_SIZE - 1)));
      r[tokenId(tok)] = Math.log(prob);
    }
    return r;
  };

  const makeMix = (pairs: [string, number][]): Float32Array => {
    const r = new Float32Array(ZIPA_VOCAB_SIZE);
    let used = 0;
    for (const [, p] of pairs) used += p;
    r.fill(Math.log(Math.max(1e-6, 1 - used) / Math.max(1, ZIPA_VOCAB_SIZE - pairs.length)));
    for (const [t, p] of pairs) r[t === '<blk>' ? 0 : tokenId(t)] = Math.log(p);
    return r;
  };

  const sylRows = (toks: string[], rep = 3, gap = 2): Float32Array[] => [
    ...toks.flatMap((t) => Array.from({ length: rep }, () => makeRow(t))),
    ...Array.from({ length: gap }, () => makeRow(null)),
  ];
  const silRows = (n: number): Float32Array[] => Array.from({ length: n }, () => makeRow(null));

  const PREFIX_11: string[][] = [
    ['j', 'y'],
    ['ʂ', 'ɨ'],
    ['t', 'ɕ', 'i', 'ɛ'],
    ['x', 'a', 'ɪ'],
    ['ʈ', 'ʂ', 'ə', 'n'],
    ['ʂ', 'u'],
    ['p', 'u'],
    ['s', 'a'],
    ['t', 'ɕ', 'y', 'ɛ', 'n'],
    ['ʂ', 'u'],
    ['w', 'e', 'ɪ'],
  ];

  const feedRows = (
    s: PhoneticChantSession,
    rows: Float32Array[],
    startF: number,
    spVal = 0.92,
    rmsVal = 0.12
  ): number => {
    const data = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
    rows.forEach((r, i) => data.set(r, i * ZIPA_VOCAB_SIZE));
    const sp = new Float32Array(rows.length).fill(spVal);
    const rms = new Float32Array(rows.length).fill(rmsVal);
    for (let i = 0; i < rows.length; i += 4) {
      const n = Math.min(4, rows.length - i);
      s.ingest({
        startFrame: startF + i,
        numFrames: n,
        tokenLogProbs: data.subarray(i * ZIPA_VOCAB_SIZE, (i + n) * ZIPA_VOCAB_SIZE),
        commitBefore: startF + i + n,
        inferenceMs: 2,
        audioEndFrame: startF + i + n,
        speechProbs: sp.subarray(i, i + n),
        frameRms: rms.subarray(i, i + n),
      });
    }
    return startF + rows.length;
  };

  it('completes 12-char 與世界海塵數菩薩眷屬圍遶 across Mandarin r- allophones ([z]/[j]/weak coarticulated ɻ), soft -14 dB line-end, and fast reduced 眷 [ɕwa]', () => {
    const raoCases: Array<{ name: string; rows: Float32Array[]; rms: number }> = [
      { name: 'standard [ʐ ɑ ʊ]', rows: sylRows(['ʐ', 'ɑ', 'ʊ']), rms: 0.12 },
      { name: 'ZIPA voiced-alveolar [z ɑ ʊ]', rows: sylRows(['z', 'ɑ', 'ʊ']), rms: 0.12 },
      {
        name: 'coarticulated weak ɻ(0.08)+ɑ(0.80)',
        rows: [
          makeMix([['ɻ', 0.08], ['ɑ', 0.80], ['<blk>', 0.05]]),
          makeMix([['ɻ', 0.08], ['ɑ', 0.80], ['<blk>', 0.05]]),
          makeRow('ɑ'),
          makeRow('ɑ'),
          makeRow('ʊ'),
          makeRow('ʊ'),
          ...silRows(2),
        ],
        rms: 0.12,
      },
      { name: 'post-i glide lenition [j ɑ ʊ]', rows: sylRows(['j', 'ɑ', 'ʊ']), rms: 0.12 },
      { name: 'soft -14 dB end-of-breath (rms=0.024)', rows: sylRows(['ʐ', 'ɑ', 'ʊ']), rms: 0.024 },
      { name: 'fast reduced [ʐ ɑ]', rows: sylRows(['ʐ', 'ɑ']), rms: 0.12 },
    ];

    for (const tc of raoCases) {
      let line0Done = false;
      const s = new PhoneticChantSession(
        [L1873, L1874],
        getMandarinPinyinsForChar,
        { onLineCompleted: (ev) => { if (ev.lineIdx === 0) line0Done = true; } },
        { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: false, phonetic: false, classical: true } }
      );
      let f = feedRows(s, [...PREFIX_11.flatMap((t) => sylRows(t, 2, 2)), ...silRows(10)], 0, 0.92, 0.12);
      expect(s.getDiagnostics().confirmedGlobal, `${tc.name} prefix`).toBe(11);
      f = feedRows(s, tc.rows, f, 0.92, tc.rms);
      feedRows(s, silRows(12), f, 0.03, 0.002);
      expect(s.getDiagnostics().confirmedGlobal, `${tc.name} post`).toBe(12);
      expect(line0Done, `${tc.name} completed`).toBe(true);
      s.finish();
    }

    // Fresh full-line read with fast fricative-only 眷=[ɕ w a] (verifies no perPyCap truncation) + lenited 遶=[j ɑ ʊ]
    let fullDone = false;
    const sFull = new PhoneticChantSession(
      [L1873, L1874],
      getMandarinPinyinsForChar,
      { onLineCompleted: (ev) => { if (ev.lineIdx === 0) fullDone = true; } },
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: false, phonetic: false, classical: true } }
    );
    const fullToks = [...PREFIX_11.slice(0, 8), ['ɕ', 'w', 'a'], ['ʂ', 'u'], ['w', 'e', 'ɪ'], ['j', 'ɑ', 'ʊ']];
    const endF = feedRows(sFull, fullToks.flatMap((t) => sylRows(t, 2, 2)), 0, 0.92, 0.12);
    feedRows(sFull, silRows(12), endF, 0.03, 0.002);
    expect(sFull.getDiagnostics().confirmedGlobal).toBe(12);
    expect(fullDone).toBe(true);
    sFull.finish();
  });

  it('recovers without deadlocking from stranded ahead-paths, partial-phrase retries (眷屬圍遶 / 菩薩眷屬圍遶), full-line retries after chatter breaker, and 840 ms pause', () => {
    // 1. Stranded ahead-path (conf=11, best=12) -> immediate 200ms retry of 遶 completes 12/12
    {
      let done0 = false;
      const s = new PhoneticChantSession(
        [L1873, L1874],
        getMandarinPinyinsForChar,
        { onLineCompleted: (ev) => { if (ev.lineIdx === 0) done0 = true; } },
        { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: false, phonetic: false, classical: true } }
      );
      let f = feedRows(s, [...PREFIX_11.flatMap((t) => sylRows(t, 2, 2)), ...silRows(10)], 0, 0.92, 0.12);
      const badRao = [makeRow('p'), makeRow('p'), makeRow('ɑ'), makeRow('ɑ'), makeRow('ʊ'), makeRow('ʊ'), ...silRows(10)];
      f = feedRows(s, badRao, f, 0.92, 0.12);
      expect(s.getDiagnostics().confirmedGlobal).toBe(11);
      f = feedRows(s, sylRows(['ʐ', 'ɑ', 'ʊ']), f, 0.92, 0.12);
      feedRows(s, silRows(12), f, 0.03, 0.002);
      expect(s.getDiagnostics().confirmedGlobal).toBe(12);
      expect(done0).toBe(true);
      s.finish();
    }

    // 2. Partial-phrase retries (眷屬圍遶, 菩薩眷屬圍遶) & full-line retry AFTER chatter breaker trips
    const retryCases: Array<{ name: string; phrase: string[][] }> = [
      { name: 'partial 眷屬圍遶', phrase: [['t', 'ɕ', 'y', 'ɛ', 'n'], ['ʂ', 'u'], ['w', 'e', 'ɪ'], ['ʐ', 'ɑ', 'ʊ']] },
      { name: 'partial 菩薩眷屬圍遶', phrase: [['p', 'u'], ['s', 'a'], ['t', 'ɕ', 'y', 'ɛ', 'n'], ['ʂ', 'u'], ['w', 'e', 'ɪ'], ['ʐ', 'ɑ', 'ʊ']] },
      { name: 'full-line 與世界海塵數菩薩眷屬圍遶', phrase: [...PREFIX_11, ['ʐ', 'ɑ', 'ʊ']] },
    ];
    for (const rc of retryCases) {
      let done0 = false;
      const s = new PhoneticChantSession(
        [L1873, L1874],
        getMandarinPinyinsForChar,
        { onLineCompleted: (ev) => { if (ev.lineIdx === 0) done0 = true; } },
        { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: false, phonetic: false, classical: true } }
      );
      let f = feedRows(s, [...PREFIX_11.flatMap((t) => sylRows(t, 2, 2)), ...silRows(10)], 0, 0.92, 0.12);
      const chat = ['p', 'u', 'k', 'ɔ', 't', 'ɕ', 'i', 'ʂ', 'ɨ', 'w', 'u', 'n', 'ɤ', 'ŋ'];
      const chatRows = Array.from({ length: 4 }, () => chat.flatMap((t) => [makeRow(t), makeRow(t)])).flat();
      f = feedRows(s, chatRows, f, 0.92, 0.12);
      expect(s.getDiagnostics().chatterBreakerActive, `${rc.name} breaker armed`).toBe(true);
      f = feedRows(s, rc.phrase.flatMap((t) => sylRows(t, 2, 2)), f, 0.92, 0.12);
      feedRows(s, silRows(12), f, 0.03, 0.002);
      expect(s.getDiagnostics().confirmedGlobal, `${rc.name} completed`).toBe(12);
      expect(s.getDiagnostics().chatterBreakerActive, `${rc.name} breaker disarmed`).toBe(false);
      expect(done0, `${rc.name} line done`).toBe(true);
      s.finish();
    }

    // 3. Max-cap chatter breaker (160) disarms completely after an 840 ms clean pause -> single 遶 completes
    {
      let done0 = false;
      const s = new PhoneticChantSession(
        [L1873, L1874],
        getMandarinPinyinsForChar,
        { onLineCompleted: (ev) => { if (ev.lineIdx === 0) done0 = true; } },
        { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: false, phonetic: false, classical: true } }
      );
      let f = feedRows(s, [...PREFIX_11.flatMap((t) => sylRows(t, 2, 2)), ...silRows(10)], 0, 0.92, 0.12);
      const chat = ['k', 'ɔ', 'm', 'i', 'n', 'ɤ', 't', 'u', 'f', 'a', 'ŋ'];
      const chatRows = Array.from({ length: 10 }, () => chat.flatMap((t) => [makeRow(t), makeRow(t)])).flat();
      f = feedRows(s, chatRows, f, 0.92, 0.12);
      expect(s.getDiagnostics().chatterFrames).toBe(160);
      f = feedRows(s, silRows(42), f, 0.03, 0.002);
      expect(s.getDiagnostics().chatterBreakerActive).toBe(false);
      f = feedRows(s, sylRows(['ʐ', 'ɑ', 'ʊ']), f, 0.92, 0.12);
      feedRows(s, silRows(12), f, 0.03, 0.002);
      expect(s.getDiagnostics().confirmedGlobal).toBe(12);
      expect(done0).toBe(true);
      s.finish();
    }
  });

  it('blocks unrelated Chinese voice dictation (这里的模型念诵出现了...) from false-completing 遶 at 11/12 and trips chatter breaker', () => {
    let done0 = false;
    const s = new PhoneticChantSession(
      [L1873, L1874],
      getMandarinPinyinsForChar,
      { onLineCompleted: (ev) => { if (ev.lineIdx === 0) done0 = true; } },
      { standard: 'auto', practiceMode: 'flow', visibleSources: { iast: false, phonetic: false, classical: true } }
    );
    let f = feedRows(s, [...PREFIX_11.flatMap((t) => sylRows(t, 2, 2)), ...silRows(10)], 0, 0.92, 0.12);
    expect(s.getDiagnostics().confirmedGlobal).toBe(11);
    const dictation: string[][] = [
      ['ʈ', 'ʂ', 'ə'], ['l', 'i'], ['t', 'ə'], ['m', 'o'], ['ɕ', 'i', 'ŋ'],
      ['n', 'i', 'ɛ', 'n'], ['s', 'u', 'ŋ'], ['ʈ', 'ʂ', 'u'], ['ɕ', 'i', 'ɛ', 'n'], ['l', 'ə'],
      ['t', 'u', 'o'], ['t', 's', 'ɨ'], ['ʈ', 'ʂ', 'u', 'ŋ'], ['f', 'u'],
    ];
    f = feedRows(s, dictation.flatMap((t) => sylRows(t, 3, 1)), f, 0.92, 0.12);
    expect(s.getDiagnostics().chatterBreakerActive).toBe(true);
    feedRows(s, silRows(12), f, 0.03, 0.002);
    expect(s.getDiagnostics().confirmedGlobal).toBe(11);
    expect(done0).toBe(false);
    s.finish();
  });
});






