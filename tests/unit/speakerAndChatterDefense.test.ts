import { describe, expect, it } from 'vitest';
import { getMandarinPinyinsForChar } from '../../src/core/chanting/chantingAlignmentEngine';
import {
  ZIPA_VOCAB_SIZE,
  tokenId,
  tokenMatrixToClassMatrix,
} from '../../src/core/chanting/phonetic/phoneInventory';
import {
  compileSyllablePronunciation,
  type LexiconSyllableInput,
} from '../../src/core/chanting/phonetic/pronunciationLexicon';
import { selectVariants } from '../../src/core/chanting/phonetic/pronunciationScorer';
import { buildRecitationGraph, type DecoderSyllable } from '../../src/core/chanting/phonetic/recitationGraph';
import {
  CAMPPLUS_SAMPLE_RATE,
  SpeakerVerifier,
  cosineSimilarity,
  extractCampplusFbankCmn,
  l2Normalize,
  speakerGainFromCosine,
} from '../../src/core/chanting/phonetic/speakerVerifier';
import {
  StreamingRecitationTracker,
  applyNearFieldRmsGate,
} from '../../src/core/chanting/phonetic/streamingRecitationTracker';
import { PhoneticChantSession } from '../../src/core/chanting/phonetic/phoneticChantSession';

const MANTRA_LINE: LexiconSyllableInput[] = [
  { iastRaw: 'na', modernCoreChars: ['拿'], modernSubChars: [], classicalChars: ['曩'] },
  { iastRaw: 'maḥ', modernCoreChars: ['玛'], modernSubChars: ['赫'], classicalChars: ['莫'] },
  { iastRaw: 'sa', modernCoreChars: ['萨'], modernSubChars: [], classicalChars: ['薩'] },
  { iastRaw: 'rva', modernCoreChars: ['瓦'], modernSubChars: ['尔'], classicalChars: ['囀'] },
  { iastRaw: 'bu', modernCoreChars: ['布'], modernSubChars: [], classicalChars: ['沒'] },
  { iastRaw: 'ddha', modernCoreChars: ['达'], modernSubChars: [], classicalChars: ['馱'] },
];

function makeFrame(hotToken: string | null, hotProb = 0.88): Float32Array {
  const row = new Float32Array(ZIPA_VOCAB_SIZE);
  if (!hotToken) {
    row.fill(Math.log(0.02 / (ZIPA_VOCAB_SIZE - 1)));
    row[0] = Math.log(0.98);
  } else {
    row.fill(Math.log((1 - hotProb) / (ZIPA_VOCAB_SIZE - 1)));
    row[tokenId(hotToken)] = Math.log(hotProb);
  }
  return row;
}

function packRows(rows: Float32Array[]): Float32Array {
  const out = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
  rows.forEach((r, i) => out.set(r, i * ZIPA_VOCAB_SIZE));
  return out;
}

function buildMantraGraph() {
  const prons = MANTRA_LINE.map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));
  const dec: DecoderSyllable[] = prons.map((p) => ({
    variants: p.variants.map((v) => ({ classes: v.phones.map((ph) => ph.cls), cost: v.cost })),
  }));
  return buildRecitationGraph(dec);
}

