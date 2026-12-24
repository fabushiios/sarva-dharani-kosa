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

describe('streaming frontend speed, incremental fbank exactness, hangover, right-pad & adaptive window', () => {
  it('matches full computeKaldiFbank bit-for-bit across overlapping hops, appends exact silence right-pad, and applies trailing hangover', async () => {
    const { ZipaStreamingFrontend, ZIPA_DEFAULT_RIGHT_PAD_FRAMES } = await import(
      '../../src/core/chanting/phonetic/streamingFrontend'
    );
    const { FBANK_SILENCE_VALUE } = await import('../../src/core/chanting/phonetic/kaldiFbank');
    const pcm = new Float32Array(32000); // 2.0 s @ 16 kHz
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
        // Trailing right-pad frames must equal exact Kaldi silence floor
        for (let i = ref.data.length; i < captured.length; i++) {
          expect(captured[i]).toBeCloseTo(FBANK_SILENCE_VALUE, 5);
        }
        padChecked++;
      }
    }
    expect(maxDiff).toBe(0);
    expect(padChecked).toBeGreaterThan(20);

    // Trailing silence hangover: runs inference for 240 ms (6 x 40 ms hops) after voice stops, then skips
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

  it('never passes < 10 fbank frames to ZIPA Conv2dSubsampling and eliminates the 80 ms right-edge truncation via right-pad', async () => {
    const { ZipaStreamingFrontend, ZIPA_HARD_MIN_FEAT_FRAMES, ZIPA_DEFAULT_RIGHT_PAD_FRAMES } = await import(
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

    // 1. Real-time 20 ms streaming from t = 0 through 1.5 s — every chunk covers up to exact audioEndFrame!
    const fe = new ZipaStreamingFrontend(strictZipaConvRunner);
    for (let pos = 0; pos < 24000; pos += 320) {
      const chunk = new Float32Array(320);
      for (let i = 0; i < 320; i++) chunk[i] = Math.sin((pos + i) * 0.09) * 0.2;
      fe.pushPcm(chunk);
      if (fe.hasPendingHop()) {
        const out = await fe.step(false);
        expect(out).not.toBeNull();
        // Zero 80 ms right-edge blind spot: chunk writes all the way up to audioEndFrame
        expect(out!.startFrame + out!.numFrames).toBe(out!.audioEndFrame);
      }
    }
    expect(seenFeatFrames.length).toBeGreaterThan(20);
    expect(Math.min(...seenFeatFrames)).toBeGreaterThanOrEqual(16 + ZIPA_DEFAULT_RIGHT_PAD_FRAMES);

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

    // 3. Even if caller forces tiny minWindowSec=0.04 and rightPadFrames=0, hard floor (>= 10 frames) protects ONNX
    const feOverride = new ZipaStreamingFrontend(strictZipaConvRunner, {
      hopSec: 0.04,
      minWindowSec: 0.04,
      rightPadFrames: 0,
    });
    feOverride.pushPcm(new Float32Array(640).fill(0.15)); // 40 ms -> must wait
    expect(feOverride.hasPendingHop()).toBe(false);
    feOverride.pushPcm(new Float32Array(960).fill(0.15)); // 100 ms (1600 samples = 10 frames) -> safe
    expect(feOverride.hasPendingHop()).toBe(true);
    const first = await feOverride.step(false);
    expect(first).not.toBeNull();
    expect(seenFeatFrames[seenFeatFrames.length - 1]).toBeGreaterThanOrEqual(ZIPA_HARD_MIN_FEAT_FRAMES);
  });

  it('adaptively compacts windowSec on slow inference and skips stale intermediate hops with zero frame gaps', async () => {
    const { ZipaStreamingFrontend } = await import('../../src/core/chanting/phonetic/streamingFrontend');
    let delayMs = 155;
    const origNow = performance.now.bind(performance);
    let fakeClock = 1000;
    const spyNow = () => fakeClock;
    (performance as unknown as { now: () => number }).now = spyNow;
    try {
      const fe = new ZipaStreamingFrontend(async (_feats, numFeatFrames) => {
        fakeClock += delayMs;
        const numOutFrames = Math.floor((numFeatFrames - 7) / 2);
        const logProbs = new Float32Array(numOutFrames * ZIPA_VOCAB_SIZE).fill(-10);
        for (let f = 0; f < numOutFrames; f++) logProbs[f * ZIPA_VOCAB_SIZE] = 0;
        return { logProbs, numOutFrames };
      });
      expect(fe.activeWindowSec).toBeCloseTo(0.96, 2);
      // Push 1.0 s + several coalesced 160 ms chunks simulating slow-device single-flight
      const loud = new Float32Array(16000).map((_, i) => Math.sin(i * 0.1) * 0.25);
      fe.pushPcm(loud);
      let prevEnd = 0;
      const c1 = await fe.step(false);
      expect(c1).not.toBeNull();
      prevEnd = c1!.startFrame + c1!.numFrames;
      // After steady-state 155 ms inference, activeWindowSec compacts to 0.72 s
      expect(fe.activeWindowSec).toBeCloseTo(0.72, 2);
      const batch = new Float32Array(2560).map((_, i) => Math.sin(i * 0.12) * 0.25); // 160 ms coalesced
      fe.pushPcm(batch);
      const c2 = await fe.step(false);
      expect(c2).not.toBeNull();
      // Zero gap: c2 starts at or before prevEnd and extends to the newest audioEndFrame
      expect(c2!.startFrame).toBeLessThanOrEqual(prevEnd);
      expect(c2!.startFrame + c2!.numFrames).toBe(c2!.audioEndFrame);
      // When device speeds back up (< 105 ms), activeWindowSec restores to 0.96 s
      delayMs = 50;
      for (let i = 0; i < 6; i++) {
        fe.pushPcm(batch);
        await fe.step(false);
      }
      expect(fe.activeWindowSec).toBeCloseTo(0.96, 2);
    } finally {
      (performance as unknown as { now: () => number }).now = origNow;
    }
  });

  it('fills activeFill to 0.95 immediately when bestCompleted leads displayedCompleted during fast chanting', () => {
    const prons = KOTINAM.map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));
    const dec = prons.map((p) => ({
      variants: p.variants.map((v) => ({ classes: v.phones.map((ph) => ph.cls), cost: v.cost })),
    }));
    const g = buildRecitationGraph(dec);
    // High advanceMarginNats keeps displayedCompleted at 0 while bestCompleted reaches 1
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

      // Push 6 consecutive 20 ms chunks while the worker has NOT yet replied to the first one
      for (let i = 0; i < 6; i++) {
        engine.pushPcm(new Float32Array(320).fill(0.1));
      }
      const pcmMsgsBeforeReply = posted.filter((m) => m.type === 'pcm');
      expect(pcmMsgsBeforeReply.length).toBe(1);
      expect(pcmMsgsBeforeReply[0].samples?.length).toBe(320);

      // Worker finishes first message (returns ack) -> remaining 5 x 320 = 1600 samples arrive as ONE coalesced buffer!
      workerInstance!.onmessage?.({ data: { type: 'ack', gen } } as MessageEvent);
      const pcmMsgsAfterAck = posted.filter((m) => m.type === 'pcm');
      expect(pcmMsgsAfterAck.length).toBe(2);
      expect(pcmMsgsAfterAck[1].samples?.length).toBe(1600);

      // Push 3 more chunks during second in-flight inference, then simulate a chunk reply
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

  it('filters far-field room/TV audio via near-field RMS + adaptive ambient noise floor and supports live profile updates', async () => {
    const { ZipaStreamingFrontend, getFrontendNoiseProfile } = await import(
      '../../src/core/chanting/phonetic/streamingFrontend'
    );
    let modelCalls = 0;
    const runner = async (_feats: Float32Array, numFeatFrames: number) => {
      modelCalls++;
      const numOutFrames = Math.floor((numFeatFrames - 7) / 2);
      const logProbs = new Float32Array(numOutFrames * ZIPA_VOCAB_SIZE).fill(-10);
      for (let f = 0; f < numOutFrames; f++) logProbs[f * ZIPA_VOCAB_SIZE] = 0;
      return { logProbs, numOutFrames };
    };

    const fe = new ZipaStreamingFrontend(runner, getFrontendNoiseProfile('balanced'));
    // 1. Quiet distant room/TV audio (peak ~0.007, RMS ~0.005) -> 0 ONNX calls from t=0!
    const distantTv = new Float32Array(16000).map((_, i) => Math.sin(i * 0.17) * 0.007);
    for (let pos = 0; pos < distantTv.length; pos += 1600) {
      fe.pushPcm(distantTv.subarray(pos, pos + 1600));
      if (fe.hasPendingHop()) await fe.step(false);
    }
    expect(modelCalls).toBe(0);

    // 2. Steady moderate ambient TV/music bed (RMS ~0.015) over ~8 s lifts adaptive floor so ambient
    //    stops firing, while close-up near-field voice (RMS ~0.12) always passes cleanly.
    const ambientBed = new Float32Array(1600).map((_, i) => Math.sin(i * 0.13) * 0.021); // RMS ~0.015
    for (let k = 0; k < 85; k++) {
      fe.pushPcm(ambientBed);
      await fe.step(false);
    }
    expect(fe.trackedAmbientRms).toBeGreaterThan(0.008);
    const callsAfterSettle = modelCalls;
    for (let k = 0; k < 8; k++) {
      fe.pushPcm(ambientBed);
      await fe.step(false);
    }
    expect(modelCalls).toBe(callsAfterSettle); // steady ambient now 100% gated!

    // Near-field user voice punches cleanly through the lifted ambient floor
    const nearVoice = new Float32Array(1600).map((_, i) => Math.sin(i * 0.11) * 0.18);
    fe.pushPcm(nearVoice);
    await fe.step(false);
    expect(modelCalls).toBe(callsAfterSettle + 1);

    // 3. Live switch to 'gentle' (强抗噪) rejects mid-level 0.022 peak / 0.015 RMS background speech immediately
    fe.reset();
    fe.updateNoiseProfile(getFrontendNoiseProfile('gentle'));
    modelCalls = 0;
    for (let k = 0; k < 6; k++) {
      fe.pushPcm(ambientBed);
      await fe.step(false);
    }
    expect(modelCalls).toBe(0);
  });

  it('rejects punctuated TV-style Mandarin chatter with natural 350ms pauses without falsely advancing or awarding 90% scores', () => {
    // Interleave stray matching syllables ('na', 'mo', 'lo', 'ke') inside multi-sentence TV dialogue
    // separated by realistic 360 ms pauses (18 blank frames) — previously wiped gap penalty and completed the line!
    const rows: Float32Array[] = [];
    const blank = () => {
      const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-9);
      r[0] = -0.05;
      return r;
    };
    const pushPhone = (tok: string) => {
      const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-9);
      r[0] = Math.log(0.2);
      r[tokenId(tok)] = Math.log(0.7);
      rows.push(Float32Array.from(r), Float32Array.from(r), blank());
    };
    const pushSentence = (toks: string[]) => {
      for (const t of toks) pushPhone(t);
      for (let i = 0; i < 18; i++) rows.push(blank()); // 360 ms TV actor pause
    };

    // 4 TV sentences each containing unrelated dialogue + 1 stray matching syllable of NAMO (na mo lo ke)
    pushSentence(['t', 'ɕ', 'i', 'n', 't', 'i', 'e', 'n', 'n', 'a', 'f', 'u', 'ʃ', 'ə']);
    pushSentence(['x', 'a', 'o', 't', 'ʂ', 'ə', 'm', 'o', 'f', 'u', 't', 'ɕ', 'i']);
    pushSentence(['w', 'o', 'm', 'ə', 'n', 'l', 'o', 't', 'i', 'e', 'n', 'x', 'a', 'o']);
    pushSentence(['t', 'ʂ', 'ə', 'g', 'ə', 'k', 'e', 'ʃ', 'ə', 'f', 'u', 'x', 'a', 'o']);

    const data = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
    rows.forEach((r, i) => data.set(r, i * ZIPA_VOCAB_SIZE));

    let maxGlobal = 0;
    const completed: number[] = [];
    const session = new PhoneticChantSession(
      [NAMO],
      getMandarinPinyinsForChar,
      {
        onProgress: (p) => {
          maxGlobal = Math.max(maxGlobal, p.globalCompleted);
        },
        onLineCompleted: (e) => completed.push(e.lineIdx),
      },
      { disableScoring: true }
    );
    for (let f = 0; f < rows.length; f += 4) {
      const n = Math.min(4, rows.length - f);
      session.ingest({
        startFrame: f,
        numFrames: n,
        tokenLogProbs: data.slice(f * ZIPA_VOCAB_SIZE, (f + n) * ZIPA_VOCAB_SIZE),
        commitBefore: Math.max(0, f + n - 36),
        inferenceMs: 0,
        audioEndFrame: f + n,
      });
    }
    expect(completed).toEqual([]);
    expect(maxGlobal).toBe(0);

    // Scorer must also heavily penalize cherry-picked syllables buried inside unrelated mid-line chatter
    const namoProns = NAMO.map((s) => compileSyllablePronunciation(s, getMandarinPinyinsForChar));
    const score = scoreLinePronunciation({ syllables: namoProns, tokenLogProbs: data, numFrames: rows.length });
    expect(score.overall).toBeLessThan(70);
  });

  it('renders anti-noise filter selector (标准抗噪 / 强抗噪 / 轻声灵敏) in ChantingBottomControls', async () => {
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { ChantingBottomControls } = await import('../../src/components/chanting/ChantingBottomControls');
    const { DEFAULT_CHANTING_SETTINGS } = await import('../../src/core/chanting/chantingAlignmentEngine');
    const html = renderToStaticMarkup(
      React.createElement(ChantingBottomControls, {
        theme: 'dark',
        phase: 'idle',
        settings: DEFAULT_CHANTING_SETTINGS,
        phoneModelStatus: { state: 'ready', loadMs: 500 },
        onUpdateSettings: () => {},
        verseNumber: 1,
        totalVerses: 5,
        segmentIdx: 0,
        segmentCount: 1,
        completedSyllables: 0,
        totalSyllables: 4,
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
      })
    );
    expect(html).toContain('标准抗噪');
    expect(html).toContain('强抗噪');
    expect(html).toContain('轻声灵敏');
  });

  it('never deadlocks on the final syllable (te ṣāṃ na ma skṛ tvā / 特瓦 / 怛嚩) across Mandarin [ʋ], polyphones, retries, restarts, weak penultimate, 1-2 syl lines, or trailing emptyOk', () => {
    const LINE69: LexiconSyllableInput[] = [
      syl('te', '叠', '帝'),
      syl('ṣāṃ', '商', '釤'),
      syl('na', '拿', '曩'),
      syl('mas', '玛₍斯₎', '莫塞'),
      syl('kṛ', '₍克₎日', '訖㗚'),
      syl('tvā', '₍特₎瓦', '怛嚩'),
    ];
    const LINE70: LexiconSyllableInput[] = [
      syl('i', '伊', '伊'),
      syl('māṃ', '芒', '𤚥'),
      syl('bha', '巴', '婆'),
      syl('ga', '嘎', '誐'),
      syl('va', '瓦', '嚩'),
      syl('tas', '达₍斯₎', '多娑'),
    ];
    const LINE71: LexiconSyllableInput[] = [
      syl('ta', '达', '怛'),
      syl('thā', '他', '他'),
      syl('ga', '嘎', '櫱'),
      syl('to', '多', '妬'),
      syl('ṣṇī', '₍师₎尼', '瑟抳'),
      syl('ṣaṃ', '商', '釤'),
    ];

    // 1. Lexicon covers Mandarin labiodental [ʋ] for w- (`特瓦` -> teva, `怛嚩` -> tava),
    //    3rd/4th Buddhist polyphones (`嚩` -> po/fu), and NFC CJK compatibility ideographs (`你` -> 你).
    const tvaSigs = compileSyllablePronunciation(LINE69[5], getMandarinPinyinsForChar).variants.map(classSig);
    expect(tvaSigs).toEqual(expect.arrayContaining(['tva', 'teva', 'tava', 'teua', 'taua', 'tafu', 'tapo']));
    expect(getMandarinPinyinsForChar('你')).toContain('ni');
    expect(getMandarinPinyinsForChar('𤚥')).toContain('mang');
    expect(getMandarinPinyinsForChar('𫬠')).toContain('lang');

    type Ev = string | { tok: string; p?: number; dur?: number; comp?: string; compP?: number } | { sil: number };
    const runCrisp = (events: Ev[], lines: LexiconSyllableInput[][] = [LINE69, LINE70, LINE71]) => {
      const rows: Float32Array[] = [];
      const blank = () => {
        const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-11);
        r[0] = -0.02;
        return r;
      };
      for (const ev of events) {
        if (typeof ev === 'object' && 'sil' in ev) {
          for (let i = 0; i < ev.sil; i++) rows.push(blank());
        } else {
          const tok = typeof ev === 'string' ? ev : ev.tok;
          const p = typeof ev === 'string' ? 0.8 : (ev.p ?? 0.8);
          const dur = typeof ev === 'string' ? 3 : (ev.dur ?? 3);
          const comp = typeof ev === 'string' ? 'ə' : (ev.comp ?? 'ə');
          const compP = typeof ev === 'string' ? 0.05 : (ev.compP ?? 0.05);
          const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-11);
          r[0] = Math.log(0.03);
          r[tokenId(tok)] = Math.log(p);
          if (comp !== tok) r[tokenId(comp)] = Math.log(compP);
          for (let i = 0; i < dur; i++) rows.push(Float32Array.from(r));
          rows.push(blank());
        }
      }
      const data = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
      rows.forEach((r, i) => data.set(r, i * ZIPA_VOCAB_SIZE));
      const completed: number[] = [];
      let lastCompletedInLine = 0;
      let lastBest = 0;
      const session = new PhoneticChantSession(
        lines,
        getMandarinPinyinsForChar,
        {
          onProgress: (p) => {
            lastCompletedInLine = p.completedInLine;
            lastBest = p.bestCompleted;
          },
          onLineCompleted: (e) => completed.push(e.lineIdx),
        },
        { disableScoring: true }
      );
      for (let f = 0; f < rows.length; f += 2) {
        const n = Math.min(2, rows.length - f);
        session.ingest({
          startFrame: f,
          numFrames: n,
          tokenLogProbs: data.slice(f * ZIPA_VOCAB_SIZE, (f + n) * ZIPA_VOCAB_SIZE),
          commitBefore: Math.max(0, f + n - 36),
          inferenceMs: 0,
          audioEndFrame: f + n,
        });
      }
      return { completed, lastCompletedInLine, lastBest };
    };

    const prefix5: Ev[] = ['t', 'e', 'ʂ', 'a', 'ŋ', 'n', 'a', 'm', 'a', 's', 'k', 'r', 'i'];

    // 2. All 3 columns complete Line 69 cleanly, including Mandarin [ʋ], 古汉 怛嚩 [f u]/[p o], and aspiration [h]
    expect(runCrisp([...prefix5, { sil: 3 }, 't', 'ɤ', 'ʋ', 'a', { sil: 15 }]).completed).toEqual([0]);
    expect(runCrisp([...prefix5, { sil: 3 }, 't', 'a', 'f', 'u', { sil: 15 }]).completed).toEqual([0]);
    expect(runCrisp([...prefix5, { sil: 3 }, 't', { tok: 'h', dur: 1 }, 'ɤ', 'ʋ', 'a', { sil: 15 }]).completed).toEqual([0]);

    // 3. Repeated bad attempts on the last syllable NEVER cause runaway Viterbi deadlock; clean retry advances immediately
    expect(
      runCrisp([...prefix5, { sil: 3 }, 'p', 'o', 'f', { sil: 7 }, 'p', 'o', 'f', { sil: 7 }, 't', 'v', 'a', { sil: 15 }])
        .completed
    ).toEqual([0]);

    // 4. Full-line restart after failing on the last syllable recovers cleanly
    expect(
      runCrisp([
        ...prefix5,
        { sil: 3 },
        { tok: 't', p: 0.04, comp: 'p', compP: 0.7 },
        'o',
        'f',
        { sil: 7 },
        ...prefix5,
        't',
        'v',
        'a',
        { sil: 15 },
      ]).completed
    ).toEqual([0]);

    // 5. Weak penultimate syllable (`kṛ`) followed by clean final syllable (`tvā`) completes at line pause
    expect(
      runCrisp(['t', 'e', 'ʂ', 'a', 'ŋ', 'n', 'a', 'm', 'a', 's', { sil: 2 }, 'p', 'o', 'f', { sil: 3 }, 't', 'v', 'a', { sil: 20 }])
        .completed
    ).toEqual([0]);

    // 6. 1-syllable (`oṃ`) and 2-syllable (`svā hā`) lines complete after breath/repeat pauses
    expect(
      runCrisp(['h', 'ə', 'h', { sil: 4 }, 'o', 'm', { sil: 20 }], [[syl('oṃ', '嗡', '唵')], LINE70]).completed
    ).toEqual([0]);
    expect(
      runCrisp(
        ['s', 'w', 'a', { sil: 3 }, 's', 'w', 'a', { sil: 3 }, 'h', 'a', { sil: 20 }],
        [[syl('svā', '斯瓦', '薩婆'), syl('hā', '哈', '訶')], LINE70]
      ).completed
    ).toEqual([0]);

    // 7. Trailing emptyOk syllable auto-advances cleanly instead of stalling at margin 0
    expect(
      runCrisp(['n', 'a', 'm', 'o', { sil: 15 }], [[syl('na', '拿', '曩'), syl('mo', '摩', '謨'), syl('', '', '')], LINE70])
        .completed
    ).toEqual([0]);

    // 8. Negatives: wrong last syllable or TV chatter after 5 clean syllables MUST NOT falsely complete
    const badOnly = runCrisp([
      ...prefix5,
      { sil: 3 },
      'p', 'o', 'f', 'u', { sil: 15 },
      'p', 'o', 'f', 'u', { sil: 15 },
      'p', 'o', 'f', 'u', { sil: 30 },
    ]);
    expect(badOnly.completed).toEqual([]);
    expect(badOnly.lastBest - 5).toBeLessThanOrEqual(5);

    const tvAfter5 = runCrisp([
      ...prefix5,
      { sil: 3 },
      't', 'ɕ', 'i', 'n', 't', 'i', 'e', 'n', 't', 'i', 'e', 'n', 't', 'ɕ', 'i', 'x', 'a', 'o', { sil: 18 },
      'w', 'o', 'm', 'ə', 'n', 't', 'ɕ', 'y', 'g', 'u', 'ŋ', 'y', 'a', 'n', 's', 'a', 'n', 'b', 'u', { sil: 18 },
    ]);
    expect(tvAfter5.completed).toEqual([]);
  });

  it('never self-gates soft chanting via adaptive ambient floor and drops in-flight chunks safely while paused', async () => {
    const { ZipaStreamingFrontend, getFrontendNoiseProfile } = await import(
      '../../src/core/chanting/phonetic/streamingFrontend'
    );
    let calls = 0;
    const fe = new ZipaStreamingFrontend(async (_f, numFeatFrames) => {
      calls++;
      const numOutFrames = Math.floor((numFeatFrames - 7) / 2);
      const logProbs = new Float32Array(numOutFrames * ZIPA_VOCAB_SIZE).fill(-10);
      for (let f = 0; f < numOutFrames; f++) logProbs[f * ZIPA_VOCAB_SIZE] = 0;
      return { logProbs, numOutFrames };
    }, getFrontendNoiseProfile('balanced'));

    // 1. Rhythmic soft chanting (rms ~0.020) with natural inter-syllable dips (~0.001) must keep ambient floor low
    const softVoice = new Float32Array(3200).map((_, i) => Math.sin(i * 0.15) * 0.028);
    const dip = new Float32Array(1280).map((_, i) => Math.sin(i * 0.15) * 0.0015);
    for (let rep = 0; rep < 40; rep++) {
      for (let p = 0; p < softVoice.length; p += 640) {
        fe.pushPcm(softVoice.subarray(p, p + 640));
        if (fe.hasPendingHop()) await fe.step(false);
      }
      for (let p = 0; p < dip.length; p += 640) {
        fe.pushPcm(dip.subarray(p, p + 640));
        if (fe.hasPendingHop()) await fe.step(false);
      }
    }
    expect(fe.trackedAmbientRms).toBeLessThan(0.004);
    for (let i = 0; i < 12; i++) {
      fe.pushPcm(new Float32Array(640));
      if (fe.hasPendingHop()) await fe.step(false);
    }
    const beforeSoftFinal = calls;
    const quietFinal = new Float32Array(1600).map((_, i) => Math.sin(i * 0.12) * 0.014);
    for (let p = 0; p < quietFinal.length; p += 640) {
      fe.pushPcm(quietFinal.subarray(p, Math.min(quietFinal.length, p + 640)));
      if (fe.hasPendingHop()) await fe.step(false);
    }
    expect(calls).toBeGreaterThan(beforeSoftFinal);

    // 2. PhoneticChantingEngine.setPaused(true) ignores late in-flight chunks so session never drifts ahead of UI
    const origWindow = (globalThis as { window?: unknown }).window;
    const origWorker = (globalThis as { Worker?: unknown }).Worker;
    let workerInstance: {
      onmessage: ((ev: MessageEvent) => void) | null;
      onerror: ((ev: ErrorEvent) => void) | null;
      postMessage: (msg: { type: string; gen?: number }) => void;
      terminate: () => void;
    } | null = null;
    let resetGen = 0;
    class PauseMockWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      constructor() {
        workerInstance = this;
      }
      postMessage(msg: { type: string; gen?: number }) {
        if (msg.type === 'init') {
          this.onmessage?.({ data: { type: 'ready', loadMs: 5 } } as MessageEvent);
        } else if (msg.type === 'reset') {
          resetGen = msg.gen ?? 0;
        }
      }
      terminate() {}
    }
    vi.resetModules();
    try {
      (globalThis as { window?: unknown }).window = { location: { origin: 'https://sarvakosa.com' } };
      (globalThis as { Worker?: unknown }).Worker = PauseMockWorker;
      const mod = await import('../../src/services/chanting/phoneticChantingEngine');
      mod.ensurePhoneRecognizer();
      const completedTags: string[] = [];
      const engine = new mod.PhoneticChantingEngine({
        onProgress: () => {},
        onLineCompleted: (e) => completedTags.push(e.lineTag),
        onLineScored: () => {},
      });
      const mkTarget = (key: string, iast: string, zh: string) => ({
        verseIdx: 0,
        segmentIdx: 0,
        segmentKey: key,
        trackingMode: 'syllable' as const,
        units: [
          {
            sylIndex: 1,
            iastRaw: iast,
            iastNorm: iast,
            modernCoreChars: [zh],
            modernSubChars: [],
            classicalChars: [zh],
            displayByLayer: { phonetic: zh },
          },
        ],
      });
      expect(engine.start([mkTarget('L0', 'na', '拿') as never, mkTarget('L1', 'mo', '摩') as never], 16000)).toBe(true);
      engine.setPaused(true);
      const { data, numFrames } = synthTokens(['n', 'a'], { tail: 20 });
      workerInstance!.onmessage?.({
        data: {
          type: 'chunk',
          gen: resetGen,
          chunk: {
            startFrame: 0,
            numFrames,
            tokenLogProbs: data,
            commitBefore: numFrames,
            inferenceMs: 10,
            audioEndFrame: numFrames,
          },
        },
      } as MessageEvent);
      expect(completedTags).toEqual([]);
      expect(engine.currentTag).toBe('L0');
      engine.setPaused(false);
      engine.dispose();
    } finally {
      (globalThis as { window?: unknown }).window = origWindow;
      (globalThis as { Worker?: unknown }).Worker = origWorker;
      vi.resetModules();
    }
  });
});
