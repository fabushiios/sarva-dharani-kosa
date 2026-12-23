import { describe, expect, it } from 'vitest';

import { getMandarinPinyinsForChar } from '../../src/core/chanting/chantingAlignmentEngine';
import { fbankFrameCount, computeKaldiFbank } from '../../src/core/chanting/phonetic/kaldiFbank';
import {
  PHONE_CLASS_COUNT,
  PHONE_CLASS_LABELS,
  PhoneClass,
  ZIPA_VOCAB_SIZE,
  tokenId,
  tokenMatrixToClassMatrix,
} from '../../src/core/chanting/phonetic/phoneInventory';
import { PhoneticChantSession } from '../../src/core/chanting/phonetic/phoneticChantSession';
import {
  compileIastSyllable,
  compileSyllablePronunciation,
  parseModernPhonetic,
  type LexiconSyllableInput,
  type PronVariant,
} from '../../src/core/chanting/phonetic/pronunciationLexicon';
import { scoreLinePronunciation } from '../../src/core/chanting/phonetic/pronunciationScorer';
import { buildRecitationGraph } from '../../src/core/chanting/phonetic/recitationGraph';
import { StreamingRecitationTracker } from '../../src/core/chanting/phonetic/streamingRecitationTracker';

const classSig = (v: PronVariant) => v.phones.map((p) => PHONE_CLASS_LABELS[p.cls]).join('');

/** Builds a synthetic ZIPA token log-prob matrix: one spike frame per token, blanks between. */
function synthTokens(tokens: string[], opts: { lead?: number; gap?: number; tail?: number } = {}) {
  const lead = opts.lead ?? 5;
  const gap = opts.gap ?? 3;
  const tail = opts.tail ?? 20;
  const rows: Float32Array[] = [];
  const blankRow = () => {
    const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-12);
    r[0] = -0.01;
    return r;
  };
  for (let i = 0; i < lead; i++) rows.push(blankRow());
  for (const t of tokens) {
    const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-12);
    r[0] = -4;
    r[tokenId(t)] = -0.03;
    rows.push(r, Float32Array.from(r));
    for (let i = 0; i < gap; i++) rows.push(blankRow());
  }
  for (let i = 0; i < tail; i++) rows.push(blankRow());
  const out = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
  rows.forEach((r, i) => out.set(r, i * ZIPA_VOCAB_SIZE));
  return { data: out, numFrames: rows.length };
}

const syl = (iast: string, phonetic: string, classical: string): LexiconSyllableInput => ({
  iastRaw: iast,
  modernCoreChars: [],
  modernSubChars: [],
  modernRaw: phonetic,
  classicalChars: Array.from(classical),
});

const KOTINAM = [syl('ko', '果', '句'), syl('ṭī', '蒂', '致'), syl('nāṃ', '南', '南')];
const NAMO = [syl('na', '拿', '曩'), syl('mo', '摩', '謨'), syl('lo', '洛', '路'), syl('ke', '给', '計')];

describe('phonetic lexicon', () => {
  it('compiles IAST syllables into coarse phone classes with optional codas', () => {
    expect(compileIastSyllable('ṭī').map(classSig)).toContain('ti');
    const nam = compileIastSyllable('nāṃ').map(classSig);
    expect(nam).toEqual(expect.arrayContaining(['nam', 'nan', 'na']));
    const kr = compileIastSyllable('kṛ').map(classSig);
    expect(kr[0]).toBe('kli');
    expect(kr).toContain('ki');
  });

  it('keeps ₍sub₎ initials in written order', () => {
    expect(parseModernPhonetic('₍希₎啦')).toEqual([
      { ch: '希', sub: true },
      { ch: '啦', sub: false },
    ]);
    const pron = compileSyllablePronunciation(syl('śrā', '₍希₎啦', '室囉'), getMandarinPinyinsForChar);
    const sigs = pron.variants.map(classSig);
    expect(sigs).toContain('sla');
    expect(sigs).toContain('la');
    expect(sigs).not.toContain('las');
  });

  it('maps Chinese characters through Mandarin pinyin (达 -> t a)', () => {
    const pron = compileSyllablePronunciation(
      { iastRaw: '', modernCoreChars: [], modernSubChars: [], classicalChars: ['达'] },
      getMandarinPinyinsForChar
    );
    expect(pron.variants.map(classSig)).toContain('ta');
  });
});

describe('fbank', () => {
  it('produces 100 frames per second (snip_edges=false)', () => {
    expect(fbankFrameCount(16000)).toBe(100);
    const { numFrames, data } = computeKaldiFbank(new Float32Array(8000).map((_, i) => Math.sin(i / 5) * 0.1));
    expect(numFrames).toBe(50);
    expect(data.length).toBe(50 * 80);
    expect(Number.isFinite(data[123])).toBe(true);
  });
});

