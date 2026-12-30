import { describe, expect, it, vi } from 'vitest';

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
        session.replaceLines([NAMO], ['line-1'], session.currentLineEntryFrame);
      }
    }
    expect(completed).toEqual(['line-0', 'line-1']);
  });

  it('recovers without deadlocking on Heart Sutra v2 (sma pañ ca skan dhās) across retries, restarts, Mandarin subscripts, akṣara resyllabification, and 96s chatter', () => {
    const HEART_V2: LexiconSyllableInput[] = [
      syl('sma', '₍斯₎玛', ''),
      syl('pañ', '班', ''),
      syl('ca', '佳', ''),
      syl('skan', '₍斯₎干', ''),
      syl('dhās', '达₍斯₎', ''),
      syl('tāṃś', '当₍希₎', ''),
      syl('ca', '佳', ''),
      syl('sva', '₍斯₎瓦', ''),
      syl('bhā', '巴', ''),
      syl('va', '瓦', ''),
    ];
    const runSession = (tokens: (string | null)[], durPerTok = 2, gap = 1) => {
      const completedLines: number[] = [];
      let lastGlobal = 0;
      const session = new PhoneticChantSession(
        [HEART_V2.slice(0, 5), HEART_V2.slice(5, 10)],
        getMandarinPinyinsForChar,
        {
          onProgress: (p) => {
            lastGlobal = p.globalCompleted;
          },
          onLineCompleted: (e) => completedLines.push(e.lineIdx),
        },
        { disableScoring: true }
      );
      const rows: Float32Array[] = [];
      const blank = () => {
        const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-9);
        r[0] = -0.05;
        return r;
      };
      const confusable: Record<string, string> = {
        t: 'd', d: 't', k: 'g', p: 'b', s: 'ʃ', ɕ: 'ʃ', ʂ: 's',
        a: 'ə', e: 'ɛ', ə: 'e', i: 'ɪ', u: 'ʊ', o: 'ɔ', n: 'ŋ', m: 'n', x: 'h',
      };
      for (const t of tokens) {
        if (t === null) {
          for (let i = 0; i < 6; i++) rows.push(blank());
        } else {
          const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-9);
          r[0] = Math.log(0.25);
          r[tokenId(t)] = Math.log(0.5);
          r[tokenId(confusable[t] || 'ə')] = Math.log(0.14);
          for (let i = 0; i < durPerTok; i++) rows.push(Float32Array.from(r));
          for (let i = 0; i < gap; i++) rows.push(blank());
        }
      }
      const data = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
      rows.forEach((r, i) => data.set(r, i * ZIPA_VOCAB_SIZE));
      for (let f = 0; f < rows.length; f += 2) {
        const n = Math.min(2, rows.length - f);
        session.ingest({
          startFrame: f,
          numFrames: n,
          tokenLogProbs: data.slice(f * ZIPA_VOCAB_SIZE, (f + n) * ZIPA_VOCAB_SIZE),
          commitBefore: Math.max(0, f + n - 38),
          inferenceMs: 0,
          audioEndFrame: f + n,
        });
      }
      return { completedLines, lastGlobal };
    };

    const retryRes = runSession([
      's', 'm', 'a', 'p', 'a', 'n', 't', 'ɕ', 'a',
      null, 't', 'ɕ', 'a', null, 't', 'ɕ', 'a', null, 't', 'ɕ', 'a',
      null, 's', 'k', 'a', 'n', 'd', 'a', 's', null, null,
    ]);
    expect(retryRes.lastGlobal).toBe(5);
    expect(retryRes.completedLines).toEqual([0]);

    const restartRes = runSession([
      's', 'm', 'a', 'p', 'a', 'n', 't', 'ɕ', 'a', null, null,
      's', 'm', 'a', 'p', 'a', 'n', 't', 'ɕ', 'a', 's', 'k', 'a', 'n', 'd', 'a', 's', null, null,
    ]);
    expect(restartRes.lastGlobal).toBe(5);

    const mandarinRes = runSession([
      's', 'ɨ', 'm', 'a', 'p', 'a', 'n', 't', 'ɕ', 'i', 'a', 's', 'ɨ', 'k', 'a', 'n', 't', 'a', 's', 'ɨ', null, null,
    ]);
    expect(mandarinRes.lastGlobal).toBe(5);

    const aksharaRes = runSession([
      's', 'm', 'a', 'p', 'a', null, 'ɲ', 'c', 'a', 's', 'k', 'a', null, 'n', 'd', 'a', 's', null, null,
    ]);
    expect(aksharaRes.lastGlobal).toBe(5);

    const singleAfterPause = runSession([
      's', 'm', 'a', 'p', 'a', 'n', 't', 'ɕ', 'a',
      'f', 'u', 'l', 'o', null, null,
      's', 'k', 'a', 'n', null, null,
    ]);
    expect(singleAfterPause.lastGlobal).toBe(4);

    const chatterBlock = Array.from({ length: 40 }, () => [
      null, 't', 'ɕ', 'i', 'n', 't', 'i', 'e', 'n', 't', 'i', 'e', 'n', 't', 'ɕ', 'i', 't', 'ʂ', 'ə', 'n', 'x', 'a', 'o', null,
    ]).flat();
    const chatterOnly = runSession(['s', 'm', 'a', 'p', 'a', 'n', 't', 'ɕ', 'a', ...chatterBlock]);
    expect(chatterOnly.lastGlobal).toBe(3);

    const chatterThenResume = runSession([
      's', 'm', 'a', 'p', 'a', 'n', 't', 'ɕ', 'a',
      ...chatterBlock,
      's', 'k', 'a', 'n', 'd', 'a', 's', null,
      't', 'a', 'm', 'ʃ', 't', 'ɕ', 'a', 's', 'v', 'a', 'b', 'a', 'v', 'a', null, null,
    ]);
    expect(chatterThenResume.lastGlobal).toBe(10);
    expect(chatterThenResume.completedLines).toEqual([0, 1]);
  });

  it('exposes the class inventory used by the tracker', () => {
    expect(PHONE_CLASS_COUNT).toBe(17);
    expect(PhoneClass.Blank).toBe(0);
  });
});

