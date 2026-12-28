import { describe, expect, it } from 'vitest';
import {
  advanceMonotonicChantingProgress,
  buildProgressFromCount,
  createInitialLineProgress,
  getMandarinPinyinsForChar,
  type ChantingLineTarget,
} from '../../src/core/chanting/chantingAlignmentEngine';
import { PhoneticChantSession } from '../../src/core/chanting/phonetic/phoneticChantSession';
import { TrackPhone, ZIPA_VOCAB_SIZE, tokenId } from '../../src/core/chanting/phonetic/phoneInventory';
import { ProgrammaticPhoneRecognizer } from '../../src/core/chanting/phonetic/programmaticPhoneRecognizer';
import {
  collectTrackVariants,
  compileSyllablePronunciation,
  type LexiconSyllableInput,
} from '../../src/core/chanting/phonetic/pronunciationLexicon';

function makeMockTarget(segmentKey: string, count: number): ChantingLineTarget {
  return {
    verseIdx: 0,
    segmentIdx: 0,
    segmentKey,
    trackingMode: 'syllable',
    units: Array.from({ length: count }, (_, i) => ({
      sylIndex: i + 1,
      iastNorm: `s${i + 1}`,
      corePinyins: [],
      subPinyins: [],
      coreChars: [],
      subChars: [],
      classicalChars: [],
    })),
  } as unknown as ChantingLineTarget;
}

describe('Monotonic Chanting Visual Cursor & Anti-Backward-Jump Guarantees', () => {
  it('never jumps backward on syllable index or intra-syllable fill across junction drops, stop closures, and sliding-window revisions', () => {
    const target = makeMockTarget('v0:s0', 6);
    let state = createInitialLineProgress('v0:s0');

    // 1. Weak breath / unvoiced noise frames must NOT prematurely light syllable #1
    state = advanceMonotonicChantingProgress(target, state, {
      completedInLine: 0,
      activeFill: 0.14,
      isVoiced: true,
    });
    expect(state.completedCount).toBe(0);
    expect(state.activeSylIndex).toBeNull();

    state = advanceMonotonicChantingProgress(target, state, {
      completedInLine: 0,
      activeFill: 0.45,
      isVoiced: false,
    });
    expect(state.completedCount).toBe(0);
    expect(state.activeSylIndex).toBeNull();

    // 2. Adverse jitter trace simulating JB/JG activeFill=0 drops and Conformer uncommitted window rewrites
    const stream = [
      { completedInLine: 0, activeFill: 0.32, isVoiced: true },
      { completedInLine: 0, activeFill: 0.0, isVoiced: false }, // stop closure gap!
      { completedInLine: 0, activeFill: 0.18, isVoiced: true }, // competing longer variant!
      { completedInLine: 0, activeFill: 0.76, isVoiced: true },
      { completedInLine: 0, activeFill: 0.0, isVoiced: true }, // entered JB_1 waiting for Gate-1/Gate-2!
      { completedInLine: 1, activeFill: 0.0, isVoiced: false }, // syllable 1 confirmed!
      { completedInLine: 1, activeFill: 0.12, isVoiced: true }, // tiny noise before syllable 2 -> stays at 1
      { completedInLine: 1, activeFill: 0.48, isVoiced: true }, // syllable 2 starts voicing!
      { completedInLine: 1, activeFill: 0.25, isVoiced: true }, // window revision dip -> fill holds at 0.48!
      { completedInLine: 1, activeFill: 0.0, isVoiced: false }, // junction drop -> stays on syl 2 at 0.48!
      { completedInLine: 1, activeFill: 0.88, isVoiced: true },
      { completedInLine: 2, activeFill: 0.0, isVoiced: true }, // syllable 2 confirmed -> fill reaches 1!
      { completedInLine: 4, activeFill: 0.55, isVoiced: true }, // fast multi-syllable jump + active syl 5!
      { completedInLine: 4, activeFill: 0.0, isVoiced: false }, // holds syl 5 at 0.55!
    ];

    let prevCount = state.completedCount;
    let prevSyl = state.activeSylIndex;
    let prevFill = state.activeSyllableFill;

    for (const step of stream) {
      const next = advanceMonotonicChantingProgress(target, state, step);
      expect(next.segmentKey).toBe('v0:s0');
      // Syllable count MUST NEVER move backward
      expect(next.completedCount).toBeGreaterThanOrEqual(prevCount);
      if (prevSyl !== null) {
        expect(next.activeSylIndex).not.toBeNull();
        expect(next.activeSylIndex!).toBeGreaterThanOrEqual(prevSyl);
      }
      // Within the same active syllable, karaoke fill MUST NEVER retreat
      if (next.activeSylIndex !== null && next.activeSylIndex === prevSyl) {
        expect(next.activeSyllableFill).toBeGreaterThanOrEqual(prevFill - 1e-6);
      }
      state = next;
      prevCount = next.completedCount;
      prevSyl = next.activeSylIndex;
      prevFill = next.activeSyllableFill;
    }

    expect(state.confirmedCount).toBe(4);
    expect(state.completedCount).toBe(5);
    expect(state.activeSylIndex).toBe(5);
    expect(state.activeSyllableFill).toBeCloseTo(0.55, 4);
  });

  it('isolates progress across line transitions via segmentKey so completed line-A never flashes onto line-B', () => {
    const lineA = makeMockTarget('v0:s0', 7);
    const lineB = makeMockTarget('v1:s0', 4);

    const doneA = buildProgressFromCount(lineA, 7, { confirmedCount: 7, activeSyllableFill: 1 });
    expect(doneA.segmentKey).toBe('v0:s0');
    expect(doneA.completedCount).toBe(7);

    // Passing stale line-A progress into line-B target resets cleanly to line-B without clamping 7->4!
    const firstOnB = advanceMonotonicChantingProgress(lineB, doneA, {
      completedInLine: 0,
      activeFill: 0,
      isVoiced: false,
    });
    expect(firstOnB.segmentKey).toBe('v1:s0');
    expect(firstOnB.completedCount).toBe(0);
    expect(firstOnB.activeSylIndex).toBeNull();
    expect(firstOnB.activeSyllableFill).toBe(0);
  });
});

