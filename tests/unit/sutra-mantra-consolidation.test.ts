import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import {
  isStrictClassicalChineseOnlyEntry,
  isStrictClassicalChineseOnlyStub,
  isStrictClassicalChineseOnlyVerse,
  resolveEntryScriptLayerPresence,
} from '../../src/core/provenance/fieldProvenanceCore';
import { registerCatalogStubHint } from '../../src/core/corpus/catalogIndexTypes';
import { extractReaderDisplayTitle } from '../../src/core/reader/readingPresentation';
import {
  extractCardOriginalExcerpt,
  resolveTheaterCardKind,
  resolveTheaterCardMeta,
} from '../../src/core/theater/theaterCardKind';
import {
  buildTheaterFeedPlaylist,
  resolveTheaterVerseDisplay,
} from '../../src/core/theater/theaterFeed';
import { buildHanVersesFromParagraphs } from '../../src/core/theater/theaterEntryHydrator';
import { extractSutraChapters } from '../../src/core/theater/sutraChapters';
import {
  buildCanonBodySearchJumpTarget,
  consolidateFeedEntriesToFullSutras,
  extractConsolidatedParentCbetaId,
  extractEmbeddedMantraMatchesForEntry,
  isConsolidatedSutraMantraFragment,
  locateMantraVerseIndexInSutra,
  resolveConsolidatedParentSutra,
} from '../../src/core/theater/sutraMantraConsolidation';
import { filterDiscoveryEntries } from '../../src/components/theater/TheaterDiscoveryHome';
import { DouyinMantraTheater } from '../../src/components/theater/DouyinMantraTheater';
import { TheaterSearchResultsView } from '../../src/components/theater/TheaterSearchResultsView';
import { parseCbetaXml } from '../../src/services/cbeta/cbetaLiveService';
import { DATABASE_CATALOG_LIST, type DatabaseGroupId } from '../../src/core/databases/databaseCatalog';
import type { CanonCatalogItem } from '../../src/core/canon/canonLibraryTypes';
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

function loadShard12Entries(): DharaniEntry[] {
  const gz = fs.readFileSync(path.resolve(process.cwd(), 'public/corpus/shard-12db.json.gz'));
  const parsed = JSON.parse(zlib.gunzipSync(gz).toString('utf8')) as
    | DharaniEntry[]
    | { entries?: DharaniEntry[] };
  return Array.isArray(parsed) ? parsed : parsed.entries || [];
}

