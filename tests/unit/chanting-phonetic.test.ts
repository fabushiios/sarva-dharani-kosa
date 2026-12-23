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

    // 1. Repeat `ca` 3x after reaching (3/5) -> previously triggered JG_K terminal black-hole deadlock!
    const retryRes = runSession([
      's', 'm', 'a', 'p', 'a', 'n', 't', 'ɕ', 'a',
      null, 't', 'ɕ', 'a', null, 't', 'ɕ', 'a', null, 't', 'ɕ', 'a',
      null, 's', 'k', 'a', 'n', 'd', 'a', 's', null, null,
    ]);
    expect(retryRes.lastGlobal).toBe(5);
    expect(retryRes.completedLines).toEqual([0]);

    // 2. Restart from the beginning of line after reaching (3/5)
    const restartRes = runSession([
      's', 'm', 'a', 'p', 'a', 'n', 't', 'ɕ', 'a', null, null,
      's', 'm', 'a', 'p', 'a', 'n', 't', 'ɕ', 'a', 's', 'k', 'a', 'n', 'd', 'a', 's', null, null,
    ]);
    expect(restartRes.lastGlobal).toBe(5);

    // 3. Full Mandarin pronunciation of subscript characters: 斯玛 班 佳 斯干 达斯
    const mandarinRes = runSession([
      's', 'ɨ', 'm', 'a', 'p', 'a', 'n', 't', 'ɕ', 'i', 'a', 's', 'ɨ', 'k', 'a', 'n', 't', 'a', 's', 'ɨ', null, null,
    ]);
    expect(mandarinRes.lastGlobal).toBe(5);

    // 4. Siddhaṃ akṣara Sanskrit boundary split: sma · pa · ñca · ska · ndhās
    const aksharaRes = runSession([
      's', 'm', 'a', 'p', 'a', null, 'ɲ', 'c', 'a', 's', 'k', 'a', null, 'n', 'd', 'a', 's', null, null,
    ]);
    expect(aksharaRes.lastGlobal).toBe(5);

    // 5. Mid-line noise + brief silence + single syllable `skan` advances immediately (no permanent gap poison)
    const singleAfterPause = runSession([
      's', 'm', 'a', 'p', 'a', 'n', 't', 'ɕ', 'a',
      'f', 'u', 'l', 'o', null, null,
      's', 'k', 'a', 'n', null, null,
    ]);
    expect(singleAfterPause.lastGlobal).toBe(4);

    // 6. 50+ seconds of realistic Mandarin chatter (triggers store compaction) -> zero false advances, then resumes cleanly!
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

