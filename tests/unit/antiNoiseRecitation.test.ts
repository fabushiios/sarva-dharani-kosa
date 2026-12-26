import { describe, expect, it } from 'vitest';
import { getMandarinPinyinsForChar } from '../../src/core/chanting/chantingAlignmentEngine';
import {
  PHONE_CLASS_COUNT,
  PhoneClass,
  TOKEN_CLASS,
  ZIPA_VOCAB_SIZE,
  tokenId,
  tokenMatrixToClassMatrix,
} from '../../src/core/chanting/phonetic/phoneInventory';
import {
  compileSyllablePronunciation,
  type LexiconSyllableInput,
} from '../../src/core/chanting/phonetic/pronunciationLexicon';
import { buildRecitationGraph, type DecoderSyllable } from '../../src/core/chanting/phonetic/recitationGraph';
import {
  StreamingRecitationTracker,
  VAD_BLANK_FLOOR_LOGPROB,
  VAD_NON_BLANK_FLOOR_LOGPROB,
  applySpeechMaskToClassMatrix,
} from '../../src/core/chanting/phonetic/streamingRecitationTracker';

const LINE_SYLS: LexiconSyllableInput[] = [
  { iastRaw: 'na', modernCoreChars: ['拿'], modernSubChars: [], classicalChars: ['南'] },
  { iastRaw: 'mo', modernCoreChars: ['摩'], modernSubChars: [], classicalChars: ['無'] },
  { iastRaw: 'ka', modernCoreChars: ['嘎'], modernSubChars: [], classicalChars: ['迦'] },
  { iastRaw: 'ta', modernCoreChars: ['达'], modernSubChars: [], classicalChars: ['多'] },
];

function buildLineGraph() {
  const prons = LINE_SYLS.map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));
  const dec: DecoderSyllable[] = prons.map((p) => ({
    variants: p.variants.map((v) => ({ classes: v.phones.map((ph) => ph.cls), cost: v.cost })),
  }));
  return buildRecitationGraph(dec);
}

function makeFrame(hotToken: string | null, hotProb = 0.92): Float32Array {
  const row = new Float32Array(ZIPA_VOCAB_SIZE);
  if (hotToken === null) {
    row.fill(Math.log(0.02 / (ZIPA_VOCAB_SIZE - 1)));
    row[0] = Math.log(0.98);
  } else {
    const id = tokenId(hotToken);
    const rest = (1 - hotProb) / (ZIPA_VOCAB_SIZE - 1);
    row.fill(Math.log(Math.max(1e-7, rest)));
    row[id] = Math.log(hotProb);
  }
  return row;
}

function packRows(rows: Float32Array[]): { data: Float32Array; numFrames: number } {
  const data = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
  rows.forEach((r, i) => data.set(r, i * ZIPA_VOCAB_SIZE));
  return { data, numFrames: rows.length };
}

function synthChantSequence(tokens: string[], durPerTok: number, gap = 2, lead = 4, tail = 14) {
  const rows: Float32Array[] = [];
  for (let i = 0; i < lead; i++) rows.push(makeFrame(null));
  for (const tok of tokens) {
    for (let d = 0; d < durPerTok; d++) rows.push(makeFrame(tok, 0.92));
    for (let g = 0; g < gap; g++) rows.push(makeFrame(null));
  }
  for (let i = 0; i < tail; i++) rows.push(makeFrame(null));
  return packRows(rows);
}

