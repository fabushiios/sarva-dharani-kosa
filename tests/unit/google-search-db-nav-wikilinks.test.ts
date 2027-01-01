import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BUILTIN_DHARANI_CORPUS } from '../../src/data';
import { FIRST_SCREEN_CORPUS } from '../../src/data/firstScreenCorpus';
import { Header } from '../../src/components/layout/Header';
import { CbetaSearchResultsView } from '../../src/components/search/CbetaSearchResultsView';
import { DharaniReader } from '../../src/components/reader/DharaniReader';
import { FullDharaniSummaryCard } from '../../src/components/reader/FullDharaniSummaryCard';
import { VerseBlock } from '../../src/components/reader/VerseBlock';
import { searchAllByDatabase, filterEntriesInDatabaseDirectory } from '../../src/core/search/searchEngine';
import { collectEntrySources } from '../../src/core/sources/entrySources';
import { buildReaderEntryFromCanonItem } from '../../src/services/canon/canonLibraryService';
import {
  findBacklinksForSanskritEntry,
  findSanskritLinksForEntry,
  findSanskritLinksForParagraph,
} from '../../src/core/links/mantraWikiLinkEngine';
import { hasEntryCompleteOriginalSanskrit } from '../../src/core/provenance/fieldProvenance';
import type { CanonCatalogItem } from '../../src/core/canon/canonLibraryTypes';
import type { ScriptVisibilityConfig } from '../../src/types/kosaTypes';

const DEFAULT_SCRIPT_CFG: ScriptVisibilityConfig = {
  showFullCombinedSummary: true,
  showDevanagari: true,
  showSiddham: true,
  showIast: true,
  showIpa: false,
  showProsodyMeter: true,
  showClassicalZh: true,
  showModernPhoneticZh: true,
  showPhoneticIastBracket: false,
  showMeaningZh: true,
  showMeaningEn: false,
  showWordGloss: false,
  hideDerivedReference: false,
};

const SAMPLE_CANON: CanonCatalogItem[] = [
  { id: 'T20n1092', collection: 'T', vol: 'T20', title: '不空羂索神變真言經', byline: '唐 菩提流志譯', chars: 289766, dharani: 42 },
  { id: 'T20n1060', collection: 'T', vol: 'T20', title: '千手千眼觀世音菩薩廣大圓滿無礙大悲心陀羅尼經', byline: '唐 伽梵達磨譯', chars: 9120, dharani: 1 },
  { id: 'T08n0251', collection: 'T', vol: 'T08', title: '般若波羅蜜多心經', byline: '唐 玄奘譯', chars: 260, dharani: 1 },
];