describe('streaming frontend speed, incremental fbank exactness, hangover, right-pad & adaptive window', () => {
  it('matches full computeKaldiFbank bit-for-bit across overlapping hops, appends exact silence right-pad, and applies trailing hangover', async () => {
    const { ZipaStreamingFrontend, ZIPA_DEFAULT_RIGHT_PAD_FRAMES } = await import(
      '../../src/core/chanting/phonetic/streamingFrontend'
    );
    const { FBANK_SILENCE_VALUE } = await import('../../src/core/chanting/phonetic/kaldiFbank');
    const pcm = new Float32Array(32000);
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = Math.sin(i * 0.08) * 0.25 + Math.cos(i * 0.19) * 0.12;
    }
    let maxDiff = 0;
    let padChecked = 0;
    let captured: Float32Array | null = null;
    let capturedFrames = 0;
    const fe = new ZipaStreamingFrontend(async (feats, numFeatFrames) => {
      captured = feats.slice(0, numFeatFrames * 80);
      capturedFrames = numFeatFrames;
      const numOutFrames = Math.floor((numFeatFrames - 7) / 2);
      const logProbs = new Float32Array(numOutFrames * ZIPA_VOCAB_SIZE).fill(-10);
      for (let f = 0; f < numOutFrames; f++) logProbs[f * ZIPA_VOCAB_SIZE] = 0;
      return { logProbs, numOutFrames };
    });
    const winSamples = Math.round(fe.opts.windowSec * 16000);
    for (let pos = 0; pos < pcm.length; pos += 640) {
      fe.pushPcm(pcm.subarray(pos, Math.min(pcm.length, pos + 640)));
      const ch = await fe.step(false);
      if (ch && captured) {
        const we = ch.audioEndFrame * 320;
        const ws = Math.max(0, we - winSamples);
        const ref = computeKaldiFbank(pcm.subarray(ws, we));
        expect(capturedFrames).toBe(ref.numFrames + ZIPA_DEFAULT_RIGHT_PAD_FRAMES);
        for (let i = 0; i < ref.data.length; i++) {
          const d = Math.abs(ref.data[i] - captured[i]);
          if (d > maxDiff) maxDiff = d;
        }
        for (let i = ref.data.length; i < captured.length; i++) {
          expect(captured[i]).toBeCloseTo(FBANK_SILENCE_VALUE, 5);
        }
        padChecked++;
      }
    }
    expect(maxDiff).toBe(0);
    expect(padChecked).toBeGreaterThan(20);

    let calls = 0;
    const feHang = new ZipaStreamingFrontend(async (_feats, numFeatFrames) => {
      calls += 1;
      const numOutFrames = Math.floor((numFeatFrames - 7) / 2);
      const logProbs = new Float32Array(numOutFrames * ZIPA_VOCAB_SIZE).fill(-10);
      for (let f = 0; f < numOutFrames; f++) logProbs[f * ZIPA_VOCAB_SIZE] = 0;
      return { logProbs, numOutFrames };
    });
    feHang.pushPcm(new Float32Array(3200).map((_, i) => Math.sin(i * 0.2) * 0.2));
    await feHang.step(false);
    calls = 0;
    const sil = new Float32Array(640);
    for (let k = 0; k < 15; k++) {
      feHang.pushPcm(sil);
      await feHang.step(false);
    }
    expect(calls).toBe(6);

    let releaseRunner!: () => void;
    const feRace = new ZipaStreamingFrontend(async (_feats, numFeatFrames) => {
      await new Promise<void>((r) => {
        releaseRunner = r;
      });
      const numOutFrames = Math.floor((numFeatFrames - 7) / 2);
      return { logProbs: new Float32Array(numOutFrames * ZIPA_VOCAB_SIZE), numOutFrames };
    });
    feRace.pushPcm(new Float32Array(2560).fill(0.1));
    const inflight = feRace.step(false);
    feRace.reset();
    releaseRunner();
    expect(await inflight).toBeNull();
    feRace.pushPcm(new Float32Array(640).fill(0.1));
    expect(feRace.hasPendingHop()).toBe(false);
    feRace.pushPcm(new Float32Array(1920).fill(0.1));
    expect(feRace.hasPendingHop()).toBe(true);
  });

  it('never passes < 10 fbank frames to ZIPA Conv2dSubsampling and eliminates the 80 ms right-edge truncation via right-pad', async () => {
    const { ZipaStreamingFrontend, ZIPA_HARD_MIN_FEAT_FRAMES, ZIPA_DEFAULT_RIGHT_PAD_FRAMES } = await import(
      '../../src/core/chanting/phonetic/streamingFrontend'
    );
    const seenFeatFrames: number[] = [];
    const strictZipaConvRunner = async (_feats: Float32Array, numFeatFrames: number) => {
      const h1 = numFeatFrames - 2;
      if (h1 < 3) {
        throw new Error(
          `Name:'/encoder_embed/conv/4/Conv' Status Message: Invalid input shape: {${h1},80}`
        );
      }
      const h2 = Math.floor((h1 - 3) / 2) + 1;
      if (h2 < 3) {
        throw new Error(
          `Name:'/encoder_embed/conv/7/Conv' Status Message: Invalid input shape: {${h2},39}`
        );
      }
      const numOutFrames = h2 - 2;
      seenFeatFrames.push(numFeatFrames);
      const logProbs = new Float32Array(numOutFrames * ZIPA_VOCAB_SIZE).fill(-10);
      for (let f = 0; f < numOutFrames; f++) logProbs[f * ZIPA_VOCAB_SIZE] = 0;
      return { logProbs, numOutFrames };
    };

    const fe = new ZipaStreamingFrontend(strictZipaConvRunner);
    for (let pos = 0; pos < 24000; pos += 320) {
      const chunk = new Float32Array(320);
      for (let i = 0; i < 320; i++) chunk[i] = Math.sin((pos + i) * 0.09) * 0.2;
      fe.pushPcm(chunk);
      if (fe.hasPendingHop()) {
        const out = await fe.step(false);
        expect(out).not.toBeNull();
        expect(out!.startFrame + out!.numFrames).toBe(out!.audioEndFrame);
      }
    }
    expect(seenFeatFrames.length).toBeGreaterThan(20);
    expect(Math.min(...seenFeatFrames)).toBeGreaterThanOrEqual(16 + ZIPA_DEFAULT_RIGHT_PAD_FRAMES);

    for (const microSamples of [320, 640, 960, 1280]) {
      const feMicro = new ZipaStreamingFrontend(strictZipaConvRunner);
      feMicro.pushPcm(new Float32Array(microSamples).fill(0.15));
      expect(feMicro.hasPendingHop()).toBe(false);
      expect(await feMicro.step(false)).toBeNull();
      const flushed = await feMicro.step(true);
      expect(flushed).not.toBeNull();
      expect(flushed!.numFrames).toBe(microSamples / 320);
    }

    const feOverride = new ZipaStreamingFrontend(strictZipaConvRunner, {
      hopSec: 0.04,
      minWindowSec: 0.04,
      rightPadFrames: 0,
    });
    feOverride.pushPcm(new Float32Array(640).fill(0.15));
    expect(feOverride.hasPendingHop()).toBe(false);
    feOverride.pushPcm(new Float32Array(960).fill(0.15));
    expect(feOverride.hasPendingHop()).toBe(true);
    const first = await feOverride.step(false);
    expect(first).not.toBeNull();
    expect(seenFeatFrames[seenFeatFrames.length - 1]).toBeGreaterThanOrEqual(ZIPA_HARD_MIN_FEAT_FRAMES);
  });

  it('adaptively compacts windowSec on slow inference and skips stale intermediate hops with zero frame gaps', async () => {
    const { ZipaStreamingFrontend } = await import('../../src/core/chanting/phonetic/streamingFrontend');
    let delayMs = 155;
    const origDesc = Object.getOwnPropertyDescriptor(performance, 'now');
    const origNow = performance.now.bind(performance);
    let fakeClock = 1000;
    const spyNow = () => fakeClock;
    Object.defineProperty(performance, 'now', { value: spyNow, configurable: true, writable: true });
    try {
      const fe = new ZipaStreamingFrontend(async (_feats, numFeatFrames) => {
        fakeClock += delayMs;
        const numOutFrames = Math.floor((numFeatFrames - 7) / 2);
        const logProbs = new Float32Array(numOutFrames * ZIPA_VOCAB_SIZE).fill(-10);
        for (let f = 0; f < numOutFrames; f++) logProbs[f * ZIPA_VOCAB_SIZE] = 0;
        return { logProbs, numOutFrames };
      });
      expect(fe.activeWindowSec).toBeCloseTo(0.96, 2);
      const loud = new Float32Array(16000).map((_, i) => Math.sin(i * 0.1) * 0.25);
      fe.pushPcm(loud);
      let prevEnd = 0;
      const c1 = await fe.step(false);
      expect(c1).not.toBeNull();
      prevEnd = c1!.startFrame + c1!.numFrames;
      expect(fe.activeWindowSec).toBeCloseTo(0.72, 2);
      const batch = new Float32Array(2560).map((_, i) => Math.sin(i * 0.12) * 0.25);
      fe.pushPcm(batch);
      const c2 = await fe.step(false);
      expect(c2).not.toBeNull();
      expect(c2!.startFrame).toBeLessThanOrEqual(prevEnd);
      expect(c2!.startFrame + c2!.numFrames).toBe(c2!.audioEndFrame);
      delayMs = 50;
      for (let i = 0; i < 6; i++) {
        fe.pushPcm(batch);
        await fe.step(false);
      }
      expect(fe.activeWindowSec).toBeCloseTo(0.96, 2);
    } finally {
      if (origDesc) {
        Object.defineProperty(performance, 'now', origDesc);
      } else {
        Object.defineProperty(performance, 'now', { value: origNow, configurable: true, writable: true });
      }
    }
  });

  it('fills activeFill to 0.95 immediately when bestCompleted leads displayedCompleted during fast chanting', () => {
    const prons = KOTINAM.map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));
    const dec = prons.map((p) => ({
      variants: p.variants.map((v) => ({ classes: v.phones.map((ph) => ph.cls), cost: v.cost })),
    }));
    const g = buildRecitationGraph(dec);
    const tracker = new StreamingRecitationTracker(g, { advanceMarginNats: 50 });
    const { data, numFrames } = synthTokens(['k', 'o'], { lead: 2, gap: 1, tail: 6 });
    const cls = tokenMatrixToClassMatrix(data, numFrames);
    const upd = tracker.ingest(0, cls, numFrames, 0);
    expect(upd.bestCompleted).toBeGreaterThanOrEqual(1);
    expect(upd.completed).toBe(0);
    expect(upd.activeFill).toBeCloseTo(0.95, 2);
  });
});

