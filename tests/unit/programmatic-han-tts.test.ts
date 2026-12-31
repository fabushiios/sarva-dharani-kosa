/**
 * tests/unit/programmatic-han-tts.test.ts
 *
 * Comprehensive verification of:
 *   1. Native Programmatic Chinese Matcha-OT-CFM + Vocos-16kHz WASM SIMD128 engine
 *      - Cloudflare Pages < 23.5 MiB weight pack invariants (`prog-han-matcha.bin`, `prog-han-vocos.bin`)
 *      - 100.0% ZERO-UNK, ZERO-UNTRAINED Matcha token coverage across all 44,692 Unihan CJK chars
 *      - Strict exclusion of pad `0` and untrained `:` (`3`) tokens
 *      - White-box programmatic duration hooks (`(引)` elongation, `(二合)` conjunct tightening, solemn cadence)
 *      - End-to-end 48 kHz studio broadcast audio synthesis (mono & stereo hall), -1.0 dBFS mastering,
 *        and strictly monotonic frame-synced `charTimings`
 *      - `hanSutraAudioEngine` state, legacy mode migration, and articulation tuning controls
 *   2. Classical Chinese pre-populated verse segmentation & single-layer Theater interlinear safety
 *      - `db25-K0308` gigantic woodblock lines cleanly segmented into 6-14 Han-char clauses (zero overflow)
 *      - Surrogate-pair safe handling of CJK Ext-B glyphs like `𤙖` (U+24656)
 *      - Single-layer (`字层 1`) `buildSemanticTheaterVerseSegments` never collapses long lines into 1 giant row
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  analyzeBuddhistChineseG2p,
  buildSutraRecitationClauses,
  ensureUnihanPinyinLoaded,
} from '../../src/core/chinese/buddhistG2p';
import {
  MATCHA_ZH_PINYIN_TO_ID,
  MATCHA_ZH_PUNCT_IDS,
  resolveMatchaZhPinyinId,
  resolveMatchaZhPunctId,
} from '../../src/core/chinese/hanMatchaVocab';
import {
  HAN_ARTICULATION_PRESETS,
  planHanUtterance,
} from '../../src/core/chinese/hanPhoneticBlueprint';
import {
  PROGRAMMATIC_HAN_TARGET_SR,
  synthesizeProgrammaticHanLoaded,
  upsample16kTo48kPolyphase,
} from '../../src/services/audio/programmaticHanTts';
import {
  hanSutraAudioEngine,
  isHanModelMode,
  isProgrammaticHanMode,
} from '../../src/services/audio/hanSutraAudioEngine';
import {
  buildStarterTheaterVerses,
  needsExistingHanVersesSegmentation,
} from '../../src/core/theater/theaterEntryHydrator';
import { buildSemanticTheaterVerseSegments } from '../../src/core/theater/theaterInterlinear';
import type { DharaniEntry } from '../../src/types/dharani';

const ROOT = process.cwd();

describe('Programmatic Chinese Matcha-Vocos 48kHz Engine', () => {
  it('ships both PVTS v6 weight packs strictly below Cloudflare Pages 24 MiB single-file cap', () => {
    const matchaPath = path.join(ROOT, 'public/audio/prog-han-matcha.bin');
    const vocosPath = path.join(ROOT, 'public/audio/prog-han-vocos.bin');
    expect(fs.existsSync(matchaPath)).toBe(true);
    expect(fs.existsSync(vocosPath)).toBe(true);

    const mBytes = fs.statSync(matchaPath).size;
    const vBytes = fs.statSync(vocosPath).size;
    expect(mBytes).toBeGreaterThan(10 * 1024 * 1024);
    expect(vBytes).toBeGreaterThan(10 * 1024 * 1024);
    expect(mBytes).toBeLessThan(23.5 * 1024 * 1024);
    expect(vBytes).toBeLessThan(23.5 * 1024 * 1024);

    // Check PVTS v6 magic header
    const mHdr = fs.readFileSync(matchaPath).subarray(0, 8);
    const vHdr = fs.readFileSync(vocosPath).subarray(0, 8);
    expect(mHdr.subarray(0, 4).toString('ascii')).toBe('PVTS');
    expect(mHdr.readUInt32LE(4)).toBe(6);
    expect(vHdr.subarray(0, 4).toString('ascii')).toBe('PVTS');
    expect(vHdr.readUInt32LE(4)).toBe(6);
  });

  it('guarantees 100% zero-UNK coverage across all Unihan pinyins and forbids pad 0 / untrained colon 3', async () => {
    await ensureUnihanPinyinLoaded();
    const unihanSrc = fs.readFileSync(
      path.join(ROOT, 'src/core/chinese/generated/unihanTonedPinyin.ts'),
      'utf8'
    );
    const pinyins = Array.from(
      new Set(Array.from(unihanSrc.matchAll(/(?:^|\\n)([a-z]+[1-5]):/g), (m) => m[1]))
    );
    expect(pinyins.length).toBeGreaterThan(1300);

    for (const py of pinyins) {
      const id = resolveMatchaZhPinyinId(py);
      expect(id, `missing Matcha token for Unihan pinyin ${py}`).not.toBeNull();
      expect(id!).toBeGreaterThan(0);
      expect(id!).not.toBe(3); // never untrained colon
    }

    // Punctuation safety: colon maps to trained comma (4), never untrained colon (3)
    expect(resolveMatchaZhPunctId('：')).toBe(MATCHA_ZH_PUNCT_IDS[',']);
    expect(resolveMatchaZhPunctId(':')).toBe(MATCHA_ZH_PUNCT_IDS[',']);
    expect(resolveMatchaZhPunctId('。')).toBe(MATCHA_ZH_PUNCT_IDS['.']);
    expect(Object.values(MATCHA_ZH_PINYIN_TO_ID).every((id) => id > 0 && id !== 3)).toBe(true);
  });

  it('compiles Buddhist审音 + Tang Esoteric (引)/(二合) glosses into white-box duration multipliers', async () => {
    await ensureUnihanPinyinLoaded();
    const g2p = analyzeBuddhistChineseG2p(
      '南無阿彌陀佛，鉢囉(二合)設訖哆(二合)曩野(引)',
      { isMantraContext: true }
    );
    const plan = planHanUtterance(g2p, HAN_ARTICULATION_PRESETS['broadcast-pure'].config);
    expect(plan.hanCount).toBe(13);
    expect(plan.tokenIds.every((id) => id > 0 && id !== 3)).toBe(true);
    expect(plan.roles).toContain('elongated');
    expect(plan.roles).toContain('conjunct-lead');

    const elongIdx = plan.roles.indexOf('elongated');
    const leadIdx = plan.roles.indexOf('conjunct-lead');
    expect(plan.durationMultipliers[elongIdx]).toBeGreaterThan(1.3);
    expect(plan.durationMultipliers[leadIdx]).toBeLessThan(0.85);
  });

  it('disambiguates scripture fascicle 卷 -> juan4 and inserts subtle prosodic breath before fascicle suffix', async () => {
    await ensureUnihanPinyinLoaded();

    const huayan = analyzeBuddhistChineseG2p('大方廣佛華嚴經卷第一');
    const huayanPinyins = huayan.tokens.filter((t) => t.isHan).map((t) => t.pinyinNumbered);
    expect(huayanPinyins).toEqual([
      'da4',
      'fang1',
      'guang3',
      'fo2',
      'hua2',
      'yan2',
      'jing1',
      'juan4',
      'di4',
      'yi1',
    ]);
    const juanTok = huayan.tokens.find((t) => t.char === '卷');
    expect(juanTok?.pinyinMarked).toBe('juàn');
    expect(juanTok?.isBuddhistOverride).toBe(true);
    expect(huayan.homophoneSafeText).toContain('眷');

    // Blueprint inserts a subtle prosodic comma pause between 經 and 卷 (preventing Matcha from collapsing 嚴經 -> yīn)
    const huayanPlan = planHanUtterance(huayan, HAN_ARTICULATION_PRESETS['broadcast-pure'].config);
    expect(huayanPlan.hanCount).toBe(10);
    expect(huayanPlan.roles).toEqual([
      'han',
      'han',
      'han',
      'han',
      'han',
      'han',
      'han',
      'punct-comma',
      'han',
      'han',
      'han',
      'synthetic-end',
    ]);
    expect(huayanPlan.g2pTokenIndices[7]).toBe(-1);

    // Terminal fascicle position marker (`卷上`) also pauses cleanly
    const juanShang = analyzeBuddhistChineseG2p('華嚴經卷上');
    const juanShangPlan = planHanUtterance(juanShang);
    expect(juanShangPlan.roles).toContain('punct-comma');

    // Prose compound `此經卷中有所說` keeps juan4 WITHOUT inserting an artificial mid-clause pause
    const prose = analyzeBuddhistChineseG2p('此經卷中有所說');
    expect(prose.tokens.find((t) => t.char === '卷')?.pinyinNumbered).toBe('juan4');
    const prosePlan = planHanUtterance(prose);
    expect(prosePlan.roles).not.toContain('punct-comma');

    // Verb/curling senses `卷起` and `舒卷` stay juan3
    expect(analyzeBuddhistChineseG2p('卷起').tokens.find((t) => t.char === '卷')?.pinyinNumbered).toBe('juan3');
    expect(analyzeBuddhistChineseG2p('舒卷').tokens.find((t) => t.char === '卷')?.pinyinNumbered).toBe('juan3');

    // Generalized CBETA header & translator byline prosody pauses
    const kumPlan = planHanUtterance(analyzeBuddhistChineseG2p('姚秦三藏法師鳩摩羅什譯'));
    expect(kumPlan.roles.filter((r) => r === 'punct-comma').length).toBe(1);
    const pumenPlan = planHanUtterance(analyzeBuddhistChineseG2p('妙法蓮華經觀世音菩薩普門品第二十五'));
    expect(pumenPlan.roles.filter((r) => r === 'punct-comma').length).toBe(2);
    const pin1Plan = planHanUtterance(analyzeBuddhistChineseG2p('世間淨眼品第一之一'));
    expect(pin1Plan.roles.filter((r) => r === 'punct-comma').length).toBe(1);

    // Classical Chinese Buddhist polyphone regression checks
    const pyOf = (s: string, ch: string) =>
      analyzeBuddhistChineseG2p(s).tokens.find((t) => t.char === ch)?.pinyinNumbered;
    expect(pyOf('還歸本處', '還')).toBe('huan2');
    expect(pyOf('更相瞻視', '更')).toBe('geng1');
    expect(pyOf('出沒自在', '沒')).toBe('mo4');
    expect(pyOf('隱沒無蹤', '沒')).toBe('mo4');
    expect(pyOf('觀察諸法差別相', '差')).toBe('cha1');
    expect(pyOf('觀察諸法差別相', '相')).toBe('xiang4');
    expect(pyOf('遠離一切顛倒相', '倒')).toBe('dao4');
    expect(pyOf('遠離一切顛倒相', '相')).toBe('xiang4');
    expect(pyOf('星宿羅列', '宿')).toBe('xiu4');
    expect(pyOf('不可稱量', '量')).toBe('liang2');
    expect(pyOf('稱性起修', '稱')).toBe('chen4');
    expect(pyOf('省察己過', '省')).toBe('xing3');
    expect(pyOf('鮮少能行', '鮮')).toBe('xian3');
    expect(pyOf('負荷大法', '荷')).toBe('he4');
    expect(pyOf('曾無間斷', '間')).toBe('jian4');
    expect(pyOf('寧捨身命', '寧')).toBe('ning4');
    expect(pyOf('一切世間天人阿修羅皆應供養', '應')).toBe('ying1');
    expect(pyOf('如來應供正遍知', '應')).toBe('ying4');
    expect(pyOf('遠離顛倒夢想', '倒')).toBe('dao4');
    expect(pyOf('功德不可量', '量')).toBe('liang2');
    expect(pyOf('可以身相見如來', '相')).toBe('xiang4');
    expect(pyOf('身相即非身相', '相')).toBe('xiang4');
    expect(pyOf('若見諸相非相', '相')).toBe('xiang4');
  });

  it('upsamples 16kHz -> 48kHz cleanly with exact 3x Kaiser polyphase unity DC gain', () => {
    const dc = new Float32Array(64).fill(0.5);
    const up = upsample16kTo48kPolyphase(dc);
    expect(up.length).toBe(192);
    for (let i = 24; i < 168; i++) {
      expect(Math.abs(up[i] - 0.5)).toBeLessThan(1e-5);
    }
  });

  it(
    'synthesizes genuine 48kHz studio broadcast audio with white-box duration modulation and frame-synced charTimings',
    async () => {
      const pure = await synthesizeProgrammaticHanLoaded('南無阿彌陀佛。', {
        style: 'broadcast-pure',
        preset: 'broadcast-pure',
        rate: 1.0,
        seed: 108,
      });

      expect(pure.sampleRate).toBe(PROGRAMMATIC_HAN_TARGET_SR);
      expect(pure.channels.length).toBe(1);
      expect(pure.pcm48k.length).toBeGreaterThan(48000 * 0.8);
      expect(pure.durationSec).toBeGreaterThan(0.8);

      // Finite & mastered to -1.0 dBFS (~0.891)
      let peak = 0;
      let energy = 0;
      for (let i = 0; i < pure.pcm48k.length; i++) {
        const v = pure.pcm48k[i];
        expect(Number.isFinite(v)).toBe(true);
        const a = Math.abs(v);
        if (a > peak) peak = a;
        energy += v * v;
      }
      expect(peak).toBeGreaterThan(0.85);
      expect(peak).toBeLessThanOrEqual(0.91);
      expect(Math.sqrt(energy / pure.pcm48k.length)).toBeGreaterThan(0.05);

      // Frame-synced charTimings strictly monotonic and aligned to all 6 Han chars
      expect(pure.charTimings.length).toBe(6);
      for (let i = 0; i < pure.charTimings.length; i++) {
        const cur = pure.charTimings[i];
        expect(cur.endSec).toBeGreaterThan(cur.startSec);
        expect(pure.g2p.tokens[cur.tokenIdx]?.isHan).toBe(true);
        if (i > 0) {
          expect(cur.startSec).toBeGreaterThanOrEqual(pure.charTimings[i - 1].endSec - 1e-4);
        }
      }

      // White-box solemn preset produces measurably longer duration than broadcast-pure
      const solemn = await synthesizeProgrammaticHanLoaded('南無阿彌陀佛。', {
        style: 'solemn-chant',
        preset: 'solemn-chant',
        rate: 1.0,
        seed: 108,
      });
      expect(solemn.durationSec).toBeGreaterThan(pure.durationSec * 1.08);

      // Hall resonance produces stereo 2-channel 48 kHz PCM with smooth reverb tail
      const hall = await synthesizeProgrammaticHanLoaded('南無阿彌陀佛。', {
        style: 'hall-resonance',
        preset: 'broadcast-pure',
        rate: 1.0,
        seed: 108,
      });
      expect(hall.channels.length).toBe(2);
      expect(hall.channels[0].length).toBe(hall.channels[1].length);
      expect(hall.channels[0].length).toBeGreaterThan(pure.pcm48k.length);
    },
    60000
  );

  it('migrates legacy Piper/Kokoro modes to Matcha-Vocos model modes and separates zero-download programmatic speech', () => {
    expect(isHanModelMode('programmatic-han-48k')).toBe(true);
    expect(isHanModelMode('programmatic-han-solemn')).toBe(true);
    expect(isHanModelMode('programmatic-han-hall')).toBe(true);
    expect(isHanModelMode('instant-corrected-speech')).toBe(false);

    hanSutraAudioEngine.setMode('neural-vits-48k');
    expect(hanSutraAudioEngine.getState().mode).toBe('programmatic-han-48k');
    expect(isProgrammaticHanMode(hanSutraAudioEngine.getState().mode)).toBe(true);
    expect(isHanModelMode(hanSutraAudioEngine.getState().mode)).toBe(true);

    hanSutraAudioEngine.setMode('neural-kokoro-hall');
    expect(hanSutraAudioEngine.getState().mode).toBe('programmatic-han-hall');

    hanSutraAudioEngine.setArticulationPreset('teaching-clear');
    expect(hanSutraAudioEngine.getState().articulationPreset).toBe('teaching-clear');
    expect(hanSutraAudioEngine.getState().articulation.presenceDb).toBeCloseTo(1.4, 2);

    hanSutraAudioEngine.updateArticulation({ elongationRatio: 1.85 });
    expect(hanSutraAudioEngine.getState().articulation.elongationRatio).toBeCloseTo(1.85, 2);

    hanSutraAudioEngine.resetArticulation();
    expect(hanSutraAudioEngine.getState().articulation.elongationRatio).toBeCloseTo(
      HAN_ARTICULATION_PRESETS['teaching-clear'].config.elongationRatio,
      2
    );

    // Restore default broadcast-pure mode cleanly
    hanSutraAudioEngine.setMode('programmatic-han-48k');
    hanSutraAudioEngine.setArticulationPreset('broadcast-pure');
  });

  it(
    'locks charTimings to real acoustic speech energy (no MAS freeze or dead-silence highlight drift)',
    async () => {
      const mantra = await synthesizeProgrammaticHanLoaded('那謨薩婆若耶', {
        isMantraContext: true,
        style: 'broadcast-pure',
        preset: 'broadcast-pure',
        rate: 1.0,
        seed: 7,
      });
      expect(mantra.charTimings.length).toBe(6);

      // Every single character span must sit on genuine spoken energy (zero dead-silence tokens)
      // and stay within smooth physiological bounds (no 841ms MAS freeze, no 32ms flash)
      for (const ct of mantra.charTimings) {
        const durMs = (ct.endSec - ct.startSec) * 1000;
        expect(durMs).toBeGreaterThanOrEqual(95);
        expect(durMs).toBeLessThanOrEqual(380);
        const s0 = Math.max(0, Math.floor(ct.startSec * mantra.sampleRate));
        const s1 = Math.min(mantra.pcm48k.length, Math.floor(ct.endSec * mantra.sampleRate));
        let e = 0;
        for (let k = s0; k < s1; k++) e += mantra.pcm48k[k] * mantra.pcm48k[k];
        const rms = s1 > s0 ? Math.sqrt(e / (s1 - s0)) : 0;
        expect(rms).toBeGreaterThan(0.035);
      }

      // Comma pause alignment: real silence gap preserved between `薩` and `行`
      const sutra = await synthesizeProgrammaticHanLoaded('觀自在菩薩，行深般若波羅蜜多時。', {
        isMantraContext: true,
        style: 'broadcast-pure',
        preset: 'broadcast-pure',
        rate: 1.0,
        seed: 7,
      });
      expect(sutra.charTimings.length).toBe(14);
      const saTiming = sutra.charTimings[4]; // 薩
      const xingTiming = sutra.charTimings[5]; // 行
      expect(xingTiming.startSec - saTiming.endSec).toBeGreaterThan(0.12);
    },
    60000
  );

  it('keeps coarse meta listeners at 0 notifications during high-frequency karaoke char and progress ticks', () => {
    let coarseCalls = 0;
    let charCalls = 0;
    let progressCalls = 0;
    let lastProgress = -1;

    const unsubCoarse = hanSutraAudioEngine.subscribeCoarseMeta(() => {
      coarseCalls++;
    });
    const unsubChar = hanSutraAudioEngine.subscribeCharMeta(() => {
      charCalls++;
    });
    const unsubProg = hanSutraAudioEngine.subscribeProgress((snap) => {
      progressCalls++;
      lastProgress = snap.progressFraction;
    });

    try {
      const priv = hanSutraAudioEngine as unknown as {
        emitLiveKaraokeTick: (charIdx: number | null, frac: number) => void;
      };
      // Simulate 10 RAF frames across 3 characters
      priv.emitLiveKaraokeTick(0, 0.05);
      priv.emitLiveKaraokeTick(0, 0.12);
      priv.emitLiveKaraokeTick(0, 0.2);
      priv.emitLiveKaraokeTick(1, 0.35);
      priv.emitLiveKaraokeTick(1, 0.45);
      priv.emitLiveKaraokeTick(2, 0.72);
      priv.emitLiveKaraokeTick(2, 0.95);

      // Coarse subscribers (like 10k-line DouyinMantraTheater) MUST incur 0 renders!
      expect(coarseCalls).toBe(0);
      // Leaf char subscribers only fire on the 3 discrete character changes (0 -> 1 -> 2)
      expect(charCalls).toBe(3);
      // GPU progress bar receives all 7 smooth updates
      expect(progressCalls).toBe(7);
      expect(lastProgress).toBeCloseTo(0.95, 2);
      expect(hanSutraAudioEngine.getCharMetaSnapshot().activeCharIndex).toBe(2);
    } finally {
      unsubCoarse();
      unsubChar();
      unsubProg();
      hanSutraAudioEngine.stop();
    }
  });
});

describe('Pre-populated Classical Chinese verse segmentation & Theater single-layer safety (db25-K0308)', () => {
  it('segments gigantic unpunctuated Tang dhāraṇī + prose blocks cleanly without splitting Ext-B surrogates', async () => {
    const rawBlock =
      '那謨薩婆若耶唵多他揭都烏瑟膩沙阿那婆盧吉跢慕囉駄阿鉢囉底訶多烏瑟膩沙馱迦馱迦毘馱迦毘馱迦陀囉陀囉毘陁囉毘陁囉瞋馱瞋馱頻馱頻馱嗚𤙖嗚𤙖㧊㧊㧊莎訶若有受持此法輪印陁羅尼者當知是人獲得無量無邊不可思議功德聚';

    const clauses = buildSutraRecitationClauses(
      [{ index: 0, text: rawBlock, kind: 'dharani' }],
      12
    );
    expect(clauses.length).toBeGreaterThanOrEqual(8);

    // Zero orphaned UTF-16 surrogates (e.g. `𤙖` U+24656 must remain intact)
    for (const c of clauses) {
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(c.text)).toBe(false);
      const cpCount = Array.from(c.text.replace(/[，。！？；：、\s]/g, '')).length;
      expect(cpCount).toBeLessThanOrEqual(14);
    }

    // Mantra closer `莎訶` cleanly separates mantra from prose `若有受持...`
    const sahaClause = clauses.find((c) => c.text.includes('莎訶'));
    expect(sahaClause).toBeDefined();
    expect(sahaClause!.text.endsWith('莎訶')).toBe(true);
    expect(clauses.some((c) => c.text.includes('嗚𤙖嗚𤙖'))).toBe(true);

    // Pre-populated entry detection & starter hydration
    const mockEntry = {
      id: 'db25-K0308-mock',
      titleZh: '佛說陀羅尼集經（高丽大藏经 K0308）',
      titleSanskritIast: '',
      titleEnglish: '',
      categoryId: 'canon',
      taishoNo: 'K0308',
      translatorZh: '阿地瞿多',
      sutraSourceZh: '高丽大藏经',
      deityZh: '',
      meritsAndSummaryZh: '',
      recitationTipsZh: '',
      verses: [
        {
          id: 'v1',
          index: 1,
          iast: '',
          siddham: '',
          devanagari: '',
          classicalTranslitZh: rawBlock,
          modernPhoneticZh: '',
          ipa: '',
          meaningZh: '',
          meaningEn: '',
        },
      ],
    } as unknown as DharaniEntry;

    expect(needsExistingHanVersesSegmentation(mockEntry)).toBe(true);
    const segmented = buildStarterTheaterVerses(mockEntry);
    expect(segmented.length).toBeGreaterThanOrEqual(8);
    expect(segmented.every((v) => Array.from(v.classicalTranslitZh).length <= 16)).toBe(true);

    // Single-layer mode (`字层 1`) MUST still segment an ultra-long plain Han verse if passed directly
    const { resolveTheaterVerseDisplay } = await import('../../src/core/theater/theaterFeed');
    const singleLayerSegs = buildSemanticTheaterVerseSegments({
      verse: mockEntry.verses[0],
      verseIdx: 0,
      display: resolveTheaterVerseDisplay(mockEntry.verses[0]),
      layers: {
        siddham: false,
        devanagari: false,
        iast: false,
        classicalZh: true,
        modernZh: false,
        meaningZh: false,
        meaningEn: false,
      },
    });
    expect(singleLayerSegs.length).toBeGreaterThanOrEqual(8);
  });
});
