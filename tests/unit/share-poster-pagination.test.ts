import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DharaniEntry, DharaniVerse } from '../../src/types/kosaTypes';
import {
  buildDefaultPosterLayers,
  buildPosterPageFileName,
  buildPosterZipFileName,
  DEFAULT_POSTER_LAYOUT_STYLE,
  DEFAULT_POSTER_THEME,
  extractEntrySiddhamBlocks,
  OFFICIAL_WEBSITE_URL,
  planDharaniSharePosterPages,
  type PosterLayerSelection,
  type TextMeasureContext,
} from '../../src/services/share/sharePosterRenderer';
import { buildDharaniShareUrl } from '../../src/core/share/shareUrlCodec';
import { buildStoreZip, computeCrc32 } from '../../src/core/share/zipArchive';

/**
 * Deterministic Canvas2D text-measurement mock for fast Node/Vitest pagination testing.
 */
function createMockMeasureContext(): TextMeasureContext {
  const ctx: TextMeasureContext = {
    font: '24px sans-serif',
    measureText(text: string): TextMetrics {
      const m = this.font.match(/(\d+(?:\.\d+)?)px/);
      const fontSize = m ? Number(m[1]) : 24;
      let width = 0;
      for (const ch of Array.from(text)) {
        const cp = ch.codePointAt(0) ?? 0x20;
        if (ch === ' ') {
          width += fontSize * 0.32;
        } else if (
          (cp >= 0x4e00 && cp <= 0x9fff) ||
          (cp >= 0x3400 && cp <= 0x4dbf) ||
          (cp >= 0x11580 && cp <= 0x115ff) || // Siddham
          (cp >= 0x0900 && cp <= 0x097f) // Devanagari
        ) {
          width += fontSize * 0.98;
        } else {
          width += fontSize * 0.56;
        }
      }
      return { width } as TextMetrics;
    },
  };
  return ctx;
}

const DEFAULT_LAYERS: PosterLayerSelection = {
  showSiddham: true,
  showModernPhoneticZh: true,
  showPhoneticIastBracket: false,
  showIast: true,
  showDevanagari: false,
  showClassicalZh: true,
  showMeaningZh: true,
  showMeaningEn: false,
  showIpa: false,
  showBijaSeal: true,
  showHeaderMeta: true,
};

