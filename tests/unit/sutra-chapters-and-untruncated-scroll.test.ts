import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildHanVersesFromParagraphs,
  buildSourceTextVersesFromParagraphs,
} from '../../src/core/theater/theaterEntryHydrator';
import {
  collectAllSutraMantras,
  extractSutraChapters,
  findChapterIndexForVerse,
  findMantraIndexForVerse,
  findSubSectionIndexForVerse,
  formatCompactVerseCountLabel,
  isMantraDrivenChapterList,
} from '../../src/core/theater/sutraChapters';
import { parseCbetaXml } from '../../src/services/cbeta/cbetaLiveService';
import {
  buildChapterRainbowRailPlan,
  buildRainbowScrubberSegments,
  buildRainbowVerseTooltipPreview,
  resolveActiveSlotProgressSpan,
} from '../../src/core/theater/theaterRainbowRail';
import { DouyinMantraTheater } from '../../src/components/theater/DouyinMantraTheater';
import { TheaterChaptersPanel } from '../../src/components/theater/TheaterChaptersPanel';
import { FullDharaniSummaryCard } from '../../src/components/reader/FullDharaniSummaryCard';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import type { DatabaseGroupId } from '../../src/core/databases/databaseCatalog';
import type { DharaniEntry, ScriptVisibilityConfig } from '../../src/types/kosaTypes';
import type { PlaybackState } from '../../src/services/audio/sanskritAudioEngine';

const DEFAULT_SCRIPTS: ScriptVisibilityConfig = {
  showFullCombinedSummary: true,
  showSiddham: true,
  showDevanagari: false,
  showIast: true,
  showModernPhoneticZh: true,
  showPhoneticIastBracket: false,
  showClassicalZh: true,
  showMeaningZh: false,
  showMeaningEn: false,
  showIpa: false,
  showProsodyMeter: false,
  showWordGloss: false,
  showRainbowLineGuide: true,
};

const IDLE_PLAYBACK: PlaybackState = {
  isPlaying: false,
  isLoadingAudio: false,
  currentVerseIndex: null,
  currentSyllableIndex: null,
  voice: 'male',
  mode: 'neural-vits-48k',
  rate: 1,
  loopVerse: false,
  autoScroll: true,
  omDroneActive: false,
  error: null,
  onnxStatus: 'idle',
};

function buildMockAvatamsakaEntry(): DharaniEntry {
  const paragraphs: Array<{ index: number; text: string; kind: 'head' | 'text' | 'dharani' }> = [
    { index: 0, text: '大周新譯大方廣佛華嚴經序', kind: 'head' },
    { index: 1, text: '天冊金輪聖神皇帝製', kind: 'head' },
    {
      index: 2,
      text: '蓋聞造化權輿之首，天道未分；龜龍繫象之初，人文始著。是以玄風演暢，法雨普沾。',
      kind: 'text',
    },
    { index: 3, text: '大方廣佛華嚴經卷第一', kind: 'head' },
    { index: 4, text: '于闐國三藏實叉難陀奉制譯', kind: 'head' },
    { index: 5, text: '世主妙嚴品第一之一', kind: 'head' },
    {
      index: 6,
      text: '如是我聞：一時，佛在摩竭提國阿蘭若法菩提場中，始成正覺。其地堅固，金剛所成。',
      kind: 'text',
    },
    { index: 7, text: '大方廣佛華嚴經卷第一', kind: 'head' },
    { index: 8, text: '大方廣佛華嚴經卷第二', kind: 'head' },
    { index: 9, text: '于闐國三藏實叉難陀奉制譯', kind: 'head' },
    { index: 10, text: '世主妙嚴品第一之二', kind: 'head' },
    {
      index: 11,
      text: '爾時，普賢菩薩摩訶薩於如來前，以佛神力，普觀一切菩薩眾會而說頌言。',
      kind: 'text',
    },
    { index: 12, text: '大方廣佛華嚴經卷第二', kind: 'head' },
    { index: 13, text: '大方廣佛華嚴經卷第六', kind: 'head' },
    { index: 14, text: '于闐國三藏實叉難陀奉制譯', kind: 'head' },
    { index: 15, text: '如來現相品第二', kind: 'head' },
    {
      index: 16,
      text: '爾時，諸菩薩及一切世間主，作是思惟：云何是諸佛地，云何是諸佛境界。',
      kind: 'text',
    },
    { index: 17, text: '大方廣佛華嚴經卷第六', kind: 'head' },
    { index: 18, text: '大方廣佛華嚴經卷第七', kind: 'head' },
    { index: 19, text: '于闐國三藏實叉難陀奉制譯', kind: 'head' },
    { index: 20, text: '普賢三昧品第三', kind: 'head' },
    {
      index: 21,
      text: '爾時，普賢菩薩摩訶薩於如來前，坐蓮華藏師子之座，承佛神力，入于三昧。',
      kind: 'text',
    },
    { index: 22, text: '大方廣佛華嚴經卷第七', kind: 'head' },
  ];

  const verses = buildHanVersesFromParagraphs('canon-scripture-T10n0279-test', paragraphs);
  return {
    id: 'canon-scripture-T10n0279-test',
    titleZh: '《大方廣佛華嚴經》',
    titleSanskritIast: 'Buddhāvataṃsaka-sūtra',
    titleEnglish: 'Avatamsaka Sutra',
    categoryId: 'prajna-sutra-hrdaya',
    taishoNo: 'T10n0279',
    translatorZh: '唐 實叉難陀譯',
    sutraSourceZh: '大正新脩大藏經 第十冊',
    deityZh: '毘盧遮那佛',
    meritsAndSummaryZh: '華嚴大經測試條目',
    recitationTipsZh: '依品分段持誦',
    provenance: {
      sourceType: 'CBETA-XML-P5',
      databaseId: 'cbeta_canon',
      cbetaId: 'T10n0279',
      editionCitation: 'CBETA T10n0279',
      manuscriptNotesZh: '80卷華嚴經',
    },
    verses,
  };
}