describe('Option B Strict Provenance & Multi-Mantra Whole-Sutra Consolidation / Deep-Jump', () => {
  const shard12 = loadShard12Entries();
  const yaoshi1 = shard12.find((e) => e.id === 'db2-taisho-T14n0451_001')!;
  const yaoshi2 = shard12.find((e) => e.id === 'db2-taisho-T14n0451_002')!;
  const yaoshi5 = shard12.find((e) => e.id === 'db2-taisho-T14n0451_005')!;
  const arapacana = shard12.find((e) => e.id === 'db2-taisho-T10n0293_arapacana_42')!;
  const siddhamTreatise = shard12.find((e) => e.id === 'db2-siddham-T84n2701')!;
  const lexiconEntry = shard12.find((e) => e.id === 'db2-lexicon-T54n2128')!;

  it('1. Strict Option B provenance: DB2 Chinese-only entries NEVER display derived Siddhaṃ, IAST, Devanāgarī, or Mandarin phonetic on playback stage (hydrated & stub)', () => {
    expect(yaoshi1).toBeDefined();
    expect(isStrictClassicalChineseOnlyEntry(yaoshi1)).toBe(true);
    expect(isStrictClassicalChineseOnlyVerse(yaoshi1.verses[0])).toBe(true);

    // Card kind is hydration-invariantly `han-sutra`, never Sanskrit `mantra`
    expect(resolveTheaterCardKind(yaoshi1)).toBe('han-sutra');
    expect(resolveTheaterCardMeta(yaoshi1).supportsHanRecitation).toBe(true);
    expect(resolveTheaterCardMeta(yaoshi1).supportsSanskritChant).toBe(false);

    const yaoshiStub: DharaniEntry = { ...yaoshi1, verses: [] };
    registerCatalogStubHint(yaoshiStub, { verseCount: 26, hasSanskrit: true });
    expect(isStrictClassicalChineseOnlyStub(yaoshiStub)).toBe(true);
    expect(resolveTheaterCardKind(yaoshiStub)).toBe('han-sutra');

    // Stage verse display strips ALL derived Sanskrit layers, keeping ONLY authentic Classical Chinese
    const display = resolveTheaterVerseDisplay(yaoshi1.verses[0], false);
    expect(display.classicalZh).toBe('呾姪他悉𬀹悉𬀹');
    expect(display.siddham).toBe('');
    expect(display.iast).toBe('');
    expect(display.devanagari).toBe('');
    expect(display.modernPhoneticZh).toBe('');
    expect(display.meaningZh).toBe('');

    // Layer presence exposes ONLY `classical` -> single-layer pure Classical Chinese stage
    const layers = resolveEntryScriptLayerPresence(yaoshi1.verses, {
      includeLexiconMeaningFallback: true,
    });
    expect(layers).toEqual({
      siddham: false,
      phonetic: false,
      iast: false,
      classical: true,
      devanagari: false,
      meaning: false,
    });

    // Cover excerpt never leaks derived IAST
    const stubWithDerivedSnip: DharaniEntry = {
      ...yaoshi1,
      verses: [],
      provenance: { ...yaoshi1.provenance, rawSnippet: 'tadyathā siddhe siddhe' },
    };
    const excerpt = extractCardOriginalExcerpt(stubWithDerivedSnip);
    expect(excerpt).not.toContain('tadyathā');

    // Authentic Siddhaṃ / Sanskrit originals (DB1 Fangshan, DB13 Taisho <cb:tt>, Arapacana mixed #SD-*) remain intact
    const fangshanShur = FIRST_SCREEN_CORPUS.find(
      (e) => e.id === 'db1-fangshan-F28n1071_pF28p0006a1401'
    )!;
    expect(resolveTheaterCardKind(fangshanShur)).toBe('mantra');
    expect(resolveTheaterVerseDisplay(fangshanShur.verses[0], false).siddham.length).toBeGreaterThan(0);

    expect(arapacana).toBeDefined();
    const mixedSidVerse = arapacana.verses.find((v) => v.fieldSources?.siddham === 'mixed')!;
    expect(resolveTheaterVerseDisplay(mixedSidVerse, false).siddham).toContain('𑖫');
  });

  it('2. Title formatting deduplicates redundant work titles and NEVER strips mantra ordinals like （第 1 呪）', () => {
    const res = extractReaderDisplayTitle(yaoshi1.titleZh);
    expect(res.shortTitle).toBe('藥師琉璃光七佛本願功德經（第 1 呪）');
    expect(res.shortTitle).not.toContain('）（藥師琉璃光七佛本願功德經）');

    const longRes = extractReaderDisplayTitle(
      '【DB2·大正古译】千手千眼觀世音菩薩廣大圓滿無礙大悲心陀羅尼經（第 2 呪）（千手千眼經）'
    );
    expect(longRes.shortTitle).toContain('（第 2 呪）');
  });

  it('3. Consolidates detached DB2 sutra fragments into 1 parent full sutra in feeds & discovery while preserving standalone originals', () => {
    expect(isConsolidatedSutraMantraFragment(yaoshi1)).toBe(true);
    expect(extractConsolidatedParentCbetaId(yaoshi1)).toBe('T14n0451');
    expect(isConsolidatedSutraMantraFragment(yaoshi2)).toBe(true);
    expect(isConsolidatedSutraMantraFragment(yaoshi5)).toBe(true);

    // Truly standalone originals & unique #SD-* Siddhaṃ witnesses stay standalone
    expect(isConsolidatedSutraMantraFragment(arapacana)).toBe(false);
    expect(isConsolidatedSutraMantraFragment(siddhamTreatise)).toBe(false);
    expect(isConsolidatedSutraMantraFragment(lexiconEntry)).toBe(false);
    expect(
      isConsolidatedSutraMantraFragment(
        FIRST_SCREEN_CORPUS.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0006a1401')
      )
    ).toBe(false);
    expect(
      isConsolidatedSutraMantraFragment(
        FIRST_SCREEN_CORPUS.find((e) => e.id === 'db13-taisho-sd-T18n0849_tt_1')
      )
    ).toBe(false);

    const mockCanonCatalog: CanonCatalogItem[] = [
      {
        id: 'T14n0451',
        collection: 'T',
        vol: 'T14',
        title: '藥師琉璃光七佛本願功德經',
        byline: '唐 義淨譯',
        dharani: 5,
        chars: 14872,
      },
    ];

    // All 5 fragments of T14n0451 collapse to 1 single full sutra card in playlists & discovery
    const consolidated = consolidateFeedEntriesToFullSutras(
      [yaoshi1, yaoshi2, yaoshi5, siddhamTreatise],
      mockCanonCatalog
    );
    expect(consolidated.map((e) => e.id)).toEqual([
      'canon-scripture-T14n0451',
      'db2-siddham-T84n2701',
    ]);

    const feed = buildTheaterFeedPlaylist({
      channel: 'database',
      allEntries: [yaoshi1, yaoshi2, yaoshi5, siddhamTreatise],
      activeDatabaseId: 'db2_taisho_ext',
      bookmarkedIds: new Set(),
      canonCatalog: mockCanonCatalog,
    });
    expect(feed.filter((e) => e.id === 'canon-scripture-T14n0451')).toHaveLength(1);
    expect(feed.some((e) => e.id.startsWith('db2-taisho-T14n0451'))).toBe(false);

    const discDb2 = filterDiscoveryEntries({
      entries: [yaoshi1, yaoshi2, yaoshi5, siddhamTreatise],
      allEntries: [yaoshi1, yaoshi2, yaoshi5, siddhamTreatise],
      canonCatalog: mockCanonCatalog,
      category: 'db2_taisho_ext',
      classicIds: new Set(),
    });
    expect(discDb2.filter((e) => e.id === 'canon-scripture-T14n0451')).toHaveLength(1);
    expect(discDb2.some((e) => e.id.startsWith('db2-taisho-T14n0451'))).toBe(false);
  });

  it('4. Locates REAL DB2 mantras accurately onto exact playback progress indices inside REAL CBETA T16n0665 & T08n0251 full sutras (and T14n0451 orthographic variants)', () => {
    // (a) Real bundled CBETA XML: T16n0665 《金光明最勝王經》 (35 DB2 mantras across chapters!)
    const xml665 = fs.readFileSync(
      path.resolve(process.cwd(), 'public/data/baseline/cbeta/T16n0665.xml'),
      'utf8'
    );
    const parsed665 = parseCbetaXml(
      'T16n0665',
      'T16',
      xml665,
      'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T16/T16n0665.xml'
    );
    const verses665 = buildHanVersesFromParagraphs(
      'canon-scripture-T16n0665',
      parsed665.fullParagraphs.map((p, idx) => ({ index: idx, text: p.text, kind: p.kind }))
    );
    const chapters665 = extractSutraChapters(verses665, { sutraTitle: parsed665.titleZh });
    expect(chapters665.length).toBeGreaterThanOrEqual(10);

    const db2T665 = shard12.filter((e) => e.id.startsWith('db2-taisho-T16n0665_'));
    expect(db2T665.length).toBeGreaterThanOrEqual(10);

    const sampleIndices = [0, 3, 10, 20, db2T665.length - 1];
    const locatedPositions: number[] = [];
    for (const idx of sampleIndices) {
      const frag = db2T665[idx];
      const resolved = resolveConsolidatedParentSutra(frag);
      expect(resolved).not.toBeNull();
      expect(resolved!.parentEntry.id).toBe('canon-scripture-T16n0665');
      const located = locateMantraVerseIndexInSutra(verses665, chapters665, resolved!.jumpTarget);
      expect(located.verseIdx).toBeGreaterThan(0);
      expect(located.verseIdx).toBeLessThan(verses665.length);
      expect(['mantra-text', 'verse-text', 'mantra-ordinal']).toContain(located.method);
      locatedPositions.push(located.verseIdx);
    }
    // Distinct mantras across chapters jump to distinct, increasing progress positions
    expect(new Set(locatedPositions).size).toBe(sampleIndices.length);
    expect(locatedPositions[locatedPositions.length - 1]).toBeGreaterThan(locatedPositions[0]);

    // (b) Short chapterless sutra: Real bundled CBETA T08n0251 《般若波羅蜜多心經》 -> jumps to 揭諦揭諦
    const xml251 = fs.readFileSync(
      path.resolve(process.cwd(), 'public/data/baseline/cbeta/T08n0251.xml'),
      'utf8'
    );
    const parsed251 = parseCbetaXml(
      'T08n0251',
      'T08',
      xml251,
      'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/T/T08/T08n0251.xml'
    );
    const verses251 = buildHanVersesFromParagraphs(
      'canon-scripture-T08n0251',
      parsed251.fullParagraphs.map((p, idx) => ({ index: idx, text: p.text, kind: p.kind }))
    );
    const chapters251 = extractSutraChapters(verses251, { sutraTitle: parsed251.titleZh });
    const db2Heart = shard12.find((e) => e.id === 'db2-taisho-T08n0251_001')!;
    const resolvedHeart = resolveConsolidatedParentSutra(db2Heart)!;
    const locatedHeart = locateMantraVerseIndexInSutra(
      verses251,
      chapters251,
      resolvedHeart.jumpTarget
    );
    expect(locatedHeart.verseIdx).toBeGreaterThan(0);
    expect(verses251[locatedHeart.verseIdx].classicalTranslitZh).toMatch(/揭[諦帝]/);

    // (c) Orthographic variants between DB2 (`呾姪他悉𬀹悉𬀹`) and CBETA (`怛姪他悉睇悉睇`) on T14n0451
    const mockT451Verses = buildHanVersesFromParagraphs('canon-scripture-T14n0451', [
      { index: 0, text: '藥師琉璃光七佛本願功德經卷上', kind: 'head' },
      { index: 1, text: '如是我聞：一時薄伽梵遊化諸國，至廣嚴城住樂音樹下，與大苾芻眾八千人俱。', kind: 'text' },
      { index: 2, text: '爾時文殊師利菩薩白佛言，世尊，惟願演說如來本願殊勝功德及大神咒。', kind: 'text' },
      { index: 3, text: '怛姪他，悉睇悉睇，蘇悉睇，謨折爾木剎爾，目帝毘目帝，莎訶。', kind: 'dharani' },
      { index: 4, text: '藥師琉璃光七佛本願功德經卷下', kind: 'head' },
      { index: 5, text: '復次曼殊室利，彼世尊藥師琉璃光如來行菩薩道時，發十二大願令諸有情所求皆得。', kind: 'text' },
      { index: 6, text: '南謨薄伽伐帝，鞞殺社寠嚕，薜琉璃鉢喇婆，曷囉闍也，呾他揭多也，莎訶。', kind: 'dharani' },
      { index: 7, text: '爾時執金剛菩薩復說神咒以護持受持此經者，令免一切橫難恐怖。', kind: 'text' },
      { index: 8, text: '南麼馺多喃，三藐三佛陀喃，南麼薩婆跋折囉達囉喃，唵跋折曬，莎訶。', kind: 'dharani' },
    ]);
    const mockT451Chapters = extractSutraChapters(mockT451Verses, {
      sutraTitle: '藥師琉璃光七佛本願功德經',
    });
    const loc1 = locateMantraVerseIndexInSutra(
      mockT451Verses,
      mockT451Chapters,
      resolveConsolidatedParentSutra(yaoshi1)!.jumpTarget
    );
    const loc2 = locateMantraVerseIndexInSutra(
      mockT451Verses,
      mockT451Chapters,
      resolveConsolidatedParentSutra(yaoshi2)!.jumpTarget
    );
    const loc5 = locateMantraVerseIndexInSutra(
      mockT451Verses,
      mockT451Chapters,
      resolveConsolidatedParentSutra(yaoshi5)!.jumpTarget
    );
    expect(mockT451Verses[loc1.verseIdx].classicalTranslitZh).toContain('怛姪他');
    expect(mockT451Verses[loc2.verseIdx].classicalTranslitZh).toContain('南謨薄伽伐帝');
    expect(mockT451Verses[loc5.verseIdx].classicalTranslitZh).toContain('南麼馺多喃');
    expect(loc1.verseIdx).toBeLessThan(loc2.verseIdx);
    expect(loc2.verseIdx).toBeLessThan(loc5.verseIdx);

    // (d) CBETA body search jump target triggers on body passage query, NOT pure title query
    const canon451: CanonCatalogItem = {
      id: 'T14n0451',
      collection: 'T',
      vol: 'T14',
      title: '藥師琉璃光七佛本願功德經',
      byline: '唐 義淨譯',
      dharani: 5,
      chars: 14872,
    };
    expect(
      buildCanonBodySearchJumpTarget({
        canonItem: canon451,
        query: '藥師琉璃光七佛本願功德經',
        snippets: ['如是我聞：一時薄伽梵'],
      })
    ).toBeNull();
    const bodyJump = buildCanonBodySearchJumpTarget({
      canonItem: canon451,
      query: '悉睇悉睇',
      snippets: ['…怛姪他，悉睇悉睇，蘇悉睇…'],
    });
    expect(bodyJump).not.toBeNull();
    expect(bodyJump!.parentEntryId).toBe('canon-scripture-T14n0451');
  });

  it('5. Multi-mantra full Sanskrit sutras emit searchable embedded mantra hits AND deep-linking to DB2 T14n0451_001 opens pure Classical Chinese full sutra', () => {
    // (a) Multi-mantra full Sanskrit sutra (`canonical-gretil-mahamayuri`) emits searchable mantra hits
    const gretilEntries = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'public/corpus/shard-gretil.json'), 'utf8')
    ) as DharaniEntry[];
    const mahamayuri = gretilEntries.find((e) => e.id === 'canonical-gretil-mahamayuri')!;
    expect(mahamayuri).toBeDefined();
    const embeddedMatches = extractEmbeddedMantraMatchesForEntry(mahamayuri, 'tadyathā', 4);
    expect(embeddedMatches.length).toBeGreaterThanOrEqual(2);
    expect(embeddedMatches.every((m) => m.mantra.startVerseIdx >= 0)).toBe(true);

    // (b) Search results STILL surface DB2 mantra hits individually with 全经咒语定位 badge
    const searchHtml = renderToStaticMarkup(
      React.createElement(TheaterSearchResultsView, {
        query: '药师琉璃光七佛本愿功德经',
        allEntries: [yaoshi1, yaoshi2],
        canonCatalog: [
          {
            id: 'T14n0451',
            collection: 'T',
            vol: 'T14',
            title: '藥師琉璃光七佛本願功德經',
            byline: '唐 義淨譯',
            dharani: 5,
            chars: 14872,
          },
        ],
        bookmarkedIds: new Set(),
        onToggleBookmark: () => {},
        onQueryChange: () => {},
        onOpenEntryFullscreen: () => {},
        onOpenCanonScripture: () => {},
        onExitSearch: () => {},
      })
    );
    expect(searchHtml).toContain('第 1 呪');
    expect(searchHtml).toContain('全经咒语定位');
    expect(searchHtml).not.toContain('完整梵本');

    // (c) Direct fullscreen deep link `?dharani=db2-taisho-T14n0451_001` consolidates immediately
    //     to `canon-scripture-T14n0451` (`han-sutra`) with ZERO fabricated Siddhaṃ/IAST/phonetics!
    const dbCounts = new Map<DatabaseGroupId, number>(DATABASE_CATALOG_LIST.map((d) => [d.id, 10]));
    const stageHtml = renderToStaticMarkup(
      React.createElement(DouyinMantraTheater, {
        activeEntry: yaoshi1,
        allEntries: [yaoshi1, ...FIRST_SCREEN_CORPUS.slice(0, 2)],
        canonCatalog: [
          {
            id: 'T14n0451',
            collection: 'T',
            vol: 'T14',
            title: '藥師琉璃光七佛本願功德經',
            byline: '唐 義淨譯',
            dharani: 5,
            chars: 14872,
          },
        ],
        dbCounts,
        activeDatabaseId: 'db2_taisho_ext',
        onSelectDatabaseId: () => {},
        onSelectEntry: () => {},
        bookmarkedIds: new Set(),
        onToggleBookmark: () => {},
        scriptConfig: DEFAULT_SCRIPTS,
        onScriptConfigChange: () => {},
        playbackState: IDLE_PLAYBACK,
        onStopPlayback: () => {},
        onPlaySingleSyllable: () => {},
        onRequestShare: () => {},
        onSwitchToScriptorium: () => {},
        onAskBuddhistAiFull: () => {},
        theme: 'light',
        onToggleTheme: () => {},
        initialViewMode: 'fullscreen',
      })
    );
    expect(stageHtml).toContain('data-card-kind="han-sutra"');
    expect(stageHtml).toContain('藥師琉璃光七佛本願功德經');
    expect(stageHtml).not.toContain('tadyathā');
    expect(stageHtml).not.toContain('𑖝𑖟');
    expect(stageHtml).not.toContain('地呀');
  });
});