function makeSyntheticEntry(verseCount: number, longSingleVerse = false): DharaniEntry {
  const sampleClauses = [
    {
      iast: 'namo bhagavate uṣṇīṣāya śuddhe viraje vimale svāhā',
      classical: '南无薄伽伐帝乌瑟尼沙耶输提微啰誓微末丽莎诃',
      modern: '拿摩 巴嘎哇跌 乌₍瑟₎尼沙呀 舒叠 维啦杰 维嘛列 司哇哈',
      meaningZh: '归命世尊佛顶清净无垢陀罗尼圆满成就！',
      meaningEn: 'Homage to the Blessed One, pure spotless Uṣṇīṣa, svāhā!',
    },
    {
      iast: 'namaḥ sarva-buddha-bodhisattvebhyaḥ bhaiṣajyaguru-vaiḍūrya-prabharājāya tathāgatāyārhate samyaksaṃbuddhāya',
      classical: '南无萨嚩勃陀冒地萨埵毗药鞞杀社窭噜薜琉璃钵喇婆喝啰阇也怛他揭多也阿啰喝帝三藐三勃陀也',
      modern: '拿嘛₍赫₎ 萨₍尔₎哇 布达 博地萨₍特₎维₍比₎呀₍赫₎ 拜沙₍吉₎呀古鲁 外度₍尔₎呀 ₍普₎啦巴啦加呀',
      meaningZh: '礼敬一切诸佛菩萨暨药师琉璃光如来应供正等觉。',
      meaningEn: 'Homage to all Buddhas, Bodhisattvas, and the Medicine Master Tathāgata.',
    },
    {
      iast: 'oṃ anale anale viśade viśade vīra vajradhare bandha bandhani vajrapāṇi phaṭ hūṃ bhrūṃ svāhā',
      classical: '唵阿那隶阿那隶毗舍提毗舍提鞞啰跋阇啰陀唎盘陀盘陀你跋阇啰谤尼泮虎昕都嚧瓮莎婆诃',
      modern: '嗡 阿拿列 阿拿列 维沙叠 维沙叠 维啦 哇₍吉₎啦达列 班达 班达尼 哇₍吉₎啦巴尼 帕₍特₎ 吽 勃噜姆 司哇哈',
      meaningZh: '嗡！威光炽盛清净无垢金刚手大勇猛者，结界守护破除一切魔障！',
      meaningEn: 'Oṃ! Radiant pure Vajra-holder hero, bind and protect, phaṭ hūṃ bhrūṃ svāhā!',
    },
  ];

  const verses: DharaniVerse[] = Array.from({ length: verseCount }, (_, idx) => {
    const sample = sampleClauses[idx % sampleClauses.length];
    const repeat = longSingleVerse ? 14 : 1;
    return {
      id: `test-v-${idx + 1}`,
      index: idx + 1,
      iast: Array.from({ length: repeat }, () => sample.iast).join(' '),
      classicalTranslitZh: Array.from({ length: repeat }, () => sample.classical).join('，'),
      modernPhoneticZh: Array.from({ length: repeat }, () => sample.modern).join(' '),
      meaningZh: Array.from({ length: repeat }, () => sample.meaningZh).join(''),
      meaningEn: Array.from({ length: repeat }, () => sample.meaningEn).join(' '),
      words: [],
    };
  });

  return {
    id: 'surangama-dharani-test',
    titleZh:
      '大佛顶如来放光悉怛多般怛啰无上宝印十方如来清净海眼大白伞盖首楞严王陀罗尼（五会427句）',
    titleSanskritIast: 'Mahā-tathāgatoṣṇīṣa-sitātapatra-aparājita-pratyaṅgirā-dhāraṇī',
    titleEnglish: 'Śūraṅgama Sitātapatra Dhāraṇī',
    categoryId: 'supreme-mantras',
    taishoNo: 'T19n0945',
    translatorZh: '唐·般剌蜜帝 译',
    sutraSourceZh: '《大佛顶如来密因修证了义诸菩萨万行首楞严经》',
    deityZh: '大白伞盖佛顶如来',
    meritsAndSummaryZh: '首楞严神咒五会全本测试条目。',
    recitationTipsZh: '逐句持诵。',
    provenance: {
      sourceType: 'CBETA+GRETIL',
      editionCitation: 'Test Fixture',
      manuscriptNotesZh: 'Unit test fixture',
    },
    verses,
  };
}

