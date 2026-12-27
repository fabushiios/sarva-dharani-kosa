import { recoverProgress } from '../../src/core/chanting/phonetic/programmaticRecovery';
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

describe('Programmatic weak-onset recovery', () => {
  const ending = words.slice(-2).map(([iastRaw, modernRaw]) =>
    compileSyllablePronunciation({ iastRaw, modernRaw, modernCoreChars: [],
      modernSubChars: [], classicalChars: [] }, getMandarinPinyinsForChar));
  function progress(symbols: string, speech = 1, targets = ending) {
    const size = symbols.length * 3;
    const lp = new Float32Array(size * ZIPA_VOCAB_SIZE).fill(-15);
    for (let f = 0; f < size; f++) {
      const id = f % 3 === 0 ? tokenId(symbols[f / 3]) : 0;
      lp[f * ZIPA_VOCAB_SIZE + id] = -0.01;
    }
    return recoverProgress(lp, new Float32Array(size).fill(speech), targets, true);
  }
  it('accepts distinct vowel nuclei separated by a stop even when the first onset was lost', () => {
    expect(progress('uka')).toBe(2);
  });
  it('rejects repeated nasal endings, reversed vowels, sustained vowels and gated speech', () => {
    expect(progress('ʋuma')).toBe(0);
    expect(progress('mavamavupa')).toBe(0);
    expect(progress('aku')).toBe(0);
    expect(progress('puuuu')).toBe(0);
    expect(progress('puta', 0)).toBe(0);
  });
  it('preserves a voiced glide after a weak stop in quiet recitation', () => {
    const targets = ['tve', 'bhyaḥ'].map(iastRaw => compileSyllablePronunciation({
      iastRaw, modernCoreChars: [], modernSubChars: [], classicalChars: [],
    }, getMandarinPinyinsForChar));
    expect(progress('ʋeia', 1, targets)).toBe(2);
    expect(progress('ʋeia', 0, targets)).toBe(0);
  });
});