describe('Ultra-long Scripture Untruncated Hydration & Canonical Chapter Navigation', () => {
  it('removes the legacy 3,600 synthetic verse cap for both Classical Chinese and multilingual texts', () => {
    const hanParagraphs = Array.from({ length: 700 }, (_, i) => ({
      index: i,
      text: '如是我聞一時佛在摩竭提國阿蘭若法菩提場中始成正覺其地堅固金剛所成妙寶莊嚴。諸佛子此華藏莊嚴世界海是毘盧遮那如來往昔於世界海微塵數劫修菩薩行時所淨。',
      kind: 'text' as const,
    }));
    const hanVerses = buildHanVersesFromParagraphs('long-han-test', hanParagraphs);
    expect(hanVerses.length).toBeGreaterThanOrEqual(4200);
    expect(hanVerses[0].index).toBe(1);
    expect(hanVerses[hanVerses.length - 1].index).toBe(hanVerses.length);
    expect(hanVerses[hanVerses.length - 1].sourceParaIndex).toBe(699);

    const multiParagraphs = Array.from({ length: 4100 }, (_, i) => `Verse ${i + 1}: oṃ vajrasattva hūṃ.`);
    const multiVerses = buildSourceTextVersesFromParagraphs('long-multi-test', multiParagraphs);
    expect(multiVerses.length).toBe(4100);
    expect(multiVerses[4099].index).toBe(4100);
    expect(multiVerses[4099].sourceParaIndex).toBe(4099);
  });

  it('extracts canonical 品 chapters, collapses multi-fascicle continuations with subSections, and ignores closing colophons & bylines', () => {
    const entry = buildMockAvatamsakaEntry();
    const chapters = extractSutraChapters(entry.verses, { sutraTitle: '大方廣佛華嚴經' });

    expect(chapters.map((c) => c.ordinalLabel)).toEqual(['序', '第1章', '第2章', '第3章']);
    expect(chapters.map((c) => c.title)).toEqual([
      '大周新譯大方廣佛華嚴經序',
      '世主妙嚴品第一',
      '如來現相品第二',
      '普賢三昧品第三',
    ]);
    expect(chapters[1].juanRangeLabel).toBe('卷一–二');
    expect(chapters[1].subSections?.length).toBe(2);
    expect(chapters[1].subSections?.[0].shortLabel).toBe('卷一·之一');
    expect(chapters[1].subSections?.[1].shortLabel).toBe('卷二·之二');

    // 100% contiguous, gap-free coverage from verse 0 to last verse
    expect(chapters[0].startVerseIdx).toBe(0);
    expect(chapters[chapters.length - 1].endVerseIdx).toBe(entry.verses.length - 1);
    for (let i = 1; i < chapters.length; i++) {
      expect(chapters[i].startVerseIdx).toBe(chapters[i - 1].endVerseIdx + 1);
    }

    // Binary search lookup & sub-section lookup match exact boundaries
    const ch2 = chapters[2];
    expect(findChapterIndexForVerse(chapters, ch2.startVerseIdx)).toBe(2);
    expect(findChapterIndexForVerse(chapters, ch2.endVerseIdx)).toBe(2);
    const sub2Start = chapters[1].subSections![1].startVerseIdx;
    expect(findSubSectionIndexForVerse(chapters[1], sub2Start)).toBe(1);
  });

  it('extracts 卷 chapters for multi-fascicle sutras without 品 (Śūraṅgama pattern) and balanced sections for ultra-long headingless texts', () => {
    const juanParas = [
      { index: 0, text: '大佛頂首楞嚴經序', kind: 'head' as const },
      { index: 1, text: '楞嚴經者括諸佛萬行之樞紐也通幽洞微非二乘所能測。', kind: 'text' as const },
      { index: 2, text: '大佛頂如來密因修證了義諸菩薩萬行首楞嚴經卷第一', kind: 'head' as const },
      { index: 3, text: '唐天竺沙門般剌蜜帝譯', kind: 'head' as const },
      { index: 4, text: '如是我聞一時佛在室羅筏城祇桓精舍與大比丘眾千二百五十人俱。', kind: 'text' as const },
      { index: 5, text: '大佛頂萬行首楞嚴經卷第一', kind: 'head' as const },
      { index: 6, text: '大佛頂如來密因修證了義諸菩薩萬行首楞嚴經卷第二', kind: 'head' as const },
      { index: 7, text: '唐天竺沙門般剌蜜帝譯', kind: 'head' as const },
      { index: 8, text: '爾時阿難及諸大眾聞佛示誨身心泰然念無始來失卻本心。', kind: 'text' as const },
      { index: 9, text: '大佛頂萬行首楞嚴經卷第二', kind: 'head' as const },
    ];
    const juanVerses = buildHanVersesFromParagraphs('surangama-test', juanParas);
    const juanChapters = extractSutraChapters(juanVerses, { sutraTitle: '大佛頂首楞嚴經' });
    expect(juanChapters.map((c) => c.title)).toEqual(['大佛頂首楞嚴經序', '卷第一', '卷第二']);
    expect(juanChapters[0].startVerseIdx).toBe(0);
    expect(juanChapters[juanChapters.length - 1].endVerseIdx).toBe(juanVerses.length - 1);

    // Ultra-long headingless text >= 240 verses -> balanced paragraph-aligned sections
    const plainLong = buildHanVersesFromParagraphs(
      'diamond-test',
      Array.from({ length: 80 }, (_, i) => ({
        index: i,
        text: '須菩提於意云何可以身相見如來不不也世尊不可以身相得見如來何以故如來所說身相即非身相。',
        kind: 'text' as const,
      }))
    );
    expect(plainLong.length).toBeGreaterThanOrEqual(240);
    const plainSections = extractSutraChapters(plainLong);
    expect(plainSections.length).toBeGreaterThanOrEqual(2);
    expect(plainSections[0].startVerseIdx).toBe(0);
    expect(plainSections[plainSections.length - 1].endVerseIdx).toBe(plainLong.length - 1);

    // Curated Sanskrit dhāraṇīs (both short and long 487-verse Fangshan) stay chapterless
    // so sentence-level rainbow scrubbers are preserved intact
    const shortMantra = FIRST_SCREEN_CORPUS[0];
    expect(extractSutraChapters(shortMantra.verses)).toEqual([]);
    const longMantra = FIRST_SCREEN_CORPUS.find((e) => e.verses.length >= 240);
    if (longMantra) {
      expect(extractSutraChapters(longMantra.verses)).toEqual([]);
    }
  });

  it('builds chapter-mode rainbow rail plans, fast proportional segments, and chapter tooltips', () => {
    const entry = buildMockAvatamsakaEntry();
    const chapters = extractSutraChapters(entry.verses, { sutraTitle: '大方廣佛華嚴經' });
    const focusIdx = chapters[1].startVerseIdx + 2;

    const plan = buildChapterRainbowRailPlan(chapters, entry.verses.length, focusIdx);
    expect(plan.isChapterMode).toBe(true);
    expect(plan.totalChapters).toBe(4);
    expect(plan.slots.length).toBe(4);
    expect(plan.slots[1].isActive).toBe(true);
    expect(plan.slots[1].chapterTitle).toBe('世主妙嚴品第一');
    expect(plan.slots[1].chapterJuanLabel).toBe('卷一–二');

    const segments = buildRainbowScrubberSegments(plan, entry.verses);
    expect(segments.length).toBe(4);
    expect(segments[0].startRatio).toBe(0);
    expect(segments[segments.length - 1].endRatio).toBe(1);

    const span = resolveActiveSlotProgressSpan(plan.slots[1], focusIdx, entry.verses);
    expect(span.baseFraction).toBeGreaterThan(0);
    expect(span.baseFraction).toBeLessThan(1);

    const tip = buildRainbowVerseTooltipPreview(
      entry.verses[plan.slots[2].verseIdx],
      plan.slots[2],
      entry.verses.length,
      {
        showSiddham: false,
        showDevanagari: false,
        showIast: false,
        showModernPhoneticZh: false,
        showClassicalZh: true,
        showMeaningZh: false,
      },
      plan.totalChapters
    );
    expect(tip.chapterTitle).toBe('如來現相品第二');
    expect(tip.chapterOrdinalLabel).toBe('第2章');
    expect(tip.chapterExcerpt).toContain('爾時，諸菩薩');
    expect(formatCompactVerseCountLabel(76014)).toBe('7.6万句');
    expect(formatCompactVerseCountLabel(84)).toBe('84句');
  });

  it('renders chapter-segmented scrubber, floating hover card, desktop & mobile chapter bars, Chapters directory, and untruncated Full Scroll with exact global playback offsets', () => {
    const entry = buildMockAvatamsakaEntry();
    const chapters = extractSutraChapters(entry.verses, { sutraTitle: '大方廣佛華嚴經' });
    const dbCounts = new Map<DatabaseGroupId, number>([['cbeta_canon', 1]]);

    const baseProps = {
      activeEntry: entry,
      allEntries: [entry],
      canonCatalog: [],
      dbCounts,
      activeDatabaseId: 'cbeta_canon' as DatabaseGroupId,
      onSelectDatabaseId: () => {},
      onSelectEntry: () => {},
      bookmarkedIds: new Set<string>(),
      onToggleBookmark: () => {},
      scriptConfig: DEFAULT_SCRIPTS,
      onScriptConfigChange: () => {},
      playbackState: IDLE_PLAYBACK,
      onStopPlayback: () => {},
      onPlaySingleSyllable: () => {},
      onRequestShare: () => {},
      onSwitchToScriptorium: () => {},
      onAskBuddhistAiFull: () => {},
      theme: 'light' as const,
      onToggleTheme: () => {},
      initialViewMode: 'fullscreen' as const,
    };

    // 1. Fullscreen stage with hovered chapter segment 2
    const stageHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        overrideScrubberHoveredSlotIndex: 2,
      })
    );
    expect(stageHtml).toContain('has-chapters');
    expect(stageHtml).toContain('is-chapter-scrubber');
    expect(stageHtml).toContain('data-chapter-mode="true"');
    expect(stageHtml).toContain('data-chapter-count="4"');
    expect(stageHtml).toContain('id="theater-chapter-hover-card"');
    expect(stageHtml).toContain('如來現相品第二');
    // Desktop dock inline chapter switcher
    expect(stageHtml).toContain('id="theater-dock-chapter-controls"');
    expect(stageHtml).toContain('id="theater-dock-chapter-btn"');
    expect(stageHtml).toContain('id="theater-dock-next-chapter-btn"');
    // Mobile one-thumb chapter control bar
    expect(stageHtml).toContain('id="theater-mobile-chapter-bar"');
    expect(stageHtml).toContain('id="theater-mobile-chapter-pill"');
    expect(stageHtml).toContain('id="theater-mobile-prev-chapter-btn"');
    expect(stageHtml).toContain('id="theater-mobile-next-chapter-btn"');

    // 1b. Chanting Mode (`念诵`) preserves inline desktop chapter selector + next-chapter controls & chapter scrubber
    const chantHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        initialChantingMode: true,
      })
    );
    expect(chantHtml).toContain('id="chant-bottom-dock"');
    expect(chantHtml).toContain('id="theater-dock-chapter-controls"');
    expect(chantHtml).toContain('id="theater-dock-chapter-btn"');
    expect(chantHtml).toContain('id="theater-dock-next-chapter-btn"');
    expect(chantHtml).toContain('is-chapter-scrubber');

    // 2. Full Scroll drawer (`全卷`) renders chapter navigator + untruncated total count + 章节 tab
    const scrollDrawerHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        initialDrawerTab: 'scroll',
      })
    );
    expect(scrollDrawerHtml).toContain('id="theater-drawer-tab-chapters"');
    expect(scrollDrawerHtml).toContain('id="theater-scroll-chapter-nav"');
    expect(scrollDrawerHtml).toContain('完整收录无截断');

    // 3. Chapters directory panel renders all chapters, sub-fascicle pills & 读全卷 triggers
    const chaptersHtml = renderToStaticMarkup(
      React.createElement(TheaterChaptersPanel, {
        chapters,
        activeChapterIdx: 1,
        activeVerseIdx: chapters[1].startVerseIdx,
        totalVerses: entry.verses.length,
        isPlaying: false,
        sutraTitle: '《大方廣佛華嚴經》',
        onSelectChapter: () => {},
        onOpenChapterInScroll: () => {},
      })
    );
    expect(chaptersHtml).toContain('id="theater-chapters-panel"');
    expect(chaptersHtml).toContain('世主妙嚴品第一');
    expect(chaptersHtml).toContain('卷一·之一');
    expect(chaptersHtml).toContain('卷二·之二');
    expect(chaptersHtml).toContain('如來現相品第二');
    expect(chaptersHtml).toContain('普賢三昧品第三');
    expect(chaptersHtml).toContain('读全卷');

    // 4. FullDharaniSummaryCard chapter slice emits TRUE global verse playback indices
    const ch2 = chapters[2];
    const slicedEntry: DharaniEntry = {
      ...entry,
      verses: entry.verses.slice(ch2.startVerseIdx, ch2.endVerseIdx + 1),
    };
    const summaryHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: slicedEntry,
        config: DEFAULT_SCRIPTS,
        verseArrayIndexOffset: ch2.startVerseIdx,
        summaryTitleOverride: `${ch2.ordinalLabel} · ${ch2.title}`,
        onPlayVerse: () => {},
        onToggleBracketIast: () => {},
      })
    );
    expect(summaryHtml).toContain('第2章 · 如來現相品第二');
    expect(summaryHtml).toContain(`data-play-verse-idx="${ch2.startVerseIdx}"`);
    expect(summaryHtml).toContain(`data-play-verse-idx="${ch2.endVerseIdx}"`);
  });

  it('extracts level-2 embedded mantras under CBETA chapters (T20n1153) and promotes chapterless multi-mantra sutras (T20n1060)', () => {
    const root = process.cwd();
    const t1153Xml = fs.readFileSync(
      path.join(root, 'public/data/baseline/cbeta/T20n1153.xml'),
      'utf8'
    );
    const t1153Parsed = parseCbetaXml('T20n1153', 'T20', t1153Xml, 'local://T20n1153.xml');
    const t1153Verses = buildHanVersesFromParagraphs(
      'canon-T20n1153',
      t1153Parsed.fullParagraphs.map((p, index) => ({ index, text: p.text, kind: p.kind }))
    );
    const t1153Chapters = extractSutraChapters(t1153Verses, {
      sutraTitle: '普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經',
    });

    expect(t1153Chapters.length).toBe(2);
    expect(t1153Chapters.map((c) => c.title)).toEqual(['卷上', '卷下']);
    expect(isMantraDrivenChapterList(t1153Chapters)).toBe(false);
    expect(t1153Chapters[0].mantras?.length).toBeGreaterThanOrEqual(1);
    expect(t1153Chapters[1].mantras?.length).toBeGreaterThanOrEqual(6);

    const allT1153Mantras = collectAllSutraMantras(t1153Chapters);
    expect(allT1153Mantras.length).toBeGreaterThanOrEqual(8);
    expect(allT1153Mantras.some((m) => m.title.includes('無能勝妃大心真言'))).toBe(true);
    expect(allT1153Mantras.some((m) => m.title.includes('隨求'))).toBe(true);

    // Every level-2 mantra stays strictly within its parent chapter bounds and is searchable
    for (const ch of t1153Chapters) {
      let prevEnd = -1;
      for (const m of ch.mantras || []) {
        expect(m.startVerseIdx).toBeGreaterThanOrEqual(ch.startVerseIdx);
        expect(m.endVerseIdx).toBeLessThanOrEqual(ch.endVerseIdx);
        expect(m.startVerseIdx).toBeGreaterThan(prevEnd);
        expect(findMantraIndexForVerse(ch, m.startVerseIdx)).toBe(m.index);
        prevEnd = m.endVerseIdx;
      }
    }

    // Chapter rainbow plan populates mantra metadata & marker ticks
    const plan = buildChapterRainbowRailPlan(
      t1153Chapters,
      t1153Verses.length,
      t1153Chapters[1].startVerseIdx
    );
    expect(plan.slots[1].chapterMantraCount).toBe(t1153Chapters[1].mantras?.length);
    expect(plan.slots[1].chapterMantraSummary).toBeTruthy();
    expect(plan.slots[1].chapterMantraMarkers?.length).toBe(t1153Chapters[1].mantras?.length);

    // Chapterless CBETA sutra with multiple embedded mantras (T20n1060 大悲心陀羅尼經)
    const t1060Xml = fs.readFileSync(
      path.join(root, 'public/data/baseline/cbeta/T20n1060.xml'),
      'utf8'
    );
    const t1060Parsed = parseCbetaXml('T20n1060', 'T20', t1060Xml, 'local://T20n1060.xml');
    const t1060Verses = buildHanVersesFromParagraphs(
      'canon-T20n1060',
      t1060Parsed.fullParagraphs.map((p, index) => ({ index, text: p.text, kind: p.kind }))
    );
    const t1060Chapters = extractSutraChapters(t1060Verses, {
      sutraTitle: '千手千眼觀世音菩薩廣大圓滿無礙大悲心陀羅尼經',
    });

    expect(isMantraDrivenChapterList(t1060Chapters)).toBe(true);
    expect(t1060Chapters.length).toBeGreaterThanOrEqual(4);
    expect(t1060Chapters[0].startVerseIdx).toBe(0);
    expect(t1060Chapters[t1060Chapters.length - 1].endVerseIdx).toBe(t1060Verses.length - 1);
    const t1060Mantras = collectAllSutraMantras(t1060Chapters);
    expect(t1060Mantras.length).toBe(3);
    expect(t1060Mantras.some((m) => m.title.includes('大悲心'))).toBe(true);
    expect(t1060Mantras.some((m) => m.title.includes('日光菩薩'))).toBe(true);
    expect(t1060Mantras.some((m) => m.title.includes('月光菩薩'))).toBe(true);
  });

  it('extracts Sanskrit Paṭala chapters with level-2 mantras, Sanskrit chapterless multi-mantra sutras, and preserves standalone mantras', () => {
    const root = process.cwd();
    const gretilEntries = JSON.parse(
      fs.readFileSync(path.join(root, 'public/corpus/shard-gretil.json'), 'utf8')
    ) as DharaniEntry[];

    // 1. Sanskrit sutra WITH Paṭala chapters AND multiple embedded mantras
    const mahamani = gretilEntries.find((e) => e.id === 'canonical-gretil-mahamanivipulavimana');
    expect(mahamani).toBeDefined();
    const mahamaniChapters = extractSutraChapters(mahamani!.verses, {
      sutraTitle: mahamani!.titleSanskritIast,
    });
    expect(mahamaniChapters.length).toBe(3);
    expect(isMantraDrivenChapterList(mahamaniChapters)).toBe(false);
    expect(mahamaniChapters[0].startVerseIdx).toBe(0);
    expect(mahamaniChapters[mahamaniChapters.length - 1].endVerseIdx).toBe(
      mahamani!.verses.length - 1
    );
    const mahamaniMantras = collectAllSutraMantras(mahamaniChapters);
    expect(mahamaniMantras.length).toBeGreaterThanOrEqual(15);
    expect(mahamaniMantras.some((m) => /Tathāgatahṛdayamudrā/i.test(m.title))).toBe(true);

    // 2. Sanskrit chapterless sutra WITH multiple mantras (Mahāpratisarā & Kāraṇḍavyūha)
    const pratisara = gretilEntries.find((e) => e.id === 'canonical-gretil-mahapratisara-hidas');
    expect(pratisara).toBeDefined();
    const pratisaraChapters = extractSutraChapters(pratisara!.verses, {
      sutraTitle: pratisara!.titleSanskritIast,
    });
    expect(isMantraDrivenChapterList(pratisaraChapters)).toBe(true);
    expect(pratisaraChapters.length).toBeGreaterThanOrEqual(4);
    expect(pratisaraChapters[0].startVerseIdx).toBe(0);
    expect(pratisaraChapters[pratisaraChapters.length - 1].endVerseIdx).toBe(
      pratisara!.verses.length - 1
    );
    expect(pratisaraChapters.some((c) => /Aparājitāhṛdayam/i.test(c.title))).toBe(true);

    const karanda = gretilEntries.find((e) => e.id === 'canonical-gretil-karandavyuha');
    expect(karanda).toBeDefined();
    const karandaChapters = extractSutraChapters(karanda!.verses, {
      sutraTitle: karanda!.titleSanskritIast,
    });
    expect(isMantraDrivenChapterList(karandaChapters)).toBe(true);
    expect(karandaChapters.some((c) => /maṇipadme/i.test(c.title))).toBe(true);
    expect(karandaChapters.some((c) => /cale cule/i.test(c.title))).toBe(true);

    // 3. Standalone continuous mantras in FIRST_SCREEN_CORPUS MUST remain chapterless ([])
    for (const entry of FIRST_SCREEN_CORPUS) {
      expect(extractSutraChapters(entry.verses, { sutraTitle: entry.titleZh })).toEqual([]);
    }
  });

  it('renders level-2 mantra hierarchy in Chapters panel, bottom dock mantra trigger, scrubber ticks, Full Scroll strip, and Sanskrit mantra-only switcher', () => {
    const root = process.cwd();
    const t1153Xml = fs.readFileSync(
      path.join(root, 'public/data/baseline/cbeta/T20n1153.xml'),
      'utf8'
    );
    const t1153Parsed = parseCbetaXml('T20n1153', 'T20', t1153Xml, 'local://T20n1153.xml');
    const t1153Verses = buildHanVersesFromParagraphs(
      'canon-T20n1153-ui',
      t1153Parsed.fullParagraphs.map((p, index) => ({ index, text: p.text, kind: p.kind }))
    );
    const t1153Entry: DharaniEntry = {
      id: 'canon-T20n1153-ui',
      titleZh: '《普遍光明清淨熾盛如意寶印心無能勝大明王大隨求陀羅尼經》',
      titleSanskritIast: 'Mahāpratisarā-mahāvidyārājñī',
      titleEnglish: 'Mahapratisara Sutra',
      categoryId: 'major-dharanis',
      taishoNo: 'T20n1153',
      translatorZh: '唐 不空譯',
      sutraSourceZh: '大正藏 第二十冊',
      deityZh: '大隨求菩薩',
      meritsAndSummaryZh: '大隨求經測試',
      recitationTipsZh: '依卷持誦',
      provenance: {
        sourceType: 'CBETA-XML-P5',
        databaseId: 'cbeta_canon',
        cbetaId: 'T20n1153',
        editionCitation: 'CBETA T20n1153',
        manuscriptNotesZh: '二卷本',
      },
      verses: t1153Verses,
    };
    const t1153Chapters = extractSutraChapters(t1153Verses, { sutraTitle: t1153Entry.titleZh });

    // 1. TheaterChaptersPanel renders collapsible level-2 mantra tree under chapters
    const panelHtml = renderToStaticMarkup(
      React.createElement(TheaterChaptersPanel, {
        chapters: t1153Chapters,
        activeChapterIdx: 1,
        activeVerseIdx: t1153Chapters[1].mantras![0].startVerseIdx,
        totalVerses: t1153Verses.length,
        isPlaying: false,
        sutraTitle: t1153Entry.titleZh,
        onSelectChapter: () => {},
        onSelectMantra: () => {},
        onOpenChapterInScroll: () => {},
      })
    );
    expect(panelHtml).toContain('has-level2-mantras');
    expect(panelHtml).toContain('theater-chapter-mantras-tree');
    expect(panelHtml).toContain('data-chapter-mantra-id=');
    expect(panelHtml).toContain(`含 ${t1153Chapters[1].mantras!.length} 咒`);
    expect(panelHtml).toContain('無能勝妃大心真言');

    // 2. DouyinMantraTheater renders bottom mantra trigger, mobile mantra pill, scrubber ticks, hover mantra preview, and Full Scroll mantra strip
    const dbCounts = new Map<DatabaseGroupId, number>([['cbeta_canon', 1]]);
    const baseProps = {
      activeEntry: t1153Entry,
      allEntries: [t1153Entry],
      canonCatalog: [],
      dbCounts,
      activeDatabaseId: 'cbeta_canon' as DatabaseGroupId,
      onSelectDatabaseId: () => {},
      onSelectEntry: () => {},
      bookmarkedIds: new Set<string>(),
      onToggleBookmark: () => {},
      scriptConfig: DEFAULT_SCRIPTS,
      onScriptConfigChange: () => {},
      playbackState: IDLE_PLAYBACK,
      onStopPlayback: () => {},
      onPlaySingleSyllable: () => {},
      onRequestShare: () => {},
      onSwitchToScriptorium: () => {},
      onAskBuddhistAiFull: () => {},
      theme: 'light' as const,
      onToggleTheme: () => {},
      initialViewMode: 'fullscreen' as const,
    };

    const t1153StageHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        overrideScrubberHoveredSlotIndex: 1,
      })
    );
    expect(t1153StageHtml).toContain('id="theater-dock-mantra-btn"');
    expect(t1153StageHtml).toContain('id="theater-mobile-mantra-pill"');
    expect(t1153StageHtml).toContain('theater-scrubber-mantra-tick');
    expect(t1153StageHtml).toContain('theater-chapter-hover-mantra-badge');
    expect(t1153StageHtml).toContain('theater-chapter-hover-mantras');

    const t1153ScrollHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        initialDrawerTab: 'scroll',
      })
    );
    expect(t1153ScrollHtml).toContain('id="theater-scroll-mantra-strip"');

    const t1153ChantHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        initialChantingMode: true,
      })
    );
    expect(t1153ChantHtml).toContain('id="chant-bottom-dock"');
    expect(t1153ChantHtml).toContain('id="theater-dock-mantra-btn"');

    // 3. Sanskrit chapterless multi-mantra sutra renders mantra-driven bottom switcher & directory
    const gretilEntries = JSON.parse(
      fs.readFileSync(path.join(root, 'public/corpus/shard-gretil.json'), 'utf8')
    ) as DharaniEntry[];
    const pratisara = gretilEntries.find((e) => e.id === 'canonical-gretil-mahapratisara-hidas')!;
    const pratisaraHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        ...baseProps,
        activeEntry: pratisara,
        allEntries: [pratisara],
        initialDrawerTab: 'chapters',
      })
    );
    expect(pratisaraHtml).toContain('has-chapters');
    expect(pratisaraHtml).toContain('is-chapter-scrubber');
    expect(pratisaraHtml).toContain('下一咒');
    expect(pratisaraHtml).toContain('下咒');
    expect(pratisaraHtml).toContain('咒语目录');
    expect(pratisaraHtml).toContain('Aparājitāhṛdayam');
  });
});