describe('streaming frontend speed, incremental fbank exactness, hangover & reset safety', () => {
  it('matches full computeKaldiFbank bit-for-bit across overlapping hops and applies trailing right-context hangover', async () => {
    const { ZipaStreamingFrontend } = await import('../../src/core/chanting/phonetic/streamingFrontend');
    const pcm = new Float32Array(32000); // 2.0 s @ 16 kHz
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = Math.sin(i * 0.08) * 0.25 + Math.cos(i * 0.19) * 0.12;
    }
    let maxDiff = 0;
    let captured: Float32Array | null = null;
    const fe = new ZipaStreamingFrontend(async (feats, numFeatFrames) => {
      captured = feats.slice(0, numFeatFrames * 80);
      const numOutFrames = Math.floor(numFeatFrames / 2);
      const logProbs = new Float32Array(numOutFrames * ZIPA_VOCAB_SIZE).fill(-10);
      for (let f = 0; f < numOutFrames; f++) logProbs[f * ZIPA_VOCAB_SIZE] = 0;
      return { logProbs, numOutFrames };
    });
    for (let pos = 0; pos < pcm.length; pos += 640) {
      fe.pushPcm(pcm.subarray(pos, Math.min(pcm.length, pos + 640)));
      const ch = await fe.step(false);
      if (ch && captured) {
        const we = ch.audioEndFrame * 320;
        const ws = Math.max(0, we - 16000);
        const ref = computeKaldiFbank(pcm.subarray(ws, we));
        for (let i = 0; i < ref.data.length; i++) {
          const d = Math.abs(ref.data[i] - captured[i]);
          if (d > maxDiff) maxDiff = d;
        }
      }
    }
    expect(maxDiff).toBe(0);

    // Trailing silence hangover: runs inference for 240 ms (6 x 40 ms hops) after voice stops, then skips
    let calls = 0;
    const feHang = new ZipaStreamingFrontend(async (_feats, numFeatFrames) => {
      calls += 1;
      const numOutFrames = Math.floor(numFeatFrames / 2);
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

    // Reset during in-flight inference discards stale result and never corrupts processedEnd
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
    expect(feRace.hasPendingHop()).toBe(false); // 40 ms is below ZIPA Conv2dSubsampling min window
    feRace.pushPcm(new Float32Array(1920).fill(0.1)); // total 2560 samples (160 ms)
    expect(feRace.hasPendingHop()).toBe(true);
  });

  it('never passes < 10 fbank frames to ZIPA Conv2dSubsampling on startup hops, micro-flushes, or tiny option overrides', async () => {
    const { ZipaStreamingFrontend, ZIPA_HARD_MIN_FEAT_FRAMES } = await import(
      '../../src/core/chanting/phonetic/streamingFrontend'
    );
    const seenFeatFrames: number[] = [];
    // Strict mock of ZIPA's 3-layer Conv2dSubsampling (/encoder_embed/conv/0, /4, /7):
    const strictZipaConvRunner = async (_feats: Float32Array, numFeatFrames: number) => {
      const h1 = numFeatFrames - 2; // conv/0: kernel=3, padding=(0,1)
      if (h1 < 3) {
        throw new Error(
          `Name:'/encoder_embed/conv/4/Conv' Status Message: Invalid input shape: {${h1},80}`
        );
      }
      const h2 = Math.floor((h1 - 3) / 2) + 1; // conv/4: kernel=3, stride=2
      if (h2 < 3) {
        throw new Error(
          `Name:'/encoder_embed/conv/7/Conv' Status Message: Invalid input shape: {${h2},39}`
        );
      }
      const numOutFrames = h2 - 2; // conv/7: kernel=3, stride=(1,2) == (T - 7) // 2
      seenFeatFrames.push(numFeatFrames);
      const logProbs = new Float32Array(numOutFrames * ZIPA_VOCAB_SIZE).fill(-10);
      for (let f = 0; f < numOutFrames; f++) logProbs[f * ZIPA_VOCAB_SIZE] = 0;
      return { logProbs, numOutFrames };
    };

    // 1. Real-time 20 ms streaming from t = 0 through 1.5 s
    const fe = new ZipaStreamingFrontend(strictZipaConvRunner);
    for (let pos = 0; pos < 24000; pos += 320) {
      const chunk = new Float32Array(320);
      for (let i = 0; i < 320; i++) chunk[i] = Math.sin((pos + i) * 0.09) * 0.2;
      fe.pushPcm(chunk);
      if (fe.hasPendingHop()) {
        const out = await fe.step(false);
        expect(out).not.toBeNull();
      }
    }
    expect(seenFeatFrames.length).toBeGreaterThan(20);
    expect(Math.min(...seenFeatFrames)).toBeGreaterThanOrEqual(16);

    // 2. Micro-flush after only 40 ms (640 samples = 4 fbank frames) or 80 ms (8 fbank frames)
    for (const microSamples of [320, 640, 960, 1280]) {
      const feMicro = new ZipaStreamingFrontend(strictZipaConvRunner);
      feMicro.pushPcm(new Float32Array(microSamples).fill(0.15));
      expect(feMicro.hasPendingHop()).toBe(false);
      expect(await feMicro.step(false)).toBeNull();
      const flushed = await feMicro.step(true);
      expect(flushed).not.toBeNull();
      expect(flushed!.numFrames).toBe(microSamples / 320);
    }

    // 3. Even if caller forces tiny minWindowSec=0.04, hard floor (>= 10 frames) protects ONNX
    const feOverride = new ZipaStreamingFrontend(strictZipaConvRunner, {
      hopSec: 0.04,
      minWindowSec: 0.04,
    });
    feOverride.pushPcm(new Float32Array(640).fill(0.15)); // 40 ms -> must wait
    expect(feOverride.hasPendingHop()).toBe(false);
    feOverride.pushPcm(new Float32Array(960).fill(0.15)); // 100 ms (1600 samples = 10 frames) -> safe
    expect(feOverride.hasPendingHop()).toBe(true);
    const first = await feOverride.step(false);
    expect(first).not.toBeNull();
    expect(seenFeatFrames[seenFeatFrames.length - 1]).toBeGreaterThanOrEqual(ZIPA_HARD_MIN_FEAT_FRAMES);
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
      // 4000 samples at 16 kHz = 0.25 s -> 440 * 0.25 = 110 rising zero crossings
      expect(crossings).toBeGreaterThanOrEqual(108);
      expect(crossings).toBeLessThanOrEqual(112);
    }
  });
});

describe('strict model-download gating (no basic chanting fallback)', () => {
  it('refuses to start LiveChantingController before the phonetic model is ready and never falls back to basic mode', async () => {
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
    expect(errors[0]).not.toContain('基础跟诵');
  });

  it('disables start button with live progress while downloading, enables on ready, and offers retry on error without basic mode', async () => {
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

    const loadingHtml = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        ...baseProps,
        phoneModelStatus: { state: 'loading', loaded: 35_000_000, total: 70_000_000 },
      })
    );
    expect(loadingHtml).toContain('模型下载中 50%');
    expect(loadingHtml).toContain('disabled=""');
    expect(loadingHtml).not.toContain('基础跟诵');

    const initHtml = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        ...baseProps,
        phoneModelStatus: { state: 'loading', loaded: 70_000_000, total: 70_000_000 },
      })
    );
    expect(initHtml).toContain('模型初始化中');
    expect(initHtml).toContain('disabled=""');
    expect(initHtml).not.toContain('基础跟诵');

    const errorHtml = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        ...baseProps,
        phoneModelStatus: { state: 'error', message: 'network timeout' },
      })
    );
    expect(errorHtml).toContain('重试下载模型');
    expect(errorHtml).not.toContain('基础跟诵');

    const readyHtml = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        ...baseProps,
        phoneModelStatus: { state: 'ready', loadMs: 800 },
      })
    );
    expect(readyHtml).toContain('开始念诵');
    expect(readyHtml).toContain('精准跟诵');
    expect(readyHtml).not.toContain('基础跟诵');
  });
});