describe('recitation graph + streaming tracker', () => {
  const prons = KOTINAM.map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));
  const dec = prons.map((p) => ({
    variants: p.variants.map((v) => ({ classes: v.phones.map((ph) => ph.cls), cost: v.cost })),
  }));

  it('builds per-syllable junction layout', () => {
    const g = buildRecitationGraph(dec);
    expect(g.numSyllables).toBe(3);
    expect(g.sylStart.length).toBe(5);
    expect(g.sylStart[4]).toBe(g.numStates);
  });

  const feed = (tokens: string[]) => {
    const g = buildRecitationGraph(dec);
    const tracker = new StreamingRecitationTracker(g);
    const { data, numFrames } = synthTokens(tokens);
    const cls = tokenMatrixToClassMatrix(data, numFrames);
    // stream in 16-frame hops, committing everything older than the hop
    let upd = tracker.ingest(0, new Float32Array(0), 0, 0);
    for (let f = 0; f < numFrames; f += 16) {
      const n = Math.min(16, numFrames - f);
      upd = tracker.ingest(f, cls.subarray(f * PHONE_CLASS_COUNT, (f + n) * PHONE_CLASS_COUNT), n, f + n);
    }
    return upd;
  };

  it('advances through a correctly chanted line', () => {
    expect(feed(['k', 'o', 't', 'i', 'n', 'a', 'm']).completed).toBe(3);
  });

  it('does not advance on unrelated speech', () => {
    expect(feed(['f', 'u', 'ʃ', 'ə', 'v', 'u', 'f', 'ə']).completed).toBeLessThanOrEqual(1);
  });

  it('recovers after a mispronounced middle syllable when followed by clean syllables', () => {
    const namoProns = NAMO.map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));
    const namoDec = namoProns.map((p) => ({
      variants: p.variants.map((v) => ({ classes: v.phones.map((ph) => ph.cls), cost: v.cost })),
    }));
    const g = buildRecitationGraph(namoDec);
    const tracker = new StreamingRecitationTracker(g);
    const { data, numFrames } = synthTokens(['n', 'a', 'f', 'u', 'l', 'o', 'k', 'e']);
    const cls = tokenMatrixToClassMatrix(data, numFrames);
    let upd = tracker.ingest(0, new Float32Array(0), 0, 0);
    for (let f = 0; f < numFrames; f += 16) {
      const n = Math.min(16, numFrames - f);
      upd = tracker.ingest(f, cls.subarray(f * PHONE_CLASS_COUNT, (f + n) * PHONE_CLASS_COUNT), n, f + n);
    }
    expect(upd.completed).toBe(4);
  });

  it('advances cleanly through repeated identical phrases (prabhe prabhe / 普啦贝 普啦贝) without stalling', () => {
    const prabhePrabhe = [
      syl('pra', '普啦', '鉢囉'),
      syl('bhe', '贝', '陛'),
      syl('pra', '普啦', '鉢囉'),
      syl('bhe', '贝', '陛'),
    ];
    const repProns = prabhePrabhe.map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));
    const repDec = repProns.map((p) => ({
      variants: p.variants.map((v) => ({ classes: v.phones.map((ph) => ph.cls), cost: v.cost })),
    }));
    const g = buildRecitationGraph(repDec);
    const tracker = new StreamingRecitationTracker(g);
    // First "prabhe", then a short pause, then second "prabhe"
    const part1 = synthTokens(['p', 'r', 'a', 'b', 'e'], { lead: 4, gap: 2, tail: 14 });
    const part2 = synthTokens(['p', 'r', 'a', 'b', 'e'], { lead: 4, gap: 2, tail: 16 });
    const totalFrames = part1.numFrames + part2.numFrames;
    const data = new Float32Array(totalFrames * ZIPA_VOCAB_SIZE);
    data.set(part1.data, 0);
    data.set(part2.data, part1.data.length);
    const cls = tokenMatrixToClassMatrix(data, totalFrames);
    let upd = tracker.ingest(0, new Float32Array(0), 0, 0);
    for (let f = 0; f < totalFrames; f += 4) {
      const n = Math.min(4, totalFrames - f);
      // Simulate uncommitted 1s tail so provisional decode is exercised across the repeat
      const commitBefore = Math.max(0, f + n - 50);
      upd = tracker.ingest(f, cls.subarray(f * PHONE_CLASS_COUNT, (f + n) * PHONE_CLASS_COUNT), n, commitBefore);
    }
    expect(upd.completed).toBe(4);
  });
});

describe('pronunciation scorer', () => {
  const prons = KOTINAM.map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));

  it('rates a correct line as good', () => {
    const { data, numFrames } = synthTokens(['k', 'o', 'ʈ', 'i', 'ː', 'n', 'a', 'ː', 'm']);
    const score = scoreLinePronunciation({ syllables: prons, tokenLogProbs: data, numFrames });
    expect(score.syllables.map((s) => s.status)).toEqual(['good', 'good', 'good']);
    expect(score.overall).toBeGreaterThan(80);
  });

  it('flags a substituted syllable', () => {
    const { data, numFrames } = synthTokens(['k', 'o', 'f', 'u', 'n', 'a', 'ː', 'm']);
    const score = scoreLinePronunciation({ syllables: prons, tokenLogProbs: data, numFrames });
    expect(['poor', 'missed']).toContain(score.syllables[1].status);
    expect(score.syllables[0].status).toBe('good');
    expect(score.syllables[2].status).toBe('good');
  });

  it('reports a retroflex miss only under the strict Sanskrit standard', () => {
    const { data, numFrames } = synthTokens(['k', 'o', 't', 'i', 'n', 'a', 'm']);
    const loose = scoreLinePronunciation({ syllables: prons, tokenLogProbs: data, numFrames });
    const strict = scoreLinePronunciation({
      syllables: prons,
      tokenLogProbs: data,
      numFrames,
      standard: 'sanskrit-strict',
    });
    expect(loose.syllables[1].issues.some((i) => i.kind === 'retroflex')).toBe(false);
    expect(strict.syllables[1].issues.some((i) => i.kind === 'retroflex')).toBe(true);
  });
});