describe('Solution 2: CAM++ Target Speaker Verification (SpeakerVerifier)', () => {
  it('computes 32768-scaled 80-bin Kaldi Fbank with exact zero-mean CMN per bin', () => {
    const pcm = new Float32Array(CAMPPLUS_SAMPLE_RATE); // 1.0 s
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = 0.08 * Math.sin((2 * Math.PI * 180 * i) / CAMPPLUS_SAMPLE_RATE);
    }
    const { data, numFrames } = extractCampplusFbankCmn(pcm);
    expect(numFrames).toBeGreaterThanOrEqual(95);
    expect(data.length).toBe(numFrames * 80);
    // Every mel bin must have ~0 mean across time axis T
    for (let b = 0; b < 80; b++) {
      let sum = 0;
      for (let t = 0; t < numFrames; t++) sum += data[t * 80 + b];
      expect(Math.abs(sum / numFrames)).toBeLessThan(1e-4);
    }
  });

  it('enrolls from confirmed chanting, passes target speaker, and crushes background speaker', async () => {
    const targetEmb = new Float32Array(192);
    targetEmb[0] = 10;
    targetEmb[1] = 2;
    const bgEmb = new Float32Array(192);
    bgEmb[2] = 10;
    bgEmb[0] = 1; // low cosine ~0.098

    let activeEmb = targetEmb;
    const sv = new SpeakerVerifier(async (_fbank, numFrames) => {
      expect(numFrames).toBeGreaterThanOrEqual(45);
      return activeEmb.slice();
    });

    // Cold-start pass-through before enrollment
    expect(sv.isEnrolled).toBe(false);
    expect(sv.sampleSpeakerGains(0, 10)).toBeUndefined();

    // Push 1.2 s of target chanting audio (frames 0..60)
    const targetPcm = new Float32Array(Math.round(1.2 * CAMPPLUS_SAMPLE_RATE)).fill(0.05);
    sv.pushPcm(targetPcm);
    const enrolled = await sv.enrollFromFrameRange(0, 60);
    expect(enrolled).toBe(true);
    expect(sv.isEnrolled).toBe(true);

    // Target speaker window -> gain ~ 1.0
    sv.pushPcm(new Float32Array(Math.round(0.4 * CAMPPLUS_SAMPLE_RATE)).fill(0.05));
    const cosSame = await sv.verifyUpToFrame(80);
    expect(cosSame).toBeGreaterThan(0.95);
    const gainsSame = sv.sampleSpeakerGains(60, 20)!;
    expect(gainsSame[19]).toBeCloseTo(1.0, 4);

    // Background speaker (e.g. Grandma on phone) -> gain crushed to ~0.08
    activeEmb = bgEmb;
    sv.pushPcm(new Float32Array(Math.round(0.6 * CAMPPLUS_SAMPLE_RATE)).fill(0.03));
    const cosDiff = await sv.verifyUpToFrame(110);
    expect(cosDiff).toBeLessThan(0.25);
    const gainsDiff = sv.sampleSpeakerGains(90, 20)!;
    expect(gainsDiff[19]).toBeLessThanOrEqual(0.10);

    // Verify cosine/gain mapping & L2 normalize helpers
    expect(cosineSimilarity(l2Normalize(targetEmb), l2Normalize(bgEmb))).toBeLessThan(0.2);
    expect(speakerGainFromCosine(0.65)).toBeCloseTo(1.0, 5);
    expect(speakerGainFromCosine(0.20)).toBeCloseTo(0.08, 5);

    // Silent pause / sparse single-syllable retry (< 480 ms active speech) must fail-open to 1.0
    // so pausing between lines or reading slowly never locks out the chanter!
    sv.pushPcm(new Float32Array(Math.round(1.0 * CAMPPLUS_SAMPLE_RATE)).fill(0.001));
    const cosSil = await sv.verifyUpToFrame(160);
    expect(cosSil).toBeNull();
    expect(sv.latestGain).toBeCloseTo(1.0, 5);
    expect(sv.sampleSpeakerGains(140, 20)![19]).toBeCloseTo(1.0, 5);

    // markBoundary clears low gain while preserving enrolled voiceprint
    activeEmb = bgEmb;
    sv.pushPcm(new Float32Array(Math.round(1.0 * CAMPPLUS_SAMPLE_RATE)).fill(0.04));
    await sv.verifyUpToFrame(210);
    expect(sv.latestGain).toBeLessThanOrEqual(0.10);
    sv.markBoundary();
    expect(sv.isEnrolled).toBe(true);
    expect(sv.latestGain).toBeCloseTo(1.0, 5);
  });
});

