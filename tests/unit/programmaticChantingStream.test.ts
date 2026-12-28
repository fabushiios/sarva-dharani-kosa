import { describe, expect, it } from 'vitest';
import { getMandarinPinyinsForChar, type ChantingLineTarget } from '../../src/core/chanting/chantingAlignmentEngine';
import { DEFAULT_ACOUSTIC_SPEECH_GATE_CONFIG as gate } from '../../src/core/chanting/phonetic/acousticSpeechGate';
import { ProgrammaticPhoneRecognizer } from '../../src/core/chanting/phonetic/programmaticPhoneRecognizer';
import { TrackPhone, ZIPA_VOCAB_SIZE, tokenId } from '../../src/core/chanting/phonetic/phoneInventory';
import { compileSyllablePronunciation } from '../../src/core/chanting/phonetic/pronunciationLexicon';
import { scoreLinePronunciation } from '../../src/core/chanting/phonetic/pronunciationScorer';
import { ProgrammaticChantingEngine } from '../../src/services/chanting/programmaticChantingEngine';

const words = [
  ['na', '拿'], ['maḥ', '玛₍赫₎'], ['sar', '萨₍尔₎'], ['va', '瓦'], ['bud', '布'], ['dha', '达'],
];
const target: ChantingLineTarget = {
  segmentKey: 'opening', verseIdx: 0, segmentIdx: 0, segmentCount: 1, trackingMode: 'syllable',
  units: words.map(([iast, phonetic], ordinal) => ({
    ordinal, sylIndex: ordinal + 1, weight: 'laghu',
    iastRaw: iast, iastNorm: iast, corePinyins: [], subPinyins: [],
    classicalChars: [], modernCoreChars: [], modernSubChars: [],
    displayByLayer: { iast, phonetic, siddham: '', devanagari: '', meaning: '', classical: '' },
  })),
};

function runChunks(samples: Float32Array, block: number, rate: number) {
  const clock: number[] = [];
  const errors: string[] = [];
  const engine = new ProgrammaticChantingEngine({
    onProgress: p => {
      clock.push(p.audioMs);
      expect(p.globalCompleted).toBe(0);
    },
    onError: message => errors.push(message),
    onLineCompleted: () => errors.push('silence advanced a line'),
    onLineScored: () => errors.push('silence produced a score'),
  });
  engine.start([target], rate);
  for (let i = 0; i < samples.length; i += block) engine.pushPcm(samples.subarray(i, i + block));
  engine.dispose();
  expect(errors).toEqual([]);
  return clock;
}

describe('Programmatic chanting on a live microphone clock', () => {
  it.each([16000, 44100, 48000])('uses the same stable hop grid at %i Hz for uneven and batched input', rate => {
    const samples = new Float32Array(rate / 2);
    samples[rate / 4] = 0.58;
    const baseline = runChunks(samples, 128, rate);
    expect(baseline).toHaveLength(12);
    expect(runChunks(samples, 2048, rate)).toEqual(baseline);
    expect(runChunks(samples, samples.length, rate)).toEqual(baseline);
  });

  it('does not commit a stop closure before the following speech burst can protect it', () => {
    const rec = new ProgrammaticPhoneRecognizer();
    rec.pushPcm(new Float32Array(320 * 20 + 120));
    const chunk = rec.step()!;
    expect(chunk.audioEndFrame).toBe(20);
    expect(chunk.commitBefore).toBeLessThanOrEqual(20 - gate.onsetLookaheadFrames - gate.minBurstFrames + 1);
    const tail = rec.step(true)!;
    expect(tail.startFrame).toBe(chunk.commitBefore);
    expect(tail.commitBefore).toBe(20);
  });

  it('scores the sounded visarga in maḥ / 玛₍赫₎ as part of a single unit', () => {
    const pron = compileSyllablePronunciation({
      iastRaw: 'maḥ', modernCoreChars: ['玛'], modernSubChars: ['赫'],
      modernRaw: '玛₍赫₎', classicalChars: [],
    }, getMandarinPinyinsForChar);
    for (const source of ['iast', 'phonetic'] as const) {
      const paths = pron.variantsBySource![source].map(v => v.phones.map(p => p.track));
      expect(paths).toContainEqual([TrackPhone.M, TrackPhone.A, TrackPhone.H, TrackPhone.A]);
      expect(paths).toContainEqual([TrackPhone.M, TrackPhone.A]);
      expect(paths).not.toContainEqual([TrackPhone.M, TrackPhone.A, TrackPhone.A]);
    }
    const rows: Float32Array[] = [];
    for (const sym of ['m', 'a', 'x', 'a']) {
      for (const id of [0, tokenId(sym), tokenId(sym), 0]) {
        const row = new Float32Array(ZIPA_VOCAB_SIZE).fill(-12);
        row[id] = -0.01;
        rows.push(row);
      }
    }
    const lp = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
    rows.forEach((row, i) => lp.set(row, i * ZIPA_VOCAB_SIZE));
    for (const standard of ['modern', 'iast'] as const) {
      const score = scoreLinePronunciation({
        syllables: [pron], tokenLogProbs: lp, numFrames: rows.length, standard,
      });
      expect(score.syllables).toHaveLength(1);
      expect(score.syllables[0].status).toBe('good');
    }
  });
});