describe('Layer 4 & Layer 5: Phone inventory cleanup, VAD soft-masking & hardened CTC tracker', () => {
  it('folds cough/click-prone pharyngeal, uvular & implosive IPA tokens into Blank', () => {
    for (const tok of ['χ', 'ħ', 'ʕ', 'ʢ', 'ʡ', 'ʜ', 'q', 'ɢ', 'ɠ', 'ʛ']) {
      expect(TOKEN_CLASS[tokenId(tok)]).toBe(PhoneClass.Blank);
    }
    expect(TOKEN_CLASS[tokenId('k')]).toBe(PhoneClass.K);
    expect(TOKEN_CLASS[tokenId('g')]).toBe(PhoneClass.K);
    expect(TOKEN_CLASS[tokenId('h')]).toBe(PhoneClass.H);
    expect(TOKEN_CLASS[tokenId('x')]).toBe(PhoneClass.H);
  });

  it('applySpeechMaskToClassMatrix is backward-compatible and smoothly masks non-speech frames', () => {
    const { data, numFrames } = packRows([makeFrame('k'), makeFrame('a'), makeFrame('t')]);
    const cls = tokenMatrixToClassMatrix(data, numFrames);

    // Omitted speechProbs -> exact zero-copy no-op
    expect(applySpeechMaskToClassMatrix(cls, undefined, numFrames)).toBe(cls);

    // Frame 0: speechProb 0.0 -> full blank; Frame 1: 0.9 -> unchanged; Frame 2: 0.125 -> halfway
    const probs = new Float32Array([0.0, 0.9, 0.125]);
    const masked = applySpeechMaskToClassMatrix(cls, probs, numFrames);

    expect(masked[0]).toBeCloseTo(VAD_BLANK_FLOOR_LOGPROB, 5);
    expect(masked[PhoneClass.K]).toBeLessThanOrEqual(VAD_NON_BLANK_FLOOR_LOGPROB + 1e-4);

    // Frame 1 preserved bit-for-bit
    for (let c = 0; c < PHONE_CLASS_COUNT; c++) {
      expect(masked[PHONE_CLASS_COUNT + c]).toBe(cls[PHONE_CLASS_COUNT + c]);
    }

    // Frame 2 strictly more blank-like than original, less attenuated than frame 0
    expect(masked[2 * PHONE_CLASS_COUNT]).toBeGreaterThan(cls[2 * PHONE_CLASS_COUNT]);
    expect(masked[2 * PHONE_CLASS_COUNT + PhoneClass.T]).toBeLessThan(cls[2 * PHONE_CLASS_COUNT + PhoneClass.T]);

    // Non-finite speechProb safely defaults to 1.0 (no NaNs)
    const bad = applySpeechMaskToClassMatrix(cls, new Float32Array([NaN, Infinity, -Infinity]), numFrames);
    for (let i = 0; i < bad.length; i++) expect(Number.isFinite(bad[i])).toBe(true);
  });

  it('rejects synthetic mouse clicks (1-frame consonant spikes) even under worst-case speechProb=1.0', () => {
    const g = buildLineGraph();
    const tracker = new StreamingRecitationTracker(g);
    const rows: Float32Array[] = [];
    for (let i = 0; i < 6; i++) rows.push(makeFrame(null));
    // Repeated 1-frame (20 ms) clicks hitting k / t / p spaced by pauses
    for (const clickTok of ['k', 't', 'p', 'k', 't']) {
      rows.push(makeFrame(clickTok, 0.95));
      for (let i = 0; i < 12; i++) rows.push(makeFrame(null));
    }
    const { data, numFrames } = packRows(rows);
    const cls = tokenMatrixToClassMatrix(data, numFrames);
    const upd = tracker.ingest(0, cls, numFrames, numFrames);
    expect(upd.completed).toBe(0);
  });

  it('rejects cough bursts with low speechProb and blocks silentTail override', () => {
    const g = buildLineGraph();
    const tracker = new StreamingRecitationTracker(g);
    const rows: Float32Array[] = [];
    const probs: number[] = [];

    // Lead silence
    for (let i = 0; i < 5; i++) {
      rows.push(makeFrame(null));
      probs.push(0.02);
    }
    // Simulated cough burst (12 frames of χ, ħ, k, h, a) with low fused speechProb [0.04..0.16]
    const coughToks = ['χ', 'ħ', 'k', 'k', 'h', 'h', 'a', 'a', 'χ', 'h', 'k', 'a'];
    for (let i = 0; i < coughToks.length; i++) {
      rows.push(makeFrame(coughToks[i], 0.90));
      probs.push(0.04 + (i % 4) * 0.03);
    }
    // 25 frames (500 ms) trailing silence to test silentTail override
    for (let i = 0; i < 25; i++) {
      rows.push(makeFrame(null));
      probs.push(0.02);
    }

    const { data, numFrames } = packRows(rows);
    const cls = tokenMatrixToClassMatrix(data, numFrames);
    const upd = tracker.ingest(0, cls, numFrames, numFrames, Float32Array.from(probs));
    expect(upd.completed).toBe(0);
  });

  it('rejects steady ambient hum with low speechProb', () => {
    const g = buildLineGraph();
    const tracker = new StreamingRecitationTracker(g);
    const rows: Float32Array[] = [];
    const probs: number[] = [];
    for (let i = 0; i < 60; i++) {
      rows.push(makeFrame(i % 2 === 0 ? 'n' : 'a', 0.65));
      probs.push(0.08);
    }
    const { data, numFrames } = packRows(rows);
    const cls = tokenMatrixToClassMatrix(data, numFrames);
    const upd = tracker.ingest(0, cls, numFrames, numFrames, Float32Array.from(probs));
    expect(upd.completed).toBe(0);
  });

  it('tracks real chanting accurately across slow, normal, and fast speeds with zero regression', () => {
    const tokens = ['n', 'a', 'm', 'o', 'k', 'a', 't', 'a'];
    for (const durPerTok of [2, 4, 8]) {
      const g = buildLineGraph();
      const tracker = new StreamingRecitationTracker(g);
      const { data, numFrames } = synthChantSequence(tokens, durPerTok);
      const cls = tokenMatrixToClassMatrix(data, numFrames);
      const probs = new Float32Array(numFrames).fill(0.90);
      let upd = tracker.ingest(0, new Float32Array(0), 0, 0);
      for (let f = 0; f < numFrames; f += 16) {
        const n = Math.min(16, numFrames - f);
        upd = tracker.ingest(
          f,
          cls.subarray(f * PHONE_CLASS_COUNT, (f + n) * PHONE_CLASS_COUNT),
          n,
          f,
          probs.subarray(f, f + n)
        );
      }
      upd = tracker.ingest(numFrames, new Float32Array(0), 0, numFrames);
      expect(upd.completed).toBe(4);
    }
  });

  it('ignores interleaved clicks and coughs before, during, and after real chanting', () => {
    const g = buildLineGraph();
    const tracker = new StreamingRecitationTracker(g);
    const rows: Float32Array[] = [];
    const probs: number[] = [];

    const pushFrames = (toks: Array<string | null>, prob: number) => {
      for (const t of toks) {
        rows.push(makeFrame(t, 0.92));
        probs.push(prob);
      }
    };

    // Pre-chant mouse click + cough
    pushFrames([null, null, 'k', null, null, 'χ', 'h', 'k', 'a', null, null, null], 0.05);
    // Real syllable 1: na
    pushFrames(['n', 'n', 'a', 'a', null, null], 0.92);
    // Mid-line cough + click
    pushFrames(['k', 't', 'χ', 'h', 'a', null, null, null], 0.08);
    // Real syllables 2..4: mo ka ta
    pushFrames(['m', 'm', 'o', 'o', null, null, 'k', 'k', 'a', 'a', null, null, 't', 't', 'a', 'a'], 0.92);
    // Trailing silence + post-line click
    pushFrames([null, null, null, null, 't', null, null, null, null, null], 0.04);

    const { data, numFrames } = packRows(rows);
    const cls = tokenMatrixToClassMatrix(data, numFrames);
    const upd = tracker.ingest(0, cls, numFrames, numFrames, Float32Array.from(probs));
    expect(upd.completed).toBe(4);
  });

  it('tracks single-frame (20 ms) CTC plosive & short-vowel spikes in "na maḥ sa rva bu ddha"', () => {
    const line: LexiconSyllableInput[] = [
      { iastRaw: 'na', modernCoreChars: ['拿'], modernSubChars: [], classicalChars: ['曩'] },
      { iastRaw: 'maḥ', modernCoreChars: ['玛'], modernSubChars: ['赫'], classicalChars: ['莫'] },
      { iastRaw: 'sa', modernCoreChars: ['萨'], modernSubChars: [], classicalChars: ['薩'] },
      { iastRaw: 'rva', modernCoreChars: ['瓦'], modernSubChars: ['尔'], classicalChars: ['囀'] },
      { iastRaw: 'bu', modernCoreChars: ['布'], modernSubChars: [], classicalChars: ['沒'] },
      { iastRaw: 'ddha', modernCoreChars: ['达'], modernSubChars: [], classicalChars: ['馱'] },
    ];
    const prons = line.map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));
    const g = buildRecitationGraph(
      prons.map((p) => ({
        variants: p.variants.map((v) => ({ classes: v.phones.map((ph) => ph.cls), cost: v.cost })),
      }))
    );
    const seq: Array<string | null> = [
      null, null,
      'n', 'n', 'a', 'a', null, null,
      'm', 'm', 'a', 'a', null, null,
      's', 's', 'a', 'a', null, null,
      'r', 'r', 'v', 'v', 'a', 'a', null, null,
      // Single-frame (20 ms) CTC spikes for plosives b/d and short vowels u/a
      'b', null, 'u', null, null,
      'd', null, 'a', null, null, null, null, null, null, null, null, null, null, null, null,
    ];
    const { data, numFrames } = packRows(seq.map((t) => makeFrame(t, 0.85)));
    const cls = tokenMatrixToClassMatrix(data, numFrames);
    const probs = new Float32Array(numFrames).fill(0.88);
    const tracker = new StreamingRecitationTracker(g);
    const upd = tracker.ingest(0, cls, numFrames, numFrames, probs);
    expect(upd.completed).toBe(6);
  });
});