describe('Solution 1: Near-Field RMS Gate, Chatter Circuit Breaker & Column Pruning', () => {
  it('attenuates -15 dB far-field chatter while preserving near-field plosives via ±3-frame local max', () => {
    const sp = new Float32Array(12).fill(0.9);
    // Frames 0..4: near-field vowel (0.10) + quiet plosive onset at frame 0 (0.015)
    // Frames 8..11: far-field background speaker (-16 dB -> 0.016)
    const rms = new Float32Array([0.015, 0.10, 0.10, 0.09, 0.08, 0.01, 0.01, 0.01, 0.016, 0.016, 0.016, 0.016]);
    const gated = applyNearFieldRmsGate(sp, rms, 12, 0.10)!;
    // Frame 0 inherits nearby vowel RMS (within ±3 frames) -> passes at full 0.9
    expect(gated[0]).toBeCloseTo(0.9, 4);
    expect(gated[2]).toBeCloseTo(0.9, 4);
    // Frame 11 is isolated far-field (-16 dB) -> crushed below VAD_NON_SPEECH_THRESHOLD (0.25)
    expect(gated[11]).toBeLessThan(0.20);
  });

  it('locks primary speaker RMS from accepted chanting and blocks far-field background matching', () => {
    const g = buildMantraGraph();
    const tracker = new StreamingRecitationTracker(g);

    // User chants "na maḥ" near-field (RMS = 0.12)
    const userSeq: Array<string | null> = [
      null, null,
      'n', 'n', 'a', 'a', null, null,
      'm', 'm', 'a', 'a', 'h', 'h', null, null, null, null, null, null, null, null, null, null,
    ];
    const uCls = tokenMatrixToClassMatrix(packRows(userSeq.map((t) => makeFrame(t))), userSeq.length);
    const uSp = new Float32Array(userSeq.length).fill(0.92);
    const uRms = new Float32Array(userSeq.length).fill(0.12);
    const upd1 = tracker.ingest(0, uCls, userSeq.length, userSeq.length, uSp, uRms);
    expect(upd1.completed).toBe(2);
    expect(tracker.primarySpeakerRefRms).toBeGreaterThanOrEqual(0.10);

    // Far-field background speaker (-17 dB, RMS = 0.016) happens to utter "sa rva bu ddha"
    const bgSeq: Array<string | null> = [
      null, null, null, null,
      's', 's', 'a', 'a', null, null,
      'r', 'r', 'v', 'v', 'a', 'a', null, null,
      'b', 'b', 'u', 'u', null, null,
      'd', 'd', 'a', 'a', null, null, null, null, null, null, null, null, null, null,
    ];
    const bCls = tokenMatrixToClassMatrix(packRows(bgSeq.map((t) => makeFrame(t))), bgSeq.length);
    const bSp = new Float32Array(bgSeq.length).fill(0.90);
    const bRms = new Float32Array(bgSeq.length).fill(0.016);
    const upd2 = tracker.ingest(userSeq.length, bCls, bgSeq.length, userSeq.length + bgSeq.length, bSp, bRms);
    // Far-field speaker must NOT advance past 2!
    expect(upd2.completed).toBe(2);
  });

  it('trips chatter circuit breaker on sustained Cantonese-like chatter + breaths and blocks silentTail skip', () => {
    const g = buildMantraGraph();
    const tracker = new StreamingRecitationTracker(g);

    const rows: Float32Array[] = [];
    // 60+ frames of unrelated Cantonese-like chatter with brief 200 ms (10-frame) breaths
    const chatter = ['k', 'o', 'ŋ', 'h', 'e', 'i', 'f', 'a', 't', 'c', 'o', 'i', 'l', 'e', 'i', 'h', 'o', 'u'];
    for (let rep = 0; rep < 4; rep++) {
      for (const tok of chatter) {
        rows.push(makeFrame(tok, 0.85));
        rows.push(makeFrame(tok, 0.85));
      }
      for (let b = 0; b < 8; b++) rows.push(makeFrame(null));
    }
    // Coincidental 1-syllable hit + 300 ms trailing pause (would try to trigger silentTail)
    rows.push(makeFrame('n', 0.85), makeFrame('a', 0.85));
    for (let b = 0; b < 15; b++) rows.push(makeFrame(null));

    const cls = tokenMatrixToClassMatrix(packRows(rows), rows.length);
    const sp = new Float32Array(rows.length).fill(0.90);
    let upd = tracker.ingest(0, new Float32Array(0), 0, 0);
    for (let f = 0; f < rows.length; f += 16) {
      const n = Math.min(16, rows.length - f);
      upd = tracker.ingest(f, cls.subarray(f * 17, (f + n) * 17), n, f, sp.subarray(f, f + n));
    }
    upd = tracker.ingest(rows.length, new Float32Array(0), 0, rows.length);
    expect(tracker.isChatterBreakerActive).toBe(true);
    expect(upd.completed).toBe(0);
  });

  it('prunes cross-column variants when a specific column standard is selected', () => {
    const rvaPron = compileSyllablePronunciation(MANTRA_LINE[3], getMandarinPinyinsForChar);
    const allV = selectVariants(rvaPron, 'any-column');
    const iastV = selectVariants(rvaPron, 'sanskrit-strict');
    const modernV = selectVariants(rvaPron, 'modern');
    const classicalV = selectVariants(rvaPron, 'classical');

    expect(allV.length).toBeGreaterThan(iastV.length);
    expect(allV.length).toBeGreaterThan(modernV.length);
    expect(allV.length).toBeGreaterThan(classicalV.length);
    expect(iastV.every((v) => v.source === 'iast')).toBe(true);
    expect(modernV.every((v) => v.source === 'phonetic')).toBe(true);
    expect(classicalV.every((v) => v.source === 'classical')).toBe(true);

    // Verify PhoneticChantSession live standard switch works without error
    const session = new PhoneticChantSession([MANTRA_LINE], getMandarinPinyinsForChar, {}, { standard: 'any-column' });
    session.setStandard('sanskrit-strict');
    session.setStandard('modern');
    expect(session.line).toBe(0);
  });

  it('fails open on sustained monotone chanting hum (ooommm) in SpeakerVerifier without locking out primary chanter', async () => {
    const makeUnit = (idx: number) => {
      const v = new Float32Array(192);
      v[idx] = 1;
      return v;
    };
    const targetEmb = makeUnit(5);
    const wrongEmb = makeUnit(61);
    let runnerCalls = 0;
    let activeEmb = targetEmb;

    const sv = new SpeakerVerifier(async () => {
      runnerCalls += 1;
      return activeEmb.slice();
    });

    // Enroll on a dynamic speech-like multi-frequency sweep (high CMN variance & spectral flux)
    const enrollLen = Math.round(1.6 * CAMPPLUS_SAMPLE_RATE);
    const enrollPcm = new Float32Array(enrollLen);
    for (let i = 0; i < enrollLen; i++) {
      const t = i / CAMPPLUS_SAMPLE_RATE;
      const mod = 0.5 + 0.5 * Math.sin(2 * Math.PI * 5 * t);
      const fFormant = 500 + 900 * ((Math.floor(t * 6) % 3) / 2);
      enrollPcm[i] = 0.12 * mod * (Math.sin(2 * Math.PI * 160 * t) + 0.7 * Math.sin(2 * Math.PI * fFormant * t));
    }
    sv.pushPcm(enrollPcm);
    expect(await sv.enrollFromFrameRange(0, 80)).toBe(true);
    expect(sv.isEnrolled).toBe(true);

    // Now push a steady, sustained monotone harmonic hum ("ooommm" with constant formant spectrum):
    // CMN collapses temporal variance -> SpeakerVerifier must fail open (gain=1.0) instead of calling runner & rejecting!
    activeEmb = wrongEmb;
    const callsBeforeHum = runnerCalls;
    const humLen = Math.round(1.4 * CAMPPLUS_SAMPLE_RATE);
    const humPcm = new Float32Array(humLen);
    let rng = 1234567;
    for (let i = 0; i < humLen; i++) {
      rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
      const noise = ((rng >>> 0) / 0xffffffff - 0.5) * 0.0016;
      const t = i / CAMPPLUS_SAMPLE_RATE;
      const env = 0.85 + 0.15 * Math.sin(2 * Math.PI * 1.2 * t);
      humPcm[i] =
        noise +
        0.06 * env * (Math.sin(2 * Math.PI * 150 * t) + 0.8 * Math.sin(2 * Math.PI * 450 * t) + 0.4 * Math.sin(2 * Math.PI * 900 * t));
    }
    sv.pushPcm(humPcm);
    await sv.verifyUpToFrame(150);
    expect(sv.latestGain).toBeCloseTo(1.0, 4);
    expect(runnerCalls).toBe(callsBeforeHum);
  });

  it('fails open to 1.0 when an unrefreshed CAM++ rejection gain goes stale (> 1.5 s / 75 frames) so recognizer can never permanently lock out', async () => {
    const targetEmb = new Float32Array(192);
    targetEmb[0] = 10;
    const bgEmb = new Float32Array(192);
    bgEmb[2] = 10;

    let activeEmb = targetEmb;
    const sv = new SpeakerVerifier(async () => activeEmb.slice());

    sv.pushPcm(new Float32Array(Math.round(1.2 * CAMPPLUS_SAMPLE_RATE)).fill(0.05));
    expect(await sv.enrollFromFrameRange(0, 60)).toBe(true);

    // Imposter drops gain to ~0.08 stamped up to frame 110
    activeEmb = bgEmb;
    sv.pushPcm(new Float32Array(Math.round(1.0 * CAMPPLUS_SAMPLE_RATE)).fill(0.04));
    await sv.verifyUpToFrame(110);
    expect(sv.latestGain).toBeLessThanOrEqual(0.10);

    // Within TTL (<= 75 frames past frame 110, e.g. frames 140..159), rejection still holds
    const freshGains = sv.sampleSpeakerGains(140, 20)!;
    expect(freshGains[0]).toBeLessThanOrEqual(0.10);
    expect(freshGains[19]).toBeLessThanOrEqual(0.10);

    // Past TTL (> 75 frames past frame 110, i.e. frame >= 186), unrefreshed low gain fails open to 1.0
    const staleGains = sv.sampleSpeakerGains(180, 15)!;
    expect(staleGains[5]).toBeLessThanOrEqual(0.10); // frame 185 (age = 75)
    expect(staleGains[6]).toBeCloseTo(1.0, 5); // frame 186 (age = 76 > 75)
    expect(staleGains[14]).toBeCloseTo(1.0, 5); // frame 194
  });
});