describe('Share Poster Automatic Multi-Page Phone-Ratio Pagination', () => {
  it('keeps a short single verse on 1 exact phone-ratio page for both 9:16 and 3:4', () => {
    const entry = makeSyntheticEntry(1);
    const ctx = createMockMeasureContext();
    const blocks = extractEntrySiddhamBlocks(entry, [0], false);

    for (const ratio of ['9:16', '3:4'] as const) {
      const plan = planDharaniSharePosterPages(
        {
          entry,
          selectedVerseIndices: [0],
          selectedBlockIds: null,
          allBlocks: blocks,
          layers: DEFAULT_LAYERS,
          ratio,
          theme: 'xuan-light',
          layoutStyle: 'verse-rows',
          qrUrl: 'https://bhrum108-sarva-dharani-kosa.static.hf.space/?dharani=surangama&listen=1',
          voiceLabelZh: '古典男声',
          modeLabelZh: '48kHz 神经VITS',
        },
        ctx
      );

      expect(plan.canvasWidth).toBe(1080);
      expect(plan.canvasHeight).toBe(ratio === '3:4' ? 1440 : 1920);
      expect(plan.totalPages).toBe(1);
      expect(plan.pages).toHaveLength(1);
      expect(plan.pages[0].isContinuation).toBe(false);
      expect(plan.pages[0].usedBodyHeight).toBeLessThanOrEqual(
        plan.pages[0].availableBodyHeight
      );
      expect(buildPosterPageFileName(plan, 0)).toMatch(
        ratio === '3:4' ? /_梵音分享卡_3x4\.png$/ : /_梵音分享卡_9x16\.png$/
      );
    }
  });

  it('auto-splits 427-verse Śūraṅgama Mantra into exact 1080×1920 & 1080×1440 pages with zero truncation and zero overflow', () => {
    const entry = makeSyntheticEntry(427);
    const allIndices = Array.from({ length: 427 }, (_, i) => i);
    const ctx = createMockMeasureContext();
    const blocks = extractEntrySiddhamBlocks(entry, allIndices, false);

    for (const ratio of ['9:16', '3:4'] as const) {
      const t0 = performance.now();
      const plan = planDharaniSharePosterPages(
        {
          entry,
          selectedVerseIndices: allIndices,
          selectedBlockIds: null,
          allBlocks: blocks,
          layers: DEFAULT_LAYERS,
          ratio,
          theme: 'xuan-light',
          layoutStyle: 'verse-rows',
          qrUrl: 'https://bhrum108-sarva-dharani-kosa.static.hf.space/?dharani=surangama&listen=1',
          buildPageQrUrl: (startVerseIdx, single) =>
            buildDharaniShareUrl({
              baseUrl: 'https://bhrum108-sarva-dharani-kosa.static.hf.space/',
              entry,
              listen: true,
              startVerseIndex: startVerseIdx,
              singleVerse: single,
            }),
          voiceLabelZh: '古典男声',
          modeLabelZh: '48kHz 神经VITS',
        },
        ctx
      );
      const elapsedMs = performance.now() - t0;

      // Must be fast even for 427 verses
      expect(elapsedMs).toBeLessThan(2000);

      // Exact phone/social dimensions on every split page
      expect(plan.canvasWidth).toBe(1080);
      expect(plan.canvasHeight).toBe(ratio === '3:4' ? 1440 : 1920);
      expect(plan.totalPages).toBeGreaterThan(20);
      expect(plan.pages).toHaveLength(plan.totalPages);

      // Page 1 full header, Pages 2..N compact continuation header (more body room!)
      expect(plan.pages[0].isContinuation).toBe(false);
      expect(plan.pages[1].isContinuation).toBe(true);
      expect(plan.pages[1].availableBodyHeight).toBeGreaterThan(
        plan.pages[0].availableBodyHeight
      );

      // Every single verse 1..427 accounted for in exact order, zero drops, zero overflow
      const seenVerseNumbers: number[] = [];
      for (let i = 0; i < plan.pages.length; i++) {
        const p = plan.pages[i];
        expect(p.pageIndex).toBe(i);
        expect(p.pageNumber).toBe(i + 1);
        expect(p.totalPages).toBe(plan.totalPages);
        expect(p.verseCards.length).toBeGreaterThan(0);
        expect(p.usedBodyHeight).toBeLessThanOrEqual(p.availableBodyHeight);

        if (i > 0) {
          expect(p.qrUrl).toContain(`v=${p.startVerseIndex}`);
        }

        for (const card of p.verseCards) {
          seenVerseNumbers.push(card.verseNumber);
        }
      }

      expect(seenVerseNumbers).toHaveLength(427);
      expect(seenVerseNumbers[0]).toBe(1);
      expect(seenVerseNumbers[seenVerseNumbers.length - 1]).toBe(427);
      for (let i = 0; i < 427; i++) {
        expect(seenVerseNumbers[i]).toBe(i + 1);
      }

      // Zero-padded sortable page filenames & ZIP filename
      const f1 = buildPosterPageFileName(plan, 0);
      const fLast = buildPosterPageFileName(plan, plan.totalPages - 1);
      expect(f1).toContain(`_共${plan.totalPages}张_${ratio === '3:4' ? '3x4' : '9x16'}.png`);
      expect(f1 < fLast).toBe(true);
      expect(buildPosterZipFileName(plan)).toContain(`_全套${plan.totalPages}张_`);
    }
  });

  it('splits an oversized single verse into continuation sub-cards so it never overflows 3:4 or 9:16', () => {
    const entry = makeSyntheticEntry(1, true);
    const ctx = createMockMeasureContext();
    const blocks = extractEntrySiddhamBlocks(entry, [0], false);

    const allLayersOn: PosterLayerSelection = {
      showSiddham: true,
      showModernPhoneticZh: true,
      showPhoneticIastBracket: false,
      showIast: true,
      showDevanagari: true,
      showClassicalZh: true,
      showMeaningZh: true,
      showMeaningEn: true,
      showIpa: true,
      showBijaSeal: true,
      showHeaderMeta: true,
    };

    const plan = planDharaniSharePosterPages(
      {
        entry,
        selectedVerseIndices: [0],
        selectedBlockIds: null,
        allBlocks: blocks,
        layers: allLayersOn,
        ratio: '3:4',
        theme: 'sutra-dark',
        layoutStyle: 'verse-rows',
        qrUrl: 'https://bhrum108-sarva-dharani-kosa.static.hf.space/?dharani=long&listen=1',
        voiceLabelZh: '古典女声',
        modeLabelZh: '48kHz 神经VITS',
      },
      ctx
    );

    expect(plan.canvasWidth).toBe(1080);
    expect(plan.canvasHeight).toBe(1440);
    expect(plan.totalPages).toBeGreaterThan(1);

    for (const p of plan.pages) {
      expect(p.usedBodyHeight).toBeLessThanOrEqual(p.availableBodyHeight);
      expect(p.verseCards.length).toBeGreaterThan(0);
      for (const c of p.verseCards) {
        expect(c.continuationTotal).toBeGreaterThan(1);
        expect(c.continuationPart).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('auto-splits siddham-blocks grid layout with continuous global #1..#N block numbering', () => {
    const entry = makeSyntheticEntry(12);
    const indices = Array.from({ length: 12 }, (_, i) => i);
    const ctx = createMockMeasureContext();
    const blocks = extractEntrySiddhamBlocks(entry, indices, false);
    expect(blocks.length).toBeGreaterThan(30);

    const plan = planDharaniSharePosterPages(
      {
        entry,
        selectedVerseIndices: indices,
        selectedBlockIds: null,
        allBlocks: blocks,
        layers: DEFAULT_LAYERS,
        ratio: '9:16',
        theme: 'xuan-light',
        layoutStyle: 'siddham-blocks',
        qrUrl: 'https://bhrum108-sarva-dharani-kosa.static.hf.space/?dharani=grid&listen=1',
        voiceLabelZh: '古典男声',
        modeLabelZh: '48kHz 神经VITS',
      },
      ctx
    );

    expect(plan.canvasWidth).toBe(1080);
    expect(plan.canvasHeight).toBe(1920);
    expect(plan.totalPages).toBeGreaterThan(1);

    let expectedStart = 1;
    let totalCoveredBlocks = 0;
    for (const p of plan.pages) {
      expect(p.usedBodyHeight).toBeLessThanOrEqual(p.availableBodyHeight);
      expect(p.gridBlocks.length).toBeGreaterThan(0);
      expect(p.firstBlockNumber).toBe(expectedStart);
      expect(p.lastBlockNumber).toBe(expectedStart + p.gridBlocks.length - 1);
      expect(p.gridBlockStartIndex).toBe(expectedStart - 1);
      expectedStart += p.gridBlocks.length;
      totalCoveredBlocks += p.gridBlocks.length;
    }

    expect(totalCoveredBlocks).toBe(blocks.length);
  });

  it('gracefully emits 1 valid page when all content layers are toggled off', () => {
    const entry = makeSyntheticEntry(2);
    const ctx = createMockMeasureContext();
    const allOff: PosterLayerSelection = {
      showSiddham: false,
      showModernPhoneticZh: false,
      showPhoneticIastBracket: false,
      showIast: false,
      showDevanagari: false,
      showClassicalZh: false,
      showMeaningZh: false,
      showMeaningEn: false,
      showIpa: false,
      showBijaSeal: false,
      showHeaderMeta: false,
    };

    const plan = planDharaniSharePosterPages(
      {
        entry,
        selectedVerseIndices: [0, 1],
        selectedBlockIds: null,
        allBlocks: [],
        layers: allOff,
        ratio: '9:16',
        theme: 'xuan-light',
        layoutStyle: 'verse-rows',
        qrUrl: 'https://bhrum108-sarva-dharani-kosa.static.hf.space/?dharani=empty&listen=1',
        voiceLabelZh: '古典男声',
        modeLabelZh: '48kHz 神经VITS',
      },
      ctx
    );

    expect(plan.totalPages).toBe(1);
    expect(plan.canvasWidth).toBe(1080);
    expect(plan.canvasHeight).toBe(1920);
  });

  it('defaults to Image-2 compact-interlinear style, light theme, official URL, and 3-layer chanting content', () => {
    expect(DEFAULT_POSTER_LAYOUT_STYLE).toBe('compact-interlinear');
    expect(DEFAULT_POSTER_THEME).toBe('xuan-light');
    expect(OFFICIAL_WEBSITE_URL).toBe('https://sarvakosa.com');

    const sanskritDefaults = buildDefaultPosterLayers(false);
    expect(sanskritDefaults.showSiddham).toBe(true);
    expect(sanskritDefaults.showIast).toBe(true);
    expect(sanskritDefaults.showModernPhoneticZh).toBe(true);
    expect(sanskritDefaults.showHeaderMeta).toBe(true);
    expect(sanskritDefaults.showBijaSeal).toBe(false);
    expect(sanskritDefaults.showClassicalZh).toBe(false);
    expect(sanskritDefaults.showMeaningZh).toBe(false);

    const chineseDefaults = buildDefaultPosterLayers(true);
    expect(chineseDefaults.showClassicalZh).toBe(true);
    expect(chineseDefaults.showSiddham).toBe(false);
    expect(chineseDefaults.showIast).toBe(false);
    expect(chineseDefaults.showModernPhoneticZh).toBe(false);
  });

  it('dramatically compacts long dhāraṇīs in compact-interlinear mode with complete clause coverage and zero overflow', () => {
    const entry = makeSyntheticEntry(84);
    const allIndices = Array.from({ length: 84 }, (_, i) => i);
    const ctx = createMockMeasureContext();
    const blocks = extractEntrySiddhamBlocks(entry, allIndices, false);
    const compactLayers = buildDefaultPosterLayers(false);

    for (const ratio of ['9:16', '3:4'] as const) {
      const compactPlan = planDharaniSharePosterPages(
        {
          entry,
          selectedVerseIndices: allIndices,
          selectedBlockIds: null,
          allBlocks: blocks,
          layers: compactLayers,
          ratio,
          theme: DEFAULT_POSTER_THEME,
          layoutStyle: 'compact-interlinear',
          qrUrl: 'https://sarvakosa.com/?dharani=dabei&listen=1',
          buildPageQrUrl: (startVerseIdx, single) =>
            buildDharaniShareUrl({
              baseUrl: 'https://sarvakosa.com/',
              entry,
              listen: true,
              startVerseIndex: startVerseIdx,
              singleVerse: single,
            }),
          voiceLabelZh: '古典男声',
          modeLabelZh: '48kHz 神经VITS',
        },
        ctx
      );

      const verseRowsPlan = planDharaniSharePosterPages(
        {
          entry,
          selectedVerseIndices: allIndices,
          selectedBlockIds: null,
          allBlocks: blocks,
          layers: compactLayers,
          ratio,
          theme: DEFAULT_POSTER_THEME,
          layoutStyle: 'verse-rows',
          qrUrl: 'https://sarvakosa.com/?dharani=dabei&listen=1',
          voiceLabelZh: '古典男声',
          modeLabelZh: '48kHz 神经VITS',
        },
        ctx
      );

      // Compact interlinear must be dramatically more compact than verse-rows cards
      expect(compactPlan.isCompactInterlinear).toBe(true);
      expect(compactPlan.totalPages).toBeLessThan(Math.ceil(verseRowsPlan.totalPages / 2));

      const endedVerses = new Set<number>();
      for (const p of compactPlan.pages) {
        expect(p.compactBands.length).toBeGreaterThan(0);
        expect(p.usedBodyHeight).toBeLessThanOrEqual(p.availableBodyHeight);
        for (const band of p.compactBands) {
          for (const tok of band.tokens) {
            if (tok.isLastInVerse) endedVerses.add(tok.verseNumber);
          }
        }
      }
      expect(endedVerses.size).toBe(84);
      expect(endedVerses.has(1)).toBe(true);
      expect(endedVerses.has(84)).toBe(true);
    }
  });

  it('uniformly shrinks the corner QR footer across all 3 layout styles and both aspect ratios', () => {
    const entry = makeSyntheticEntry(6);
    const indices = [0, 1, 2, 3, 4, 5];
    const ctx = createMockMeasureContext();
    const blocks = extractEntrySiddhamBlocks(entry, indices, false);
    const layers = buildDefaultPosterLayers(false);

    for (const layoutStyle of ['compact-interlinear', 'verse-rows', 'siddham-blocks'] as const) {
      for (const ratio of ['9:16', '3:4'] as const) {
        const plan = planDharaniSharePosterPages(
          {
            entry,
            selectedVerseIndices: indices,
            selectedBlockIds: null,
            allBlocks: blocks,
            layers,
            ratio,
            theme: 'xuan-light',
            layoutStyle,
            qrUrl: 'https://sarvakosa.com/?dharani=test&listen=1',
            voiceLabelZh: '古典男声',
            modeLabelZh: '48kHz 神经VITS',
          },
          ctx
        );

        expect(plan.footer.qrSize).toBeGreaterThanOrEqual(80);
        expect(plan.footer.qrSize).toBeLessThanOrEqual(96);
        expect(plan.footer.height).toBeLessThanOrEqual(104);
      }
    }
  });

  it('handles compact-interlinear with oversized meaningZh and strictly Chinese-only entries without overflow', () => {
    const ctx = createMockMeasureContext();

    // 1. Oversized single verse with meaningZh & meaningEn enabled
    const longEntry = makeSyntheticEntry(1, true);
    const longBlocks = extractEntrySiddhamBlocks(longEntry, [0], false);
    const longPlan = planDharaniSharePosterPages(
      {
        entry: longEntry,
        selectedVerseIndices: [0],
        selectedBlockIds: null,
        allBlocks: longBlocks,
        layers: {
          ...buildDefaultPosterLayers(false),
          showMeaningZh: true,
          showMeaningEn: true,
        },
        ratio: '3:4',
        theme: 'sutra-dark',
        layoutStyle: 'compact-interlinear',
        qrUrl: 'https://sarvakosa.com/?dharani=long&listen=1',
        voiceLabelZh: '古典女声',
        modeLabelZh: '48kHz 神经VITS',
      },
      ctx
    );
    expect(longPlan.totalPages).toBeGreaterThanOrEqual(1);
    for (const p of longPlan.pages) {
      expect(p.usedBodyHeight).toBeLessThanOrEqual(p.availableBodyHeight);
      expect(p.compactBands.length).toBeGreaterThan(0);
    }

    // 2. Strictly Chinese-only entry (no IAST, zero Siddham blocks)
    const chineseEntry: DharaniEntry = {
      ...makeSyntheticEntry(12),
      verses: Array.from({ length: 12 }, (_, idx) => ({
        id: `zh-only-${idx + 1}`,
        index: idx + 1,
        iast: '',
        classicalTranslitZh: '南无喝啰怛那哆啰夜耶南无阿唎耶婆卢羯帝烁钵啰耶',
        modernPhoneticZh: '',
        meaningZh: '',
        meaningEn: '',
        words: [],
      })),
    };
    const zhPlan = planDharaniSharePosterPages(
      {
        entry: chineseEntry,
        selectedVerseIndices: Array.from({ length: 12 }, (_, i) => i),
        selectedBlockIds: null,
        allBlocks: [],
        layers: buildDefaultPosterLayers(true),
        ratio: '9:16',
        theme: 'xuan-light',
        layoutStyle: 'compact-interlinear',
        qrUrl: 'https://sarvakosa.com/?dharani=zh-only&listen=1',
        voiceLabelZh: '古典男声',
        modeLabelZh: '48kHz 神经VITS',
      },
      ctx
    );
    expect(zhPlan.totalPages).toBe(1);
    expect(zhPlan.pages[0].compactBands.length).toBeGreaterThan(0);
    expect(zhPlan.pages[0].usedBodyHeight).toBeLessThanOrEqual(
      zhPlan.pages[0].availableBodyHeight
    );
  });

  it('merges consecutive Ren Hui Classical Chinese prose clauses into full-width justified lines without ragged gaps while isolating headings', () => {
    const ctx = createMockMeasureContext();
    const sutraClauses: Array<{ text: string; kind?: 'head' | 'text' | 'dharani' }> = [
      { text: '廣大寶樓閣善住秘密陀羅尼', kind: 'head' },
      { text: '經卷上', kind: 'head' },
      { text: '大唐天竺三藏菩提流志奉詔', kind: 'head' },
      { text: '譯', kind: 'head' },
      { text: '序品第一', kind: 'head' },
      { text: '如是我聞：一時，佛在王舍大城，', kind: 'text' },
      { text: '於初會時降伏拘胝魔軍及調伏一切外道，', kind: 'text' },
      { text: '捨離生死，度諸瀑流。是時，', kind: 'text' },
      { text: '那由他百千殑伽羅頻婆羅魔軍遍世界。', kind: 'text' },
      { text: '于時，世尊以佛神力，變此大地盡成金剛，', kind: 'text' },
      { text: '令贍部洲有情之類不聞恐怖，', kind: 'text' },
      { text: '時彼魔軍雨諸兵仗皆變為華。', kind: 'text' },
      { text: '「南謨十方如來一唵摩尼二拔闍梨三哩哆耶四', kind: 'dharani' },
    ];
    const entry: DharaniEntry = {
      id: 't19n1006-wrap-test',
      titleZh: '廣大寶樓閣善住秘密陀羅尼經',
      titleSanskrit: 'Mahāmaṇivipulavimāna-dhāraṇī',
      bijaSiddham: '𑖌𑖼',
      bijaIast: 'oṃ',
      verses: sutraClauses.map((c, idx) => ({
        id: `t19n1006-v${idx + 1}`,
        index: idx + 1,
        iast: '',
        siddhamOriginal: '',
        devanagariOriginal: '',
        modernPhoneticZh: '',
        classicalTranslitZh: c.text,
        meaningZh: '',
        meaningEn: '',
        words: [],
        hanClauseKind: c.kind,
      })),
    };

    const plan = planDharaniSharePosterPages(
      {
        entry,
        selectedVerseIndices: entry.verses.map((_, i) => i),
        selectedBlockIds: null,
        allBlocks: [],
        layers: buildDefaultPosterLayers(true),
        ratio: '9:16',
        theme: 'xuan-light',
        layoutStyle: 'compact-interlinear',
        qrUrl: 'https://sarvakosa.com/?dharani=T19n1006&listen=1',
        voiceLabelZh: '古典男声',
        modeLabelZh: '48kHz 神经VITS',
      },
      ctx
    );

    expect(plan.isRenHuiHanPoster).toBe(true);
    const bands = plan.pages[0].compactBands;
    // First 3 bands must be standalone headings (scroll title, translator line, chapter title)
    expect(bands[0].tokens[0].hanRubyIsHeading).toBe(true);
    expect(bands[0].tokens[0].classicalZh).toBe('廣大寶樓閣善住秘密陀羅尼經卷上');
    expect(bands[1].tokens[0].hanRubyIsHeading).toBe(true);
    expect(bands[1].tokens[0].classicalZh).toBe('大唐天竺三藏菩提流志奉詔譯');
    expect(bands[2].tokens[0].hanRubyIsHeading).toBe(true);
    expect(bands[2].tokens[0].classicalZh).toBe('序品第一');

    // Consecutive prose clauses merge continuously (instead of 7 jagged bricks) and justify non-final lines
    const proseBands = bands.slice(3, bands.length - 1);
    expect(proseBands.length).toBeGreaterThanOrEqual(2);
    expect(proseBands.length).toBeLessThan(7);
    expect(proseBands[0].tokens[0].hanRubyJustifyWidth).toBe(plan.innerWidth);
  });
});

describe('Zero-Dependency UTF-8 STORE ZIP Archive Builder', () => {
  it('computes standard IEEE CRC-32 correctly', () => {
    const encoder = new TextEncoder();
    // Standard CRC-32 check vector: "123456789" -> 0xCBF43926
    expect(computeCrc32(encoder.encode('123456789'))).toBe(0xcbf43926);
  });

  it('produces a valid PKZIP archive with UTF-8 Chinese filenames readable by Python zipfile', () => {
    const encoder = new TextEncoder();
    const files = [
      {
        name: '首楞严王陀罗尼_第01张_共03张_9x16.png',
        data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]),
      },
      {
        name: '首楞严王陀罗尼_第02张_共03张_9x16.png',
        data: encoder.encode('fake-png-payload-page-2-梵音宝典'),
      },
      {
        name: '首楞严王陀罗尼_第03张_共03张_9x16.png',
        data: new Uint8Array(256).map((_, i) => i & 0xff),
      },
    ];

    const zipBytes = buildStoreZip(files);
    const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
    // Local file header signature
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    // UTF-8 EFS flag (bit 11)
    expect(view.getUint16(6, true) & 0x0800).toBe(0x0800);

    // Cross-validate with independent Python stdlib zipfile parser
    const tmpFile = path.join(os.tmpdir(), `sdk-zip-test-${Date.now()}.zip`);
    try {
      fs.writeFileSync(tmpFile, zipBytes);
      const out = execFileSync(
        'python3',
        [
          '-c',
          `import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    assert zf.testzip() is None
    res = [(info.filename, len(zf.read(info.filename))) for info in zf.infolist()]
print(json.dumps(res, ensure_ascii=False))`,
          tmpFile,
        ],
        { encoding: 'utf-8' }
      );
      const parsed = JSON.parse(out.trim()) as Array<[string, number]>;
      expect(parsed).toEqual(files.map((f) => [f.name, f.data.byteLength]));
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  });
});