describe('Google-Style Search, Own-DB Original Content, Word-Style Directory & Obsidian Wiki-Links', () => {
  it('1. Header renders ONE clean Google-style search bar with ZERO scope dropdown (一般搜尋 removed)', () => {
    const html = renderToStaticMarkup(
      React.createElement(Header, {
        searchQuery: '',
        onSearchChange: () => {},
        onSubmitSearch: () => {},
        allEntries: FIRST_SCREEN_CORPUS,
        onSelectSuggestion: () => {},
        activeTab: 'canon-reader',
        onTabChange: () => {},
        theme: 'light',
        onToggleTheme: () => {},
      })
    );

    expect(html).toContain('global-dharani-search-input');
    expect(html).toContain('google-header-search-box');
    expect(html).not.toContain('global-search-scope-select');
    expect(html).not.toContain('一般搜尋');
    expect(html).not.toContain('一般搜索');
  });

  it('2. Search results group strictly by DATABASE (not 陀罗尼·梵文 / 陀罗尼·梵音) and rank substantive DB1 records above 1-line homage fragments', () => {
    const res = searchAllByDatabase(BUILTIN_DHARANI_CORPUS, SAMPLE_CANON, '不空');
    expect(res.totalCount).toBeGreaterThan(10);

    const dbIds = res.databaseCounts.map((d) => d.dbId);
    expect(dbIds).not.toContain('curated_core');
    expect(dbIds).toContain('gretil_canon');
    expect(dbIds).toContain('cbeta_canon');
    expect(dbIds).toContain('db1_fangshan');

    // In DB1 Fangshan, F28n1071 大白伞盖陀罗尼 is unified under 0006a14 (zero duplicate 0006a13 stub!)
    const db1Hits = res.byDatabase.get('db1_fangshan') || [];
    const idx14 = db1Hits.findIndex((h) => h.entry?.id.includes('0006a14'));
    const idx13 = db1Hits.findIndex((h) => h.entry?.id.includes('0006a13'));
    expect(idx14).toBeGreaterThanOrEqual(0);
    expect(idx13).toBe(-1);

    // Search results UI renders database tabs instead of 陀羅尼·梵文 / 陀羅尼·梵音 / 校注與夾注
    const resultsHtml = renderToStaticMarkup(
      React.createElement(CbetaSearchResultsView, {
        query: '不空',
        allEntries: BUILTIN_DHARANI_CORPUS,
        canonCatalog: SAMPLE_CANON,
        onQueryChange: () => {},
        onCloseSearchView: () => {},
        onOpenEntry: () => {},
        onOpenCanonItem: () => {},
        onAskAi: () => {},
      })
    );
    expect(resultsHtml).toContain('全部数据库');
    expect(resultsHtml).toContain('DB1 房山石经');
    expect(resultsHtml).toContain('CBETA 藏经');
    expect(resultsHtml).not.toContain('陀羅尼·梵文');
    expect(resultsHtml).not.toContain('校注與夾注');
  });

  it('3. Chinese CBETA sutras (e.g. T20n1092 《不空羂索神变真言经》) NEVER sprout grafted Sanskrit verses', () => {
    const t1092Item = SAMPLE_CANON[0];
    const entry = buildReaderEntryFromCanonItem(t1092Item, null, BUILTIN_DHARANI_CORPUS);

    expect(entry.id).toBe('canon-scripture-T20n1092');
    expect(entry.verses).toHaveLength(0);
    expect(hasEntryCompleteOriginalSanskrit(entry)).toBe(false);

    // Reader defaults to 经文原文 tab and shows NO Sanskrit chanting button
    const readerHtml = renderToStaticMarkup(
      React.createElement(DharaniReader, {
        entry,
        allEntries: BUILTIN_DHARANI_CORPUS,
        canonCatalog: SAMPLE_CANON,
        scriptConfig: DEFAULT_SCRIPT_CFG,
        onScriptConfigChange: () => {},
        isBookmarked: false,
        onToggleBookmark: () => {},
        playbackState: {
          isPlaying: false,
          currentVerseIndex: null,
          currentSyllableIndex: null,
          currentSyllableInfo: null,
          currentSyllableClassicalZh: '',
          currentSyllableModernZh: '',
          syllableProgress: 0,
          verseProgress: 0,
          rate: 1,
          loopVerse: false,
          autoScroll: true,
          mode: 'neural-vits-48k',
          voice: 'male',
          omDroneActive: false,
          backendOnline: true,
          spriteCount: 612,
        },
        onPlayAllVerses: () => {},
        onStopPlayback: () => {},
        onPlaySingleVerse: () => {},
        onPlaySingleSyllable: () => {},
      })
    );
    expect(readerHtml).toContain('经文原文');
    expect(readerHtml).not.toContain('hero-play-all-btn');
    expect(readerHtml).not.toContain('梵音拼读');
  });

  it('4. Every non-CBETA & DB1 database entry puts its OWN authentic database source FIRST in collectEntrySources', () => {
    const db1 = BUILTIN_DHARANI_CORPUS.find((e) => e.id.includes('F28n1071_pF28p0006a1401'))!;
    expect(collectEntrySources(db1)[0].kind).toBe('db1-fangshan-record');

    const gretilHeart = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.categoryId === 'gretil-canonical' && (e.taishoNo || '').includes('T08n0251')
    )!;
    expect(collectEntrySources(gretilHeart)[0].kind).toBe('gretil');

    const db5K12 = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.provenance.databaseId === 'db5_buddhanexus' && (e.taishoNo || '').includes('K12n2949u')
    );
    if (db5K12) {
      expect(collectEntrySources(db5K12)[0].kind).not.toBe('cbeta');
    }

    const db10Newar = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.provenance.databaseId === 'db10_all_nibs' && e.id.startsWith('db10-nibs-newar-')
    );
    if (db10Newar) {
      expect(collectEntrySources(db10Newar)[0].kind).toBe('all-nibs');
    }

    const db12Stts = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.provenance.databaseId === 'db12_muktabodha_ochs' && (e.taishoNo || '').includes('T18n0865')
    );
    if (db12Stts) {
      expect(collectEntrySources(db12Stts)[0].kind).toBe('dharma-muktabodha');
    }
  });

  it('5. DB1 Fangshan summary renders full dual-color mode by default and strict CBETA #SD-* mode when hideDerivedReference is enabled', () => {
    const fs14 = BUILTIN_DHARANI_CORPUS.find((e) => e.id.includes('0006a14'))!;
    expect(fs14).toBeDefined();
    const dualHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: fs14,
        config: DEFAULT_SCRIPT_CFG,
        onToggleBracketIast: () => {},
        onToggleHideDerivedReference: () => {},
      })
    );
    const dualClassicalJoined = Array.from(
      dualHtml.matchAll(/class="siddham-classical-sub"[^>]*>([^<]*)<\/span>/g)
    )
      .map((m) => m[1])
      .join('')
      .replace(/\s+/g, '');
    expect(dualClassicalJoined).toContain('曩莫薩嚩沒䭾冐地薩怛吠毗藥');
    expect(dualHtml).not.toContain('原刻悉昙夹注');
    expect(dualHtml).toContain('fangshan-dual-legend');
    expect(dualHtml).toContain('prov-seg-orig');
    expect(dualHtml).toContain('prov-seg-ref');
    expect(dualHtml).toContain('summary-toggle-fangshan-mode-btn');
    expect(dualHtml).toContain('仅看原典实载');

    const strictHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: fs14,
        config: { ...DEFAULT_SCRIPT_CFG, hideDerivedReference: true },
        onToggleBracketIast: () => {},
        onToggleHideDerivedReference: () => {},
      })
    );
    expect(strictHtml).toContain('曩莫薩嚩沒䭾冐地薩怛吠毗藥');
    expect(strictHtml).not.toContain('原刻悉昙夹注');
    expect(strictHtml).toContain('cbeta-sd-xml-details');
    expect(strictHtml).toContain('切换至完整跟诵（原刻＋林氏法拟构）');
  });

  it('6. Obsidian-style Smart Bidirectional Wiki-Links link Chinese sutra mantras <-> authentic Sanskrit dhāraṇīs', () => {
    // (a) Chinese Great Compassion mantra inside T20n1060 links to authentic DB16/DB15/DB13 Sanskrit 大悲咒
    const paraLinks = findSanskritLinksForParagraph({
      paragraphText:
        '南無喝囉怛那哆囉夜耶 南無阿唎耶 婆盧羯帝爍鉢囉耶 菩提薩埵婆耶 摩訶薩埵婆耶 摩訶迦盧尼迦耶 唵 薩皤囉罰曳 數怛那怛寫',
      sourceCbetaId: 'T20n1060',
      sourceTitle: '千手千眼觀世音菩薩廣大圓滿無礙大悲心陀羅尼經',
      sutraDharaniBlockCount: 1,
      allEntries: BUILTIN_DHARANI_CORPUS,
      limit: 3,
    });
    expect(paraLinks.length).toBeGreaterThan(0);
    expect(
      paraLinks.some(
        (l) =>
          l.targetEntry.id === 'db16-dm-ext-SA_K12__gama_N_laka__hadh_ra__' ||
          l.targetEntry.id === 'db15-vm-nilakantha-dharani'
      )
    ).toBe(true);

    // (b) T20n1092 《不空羂索神变真言经》 entry-level links find authentic GRETIL/DB16 不空羂索 Sanskrit editions
    const t1092Entry = buildReaderEntryFromCanonItem(SAMPLE_CANON[0], null);
    const t1092Links = findSanskritLinksForEntry(t1092Entry, BUILTIN_DHARANI_CORPUS, 4);
    expect(
      t1092Links.some((l) => l.targetEntry.id === 'canonical-gretil-amoghapasa-hrdaya')
    ).toBe(true);

    // (c) Backlinks on authentic GRETIL 不空羂索心王陀罗尼经 point back to CBETA T20n1092
    const amoghapasa = BUILTIN_DHARANI_CORPUS.find(
      (e) => e.id === 'canonical-gretil-amoghapasa-hrdaya'
    )!;
    const backlinks = findBacklinksForSanskritEntry(
      amoghapasa,
      BUILTIN_DHARANI_CORPUS,
      SAMPLE_CANON,
      6
    );
    expect(backlinks.some((b) => b.kind === 'canon-scripture' && b.codeId === 'T20n1092')).toBe(true);

    // (d) DB1 F28n1071 anthology entry 0006a14 (大白伞盖) links #1 to authentic GRETIL Sitātapatrā Sanskrit (NOT unrelated F28n1071 dharanis!)
    const fs14 = BUILTIN_DHARANI_CORPUS.find((e) => e.id.includes('0006a14'))!;
    const fs14Links = findSanskritLinksForEntry(fs14, BUILTIN_DHARANI_CORPUS, 4);
    expect(fs14Links.length).toBeGreaterThan(0);
    expect(fs14Links[0].targetEntry.id).toBe('canonical-gretil-sitatapatra');
  });

  it('7. Word-style in-directory search preserves exact sequential roll/line order inside DB1 Fangshan with zero 0006a13 duplicate', () => {
    const db1All = BUILTIN_DHARANI_CORPUS.filter((e) => e.provenance.databaseId === 'db1_fangshan');
    const exactMatches = filterEntriesInDatabaseDirectory(db1All, '大白伞盖');
    expect(exactMatches.length).toBeGreaterThanOrEqual(1);
    expect(exactMatches.length).toBeLessThan(20);
    expect(exactMatches.some((e) => e.id.includes('0006a1301'))).toBe(false);
    const match14 = exactMatches.find((e) => e.id.includes('0006a1401'));
    expect(match14).toBeDefined();
    expect(match14!.taishoNo).toContain('0006a13');
    // Sequential roll/line order preserved across all matched DB1 Sitātapatrā witnesses
    const exactPoolIndices = exactMatches.map((e) => db1All.findIndex((p) => p.id === e.id));
    for (let i = 1; i < exactPoolIndices.length; i++) {
      expect(exactPoolIndices[i]).toBeGreaterThan(exactPoolIndices[i - 1]);
    }

    const broaderMatches = filterEntriesInDatabaseDirectory(db1All, '白伞盖');
    expect(broaderMatches.length).toBeGreaterThanOrEqual(3);
    const idx14 = broaderMatches.findIndex((e) => e.id.includes('0006a14'));
    const idx1048 = broaderMatches.findIndex((e) => e.id.includes('F27n1048'));
    const idx1063 = broaderMatches.findIndex((e) => e.id.includes('F27n1063'));
    expect(idx14).toBeGreaterThanOrEqual(0);
    expect(idx1048).toBeGreaterThan(idx14);
    expect(idx1063).toBeGreaterThan(idx1048);
  });

  it('8. Space-separated Chinese multi-keyword queries ("房山石经 大白伞盖") use strict AND matching instead of collapsing spaces', () => {
    const res = searchAllByDatabase(BUILTIN_DHARANI_CORPUS, SAMPLE_CANON, '房山石经 大白伞盖');
    expect(res.mode).toBe('literal');
    const db1Hits = res.byDatabase.get('db1_fangshan') || [];
    expect(db1Hits.length).toBeGreaterThanOrEqual(1);
    expect(db1Hits.length).toBeLessThan(20);
    expect(db1Hits[0].entry?.id).toContain('0006a1401');
    expect(db1Hits.some((h) => h.entry?.id.includes('0006a1301'))).toBe(false);
  });

  it('9. CBETA XML original text preserves <cb:tt> Siddhaṃ + <charDecl> #SD-* IAST while DB1 IAST badge honestly reads 悉昙字表转写', async () => {
    const fs = await import('node:fs');
    const zlib = await import('node:zlib');
    const { parseCbetaXml } = await import('../../src/services/cbeta/cbetaLiveService');

    const xml = zlib.gunzipSync(fs.readFileSync('data/raw/cbeta/F28n1071.xml.gz')).toString('utf8');
    const parsed = parseCbetaXml('F28n1071', 'F28', xml, 'https://raw.githubusercontent.com/cbeta-org/xml-p5/master/F/F28/F28n1071.xml');

    const bhrumPara = parsed.fullParagraphs.find(
      (p) => p.kind === 'dharani' && p.text.includes('步嚕唵') && p.text.includes('曩莫三滿多')
    );
    expect(bhrumPara).toBeDefined();
    expect(bhrumPara!.ttTokens?.length).toBe(9);
    expect(bhrumPara!.siddhamLine).toContain('𑖥𑖿𑖨𑖳𑖽');
    expect(bhrumPara!.cbetaIastLine).toContain('bhrūṃ');
    expect(bhrumPara!.cbetaIastLine).toContain('na maḥ');

    // On DB1 F28n1071_pF28p0003a0201 (輪王佛頂一字陁羅尼), v1 (`namaḥ samantabuddhānāṃ`) transparently marks
    // its 1 stone `<note>引</note>` variant (`#SD-D9F9 ddha` -> `ddhā`) as mixed/原刻异文 while v2 (`bhrūṃ`)
    // is pure db-original, and Latin IAST honestly displays 悉昙字表转写/原刻字表+林氏法拟构!
    // Meanwhile 100%-verbatim stone entry F28n1071_pF28p0099a1501 satisfies hasEntryCompleteOriginalSanskrit === true.
    const fs003 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0003a0201')!;
    expect(fs003).toBeDefined();
    expect(fs003.verses[0].iast).toBe('namaḥ samantabuddhānāṃ');
    expect(fs003.verses[0].tangNoteZh).toContain('原刻异文');
    expect(fs003.verses[1].fieldSources?.siddham).toBe('db-original');

    const fs099 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0099a1501')!;
    expect(fs099).toBeDefined();
    expect(hasEntryCompleteOriginalSanskrit(fs099)).toBe(true);
    const summaryHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: fs099,
        config: DEFAULT_SCRIPT_CFG,
        onToggleBracketIast: () => {},
      })
    );
    expect(summaryHtml).toContain('◇ 悉昙字表转写');
    expect(summaryHtml).toContain('● 原典原载');
  });

  it('10. DB1 Fangshan entries render complete dual-color Lin-method Sanskrit + 48kHz chanting by default and cleanly toggle to strict stone-only mode', async () => {
    const { canChantDharaniEntry } = await import('../../src/core/provenance/fieldProvenance');
    const fs14 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0006a1401')!;
    expect(fs14).toBeDefined();
    expect(fs14.provenance.cbetaInterlinearTokens?.length).toBe(575);
    expect(canChantDharaniEntry(fs14)).toBe(true);

    // Exact 1-to-1 clause alignment (coalesced 0006a13 Clause 1 + 0006a14 Clauses 2-487 = 487 verses)
    expect(fs14.verses.length).toBe(487);
    expect(fs14.verses[0].classicalTranslitZh).toBe('曩莫薩嚩沒䭾冐地薩怛吠毗藥');
    expect(fs14.verses[0].iast).toBe('namaḥ sarva buddha bodhisattvebhyaḥ');
    expect(fs14.verses[5].iast).toBe('namo loke arhatāṃ');
    expect(fs14.verses[6].iast).toBe('namaḥ srotāpannānāṃ');
    expect(fs14.verses[7].iast).toBe('namaḥ sakṛdāgāmināṃ');
    expect(fs14.verses[8].iast).toBe('namaḥ anāgāmināṃ');
    expect(fs14.verses[128].classicalTranslitZh).toBe('薩吠囉乞鏟䓛㗚挽覩麼麼');
    expect(fs14.verses[128].iast).toBe('sarve rakṣaṃ kurvantu mama');
    expect(fs14.verses[133].classicalTranslitZh).toBe('吽');
    expect(fs14.verses[133].iast).toBe('hūṃ');
    expect(fs14.verses[134].classicalTranslitZh).toBe('豽嚕唵');
    expect(fs14.verses[134].iast).toBe('trūṃ');

    // Verify key Lin-method fixes across flagship Fangshan records & non-chantable prose preface
    const fs003a04 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0003a0401')!;
    expect(fs003a04.verses[1].iast).toBe('arhadbhyaḥ');
    const fs0019 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0019a1301')!;
    expect(fs0019.verses[8].iast).toBe('sama samanta');
    const fs0025 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0025a0201')!;
    expect(fs0025.verses[0].iast).toBe('namas tryadhvikānāṃ');
    const fs0036 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0036a1001')!;
    expect(fs0036.verses[5].iast).toBe('bhaiṣajye bhaiṣajye');
    const fs0102 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0102a0601')!;
    expect(fs0102.verses[5].iast).toBe('namaḥ sarvabhavasamudra śoṣaṇa karāya');
    expect(fs0102.verses[8].iast).toBe('namaḥ sarva bandhana cchedana karāya');
    const fs0248 = BUILTIN_DHARANI_CORPUS.find((e) => e.id === 'db1-fangshan-F28n1071_pF28p0248b1801')!;
    expect(fs0248.verses[2].iast).toBe('pṛthivyai');
    const fsProse = BUILTIN_DHARANI_CORPUS.find((e) => e.id.includes('pF28p0245a0401'));
    if (fsProse) {
      expect(canChantDharaniEntry(fsProse)).toBe(false);
    }

    // DharaniReader shows full 梵音跟诵 button, 咒文对照与跟诵 tab, 悉昙逐字对音 (571), and dual-provenance pill
    const readerHtml = renderToStaticMarkup(
      React.createElement(DharaniReader, {
        entry: fs14,
        allEntries: BUILTIN_DHARANI_CORPUS,
        canonCatalog: SAMPLE_CANON,
        scriptConfig: DEFAULT_SCRIPT_CFG,
        onScriptConfigChange: () => {},
        isBookmarked: false,
        onToggleBookmark: () => {},
        playbackState: {
          isPlaying: false,
          currentVerseIndex: null,
          currentSyllableIndex: null,
          currentSyllableInfo: null,
          currentSyllableClassicalZh: '',
          currentSyllableModernZh: '',
          syllableProgress: 0,
          verseProgress: 0,
          rate: 1,
          loopVerse: false,
          autoScroll: true,
          mode: 'neural-vits-48k',
          voice: 'male',
          omDroneActive: false,
          backendOnline: true,
          spriteCount: 612,
        },
        onPlayAllVerses: () => {},
        onStopPlayback: () => {},
        onPlaySingleVerse: () => {},
        onPlaySingleSyllable: () => {},
      })
    );
    expect(readerHtml).toContain('hero-play-all-btn');
    expect(readerHtml).toContain('梵音跟诵');
    expect(readerHtml).toContain('parallel-tab-interlinear');
    expect(readerHtml).toContain('悉昙逐字对音');
    expect(readerHtml).toContain('575');
    expect(readerHtml).toContain('咒文对照与跟诵');
    expect(readerHtml).toContain('原刻悉昙 575字 ＋ 林氏法拟构补全');

    // Default FullDharaniSummaryCard shows full dual-color unbroken 6-script view + 1-click 仅看原典实载 toggle
    const summaryHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: fs14,
        config: DEFAULT_SCRIPT_CFG,
        onToggleBracketIast: () => {},
        onToggleHideDerivedReference: () => {},
        onOpenInterlinearTab: () => {},
      })
    );
    expect(summaryHtml).toContain('fangshan-dual-legend');
    expect(summaryHtml).toContain('summary-toggle-fangshan-mode-btn');
    expect(summaryHtml).toContain('仅看原典实载');
    expect(summaryHtml).toContain('悉昙逐字对音矩阵 (575字)');
    expect(summaryHtml).toContain('prov-seg-orig');
    expect(summaryHtml).toContain('prov-seg-ref');
    expect(summaryHtml).toContain('◇ 原刻字表+林氏法拟构');
    expect(summaryHtml).toContain('siddham-phonetic-sub');
    const summaryIastHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: fs14,
        config: DEFAULT_SCRIPT_CFG,
        initialActiveColumn: 'iast',
        onToggleBracketIast: () => {},
        onToggleHideDerivedReference: () => {},
        onOpenInterlinearTab: () => {},
      })
    );
    expect(summaryIastHtml).toContain('namo loke arhatāṃ');

    // Toggling hideDerivedReference=true switches cleanly to strict stone-only view (0 reconstructed syllables)
    const strictSummaryHtml = renderToStaticMarkup(
      React.createElement(FullDharaniSummaryCard, {
        entry: fs14,
        config: { ...DEFAULT_SCRIPT_CFG, hideDerivedReference: true },
        onToggleBracketIast: () => {},
        onToggleHideDerivedReference: () => {},
        onOpenInterlinearTab: () => {},
      })
    );
    expect(strictSummaryHtml).toContain('仅看原典实载');
    expect(strictSummaryHtml).toContain('切换至完整跟诵（原刻＋林氏法拟构）');
    expect(strictSummaryHtml).toContain('原载悉昙');
    expect(strictSummaryHtml).toContain('● 原典 575字');
    expect(strictSummaryHtml).toContain('◇ 悉昙字表转写');

    // VerseBlock renders playable dual-color card by default, and strict stone-only chips when hideDerivedReference=true
    // Verify coalesced Clause 1 (0006a13: namaḥ sarva buddha bodhisattvebhyaḥ) AND shifted Clause 2 (0006a14: namaḥ saptānāṃ)
    const v1DualHtml = renderToStaticMarkup(
      React.createElement(VerseBlock, {
        verse: fs14.verses[0],
        config: DEFAULT_SCRIPT_CFG,
        isVersePlaying: false,
        activeSyllableIndex: null,
        verseProgress: 0,
        autoScroll: false,
        onPlayVerse: () => {},
        onPlaySyllable: () => {},
      })
    );
    expect(v1DualHtml).toContain('prov-seg-orig');
    expect(v1DualHtml).toContain('prov-seg-ref');
    expect(v1DualHtml).toContain('namaḥ sarva buddha bodhisattvebhyaḥ');
    expect(v1DualHtml).toContain(fs14.verses[0].classicalTranslitZh);

    const v2DualHtml = renderToStaticMarkup(
      React.createElement(VerseBlock, {
        verse: fs14.verses[1],
        config: DEFAULT_SCRIPT_CFG,
        isVersePlaying: false,
        activeSyllableIndex: null,
        verseProgress: 0,
        autoScroll: false,
        onPlayVerse: () => {},
        onPlaySyllable: () => {},
      })
    );
    expect(v2DualHtml).toContain('prov-seg-orig');
    expect(v2DualHtml).toContain('prov-seg-ref');
    expect(v2DualHtml).toContain('namaḥ saptānāṃ');
    expect(v2DualHtml).toContain(fs14.verses[1].classicalTranslitZh);

    const v2StrictHtml = renderToStaticMarkup(
      React.createElement(VerseBlock, {
        verse: fs14.verses[1],
        config: { ...DEFAULT_SCRIPT_CFG, hideDerivedReference: true },
        isVersePlaying: false,
        activeSyllableIndex: null,
        verseProgress: 0,
        autoScroll: false,
        onPlayVerse: () => {},
        onPlaySyllable: () => {},
      })
    );
    expect(v2StrictHtml).toContain('原典古汉音');
    expect(v2StrictHtml).toContain(fs14.verses[1].classicalTranslitZh);
    expect(v2StrictHtml).toContain('原载悉昙/IAST');
    expect(v2StrictHtml).toContain('𑖭');
    expect(v2StrictHtml).toContain('ptā');
  });
});