describe('streaming resampler (48 kHz & 44.1 kHz -> 16 kHz)', () => {
  it('downsamples 48 kHz and 44.1 kHz sine waves to 16 kHz without corrupting frequency or length', async () => {
    const { StreamingResampler16k } = await import('../../src/services/chanting/phoneticChantingEngine');
    for (const sr of [48000, 44100]) {
      const rs = new StreamingResampler16k(sr);
      const totalIn = Math.round(sr * 0.5);
      const chunks: Float32Array[] = [];
      for (let i = 0; i < totalIn; i += 128) {
        const len = Math.min(128, totalIn - i);
        const buf = new Float32Array(len);
        for (let j = 0; j < len; j++) buf[j] = Math.sin((2 * Math.PI * 440 * (i + j)) / sr);
        chunks.push(rs.process(buf));
      }
      const totalOut = chunks.reduce((s, c) => s + c.length, 0);
      expect(totalOut).toBeGreaterThan(7940);
      expect(totalOut).toBeLessThanOrEqual(8010);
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
      expect(crossings).toBeGreaterThanOrEqual(108);
      expect(crossings).toBeLessThanOrEqual(112);
    }
  });
});

describe('zero-wait programmatic default + strict model-download gating in model mode', () => {
  it('runs ProgrammaticPhoneRecognizer end-to-end with zero model download and enforces model readiness in model mode', async () => {
    const { ProgrammaticPhoneRecognizer } = await import(
      '../../src/core/chanting/phonetic/programmaticPhoneRecognizer'
    );
    const rec = new ProgrammaticPhoneRecognizer();
    // Silence produces pure <blk> posteriors
    rec.pushPcm(new Float32Array(1600));
    const silChunk = rec.step(true);
    expect(silChunk).not.toBeNull();
    expect(silChunk!.numFrames).toBe(5);
    expect(silChunk!.tokenLogProbs[0]).toBeGreaterThan(-0.05);

    const { LiveChantingController } = await import('../../src/services/chanting/liveChantingController');
    const errors: string[] = [];
    const ctrl = new LiveChantingController({
      onProgressUpdate: () => {},
      onLineCompleted: () => {},
      onTelemetry: () => {},
      onError: (m) => errors.push(m),
    });
    const res = await ctrl.start({
      target: null,
      totalLinesCount: 1,
      dharaniTitle: '心经',
      recognitionMode: 'model',
      sensitivity: 'balanced',
      videoAspect: '16:9',
      initialVideoFrame: {
        dharaniTitle: '心经',
        sourceBadge: '@GRETIL',
        theme: 'light',
        colorTheme: 'vermilion-indigo',
        activeLayers: ['siddham', 'phonetic'],
        verseNumber: 1,
        totalVerses: 1,
        segmentIdx: 0,
        segmentCount: 1,
        lineTarget: null,
        completedCount: 0,
        activeSyllableFill: 0,
        prevLinesByLayer: {},
        nextLinesByLayer: {},
        recognizedSnippet: '',
        meterLevel: 0,
        waveformBars: [],
        elapsedSec: 0,
      },
    });
    expect(res.ok).toBe(false);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toContain('模型');
    expect(errors[0]).not.toContain('基础跟诵');
  });

  it('enables 开始念诵 immediately in default 程序识别 mode and gates with progress in 模型识别 mode', async () => {
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { ChantingBottomControls } = await import('../../src/components/chanting/ChantingBottomControls');
    const { DEFAULT_CHANTING_SETTINGS } = await import('../../src/core/chanting/chantingAlignmentEngine');
    const baseProps = {
      theme: 'light' as const,
      phase: 'idle' as const,
      settings: DEFAULT_CHANTING_SETTINGS,
      onUpdateSettings: () => {},
      verseNumber: 1,
      totalVerses: 12,
      segmentIdx: 0,
      segmentCount: 1,
      completedSyllables: 0,
      totalSyllables: 5,
      elapsedSec: 0,
      hasRecordedAudio: false,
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
    };

    // Default programmatic mode: zero wait, 开始念诵 enabled immediately!
    const defaultHtml = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        ...baseProps,
        phoneModelStatus: { state: 'idle' },
      })
    );
    expect(defaultHtml).toContain('开始念诵');
    expect(defaultHtml).toContain('程序精准');
    expect(defaultHtml).toContain('程序识别');
    expect(defaultHtml).toContain('模型识别');

    const modelSettings = { ...DEFAULT_CHANTING_SETTINGS, recognitionMode: 'model' as const };

    const loadingHtml = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        ...baseProps,
        settings: modelSettings,
        phoneModelStatus: { state: 'loading', loaded: 35_000_000, total: 70_000_000 },
      })
    );
    expect(loadingHtml).toContain('模型下载中 50%');
    expect(loadingHtml).toContain('disabled=""');
    expect(loadingHtml).not.toContain('基础跟诵');

    const initHtml = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        ...baseProps,
        settings: modelSettings,
        phoneModelStatus: { state: 'loading', loaded: 70_000_000, total: 70_000_000 },
      })
    );
    expect(initHtml).toContain('模型初始化中');
    expect(initHtml).toContain('disabled=""');
    expect(initHtml).not.toContain('基础跟诵');

    const errorHtml = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        ...baseProps,
        settings: modelSettings,
        phoneModelStatus: { state: 'error', message: 'network timeout' },
      })
    );
    expect(errorHtml).toContain('重试下载模型');
    expect(errorHtml).not.toContain('基础跟诵');

    const readyHtml = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        ...baseProps,
        settings: modelSettings,
        phoneModelStatus: { state: 'ready', loadMs: 800 },
      })
    );
    expect(readyHtml).toContain('开始念诵');
    expect(readyHtml).toContain('精准跟诵');
    expect(readyHtml).not.toContain('基础跟诵');
  });

  it('coalesces buffered PCM into a single worker message while inference is in flight (zero IPC queue backlog)', async () => {
    const origWindow = (globalThis as { window?: unknown }).window;
    const origWorker = (globalThis as { Worker?: unknown }).Worker;
    const posted: Array<{ type: string; samples?: Float32Array; gen?: number }> = [];
    let workerInstance: {
      onmessage: ((ev: MessageEvent) => void) | null;
      onerror: ((ev: ErrorEvent) => void) | null;
      postMessage: (msg: { type: string; samples?: Float32Array; gen?: number }) => void;
      terminate: () => void;
    } | null = null;

    class MockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      constructor() {
        workerInstance = this;
      }
      postMessage(msg: { type: string; samples?: Float32Array; gen?: number }) {
        posted.push(msg);
        if (msg.type === 'init') {
          this.onmessage?.({ data: { type: 'ready', loadMs: 10 } } as MessageEvent);
        }
      }
      terminate() {
        // noop
      }
    }

    vi.resetModules();
    try {
      (globalThis as { window?: unknown }).window = { location: { origin: 'https://sarvakosa.com' } };
      (globalThis as { Worker?: unknown }).Worker = MockWorker;

      const mod = await import('../../src/services/chanting/phoneticChantingEngine');
      mod.ensurePhoneRecognizer();
      expect(mod.PhoneticChantingEngine.isReady()).toBe(true);

      const engine = new mod.PhoneticChantingEngine({
        onProgress: () => {},
        onLineCompleted: () => {},
        onLineScored: () => {},
      });
      const dummyTarget = {
        verseIdx: 0,
        segmentIdx: 0,
        segmentKey: 'v0-s0',
        trackingMode: 'syllable' as const,
        units: [
          {
            sylIndex: 0,
            iastRaw: 'na',
            iastNorm: 'na',
            modernCoreChars: ['拿'],
            modernSubChars: [],
            classicalChars: ['曩'],
            displayByLayer: { phonetic: '拿' },
          },
        ],
      };
      expect(engine.start([dummyTarget as never], 16000)).toBe(true);
      const resetMsg = posted.find((m) => m.type === 'reset');
      expect(resetMsg?.gen).toBeDefined();
      const gen = resetMsg!.gen!;

      for (let i = 0; i < 6; i++) {
        engine.pushPcm(new Float32Array(320).fill(0.1));
      }
      const pcmMsgsBeforeReply = posted.filter((m) => m.type === 'pcm');
      expect(pcmMsgsBeforeReply.length).toBe(1);
      expect(pcmMsgsBeforeReply[0].samples?.length).toBe(320);

      workerInstance!.onmessage?.({ data: { type: 'ack', gen } } as MessageEvent);
      const pcmMsgsAfterAck = posted.filter((m) => m.type === 'pcm');
      expect(pcmMsgsAfterAck.length).toBe(2);
      expect(pcmMsgsAfterAck[1].samples?.length).toBe(1600);

      for (let i = 0; i < 3; i++) {
        engine.pushPcm(new Float32Array(320).fill(0.1));
      }
      expect(posted.filter((m) => m.type === 'pcm').length).toBe(2);
      workerInstance!.onmessage?.({
        data: {
          type: 'chunk',
          gen,
          chunk: {
            startFrame: 0,
            numFrames: 0,
            tokenLogProbs: new Float32Array(0),
            commitBefore: 0,
            inferenceMs: 80,
            audioEndFrame: 6,
          },
        },
      } as MessageEvent);
      const pcmMsgsAfterChunk = posted.filter((m) => m.type === 'pcm');
      expect(pcmMsgsAfterChunk.length).toBe(3);
      expect(pcmMsgsAfterChunk[2].samples?.length).toBe(960);

      engine.dispose();
    } finally {
      (globalThis as { window?: unknown }).window = origWindow;
      (globalThis as { Worker?: unknown }).Worker = origWorker;
      vi.resetModules();
    }
  });

  it('never replays previous-line audio or skips 1-syllable lines (oṃ / hūṃ / trūṃ) across window rotation or trailing vowels', () => {
    const v130: LexiconSyllableInput[] = [
      syl('sar', '萨₍尔₎', '薩'),
      syl('va', '瓦', '嚩'),
      syl('sat', '萨', '薩'),
      syl('tvā', '₍特₎瓦', '怛嚩'),
      syl('nāṃ', '南', '難'),
      syl('ca', '佳', '左'),
    ];
    const v131Om: LexiconSyllableInput[] = [syl('oṃ', '嗡', '唵')];
    const v132: LexiconSyllableInput[] = [
      syl('ṛ', '日', '乙'),
      syl('ṣi', '师', '㗚'),
      syl('ga', '嘎', '史'),
      syl('ṇa', '拿', '誐拏'),
      syl('pra', '₍普₎啦', '鉢囉'),
      syl('śas', '沙₍斯₎', '設娑'),
      syl('tā', '达', '跢'),
      syl('ya', '呀', '野'),
    ];
    const v134Hum: LexiconSyllableInput[] = [syl('hūṃ', '吽', '吽')];
    const v135Trum: LexiconSyllableInput[] = [syl('trūṃ', '₍特₎隆', '豽嚕唵')];

    const omPron = compileSyllablePronunciation(v131Om[0], getMandarinPinyinsForChar);
    const omSigs = omPron.variants.map(classSig);
    expect(omSigs).not.toContain('o');
    expect(omSigs).not.toContain('u');
    expect(omSigs).not.toContain('a');
    expect(omSigs).toEqual(expect.arrayContaining(['om', 'on', 'uen', 'un']));

    const buildSeq = (sequence: Array<[string | null, number, number?]>, tail = 40) => {
      const rows: Float32Array[] = [];
      const blank = () => {
        const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-10);
        r[0] = -0.02;
        return r;
      };
      for (let i = 0; i < 6; i++) rows.push(blank());
      for (const [tok, frames, prob = 0.88] of sequence) {
        if (tok === null) {
          for (let i = 0; i < frames; i++) rows.push(blank());
        } else {
          const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-10);
          r[0] = Math.log(1 - prob);
          r[tokenId(tok)] = Math.log(prob);
          for (let i = 0; i < frames; i++) rows.push(Float32Array.from(r));
        }
      }
      for (let i = 0; i < tail; i++) rows.push(blank());
      const out = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
      rows.forEach((r, i) => out.set(r, i * ZIPA_VOCAB_SIZE));
      return { data: out, numFrames: rows.length };
    };
    const tokSeq = (toks: (string | null)[], dur = 1, gap = 1): Array<[string | null, number]> =>
      toks.flatMap((t) =>
        t === null ? ([[null, 4]] as Array<[string | null, number]>) : ([[t, dur], [null, gap]] as Array<[string | null, number]>)
      );

    const allLines = [v130, v131Om, v132, v134Hum, v135Trum];
    const allTags = ['v130', 'v131-om', 'v132', 'v134-hum', 'v135-trum'];
    const runWithRotation = (seq: Array<[string | null, number]>, forceRotateAfterV130: boolean) => {
      const done: string[] = [];
      let rotated = false;
      const session = new PhoneticChantSession(
        allLines,
        getMandarinPinyinsForChar,
        {
          onLineCompleted: (ev) => {
            done.push(ev.lineTag);
            if (forceRotateAfterV130 && !rotated && ev.lineTag === 'v130') {
              rotated = true;
              session.replaceLines(allLines.slice(1), allTags.slice(1), session.currentLineEntryFrame);
            }
          },
        },
        { disableScoring: true },
        allTags
      );
      const { data, numFrames } = buildSeq(seq, 45);
      for (let we = 8; we <= numFrames; we += 2) {
        const startF = Math.max(0, we - 36);
        session.ingest({
          startFrame: startF,
          numFrames: we - startF,
          tokenLogProbs: data.slice(startF * ZIPA_VOCAB_SIZE, we * ZIPA_VOCAB_SIZE),
          commitBefore: Math.max(0, we - 34),
          inferenceMs: 0,
          audioEndFrame: we,
        });
      }
      return { done, currentTag: session.currentTag };
    };

    const sarva130Mandarin = tokSeq(['s', 'a', 'ə', 'ɹ', 'w', 'a', 's', 'a', 't', 'ə', 'w', 'a', 'n', 'a', 'n', 't', 'ɕ', 'i', 'a'], 1, 1);
    const sarva130Sanskrit = tokSeq(['s', 'a', 'r', 'v', 'a', 's', 'a', 't', 'v', 'a', 'n', 'a', 'm', 't', 'ɕ', 'a'], 2, 1);

    expect(runWithRotation(sarva130Mandarin, true)).toEqual({ done: ['v130'], currentTag: 'v131-om' });
    expect(runWithRotation(sarva130Sanskrit, true)).toEqual({ done: ['v130'], currentTag: 'v131-om' });

    expect(runWithRotation([...sarva130Sanskrit, ['o', 3]], false)).toEqual({ done: ['v130'], currentTag: 'v131-om' });
    expect(runWithRotation([...sarva130Sanskrit, ['u', 3]], false)).toEqual({ done: ['v130'], currentTag: 'v131-om' });
    expect(runWithRotation([...sarva130Sanskrit, ['a', 4]], false)).toEqual({ done: ['v130'], currentTag: 'v131-om' });

    expect(runWithRotation([...sarva130Sanskrit, ...tokSeq(['o', 'm'], 2, 1)], true)).toEqual({
      done: ['v130', 'v131-om'],
      currentTag: 'v132',
    });

    const fullChain = runWithRotation(
      [
        ...sarva130Sanskrit,
        [null, 12],
        ...tokSeq(['w', 'ə', 'ŋ'], 2, 1),
        [null, 8],
        ...tokSeq(['r', 'i', 'ʂ', 'i', 'g', 'a', 'n', 'a', 'p', 'r', 'a', 'ʃ', 'a', 's', 't', 'a', 'j', 'a'], 1, 1),
        [null, 8],
        ...tokSeq(['h', 'u', 'm'], 2, 1),
      ],
      true
    );
    expect(fullChain).toEqual({
      done: ['v130', 'v131-om', 'v132', 'v134-hum'],
      currentTag: 'v135-trum',
    });
  });

  it('ZipaStreamingFrontend.markBoundary() isolates post-seek/resume Conformer windows while keeping the global frame clock monotonic', async () => {
    const { ZipaStreamingFrontend } = await import('../../src/core/chanting/phonetic/streamingFrontend');
    const seenFeatLens: number[] = [];
    const fe = new ZipaStreamingFrontend(async (_feats, numFeatFrames) => {
      seenFeatLens.push(numFeatFrames);
      const numOutFrames = Math.floor((numFeatFrames - 7) / 2);
      const logProbs = new Float32Array(numOutFrames * ZIPA_VOCAB_SIZE).fill(-10);
      for (let f = 0; f < numOutFrames; f++) logProbs[f * ZIPA_VOCAB_SIZE] = 0;
      return { logProbs, numOutFrames };
    });

    const tone = new Float32Array(10240).map((_, i) => Math.sin(i * 0.1) * 0.2);
    fe.pushPcm(tone);
    const before = await fe.step(false);
    expect(before).not.toBeNull();
    expect(before!.audioEndFrame).toBe(32);

    fe.markBoundary();
    fe.pushPcm(tone.subarray(0, 640));
    expect(fe.hasPendingHop()).toBe(false);

    fe.pushPcm(tone.subarray(0, 1920));
    expect(fe.hasPendingHop()).toBe(true);
    const after = await fe.step(false);
    expect(after).not.toBeNull();
    expect(after!.startFrame).toBe(32);
    expect(after!.audioEndFrame).toBe(40);
    expect(after!.commitBefore).toBeGreaterThanOrEqual(32);
  });

  it('never stalls on DB1 v13 (2/2) mid-line 1-frame CR-CTC spikes (ṣi=师), mid-await VAD reset, or worker ack races', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { SileroVadFrontend, SILERO_VAD_HOP_SAMPLES } = await import(
      '../../src/core/chanting/phonetic/sileroVad'
    );

    const v13Line: LexiconSyllableInput[] = [
      { iastRaw: 'sid', modernCoreChars: ['悉'], modernSubChars: [], classicalChars: ['悉'] },
      { iastRaw: 'dha', modernCoreChars: ['达'], modernSubChars: [], classicalChars: ['馱'] },
      { iastRaw: 'vi', modernCoreChars: ['维'], modernSubChars: [], classicalChars: ['尾'] },
      { iastRaw: 'dyā', modernCoreChars: ['呀'], modernSubChars: ['地'], classicalChars: ['也'] },
      { iastRaw: 'dhā', modernCoreChars: ['达'], modernSubChars: [], classicalChars: ['䭾'] },
      { iastRaw: 'rar', modernCoreChars: ['啦'], modernSubChars: ['尔'], classicalChars: ['囉'] },
      { iastRaw: 'ṣi', modernCoreChars: ['师'], modernSubChars: [], classicalChars: ['史'] },
      { iastRaw: 'ṇāṃ', modernCoreChars: ['南'], modernSubChars: [], classicalChars: ['喃'] },
    ];
    const v14Line: LexiconSyllableInput[] = [
      { iastRaw: 'śā', modernCoreChars: ['沙'], modernSubChars: [], classicalChars: ['沙'] },
      { iastRaw: 'pā', modernCoreChars: ['巴'], modernSubChars: [], classicalChars: ['波'] },
    ];

    const completed: string[] = [];
    const sess = new PhoneticChantSession(
      [v13Line, v14Line],
      getMandarinPinyinsForChar,
      { onLineCompleted: (e) => completed.push(e.lineTag) },
      { disableScoring: true },
      ['v13-seg-1', 'v14-seg-0']
    );

    const mkSpec = (specs: Array<[string | null, number]>): Float32Array => {
      const rows: Float32Array[] = [];
      for (const [tok, n] of specs) {
        const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-10);
        if (tok === null) {
          r[0] = -0.02;
        } else {
          r[0] = Math.log(0.08);
          r[tokenId(tok)] = Math.log(0.92);
        }
        for (let i = 0; i < n; i++) rows.push(Float32Array.from(r));
      }
      const out = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
      rows.forEach((r, i) => out.set(r, i * ZIPA_VOCAB_SIZE));
      return out;
    };

    let f = 0;
    const feedSpecs = (specs: Array<[string | null, number]>, spVal = 0.95) => {
      const mat = mkSpec(specs);
      const n = mat.length / ZIPA_VOCAB_SIZE;
      const sp = new Float32Array(n).fill(spVal);
      const rms = new Float32Array(n).fill(spVal > 0.2 ? 0.08 : 0.002);
      for (let off = 0; off < n; off += 6) {
        const take = Math.min(6, n - off);
        sess.ingest({
          startFrame: f,
          numFrames: take,
          tokenLogProbs: mat.subarray(off * ZIPA_VOCAB_SIZE, (off + take) * ZIPA_VOCAB_SIZE),
          commitBefore: Math.max(0, f - 8),
          inferenceMs: 8,
          audioEndFrame: f + take,
          speechProbs: sp.subarray(off, off + take),
          frameRms: rms.subarray(off, off + take),
        });
        f += take;
      }
    };

    const first4: Array<[string | null, number]> = [
      ['s', 2], ['i', 2], [null, 1], ['d', 2], ['a', 2], [null, 1],
      ['v', 2], ['i', 2], [null, 1], ['d', 2], ['i', 2], ['a', 2], [null, 1],
    ];
    feedSpecs(first4);
    feedSpecs(first4);
    feedSpecs(first4);
    feedSpecs([
      ['d', 1], ['a', 2], [null, 1],
      ['l', 1], ['a', 2], ['l', 1], [null, 1],
      ['ʂ', 1], [null, 1],
      ['n', 1], ['a', 2], ['n', 1], [null, 1],
    ]);
    feedSpecs([[null, 15]], 0.02);
    expect(completed).toEqual(['v13-seg-1']);
    expect(sess.currentTag).toBe('v14-seg-0');

    let calls = 0;
    const vad = new SileroVadFrontend(async () => {
      calls += 1;
      if (calls === 2) {
        vad.resetStateOnly();
      }
      return { prob: 0.9, nextState: new Float32Array(256) };
    });
    vad.pushPcm(new Float32Array(SILERO_VAD_HOP_SAMPLES * 3).fill(0.05));
    await vad.processPending();
    expect(vad.processedChunks).toBe(1);
    await vad.processPending();
    expect(vad.processedChunks).toBe(3);

    const workerSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/services/chanting/phoneRecognizer.worker.ts'),
      'utf8'
    );
    expect(workerSrc).toContain('receivedPcmSeq');
    expect(workerSrc).toContain('ackedPcmSeq');
    expect(workerSrc).not.toContain('postedChunkForGen');
    expect(workerSrc).toContain('sv.alignClock(frontend.receivedSamples)');

    const engineSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/services/chanting/phoneticChantingEngine.ts'),
      'utf8'
    );
    expect(engineSrc).toContain('WORKER_IN_FLIGHT_WATCHDOG_MS');
  });

  it('keeps model mode low-latency on slow CPUs, runs Int8 ZIPA on pure WASM SIMD, defers CAM++, and prevents burst flash-past', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { ZipaStreamingFrontend } = await import('../../src/core/chanting/phonetic/streamingFrontend');
    const { shouldUseInstantLineAdvance } = await import('../../src/services/chanting/liveChantingController');

    // 1. ZipaStreamingFrontend: very slow CPUs (e.g. 140 ms or 420 ms) MUST stay in compact mode
    //    (never revert back up to the heavier window), and seedInferenceMs pre-engages compact mode from syllable #1.
    const fakeRunner = async (_feats: Float32Array, numFeatFrames: number) => {
      const n = Math.max(1, Math.floor((numFeatFrames - 7) / 2));
      return { logProbs: new Float32Array(n * ZIPA_VOCAB_SIZE), numOutFrames: n };
    };
    const feSeeded = new ZipaStreamingFrontend(fakeRunner, {
      windowSec: 0.84,
      compactWindowSec: 0.56,
      leftMarginSec: 0.2,
    });
    expect(feSeeded.activeWindowSec).toBeCloseTo(0.84, 2);
    feSeeded.seedInferenceMs(135);
    expect(feSeeded.activeWindowSec).toBeCloseTo(0.56, 2);
    // Even if inference spikes to 420 ms, compact mode stays engaged (no inverted ceiling revert!)
    feSeeded.seedInferenceMs(420);
    expect(feSeeded.activeWindowSec).toBeCloseTo(0.56, 2);
    // Fast device (< 65 ms) stays in / recovers to steady window
    const feFast = new ZipaStreamingFrontend(fakeRunner, {
      windowSec: 0.84,
      compactWindowSec: 0.56,
      leftMarginSec: 0.2,
    });
    feFast.seedInferenceMs(45);
    expect(feFast.activeWindowSec).toBeCloseTo(0.84, 2);

    // 2. Worker architecture guarantees: pure WASM SIMD for Int8 ZIPA (no ORT 1.20.1 WebGPU<->WASM ping-pong),
    //    compact windows (0.84 s / 0.56 s), warmup latency seeding, and deferred non-blocking CAM++.
    const workerSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/services/chanting/phoneRecognizer.worker.ts'),
      'utf8'
    );
    expect(workerSrc).not.toContain("executionProviders: ['webgpu', 'wasm']");
    expect(workerSrc).toContain('const PROD_WINDOW_SEC = 0.84;');
    expect(workerSrc).toContain('const PROD_COMPACT_WINDOW_SEC = 0.56;');
    expect(workerSrc).toContain('frontend.seedInferenceMs(');
    expect(workerSrc).toContain('scheduleSpeakerWork()');
    expect(workerSrc).toContain('runDeferredSpeakerWork');
    const pumpBody = workerSrc.slice(workerSrc.indexOf('async function pump()'), workerSrc.indexOf('type WorkerMsg'));
    expect(pumpBody).not.toContain('verifyUpToFrame');
    expect(pumpBody).not.toContain('enrollFromFrameRange');

    // 3. Anti-"一闪而过" fast-chanting policy: steady 1-by-1 and 1-syllable lines stay 0 ms instant,
    //    while multi-syllable burst completions trigger the crisp 90 ms full-line completion flash.
    expect(shouldUseInstantLineAdvance(5, 4, 1)).toBe(true);
    expect(shouldUseInstantLineAdvance(1, 0, 1)).toBe(true);
    expect(shouldUseInstantLineAdvance(5, 1, 1)).toBe(false);
    expect(shouldUseInstantLineAdvance(3, 0, 1)).toBe(false);
    expect(shouldUseInstantLineAdvance(2, 0, 1)).toBe(false);
    expect(shouldUseInstantLineAdvance(4, 3, 2)).toBe(false);
  });

  it('guarantees zero-drop contiguous catch-up windows, real right-context, trailing flush, and non-stalling CAM++ deferral under fast-chanting lag', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { ZipaStreamingFrontend, ZIPA_DEFAULT_RIGHT_PAD_FRAMES } = await import(
      '../../src/core/chanting/phonetic/streamingFrontend'
    );

    const makeVoicedTone = (samples: number, offset = 0) => {
      const pcm = new Float32Array(samples);
      for (let i = 0; i < samples; i++) {
        pcm[i] = 0.25 * Math.sin((2 * Math.PI * 220 * (i + offset)) / 16000);
      }
      return pcm;
    };

    const runnerCalls: Array<{ numFeatFrames: number; trailingSilenceFrames: number }> = [];
    const countingRunner = async (feats: Float32Array, numFeatFrames: number) => {
      let trailingSilenceFrames = 0;
      for (let f = numFeatFrames - 1; f >= 0; f--) {
        if (Math.abs(feats[f * 80] - -15.942385) < 1e-2) {
          trailingSilenceFrames++;
        } else {
          break;
        }
      }
      runnerCalls.push({ numFeatFrames, trailingSilenceFrames });
      const n = Math.max(1, Math.floor((numFeatFrames - 7) / 2));
      const logProbs = new Float32Array(n * ZIPA_VOCAB_SIZE).fill(-10);
      for (let i = 0; i < n; i++) logProbs[i * ZIPA_VOCAB_SIZE] = -0.05;
      return { logProbs, numOutFrames: n };
    };

    const fe = new ZipaStreamingFrontend(countingRunner, {
      windowSec: 0.84,
      compactWindowSec: 0.56,
      maxCatchupWindowSec: 1.60,
      rightRevisionSec: 0.12,
      leftMarginSec: 0.20,
      minWindowSec: 0.12,
      silentHangoverSec: 0.24,
      rightPadFrames: ZIPA_DEFAULT_RIGHT_PAD_FRAMES,
    });
    // Simulate slower device engaged in 0.56 s compact mode
    fe.seedInferenceMs(150);
    expect(fe.activeWindowSec).toBeCloseTo(0.56, 2);

    // 1. Initial 0.60 s voiced chunk
    let sampleCursor = 0;
    fe.pushPcm(makeVoicedTone(Math.round(0.60 * 16000), sampleCursor));
    sampleCursor += Math.round(0.60 * 16000);
    const c0 = await fe.step(false);
    expect(c0).not.toBeNull();
    expect(c0!.startFrame).toBe(0);
    let prevEnd = c0!.startFrame + c0!.numFrames;
    expect(prevEnd).toBe(30); // 0.60 s / 20 ms

    // 2. Severe WASM lag burst: 2.10 s of fast speech arrives before next step!
    //    Old fixed-0.56s frontend silently dropped ~1.54 s of audio here.
    //    Zero-drop catch-up frontend must cover every single frame contiguously in 2 chunks,
    //    revise >= 6 frames (120 ms) of previous right edge, and use REAL future PCM right context
    //    on the first catch-up chunk (0 synthetic silence padding).
    const burstSamples = Math.round(2.10 * 16000);
    fe.pushPcm(makeVoicedTone(burstSamples, sampleCursor));
    sampleCursor += burstSamples;
    const targetEndFrame = sampleCursor / 320; // 135 frames (2.70 s)

    const catchupChunks = [];
    while (fe.hasPendingHop()) {
      const ch = await fe.step(false);
      if (!ch) break;
      catchupChunks.push(ch);
      // Zero dropped frames AND >= 6 frames (120 ms) right-edge revision overlap!
      expect(ch.startFrame).toBeLessThanOrEqual(prevEnd - 6);
      expect(ch.startFrame + ch.numFrames).toBeGreaterThan(prevEnd);
      prevEnd = ch.startFrame + ch.numFrames;
    }
    expect(catchupChunks.length).toBeGreaterThanOrEqual(2);
    expect(prevEnd).toBe(targetEndFrame);
    // First catch-up chunk had real future PCM beyond `we`, so synthetic right silence pad was 0
    expect(runnerCalls[1].trailingSilenceFrames).toBe(0);
    // Expanded catch-up chunk processed well over compact 0.56 s (~56 fbank frames)
    expect(runnerCalls[1].numFeatFrames).toBeGreaterThan(130);

    // 3. User finishes fast sentence and stops speaking; a single slow 400 ms silence hop arrives
    //    (> silentHangoverSec = 0.24 s). `needsTrailingFlush` must guarantee ONE non-silent model
    //    revision pass so line-final syllables receive full right-context, then drop to 0%-CPU silence.
    const callsBeforeSilence = runnerCalls.length;
    fe.pushPcm(new Float32Array(Math.round(0.40 * 16000)));
    const flushChunk = await fe.step(false);
    expect(flushChunk).not.toBeNull();
    expect(runnerCalls.length).toBe(callsBeforeSilence + 1);

    // Subsequent silence hop must NOT invoke the ONNX model (0%-CPU blank synthesis)
    fe.pushPcm(new Float32Array(Math.round(0.20 * 16000)));
    const silentChunk = await fe.step(false);
    expect(silentChunk).not.toBeNull();
    expect(runnerCalls.length).toBe(callsBeforeSilence + 1);

    // 4. Worker scheduling invariants for fast chanting
    const workerSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/services/chanting/phoneRecognizer.worker.ts'),
      'utf8'
    );
    expect(workerSrc).toContain('const PROD_MAX_CATCHUP_WINDOW_SEC = 1.60;');
    expect(workerSrc).toContain('const PROD_RIGHT_REVISION_SEC = 0.12;');
    expect(workerSrc).toContain('const PROD_SILENT_HANGOVER_SEC = 0.24;');
    expect(workerSrc).toContain('SV_ENROLL_VOICE_QUIET_MS');
    const idleMatch = workerSrc.match(/const SV_IDLE_DELAY_MS = (\d+);/);
    expect(idleMatch).not.toBeNull();
    expect(Number(idleMatch![1])).toBeGreaterThanOrEqual(200);
  });
});