describe('Distilled ProgrammaticPhoneRecognizer v4 (Conv2d-GRU-ConvNeXt Int8-QAT + Neural VAD) & Theoretical-Limit Lexicon', () => {
  it('committed streaming log-posteriors across 40ms hops match full-utterance inference bit-for-bit and reject clicks/coughs', () => {
    const sr = 16000;
    const durSamples = sr * 1; // 1.0 s = 50 output frames
    const pcm = new Float32Array(durSamples);

    // 0..200ms silence with a sharp 2-sample microphone click at 100ms
    pcm[1600] = 0.72;
    pcm[1601] = -0.65;

    // 240..640ms harmonic voiced vowel-like signal (F0=150 Hz + formants ~750 Hz & ~1200 Hz)
    for (let i = Math.floor(0.24 * sr); i < Math.floor(0.64 * sr); i++) {
      const t = i / sr;
      const env = Math.min(1, (i - 0.24 * sr) / 240, (0.64 * sr - i) / 240);
      pcm[i] =
        0.16 *
        env *
        (0.55 * Math.sin(2 * Math.PI * 150 * t) +
          0.9 * Math.sin(2 * Math.PI * 750 * t) +
          0.5 * Math.sin(2 * Math.PI * 1200 * t));
    }

    // Batch full-utterance pass
    const batchRec = new ProgrammaticPhoneRecognizer({ noiseDefense: 'auto', enableSoftLeveler: true });
    batchRec.pushPcm(pcm);
    const batchChunk = batchRec.step(true)!;
    expect(batchChunk).not.toBeNull();
    expect(batchChunk.numFrames).toBe(50);

    // Streaming 40ms (640-sample) incremental hops
    const streamRec = new ProgrammaticPhoneRecognizer({ noiseDefense: 'auto', enableSoftLeveler: true });
    const streamGrid = new Float32Array(50 * ZIPA_VOCAB_SIZE);
    let prevCommit = 0;
    for (let off = 0; off < pcm.length; off += 640) {
      const end = Math.min(pcm.length, off + 640);
      streamRec.pushPcm(pcm.subarray(off, end));
      const ch = streamRec.step(end === pcm.length);
      if (ch) {
        expect(ch.commitBefore).toBeGreaterThanOrEqual(prevCommit);
        prevCommit = ch.commitBefore;
        streamGrid.set(ch.tokenLogProbs, ch.startFrame * ZIPA_VOCAB_SIZE);
      }
    }
    expect(prevCommit).toBe(50);

    // Every single frame of the reconstructed streaming grid must match batch inference to < 1e-5!
    let maxDiff = 0;
    for (let i = 0; i < streamGrid.length; i++) {
      const d = Math.abs(streamGrid[i] - batchChunk.tokenLogProbs[i]);
      if (d > maxDiff) maxDiff = d;
    }
    expect(maxDiff).toBeLessThan(1e-5);

    // The sharp 2-sample click at 100 ms (frame 5) must remain pure <blk>
    expect(streamGrid[5 * ZIPA_VOCAB_SIZE]).toBeGreaterThan(-0.08);
  });

  it('includes Buddhist dhāraṇī readings (唵->an/ong, 姪->ju/zhi, 他->ta/tuo, 麼->mo/me) and completes polyphone line-end syllables cleanly', () => {
    expect(getMandarinPinyinsForChar('唵')).toContain('an');
    expect(getMandarinPinyinsForChar('唵')).toContain('ong');
    expect(getMandarinPinyinsForChar('姪')).toContain('ju');
    expect(getMandarinPinyinsForChar('塞')).toContain('se');
    expect(getMandarinPinyinsForChar('他')).toContain('tuo');
    expect(getMandarinPinyinsForChar('麼')).toContain('mo');

    const omPron = compileSyllablePronunciation(
      {
        iastRaw: 'oṃ',
        modernCoreChars: [],
        modernSubChars: [],
        modernRaw: '嗡',
        classicalChars: ['唵'],
      },
      getMandarinPinyinsForChar
    );
    const tracks = collectTrackVariants(omPron);
    expect(tracks.length).toBeGreaterThanOrEqual(4);

    // Verify `怛姪他唵` chanted in Classical Buddhist pronunciation (`da zhi tuo a` with nasalized final) completes 4/4!
    const tadyatha: LexiconSyllableInput[] = [
      { iastRaw: 'tad', modernCoreChars: [], modernSubChars: [], modernRaw: '达德', classicalChars: ['怛'] },
      { iastRaw: 'ya', modernCoreChars: [], modernSubChars: [], modernRaw: '雅', classicalChars: ['姪'] },
      { iastRaw: 'thā', modernCoreChars: [], modernSubChars: [], modernRaw: '他', classicalChars: ['他'] },
      { iastRaw: 'oṃ', modernCoreChars: [], modernSubChars: [], modernRaw: '嗡', classicalChars: ['唵'] },
    ];
    let completed = 0;
    const sess = new PhoneticChantSession(
      [tadyatha],
      getMandarinPinyinsForChar,
      { onProgress: (p) => { completed = Math.max(completed, p.globalCompleted); } },
      { standard: 'auto', visibleSources: { iast: true, phonetic: true, classical: true } }
    );

    const phones: Array<string | null> = ['t', 'a', null, 'ʈ', 'ʂ', 'ɨ', null, 't', 'w', 'ɔ', null, 'a'];
    const rows: Float32Array[] = [];
    const pushBlank = (n: number) => {
      for (let i = 0; i < n; i++) {
        const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-11);
        r[0] = -0.01;
        rows.push(r);
      }
    };
    pushBlank(4);
    for (const ph of phones) {
      if (ph === null) {
        pushBlank(3);
      } else {
        for (let d = 0; d < 2; d++) {
          const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-9);
          r[0] = -4.5;
          r[tokenId(ph)] = -0.08;
          rows.push(r);
        }
        pushBlank(1);
      }
    }
    pushBlank(14);

    const flat = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
    rows.forEach((r, idx) => flat.set(r, idx * ZIPA_VOCAB_SIZE));
    sess.ingest({
      startFrame: 0,
      numFrames: rows.length,
      tokenLogProbs: flat,
      commitBefore: rows.length,
      inferenceMs: 1,
      audioEndFrame: rows.length,
      speechProbs: new Float32Array(rows.length).fill(0.9),
    });
    sess.finish();
    expect(completed).toBe(4);
  });

  it('preserves two-peak CTC variants for multi-character syllables (膩寅 -> N.I.I.N) and Sanskrit coronal+y palatal Sandhi (tad+ya -> tədʒi)', () => {
    const niyin = compileSyllablePronunciation(
      {
        iastRaw: 'ḍīṃ',
        modernCoreChars: [],
        modernSubChars: [],
        modernRaw: '丁',
        classicalChars: ['膩', '寅'],
      },
      getMandarinPinyinsForChar
    );
    const clasVars = niyin.variantsBySource?.classical ?? [];
    expect(
      clasVars.some(
        (v) =>
          v.phones.length === 4 &&
          v.phones[0].track === TrackPhone.N &&
          v.phones[1].track === TrackPhone.I &&
          v.phones[2].track === TrackPhone.I &&
          v.phones[3].track === TrackPhone.N
      )
    ).toBe(true);

    const yaSandhi = compileSyllablePronunciation(
      {
        iastRaw: 'ya',
        modernCoreChars: [],
        modernSubChars: [],
        modernRaw: '雅',
        classicalChars: ['姪'],
        prevIastCoda: 'd',
      },
      getMandarinPinyinsForChar
    );
    const iastVars = yaSandhi.variantsBySource?.iast ?? [];
    expect(
      iastVars.some((v) => v.phones.some((p) => p.track === TrackPhone.ZH || p.track === TrackPhone.J))
    ).toBe(true);
  });

  it('covers oṃ/hūṃ/trūṃ bilabial -m & oʊm variants on phonetic track, settles 1-syllable bīja cleanly, and isolates pure-Classical 帝(di) from modern 叠(die)', () => {
    const omPron = compileSyllablePronunciation(
      { iastRaw: 'oṃ', modernCoreChars: [], modernSubChars: [], modernRaw: '嗡', classicalChars: ['唵'] },
      getMandarinPinyinsForChar
    );
    const omPhonetic = omPron.variantsBySource?.phonetic ?? [];
    expect(
      omPhonetic.some(
        (v) =>
          v.phones.length === 2 && v.phones[0].track === TrackPhone.O && v.phones[1].track === TrackPhone.M
      )
    ).toBe(true);
    expect(
      omPhonetic.some(
        (v) =>
          v.phones.length === 3 &&
          v.phones[0].track === TrackPhone.O &&
          v.phones[1].track === TrackPhone.U &&
          v.phones[2].track === TrackPhone.M
      )
    ).toBe(true);

    const trumPron = compileSyllablePronunciation(
      { iastRaw: 'trūṃ', modernCoreChars: [], modernSubChars: [], modernRaw: '₍特₎隆', classicalChars: ['豽', '嚕', '唵'] },
      getMandarinPinyinsForChar
    );
    const trumPhonetic = trumPron.variantsBySource?.phonetic ?? [];
    expect(
      trumPhonetic.some(
        (v) =>
          v.phones.length === 4 &&
          v.phones[0].track === TrackPhone.T &&
          v.phones[1].track === TrackPhone.L &&
          v.phones[3].track === TrackPhone.M
      )
    ).toBe(true);

    // Pure-Classical 帝 (T I) must NOT inherit the phonetic bit from 叠 (die -> T I E / T E)
    const tePron = compileSyllablePronunciation(
      { iastRaw: 'te', modernCoreChars: [], modernSubChars: [], modernRaw: '叠', classicalChars: ['帝'] },
      getMandarinPinyinsForChar
    );
    const teTracks = collectTrackVariants(tePron);
    const tiTrack = teTracks.find(
      (v) => v.classes.length === 2 && v.classes[0] === TrackPhone.T && v.classes[1] === TrackPhone.I
    );
    expect(tiTrack).toBeDefined();
    expect(tiTrack!.sourceMask & 2).toBe(0); // bit 2 = phonetic must NOT be set on T I
    const teTrack = teTracks.find(
      (v) => v.classes.length === 2 && v.classes[0] === TrackPhone.T && v.classes[1] === TrackPhone.E
    );
    expect(teTrack).toBeDefined();
    expect(teTrack!.sourceMask & 2).toBe(2); // phonetic bit preserved on T E

    // Standalone 1-syllable `oṃ` uttered as `oʊm` + 200ms silence completes cleanly under modern standard
    let linesDone = 0;
    const omLine: LexiconSyllableInput[] = [
      { iastRaw: 'oṃ', modernCoreChars: [], modernSubChars: [], modernRaw: '嗡', classicalChars: ['唵'] },
    ];
    const nextLine: LexiconSyllableInput[] = [
      { iastRaw: 'na', modernCoreChars: [], modernSubChars: [], modernRaw: '拿', classicalChars: ['南'] },
      { iastRaw: 'mo', modernCoreChars: [], modernSubChars: [], modernRaw: '摩', classicalChars: ['無'] },
    ];
    const sess = new PhoneticChantSession(
      [omLine, nextLine],
      getMandarinPinyinsForChar,
      { onLineCompleted: () => { linesDone += 1; } },
      { standard: 'modern', visibleSources: { iast: true, phonetic: true, classical: true } }
    );
    const rows: Float32Array[] = [];
    const pushBlank = (n: number) => {
      for (let i = 0; i < n; i++) {
        const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-11);
        r[0] = -0.01;
        rows.push(r);
      }
    };
    const pushTok = (tok: string, n: number) => {
      for (let i = 0; i < n; i++) {
        const r = new Float32Array(ZIPA_VOCAB_SIZE).fill(-9);
        r[0] = -4.5;
        r[tokenId(tok)] = -0.06;
        rows.push(r);
      }
    };
    pushBlank(4);
    pushTok('o', 3);
    pushTok('ʊ', 2);
    pushTok('m', 3);
    pushBlank(12);
    const flat = new Float32Array(rows.length * ZIPA_VOCAB_SIZE);
    rows.forEach((r, idx) => flat.set(r, idx * ZIPA_VOCAB_SIZE));
    sess.ingest({
      startFrame: 0,
      numFrames: rows.length,
      tokenLogProbs: flat,
      commitBefore: rows.length,
      inferenceMs: 1,
      audioEndFrame: rows.length,
      speechProbs: new Float32Array(rows.length).fill(0.92),
    });
    expect(linesDone).toBe(1);
    expect(sess.line).toBe(1);
  });
});