describe('ProgrammaticPhoneRecognizer v4 gain-invariance and neural VAD gating', () => {
  it('stays volume-invariant across quiet and loud speech scales and keeps silence/noise gated', () => {
    const sr = 16000;
    const base = new Float32Array(sr);
    for (let i = Math.floor(0.2 * sr); i < Math.floor(0.7 * sr); i++) {
      const t = i / sr;
      const env = Math.min(1, (i - 0.2 * sr) / 240, (0.7 * sr - i) / 240);
      base[i] =
        0.10 *
        env *
        (0.55 * Math.sin(2 * Math.PI * 160 * t) +
          0.9 * Math.sin(2 * Math.PI * 750 * t) +
          0.5 * Math.sin(2 * Math.PI * 1250 * t));
    }

    const runAtScale = (scale: number) => {
      const pcm = Float32Array.from(base, (v) => v * scale);
      const rec = new ProgrammaticPhoneRecognizer({ noiseDefense: 'quiet', bypassSpeechGate: true });
      rec.pushPcm(pcm);
      return rec.step(true)!;
    };

    const quietCh = runAtScale(0.35);
    const loudCh = runAtScale(2.5);
    expect(quietCh.numFrames).toBe(50);
    expect(loudCh.numFrames).toBe(50);

    // Gain-invariant 2-channel normalization keeps posteriors closely aligned across 7x amplitude swing!
    let meanL1 = 0;
    let count = 0;
    for (let f = 15; f < 32; f++) {
      for (let v = 0; v < ZIPA_VOCAB_SIZE; v++) {
        const p1 = Math.exp(quietCh.tokenLogProbs[f * ZIPA_VOCAB_SIZE + v]);
        const p2 = Math.exp(loudCh.tokenLogProbs[f * ZIPA_VOCAB_SIZE + v]);
        meanL1 += Math.abs(p1 - p2);
      }
      count++;
    }
    expect(meanL1 / count).toBeLessThan(0.25);

    // Digital silence & steady low-level white noise remain pure <blk>
    const silRec = new ProgrammaticPhoneRecognizer();
    const noise = new Float32Array(sr);
    let seed = 42;
    for (let i = 0; i < noise.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      noise[i] = (seed / 4294967296 - 0.5) * 0.004;
    }
    silRec.pushPcm(noise);
    const noiseCh = silRec.step(true)!;
    for (let f = 0; f < noiseCh.numFrames; f++) {
      expect(noiseCh.tokenLogProbs[f * ZIPA_VOCAB_SIZE]).toBeGreaterThan(-0.08);
    }
  });

  it('keeps closed-lip nasal murmur calibration bit-exact across chunking and inert on bright oral vowels', () => {
    const sr = 16000;
    const pcm = new Float32Array(sr);
    // Bright open vowel (F1=700 Hz, F2=1200 Hz -> energy dominated >500 Hz) for 0.35 s, followed by silence
    for (let i = Math.floor(0.15 * sr); i < Math.floor(0.50 * sr); i++) {
      const t = i / sr;
      const env = Math.min(1, (i - 0.15 * sr) / 240, (0.50 * sr - i) / 240);
      pcm[i] =
        0.09 *
        env *
        (0.25 * Math.sin(2 * Math.PI * 160 * t) +
          0.95 * Math.sin(2 * Math.PI * 720 * t) +
          0.65 * Math.sin(2 * Math.PI * 1240 * t));
    }
    const runChunked = (hop: number) => {
      const rec = new ProgrammaticPhoneRecognizer({ noiseDefense: 'auto' });
      const rows = new Float32Array(50 * ZIPA_VOCAB_SIZE);
      for (let i = 0; i < pcm.length; i += hop) {
        rec.pushPcm(pcm.subarray(i, Math.min(pcm.length, i + hop)));
        const ch = rec.step(false);
        if (ch) rows.set(ch.tokenLogProbs, ch.startFrame * ZIPA_VOCAB_SIZE);
      }
      const fin = rec.step(true);
      if (fin) rows.set(fin.tokenLogProbs, fin.startFrame * ZIPA_VOCAB_SIZE);
      return rows;
    };
    const batch = runChunked(pcm.length);
    const stream = runChunked(640);
    let maxDiff = 0;
    for (let i = 0; i < batch.length; i++) {
      const d = Math.abs(batch[i] - stream[i]);
      if (d > maxDiff) maxDiff = d;
    }
    expect(maxDiff).toBeLessThan(1e-5);
    // No frame of a pure bright oral vowel + silence should falsely emit a strong nasal (>0.35)
    const idM = tokenId('m');
    const idN = tokenId('n');
    const idNg = tokenId('ŋ');
    for (let f = 0; f < 50; f++) {
      const b = f * ZIPA_VOCAB_SIZE;
      const pNasal = Math.exp(batch[b + idM]) + Math.exp(batch[b + idN]) + Math.exp(batch[b + idNg]);
      expect(pNasal).toBeLessThan(0.35);
    }
  });
});