describe('phonetic chant session', () => {
  it('emits line completion and a line score', () => {
    const completed: number[] = [];
    const scored: number[] = [];
    const session = new PhoneticChantSession([KOTINAM, NAMO], getMandarinPinyinsForChar, {
      onLineCompleted: (e) => completed.push(e.lineIdx),
      onLineScored: (e) => scored.push(e.lineIdx),
    });
    const { data, numFrames } = synthTokens(['k', 'o', 't', 'i', 'n', 'a', 'm'], { tail: 40 });
    for (let f = 0; f < numFrames; f += 16) {
      const n = Math.min(16, numFrames - f);
      session.ingest({
        startFrame: f,
        numFrames: n,
        tokenLogProbs: data.slice(f * ZIPA_VOCAB_SIZE, (f + n) * ZIPA_VOCAB_SIZE),
        commitBefore: f + n,
        inferenceMs: 0,
        audioEndFrame: f + n,
      });
    }
    session.finish();
    expect(completed).toEqual([0]);
    expect(scored).toEqual([0]);
    expect(session.line).toBe(1);
  });

  it('re-decodes buffered posteriors cleanly across replaceLines', () => {
    const completed: string[] = [];
    const session = new PhoneticChantSession(
      [KOTINAM, NAMO],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completed.push(e.lineTag) },
      { disableScoring: true },
      ['line-0', 'line-1']
    );
    // Chant KOTINAM followed immediately by NAMO in one continuous stream
    const { data, numFrames } = synthTokens(
      ['k', 'o', 't', 'i', 'n', 'a', 'm', 'n', 'a', 'm', 'o', 'l', 'o', 'k', 'e'],
      { tail: 30 }
    );
    let replaced = false;
    for (let f = 0; f < numFrames; f += 16) {
      const n = Math.min(16, numFrames - f);
      session.ingest({
        startFrame: f,
        numFrames: n,
        tokenLogProbs: data.slice(f * ZIPA_VOCAB_SIZE, (f + n) * ZIPA_VOCAB_SIZE),
        commitBefore: f + n,
        inferenceMs: 0,
        audioEndFrame: f + n,
      });
      if (!replaced && completed.includes('line-0')) {
        replaced = true;
        // Rotate window onto NAMO (re-decoding from currentLineEntryFrame)
        session.replaceLines([NAMO], ['line-1'], session.currentLineEntryFrame);
      }
    }
    expect(completed).toEqual(['line-0', 'line-1']);
  });

  it('exposes the class inventory used by the tracker', () => {
    expect(PHONE_CLASS_COUNT).toBe(17);
    expect(PhoneClass.Blank).toBe(0);
  });
});

describe('streaming resampler (48 kHz -> 16 kHz)', () => {
  it('downsamples 48 kHz sine wave to 16 kHz without corrupting frequency or length', async () => {
    const { StreamingResampler16k } = await import('../../src/services/chanting/phoneticChantingEngine');
    const rs = new StreamingResampler16k(48000);
    // 0.5 s of 440 Hz sine wave at 48 kHz, pushed in 128-sample AudioWorklet chunks
    const totalIn = 24000;
    const chunks: Float32Array[] = [];
    for (let i = 0; i < totalIn; i += 128) {
      const len = Math.min(128, totalIn - i);
      const buf = new Float32Array(len);
      for (let j = 0; j < len; j++) buf[j] = Math.sin((2 * Math.PI * 440 * (i + j)) / 48000);
      chunks.push(rs.process(buf));
    }
    const totalOut = chunks.reduce((s, c) => s + c.length, 0);
    // Expect ~8000 samples (minus filter half-width of ~24 samples)
    expect(totalOut).toBeGreaterThan(7940);
    expect(totalOut).toBeLessThanOrEqual(8000);
    // Verify 440 Hz tone energy via zero-crossing count in the steady middle region
    const merged = new Float32Array(totalOut);
    let off = 0;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.length;
    }
    let crossings = 0;
    for (let i = 500; i < 4500; i++) {
      if (merged[i - 1] <= 0 && merged[i] > 0) crossings++;
    }
    // 4000 samples at 16 kHz = 0.25 s -> 440 * 0.25 = 110 rising zero crossings
    expect(crossings).toBeGreaterThanOrEqual(108);
    expect(crossings).toBeLessThanOrEqual(112);
  });
});
